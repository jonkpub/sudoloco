"""Single-use iroh-blobs ledger for a trusted local launcher.

Keep the SQLite file in a private directory. The launcher authenticates the
endpoints and verifies receipts, and must stop serving if active() is false
or fails. An interrupted reservation stays spent until it expires or is revoked.
"""
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass
import os
import re
import sqlite3
import time


class Refused(ValueError):
    """The requested authorization is invalid or no longer available."""


def _now_ms():
    return time.time_ns() // 1_000_000


def _check_id(value):
    if type(value) is not str or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise Refused("Invalid transfer ID")


@dataclass(frozen=True)
class Grant:
    transfer_id: str
    source: str
    destination: str
    blake3: str
    size: int
    expires_ms: int

    def __post_init__(self):
        _check_id(self.transfer_id)
        for field in (self.source, self.destination, self.blake3):
            if type(field) is not str or not re.fullmatch(r"[0-9a-f]{64}", field):
                raise Refused("Expected canonical endpoint and BLAKE3 hex")
        if self.source == self.destination:
            raise Refused("Expected distinct endpoints")
        if type(self.size) is not int or not 0 <= self.size < 2**63:
            raise Refused("Invalid byte count")
        if type(self.expires_ms) is not int or not 0 < self.expires_ms < 2**63:
            raise Refused("Invalid expiry")


class Ledger:
    def __init__(self, path):
        if not os.fspath(path) or os.fsdecode(path) == ":memory:":
            raise Refused("Expected persistent ledger file")
        self.path = os.path.abspath(path)
        with self._write() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS deliveries (
                id TEXT PRIMARY KEY, proof TEXT, stage TEXT, dest TEXT, delivered INTEGER)""")
            # Older databases have grants but no counters. A missing row is
            # equivalent to a zero count and no outstanding pause request.
            db.execute("""CREATE TABLE IF NOT EXISTS blob_controls (
                transfer_id TEXT PRIMARY KEY NOT NULL,
                received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(received_bytes >= 0),
                paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)))""")
            db.execute("""
                CREATE TABLE IF NOT EXISTS blob_grants (
                    transfer_id TEXT PRIMARY KEY NOT NULL,
                    source TEXT NOT NULL,
                    destination TEXT NOT NULL,
                    blake3 TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    expires_ms INTEGER NOT NULL,
                    state TEXT NOT NULL CHECK(state IN
                        ('issued','reserved','consumed','revoked','expired'))
                )""")

    @contextmanager
    def _write(self):
        # Serialize across launchers before sampling the clock or reading state.
        with closing(sqlite3.connect(self.path, timeout=0.15)) as db, db:
            db.execute("PRAGMA synchronous = FULL")
            db.execute("BEGIN IMMEDIATE")
            yield db

    def issue(self, grant):
        if type(grant) is not Grant:
            raise Refused("Expected grant")
        with self._write() as db:
            if grant.expires_ms <= _now_ms():
                raise Refused("Expired grant")
            try:
                db.execute("""
                    INSERT INTO blob_grants
                      (transfer_id, source, destination, blake3, size, expires_ms, state)
                    VALUES (?, ?, ?, ?, ?, ?, 'issued')""",
                           (grant.transfer_id, grant.source, grant.destination,
                            grant.blake3, grant.size, grant.expires_ms))
            except sqlite3.IntegrityError as error:
                raise Refused("Transfer ID unavailable") from error

    @staticmethod
    def _read(db, transfer_id):
        _check_id(transfer_id)
        row = db.execute("""
            SELECT transfer_id, source, destination, blake3, size, expires_ms, state
            FROM blob_grants WHERE transfer_id = ?""", (transfer_id,)).fetchone()
        if not row:
            return None, None
        grant, state = Grant(*row[:-1]), row[-1]
        if state in ("issued", "reserved") and grant.expires_ms <= _now_ms():
            # Persist observed expiry so a later clock correction cannot reopen it.
            state = "expired"
            db.execute("UPDATE blob_grants SET state = 'expired' WHERE transfer_id = ?",
                       (transfer_id,))
        return grant, state

    def status(self, transfer_id):
        with self._write() as db:
            _, state = self._read(db, transfer_id)
        if state is None:
            raise Refused("Unknown transfer")
        return state

    def active(self, grant):
        if type(grant) is not Grant:
            return False
        with self._write() as db:
            stored, state = self._read(db, grant.transfer_id)
            return state == "reserved" and stored == grant

    @staticmethod
    def _controls(db, transfer_id):
        return db.execute("SELECT received_bytes, paused FROM blob_controls "
                          "WHERE transfer_id=?", (transfer_id,)).fetchone() or (0, 0)

    def progress(self, grant, received_bytes):
        """Record cumulative bytes, including in-flight data after a pause.

        A full byte count alone never consumes authority or proves delivery.
        """
        if (type(grant) is not Grant or type(received_bytes) is not int
                or not 0 <= received_bytes <= grant.size):
            raise Refused("Invalid progress")
        with self._write() as db:
            stored, state = self._read(db, grant.transfer_id)
            if state == "reserved" and stored == grant:
                prior, _ = self._controls(db, grant.transfer_id)
                if received_bytes < prior:
                    raise Refused("Progress cannot decrease")
                if received_bytes > prior:
                    db.execute("""
                        INSERT INTO blob_controls(transfer_id, received_bytes)
                        VALUES (?, ?) ON CONFLICT(transfer_id) DO UPDATE
                        SET received_bytes=excluded.received_bytes""",
                               (grant.transfer_id, received_bytes))
                return
        raise Refused("Inactive or mismatched transfer")

    def paused(self, grant):
        """Check the request for this exact live reservation, failing closed."""
        if type(grant) is not Grant:
            raise Refused("Expected grant")
        with self._write() as db:
            stored, state = self._read(db, grant.transfer_id)
            if state == "reserved" and stored == grant:
                return bool(self._controls(db, grant.transfer_id)[1])
        raise Refused("Inactive or mismatched transfer")

    def _set_paused(self, transfer_id, paused):
        with self._write() as db:
            _, state = self._read(db, transfer_id)
            if state == "reserved":
                db.execute("""
                    INSERT INTO blob_controls(transfer_id, paused) VALUES (?, ?)
                    ON CONFLICT(transfer_id) DO UPDATE SET paused=excluded.paused""",
                           (transfer_id, paused))
                return
        raise Refused("Expected active reservation")

    def pause(self, transfer_id):
        self._set_paused(transfer_id, True)

    def resume(self, transfer_id):
        self._set_paused(transfer_id, False)

    def inspect(self, transfer_id):
        """Read scope, control and delivery state in one consistent snapshot."""
        with self._write() as db:
            grant, state = self._read(db, transfer_id)
            if grant is None:
                raise Refused("Unknown transfer")
            received, paused = self._controls(db, transfer_id)
            row = db.execute("SELECT delivered FROM deliveries WHERE id=?",
                             (transfer_id,)).fetchone()
            return dict(asdict(grant), state=state,
                        received_bytes=grant.size if state == "consumed" else received,
                        paused=state == "reserved" and bool(paused),
                        delivered=bool(row and row[0]))

    def _transition(self, transfer_id, allowed, target, grant=None):
        with self._write() as db:
            stored, state = self._read(db, transfer_id)
            if state in allowed and (grant is None or stored == grant):
                db.execute("UPDATE blob_grants SET state = ? WHERE transfer_id = ?",
                           (target, transfer_id))
                return
        # Commit any observed expiry even when denying the transition.
        raise Refused("Transfer state or scope mismatch")

    def reserve(self, grant):
        if type(grant) is not Grant:
            raise Refused("Expected grant")
        self._transition(grant.transfer_id, ("issued",), "reserved", grant)

    def consume(self, grant, *, verified):
        """Only call after authenticating a receipt covering this exact grant."""
        if type(grant) is not Grant or verified is not True:
            raise Refused("Verified receipt required")
        self._transition(grant.transfer_id, ("reserved",), "consumed", grant)

    def revoke(self, transfer_id):
        self._transition(transfer_id, ("issued", "reserved"), "revoked")

    def stage(self, grant, proof, path, destination):
        """Spend authority and retain the verified receipt before publication."""
        with self._write() as db:
            stored, state = self._read(db, grant.transfer_id)
            if state == "reserved" and stored == grant:
                db.execute("INSERT INTO deliveries VALUES(?,?,?,?,0)",
                           (grant.transfer_id, proof, str(path), str(destination)))
                db.execute("UPDATE blob_grants SET state='consumed' WHERE transfer_id=?",
                           (grant.transfer_id,))
                return
        raise Refused("Transfer closed before publication")

    def delivery(self, transfer_id):
        with self._write() as db:
            row = db.execute("SELECT proof,stage,dest,delivered FROM deliveries "
                             "WHERE id=?", (transfer_id,)).fetchone()
            if row is None:
                raise Refused("No verified delivery")
            return row

    def published(self, transfer_id):
        with self._write() as db:
            db.execute("UPDATE deliveries SET delivered=1 WHERE id=?", (transfer_id,))

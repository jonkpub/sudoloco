import concurrent.futures
from dataclasses import replace
import json
import os
import tempfile
import threading
import unittest
from unittest.mock import patch

from ledger import Grant, Ledger, Refused


class LedgerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = os.path.join(tmp.name, "test.db")
        clock = patch("ledger._now_ms", return_value=1000)
        self.now = clock.start()
        self.addCleanup(clock.stop)
        self.db = Ledger(self.path)
        self.g = Grant("t-01", "a" * 64, "b" * 64, "c" * 64, 23, 2000)

    def test_verified_once_after_restart(self):
        self.assertFalse(self.db.active(self.g))
        self.assertRaises(Refused, self.db.reserve, self.g)
        self.db.issue(self.g)
        self.assertFalse(self.db.active(self.g))
        self.assertRaises(Refused, self.db.consume, self.g, verified=True)
        self.db.reserve(self.g)
        self.db = Ledger(self.path)
        self.assertTrue(self.db.active(self.g))
        self.assertRaises(Refused, self.db.reserve, self.g)
        for value in (False, 1, "true", None):
            self.assertRaises(Refused, self.db.consume, self.g, verified=value)
        self.db.consume(self.g, verified=True)
        self.db = Ledger(self.path)
        self.assertFalse(self.db.active(self.g))
        self.assertRaises(Refused, self.db.consume, self.g, verified=True)
        self.assertRaises(Refused, self.db.reserve, self.g)
        self.assertRaises(Refused, self.db.issue, replace(self.g, size=10))
        self.assertRaises(Refused, self.db.revoke, self.g.transfer_id)
        self.assertEqual(self.db.status(self.g.transfer_id), "consumed")

    def test_scope_substitution(self):
        self.db.issue(self.g)
        changes = dict(source="d"*64, destination="d"*64, blake3="d"*64, size=24,
                       transfer_id="t-02", expires_ms=3000)
        changed = [replace(self.g, **{k: v}) for k, v in changes.items()]
        for g in changed:
            self.assertRaises(Refused, self.db.reserve, g)
        self.db.reserve(self.g)
        for g in changed:
            self.assertFalse(self.db.active(g))
            self.assertRaises(Refused, self.db.consume, g, verified=True)
        self.assertTrue(self.db.active(self.g))

    def test_invalid_grants(self):
        for fields in (dict(transfer_id=""), dict(transfer_id="a\n"), dict(size=True),
                       dict(source="ABC"), dict(blake3="x"*64), dict(size=-1),
                       dict(size=2**63), dict(destination=self.g.source),
                       dict(expires_ms=1.1)):
            self.assertRaises(Refused, replace, self.g, **fields)

    def test_revoke_before_and_during(self):
        for stage in ("issued", "reserved"):
            g = replace(self.g, transfer_id=stage)
            self.db.issue(g)
            if stage == "reserved":
                self.db.reserve(g)
            Ledger(self.path).revoke(g.transfer_id)
            self.assertEqual(self.db.status(stage), "revoked")
            self.assertFalse(self.db.active(g))
            self.assertRaises(Refused, self.db.reserve, g)
            self.assertRaises(Refused, self.db.consume, g, verified=True)

    def test_expiry_at_boundary_is_final(self):
        self.assertRaises(Refused, self.db.issue, replace(self.g, expires_ms=1000))
        other = replace(self.g, transfer_id="other")
        self.db.issue(self.g)
        self.db.issue(other)
        self.db.reserve(self.g)
        self.now.return_value = 2000
        self.assertRaises(Refused, self.db.consume, self.g, verified=True)
        self.assertRaises(Refused, self.db.reserve, other)
        self.now.return_value = 1100
        self.assertFalse(self.db.active(self.g))
        self.assertEqual(self.db.status("other"), "expired")
        self.assertEqual(self.db.status("t-01"), "expired")

    def test_concurrent_reservations(self):
        self.db.issue(self.g)
        barrier = threading.Barrier(6, timeout=8)
        def claim(_):
            ledger = Ledger(self.path)
            barrier.wait()
            try:
                ledger.reserve(self.g)
                return True
            except Refused:
                return False
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(sum(pool.map(claim, range(6))), 1)

    def test_controls_require_active_reservation(self):
        tid = self.g.transfer_id
        self.assertRaises(Refused, self.db.inspect, tid)
        self.assertRaises(Refused, self.db.pause, tid)
        self.db.issue(self.g)
        self.assertRaises(Refused, self.db.pause, tid)
        self.assertRaises(Refused, self.db.resume, tid)
        self.assertRaises(Refused, self.db.progress, self.g, 1)
        self.assertRaises(Refused, self.db.paused, self.g)
        self.db.reserve(self.g)
        self.assertFalse(self.db.paused(self.g))
        self.assertEqual(self.db.inspect(tid)["received_bytes"], 0)
        self.db.progress(self.g, 10)
        peer = Ledger(self.path)
        peer.pause(tid)
        peer.pause(tid)
        self.assertTrue(self.db.active(self.g))
        self.assertTrue(self.db.paused(self.g))
        self.db.progress(self.g, 11)
        state = json.loads(json.dumps(Ledger(self.path).inspect(tid)))
        self.assertEqual(state["received_bytes"], 11)
        self.assertEqual(state["state"], "reserved")
        self.assertTrue(state["paused"])
        self.assertFalse(state["delivered"])
        peer.resume(tid)
        peer.resume(tid)
        self.assertFalse(self.db.paused(self.g))
        self.assertEqual(self.db.inspect(tid)["expires_ms"], self.g.expires_ms)
        self.assertEqual(self.db.inspect(tid)["received_bytes"], 11)

    def test_monotonic_bounded_scope(self):
        self.db.issue(self.g)
        self.db.reserve(self.g)
        self.db.progress(self.g, 5)
        self.db.progress(self.g, 5)
        for bad in (0, 4, -1, 24, 6.0, True, "7", 2**64, None):
            self.assertRaises(Refused, self.db.progress, self.g, bad)
        for altered in (replace(self.g, size=24), replace(self.g, expires_ms=9999),
                        replace(self.g, destination="d" * 64), None):
            self.assertRaises(Refused, self.db.progress, altered, 6)
            self.assertRaises(Refused, self.db.paused, altered)
        self.assertEqual(self.db.inspect(self.g.transfer_id)["received_bytes"], 5)
        self.db.progress(self.g, self.g.size)
        self.assertTrue(self.db.active(self.g))
        self.assertFalse(self.db.inspect(self.g.transfer_id)["delivered"])

    def test_expiry_while_paused_cannot_be_undone(self):
        tid = self.g.transfer_id
        self.db.issue(self.g)
        self.db.reserve(self.g)
        self.db.pause(tid)
        self.now.return_value = self.g.expires_ms
        self.assertRaises(Refused, self.db.resume, tid)
        self.now.return_value = 1000
        self.assertRaises(Refused, self.db.paused, self.g)
        self.assertRaises(Refused, self.db.progress, self.g, 1)
        state = self.db.inspect(tid)
        self.assertEqual(state["state"], "expired")
        self.assertFalse(state["paused"])

    def test_revoke_while_paused_is_terminal(self):
        tid = self.g.transfer_id
        self.db.issue(self.g)
        self.db.reserve(self.g)
        self.db.pause(tid)
        self.db.progress(self.g, 3)
        Ledger(self.path).revoke(tid)
        self.assertRaises(Refused, self.db.resume, tid)
        self.assertRaises(Refused, self.db.progress, self.g, 4)
        self.assertRaises(Refused, self.db.paused, self.g)
        state = self.db.inspect(tid)
        self.assertEqual(state["state"], "revoked")
        self.assertFalse(state["paused"])
        self.assertEqual(state["received_bytes"], 3)

    def test_publication_separate_from_completion(self):
        tid = self.g.transfer_id
        self.db.issue(self.g)
        self.db.reserve(self.g)
        self.db.stage(self.g, "private", "/private", "/dest")
        state = self.db.inspect(tid)
        self.assertEqual(state["state"], "consumed")
        self.assertEqual(state["received_bytes"], self.g.size)
        self.assertFalse(state["delivered"])
        self.assertNotIn("private", json.dumps(state))
        self.assertRaises(Refused, self.db.pause, tid)
        self.assertRaises(Refused, self.db.progress, self.g, self.g.size)
        self.db.published(tid)
        self.assertTrue(self.db.inspect(tid)["delivered"])


if __name__ == "__main__":
    unittest.main()

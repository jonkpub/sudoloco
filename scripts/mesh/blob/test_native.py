import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from ledger import Ledger, Refused
from run import transfer, publish


class NativeTests(unittest.TestCase):
    def setUp(self):
        self.binary = Path(os.environ.get("CARGO_TARGET_DIR", "target")) / "debug/mesh-blob"
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.src = self.root / "input"
        self.dest = self.root / "output"
        self.db = Ledger(self.root / "db")
        self.src.write_bytes(os.urandom(1024*1024+1))

    def send(self, pin=None):
        return transfer(self.binary, self.db, "one", self.src, self.dest, pin)

    def test_restart_replay(self):
        proof = self.send()
        self.assertEqual(self.src.read_bytes(), self.dest.read_bytes())
        self.assertTrue(proof["delivered"])
        self.db = Ledger(self.root / "db")
        self.dest.unlink()
        self.assertRaises(Refused, self.send)
        self.assertRaises(Refused, publish, self.binary, self.db, "one")
        self.assertFalse(self.dest.exists())

    def test_tampered_receipt(self):
        proof = self.send()
        proof["signature"][0] ^= 1
        result = subprocess.run([self.binary, "verify", self.dest],
                                input=json.dumps(proof).encode(), capture_output=True)
        self.assertNotEqual(result.returncode, 0)

    def test_racing_file_and_recovery(self):
        def race(*args):
            self.dest.write_bytes(b"preserve")
            raise FileExistsError
        with patch("run.os.link", side_effect=race):
            self.assertRaises(FileExistsError, self.send)
        self.assertEqual(self.db.status("one"), "consumed")
        self.dest.write_bytes(b"preserve")
        self.assertRaises(FileExistsError, publish, self.binary, self.db, "one")
        self.assertEqual(self.dest.read_bytes(), b"preserve")
        self.dest.unlink()
        publish(self.binary, Ledger(self.root / "db"), "one")
        self.assertEqual(self.dest.read_bytes(), self.src.read_bytes())

    def test_wrong_pin(self):
        self.assertRaises(Refused, self.send, ("0"*64, self.src.stat().st_size))
        self.assertFalse(self.dest.exists())

    def test_revoke_after_reservation(self):
        original = self.db.active
        def revoke(grant):
            if original(grant):
                Ledger(self.root / "db").revoke("one")
            return original(grant)
        with patch.object(self.db, "active", side_effect=revoke):
            self.assertRaises(Refused, self.send)
        self.assertEqual(self.db.status("one"), "revoked")
        self.assertFalse(self.dest.exists())

    def test_review_rejections(self):
        for reason in ["denied", "changed", "owner", "digest"]:
            def respond(path, plan):
                t = plan["tasks"][0]
                t["status"] = "denied" if reason == "denied" else "completed"
                if reason == "changed":
                    t["input"] += " "
                import hashlib
                t["output"] = "bad" if reason == "digest" else hashlib.sha256(t["input"].encode()).hexdigest()
                plan.update(id="a"*36, events=[dict(type="approved", taskId=t["id"],
                                                    actor="owner" if reason == "owner" else "reviewer")])
                return plan
            with patch("review.request", side_effect=respond):
                with self.assertRaises(Refused):
                    transfer(self.binary, self.db, reason, self.src, self.dest, review=True)
                self.assertEqual(self.db.status(reason), "revoked")
                self.assertFalse(self.dest.exists())

    def test_multi_window_pause_resume(self):
        import threading
        import time
        # Exercise a partial last window beyond the old memory-store limit.
        with self.src.open("ab") as stream:
            for _ in range(32):
                stream.write(os.urandom(1024 * 1024))
        offsets = []
        record = self.db.progress
        paused = threading.Event()
        other = Ledger(self.root / "db")
        def progress(grant, received):
            record(grant, received)
            offsets.append(received)
            if len(offsets) == 1:
                other.pause("one")
                paused.set()
        from concurrent.futures import ThreadPoolExecutor
        with patch.object(self.db, "progress", side_effect=progress), ThreadPoolExecutor(1) as pool:
            job = pool.submit(self.send)
            try:
                if not paused.wait(8):
                    job.result(timeout=1)
                    self.fail("Missing progress")
                time.sleep(.2)
                self.assertFalse(job.done())
                self.assertEqual(other.inspect("one")["received_bytes"], 8388608)
                self.assertTrue(other.inspect("one")["paused"])
            finally:
                if paused.is_set():
                    other.resume("one")
            self.assertTrue(job.result(timeout=25)["delivered"])
        self.assertEqual(offsets, [8388608 * n for n in range(1,5)] + [self.src.stat().st_size])
        self.assertTrue(other.inspect("one")["delivered"])
        import filecmp
        self.assertTrue(filecmp.cmp(self.src, self.dest, shallow=False))

    def test_revoke_after_first_window(self):
        with self.src.open("ab") as stream:
            stream.truncate(10 * 1024 * 1024)
        record = self.db.progress
        def progress(grant, received):
            record(grant, received)
            Ledger(self.root / "db").revoke("one")
        with patch.object(self.db, "progress", side_effect=progress):
            self.assertRaises(Refused, self.send)
        self.assertEqual(self.db.inspect("one")["received_bytes"], 8388608)
        self.assertFalse(self.dest.exists())

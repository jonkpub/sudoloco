import argparse
import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import transfer

SECRET = "s" * 32
DATA = b"SudoLoco demo"
SHA = transfer.digest(DATA)
AT = 1797346800000


def grant(operation="blob.get", **overrides):
    g = {"id": "transfer", "taskId": "task", "source": "mac", "destination": "browser",
         "sha256": SHA, "bytes": len(DATA), "nonce": operation.replace(".", "_"),
         "expiresAt": AT + 5000, "operation": operation}
    g.update(overrides)
    g["signature"] = transfer.sign(SECRET, "workflow", g, "mesh-blob-v1")
    return g


@patch.dict(os.environ, MESH_NODE_SECRET=SECRET)
@patch("transfer.now_ms", return_value=AT)
class Transfer(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = Path(d.name)
        self.args = argparse.Namespace(action="receive", node="browser", peer="mac",
            transfer="transfer", task="task", workflow="workflow", sha256=SHA,
            bytes=len(DATA), ledger=path/"grants.db", file=path/"src.txt", out=path/"dst.txt")
        self.args.file.write_bytes(DATA)

    def test_round_trip_and_replay(self, _):
        self.args.action = "send"
        self.args.node, self.args.peer = "mac", "browser"
        with patch("transfer.post", side_effect=[{"grant": grant("blob.put")},
                                                 {"accepted": True, "status": "ready"}]) as sender:
            transfer.transfer(self.args)
        sent = sender.call_args.args[2]
        self.assertEqual(sent["signature"], transfer.sign(SECRET, "workflow", sent["grant"], "mesh-upload-v1"))
        self.args.action = "receive"
        self.args.node, self.args.peer = "browser", "mac"
        claim = {"grant": grant(), "data": sent["data"]}
        with patch("transfer.post", side_effect=[claim, {"accepted": True, "status": "consumed"}]) as receiver:
            result = transfer.transfer(self.args)
        self.assertEqual(self.args.out.read_bytes(), DATA)
        self.assertEqual(result["status"], "consumed")
        self.assertEqual(receiver.call_args.args[2]["signature"],
                         transfer.sign(SECRET, "workflow", claim["grant"], "mesh-receipt-v1"))
        self.args.out = self.args.out.with_suffix(".replay")
        with patch("transfer.post", return_value=claim), self.assertRaises(transfer.Refused):
            transfer.transfer(self.args)
        self.assertFalse(self.args.out.exists())

    def test_input_pin(self, _):
        self.args.action = "send"
        self.args.file.write_bytes(b"different")
        with patch("transfer.post") as service, self.assertRaises(transfer.Refused):
            transfer.transfer(self.args)
        service.assert_not_called()

    def test_receiver_grant_constraints(self, _):
        bad_mac = grant()
        bad_mac["signature"] = "0" * 64
        for g in [grant("blob.put"), grant(source="other"), grant(destination="other"),
                  grant(expiresAt=AT), grant(id="other"), grant(taskId="other"), bad_mac,
                  grant(unexpected=True), grant(sha256="0"*64)]:
            with self.assertRaises(transfer.Refused):
                transfer.verify(self.args, g, SECRET)

    def test_substituted_data(self, _):
        bad = {"grant":grant(), "data":base64.b64encode(b"Z" * len(DATA)).decode()}
        with patch("transfer.post", return_value=bad) as service, self.assertRaises(transfer.Refused):
            transfer.transfer(self.args)
        self.assertEqual(service.call_count, 1)
        self.assertFalse(self.args.out.exists())

    def test_no_overwrite(self, _):
        self.args.out.write_bytes(b"keep")
        with self.assertRaises(FileExistsError):
            transfer.commit(self.args.out, DATA, AT + 5000)
        self.assertEqual(self.args.out.read_bytes(), b"keep")


if __name__ == "__main__":
    unittest.main()

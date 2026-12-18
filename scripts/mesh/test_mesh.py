import argparse
from concurrent.futures import ThreadPoolExecutor
import copy
import hashlib
import hmac
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import mesh
import opencode_codex

KEY = "a" * 32
NOW = 1797346800000


def claim():
    payload = ["workflow", "task", "linux", "sha256", "café\n🫧", "nonce", NOW + 100000]
    signature = hmac.digest(KEY.encode(), mesh.compact(payload).encode(), "sha256").hex()
    return {"workflowId": "workflow", "task": {"id": "task", "node": "linux",
            "operation": "sha256", "approval": True, "input": payload[4], "status": "running"},
            "grant": {"nonce": "nonce", "expiresAt": payload[6], "signature": signature}}


class Node(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.args = argparse.Namespace(workflow="workflow", node="linux", expect_sha256=None,
                                       ledger=Path(d.name) / "ledger.db")

    def test_signature_scope_and_ttl(self):
        mesh.verify(claim(), "linux", "workflow", KEY, NOW)
        for node, workflow, key, now in [
            ("browser", "workflow", KEY, NOW), ("linux", "other", KEY, NOW),
            ("linux", "workflow", "b" * 32, NOW), ("linux", "workflow", KEY, NOW + 100000),
            ("linux", "workflow", KEY, NOW - 100000),
        ]:
            with self.assertRaises(mesh.Refused):
                mesh.verify(claim(), node, workflow, key, now)

    def test_tampering(self):
        for area, fields in {
            "task": dict(id="different", approval=False, operation="shell", input="altered", status="queued"),
            "grant": dict(nonce="other", signature="0" * 64, expiresAt=NOW + 2),
        }.items():
            for key, value in fields.items():
                altered = claim()
                altered[area][key] = value
                with self.assertRaises(mesh.Refused):
                    mesh.verify(altered, "linux", "workflow", KEY, NOW)

    def test_concurrent_reservation(self):
        def attempt(_):
            try:
                mesh.reserve(self.args.ledger, claim()["grant"], NOW)
                return True
            except mesh.Refused:
                return False

        with ThreadPoolExecutor(max_workers=5) as pool:
            self.assertEqual(sum(pool.map(attempt, range(12))), 1)
        self.assertFalse(attempt(None))

    @patch.dict(os.environ, MESH_NODE_SECRET=KEY)
    @patch("mesh.now_ms", return_value=NOW)
    def test_pull(self, _):
        with patch("mesh.post", side_effect=[claim(), {"accepted": True}]) as post:
            result = mesh.pull(self.args)
            digest = hashlib.sha256(claim()["task"]["input"].encode()).hexdigest()
            self.assertEqual(digest, result["output"])
            self.assertEqual(post.call_args.args[2]["output"], digest)
        with patch("mesh.post", return_value=claim()) as post, self.assertRaises(mesh.Refused):
            mesh.pull(self.args)
        self.assertEqual(post.call_count, 1)

    @patch.dict(os.environ, MESH_NODE_SECRET=KEY)
    @patch("mesh.now_ms", return_value=NOW)
    def test_mismatch(self, _):
        self.args.expect_sha256 = "0" * 64
        with patch("mesh.post", side_effect=[claim(), {"accepted": True}]) as post:
            with self.assertRaises(mesh.Refused):
                mesh.pull(self.args)
            self.assertFalse(post.call_args.args[2]["ok"])
            self.assertNotIn("output", post.call_args.args[2])

    def test_no_external_http_or_redirect(self):
        for url in ["http://example.com", "https://user:password@example.com", "https://example.com/?query"]:
            with patch.dict(os.environ, MESH_URL=url), self.assertRaises(mesh.Refused):
                mesh.post(KEY, "/claim", {})
        with self.assertRaises(mesh.Refused):
            mesh.NoRedirect().redirect_request()


class Planner(unittest.TestCase):
    def test_planner_boundaries(self):
        data = {"tasks": [{"node": "edge", "title": "Baseline", "dependsOn": []},
                          {"node": "linux", "title": "Verify", "dependsOn": ["edge"]}]}

        def build(proposal):
            return mesh.plan("check", ["edge", "linux"], "agent", "abc", proposal)
        plan = build(data)
        self.assertEqual(plan["tasks"][1]["operation"], "sha256")
        self.assertTrue(plan["tasks"][1]["approval"])
        for change in [dict(operation="shell"), dict(approval=False), dict(node="unlisted"),
                       dict(input="other"), dict(dependsOn=["linux"]), dict(dependsOn=["edge", "edge"])]:
            altered = copy.deepcopy(data)
            altered["tasks"][1].update(change)
            with self.assertRaises(mesh.Refused):
                build(altered)

    @patch.dict(os.environ, MESH_OWNER=KEY, MESH_NODE_SECRET=KEY, PRIVATE_KEY=KEY)
    def test_custom_cli(self):
        script = '''
import json, sys, os
assert "MESH_OWNER" not in os.environ and "PRIVATE_KEY" not in os.environ
assert sys.stdin.read() == "safe text"
print(json.dumps({"tasks":[]}))
'''
        args = argparse.Namespace(agent="test", model=None, argv=json.dumps([sys.executable, "-c", script]))
        self.assertEqual(mesh.invoke(args, "safe text"), {"tasks": []})

    def test_provider_binding(self):
        import urllib.request
        from urllib.error import HTTPError

        def send(config):
            options = config["provider"]["local"]["options"]

            def post(prompt):
                req = urllib.request.Request(options["baseURL"] + "/chat/completions",
                     headers={"Authorization": "Bearer " + options["apiKey"]},
                     data=json.dumps({"model": "planner", "messages": [
                        {"role": "user", "content": prompt}]}).encode())
                with urllib.request.urlopen(req, timeout=2) as response:
                    return response.read()
            with self.assertRaises(HTTPError) as exc:
                post("untrusted")
            exc.exception.close()
            self.assertIn(b"tasks", post("approved"))
            with self.assertRaises(HTTPError) as exc:
                post("approved")
            exc.exception.close()
        opencode_codex.run("approved", lambda _: {"tasks": []}, send)


if __name__ == "__main__":
    unittest.main()

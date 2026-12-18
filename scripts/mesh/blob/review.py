"""Ask the existing preview reviewer to authorize one exact local transfer."""
import hashlib
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

from ledger import Refused


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise Refused("Coordinator redirect")


def request(path, plan=None):
    origin = os.environ["MESH_URL"].rstrip("/")
    url = urllib.parse.urlsplit(origin)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.path or url.query or url.fragment):
        raise Refused("Expected HTTPS coordinator origin")
    req = urllib.request.Request(origin + "/v1/workflows" + path,
        data=None if plan is None else json.dumps(plan).encode(),
        headers={"Authorization": "Bearer " + os.environ["MESH_OWNER"],
                 "Content-Type": "application/json", "User-Agent": "SudoLoco-Mesh/0.1"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=8) as response:
        return json.loads(response.read(262144))


def authorize(manifest, active, tracker=None):
    scope = json.loads(manifest)
    task = {"id": "release", "node": "edge", "operation": "sha256",
            "title": f"Authorize one local iroh transfer to {scope['target']} of {scope['size']} bytes and hash its manifest",
            "approval": True, "input": manifest, "dependsOn": []}
    plan = {"agent": "mesh-blob", "objective":
            "Approve to release this file once between two local processes. "
            "Completion here confirms manifest review only. Check the launcher for delivery.",
            "tasks": [task]}
    if tracker:
        task["node"] = "mac"
        plan["objective"] = ("Authorize one local iroh transfer. Cancel before final confirmation to stop it. "
                             "Completion confirms a verified receipt. Local publication is separate.")
    workflow = request("", plan)
    wid = workflow["id"]
    if not re.fullmatch(r"[a-z0-9-]{36}", wid):
        raise Refused("Unexpected workflow ID")
    print(f"Review transfer in Tasks: {wid}", file=sys.stderr, flush=True)
    while active():
        if (workflow["id"] != wid or workflow["objective"] != plan["objective"]
                or len(workflow["tasks"]) != 1 or any(
                    workflow["tasks"][0].get(k) != v for k, v in task.items())):
            raise Refused("Scope changed")
        events = workflow["events"]
        if any(e["type"] in ("input_changed", "approval_invalidated") for e in events):
            raise Refused("Request revised")
        state = workflow["tasks"][0]
        if tracker and state["status"] == "queued":
            approvals = [e for e in events if e["type"] == "approved"]
            if (len(approvals) != 1 or approvals[0]["actor"] != "reviewer"
                    or approvals[0]["taskId"] != task["id"] or not active()):
                raise Refused("Missing reviewer")
            tracker.claim(wid)
            return wid
        if state["status"] == "completed" and tracker:
            raise Refused("Mac task already executed")
        if state["status"] == "completed":
            approvals = [e for e in events if e["type"] == "approved"]
            if (len(approvals) == 1 and approvals[0]["actor"] == "reviewer"
                    and approvals[0]["taskId"] == task["id"]
                    and state["output"] == hashlib.sha256(manifest.encode()).hexdigest()
                    and active()):
                return wid
            raise Refused("Missing reviewer or manifest mismatch")
        if state["status"] not in ("approval", "queued", "running"):
            raise Refused("Transfer declined or cancelled")
        time.sleep(1.5)
        workflow = request("/" + wid)
    raise Refused("Grant inactive")


class MacReview:
    """Hold a real Mac task open until the receipt is verified."""

    def __init__(self, manifest, ledger):
        from pathlib import Path
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        import mesh
        self.mesh = mesh
        self.key = os.environ["MESH_NODE_SECRET"]
        self.manifest = manifest
        self.ledger = Path(ledger)
        self.grant = None
        self.last_report = -1
        self.last_check = 0

    def claim(self, wid):
        self.wid = wid
        result = self.mesh.post(self.key, "/v1/nodes/mac/claim", {"workflowId": wid})
        now = self.mesh.now_ms()
        self.mesh.verify(result, "mac", wid, self.key, now)
        if result["task"]["input"] != self.manifest or result["task"]["id"] != "release":
            raise Refused("Unexpected Mac task")
        self.mesh.reserve(self.ledger, result["grant"], now)
        self.grant = result["grant"]
        self.report("Manifest verified. Starting local iroh transfer.")

    def current(self):
        w = request("/" + self.wid)
        t = w["tasks"][0]
        if (w["id"] != self.wid or t["id"] != "release" or t["input"] != self.manifest
                or t["status"] != "running" or t["expiresAt"] != self.grant["expiresAt"]
                or self.mesh.now_ms() >= self.grant["expiresAt"]):
            raise Refused("Mac transfer cancelled or expired")
        self.last_check = time.monotonic()
        return w

    def report(self, text):
        w = self.current()
        request("/" + self.wid + "/tasks/release/comment",
                {"revision": w["revision"], "comment": text})

    def checkpoint(self, received, size):
        percent = received * 100 // size
        if percent == 100 or percent >= self.last_report + 10:
            self.report(f"{percent}% received · {received} of {size} bytes. Verification pending.")
            self.last_report = percent
        elif time.monotonic() - self.last_check > 2:
            self.current()

    def finish(self, ok):
        body = {"workflowId": self.wid, "grant": self.grant, "ok": ok}
        if ok:
            body["output"] = hashlib.sha256(self.manifest.encode()).hexdigest()
        result = self.mesh.post(self.key, "/v1/nodes/mac/complete", body)
        if result.get("accepted") is not True:
            raise Refused("Missing Mac acknowledgement")
        self.grant = None

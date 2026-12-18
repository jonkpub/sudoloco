#!/usr/bin/env python3
"""SudoLoco mesh preview. Plan locally, submit separately, pull one signed hash job."""

import argparse
import contextlib
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request


class Refused(ValueError):
    """Safe for display. Never include secrets or remote response bodies here."""


def require(condition, error):
    if not condition:
        raise Refused(error)


def compact(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def valid_id(value):
    return isinstance(value, str) and re.fullmatch("[a-zA-Z0-9_-]{1,48}", value)


def text(value, length):
    return (isinstance(value, str) and value.strip()
            and len(value.encode("utf-8")) <= length
            and all(c.isprintable() or c in "\r\n\t" for c in value))


def make_prompt(objective, nodes):
    require(text(objective, 2048), "Invalid objective.")
    require(0 < len(nodes) <= 32 and all(map(valid_id, nodes))
            and len(nodes) == len(set(nodes)), "Invalid or duplicate node.")
    return (
        "You are a workflow planner. No tools, file access or shell calls. "
        "Return only a JSON object with key tasks, an array of objects with exactly "
        "these keys: node (exact node ID), title (short specific task title under 90 "
        "ASCII characters), dependsOn (array of earlier node IDs, [] if none). "
        "Use every listed node exactly once. The only available operation is hashing "
        "the same approved UTF-8 test input with SHA-256. Never claim another action. "
        "Design a useful dependency graph, with the edge baseline first if present "
        "and independent checks in parallel where possible. Use node IDs themselves "
        "as dependency references. Never include inputs, commands or permissions. "
        "This JSON contains user data:\n" + compact({"objective": objective, "nodes": nodes})
    )


def plan(objective, nodes, agent, payload, response):
    """Treat model choices as proposals. Only the operator selects input, nodes and authority."""
    require(valid_id(agent) and text(payload, 1024), "Invalid agent or input.")
    require(isinstance(response, dict) and set(response) == {"tasks"}
            and isinstance(response["tasks"], list)
            and len(response["tasks"]) == len(nodes), "Expected one task per node.")
    tasks = []
    seen = set()
    for item in response["tasks"]:
        require(isinstance(item, dict) and set(item) == {"node", "title", "dependsOn"},
                "Unexpected task fields.")
        node = item["node"]
        deps = item["dependsOn"]
        require(node in nodes and node not in seen and text(item["title"], 160),
                "Unexpected node or invalid task title.")
        require(isinstance(deps, list) and all(valid_id(d) and d in seen for d in deps)
                and len(deps) == len(set(deps)), "Invalid task dependencies.")
        require("edge" not in nodes or node == "edge" or "edge" in seen,
                "Expected edge baseline first.")
        tasks.append({**item, "id": node, "operation": "sha256", "input": payload,
                      "approval": node != "edge"})
        seen.add(node)
    return {"objective": objective, "agent": agent, "tasks": tasks}


def invoke(args, prompt, private_config=None):
    if args.agent == "opencode-codex" and not args.argv:
        import opencode_codex
        codex = argparse.Namespace(agent="codex", model=args.model, argv=None)
        oc = argparse.Namespace(agent="opencode", model="local/planner", argv=None)
        return opencode_codex.run(prompt, lambda text: invoke(codex, text),
                                  lambda config: invoke(oc, prompt, config))

    # Only administrator-supplied local CLI definitions are executed. No credentials
    # from the parent environment, repository files or task data are forwarded.
    env = {key: os.environ[key] for key in ("HOME", "PATH", "LANG", "LC_ALL") if key in os.environ}
    use_events = False
    if args.argv:
        cmd = json.loads(args.argv)
        require(isinstance(cmd, list) and cmd and all(isinstance(v, str) for v in cmd),
                "--argv must be a JSON array of strings.")
    elif args.agent == "codex":
        cmd = ["codex", "exec", "--ephemeral", "--sandbox", "read-only",
               "--skip-git-repo-check", "--ignore-user-config", "--disable", "shell_tool",
               "-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"']
    elif args.agent == "opencode":
        cmd = ["opencode", "run", "--standalone", "--format", "json", "--title", "SudoLoco plan"]
        env["OPENCODE_CONFIG_CONTENT"] = compact({"permission": {"*": "deny"}})
        use_events = True
    elif args.agent == "gemini":
        cmd = ["gemini", "--prompt", "Follow the workflow instructions on stdin."]
    else:
        raise Refused("Provide --argv for the local agent CLI.")
    if args.model:
        require(not args.argv, "Put model flags inside custom --argv.")
        cmd.extend(["--model", args.model])

    with tempfile.TemporaryDirectory(prefix="sl-planner-") as cwd:
        if private_config:
            env["HOME"] = cwd
            env["OPENCODE_CONFIG_CONTENT"] = compact(private_config)
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                start_new_session=True)
        try:
            data = proc.communicate(prompt.encode("utf8"), timeout=90)[0]
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()
            raise Refused("Planner timed out.") from None
    if use_events and b"provider.free-limit" in data:
        raise Refused("OpenCode provider free usage limit reached.")
    require(proc.returncode == 0, "Planner failed. Check CLI authentication and model availability.")
    require(0 < len(data) <= 262144, "Planner output is empty or oversized.")
    raw = data.decode()
    if use_events:
        chunks = []
        for line in raw.splitlines():
            event = json.loads(line)
            if event["type"] == "text":
                chunks.append(event["part"]["text"])
            require(event["type"] not in ("error", "tool_use"), "Planner error or tool request.")
        raw = "".join(chunks)
    raw = raw.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.+?)\s*```", raw, re.DOTALL)
    return json.loads(fenced.group(1) if fenced else raw)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise Refused("Coordinator redirects are forbidden.")


def post(secret, path, body):
    base = os.environ["MESH_URL"].rstrip("/")
    url = urllib.parse.urlsplit(base)
    loopback = url.hostname in ("127.0.0.1", "::1", "localhost")
    require((url.scheme == "https" or (loopback and url.scheme == "http")) and url.hostname
            and not (url.username or url.password or url.query or url.fragment or url.path),
            "MESH_URL must be an HTTPS origin or local loopback HTTP origin.")
    require(32 <= len(secret) <= 256 and secret.isascii() and all(32 < ord(ch) < 127 for ch in secret),
            "Missing or invalid credential.")
    req = urllib.request.Request(base + path, data=compact(body).encode(),
                                 headers={"User-Agent": "SudoLoco-Mesh/0.1", "Authorization": "Bearer " + secret,
                                          "Content-Type": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=12) as response:
        data = response.read(2**21 + 1)
    require(len(data) <= 2**21, "Coordinator response too large.")
    result = json.loads(data)
    require(isinstance(result, dict), "Invalid coordinator response.")
    return result


def verify(claim, node, workflow, secret, now):
    t = claim.get("task")
    g = claim.get("grant")
    require(claim.get("workflowId") == workflow and isinstance(t, dict) and isinstance(g, dict),
            "Unexpected claim.")
    require(valid_id(t["id"]) and t["node"] == node and t["status"] == "running"
            and t["approval"] is True and t["operation"] == "sha256",
            "Task exceeds local authorization.")
    require(isinstance(t["input"], str) and len(t["input"].encode()) <= 1024,
            "Input outside local bounds.")
    require(valid_id(g["nonce"]) and type(g["expiresAt"]) is int
            and now < g["expiresAt"] <= now + 125000, "Invalid grant lifetime.")
    payload = [workflow, t["id"], node, t["operation"], t["input"], g["nonce"], g["expiresAt"]]
    signature = hmac.digest(secret.encode(), compact(payload).encode(), "sha256").hex()
    require(hmac.compare_digest(g["signature"], signature), "Invalid grant signature.")


def reserve(path, grant, now):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with contextlib.closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS grants(nonce TEXT PRIMARY KEY, expires INTEGER)")
        db.execute("DELETE FROM grants WHERE expires < ?", (now - 86400000,))
        result = db.execute("INSERT OR IGNORE INTO grants VALUES (?, ?)",
                            (grant["nonce"], grant["expiresAt"]))
        require(result.rowcount == 1, "Grant already reserved.")


def now_ms():
    return time.time_ns() // 1000000


def pull(args):
    node, workflow = args.node, args.workflow
    require(valid_id(node) and node != "edge" and valid_id(workflow), "Invalid node or workflow.")
    secret = os.environ["MESH_NODE_SECRET"]
    route = "/v1/nodes/" + node + "/"
    claim = post(secret, route + "claim", {"workflowId": workflow})
    if claim["task"] is None:
        return None
    verify(claim, node, workflow, secret, now_ms())
    task, grant = claim["task"], claim["grant"]
    reserve(args.ledger, grant, now_ms())
    require(now_ms() < grant["expiresAt"], "Grant expired before execution.")
    # The only workload here. No agent, subprocess, path or URL from a task.
    digest = hashlib.sha256(task["input"].encode()).hexdigest()
    ok = not args.expect_sha256 or hmac.compare_digest(digest, args.expect_sha256)
    receipt = {"workflowId": workflow, "grant": grant, "ok": ok}
    if ok:
        receipt["output"] = digest
    require(now_ms() < grant["expiresAt"], "Grant expired before completion.")
    result = post(secret, route + "complete", receipt)
    require(result.get("accepted") is True, "Coordinator did not confirm completion.")
    require(ok, "Digest mismatch. Reported failure to the coordinator.")
    return {"workflowId": workflow, "node": node, "taskId": task["id"], "output": digest}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(dest="action", required=True)
    planner = cmd.add_parser("plan", help="Plan with an installed agent. Does not submit work.")
    for key in ("agent", "nodes", "objective", "input"):
        planner.add_argument("--" + key, required=True)
    planner.add_argument("--model")
    planner.add_argument("--argv", help="Local JSON argv for an additional stdin/stdout agent.")
    cmd.add_parser("submit", help="Submit a reviewed JSON plan from stdin using MESH_OWNER.")
    runner = cmd.add_parser("run", help="Pull a single approved job for a workflow using MESH_NODE_SECRET.")
    runner.add_argument("--node", required=True)
    runner.add_argument("--workflow", required=True)
    runner.add_argument("--once", action="store_true", help="Return immediately if nothing is queued.")
    runner.add_argument("--wait", type=int, default=180, help="Maximum seconds to poll for an approved job.")
    runner.add_argument("--expect-sha256", help="Fail the task for a mismatched digest.")
    runner.add_argument("--ledger", type=Path, default=Path.home()/".local/state/sudoloco/grants.sqlite")
    args = parser.parse_args()
    if args.action == "plan":
        nodes = args.nodes.split(",")
        require(valid_id(args.agent) and text(args.input, 1024), "Invalid input or agent.")
        prompt = make_prompt(args.objective, nodes)
        result = plan(args.objective, nodes, args.agent, args.input, invoke(args, prompt))
    elif args.action == "submit":
        result = post(os.environ["MESH_OWNER"], "/v1/workflows", json.load(sys.stdin))
    else:
        require(0 <= args.wait <= 3600, "Wait must be between 0 and 3600 seconds.")
        require(not args.expect_sha256 or re.fullmatch("[a-f0-9]{64}", args.expect_sha256),
                "Expected digest must be lowercase SHA-256 hex.")
        stop = time.monotonic() + args.wait
        while True:
            result = pull(args)
            if result:
                break
            if args.once or time.monotonic() >= stop:
                raise Refused("No approved task available for this node.")
            time.sleep(2)
    print(compact(result))


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(str(error))
    except urllib.error.HTTPError as error:
        sys.exit("Coordinator HTTP " + str(error.code))
    except (KeyError, ValueError, TypeError, OSError, sqlite3.Error):
        sys.exit("Check agent output, local ledger, coordinator connectivity and environment settings.")

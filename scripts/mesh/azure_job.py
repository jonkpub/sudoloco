#!/usr/bin/env python3
"""Preview or run exactly one independent, temporary Azure Container Apps job."""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from urllib.parse import urlsplit
import zlib

from mesh import compact, Refused, require, valid_id

API = "?api-version=2025-07-01"
ARM = "https://management.azure.com"
# Official python:3.12-slim-bookworm multi-platform manifest.
IMAGE = "docker.io/library/python@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64"
ENV_ID = re.compile(r"(/subscriptions/[a-f\d-]{36}/resourceGroups/[a-z0-9_.()-]{1,90}"
                    r"/providers/Microsoft.App)/managedEnvironments/[a-z0-9-]{1,64}", re.I)


def arm(method, path, body=None):
    # Pass payload over stdin. Never print Azure tokens or server errors.
    cmd = ["az", "rest", "--only-show-errors", "--method", method,
           "--url", ARM + path + API, "--output", "json"]
    if body is not None:
        cmd.extend(["--body", "@-"])
    env = {k: v for k, v in os.environ.items() if not k.startswith("MESH_")}
    env.update(AZURE_CORE_COLLECT_TELEMETRY="no", AZURE_EXTENSION_USE_DYNAMIC_INSTALL="no")
    p = subprocess.run(cmd, env=env, input=compact(body).encode() if body is not None else b"",
                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    require(p.returncode == 0, "Azure " + method + " failed. Check CLI access and resource policy.")
    return json.loads(p.stdout) if p.stdout.strip() else {}


def origin():
    address = os.environ["MESH_URL"].rstrip("/")
    u = urlsplit(address)
    require(u.scheme == "https" and u.hostname and not (u.path or u.fragment or u.query
            or u.username or u.password), "Expected externally reachable HTTPS origin.")
    return address


def spec(environment, marker, workflow, node, key):
    require(valid_id(node) and node != "edge" and valid_id(workflow), "Invalid node or workflow.")
    require(re.fullmatch("[!-~]{32,256}", key), "Invalid node key.")
    source = Path(__file__).with_name("mesh.py").read_bytes()
    code = base64.b64encode(zlib.compress(source)).decode()
    launcher = "import base64,zlib;exec(zlib.decompress(base64.b64decode('" + code + "')))"
    # No installer, shell, identity, public endpoint or cloud credentials in the job.
    container = {
        "name": "digest", "image": IMAGE,
        "command": ["python3", "-I", "-B", "-c"],
        "args": [launcher, "run", "--workflow", workflow, "--node", node,
                 "--once", "--ledger", "/tmp/grants.sqlite"],
        "env": [{"name": "MESH_NODE_SECRET", "secretRef": "mesh-key"},
                {"name": "MESH_URL", "value": origin()}],
        "resources": {"cpu": 0.25, "memory": "0.5Gi"},
    }
    return {"location": environment["location"], "tags": {"sl-owner": marker},
            "properties": {
                "environmentId": environment["id"], "workloadProfileName": "Consumption",
                "configuration": {
                    "triggerType": "Manual", "replicaTimeout": 60, "replicaRetryLimit": 0,
                    "manualTriggerConfig": {"parallelism": 1, "replicaCompletionCount": 1},
                    "secrets": [{"name": "mesh-key", "value": key}]},
                "template": {"containers": [container]}}}


def wait(fn, seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        result = fn()
        if result:
            return result
        time.sleep(3)
    raise Refused("Azure polling deadline reached.")


def run(args):
    env_id = os.environ["AZURE_ENVIRONMENT_ID"]
    match = ENV_ID.fullmatch(env_id)
    require(match, "Expected a complete Azure managed environment resource ID.")
    environment = arm("GET", env_id)
    require(environment["id"].casefold() == env_id.casefold(), "Environment mismatch.")
    profiles = environment["properties"].get("workloadProfiles", [])
    require(any(p["name"] == "Consumption" and p["workloadProfileType"] == "Consumption"
                for p in profiles), "Consumption profile unavailable.")
    marker = secrets.token_hex(16)
    name = "sl-hash-" + marker[:20]
    jobs = match[1] + "/jobs"
    path = jobs + "/" + name
    body = spec(environment, marker, args.workflow, args.node,
                os.environ["MESH_NODE_SECRET"] if args.execute else "x" * 32)
    print("Consumption CPU 0.25, memory 0.5 GiB, 60s deadline, one replica, no retries.")
    print("Uses your subscription. Compute, logging and network charges are possible.")
    if not args.execute:
        print("Preview complete. No job created.")
        return

    def find():
        page = arm("GET", jobs)
        require(not page.get("nextLink"), "Job list paginated. Cannot establish ownership.")
        return next((j for j in page["value"] if j["name"] == name), None)

    def owned():
        job = find()
        if job is None:
            return None
        require(job.get("tags", {}).get("sl-owner") == marker, "Job ownership mismatch.")
        return job

    def ready():
        job = owned()
        if not job:
            return False
        status = job["properties"]["provisioningState"]
        require(status not in ("Failed", "Canceled"), "Azure provisioning failed.")
        return status == "Succeeded"

    def done():
        items = arm("GET", path + "/executions")["value"]
        require(len(items) <= 1, "Unexpected additional execution.")
        if not items:
            return False
        status = items[0]["properties"]["status"]
        require(status not in ("Failed", "Stopped", "Degraded"), "Hash job failed.")
        return status == "Succeeded"

    require(find() is None, "Unexpected Azure job name collision.")
    print("Temporary job", name, flush=True)
    try:
        arm("PUT", path, body)
        wait(ready, 150)
        arm("POST", path + "/start")
        wait(done, 150)
        print("Task completed.")
    finally:
        try:
            if wait(owned, 30):
                arm("DELETE", path)
                wait(lambda: not owned(), 150)
            print("Removed temporary job.")
        except Exception:
            raise Refused("Cleanup unconfirmed. Inspect temporary job " + name + ".") from None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workflow", required=True)
    parser.add_argument("--node", default="azure")
    parser.add_argument("--execute", action="store_true", help="Create and run job. May incur charges.")
    try:
        run(parser.parse_args())
    except Refused as error:
        sys.exit(str(error))
    except (KeyError, TypeError, ValueError, subprocess.SubprocessError, OSError):
        sys.exit("Check az CLI, AZURE_ENVIRONMENT_ID, MESH_URL and MESH_NODE_SECRET.")

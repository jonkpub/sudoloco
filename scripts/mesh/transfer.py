#!/usr/bin/env python3
"""Push or receive one approved public test artifact through the coordinator."""

import argparse
import base64
import binascii
import hashlib
import hmac
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import tempfile
import urllib.error

from mesh import compact, now_ms, post, Refused, require, reserve, valid_id


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sign(secret, workflow, grant, domain):
    fields = ["id", "taskId", "source", "destination", "sha256", "bytes", "nonce", "expiresAt", "operation"]
    payload = [domain, workflow] + [grant[key] for key in fields]
    return hmac.digest(secret.encode(), compact(payload).encode(), "sha256").hex()


def verify(args, grant, secret):
    sending = args.action == "send"
    fields = {"id", "taskId", "source", "destination", "sha256", "bytes", "nonce",
              "expiresAt", "operation", "signature"}
    require(isinstance(grant, dict) and set(grant) == fields and grant["id"] == args.transfer
            and grant["taskId"] == args.task
            and grant["source"] == (args.node if sending else args.peer)
            and grant["destination"] == (args.peer if sending else args.node)
            and grant["operation"] == ("blob.put" if sending else "blob.get")
            and grant["sha256"] == args.sha256
            and type(grant["bytes"]) is int and grant["bytes"] == args.bytes
            and valid_id(grant["nonce"]), "Transfer outside authorized scope.")
    require(hmac.compare_digest(sign(secret, args.workflow, grant, "mesh-blob-v1"),
                                grant["signature"]), "Invalid transfer grant.")
    now = now_ms()
    require(type(grant["expiresAt"]) is int and now < grant["expiresAt"] <= now + 305000,
            "Invalid transfer lifetime.")


def read_local(args):
    with os.fdopen(os.open(args.file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as src:
        require(stat.S_ISREG(os.fstat(src.fileno()).st_mode), "Expected a local regular file.")
        data = src.read(args.bytes + 1)
    require(len(data) == args.bytes and digest(data) == args.sha256, "Local artifact mismatch.")
    return data


def commit(path, data, deadline):
    # Only a user-supplied path can receive the bytes. Publish without replacing
    # an existing file, even when another writer races the initial path check.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            require(tmp.read_bytes() == data, "Storage verification failed.")
            require(now_ms() < deadline, "Grant expired before local commit.")
            os.link(tmp, path)
            parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
        finally:
            tmp.unlink(missing_ok=True)


def transfer(args):
    require(all(valid_id(getattr(args, field)) for field in
                ("node", "peer", "workflow", "task", "transfer")) and args.node != args.peer,
            "Invalid transfer identifiers.")
    require(1 <= args.bytes <= 32768 and re.fullmatch("[a-f0-9]{64}", args.sha256),
            "Expected public artifact size and lowercase SHA-256.")
    sending = args.action == "send"
    if sending:
        data = read_local(args)
    else:
        require(args.out.parent.is_dir() and not os.path.lexists(args.out),
                "Choose a new local file in an existing directory.")
    secret = os.environ["MESH_NODE_SECRET"]
    route = "/v1/nodes/" + args.node + "/transfer/"
    body = {"workflowId": args.workflow, "transferId": args.transfer}
    response = post(secret, route + ("offer" if sending else "claim"), body)
    grant = response["grant"]
    verify(args, grant, secret)
    if not sending:
        require(isinstance(response["data"], str)
                and len(response["data"]) == 4 * ((args.bytes + 2) // 3), "Wrong data length.")
        data = base64.b64decode(response["data"], validate=True)
        require(len(data) == args.bytes and digest(data) == args.sha256
                and base64.b64encode(data).decode() == response["data"],
                "Received artifact mismatch.")
    reserve(args.ledger, grant, now_ms())
    if not sending:
        commit(args.out, data, grant["expiresAt"])
    domain = "mesh-upload-v1" if sending else "mesh-receipt-v1"
    result = {**body, "grant": grant, "signature": sign(secret, args.workflow, grant, domain)}
    if sending:
        result["data"] = base64.b64encode(data).decode()
    else:
        result["sha256"] = digest(data)
    require(now_ms() < grant["expiresAt"], "Grant expired before confirmation.")
    accepted = post(secret, route + ("upload" if sending else "receipt"), result)
    require(accepted.get("accepted") is True
            and accepted.get("status") == ("ready" if sending else "consumed"),
            "Missing coordinator acknowledgement.")
    return {**body, "sha256": digest(data), "bytes": len(data),
            "status": accepted["status"], "signature": result["signature"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, path in (("send", "--file"), ("receive", "--out")):
        sub = commands.add_parser(action)
        for key in ("node", "peer", "workflow", "task", "transfer", "sha256"):
            sub.add_argument("--" + key, required=True)
        sub.add_argument("--bytes", type=int, required=True)
        sub.add_argument(path, type=Path, required=True)
        sub.add_argument("--ledger", type=Path, default=Path.home()/".local/state/sudoloco/grants.sqlite")
    print(compact(transfer(parser.parse_args())))


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(str(error))
    except urllib.error.HTTPError as error:
        sys.exit("Coordinator HTTP " + str(error.code))
    except (KeyError, TypeError, ValueError, binascii.Error, OSError, sqlite3.Error):
        sys.exit("Transfer failed. Check file state, credential settings and coordinator status.")

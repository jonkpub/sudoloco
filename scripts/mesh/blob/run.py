"""Trusted local launcher. Only grant metadata and signatures cross the pipes."""
from review import authorize, MacReview
import argparse
import hashlib
from dataclasses import asdict
import json
import os
from pathlib import Path
import select
import subprocess
import tempfile
import time

from ledger import Grant, Ledger, Refused


def receive(child, active, deadline):
    message = bytearray()
    while active() and time.monotonic() < deadline:
        if select.select([child.stdout], [], [], .05)[0]:
            block = os.read(child.stdout.fileno(), 4096)
            message.extend(block)
            if not block or len(message) > 4096:
                raise RuntimeError("Invalid endpoint response")
            if message.endswith(b"\n"):
                return message.strip()
            continue
    raise Refused("Transfer revoked, expired or timed out")


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(binary, db, transfer_id):
    proof, staged, dest, delivered = db.delivery(transfer_id)
    if delivered:
        raise Refused("Already published")
    pending, destination = Path(staged), Path(dest)
    subprocess.run([binary, "verify", pending], input=proof.encode(), check=True, env={})
    try:
        os.link(pending, destination)
    except FileExistsError:
        if destination.is_symlink() or not pending.samefile(destination):
            raise
    sync_dir(destination.parent)
    db.published(transfer_id)
    pending.unlink(missing_ok=True)
    pending.parent.rmdir()
    return dict(json.loads(proof), state="consumed", delivered=True)


def transfer(binary, db, transfer_id, source, destination, expected=None, review=False, guest_assets=None, track_mac=False):
    if os.path.lexists(destination):
        raise FileExistsError(destination)
    deadline = time.monotonic() + 120
    children = []
    destination = destination.absolute()
    stage = Path(tempfile.mkdtemp(dir=destination.parent))
    spent = False
    reserved = False
    tracker = None
    try:
        pending = Path(stage) / "received"
        stores = tempfile.TemporaryDirectory(dir=stage)
        try:
            for role, path in [("source", source), ("destination", pending)]:
                children.append(subprocess.Popen([binary, role, path], stdin=subprocess.PIPE,
                                                 stdout=subprocess.PIPE, bufsize=0, env={"TMPDIR": stores.name}))
            sender, receiver = children
            src, dst = [json.loads(receive(p, lambda: True, deadline)) for p in children]
            grant = Grant(transfer_id, src["id"], dst["id"], src["hash"], src["size"],
                          time.time_ns() // 1_000_000 + 90000)
            if expected is not None and expected != (grant.blake3, grant.size):
                raise Refused("Source does not match pinned artifact")
            if guest_assets and grant.size > 8388608:
                raise Refused("Unkernel preview supports up to 8 MiB")
            db.issue(grant)
            db.reserve(grant)
            reserved = True
            def active():
                return db.active(grant)
            manifest = json.dumps(dict(asdict(grant), port=src["port"],
                                       target="unkernel" if guest_assets else "native"), sort_keys=True)
            if track_mac:
                tracker = MacReview(manifest, db.path)
            workflow = authorize(manifest, active, tracker) if review or tracker else None
            for p in children:
                if not active():
                    raise Refused("Grant inactive")
                p.stdin.write(manifest.encode() + b"\n")
            received = 0
            while received < grant.size:
                update = receive(receiver, active, deadline)
                received = min(received + 8 * 1024 * 1024, grant.size)
                if update != f"progress {received}".encode():
                    raise Refused("Unexpected progress")
                db.progress(grant, received)
                if tracker:
                    tracker.checkpoint(received, grant.size)
                while db.paused(grant):
                    if tracker and time.monotonic() - tracker.last_check > 2:
                        tracker.current()
                    time.sleep(.05)
                if not active():
                    raise Refused("Grant inactive")
                receiver.stdin.write(b"continue\n")
            guest = None
            if guest_assets:
                if receive(receiver, active, deadline) != b"guest":
                    raise Refused("Guest handoff missing")
                env = {k: os.environ[k] for k in ("HOME", "PATH", "NODE_PATH", "PLAYWRIGHT_BROWSERS_PATH")
                       if k in os.environ}
                env["TMPDIR"] = stores.name
                result = subprocess.run(["node", Path(__file__).with_name("guest.mjs"), guest_assets, pending],
                                        env=env, stdout=subprocess.PIPE, check=True, timeout=40)
                guest = json.loads(result.stdout)
                if (not guest["kernel"].startswith("Linux ") or guest["size"] != grant.size
                        or guest["sha256"] != hashlib.sha256(pending.read_bytes()).hexdigest()
                        or not active()):
                    raise Refused("Guest verification failed")
                receiver.stdin.write(b"guest-verified\n")
            signature = receive(receiver, active, deadline)
            sender.stdin.write(signature + b"\n")
            if receive(sender, active, deadline) != b"verified":
                raise Refused("Receipt rejected")
            for p in children:
                if p.wait(timeout=5):
                    raise Refused("Endpoint failed")
            proof = json.dumps({"workflow": workflow, "guest": guest, "manifest": manifest, "signature": json.loads(signature)})
            stores.cleanup()
            sync_dir(stage)
            sync_dir(destination.parent)
            if tracker:
                if not active():
                    raise Refused("Expired before confirmation")
                tracker.report("Verified destination signature and BLAKE3." +
                               (" Unkernel SHA-256 " + guest["sha256"] if guest else ""))
                tracker.finish(True)
            db.stage(grant, proof, pending, destination)
            spent = True
            return publish(binary, db, transfer_id)
        finally:
            for p in children:
                if p.poll() is None:
                    p.kill()
                p.wait()
                p.stdin.close()
                p.stdout.close()
            stores.cleanup()
    finally:
        if not spent:
            pending.unlink(missing_ok=True)
            stage.rmdir()
            if tracker and tracker.grant:
                try:
                    tracker.finish(False)
                except Exception:
                    import sys
                    print("Mac completion unconfirmed. Check Tasks.", file=sys.stderr)
            if reserved:
                try:
                    db.revoke(transfer_id)
                except Refused:
                    if db.status(transfer_id) not in ("expired", "revoked", "consumed"):
                        raise


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("ledger")
    cli.add_argument("transfer_id")
    cli.add_argument("source", type=Path, nargs="?")
    cli.add_argument("destination", type=Path, nargs="?")
    cli.add_argument("--guest-assets", type=Path)
    cli.add_argument("--track-mac", action="store_true")
    cli.add_argument("--review", action="store_true")
    actions = cli.add_mutually_exclusive_group()
    for action in ("publish", "pause", "resume", "revoke", "inspect"):
        actions.add_argument("--" + action, action="store_const", const=action, dest="action")
    cli.add_argument("--expect", nargs=2, metavar=("BLAKE3", "BYTES"))
    cli.add_argument("--binary", type=Path, default=Path(os.environ.get(
        "CARGO_TARGET_DIR", "target")) / "debug" / "mesh-blob")
    args = cli.parse_args()
    db = Ledger(args.ledger)
    if args.action:
        if args.track_mac or args.guest_assets or args.review or args.source or args.destination or args.expect:
            cli.error("Unexpected transfer arguments for control action")
        if args.action == "publish":
            print(json.dumps(publish(args.binary, db, args.transfer_id)))
        else:
            if args.action != "inspect":
                getattr(db, args.action)(args.transfer_id)
            print(json.dumps(db.inspect(args.transfer_id)))
    else:
        if not args.source or not args.destination:
            cli.error("Source and destination required")
        pin = (args.expect[0], int(args.expect[1])) if args.expect else None
        print(json.dumps(transfer(args.binary, db, args.transfer_id,
                                  args.source, args.destination, pin, args.review, args.guest_assets, args.track_mac)))

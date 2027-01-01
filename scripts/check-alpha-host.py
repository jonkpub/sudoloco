#!/usr/bin/env python3
"""Inspect a trusted local alpha build and run unprivileged CLI checks in a temporary directory."""
import argparse
import base64
import json
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MAC = sys.platform == "darwin"
EXPECTED = {"loco", "pam_sudoloco.so" if MAC else "sudoloco-pam"}
RP = "phone.example.org"


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def build_for_ci(tmp):
    """Exercise the same frozen inner build after Cargo has filled the CI cache."""
    cache = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    out = tmp / "host"
    out.mkdir()
    # These links and outputs live only in the disposable build directory.
    env = dict(os.environ, HOME=str(tmp / "home"), CARGO_HOME=str(tmp / "home/.cargo"),
               RUSTUP_HOME=os.environ.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
               CARGO_TARGET_DIR=os.environ.get("CARGO_TARGET_DIR", str(ROOT / "target")),
               GIT=str(cache / "git"), REGISTRY=str(cache / "registry"), ALPHA="1",
               DEADBOLT="0", OUT=str(out), PROFILE="debug", CARGO_NET_OFFLINE="true")
    subprocess.run(["bash", "scripts/casket-host.sh"], env=env, cwd=ROOT, check=True)
    return out


def inspect(host):
    require(host.is_dir() and not host.is_symlink(), "expected an isolated host directory")
    require({p.name for p in host.iterdir()} == EXPECTED, "unexpected or missing host files")
    for name in EXPECTED:
        path = host / name
        require(path.is_file() and not path.is_symlink(), "expected a regular binary")
        mode = path.stat().st_mode
        require(os.access(path, os.X_OK) and not mode & (stat.S_ISUID | stat.S_ISGID | 0o022),
                "unsafe binary permissions")
        with path.open("rb") as f:
            header = f.read(64)
            if MAC:
                # Thin 64-bit little-endian Mach-O, CPU_TYPE_ARM64,
                # MH_EXECUTE for the CLI and MH_BUNDLE for OpenPAM.
                kind = 2 if name == "loco" else 8
                require(len(header) == 64 and header[:8] == bytes.fromhex("cffaedfe0c000001")
                        and int.from_bytes(header[12:16], "little") == kind,
                        "expected a native Apple silicon executable and PAM bundle")
                subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(path)], check=True)
                # A custom Cargo cache can live outside HOME. Check both
                # lexical and resolved paths before the CLI smoke test.
                paths = [Path.home(), ROOT]
                paths.extend(Path(os.environ[k]) for k in ("CARGO_HOME", "CARGO_TARGET_DIR")
                             if os.environ.get(k))
                data = path.read_bytes()
                for raw in paths:
                    for prefix in (raw.absolute(), raw.resolve()):
                        require(prefix.parent == prefix or os.fsencode(prefix) + b"/" not in data,
                                "unexpected macOS builder path")
                continue
            # ELF64, little-endian, executable or PIE, EM_X86_64.
            require(len(header) == 64 and header[:7] == b"\x7fELF\x02\x01\x01"
                    and int.from_bytes(header[16:18], "little") in (2, 3)
                    and int.from_bytes(header[18:20], "little") == 62,
                    "expected an x86-64 Linux executable")
    if MAC:
        helper = (host / "pam_sudoloco.so").read_bytes()
        require(b"/var/db/sudoloco-alpha/pam.sock" in helper
                and b"/var/db/sudoloco/pam.sock" not in helper
                and b"/run/sudoloco" not in helper, "unexpected module socket profile")
        return
    helper = (host / "sudoloco-pam").read_bytes()
    require(b"/run/sudoloco-alpha/pam.sock" in helper and b"/run/sudoloco/pam.sock" not in helper,
            "unexpected helper socket profile")


def smoke(host, tmp):
    # Do not run the PAM helper, start the network daemon or import any host settings.
    state = tmp / "synthetic"
    env = dict(HOME=str(tmp), PATH="/usr/bin:/bin", SUDOLOCO_DATA_DIR=str(state),
               SUDOLOCO_HOSTNAME="test-host", SUDOLOCO_SOCKET=str(tmp / "test.sock"),
               SUDOLOCO_RP_ID=RP)

    def call(*argv, deny=False, **settings):
        result = subprocess.run([str(host / "loco"), *argv], env={**env, **settings},
                                cwd=tmp, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
        # Never echo CLI JSON, pairing material or stderr into the build log.
        require(result.returncode > 0 if deny else result.returncode == 0,
                f"unexpected exit for {argv[0]}")
        return result.stdout

    help_text = call("--help").decode()
    commands = set(re.findall(r"^  ([a-z][a-z-]+)\s", help_text, re.MULTILINE))
    require(commands == {"serve", "pair", "qr", "status", "toggle", "revoke", "reset", "help"},
            "unexpected command set")
    require(not json.loads(call("status", "--json"))["initialized"], "not a fresh host")
    call("qr", "--json", deny=True, SUDOLOCO_WORKER_URL="https://hub.example.org")
    call("qr", "--json", deny=True, SUDOLOCO_RP_ID="https://phone.example.org")
    call("qr", "--json", deny=True, SUDOLOCO_RP_ID="")
    call("pair", deny=True)  # no interactive terminal in a package check
    call("toggle", "--forward", "true", deny=True)
    require(not (state / "state.json").exists(), "rejected operation wrote state")
    qr = json.loads(call("qr", "--json", "--png", str(tmp / "qr.png")))
    payload = json.loads(qr["qr_payload"])
    require(payload == qr["pairing_json"] and qr["pairing_url"] is None
            and payload["worker_url"] == "" and payload["profile"] == "sudo-alpha-1"
            and payload["rp_id"] == RP, "unexpected QR profile")
    require(stat.S_IMODE((state / "state.json").stat().st_mode) == 0o600, "state should be private")
    status = json.loads(call("toggle", "--armed", "false"))
    rules = status["rules"]
    require(status["disarmed"] and status["iroh_node_id"] == payload["iroh_node_id"]
            and status["paired_peers"] == [] and not rules["forward_enabled"]
            and rules["screenshot_mode"] == "off" and not rules["allow_remote_input"]
            and rules["policy_script"] is None, "unexpected trial defaults")
    require(not json.loads(call("toggle", "--armed", "true"))["disarmed"], "failed to rearm")
    require(not (tmp / "test.sock").exists(), "unexpected socket")
    return qr


def check_phone_pairing(tmp, qr):
    # This is a new offline test identity; never print its invitation or
    # expose it through arguments or environment variables.
    sample = tmp / "qr.json"
    sample.touch(mode=0o600, exist_ok=False)
    sample.write_text(json.dumps(qr))
    env = dict(os.environ, SUDOLOCO_ALPHA_QR_FIXTURE=str(sample))
    cmd = ["cargo", "test", "--locked", "-p", "sudoloco-app", "--features", "alpha",
           "--lib", "state::tests::alpha_reads_the_host_cli_pairing", "--", "--ignored", "--exact"]
    result = subprocess.run(cmd, env=env, cwd=ROOT, stdout=subprocess.PIPE, check=True)
    require(b"1 passed;" in result.stdout, "the CLI pairing test did not run")
    system = "macOS" if MAC else "Linux"
    print(f"The phone parser accepted the {system} CLI output and the QR payload.")


def scan_cli_image(tmp, qr):
    # Give the isolated browser the same image and payload as the parser
    # test. Never use the operating system camera or a real pairing.
    png = tmp / "qr.png"
    require(stat.S_IMODE(png.stat().st_mode) == 0o600, "QR should be private")
    fixture = {"expected": qr["qr_payload"], "png": base64.b64encode(png.read_bytes()).decode("ascii")}
    subprocess.run(["node", "scripts/alpha-browser/check.cjs", "--scan"], cwd=ROOT,
                   input=json.dumps(fixture).encode(), check=True, timeout=60)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", nargs="?", type=Path, help="trusted local host directory")
    parser.add_argument("--build-for-ci", action="store_true", help="test the inner build without Casket")
    parser.add_argument("--scan", action="store_true", help="use the virtual browser camera in CI")
    parser.add_argument("--check-phone", action="store_true", help="check pairing with the Rust phone parser")
    args = parser.parse_args()
    if args.scan and not args.build_for_ci:
        parser.error("--scan is confined to the CI fixture")
    if args.build_for_ci == bool(args.host):
        parser.error("choose either a trusted host directory or --build-for-ci")
    if args.check_phone and not args.host:
        parser.error("--check-phone requires the trusted host directory")
    require((MAC and platform.machine() == "arm64" and not args.build_for_ci)
            or (sys.platform == "linux" and platform.machine() == "x86_64"),
            "requires Apple silicon macOS or Linux x86_64; --build-for-ci requires Linux")
    require(os.geteuid() != 0, "run as a regular user")
    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)
        host = build_for_ci(tmp) if args.build_for_ci else args.host.absolute()
        inspect(host)
        qr = smoke(host, tmp)
        if args.build_for_ci or args.check_phone:
            check_phone_pairing(tmp, qr)
            if args.scan:
                scan_cli_image(tmp, qr)
    print("Alpha host file list, helper socket, offline pairing and controls verified.")


if __name__ == "__main__":
    main()

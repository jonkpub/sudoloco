#!/usr/bin/env python3
"""Exercise fallback in a private PAM service with two synthetic helpers.

Never accepts a system service, path, user or password. No sudo, host
daemon, production helper, installation, or system PAM configuration.
"""
import argparse
import ctypes as c
import hashlib
import os
from pathlib import Path
import stat
import sys
import tempfile

SERVICE = "sl-alpha-fixture"


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def identity(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode), "fixture must be a regular file")
    return (hashlib.sha256(path.read_bytes()).digest(),
            stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid)


def authenticate(root):
    # Linux-PAM 1.4+. Use only the explicit-directory API. Never fall back
    # to pam_start(), which would select the machine's service definitions.
    pam = c.CDLL("libpam.so.0")
    callback = c.CFUNCTYPE(c.c_int, c.c_int, c.c_void_p, c.c_void_p, c.c_void_p)

    class Conversation(c.Structure):
        _fields_ = [("conv", callback), ("data", c.c_void_p)]

    def reject_prompt(*_):
        return 19  # PAM_CONV_ERR: these fixtures never need user input.

    conv = Conversation(callback(reject_prompt), None)
    handle = c.c_void_p()
    pam.pam_start_confdir.argtypes = [c.c_char_p, c.c_char_p, c.POINTER(Conversation),
                                      c.c_char_p, c.POINTER(c.c_void_p)]
    pam.pam_authenticate.argtypes = pam.pam_end.argtypes = [c.c_void_p, c.c_int]
    rc = pam.pam_start_confdir(SERVICE.encode(), b"fixture", c.byref(conv),
                               os.fsencode(root), c.byref(handle))
    require(rc == 0, f"cannot start private PAM fixture: {rc}")
    rc = pam.pam_authenticate(handle, 0x8000)  # PAM_SILENT
    require(pam.pam_end(handle, rc) == 0, "cannot close private PAM fixture")
    return rc == 0


def check(root, *, files_only):
    require(not any(ch.isspace() for ch in str(root)), "use a temp directory without spaces")
    service, backup = root / SERVICE, root / "original"
    calls = root / "calls"
    # Both programs report a predetermined result. The trace verifies order
    # even when the combined result alone would hide a missing fallback.
    for role in ("local", "remote"):
        exe = root / role
        exe.write_text('#!/bin/sh\nset -eu\nprintf "%s\\n" "${0##*/}" >> "${0%/*}/calls"\n'
                       'test -f "$0.ok"\n')
        exe.chmod(0o700)
    original = f"auth required pam_exec.so quiet quiet_log {root}/local\n".encode()
    service.write_bytes(original)
    service.chmod(0o640)
    expected = identity(service)

    def attempt(remote, local, expected_ok, expected_calls):
        if files_only:
            return
        calls.write_text("")
        for name, allow in [("local", local), ("remote", remote)]:
            flag = root / (name + ".ok")
            if allow:
                flag.touch()
            else:
                flag.unlink(missing_ok=True)
        require(authenticate(root) == expected_ok, "unexpected private PAM result")
        require(calls.read_text().splitlines() == expected_calls, "unexpected fallback order")

    attempt(False, True, True, ["local"])
    attempt(False, False, False, ["local"])
    backup.write_bytes(service.read_bytes())
    backup.chmod(expected[1])
    require(identity(backup) == expected, "backup changed")
    trial = f"auth sufficient pam_exec.so quiet quiet_log {root}/remote\n".encode()
    service.write_bytes(trial + original)
    require(service.read_bytes().splitlines()[1:] == original.splitlines(), "fallback changed")
    attempt(True, False, True, ["remote"])
    attempt(False, True, True, ["remote", "local"])
    attempt(False, False, False, ["remote", "local"])
    (root / "remote").unlink()
    attempt(False, True, True, ["local"])
    attempt(False, False, False, ["local"])
    require(identity(backup) == expected, "refuse an altered backup")
    backup.replace(service)
    require(identity(service) == expected, "restoration failed")
    attempt(True, True, True, ["local"])
    attempt(True, False, False, ["local"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--files-only", action="store_true", help="skip Linux-PAM calls")
    args = parser.parse_args()
    require(os.geteuid() != 0, "run the fixture as a regular user")
    if not args.files_only:
        require(sys.platform == "linux", "use --files-only outside Linux")
    with tempfile.TemporaryDirectory(prefix="sl-fixture-") as tmp:
        check(Path(tmp).resolve(), files_only=args.files_only)
    print("Private file backup and restoration verified." if args.files_only
          else "Private Linux-PAM fixture: approval, refusal, missing helper, fallback and restoration passed.")


if __name__ == "__main__":
    main()

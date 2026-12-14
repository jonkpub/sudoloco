#!/usr/bin/env bash
# Development only. No PAM installation or service changes.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p target/local-auth
cc -std=c11 -Wall -Wextra -Werror -O2 crates/pam-helper/fingerprint.c \
    -lpam -lsystemd -o target/local-auth/fingerprint
if target/local-auth/fingerprint; then
    echo "missing arguments should fail closed" >&2
    exit 1
fi

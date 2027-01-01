#!/usr/bin/env bash
# Build the two-file Apple silicon alpha. No installation or PAM policy edits.
set -euo pipefail
if [[ $EUID == 0 || $(uname -sm) != 'Darwin arm64' ]]; then
    echo "Use an unprivileged account on an Apple silicon Mac." >&2
    exit 2
fi
if [[ $# != 1 || -z $1 ]]; then
    echo "usage: $0 --check-module | --test | NEW_DIRECTORY" >&2
    exit 2
fi
mode=$1
case "$mode" in
    --check-module|--test) ;;
    -*) echo "unknown option" >&2; exit 2 ;;
    *)
        [[ $mode == /* ]] || mode="$PWD/$mode"
        [[ ! -e $mode && ! -L $mode && -d $(dirname "$mode") ]] || {
            echo "Use a new directory with an existing parent." >&2
            exit 2
        } ;;
esac
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -m 700 "$tmp/host"
module="$tmp/host/pam_sudoloco.so"
flags=(-target arm64-apple-macos14.0 -fobjc-arc -Wall -Wextra -Werror -Wno-unused-parameter
       -framework Foundation -lpam)
clang "${flags[@]}" -Os -DSUDOLOCO_ALPHA=1 -bundle macos/pam_sudoloco.m -o "$module"
codesign --verify --strict "$module"
[[ $(lipo -archs "$module") == arm64 ]] || { echo "Expected an arm64 module." >&2; exit 1; }
clang "${flags[@]}" scripts/test-mac-alpha.m -o "$tmp/check"
"$tmp/check" "$module" > "$tmp/request.json"
echo "macOS alpha: unprivileged module, request, reply and fallback checks passed."
if [[ $mode == --check-module ]]; then
    clang "${flags[@]}" -bundle macos/pam_sudoloco.m -o "$tmp/development.so"
    exit 0
fi

export MACOSX_DEPLOYMENT_TARGET=14.0 CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
if [[ $mode == --test ]]; then
    export CARGO_PROFILE_DEV_DEBUG=0
    SUDOLOCO_MAC_PAM_FIXTURE="$tmp/request.json" cargo test --frozen -p sudoloco-daemon --features alpha \
        --lib pam::tests::alpha_accepts_the_mac_module_request -- --ignored --exact | tee "$tmp/result"
    grep -q '1 passed;' "$tmp/result"
    cargo test --frozen -p sudoloco-daemon --features alpha alpha_
    cargo test --frozen -p sudoloco-daemon --features alpha --lib -- \
        decision::tests::decide_approves_via_verified_passkey_over_peer_plane \
        decision::tests::reply_requires_text_and_never_approves \
        decision::tests::decide_denies_when_peer_sends_deny \
        decision::tests::decide_rejects_replayed_challenge_from_other_request \
        decision::tests::decide_sanitizes_and_propagates_optional_deny_reason \
        decision::tests::decide_disarmed_replies_disarmed_immediately \
        decision::tests::decide_without_passkey_replies_no_passkey_immediately \
        admin::tests::revoke_disconnects_one_device_and_survives_later_writes \
        pam::tests::pam_socket_has_mode_0600 \
        pam::tests::pam_round_trip_fail_fast_no_passkey
    exit 0
fi

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target/alpha-macos}"
target=aarch64-apple-darwin
# Preserve spaces in paths. Rust and build scripts may resolve a temp symlink.
paths=("$HOME" "${CARGO_HOME:-$HOME/.cargo}" "$PWD" "$CARGO_TARGET_DIR" "$(rustc --print sysroot)")
mkdir -p "$CARGO_TARGET_DIR"
export CARGO_ENCODED_RUSTFLAGS
CARGO_ENCODED_RUSTFLAGS=$(python3 - "${paths[@]}" <<'PY'
import os, sys
print("\x1f".join(f"--remap-path-prefix={src}={dst}"
    for raw, dst in zip(sys.argv[1:], ("/home", "/cargo", "/src", "/build", "/rust"))
    for src in dict.fromkeys((os.path.abspath(raw), os.path.realpath(raw)))))
PY
)
cargo build --frozen --release --target "$target" -p sudoloco-daemon --bin loco --features alpha
cp "$CARGO_TARGET_DIR/$target/release/loco" "$tmp/host/loco"
python3 scripts/check-alpha-host.py "$tmp/host"
mkdir -m 700 "$mode"
cp "$tmp/host/loco" "$module" "$mode/"

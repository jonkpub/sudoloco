#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.cargo"
ln -s "$REGISTRY" "$HOME/.cargo/registry"
ln -s "$GIT" "$HOME/.cargo/git"

args=(--frozen -j 4 -p sudoloco-daemon --bin loco)
bins=(loco)
if [[ ${ALPHA:-0} == 1 ]]; then
    if [[ "$OSTYPE" != linux* || "$DEADBOLT" != 0 ]]; then
        echo 'Alpha packaging requires Linux without desktop plugins.' >&2
        exit 2
    fi
    args+=(--features sudoloco-daemon/alpha,sudoloco-pam/alpha)
else
    args+=(-p sudoloco-agent --bin sudoloco-agent)
    bins+=(sudoloco-agent)
    if [[ "$DEADBOLT" == 1 ]]; then args+=(--features sudoloco-agent/deadbolt-plugin); fi
fi
if [[ "$OSTYPE" == linux* ]]; then
    args+=(-p sudoloco-pam --bin sudoloco-pam)
    bins+=(sudoloco-pam)
fi
if [[ "$PROFILE" == release ]]; then args+=(--release); else PROFILE=debug; fi
cargo build "${args[@]}"
for name in "${bins[@]}"; do
    file="$CARGO_TARGET_DIR/$PROFILE/$name"
    [[ -x "$file" && ! -L "$file" ]] || { echo "Expected executable: $name" >&2; exit 1; }
    cp "$file" "$OUT/"
done

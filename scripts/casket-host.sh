#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.cargo"
ln -s "$REGISTRY" "$HOME/.cargo/registry"
ln -s "$GIT" "$HOME/.cargo/git"
args=(--frozen -j 4 -p sudoloco-daemon --bin loco -p sudoloco-agent --bin sudoloco-agent)
if [[ "$OSTYPE" == linux* ]]; then args+=(-p sudoloco-pam --bin sudoloco-pam); fi
if [[ "$DEADBOLT" == 1 ]]; then args+=(--features sudoloco-agent/deadbolt-plugin); fi
if [[ "$PROFILE" == release ]]; then args+=(--release); else PROFILE=debug; fi
cargo build "${args[@]}"
for name in loco sudoloco-agent sudoloco-pam; do
    file="$CARGO_TARGET_DIR/$PROFILE/$name"
    if [[ -x "$file" ]]; then cp "$file" "$OUT/"; fi
done

#!/bin/bash
set -euo pipefail
mkdir -p "$HOME/.cargo"
ln -s "$REGISTRY" "$HOME/.cargo/registry"
ln -s "$GIT" "$HOME/.cargo/git"
args=(--frozen -j 4 -p sudo-touchd --bin sudo-touchd -p sudo-touch-agent --bin sudo-touch-agent)
if [[ "$OSTYPE" == linux* ]]; then args+=(-p sudo-touch-pam --bin sudo-touch-pam); fi
if [[ "$DEADBOLT" == 1 ]]; then args+=(--features sudo-touch-agent/deadbolt-plugin); fi
if [[ "$PROFILE" == release ]]; then args+=(--release); else PROFILE=debug; fi
cargo build "${args[@]}"
for file in "$CARGO_TARGET_DIR/$PROFILE"/sudo-touch{d,-agent,-pam}; do
    if [[ -x "$file" ]]; then cp "$file" "$OUT/"; fi
done

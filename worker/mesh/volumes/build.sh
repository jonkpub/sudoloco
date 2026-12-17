#!/bin/bash
set -eu
cd "$(dirname "$0")"
cp node_modules/unkernel/dist/unkernel.wasm unkernel.wasm
bash bundle
(
 cd iroh
 cargo build --release --target wasm32-unknown-unknown
 wasm-bindgen --target web --remove-name-section --out-dir .. \
  "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/probe.wasm"
)

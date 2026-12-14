#!/bin/bash
set -eu
cargo build --locked --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir target/js --out-name reader target/wasm32-unknown-unknown/release/sudoloco_story.wasm
# Stage a new output directory so obsolete assets never reach the preview.
stage=$(mktemp -d target/out.XXXXXX)
cp -R public/. "$stage/"
cp target/js/reader_bg.wasm "$stage/"
cp node_modules/@fontsource/{anton,ibm-plex-mono}/files/*-latin-400-normal.woff2 "$stage/"
node_modules/.bin/esbuild night.js story.js --bundle --format=esm --splitting --minify --outdir="$stage"
if [[ -d dist ]]; then mv dist "$(mktemp -d target/previous.XXXXXX)/dist"; fi
mv "$stage" dist

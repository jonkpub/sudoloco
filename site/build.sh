#!/bin/bash
set -eu
node studio.mjs
node guides.mjs
cp ../LICENSE public/project-license.txt
cargo build --locked --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir target/js --out-name reader target/wasm32-unknown-unknown/release/sudoloco_story.wasm
# Stage a new output directory so obsolete assets never reach the preview.
stage=$(mktemp -d target/out.XXXXXX)
cp -R public/. "$stage/"
cp ../assets/icons/web_pwa/{favicon.ico,favicon-32x32.png,apple-touch-icon.png,icon-192x192.png} "$stage/"
cp target/js/reader_bg.wasm "$stage/"
cp node_modules/@fontsource/{anton,ibm-plex-mono}/files/*-latin-400-normal.woff2 "$stage/"
cp node_modules/@fontsource-variable/{source-serif-4/files/source-serif-4-latin-standard-{normal,italic},dm-sans/files/dm-sans-latin-standard-normal}.woff2 node_modules/@fontsource/caveat/files/caveat-latin-500-normal.woff2 "$stage/"
for font in @fontsource-variable/{source-serif-4,dm-sans} @fontsource/caveat; do cp "node_modules/$font/LICENSE" "$stage/${font##*/}-license.txt"; done
node_modules/.bin/esbuild night.js story.js manual.js --bundle --format=esm --splitting --minify --outdir="$stage"
if [[ -d dist ]]; then mv dist "$(mktemp -d target/previous.XXXXXX)/dist"; fi
mv "$stage" dist

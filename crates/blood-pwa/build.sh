#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
BLOOD=${BLOOD:-blood}
[[ $($BLOOD --version) == 'blood 0.0.25 '* ]] || { echo 'Blood 0.0.25 required'; exit 1; }
mkdir -p dist
"$BLOOD" build sudoloco_blood_pwa --target wasm32-unknown-unknown --emit cdylib -o dist/app.wasm
cp host.html dist/index.html
cp host.mjs surface.css manifest.webmanifest sw.js ../app/web/icon-192x192.png dist/

#!/bin/bash
set -eu
here=$(cd "$(dirname "$0")" && pwd)
site=${1:?Pass built site directory containing guest/ and node_modules/ or set NODE_PATH and ESBUILD}
dest=${2:?Pass worker/mesh/assets directory}
mkdir -p "$dest/guest"
cp "$here/browser.html" "$here/connect.js" "$dest/"
for asset in alpine.erofs web.mjs unkernel.wasm _chunks;do cp -R "$site/guest/$asset" "$dest/guest/";done
NODE_PATH=${NODE_PATH:-"$site/../node_modules"} "${ESBUILD:-$site/../node_modules/.bin/esbuild}" "$here/kernel.js" --bundle --format=esm '--external:/guest/*' --minify --outfile="$dest/kernel.js"
if [[ -n ${3:-} ]];then
  python3 "$here/../../../scripts/stage-mesh-phone.py" "$3" "$dest"
fi

#!/bin/bash
set -eu
mkdir -p "$1/guest"
archive="${X11_CACHE:-target/x11}/opencode.tgz"
if [[ ! -s "$archive" ]]; then
  curl --retry 2 -fsSL https://registry.npmjs.org/opencode-linux-arm64-musl/-/opencode-linux-arm64-musl-1.1.25.tgz -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "9aba3ae87ec53b3f7ceb9c347946ad3dafd511eeb631c2627a7ed6b30ffb4ead  $archive" | shasum -a 256 -c -
split -b 12582912 "$archive" "$1/guest/oc-"
cp desktop/{agent.sh,browser.sh,setup.sh,provider,opencode.json} "$1/guest/"

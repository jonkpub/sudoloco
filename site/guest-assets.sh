#!/bin/bash
# Run from site. Stage only the SDK's web target and the isolated Alpine system.
set -eu
out="$1/guest"
sdk=node_modules/unkernel
mkdir -p "$out/_chunks" target
cp "$sdk"/dist/{web.mjs,unkernel.wasm} "$out/"
cp "$sdk"/dist/_chunks/{core,client,rolldown-runtime}.mjs "$out/_chunks/"
cp "$sdk"/{LICENSE,LICENSE-MIT,THIRD-PARTY.md} "$out/"
release=v0.3.0-261211-8c60aa6
if [[ ! -f target/alpine.erofs ]]; then
  curl -fsSL "https://github.com/pithings/unkernel/releases/download/$release/alpine.erofs" -o target/alpine.erofs.part
  mv target/alpine.erofs.part target/alpine.erofs
fi
echo '562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc  target/alpine.erofs' | shasum -a 256 -c -
cp target/alpine.erofs "$out/"
cp "${GUEST_BIN_DIR:-../target/aarch64-unknown-linux-musl/release}"/{sudo-touchd,sudo-touch-agent} "$out/"
bash desktop/build.sh "$1"
cp "${GUEST_BIN_DIR:-../target/aarch64-unknown-linux-musl/release}/examples/site_phone" "$out/"
bash desktop/opencode.sh "$1"

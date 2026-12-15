#!/bin/bash
set -eu
source_dir=$(cd "$(dirname "$0")" && pwd)
out="$1/guest"
mkdir -p "$out"
out=$(cd "$out" && pwd)
cache=${X11_CACHE:-$source_dir/../target/x11}
mkdir -p "$cache/apk"
cd "$cache"
if [[ $(uname -s) = Darwin ]]; then export PATH="$(brew --prefix llvm)/bin:$PATH"; fi
work=$(mktemp -d ./build.XXXXXX)
mkdir "$work/xroot"
while read -r sum name; do
  file="apk/${name##*/}"
  if [[ ! -s $file ]]; then
    curl --retry 2 -fsSL "https://dl-cdn.alpinelinux.org/alpine/v${name%/*}/aarch64/${name##*/}" -o "$file.part"
    mv "$file.part" "$file"
  fi
  echo "$sum  $file" | shasum -a 256 -c - >/dev/null
  if [[ $(uname -s) == Linux ]]; then tar -ixzf "$file" -C "$work/xroot"; else tar xzf "$file" -C "$work/xroot"; fi
done <"$source_dir/desktop.lock"
cd "$work"
clang --target=aarch64-linux-musl -Os -nostdlibinc -isystem xroot/usr/include -c "$source_dir/desk.c"
lld="$(rustc --print sysroot)/lib/rustlib/$(rustc -vV | awk '/^host:/{print $2}')/bin/rust-lld"
"$lld" -flavor gnu -o desk -dynamic-linker /lib/ld-musl-aarch64.so.1 xroot/usr/lib/crt1.o desk.o xroot/usr/lib/libX11.so.6 xroot/usr/lib/libXtst.so.6 xroot/lib/ld-musl-aarch64.so.1
python3 "$source_dir/pack.py"
cp desk x.tgz "$source_dir"/{twmrc,desktop.lock} "$out/"

#!/bin/bash
# Cross-build the production Linux programs for Unkernel's ARM64 userspace.
set -eu
cd "$(dirname "$0")/.."
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-$(rustup show active-toolchain | cut -d' ' -f1)}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="${CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER:-rust-lld}"
if [[ -z "${CC_aarch64_unknown_linux_musl:-}" ]]; then
  headers="$PWD/site/target/guest-headers"
  mkdir -p "$headers"
  if [[ ! -f "$headers/musl.apk" ]]; then
    curl -fsSL https://dl-cdn.alpinelinux.org/alpine/v3.22/main/aarch64/musl-dev-1.2.5-r13.apk -o "$headers/musl.apk.part"
    mv "$headers/musl.apk.part" "$headers/musl.apk"
  fi
  echo "9d100736f645f15c01da723c9bafd8a843ae847ef4334aa4c0f53405dcfa4dff  $headers/musl.apk" | shasum -a 256 -c -
  skip=""
  if [[ $(uname -s) == Linux ]]; then skip=-i; fi
  tar $skip -xzf "$headers/musl.apk" -C "$headers" usr/include
  if [[ $(uname -s) == Darwin ]]; then export PATH="$(brew --prefix llvm)/bin:$PATH"; fi
  export CC_aarch64_unknown_linux_musl=$(command -v clang)
  export AR_aarch64_unknown_linux_musl=$(command -v llvm-ar)
  export CC_SHELL_ESCAPED_FLAGS=1
  export CFLAGS_aarch64_unknown_linux_musl="--target=aarch64-unknown-linux-musl -ffreestanding -nostdlibinc -isystem '$headers/usr/include'"
fi
export CARGO_PROFILE_RELEASE_OPT_LEVEL=s CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols
export RUSTFLAGS="--remap-path-prefix=$HOME=/home --remap-path-prefix=$PWD=/sudoloco"
cargo build --release --locked --target aarch64-unknown-linux-musl -p sudo-touchd --bin sudo-touchd --example site_phone -p sudo-touch-agent --bin sudo-touch-agent

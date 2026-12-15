#!/bin/bash
set -eu
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-$(rustup show active-toolchain | cut -d" " -f1)}"
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/site/target/app-cargo}"
out=${1:-site/target/phone}
mkdir -p "$out"
if [[ $(uname -s) == Darwin ]]; then
  llvm=$(brew --prefix llvm)
  export AR_wasm32_unknown_unknown=${AR_wasm32_unknown_unknown:-$llvm/bin/llvm-ar}
  export CC_wasm32_unknown_unknown=${CC_wasm32_unknown_unknown:-$llvm/bin/clang}
fi
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
export CARGO_PROFILE_RELEASE_OPT_LEVEL=s CARGO_PROFILE_RELEASE_LTO=thin CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=debuginfo
# Only the final app crate gets the offline configuration. Never install it in dist/web.
"${CARGO:-$(rustup which cargo)}" rustc --locked -p sudo-touch-app --lib --release --target wasm32-unknown-unknown -- --cfg site_preview
wasm-bindgen --target web --remove-name-section --out-dir "$out" --out-name phone "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/sudo_touch_app.wasm"

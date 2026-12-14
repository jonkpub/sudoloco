#!/usr/bin/env bash
# Requires Xcode, XcodeGen and the ARM64 iOS simulator Rust target.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd .. && pwd)"
command -v xcodebuild >/dev/null || { echo 'macOS with Xcode is required.' >&2; exit 1; }
command -v xcodegen >/dev/null || { echo 'Install XcodeGen first.' >&2; exit 1; }
export CARGO_TARGET_DIR="$root/target"
rune=$(cargo metadata --locked --format-version 1 --manifest-path "$root/Cargo.toml" |
  python3 -c 'import json,sys,pathlib; print(next(pathlib.Path(p["manifest_path"]).parents[2] for p in json.load(sys.stdin)["packages"] if p["name"]=="rune"))')
mkdir -p Generated/RuneView
cp -R "$rune/ios/RuneView/" Generated/RuneView/
bash "$rune/scripts/ios-lib" --manifest-path "$root/Cargo.toml" -p sudoloco-ios-preview \
    --target sim --debug --deployment-target 16.0 --out "$PWD/Generated/RuneView"
xcodegen generate
xcodebuild -project SudoLocoPreview.xcodeproj -scheme SudoLocoPreview \
    -destination 'generic/platform=iOS Simulator' -configuration Debug ARCHS=arm64 build

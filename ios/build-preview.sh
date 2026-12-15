#!/usr/bin/env bash
# Requires Xcode, XcodeGen and the ARM64 iOS Rust targets.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd .. && pwd)"
command -v xcodebuild >/dev/null || { echo 'macOS with Xcode is required.' >&2; exit 1; }
command -v xcodegen >/dev/null || { echo 'Install XcodeGen first.' >&2; exit 1; }
mode=sim
case "$*" in
  "") ;;
  "--target all") mode=all ;;
  "--target sim") ;;
  *) echo "Usage: $0 [--target sim|all]" >&2; exit 2 ;;
esac
xcodebuild -version
xcrun --sdk iphonesimulator --show-sdk-path
if [[ $mode == all ]]; then
  xcrun --sdk iphoneos --show-sdk-path
fi
export CARGO_TARGET_DIR="$root/target"
rune=$(cargo metadata --locked --format-version 1 --manifest-path "$root/Cargo.toml" |
  python3 -c 'import json,sys,pathlib; print(next(pathlib.Path(p["manifest_path"]).parents[2] for p in json.load(sys.stdin)["packages"] if p["name"]=="rune"))')
mkdir -p Generated/RuneView
cp -R "$rune/ios/RuneView/" Generated/RuneView/
bash "$rune/scripts/ios-lib" --manifest-path "$root/Cargo.toml" -p sudoloco-ios-preview \
    --target "$mode" --debug --deployment-target 16.0 --out "$PWD/Generated/RuneView"
python3 - "$mode" <<'PYTHON'
import pathlib, plistlib, sys
root = pathlib.Path("Generated/RuneView/RuneView.xcframework")
libs = plistlib.loads((root / "Info.plist").read_bytes())["AvailableLibraries"]
expected = {"simulator"} if sys.argv[1] == "sim" else {"simulator", "device"}
for lib in libs:
    path = root / lib["LibraryIdentifier"] / lib["LibraryPath"]
    if lib["SupportedPlatform"] == "ios" and "arm64" in lib["SupportedArchitectures"] and path.is_file():
        expected.discard(lib.get("SupportedPlatformVariant", "device"))
if expected:
    sys.exit(f"Missing ARM64 iOS libraries: {sorted(expected)}")
PYTHON
xcodegen generate
build_preview() {
  xcodebuild -project SudoLocoPreview.xcodeproj -scheme SudoLocoPreview \
    -destination "generic/platform=$1" -configuration Debug ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build
}
build_preview "iOS Simulator"
if [[ $mode == all ]]; then
  build_preview iOS
fi

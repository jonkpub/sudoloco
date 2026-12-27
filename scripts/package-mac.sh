#!/bin/bash
# Sign outside the offline build sandbox. No Apple credentials are required
# for the default local-only ad hoc build.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
build=${1:?Supply the Casket destination without the -mac suffix}
bundle="$build-mac/bundle"
app="$bundle/SudoLoco.app"
identity=${SIGN_IDENTITY:--}
icons=$(mktemp -d)
trap 'rm -rf "$icons"' EXIT
mkdir "$icons/App.iconset"
for size in 16 32 128 256 512; do
    double=$((size * 2))
    cp "$root/assets/icons/desktop/macos-icon-${size}x${size}.png" "$icons/App.iconset/icon_${size}x${size}.png"
    cp "$root/assets/icons/desktop/macos-icon-${double}x${double}.png" "$icons/App.iconset/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$icons/App.iconset" -o "$app/Contents/Resources/App.icns"
/usr/libexec/PlistBuddy -c 'Delete :CFBundleIconFile' "$app/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c 'Add :CFBundleIconFile string App.icns' "$app/Contents/Info.plist"
for file in "$bundle/System/pam_sudoloco.so" "$app/Contents/Resources/System/pam_sudoloco.so" "$app/Contents/MacOS/loco" "$app/Contents/MacOS/sudoloco-agent" "$app"; do
    codesign --force --options runtime --sign "$identity" "$file"
done
codesign --verify --deep --strict "$app"
"$app/Contents/MacOS/SudoLoco" --self-test
out="$build-mac"
pkgbuild --component "$app" --install-location /Applications --identifier dev.sudoloco.desktop --version 0.2.0 "$out/SudoLoco.pkg"
ditto -c -k --keepParent "$bundle" "$out/SudoLoco.zip"
(cd "$out" && shasum -a 256 SudoLoco.pkg SudoLoco.zip > SHA256SUMS)

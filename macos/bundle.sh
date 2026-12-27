#!/bin/bash
set -euo pipefail
app="$OUT/SudoLoco.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources/System" "$OUT/System"
cp Info.plist "$app/"
cp AppIcon.icns "$app/Resources/"
cp "$HOST/sudoloco-agent" "$HOST/loco" "$app/MacOS/"
clang -target "$(uname -m)"-apple-macos14.0 -fobjc-arc -isysroot "$SDKROOT" -framework Foundation -lpam -bundle pam_sudoloco.m -o "$OUT/System/pam_sudoloco.so" 2>"$TMPDIR/cc.log" || { cat "$TMPDIR/cc.log"; exit 1; }
swiftc -O -whole-module-optimization -target "$(uname -m)"-apple-macos14.0 -module-cache-path "$TMPDIR/modules" -sdk "$SDKROOT" *.swift -o "$app/MacOS/SudoLoco"
cp system-host dev.sudoloco.host.plist install-system.sh upgrade-identity.sh "$OUT/System/"
cp "$OUT/System/pam_sudoloco.so" system-host dev.sudoloco.host.plist install-system.sh upgrade-identity.sh "$app/Resources/System/"

# `macos/` Agent Guide (`SudoLoco.app` Pure AppKit Host)

Pure AppKit menu-bar application (`macOS 14+`, Apple Silicon) compiled directly with `swiftc` (`macos/bundle.sh:9`) — **no SwiftUI macro dependencies** — plus optional experimental root PAM components.

## Build, Self-Test & Packaging

```bash
# Offline Casket build (host Rust binaries + Swift/ObjC bundle)
build="$(mktemp -d)/sudoloco"
python3 scripts/casket-build.py "$build"

# Ad-hoc sign (or SIGN_IDENTITY="Developer ID Application: ..."), self-test, and package .pkg/.zip/SHA256SUMS
./scripts/package-mac.sh "$build"

# Targeted checks (no PAM edits)
"$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco" --self-test
python3 scripts/test-mac-host.py "$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco"
clang -Wall -Wextra -Werror scripts/test-mac-pam.c -lpam -o "$build-mac/check-pam"
"$build-mac/check-pam" "$build-mac/bundle/System/pam_sudoloco.so"
```

## AppKit, Z-Order, Icon & QR Invariants

- **Popover lift-off z-order & smart pinning (`Permissions.swift:485`, `main.swift:1180`):** `NSPopover` sits at `.popUpMenu` (level 101). Floating setup/drag cards MUST use `NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 2)` with `.borderless, .nonactivatingPanel`, and switch `popover.behavior = .applicationDefined` while lifted so clicking System Settings never collapses the popover; restore `.transient` on dismiss.
- **Physical `AppIcon.icns` & LaunchServices (`bundle.sh:6`, `Info.plist:6`, `Permissions.swift:29`):** bundle `AppIcon.icns` in `Contents/Resources/`, rasterize explicitly for drag previews, and run `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f <path/to/SudoLoco.app>` on fresh dev builds so macOS Quit & Reopen relaunches the right bundle with its icon. Note: `scripts/package-mac.sh:18-20` currently also writes `App.icns` and rewrites `CFBundleIconFile`; keep icon lookup aligned.
- **Styled QR verification (`main.swift:1316-1329`):** strip `CIQRCodeGenerator`'s 1-module quiet zone before drawing custom finder eyes, and keep all 4 variants passing `CIDetector` in `--self-test`. (Note: `main.swift:1318` still embeds a personal `.workers.dev` sample URL — replace with a neutral example domain when touching `main.swift`.)

## Quit & Reopen Persistence (`Host.swift`)

- Granting Screen Recording triggers **Quit & Reopen** via LaunchServices without shell env vars. `Host.swift:10-28` persists `SUDOLOCO_PROFILE` in `UserDefaults` (`lastProfileDir`) and reads optional tokens from `~/.config/sudoloco/hub-secrets.env`.
- **Footgun (`Host.swift:10-16`):** `SUDOLOCO_PROFILE` currently writes `lastProfileDir` *before* checking `testFlags` (`--self-test`, `--test-menu`, `--headless`). Check `testFlags` first when modifying `Host.swift` so tests never pollute user defaults.

## Experimental System PAM Cautions (`install-system.sh`, `pam_sudoloco.m`, `system-host`)

- Never edit `/etc/pam.d/sudo*` or test `install-system.sh` outside a disposable Mac with a root recovery shell.
- Known unfixed bugs tracked in `docs/IMPROVEMENTS.md`: `Resources/System/install-system.sh` resolves `app=../SudoLoco.app` (`install-system.sh:20`) to a nonexistent path; `scripts/package-mac.sh:21` signs `$bundle/System/pam_sudoloco.so` but omits `$app/Contents/Resources/System/pam_sudoloco.so`; `system-host` omits `SUDOLOCO_GUI_CONFIRM=1` and `SUDOLOCO_HOST_TOKEN`; `main.swift:934` polls the wrong `pending_pair.json` directory in system mode.

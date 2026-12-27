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
- **Test isolation (`Host.swift`):** `--self-test`, `--test-menu`, and `--headless` skip persisting `SUDOLOCO_PROFILE` to `UserDefaults` so disposable test profiles cannot overwrite the desktop user's saved preference.

## Experimental System PAM Cautions (`install-system.sh`, `pam_sudoloco.m`, `system-host`)

- Never edit `/etc/pam.d/sudo*` or test `install-system.sh` outside a disposable Mac with a root recovery shell.
- System install now resolves both sibling and bundled `SudoLoco.app` layouts, waits for `pam.sock`, and supports upgrade/reinstall while preserving private state. Upgrades refuse owner or domain mismatches unless `--migrate-identity` is set (`scripts/test-mac-upgrade-identity.sh`). `system-host` exports `SUDOLOCO_GUI_CONFIRM=1`, `SUDOLOCO_GUI_DIR`, `SUDOLOCO_VAULT_AGENT_SOCKET`, and loads `SUDOLOCO_HOST_TOKEN` / `SUDOLOCO_PHONE_TOKEN` from root-readable token files. Live PAM policy and notarization remain unverified on CI.

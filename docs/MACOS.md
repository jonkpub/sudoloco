# SudoLoco Desktop for macOS

> **Maturity:**
> - 🟡 **User-Mode Menu-Bar App (`SudoLoco.app`) — In Progress / Preview:** Pure AppKit `NSPopover` host (`macos/Popover.swift`, `macos/Permissions.swift`, `macos/Host.swift`, `macos/main.swift`, `macos/Desktop.swift`). Verified locally via `--self-test` and `scripts/test-mac-host.py` on Apple Silicon; **zero macOS CI coverage**, ad-hoc signed (not Developer ID signed or notarized).
> - 🔴 **Experimental System PAM Host (`install-system.sh` / `pam_sudoloco.m`) — Incomplete / Unverified Live:** Never verified on a live machine; active path, code-signing, race, and environment-variable bugs are tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md).

Local Apple Silicon desktop host for macOS 14 or later. The companion client is the installed Rune web app (PWA); this build does not deploy a website or require native iOS.

For full macOS build steps, local smoke checks, and subsystem invariants, see [macos/AGENTS.md](../macos/AGENTS.md) and [HACKING.md](../HACKING.md).

---

## Install & First-Launch UX

Open `SudoLoco.pkg` to install into `/Applications`, or unpack `SudoLoco.zip` and move `bundle/SudoLoco.app` to `/Applications`. Keep a single copy. Local builds are ad-hoc signed and unnotarized; review the source or build locally if Gatekeeper blocks launch.

### 1. Menu-Bar Presence & First-Run Popover

`SudoLoco.app` runs as a menu-bar accessory (`LSUIElement = true`) using a monochrome template **Papi Sombrero** icon (`Icons.sombrero` in `macos/main.swift`, falling back to SF Symbol `exclamationmark.shield` when unavailable). While setup items are waiting (first-time configuration, missing Accessibility or Screen Recording permissions, or an incoming `pending_pair.json` confirmation), the menu-bar button shows a live numeric **pending count badge** beside the icon.

On first launch without an existing user profile, SudoLoco automatically opens its native AppKit **`NSPopover`** to the inline **`WelcomeSetupCard`**:

- **Quick Start (SudoLoco Cloud):** One-click configuration using the default hosted hub endpoint (currently hardcoded to a preview `<hub>.workers.dev` origin in `macos/Popover.swift` — tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)).
- **Use custom domain…:** Expands inline to accept your own exact HTTPS PWA hostname (without scheme, path, or port) plus an **Enable Worker Push** checkbox. Direct P2P mode works while the PWA is actively connected; background Web Push requires the configured `sudoloco-hub` Worker, a push subscription, and notification permission on the phone.

### 2. Pairing Your Phone (Styled QR, AirDrop, Handoff & Inline Confirm/Deny)

Once the host is running with no paired devices — or whenever you click **Pair Phone via QR…** (two-playing-cards icon) in the popover footer — SudoLoco renders the inline pairing card:

- **Full-width styled QR code:** `262×262` warm-ivory QR inside four gold corner brackets (`QRBracketFrameView`) with a rotating dark/gold center medallion (Papi Sombrero with gold chain, taco, whiskey, chili — all 4/4 variants verified decodable via CoreImage `CIDetector` in `SudoLoco --self-test`).
- **Sharing & Handoff:**
  - **Send:** Opens macOS `NSSharingServicePicker` (AirDrop, Messages, etc.) with the single-use pairing URL.
  - **Copy Link:** Copies the pairing payload to the local-only clipboard (`NSPasteboard.ContentsOptions.currentHostOnly`) and automatically clears it after 60 seconds while the app stays running.
  - **Rotate QR:** Issues a fresh single-use pairing token, invalidating the previous code.
  - **Apple Handoff:** Opening the popover advertises the configured HTTPS PWA URL via `NSUserActivityTypeBrowsingWeb` so nearby Apple devices can open the web app directly.
- **Inline animated Confirm/Deny card (`pending_pair.json`):** In user mode, `macos/Host.swift` launches `loco` with `SUDOLOCO_GUI_CONFIRM=1`. When your phone completes the QR handshake, the daemon writes `pending_pair.json`. `macos/main.swift` polls for it, auto-opens the popover on a new fingerprint, and displays **Approve New Device?** with the truncated peer ID and fingerprint plus animated **✓ Confirm** / **✕ Deny** buttons (writing mode `0600` `pending_pair_decision.json`). Once a phone is paired, the QR card hides automatically and connected devices appear in the expandable **Paired Devices** card.

> **Security note:** Pairing links and QR payloads are sensitive single-use credentials. Compare the displayed host prefix before enrolling a passkey, and note that live Step 3 `pairing_fingerprint` display on the phone PWA is currently missing (tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)).

### 3. Lift-Off System Settings Permission Cards (Accessibility & Screen Recording)

Missing macOS privacy permissions surface inline inside the popover as dark-obsidian/gold **`SetupStepCard`** items (**Notification Forwarding** for Accessibility, and **Live Peek & Captures** for Screen Recording once at least one phone is paired):

1. Clicking **Allow** keeps the popover pinned open, opens the exact macOS System Settings Privacy pane (`Privacy_Accessibility` or `Privacy_ScreenCapture`), and lifts a borderless non-activating floating `NSPanel` (`macos/Permissions.swift`) out of the dropdown to dock directly beneath the System Settings list (tracking the System Settings window at 30 Hz).
2. The docked guide displays a bouncing gold upward arrow and a System-Settings-matched **`DraggableSettingsRow`** carrying `SudoLoco.app`'s physical icon (`AppIcon.icns`), letting you drag **SudoLoco** straight up into the System Settings list.
3. **Quit & Reopen resilience:** Accessibility grants are detected live while the guide tracks System Settings; Screen Recording requires macOS's **Quit & Reopen** after toggling on, so the guide surfaces `"Toggle on, then click Quit & Reopen"`. On grant, the card turns emerald green (`✓ Unlocked — Papi's in!`), glides back into the popover, plays a spring checkmark animation, and slides away.

### 4. Controls, Biometrics & 1-Click Verification

When paired and the QR card is hidden, the popover shows:

- **Paired Devices card:** Shows count, hostname, and truncated `iroh` NodeID (click to copy NodeID when unpaired, or expand to inspect paired devices and `Passkey` / `Pending` badges).
- **Controls card:**
  - **Forward Notifications:** Best-effort banner forwarding via Accessibility polling of `com.apple.notificationcenterui` (`macos/Desktop.swift`). Excludes widgets, unknown windows, and locked sessions, and never reads the notification database. Focus modes, hidden previews, grouping, localization, or OS updates may alter or suppress fields.
  - **Live Peek (`Off` / `Active Window` / `Full Display`):** Uses ScreenCaptureKit (`macOS 14+`) when Screen Recording is granted. **Full Display** includes other visible windows; active-window blocklist checks apply to the frontmost window only (see [IMPROVEMENTS.md](IMPROVEMENTS.md)).
  - **Quick Shell:** Separate opt-in behind an explicit confirmation modal; restarts `sudoloco-agent` with `SUDOLOCO_ALLOW_SHELL=1` and grants terminal-capable peers command execution as your Mac user. Remote input additionally requires the daemon's `allow_remote_input` rule, an active stream, and Accessibility; pointer input targets the focused window and some Linux keys have no macOS mapping.
  - **Send Test Alert:** 1-click button that enables notification forwarding (if off) and sends a synthetic `SudoLoco` test banner through `sudoloco-agent`.
  - **Test sudo:** 1-click button that executes `/usr/bin/sudo -k true` once the experimental System PAM host is installed and armed.
- **Biometrics card (`Touch ID Authentication`):** Displayed automatically on Macs where `LAContext` reports hardware biometrics (`Touch ID`, `Face ID`, or `Optic ID`), offering local **Verify with Touch ID…** confirmation via `LAContext.evaluatePolicy(.deviceOwnerAuthentication)`.
- **Remote sudo card (`RemoteSudoCard`):** Shown when paired and System PAM is not yet armed, offering **Copy Setup Cmd** or **Arm Now**. *(Known UI polish bug: the header armed switch is currently enabled in user mode even though user-mode daemons never authorize `sudo` — tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md).)*
- **Footer & shortcuts:** Version row, **Pair Phone via QR…** / **Hide Pairing QR**, **Start at Login** (`SMAppService.mainApp`), **Refresh** (`⌘R`), and **Quit SudoLoco** (`⌘Q`). Pressing `Esc` glides back an active Lift-Off permission guide or closes the popover.

---

## Headless Mode & Profile Storage

The menu-bar binary also supports headless operation against the same user profile (`~/.local/share/sudoloco`, mode `0700`). Configure once and quit any running GUI instance before launching another supervisor. Replace `phone.example.org` with your PWA hostname:

```sh
app=/Applications/SudoLoco.app/Contents/MacOS/SudoLoco
"$app" --configure phone.example.org
"$app" --headless
```

In another terminal, inspect or adjust the running profile (note that `qr` rotates the pairing token and prints private JSON):

```sh
app=/Applications/SudoLoco.app/Contents/MacOS/SudoLoco
"$app" status
"$app" qr
"$app" toggle --forward true
"$app" toggle --screenshots window
```

- **Profile & secrets:** User state lives in `~/.local/share/sudoloco` (`0700`). Optional Worker relay tokens (`SUDOLOCO_HOST_TOKEN`, `SUDOLOCO_PHONE_TOKEN`) are read from the environment or `~/.config/sudoloco/hub-secrets.env`. Keep these directories private; deleting the profile destroys host identity and pairings.
- **Custom profile override:** Setting `SUDOLOCO_PROFILE=/path/to/dir` targets an isolated profile (note: `macos/Host.swift` currently persists `SUDOLOCO_PROFILE` to `UserDefaults` `lastProfileDir` — tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)).
- Headless mode omits the status item and popover; notification polling and ScreenCaptureKit capture still require a logged-in, unlocked desktop session with macOS permissions granted.

---

## Optional System Host & Remote `sudo` (🔴 Experimental — Unverified Live)

> **Status: 🔴 Incomplete / Do Not Use on Daily-Driver Machines.**
> The regular installer never edits PAM, and a user-owned daemon must never authorize `sudo`. The separate system installation (`macos/install-system.sh`, `macos/system-host`, `macos/pam_sudoloco.m`, `macos/dev.sudoloco.host.plist`) is designed to run a root `LaunchDaemon` with a separate identity under `/private/var/db/sudoloco`, a root-only `pam.sock`, and an owner-assigned `agent.sock`, wired into `/etc/pam.d/sudo_local`.
>
> **Known active blockers (tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)):**
> 1. **Broken bundled installer path:** `RemoteSudoCard` copies a command pointing at `SudoLoco.app/Contents/Resources/System/install-system.sh`, but `macos/install-system.sh` resolves `app=../SudoLoco.app`, which only exists from the sibling `bundle/System/` directory.
> 2. **Unsigned bundled PAM module:** `scripts/package-mac.sh` signs `bundle/System/pam_sudoloco.so` but does not sign `SudoLoco.app/Contents/Resources/System/pam_sudoloco.so`. In addition, macOS PAM module signature policy may refuse ad-hoc signed modules — never disable SIP or system protections to load it.
> 3. **Startup race:** Chaining `install && enable-pam` can race `launchd` creating `/private/var/db/sudoloco/pam.sock`.
> 4. **Missing GUI confirm & token env in `system-host`:** `macos/system-host` does not export `SUDOLOCO_GUI_CONFIRM=1` or `SUDOLOCO_HOST_TOKEN`, and sets `SUDOLOCO_DATA_DIR=/private/var/db/sudoloco/private` while `macos/main.swift` polls `/private/var/db/sudoloco/pending_pair.json`.

For isolated testing on a disposable Mac with a separate recovery root/terminal session open, review `bundle/System/install-system.sh`, `macos/system-host`, and `macos/pam_sudoloco.m` before running any privileged command. Run from the extracted `bundle/` directory (not `Contents/Resources/System/`):

```sh
# 1. Quit the user app, then install the root LaunchDaemon (starts disarmed; PAM untouched)
sudo ./System/install-system.sh install phone.example.org   # add --worker for Worker push

# 2. Reopen SudoLoco, pair the new system identity (no user pairings migrate), and verify passkey enrollment
# 3. Once /private/var/db/sudoloco/pam.sock exists, enable the single sudo_local line:
sudo ./System/install-system.sh enable-pam
```

Arm via the menu, then verify `sudo` approval, local password fallback, disarm, denial, and offline behavior in a second terminal before trusting it. To roll back from your recovery session:

```sh
sudo ./System/install-system.sh disable-pam
sudo ./System/install-system.sh uninstall   # removes job & binaries; preserves /private/var/db/sudoloco
```

---

## Building, Packaging & Local Verification

Full toolchain prerequisites and cross-platform build details live in [HACKING.md](../HACKING.md) and [macos/AGENTS.md](../macos/AGENTS.md). Quick summary for Apple Silicon (Rust via `rustup`, Python 3.10+, full Xcode, Casket):

```sh
# Offline Casket host + macOS bundle build
scripts/get-casket.sh
cargo fetch --locked --target "$(rustc -vV | sed -n 's/^host: //p')"
build=$(mktemp -d)/sudoloco
python3 scripts/casket-build.py "$build"

# Ad-hoc sign, run --self-test (includes 4/4 CoreImage CIDetector styled QR checks), and build .pkg/.zip
scripts/package-mac.sh "$build"
(cd "$build-mac" && shasum -a 256 -c SHA256SUMS)

# Disposable unprivileged host + legacy --test-menu + synthetic agent IPC smoke check
python3 scripts/test-mac-host.py "$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco"
```

### Packaged Integration & Unprivileged PAM Checks

With the local PWA preview served on loopback port `18765` (`node scripts/serve-preview.cjs`) and Playwright full Chromium available:

```sh
EXE="$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco" node scripts/pwa-mac-pair.cjs
clang -Wall -Wextra -Werror scripts/test-mac-pam.c -lpam -o "$build-mac/check-pam"
"$build-mac/check-pam" "$build-mac/bundle/System/pam_sudoloco.so"
```

- `scripts/pwa-mac-pair.cjs` pairs a disposable profile using a virtual authenticator, checks synthetic notification badge delivery, swaps to a synthetic JPEG Live Peek fixture, and verifies rendered canvas pixels. Set `KEEP_TEST_PROFILE=1` only when debugging (the retained directory contains test keys and screenshots).
- `scripts/test-mac-pam.c` runs unprivileged and verifies that non-`sudo` services and `root` return `PAM_IGNORE` without invoking `sudo` or touching `/etc/pam.d/`.
- **Verification gaps:** None of the macOS checks run in GitHub Actions CI yet; `--test-menu` exercises the legacy `NSMenu` fallback rather than the `NSPopover` UI or `pending_pair.json` flow; physical iPhone enrollment, real Notification Center banners, real ScreenCaptureKit streaming, Login Items persistence, and live System PAM require manual Mac + iPhone verification (see [DEVICE-CHECK.md](DEVICE-CHECK.md)).

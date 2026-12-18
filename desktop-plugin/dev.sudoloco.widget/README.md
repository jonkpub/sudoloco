# `dev.sudoloco.widget` — Omarchy Bar Widget

> **Maturity: 🟡 In Progress / Preview**
> - Local helper smoke test (`scripts/check-widget.sh`) covers 3 of 8 helper actions (`status`, `qr`, `toggle`), is gated on unused `qrencode` in `scripts/verify.sh`, and is **not run in CI**.
> - **Unverified live** on a target Linux Omarchy desktop session.
> - **Known blocker on root `systemd` installs:** `scripts/install.sh` omits `SUDOLOCO_GUI_CONFIRM=1` / `SUDOLOCO_GUI_DIR`, and `crates/daemon/src/pairing.rs` writes `pending_pair.json` with mode `0600` owned by `root`, which blocks the desktop user from reading or confirming pairings inline — tracked in [docs/IMPROVEMENTS.md](../../docs/IMPROVEMENTS.md).

Native Quickshell / Omarchy top-bar widget for SudoLoco (`BarWidget.qml`, `PopupContent.qml`, `PapiMark.qml`, `sudoloco-widget-helper.sh`).

---

## Bar Slot & Control-Center Popup Layout

### Top-Bar Button (`BarWidget.qml` + `PapiMark.qml`)

- Renders the canonical 24×24 **`PapiMark.qml`** Canvas icon (Papi Sombrero inside Face ID brackets; dimmed to 45% opacity and tinted urgent when disarmed) plus a live status corner dot (urgent red when disarmed, green `#5ec269` when armed with paired devices, warning amber when armed with zero devices).
- **Left click** toggles the `PopupCard`; **middle click** triggers `refreshStatus()`.

### Control-Center Popup (`PopupContent.qml`)

The popup opens to a header row plus a 3-card Control-Center layout (with conditional inline setup/confirmation banners):

1. **Header Row:** `PapiMark`, **SudoLoco** title, live connection subtitle (`Direct P2P · Connected`, `iroh P2P · Connected`, or `Host Offline`), status label (`Running` / `Disarmed` / `Offline`), and the **Remote sudo** `ToggleSwitch`.
2. **Card 1 — Paired Devices (`devicesCard`):** Shows device count (`Ready to Pair` / `1 Device Paired` / `N Devices Paired`), hostname + shortened `iroh` NodeID, status dot, and an expandable list of paired phones showing `Passkey` or `Paired` status.
   - **Conditional Inline Confirm/Deny Card (`pairConfirmCard`):** Appears automatically whenever a valid `pending_pair.json` is readable, displaying truncated peer ID and hex fingerprint with **Confirm** and **Deny** buttons (`pair-decision` action). *(Blocked on root `systemd` installs until permissions are shared — see maturity banner above.)*
   - **Conditional Agent Stopped Card (`agentStoppedCard`):** Appears when the system daemon is online (`sudoloco.service`) but the user desktop agent (`sudoloco-agent.service`) is stopped, with a 1-click **Start Agent** button.
3. **Card 2 — Dynamic Center Card (swaps between QR Pairing and Controls):**
   - **Scan QR Code (`qrCard`):** Shown automatically when the host is online with zero paired peers, or manually via **Pair Phone via QR…** in the footer. Displays a full-width warm-ivory (`#fffbf2`) QR inside four warm-gold Canvas corner brackets with a centered dark/gold medallion that rotates through `PAPI` (`PapiMark`), 🌮, 🥃, and 🌶️ on each rotation, plus `Confirm <shortNodeId>`, **Copy Link** (`wl-copy`), and **Rotate QR**. Auto-hides once a phone pairs.
   - **Controls (`controlsCard`):** Shown when paired and the QR view is hidden. Includes **Forward Notifications** toggle, **Live Peek** segmented selector (`Off` / `Window` / `Display`), a warning hint when `grim` is missing, and a 1-click **Send Test Alert** button (when paired and `notify-send` is available).
4. **Card 3 — Adaptive Fingerprint Card (`biometricCard`):** Shown only when paired, QR is hidden, and local fingerprint hardware is detected via `fprintd-list` or D-Bus (`net.reactivated.Fprint`). Prompts to enroll with `fprintd-enroll` if no prints are registered, or runs **Verify Fingerprint…** (`timeout 15 fprintd-verify`).
5. **Warning Banner & Footer:** Surfaces permission/helper notes when present, followed by version status, **Pair Phone via QR…** / **Hide Pairing QR**, and **Refresh**.

---

## Helper Capabilities & Environment Auto-Detection

`sudoloco-widget-helper.sh` validates all actions, keys, values, paths, and URLs strictly before invoking `loco` or system utilities (never interpolating untrusted strings into shell commands).

- **Auto-detected host capabilities (reported in `status` JSON):**
  - `sudoloco.service` (system systemd unit) and `sudoloco-agent.service` (user systemd unit)
  - PAM integration in `/etc/pam.d/sudo` (`sudoloco-pam` or `pam_sudoloco.so`)
  - Fingerprint hardware & enrollment via `fprintd-list` / `busctl` (`net.reactivated.Fprint`)
  - `grim` (Wayland screenshot capture for Live Peek), `wl-copy` + `WAYLAND_DISPLAY` (clipboard copy), and `notify-send` (test alert)
  - Pending pairing request in `${SUDOLOCO_GUI_DIR:-/run/sudoloco/gui}/pending_pair.json` or `${SUDOLOCO_DATA_DIR:-/var/lib/sudoloco}/pending_pair.json`
- **Supported helper commands (8):** `status`, `qr`, `toggle <armed|forward|screenshots> <value>`, `copy-url`, `verify-fp`, `start-agent`, `test-notify`, `pair-decision <approve|deny> <fingerprint>`.

---

## Strings (`i18n`), QR File Privacy & Permissions

- **Localization status:** Most user-facing labels load from `i18n/en.json` via `Commons.Translations`, **not all**: a few fallback/prefix strings remain hardcoded in English in QML (`BarWidget.qml`: `"Direct P2P"`, `"Phone"`; `PopupContent.qml`: `"Linux"`, `"Device: "`, `"Fingerprint: "`, `"Confirm "`) and in `sudoloco-widget-helper.sh` JSON error/notification payloads.
- **QR file creation & privacy:**
  - Opening the popup while the host is online with **zero paired peers** automatically calls `regenerateQr()` (`PopupContent.qml`), writing `pair.png` and `pair.url` with mode `0600` inside `${XDG_STATE_HOME:-$HOME/.local/state}/sudoloco` (mode `0700`).
  - Once at least one device is paired, new QR files are created only when you explicitly click **Pair Phone via QR…** or **Rotate QR**. Each rotation invalidates the previous token; `status` refreshes alone never overwrite existing QR files.
  - While the popup is open with zero paired peers or an active `pending_pair`, `BarWidget.qml` polls `status` once per second; zero polling timers run while the popup is closed.
- **Root state permissions:** Status and toggles depend on the `loco` CLI and its state directory permissions. When `loco` cannot access root-owned state, the widget degrades to an unavailable/permission-note state and fails closed. For root-owned installations, use `sudo loco qr` in a terminal — never grant the unprivileged desktop user read access to `/var/lib/sudoloco/state.json`.

---

## Installation & Local Verification

Copy or symlink the plugin into Omarchy's plugin directory, validate, and place it on the right section of the bar:

```bash
cp -r desktop-plugin/dev.sudoloco.widget ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy plugin validate ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy bar put dev.sudoloco.widget --section right
```

### Visual Preview (Omarchy)

```bash
omarchy agent look plugin ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy agent look plugin ~/.config/omarchy/plugins/dev.sudoloco.widget --set popupOpen=true
```

### Isolated Helper Check

Requires `jq` and a locally built `target/debug/loco` binary (uses a disposable temp state directory and does not touch system state):

```bash
cargo build -p sudoloco-daemon --bin loco
./scripts/check-widget.sh
```

See [HACKING.md](../../HACKING.md) for the broader local verification matrix and [docs/IMPROVEMENTS.md](../../docs/IMPROVEMENTS.md) for tracked widget/installer gaps.

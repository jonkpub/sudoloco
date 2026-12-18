# `dev.sudoloco.widget` — Omarchy Bar Widget

Native Quickshell / Omarchy top-bar widget for `sudoloco` (`sudo-touch-v2`).

## Popup layout

The popup is deliberately simple: status, two toggles, one pairing button.

- **Status**: armed/paused pill with refresh, and an iroh mesh card showing
  the local NodeID, control-plane mode (`Direct P2P` vs `Worker URL`, plus a
  `sudo-touch v1 active` marker when the v1 service is up), and paired
  devices with passkey status.
- **Two toggles**:
  - **Remote sudo** (`Armed` / `Disarmed`)
  - **Notification Forwarding** (`On` / `Muted`)
- **Pair Phone via QR**: opens a dedicated pairing view with a **Back**
  button, a scannable QR (white quiet-zone wrapper on dark themes), and
  `New QR` / `Copy Link` (`wl-copy`) actions.

All user-facing strings come from `i18n/en.json` via `Commons.Translations`.

## Permissions and QR privacy

Status and toggles depend on the v2 CLI and its state permissions. When the CLI is unavailable, the widget shows an unavailable state and pairing fails closed. Use the terminal QR command for root-owned installations. Do not grant the desktop user read access to the root state file.

The widget creates QR files only on explicit request. The image and copied link live in the private sudoloco state directory with mode 0600. Each new code invalidates the prior code. Status refresh alone leaves it unchanged.

## Installation

Copy or symlink the plugin into Omarchy's plugin directory, validate, and place it on the right section of the bar:

```bash
cp -r desktop-plugin/dev.sudoloco.widget ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy plugin validate ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy bar put dev.sudoloco.widget --section right
```

## Preview / Visual Check

```bash
omarchy agent look plugin ~/.config/omarchy/plugins/dev.sudoloco.widget
omarchy agent look plugin ~/.config/omarchy/plugins/dev.sudoloco.widget --set popupOpen=true
```

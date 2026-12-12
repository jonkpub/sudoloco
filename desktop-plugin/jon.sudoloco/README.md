# `jon.sudoloco` — Omarchy Bar Widget

Native Quickshell / Omarchy top-bar widget for `sudoloco` (`sudo-touch-v2`).

## Features
- **Top-bar indicator**: Fingerprint / shield status icon with live armed/paired status dot.
- **iroh Mesh card**: Displays local host `NodeID`, control-plane mode (`Direct P2P` vs `Worker URL`), and paired devices with passkey status.
- **Quick Toggles**:
  - **Remote sudo** (`Armed` / `Disarmed`)
  - **Notification Forwarding** (`On` / `Muted`)
  - **Screenshots** (`Window` / `Display` / `Off`)
- **Phone Setup QR**: Scannable QR card (white quiet-zone wrapper on dark themes) with `New QR` and `Copy Link` (`wl-copy`) actions.

## Installation

Copy or symlink the plugin into Omarchy's plugin directory, validate, and place it on the right section of the bar:

```bash
cp -r desktop-plugin/jon.sudoloco ~/.config/omarchy/plugins/jon.sudoloco
omarchy plugin validate ~/.config/omarchy/plugins/jon.sudoloco
omarchy bar put jon.sudoloco --section right
```

## Preview / Visual Check

```bash
omarchy agent look plugin ~/.config/omarchy/plugins/jon.sudoloco
omarchy agent look plugin ~/.config/omarchy/plugins/jon.sudoloco --set popupOpen=true
```

# SudoLoco UX & Launch Roadmap (TODO)

Tracked items captured during physical device testing, desktop onboarding polish, and launch prep.

## Completed — Pairing, Onboarding & Cross-Platform UX

- [x] **Liquor-pouring connecting animation during pairing**:
  Themed tequila-pouring animation in the pairing sheet while waiting for the iroh/passkey handshake (`crates/app/src/ui/pour.rs` + `ui.rs`, respecting `prefers-reduced-motion`).
- [x] **Smooth QR camera dismiss, 1080p autofocus, tap-to-focus & flashlight toggle**:
  Eased camera overlay dismiss (`dismissScanOverlay()`), 1080p continuous autofocus, tap-to-focus gold ring, conditional torch toggle, and clean iOS camera error copy (`crates/app/web/bridge.js`).
- [x] **Mascot login wink & mouth-curl animation polish**:
  Smooth, natural wink + smile animation in `crates/app/web/index.html`.
- [x] **Onboarding welcome & next-steps notifications + actionable Activity feed cards**:
  Welcome & next-steps push notifications (`bridge.js` + `sw.js`) plus wrapped, actionable **Welcome to SudoLoco** and **Next steps** Activity feed cards with **Quick Shell**, **Live Peek**, and **Enable Alerts** actions (`crates/app/src/state.rs` + `ui.rs`).
- [x] **Remove optional `SCREENSHOTS_R2` Worker bucket & rebrand Worker to `sudoloco-hub`**:
  Deleted `sudo-touch-screenshots` R2 bucket and legacy `sudo-touch-hub` Worker; live Worker deployed at `https://sudoloco-hub.newbpwn.workers.dev` with zero R2 bindings.
- [x] **`loco` CLI binary (`sudo loco pair` / `loco pair`)**:
  Canonical `loco` binary with zero legacy symlinks and automatic live-daemon detection (`crates/daemon/src/main.rs` + `scripts/install.sh`).
- [x] **macOS native AppKit `NSPopover` menu-bar app (`macos/`)**:
  - Canonical 24×24 Papi Sombrero top-bar icon + live pending notification badge count beside Papi.
  - 1-click inline `WelcomeSetupCard` (Quick Start SudoLoco Cloud + collapsible custom domain).
  - Full-width SudoLoco styled QR codes (Papi / 🌮 / 🥃 / 🌶️, `CIDetector` 4/4 verified in `--self-test`), AirDrop/Messages **Send**, and Apple Handoff.
  - Inline animated green **Confirm** / red **Deny** pairing approval card (`pending_pair.json`).
  - Multimodal inline macOS setup cards that collapse cleanly, lift off above the dropdown (`.popUpMenu + 2`), track System Settings live at 30 fps, offer physical `AppIcon.icns` drag-and-drop pickup, and celebrate with a felt-emerald green spring `✓` + slide-away on grant.
  - Rootless System PAM / Remote `sudo` auto-detection, bundled `System/` resources, 1-click **Send Test Alert** & **Test sudo**, Touch ID hardware detection, `⌘R`/`⌘Q` shortcuts, and macOS **Quit & Reopen** profile/token resilience.
- [x] **Linux Omarchy desktop widget parity (`desktop-plugin/dev.sudoloco.widget/`)**:
  - Canonical `PapiMark.qml` top-bar & header icon, matching 3-card Control-Center layout, warm gold QR brackets + obsidian-gold Papi medallion, `fprintd` / D-Bus adaptive fingerprint detection, headless Unix `confirm_pairing_via_gui_file()`, inline Confirm/Deny card, and systemd/PAM/`grim`/`wl-copy`/`notify-send` auto-detection with 1-click **Start Agent** & **Send Test Alert**.
- [x] **iPhone PWA deep-link, push-status & empty-state polish**:
  Unblocked AirDrop/Camera `#/pair?...` deep links on Step 1, auto-detected iOS push `denied` / `needs-homescreen` states with 2-tap fix + **Re-check**, Step 4 `"Enabling…"` loading + auto-close, Step 3 rescan escape hatch, and empty-feed **Pair a computer** CTA.

---

## Remaining Launch Blockers

### Live End-to-End Verification
- [ ] **macOS System PAM (`sudo`) live end-to-end test**:
  Run `sudo bash install-system.sh install <domain> --worker` + `enable-pam` on macOS, then click **Test sudo** (`sudo -k true`) to verify real Terminal `sudo` → Face ID approval end-to-end.
- [ ] **Linux live daemon & Omarchy widget verification (`vorps@fin`)**:
  Install & start `sudoloco.service`, `sudoloco-agent.service`, and `/etc/pam.d/sudo` on `vorps@fin` and visually verify the upgraded `PopupContent.qml` widget + inline `pending_pair.json` Confirm/Deny flow.

### Release & Distribution
- [ ] **Apple Developer ID code signing & notarization (`macos/`)**:
  Sign `SudoLoco.app` and `SudoLoco.pkg` with Developer ID Application + Installer certificates and notarize via `xcrun notarytool` (`scripts/package-mac.sh`) so external users avoid Gatekeeper quarantine, repeated Firewall prompts, and TCC permission resets.
- [ ] **Production custom domain cutover**:
  Attach the canonical custom domain (e.g. `app.sudoloco.dev`) to `sudoloco-hub` on Cloudflare Workers and update the Quick Start default in `macos/Popover.swift` and `docs/`.
- [ ] **Native iOS app signing & Universal Links (`ios/`, optional if launching PWA-first)**:
  Configure Apple Developer Team provisioning, TestFlight/App Store signing, and `apple-app-site-association` for Universal Links.

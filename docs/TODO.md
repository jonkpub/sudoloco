# SudoLoco Launch Checklist (TODO)

Use [the alpha checklist](ALPHA.md) for the reduced Linux and phone trial.
This page tracks the broader launch, including desktop and Mesh work.

Living launch checklist tracking desktop/phone UX readiness, hardware sign-off, and release gates.  
For all verified P0/P1/P2 code, security, CI, and architecture items with exact `file:line` proofs, see the canonical register in **[docs/IMPROVEMENTS.md](IMPROVEMENTS.md)** (zero duplicated details here).

---

## Completed — Pairing, Onboarding & Cross-Platform UX

- [x] **PWA pairing & onboarding polish**: tequila-pouring connecting animation (`crates/app/src/ui/pour.rs`, respecting `prefers-reduced-motion`), 1080p autofocus/tap-to-focus/torch QR scanner (`crates/app/web/bridge.js`), mascot wink/smile (`crates/app/web/index.html`), AirDrop/Camera `#/pair?...` deep-link unblock, iOS push `denied`/`needs-homescreen` recovery, Step 4 auto-close, and actionable Welcome/Next-steps feed cards.
- [x] **Hub Worker rebrand & R2 removal**: removed the optional screenshot R2 bucket and rebranded the Hub Worker to `sudoloco-hub` (`worker/cloudflare.config.ts`) serving the Rune PWA via `ASSETS` with zero object-store bindings.
- [x] **`loco` CLI binary (`sudo loco pair` / `loco pair`)**: canonical `loco` binary with zero legacy symlinks and automatic live-daemon detection (`crates/daemon/src/main.rs`, `scripts/install.sh`).
- [x] **macOS native AppKit `NSPopover` menu-bar app (`macos/`)**: 24×24 Papi Sombrero icon + pending badge, 1-click inline `WelcomeSetupCard`, 4/4 `CIDetector`-verified styled QR + AirDrop/Handoff, inline Confirm/Deny card (`pending_pair.json`), Lift-Off System Settings drag guide, Touch ID card, 1-click **Send Test Alert** & **Test sudo**, `⌘R`/`⌘Q`, and Quit & Reopen resilience.
- [x] **Linux Omarchy desktop widget (`desktop-plugin/dev.sudoloco.widget/`)**: `PapiMark.qml` top-bar icon, 3-card Control-Center layout, styled gold QR brackets, `fprintd`/D-Bus fingerprint detection, inline Confirm/Deny card, and systemd/PAM/`grim`/`wl-copy`/`notify-send` status cards.

---

## Remaining Launch Blockers

### 1. Pre-Launch Code, Security & CI Gates
Track and close all **8 P0 blockers** and **12 P1 reliability / CI-parity items** in **[docs/IMPROVEMENTS.md](IMPROVEMENTS.md)**:
- [ ] **Mesh P0 security & execution fixes** — server-pinned attestation keys/measurements + atomic nonce consumption, `await` on `attestChallenge`, and Ed25519-enrolled node auth for `/claim`/`/complete` ([IMPROVEMENTS.md § P0](IMPROVEMENTS.md#p0--critical-security-auth--install-blockers)).
- [ ] **Daemon, Agent, PWA & Installer P0 fixes** — visible-window secret-manager blocklist on `ContextRequest` & Linux stream input, WebAuthn CBOR depth / `localhost` / `crossOrigin` / COSE `alg` hardening, macOS `install-system.sh`/`pam_sudoloco.so`/`system-host`/`pending_pair.json` fixes, and Linux root `0600` `pending_pair.json` permissions ([IMPROVEMENTS.md § P0](IMPROVEMENTS.md#p0--critical-security-auth--install-blockers)).
- [ ] **P1 reliability & CI parity** — 30s idle `agent.sock`/`vault-agent.sock` disconnect fix, QUIC `read_msg` pipelining, `apply_rules_update` lock + broadcast, PsychoScript `routeNotification` preservation, non-blocking `complete_pairing`, global `/api/audit` `gid`, `volumes/` constant-time + chunked-cap fixes, all 11 clippy warnings, CI vs `scripts/verify.sh` parity (`macos-latest`, `scripts/mesh/blob`, `environment-check.mjs`, `publish-handbook.py --check`), real async `workerd` Wave 1–7 suite, and repairing/retiring the 4 broken `site/` scripts ([IMPROVEMENTS.md § P1](IMPROVEMENTS.md#p1--high-reliability-fixes--citest-parity-gaps)).

### 2. Live End-to-End Hardware Verification
- [ ] **macOS System PAM (`sudo`) live end-to-end test** *(blocked on macOS installer P0 fix)*: run `sudo bash install-system.sh install <domain> --worker` + `enable-pam`, then verify Terminal `sudo -k true` → iPhone Face ID approval end-to-end.
- [ ] **Linux live daemon & Omarchy widget verification (`user@linux-host`)** *(blocked on Linux `pending_pair.json` P0 fix)*: install & start `sudoloco.service`, `sudoloco-agent.service`, and `/etc/pam.d/sudo` on a disposable Linux desktop host and verify `PopupContent.qml` + inline Confirm/Deny + `sudo` approval.
- [ ] **Physical iPhone Home Screen checklist**: complete remaining device sign-off items in [docs/DEVICE-CHECK.md](DEVICE-CHECK.md) (11/14 items pending).

### 3. Release & Distribution
- [ ] **Apple Developer ID code signing & notarization (`macos/`)**: sign `SudoLoco.app`, bundled `pam_sudoloco.so`, and `SudoLoco.pkg` with Developer ID certificates and notarize via `xcrun notarytool` (`scripts/package-mac.sh`).
- [ ] **Production custom domain cutover**: attach the canonical custom domain (e.g., `app.sudoloco.dev`) to `sudoloco-hub` on Cloudflare Workers and replace `<hub>.workers.dev` defaults in `macos/Popover.swift` and docs.
- [ ] **Native iOS app signing & Universal Links (`ios/`, optional if launching PWA-first)**: wire live `iroh`/WebAuthn/APNs/Keychain (currently a sample-data preview harness per [ios/README.md](../ios/README.md)) and configure Apple Developer Team provisioning + `apple-app-site-association`.

---

## Post-Launch Structural Hygiene & Roadmap

Tracked in **[docs/IMPROVEMENTS.md § P2](IMPROVEMENTS.md#p2--mitchell-hashimoto--anomaly-structural-hygiene--vision-graduation)**:
- Rust workspace `[workspace.lints]`, `clippy.toml`, `deny.toml`, `cargo machete`, `line-tables-only` dev debuginfo, release `overflow-checks = true`, 800/1,500 file-size ratchet, single integration-test binary per crate, `typos.toml` + privacy CI gate, and default-on `--dry-run` on remaining mutating scripts.
- Per-environment Deadbolt references and rotation, binding `UNKERNEL_SANDBOX_URL` / `UNKERNEL_ENVIRONMENTS` providers, non-root Unkernel guest isolation, per-device Hub Worker auth, and graduating Oracle/Azure/Grok beyond 1,024-byte SHA-256 previews.

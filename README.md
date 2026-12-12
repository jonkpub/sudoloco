# <img src="assets/icons/web_pwa/icon-192x192.png" width="36" align="absmiddle" /> sudoloco (`sudo-touch`)

**Zero-trust remote `sudo` Face ID / WebAuthn approvals, signed audit history, rule-filtered desktop notifications, Live Peek window streaming, Ghostty-style Quick Shell, and resumable PsychoScript gates.**

`sudoloco` (repo crates `sudo-touch-*`) splits authority cleanly across **two planes**:

1. **Control & History Plane (Always-Live Cloudflare Worker + SQLite `UserHubDO` + optional R2):**
   Serves the **Rune** (`wasm32-unknown-unknown`) PWA over HTTPS, fans out encrypted events over WebSocket Hibernation, stores an E2EE Ed25519 hash-chained audit log and notification history in `UserHubDO`, syncs encrypted `NotificationRules`, and sends **blind** RFC 8291/8292 Web Push wakeups. **Zero auth tokens, WebAuthn assertions, `sudo` approvals, or password manager secrets ever touch Cloudflare.**
2. **Direct Device Auth, Stream & Vault Lanes (`iroh` 1.7 QUIC P2P, 3 Isolated ALPNs):**
   Connects the Rune + `iroh` WASM client running in your phone's browser directly to the host daemon (`sudo-touchd`) by pinned cryptographic `NodeID` across three dedicated ALPNs:
   - `/sudo-touch/auth/1`: live `sudo` challenges, Face ID ES256 assertions, sanitized optional deny reasons, Skip-R2 live screenshots (`ContextFetch`), Brain P2P transfers, and PsychoScript VM gates (`VmTeleport`/`VmResume`).
   - `/sudo-touch/stream/1`: `voxl`-style Live Peek window streams (`StreamStart` / WebCodecs `VideoDecoder`) + opt-in remote input.
   - `/sudo-touch/vault/1`: optional Deadbolt vault RPCs, separately gated by `can_vault` and a 5-minute WebAuthn Face ID unlock session.

---

## Architecture Overview

```
+-------------------------------------------------------------------------+
| Phone PWA (Rust -> Rune + iroh 1.7 WASM + sudo-touch-policy, WebAuthn)  |
+---------------------------+--------------------------+------------------+
                            |                          |
          HTTPS / WSS +     |                          |  Direct QUIC P2P (iroh 1.7)
          Blind Web Push    |                          |  /auth/1 · /stream/1 · /vault/1
          (E2EE Envelopes)  |                          |  Pinned NodeIDs + Scoped Lanes
                            v                          v
+----------------------------------+        +-----------------------------+
| Cloudflare Worker + UserHubDO    |        | Linux Host (root)           |
| - Static Rune WASM PWA           |        | sudo-touchd                 |
| - WebSocket Hibernation fanout   |        | - Owns pam.sock (0600)      |
| - E2EE Audit Chain & Feeds       |        | - Owns agent.sock (0660)    |
| - Synced Encrypted Rules         |        | - Verifies WebAuthn ES256   |
| - Optional R2 Encrypted Archive  |        | - LRU Skip-R2 Cache         |
| - NO /api/approve or /api/auth   |        | - Offline Fail-Fast (<1s)   |
+----------------------------------+        +--------------+--------------+
                                                           | 4-byte LE len
                                                           | JSON frames (8 MiB cap)
                                                           v
                                            +-----------------------------+
                                            | Desktop Session Agent       |
                                            | sudo-touch-agent            |
                                            | - Passive D-Bus Monitor     |
                                            | - Local Mute/Priority Filter|
                                            | - Hyprland + grim Capture   |
                                            | - Secret-App Blocklist      |
                                            | - Live Peek / Optional      |
                                            |   deadbolt-plugin Bridge    |
                                            +-----------------------------+
```

### Privilege Split & Local Binaries

| Crate | Binary | Runs as | Responsibility |
| --- | --- | --- | --- |
| `crates/pam-helper` | `sudo-touch-pam` | invoked by `pam_exec` | Captures `PAM_USER`, `PAM_RUSER`, `PAM_TTY`, `PWD`, and `/proc` 5-ancestor `process_chain`; talks to `/run/sudo-touch/pam.sock` (`0600`); exits `0` only on `{ approved: true }`. |
| `crates/daemon` | `sudo-touchd` | `root` systemd service | Owns `/run/sudo-touch/pam.sock`, `/run/sudo-touch/agent.sock`, and `/var/lib/sudo-touch/state.json` (`0600`). Enforces pinned `NodeID`s, verifies WebAuthn assertions, signs Ed25519 hash-chained audit records, evaluates PsychoScript `evaluateSudo`, and manages `vm-gate` suspends. |
| `crates/agent` | `sudo-touch-agent` | desktop user systemd unit | Passively mirrors `org.freedesktop.Notifications` via D-Bus `BecomeMonitor` (without replacing Quickshell/Mako/Dunst), drops muted notifications locally before encryption, captures active-window/display screenshots & Live Peek streams with strict secret-manager blocking, and optionally bridges `--features deadbolt-plugin`. |
| `crates/policy` | library (native + WASM) | daemon, agent, PWA | Sandboxed PsychoScript (`0.5.1`) evaluator with CPU/heap/output limits, structural `ForbiddenAutoAllow` enforcement, and `vm-gate` snapshot suspend/resume. |
| `crates/app` | `app_bg.wasm` + `headless_preview` | Browser PWA / Native preview | Single-codebase **Rune** UI (`Feed`, `Audit`, `Vault`, `Prefs`, plus `Live Peek`, `Quick Shell`, `Hosts`, and `Setup` sheets) embedding `iroh` 1.7 WASM (`tls-ring`). |
| `worker` | Cloudflare Worker | Cloudflare Edge | `UserHubDO` SQLite hub, WebSocket Hibernation fanout, blind RFC 8291/8292 VAPID push, R2 TTL purge `alarm()`. |

---

## Quick Start (2-Minute BYO Cloudflare Hub)

### Prerequisites

- Rust toolchain with `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`)
- `wasm-bindgen-cli` matching `Cargo.lock` (`cargo install wasm-bindgen-cli --version 0.2.130 --locked`)
- Node.js 22+ and Cloudflare `cf` CLI (`npx cf --version`)
- Linux host with systemd, PAM, and (for screenshots / Live Peek on Wayland) Hyprland (`hyprctl`) + `grim`

### One-Command Guided Setup

Preview everything safely without touching the system or deploying first:

```bash
./scripts/setup.sh --dry-run
```

Then run the full guided setup (builds WASM PWA, generates VAPID keys if missing, deploys Worker, and installs `sudo-touchd` / `sudo-touch-agent` / PAM):

```bash
./scripts/setup.sh
# optional flags:
#   --skip-deploy     Build PWA & install host units without running `cf deploy`
#   --with-deadbolt   Build sudo-touch-agent with `--features deadbolt-plugin`
```

Or run the steps individually below:

### 1. Build the Rune + iroh WASM PWA

```bash
./scripts/build-web.sh
```

This compiles `crates/app` for `wasm32-unknown-unknown` (combining Rune, `iroh` 1.7 `tls-ring`, and `sudo-touch-policy` in one WASM module) and stages `dist/web/`.

### 2. Deploy the Cloudflare Control & History Worker

Generate a P-256 VAPID keypair and write `worker/.dev.vars`:

```bash
cd worker
npm install
cp .dev.vars.example .dev.vars
node -e "const {generateKeyPairSync}=require('crypto');const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('VAPID_PRIVATE_KEY='+privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));const spki=publicKey.export({type:'spki',format:'der'});console.log('VAPID_PUBLIC_KEY='+spki.subarray(spki.length-65).toString('base64url'));console.log('VAPID_SUBJECT=mailto:you@example.com')" > .dev.vars
```

Verify and build/deploy the Worker:

```bash
npm run typecheck
npm test
npx cf build
npx cf deploy --secrets-file .dev.vars
```

> **Note:** Enable WebSocket Hibernation and the `sudo-touch-screenshots` R2 bucket binding if you opt into `archive_screenshots_offline`. Live captures skip R2 by default (`archive_screenshots_offline = false`) and flow directly over `iroh`.

### 3. Install Host Binaries, Services, and PAM Module

Preview every file and unit that would be touched first:

```bash
./scripts/install.sh --dry-run
```

Then install on the target Linux workstation (add `--with-deadbolt` if you use the local Deadbolt CLI):

```bash
./scripts/install.sh
```

Configure your Worker origin and WebAuthn Relying Party ID in `/etc/sudo-touch/env` (or systemd drop-in for `sudo-touchd`):

```ini
SUDO_TOUCH_WORKER_URL=https://sudo-touch-hub.<your-subdomain>.workers.dev
SUDO_TOUCH_RP_ID=sudo-touch-hub.<your-subdomain>.workers.dev
```

Restart `sudo-touchd` and launch QR pairing:

```bash
sudo systemctl restart sudo-touchd
sudo sudo-touchd pair
```

Scan the printed QR code or pairing URL from the PWA on your phone to enroll the pinned `NodeID`, E2EE key, and WebAuthn Face ID credential.

---

## Phone Setup Guide (QR Linking, Face ID Passkey, Push Badges)

Open your deployed Worker URL (`https://sudo-touch-hub.<your-subdomain>.workers.dev`) on iOS Safari, Android Chrome, or desktop Chromium:

1. **Install on Home Screen (Required on iOS for Web Push & App Icon Badges):**
   - On **iPhone / iPad (Safari)**: tap **Share** (`↑`) → **Add to Home Screen**, then launch **sudoloco** from the Home Screen icon. Apple iOS only exposes `Notification`, `PushManager`, and numeric home-screen **App Icon Badges** (`navigator.setAppBadge`) inside an installed Home Screen Web App.
   - On **Android Chrome / Desktop Chromium**: accept the browser **Install App** prompt or install via the address-bar icon.
2. **Link Host via QR Code:**
   - Run `sudo sudo-touchd pair` on your Linux computer.
   - Either point your **iPhone Camera** at the QR code (which opens the PWA with `#/pair?node=...`) OR open **Prefs → Pair / Setup (QR)** and tap **Scan QR Code** / paste the pairing URL or JSON.
   - Repeat for additional hosts or unkernel sandboxes; switch targets anytime from the header pill.
3. **Enroll Face ID / Touch ID Passkey:**
   - Inside **Pair Host & Setup** (`Step 2`), tap **Enroll Face ID Passkey** so ES256 WebAuthn assertions are bound directly to your device Secure Enclave and verified locally by `sudo-touchd` over `iroh`.
4. **Enable Push Notifications & Home-Screen Icon Badge Numbers:**
   - Inside **Pair Host & Setup** (`Step 3`), tap **Enable Push & Badges** to subscribe the service worker (`sw.js`) for blind RFC 8291/8292 wakeup pushes and live numeric badge counts (`pending sudo` + `waiting vm-gates` + `unread priority notifications`). Tapping **Mark read** on the Feed or **Clear Badges** resets the unread count on your phone icon.

---

## Features & Usage Notes

- **Ghostty-Style Quick Shell & Ephemeral `unkernel` Edge Check:**
  - Tap the **>_** button in the top bar (or open any host card) to launch **Quick Shell** in `#050608` obsidian terminal chrome.
  - **`host · /stream/1`**: runs commands inside an unprivileged shell child on the paired `sudo-touch-agent` over the pinned `iroh` stream lane (`can_stream && can_terminal`).
  - **`edge-check · unkernel`**: sends a quick ephemeral command check to `/api/sandbox/check` on Cloudflare. Set the optional `UNKERNEL_SANDBOX_URL` Worker binding to forward checks to an isolated [Spore / unkernel](https://spore.customer0.dev/) Linux sandbox Durable Object (otherwise runs in isolated `edge-stub` mode with zero access to `UserHubDO`).

- **Skip-R2 Live Screenshots:** Pending `sudo` cards show the active window metadata and fetch the compressed screenshot on tap directly over `iroh` (`ContextFetch` / `ContextBlob`). R2 is skipped unless `archive_screenshots_offline` is explicitly enabled in `Prefs`.
- **`voxl`-Style Live Peek:** Tap **Live Peek** on any `sudo` card or header button to stream active-window or display frames over `iroh`. If `SUDO_TOUCH_VOXL_WS` is set on the desktop agent (loopback only, e.g. `ws://127.0.0.1:4808`), it bridges a local `voxl-server`; otherwise it captures on-demand Wayland frames via `grim`. Remote touch/key input (`allow_remote_input`) is **off by default** and double-gated on both daemon and agent.
- **PsychoScript Policies & `vm-gate` Teleport:**
  - `Prefs` lets you edit and dry-run custom PsychoScript notification routing (`routeNotification(ctx)`) and `sudo` scrutiny policies (`evaluateSudo(ctx)`).
  - Structural sandbox rule: returning `"allow"`, `"bypass"`, `"skip_auth"`, or `"auto_approve"` fails immediately with `ForbiddenAutoAllow` — policy scripts can demand extra context or deny, **never** bypass Face ID.
  - Suspend/resume deployment gates can pause inside a PsychoScript VM on the host and teleport to your phone for Face ID confirmation:
    ```bash
    sudo sudo-touchd vm-gate --script ./gate.ps --title "Nginx rolling restart"
    ```
- **Offline Fail-Fast:** When `sudo-touchd` is disarmed, no device is paired, or neither a live `iroh` peer nor a push wake succeeds, `sudo-touchd` immediately returns `offline_fail_fast` so PAM falls through to your local password/Touch ID prompt in under a second instead of hanging for 60 seconds.
- **Optional Deadbolt Vault Plugin:** Keep the `deadbolt-plugin` cargo feature off for public builds, or enable `--with-deadbolt` during install to let verified `iroh` peers query Deadbolt over stdin (never argv) while the PWA **Vault** tab remains locked whenever Direct P2P is disconnected.

---

## Configuration Reference

| Variable | Component | Default | Purpose |
| --- | --- | --- | --- |
| `SUDO_TOUCH_WORKER_URL` | `sudo-touchd` | unset (direct-only) | Base HTTPS URL of your `sudo-touch-hub` Worker |
| `SUDO_TOUCH_RP_ID` | `sudo-touchd` | `localhost` | WebAuthn Relying Party ID (registrable PWA domain) |
| `SUDO_TOUCH_DATA_DIR` | `sudo-touchd` | `/var/lib/sudo-touch` | Directory storing `state.json` (`0600`) |
| `SUDO_TOUCH_SOCKET` | `sudo-touchd`, `sudo-touch-pam` | `/run/sudo-touch/pam.sock` | Root-owned PAM approval Unix socket (`0600`) |
| `SUDO_TOUCH_AGENT_SOCKET` | `sudo-touchd`, `sudo-touch-agent` | `/run/sudo-touch/agent.sock` | Advisory context & notification Unix socket (`0660`) |
| `SUDO_TOUCH_HOSTNAME` | `sudo-touchd` | system hostname | Override display hostname for audit & feed cards |
| `SUDO_TOUCH_DISARMED` | `sudo-touchd` | `false` | Immediately fall back to local PAM auth without remote prompt |
| `SUDO_TOUCH_VOXL_WS` | `sudo-touch-agent` | unset | Loopback WebSocket URL for optional local `voxl-server` capture |
| `SUDO_TOUCH_DEADBOLT_BIN` | `sudo-touch-agent` | `deadbolt` | Path to local `deadbolt` CLI when built with `--features deadbolt-plugin` |

---

## Verification

Run the full workspace, WASM PWA, headless UI preview, Worker, and install dry-run suite via:

```bash
./scripts/verify.sh
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for wire protocol schemas and [SECURITY.md](SECURITY.md) for the threat model and verified invariants.

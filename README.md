# <img src="assets/icons/web_pwa/icon-192x192.png" width="44" align="absmiddle" /> sudoloco

Zero-trust remote `sudo` Face ID approvals, rule-filtered desktop notifications, Ghostty-style Quick Shell, Live Peek window streaming, and Deadbolt secrets — straight over direct `iroh` P2P.

<p align="center">
  <img src="docs/images/showcase-hero.png" alt="sudoloco showcase" width="100%" />
</p>

<p align="center">
  <img src="docs/images/demo-preview.gif" alt="sudoloco live demo preview" width="820" />
</p>

[Watch the 1080p Launch Video](docs/media/sudoloco-launch.mp4)

---

## Why Two Planes?

`sudoloco` separates **live authority** from **background reachability** so no cloud service can forge a `sudo` approval or inspect a secret:

1. **Direct Device Plane (`iroh` 1.7 QUIC P2P):** Your phone PWA runs `iroh` WASM directly in the browser and dials the Linux host (`sudo-touchd`) by pinned cryptographic `NodeID` across three isolated ALPN lanes (`/sudo-touch/auth/1`, `/sudo-touch/stream/1`, `/sudo-touch/vault/1`). All live `sudo` challenges, WebAuthn Face ID assertions, deny notes, Quick Shell sessions, Live Peek streams, and Deadbolt RPCs transit **only** over `iroh`.
2. **Control & History Plane (Optional Cloudflare Worker + `UserHubDO` + R2):** Serves the static Rune PWA, fans out `AES-256-GCM` `EncryptedEnvelope` events over WebSocket Hibernation, stores the Ed25519 hash-chained audit log and notification feed in DO SQLite, syncs encrypted rules, and sends **blind** RFC 8291/8292 Web Push wakes when your phone is locked or off-LAN. **Zero auth routes, zero WebAuthn assertions, zero verdicts, and zero secrets touch Cloudflare; PWA code cannot turn a pairing bearer into authority without local host fingerprint confirmation.**

```text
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
| - E2EE Audit Chain & Feeds       |        | - Owns agent/vault sockets  |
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

### Privilege Split

| Crate | Binary | Runs as | Responsibility |
| --- | --- | --- | --- |
| `crates/pam-helper` | `sudo-touch-pam` | `pam_exec` | Captures `PAM_USER`, `PAM_RUSER`, `PAM_TTY`, `PWD`, and 5-ancestor `process_chain`; queries `/run/sudo-touch/pam.sock` (`0600`); exits `0` only on `{ approved: true }`. |
| `crates/daemon` | `sudo-touchd` | `root` | Authority root owning `pam.sock`, advisory `agent.sock`, dedicated `vault-agent.sock`, and `/var/lib/sudo-touch/state.json` (`0600`). Enforces pinned `NodeID`s, verifies WebAuthn ES256, signs Ed25519 audit records, and manages `vm-gate`. |
| `crates/agent` | `sudo-touch-agent` | desktop user | Passively monitors `org.freedesktop.Notifications` via D-Bus, filters muted apps locally, captures Hyprland/`grim` frames with secret-manager blocking, and bridges optional `--features deadbolt-plugin`. |
| `crates/policy` | library | daemon, agent, PWA | `#![forbid(unsafe_code)]` PsychoScript sandbox (`150ms` CPU, `4 MiB` heap, `32 KiB` output caps), `ForbiddenAutoAllow` guard, and `vm-gate` suspend/resume. |
| `crates/app` | `app_bg.wasm` | Browser PWA | Single-codebase **Rune** UI + `iroh` 1.7 WASM (`tls-ring`) + native `headless_preview`. |
| `worker` | Cloudflare Worker | Cloudflare Edge | `UserHubDO` SQLite store, WebSocket Hibernation fanout, blind VAPID Web Push, R2 TTL purge, `/api/sandbox/check`. |

---

## Do I Need to Sign In to Cloudflare?

**No — Cloudflare is optional.** Choose the deployment mode that fits how you use your machine:

| Mode | Account / Sign-In | What Runs | What You Get |
| --- | --- | --- | --- |
| **Option A — Direct P2P Only** | **Zero Cloudflare, Zero Sign-In** | Static `dist/web/` hosted anywhere (GitHub Pages or local HTTPS) + `sudo-touchd` | Live `sudo` Face ID approvals, deny notes, Quick Shell, Live Peek, and Deadbolt Vault straight over `iroh`. |
| **Option B — Always-Live Control Plane** | **Free-Tier Cloudflare (`npx cf login`)** | Your private Cloudflare Worker + SQLite `UserHubDO` + optional R2 | Adds background iOS Web Push wakeups, Home Screen numeric App Icon Badges, and E2EE audit/notification history while your host is asleep or you're off-LAN. |

- **Direct P2P Only (`./scripts/setup.sh --skip-deploy`)**: No Cloudflare account, no Worker deploy, and no `SUDO_TOUCH_WORKER_URL` required.
- **Always-Live Control Plane (`./scripts/setup.sh`)**: Deploys to your own Cloudflare account under free-tier Workers/DO limits.
- **Zero Trust in Either Mode**: Cloudflare never sees auth tokens, WebAuthn assertions, `sudo` verdicts, or Deadbolt secrets — only `AES-256-GCM` envelopes and blind wake triggers.

---

## Quick Start & Two-Step Phone Pairing

### Prerequisites

- Linux host with `systemd`, `pam`, Rust + `wasm32-unknown-unknown`, `wasm-bindgen-cli` (`0.2.130`), Node.js 22+, and `cf` CLI (`npx cf --version`).
- Wayland screenshots and Live Peek use Hyprland (`hyprctl`) and `grim`.

### 1. Build & Install the Host

Preview every action safely first, then run setup:

```bash
./scripts/setup.sh --dry-run
./scripts/setup.sh
```

Useful flags:

- `--skip-deploy`: build the PWA (`dist/web/`) and install host services without running `cf deploy` (Direct P2P Only).
- `--with-deadbolt`: compile `sudo-touch-agent` with `--features deadbolt-plugin`.

If you use Omarchy / Quickshell, install the optional desktop top-bar widget from `desktop-plugin/jon.sudoloco/`:

```bash
omarchy bar put jon.sudoloco --section right
```

Next, generate a pairing QR code on the host (or open it from the `jon.sudoloco` top-bar widget):

```bash
sudo sudo-touchd pair
```

### 2. Phone Scan 1 — Install PWA

Scan the QR code with your phone's camera from the terminal (`sudo sudo-touchd pair`) or the desktop top-bar dropdown widget. Your mobile browser opens **Step 1 of 2**:

- **iPhone / iPad (Safari):** Tap **Share** (`↑`) → **Add to Home Screen**.
- **Android (Chrome):** Tap **Install App** from the prompt or browser menu.

> Installing to the Home Screen is required on iOS so `Notification`, `PushManager`, and numeric **App Icon Badges** are available.

### 3. Phone Scan 2 — Direct `iroh` + Face ID Auth

Open **sudoloco** from your new **Home Screen icon** (not the browser tab) and scan the QR code **one more time** (or tap **Scan QR Code** in Setup):

1. Binds the host's pinned `iroh` `NodeID` and E2EE shared key.
2. Enrolls your device WebAuthn **Face ID / Touch ID Passkey** (verified locally by `sudo-touchd` over `/sudo-touch/auth/1`).
3. Shows a fingerprint covering the device's authenticated `NodeID`, credential ID, and passkey public key. Compare it with the fingerprint printed by `sudo-touchd`, then type the full value into the host terminal.
4. Only after that exact local confirmation, receives the E2EE key and default peer capabilities, then enables blind **Push & App Icon Badges** (Option B) for pending `sudo` requests, `vm-gate` prompts, and unread priority notifications.

Pairing fails closed when `sudo-touchd` has no controlling terminal. Use the interactive `sudo sudo-touchd pair` flow for first-trust enrollment; a background `serve` process will not authorize a bearer by itself.

---

## Key Features

- **WebAuthn Face ID `sudo` Approvals + Deny Notes:** Hardware-backed ES256 assertions verified on-host over `iroh`, with optional deny notes sanitized (`sanitize_deny_reason`) and printed back to your terminal.
- **Strict Dual-Plane Security:** Three isolated `iroh` ALPNs (`/sudo-touch/auth/1`, `/sudo-touch/stream/1`, `/sudo-touch/vault/1`) and zero approval/auth/vault routes on the Worker.
- **Omarchy / Quickshell Bar Widget:** Live `iroh` mesh status, quick feature toggles, and one-click QR pairing popup (`desktop-plugin/jon.sudoloco/`, [screenshot](docs/images/desktop-bar-widget.png)).
- **Ghostty-Style Quick Shell:** Runs commands over `/sudo-touch/stream/1` inside an unprivileged host runner, plus an isolated `unkernel` edge check via `/api/sandbox/check` ([screenshot](docs/images/shell.png)).
- **`voxl`-Style Live Peek + Secret-App Blocklist:** Streams active-window or display frames over `iroh` (`grim` or loopback `SUDO_TOUCH_VOXL_WS`), automatically blocking `deadbolt`, `1password`, `keepassxc`, `bitwarden`, and `gnome-keyring`. Remote input (`allow_remote_input`) is off by default.
- **Sandboxed PsychoScript Policies & `vm-gate` Teleport:** Edit and dry-run `routeNotification` / `evaluateSudo` rules (`ForbiddenAutoAllow` rejects any auto-approve attempt), and suspend host deployment scripts mid-VM until confirmed by Face ID on your phone (`sudo sudo-touchd vm-gate`).
- **Optional Deadbolt Vault Plugin:** Enable via `--with-deadbolt`; RPCs arrive only on `/sudo-touch/vault/1` after a 5-minute WebAuthn `VaultUnlock`, pass secrets exclusively over `stdin`, and seal immediately when P2P disconnects ([screenshot](docs/images/deadbolt.png)).
- **Sub-Millisecond Offline Fail-Fast:** When disarmed, unpaired, or unreachable, `sudo-touchd` returns `offline_fail_fast` immediately so PAM falls back to local Touch ID or password without hanging.

---

## Configuration Reference

Configure `/etc/sudo-touch/env` (or systemd drop-ins) as needed:

| Variable | Component | Default | Purpose |
| --- | --- | --- | --- |
| `SUDO_TOUCH_WORKER_URL` | `sudo-touchd` | unset (direct-only) | Base HTTPS URL of your `sudo-touch-hub` Worker |
| `SUDO_TOUCH_RP_ID` | `sudo-touchd` | `localhost` | WebAuthn Relying Party ID (registrable PWA domain) |
| `SUDO_TOUCH_DATA_DIR` | `sudo-touchd` | `/var/lib/sudo-touch` | Directory storing `state.json` (`0600`) |
| `SUDO_TOUCH_SOCKET` | `sudo-touchd`, `sudo-touch-pam` | `/run/sudo-touch/pam.sock` | Root-owned PAM approval Unix socket (`0600`) |
| `SUDO_TOUCH_AGENT_SOCKET` | `sudo-touchd`, `sudo-touch-agent` | `/run/sudo-touch/agent.sock` | Advisory context & notification Unix socket (`0660`) |
| `SUDO_TOUCH_VAULT_AGENT_SOCKET` | `sudo-touchd`, `sudo-touch-agent` | `/run/sudo-touch/vault-agent.sock` | Dedicated single-client vault broker socket (`0660`) |
| `SUDO_TOUCH_AGENT_UID` | `sudo-touchd` | daemon UID; installer pins desktop user | Numeric desktop-agent UID accepted on the advisory and vault broker sockets |
| `SUDO_TOUCH_HOSTNAME` | `sudo-touchd` | system hostname | Override display hostname for audit & feed cards |
| `SUDO_TOUCH_DISARMED` | `sudo-touchd` | `false` | Immediately fall back to local PAM auth without remote prompt |
| `SUDO_TOUCH_VOXL_WS` | `sudo-touch-agent` | unset | Loopback WebSocket URL for optional local `voxl-server` capture |
| `SUDO_TOUCH_DEADBOLT_BIN` | `sudo-touch-agent` | `deadbolt` | Path to local `deadbolt` CLI when built with `--features deadbolt-plugin` |

---

## Benchmarks

<!-- BENCHMARKS_START -->
Measured directly on an Apple M1 Pro host (`Linux 7.3.0-11-1-ARCH aarch64`, `--release`, loopback `RelayMode::Disabled`). Full methodology and raw logs are in [BENCHMARKS.md](BENCHMARKS.md):

| Benchmark | Measured (`p50` / Throughput) | Notes |
| --- | --- | --- |
| Direct `iroh` 1.7 QUIC cold handshake | `10.636 ms` | Local bind + QUIC connect + first signed verdict |
| Direct `iroh` signed `/auth/1` round-trip (`N=30`) | `0.487 ms` p50 (`0.671 ms` p95) | WebAuthn ES256 challenge + verdict over QUIC |
| Direct `iroh` 64 KiB screenshot transfer (`N=20`) | `0.586 ms` p50 (`106.65 MiB/s`) | Skip-R2 `ContextFetch` -> `ContextBlob` |
| Ed25519 audit sign + hash-chain verify (`N=1000`) | `62.54 us` p50 (`15,753 ops/s`) | Canonical JSON + Ed25519 signature + chain check |
| AES-256-GCM 1 KiB envelope seal + open (`N=1000`) | `22.08 us` p50 (`44,872 ops/s`) | Envelope cipher round-trip |
| PsychoScript `evaluateSudo` / `routeNotification` (`N=500`) | `36.12 us` / `32.96 us` p50 | `ForbiddenAutoAllow` guard: `27.46 us` p50 |
| Offline fail-fast PAM fallback (`N=100`) | `47.42 us` p50 | `1,265,396x` faster than 60 s PAM timeout |
| Rune + `iroh` WASM PWA (`app_bg.wasm`) | `8.12 MiB` gzip (`21.99 MiB` raw) | Cached offline by `sw.js` |
<!-- BENCHMARKS_END -->

---

## Screenshots

| View | Preview | View | Preview |
| --- | --- | --- | --- |
| **Step 1: Install PWA** | [<img src="docs/images/install_pwa.png" width="240" />](docs/images/install_pwa.png) | **Step 2: Pair & Face ID** | [<img src="docs/images/setup.png" width="240" />](docs/images/setup.png) |
| **Notification & Sudo Feed** | [<img src="docs/images/feed.png" width="240" />](docs/images/feed.png) | **Quick Shell** | [<img src="docs/images/shell.png" width="240" />](docs/images/shell.png) |
| **Omarchy Bar Widget** | [<img src="docs/images/desktop-bar-widget.png" width="240" />](docs/images/desktop-bar-widget.png) | **Live Peek** | [<img src="docs/images/live_peek.png" width="240" />](docs/images/live_peek.png) |
| **Deadbolt Vault** | [<img src="docs/images/deadbolt.png" width="240" />](docs/images/deadbolt.png) | **Policy & Prefs** | [<img src="docs/images/settings.png" width="240" />](docs/images/settings.png) |
| **Tamper-Evident Audit** | [<img src="docs/images/audit.png" width="240" />](docs/images/audit.png) | | |

---

## Architecture & Security

- [ARCHITECTURE.md](ARCHITECTURE.md) — Two-plane topology, privilege separation, canonical `EncryptedEnvelope` / `AuditRecord` contracts, and Worker endpoints.
- [SECURITY.md](SECURITY.md) — Threat model, trust boundaries, seven verified security invariants, Deadbolt bridge hardening, and vulnerability reporting.
- [CONTRIBUTING.md](CONTRIBUTING.md) — Toolchain prerequisites, verification (`CARGO_PROFILE_DEV_DEBUG=0 ./scripts/verify.sh`), and crate layout.

---

## Technologies & Credits

| Project / Standard | Author / Organization | Role in sudoloco |
| --- | --- | --- |
| [**iroh**](https://www.iroh.computer/) | n0 | QUIC P2P mesh & browser WASM transport (`/auth/1`, `/stream/1`, `/vault/1`) |
| [**Rune & PsychoScript**](https://github.com/anomalyco/rune) | Anomaly / OpenCode (`anomalyco/rune`, `anomalyco/psychoscript`) | Single-codebase Rust WebGPU/WASM UI toolkit & sandboxed policy/teleport VM |
| **Cloudflare Workers, Durable Objects (SQLite) & R2** | Cloudflare | Optional serverless edge relay, WebSocket Hibernation, alarm TTL purge |
| **Ghostty** | Mitchell Hashimoto | Terminal UX inspiration for Quick Shell & obsidian minimalism |
| **Rex** | Superlogical | Multi-host & clean mobile sheet UX inspiration |
| [**voxl**](https://github.com/tembo/voxl) | Tembo | Live stream protocol design |
| [**Spore / unkernel**](https://spore.customer0.dev/) | Spore | Ephemeral Linux edge sandbox target for `/api/sandbox/check` |
| [**Omarchy, Hyprland & Quickshell**](https://github.com/omacom/omarchy) | Omacom / Hyprland / Quickshell | Wayland desktop, bar widget shell, & `grim` capture pipeline |
| **Deadbolt** | Deadbolt | Optional local password vault CLI (`--features deadbolt-plugin`) |
| **RustCrypto (`ed25519-dalek`, `aes-gcm`, `sha2`)** | RustCrypto | Host audit chain signatures, `EncryptedEnvelope` AEAD, canonical hashing |
| **WebAuthn / FIDO2 & RFC 8291 / 8292 Web Push** | W3C / IETF | Hardware Face ID / Passkey ES256 assertions & blind encrypted push wakes |

---

## License

MIT — see [LICENSE](LICENSE).

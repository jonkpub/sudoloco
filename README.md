# <img src="crates/app/web/icon-192x192.png" width="44" align="absmiddle" /> sudoloco

Approve Linux `sudo` requests from your phone with a passkey. View the requesting window, follow desktop notifications, and inspect changes in Quick Shell.

**Development build.** Phone verification is pending. Read the [device checklist](docs/DEVICE-CHECK.md) before changing PAM. The screenshots use test data.

<p align="center">
  <img src="docs/images/showcase-hero.png" alt="sudoloco showcase" width="100%" />
</p>

<p align="center">
  <img src="docs/images/demo-preview.gif" alt="sudoloco live demo preview" width="820" />
</p>

[Watch the 1080p Launch Video](docs/media/sudoloco-launch.mp4)

---

## Respond to an agent

Open a request in Activity and enter up to 280 characters in **Message to agent**.
Each request keeps its own draft. The message is plain text. Avoid secrets because
sudo feedback appears in the requesting terminal and the signed audit record.

- **Approve** lets the request proceed. A sudo approval still requires your passkey.
- **Reply** requires a message and closes the request without granting access.
  Ask for a diff or a revised plan. The agent must submit a new request to proceed.
- **Decline** rejects the request. Include a reason if useful.

For `sudo-touchd vm-gate`, a reply returns
`{"decision":"reply","approved":false,"message":"Show me the diff"}`
on stdout without resuming the script. Approve and Decline with a message
return the same fields plus the script output in `result`. Without a message,
these two actions keep the original script output. Treat feedback as data.
For sudo, the PAM helper writes feedback to the controlling terminal when
available. A caller must read that output to see the feedback. Existing local
authentication fallback still applies. Update the phone app, daemon and PAM
helper together to use this flow.

## Why Two Planes?

`sudoloco` separates **live authority** from **background reachability** using two communication paths. The phone must trust the origin serving the PWA.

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

## Set up a test host

Use an isolated Linux test system with a fallback login. The installer changes PAM and systemd. Keep any existing production approval service separate.

1. Install the [toolchain](CONTRIBUTING.md), `qrencode`, and `jq`. Hyprland capture also uses `hyprctl` and `grim`.
2. Review the installation plan with `./scripts/setup.sh --dry-run`.
3. For direct pairing, build with `./scripts/build-web.sh` and serve `dist/web/` on a dedicated trusted HTTPS origin. On the test host, `./scripts/setup.sh --skip-deploy` installs the local services. Add `--with-deadbolt` only if the optional CLI is available.
4. Set `SUDO_TOUCH_RP_ID` in `/etc/sudo-touch/env` to the PWA hostname without a scheme, port or path. For a Worker deployment also configure the HTTPS Worker origin and relay credentials below. Restart the test service after changing its environment.
5. Open the site in Safari, add it to the Home Screen and launch it there. Run `sudo sudoloco qr` on the test host. Scan the code in Setup or paste its payload. Compare the host identity and confirm the passkey prompt. Codes rotate on request and are consumed once. The standalone `pair` command starts another daemon and is intended for foreground use.
6. Enable alerts with the optional Worker or choose **Continue without alerts**. Verify a reconnect before relying on approvals.

### Optional Worker

`./scripts/setup.sh` without `--skip-deploy` deploys to Cloudflare and installs the host components. It generates separate random `SUDO_TOUCH_HOST_TOKEN` and `SUDO_TOUCH_PHONE_TOKEN` values in the ignored `worker/.dev.vars`. Configure those two entries in the root-only service environment and set `SUDO_TOUCH_WORKER_URL` to the deployed origin. Keep the VAPID private key on the Worker side. Rotate both relay credentials when retiring a device. Keep relay secrets out of URLs and screenshots.

Both tokens are required for API access. A paired phone receives the scoped phone credential over the authenticated connection. Push delivery also requires valid VAPID settings and notification permission. Edge sandbox commands leave the device for the Worker and the configured sandbox provider. Never include secrets in them.

### Activity sync and multiple users

A deployment with one pair of relay tokens retains its original `primary` Durable Object. To provision several users, supply both Worker token bindings as JSON objects keyed by the same stable, opaque account IDs. Each account needs two distinct random tokens of at least 32 characters, unique across the deployment. Give each host only its owner's two values. The Worker chooses the account by matching the presented token and rejects caller-selected hub names. The Durable Object is created on first use. Account provisioning is administrative. There is no public sign-up flow.

Only encrypted activity summaries, notification content and audit envelopes are synchronized. Routing metadata, sequence numbers, decision labels, push subscriptions and host public keys are visible to the service. The live approval challenge, Face ID assertion, pairing secret, device identity seed and vault operations stay on the device side of the Worker boundary. An encrypted request summary cannot approve anything. Review on a second device switches to its authenticated direct connection and loads the current pending list.

A host joining with an existing local audit chain registers its last sequence and hash as a one-time predecessor for an empty cloud history. Earlier events are not reconstructed. A later registration cannot replace a stored chain.

### Current scope

- Activity connects to each paired device and requests up to 100 notifications and 100 signed decisions per host on reconnect. The app keeps the newest 200 combined rows. Hosts decrypt their own history and return it over iroh. A fresh launch needs each host online to restore its rows. Read markers are local to the current session.
- Desktop controls manage host settings. The phone displays the host configuration at connection time. The policy editor runs local previews.
- Pairing requires out-of-band host confirmation of the device's authenticated `NodeID`, credential ID, and canonical P-256 passkey fingerprint on the host's controlling terminal (`sudo sudo-touchd pair`).
- The [Omarchy widget](desktop-plugin/dev.sudoloco.widget/README.md) needs access to the v2 CLI. With root-only state, use the terminal QR command. The widget reports unavailable status when access fails.
- The optional vault opens a time-limited session. Enter a `deadbolt://item/field` reference to request a masked field from an unlocked host vault.
- The edge check returns a dry run unless an isolated sandbox backend is configured. VM gate resume is experimental.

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
| Direct `iroh` 1.7 QUIC cold handshake | `5.466 ms` | Local bind + QUIC connect + first signed verdict |
| Direct `iroh` signed `/auth/1` round-trip (`N=30`) | `0.453 ms` p50 (`0.948 ms` p95) | WebAuthn ES256 challenge + verdict over QUIC |
| Direct `iroh` 64 KiB screenshot transfer (`N=20`) | `0.562 ms` p50 (`111.22 MiB/s`) | Skip-R2 `ContextFetch` -> `ContextBlob` |
| Ed25519 audit sign + hash-chain verify (`N=1000`) | `63.88 us` p50 (`15,206 ops/s`) | Canonical JSON + Ed25519 signature + chain check |
| AES-256-GCM 1 KiB envelope seal + open (`N=1000`) | `22.42 us` p50 (`43,260 ops/s`) | Envelope cipher round-trip |
| PsychoScript `evaluateSudo` / `routeNotification` (`N=500`) | `36.79 us` / `33.50 us` p50 | `ForbiddenAutoAllow` guard: `28.12 us` p50 |
| Offline fail-fast PAM fallback (`N=100`) | `87.96 us` p50 | Isolated local decision path |
| Rune + `iroh` WASM PWA (`app_bg.wasm`) | `8.16 MiB` gzip (`22.12 MiB` raw) | Cached offline by `sw.js` |
<!-- BENCHMARKS_END -->

---

## Screenshots

| View | Preview | View | Preview |
| --- | --- | --- | --- |
| **Step 1: Install PWA** | [<img src="docs/images/install_pwa.png" width="240" />](docs/images/install_pwa.png) | **Step 2: Pair host** | [<img src="docs/images/setup.png" width="240" />](docs/images/setup.png) |
| **Notification & Sudo Feed** | [<img src="docs/images/feed.png" width="240" />](docs/images/feed.png) | **Quick Shell** | [<img src="docs/images/shell.png" width="240" />](docs/images/shell.png) |
| **Omarchy Bar Widget** | [<img src="docs/images/desktop-bar-widget.png" width="240" />](docs/images/desktop-bar-widget.png) | **Live Peek** | [<img src="docs/images/live_peek.png" width="240" />](docs/images/live_peek.png) |
| **Deadbolt Vault** | [<img src="docs/images/deadbolt.png" width="240" />](docs/images/deadbolt.png) | **Policy & Prefs** | [<img src="docs/images/settings.png" width="240" />](docs/images/settings.png) |
| **Tamper-Evident Audit** | [<img src="docs/images/audit.png" width="240" />](docs/images/audit.png) | | |

---

## Architecture & Security

- [ARCHITECTURE.md](ARCHITECTURE.md) — Two-plane topology, privilege separation, canonical `EncryptedEnvelope` / `AuditRecord` contracts, and Worker endpoints.
- [SECURITY.md](SECURITY.md) — Threat model, trust boundaries, security controls, Deadbolt bridge hardening, and vulnerability reporting.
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

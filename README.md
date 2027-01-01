<p align="center">
  <img src="crates/app/web/icon-192x192.png" width="72" alt="SudoLoco logo" />
</p>

<h1 align="center">SudoLoco</h1>

> **0.2.0 alpha:** Approve `sudo` requests from your phone. Review the
> command on one paired iPhone, approve with a passkey, reply or decline.
> [Test the macOS or Linux alpha](docs/ALPHA.md) in isolation. Hardware
> and recovery checks are pending. The setup scripts below target the full
> development build.

<p align="center">
  The full development build also includes live desktop context, Quick Shell and signed history for Linux and macOS over <code>iroh</code>, with an optional Cloudflare relay.
</p>

<p align="center">
  <a href="ARCHITECTURE.md">Architecture</a> &middot;
  <a href="SECURITY.md">Security</a> &middot;
  <a href="docs/trust-boundary.md">Trust Boundaries</a> &middot;
  <a href="HACKING.md">Hacking</a> &middot;
  <a href="CONTRIBUTING.md">Contributing</a> &middot;
  <a href="docs/BRAND-VOCAB.md">Brand Vocabulary</a> &middot;
  <a href="docs/IMPROVEMENTS.md">Improvements</a>
</p>

<p align="center">
  <img src="docs/images/showcase-hero.png" alt="SudoLoco showcase" width="100%" />
</p>

<p align="center">
  <img src="docs/images/demo-preview.gif" alt="SudoLoco live demo preview" width="820" />
</p>

<p align="center">
  <a href="docs/media/sudoloco-launch.mp4">Watch the 1080p Launch Video</a> &middot;
  <em>Screenshots and preview clips use synthetic test data. Review <a href="docs/DEVICE-CHECK.md">docs/DEVICE-CHECK.md</a> before modifying host PAM.</em>
</p>

---

## Project Status & Roadmap

For the initial macOS or Linux test with an iPhone, see the [0.2.0 alpha scope and release gates](docs/ALPHA.md).
The table below covers the full development build, including deferred features.

SudoLoco is an active pre-launch system (`0.2.0`). The core cryptographic and
zero-knowledge split works end-to-end; experimental desktop, vault, and
multi-cloud mesh surfaces are labeled candidly below.

| # | Capability | Status | Current Reality |
| :---: | :--- | :---: | :--- |
| 1 | **Biometric `sudo` Core, 3-Lane `iroh` P2P & `sudoloco-hub` E2EE Relay** | ✅ | Working end-to-end: hardcoded `0600` Linux PAM helper (`sudoloco-pam`), local WebAuthn ES256 verification, SHA-256 + Ed25519 audit chain, offline fail-fast, PsychoScript `ForbiddenAutoAllow` policy, and zero-knowledge Cloudflare `UserHubDO` + blind RFC 8291/8292 Web Push. |
| 2 | **Phone Rune WASM PWA (`crates/app`)** | 🟡 | Installable PWA with pairing fingerprint comparison, QR scanning, Activity, Live Peek, Quick Shell, Vault and PRF App Lock. [Physical iOS sign-off](docs/DEVICE-CHECK.md) is pending. |
| 3 | **Desktop Clients — macOS Menu-Bar App & Linux Omarchy Widget** | 🟡 | macOS user-mode `SudoLoco.app` popover + inline QR/permissions work locally (ad-hoc signed, no AppKit CI). The Linux widget needs verification under the installed service account. |
| 4 | **Live Peek Remote Screen & Quick Shell PTY** | 🟡 | Working over `/sudoloco/stream/1` with visible-window secret-manager blocklists and double-gated opt-in remote input. Active 30s idle `agent.sock` disconnect bug and `ContextRequest` visible-window blocklist gap are tracked in [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md). |
| 5 | **Experimental Mesh Coordinator, Unkernel Linux DOs & Native Blobs** | 🟡 | Proven feasibility previews: `workerd`-tested SHA-256 DAGs & passkey gates (`worker/mesh/`), 64 MiB no-network BusyBox guests in DOs (`worker/mesh/volumes/`), Oracle/Azure one-shot SHA-256 adapters (`scripts/mesh/`), and loopback 4 GiB `iroh-blobs` (`scripts/mesh/blob/`). Open P0 Mesh attestation bypass and non-CI gaps — do not expose as production compute. |
| 6 | **macOS System PAM, Local Linux Fingerprint PAM & Native iOS App** | ❌ | `macos/pam_sudoloco.m` is unverified live (installer path/signing bugs); `crates/pam-helper/fingerprint.c` is an untested prototype missing its PAM config; `ios/` is a sample-data Rune UI preview harness with zero live `iroh`/WebAuthn/APNs. |
| 7 | **Deadbolt** | 🟡 | [Vault browsing, approved login writes and biometric agent requests](#deadbolt-on-a-paired-host) are implemented. Physical-device verification remains open. |
| 8 | **Multi-Cloud Agent Compute Fabric & Hosted Unkernel Hub Integration** | ❌ | Not yet wired. `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS` are unbound in `worker/cloudflare.config.ts`; cloud adapters are limited to 1,024-byte SHA-256 feasibility jobs and `grokbot.py` is manual copy-paste JSON. |

---

## Why SudoLoco?

AI agents and remote terminals frequently need elevated host commands (`sudo`),
yet blindly granting passwordless `sudo` removes human oversight while pushing
approval prompts through third-party cloud backends exposes host commands and
credentials.

SudoLoco separates **live authority** from **background reachability** across
two planes:

1. **Direct Device Plane (`iroh` 1.7 QUIC P2P):** Your phone PWA runs `iroh`
   WASM in the browser and connects directly to `loco` by pinned cryptographic
   `NodeID` across three isolated ALPN lanes (`/sudoloco/auth/1`,
   `/sudoloco/stream/1`, `/sudoloco/vault/1`). Every live `sudo` challenge,
   WebAuthn Face ID assertion, context screenshot, Live Peek stream, Quick
   Shell session, and optional Deadbolt call travels **only** over `iroh`.
2. **Optional Control & History Plane (`sudoloco-hub` Cloudflare Worker):**
   Serves the static Rune PWA, stores and fans out host-sealed `AES-256-GCM`
   audit/notification/rule envelopes over WebSocket Hibernation, and sends
   **blind** RFC 8291/8292 Web Push wakeups (`{ type: "wake", kind, id }`) when
   your phone is locked or off-LAN. **Zero approval, auth, vault, or screenshot
   routes exist on the Worker.**

See [ARCHITECTURE.md](ARCHITECTURE.md) for full topology diagrams, lifecycles,
and the subsystem Code Map, and [docs/trust-boundary.md](docs/trust-boundary.md)
for what every component can and cannot trust.

---

## Respond to an Agent

Open a pending request in Activity and optionally enter up to 280 characters in
**Message to agent** (plain text; avoid secrets because feedback appears in the
requesting terminal and signed audit record):

- **Approve** lets the request proceed (still requires passkey verification for
  `sudo`).
- **Reply** requires a message and closes the request without granting access
  (ask for a diff or revised plan; the caller must submit a new request).
- **Decline** rejects the request with an optional sanitized reason.

For `loco vm-gate`, a reply prints
`{"decision":"reply","approved":false,"message":"Show me the diff"}` on stdout
without resuming the suspended PsychoScript program; Approve/Decline with a
message include the same fields plus `result` (without a message, original
script output is preserved). For `sudo`, `sudoloco-pam` writes sanitized
feedback to `/dev/tty` when available and exits `1` on decline/reply so local
PAM fallback still applies.

---

## Quickstart

Always test PAM changes on an isolated machine with a fallback login session
open. See [HACKING.md](HACKING.md) for pinned toolchains and full build/test
commands.

### macOS (Menu-Bar App, User Mode)

User mode never modifies PAM and runs `loco` + `sudoloco-agent` under your
macOS user profile (`~/.local/share/sudoloco`). See [docs/MACOS.md](docs/MACOS.md)
for full packaging, Screen Recording / Accessibility setup, headless mode, and
experimental System PAM caveats.

```sh
scripts/get-casket.sh
cargo fetch --locked --target "$(rustc -vV | sed -n 's/^host: //p')"
build=$(mktemp -d)/sudoloco
python3 scripts/casket-build.py "$build"
scripts/package-mac.sh "$build"
```

Open `SudoLoco.app`, enter the HTTPS hostname serving your PWA, and pair via
the inline QR code in the menu bar popover.

### Linux (Host Daemon, PAM & Optional Worker)

1. Preview every step before modifying the host:
   ```sh
   ./scripts/setup.sh --dry-run
   ```
2. Install for **direct P2P only** (builds `dist/web/` to host on your own
   trusted HTTPS origin and installs local services without deploying a Worker):
   ```sh
   ./scripts/build-web.sh
   ./scripts/setup.sh --skip-deploy
   ```
   Or run `./scripts/setup.sh` without `--skip-deploy` to also deploy
   `sudoloco-hub` to Cloudflare and generate `SUDOLOCO_HOST_TOKEN` /
   `SUDOLOCO_PHONE_TOKEN` in `worker/.dev.vars`. Pass `--with-deadbolt` only if
   you want the optional `deadbolt-plugin` feature compiled into
   `sudoloco-agent`.
3. Set `SUDOLOCO_RP_ID` (PWA registrable hostname, no scheme/port/path) — and,
   if using the Worker, `SUDOLOCO_WORKER_URL` and relay tokens — in
   `/etc/sudoloco/env`, then restart `sudoloco.service`.
4. Pair a phone:
   ```sh
   sudo loco pair
   ```
   When `loco` is already serving, `loco pair` detects the live daemon socket,
   rotates and prints a fresh single-use pairing code for the running daemon
   without starting a second instance (`crates/daemon/src/main.rs:179-191`). If
   no daemon is running, `loco pair` serves in the foreground until Ctrl+C. Use
   `sudo loco qr` to rotate a code non-interactively (with optional `--png` /
   `--json`).

### Phone PWA (iOS Safari / Mobile Browser)

1. Open your trusted HTTPS PWA origin in Safari, choose **Add to Home Screen**,
   and launch the installed PWA.
2. Scan the QR code (or paste its payload) in Setup, enroll your Face ID /
   Touch ID passkey, compare the host identity, and confirm pairing on the host.
3. Enable alerts if using `sudoloco-hub`, or choose **Continue without alerts**.
   Walk through [docs/DEVICE-CHECK.md](docs/DEVICE-CHECK.md) before relying on
   remote `sudo`.

### Optional Worker & Multi-User Accounts

`sudoloco-hub` (`worker/`) defaults to a single `primary` `UserHubDO` when
`SUDOLOCO_HOST_TOKEN` and `SUDOLOCO_PHONE_TOKEN` are scalar secrets. To serve
multiple accounts from one Worker, set both secrets to matching JSON maps
(`{"acct_id": "<32+ char token>"}`); `accountFor` selects the account by
constant-time token match and rejects caller-chosen `?hub=` query parameters.
See [worker/README.md](worker/README.md) for the full Worker API route table,
VAPID generation, and deployment steps.

---

## Configuration Reference

Canonical binary names, socket paths, ALPNs, and reverse-DNS IDs live in
[docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md). Operator environment variables in
`/etc/sudoloco/env` (or service drop-ins):

| Variable | Component | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `SUDOLOCO_WORKER_URL` | `loco` | unset (direct-only) | Base HTTPS URL of your `sudoloco-hub` Worker |
| `SUDOLOCO_RP_ID` | `loco` | `localhost` | WebAuthn Relying Party ID (registrable PWA hostname) |
| `SUDOLOCO_DATA_DIR` | `loco` | `/var/lib/sudoloco` | State directory storing `state.json` (`0600`), `state.lock`, and `revoke.sock` (`0600`) |
| `SUDOLOCO_SOCKET` | `loco` *(daemon only)* | `/run/sudoloco/pam.sock` | Root-owned PAM approval Unix socket (`0600`). **`sudoloco-pam` ignores this variable** and intentionally hardcodes `/run/sudoloco/pam.sock` (`crates/pam-helper/src/main.rs:26,67`). |
| `SUDOLOCO_AGENT_SOCKET` | `loco`, `sudoloco-agent` | `/run/sudoloco/agent.sock` | Advisory context, notification, Live Peek, and Quick Shell Unix socket (`0660`) |
| `SUDOLOCO_VAULT_AGENT_SOCKET` | `loco`, `sudoloco-agent` | `/run/sudoloco/vault-agent.sock` | Dedicated single-client Deadbolt vault broker socket (`0660`) |
| `SUDOLOCO_SECRET_SOCKET` | `loco` | `/run/sudoloco/secret.sock` | Local biometric Deadbolt secret-release socket (`0660`) for `loco secret-request` |
| `SUDOLOCO_AGENT_UID` | `loco` | daemon UID; installer pins desktop user | Numeric UID verified via `SO_PEERCRED` on `agent.sock`, `secret.sock`, and required for `vault-agent.sock` |
| `SUDOLOCO_HOSTNAME` | `loco` | system hostname | Override display hostname in audit & feed cards |
| `SUDOLOCO_DISARMED` | `loco` | `false` | Immediately fall back to local PAM auth without prompting phone |
| `SUDOLOCO_GUI_CONFIRM` / `SUDOLOCO_GUI_DIR` | `loco` | unset | Opt-in Unix GUI confirmation file handshake (`pending_pair.json`) when running headless without `/dev/tty` |
| `SUDOLOCO_VOXL_WS` | `sudoloco-agent` | unset | Loopback-only `ws://` URL for optional local `voxl-server` capture |
| `SUDOLOCO_DEADBOLT_BIN` | `sudoloco-agent` | `deadbolt` | Path to local `deadbolt` CLI when built with `--features deadbolt-plugin` |

---

## Deadbolt on a paired host

The macOS app builds the Deadbolt plugin by default. Linux installs use
`--with-deadbolt`. Open and unlock Deadbolt on the desktop. The phone never
needs the master passphrase. Open **Vault** and verify with your passkey.
Search narrows the first 100 results, and the star and category controls
filter the returned items. Select a field to fetch it, then reveal it for
10 seconds or copy it. Fetched fields leave the UI after 30 seconds. Clipboard
clearing requires permission to read the clipboard and may fail on iOS.

New and existing pairings start read-only. On a standard Mac profile:

```sh
export SUDOLOCO_DATA_DIR="$HOME/.local/share/sudoloco"
loco=/Applications/SudoLoco.app/Contents/MacOS/loco
"$loco" status
"$loco" vault-writes "<full-phone-node-id>" on
```

Replace `<full-phone-node-id>` with the 64-character ID from status. Use
`off` to revoke writes. Changing access locks the phone's vault and clears
revealed fields and drafts on connected screens. Unlock again to see the
updated permissions. The editor can
create logins and replace passwords on existing logins. Each save requires
fresh verification. Recent changes show the last 12 outcomes for this phone
in daemon memory. They contain no item names or values.

### Agent requests

An agent must explicitly use `loco secret-request`. Prefer supervised execution
so the agent receives an exit status and lease metadata instead of the value:

```sh
"$loco" secret-request --reference deadbolt://Example/password \
  --requester build-agent --purpose "Authenticate the staging deployment" \
  --exec --env DEPLOY_PASSWORD -- /absolute/path/to/deploy staging
```

The command receives the field in its environment. Review the executable and
arguments before approving. Never put secrets in the reason or arguments.
Without `--exec`, the CLI prints the secret to stdout. Avoid this in agent logs.
Revoking a lease stops a supervised process; it cannot erase an already copied
value. Use `loco secret-leases` and `loco secret-revoke <lease-id>`.

On the standard macOS user host, touch the sensor at the system prompt or
open the phone's neutral approval alert and use **Approve · Face ID**. The
request shows the reference, reason, caller identity, reported agent label,
delivery method and duration. The first verdict wins. Cancelling Touch ID
leaves a paired phone free to decide. A phone denial ends the request.
The Mac must be armed; root/system hosts, hosts with custom policy scripts
and requests too long for a safe local prompt require phone approval.
The phone needs a paired `can_vault` device with an enrolled passkey and
Web Push enabled for background alerts. An unlocked Deadbolt CLI is separately
accessible to local programs with sufficient OS permissions; this broker
cannot intercept programs that call Deadbolt directly.

## Diagnostics & Troubleshooting

- **Inspect host state & paired peers:** `sudo loco status --json` (Linux) or
  `/Applications/SudoLoco.app/Contents/MacOS/SudoLoco status` (macOS).
- **Linux service logs:** `journalctl -u sudoloco -f` and
  `journalctl --user -u sudoloco-agent -f`.
- **Disable remote `sudo` immediately:** `sudo loco toggle --armed false` (or
  remove the `pam_exec` line from `/etc/pam.d/sudo`).
- **Revoke one lost phone:** `sudo loco revoke <64-char-node-id>` (then rotate
  `SUDOLOCO_PHONE_TOKEN` if using `sudoloco-hub`).
- **Full build, targeted tests, logging, and release runbooks:**
  [HACKING.md](HACKING.md).

---

## Benchmarks (Local Reference Snapshot)

<!-- BENCHMARKS_START -->
Local snapshot measured on an Apple M1 Pro (`Linux 7.3.0-11-1-ARCH aarch64`, `--release`, loopback `RelayMode::Disabled`, synthetic software keys). Full caveats and reproduce command are in [BENCHMARKS.md](BENCHMARKS.md):

| Benchmark | Measured (`p50` / Throughput) | Notes |
| :--- | :--- | :--- |
| Direct `iroh` 1.7 QUIC cold handshake | `5.466 ms` | Local bind + QUIC connect + first signed verdict |
| Direct `iroh` signed `/auth/1` round-trip (`N=30`) | `0.453 ms` p50 (`0.948 ms` p95) | WebAuthn ES256 challenge + verdict over QUIC |
| Direct `iroh` 64 KiB screenshot transfer (`N=20`) | `0.562 ms` p50 (`111.22 MiB/s`) | `ContextFetch` -> `ContextBlob` over P2P |
| Ed25519 audit sign + hash-chain verify (`N=1000`) | `63.88 us` p50 (`15,206 ops/s`) | Canonical JSON + Ed25519 signature + chain check |
| AES-256-GCM 1 KiB envelope seal + open (`N=1000`) | `22.42 us` p50 (`43,260 ops/s`) | Envelope cipher round-trip |
| PsychoScript `evaluateSudo` / `routeNotification` (`N=500`) | `36.79 us` / `33.50 us` p50 | `ForbiddenAutoAllow` guard: `28.12 us` p50 |
| Offline fail-fast PAM fallback (`N=100`) | `87.96 us` p50 | Isolated local decision path |
| Rune + `iroh` WASM PWA (`app_bg.wasm`) | `8.16 MiB` gzip (`22.12 MiB` raw) | Cached offline by `sw.js` |
<!-- BENCHMARKS_END -->

---

## Screenshots

| View | Preview | View | Preview |
| :--- | :--- | :--- | :--- |
| **Step 1: Install PWA** | [<img src="docs/images/install_pwa.png" width="240" />](docs/images/install_pwa.png) | **Step 2: Pair host** | [<img src="docs/images/setup.png" width="240" />](docs/images/setup.png) |
| **Notification & Sudo Feed** | [<img src="docs/images/feed.png" width="240" />](docs/images/feed.png) | **Quick Shell** | [<img src="docs/images/shell.png" width="240" />](docs/images/shell.png) |
| **Omarchy Bar Widget** | [<img src="docs/images/desktop-bar-widget.png" width="240" />](docs/images/desktop-bar-widget.png) | **Live Peek** | [<img src="docs/images/live_peek.png" width="240" />](docs/images/live_peek.png) |
| **Deadbolt Vault** | [<img src="docs/images/deadbolt.png" width="240" />](docs/images/deadbolt.png) | **Policy & Prefs** | [<img src="docs/images/settings.png" width="240" />](docs/images/settings.png) |
| **Tamper-Evident Audit** | [<img src="docs/images/audit.png" width="240" />](docs/images/audit.png) | | |

---

## Documentation Map

- [ARCHITECTURE.md](ARCHITECTURE.md) — Three-altitude map of what is built today, Mermaid topology & trust diagrams, lifecycles, and subsystem Code Map.
- [SECURITY.md](SECURITY.md) — Threat model, cryptographic primitives, eight verified security invariants with code/test links, and open security gaps.
- [docs/trust-boundary.md](docs/trust-boundary.md) — Explicit "can trust / cannot trust" guide for local IPC, P2P `iroh`, `sudoloco-hub`, and Mesh/Unkernel previews.
- [docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md) — Single source of truth for canonical binary, crate, env, socket, ALPN, and reverse-DNS names.
- [HACKING.md](HACKING.md) & [CONTRIBUTING.md](CONTRIBUTING.md) — Developer toolchains, build/test filters, logging, release runbooks, and contribution process.
- [docs/MACOS.md](docs/MACOS.md) & [desktop-plugin/dev.sudoloco.widget/README.md](desktop-plugin/dev.sudoloco.widget/README.md) — macOS menu-bar app and Linux Omarchy bar widget guides.
- [worker/README.md](worker/README.md) & [worker/mesh/README.md](worker/mesh/README.md) — Cloudflare `sudoloco-hub` API reference and experimental Mesh coordinator preview.
- [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md) — Proof-sourced backlog of verified security, reliability, and CI gaps.

---

## Technologies & Credits

| Project / Standard | Author / Organization | Role in SudoLoco |
| :--- | :--- | :--- |
| [**iroh**](https://www.iroh.computer/) | n0 | QUIC P2P mesh & browser WASM transport (`/sudoloco/auth/1`, `/sudoloco/stream/1`, `/sudoloco/vault/1`) |
| [**Rune & PsychoScript**](https://github.com/anomalyco/rune) | Anomaly / OpenCode (`anomalyco/rune`, `anomalyco/psychoscript`) | Single-codebase Rust WebGPU/WASM UI toolkit & sandboxed policy/teleport VM |
| **Cloudflare Workers & Durable Objects (SQLite)** | Cloudflare | Optional zero-knowledge edge relay, WebSocket Hibernation, & Unkernel preview DOs |
| **Ghostty** | Mitchell Hashimoto | Terminal UX inspiration for Quick Shell & obsidian minimalism |
| **Rex** | Superlogical | Multi-host & clean mobile sheet UX inspiration |
| [**voxl**](https://github.com/tembo/voxl) | Tembo | Live stream protocol design |
| [**Spore / unkernel**](https://spore.customer0.dev/) | Spore | Ephemeral Linux WASM edge sandbox target for preview isolates |
| [**Omarchy, Hyprland & Quickshell**](https://github.com/omacom/omarchy) | Omacom / Hyprland / Quickshell | Wayland desktop, bar widget shell, & `grim` capture pipeline |
| **Deadbolt** | Deadbolt | Optional local password vault CLI (`--features deadbolt-plugin`) |
| **RustCrypto (`ed25519-dalek`, `aes-gcm`, `sha2`, `p256`)** | RustCrypto | Host audit chain signatures, `EncryptedEnvelope` AEAD, WebAuthn ES256 verification |
| **WebAuthn / FIDO2 & RFC 8291 / 8292 Web Push** | W3C / IETF | Hardware Face ID / Passkey ES256 assertions & blind encrypted push wakes |

---

## License

MIT — see [LICENSE](LICENSE).

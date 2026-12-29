# Security Architecture & Threat Model

SudoLoco verifies every `sudo` approval and vault unlock locally on the host
daemon (`loco`). Trust boundaries across local IPC, direct `iroh` P2P,
`sudoloco-hub`, and the experimental Mesh/Unkernel plane are detailed in
[docs/trust-boundary.md](docs/trust-boundary.md).

## Operational Threat Model

- **PWA origin as executable software:** Trust the HTTPS origin serving the
  Rune WASM PWA (`dist/web/`). A compromised origin could read browser
  origin-local storage, use an active `/sudoloco/stream/1` session, and
  misrepresent prompt UI before Face ID. Serve the PWA from a dedicated origin
  and protect the deployment account.
- **Browser profile sensitivity:** The browser stores a per-host `iroh` device
  seed and WebAuthn credential identifier in origin-local storage; the hardware
  authenticator retains the private passkey. Clearing site data requires
  re-pairing. Treat the browser profile as sensitive because Live Peek and
  Quick Shell depend on the device identity.
- **Pairing tokens and relay credentials:** A QR code carries a single-use
  32-byte pairing token (`crates/daemon/src/pairing.rs:203-208`). Generate one
  only when needed, keep it private, and rotate unused codes. Worker API
  requests use separate `SUDOLOCO_HOST_TOKEN` and `SUDOLOCO_PHONE_TOKEN`
  credentials; `SUDOLOCO_PHONE_TOKEN` is shared across paired phones in an
  account. Losing a phone requires both `loco revoke <node_id>` (terminates
  direct `iroh` lanes immediately) and rotating relay credentials / retiring
  push subscriptions separately (`crates/daemon/src/admin.rs:2-3`).
- **Edge sandbox isolation:** Never submit sensitive commands or credentials to
  `POST /api/sandbox/check` (`worker/src/sandbox.ts`) or to the non-ZK
  experimental Mesh coordinator (`worker/mesh/`).

## Cryptographic Primitives

| Primitive | Purpose | Code Location |
| :--- | :--- | :--- |
| **Mutual TLS 1.3 (`iroh` 1.7 `tls-ring`)** | Authenticated direct P2P QUIC channels pinned by 64-hex Ed25519 `NodeID` across 3 isolated ALPNs | `crates/daemon/src/iroh_node.rs:299-335` |
| **WebAuthn ES256 (P-256 / SHA-256)** | Local host verification of hardware passkey assertions (`UP` + `UV`, `rp_id_hash`, single-use 32-byte challenge, origin, enrolled `credential_id`) | `crates/daemon/src/webauthn.rs:157-202` |
| **AES-256-GCM (`EncryptedEnvelope` v1)** | Host-generated random 32-byte symmetric key (`crates/daemon/src/state.rs:87-90`) with 12-byte random nonce sealing audit rows, notifications, and rules synced through `sudoloco-hub` | `crates/protocol/src/lib.rs:660-718` |
| **Ed25519 + SHA-256 Hash Chain** | Tamper-evident `AuditRecord` chain (`seq`, `prev_hash`, `hash`, `host_sig`) and host-signed `SignedRulesUpdate` (`sudoloco/rules-update/v1`) | `crates/protocol/src/lib.rs:750-930` |
| **SHA-256 Domain-Separated Fingerprint** | First-trust pairing identity binding lowercase `peer_node_id`, `credential_id`, and uncompressed P-256 `x \|\| y` bytes | `crates/protocol/src/lib.rs:723-739` |
| **RFC 8292 VAPID + RFC 8291 `aes128gcm`** | Pure-WebCrypto blind Web Push wakeups (`{ type: "wake", kind, id }`) with endpoint host allowlist | `worker/src/webpush.ts:19-89` |

---

## Eight Verified Security Invariants

Every invariant below is anchored to live enforcement code and automated
verification commands. Open gaps discovered during source verification are
disclosed inline and consolidated in [Known Open Security Gaps](#known-open-security-gaps-tracked-in-docsimprovementsmd).

| # | Invariant | Enforcing Code (`path:line`) | Automated Verification & CI Status |
| :---: | :--- | :--- | :--- |
| **1** | **No approval, auth, vault, or screenshot routes exist in `sudoloco-hub`.** `/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`, and `/api/screenshots/*` permanently return `404`. Unauthenticated `/api/*` calls return `401`. No R2 bucket or screenshot table exists. | `worker/src/index.ts:42-87`, `worker/src/index.ts:137-380`, `worker/src/hub_do.ts:50-60`, `worker/cloudflare.config.ts:21-45` | `cd worker && npm test` (`worker/test/hub.test.ts` asserts `404` routes in `workerd`; CI job `worker`). |
| **2** | **3-Lane `iroh` Peer Pinning, Capabilities, Vault TTL & Sanitized Notes.** Three ALPNs isolate traffic (`/sudoloco/auth/1`, `/sudoloco/stream/1`, `/sudoloco/vault/1`) by pinned `NodeID` and `PeerCapabilities` (`can_sudo`, `can_stream`, `can_terminal`, `can_vault`, `can_vault_write`). Cross-lane requests are rejected. `/sudoloco/vault/1` requires a single-use WebAuthn `VaultUnlock` (300s TTL, sealed on `VaultLock`, disconnect, or `loco revoke`). Optional human feedback passes through `sanitize_deny_reason` (strips CSI/OSC escapes and control chars, caps at 280 chars). | `crates/protocol/src/lib.rs:14-41`, `:58-111`; `crates/daemon/src/iroh_node.rs:299-423`, `:488-497`, `:680-937`, `:1011-1055`; `crates/daemon/src/decision.rs:621-713`; `crates/daemon/src/vm_gate.rs:98-120` | `cargo test -p sudoloco-daemon lanes_isolate_verdicts_streams_and_vault_with_ttl`, `revoked_key_loses_live_lanes_and_cannot_reconnect_to_activity`, `apply_peer_verdict` (CI job `rust`). |
| **3** | **Unprivileged Agent Cannot Approve `sudo`.** `/run/sudoloco/pam.sock` is `0600` root-only; `sudoloco-pam` hardcodes `/run/sudoloco/pam.sock`; `AgentIpcMessage` defines no verdict variant; `agent.sock` (`0660`) and single-client `vault-agent.sock` (`0660`) enforce `SO_PEERCRED` UID checks against `SUDOLOCO_AGENT_UID`, `8 MiB` per-frame caps (`MAX_FRAME_BYTES`), and ignore unexpected inbound variants. | `crates/daemon/src/pam.rs:21-22`; `crates/pam-helper/src/main.rs:26,67`; `crates/protocol/src/lib.rs:587-658`; `crates/daemon/src/agent.rs:38-53`, `:437-522`, `:551-605`; `crates/agent/src/ipc.rs:41` | `cargo test -p sudoloco-daemon pam_socket_has_mode_0600`, `agent_peer_uid_must_match_exactly`, `vault_requests_bypass_general_bus_and_bind_replies`; `cargo test -p sudoloco-pam` (CI job `rust`). |
| **4** | **Sandboxed PsychoScript Cannot Bypass Face ID.** `crates/policy` compiles with `#![forbid(unsafe_code)]`, runs scripts under `150ms` timeout, `4 MiB` heap cap, and `32 KiB` output cap with zero FS/network globals, and structurally rejects `"allow"`, `"bypass"`, `"skip_auth"`, and `"auto_approve"` with `PolicyError::ForbiddenAutoAllow`. Daemon `policy_gate` fails closed to `RequireFaceId`. | `crates/policy/src/lib.rs:1`, `:15-17`, `:147-188`; `crates/daemon/src/decision.rs:540-564` | `cargo test -p sudoloco-policy`; `cargo test -p sudoloco-daemon policy_gate_maps_actions_and_fails_closed` (CI job `rust`). |
| **5** | **Secret-Manager Blocklist on Live Peek & Context Capture** *(partial — see open gap below)*. Every `StreamStart` frame unions `DEFAULT_STREAM_BLOCKLIST` (`deadbolt`, `1password`, `keepassxc`, `bitwarden`, `gnome-keyring`) into the session, checks all visible windows in `FullDisplay`/`voxl` modes (failing closed if visible windows cannot be enumerated) and overlapping visible windows in `ActiveWindow` mode, and emits a detail-free `StreamBlocked` reason (`active_window_blocklist`). `ContextRequest` withholds both window title and JPEG bytes when the active window matches. | `crates/protocol/src/lib.rs:281-287`, `:342-352`; `crates/agent/src/stream.rs:68-81`, `:129-148`, `:189-250`; `crates/agent/src/screenshot.rs:70-118`; `crates/agent/src/ipc.rs:448-470` | `cargo test -p sudoloco-agent` (CI job `rust`). **Open gap:** `ContextRequest` checks active window only, not unfocused overlapping secret managers; Linux `handle_stream_input` skips blocklist check. |
| **6** | **Remote Input Opt-In (`allow_remote_input = false` by default).** Remote pointer, keyboard, and clipboard events are dropped at the daemon (`relay_input`) and refused again at the agent (`handle_stream_input`) unless `NotificationRules.allow_remote_input` is explicitly `true`; agent tool invocation sanitizes inputs without shell interpolation. | `crates/protocol/src/lib.rs:289`; `crates/daemon/src/stream.rs:180-188`; `crates/agent/src/stream.rs:1496-1540`; `crates/app/src/state.rs:400,2692-2702` | `cargo test -p sudoloco-daemon stream_input_dropped_when_remote_input_disabled`; `cargo test -p sudoloco-agent` (CI job `rust`). |
| **7** | **Offline Fail-Fast & P2P-Only Screenshots.** When disarmed, unpaired, or both P2P peers and blind push wake are unreachable, `loco` immediately returns `disarmed` / `no_passkey` / `offline_fail_fast` instead of hanging 60 seconds. Live JPEG captures stay in the host's bounded in-memory `ScreenshotCache` (16 entries, 5-minute TTL) and stream exclusively via `ContextFetch`/`ContextBlob` over `/sudoloco/auth/1`; `sudoloco-hub` stores zero screenshot blobs. | `crates/daemon/src/decision.rs:99-117`, `:231-280`, `:498-515`; `crates/daemon/src/screens.rs:18-22`; `crates/daemon/src/iroh_node.rs:1067-1101`; `worker/src/index.ts:377-379` | `cargo test -p sudoloco-daemon pam_round_trip_fail_fast_no_passkey`, `publish_screenshot_keeps_capture_in_the_live_cache`; `cd worker && npm test` (CI jobs `rust`, `worker`). |
| **8** | **Pairing Bearers Cannot Grant First Trust** *(partial — see open gap below)*. `PairComplete` validates the single-use token, TLS-authenticated `NodeID`, and canonical P-256 passkey, computes `pairing_fingerprint`, and requires local host confirmation before mutating state or releasing the 32-byte `e2ee_key` in `PairAck`. Host confirmation supports `/dev/tty`, the Unix background GUI handshake (`pending_pair.json` / `pending_pair_decision.json` when `SUDOLOCO_GUI_CONFIRM=1` with `SUDOLOCO_GUI_DIR` or `SUDOLOCO_DATA_DIR`), and a macOS native `osascript` dialog fallback, failing closed if none is available. Persisted enrollment consumes the pairing token under lock before returning `PairAck`. | `crates/protocol/src/lib.rs` (`pairing_fingerprint`); `crates/daemon/src/pairing.rs` (`confirm_pairing_on_tty`); `crates/daemon/src/iroh_node.rs` (`complete_pairing`) | `cargo test -p sudoloco-daemon pairing_completion_requires_exact_host_confirmed_peer_and_passkey`; `cargo test -p sudoloco-protocol pairing_fingerprint_binds_every_enrolled_key_field` (CI job `rust`). `scripts/pwa-mac-pair.cjs` compares the full phone fingerprint with the daemon request before confirming. Verify the installed Linux GUI separately. |

---

## Known Open Security Gaps (Tracked in `docs/IMPROVEMENTS.md`)

> [!WARNING]
> The gaps below were verified directly in source code and are actively tracked
> for remediation in [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md). Do not treat
> affected preview features as production-hardened until closed.

1. **P0 Critical — Mesh Hardware Attestation Trust Bypass & Missing `await` (`worker/mesh/`):**
   `NodeRegistryDO.attest` (`worker/mesh/src/index.mjs:340-398`) reads
   `trustedHardwareKeyHex` and `approvedMeasurements` from the untrusted
   request body before server `MESH_HARDWARE_KEYS` config, allows `reviewer`
   tokens via `nodeAuthenticated` (`:1110-1113`), has a non-atomic nonce
   check-and-consume race, and omits `await` on
   `registry(env).attestChallenge(...)` (`:1169`). Separately, enrolled Ed25519
   nodes cannot authenticate to `/claim` or `/complete` (`:1208-1225`).
2. **P0 High — `ContextRequest` Visible-Window & Linux Input Blocklist Gaps (`crates/agent/`):**
   `handle_context_request` (`crates/agent/src/ipc.rs:420-427`) and
   `decide_capture` (`crates/agent/src/screenshot.rs:101-118`) only inspect
   `query_activewindow()`, leaving unfocused visible or overlapping secret
   managers unblocked during `sudo` context capture. On Linux,
   `handle_stream_input` (`crates/agent/src/stream.rs:1496-1525`) checks
   `allow_remote_input` but does not re-check the window blocklist before
   dispatching pointer/key tools.
3. **P0 High — Host WebAuthn Parser Hardening (`crates/daemon/src/webauthn.rs`):**
   `cbor_read` (`:222-277`) recurses without a nesting depth limit; when
   `expected_origin` is `None`, `:185` uses `starts_with("http://localhost")`
   (which matches `http://localhost.evil.com`); `parse_client_data` (`:69-91`)
   does not reject `crossOrigin: true`; and `parse_cose_p256` (`:281-326`) does
   not verify COSE `alg == -7`.
4. **System-installed GUI pairing:** The daemon creates a private
   `pending_pair.json` and can transfer it to `SUDOLOCO_AGENT_UID`
   (`crates/daemon/src/pairing.rs`, `confirm_pairing_via_gui_file`). Verify
   the installer sets the intended UID and directory permissions on a
   disposable Linux system. The user-mode Mac test does not cover that setup.

---

## Deadbolt Bridge Hardening (`deadbolt-plugin`)

The macOS Casket build includes `deadbolt-plugin` unless `DEADBOLT=0`.
Other builds opt in. CI runs the plugin tests with disposable fixtures.

- Remote reads and catalog access require a pinned `can_vault` peer and a
  300-second WebAuthn session on `/sudoloco/vault/1`. No Worker vault routes
  exist. The phone cannot send a master passphrase or choose CLI arguments.
- Login creation and password replacement also require `can_vault_write`
  (default false). A single-use WebAuthn challenge binds the peer, nonce and
  full serialized change for at most 60 seconds. The daemon verifies it before
  forwarding `apply_login` on the single-client `vault-agent.sock` broker.
  Login creation uses a single, host-constructed JSON record piped to
  Deadbolt’s stdin importer. The host checks a dry run before applying it.
  Password replacements use `set` with `password=-`. Passwords, usernames,
  names, sites and tags stay out of process arguments and temporary files.
  Only validated IDs and fixed operation flags identify writes on argv.
- A local `secret.sock` request has a separate one-shot verdict. The standard
  macOS user host enables `SUDOLOCO_TOUCH_ID=1` and runs LocalAuthentication
  inside the daemon with biometrics only and no authentication reuse.
  The callback can approve only its own pending request. No IPC message
  claims Touch ID success. A configured policy script retains its phone-only
  verification requirement and can deny before either prompt. Other hosts use
  the paired phone's request-bound WebAuthn assertion.
- Web Push carries a blind wake. Only the authenticated vault lane carries
  request details to the phone. Direct CLI delivery exposes the field on
  stdout; use `--exec` for supervised agent commands. Agents that can access
  the unlocked desktop vault independently remain outside this boundary.
- Loopback `SUDOLOCO_VOXL_WS` URLs in `crates/agent/src/stream.rs:722-763`
  reject non-loopback hosts and `wss://` so captured video cannot target remote
  endpoints outside the `iroh` tunnel.

---

## Parallel Local Fingerprint Prototype (Experimental, Disabled by Default)

The Linux prototype (`crates/pam-helper/fingerprint.c`, built locally with
`scripts/build-fingerprint.sh`) runs a separate fingerprint-only PAM
transaction competing with phone approval when `SUDOLOCO_LOCAL_FINGERPRINT=1`
(`crates/daemon/src/decision.rs:137-148`). It is intentionally excluded from
the installer and has **no automated tests**.

At runtime, `crates/pam-helper/fingerprint.c:56-64` acquires
`/run/sudoloco/fingerprint.lock` (`0600`) and expects a root-owned
`/usr/local/libexec/sudoloco/pam.d/sudoloco-fingerprint` PAM configuration file
with no password conversation. **That PAM configuration file is not committed
in this repository**, so operators evaluating the prototype in an isolated lab
image must author and audit it explicitly under root-owned
`/usr/local/libexec/sudoloco/`. Any active PsychoScript `policy_script`
disables the parallel fingerprint path (`crates/daemon/src/decision.rs:329`).

Keep this prototype disabled on workstations until PAM identities, terminal
prompt visibility, session/lid transitions, caller loss, concurrent prompts,
and scanner release are validated on target hardware with recovery access.
The signed audit record attests to the host authorization decision only, never
command execution; a WebAuthn assertion proves `UP`+`UV` without identifying
which biometric sensor satisfied UV.

---

## Reporting a Vulnerability

If you discover a security issue, please **do not** open a public GitHub issue
with exploit details. Report it privately to the repository maintainer with
reproduction steps, affected file paths, and expected vs. actual behavior so a
fix can be coordinated before disclosure.

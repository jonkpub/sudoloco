# Security Architecture & Threat Model

The daemon verifies sudo decisions locally. Trust the origin serving the PWA as executable software. A compromised application origin could read browser storage, access active sessions and misrepresent a prompt. Use a dedicated origin and protect the deployment account.

The browser stores a per-host iroh identity and passkey identifier in origin-local storage. The authenticator retains the private passkey. Clearing site data requires pairing again. Treat the browser profile as sensitive, especially because terminal and stream access depend on the device identity.

A QR code contains a single-use pairing secret. Generate one only when needed, keep it private, and rotate unused codes. Worker API requests use separate host and phone bearer credentials. The phone credential is shared across paired phones in a deployment. Losing a phone requires revoking its pairing and rotating relay credentials. Avoid sending sensitive commands to the optional third-party edge sandbox.

## Trust Boundaries

1. **Cloudflare Control & History Plane (`worker/`) — Untrusted for Secrets & Approvals**
   - Stores audit and notification data in client-encrypted `EncryptedEnvelope` payloads (`AES-256-GCM` with 256-bit key held exclusively by the host daemon and paired device).
   - VAPID Web Push notifications are **blind wakes**: empty encrypted/contentless wake triggers containing no command text, host secrets, or tokens.
   - May serve the PWA bootstrap, but code from this plane has no first-trust enrollment authority: a pairing bearer cannot release the E2EE key or grant capabilities without exact local fingerprint confirmation.
2. **Host Root Daemon (`crates/daemon`) — Authority Root on Host**
   - Owns `/run/sudo-touch/pam.sock` (`0600`), advisory `/run/sudo-touch/agent.sock` (`0660`), dedicated `/run/sudo-touch/vault-agent.sock` (`0660`), and `/var/lib/sudo-touch/state.json` (`0600`).
   - Sole authority capable of answering `sudo-touch-pam` (`{ approved: true }`).
3. **Unprivileged Desktop Agent (`crates/agent`) — Untrusted Advisory Producer**
   - Runs as the logged-in desktop user inside the graphical session so it can observe notifications (`org.freedesktop.Notifications`), Hyprland active windows, and Wayland frames.
   - Communicates advisory traffic over `/run/sudo-touch/agent.sock` using 4-byte little-endian `u32` length-prefixed JSON frames bounded to `8 MiB` (`MAX_FRAME_BYTES`) on **both** `crates/daemon/src/agent.rs` and `crates/agent/src/ipc.rs`. The daemon also verifies the installer's pinned desktop UID (`SO_PEERCRED`), caps active clients and aggregate frame bytes, and applies header/body deadlines before decoding untrusted frames.
   - Uses `/run/sudo-touch/vault-agent.sock` only for vault requests and replies; the daemon validates `SO_PEERCRED` against `SUDO_TOUCH_AGENT_UID`, admits one broker, and binds each reply slot to that connection.
4. **Phone Browser PWA (`crates/app`) — Untrusted Bootstrap, Confirmed P2P Verifier**
   - Runs `iroh` 1.7 WASM (`tls-ring`), Rune UI, and `sudo-touch-policy` inside the origin sandbox, authenticating approvals with platform WebAuthn (Face ID / Touch ID / Passkey ES256).
   - During first trust, its authenticated iroh NodeID and canonical P-256 passkey are fingerprinted together and must be compared and entered on the host's controlling terminal before enrollment.

---

## Eight Verified Security Invariants

| # | Invariant | Enforcement Location |
| --- | --- | --- |
| **1** | **No approval, auth, or vault routes exist in the Cloudflare Worker.** `/api/approve`, `/api/deny`, `/api/auth/*`, and `/api/vault/*` are permanently unimplemented (`404`). Unauthorized API calls receive 401. The sandbox endpoint also accepts explicit commands. | `worker/src/index.ts`, `worker/src/hub_do.ts` |
| **2** | **3-Lane `iroh` Peer Pinning & Capabilities (`NodeID`).** Three dedicated ALPNs isolate traffic (`auth`: `/sudo-touch/auth/1`, `stream`: `/sudo-touch/stream/1`, `vault`: `/sudo-touch/vault/1`). Paired peers store `PeerCapabilities` (`can_sudo`, `can_stream`, `can_vault`). Cross-lane requests (`VaultRpc` on Auth, verdicts on Stream) are rejected, and `/sudo-touch/vault/1` requires an explicit single-use Face ID `VaultUnlock` session (5-minute TTL, sealed immediately on `VaultLock` or disconnect). Optional deny notes pass through `sanitize_deny_reason` (strips ANSI escapes/control chars, caps at 280 chars). | `crates/protocol/src/lib.rs`, `crates/daemon/src/iroh_node.rs`, `crates/daemon/src/decision.rs`, `crates/daemon/src/vm_gate.rs` |
| **3** | **Unprivileged Agent Cannot Approve `sudo`.** `sudo-touch-agent` has zero access to `/run/sudo-touch/pam.sock` (`0600` root) and `AgentIpcMessage` contains no verdict variant. `agent.rs` ignores unexpected inbound variants. | `crates/protocol/src/lib.rs`, `crates/daemon/src/agent.rs`, `crates/agent/src/ipc.rs` |
| **4** | **Sandboxed PsychoScript Cannot Bypass Face ID.** `crates/policy` compiles with `#![forbid(unsafe_code)]`, runs scripts under `150ms` timeout, `4 MiB` heap cap, and `32 KiB` output cap with zero FS/network globals, and structurally rejects `"allow"`, `"bypass"`, `"skip_auth"`, and `"auto_approve"` with `PolicyError::ForbiddenAutoAllow`. | `crates/policy/src/lib.rs`, `crates/daemon/src/decision.rs` |
| **5** | **Strict Secret-Manager Blocklist Everywhere.** Both `ContextRequest` capture and **every frame** of a `StreamStart` Live Peek session enforce `screenshot_blocklist` (`deadbolt`, `1password`, `keepassxc`, `bitwarden`, `gnome-keyring`). `crates/agent/src/stream.rs` unions `DEFAULT_STREAM_BLOCKLIST` into every session, checks all currently visible windows across active/open workspaces in `FullDisplay`/`voxl` modes (failing closed if visible windows cannot be enumerated) and overlapping visible windows in `ActiveWindow` mode, and emits a generic `StreamBlocked` reason without leaking the blocked window title. | `crates/protocol/src/lib.rs`, `crates/agent/src/hyprland.rs`, `crates/agent/src/screenshot.rs`, `crates/agent/src/stream.rs` |
| **6** | **Remote Input Opt-In (`allow_remote_input = false` by default).** Remote pointer/key events are dropped at the daemon (`crates/daemon/src/stream.rs`) AND dropped/refused again at the agent (`crates/agent/src/stream.rs`) unless `NotificationRules.allow_remote_input` is explicitly `true`; agent key/clipboard/pointer tools sanitize inputs without shell interpolation. | `crates/protocol/src/lib.rs`, `crates/daemon/src/stream.rs`, `crates/agent/src/stream.rs`, `crates/app/src/state.rs` |
| **7** | **Offline Fail-Fast & Default Skip-R2.** When disarmed, unpaired, or both P2P peers and push wake are unreachable, `sudo-touchd` answers `pam_exec` immediately with `offline_fail_fast` instead of hanging 60 seconds. `archive_screenshots_offline` defaults to `false`, serving captures strictly from the host's in-memory LRU cache (`ContextFetch`/`ContextBlob`) over `iroh`. | `crates/daemon/src/decision.rs`, `crates/daemon/src/screens.rs`, `crates/protocol/src/lib.rs` |
| **8** | **Pairing Bearers Cannot Grant First Trust.** `PairComplete` requires a valid canonical P-256 passkey and computes a domain-separated fingerprint over its credential ID, public key, and the TLS-authenticated peer NodeID. The root host must confirm that exact fingerprint through `/dev/tty`; absent or rejected confirmation changes no state and releases no E2EE key. A successful persisted enrollment consumes the pairing token before `PairAck`. | `crates/protocol/src/lib.rs`, `crates/daemon/src/pairing.rs`, `crates/daemon/src/iroh_node.rs`, `crates/app/src/net_wasm.rs` |

---

## Deadbolt Bridge Hardening (`deadbolt-plugin`)

When compiled without `--features deadbolt-plugin` (the default for public builds), the Deadbolt CLI executor is compiled out. When enabled:

- Invocations require a paired `iroh` `NodeID` with `can_vault: true`, arrive exclusively on `/sudo-touch/vault/1`, require an active WebAuthn `VaultUnlock` session (300s TTL), and are disabled automatically over the Worker control plane and on `/sudo-touch/auth/1` & `/sudo-touch/stream/1`.
- Local vault requests use the dedicated, single-client `/run/sudo-touch/vault-agent.sock`; the general advisory agent bus never receives their passphrases or accepts their replies.
- Secrets supplied via `VaultRpc` are passed to the local `deadbolt` binary exclusively over `stdin` — **never** on command-line arguments (`argv`) or environment variables.
- Loopback `SUDO_TOUCH_VOXL_WS` URLs in `crates/agent/src/stream.rs` reject non-loopback hosts so captured video cannot accidentally target remote endpoints outside the `iroh` tunnel.

## Reporting a Vulnerability

If you discover a security issue, please **do not** open a public GitHub issue with exploit details. Report it privately to the repository maintainer with steps to reproduce, affected files, and expected vs. actual behavior so a fix can be coordinated before disclosure.

### Parallel local authentication (experimental, disabled by default)

The Linux prototype uses a separate fingerprint-only PAM transaction. Build
with scripts/build-fingerprint.sh (Linux PAM and systemd development headers).
It is intentionally absent from the installer. For an isolated lab image the
root-owned service requires SUDOLOCO_LOCAL_FINGERPRINT=1, an ordinary non-setuid
root-owned /usr/local/libexec/sudoloco/fingerprint and the supplied
crates/pam-helper/sudoloco-fingerprint as pam.d/sudoloco-fingerprint under
that directory. Keep the entire directory tree root controlled. No password
conversation is allowed. A policy script disables the parallel path.

The foreground check requires Linux sudo in an active local logind session.
If unavailable, normal phone verification and downstream PAM fallback still
apply. Both paths compete for one response slot. Phone denial ends this
sudoLoco attempt. A subsequent local PAM result is outside the helper's
visibility. The audit attests to the host decision only, never command execution.

Before enabling on a workstation, validate sudo and PAM identities, terminal
prompt visibility, session transitions, lid policy, loss of the caller, concurrent
prompts, cancellation and scanner release on real hardware with recovery access.
Keep the feature off until that review. Never install over v1 in place.

The phone requests audit reconciliation over paired iroh while pending. The
host reads recent encrypted history from the Durable Object. The Worker can
observe coarse status and timing, but both successful methods use the same
approval label. Only the signed encrypted record identifies the method.
History is best effort and requires host connectivity. A missing row grants
nothing. A passkey assertion does not identify a particular biometric.

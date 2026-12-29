# SudoLoco Trust Boundaries

This guide states explicitly what every local process, peer, relay, and cloud
execution surface in SudoLoco **can trust** and **cannot trust**. For
cryptographic invariants, line-level enforcement, and vulnerability reporting,
see [SECURITY.md](../SECURITY.md). For system topology, see
[ARCHITECTURE.md](../ARCHITECTURE.md).

---

## 1. Local Host IPC (`loco`, `sudoloco-pam`, `sudoloco-agent`)

The host machine separates privileged approval authority (`loco`, running as
`root` on Linux or as a separate system LaunchDaemon in the experimental macOS
system mode) from desktop observation and input (`sudoloco-agent`, running as
the unprivileged desktop user).

### What `loco` can trust
- **Kernel peer identity (`SO_PEERCRED`) on Unix sockets:**
  - `/run/sudoloco/pam.sock` (`0600`, `crates/daemon/src/pam.rs:21-22`) is
    root-only; only privileged `pam_exec` callers (`sudoloco-pam`) can reach it.
  - `/var/lib/sudoloco/revoke.sock` (`0600`, `crates/daemon/src/admin.rs:43-60`)
    verifies `peer_cred().uid() == owner` before revoking a paired peer.
  - `/run/sudoloco/agent.sock` (`0660`, `crates/daemon/src/agent.rs:437-464`)
    verifies `SO_PEERCRED` against `SUDOLOCO_AGENT_UID` (failing closed to the
    daemon's own UID if unset), bounds concurrent clients to 4, caps each frame
    at `8 MiB` (`MAX_FRAME_BYTES`), and bounds aggregate in-flight allocations
    to `16 MiB`.
  - `/run/sudoloco/vault-agent.sock` (`0660`, `crates/daemon/src/agent.rs:481-522`)
    requires an explicit numeric `SUDOLOCO_AGENT_UID`, admits **at most one**
    broker connection, and binds every reply slot to that connection ID.
  - `/run/sudoloco/secret.sock` (`0660`, `crates/daemon/src/secret.rs`) accepts
    local secret-release requests from the daemon UID or `SUDOLOCO_AGENT_UID`.
    Approval still requires a `can_vault` phone Face ID assertion bound to the
    request, including any `--exec` command and env name. Supervised children
    drop to the caller uid/gid and supplementary groups before exec, and refuse
    to start if the caller passwd lookup fails; secret values are returned only
    to the waiting caller and never written to audit history.
- **Persistent key material on disk:** `state.json` (`0600` inside a `0700`
  directory, `crates/daemon/src/state.rs:145-160`) is written atomically via
  sibling lock (`state.lock`) and rename.

### What `loco` cannot trust
- **Advisory agent messages for authorization:** `sudoloco-agent` has zero
  access to `pam.sock`, `AgentIpcMessage` defines no verdict variant, and
  `crates/daemon/src/agent.rs:551-605` ignores unexpected inbound variants.
- **`SUDOLOCO_SOCKET` on `sudoloco-pam`:** `crates/pam-helper/src/main.rs:26,67`
  intentionally hardcodes `/run/sudoloco/pam.sock` so an untrusted environment
  cannot redirect a PAM call to an attacker-controlled socket.
- **User-supplied PsychoScript policies for auto-approval:** `crates/policy`
  forbids `unsafe`, runs under `150ms` CPU / `4 MiB` heap / `32 KiB` output
  caps, and rejects `"allow"` / `"bypass"` / `"skip_auth"` / `"auto_approve"`
  with `PolicyError::ForbiddenAutoAllow`; `policy_gate` fails closed to
  `RequireFaceId`.

### What `sudoloco-agent` enforces (and active local caveats)
- **Deadbolt stdin isolation (`--features deadbolt-plugin`):** The desktop
  agent invokes a fixed set of CLI operations without a shell. Unlocking the
  store stays local. Catalog reads use allowlisted MCP metadata calls.
  A separate write grant and a fresh, change-bound WebAuthn assertion gate
  login creation and password replacement. Changing that grant invalidates
  pending challenges and seals the phone's session. Each connected vault
  lane receives a lock event so the app can discard revealed fields, drafts
  and late replies. Only the host constructs the
  single-login import document or password assignment, both sent on stdin
  (`crates/agent/src/deadbolt/catalog.rs`, `crates/daemon/src/iroh_node/vault.rs`).
- **Loopback-only `SUDOLOCO_VOXL_WS`:** `parse_voxl_ws_url` (`crates/agent/src/stream.rs:722-763`)
  rejects non-loopback hosts and `wss://` so local capture cannot be redirected
  to a remote server.
- **Active local caveats (tracked in [docs/IMPROVEMENTS.md](IMPROVEMENTS.md)):**
  - `ContextRequest` (`crates/agent/src/ipc.rs:420-427`) currently checks only
    `query_activewindow()`, not unfocused visible/overlapping secret managers.
  - Linux `handle_stream_input` (`crates/agent/src/stream.rs:1496-1525`) checks
    `allow_remote_input` but does not re-check the window blocklist before
    dispatching input.
  - `FRAME_HEADER_TIMEOUT = 30s` (`crates/daemon/src/agent.rs:45,124`) drops
    idle `agent.sock` and `vault-agent.sock` sessions every 30 seconds.
  - On root-installed Linux hosts, `confirm_pairing_via_gui_file` writes
    `pending_pair.json` with mode `0600` owned by root
    (`crates/daemon/src/pairing.rs:141`), which an unprivileged desktop widget
    cannot read.

---

## 2. Direct P2P `iroh` Plane (Host Daemon <-> Phone PWA)

All live authority, Live Peek frames, Quick Shell PTYs, screenshots, and vault
RPCs move exclusively over mutual-TLS 1.3 `iroh` 1.7 QUIC streams between
paired Ed25519 `NodeID`s.

### What each peer can trust
- **Cryptographic peer identity & lane isolation:**
  - `loco` pins each paired peer's 64-hex `NodeID` and `PeerCapabilities`
    (`can_sudo`, `can_stream`, `can_terminal`, `can_vault`) across three
    separate ALPNs: `/sudoloco/auth/1`, `/sudoloco/stream/1`, and
    `/sudoloco/vault/1` (`crates/daemon/src/iroh_node.rs:299-407`).
  - Cross-lane messages (for example `VaultRpc` on Auth or verdicts on Stream)
    are rejected.
- **Hardware-backed approval assertions:**
  - Every `ApproveWebAuthn` and `VaultUnlock` requires `UP` + `UV` flags, a
    single-use 32-byte host challenge, matching `rp_id_hash`, matching enrolled
    `credential_id`, and a valid ES256 P-256 signature verified locally on the
    host (`crates/daemon/src/webauthn.rs:157-202`).
  - `/sudoloco/vault/1` sessions expire after 300 seconds and seal immediately
    on `VaultLock`, disconnect, or `loco revoke`.
- **Host-confirmed first trust:** A pairing QR bearer token alone never
  releases the host's 32-byte E2EE key or enrolls a peer; the host must confirm
  the domain-separated `pairing_fingerprint` out-of-band before `PairAck` is
  sent. The browser computes the fingerprint from its authenticated endpoint
  ID, credential ID and P-256 public key (`crates/app/src/net_wasm.rs`,
  `enroll`). Compare every group in the phone sheet with the Mac confirmation
  card before approving. The card submits the displayed fingerprint; a
  changed request cannot inherit that decision (`macos/Popover.swift`,
  `macos/main.swift`, `crates/daemon/src/pairing.rs`).

### What peers cannot trust
- **Untrusted PWA origins:** The phone browser executes the Rune WASM PWA and
  stores each host's per-device `iroh` seed and credential ID in origin-local
  storage. A compromised PWA origin can read origin storage, impersonate an
  active `/stream/1` session, and misrepresent prompt UI before Face ID. Always
  serve the PWA from a dedicated, operator-controlled HTTPS origin.
- **`iroh` relay nodes (`presets::N0`):** When NAT traversal falls back to an
  `iroh` relay, the relay observes encrypted QUIC connection metadata (source
  IPs, timing, ciphertext sizes) but cannot decrypt payloads, forge a pinned
  `NodeID`, or forge a WebAuthn assertion.
- **Shared E2EE key for author identity:** Because all paired devices for a
  host share the same 32-byte symmetric `e2ee_key`, encryption alone proves
  group membership, not host authorship. Rules synced from the Worker therefore
  require an Ed25519 `SignedRulesUpdate` signed by the host's non-shared key
  (`crates/protocol/src/lib.rs:766-826`).
- **Active P2P caveats (tracked in [docs/IMPROVEMENTS.md](IMPROVEMENTS.md)):**
  - `crates/daemon/src/webauthn.rs` currently lacks a CBOR nesting depth limit,
    accepts `http://localhost*` prefixes when `expected_origin` is `None`, and
    does not check `crossOrigin: false` or COSE `alg == -7`.

---

## 3. Cloudflare Hub Control & History Plane (`worker/` — `sudoloco-hub`)

`sudoloco-hub` is an optional zero-knowledge synchronization and blind-wake
relay backed by per-account `UserHubDO` and global `PushRateLimitDO` SQLite
Durable Objects.

### What `sudoloco-hub` can see and do
- **Metadata visible to Cloudflare:** Registered `host_id`, `hostname`,
  `iroh_node_id`, host Ed25519 `pubkey`, `last_seen_at`, monotonic audit `seq`,
  `prev_hash`, `hash`, coarse `decision` labels (`approved`, `denied`,
  `replied`, `timeout`, `offline_fail_fast`, `disarmed`, `no_passkey`,
  `local_fallback`), push subscription endpoints, P2P transfer signaling
  metadata (`filename`, `size_bytes`, `sha256`), and encrypted envelope sizes
  and timestamps.
- **Static PWA delivery:** Serves `dist/web/` via the `ASSETS` binding;
  operators must protect the Cloudflare account as software distribution
  infrastructure.
- **Explicit edge check commands (`POST /api/sandbox/check`):** Receives
  plaintext `{ command, box_id }` outside `UserHubDO` and forwards them only if
  `UNKERNEL_SANDBOX_URL` is configured (`worker/src/sandbox.ts`). Never include
  secrets in sandbox check commands.

### What `sudoloco-hub` cannot see or do
- **Zero live authority or secret storage:** `/api/approve`, `/api/deny`,
  `/api/auth/*`, `/api/vault/*`, and `/api/screenshots/*` do not exist and
  permanently return `404` (`worker/src/index.ts:377-379`). No R2 bucket or
  screenshot table exists (`worker/cloudflare.config.ts`).
- **Zero plaintext commands, notifications, or screenshots:** Audit rows,
  notifications, and rules are stored exclusively as host-sealed AES-256-GCM
  `EncryptedEnvelope` blobs. Client WebSocket frames are never relayed to the
  host (`worker/src/hub_do.ts:52-58`).
- **Blind push wakes & SSRF bounds:** Push notifications contain only
  `{ type: "wake", kind, id }` encrypted under RFC 8291 (`worker/src/webpush.ts`).
  `parseWebPushEndpoint` restricts delivery to recognized browser push hosts,
  and `PushRateLimitDO` caps global wake rate (`worker/src/push_rate_limit_do.ts`).
- **No caller-selected tenant routing:** `accountFor` (`worker/src/index.ts:42-73`)
  rejects any caller-supplied `?hub=` query parameter and selects the Durable
  Object solely by constant-time matching of `SUDOLOCO_HOST_TOKEN` or
  `SUDOLOCO_PHONE_TOKEN`.

### Credential rotation boundary
- `SUDOLOCO_PHONE_TOKEN` is shared across paired phones in an account. Running
  `loco revoke <node_id>` terminates a phone's direct `iroh` lanes immediately,
  but Worker relay tokens and Web Push subscriptions have separate lifecycles
  and must be rotated independently (`crates/daemon/src/admin.rs:2-3`).

---

## 4. Cloudflare Mesh & Unkernel Preview Plane (`worker/mesh/`, `worker/mesh/volumes/`, `scripts/mesh/`)

The Mesh and Unkernel directories are **experimental technical previews** with
a fundamentally different trust model from `sudoloco-hub`.

### What Mesh & Unkernel can trust
- **Isolated approval gates:** `passkeys.mjs`, `agents.mjs`, and
  `machine-grant.mjs` enforce WebAuthn passkey verification before minting
  agent or machine grants (`worker/mesh/PASSKEYS.md`,
  `worker/mesh/MACHINE_ACCESS.md`). Pairing a phone with a personal host on
  `sudoloco-hub` grants **zero** Mesh review or execution rights.
- **No-network BusyBox WASM isolates:** `TaskHost` and `Machine` Durable
  Objects boot 64 MiB BusyBox Linux guests without a guest network adapter
  (`worker/mesh/volumes/README.md`).
- **Loopback native blob verification (`scripts/mesh/blob/`):** Enforces a
  4 GiB cap, ordered 8 MiB windows, PsychoScript per-connection policy, BLAKE3
  verification, Ed25519 receipts, and a crash-safe SQLite grant ledger locally.

### What Mesh & Unkernel cannot trust (mandatory preview disclosures)
- **Not zero-knowledge:** `CoordinatorDO`, `TaskDO`, and reviewers see workflow
  objectives, UTF-8 task inputs (up to 1,024 bytes), SHA-256 outputs, comments,
  and full workspace history. Never submit private credentials or sensitive
  data to Mesh workflows.
- **Guest runs as root & RAM is ephemeral:** Inside `worker/mesh/volumes/`,
  both interactive and `TaskHost` shells run as **guest root** (PsychoScript
  gates fixed host operations and does not sandbox arbitrary shell commands),
  and guest memory / shell state vanish on Durable Object eviction or 90-second
  idle reset (`worker/mesh/volumes/pairing.mjs:397`).
- **Unbound Hub bridges:** `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS`
  are not bound in `worker/cloudflare.config.ts`.
- **Active preview security blockers (do not expose to untrusted networks):**
  - `NodeRegistryDO.attest` (`worker/mesh/src/index.mjs:364-377`) trusts
    `trustedHardwareKeyHex` and `approvedMeasurements` supplied in the request
    body, permits `reviewer` tokens (`:1110-1113`), has a non-atomic nonce
    check-and-consume race, and omits `await` on `attestChallenge` (`:1169`).
  - Enrolled Ed25519 nodes (`nodes.mjs`) cannot yet authenticate to `/claim` or
    `/complete` (`worker/mesh/src/index.mjs:1208-1225`).
  - `worker/mesh/volumes/index.mjs:184-189` uses raw `===` bearer comparisons
    and a `Content-Length` check that chunked transfer encoding can bypass.

---

## Trust Boundary Summary Matrix

| Boundary | Can Trust | Cannot Trust |
| :--- | :--- | :--- |
| **Local Host IPC** | Root-only `pam.sock` (`0600`), `revoke.sock` (`0600`), `SO_PEERCRED` UID checks on `agent.sock` & single-client `vault-agent.sock`, `state.json` (`0600`) | `sudoloco-agent` for `sudo` verdicts; `SUDOLOCO_SOCKET` on `sudoloco-pam`; PsychoScript for auto-approval; `ContextRequest` for unfocused overlapping secret windows *(open gap)* |
| **Direct P2P `iroh`** | Pinned Ed25519 `NodeID` mutual TLS, 3 isolated ALPN lanes, `PeerCapabilities`, local WebAuthn ES256 (`UP+UV` + challenge), out-of-band host confirmation | Untrusted PWA origin; QR bearer token alone; `iroh` relay for metadata privacy; shared E2EE key alone for rules authorship |
| **Cloudflare `sudoloco-hub`** | Permanent `404` on auth/approve/vault/screenshot paths, AES-256-GCM ciphertext-only storage, blind RFC 8291 wakes, token-derived tenant isolation | Plaintext privacy if secrets are sent to `/api/sandbox/check`; single-device token revocation without rotating `SUDOLOCO_PHONE_TOKEN`; compromised Cloudflare deployment account |
| **Cloudflare Mesh & Unkernel** | WebAuthn passkey gates on agent/machine grants, no-network 64 MiB BusyBox WASM boundary, local loopback BLAKE3/Ed25519 `mesh-blob` receipts | Zero-knowledge privacy (coordinator & reviewers read workspace); guest non-root containment or RAM persistence across eviction; hardware attestation enforcement *(open P0 bypass)* |

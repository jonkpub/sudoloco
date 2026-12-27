# SudoLoco Architecture

> **Built-today contract:** This document maps how SudoLoco works in code today
> and intentionally omits volatile test and file counts. Where today's code
> differs from long-term plans (`docs/internal/ACCESS-POLICY-PLAN.md`,
> `docs/internal/ENVIRONMENT-PLAN.md`, `docs/internal/MACHINE-PLAN.md`,
> `docs/internal/APP-AUDIT.md`), this document describes what is actually built.
>
> **Anti-drift contract:** Use this document to locate the right subsystem and
> preserve its invariants, then read the code there for line-level specifics.
> Canonical names, env prefixes, and socket paths live in
> [docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md); build/test commands live in
> [HACKING.md](HACKING.md); security invariants and trust boundaries live in
> [SECURITY.md](SECURITY.md) and [docs/trust-boundary.md](docs/trust-boundary.md).

---

## 10,000-ft — Bird's Eye View

SudoLoco splits **live authority** from **background reachability** across
five runtime zones: Phone Clients (Rune WASM PWA + sample iOS preview),
Desktop Host Runtime (`loco`, `sudoloco-pam`, `sudoloco-agent`, macOS app,
Omarchy widget), Cloudflare Hub (`sudoloco-hub`), Cloudflare Mesh & Unkernel
Previews (`worker/mesh/`, `worker/mesh/volumes/`), and External Cloud / Native
Blob Previews (`scripts/mesh/`).

### Maturity Legend

| Badge | Mermaid Class | Meaning |
| :---: | :--- | :--- |
| 🟢 | `hardened` | **Hardened & Tested** — End-to-end implementation with enforced invariants and real-runtime automated tests |
| 🟡 | `progress` | **In Progress / Preview** — Functional implementation with known runtime bugs, partial wiring, or missing CI / hardware verification |
| 🔴 | `missing` | **Incomplete / Planned** — Stub, sample-data harness, unbound deployment config, critical bypass, or unbuilt capability |

### End-to-End System Topology

```mermaid
flowchart TB
    classDef hardened fill:#123E30,stroke:#55DB98,stroke-width:2px,color:#F5EDDA;
    classDef progress fill:#3A2C0F,stroke:#DFB042,stroke-width:2px,color:#F5EDDA;
    classDef missing fill:#3F1616,stroke:#F26D6D,stroke-width:2px,color:#F5EDDA;

    subgraph z1["Zone 1: Phone Clients (iOS / Web PWA)"]
        ph_webauthn["WebAuthn Passkey & App Lock\nbridge.js (ES256 + WebKit Fallback, PRF AES-256-GCM)"]
        ph_push["Blind Web Push & Service Worker\nsw.js + bridge.js (RFC 8291 Wake, Badge, Scoped Focus)"]
        ph_pwa["Rune WASM PWA (crates/app + net_wasm.rs)\nOnboarding, 1080p QR, Feed, Live Peek, Quick Shell\nMissing Step 3 fingerprint, physical iOS checks pending"]
        ph_vault["PWA Vault UI (crates/app)\nSingle deadbolt://item/field RPC only\nNo item list, clipboard TTL, or env secret lifecycle"]
        ph_ios["Native iOS App (ios/)\nSample-data UI preview harness only\nZero live iroh, WebAuthn, APNs, or Keychain"]
    end

    subgraph z2["Zone 2: Desktop Clients & Host Runtime"]
        dt_pam["Linux PAM Helper\ncrates/pam-helper (Hardcoded /run/sudoloco/pam.sock 0600)"]
        dt_fp["Parallel Local Fingerprint\nfingerprint.c (Missing PAM config, untested)"]
        dt_macos_pam["macOS System PAM\npam_sudoloco.m (Untested, path bug, unsigned .so)"]
        dt_macos_app["macOS Menu-Bar App\nPopover.swift + Permissions.swift (No CI, ad-hoc signed)"]
        dt_omarchy["Linux Omarchy Widget\ndev.sudoloco.widget (pending_pair 0600 blocked)"]
        dt_daemon["loco Root Daemon & 3-Lane iroh Router\ncrates/daemon (/sudoloco/auth|stream|vault/1)\nOpen idle-timeout & framing bugs (docs/IMPROVEMENTS.md)"]
        dt_webauthn["Host WebAuthn Verifier\ndaemon/src/webauthn.rs (ES256 P-256 + COSE CBOR)"]
        dt_audit["Tamper-Evident Audit Chain\nprotocol + state.rs + decision.rs (SHA-256 + Ed25519)"]
        dt_policy["Policy Engine (PsychoScript)\ncrates/policy (No unsafe, 150ms / 4MiB / 32KiB caps)"]
        dt_agent["sudoloco-agent & Deadbolt Bridge\ncrates/agent + deadbolt.rs (Read-only, Context blocklist gap)"]
    end

    subgraph z3["Zone 3: Cloudflare Hub Worker (sudoloco-hub)"]
        hub_do["UserHubDO Core & Static PWA Assets\nworker/src/hub_do.ts + ASSETS binding (dist/web)\nHosts, E2EE Audit/Notifs/Rules, Hibernation WS, Transfers"]
        hub_push["PushRateLimitDO & Blind Push\nwebpush.ts + push_rate_limit_do.ts (RFC 8291/8292, SSRF)"]
        hub_unbound["Unkernel Hub Bridges (/api/sandbox/check, /api/environments)\nUNKERNEL_SANDBOX_URL & UNKERNEL_ENVIRONMENTS unbound\nNo backing provider Worker configured in cloudflare.config.ts"]
    end

    subgraph z4["Zone 4: Cloudflare Mesh Coordinator & Execution Surfaces"]
        mesh_gates["Passkey & Agent Request Gates\npasskeys.mjs, agents.mjs, machine-grant.mjs (workerd)"]
        mesh_coord["CoordinatorDO, TaskDO, Executor RPC & Transfers\nworker/mesh/src (workerd tested, 1024B SHA-256)"]
        mesh_ctrl["Nodes, Attestation, Budgets, Policy, Governance\nindex.mjs + nodes.mjs + attestation.mjs (Bypass & /claim lockout)"]
        mesh_unkernel["Unkernel TaskHost, Machine PTY & Volume DOs\nworker/mesh/volumes (64 MiB BusyBox, 90s RAM, VM iroh)"]
        mesh_browser["Browser Guest Runtime\nworker/mesh/browser (Manual Playwright, store unwired)"]
    end

    subgraph z5["Zone 5: External Cloud, Agent & Native Blob Execution"]
        ext_cloud["Cloud Adapters\noracle_job.py + azure_job.py (1-shot SHA-256 preview)"]
        ext_grok["Grok Bot Bridge\ngrokbot.py (Manual copy-paste JSON only)"]
        ext_blob["Native Loopback iroh-blobs Crate\nscripts/mesh/blob (4 GiB, 8 MiB win, Ed25519 receipts)"]
    end

    %% Intra-Zone 1
    ph_push -->|"Wake & Scoped Focus"| ph_pwa
    ph_webauthn -->|"Face ID Assertion & App Unlock"| ph_pwa
    ph_pwa -->|"Single Vault RPC Stub"| ph_vault

    %% Direct P2P iroh Plane (Bypasses Cloudflare)
    ph_pwa <-->|"iroh QUIC: /sudoloco/auth/1 (Pairing, Sudo, Face ID)"| dt_daemon
    ph_pwa <-->|"iroh QUIC: /sudoloco/stream/1 (Live Peek, Context, PTY)"| dt_daemon
    ph_vault <-->|"iroh QUIC: /sudoloco/vault/1 (Face ID TTL + Deadbolt RPC)"| dt_daemon

    %% Intra-Zone 2
    dt_pam -->|"Unix pam.sock (0600)"| dt_daemon
    dt_macos_pam -.->|"Unix pam.sock (Untested / Unsigned)"| dt_daemon
    dt_daemon -.->|"libexec/fingerprint (Missing PAM file)"| dt_fp
    dt_macos_app -->|"Local IPC / QR Pairing"| dt_daemon
    dt_omarchy -.->|"pending_pair.json (0600 Blocked) / IPC"| dt_daemon
    dt_daemon -->|"WebAuthn Verify"| dt_webauthn
    dt_daemon -->|"Monotonic Signed Audit Append"| dt_audit
    dt_daemon -->|"Rule Eval (Gate Overrides routeNotification)"| dt_policy
    dt_daemon <-->|"Unix agent.sock (30s Idle Disconnect Bug)"| dt_agent
    dt_daemon <-->|"Unix vault-agent.sock (30s Idle Disconnect Bug)"| dt_agent

    %% Hub Worker Plane
    dt_daemon <-->|"WSS/HTTPS: /api/host, /api/rules, /api/ws"| hub_do
    dt_daemon -->|"HTTPS: POST /api/push/wake (kind + id only)"| hub_do
    hub_do -->|"DO RPC: Rate-Limit & Blind Push"| hub_push
    hub_push -->|"Blind Push (RFC 8291/8292, No Payload)"| ph_push
    hub_do -->|"HTTPS: Live Static PWA Assets (dist/web)"| ph_pwa
    ph_pwa <-->|"WSS/HTTPS: E2EE Audit, Rules, Notifs, Transfers"| hub_do

    %% Hub <-> Mesh Unbound Gap & Phone <-> Mesh Gates
    hub_unbound -.->|"Unbound Fetcher Bindings (No Provider Worker)"| mesh_unkernel
    ph_webauthn -->|"HTTPS: WebAuthn Passkey Approval"| mesh_gates

    %% Intra-Zone 4
    mesh_gates -->|"DO RPC: Approved Machine & Agent Grants"| mesh_coord
    mesh_ctrl -.->|"Bypassed Attestation & Unwired Enforcement"| mesh_coord
    mesh_coord -->|"DO RPC: Task Dispatch & xterm PTY"| mesh_unkernel
    mesh_coord -.->|"Manual Harness (workspace-store Unwired)"| mesh_browser

    %% Zone 4 <-> Zone 5
    mesh_coord -->|"HTTPS: Executor RPC (1024B SHA-256)"| ext_cloud
    mesh_coord -.->|"Manual Copy-Paste JSON"| ext_grok
    mesh_unkernel -.->|"Loopback Only (Not Wired to CI or Mesh)"| ext_blob

    class ph_webauthn,ph_push,dt_pam,dt_audit,dt_webauthn,hub_do,hub_push,mesh_coord,mesh_gates,ext_blob hardened;
    class ph_pwa,dt_daemon,dt_policy,dt_agent,dt_macos_app,dt_omarchy,mesh_unkernel,mesh_browser,ext_cloud progress;
    class ph_vault,ph_ios,dt_fp,dt_macos_pam,hub_unbound,mesh_ctrl,ext_grok missing;
```

### Security Trust Boundaries & Active Stage 1 Gaps

```mermaid
flowchart LR
    classDef hardened fill:#123E30,stroke:#55DB98,stroke-width:2px,color:#F5EDDA;
    classDef progress fill:#3A2C0F,stroke:#DFB042,stroke-width:2px,color:#F5EDDA;
    classDef missing fill:#3F1616,stroke:#F26D6D,stroke-width:2px,color:#F5EDDA;

    subgraph tb_local["Trust Boundary 1: Local Host (Strict Local Unix 0600)"]
        loc_pam["Linux PAM Caller (sudo)\n/run/sudoloco/pam.sock (0600)"]
        loc_daemon["loco Root Daemon\nWebAuthn Verifier + Policy + Audit Chain\nHost Ed25519 Key & Peer NodeID Pinning"]
        loc_agent["sudoloco-agent (User Session)\nContext Capture, Live Peek, PTY, Deadbolt"]
        gap_sock["HIGH GAP 1: 30s Idle Disconnect Storm\nagent.sock & vault-agent.sock time out\nlong-lived sudoloco-agent links every 30s"]
        gap_ctx["HIGH GAP 3: ContextRequest Blocklist Gap\nDesktop screenshot/context capture lacks\nvisible-window secret-manager filtering"]
        gap_vault["ARCH GAP 5: Read-Only Deadbolt Only\nSingle deadbolt://item/field behind feature flag\nNo dynamic zero-credential passthrough/proxy"]
    end

    subgraph tb_p2p["Trust Boundary 2: Direct P2P E2EE Plane (NEVER Touches Cloudflare)"]
        p2p_lanes["3-Lane iroh QUIC (Pinned NodeID)\n/sudoloco/auth/1: Plaintext sudo + WebAuthn\n/sudoloco/stream/1: Context + Live Peek + PTY\n/sudoloco/vault/1: Face ID TTL + Vault RPC"]
        p2p_phone["Phone Hardware Enclave (iOS / PWA)\nWebAuthn ES256 Passkey + PRF App Lock\nVerifies Host NodeID, Signs Verdict Locally"]
    end

    subgraph tb_hub["Trust Boundary 3: Cloudflare Hub Zero-Knowledge Plane (Ciphertext & Blind Signals Only)"]
        cf_wake["Blind Wake & PushRateLimitDO\nReceives ONLY kind + id (No host_id or cmd)\nRFC 8291/8292 Blind Push to Service Worker"]
        cf_hub["UserHubDO Ciphertext Store\nHost NodeIDs, E2EE Audit/Notifs/Rules Blobs\nHibernation WS Fanout, Transfer Signaling\nZero Verdict RPC & Zero Plaintext Secrets"]
    end

    subgraph tb_mesh["Trust Boundary 4: Cloudflare Mesh Control & Execution Plane (worker/mesh/)"]
        cf_gates["Mesh Passkey & Agent Request Gates\npasskeys.mjs, agents.mjs, machine-grant.mjs\nworkerd-Tested Human Approval Gate"]
        cf_mesh["Mesh CoordinatorDO, TaskDO & Unkernel DOs\n64 MiB No-Net BusyBox (90s Ephemeral RAM)\nNode Registry, Attestation & Task Dispatch"]
        gap_attest["CRITICAL GAP 2: Attestation Trust Bypass\nindex.mjs:364-377 trusts pubkey & measurement\nfrom request body + missing await on challenge"]
        gap_claim["HIGH GAP 4: Enrolled-Node /claim Lockout\nEnrolled Ed25519 nodes (nodes.mjs) cannot\nauthenticate to /claim or /complete"]
    end

    %% Local Host Approval & Agent IPC
    loc_pam -->|"1. Plaintext sudo Request (pam.sock 0600)"| loc_daemon
    loc_daemon -->|"6. Allow/Deny Verdict (pam.sock)"| loc_pam
    loc_daemon <-->|"ContextFetch & PTY (agent.sock)"| loc_agent
    loc_daemon <-->|"VaultRpc (vault-agent.sock)"| loc_agent

    %% Local Gaps Highlighted
    loc_daemon -.->|"Drops Idle Socket at 30s"| gap_sock
    gap_sock -.->|"Reconnect Storm"| loc_agent
    loc_agent -.->|"Unfiltered Window Capture"| gap_ctx
    loc_agent -.->|"Static Read-Only Secret Fetch"| gap_vault

    %% Strictly P2P E2EE Dataflow
    loc_daemon <-->|"2. Challenge + 4. Signed Verdict (/sudoloco/auth/1)"| p2p_lanes
    loc_daemon <-->|"Context, Live Peek, PTY (/sudoloco/stream/1)"| p2p_lanes
    loc_daemon <-->|"Face ID TTL + Vault RPC (/sudoloco/vault/1)"| p2p_lanes
    p2p_lanes <-->|"Pinned NodeID E2EE QUIC (Zero Cloudflare Visibility)"| p2p_phone

    %% Zero-Knowledge Cloudflare Hub Dataflow
    loc_daemon -->|"2b. Blind Wake POST /api/push/wake (kind + id)"| cf_wake
    cf_wake -->|"3. RFC 8291 Wake (Triggers Phone iroh Dial)"| p2p_phone
    loc_daemon <-->|"5. E2EE Audit/Notifs/Rules Blobs (WSS/HTTPS)"| cf_hub
    p2p_phone <-->|"E2EE History/Rules Sync & Transfer Signaling"| cf_hub

    %% Cloudflare Mesh Control & Execution Dataflow
    p2p_phone -->|"WebAuthn Passkey Grants (HTTPS)"| cf_gates
    cf_gates -->|"Approved Machine & Agent Grants (DO RPC)"| cf_mesh
    gap_attest -.->|"Forgeable Attestation Proof"| cf_mesh
    gap_claim -.->|"Blocks Enrolled Ed25519 Workers"| cf_mesh

    class loc_pam,p2p_phone,cf_wake,cf_hub,cf_gates hardened;
    class loc_daemon,loc_agent,p2p_lanes,cf_mesh progress;
    class gap_sock,gap_ctx,gap_vault,gap_attest,gap_claim missing;
```

### Important Architectural Properties

Preserve these seven invariants across every future change:

1. **Cloudflare `sudoloco-hub` never sees plaintext `sudo` or holds approval
   authority.** Zero `/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`,
   or `/api/screenshots/*` endpoints exist (`worker/src/index.ts:377-379`), and
   no R2 bucket is bound (`worker/cloudflare.config.ts`).
2. **Only `/run/sudoloco/pam.sock` (`0600`) gates privilege escalation.**
   `loco` is the sole authority answering `sudoloco-pam`; `sudoloco-agent` is
   strictly unprivileged and advisory (`AgentIpcMessage` has no verdict
   variant).
3. **Three-lane `iroh` ALPN isolation.** `/sudoloco/auth/1`,
   `/sudoloco/stream/1`, and `/sudoloco/vault/1` are mounted as separate
   `Router` handlers gated by pinned Ed25519 `NodeID` and `PeerCapabilities`;
   vault operations additionally require a 5-minute WebAuthn `VaultUnlock`
   session and a single-client `vault-agent.sock` pinned to `SUDOLOCO_AGENT_UID`.
4. **Offline fail-fast beats hanging `sudo`.** If `loco` is disarmed, unpaired,
   or unreachable (no live `iroh` peer and blind push wake unavailable/failed),
   it replies immediately so PAM falls through to local auth without a 60s wait.
5. **Policy scripts can only add constraints, never auto-approve.**
   `crates/policy` (`#![forbid(unsafe_code)]`) enforces bounded execution and
   structurally rejects auto-allow return values; `policy_gate` fails closed to
   `RequireFaceId`.
6. **First trust requires local host confirmation, and audit history is
   tamper-evident.** A QR pairing bearer never releases `e2ee_key` without
   host-side confirmation of `pairing_fingerprint`. Every `sudo` decision
   advances the SHA-256 hash chain signed by the host's non-shared Ed25519 key.
7. **Zero-knowledge Hub and non-ZK Mesh preview stay strictly separated.**
   `worker/mesh/` intentionally inspects workflow graphs and executes preview
   compute guests; pairing a phone with a host on `sudoloco-hub` grants zero
   Mesh review or execution privileges.

---

## 1,000-ft — Core Lifecycles & *Why* Tradeoffs

### 1. First-Trust Pairing Lifecycle

1. The operator runs `sudo loco pair` (or `loco qr` / desktop menu QR). If
   `loco` is already serving on its Unix sockets, `loco pair` mints a fresh
   32-byte pairing token into `state.json` under `state.lock` and prints the
   QR/URL without launching a second daemon (`crates/daemon/src/main.rs:179-191`).
2. The QR carries only public bootstrap material (`worker_url`, `iroh_node_id`,
   `host_pubkey_b64`, `rp_id`) plus the single-use `pairing_token` — never the
   E2EE key (`crates/daemon/src/pairing.rs:212-246`).
3. The phone PWA (`crates/app/src/net_wasm.rs:1361-1418`) enrolls a platform
   WebAuthn P-256 passkey, dials the host's pinned `NodeID` on
   `/sudoloco/auth/1`, and sends `IrohMessage::PairComplete`.
4. `complete_pairing` (`crates/daemon/src/iroh_node.rs:1278-1369`) verifies the
   token in constant time, verifies `claimed == peer_hex`, parses the canonical
   P-256 public key, computes `pairing_fingerprint`, and awaits local host
   confirmation via `/dev/tty`, Unix GUI handshake (`pending_pair.json` when
   `SUDOLOCO_GUI_CONFIRM=1`), or macOS `osascript` dialog
   (`crates/daemon/src/pairing.rs:49-184`).
5. Only after confirmation succeeds does `loco` re-check the token under lock,
   persist the peer, clear `active_pairing_token`, and return `PairAck`
   carrying the host's **random 32-byte symmetric `e2ee_key`**
   (`crates/daemon/src/state.rs:87-90`).

- ***Why* a random 32-byte symmetric key instead of per-peer X25519?** All
  paired devices for a host open the same `UserHubDO` ciphertext rows directly
  with browser WebCrypto `AES-256-GCM` without re-encrypting every audit row
  per device. The deliberate tradeoff is that revoking one phone (`loco revoke`)
  cuts off direct `iroh` lanes immediately, while previously uploaded Hub
  ciphertexts and shared `SUDOLOCO_PHONE_TOKEN` have a separate rotation
  lifecycle (`crates/daemon/src/admin.rs:2-3`).
- **Known gaps:** `complete_pairing` runs confirmation synchronously on the
  Tokio handler (`crates/daemon/src/iroh_node.rs:654-672`), live Step 3 does
  not yet display `pairing_fingerprint` on the phone
  (`crates/app/src/net_wasm.rs:1361-1418`), and root `0600` `pending_pair.json`
  blocks unprivileged Linux widgets (`crates/daemon/src/pairing.rs:141`).

### 2. `sudo` WebAuthn Approval & `vm-gate` Teleport

1. `sudoloco-pam` (`crates/pam-helper/src/main.rs`) reads PAM env vars and up
   to 5 `/proc` ancestors and sends one JSON line over hardcoded
   `/run/sudoloco/pam.sock` (`0600`) to `crates/daemon/src/pam.rs`.
2. `decide_sudo` (`crates/daemon/src/decision.rs:153-355`) immediately exits on
   `disarmed`, fetches advisory desktop context from `sudoloco-agent` over
   `agent.sock` (1.5s budget), evaluates `policy_gate` (`crates/policy`), and
   caches any returned screenshot in the in-memory `ScreenshotCache`
   (`crates/daemon/src/screens.rs`: 16-entry LRU, 5-minute TTL).
3. If a paired peer is connected on `/sudoloco/auth/1`, `loco` broadcasts
   `PendingRequests` (and fires an async blind wake in case the phone is
   backgrounded). Otherwise it runs a 4-second blind `POST /api/push/wake`
   (`{ kind: "sudo", id }` only); if unreachable, `precheck` returns
   `offline_fail_fast` immediately.
4. The phone fetches any cached screenshot directly over `/sudoloco/auth/1` via
   `ContextFetch` -> 64 KiB `ContextBlob` chunks, prompts Face ID / Touch ID,
   and sends `ApproveWebAuthn`, `ReplyRequest`, or `DenyRequest`.
5. `apply_peer_verdict` verifies the WebAuthn ES256 assertion locally
   (`crates/daemon/src/webauthn.rs`), sanitizes optional feedback (`<= 280`
   chars, ANSI stripped), appends a SHA-256 hash-chained Ed25519-signed
   `AuditRecord`, seals and uploads the encrypted audit envelope to
   `sudoloco-hub`, and answers `sudoloco-pam` (`exit 0` only on `approved: true`).
6. `loco vm-gate` (`crates/daemon/src/vm_gate.rs`) runs a resumable
   PsychoScript program until `await requestApproval(...)`, teleports the
   serialized VM snapshot over `/sudoloco/auth/1` (`VmTeleport`), and resumes
   or replies (`VmResume` / `VmReply`) without touching the Worker.

- ***Why* JPEG-only screenshots instead of WebP?** `crates/agent/src/screenshot.rs`
  invokes `grim -t jpeg` (or ScreenCaptureKit on macOS) with an `image` crate
  JPEG downscale fallback (`JPEG_QUALITY = 78`, `MAX_EDGE_PX = 1280`) to avoid
  heavy native codec dependencies while keeping `ContextBlob` transfers under
  1 ms on loopback (`crates/daemon/src/screens.rs:180` still sniffs WebP/PNG
  headers defensively).
- ***Why* blind Web Push instead of rich push payloads?** Apple/Google push
  relays never see hostnames, commands, or verdicts; even a push compromise
  yields only an opaque wake event.

### 3. Live Peek, Quick Shell & Optional Deadbolt Vault

- **Live Peek (`/sudoloco/stream/1`, `can_stream`):** `crates/daemon/src/stream.rs`
  relays `StreamStart` with the current blocklist to `sudoloco-agent`.
  `crates/agent/src/stream.rs` unions `DEFAULT_STREAM_BLOCKLIST`, gates every
  frame against visible/overlapping windows (failing closed if visible windows
  cannot be enumerated), and emits JPEG keyframes or optional H.264 frames
  (`SUDOLOCO_STREAM_ENCODER` or loopback-only `SUDOLOCO_VOXL_WS`).
  `StreamInput` is double-gated on `allow_remote_input == true`.
- **Quick Shell (`/sudoloco/stream/1`, `can_stream && can_terminal`):**
  `crates/daemon/src/iroh_node.rs:780-842` binds each `session_id` to the
  requesting peer `NodeID`, caps concurrent shells at 16, and routes through
  `AgentBus::route_shell` (`crates/daemon/src/agent.rs:236-256`), which refuses
  ambiguous routing when more than one desktop agent is attached.
- **Deadbolt Vault (`/sudoloco/vault/1`, `can_vault`):** Dedicated ALPN +
  single-use WebAuthn `VaultUnlock` (300s TTL, locked on disconnect) +
  single-client `/run/sudoloco/vault-agent.sock` pinned to `SUDOLOCO_AGENT_UID`
  -> optional `--features deadbolt-plugin` (`crates/agent/src/deadbolt.rs`)
  invoking whitelisted read-oriented `deadbolt` subcommands with passphrases on
  `stdin`. Local agents request a named field through `loco secret-request` /
  `/run/sudoloco/secret.sock`; the phone must Face ID-approve the bound
  request before the daemon fetches and leases the value. `--exec` children
  run as the caller uid/gid, never as the root daemon, and the approved
  command is part of the WebAuthn challenge.

- ***Why* three separate ALPNs instead of multiplexing over one QUIC connection?**
  Isolating `/auth/1`, `/stream/1`, and `/vault/1` lets `LaneHandler` enforce
  `PeerCapabilities` at QUIC accept time, guarantees high-volume video/PTY
  traffic cannot starve `sudo` challenges, and ensures a `/vault/1` disconnect
  deterministically seals the 5-minute unlock session.
- **Known gaps:** `FRAME_HEADER_TIMEOUT = 30s` (`crates/daemon/src/agent.rs:45`)
  drops idle `agent.sock`/`vault-agent.sock` sessions; `read_msg`
  (`crates/daemon/src/iroh_node.rs:263-294`) discards pipelined bytes after
  `\n`; `ContextRequest` misses unfocused visible secret managers; the PWA
  still lacks a full Deadbolt item browser and clipboard TTL auto-clear.

### 4. Hub E2EE Sync, Multi-User Routing & Blind Wake

- `crates/daemon/src/worker.rs` registers the host on startup, posts
  `AES-256-GCM` `EncryptedEnvelope` blobs for audit rows and notifications,
  pulls paginated history when the phone requests `FeedHistoryRequest` over
  `iroh`, and maintains a reconnecting WebSocket
  (`GET /api/ws?role=host&hostId=...`) for `rules_updated` nudges.
- `worker/src/index.ts` authenticates `SUDOLOCO_HOST_TOKEN` /
  `SUDOLOCO_PHONE_TOKEN` (scalar or JSON multi-account map), maps the token to
  its account Durable Object (`UserHubDO`), and rejects caller-chosen `?hub=`.
  Full HTTP/WS route definitions live in [worker/README.md](worker/README.md).
- `UserHubDO` (`worker/src/hub_do.ts`) enforces per-host audit `seq`/`prev_hash`
  contiguity (`409` on mismatch), fans out host WS frames via WebSocket
  Hibernation (never relaying client frames to the host), and calls
  `PushRateLimitDO` before sending RFC 8291/8292 blind wakes.
- Rules pulled via `GET /api/rules` must carry a host-signed
  `SignedRulesUpdate` (`crates/protocol/src/lib.rs:766-826`) and cannot
  replace the host's authoritative `policy_script`
  (`crates/daemon/src/worker.rs:463`).

- **Known gaps:** `apply_rules_update` (`crates/daemon/src/worker.rs:455-477`)
  skips `state_lock` and does not broadcast `RulesUpdated` to `sudoloco-agent`;
  `forward_notification` (`crates/daemon/src/agent.rs:667-728`) recomputes
  static `notification_gate` and overrides agent PsychoScript `routeNotification`
  promotions; global `GET /api/audit` omits `gid`
  (`worker/src/hub_do.ts:355-365`).

### 5. Mesh Coordinator, Unkernel Isolates & Native Blob Preview Flow

- `worker/mesh/` runs independent `CoordinatorDO`, versioned `TaskDO`, and
  `NodeRegistryDO` SQLite Durable Objects orchestrating SHA-256 preview DAGs
  gated by WebAuthn passkeys (`passkeys.mjs`, `agents.mjs`, `machine-grant.mjs`)
  and served to one-shot cloud adapters (`scripts/mesh/oracle_job.py`,
  `azure_job.py`) and a manual browser guest harness (`worker/mesh/browser/`).
- `worker/mesh/volumes/` runs 64 MiB no-network BusyBox Linux WASM guests
  inside Cloudflare DOs (`TaskHost`, interactive xterm `Machine`, SQLite CAS
  `Volume`, and a loopback VM-to-VM `iroh` `hello`/`ack` probe under
  `worker/mesh/volumes/iroh/`).
- `scripts/mesh/blob/` is a standalone Rust/Python loopback `iroh-blobs`
  preview enforcing a 4 GiB transfer cap, 8 MiB ordered windows, PsychoScript
  policy, BLAKE3 verification, Ed25519 receipts, and a crash-safe SQLite ledger.

- **Known gaps:** `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS` are
  unbound in `worker/cloudflare.config.ts`; Unkernel guests run as guest root
  and lose RAM on DO eviction / 90s idle; Mesh has an active P0 attestation
  bypass + missing `await` + enrolled Ed25519 `/claim` lockout; native
  `iroh-blobs` is loopback-only and not wired into hosted Mesh transfers or CI.

---

## Code Map

| Subsystem | Maturity | Responsibility, `Architecture Invariant`, & Candid Test Coverage |
| :--- | :---: | :--- |
| **`crates/protocol`** (`sudoloco-protocol`) | 🟢 Hardened | **Responsibility:** Wire enums (`IrohMessage`, `PamSocketRequest`, `AgentIpcMessage`), `AES-256-GCM` `EncryptedEnvelope`, Ed25519/SHA-256 audit chain, `SignedRulesUpdate`, `pairing_fingerprint`, `sanitize_deny_reason`.<br>**`Architecture Invariant:`** Pure, `#![forbid(unsafe_code)]`, `wasm32`-clean wire & crypto core shared by daemon, agent, PAM helper, and PWA with zero OS or network I/O.<br>**Test Coverage:** Verified in CI (`cargo test --workspace --locked`, job `rust`). Missing fuzz/property tests for malformed envelopes and shared Rust/WASM `pairing_fingerprint` vectors. |
| **`crates/policy`** (`sudoloco-policy`) | 🟡 In Progress | **Responsibility:** Sandboxed PsychoScript evaluator for `routeNotification`, `evaluateSudo`, and resumable `vm-gate` snapshots.<br>**`Architecture Invariant:`** `#![forbid(unsafe_code)]`, hard `150ms` / `4 MiB` / `32 KiB` caps, zero FS/net globals, and structural rejection of auto-allow (`PolicyError::ForbiddenAutoAllow`).<br>**Test Coverage:** Verified in CI (`cargo test -p sudoloco-policy`, job `rust`). Gap: daemon `forward_notification` currently overrides agent `routeNotification` promotions; lacks adversarial escape tests and JS parity vectors against `worker/mesh/src/policy.mjs`. |
| **`crates/pam-helper`** (`sudoloco-pam` + `fingerprint.c`) | 🟢 Hardened *(PAM)*<br>🔴 Incomplete *(FP)* | **Responsibility:** Synchronous `pam_exec` client collecting PAM env + 5-ancestor `/proc` chain and querying `/run/sudoloco/pam.sock`; plus experimental `fingerprint.c` local parallel helper.<br>**`Architecture Invariant:`** `sudoloco-pam` hardcodes `/run/sudoloco/pam.sock`, never decides policy, and exits `0` solely on `{ approved: true }`.<br>**Test Coverage:** `sudoloco-pam` unit/socket tests run in CI (`cargo test -p sudoloco-pam`, job `rust`), lacking a live daemon `pam.sock` integration test. `fingerprint.c` has zero tests and its expected `pam.d/sudoloco-fingerprint` config is not committed. |
| **`crates/daemon`** (`sudoloco-daemon`, bin `loco`) | 🟡 In Progress | **Responsibility:** Root host authority owning `pam.sock` (`0600`), `agent.sock`/`vault-agent.sock` (`0660`), `revoke.sock` (`0600`), `state.json` (`0600`), 3-lane `iroh` router, WebAuthn verifier, audit chain, `vm-gate`, and Worker uplink.<br>**`Architecture Invariant:`** Sole authority able to approve `sudo`, enforce pinned `NodeID` + `PeerCapabilities`, verify WebAuthn assertions locally, and fail fast when offline.<br>**Test Coverage:** Broad unit/async suite runs in CI (`cargo test -p sudoloco-daemon`, job `rust`). Active bugs tracked in `docs/IMPROVEMENTS.md`: 30s idle disconnect storm on `agent.sock`/`vault-agent.sock`, `read_msg` dropping pipelined QUIC bytes, `apply_rules_update` missing lock/agent broadcast, synchronous `complete_pairing` confirm, and WebAuthn CBOR/origin hardening gaps. |
| **`crates/agent`** (`sudoloco-agent`) | 🟡 In Progress | **Responsibility:** Unprivileged desktop user session daemon monitoring D-Bus (Linux) / Accessibility banners (macOS), capturing JPEG context screenshots, streaming Live Peek, managing Quick Shell PTYs, and bridging optional `--features deadbolt-plugin`.<br>**`Architecture Invariant:`** Strictly unprivileged advisory producer with zero access to `pam.sock`; Deadbolt bridge is compiled out by default, read-only, and passes passphrases strictly over `stdin`.<br>**Test Coverage:** Default Linux tests run in CI (`cargo test -p sudoloco-agent`, job `rust`). Gaps: `--features deadbolt-plugin` tests and macOS-gated tests are skipped in CI; `ContextRequest` lacks visible-window blocklist filtering; Linux `handle_stream_input` skips blocklist check. |
| **`crates/app`** (`sudoloco-app`, Rune WASM PWA) | 🟡 In Progress | **Responsibility:** Single-codebase Rune UI (`wasm32-unknown-unknown` PWA + native `headless_preview`), `iroh` 1.7 WASM client (`net_wasm.rs`), WebAuthn/PRF App Lock/Push JS bridge (`web/bridge.js`, `web/sw.js`).<br>**`Architecture Invariant:`** `#![forbid(unsafe_code)]`; WebAuthn assertions and `iroh` keys stay in browser/authenticator boundaries, never sent through `sudoloco-hub` API routes.<br>**Test Coverage:** Native Rust UI tests (`cargo test -p sudoloco-app`, job `rust`), `scripts/build-web.sh --opt` compile check (job `wasm-pwa-build`), and Node bridge tests (job `bridge-and-script-tests`) run in CI. Gaps: zero `wasm-bindgen-test` for `net_wasm.rs`, zero Playwright E2E in CI, live Step 3 misses `pairing_fingerprint`, PWA Vault UI is a single `deadbolt://item/field` RPC stub, physical iOS checklist incomplete. |
| **`ios/`** (`sudoloco-ios-preview`) | 🔴 Incomplete | **Responsibility:** Native SwiftUI/RuneHostView iOS simulator harness rendering the shared `sudoloco-app` UI with sample data (`ios/README.md`).<br>**`Architecture Invariant:`** Preview-only shell — never enters live credentials or connects to production hosts.<br>**Test Coverage:** Minimal Rust target tests run in CI (`cargo test -p sudoloco-ios-preview`, job `rust`). Zero live `iroh`, WebAuthn, APNs, or Keychain wiring; zero macOS/Xcode CI build check. |
| **`macos/`** (`SudoLoco.app` + `pam_sudoloco.m`) | 🟡 In Progress *(App)*<br>🔴 Incomplete *(PAM)* | **Responsibility:** Native AppKit menu-bar popover (`Popover.swift`, `Permissions.swift`, `Host.swift`, `main.swift`), Lift-Off System Settings guide, bundled `loco` + `sudoloco-agent`, and experimental System PAM module (`pam_sudoloco.m`, `install-system.sh`).<br>**`Architecture Invariant:`** User-mode menu app never modifies PAM; optional system PAM runs in a separate root LaunchDaemon with separate private state.<br>**Test Coverage:** **Zero CI** (all runners are `ubuntu-latest`). Local-only scripts (`--self-test`, `test-mac-host.py`, `test-mac-pam.c`); ad-hoc signed only; `Resources/System/install-system.sh` path bug, unsigned `pam_sudoloco.so`, and untested live System PAM. |
| **`desktop-plugin/`** (`dev.sudoloco.widget`) | 🟡 In Progress | **Responsibility:** Native Quickshell / Omarchy top-bar widget (`BarWidget.qml`, helper script) showing status, toggles, inline pairing confirm, and QR generation.<br>**`Architecture Invariant:`** Delegates state mutations exclusively to the `loco` CLI and fails closed when state permissions deny access.<br>**Test Coverage:** **Zero CI.** Local `scripts/check-widget.sh` exercises a subset of helper commands and is gated on `qrencode` in `scripts/verify.sh`; root `0600` `pending_pair.json` blocks unprivileged desktop confirmation. |
| **`worker/`** (`sudoloco-hub`) | 🟢 Hardened *(Core)*<br>🔴 Incomplete *(Unkernel)* | **Responsibility:** Cloudflare Worker serving static PWA (`ASSETS`), per-account `UserHubDO` (SQLite + WebSocket Hibernation), global `PushRateLimitDO`, blind Web Push, and `/api/sandbox/check` + `/api/environments` scaffolds.<br>**`Architecture Invariant:`** Zero approval/auth/vault/screenshot endpoints (`404`), ciphertext-only storage, and token-derived tenant isolation (caller `?hub=` rejected).<br>**Test Coverage:** `workerd` Vitest suite (`cd worker && npm test`, job `worker`) runs in CI. Gaps: `worker/test/environment-check.mjs`, `npm run typecheck`, and `npx cf build` are omitted from CI; `UNKERNEL_SANDBOX_URL` & `UNKERNEL_ENVIRONMENTS` are unbound in `cloudflare.config.ts`; global `GET /api/audit` omits `gid`. |
| **`worker/mesh/`** (`CoordinatorDO`, `TaskDO`, `NodeRegistryDO`, `browser/`) | 🟢 Hardened *(Core/Gates)*<br>🔴 Incomplete *(Wave 1–7)* | **Responsibility:** Experimental multi-node SHA-256 DAG coordinator, WebAuthn passkey/agent/machine grant gates (`passkeys.mjs`, `agents.mjs`, `machine-grant.mjs`), fixture transfers, node registry/attestation, and manual browser guest (`browser/`).<br>**`Architecture Invariant:`** Separate non-ZK workspace from `sudoloco-hub`; agent/machine grants require verified passkey decisions.<br>**Test Coverage:** `cd worker/mesh && npm test` runs in CI (job `mesh-worker`), omitted from `scripts/verify.sh`. Core DAG and passkey gates run in real `workerd`, but Wave 1–7 routes use synchronous pure-Node DO mocks — which masked the P0 attestation bypass, missing `await` on `attestChallenge`, and enrolled Ed25519 `/claim` lockout. Browser guest `workspace-store.mjs` is unwired. |
| **`worker/mesh/volumes/`** (`TaskHost`, `Machine`, `Volume`, `iroh/`) | 🟡 In Progress | **Responsibility:** Unkernel 64 MiB no-network BusyBox Linux WASM Durable Objects (`TaskHost`, interactive xterm `Machine`), SQLite CAS `Volume`, and loopback two-DO `iroh` `hello`/`ack` probe (`volumes/iroh/`).<br>**`Architecture Invariant:`** Feasibility preview with no guest network adapter and disposable synthetic data only (guest runs as root; RAM resets on eviction / 90s idle).<br>**Test Coverage:** **Local-only, zero CI.** Real-guest scripts (`local-machine.mjs`, `session-test.mjs`, `iroh/local-test.sh`) run manually; `display.mjs`/`desktop-mux.mjs` unwired; `index.mjs` uses raw `===` secret checks and a chunked `Content-Length` check. |
| **`scripts/mesh/`** (Planners & Cloud Adapters) | 🟡 In Progress *(Cloud)*<br>🔴 Incomplete *(Grok)* | **Responsibility:** Python planner adapters (`mesh.py`), transfer CLI (`transfer.py`), one-shot Oracle/Azure SHA-256 preview workers (`oracle_job.py`, `azure_job.py`), and manual copy-paste `grokbot.py`.<br>**`Architecture Invariant:`** Preview scope strictly limited to 1,024-byte UTF-8 SHA-256 tasks; tasks never pass shell commands, paths, or callback URLs.<br>**Test Coverage:** `python3 -m unittest` runs in CI (job `bridge-and-script-tests`) on local mocks/fixtures; no general-purpose workload execution or live cloud CI. |
| **`scripts/mesh/blob/`** (`mesh-blob`, standalone crate) | 🟢 Hardened *(Loopback Preview)* | **Responsibility:** Standalone Rust + Python loopback `iroh-blobs` transfer preview (4 GiB cap, 8 MiB ordered windows, PsychoScript policy, BLAKE3 + Ed25519 receipts, SQLite crash-safe ledger).<br>**`Architecture Invariant:`** Pull-only single-artifact loopback transfers gated by bounded PsychoScript policy and single-use SQLite grants; never pushes or exposes collections.<br>**Test Coverage:** **Local-only, zero CI** (outside root Cargo workspace and omitted from `ci.yml`, `verify.sh`, and `check-anomaly-pins.py`). Run locally via `cargo test --locked && python3 -B -m unittest` inside `scripts/mesh/blob/`; `--track-mac` and `--guest-assets` paths untested. |

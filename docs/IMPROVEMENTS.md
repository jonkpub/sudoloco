# SudoLoco Proof-Sourced Improvement Register

**Audited Commit:** `11cae31` (`2026-12-18`) · **Supersedes:** point-in-time snapshots in [docs/internal/audit/](internal/audit/mesh-verification.md)  
**Companion Docs:** [ARCHITECTURE.md](../ARCHITECTURE.md) (built today) · [SECURITY.md](../SECURITY.md) (invariants) · [docs/TODO.md](TODO.md) (launch checklist)

Every entry in this register is directly verified against source code, deployment configuration, and CI definitions at commit `11cae31` and follows the 5-field proof-sourced schema (**Scope**, **Proof**, **Verification Gap**, **Recommended Fix**, **Impact**).

> **Follow-up to this audit:** The PWA now displays the full pairing
> fingerprint. `scripts/pwa-mac-pair.cjs` checks it against the Mac daemon
> before enrollment. The Vault tab supports browsing and separately approved
> writes. Clipboard clearing depends on browser permissions. The `rust` job
> runs the Deadbolt plugin suite. Physical-device verification and environment
> secret references remain open; see [the device checklist](DEVICE-CHECK.md)
> and [the trust boundary](trust-boundary.md).

| Priority | Category | Open Items |
| :---: | :--- | :---: |
| **P0** | Critical Security, Auth & Install Blockers | **8** |
| **P1** | High Reliability Fixes & CI/Test Parity Gaps | **12** |
| **P2** | Rust/Repo Structural Hygiene & Vision Graduation | **12** |

---

## P0 — Critical Security, Auth & Install Blockers

- **[P0] Pin hardware attestation keys/measurements server-side and consume nonces atomically in `NodeRegistryDO`**
  - **Scope:** `worker/mesh/src/index.mjs` (`NodeRegistryDO.attest`, `nodeAuthenticated`)
  - **Proof (Observed Reality):** `worker/mesh/src/index.mjs:364-377` resolves `trustedHardwareKeyHex` (`data.trustedHardwareKeyHex ?? data.hardwareKeyHex ?? data.hardwarePublicKey ?? config.trustedHardwareKeyHex`) and `approvedMeasurements` (`data.approvedMeasurements ?? data.measurements ?? config.approvedMeasurements`) from the untrusted request body *before* server `MESH_HARDWARE_KEYS` config. `worker/mesh/src/index.mjs:1110-1113` defines `nodeAuthenticated` with `actor !== null || ...`, permitting `reviewer` tokens to call `/v1/nodes/:node/attest`. `worker/mesh/src/index.mjs:340-389` checks `challenge.used`, loads the entire `attest_nonces` table into memory (`SELECT nonce FROM attest_nonces`, lines `354-359`), awaits `verifyHardwareAttestation`, and only afterward writes `INSERT OR IGNORE` / `UPDATE attest_challenges SET used=1`, leaving a TOCTOU replay window across concurrent requests.
  - **Verification Gap:** `worker/mesh/test/attestation.test.mjs` and `worker/mesh/test/router-integration.test.mjs` supply keys/measurements in test requests against synchronous pure-Node DO mocks without testing untrusted body overrides, `reviewer` token rejection, or concurrent nonce replay.
  - **Recommended Fix:** Ignore request-body hardware keys and measurement allowlists completely (fail closed if `nodeHardwareConfig(this.env, nodeId)` is unconfigured); restrict `/v1/nodes/:node/attest*` to the authenticated node or `owner` (never `reviewer`); mark `attest_challenges` consumed via an atomic `UPDATE ... WHERE nonce=? AND node=? AND used=0 AND expires_at>? RETURNING *` inside `transactionSync` before signature verification (or key-indexed `INSERT` into `attest_nonces` with TTL pruning). Add real async `workerd` negative tests for forged body keys, `reviewer` denial, and concurrent replay.
  - **Impact:** Eliminates a complete hardware-attestation forgery bypass, privilege escalation from reviewer tokens, concurrent replay, and unbounded DO memory growth.

- **[P0] Add missing `await` on async DO RPC in `/v1/nodes/:node/attest-challenge`**
  - **Scope:** `worker/mesh/src/index.mjs` (HTTP router)
  - **Proof (Observed Reality):** `worker/mesh/src/index.mjs:1168-1171` executes `const res = nodeAttestChallengeRoute ? registry(env).attestChallenge(node, body) : await registry(env).attest(node, body);`. In Cloudflare `workerd`, Durable Object RPC stubs always return a `Promise`, so omitting `await` makes `res` a pending Promise whose `res.data` is `undefined`, breaking the endpoint in production.
  - **Verification Gap:** 19 of 21 tests in `worker/mesh/test/*.test.mjs` (including `router-integration.test.mjs`) call `NodeRegistryDO.attestChallenge` directly on a synchronous pure-Node mock class rather than over real `workerd` DO RPC.
  - **Recommended Fix:** Add `await` before `registry(env).attestChallenge(node, body)` and add a real `workerd` integration test calling `POST /v1/nodes/:node/attest-challenge` over HTTP.
  - **Impact:** Unblocks hardware-attestation challenge issuance in deployed Cloudflare Workers.

- **[P0] Authenticate Ed25519-enrolled nodes on `/claim`, `/complete`, `/cancel-ack`, and `/transfer/*`**
  - **Scope:** `worker/mesh/src/index.mjs` (`CoordinatorDO`, HTTP node routes)
  - **Proof (Observed Reality):** Workflows schedule tasks onto nodes enrolled via Ed25519 invitations (`NodeRegistryDO`), but `worker/mesh/src/index.mjs:1208-1212` (`/v1/nodes/:node/transfer/*`) and `:1218-1222` (`/v1/nodes/:node/(claim|complete|cancel-ack)`) exclusively require `Object.hasOwn(credentials, node) && same(token, credentials[node])` (static `MESH_NODES` bearer tokens). Inside `CoordinatorDO`, `worker/mesh/src/index.mjs:850`, `:864`, and `:871` also sign and verify task/transfer grants using `nodes(this.env)[node]`.
  - **Verification Gap:** `worker/mesh/test/nodes.test.mjs` tests enrollment, check-in, and workflow selection only; it never drives an Ed25519-enrolled node through `/claim` → `/complete`.
  - **Recommended Fix:** Verify Ed25519 signed request headers (method, path, body digest, timestamp skew, single-use nonce) against the enrolled node's public key in `NodeRegistryDO` (rejecting revoked nodes) on `/claim`, `/complete`, `/cancel-ack`, and `/transfer/*`, and sign/verify grants with an explicit coordinator HMAC key rather than assuming a static `MESH_NODES[node]` entry exists. Add a `workerd` end-to-end test enrolling a fresh Ed25519 node and completing a claimed task.
  - **Impact:** Unblocks all dynamically enrolled Mesh executors from claiming and completing scheduled work.

- **[P0] Enforce visible-window secret-manager blocklist on `ContextRequest` and Linux stream input**
  - **Scope:** `crates/agent/src/ipc.rs`, `crates/agent/src/screenshot.rs`, `crates/agent/src/stream.rs`
  - **Proof (Observed Reality):** `crates/agent/src/ipc.rs:412-427` (`handle_context_request`) queries only `hyprland::query_activewindow()` and passes `win.as_ref()` to `screenshot::decide_capture` (`crates/agent/src/screenshot.rs:101-118`). When `FullDisplay` is active or a secret manager (e.g., Deadbolt, 1Password, KeePassXC, Bitwarden) is visible on screen without focus, `decide_capture` does not inspect visible windows and captures it. Separately, `crates/agent/src/stream.rs:1496-1525` (`handle_stream_input`) delegates macOS input to `crate::macos::input(sanitized, &rules)`, but on Linux skips any active/visible-window blocklist check before running `translate_input` → `execute_plan`.
  - **Verification Gap:** `crates/agent/src/screenshot.rs` tests `decide_capture` only against a single `Option<&WindowContext>`, and `crates/agent/src/stream.rs` has no Linux input test asserting refusal when a blocked window is focused or visible.
  - **Recommended Fix:** Reuse the `WindowSnapshot` (`active` + `visible`) visibility query from `stream.rs` inside `handle_context_request` and `decide_capture` (blocking full-display captures if *any* visible window matches the blocklist, and blocking active-window captures if a blocked visible window overlaps it). Enforce the same blocklist check inside `handle_stream_input` on Linux before calling `execute_plan`, and add unit tests for both paths.
  - **Impact:** Enforces [SECURITY.md](../SECURITY.md) Invariant #5 so secret managers cannot be screenshotted during approval prompts or targeted by remote keystrokes/paste on Linux.

- **[P0] Compute and display `pairing_fingerprint` during live iPhone Step 3 enrollment**
  - **Scope:** `crates/app/src/net_wasm.rs`, `crates/app/src/state.rs`, `crates/app/src/ui.rs`
  - **Proof (Observed Reality):** `crates/app/src/net_wasm.rs:1361-1418` (`enroll`) creates the passkey, binds the browser `iroh` endpoint (`reg.seed`), and sends `IrohMessage::PairComplete` (`lines 1391-1397`) without computing `sudoloco_protocol::pairing_fingerprint(&peer_node_id, &reg.credential_id, &public_key_xy)` or publishing it into `App` state for Step 3 UI rendering while awaiting host confirmation.
  - **Verification Gap:** `crates/app/src/net_wasm.rs` is compiled under `wasm32` in CI (`scripts/build-web.sh --opt`) with zero `wasm-bindgen-test` coverage, and native Rune tests only inject mock fingerprint strings into UI state.
  - **Recommended Fix:** Derive the canonical 64-byte P-256 `x||y` point from `reg.public_key_b64`, compute `sudoloco_protocol::pairing_fingerprint` immediately after `endpoint.bind()`, push it into `App` state before sending `PairComplete`, and render it prominently on the Step 3 waiting card with a shared protocol vector test.
  - **Impact:** Closes [SECURITY.md](../SECURITY.md) Invariant #8 so users can verify the exact pairing fingerprint between their phone and host before confirming first trust.

- **[P0] Harden host WebAuthn CBOR depth, strict `localhost` origin parsing, `crossOrigin`, and COSE `alg`**
  - **Scope:** `crates/daemon/src/webauthn.rs`
  - **Proof (Observed Reality):** `crates/daemon/src/webauthn.rs:222-277` (`cbor_read`) recursively parses nested CBOR maps with no recursion-depth or entry-count cap, allowing stack-overflow DoS on crafted enrollment keys. Line `185` checks `client.origin.starts_with("http://localhost")`, which matches spoofed domains such as `http://localhost.evil.com`. `parse_client_data` (`lines 69-91`) ignores the WebAuthn `crossOrigin` boolean (allowing `crossOrigin: true` assertions), and `parse_cose_p256` (`lines 281-326`) checks `kty == 2` and `crv == 1` but never validates COSE `alg` (key `3`) `== -7` (ES256).
  - **Verification Gap:** Existing 17 tests in `crates/daemon/src/webauthn.rs` do not test deeply nested CBOR, `http://localhost.evil.com`, `crossOrigin: true`, or non-ES256 COSE `alg` values.
  - **Recommended Fix:** Add a depth parameter (`MAX_CBOR_DEPTH = 4`) and map-entry cap (`MAX_CBOR_ENTRIES = 16`) to `cbor_read`; validate fallback `localhost` origins by parsing scheme + exact host (`localhost` or `127.0.0.1`) + optional port; reject `crossOrigin == Some(true)` in `parse_client_data`; verify COSE key `3` equals `NegInt(6)` (`-7`, ES256); and add negative unit tests for all four cases.
  - **Impact:** Hardens local biometric passkey verification against malformed enrollment DoS and origin/algorithm confusion attacks.

- **[P0] Fix macOS `RemoteSudoCard` bundled installer path, `pam_sudoloco.so` signing, `pam.sock` race, `system-host` env, and `pending_pair.json` path**
  - **Scope:** `macos/bundle.sh`, `scripts/package-mac.sh`, `macos/main.swift`, `macos/install-system.sh`, `macos/system-host`, `macos/Host.swift`
  - **Proof (Observed Reality):** Five compounding defects break macOS System PAM installation and GUI pairing confirmation:
    1. `macos/main.swift:766-776` prefers `Bundle.main.resourceURL/System/install-system.sh` (`SudoLoco.app/Contents/Resources/System/install-system.sh`), where `macos/install-system.sh:6,20` runs `cd "$(dirname "$0")"` then `app=../SudoLoco.app` — resolving to the nonexistent `SudoLoco.app/Contents/Resources/SudoLoco.app`.
    2. `macos/bundle.sh:11` copies `pam_sudoloco.so` into `Resources/System/`, but `scripts/package-mac.sh:21-22` signs only `"$bundle/System/pam_sudoloco.so"` and `"$app"`, leaving `Resources/System/pam_sudoloco.so` unsigned so `install-system.sh:22` (`codesign --verify pam_sudoloco.so`) fails.
    3. `macos/main.swift:790` chains `install ... && enable-pam`, while `install-system.sh:35,39` bootstraps `launchd` and immediately asserts `[[ -S $base/pam.sock ]]` without waiting for socket creation.
    4. `macos/system-host:10-11` omits `SUDOLOCO_GUI_CONFIRM=1`, `SUDOLOCO_GUI_DIR`, and `SUDOLOCO_HOST_TOKEN`.
    5. `macos/system-host:10` sets `SUDOLOCO_DATA_DIR="/private/var/db/sudoloco/private"` (`0700 root:wheel`), whereas `macos/main.swift:934` polls `root + "/pending_pair.json"` (`/private/var/db/sudoloco/pending_pair.json`, per `macos/Host.swift:8,35`).
  - **Verification Gap:** Zero macOS CI jobs exist in `.github/workflows/ci.yml`, and macOS System PAM has never been verified end-to-end.
  - **Recommended Fix:** Resolve `app` in `macos/install-system.sh` for both sibling (`../SudoLoco.app`) and bundled (`../../..` when inside `Contents/Resources/System`) layouts; sign `"$app/Contents/Resources/System/pam_sudoloco.so"` in `scripts/package-mac.sh` before signing `$app`; wait with a bounded retry loop for `$base/pam.sock` after `launchctl bootstrap`; configure a dedicated owner-readable GUI confirm directory (`SUDOLOCO_GUI_CONFIRM=1`, `SUDOLOCO_GUI_DIR`) and root-readable token path in `system-host`; align `main.swift:934` to that directory; and add macOS CI tests covering layout resolution, `codesign --verify`, and `system-host` env.
  - **Impact:** Makes macOS Remote `sudo` installation and system-mode inline pairing confirmation actually functional end-to-end.

- **[P0] Fix Linux root systemd `pending_pair.json` `0600` permissions and GUI confirmation environment**
  - **Scope:** `scripts/install.sh`, `crates/daemon/src/pairing.rs`
  - **Proof (Observed Reality):** `scripts/install.sh:121-135` generates `sudoloco.service` running as `User=root`, `Group=${target_group}`, `StateDirectoryMode=0700`, and omits both `SUDOLOCO_GUI_CONFIRM=1` and `SUDOLOCO_GUI_DIR`. Even if `SUDOLOCO_GUI_CONFIRM=1` is added manually, `crates/daemon/src/pairing.rs:141` creates `pending_pair.json` with `.mode(0o600)` owned by `root:root`, so the unprivileged desktop widget (`dev.sudoloco.widget`) cannot read `pending_pair.json` or write `pending_pair_decision.json`.
  - **Verification Gap:** `scripts/install.sh --dry-run` is absent from CI, `scripts/check-widget.sh` does not test root-daemon vs unprivileged-user file ownership, and live Linux systemd + Omarchy widget pairing has not been executed yet.
  - **Recommended Fix:** Create a dedicated runtime/GUI handshake subdirectory owned by `root:${target_group}` (mode `0770`, sticky or per-UID `0700` owned by `SUDOLOCO_AGENT_UID`) in `scripts/install.sh` and set `SUDOLOCO_GUI_CONFIRM=1` + `SUDOLOCO_GUI_DIR`; in `crates/daemon/src/pairing.rs:120-164`, honor `SUDOLOCO_AGENT_UID` (or `0640` group-readable / `fchown` to `SUDOLOCO_AGENT_UID` + verify `pending_pair_decision.json` owner UID before accepting!) with `O_NOFOLLOW` and `is_file()` checks. Add unit tests verifying UID ownership enforcement and roundtrip confirm/deny.
  - **Impact:** Unblocks headless Linux inline pairing confirmation from the Omarchy widget without weakening root-to-user privilege separation.

---

## P1 — High Reliability Fixes & CI/Test Parity Gaps

- **[P1] Eliminate 30-second idle disconnect storm on `agent.sock` and `vault-agent.sock`**
  - **Scope:** `crates/daemon/src/agent.rs` (`FRAME_HEADER_TIMEOUT`, `read_frame_with_budget`, `handle_agent_conn`, `handle_vault_conn`)
  - **Proof (Observed Reality):** `crates/daemon/src/agent.rs:45` sets `FRAME_HEADER_TIMEOUT = Duration::from_secs(30)`. `read_frame_with_budget` (`lines 123-129`) wraps reading the *first* byte of the next frame header in `timeout(FRAME_HEADER_TIMEOUT, reader.read_exact(&mut header))`, called in the main loops of `handle_agent_conn` (`line 543`) and `handle_vault_conn` (`line 637`). Because `sudoloco-agent` sends no periodic keepalive when idle, the daemon tears down both long-lived Unix sockets every 30 seconds — and `line 610-614` closes active phone Quick Shell QUIC streams (`b"terminal agent lost"`) on every disconnect.
  - **Verification Gap:** Unit tests in `crates/daemon/src/agent.rs` finish in milliseconds and never hold an idle agent connection open past 30 seconds.
  - **Recommended Fix:** Read byte 0 of the 4-byte header *without* an idle timeout (or use a dedicated idle heartbeat), and apply `FRAME_HEADER_TIMEOUT` only to bytes `1..4` once a frame has started arriving (keep `FRAME_BODY_TIMEOUT` on the payload). Add a tokio paused-clock regression test proving idle `agent.sock` and `vault-agent.sock` connections survive >60s while partial headers still time out cleanly.
  - **Impact:** Stops periodic Quick Shell drops, Live Peek stalls, and reconnect churn every 30 seconds.

- **[P1] Buffer pipelined bytes across reads in QUIC `read_msg`**
  - **Scope:** `crates/daemon/src/iroh_node.rs` (`read_msg`)
  - **Proof (Observed Reality):** `crates/daemon/src/iroh_node.rs:263-294` allocates a fresh local `let mut line = Vec::new()` on every call, reads up to 8,192 bytes into `chunk`, returns the first `\n`-terminated `IrohMessage`, and drops `line` — permanently discarding any second pipelined JSON frame that arrived in the same QUIC chunk.
  - **Verification Gap:** Existing daemon tests send one request per stream or wait for a reply between messages, never pipelining two newline-delimited frames in a single write.
  - **Recommended Fix:** Wrap `RecvStream` in a persistent per-stream buffered reader (e.g., `LineReader { recv, buf }` or `tokio::io::BufReader` with a bounded `MAX_LINE_BYTES` line reader) so trailing bytes survive across `read_msg` calls. Add a unit test writing two concatenated `\n`-delimited `IrohMessage`s in one `write_all` and reading both intact.
  - **Impact:** Prevents silent message loss and stream corruption whenever clients pipeline Live Peek, Quick Shell, or approval frames.

- **[P1] Acquire `state_lock` and broadcast `RulesUpdated` in `apply_rules_update`**
  - **Scope:** `crates/daemon/src/worker.rs` (`apply_rules_update`)
  - **Proof (Observed Reality):** `crates/daemon/src/worker.rs:455-477` acquires only the in-process mutex `ctx.state.lock().unwrap()`, saves `state.json` without acquiring the cross-process file lock `crate::state_lock(&ctx.state_path)` (used in `crates/daemon/src/lib.rs:255,268`, `admin.rs:79`, and `iroh_node.rs:1293,1334`), and never calls `ctx.agent.broadcast(&AgentIpcMessage::RulesUpdated(rules))` (unlike `lib.rs:262,289`).
  - **Verification Gap:** Tests in `crates/daemon/src/worker.rs` assert `state.rules` mutated in memory, without checking file-lock serialization or connected-agent notification broadcasts.
  - **Recommended Fix:** Acquire `let _guard = crate::state_lock(&ctx.state_path)` before mutating/persisting `state.json`, then call `ctx.agent.broadcast(&AgentIpcMessage::RulesUpdated(rules))` after releasing locks. Add a regression test verifying a connected agent receives `RulesUpdated` when a worker rule refresh applies.
  - **Impact:** Prevents `state.json` clobber races against CLI invocations (`loco toggle`/`revoke`) and ensures `sudoloco-agent` immediately applies phone-synced notification/blocklist updates.

- **[P1] Preserve agent PsychoScript `routeNotification` promotions in daemon `forward_notification`**
  - **Scope:** `crates/daemon/src/agent.rs` (`forward_notification`, `notification_gate`), `crates/agent/src/notify.rs` (`build_notification`)
  - **Proof (Observed Reality):** `crates/agent/src/notify.rs:161-203` evaluates `rules.policy_script` (`routeNotification(ctx)`) so a script can promote a statically normal or muted app to `NotificationPriority::Priority` (including during quiet hours). However, `crates/daemon/src/agent.rs:667-674` re-runs the static-only `notification_gate(&rules, &notification.app_name, now_hour)` — dropping quiet-hours/muted notifications and overwriting `notification.priority = priority` (`line 674`), erasing the PsychoScript decision.
  - **Verification Gap:** `crates/agent/src/notify.rs` tests PsychoScript promotion in isolation and `crates/daemon/src/agent.rs` tests `notification_gate` in isolation; no integration test passes a PsychoScript-promoted `NotificationEvent` through `forward_notification`.
  - **Recommended Fix:** Evaluate `sudoloco_policy::evaluate_notification_policy` in the daemon when `rules.policy_script` is configured (matching the agent's `resolve_effective_rule` precedence while keeping `forward_enabled == false` as a hard stop), and add a daemon regression test proving a `routeNotification` `"priority"` return survives quiet hours and arrives with `NotificationPriority::Priority`.
  - **Impact:** Restores documented PsychoScript notification routing behavior instead of silently dropping or demoting scripted priority alerts.

- **[P1] Move blocking pairing confirmation off Tokio worker threads in `complete_pairing`**
  - **Scope:** `crates/daemon/src/iroh_node.rs` (`handle_message`), `crates/daemon/src/pairing.rs`
  - **Proof (Observed Reality):** `crates/daemon/src/iroh_node.rs:654-672` invokes `complete_pairing(..., |candidate| crate::pairing::confirm_pairing_on_tty(candidate))` directly inside an `async fn` on the Tokio runtime. `confirm_pairing_on_tty` performs blocking `/dev/tty` `read_line`, a 55-second `std::thread::sleep(120ms)` polling loop (`pairing.rs:147-159`), or blocking `/usr/bin/osascript` execution (`pairing.rs:173-175`), starving Tokio worker threads for up to 55 seconds per pairing attempt.
  - **Verification Gap:** Unit tests pass an instant closure (`|_| true`) to `complete_pairing`, never exercising real blocking confirmation under concurrent async traffic.
  - **Recommended Fix:** Run the confirmation callback inside `tokio::task::spawn_blocking` (or implement async `tokio::time::sleep` / `tokio::process::Command` for GUI file polling and `osascript`), bounded by a concurrency guard (at most one active confirmation at a time). Add a test proving concurrent `HostStatus` / PAM requests continue smoothly while a pairing confirmation is pending.
  - **Impact:** Prevents pairing attempts (or malicious pairing floods with a leaked QR token) from stalling live `sudo` approvals and WebSocket sync.

- **[P1] Include `gid` cursor in global `GET /api/audit` responses**
  - **Scope:** `worker/src/hub_do.ts` (`toAuditRow`, `getAudit`)
  - **Proof (Observed Reality):** `worker/src/hub_do.ts:395-410` queries global audit history paginated by `WHERE gid < ? ORDER BY gid DESC`, yet `toAuditRow` (`lines 355-365`) strips `gid` from the returned `AuditRow` JSON object, leaving clients with no `gid` value to pass to `?before=` on subsequent pages.
  - **Verification Gap:** `worker/test/hub.test.ts` tests per-host `?beforeSeq=` pagination and first-page global queries, without testing multi-page global `?before=` cursor traversal using the previous page's response.
  - **Recommended Fix:** Include `gid: row.gid` on `AuditRow` (and update `wire.ts` types) or return a `next_cursor` field derived from the last returned row's `gid`; add a multi-page global `/api/audit?before=` regression test in `worker/test/hub.test.ts`.
  - **Impact:** Fixes broken multi-host audit log pagination in the PWA.

- **[P1] Replace raw string secret comparisons and fix chunked body-cap bypass in `worker/mesh/volumes/`**
  - **Scope:** `worker/mesh/volumes/index.mjs`, `worker/mesh/volumes/pairing.mjs`
  - **Proof (Observed Reality):** Three hardening defects exist in the Unkernel volumes worker:
    1. `worker/mesh/volumes/index.mjs:184` (`req.headers.get("Authorization") !== "Bearer " + env.VOLUME_TEST_KEY`), `worker/mesh/volumes/pairing.mjs:67` (`=== "Bearer " + env.VOLUME_TEST_KEY`), and `pairing.mjs:462` (`grant === this.env.MACHINE_LINK`) compare shared secrets with non-constant-time `===`/`!==`.
    2. `worker/mesh/volumes/index.mjs:189` checks `!(Number(req.headers.get("content-length")) <= 1024)`. When a chunked request omits `Content-Length`, `Number(null)` evaluates to `0 <= 1024` (`true`), bypassing the 1 KiB body cap before `await req.json()`. (`pairing.mjs:100-103` similarly relies on `Content-Length` rather than bounding streamed bytes.)
    3. `worker/mesh/volumes/pairing.mjs:85` hardcodes a personal `*.workers.dev` preview origin instead of reading an environment binding.
  - **Verification Gap:** `worker/mesh/volumes/` has zero CI jobs and no negative tests sending chunked >1 KiB payloads or verifying constant-time secret comparison.
  - **Recommended Fix:** Reuse a length-masked constant-time compare helper for `VOLUME_TEST_KEY` and `MACHINE_LINK`; read request bodies through a byte-capped stream reader (`<= 1024` / `<= 2048` bytes) regardless of `Content-Length`; move allowed preview origin(s) to an env var; and add negative `workerd` tests for oversized chunked uploads.
  - **Impact:** Prevents timing leaks on privileged Worker tokens, memory-exhaustion DoS via chunked bodies, and hardcoded preview origin drift.

- **[P1] Clear all 11 active Rust clippy warnings and gate clippy in CI**
  - **Scope:** `crates/daemon/src/agent.rs`, `crates/daemon/src/iroh_node.rs`, `crates/agent/src/hyprland.rs`, `crates/agent/src/stream.rs`, `crates/agent/src/pty.rs`, `.github/workflows/ci.yml`, `scripts/verify.sh`
  - **Proof (Observed Reality):** `scripts/verify.sh:21` runs `cargo clippy --workspace --all-targets -- -D warnings`, which fails on 11 active warnings verified directly in source at `11cae31`:
    - `sudoloco-daemon` (2): `collapsible_if` at `crates/daemon/src/agent.rs:424-432`; `too_many_arguments` (8/7) on `complete_pairing` at `crates/daemon/src/iroh_node.rs:1278`.
    - `sudoloco-agent` (9): `collapsible_if` at `crates/agent/src/hyprland.rs:186-195` (2) and `crates/agent/src/stream.rs:293-302` (2); `unnecessary_mut_passed` on `&mut size(cols, rows)` at `crates/agent/src/pty.rs:30`; dead code on `gate_frame` (`stream.rs:311`), `pump_native_with_provider` (`stream.rs:686`), `pump_voxl_with_provider` (`stream.rs:1108`), and `StreamManager::start_with_provider` (`stream.rs:1200`).
    - `.github/workflows/ci.yml:10-20` runs `cargo test --workspace --locked` with zero `clippy` step.
  - **Verification Gap:** CI omits `cargo clippy`, allowing `scripts/verify.sh` to break silently across PRs.
  - **Recommended Fix:** Collapse the nested `if` blocks, bundle `complete_pairing` arguments into a struct, drop redundant `&mut` in `pty.rs:30`, gate test-only helpers in `stream.rs` under `#[cfg(test)]` (or remove unused shims), and add `cargo clippy --workspace --all-targets -- -D warnings` to the `rust` CI job.
  - **Impact:** Restores green `./scripts/verify.sh` runs and keeps clippy regressions from entering `master`.

- **[P1] Close CI vs `scripts/verify.sh` parity gaps across platforms, feature flags, Workers, and handbook schema**
  - **Scope:** `.github/workflows/ci.yml`, `scripts/verify.sh`, `scripts/mesh/blob/`, `worker/test/environment-check.mjs`, `scripts/publish-handbook.py`
  - **Proof (Observed Reality):** Comparing `.github/workflows/ci.yml:9-93` against `scripts/verify.sh:14-58` and repository test suites shows major blind spots:
    - Omitted from CI: `macos-latest` runner (entire `macos/` app + `test-mac-host.py` + `test-mac-pam.c`), `cargo test -p sudoloco-agent --features deadbolt-plugin` (15 tests), `cargo test -p sudoloco-app --features design-lab`, `worker/` `npm run typecheck` + `npx cf build`, `scripts/check-widget.sh` (also gated on unused `qrencode` in `verify.sh:38`), installer `--dry-run` checks, and `scripts/publish-handbook.py --check`.
    - Omitted from *both* CI and `verify.sh`: `scripts/mesh/blob/` standalone suite (4 Rust + 18 Python tests; `scripts/mesh/blob/Cargo.toml:1-21` is not a root workspace member and `scripts/mesh/blob/` has no `__init__.py` so `python3 -m unittest` skips it), `worker/test/environment-check.mjs` (7 tests), `worker/mesh/volumes/` real-guest tests, `wasm-bindgen-test`, and Playwright PWA E2E (`pwa-smoke.cjs`, `app-lock-browser.cjs`).
    - Omitted from `verify.sh`: `scripts/check-anomaly-pins.py` and `worker/mesh` `npm test` (166 tests).
  - **Verification Gap:** Green GitHub Actions checks fail to validate macOS builds, Deadbolt bridge code, native `iroh-blobs` transfers, Hub environment routes, Worker bundling, or handbook schema integrity.
  - **Recommended Fix:** Unify CI and `scripts/verify.sh` around a shared matrix: add `deadbolt-plugin`, `scripts/mesh/blob` (Rust + Python), `worker/test/environment-check.mjs`, `worker` `typecheck` + `cf build`, `scripts/publish-handbook.py --check`, `check-widget.sh` (dropping the `qrencode` requirement), installer `--dry-run` checks, and a `macos-latest` CI job (plus workflow-dispatch/nightly jobs for `REAL_GUEST=1` Unkernel and Playwright E2E).
  - **Impact:** Eliminates silent regressions across macOS, Deadbolt, native blobs, Workers, and handbook publishing.

- **[P1] Replace pure-Node synchronous DO mocks with real async `workerd` integration tests for Wave 1–7 Mesh routes (and wire orphaned modules/UI bindings)**
  - **Scope:** `worker/mesh/test/*.test.mjs`, `worker/mesh/src/index.mjs`, `crates/app/src/bridge.rs`, `crates/app/web/bridge.js`
  - **Proof (Observed Reality):** Only 2 of 21 files in `worker/mesh/test/` (`worker.test.mjs`, `machine-grant.test.mjs`) run inside real `workerd`; the other 19 test Wave 1–7 modules and routes against synchronous pure-Node mocks, which directly masked the missing `await` at `worker/mesh/src/index.mjs:1169`. Furthermore, `worker/mesh/src/index.mjs:1-45` still has zero production imports for `checkpoints.mjs`, `speculative.mjs`, `streams.mjs`, `relay.mjs`, `volumes/display.mjs`, `volumes/desktop-mux.mjs`, and `browser/workspace-store.mjs` (and `budgets`/`governance` are not enforced during `/claim`/`/complete`), while `crates/app/web/bridge.js:1432-1439` exports `reviewHistory`, `reviewProgress`, `reviewBudget`, and `reviewTopology` (plus aliases) that Rust `crates/app/src/bridge.rs` never binds or calls.
  - **Verification Gap:** Passing 166/166 `worker/mesh` tests create false confidence that Wave 1–7 routes function under real Cloudflare DO async RPC and are reachable from the Rune PWA.
  - **Recommended Fix:** Add a real async `workerd` HTTP test suite exercising every `/v1/*` route (enrollment, check-in, attestation challenge/verify, budgets, policy bundles, topology, history, progress, cancellations, and enrolled-node `/claim`→`/complete`), explicitly mark unwired Wave modules as library-only until routed, and either bind `reviewHistory`/`reviewProgress`/`reviewBudget`/`reviewTopology` in `crates/app/src/bridge.rs` or remove the dead JS bridge exports.
  - **Impact:** Prevents async/runtime mismatches from shipping to Cloudflare Workers and closes dead-code drift between JS and Rust WASM.

- **[P1] Repair or retire 4 scripts broken after `site/` extraction**
  - **Scope:** `scripts/mesh-review-test.mjs`, `scripts/mesh/install-pair.py`, `scripts/mesh/checkphone.cjs`, `scripts/mesh/blob/guest.mjs`
  - **Proof (Observed Reality):** All four scripts resolve dependencies from the removed `site/` directory: `scripts/mesh-review-test.mjs:7` (`new URL("../site/package.json", ...)`), `scripts/mesh/install-pair.py:8-9` (`site/node_modules/.bin/esbuild`), `scripts/mesh/checkphone.cjs:12` (`../../site/package.json`), and `scripts/mesh/blob/guest.mjs:8` (`../../../site/package.json`).
  - **Verification Gap:** None of the four scripts are invoked in CI or `scripts/verify.sh`, so extraction left them failing immediately on `MODULE_NOT_FOUND` / `FileNotFoundError`.
  - **Recommended Fix:** Re-point active test helpers (`mesh-review-test.mjs`, `blob/guest.mjs`, `checkphone.cjs`) to local `worker/` or `worker/mesh/` `node_modules` (or a dedicated dev dependency) and delete or move obsolete `site/`-only glue (`install-pair.py`), then smoke-test each surviving script in CI.
  - **Impact:** Removes broken operator/QA scripts and eliminates dead `site/` references across the repo.

- **[P1] Disable `armedSwitch` in macOS user mode and isolate `UserDefaults` during `SUDOLOCO_PROFILE` test runs**
  - **Scope:** `macos/Popover.swift`, `macos/Host.swift`
  - **Proof (Observed Reality):** `macos/Popover.swift:1485` sets `armedSwitch.isEnabled = state.running` even when `!systemMode` (contradicting `macos/main.swift:1139-1143` and CLI guard `macos/main.swift:1342`), letting user-mode users toggle an armed switch that cannot authorize `sudo`. Separately, `macos/Host.swift:10-12` unconditionally calls `UserDefaults.standard.set(envDir, forKey: "lastProfileDir")` whenever `SUDOLOCO_PROFILE` is set, overwriting a developer's real profile pointer during `--self-test`, `scripts/test-mac-host.py`, or temp-directory test runs.
  - **Verification Gap:** `scripts/test-mac-host.py:56` runs legacy `--test-menu` (`NSMenu`) only and never tests `NSPopover` state or `UserDefaults` isolation.
  - **Recommended Fix:** Gate `armedSwitch.isEnabled` on `state.running && systemMode` (or active system PAM availability), skip persisting `lastProfileDir` when test flags are active or `SUDOLOCO_PROFILE` resolves under `/tmp` / `NSTemporaryDirectory()`, and assert both in `SudoLoco --self-test` and `scripts/test-mac-host.py`.
  - **Impact:** Prevents misleading Armed UI state in user mode and stops local test runs from clobbering a user's live macOS profile.

---

## P2 — Mitchell Hashimoto + Anomaly Structural Hygiene & Vision Graduation

- **[P2] Standardize `[workspace.lints]`, `clippy.toml`, `deny.toml`, and `cargo machete` across the Rust workspace**
  - **Scope:** `Cargo.toml`, `crates/*/Cargo.toml`, `ios/Cargo.toml`, new `clippy.toml` & `deny.toml`, `.github/workflows/ci.yml`
  - **Proof (Observed Reality):** Root `Cargo.toml:1-58` defines no `[workspace.lints]` section; `clippy.toml` and `deny.toml` are both absent from the repository root. Only `crates/protocol`, `crates/policy`, and `crates/app` declare `#![forbid(unsafe_code)]`, while `crates/daemon` (zero `unsafe` today), `crates/agent` (POSIX PTY/killpg FFI), `crates/pam-helper` (3 undocumented test-only `unsafe` env blocks in `src/main.rs:436,449,483`), and `ios` (`#[unsafe(no_mangle)]` at `src/lib.rs:23`) lack workspace-enforced lints (`await_holding_lock`, `dbg_macro`, `let_underscore_must_use`, `undocumented_unsafe_blocks`, `disallowed_methods`).
  - **Verification Gap:** No supply-chain audit (`cargo deny`), unused-dependency check (`cargo machete`), or ambient env/clock lint runs in CI.
  - **Recommended Fix:** Add `[workspace.lints.rust]` (`unsafe_code = "forbid"` or `"deny"`, `unsafe_op_in_unsafe_fn = "deny"`, `unused_must_use = "deny"`) and `[workspace.lints.clippy]` (`await_holding_lock = "deny"`, `dbg_macro = "deny"`, `disallowed_methods = "deny"`, `let_underscore_must_use = "deny"`, `undocumented_unsafe_blocks = "deny"`, `todo = "warn"`), opt every member in via `[lints] workspace = true` (quarantining justified POSIX/FFI `unsafe` behind explicit `// SAFETY:` invariants or a leaf `crates/os` crate), add `clippy.toml` (allowing `unwrap`/`expect` in tests and discouraging ambient `SystemTime::now`/`env::var` inside pure cores), and wire `cargo deny check` + `cargo machete` into CI.
  - **Impact:** Mechanically enforces Anomaly safety, determinism, and supply-chain invariants on every PR.

- **[P2] Add fast `line-tables-only` dev debuginfo and hardened release `overflow-checks` in root `Cargo.toml`**
  - **Scope:** `Cargo.toml`, `scripts/verify.sh`
  - **Proof (Observed Reality):** `Cargo.toml:57-58` sets only `[profile.release] opt-level = "s"` — omitting `[profile.dev] debug = "line-tables-only"` (forcing `scripts/verify.sh:12` to work around debuginfo bloat via `export CARGO_PROFILE_DEV_DEBUG=0`), `[profile.release] overflow-checks = true`, `lto = "thin"`, `strip = true`, and a `[profile.perf]` profile (`strip = "none"`, `incremental = false`).
  - **Verification Gap:** Release builds silently wrap integer arithmetic on security/framing code paths, and local dev builds pay full DWARF disk/RAM cost unless run via `verify.sh`.
  - **Recommended Fix:** Configure `[profile.dev] debug = "line-tables-only"`, `[profile.release] overflow-checks = true`, `lto = "thin"`, `strip = true` (keeping `opt-level = "s"` for WASM size if needed via package override), and `[profile.perf]` in `Cargo.toml`.
  - **Impact:** Cuts local debuginfo overhead by ~90% while keeping backtraces usable and preventing silent integer wraparound in release binaries.

- **[P2] Enforce 800/1,500 non-test file-size ratchet and folder-shape guardrails**
  - **Scope:** New `scripts/guardrails.sh`, `scripts/file-size.sh`, `scripts/file-size-exceptions.txt`, `scripts/folder-shape.sh`; oversized `.rs` files in `crates/`
  - **Proof (Observed Reality):** No structural guardrail scripts exist (`scripts/guardrails.sh`, `scripts/file-size.sh`, `scripts/folder-shape.sh` are all missing). Measuring production non-test lines (excluding trailing `#[cfg(test)] mod tests`) at `11cae31` reveals **7 Rust files above the 800-line warning threshold**, including **3 above the 1,500-line hard cap**:
    - `crates/app/src/ui.rs`: **3,619** prod lines (4,646 total)
    - `crates/app/src/state.rs`: **2,974** prod lines (3,718 total)
    - `crates/agent/src/stream.rs`: **1,580** prod lines (2,598 total)
    - `crates/app/src/net_wasm.rs`: **1,465** prod lines (1,465 total)
    - `crates/daemon/src/iroh_node.rs`: **1,370** prod lines (1,873 total)
    - `crates/protocol/src/lib.rs`: **948** prod lines (1,192 total)
    - `crates/app/src/tasks.rs`: **876** prod lines (1,147 total)
  - **Verification Gap:** Without a zero-compile ratchet in CI, large monoliths (`ui.rs`, `state.rs`, `stream.rs`) continue growing on every feature change.
  - **Recommended Fix:** Add zero-compile `scripts/file-size.sh` (warn >800, fail >1,500 non-test lines) with a monotonically ratcheting `scripts/file-size-exceptions.txt` seeded at current ceilings, plus `scripts/folder-shape.sh` and `scripts/guardrails.sh` in CI; split `ui.rs`, `state.rs`, `stream.rs`, `net_wasm.rs`, and `iroh_node.rs` by domain submodule whenever touched.
  - **Impact:** Keeps core modules small, reviewable, and fast for both humans and coding agents to navigate.

- **[P2] Adopt single integration-test binary per crate, cap inline test modules, and bring `scripts/mesh/blob` under workspace pin governance**
  - **Scope:** `crates/*/Cargo.toml`, `crates/{daemon,app,agent}/src/`, `scripts/mesh/blob/Cargo.toml`, `scripts/check-anomaly-pins.py`
  - **Proof (Observed Reality):** Zero `tests/` integration harnesses exist across all 7 workspace crates; instead, massive inline `#[cfg(test)] mod tests` blocks exceed the 1,000-line Anomaly cap in `crates/daemon/src/decision.rs` (1,050 test lines), `crates/app/src/ui.rs` (1,027 test lines), and `crates/agent/src/stream.rs` (1,018 test lines). Separately, `scripts/mesh/blob/Cargo.toml:6` declares an isolated nested `[workspace]` whose `psychoscript` git pin (`line 13`) is never checked by `scripts/check-anomaly-pins.py:21-22` (which inspects root `Cargo.toml`/`Cargo.lock` only).
  - **Verification Gap:** Multi-module integration tests are coupled inside production source files, and nested Cargo workspaces can drift silently on Anomaly pins.
  - **Recommended Fix:** Extract large inline test suites into sibling `*_tests.rs` files (<1,000 lines) and establish at most one integration-test binary per crate (`tests/<crate>/main.rs` with `autotests = false`) for cross-module daemon/agent/protocol suites. Extend `scripts/check-anomaly-pins.py` to scan `scripts/mesh/blob/Cargo.{toml,lock}` (and `worker/mesh/volumes/package*.json` for `psychoscript` version drift), or hoist `mesh-blob` to a flat top-level crate.
  - **Impact:** Cuts incremental test link times, keeps production files readable, and eliminates Matryoshka pin drift.

- **[P2] Add `typos.toml` and an automated public-repo privacy gate to CI (and purge hardcoded preview `.workers.dev` hostnames)**
  - **Scope:** New `typos.toml`, `scripts/guardrails/private-strings.mjs`, `.github/workflows/ci.yml`, `macos/Popover.swift`, `macos/main.swift`, `worker/mesh/volumes/pairing.mjs`
  - **Proof (Observed Reality):** Neither `typos.toml` nor any private-string scanner exists in the repository or `.github/workflows/ci.yml`. Hardcoded personal `*.workers.dev` preview URLs remain committed in `macos/Popover.swift:691`, `macos/main.swift:782,1318`, and `worker/mesh/volumes/pairing.mjs:85`.
  - **Verification Gap:** Nothing blocks personal paths (`/Users/...`), tailnet hosts (`*.ts.net` outside `*.example.ts.net`), session IDs, or personal preview deployment hosts in PRs.
  - **Recommended Fix:** Replace hardcoded preview hosts with `phone.example.org` in tests and `Info.plist`/env configuration in runtime code; add `typos.toml` + a fast `scripts/guardrails/private-strings.mjs` check (wired into `scripts/guardrails.sh` and CI) scanning tracked files and `git diff --cached` for personal home paths, real `*.ts.net` hostnames, CGNAT IPs, personal preview origins, and agent handoff scratch files.
  - **Impact:** Prevents accidental PII/private-infrastructure leaks in a public security repository and removes personal deployment coupling from desktop binaries.

- **[P2] Deduplicate macOS `.icns` assets, trim unused `dist/web/` icons, and add monochrome Web Push badge**
  - **Scope:** `macos/AppIcon.icns`, `macos/bundle.sh`, `macos/Permissions.swift`, `scripts/package-mac.sh`, `scripts/build-web.sh`, `crates/app/web/sw.js`
  - **Proof (Observed Reality):** Tracked 1.28 MB `macos/AppIcon.icns` is copied into `Contents/Resources/AppIcon.icns` (`macos/bundle.sh:6`, loaded by `macos/Permissions.swift:29`), while `scripts/package-mac.sh:18-20` regenerates a second `Contents/Resources/App.icns` from `assets/icons/desktop/macos-icon-*.png` and overwrites `CFBundleIconFile` to `App.icns`. Separately, `scripts/build-web.sh:127,135` copies unreferenced `favicon-48x48.png` and `apple-touch-icon-180x180.png` into `dist/web/`, and `crates/app/web/sw.js:124` uses full-color `icon-192x192.png` as the Web Push `badge`.
  - **Verification Gap:** No asset-hygiene check enforces >1 MB tracked-binary caps or single-source icon packaging.
  - **Recommended Fix:** Remove tracked `macos/AppIcon.icns`, generate `Contents/Resources/AppIcon.icns` in `scripts/package-mac.sh` (matching `macos/Info.plist:6` and `Permissions.swift:29`), drop the two unreferenced `dist/web/` copies, and supply a monochrome alpha-channel `badge-96x96.png` for `sw.js:124`.
  - **Impact:** Removes a 1.28 MB binary blob from Git, keeps macOS bundle/drag icons single-sourced, and fixes Android Web Push badge rendering.

- **[P2] Move remaining hardcoded English strings in Omarchy widget QML into `i18n/en.json` and align footer Pair icon**
  - **Scope:** `desktop-plugin/dev.sudoloco.widget/BarWidget.qml`, `desktop-plugin/dev.sudoloco.widget/PopupContent.qml`, `desktop-plugin/dev.sudoloco.widget/i18n/en.json`
  - **Proof (Observed Reality):** `BarWidget.qml:26,166` (`"Direct P2P"`, `"Phone"`) and `PopupContent.qml:198,324,334,597` (`"Linux"`, `"Device: "`, `"Fingerprint: "`, `"Confirm "`) hardcode English strings directly in QML instead of calling `strings.t(...)`; `PopupContent.qml:891` uses generic QR Nerd Font glyph `\u{F0432}` rather than a `marks::KINGS` two-playing-cards mark.
  - **Verification Gap:** `omarchy plugin validate` checks QML/manifest syntax only, not `i18n` coverage.
  - **Recommended Fix:** Add translation keys for those 6 strings in `i18n/en.json`, route QML labels through `strings.t(...)`, and add a simple `i18n` check to `scripts/check-widget.sh`.
  - **Impact:** Restores complete `i18n` coverage and visual brand parity with the macOS popover.

- **[P2] Require default-on `--dry-run` and `--help` on remaining mutating host/packaging scripts**
  - **Scope:** `macos/install-system.sh`, `scripts/package-mac.sh`, `scripts/mac-test-host.sh`
  - **Proof (Observed Reality):** While `scripts/setup.sh`, `scripts/install.sh`, and `scripts/uninstall.sh` safely default to `dry_run=true` until `--apply` is passed, `macos/install-system.sh`, `scripts/package-mac.sh`, and `scripts/mac-test-host.sh` have no `--dry-run` flag and mutate `/etc/pam.d/sudo_local`, `/Library/LaunchDaemons`, code signatures, or local host configs immediately on invocation.
  - **Verification Gap:** Mutating macOS scripts cannot be smoke-tested safely in CI or previewed by operators before running with `sudo`.
  - **Recommended Fix:** Add `--dry-run` (default-on for `install-system.sh` / `mac-test-host.sh`, or explicit `--apply` confirmation) and `--help` output to all three scripts, and run their `--dry-run` paths in the `macos-latest` CI job.
  - **Impact:** Prevents accidental root PAM/LaunchDaemon edits and enables safe automated CI validation.

- **[P2] Graduate Deadbolt bridge from read-only CLI lookup to dynamic zero-credential passthrough + full PWA Vault UI**
  - **Scope:** `crates/agent/src/deadbolt.rs`, `crates/daemon/src/secret.rs`, `crates/daemon/src/iroh_node.rs`, `crates/app/src/`
  - **Proof (Observed Reality):** Face ID-gated secret release now exists: `loco secret-request` talks to `/run/sudoloco/secret.sock`, the daemon binds a WebAuthn challenge to request ID + `deadbolt://` reference + verified caller + purpose + TTL + any `--exec` command, a `can_vault` phone must approve, and the field is fetched through `vault-agent.sock`. Supervised `--exec` children drop to the caller uid/gid. Audit events store redacted metadata only. Remaining gaps: `--features deadbolt-plugin` is still omitted from CI, the PWA still has no full item browser or clipboard TTL auto-clear, and per-environment secret lifecycle (`APP-AUDIT.md` S06) is unimplemented.
  - **Verification Gap:** Physical iPhone Face ID approval of a live `loco secret-request`, plus CI coverage for `--features deadbolt-plugin`, remain open.
  - **Recommended Fix:** Keep the lease proxy fail-closed; add a PWA vault item browser, clipboard TTL auto-clear, and per-environment secret references; wire `deadbolt-plugin` tests into CI.
  - **Impact:** Agents can request short-lived Deadbolt fields under explicit phone approval without writing secret values to logs, disk, or hub storage.

- **[P2] Bind `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS` providers in Hub Worker and wire PWA lifecycle UI**
  - **Scope:** `worker/cloudflare.config.ts`, `worker/src/env.ts`, `worker/src/environments.ts`, `worker/src/sandbox.ts`, `crates/app/src/`
  - **Proof (Observed Reality):** `worker/src/env.ts:28-31` declares optional `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS` bindings consumed by `worker/src/sandbox.ts:33` and `worker/src/environments.ts:42-46`, but `worker/cloudflare.config.ts:21-45` binds neither — so production `/api/environments` returns `503` and `/api/sandbox/check` returns dry-check notes only. PWA management UIs for independent disposable Linux instances, per-environment file grants, and per-environment secret references ([APP-AUDIT.md](internal/APP-AUDIT.md) S03/S05/S06) remain unbuilt.
  - **Verification Gap:** `worker/test/environment-check.mjs` runs only against an in-memory mock `provider` and is skipped by both CI and `scripts/verify.sh`.
  - **Recommended Fix:** Stand up a dedicated Unkernel environment provider Worker, declare its private service binding (`UNKERNEL_ENVIRONMENTS`) in `worker/cloudflare.config.ts`, wire `worker/test/environment-check.mjs` into CI, and implement S03/S05/S06 environment lifecycle and grant views in `crates/app/`.
  - **Impact:** Connects the proven Unkernel Durable Object runtime to the live Hub Worker and phone PWA.

- **[P2] Eliminate guest-root execution in Unkernel Durable Object Linux machines**
  - **Scope:** `worker/mesh/volumes/session.mjs`, `worker/mesh/volumes/machine.mjs`, `worker/mesh/volumes/pairing.mjs`
  - **Proof (Observed Reality):** `worker/mesh/volumes/session.mjs:1-3,19-28` and `worker/mesh/volumes/machine.mjs:1-3,13-14,33` explicitly spawn guest shells as **guest `root`** rooted in `/root` (*"The terminal is guest root. File API restrictions are not shell isolation."*). In addition, `worker/mesh/volumes/pairing.mjs:395-397` shuts down idle guests after 90 seconds, losing all in-RAM process state and scrollback without checkpoint recovery.
  - **Verification Gap:** No negative guest-containment tests assert unprivileged UID separation or workspace confinement inside the Linux guest, and `worker/mesh/volumes/` tests do not run in CI.
  - **Recommended Fix:** Run agent and user PTYs under separate non-root UIDs/namespaces with read-only system mounts and per-workspace chroot/mount isolation inside the Unkernel guest; add negative containment tests proving an agent shell cannot read outside its workspace or modify host control paths; and define explicit lifecycle/checkpoint semantics for the 90-second DO idle shutdown.
  - **Impact:** Prerequisite for safely enabling untrusted or semi-trusted AI agent shell execution inside hosted Unkernel VMs.

- **[P2] Graduate Oracle, Azure, and Grok adapters beyond 1,024-byte SHA-256 previews and add per-device Hub Worker auth**
  - **Scope:** `worker/mesh/src/graph.mjs`, `worker/mesh/src/index.mjs`, `scripts/mesh/oracle_job.py`, `scripts/mesh/azure_job.py`, `scripts/mesh/grokbot.py`, `worker/src/index.ts`
  - **Proof (Observed Reality):** `worker/mesh/src/graph.mjs:35-42` caps task inputs at 1,024 UTF-8 bytes and `worker/mesh/src/index.mjs:852-857` hardcodes SHA-256 digest matching as task completion proof. Accordingly, `scripts/mesh/oracle_job.py:25,203` and `scripts/mesh/azure_job.py:57` only execute one-shot SHA-256 digest jobs, and `scripts/mesh/grokbot.py:11-36` is a manual stdin copy-paste JSON SHA-256 script (not the trusted delegated provider adapter described in [MACHINE-PLAN.md](internal/MACHINE-PLAN.md)). Separately, `worker/src/index.ts:39-45` authenticates phones with a shared `SUDOLOCO_PHONE_TOKEN` rather than per-device credentials ([ACCESS-POLICY-PLAN.md](internal/ACCESS-POLICY-PLAN.md) A03).
  - **Verification Gap:** `scripts/mesh` `unittest` validates planner/job payload construction only; no integration tests run multi-step inspect→edit→test workloads or per-device Hub Worker revocation.
  - **Recommended Fix:** Replace hardcoded SHA-256 completion checks with typed, PsychoScript-gated workload envelopes and signed artifact receipts (wiring native `scripts/mesh/blob` transfers into Mesh), implement isolated provider adapters with explicit destination/action scoping, and introduce per-device Hub Worker tokens + push-subscription revocation so revoking one phone isolates it on both `iroh` and Cloudflare Hub planes.
  - **Impact:** Bridges SudoLoco from bounded feasibility proofs to an auditable multi-cloud compute fabric with complete per-device revocation.

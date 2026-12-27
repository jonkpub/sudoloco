# `crates/daemon` Agent Guide (`sudoloco-daemon` / `loco`)

Package name is `sudoloco-daemon`; the CLI/daemon binary is `loco` (`Cargo.toml:2,8`).

## Fast Build & Targeted Tests

```bash
CARGO_PROFILE_DEV_DEBUG=0 cargo test -p sudoloco-daemon <filter>
CARGO_PROFILE_DEV_DEBUG=0 cargo build -p sudoloco-daemon --bin loco
```

Always pass `-p sudoloco-daemon` (never `-p loco`).

## Hard Invariants

- **3-Lane ALPN isolation (`src/iroh_node.rs`):** `/sudoloco/auth/1` handles pairing and `sudo` WebAuthn verdicts; `/sudoloco/stream/1` handles desktop context, Live Peek, and PTY; `/sudoloco/vault/1` handles Face ID TTL and Vault RPC. Never accept pairing or `sudo` verdicts outside `IrohLane::Auth`.
- **Unix socket separation:**
  - `pam.sock` (`0600`, root-only, default `/run/sudoloco/pam.sock`) is the **only** socket allowed to gate privilege escalation (`src/pam.rs:22`).
  - `agent.sock` (`0660`) is advisory only (notifications, context, stream/PTY) and can never approve `sudo`. `vault-agent.sock` (`0660`, single-client) validates peer UID against `SUDOLOCO_AGENT_UID` (`src/agent.rs:68-81`).
  - `revoke.sock` (`0600`) lives beside `state.json` in the state dir (`/var/lib/sudoloco/revoke.sock`, `src/admin.rs:43`), **not** `/run/sudoloco/`.
  - `secret.sock` (`0660`, default `/run/sudoloco/secret.sock`) accepts local `loco secret-request` / `secret-leases` / `secret-revoke` callers after `SO_PEERCRED` checks. It never auto-releases a Deadbolt field: a `can_vault` phone must Face ID-approve the bound request first (`src/secret.rs`). `--exec` must drop to the caller uid/gid, replace supplementary groups from the caller passwd entry, fail closed if that lookup fails, and bind the absolute command into the Face ID challenge. The `pre_exec` callback must stay allocation-free: preallocate verification buffers before spawn.
- **Persistence & async locking:**
  - Serialize every `state.json` write with `crate::state_lock(&ctx.state_path)` (`src/lib.rs:496`) and atomic rename.
  - Never hold `ctx.state` (`std::sync::MutexGuard`) across `.await`, and never block Tokio worker threads with synchronous TTY/file polling (use `tokio::task::spawn_blocking`; `complete_pairing` in `src/iroh_node.rs:654-672` is a known blocking defect).

## Known Footguns (Do Not Repeat or Regress)

- **Idle `agent.sock` / `vault-agent.sock` 30s timeout (`src/agent.rs:45,124`):** `FRAME_HEADER_TIMEOUT` (30s) currently wraps reading byte 0 on idle agent links, dropping long-lived Quick Shell and Live Peek connections every 30s. Keep idle waits before byte 0 distinct from mid-header stalls.
- **QUIC `read_msg` pipelining (`src/iroh_node.rs:263-294`):** `read_msg` uses a per-call local `Vec` and discards bytes read past `\n` in the same chunk. Persist a reader buffer across calls on multi-message QUIC streams.
- **`apply_rules_update` broadcast & lock (`src/worker.rs:455-477`):** worker rule refreshes currently skip `state_lock` and do not broadcast `AgentIpcMessage::RulesUpdated` to the connected desktop agent. Always acquire `state_lock` and push rule updates to the agent bus.
- **Root GUI pairing file (`src/pairing.rs:141`):** `pending_pair.json` written `0600` by root `systemd` cannot be read by an unprivileged desktop widget unless ownership/group policy is handled explicitly.
- **WebAuthn verifier (`src/webauthn.rs:185,222-277`):** bound CBOR recursion depth, parse `localhost` origins strictly (reject `http://localhost.evil.com`), reject `crossOrigin: true`, and verify COSE `alg == -7`.

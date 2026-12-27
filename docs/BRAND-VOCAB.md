# SudoLoco Brand & Naming Vocabulary

Canonical names for every surface of the product. Use these exact spellings
across code, configuration, packaging, docs, and UI. Pre-launch: rename once,
never add legacy symlink shims or aliases for old names.

| Surface | Canonical name |
| :--- | :--- |
| Product | SudoLoco |
| Primary CLI / daemon binary | `loco` (`loco pair`, `sudo loco pair` work natively; zero symlinks) |
| Daemon crate / package | `sudoloco-daemon` (primary binary `loco`, path `crates/daemon/src/main.rs`) |
| Protocol crate | `sudoloco-protocol` (`crates/protocol`) |
| Policy crate | `sudoloco-policy` (`crates/policy`) |
| PAM helper crate / binary | `sudoloco-pam` (`crates/pam-helper`) |
| Desktop agent crate / binary | `sudoloco-agent` (`crates/agent`) |
| Phone / PWA app crate | `sudoloco-app` (`crates/app`, WASM bundle `app_bg.wasm`) |
| iOS preview crate | `sudoloco-ios-preview` (`ios/`, sample-data UI harness) |
| Standalone blob preview crate | `mesh-blob` (`scripts/mesh/blob/`, experimental loopback preview outside root workspace) |
| Environment variables | `SUDOLOCO_*` (for example `SUDOLOCO_WORKER_URL`, `SUDOLOCO_RP_ID`, `SUDOLOCO_DATA_DIR`, `SUDOLOCO_AGENT_SOCKET`, `SUDOLOCO_VAULT_AGENT_SOCKET`, `SUDOLOCO_AGENT_UID`) |
| Runtime sockets & locks | `/run/sudoloco/` (`pam.sock`, `agent.sock`, `vault-agent.sock`, `secret.sock`, `fingerprint.lock`) |
| Persistent state & control | `/var/lib/sudoloco/` (`state.json`, `state.lock`, `revoke.sock`; under `SUDOLOCO_DATA_DIR`) |
| Operator config | `/etc/sudoloco/env` |
| QUIC ALPN — auth / pairing | `/sudoloco/auth/1` |
| QUIC ALPN — stream / shell | `/sudoloco/stream/1` |
| QUIC ALPN — vault | `/sudoloco/vault/1` |
| Browser JS globals | `locoBridge`, `locoWasm` |
| Control-plane Worker | `sudoloco-hub` (`worker/`) |
| Screenshot transport | Direct `iroh` P2P only (`ContextFetch` / `ContextBlob`); no R2 or object-storage archive |
| Reverse-DNS identifiers | `dev.sudoloco.*` (for example `dev.sudoloco.host`, `dev.sudoloco.widget`, `dev.sudoloco.preview`) |

## Rules

- **Binary:** `loco` is the single user-facing command for `serve`, `pair`, `qr`,
  `toggle`, `status`, `revoke`, `reset`, `vm-gate`, `secret-request`,
  `secret-leases`, and `secret-revoke`. Do not ship `sudoloco`,
  `sudo-touchd`, or other wrapper names.
- **Crates:** all root workspace packages and binaries use the `sudoloco-` prefix
  (Rust import paths use `sudoloco_`). The daemon's primary CLI binary is `loco`.
- **Environment & paths:** one prefix (`SUDOLOCO_*`), one runtime socket
  directory (`/run/sudoloco/`), and one state directory (`/var/lib/sudoloco/`,
  overridable via `SUDOLOCO_DATA_DIR`). `revoke.sock` lives beside `state.json`
  inside `SUDOLOCO_DATA_DIR` (verified in `crates/daemon/src/admin.rs`). No
  `SUDO_TOUCH_*` or `/run/sudo-touch` compatibility shims.
- **Wire identity:** ALPNs are `/sudoloco/auth/1`, `/sudoloco/stream/1`, and
  `/sudoloco/vault/1`; protocol domain separators use the `sudoloco` brand.
- **Web globals:** Rust WASM bindings and browser scripts share exactly
  `globalThis.locoBridge` and `globalThis.locoWasm`.
- **Cloud plane:** Worker `sudoloco-hub` is a blind E2EE relay and push-wake
  service. Screenshots travel only over direct `iroh` streams; there are no R2
  screenshot upload routes or bindings.
- **Identifiers:** all bundle IDs, LaunchAgents, LaunchDaemons, systemd units,
  widgets, and reverse-DNS names use `dev.sudoloco.*`; zero personal handles.

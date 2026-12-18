# SudoLoco Brand & Naming Vocabulary

Canonical names for every surface of the product. Use these exact spellings
across code, configuration, packaging, docs, and UI. Pre-launch: rename once,
never add legacy symlink shims or aliases for old names.

| Surface | Canonical name |
| --- | --- |
| Product | SudoLoco |
| Primary CLI / daemon binary | `loco` (`loco pair`, `sudo loco pair` work natively; zero symlinks) |
| Daemon crate / package | `sudoloco-daemon` (binary `loco`, path `src/main.rs`) |
| Protocol crate | `sudoloco-protocol` |
| Policy crate | `sudoloco-policy` |
| PAM helper crate / binary | `sudoloco-pam` |
| Desktop agent crate / binary | `sudoloco-agent` |
| Phone / PWA app crate | `sudoloco-app` |
| iOS preview crate | `sudoloco-ios-preview` |
| Environment variables | `SUDOLOCO_*` (for example `SUDOLOCO_WORKER_URL`, `SUDOLOCO_RP_ID`, `SUDOLOCO_DATA_DIR`, `SUDOLOCO_AGENT_SOCKET`) |
| Runtime sockets | `/run/sudoloco/` (`pam.sock`, `agent.sock`, `vault-agent.sock`, `revoke.sock`, `fingerprint.lock`) |
| Persistent state | `/var/lib/sudoloco/` (`state.json`) |
| Operator config | `/etc/sudoloco/env` |
| QUIC ALPN — auth / pairing | `/sudoloco/auth/1` |
| QUIC ALPN — stream / shell | `/sudoloco/stream/1` |
| QUIC ALPN — vault | `/sudoloco/vault/1` |
| Browser JS globals | `locoBridge`, `locoWasm` |
| Control-plane Worker | `sudoloco-hub` |
| Screenshot transport | Direct iroh P2P only; no R2 or object-storage archive |
| Reverse-DNS identifiers | `dev.sudoloco.*` (for example `dev.sudoloco.preview`) |

## Rules

- **Binary:** `loco` is the single user-facing command for serve, pair, qr,
  toggle, status, revoke, reset, and vm-gate. Do not ship `sudoloco`,
  `sudo-touchd`, or other wrapper names.
- **Crates:** all workspace packages and binaries use the `sudoloco-` prefix
  (Rust import paths use `sudoloco_`). The daemon's only primary binary is
  `loco`.
- **Environment & paths:** one prefix (`SUDOLOCO_*`), one runtime directory
  (`/run/sudoloco/`), one state directory (`/var/lib/sudoloco/`). No
  `SUDO_TOUCH_*` or `/run/sudo-touch` compatibility shims.
- **Wire identity:** ALPNs are `/sudoloco/{auth,stream,vault}/1`; protocol
  domain separators use the `sudoloco` brand.
- **Web globals:** Rust wasm bindings and browser scripts share exactly
  `globalThis.locoBridge` and `globalThis.locoWasm`.
- **Cloud plane:** Worker `sudoloco-hub` is a blind E2EE relay and push-wake
  service. Screenshots travel only over direct iroh streams; there are no R2
  screenshot upload routes or bindings.
- **Identifiers:** all bundle IDs, LaunchAgents, systemd units, widgets, and
  reverse-DNS names use `dev.sudoloco.*`; no personal handles.

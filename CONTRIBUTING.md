# Contributing to sudoloco

Keep pull requests focused, small, and verifiable. Every change must preserve the two-plane security boundary documented in [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md).

## Prerequisites

- **Rust toolchain** (edition 2024) with the WASM target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```
- **`wasm-bindgen-cli`** pinned to match `Cargo.lock`:
  ```bash
  cargo install wasm-bindgen-cli --version 0.2.130 --locked
  ```
- **Node.js 22+** and the **Cloudflare `cf` CLI** (`npx cf --version`) for `worker/` typechecks, tests, and builds.
- **Linux host tools** (optional at runtime for desktop integration): `systemd`, `pam`, `hyprctl`, and `grim`.

## Repository Layout

| Path | Package / Role | Description |
| --- | --- | --- |
| `crates/` | Rust workspace | Shared Rust crates built through the root workspace and `Cargo.lock`. |
| `crates/protocol` | `sudoloco-protocol` | Canonical wire types, 3 `iroh` ALPN constants, `EncryptedEnvelope` (`AES-256-GCM`), and Ed25519 hash-chained `AuditRecord` verification. |
| `crates/policy` | `sudoloco-policy` | `#![forbid(unsafe_code)]` PsychoScript (`0.5.1`) sandbox with resource caps, `ForbiddenAutoAllow` enforcement, and `vm-gate` snapshot suspend/resume. |
| `crates/pam-helper` | `sudoloco-pam` | Minimal `pam_exec` client reading PAM env + `/proc` ancestor chain and querying `/run/sudoloco/pam.sock` (`0600`). |
| `crates/daemon` | `sudoloco-daemon` (`loco` bin) | Root authority daemon owning `pam.sock`, `agent.sock`, `/var/lib/sudoloco/state.json`, WebAuthn verification, and the 3-ALPN `iroh` node. |
| `crates/agent` | `sudoloco-agent` | Unprivileged desktop session agent for D-Bus notification monitoring, Hyprland/`grim` context capture, Live Peek streaming, and optional `--features deadbolt-plugin`. |
| `crates/app` | `sudoloco-app` | Single-codebase **Rune** UI (`wasm32-unknown-unknown` PWA + native `headless_preview` binary) embedding `iroh` 1.7 WASM (`tls-ring`). |
| `worker/` | `sudoloco-worker` (`sudoloco-hub`) | Control & history plane (`UserHubDO` SQLite hub, WebSocket Hibernation fanout, blind VAPID Web Push, `/api/sandbox/check`, environments coordinator; see `worker/README.md` and `worker/ENVIRONMENTS.md`). |
| `worker/mesh/` | `sudoloco-mesh` technical preview | Separate Cloudflare Worker package for workflow orchestration (`CoordinatorDO`, `TaskDO`, `NodeRegistryDO`), digest/transfer test fixtures, passkey-gated agent requests, and optional executor/machine services under `volumes/`; see `worker/mesh/README.md`. |
| `ios/` | `sudoloco-ios-preview` | Rust workspace member plus Swift/Objective-C preview bridge, XcodeGen `project.yml`, and `build-preview.sh`; sample-data simulator/device preview with no live iroh, vault, push, or passkey integration. |
| `macos/` | SudoLoco macOS app | Swift menu-bar host (`SudoLoco.app`), packaging via `bundle.sh`, optional root system host (`system-host`, `dev.sudoloco.host.plist`, `install-system.sh`) and `pam_sudoloco.so` module; see `docs/MACOS.md`. |
| `desktop-plugin/` | `dev.sudoloco.widget` | Optional Omarchy / Quickshell top-bar widget. |
| `scripts/` | Build, CI & operator tooling | Shell/Python/Node entrypoints for setup, build, install, verification, macOS packaging, preview/media generation, mesh checks (`scripts/mesh/`), and handbook publication. |
| `docs/` | Documentation | User/operator guides and checks (`MACOS.md`, `DEVICE-CHECK.md`, `MAC-PREVIEW-CHECK.md`, `TASKS-PWA.md`, `TODO.md`, `ICONS.md`), the progress handbook in `docs/progress/`, and internal planning/audits in `docs/internal/`. |

## Verification

Before opening a pull request, run the full verification suite with debuginfo disabled so linking stays fast and predictable:

```bash
CARGO_PROFILE_DEV_DEBUG=0 ./scripts/verify.sh
```

`./scripts/verify.sh` exports `CARGO_PROFILE_DEV_DEBUG=0` and validates:

1. `cargo test --workspace`
2. `cargo test -p sudoloco-agent --features deadbolt-plugin`
3. `cargo clippy --workspace --all-targets -- -D warnings`
4. `./scripts/build-web.sh` (`dist/web/` WASM + PWA bundle)
5. `cargo run -p sudoloco-app --bin headless_preview` (headless PNG renders under `target/preview/`)
6. Node PWA tests (`node --test scripts/browser-bridge.test.mjs scripts/notification-runtime.test.mjs scripts/push-frame.test.mjs scripts/sandbox-results.test.mjs`) and mesh Python unittests (`cd scripts/mesh && python3 -m unittest`)
7. `worker/` `npm run typecheck`, `npm test`, and `npx cf build`
8. Dry-run checks for `setup.sh`, `install.sh`, and `uninstall.sh`

## Security Boundaries & Vulnerability Reporting

- Never add approval, authentication, or vault endpoints (`/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`) to `worker/`.
- Never relax `crates/policy` auto-allow prohibitions or the `DEFAULT_STREAM_BLOCKLIST` secret-manager guard.
- If you discover a security vulnerability, **do not** open a public GitHub issue with exploit details. Report it privately to the repository maintainer with reproduction steps, affected files, and expected vs. actual behavior (see [SECURITY.md](SECURITY.md)).

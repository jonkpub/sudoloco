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
| `crates/protocol` | `sudo-touch-protocol` | Canonical wire types, 3 `iroh` ALPN constants, `EncryptedEnvelope` (`AES-256-GCM`), and Ed25519 hash-chained `AuditRecord` verification. |
| `crates/policy` | `sudo-touch-policy` | `#![forbid(unsafe_code)]` PsychoScript (`0.5.1`) sandbox with resource caps, `ForbiddenAutoAllow` enforcement, and `vm-gate` snapshot suspend/resume. |
| `crates/pam-helper` | `sudo-touch-pam` | Minimal `pam_exec` client reading PAM env + `/proc` ancestor chain and querying `/run/sudo-touch/pam.sock` (`0600`). |
| `crates/daemon` | `sudo-touchd` | Root authority daemon owning `pam.sock`, `agent.sock`, `/var/lib/sudo-touch/state.json`, WebAuthn verification, and the 3-ALPN `iroh` node. |
| `crates/agent` | `sudo-touch-agent` | Unprivileged desktop session agent for D-Bus notification monitoring, Hyprland/`grim` context capture, Live Peek streaming, and optional `--features deadbolt-plugin`. |
| `crates/app` | `sudo-touch-app` | Single-codebase **Rune** UI (`wasm32-unknown-unknown` PWA + native `headless_preview` binary) embedding `iroh` 1.7 WASM (`tls-ring`). |
| `worker/` | Cloudflare Worker | Optional control & history plane (`UserHubDO` SQLite hub, WebSocket Hibernation fanout, blind VAPID Web Push, R2 TTL purge, `/api/sandbox/check`). |
| `desktop-plugin/` | `jon.sudoloco` | Optional Omarchy / Quickshell top-bar widget. |
| `scripts/` | Shell tooling | `setup.sh`, `build-web.sh`, `install.sh`, `uninstall.sh`, and `verify.sh`. |

## Verification

Before opening a pull request, run the full verification suite with debuginfo disabled so linking stays fast and predictable:

```bash
CARGO_PROFILE_DEV_DEBUG=0 ./scripts/verify.sh
```

`./scripts/verify.sh` exports `CARGO_PROFILE_DEV_DEBUG=0` and validates:

1. `cargo test --workspace`
2. `cargo test -p sudo-touch-agent --features deadbolt-plugin`
3. `cargo clippy --workspace --all-targets -- -D warnings`
4. `./scripts/build-web.sh` (`dist/web/` WASM + PWA bundle)
5. `cargo run -p sudo-touch-app --bin headless_preview` (headless PNG renders under `target/preview/`)
6. `worker/` `npm run typecheck`, `npm test`, and `npx cf build`
7. Dry-run checks for `setup.sh`, `install.sh`, and `uninstall.sh`

## Security Boundaries & Vulnerability Reporting

- Never add approval, authentication, or vault endpoints (`/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`) to `worker/`.
- Never relax `crates/policy` auto-allow prohibitions or the `DEFAULT_STREAM_BLOCKLIST` secret-manager guard.
- If you discover a security vulnerability, **do not** open a public GitHub issue with exploit details. Report it privately to the repository maintainer with reproduction steps, affected files, and expected vs. actual behavior (see [SECURITY.md](SECURITY.md)).

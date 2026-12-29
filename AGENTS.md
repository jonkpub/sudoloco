# SudoLoco Agent Operational Guide

Follow workstation safety rules in `~/AGENTS.md` (preserve unrelated uncommitted work; keep heavy builds off full disks and set `CARGO_TARGET_DIR` when appropriate).

## Fast Build & Targeted Test Filters

Always prefer targeted crate/file/test filters with `CARGO_PROFILE_DEV_DEBUG=0` over slow full-workspace rebuilds:

```bash
# Rust: targeted unit/integration test (daemon crate is `sudoloco-daemon`, bin `loco`)
CARGO_PROFILE_DEV_DEBUG=0 cargo test -p <crate> <filter>
CARGO_PROFILE_DEV_DEBUG=0 cargo test -p sudoloco-agent --features deadbolt-plugin <filter>

# WASM PWA (fast dev build; honors CARGO_TARGET_DIR) + Node bridge/SW tests
./scripts/build-web.sh --dev
node --test scripts/browser-bridge.test.mjs scripts/notification-runtime.test.mjs scripts/push-frame.test.mjs scripts/sandbox-results.test.mjs

# Cloudflare Hub Worker (`sudoloco-hub`) + environments suite
(cd worker && npx vitest run -t "<name>" && npm run typecheck && npx cf build)
node --test worker/test/environment-check.mjs

# Cloudflare Mesh Worker (also verify route changes in real `workerd` — see worker/AGENTS.md)
(cd worker/mesh && node --test test/<file>.test.mjs)

# Dependency pins & progress handbook schema
python3 scripts/check-anomaly-pins.py
python3 scripts/publish-handbook.py --check
```

## Interactive API inspection

For visual HTTP debugging of the Hub control/history Worker, consult [worker/TRANSFUSE.md](worker/TRANSFUSE.md). Use only a fresh synthetic loopback instance; no production credentials, endpoints, remote commands, approvals, vault operations, or unrestricted saved-request agent execution. Transfuse supplements the existing programmatic and real-workerd gates; it does not replace Iroh, WebAuthn, WebSocket, or test tooling.

## Directory & Scoped Guidance Map

Read the nearest scoped `AGENTS.md` before editing a subsystem:

- `crates/daemon/AGENTS.md` — `loco` root daemon (`sudoloco-daemon`), 3-lane ALPNs, Unix sockets, `state_lock`, async footguns.
- `crates/app/AGENTS.md` — Rune WASM PWA, `net_wasm.rs`, WebKit/Safari quirks, `bridge.js`/`sw.js`, `headless_preview`.
- `macos/AGENTS.md` — pure AppKit `SudoLoco.app`, `NSPopover` z-order/pinning, `AppIcon.icns`, Quit & Reopen, experimental PAM.
- `worker/AGENTS.md` — `sudoloco-hub` zero-auth invariant and `worker/mesh/` sync-mock vs. `workerd` trap.
- `crates/{protocol,policy,pam-helper,agent}/` — wire types, `#![forbid(unsafe_code)]` PsychoScript policy, PAM helper (`0600`), desktop agent.
- `desktop-plugin/dev.sudoloco.widget/`, `ios/`, `scripts/` — Linux Omarchy widget, sample-data iOS preview, tooling ([scripts/README.md](scripts/README.md)).
- Canonical references: [ARCHITECTURE.md](ARCHITECTURE.md) (built today), [HACKING.md](HACKING.md) (toolchains, CI parity, runbooks), [SECURITY.md](SECURITY.md), [docs/trust-boundary.md](docs/trust-boundary.md), [docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md), [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md).

## CI Parity & Known Local Caveats

- `./scripts/verify.sh` differs from `.github/workflows/ci.yml` (see [HACKING.md](HACKING.md#3-ci-vs-local-verification-parity)): `cargo clippy --workspace --all-targets -- -D warnings` currently fails on active warnings tracked in [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md), while CI omits `deadbolt-plugin`, `worker/` `typecheck` + `cf build`, `worker/test/environment-check.mjs`, `scripts/mesh/blob`, `check-widget.sh`, `publish-handbook.py --check`, and macOS checks.

## Canonical Docs, Reuse & Progress Handbook

- **Reuse before duplicating:** extend existing Rune surfaces (`crates/app/src/ui.rs`, `state.rs`, `web/bridge.js`) and keep host, machine, and reviewer scopes distinct.
- **No volatile test counts or blind golden updates:** cite commands/CI jobs instead of hardcoded counts; never update snapshots or ceilings to silence a failing check.
- **Progress handbook:** for tracked deliveries, update `docs/progress/status.json` with implementation scope, actual verifier evidence, and remaining limitations, then validate/publish via `scripts/publish-handbook.py` (see [docs/progress/README.md](docs/progress/README.md)). Report simulated/virtual-authenticator or sync-mock results separately from real `workerd` or physical-device tests.

## Public-Repo Privacy Gate (Run Before Every Commit)

```bash
git diff --cached | rg -n '/Users/|/private/var/|\.ts\.net|ses_[A-Za-z0-9]{20}'
```

Must return zero unintended matches. Never commit personal home paths, personal usernames (`user@linux-host` only), private Tailscale hostnames (`host.example.ts.net` only), personal Worker subdomains (`<hub>.workers.dev` only), live invitations, secrets, or agent handoff notes.

## Empirical Pre-PR Verification Matrix

Record actual commands run and observed output for every invariant your change touches (never assume):

- [ ] **Rust & Security Boundary:** targeted `cargo test -p <crate> <filter>`, `python3 scripts/check-anomaly-pins.py`, preserved `pam.sock` (`0600`), 3-lane ALPN isolation (`/sudoloco/{auth,stream,vault}/1`), and `crates/policy` auto-allow prohibitions.
- [ ] **WASM & PWA:** `./scripts/build-web.sh` (verify `dist/web/` bundle), `node --test scripts/*.test.mjs`, and `cargo run -p sudoloco-app --bin headless_preview` for UI edits; distinguish simulated checks from physical iPhone verification.
- [ ] **Worker & Mesh (`workerd`):** `cd worker && npm run typecheck && npm test && npx cf build`, `node --test worker/test/environment-check.mjs`, zero auth/vault routes in `sudoloco-hub`, and real-`workerd` verification for any `worker/mesh/` route or DO RPC change.
- [ ] **Docs, Links & Privacy:** `python3 scripts/publish-handbook.py --check`, zero stale brand/dead-path refs, privacy scan clean, and `git status` / `git diff --stat` free of stray files or >1 MB blobs.

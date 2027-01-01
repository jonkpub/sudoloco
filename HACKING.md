# Hacking on SudoLoco

Technical developer manual for building, testing, debugging, linting, and releasing SudoLoco. For contribution workflow, AI disclosure rules, and commit conventions, see [CONTRIBUTING.md](CONTRIBUTING.md). For system architecture and invariants, see [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md).

## 1. Pinned Toolchains & Prerequisites

| Tool | Requirement / Pin | Install / Verify |
| :--- | :--- | :--- |
| **Rust / Cargo** | Stable toolchain, edition `2024` | `rustc --version && cargo --version` |
| **WASM target** | `wasm32-unknown-unknown` | `rustup target add wasm32-unknown-unknown` |
| **`wasm-bindgen-cli`** | Exact `0.2.130` (matches `Cargo.toml` `=0.2.130` & `Cargo.lock`) | `cargo install wasm-bindgen-cli --version 0.2.130 --locked` |
| **Anomaly git pins** | Exact `anomalyco/rune` and `anomalyco/psychoscript` revisions in `Cargo.toml` and `Cargo.lock`; the check prints both | `python3 scripts/check-anomaly-pins.py` |
| **Node.js & npm** | Node **24+** (CI uses Node 24; `node:sqlite` required by Worker/Mesh tests) | `node --version && npm --version` |
| **Cloudflare `cf` CLI** | Project-local `cf` (`^1.1.0`) in `worker/` | `cd worker && npm ci && npx cf --version` |
| **Python 3** | Python **3.11+** (`tomllib`, `unittest`) | `python3 --version` |

### Platform-Specific Extras

- **macOS (Apple Silicon, macOS 14+):**
  - Full Xcode + Command Line Tools (`swiftc`, `clang`, `iconutil`, `codesign`, `pkgbuild`).
  - Homebrew LLVM (`brew install llvm`) for `wasm32-unknown-unknown` builds of `ring`: Apple `ar`/`ranlib` can silently drop wasm archive members. `scripts/build-web.sh` auto-detects `llvm-ar` (or honors `AR_wasm32_unknown_unknown` and `CC_wasm32_unknown_unknown`).
- **Linux:**
  - The alpha CI job uses Ubuntu 24.04, Linux-PAM with `pam_start_confdir` and `pam_exec.so`, and Mesa software Vulkan for synthetic Rune previews. See [the isolated checks](docs/ALPHA.md).
  - Native C compiler (`cc`), `systemd`, `libpam` + `libsystemd` headers (for `scripts/build-fingerprint.sh`), and `jq` (for `scripts/check-widget.sh`). Runtime desktop capture uses `hyprctl` and `grim`.
- **Optional tooling:**
  - `wasm-opt` (from `binaryen`) for `scripts/build-web.sh --opt`.
  - `casket` v0.1.0 (`./scripts/get-casket.sh`) for offline locked desktop builds.
  - Playwright (full `chromium` + `webkit`) for local browser harnesses (`scripts/pwa-smoke.cjs`, `scripts/app-lock-browser.cjs`, `scripts/pwa-mac-pair.cjs`).

## 2. Build & Targeted Test Filter Commands

Set `CARGO_PROFILE_DEV_DEBUG=0` to keep local Cargo links fast and debuginfo small. Use `CARGO_TARGET_DIR` to isolate build caches or place artifacts on a dedicated native volume — `scripts/build-web.sh` honors `CARGO_TARGET_DIR` automatically.

| Subsystem / Target | Full Command | Fast Targeted Filter / Smoke Command |
| :--- | :--- | :--- |
| **Rust workspace** | `CARGO_PROFILE_DEV_DEBUG=0 cargo test --workspace --locked` | `CARGO_PROFILE_DEV_DEBUG=0 cargo test -p <crate> <filter>` |
| **Apple silicon alpha** | `bash scripts/build-alpha-mac.sh --check-module` | Local unprivileged socket-pair and module checks. After fetching locked dependencies, use `bash scripts/build-alpha-mac.sh --test` and `bash scripts/check-alpha-rebuild.sh macos`. |
| **Linux alpha and phone** | `cargo test --locked -p sudoloco-daemon -p sudoloco-pam -p sudoloco-app --features alpha` | See [the alpha build and release gates](docs/ALPHA.md) for isolated offline checks, including real Linux-PAM with fixture programs. |
| **Daemon (`loco` binary)** | `cargo test -p sudoloco-daemon` | `cargo test -p sudoloco-daemon <filter>` · build binary: `cargo build -p sudoloco-daemon --bin loco` |
| **Agent + Deadbolt feature** | `cargo test -p sudoloco-agent --features deadbolt-plugin` | `cargo test -p sudoloco-agent --features deadbolt-plugin <filter>` |
| **Protocol / Policy / PAM / App / iOS** | `cargo test -p sudoloco-protocol -p sudoloco-policy -p sudoloco-pam -p sudoloco-app -p sudoloco-ios-preview` | `cargo test -p sudoloco-policy <filter>` (or `-p sudoloco-protocol`, `-p sudoloco-pam`, `-p sudoloco-app`) |
| **Rune + `iroh` WASM PWA** | `CARGO_TARGET_DIR=... ./scripts/build-web.sh --opt` | Fast dev build: `./scripts/build-web.sh --dev` (add `--serve` for `http://127.0.0.1:8000`; set `SUDOLOCO_DESIGN_LAB=1` for `--features design-lab`) |
| **Headless Rune UI preview** | `cargo run -p sudoloco-app --bin headless_preview` | `SUDOLOCO_THEME=dark cargo run -p sudoloco-app --bin headless_preview -- --iphone activity settings` (writes PNGs to `target/preview/`) |
| **PWA Bridge & SW (Node 24+)** | `node --test scripts/browser-bridge.test.mjs scripts/notification-runtime.test.mjs scripts/push-frame.test.mjs scripts/sandbox-results.test.mjs` | `node --test --test-name-pattern="<pattern>" scripts/browser-bridge.test.mjs` |
| **Hub Worker (`sudoloco-hub`)** | `cd worker && npm run typecheck && npm test && npx cf build` | `cd worker && npx vitest run -t "<name>"` (runs in Miniflare/`workerd`); environments suite: `node --test worker/test/environment-check.mjs` |
| **Mesh Worker (`worker/mesh/`)** | `cd worker/mesh && npm test` *(ensure `worker/mesh/volumes` has `npm ci` first)* | `cd worker/mesh && node --test test/worker.test.mjs` *(real `workerd`)* · `cd worker/mesh/volumes && npm test` *(local Unkernel guest preview)* |
| **Mesh Python & Native Blobs** | `(cd scripts/mesh && python3 -m unittest)` | `cd scripts/mesh && python3 -m unittest test_mesh.<Class>.<method>` · standalone blob crate: `(cd scripts/mesh/blob && cargo test)` + `python3 -m unittest discover -s scripts/mesh/blob -p 'test_*.py'` |
| **macOS `SudoLoco.app`** | `python3 scripts/casket-build.py "$build" && scripts/package-mac.sh "$build"` | `"$app/Contents/MacOS/SudoLoco" --self-test` · `python3 scripts/test-mac-host.py "$app/Contents/MacOS/SudoLoco"` |
| **Linux Omarchy widget** | `cargo build -p sudoloco-daemon --bin loco && ./scripts/check-widget.sh` | Runs isolated temporary `SUDOLOCO_DATA_DIR` + `XDG_STATE_HOME` check |
| **Progress handbook** | `python3 scripts/publish-handbook.py --check` | Validates `docs/progress/status.json` schema without publishing |

> **Crate vs. binary naming:** the daemon package is `sudoloco-daemon` and its binary is `loco`. Always pass `-p sudoloco-daemon` to `cargo test` / `cargo build` (and `--bin loco` when targeting the binary).

## 3. CI vs. Local Verification Parity

GitHub Actions (`.github/workflows/ci.yml`) runs `rust` on `ubuntu-24.04` and four `ubuntu-latest` jobs (`wasm-pwa-build`, `bridge-and-script-tests`, `mesh-worker`, `worker`). Local `./scripts/verify.sh` does not match CI 1-to-1; know what each covers before merging:

| Check | `.github/workflows/ci.yml` | `scripts/verify.sh` | Notes / Active Gaps |
| :--- | :---: | :---: | :--- |
| `python3 scripts/check-anomaly-pins.py` | Yes (`rust`) | **No** | Checks the root manifests and compares the PsychoScript pin in `scripts/mesh/blob`. |
| `cargo test --workspace` | Yes (`--locked`) | Yes (unlocked) | Skips optional features (`deadbolt-plugin`, `design-lab`) and standalone `scripts/mesh/blob`. |
| `cargo test -p sudoloco-agent --features deadbolt-plugin` | Yes (`rust`, `--locked`) | Yes | The ignored live test requires a disposable Deadbolt store. |
| `cargo clippy --workspace --all-targets -- -D warnings` | **No** | Yes | **Currently fails on active warnings** tracked in [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md); fix warnings before relying on green `verify.sh`. |
| `scripts/build-web.sh` (`dist/web/`) | Yes (`--opt`) | Yes (default + asset check) | Build-only; no `wasm-bindgen-test` execution yet. |
| `alpha` host and phone | Yes | **No** | Rust tests, the frozen inner Linux build, offline CLI-to-phone QR parsing, a private PAM fixture and the isolated web bundle. A separate [build rehearsal](.github/workflows/alpha-build.yml) compares two fresh builds each for the Linux host in Casket, the Apple silicon host and the phone app. Independent reproduction, hardware and real system recovery are separate gates. |
| `headless_preview` PNG renders | Alpha scenes only | Full app | Uses synthetic data. No physical iPhone claim. |
| Node PWA bridge/SW/push/sandbox tests | Yes | Full app | CI also includes `scripts/alpha-bridge.test.mjs`. |
| `scripts/mesh` Python `unittest` | Yes | Yes | Does **not** discover `scripts/mesh/blob/test_*.py` or run `scripts/mesh/blob` `cargo test`. |
| `worker/mesh` `npm test` | Yes (`mesh-worker`) | **No** | Most Wave 1–7 route tests use synchronous pure-Node DO mocks rather than real `workerd` (see [worker/AGENTS.md](worker/AGENTS.md)). |
| `worker/` `vitest run` (`hub.test.ts`) | Yes (`worker`) | Yes | Runs in Miniflare/`workerd`; skips `worker/test/environment-check.mjs` in both CI and `verify.sh`. |
| `worker/` `npm run typecheck` + `npx cf build` | **No** | Yes | Typecheck and Cloudflare bundle build are omitted from CI. |
| `scripts/check-widget.sh` + `omarchy plugin validate` | **No** | Gated | `verify.sh` currently gates `check-widget.sh` on unused `qrencode` (`scripts/verify.sh:38`). |
| `setup.sh` / `install.sh` / `uninstall.sh --dry-run` | **No** | Yes | Installer dry-run checks are omitted from CI. |
| `scripts/publish-handbook.py --check` | Yes (`rust`) | **No** | Also run when updating `docs/progress/status.json`. |
| macOS (`SudoLoco.app`), iOS, Unkernel real guest, Playwright E2E | **No** | **No** | The macOS job covers the terminal alpha and native module only. Browser fixtures use an isolated Chromium instance. |

## 4. Logging & Diagnostics

### Linux (`loco` daemon & `sudoloco-agent`)

- Both binaries emit `tracing-subscriber` logs to `stderr`, controlled by `RUST_LOG` (default `info`):
  ```bash
  RUST_LOG=sudoloco_daemon=debug,sudoloco_daemon::iroh_node=debug loco serve
  ```
- Under systemd:
  ```bash
  sudo journalctl -u sudoloco.service -f
  journalctl --user -u sudoloco-agent.service -f
  ```
- Non-destructive state and socket inspection:
  ```bash
  sudo loco status --json
  ls -la /run/sudoloco/ /var/lib/sudoloco/
  ```
  Verify `pam.sock` is `0600` (`root`), `agent.sock` / `vault-agent.sock` are `0660`, and `revoke.sock` is `0600` under `/var/lib/sudoloco/`.

### macOS (`SudoLoco.app`)

- Built-in self-test (validates domain sanitization, Accessibility banner classifier, and 4/4 `CIDetector` styled QR badges without touching PAM):
  ```bash
  /Applications/SudoLoco.app/Contents/MacOS/SudoLoco --self-test
  ```
- Live unified logging:
  ```bash
  log stream --predicate 'process == "SudoLoco" OR process == "loco" OR process == "sudoloco-agent"' --level debug
  ```
- Profile & state paths:
  - Default user-mode profile: `~/.local/share/sudoloco` (`0700`, containing `host.json`, `state.json`, `pam.sock`, `agent.sock`).
  - Optional experimental system host: `/private/var/db/sudoloco` (status snapshot readable by installing UID).
  - Optional local relay tokens file: `~/.config/sudoloco/hub-secrets.env` (`0600`).
  - Note: passing `SUDOLOCO_PROFILE` updates `UserDefaults` key `lastProfileDir` (`macos/Host.swift:10-12`); see [macos/AGENTS.md](macos/AGENTS.md).

### Cloudflare Workers (`sudoloco-hub` & `worker/mesh/`)

- Local hub dev server (Vite + local Miniflare DOs; reads `worker/.dev.vars`, see `worker/.dev.vars.example`):
  ```bash
  cd worker && npm run dev
  ```
- Local mesh coordinator dev server:
  ```bash
  cd worker/mesh && npm run dev
  ```
- Live deployed hub log tailing (when authenticated with Cloudflare):
  ```bash
  cd worker && npx cf workers tail
  ```

## 5. Linting & Structural Hygiene

Run these checks before opening a PR:

```bash
# 1. Anomaly stack pins (rune, psychoscript, wasm-bindgen)
python3 scripts/check-anomaly-pins.py

# 2. Rust clippy (active warnings currently tracked in docs/IMPROVEMENTS.md)
CARGO_PROFILE_DEV_DEBUG=0 cargo clippy --workspace --all-targets -- -D warnings

# 3. Handbook schema validation
python3 scripts/publish-handbook.py --check

# 4. Linux widget helper check (after building loco)
cargo build -p sudoloco-daemon --bin loco && ./scripts/check-widget.sh

# 5. Mandatory public-repo privacy scan (must return zero unintended hits)
git diff --cached | rg -n '/Users/|/private/var/|\.ts\.net|ses_[A-Za-z0-9]{20}'
```

### Rust & Workspace Craft Guardrails

SudoLoco follows Anomaly systems-Rust hygiene (tracked toward full mechanical enforcement in [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md)):

- Keep pure core crates (`sudoloco-protocol`, `sudoloco-policy`, `sudoloco-app`) under `#![forbid(unsafe_code)]`; confine unavoidable POSIX/C-ABI `unsafe` in `sudoloco-agent`, `sudoloco-pam`, and `ios` with explicit `// SAFETY:` comments.
- Never hold a `std::sync::MutexGuard` across `.await`; serialize `state.json` mutations with `state_lock` and keep network/disk I/O outside in-memory locks.
- Keep production Rust files modular (target `<800` non-test lines; extract modules before growing files already above `1,500` non-test lines such as `crates/app/src/{ui,state,net_wasm}.rs` and `crates/agent/src/stream.rs`).
- Never introduce nested `Cargo.toml`/`package.json` trees without wiring lockfiles and CI, and never commit tracked binary blobs >1 MB without explicit approval.

## 6. Safe-by-Default Operational & Release Runbooks

### Host Install / Uninstall Preview (Linux)

Always preview host mutations with `--dry-run` before touching `/etc/pam.d/sudo` or systemd units:

```bash
./scripts/setup.sh --dry-run
./scripts/install.sh --dry-run
./scripts/uninstall.sh --dry-run
```

On a real Linux host (`user@linux-host`), configure `/etc/sudoloco/env` (`0600`) with `SUDOLOCO_RP_ID` (and optional `SUDOLOCO_WORKER_URL`, `SUDOLOCO_HOST_TOKEN`, `SUDOLOCO_PHONE_TOKEN`), restart `sudoloco.service`, keep a second root recovery shell open, and verify `sudo -k true` before relying on PAM.

### Cloudflare Hub Worker (`sudoloco-hub`) Deploy Runbook

1. Build the optimized PWA bundle served by `ASSETS`:
   ```bash
   ./scripts/build-web.sh --opt
   ```
2. Run all pre-deploy Hub checks:
   ```bash
   (cd worker && npm run typecheck && npm test && npx cf build)
   node --test worker/test/environment-check.mjs
   ```
3. Deploy using an untracked `worker/.dev.vars` (`0600`) containing `SUDOLOCO_HOST_TOKEN`, `SUDOLOCO_PHONE_TOKEN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`:
   ```bash
   cd worker && npx cf deploy --secrets-file .dev.vars
   ```
4. **Post-deploy verification** (substitute your deployed `<hub>.workers.dev` or custom domain):
   ```bash
   # Static PWA shell serves HTTP 200
   curl -fsSI "https://<hub>.workers.dev/manifest.webmanifest"

   # Unauthenticated /api/* fails closed with HTTP 401
   curl -sS -o /dev/null -w '%{http_code}\n' "https://<hub>.workers.dev/api/audit"

   # Zero-auth-route invariant: forbidden endpoints return HTTP 404 even with a valid host token
   curl -sS -H "Authorization: Bearer $SUDOLOCO_HOST_TOKEN" \
     -o /dev/null -w '%{http_code}\n' "https://<hub>.workers.dev/api/approve"
   ```

### macOS Offline Casket Build & Packaging Runbook

1. Fetch the verified Casket runner and lock the Cargo cache:
   ```bash
   ./scripts/get-casket.sh
   cargo fetch --locked --target "$(rustc -vV | sed -n 's/^host: //p')"
   ```
2. Build binaries and app bundle offline in Casket:
   ```bash
   build="$(mktemp -d)/sudoloco"
   python3 scripts/casket-build.py "$build"
   ```
3. Sign (ad-hoc by default; pass `SIGN_IDENTITY="Developer ID Application: ..."` for signed releases), self-test, and package:
   ```bash
   ./scripts/package-mac.sh "$build"
   ```
4. **Post-package verification:**
   ```bash
   python3 scripts/test-mac-host.py "$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco"
   (cd "$build-mac" && shasum -a 256 -c SHA256SUMS)
   ```

# Scripts Map (`scripts/`)

Entrypoints and test harnesses used to build, install, verify, package, and preview SudoLoco. For toolchain prerequisites and CI vs. local verification parity, see [HACKING.md](../HACKING.md). For mesh and native blob details, see [`scripts/mesh/README.md`](mesh/README.md) and [`scripts/mesh/blob/README.md`](mesh/blob/README.md).

## Production Install, Build & Packaging

| Script | Purpose |
| :--- | :--- |
| `setup.sh` | Guided setup: checks Rust/wasm/Node/`cf` prerequisites, builds the PWA, generates P-256 VAPID + relay tokens in untracked `worker/.dev.vars`, optionally runs `cf deploy`, then calls `install.sh`. Flags: `--dry-run`, `--skip-deploy`, `--with-deadbolt`. |
| `install.sh` | Builds Linux binaries via `casket-build.py`, installs `loco`, `sudoloco-agent`, `sudoloco-pam`, systemd units (`sudoloco.service`, `sudoloco-agent.service`), `/etc/sudoloco/env`, and `/etc/pam.d/sudo` hook. Flags: `--dry-run`, `--with-deadbolt`, `--prefix DIR`, `--user NAME`. |
| `uninstall.sh` | Reverts `/etc/pam.d/sudo` (with timestamped backup), disables/removes systemd units and binaries. Flags: `--dry-run`, `--purge`, `--prefix DIR`, `--user NAME`. |
| `build-web.sh` | Compiles `sudoloco-app` (`crates/app`) for `wasm32-unknown-unknown`, runs `wasm-bindgen` (`0.2.130`), copies the PWA shell into `dist/web/`, and injects content-hashed cache names + snippets into `sw.js`. `--alpha` requires an empty output directory (default `dist/alpha-web/`), dedicated HTTPS hosting and no design lab. Other flags: `--dev`, `--opt`, `--out DIR`, `--serve`. Honors `CARGO_TARGET_DIR` and `SUDOLOCO_DESIGN_LAB=1`. |
| `stage-alpha-web.py` | `build-web.sh --alpha` helper. Marks the single-host shell, rejects unrecognized files and generates its offline list. |
| `stage-mesh-phone.py` | Stages a `build-web.sh` release plus `worker/mesh/volumes/public/machine` into the mesh Worker's `/app/` assets directory with a separate `mesh-app-*` SW cache namespace. |
| `get-casket.sh` | Downloads and SHA-256-verifies the pinned `casket` v0.1.0 runner into `target/tools/casket`. |
| `casket-build.py` | Offline locked desktop build in Casket (`--bundle-only` on macOS, `--alpha` for the isolated Linux pair); invokes `casket-host.sh` (Rust host binaries) and `macos/bundle.sh` on macOS. |
| `casket-host.sh` | Inner offline Cargo build invoked inside Casket by `casket-build.py`. |
| `package-mac.sh` | Signs the macOS bundle (ad-hoc by default; override with `SIGN_IDENTITY`), runs `SudoLoco --self-test`, and writes `SudoLoco.pkg`, `SudoLoco.zip`, and `SHA256SUMS`. |

## Verification & Test Harnesses

| Script | Purpose |
| :--- | :--- |
| `verify.sh` | Local end-to-end verification script (Rust tests, `deadbolt-plugin`, clippy, WASM PWA build, `headless_preview`, Node PWA tests, `scripts/mesh` Python tests, gated `check-widget.sh`, `worker/` typecheck/tests/`cf build`, installer `--dry-run` checks). Note: clippy currently fails on active warnings and parity differs from CI — see [HACKING.md](../HACKING.md). |
| `check-anomaly-pins.py` | Enforces exact single-rev `anomalyco/rune` and `anomalyco/psychoscript` pins plus `wasm-bindgen =0.2.130` in root `Cargo.toml`/`Cargo.lock`. |
| `browser-bridge.test.mjs` | Node 24+ tests for `crates/app/web/bridge.js` (WebAuthn ES256/WebKit fallback, FQDN dot stripping, App Lock, QR scanner, Live Peek). |
| `alpha-bridge.test.mjs` | Node 24+ synthetic WebAuthn, origin, profile isolation, and local forget checks. |
| `check-alpha-recovery.py` | Runs a private Linux-PAM test with synthetic programs. `--files-only` checks the disposable backup and restoration on Unix. |
| `build-alpha-mac.sh` | Apple silicon `loco` and native PAM bundle. `--check-module` uses no Rust toolchain, `--test` passes a synthetic module request to the Rust host, and a new directory receives the two release files. No system installation. |
| `test-mac-alpha.m` | Unprivileged native module, request, argument, feedback, framing and fallback tests over a socket pair. |
| `check-alpha-rebuild.sh` | Compare two fresh release builds (`linux`, `macos` or `web`) on a clean runner. See the [alpha build rehearsal](../docs/ALPHA.md#repeatable-build-check). |
| `check-alpha-host.py` | Inspects the isolated Linux or Apple silicon package, then checks the offline CLI with fresh temporary state. `--check-phone` tests the shared QR parser. Never loads a system service. |
| `alpha-browser/check.cjs` | Virtual Chromium registration and assertion tests. `--host` runs the Rust verifier, `--web` starts the optimized alpha app online and from its offline cache, and `--bridge` runs just the browser fixture. The package check can supply an offline PNG to `--scan` on stdin. See [alpha checks](../docs/ALPHA.md). |
| `check-alpha-web.mjs` | Validates a staged alpha WASM app, bridge surface, manifest and offline service worker. Pass the build directory as the sole argument. |
| `notification-runtime.test.mjs` | Node 24+ tests for `crates/app/web/sw.js` push wake, persistent badge store, and scoped window focus. |
| `push-frame.test.mjs` | Node 24+ test verifying RFC 8291 `aes128gcm` Web Push frame encryption/decryption. |
| `sandbox-results.test.mjs` | Node 24+ tests for Worker sandbox check result handling. |
| `audit-notifications.mjs` | Offline diagnostic audit of `crates/app/web/sw.js` with fake same-origin window clients (no network). |
| `check-widget.sh` | Isolated temporary-identity verification of `desktop-plugin/dev.sudoloco.widget/sudoloco-widget-helper.sh` (requires `target/debug/loco` and `jq`). |
| `test-mac-host.py` | Exercises a disposable unprivileged macOS host profile (`--self-test`, `--configure`, `--headless`, QR rotation, toggles, `--test-menu`, synthetic agent IPC). |
| `test-mac-pam.c` | Unprivileged C smoke-test harness for `pam_sudoloco.so` fallthrough behavior (no `sudo` or PAM modifications). |
| `app-lock-browser.cjs` | Local Playwright/Chromium virtual-authenticator check for App Lock PRF & legacy fallback modes. |
| `pwa-mac-pair.cjs` | Local Playwright pairing & Live Peek check against a disposable packaged macOS `SudoLoco` binary (`EXE=/abs/path/to/SudoLoco`). |
| `pwa-smoke.cjs` | Local Playwright Chromium/WebKit online, reload, and offline PWA cache check against `serve-preview.cjs`. |
| `publish-handbook.py` | Validates `docs/progress/status.json` (`--check`) and atomically publishes the 4 allowlisted files to `~/.local/share/sudoloco/handbook`. |
| `mesh/test_mesh.py`, `mesh/test_cloud.py`, `mesh/test_grokbot.py`, `mesh/test_transfer.py` | Python `unittest` suites for the mesh CLI, Oracle/Azure adapters, Grok Bot helper, and transfer CLI (`cd scripts/mesh && python3 -m unittest`). |
| `mesh/blob/test_ledger.py`, `mesh/blob/test_native.py` | Python `unittest` suites for the native `iroh-blobs` SQLite ledger and launcher (`python3 -m unittest discover -s scripts/mesh/blob -p 'test_*.py'`; not yet in CI). |

## Local Preview & Dev Helpers

| Script | Purpose |
| :--- | :--- |
| `serve-preview.cjs` | Serves one immutable `dist/web/` snapshot on loopback (`http://127.0.0.1:18765/` by default). Restart after rebuilding. |
| `mac-test-host.sh` | Unprivileged macOS LaunchAgent (`dev.sudoloco.mac-test`) pairing test host (`start\|status\|qr\|stop`, disarmed, `~/.local/share/sudoloco-mac-test`). |
| `build-fingerprint.sh` | Linux dev-only compile and fail-closed smoke check for `crates/pam-helper/fingerprint.c` into `target/local-auth/fingerprint`. |
| `render-media.sh` | Generates `docs/images/showcase-hero.png`, `docs/images/demo-preview.gif`, and `docs/media/sudoloco-launch.mp4` using `rsvg-convert` and `ffmpeg`. |
| `mesh/mesh.py` | Mesh preview CLI: plan with a local agent adapter, submit as owner, or run one signed SHA-256 task on a node. |
| `mesh/opencode_codex.py` | Loopback OpenCode provider backed by the local Codex CLI (`mesh.py --agent opencode-codex`). |
| `mesh/transfer.py` | Send or receive one approved public test artifact through the mesh coordinator relay. |
| `mesh/grokbot.py` | Manual copy-paste Grok Bot JSON SHA-256 bridge (see `scripts/mesh/GROKBOT.md`). |
| `mesh/azure_job.py`, `mesh/oracle_job.py` | Opt-in temporary Azure Container Apps / Oracle E2 Micro one-shot SHA-256 node previews. |
| `mesh/pair-machine.py` | Loopback pairing preview intended behind a trusted Tailscale Serve proxy (`SUDOLOCO_MESH_URL`, `SUDOLOCO_VOLUMES_URL`). |
| `mesh/blob/Cargo.toml`, `mesh/blob/run.py`, `mesh/blob/review.py`, `mesh/blob/ledger.py` | Standalone native `iroh-blobs` loopback transfer crate, trusted local launcher, reviewer prompt helper, and SQLite single-use ledger (`cd scripts/mesh/blob && cargo test`). |

## Broken / Deprecated Scripts (Pending Cleanup After `site/` Extraction)

These scripts still resolve dependencies from the removed `site/` directory and fail until re-homed or retired (tracked in [docs/IMPROVEMENTS.md](../docs/IMPROVEMENTS.md)):

| Script | Status | Root Cause |
| :--- | :--- | :--- |
| `scripts/mesh-review-test.mjs` | **Broken** | Line 7 calls `createRequire(new URL("../site/package.json", ...))` for `playwright` and `qrcode`. Also blocks `scripts/mesh-phone-check.mjs` and `scripts/mesh-transfer-check.mjs`, which import it. |
| `scripts/mesh/install-pair.py` | **Broken** | Lines 8–9 invoke `site/node_modules/.bin/esbuild` to bundle `invite-qr.cjs` for the local pairing LaunchAgent. |
| `scripts/mesh/checkphone.cjs` | **Broken** | Line 12 calls `createRequire(resolve(__dirname, "../../site/package.json"))` for `playwright` and `qrcode`. |
| `scripts/mesh/blob/guest.mjs` | **Broken** | Line 8 calls `createRequire(new URL("../../../site/package.json", ...))` for `playwright` (breaks `scripts/mesh/blob/run.py --guest-assets`). |

# Scripts map

Small entrypoints and harnesses used to install, build, verify and preview
SudoLoco. Existing paths are stable; this is a map, not a new layout. See
[`scripts/mesh/README.md`](mesh/README.md) and
[`scripts/mesh/blob/README.md`](mesh/blob/README.md) for the mesh preview and
native blob preview details.

## Production Install / Build

| Script | Purpose |
| --- | --- |
| `setup.sh` | Guided setup: prerequisite check, PWA build, VAPID key generation, optional Worker deploy, then `install.sh`. Supports `--dry-run`, `--skip-deploy`, `--with-deadbolt`. |
| `install.sh` | Install Linux binaries, systemd units and PAM integration. Supports `--dry-run`, `--with-deadbolt`, `--prefix`, `--user`. |
| `uninstall.sh` | Remove the Linux PAM hook, units and binaries. Supports `--dry-run`, `--purge`, `--prefix`, `--user`. |
| `build-web.sh` | Build the Rune/iroh WASM PWA into `dist/web/` (`--dev`, `--opt`, `--out DIR`, `--serve`). |
| `stage-mesh-phone.py` | Stage a `build-web.sh` release for the mesh Worker `/app/` route. |
| `get-casket.sh` | Fetch the pinned released Casket runner into `target/tools/`. |
| `casket-build.py` | Build locked desktop binaries offline in Casket; calls `casket-host.sh` inside the sandbox. |
| `casket-host.sh` | Inner offline Cargo build step invoked by `casket-build.py`. |
| `package-mac.sh` | Sign, self-test and package the macOS app as `.pkg`, `.zip` and `SHA256SUMS`. |

## Verification & Test Harnesses

| Script | Purpose |
| --- | --- |
| `verify.sh` | End-to-end local verification suite (Rust tests, clippy, WASM build, headless UI renders, Node tests, Worker checks, installer dry-runs). |
| `check-anomaly-pins.py` | CI check for exact Anomaly `rune`/`psychoscript` revisions and the `wasm-bindgen` pin. |
| `browser-bridge.test.mjs` | Node tests for `crates/app/web/bridge.js`. |
| `push-frame.test.mjs` | Web Push `aes128gcm` frame encryption/decryption test. |
| `notification-runtime.test.mjs` | Service worker notification runtime tests. |
| `sandbox-results.test.mjs` | Worker sandbox result-handling tests. |
| `audit-notifications.mjs` | Diagnostic notification audit using fake same-origin window clients; no network or real push delivery. |
| `check-widget.sh` | Isolated desktop widget helper verification with a temporary identity and directory. |
| `test-mac-host.py` | Exercise a disposable unprivileged macOS host profile. |
| `test-mac-pam.c` | Unprivileged PAM module smoke-test source (no `sudo` or PAM policy changes). |
| `app-lock-browser.cjs` | Playwright/Chromium virtual-authenticator check for App Lock modes. |
| `pwa-mac-pair.cjs` | Playwright pairing check against a disposable local host and virtual authenticator. |
| `pwa-smoke.cjs` | Playwright Chromium/WebKit online, reload and offline PWA smoke test. |
| `mesh-review-test.mjs` | Loopback Worker fixture/helper shared by the mesh browser checks. |
| `mesh-phone-check.mjs` | Loopback Worker check for phone pairing, PWA caching and task activity. |
| `mesh-transfer-check.mjs` | Loopback Worker check for the approved artifact transfer/paste path. |
| `publish-handbook.py` | Validate `docs/progress/status.json` (`--check`) and publish the local progress handbook. |
| `mesh/test_mesh.py`, `mesh/test_cloud.py`, `mesh/test_grokbot.py`, `mesh/test_transfer.py` | Python unit tests for the mesh adapter, cloud helpers, Grokbot bridge and transfer CLI. Run `python3 -m unittest -v` in `scripts/mesh`. |
| `mesh/checkphone.cjs` | Private single-enrollment Playwright proof for phone pairing against the preview coordinator (`SUDOLOCO_MESH_URL`, `SUDOLOCO_VOLUMES_URL`). |
| `mesh/blob/test_ledger.py`, `mesh/blob/test_native.py` | Python tests for the single-use blob ledger and native transfer launcher. |
| `mesh/blob/guest.mjs` | Disposable in-process Chromium guest used by the blob receiver test. |

## Local Preview / Dev

| Script | Purpose |
| --- | --- |
| `serve-preview.cjs` | Serve one immutable `dist/web` build locally on loopback (default port 18765). |
| `build-fingerprint.sh` | Development-only compile and fail-closed smoke check of the PAM fingerprint helper in `target/local-auth/`. |
| `render-media.sh` | Generate showcase hero, demo GIF and launch MP4 from docs screenshots using `rsvg-convert` and `ffmpeg`. |
| `mesh/mesh.py` | Mesh preview CLI: plan with a local agent adapter, submit as owner, or run one signed hash task on a node. |
| `mesh/opencode_codex.py` | One-request loopback OpenCode provider backed by the signed-in Codex CLI (used by `mesh.py --agent opencode-codex`). |
| `mesh/transfer.py` | Send or receive one approved public test artifact through the coordinator relay. |
| `mesh/grokbot.py` | Manual Grok Bot chat bridge; pair with `mesh/GROKBOT.md`. |
| `mesh/azure_job.py` | Opt-in temporary Azure Container Apps hash-node preview/run helper. |
| `mesh/oracle_job.py` | Opt-in temporary Oracle E2 Micro hash-node preview/run helper. |
| `mesh/pair-machine.py` | Loopback pairing preview behind a trusted Tailscale Serve proxy (`SUDOLOCO_MESH_URL`, `SUDOLOCO_VOLUMES_URL`). |
| `mesh/install-pair.py` | Stage `pair-machine.py` and its macOS LaunchAgent for the local pairing preview. |
| `mesh/blob/run.py` | Trusted local launcher for the single-use native iroh blob preview. |
| `mesh/blob/review.py` | Request reviewer authorization for one exact local blob transfer. |
| `mesh/blob/ledger.py` | SQLite single-use reservation/receipt library for the blob launcher. |
| `mesh/blob/` Rust crate | `src/main.rs`, `src/policy.rs`, `src/policy.psy` and `Cargo.toml` for the native blob endpoints; build/test from that directory. |

> **Status:** Point-in-time audit snapshot (superseded by live register in [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md)).
>
> **2026-12-18 Reconciliation (commit `11cae31`):** Historical tables below preserve pre-rebrand crate names (`sudo-touch-*`, now `sudoloco-*` / `loco`) and pre-extraction `site/` references as recorded on 2026-12-17. **Fixed since this snapshot:** `worker/mesh/volumes/package-lock.json` added; real confined `psychoscript@0.20.0` VM evaluation wired into `worker/mesh/src/policy.mjs`; the 3 `rustc` compiler warnings cleared; `user-scalable=no` removed from `crates/app/web/index.html`; Rune headless reduced-motion and Tab/Return keyboard tests added; `site/` extracted out of this repo; `scripts/check-anomaly-pins.py` and `wasm-pwa-build` wired into CI. **Still open at `11cae31`:** `crates/app/web/bridge.js:1432-1439` exports `reviewHistory`/`reviewProgress`/`reviewBudget`/`reviewTopology` (and aliases), but Rust `crates/app/src/bridge.rs` still never binds or calls them; `psychoscript` remains split across `0.5.1` (Rust) vs `0.20.0` (JS); Playwright PWA smoke and `wasm-bindgen-test` remain omitted from CI; and 11 clippy warnings remain active. See [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md).

# Anomaly tech-stack audit

- **Date:** 2026-12-17
- **Verifier:** Independent Verifier 2
- **Tree:** HEAD `5cc9c515fb6c80f3f31d446b314b6c80bb5ad6d9` plus pre-existing uncommitted mesh/status work (35 entries)
- **Scope:** Rune/Blood/Web WASM/PWA shell and PsychoScript. No source or `docs/progress/status.json` changes were made.

## 1. Pinned Anomaly revisions (verified from manifests and lockfiles)

| Component | Pin in repo | Verified lockfile / notes |
|---|---|---|
| Rune | `rune`, `rune-kit`, `rune-theme-opencode` in `Cargo.toml:24-26`; `rune-knobs`, `rune-psychoscript`, plus all `[patch.crates-io]` entries in `crates/app/Cargo.toml:15-16` and `Cargo.toml:47-55` point to `anomalyco/rune` rev `27dc9cad7d3b3ec0ea54505e199dad75983a7374` | Root `Cargo.lock` has 31 `anomalyco/rune` git entries, all at the same rev; no competing Rune git source in the root workspace. |
| PsychoScript (Rust) | `anomalyco/psychoscript` rev `7d682a3275adadeb48cf32629fc6f0649ac9a8bc` in `Cargo.toml:21`; same pin in `scripts/mesh/blob/Cargo.toml:13` | `Cargo.lock:4661-4663` resolves package version `0.5.1` at that rev. |
| PsychoScript (JS) | `worker/mesh/volumes/package.json:12` declares `"psychoscript": "0.20.0"` | **No `worker/mesh/volumes/package-lock.json` exists**; version is range/string-pinned only. Used by `volumes/machine.mjs` and `volumes/session.mjs`. |
| wasm-bindgen | `wasm-bindgen = "=0.2.130"` in `Cargo.toml:29`, `wasm-bindgen-futures 0.4`, `web-sys 0.3`, `js-sys 0.3` | `Cargo.lock`: `wasm-bindgen 0.2.130`, `wasm-bindgen-futures 0.4.80`, `web-sys 0.3.107`. `scripts/build-web.sh:50-55` rejects a mismatched CLI. |
| Separate site workspace (outside root workspace) | `site/Cargo.toml` pins Rune rev `525025527ba1b763aca171e4e9e63688216c32eb` and `anomaly-rune-ui` rev `ee0669a95ad3e6a4afae61934ee1aa3425783f72` | Not built or tested by root `cargo test --workspace`; tracked separately here as pin drift risk. |

## 2. Rust workspace and related test health

Command run from repo root:

```sh
cargo test --workspace --no-fail-fast
```

**Result: exit 0 — 344 passed, 0 failed, 0 ignored** (11 test binaries + 5 zero-test doc-test suites).

| Target | Passed |
|---|---:|
| `sudo-touch-agent` bin | 98 |
| `sudo-touch-app` lib | 90 |
| `sudo-touch-pam` bin | 19 |
| `sudo-touch-policy` lib | 5 |
| `sudo-touch-protocol` lib | 8 |
| `sudo-touchd` lib | 120 |
| `sudo-touchd` bin | 1 |
| `sudoloco-ios-preview` lib | 3 |
| `headless_preview`, `bench_sudoloco`, `sudoloco-card` | 0 each |
| All doc-tests | 0 |

**Compiler warnings (3 diagnostics, 0 errors):**
- `crates/app/src/state.rs:64` — variant `PairTarget::Device` is never constructed.
- `crates/agent/src/pty.rs:62` — deprecated `tokio::io::unix::AsyncFd::new` (use `AsyncFd::register`).
- `ios/Cargo.toml:12` — unused dependency `sudo-touch-app`.

**Related Node verification:**
- `cd worker/mesh && node --test test/*.test.mjs` — **146 passed, 0 failed** (includes real local workerd/router tests).
- Policy subset `test/policy.test.mjs` — **25 passed, 0 failed**.

**Not verified in this environment:** no `rustup`, `wasm-bindgen`, `blood`, or `bjq` binary is installed; no WASM artifact exists under `target/`. The release PWA/WASM build was therefore not reproduced here.

## 3. Compliance

### rune-blood-web contract

- **App shell (compliant):** full-window Rune app via `rune::App::new(spec).init(...).run()` with `#[wasm_bindgen(start)]` in `crates/app/src/lib.rs:34-56`; `cdylib`+`rlib` in `crates/app/Cargo.toml:8-9`; theme/fonts from `rune_theme_opencode` (`lib.rs:39-40`).
- **Keyed elements (compliant, broad coverage):** stable `.key(...)` usage across header, cards, rows, sheets, dialogs, draft editors and toggles, e.g. `crates/app/src/ui.rs`, `ui/devices.rs`, `ui/dashboard.rs`, `ui/notice.rs`. Draft ownership and focus retention are explicitly keyed (`ui.rs:1499`, `tasks.rs` draft/task keys).
- **Headless Rune tests (strong, incomplete):** 14 `Runtime::new` constructions across the app; tests call `frame`, `find`, `presented`, pointer/touch/click, swipe and geometry assertions (e.g. `ui.rs:3295-4235`, `tasks.rs:512-650`, `state.rs:2823-3560`, `ui/arrival.rs:78`). Pairing tests cover card animation/sip poses, keyboard-resized layout, QR/paste state and invalid inputs; native tests do not drive real camera or Face ID.
- **Reduced motion (implemented, not automated):** `cx.is_reduced_motion()` gates splash/entrance/safe/notice/pour/peek motion (`ui.rs:79,94,105,116,118,141,183`; `ui/peek.rs`; `ui/safe.rs`); web status CSS and bridge respect `prefers-reduced-motion` (`web/index.html:74-87`, `web/bridge.js:809`). No headless test found that asserts the reduced-motion branches; browser record in `docs/TASKS-PWA.md` says it was checked separately, not in CI.
- **Keyboard/pointer/a11y paths (partial):** pointer/touch/click paths are exercised heavily; semantic roles/labels/checked/disabled are used extensively. Keyboard coverage is limited to geometry (`pairing_link_fits_when_the_keyboard_resizes_the_window`, `ui.rs:3468`); no test dispatches Tab/focus/keyboard activation through the headless runtime, and no actionable-mirror test was found.
- **PWA / offline shell (implemented, release verification gap):** manifest has id/start/scope/display/icons; SW caches a version-hashed shell (`scripts/build-web.sh:141-156` replaces `sudoloco-v0.2.2` with a content digest and injects wasm-bindgen snippets), rotates old `sudoloco-*` caches on activate, skips `/api/*` and `/v1/*` (`web/sw.js:72-85`), and handles blind push wakes/badges. `scripts/pwa-smoke.cjs` tests online/reload/offline with cache identity and `scripts/mesh-phone-check.mjs` asserts `/app/app_bg.wasm` is cached and `/v1/` is not. However neither script is in `.github/workflows/ci.yml` or `scripts/verify.sh`; CI only runs native `cargo test` and `worker` vitest.
- **Shell caveats vs skill:** `web/index.html:6` sets `maximum-scale=1,user-scalable=no` (skill says keep zoom available); manifest `orientation: "portrait"`; default `id: "/sudo-touch/"` is not the same base as `scope: "./"` (preview staging rewrites scopes to `/app/`); release build does not request Rune `--dual-gpu`, and no test exercises `?renderer=webgl` vs `?renderer=webgpu` or `data-rune-cpu` fallback events.
- **Blood boundary (no false claim):** SudoLoco does not use Blood syntax or a Blood compiler; the PWA is Rust/Rune + wasm-bindgen + hand-written JS shell. Per the skill, the pinned Blood snapshot has native CLI utilities only and no compiler/browser ABI; no Blood language integration is expected or present. The manifest checker could not run because `bjq` is absent (`check-manifest.sh` reports `Blood bjq is required`).

### PsychoScript `ForbiddenAutoAllow` invariants

- **Rust enforcement (compliant, defense in depth):** `crates/policy/src/lib.rs` forbids unsafe, bounds execution (`150 ms`, `4 MiB` heap, `32 KiB` output), rejects empty/over-8192-byte source, and `validate_policy` smoke-runs both hooks in the sandbox. `evaluate_sudo_policy` maps `allow`, `bypass`, `skip_auth`, `auto_approve` to `PolicyError::ForbiddenAutoAllow` (`lib.rs:179-186`) and fails closed on unknown decisions. Daemon decision handling logs and enforces Face ID on `ForbiddenAutoAllow` (`crates/daemon/src/decision.rs:574-584`); app dry-run surfaces the block cleanly (`state.rs:3076-3088`). Tests cover `allow` rejection, timeout termination and gate suspend/resume (`policy` 5/5; daemon policy test).
- **Worker JS validation (partial parity):** `worker/mesh/src/policy.mjs:356-386` `validatePsychoScriptPolicy` enforces size/non-empty/null-byte, hook definition, forbidden outcome strings/tokens and forbidden host globals via a scanner. Tests pass (25/25 in policy suite), but this is **static validation only**, not execution in the pinned PsychoScript runtime.
- **Verified parity gaps (reproduced):**
  - `validatePsychoScriptPolicy('function evaluateSudo(ctx) { return "al" + "low"; }')` returns `{ valid: true, reason: 'ok' }`; Rust executes the hook and maps the computed `allow` to `ForbiddenAutoAllow`/invalid.
  - `validatePsychoScriptPolicy('function evaluateSudo(ctx) { return 123; }')` returns `{ valid: true, reason: 'ok' }`; Rust `validate_policy` rejects a non-string/unknown hook result.
  - The reverse false positive exists: an unused identifier `const allow = 1` in otherwise valid code is rejected by the JS regex token check (`forbidden-auto-allow`).
  - JS volumes run `psychoscript` **0.20.0**, while Rust policy uses the git rev resolving to **0.5.1**; there is no shared fixture/version parity test between them.
- **Boundary clarification:** `evaluatePolicy` in `worker/mesh/src/policy.mjs` intentionally has declarative `allow` decisions for mesh capabilities. That is separate from user sudo PsychoScript auto-allow and must not be weakened when tightening parity checks.

## 4. Concrete gaps and top 5 prioritized improvements

1. **Make PsychoScript runtime parity real (highest security priority).**
   Unify the Rust pin (`7d682a…`, lockfile `0.5.1`) and JS `worker/mesh/volumes` dependency (`0.20.0`), add a lockfile for `volumes`, and replace/augment `validatePsychoScriptPolicy` with execution in a bounded PsychoScript runtime (or an isomorphic validator) plus shared fixtures for computed `allow`, wrong return types, disallowed globals, unused-token false positives and hook outputs. Keep `ForbiddenAutoAllow` as a fail-closed result in both paths.

2. **Wire new mesh endpoints into the coordinator and Rune UI.**
   `index.mjs` currently imports only `history.mjs`/`planner.mjs` and routes `/v1/workflows/:id/{history,progress,cancellations}`; modules for topology/attestation, budgets, governance, checkpoints, speculative branches, streams and relay admission are tested in isolation but not routed. `bridge.js` never calls `history|progress|cancellations`; `Page::History` renders `w.events` from the workflow snapshot rather than redacted/chained history. Add authenticated routes for topology, budgets and the history/progress/cancellations endpoints, then reuse the existing Rune dashboard/section/card patterns to render topology, budget state and signed/redacted history, with mesh-phone and headless Rune tests.

3. **Gate the WASM/PWA release in CI, not only native crates.**
   Add a CI job that installs `wasm32-unknown-unknown` and `wasm-bindgen-cli 0.2.130` matching `Cargo.lock`, runs `scripts/build-web.sh --opt` (and a release build), asserts shell/snippets/wasm MIME and cache manifest, and runs `scripts/pwa-smoke.cjs` with Chromium+WebKit online/reload/offline plus `mesh-phone-check.mjs` against a disposable Worker. Exercise both `?renderer=webgl` and `?renderer=webgpu` and record `data-rune-cpu`/fallback behavior. This audit could not run the build locally because the toolchain is absent.

4. **Complete the rune-blood-web interaction and shell test matrix.**
   Add headless `Runtime::new` tests for reduced motion (settled frame with no entrance animation), keyboard focus/Tab/Return/on_submit paths and actionable/a11y mirror behavior, then run the existing Playwright smoke at 320/390/1280 widths in dark and reduced-motion modes. Remove `maximum-scale=1,user-scalable=no` so zoom remains available, and verify manifest id/scope/orientation plus staged `/app/` identity across upgrades.

5. **Keep Anomaly pins and build hygiene enforceable.**
   Document and test the separate `site/` Rune/`anomaly-rune-ui` pins versus the root Rune pin, add a CI check that all `anomalyco/*` lockfile sources match the intended revisions (and run `cargo test --workspace --locked`), and clear the 3 Rust compiler warnings so `cargo clippy --workspace --all-targets -- -D warnings` / `scripts/verify.sh` can remain green.

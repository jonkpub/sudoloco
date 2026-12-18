> **Status:** Point-in-time audit snapshot (superseded by live register in [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md)).
>
> **2026-12-18 Reconciliation (commit `11cae31`):** This 2026-12-17 snapshot predates the workspace rebrand (`sudo-touchd` → `sudoloco-daemon`/`loco`, `sudo-touch-agent` → `sudoloco-agent`, `sudo-touch-app` → `sudoloco-app`, `sudo-touch-pam` → `sudoloco-pam`, `sudo-touch-policy` → `sudoloco-policy`, `sudo-touch-protocol` → `sudoloco-protocol`) and extraction of `site/`. **All 11 active clippy warnings** (2 in `sudoloco-daemon`, 9 in `sudoloco-agent`) **remain unfixed** at `11cae31`, causing `scripts/verify.sh` step 3/7 (`cargo clippy --workspace --all-targets -- -D warnings`) to fail while `.github/workflows/ci.yml` still omits clippy and `[workspace.lints]` / `clippy.toml` remain absent. See [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md).

# Clippy and unsafe-code audit

- **Date:** 2026-12-17
- **Scope:** Rust workspace (`crates/*`, `ios`) on HEAD `5cc9c51` plus pre-existing working-tree changes (including concurrent Worker 1 edits in `crates/app`).
- **Commands:** `cargo clippy --workspace --all-targets` (clippy 0.1.100, cargo 1.100.1), `python3 scripts/check-anomaly-pins.py`.
- **Changes made:** none to Rust sources or `docs/progress/status.json`; this file only.

## 1. Clippy result

`cargo clippy --workspace --all-targets` **exited 0**, with **0 errors** and **11 unique warnings** (15 warning lines including per-target summaries):

| Crate / target | Count | Warning |
|---|---:|---|
| `sudo-touchd` (lib) | 2 | `collapsible_if` at `crates/daemon/src/agent.rs:424`; `too_many_arguments` (8/7) at `crates/daemon/src/iroh_node.rs:1278` |
| `sudo-touch-agent` (bin) | 9 | `collapsible_if` at `crates/agent/src/hyprland.rs:189`, `:194`, `crates/agent/src/stream.rs:293` and `:294`; `unnecessary_mut_passed` (`&mut size(...)` to `libc::openpty`) at `crates/agent/src/pty.rs:30`; dead code at `crates/agent/src/stream.rs:311` (`gate_frame`), `:686` (`pump_native_with_provider`), `:1108` (`pump_voxl_with_provider`), `:1200` (`StreamManager::start_with_provider`) |

No warnings in `sudo-touch-protocol`, `sudo-touch-policy`, `sudo-touch-app`, `sudo-touch-pam`, `sudoloco-ios-preview`, or the extra binaries (`headless_preview`, `bench_sudoloco`, `sudoloco-card`). Note: the host-target clippy run does not compile wasm-only `cfg(target_arch = "wasm32")` code in `crates/app`.

Existing lint suppressions: four `#[allow(clippy::too_many_arguments)]` sites (`crates/agent/src/notify.rs:160`, `crates/app/src/bridge.rs:259`, `crates/daemon/src/iroh_node.rs:1138`, `crates/daemon/src/stream.rs:109`). No `clippy.toml`, `.clippy.toml`, `[workspace.lints]`, or crate lint tables exist, so the strict Anomaly clippy lints are **not enabled**: `await_holding_lock`, `dbg_macro`, `let_underscore_must_use`, `unwrap_used`, `expect_used` are absent from every manifest and CI (`.github/workflows/ci.yml` runs only `cargo test --workspace --locked`, no clippy step).

## 2. Anomaly-stack Core Convention #1 audit

| Crate | `forbid(unsafe_code)` | Unsafe code | Assessment |
|---|---|---|---|
| `crates/protocol` | Yes (`src/lib.rs:1`) | None | Compliant |
| `crates/policy` | Yes (`src/lib.rs:1`) | None | Compliant |
| `crates/app` | Yes (`src/lib.rs:18`, `src/bin/headless_preview.rs:12`); `build.rs` has none but no forbid | None | Compliant |
| `crates/daemon` | **No** | None (`grep` finds zero `unsafe` tokens) | Zero unsafe today; should add crate-level forbid as guardrail |
| `crates/agent` | **No** | `pty.rs` (5), `shell.rs` (2) | Justified POSIX PTY/process-group FFI; add module-scoped lint justification |
| `crates/pam-helper` | **No** | 3 test-only `unsafe` blocks (`src/main.rs:436,449,483`) | Production code safe; test env mutations lack SAFETY comments |
| `ios` | **No** | `#[unsafe(no_mangle)]` at `src/lib.rs:23` | Justified C-ABI export; undocumented and unguarded |

- **`await_holding_lock`:** Not enabled. Manual scan of every `.lock()` site in `crates/` (134 production/test lock calls across daemon, policy, pam-helper; no `std::sync::RwLock`) found no guard held across `.await`; guards are temporaries or scoped blocks, and the async `tokio::sync::RwLock` uses in agent await the lock call itself. Enabling the lint would make this an enforced invariant.
- **`dbg_macro`:** No `dbg!`, `todo!`, or `unimplemented!` occurrences in `crates/` or `ios/`.
- **`let_underscore_must_use` / `unwrap_used` / `expect_used`:** Not configured. Production code relies heavily on `.lock().unwrap()`; enabling `unwrap_used`/`expect_used` will require a cleanup pass or targeted allows in tests.
- **Pinned revisions:** `scripts/check-anomaly-pins.py` exits 0: 31 `anomalyco/rune` crates at rev `27dc9cad7d3b3ec0ea54505e199dad75983a7374`, 1 `psychoscript` crate at rev `7d682a3275adadeb48cf32629fc6f0649ac9a8bc`, and `wasm-bindgen 0.2.130` matching `=0.2.130`. Every workspace `[dependencies]` git spec in `Cargo.toml`, `crates/app/Cargo.toml`, and `scripts/mesh/blob/Cargo.toml` uses an exact 40-char `rev` (no branch/tag). Separate out-of-workspace `site/Cargo.toml` still pins a different Rune rev (`525025527ba1b763aca171e4e9e63688216c32eb`) and `anomaly-rune-ui` `ee0669a95ad3e6a4afae61934ee1aa3425783f72`; acceptable only because `site` is not a workspace member, but worth tracking for pin drift.

## 3. Unsafe block verification

`grep -rn "unsafe" crates/ ios/ --include='*.rs'` yields (excluding the non-code log string at `crates/agent/src/stream.rs:2479`):

1. **`crates/agent/src/pty.rs`** — lines 24, 39, 54, 65, 70.
   - `openpty`, `fcntl`, `pre_exec` (`setsid` + `TIOCSCTTY`), `AsyncFd::register`, `ioctl(TIOCSWINSZ)`. All are required POSIX PTY FFI with valid fd/pointer ownership and each has a preceding `SAFETY:` comment (lines 23, 38, 53, 62–64, 69). **Justified.** Minor cleanup: clippy flags `&mut size(cols, rows)` at line 30 as `unnecessary_mut_passed`.
2. **`crates/agent/src/shell.rs`** — lines 229–230 (`unsafe extern "C" { fn killpg(...) }` and call during cancellation).
   - Justified process-group kill for a dedicated `cmd.process_group(0)` child (`shell.rs:119`); covered by a `SAFETY:` comment (lines 227–228) noting the child is unreaped so the PID cannot be recycled. **Justified**, but `libc` is already a dependency — use `libc::killpg` instead of re-declaring the C symbol.
3. **`crates/pam-helper/src/main.rs`** — lines 436, 449, 483 (test module only).
   - Edition-2024 `std::env::set_var`/`remove_var` in tests, guarded by the test `ENV_LOCK` mutex (`let _guard = ENV_LOCK.lock().unwrap()`). **Justified in context, undocumented:** zero `SAFETY:` comments exist in this file. Add per-block `SAFETY: ENV_LOCK serializes process env mutation across tests` comments.
4. **`ios/src/lib.rs:23`** — `#[unsafe(no_mangle)] pub extern "C" fn sudoloco_preview_create_view`.
   - Required edition-2024 unsafe attribute for the iOS simulator FFI export used by `rune::ios::view_app`. **Justified**, but undocumented and not constrained by `forbid(unsafe_code)`.

## 4. Remaining improvements (recommended, not applied)

1. Add `[workspace.lints.rust] unsafe_code = "forbid"` plus `[workspace.lints.clippy] await_holding_lock = "warn"`, `dbg_macro = "warn"`, `let_underscore_must_use = "warn"` (and opt in with `[lints] workspace = true` per crate). For `agent`, `pam-helper`, and `ios`, use item/module-scoped `#[allow(unsafe_code)]` with explicit SAFETY rationale rather than disabling at crate level.
2. Add a `cargo clippy --workspace --all-targets -- -D warnings` (or at least clippy with the configured lints) step to CI; it currently runs tests only.
3. Clear the 11 clippy warnings: collapse the five nested `if`s, remove `mut` at `pty.rs:30`, allow or refactor `complete_pairing`'s 8 arguments, and mark/remove the four unused `stream.rs` functions (likely test/protocol-path remnants).
4. Document the three test env-mutation `unsafe` blocks in `pam-helper` and the `#[unsafe(no_mangle)]` export in `ios` with SAFETY comments; switch `shell.rs` to `libc::killpg`.
5. Schedule a `let_underscore_must_use` / `unwrap_used` / `expect_used` rollout, at least excluding test code, and reconcile or explicitly retire the separate `site/` Rune pin.

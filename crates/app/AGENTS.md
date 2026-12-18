# `crates/app` Agent Guide (`sudoloco-app` Rune WASM PWA)

Single-codebase Rune UI (`wasm32-unknown-unknown` PWA + native `headless_preview`) plus the browser shell in `crates/app/web/`. `#![forbid(unsafe_code)]` applies to `src/lib.rs` and `src/bin/headless_preview.rs`.

## Build, Targeted Tests & Headless Preview

```bash
# Fast dev WASM build into dist/web/ (honors CARGO_TARGET_DIR; add --opt for release, --serve for localhost:8000)
CARGO_TARGET_DIR=... ./scripts/build-web.sh --dev

# Rust state/UI unit tests (native target)
CARGO_PROFILE_DEV_DEBUG=0 cargo test -p sudoloco-app <filter>

# Headless Rune PNG renders (outputs to target/preview/)
cargo run -p sudoloco-app --bin headless_preview
SUDOLOCO_THEME=dark cargo run -p sudoloco-app --bin headless_preview -- --iphone activity settings

# Browser bridge, Service Worker, Web Push & sandbox tests (Node 24+)
node --test scripts/browser-bridge.test.mjs scripts/notification-runtime.test.mjs scripts/push-frame.test.mjs scripts/sandbox-results.test.mjs
```

- **macOS WASM trap:** Apple `ar`/`ranlib` can silently strip wasm objects from `ring`. `scripts/build-web.sh` auto-detects Homebrew `llvm-ar` / `clang` (or honors `AR_wasm32_unknown_unknown` / `CC_wasm32_unknown_unknown`).
- **Exact `wasm-bindgen` pin:** keep `wasm-bindgen-cli` at `0.2.130` matching `Cargo.toml` (`=0.2.130`). Set `SUDOLOCO_DESIGN_LAB=1` only when testing `--features design-lab`.

## WebKit / iOS Safari Quirks (`web/bridge.js`, `web/sw.js`)

- **Trailing-dot TLS SNI (`web/bridge.js:16`):** strip trailing FQDN dots before `fetch`/`WebSocket`; CFNetwork rejects them.
- **WebAuthn attestation fallback (`web/bridge.js:754-801`):** WebKit may omit `getPublicKey()` during registration; always preserve the CBOR `attestationObject` -> `authData` extraction fallback.
- **Standalone & Push gating (`web/bridge.js:861-869`):** keep `navigator.standalone === true` / `(display-mode: standalone)` detection and the iOS `needs-homescreen` guidance intact.
- **Camera & clipboard (`web/bridge.js:1020,1444`):** retain `jsQR.js` fallback when `BarcodeDetector` is unavailable/failing, release tracks on cancel/reduced-motion, and invoke clipboard reads synchronously inside tap gestures.
- **Service Worker (`web/sw.js`):** bypass `/api/*` (and `/v1/*` for mesh staging); preserve the `sl-unread-v1` badge store and cache-name rotation performed by `scripts/build-web.sh:154`.

## Pairing & Reuse Rules (`src/net_wasm.rs`, `src/ui.rs`, `src/state.rs`)

- **Reuse the existing Rune pairing sheet** (`src/ui.rs`, `src/state.rs`, `web/bridge.js`); keep host, machine, and reviewer scopes distinct and never log live invitations.
- **Pairing fingerprint invariant (`src/net_wasm.rs:1361-1418`):** live `enroll()` currently omits surfacing `pairing_fingerprint` on Step 3 (`SECURITY.md` Invariant #8). Any pairing work must preserve or restore canonical P-256 fingerprint comparison with the host.
- Report virtual-authenticator / Playwright checks separately from physical iPhone verification.

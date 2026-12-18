# Mac Preview & Direct-Pairing Verification Guide

> **Maturity: 🟡 In Progress / Preview Runbook**
> Local macOS workflow for checking the Rune WASM PWA, the sample-data iOS preview target ([ios/README.md](../ios/README.md)), and an isolated user-mode `loco` test host (`scripts/mac-test-host.sh`). **None of these macOS checks run in CI yet**, and full physical iPhone acceptance remains open in [DEVICE-CHECK.md](DEVICE-CHECK.md).

For canonical build commands and workspace test filters, see [HACKING.md](../HACKING.md) and [crates/app/AGENTS.md](../crates/app/AGENTS.md).

---

## 1. Current Preview & Local Check Commands (Apple Silicon)

### Native iOS Sample Preview (🔴 Sample Data Only)

Build the unsigned Debug XCFramework and Xcode project for Simulator (or both ARM64 iOS + Simulator with `--target all`):

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 bash ios/build-preview.sh --target all
cargo test --locked -p sudoloco-ios-preview -p sudoloco-app --features sudoloco-app/design-lab --lib --no-fail-fast
```

Note: `ios/project.yml` disables `ENABLE_DEBUG_DYLIB` and sets an 8 MiB main stack (`-Wl,-stack_size,0x800000`) for Debug physical-iOS builds so unoptimized Naga shader initialization does not overflow the 1 MiB iOS main-thread stack. See [ios/README.md](../ios/README.md) for signing and `headless_preview` details.

### Private Local PWA Preview (Static Assets Only)

Serves only static `dist/web/` assets (no Worker or live host). Replace `host.example.ts.net` with your private Tailnet hostname when testing over HTTPS:

```sh
# 1. Build release WASM PWA (without Design Lab)
CARGO_PROFILE_RELEASE_LTO=false bash scripts/build-web.sh

# 2. Serve dist/web on loopback port 18765 for this login session
launchctl submit -l dev.sudoloco.webpreview -e "$PWD/.git/preview-errors" -- \
  "$(which node)" "$PWD/scripts/serve-preview.cjs"
tailscale serve --bg --https=8443 http://127.0.0.1:18765

# 3. Smoke-test online, same-tab offline reload, and fresh offline launch
#    (Requires full Chromium + WebKit Playwright browsers; the lightweight
#    Chromium headless shell crashes when the service worker calls BadgeService.)
PWA_URL="https://host.example.ts.net:8443/" node scripts/pwa-smoke.cjs webkit --standalone
PWA_URL="https://host.example.ts.net:8443/" node scripts/pwa-smoke.cjs chromium --standalone

# 4. Run Node bridge, notification, push-frame, and Worker suites
node --test \
  scripts/browser-bridge.test.mjs \
  scripts/notification-runtime.test.mjs \
  scripts/push-frame.test.mjs \
  scripts/sandbox-results.test.mjs
(cd worker && npm run typecheck && npm test)
```

To stop the local preview, confirm port `8443` still points to this job and tear it down:

```sh
tailscale serve status
tailscale serve --https=8443 off
launchctl remove dev.sudoloco.webpreview
```

### Isolated User-Mode Direct Pairing Host (`loco`)

`scripts/mac-test-host.sh` launches an unprivileged user-mode `loco` instance under `~/.local/share/sudoloco-mac-test` (`0700`, `SUDOLOCO_DISARMED=1`) with no PAM changes, desktop agent, screenshots, notification forwarding, or Worker — strictly for direct `iroh` pairing and presence checks. Keep generated pairing files local and do not rotate a pending QR unless a fresh card is needed:

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --locked -p sudoloco-daemon --bin loco
cargo test --locked -p sudoloco-daemon --lib
scripts/mac-test-host.sh start
scripts/mac-test-host.sh status

# Once status reports "iroh reached relay", generate a single-use pairing card
scripts/mac-test-host.sh qr
```

1. Open `~/.local/share/sudoloco-mac-test/pair.png` privately on the Mac.
2. In the installed PWA, use **Pair via QR Code**, compare the displayed host prefix with `~/.local/share/sudoloco-mac-test/confirm.txt`, create a passkey, and choose **Continue without alerts**.
3. Run `scripts/mac-test-host.sh status` to verify the paired device and passkey enrollment.
4. Stop with `scripts/mac-test-host.sh stop` (stopping preserves identity and pairing state).

---

## 2. Historical Verification Baseline (2026-12-14 Snapshot)

Recorded on Apple Silicon (XcodeGen, pinned Rune `27dc9ca`, PsychoScript `7d682a3`) with no production deployments or host PAM modifications:

- **iOS Sample UI (`sudoloco-ios-preview`):** Both unsigned Debug Simulator and Device apps linked after adding `AVFoundation.framework` and `AudioToolbox.framework`. Headless renders covered light/dark and portrait/landscape scenes (852 × 393 pt landscape with 59 pt side insets and 21 pt bottom inset). After configuring the 8 MiB Debug main stack and trusting the local developer certificate on a physical iPhone 15, the sample app launched to the fixture **Devices** screen (sample data only; no live host connection).
- **Standalone & Offline Web Shell:** `scripts/pwa-smoke.cjs` passed online launch, same-tab offline reload, and fresh offline launch in WebKit and full Chromium (standard and `--standalone` emulated modes) at `393×852`, `852×393`, and `320×568`.
- **WebAuthn ES256 Public-Key Compatibility:** Verified `crates/app/web/bridge.js` ES256 public-key export fallback (authenticator data and CBOR attestation object) via `scripts/browser-bridge.test.mjs`, `scripts/push-frame.test.mjs`, and `scripts/app-lock-browser.cjs` in standard, legacy, and `--attestation-only` virtual-authenticator modes.
- **Direct `loco` Pairing Host:** Verified `loco` relay reachability and offline QR decoding of the private pairing card at Safari camera resolution (`720 px`).
- **Remaining physical hardware verification:** Tracked in [DEVICE-CHECK.md](DEVICE-CHECK.md).

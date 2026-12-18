# SudoLoco RuneView Preview (iOS)

> **Maturity: 🔴 Incomplete / Sample-Data UI Preview Harness**
> This iOS target mounts the shared Rust Rune UI (`sudoloco-app`) inside `RuneHostView` using static sample devices only. It has **zero live `iroh`, WebAuthn/passkey, APNs/Web Push, or Keychain wiring** today, and is **not built or tested in CI** (no macOS runner in `.github/workflows/ci.yml`). Native actions operate on preview fixtures — **never enter real credentials**.

For the working phone client today, use the installed Rune WASM PWA ([docs/TASKS-PWA.md](../docs/TASKS-PWA.md), [crates/app/AGENTS.md](../crates/app/AGENTS.md)). For workspace-wide build and test commands, see [HACKING.md](../HACKING.md) and [docs/IMPROVEMENTS.md](../docs/IMPROVEMENTS.md).

---

## Simulator Build (Apple Silicon macOS)

Requires full Xcode, XcodeGen, and Rust with the ARM64 iOS Simulator target. Run from the repository root:

```sh
rustup target add aarch64-apple-ios-sim
./ios/build-preview.sh
```

`ios/build-preview.sh` locates the exact pinned `rune` checkout from `cargo metadata --locked`, copies its Swift package into `ios/Generated/RuneView/`, builds `RuneView.xcframework` for `sudoloco-ios-preview` (`ios/src/lib.rs`, `sudoloco_preview_create_view`), validates the XCFramework manifest, and runs `xcodegen generate` against `ios/project.yml` (`dev.sudoloco.preview`, `ios/Preview/Preview.swift`, `ios/Preview/Bridge.h`, and `ios/Preview/Assets.xcassets/AppIcon.appiconset/`).

Open `ios/SudoLocoPreview.xcodeproj` and choose an iPhone Simulator to launch. Delete `ios/Generated/` before rebuilding whenever the pinned `rune` revision changes in root `Cargo.toml`.

---

## Device & Simulator Unsigned Link Check

To verify unsigned ARM64 linking for both `iphoneos` and `iphonesimulator` destinations (install full Xcode and complete first launch first):

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 ./ios/build-preview.sh --target all
```

- `ios/project.yml` disables `ENABLE_DEBUG_DYLIB` and configures an 8 MiB main stack (`-Wl,-stack_size,0x800000`) for Debug physical-iOS builds so unoptimized Naga shader compilation does not overflow the default 1 MiB iOS main-thread stack.
- To run the sample preview on a physical iPhone, open `ios/SudoLocoPreview.xcodeproj`, select a local signing team, set a unique bundle identifier, and pick a trusted developer device. Regenerating with XcodeGen replaces local project settings — keep signing details out of Git. The device build still renders sample data only.

---

## Headless Tests & Platform-Independent Renders

These Rust checks run without Xcode or an iOS Simulator:

```sh
# Preview startup, device-card toggle, theme tracking, and landscape safe-area tests
cargo test --locked -p sudoloco-ios-preview

# Shared Rune UI + Design Lab tests
cargo test --locked -p sudoloco-app --features design-lab --lib

# Platform-independent iPhone portrait (dark) and landscape (light) scene renders
SUDOLOCO_THEME=dark cargo run --locked -p sudoloco-app --features design-lab --bin headless_preview -- \
  --iphone devices device_detail

SUDOLOCO_THEME=light cargo run --locked -p sudoloco-app --features design-lab --bin headless_preview -- \
  --iphone --landscape activity devices device_detail live_peek_start
```

- Landscape renders at `852 × 393` pt with `59` pt side insets and a `21` pt bottom inset, writing PNGs and element trees to `target/preview/iphone-light-landscape` (omit scene names to render all scenes; use `SUDOLOCO_THEME=dark` for night mode).
- With no theme override, the native preview follows Rune's system appearance.
- Developer Design Lab controls are session-only; enable them in private browser builds via `SUDOLOCO_DESIGN_LAB=1 bash scripts/build-web.sh` (standard web builds omit them).
- See [docs/MAC-PREVIEW-CHECK.md](../docs/MAC-PREVIEW-CHECK.md) for Mac preview verification notes and [docs/DEVICE-CHECK.md](../docs/DEVICE-CHECK.md) for physical iPhone acceptance checks.

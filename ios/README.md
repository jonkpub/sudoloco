# sudoLoco RuneView preview

This simulator target mounts the shared Rust UI using RuneHostView and starts
with sample devices. It has no live iroh client, vault, push or passkey
integration. Native actions use preview data. Never enter real credentials.

On Apple Silicon with Xcode, XcodeGen and Rust installed, run from the repo root

```sh
rustup target add aarch64-apple-ios-sim
./ios/build-preview.sh
```

The script finds the exact Rune checkout from Cargo metadata, stages its Swift
package under Generated, builds the preview XCFramework and generates the Xcode
project. Open ios/SudoLocoPreview.xcodeproj and select an iPhone simulator.
Use a clean Generated directory when updating the pinned Rune revision.

For a platform-independent render, run

```sh
SUDOLOCO_THEME=dark cargo run -p sudo-touch-app --features design-lab --bin headless_preview -- --iphone devices device_detail
```

The developer controls are session-only. Enable them in private browser builds
with SUDOLOCO_DESIGN_LAB=1. Standard web builds omit the controls.

## Device and simulator build

For an unsigned link check on both ARM64 destinations, install full Xcode,
complete first launch, and run

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 ./ios/build-preview.sh --target all
```

The default remains simulator only. The script checks the XCFramework manifest
and library paths before building. A simulator runtime is required to launch.
To run on hardware, open the generated project, select a local signing team,
set a unique bundle identifier, and select a trusted development device.
Regeneration replaces project-local settings. Keep signing details out of Git.
The device build still shows sample data.

## Headless checks

```sh
cargo test --locked -p sudoloco-ios-preview
cargo test --locked -p sudo-touch-app --features design-lab --lib
SUDOLOCO_THEME=light cargo run --locked -p sudo-touch-app --features design-lab --bin headless_preview -- --iphone --landscape activity devices device_detail live_peek_start
```

Landscape uses 852 × 393 points with 59-point side insets and a 21-point
bottom inset. Images and element trees go to
`target/preview/iphone-light-landscape`. Omit the scene names for all samples.
Use `SUDOLOCO_THEME=dark` for night mode. With no override the native view
uses Rune's current system appearance.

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

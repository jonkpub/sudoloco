# Mac preview check · 2026-12-14

Base 7c94cd3635e782951c340059e0ec3de027f22213 plus local changes on
`codex/mac-preview`. Both ShareDisk checksums passed. Apple Silicon, macOS
27.0, Xcode 27.2 (27B52), XcodeGen 2.49.0, Rust 1.99.1. Rune 27dc9ca,
PsychoScript 7d682a3. No deployments or host configuration changes.

## Sample application

- Rendered Rune examples/hello in its on scene and used its pointer sequence
  for device expansion. The initial preview test passed.
- Ran `CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 bash ios/build-preview.sh --target all`.
  Both unsigned Debug apps linked. Verified ARM64 XCFramework entries,
  iOS and iOS Simulator Mach-O platforms, SDK 27.2, minimum OS 16.0,
  portrait and both landscape orientations. Adding AVFoundation and
  AudioToolbox resolved the initial undefined audio symbols. Remaining warnings
  include RuneView Swift concurrency captures, debug unwind table size and
  skipped App Intents metadata extraction.
- Ran `cargo test --locked -p sudoloco-ios-preview -p sudo-touch-app --features sudo-touch-app/design-lab --lib --no-fail-fast`.
  All 74 shared UI and 3 preview tests passed. Coverage includes system
  appearance changes, expanding and collapsing a card, policy dry runs,
  sip sequence, refresh, tab gestures and viewer controls.
- Rendered 18 sample scenes in light and dark, portrait and landscape.
  Verified 72 image dimensions and matching element trees. Inspected selected
  scenes visually. Re-rendered both landscape setup scenes after tightening
  the dialog. At 852 × 393 the tab bar now starts at x=76 instead of x=17
  with 59-point side insets. Connect with link now ends at y=364 instead
  of y=395. The new test checks all three controls against the dialog bounds.
- The locked wasm32-unknown-unknown Design Lab library check passed.
  Node browser-bridge and push-frame tests passed 5/5. Worker typecheck and
  local Vitest passed 69/69 under Node 26.13.1 after replacing missing VAPID
  fixtures with temporary test-only keys. Host and phone bindings are absent
  in local configuration. No live push delivery was attempted.

## Physical phone and remaining work

iPhone 15, iOS 27.3, portrait, dark appearance, existing Home Screen PWA
through Mirroring. Design Lab visible. Revision unknown. Activity → Devices
showed 0 of 1 online. Tapping the card showed NO LINK and View requests.
Tapping View requests returned to Activity with Requests selected and an
empty list as expected. No paired host was online during these observations.

## Native follow-up · December 14

The iOS 27.2 runtime became available. The native build ran on an iPhone 17
simulator in Device Hub. Observed the sample banner, Devices, an expanded
Studio card and the connection illustration. Verified the light to dark theme
change, swiped up on the Live Peek handle, and used Stop to return to Devices.
Restored light portrait mode. This viewer used a mock frame.

The original native flow showed a Safari installation step. The updated
sample skips it. The software keyboard covered part of the portrait action
and hid the link field in landscape. Reproduced both, then verified the
updated compact controls on rotation. The keyboard Done key now dismisses
the keyboard without pairing. The final local checkout run passed 75 shared
Design Lab tests and one preview startup test. The earlier two additional
preview tests were in the Documents workspace and were not rerun here.

Xcode now reports Developer Mode enabled on the paired iPhone 15. Installed
Apple's public WWDR G3 intermediate certificate and verified the existing
development identity, signed the preview, and installed the update. The
profile matches the device, certificate, team and signed entitlements.
It expires December 21 at 07:25 UTC. Launch was denied by iOS with
FBSOpenApplicationErrorDomain 3. Check developer trust on the phone.
No physical native screen or real host activity has been verified.

Several Documents files were unavailable as iCloud placeholders. The build
used a local checkout of the same base under Projects. The shared UI source
is synchronized. The Documents copy of ios/src/lib.rs was unreadable, so
ios/native-onboarding.patch preserves the native startup change for that
copy. It is already applied in the local build checkout. See DEVICE-CHECK.md
for outstanding isolated live tests, including reconnect, passkeys and push.

## Follow-up on the private web build

The Documents copy of ios/src/lib.rs is now materialized and patched.
Do not apply native-onboarding.patch again. All 75 shared and 3 native
library tests passed together. The phone explicitly reported Untrusted
Developer on launch of the native sample.

The original test host was offline. The separate Mac preview runs the
release PWA without Design Lab. Its cache is sudoloco-1bc3a6d59eebbe56.
The Mac build uses LLVM ar for wasm archives and wasm-bindgen 0.2.130.
Rust warned that stripping build script debug info failed. The release
linked and the HTTPS wasm matched the build. Safari on iPhone 15 showed
the new unpaired Activity screen and the install prompt. Home Screen
installation for this origin and live acceptance remain pending.

Run these from the Projects checkout with the local tools installed.
The preview serves only static assets and has no Worker or live host.
The launchctl job lasts for this login. After logout or reboot run the
submit command again. After rebuilding, remove the job and submit again.

    PATH="$PWD/target/tools:$PATH" CARGO_PROFILE_RELEASE_LTO=false bash scripts/build-web.sh
    launchctl submit -l dev.sudoloco.webpreview -e "$PWD/.git/preview-errors" -- "$(which node)" "$PWD/scripts/serve-preview.cjs"
    tailscale serve --bg --https=8443 http://127.0.0.1:18765

With PWA_URL set to the private HTTPS root including its trailing slash,
both checks passed online and in a fresh offline page. Chromium crashed
on one earlier same-page offline navigation. That case remains open.

    export NODE_PATH="$PWD/target/tools/webqa/node_modules"
    node scripts/pwa-smoke.cjs webkit
    node scripts/pwa-smoke.cjs chromium

To stop the preview, first confirm port 8443 still points at this job.

    tailscale serve status
    tailscale serve --https=8443 off
    launchctl remove dev.sudoloco.webpreview

## Home Screen follow-up

The owner saved the PWA as “sudoloco test”. Standalone launch verification
is pending because iPhone Mirroring reported the phone in use. The original
test host still reports offline.

The lightweight Chromium headless shell stopped its renderer when the
service worker requested the unavailable BadgeService. The smoke test now
uses full Chromium in headless mode and checks a same-tab offline reload
as well as a fresh offline page. Full Chromium and WebKit passed all three
steps over private HTTPS using the same cache fingerprint. This verifies
the web shell only. No device badge delivery or pairing was exercised.

## Physical native launch after trust

The iPhone marked SudoLocoPreview verified. The original Debug build then
crashed twice at launch. The crash report located the fault in the main
thread stack guard during Naga shader initialization. With an 8 MiB main
stack and debug dylib disabled, the signed sample launched and displayed
the dark Devices screen with the sample banner, Studio and Build server.
The two online devices are fixtures. No real connection was tested.
The XcodeGen configuration scopes the fix to Debug on physical iOS.
Regenerating and building without linker overrides succeeded. LC_MAIN
reported 8388608 bytes. The private PWA endpoint still matches the build.

## Standalone display mode regression check

Rechecked the private HTTPS build in WebKit and full Chromium with normal
browser mode and with --standalone (emulates navigator.standalone).
Each mode passed online launch, same-page offline reload and fresh offline
launch. The standalone test saves captures at 393×852, 852×393 and 320×568.
Reviewed WebKit offline images at all three sizes. Connect a device appeared
with QR, link entry and submit visible. This checks rendering and cache
continuity only. iPhone Mirroring timed out and the original host was offline.

## Direct pairing on macOS

Built sudo-touchd for Apple Silicon. All 106 daemon library tests passed.
The test host reached the iroh relay. The bundled JS QR decoder read the
private pairing card offline at the same 720 px resolution used in Safari.
The test host runs under the logged-in user with a separate identity.
No PAM changes, desktop agent, screenshots, notification forwarding or
Worker. Direct pairing and device presence are the scope of this test.
The daemon uses iroh N0 discovery and relays. Keep pairing files local.

Run from the Projects checkout. The launchctl job lasts for this login.
Do not rotate a pending QR unless a fresh card is needed.

    CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --locked -p sudo-touchd
    scripts/mac-test-host.sh start
    scripts/mac-test-host.sh status
    # Once the relay is online, generate a single-use card if needed
    scripts/mac-test-host.sh qr

Open the card privately on the Mac. In the installed PWA use Pair via QR
Code. Compare the displayed prefix with confirm.txt in the same private
folder, then create a passkey. Choose Continue without alerts.
Check status for a paired device and enrolled passkey. Stop with
scripts/mac-test-host.sh stop. Stopping preserves identity and pairing
state. The Mac preview must also be running to load fresh PWA assets.

## Passkey public key compatibility

The iPhone screenshot showed registration failing at public key export.
Build sudoloco-b69f03f9910934f2 adds a fallback for ES256 using the
authenticator data or the CBOR attestation object. The pairing panel
now says “Pair this device”. The previous heading indicates cached UI.

Six bridge and push tests passed, plus Chromium app-lock runs in standard,
legacy and --attestation-only modes with virtual credentials. The private
HTTPS build passed online, offline reload and fresh offline page checks in
WebKit and full Chromium in simulated standalone mode. An immediate offline
switch could retain the previous build. In a local WebKit upgrade test,
waiting for service worker activation before relaunch preserved a storage
marker and loaded the new heading offline. Physical enrollment is pending.

# Sudoloco after dark

[Try the interactive apartment and phone demo](DESK.md).

The product page at / links to the searchable manual at /docs. Select the illustrated monitor to play six street missions or visit /after-hours for the directed chase. Edit guides.mjs for the manual, workstation.baku.js for the 3D set and neon.mjs for the app art. See the [city plan, controls and MotionBricks workflow](CITY.md).

This is the review site for Sudoloco. The Worker serves an animated film, a chapter-by-chapter companion, a screen recording and a disposable Linux guest. This package is independent of the main Cargo workspace and sudo-touch-hub. Its Cloudflare configuration has no custom domains.

## Automatic walkthrough

Opening /after-hours starts the directed chase. The six street decisions and the virtual phone tour run on their own. The film clock stops while the Linux demo runs. If the browser blocks narration, captions continue and the sound control enables the voice. Choose a mission option, use movement keys, tap the scene or select Take control to step in. Use /after-hours?manual to start at the menu. The /chapters reader advances automatically unless interrupted.

The automatic path uses the disposable guest and fictional choices only. A second device must be paired explicitly and receiving the guest display requires a separate opt-in.

## Run the review build

Use Node compatible with the pinned cf CLI (24.22+ in the 24.x line or 26.12+ in the 26.x line), a current Rust toolchain with wasm32-unknown-unknown, wasm-bindgen-cli 0.2.130 and npm. Run from site/.

```sh
npm ci
npm run build
npm run preview
```

Open http://127.0.0.1:4418/. The local Vite server includes the Cloudflare Durable Object. A plain file server cannot pair browsers. Use the deployed preview on two physical devices. A loopback address on a phone refers to the phone itself.

### Verify

In a second shell with the preview running, use the following commands. Install Playwright Chromium and WebKit if they are absent.

```sh
cargo test --locked
npm test
node home.test.mjs
node walkthrough.test.mjs http://127.0.0.1:4418 webkit
node desk.test.mjs http://127.0.0.1:4418 webkit
node film-pair.test.mjs
node route.test.cjs
npm run test:pair
node pair.test.mjs http://127.0.0.1:4418 webkit
(cd public/linux && shasum -a 256 -c SHA256SUMS)
bash preview.sh
```

The last command checks the Cloudflare build and refuses a Worker with a domain, a trigger or an unexpected name. Adding --publish deploys that checked build to the review Worker. Leave the apex domain separate.

## Two-device demo

For the earlier terminal-only flow, open /#linux and select **Pair a phone**, then generate a fresh invitation. Scan it on another device or use the same-browser link. Keep both pages open. Send a request with the UI or type `sudoloco request` in the guest. The response appears in Linux. The first phone to join consumes the invitation. Reopening the demo starts over.

The browser boots Linux 6.8.12 using v86 and xterm.js. The demo shell function waits for a fixed yes/no response. The in-memory Worker room expires after ten minutes and relays only fixed demo events. No PAM changes, real sudo authority, passkeys, command forwarding or host network bridge are involved. For the separate real product workflow see the [project guide](../README.md). The PWA recording ends at the pairing form. The feature reel uses project sample data.

[Linux sources and notices](public/linux/sources.txt) document the guest and firmware. Before production redistribution verify availability of complete corresponding source for the exact upstream guest binary.

## How the film was made

* Rune (adapted from examples/hello) and Anomaly Rune UI drive the guide search and selection, street mission buttons and chapter reader. The browser mirrors controls for native focus, keyboard and screen readers. The static landing page does not need WebAssembly. Edit manual.js for the browser adapter and src/manual.rs for guide behavior.
* Psychoscript runs city/shift.js as one program per playthrough. Its only bindings wait for a location, collect a choice and report a result. The interpreter waits through pauses and game-clock delays. Returning to the title aborts the run. This is an in-memory continuation, not a saved game. The reader also uses Psychoscript for poker. Run node shift.test.mjs to check the branches.
* The city renderer uses Three.js. The disposable Linux guest needs v86, the pairing relay uses Worker WebSockets and the browser handles playback. The production app artwork comes directly from ../assets/icons/web_pwa at build time.
* The cover and title are original generated artwork. The SVGs were traced from the supplied sheets with cast.cjs and articulated with separate head, torso, arm and face layers. The sheets stay outside the website. Run `node cast.cjs /path/to/sheets` only to regenerate those files.
* Baku 0.6.1 and its Blender 5.3 runtime produce the bottle and the keyframed control armature. Run `bash film/rig.sh` to rebuild the GLB, poses and local target/puppet.blend. The renderer samples these curves with the dialogue envelope. The film uses vector rendering with resvg, separate from the interactive Three.js bottle.
* To rerender the film on macOS, use Python 3.12 with kokoro-onnx, numpy and soundfile, plus FFmpeg. Point VOICE_MODELS at the [Kokoro ONNX release](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0) containing kokoro-v1.0.int8.onnx and voices-v1.0.bin. Run `bash film/rebuild.sh` and then rebuild the site. Voice generation caches individual WAVs under target by shot name. Remove a changed shot's WAV before regenerating. The score and effects are synthesized by film/mix.py.
* record.cjs records the local test PWA on 127.0.0.1 port 18765. Use a fresh profile and no real pairing data. The checked-in recording uses the 12 seconds starting at 3.4 seconds of that capture.

The quoted social post, corporate characters and invoice are fictional satire.

The current review URL is https://sudoloco-noir-review.newbpwn.workers.dev/. Set DEMO_URL to that URL with #demo appended when rebuilding the review film. Otherwise the film artwork uses the intended sudolo.co launch hostname. The browser bottle always uses its current origin. Film speech is synthetic and the QR in the film opens the walkthrough. Only the Linux sandbox issues a live pairing invitation.

## Homepage workstation

The homepage and `/?app=1#showcase` share one Unkernel desktop and a detachable Rune phone. See [WORKSTATION.md](WORKSTATION.md) for the two QR scans, the offline OpenCode provider, the optional second-device approval flow and browser tests.

## Baku phone

The transparent Cycles render in `public/handset.webp` frames the interactive
display. The two After Hours rigs load the same geometry from `public/handset.glb`.
The front plane is XY, in centimeters, with +Z toward the viewer. The ortho
render is 8.1 by 16.2 cm. Keep the front opening aligned with the CSS inset
in `public/studio.css` when changing the glass.

To rebuild from this directory, start an empty, dedicated Baku session and run
`handset.baku.js` with absolute output paths for the three parameters.

```sh
set -eu
mkdir -p target
session="studio-handset-$$"
ba --session "$session" session.reset --width 960 --height 1920
ba --session "$session" script --root "$PWD" --params "{\"blend\":\"$PWD/target/studio-phone.blend\",\"png\":\"$PWD/target/handset-full.png\",\"glb\":\"$PWD/public/handset.glb\"}" handset.baku.js
ba --session "$session" session.shutdown
cwebp -q 92 -alpha_q 100 target/handset-full.png -o public/handset.webp
```

## Linked workstation

The Baku model is rendered once. The two display planes and the phone app
stay interactive in the browser. Build the desktop from an empty Baku session
by running `workstation.baku.js` with absolute `blend` and `png` output paths
and `percent` set to 100. Encode the 1500 × 1200 transparent image with
`cwebp -q 94 target/workstation.png -o public/workstation.webp`. The display
geometry is calibrated to this camera in machine.css.

The build runs neon.mjs to read the actual Rune Icon bodies in
`../crates/app/src/ui`. Refresh public/sip-atlas.png from the app build's
`out/sip-atlas.png` if the source strip changes. The app build script handles
registration and masking. The eight poses follow the timing in arrival.rs.

Use keys 1–4 or the keycaps below the computer. The phone triggers are
pull-to-refresh, Live Peek's bottle, the Papi avatar and the Vault dial.
StudioConsole handles the keycaps and segmented tabs. The PsychoScript VM
selects the effects. linked.js mirrors the same cue to both displays.
The palette also accepts fuzzy queries, arrows and Enter.
Run `node effects.test.mjs` alongside the other browser checks.

## Feature tour

The homepage loads public/tour.mp4 only when the visitor opens the tour. Its
12 chapters follow the five-second shots in ../Launch60-v4/sudoLoco.mp4.
Encode with ffmpeg at 1280×720, libx264 CRF 22, fast preset, AAC 112k and
+faststart. The Activity capture is Source/art/inbox.png from that project.
The standalone OpenCode and OpenAI marks come from Rune 27dc9ca,
themes/opencode/src/provider_icons.rs. The remaining controls come from
the app’s marks.rs via neon.mjs.

## Embedded Rune application

The workstation creates a same-origin blob iframe for sudo-touch-app.
Popping the phone out and reattaching it keeps the same session alive.
Reset phone reloads the iframe. Restart Linux also replaces the guest.

The normal site build runs build-phone.sh with the workspace Cargo.lock,
the wasm32-unknown-unknown target and matching wasm-bindgen CLI. On macOS
it uses Homebrew LLVM for ring. For a phone-only rebuild from site/ run
`bash build-phone.sh "$PWD/dist/phone"`. The default Cargo cache for
this target is site/target/app-cargo. The site build passes --cfg site_preview
only to the final app crate. Production scripts/build-web.sh never passes this
option and remains the installed PWA build.

The website runs the application's actual ui::view, state and poll loop
against the offline fixture in crates/app/src/showcase.rs. The app's iroh
client, web bridge, enrollment, browser storage and service worker startup
are compiled out of the phone build. The guest helper handles iroh pairing.
The frame and parent exchange scan pixels, decoded results, decisions,
notifications, shell commands and output, and Live Peek frames.
Keep credentials and private data out of this disposable guest.

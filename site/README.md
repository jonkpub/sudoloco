# Sudoloco after dark

[Try the interactive apartment and phone demo](DESK.md).

The product page at / links to the searchable manual at /docs. Select the illustrated monitor to play six street missions or visit /after-hours for the directed chase. Edit guides.mjs and studio.mjs to change the manual and workstation artwork. The build regenerates both. See the [city plan, controls and MotionBricks workflow](CITY.md).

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

## Refresh the homepage phone

The phone and enlarged view share one unmodified 2× screenshot from the app's Rune Activity fixture. The sample notifications come from the activity scene in crates/app/src/state.rs. To refresh it after app changes, run these commands at the repository root on a machine with GPU rendering support.

```sh
SUDOLOCO_THEME=dark cargo run --locked -p sudo-touch-app --bin headless_preview -- --iphone activity
cp target/preview/iphone-dark/activity.png site/public/activity.png
```

Keep the phone screen separate from the ink illustration in studio.mjs. The browser uses the original aspect ratio and colors. Run home.test.mjs against the rebuilt preview to check the served bytes, zoom, landscape controls and monitor interaction.

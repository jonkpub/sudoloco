# SudoLoco Blood PWA preview

An isolated frontend experiment at the upstream SudoLoco merge `8d8fdbd`. The original production PWA and daemon are unchanged. It is **not an authenticated client** and has no pairing, approval, vault or remote input capability. All content and island statuses are explicit fixtures.

Blood 0.0.25 owns the view markup, actions, reducer and selectors, compiled to a single WASM module. The small browser adapter only mounts the initial markup, passes integer actions into Blood, reflects its selectors into retained DOM nodes, and registers an isolated static-shell service worker. CSS supplies the browser's native interpolation of panel heights and pill width. No framework, WebGPU/WebGL canvas, polling, or route reload is involved. The simulated island is in-app only, not ActivityKit.

## Build and run

Install Blood 0.0.25 and Clang/LLD 16+ (tested with LLVM 19). From the repository root:

```sh
bash crates/blood-pwa/build.sh
python3 -m http.server 8754 --bind 127.0.0.1 --directory crates/blood-pwa/dist
```

Open `http://127.0.0.1:8754/`. For a hosted test, use a separate HTTPS origin, not the production SudoLoco service-worker scope. The static preview never contacts a server except to load its own same-origin assets.

## Verification

```sh
cd crates/blood-pwa
blood test
# in a second terminal, run build.sh and the HTTP server described above
# install Playwright in a disposable test environment or set PLAYWRIGHT_MODULE
node browser-test.cjs
```

Browser tests require a Playwright Chromium installation or `CHROME_BIN`. `PREVIEW_URL` may override localhost. The test checks intermediate animated heights on expand/collapse, reduced motion, island state, tab navigation, retained root identity, no canvas, no document reload, no horizontal overflow, and no JavaScript exceptions at three phone widths. These are simulated touch browser checks, not physical iPhone/Safari results. Native Blood tests verify the reducer and state invariants. The next release gate is actual iPhone testing with a screen recording, followed by the authenticated read-only feed adapter. Existing Iroh/ALPN, WebAuthn, cryptography, policy, privacy and vault guarantees must be preserved; never substitute fixture data or bypass them. No live deployment.

# Interactive workstation

Open `/` or `/?app=1#showcase`. Both show the same workstation. Alpine boots X11 and opens two terminals. Links visits a guest-local mirror of the current landing page at sudolo.co. The virtual phone decodes the site QR from the desktop pixels. Share, Add to Home Screen and Add advance automatically or by tapping. This Safari walkthrough opens the bundled Rune WASM build in a blob iframe. It cannot install a PWA on a visitor’s device.

Use **Copy agent instructions** and **Paste in OpenCode**, or wait for both steps to run. Only a manual copy writes to the system clipboard. The guest runs the ARM64 OpenCode CLI with a deterministic local provider and one allowed command, `sh setup.sh`. That command installs the staged binaries and calls `sudo-touchd qr --json`. Quick install runs the same script directly, as does the fallback when OpenCode fails.

The handset decodes the second code from the X11 framebuffer with jsQR. After an exact match, the guest-side site_phone helper connects to the daemon over loopback iroh and checks PairAck. The helper is an ephemeral stand-in for the handset’s network transport. The iframe uses local messages for subsequent operations. Approve forwarding in Activity, then set the guest screenshot policy or follow the tour. Interacting with the desktop or handset stops the tour. Declining or resetting the phone rotates the isolated guest identity.

Choose **Expand desktop** for a larger view. Click **Terminal** and enter `notify-send ChatGPT "Review ready"`. Click **Clock** to open xclock and drag window title bars to move them. Click **SudoLoco** to raise setup. On a touchscreen, the expanded desktop includes an input for sending a line to the focused X11 window.

From the virtual phone, open Quick Shell, choose Computer and run `uname -a`. Live Peek mirrors the Linux framebuffer. Restart Linux discards the machine and reloads the phone.

## Build and verify

From `site/` with the website and phone build dependencies installed, run

```sh
rustup target add wasm32-unknown-unknown aarch64-unknown-linux-musl
npm ci
npm run build
npm run preview
```

Run `npm run test:workstation` for quick install or `FULL=1 npm run test:workstation` for the OpenCode path in a second terminal with Playwright Chromium and WebKit installed. The test covers automatic scanning, decline and retry, reattachment, forwarding, terminal input, Quick Shell, Live Peek and restart.

The build needs Python 3, LLVM clang, llvm-readelf and llvm-ar (Homebrew llvm on macOS), curl, shasum and tar. Set `GUEST_BIN_DIR` to an absolute directory containing prebuilt ARM64 musl executables to reuse sudo-touchd, sudo-touch-agent and examples/site_phone. The X11 build uses the Alpine archives pinned by SHA-256 in desktop/desktop.lock. Set `X11_CACHE` to a native scratch directory to cache them. The guest uses [Unkernel](https://github.com/pithings/unkernel/tree/8c60aa6). Retain the license files and THIRD-PARTY.md with its binaries.

## Session boundaries

- Unkernel runs ephemeral ARM64 Alpine without a guest network backend. Xvfb, TWM, xterm, Links, OpenCode, xclock and the setup client run inside Linux. The client uses XTest for keyboard and pointer input and writes the root window to /dev/fb0.
- The installer initializes a guest identity. Approving enables forwarding and starts the daemon and agent. The guest has no session D-Bus. A local command binding carries notify-send events.
- The site_preview build of sudo-touch-app and guest worker have independent PsychoScript runtimes. The local invitation connects the virtual phone to this demo. It does not register production credentials, enroll passkeys or pair with a production iroh endpoint.
- On a reachable HTTPS site with the existing /pair WebSocket routes, **Use my phone** reopens the code for a second device. Use the phone camera to open the invitation in the mobile browser. This ten-minute demo room carries approval decisions only. Quick Shell and Live Peek stay local. Loopback previews use the virtual phone exclusively.

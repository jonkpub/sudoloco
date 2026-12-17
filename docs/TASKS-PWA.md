# SudoLoco Activity and remote Linux

The [preview PWA](https://sudoloco-mesh-preview.newbpwn.workers.dev/app/) uses the Rune Activity feed. A separate preview origin keeps production pairing data isolated. Existing production passkeys cannot sign on this hostname. The **Unpaired** badge refers to a native host, independently of the cloud machine and Activity review session.

## Use an iPhone

1. Open the preview in Safari and choose Share → Add to Home Screen. Launch from that icon before pairing. Safari and installed apps can have different local storage.
2. Tap **Pair this app**. When the operator link has configured your Tailscale endpoint, choose **Pair on this network**. Otherwise use **Show device QR and code** on the Mac’s Tailscale device management page at HTTPS port 8447. Scan the QR or copy the code, tap **Paste**, then **Connect**. You can also paste manually in the field. Choose **Create passkey** and confirm sign-in. One device invitation covers Activity and its temporary Linux machine.
3. Choose **Machine** in Activity. In Terminal enter `echo hello > ~/Desktop/hello.txt`. Tap **Files**, then **hello.txt**. Refresh after later edits. Files starts at the Desktop and can list directories and read regular UTF-8 files up to 32 KiB under /root. Use the terminal for writes. Check the boot ID in Machine settings after reconnecting. This terminal suppresses cursor-position queries (CSI 6 n) because the guest shell can drop typed bytes while processing the reply. Programs requiring that query may behave differently.
4. Return to Activity. During the ten-minute session there is no second pairing step. After expiry or sign-out, sign in with the same passkey. A privileged decision still requires a fresh assertion. Physical hosts and their vaults have independent authorization.
5. Choose **Request a sample digest** on the owner page. Open **Activity → Requests**. If another plan is selected, use **Agent work** to choose the pending workflow. Inspect the verified adapter, executor, input and expiry. Approve once or deny. Check the result and history. A changed revision requires a new decision. Comments convey instructions without granting permission.
6. Sign out to close the temporary machine and end the current session. **Revoke all preview devices** is an operator action that invalidates all preview enrollments, invitations and sessions. Legacy reviewer-only credentials cannot authorize a machine. Older standalone invitations do not grant access to this workspace.

Each enrolled credential gets its own machine ID. The coordinator requests a single-use WebSocket ticket valid for up to 15 seconds. The machine lease ends with the ten-minute session. A new attachment displaces the old writer. The Worker keeps only a short scrollback and attempts a 90-second reconnect window. Eviction, output limits or interruption can end guest processes and erase files. The guest shell runs as guest root without external networking or host mounts. Per-interface grants, live iroh transport on this phone path and durable guest snapshots remain open.

Activity uses the same WebAuthn assertion helper as native host approvals. The preview coordinator verifies its own origin, device key, user verification and action challenge. Reads expire in ten minutes. Every phone mutation needs a new assertion. Signed requests use a dedicated Ed25519 adapter key. They can only request one edge digest with a ten-minute deadline. No third-party account login or credential release is available. See [passkey contract](../worker/mesh/PASSKEYS.md).

## Staging and owner service

Run the ordinary release build and stage its output in a dedicated preview assets directory. The staging script injects preview-only navigation, scopes the manifest to /app/ and excludes machine and API traffic from the offline shell cache.

```sh
bash scripts/build-web.sh --out "$ROOT/phone-release"
python3 scripts/stage-mesh-phone.py "$ROOT/phone-release" "$ROOT/session/assets"
```

Install the existing site dependencies under site/ so the installer can bundle the QR encoder locally. The hosted preview also needs the [machine Worker](../worker/mesh/volumes/README.md). Run the owner service on a trusted single-user Mac. Its private configuration under ~/.config/sudoloco/mesh-preview contains owner-login (the exact Tailscale login), volumes.env (VOLUME_TEST_KEY), preview.env (MESH_OWNER), and preview-agent.pem (the enrolled sample adapter private key). Use a private directory and mode 0600 files. Keep them outside source control. The service trusts Tailscale Serve identity headers on loopback. Any local process able to forge those headers is within its trust boundary. Never expose this port over the LAN or Funnel. Bind MACHINE_HOST on the coordinator to the machine Worker’s DeviceService entrypoint. Set the same random MACHINE_LINK in both private secret files. The browser receives neither secret. The device invitation grants visibility into all preview workflows. Keep test inputs public.

```sh
python3 scripts/mesh/install-pair.py
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/co.sudolo.pair-machine.plist
tailscale serve --bg --yes --https=8447 http://127.0.0.1:18447
```

The Mac must be awake to issue invitations and submit samples. Test the workspace Worker with `cd worker/mesh && npm test`. With the site Playwright dependencies installed, `node scripts/mesh/checkphone.cjs qr` exercises throwaway remote machine pairings. It uses private operator configuration, synthetic text and immediate cleanup. Physical iPhone verification remains separate.

## Verification record

The shared preview passed hosted Chromium enrollment through QR, network and code with a virtual passkey. Full Chromium opened the remote PTY and Files, returned to Activity on the same session, signed out and signed back in with the original passkey. Use the full Chromium channel for this check. The headless shell terminated its renderer when the service worker called BadgeService. Reload kept the same boot ID and a removed session returned 401. Mobile WebKit and Chromium exercised Paste and Connect with test clipboard contents. Neither test confirms physical Face ID or iOS clipboard permission behavior.

The earlier split preview opened in mobile WebKit and Chromium. Both browsers paired with a real hosted guest, wrote through the PTY, read the same file via Files and reattached to the same boot. Reusing an invitation and reconnecting after revocation returned HTTP 403. A cursor report racing the first command was reproduced and corrected. Chromium used a virtual WebAuthn authenticator to enroll, sign back in, and approve a single signed preview-adapter request. Its verified receipt matched an independent digest. All test machines and temporary reviewer keys were revoked. This does not verify the installed iPhone or Face ID.

The app library passed 90 native tests. The seven Worker tests exercise the staged runtime, including altered scopes, stale approvals, credential mismatch, concurrency and replay. Run mobile checks only against an isolated loopback Worker with temporary credentials. WebKit uses a Chromium virtual authenticator for local review tests.


## Reuse checks

Machine and Activity share the existing Rune pair sheet, pocket artwork, masked text input, browser scanner and card reveal. Standalone unpaired links enter /app/?pair=machine and immediately remove the query. Only an enrolled client enters the terminal workspace. An existing valid device can reconnect without another invitation.

The web workspace pins Rune 27dc9ca. On mobile Chromium and WebKit the machine artwork matched the original card table at 320 and 390 px. A synthetic camera exercised real QR decoding and both animated cards. Reduced motion, cancel, camera release, invalid input and paste were checked separately. The owner page encodes the exact copy value into a QR using the existing site dependency. Never send a pairing code to a public image generator or include one in a log.

With a local isolated Worker, run scripts/mesh-phone-check.mjs and scripts/mesh-transfer-check.mjs using disposable credentials. The Activity test presents QR pixels, then exercises passkey confirmation. The transfer test uses the paste path. No live invitations belong in test fixtures.

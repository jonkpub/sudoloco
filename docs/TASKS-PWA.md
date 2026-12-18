# SudoLoco Activity & Remote Linux Preview PWA

> **Maturity: 🟡 In Progress / Preview**
> - Shared Rune Activity feed, passkey-gated workflow review, and Unkernel temporary Linux machine workspace work in local/hosted virtual-authenticator Chromium and WebKit checks.
> - **Active gaps (tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)):**
>   1. **Missing live Step 3 `pairing_fingerprint`:** `crates/app/src/net_wasm.rs` (`enroll()`) does not yet render the host confirmation fingerprint during live host pairing.
>   2. **Physical iPhone verification pending:** Virtual-authenticator browser checks do not verify physical Face ID, standalone Home Screen install, or iOS clipboard prompts (see [DEVICE-CHECK.md](DEVICE-CHECK.md)).
>   3. **Removed `site/` Node dependency root:** Three preview helper scripts (`scripts/mesh/install-pair.py`, `scripts/mesh/checkphone.cjs`, `scripts/mesh-review-test.mjs`) still resolve `playwright`, `qrcode`, and `esbuild` from the extracted `site/` directory and need migration to an in-repo tooling root.
>   4. **Ephemeral guest & unbound Hub Fetchers:** The temporary Linux guest runs as guest root without external networking or durable snapshots (RAM resets after ~90s idle), and `UNKERNEL_SANDBOX_URL` / `UNKERNEL_ENVIRONMENTS` remain unbound in `worker/cloudflare.config.ts`.

The preview PWA (`https://<mesh-preview>.workers.dev/app/`) mounts the Rune Activity feed on a separate preview origin so production host pairing data stays isolated. Existing production passkeys cannot sign on the preview hostname. The **Unpaired** badge refers to a native `loco` host independently of the cloud machine and Activity review session.

For local PWA builds, targeted test filters, and Rune WASM conventions, see [crates/app/AGENTS.md](../crates/app/AGENTS.md) and [HACKING.md](../HACKING.md).

---

## Using the Preview on an iPhone

1. Open `https://<mesh-preview>.workers.dev/app/` in Safari and choose **Share → Add to Home Screen**. Launch from the Home Screen icon before pairing (Safari and standalone installed apps use separate storage).
2. Tap **Pair this app**. When the operator link has configured your Tailscale endpoint, choose **Pair on this network**. Otherwise open **Show device QR and code** on the Mac's Tailscale device-management page at `https://host.example.ts.net:8447`. Scan the QR or copy the code, tap **Paste**, then **Connect** (or paste manually into the field). Choose **Create passkey** and confirm sign-in. One device invitation covers Activity and its temporary Linux machine.
3. Choose **Machine** in Activity. In Terminal run `echo hello > ~/Desktop/hello.txt`. Tap **Files**, then **hello.txt** (refresh after later edits). Files starts at `~/Desktop` and lists directories or reads regular UTF-8 files up to 32 KiB under `/root`; use the terminal for writes. Check the boot ID in Machine settings after reconnecting. The terminal suppresses cursor-position queries (`CSI 6 n`) because the guest shell can drop typed bytes while processing the reply.
4. Return to Activity. During the 10-minute session there is no second pairing step. After expiry or sign-out, sign in with the same passkey; privileged decisions still require a fresh assertion. Physical `loco` hosts and their vaults keep independent authorization.
5. Choose **Request a sample digest** on the owner page, then open **Activity → Requests** (or **Agent work** to pick the pending workflow). Inspect the verified adapter, executor, input, and expiry, then approve once or deny. A changed revision requires a new decision; comments convey instructions without granting permission.
6. Sign out to close the temporary machine and end the current session. **Revoke all preview devices** invalidates all preview enrollments, invitations, and sessions. Legacy reviewer-only credentials cannot authorize a machine, and older standalone invitations do not grant workspace access.

### Session & Isolation Limits

- Each enrolled credential gets its own machine ID; the coordinator issues a single-use WebSocket ticket valid for up to 15 seconds.
- Machine leases end with the 10-minute session; a new attachment displaces the previous writer.
- The Worker keeps short scrollback and attempts a 90-second reconnect window; eviction, output limits, or idle teardown terminate guest processes and erase files.
- The guest shell runs as guest `root` without external networking or host mounts. Per-interface grants, live `iroh` transport on this phone path, and durable guest snapshots remain open.
- Activity uses the same WebAuthn assertion helper (`crates/app/web/bridge.js`) as native host approvals. The preview coordinator verifies origin, device key, user verification, and action challenge; reads expire in 10 minutes and every phone mutation requires a fresh assertion. Signed requests use a dedicated Ed25519 adapter key scoped to one edge digest with a 10-minute deadline. See [worker/mesh/PASSKEYS.md](../worker/mesh/PASSKEYS.md).

---

## Staging & Owner Service

Run the release web build and stage its output into a dedicated preview assets directory. `scripts/stage-mesh-phone.py` injects preview-only navigation, scopes `manifest.webmanifest` to `/app/`, and excludes `/app/machine/` and `/api/` traffic from the offline service-worker cache:

```sh
bash scripts/build-web.sh --out "$ROOT/phone-release"
python3 scripts/stage-mesh-phone.py "$ROOT/phone-release" "$ROOT/session/assets"
```

The hosted preview also requires the Unkernel machine Worker ([worker/mesh/volumes/README.md](../worker/mesh/volumes/README.md)). Run the owner service on a trusted single-user Mac with private `0600` config files under `~/.config/sudoloco/mesh-preview` (outside source control):

- `owner-login` — exact Tailscale login
- `volumes.env` — `VOLUME_TEST_KEY`
- `preview.env` — `MESH_OWNER`
- `preview-agent.pem` — enrolled sample adapter private key

Bind `MACHINE_HOST` on the coordinator to the machine Worker's `DeviceService` entrypoint, and set the same random `MACHINE_LINK` in both private secret files (neither secret reaches the browser). The service trusts Tailscale Serve identity headers on loopback — never expose it over LAN or Funnel.

```sh
# Note: scripts/mesh/install-pair.py currently expects qrcode/esbuild from the
# removed site/ directory and requires migration before re-running (see docs/IMPROVEMENTS.md).
python3 scripts/mesh/install-pair.py
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/dev.sudoloco.pair-machine.plist
tailscale serve --bg --yes --https=8447 http://127.0.0.1:18447
```

The Mac must stay awake to issue invitations and submit sample digests. Never send a pairing code to a public QR generator or write one into a log.

---

## Automated Checks & Verification Record

Run the active in-repo checks from the repository root (see [HACKING.md](../HACKING.md) for the full matrix):

```sh
# Native Rust app crate tests (including Design Lab & layout checks)
cargo test --locked -p sudoloco-app
cargo test --locked -p sudoloco-app --features design-lab --lib

# Browser bridge, notification runtime, push-frame, and sandbox result unit tests
node --test \
  scripts/browser-bridge.test.mjs \
  scripts/notification-runtime.test.mjs \
  scripts/push-frame.test.mjs \
  scripts/sandbox-results.test.mjs

# Mesh coordinator & staged runtime Worker tests
(cd worker/mesh && npm test)
```

- **Local isolated browser E2E scripts (currently blocked by removed `site/` imports — see [IMPROVEMENTS.md](IMPROVEMENTS.md)):**
  - `scripts/mesh-phone-check.mjs` and `scripts/mesh-transfer-check.mjs` (via `scripts/mesh-review-test.mjs`) target an isolated loopback Worker with disposable credentials, exercising QR decoding, paste-connect, and virtual passkey confirmation.
  - `scripts/mesh/checkphone.cjs` exercises throwaway remote machine pairings against `SUDOLOCO_MESH_URL` with immediate credential cleanup.
  - Use the full Chromium channel when running Playwright service-worker checks; the lightweight headless shell terminates its renderer when the service worker calls `BadgeService`.
- **Recorded preview browser checks:** Hosted and split previews previously passed virtual-authenticator Chromium and mobile WebKit checks for QR/network/paste enrollment, remote PTY + Files reads across reconnects on the same boot ID, 401/403 revocation enforcement, and signed adapter digest approval. **These virtual-authenticator checks do not verify physical iPhone Face ID, iOS clipboard permission prompts, or standalone Home Screen behavior** — track physical hardware verification in [DEVICE-CHECK.md](DEVICE-CHECK.md).

---

## Shared Artwork & Reuse Notes

- Machine and Activity share the Rune pair sheet (`crates/app/src/ui/marks.rs`, pinned to Rune `27dc9ca`), pocket artwork, masked text input, browser QR scanner (`jsQR.js`), and card-flip reveal (`bridge.js`).
- Standalone unpaired links enter `/app/?pair=machine` and immediately strip the query parameter. Only an enrolled client enters the terminal workspace; an existing valid device reconnects without another invitation.

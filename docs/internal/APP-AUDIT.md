> **Status:** Design Plan — Partially Implemented (audited 2026-12-18 at commit `11cae31`). See [ARCHITECTURE.md](../../ARCHITECTURE.md) for what is built today and [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md) for open gaps.
>
> **Reconciliation note (2026-12-18):** The standalone marketing website (`site/`) has been extracted out of this repository; items **A02** and **W01–W06** below are **retired post-extraction** and kept only as historical audit provenance. In the active codebase, **S03**, **S05**, and **S06** remain **unimplemented** in the PWA UI (with `UNKERNEL_ENVIRONMENTS` / `UNKERNEL_SANDBOX_URL` unbound in `worker/cloudflare.config.ts`), and **A03** per-device Hub Worker auth remains open. See [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md) for proof-sourced blockers.

# SudoLoco work assignments · 16 December 2026

[Assignment CSV](APP-AUDIT.csv) · [Device access and policy plan](ACCESS-POLICY-PLAN.md) · [Environment and sharing plan](ENVIRONMENT-PLAN.md)

The original audit finding is preserved on every task. Checkboxes indicate acceptance in the stated test scope. Each assignment names a worker role and a different reviewer role. These are local project assignments, not tickets sent to other people or persistent background jobs.

| Status | Count | IDs |
|---|---:|---|
| Verified (active) | 5 | N01 N03 N05 R02 R05 |
| Retired post-`site/` extraction (formerly Verified) | 7 | A02 W01 W02 W03 W04 W05 W06 |
| Implemented, needs integration test | 8 | A01 R01 S01 S02 N02 S04 R03 N04 |
| Partial / Unimplemented in PWA UI | 5 | A03 S03 S05 S06 S07 |
| Needs device or host | 3 | A04 N06 R04 |

## Next handoffs

- **Transport and Access review** should reproduce interrupted requests and shell sessions on two test machines. Run the sandbox case against an isolated provider. Connect the environment provider, file receipts and Vault resolution.
- **Notifications and Integration** should test installed push, request routing after unlock, revocation and policy persistence. The CLI and phone controls are ready for paired tests.
- **Device QA and Integration** need a physical iPhone with an installed PWA, a trusted HTTPS test origin, a push-enabled worker and a disposable Linux host. See [device checks](../DEVICE-CHECK.md). Use synthetic data.
- **Site and Browser QA** tested the local walkthrough with a virtual authenticator. The rebuilt Linux guest and WASM app completed desktop approval and mobile denial in Chromium. Chromium and WebKit each passed 22 site checks.

## Local verification

Rust checks used a scratch build tree with changed source files over the existing build copy. The wasm32 check passed alongside 84 native app tests, 87 desktop agent tests and 118 daemon, integration and policy tests. The local toolchain reported a debug-symbol stripping warning. The test binaries ran successfully. Twelve bridge and notification tests, seven environment tests and two sandbox tests passed with local mocks. Existing profiles may need to opt in to notifications again. The site tests use Playwright Chromium and WebKit. No production rollout or device enrollment was performed.

The evidence labels describe the original discovery method. Observed means a browser reproduction, Harness means synthetic clients, Risk means a source finding, Gap means an incomplete workflow, and Verify means an outstanding device check.

## Pairing and access

- [ ] **A01 · Recover interrupted enrollment**  
  P1 · Implemented, needs integration test · Transport → Access review  
  **Progress** — A pre-submit cancellation retains the QR. Users can cancel the network wait. Connection and acknowledgment have deadlines. A state test covers recovery before and after submission. Exercise withheld acknowledgments and cancellation on a real browser.  
  **Original risk** — Passkey creation precedes connection. Cancellation discards QR state and the acknowledgement lacks a visible deadline.  
  **Acceptance** — Cancel the prompt, take the host offline and suppress PairAck in separate tests. Each exits the busy state with a recovery action. Retain a valid unused QR and request a new one if consumption is uncertain.  
  **Trace** — crates/app/src/net_wasm.rs 1117–1154

- [x] **A02 · Resolve physical phone pairing in the demo** *(Retired post-`site/` extraction)*  
  P1 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — The embedded-only option was chosen. The pairing prompt states this and links to the own-host guide. A separate phone does not connect to this guest.  
  **Original gap** — The embedded PWA uses an in-page relay. The initial enrollment path skips the companion offer. Scanning on a separate phone has no demonstrated route to this guest.  
  **Acceptance** — For an HTTPS preview, either establish an isolated, short-lived physical connection or label this flow embedded-only and link to real host setup. A second device must never silently bind to another guest.  
  **Trace** — site/workstation.js offer, enrolling and companion branches

- [ ] **A03 · Separate local removal from host revocation**  
  P1 · Partial · Notifications → Integration  
  **Progress** — The app can forget a profile including under App Lock. Host CLI revocation closes live lanes and blocks reconnect. Two-peer loopback tests passed. Check restart, separate Worker credentials, push subscriptions and physical devices.  
  **Original gap** — The inspected PWA exposes remembering and switching hosts. The two removal actions need separate controls and consequences.  
  **Acceptance** — Pair A and B. Forget A locally and confirm B remains. Re-enroll and revoke A at the host, restart, then verify the revoked identity cannot reconnect.  
  **Trace** — crates/app/web/bridge.js 202–218 and crates/app/src/state.rs select_host

- [ ] **A04 · Test installed iPhone enrollment and recovery**  
  P1 · Needs device or host · Device QA → Integration  
  **Progress** — Use an installed iPhone PWA on a trusted HTTPS origin, a test host with a fallback login and a real authenticator. See DEVICE-CHECK.md.  
  **Original verify** — A virtual authenticator exercised the embedded flow. A physical iPhone and native passkey picker were outside this run.  
  **Acceptance** — Install from Safari over HTTPS and scan a test Linux host. Exercise cancellation, retry, expired link, relaunch and network handoff. Record device, OS, build and results without credentials.  
  **Trace** — docs/DEVICE-CHECK.md and site/handset.js

## Requests and policy

- [ ] **R01 · Recover VM decisions after disconnect**  
  P1 · Implemented, needs integration test · Transport → Access review  
  **Progress** — Gate draft recovery has a unit test. Verify an actual interrupted stream and one explicit retry without replay.  
  **Original risk** — The queue can discard a response on disconnect while a VM gate remains pending and a matching repeat is ignored.  
  **Acceptance** — Disconnect immediately before Reply or Resume. Show unconfirmed state, reconcile the same ID on reconnect and allow one explicit retry. Never replay an approval automatically.  
  **Trace** — crates/app/src/net_wasm.rs 115–134, 857–869, 969–989

- [x] **R02 · Keep per-host policy drafts**  
  P1 · Verified · Transport → Access review  
  **Progress** — Dirty drafts and conflict handling covered by state tests. Saving an active host policy remains R03.  
  **Original risk** — Incoming status replaces the policy editor contents.  
  **Acceptance** — Edit a rule and receive a status refresh. Switch hosts and reconnect. Preserve each dirty draft, flag remote changes and allow explicit discard.  
  **Trace** — crates/app/src/net_wasm.rs HostStatus 737–745

- [ ] **R03 · Apply validated PsychoScript policies on the host**  
  P1 · Implemented, needs integration test · Notifications → Integration · Depends on R02  
  **Progress** — Apply and Remove wait for the host response. Host and state checks passed. Verify persistence and rejection on a paired test host after restart.  
  **Original gap** — Dry-run evaluates locally. The inspected settings change path handles forwarding, quiet hours and app rules but lacks a complete script apply flow.  
  **Acceptance** — Distinguish draft, test and active policy. Require a host acknowledgement before showing applied. An invalid script keeps the previous policy. Confirm persistence after reconnect.  
  **Trace** — crates/app/src/ui.rs prefs_privacy and policy-dry-run, crates/protocol/src/lib.rs DeliveryChange

- [ ] **R04 · Exercise real sudo decisions and history**  
  P1 · Needs device or host · Device QA → Integration  
  **Progress** — Use a disposable Linux test host with a separate login. Guest approval alone does not validate installed PAM.  
  **Original verify** — The story sends two fixed requests through a guest helper. A full installed PAM session needs separate coverage.  
  **Acceptance** — On a disposable test host verify approve, deny with a note, reply without approval, timeout and duplicate response. Confirm host outcome and corresponding audit history after reconnect.  
  **Trace** — crates/app/src/net_wasm.rs send_response and FeedHistory, crates/pam-helper

- [x] **R05 · Explain host-managed controls**  
  P2 · Verified · Transport → Access review  
  **Progress** — The host settings section now identifies read-only controls and names the host. UI tests and source review cover the change.  
  **Original gap** — Capture, archive and input settings require host action that is unclear before interaction.  
  **Acceptance** — Identify read-only settings before tapping, show how to change them on the host and update after a host refresh.  
  **Trace** — crates/app/src/ui.rs switch_row and prefs_privacy

## Notifications and capture

- [x] **N01 · End failed push enrollment cleanly**  
  P2 · Verified · Notifications → Browser QA  
  **Progress** — Registration rejection, readiness timeout and retry passed the Node harness.  
  **Original risk** — A rejected service worker registration can leave the readiness wait unresolved.  
  **Acceptance** — Block registration. Return from loading with Retry and Continue without alerts. Successful retry creates one subscription.  
  **Trace** — crates/app/web/bridge.js 256–285 and crates/app/src/bridge.rs 287–308

- [ ] **N02 · Restore notification state across launches**  
  P2 · Implemented, needs integration test · Notifications → Browser QA  
  **Progress** — Browser opt-in reconciliation and host change tested. Legacy profiles require a one-time opt-in. Verify restart on a paired host.  
  **Original risk** — The subscription flag initializes false and is set after enrollment. It can disagree with the browser on restart.  
  **Acceptance** — Reconcile permissions, browser subscription and host registration on relaunch and host switch. Reflect permission revocation.  
  **Trace** — crates/app/src/state.rs unpaired and with_handle, net_wasm.rs 1160–1187

- [x] **N03 · Reconcile the unread badge after worker restart**  
  P2 · Verified · Notifications → Browser QA  
  **Progress** — A synthetic service worker restart now gives badge sequence 1, 2. The state test covers clearing unread counts.  
  **Original harness** — Two synthetic pushes across separate worker instances produced badges 1 and 1. The count lives in memory.  
  **Acceptance** — Deliver two pushes across a worker restart, then mark one read. Compare badge and unread feed counts after each step.  
  **Trace** — crates/app/web/sw.js 24, 68–85

- [ ] **N04 · Open the correct app from a notification**  
  P2 · Implemented, needs integration test · Notifications → Browser QA  
  **Progress** — The service worker focuses the scoped client. Primary sudo IDs route after unlock. Generic alerts open the feed. Test installed push and secondary devices.  
  **Original harness** — With docs listed before the app, the click focused and navigated the docs client. This could discard an unrelated draft.  
  **Acceptance** — With the marketing site and PWA open, focus the right app and request without losing a draft. Open the app when no matching client exists.  
  **Trace** — crates/app/web/sw.js 97–106

- [x] **N05 · Recover from repeated native QR detection errors**  
  P2 · Verified · Notifications → Browser QA  
  **Progress** — Chromium and WebKit decoded the bundled QR with jsQR after three native failures and released the camera. The feed used a canvas.  
  **Original risk** — A detector that constructs successfully but repeatedly rejects frames can leave scanning stuck.  
  **Acceptance** — Force detect to reject, fall back to the JS reader or present retry, and stop camera tracks on exit. Verify a valid QR is decoded exactly once.  
  **Trace** — crates/app/web/bridge.js 759–777, 826–837

- [ ] **N06 · Deliver approvals to a locked phone**  
  P1 · Needs device or host · Notifications → Integration · Depends on A04  
  **Progress** — Needs a locked physical phone, push-enabled test worker and authorized test host. Start after A04.  
  **Original verify** — Push wire tests cover encryption and field names. Device delivery remains unverified.  
  **Acceptance** — Background and lock the installed PWA. Send a test request. Check redaction, wake, correct host and no stale approval after expiry.  
  **Trace** — docs/DEVICE-CHECK.md and worker/src/webpush.ts

## Shell, environments and sharing

- [ ] **S01 · Handle lost shell sessions and confirm Stop**  
  P1 · Implemented, needs integration test · Transport → Access review  
  **Progress** — Single-agent delivery, session isolation and Stop confirmation covered locally. Verify disconnect, cancellation and reconnect on a deployed test pair.  
  **Original risk** — A stale transport can be reused and request errors ignored. Stop reports success before confirmation.  
  **Acceptance** — Disconnect while executing and stopping a job. Surface a bounded failure per session, confirm actual termination before showing stopped and run a new command without replaying the old one.  
  **Trace** — crates/app/src/net_wasm.rs Cmd::ShellOpen 546–584 and crates/app/src/ui.rs console-stop

- [ ] **S02 · Report actual sandbox execution and errors**  
  P1 · Implemented, needs integration test · Transport → Integration  
  **Progress** — A dry check has no exit status. Node tests cover failing, unavailable and malformed upstream responses with a mock. Check a failing job on a live isolated sandbox.  
  **Original gap** — The edge stub returns exit code zero and the client drops engine and stderr. A dry run cannot prove execution.  
  **Acceptance** — Clearly distinguish unavailable, simulated and executed outcomes. Display stdout, stderr and exit status from a real failing job. No simulated success may appear in execution history.  
  **Trace** — worker/src/sandbox.ts 33–89 and crates/app/src/net_wasm.rs 1065–1077

- [ ] **S03 · Manage disposable Linux instances independently**  
  P1 · Partial · Transport → Access review · Depends on S02  
  **Progress** — Owner-scoped lifecycle API and SQLite tests are in worker/ENVIRONMENTS.md. A Linux provider and the app management UI are still needed. No provider returns 503.  
  **Original gap** — The six-console UI and hostname-based box identity do not provide independent environment lifecycle controls.  
  **Acceptance** — Create and list two environments on one host, resume each with isolated state and destroy one without affecting the other. Show quota errors and distinguish tabs from instances.  
  **Trace** — crates/app/src/state.rs new_console and run_shell_command, worker/src/sandbox.ts

- [ ] **S04 · Support an interactive shell session**  
  P2 · Implemented, needs integration test · Transport → Access review · Depends on S01  
  **Progress** — Start shell opens a Unix PTY. Directory continuity, resize and interrupt passed locally. The phone sends lines, EOF and Stop. Exercise two concurrent terminals and disconnects. Full terminal emulation is outside the current implementation.  
  **Original gap** — The inspected UI runs individual commands and offers Stop while busy. Interactive input is not wired through that view.  
  **Acceptance** — Use a harmless interactive program, send input, resize, interrupt and confirm the working directory persists in the same session.  
  **Trace** — crates/app/src/state.rs run_shell_command, net_wasm.rs shell_input and ui.rs console-stop

- [ ] **S05 · Scope file access to one environment**  
  P1 · Partial · Transport → Access review · Depends on S03  
  **Progress** — The Worker validates file grants with environment scoping. Both endpoints still need enforcement, iroh receipts and app controls.  
  **Original gap** — Transfer primitives exist. The inspected shell workflow lacks explicit per-environment grants and revocation.  
  **Acceptance** — Grant box A a test file with read-only access. Confirm B cannot read it, A cannot write it, and expiry or revocation ends access. Show receipts.  
  **Trace** — worker/src/sandbox.ts, worker/src/index.ts offerTransfer and crates/app/src/state.rs

- [ ] **S06 · Manage per-environment secret references**  
  P1 · Partial · Transport → Access review · Depends on S03  
  **Progress** — Host-side Face ID-gated Deadbolt secret release, TTL leases, and PWA revoke controls now exist for local agents. Per-environment secret references, rotation, and cross-box rejection still need integration.  
  **Original gap** — Receiving a Deadbolt field does not establish a lifecycle for environment secrets.  
  **Acceptance** — Bind a synthetic secret reference to A only. Verify expiry, rotation, revocation and rejection in B. No plaintext in activity, logs or demo output.  
  **Trace** — crates/app/src/state.rs receive_field, crates/policy/src/lib.rs and worker/src/sandbox.ts

- [ ] **S07 · Select windows across devices**  
  P2 · Partial · Transport → Access review  
  **Progress** — Live Peek can open a secondary paired host’s active window in view-only mode. Verify two live hosts and input release. Arbitrary window selection needs host enumeration.  
  **Original gap** — Active window and full display are available. A multi-window chooser with independent host context is missing from this path.  
  **Acceptance** — Switch between two windows on two devices without reload. Identify each source. Stale frames and control input never cross sessions.  
  **Trace** — crates/protocol/src/lib.rs CaptureMode, crates/app/src/state.rs open_live_peek, crates/app/web/bridge.js 205–214

## Website and demo *(Retired post-`site/` extraction)*

> All `W01–W06` items below targeted the extracted `site/` marketing demo and are retired from this repository; retained as historical audit provenance only.

- [x] **W01 · Let keyboard users leave the desktop** *(Retired)*  
  P1 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Chromium and WebKit verified tab order, Enter and pointer capture, Escape release and visible hint.  
  **Original observed** — Tab and Shift+Tab both remained in the focused guest during Chromium testing.  
  **Acceptance** — Offer explicit keyboard capture with a visible release hint. Escape releases focus and both Tab directions can reach surrounding controls.  
  **Trace** — site/workstation.js framebuffer key handlers near 711–723

- [x] **W02 · Reduce downloads before demo intent** *(Retired)*  
  P1 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Mobile defers the guest until entry. Desktop prewarms Linux. Desktop took 7.33 and 10.38 seconds from paste to QR. Mobile took 44.28 seconds during concurrent recording. Repeat on idle mobile hardware.  
  **Original observed** — A fresh 390 × 844 Chromium visit requested about 104 MB of local response bodies within 15 seconds before demo interaction. The VM is configured for 768 MiB.  
  **Acceptance** — Defer the VM, phone WASM and OpenCode archive on constrained connections until intent. Keep the static skyline and prewarm during entry. Record bytes before activation and paste-to-QR timings separately.  
  **Trace** — site/preview.js phone.open, site/phone-app.js and site/guest-worker.js boot

- [x] **W03 · Preserve the requested feature through setup** *(Retired)*  
  P2 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Feature arrows now open their named documentation chapters. All four checked in Chromium and WebKit.  
  **Original observed** — All four arrows call the same handler. Preview Peek opened generic setup.  
  **Acceptance** — Carry the requested destination through pairing and focus that feature, or rename each control to describe its actual destination. Cover all four shortcuts.  
  **Trace** — site/public/index.html feature buttons and site/preview.js 32–39

- [x] **W04 · Restore mobile menu focus and enlarge the trigger** *(Retired)*  
  P2 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Mobile toggle measured 44 × 50.5 CSS pixels. Escape restored focus in both engines.  
  **Original observed** — Escape returned focus to the body. The measured menu trigger was about 20 CSS pixels wide.  
  **Acceptance** — Provide a 44 × 44 hit area and restore focus to the trigger after Escape. Check keyboard, touch and screen reader behavior.  
  **Trace** — site/public/home.js 1–11 and home.css

- [x] **W05 · Fix setup and obsolete scene links** *(Retired)*  
  P2 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Verified the direct launch URL and removed retired scene routes. Updated desktop and physical pairing instructions.  
  **Original gap** — Run the workstation uses ?app=1 while direct launch checks ?direct=1. Docs reference retired scene links and illustrative workflows.  
  **Acceptance** — Test the workstation link plus every Quick Shell and Approvals link from docs. Each should open the named flow or accurately describe the remaining steps.  
  **Trace** — site/public/setup.html, site/public/docs.html and site/night-shift.js bypass

- [x] **W06 · Offer real feature exploration after pairing** *(Retired)*  
  P2 · Retired (`site/` extracted; formerly Verified) · Site → Browser QA  
  **Progress** — Explore the app explains Activity and Audit and links to real-host instructions for Live Peek and Quick Shell. Escape preserves the scene.  
  **Original gap** — The embedded enrollment branch hides the older feature tour. Back to X is clearer than how to try Peek and Shell.  
  **Acceptance** — After linking, offer accessible actions for supported PWA features and a clear return to the story. Where guest support is missing, explain the limitation without showing fabricated output.  
  **Trace** — site/workstation.js enrolling and linked handlers


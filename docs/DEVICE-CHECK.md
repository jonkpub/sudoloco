# Phone Acceptance Checklist

This checklist covers the full development build. Track the macOS, Linux and
foreground iPhone alpha separately in the [disposable-host trial](ALPHA-TRIAL.md).

> **Maturity: 🟡 In Progress — Physical Hardware Gate**
> **1 of 14 checks fully verified**, **2 partially verified** (Pairing and Push), and **11 pending** on physical iOS hardware. Virtual-authenticator browser smoke tests do not satisfy this checklist.

**Release requirement:** Verify pairing, reconnects, approvals, and background notifications across separate networks with Tailscale and other VPNs disabled. Use an isolated test host or VM with a working fallback login, and keep any production `sudo` integration unchanged. Never share QR codes, pairing URLs, device seeds, tokens, or screenshots containing secrets.

See [HACKING.md](../HACKING.md) for local test commands, [TASKS-PWA.md](TASKS-PWA.md) for preview-origin checks, and [IMPROVEMENTS.md](IMPROVEMENTS.md) for active blockers referenced below.

| Check | Expected Result | Physical Device Result |
| :--- | :--- | :--- |
| **HTTPS & launch** | Safari trusts the certificate. Home Screen standalone launch shows setup without sample approvals or Design Lab banner. | **Verified** on physical iPhone 15 over public Cloudflare Workers HTTPS (`https://<hub>.workers.dev`, `sudoloco-hub`, no Design Lab banner). |
| **Pairing** | Scan or paste a new host code, compare the confirmation fingerprint/identity, and register a passkey. The host lists the device with passkey enrolled. | **Partial** on physical iPhone 15: live camera QR scan, Face ID passkey creation, native host confirmation, and live `iroh` relay connection verified (`Remote sudo disarmed`, passkey enrolled on host). A virtual authenticator passed full-code comparison with the Mac daemon. Repeat on a physical iPhone, checking all four rows before approving. |
| **Reopen** | Fully close and reopen the standalone app. The same host reconnects without another registration. | **Pending** |
| **Multiple devices** | Pair a second host. Confirm simultaneous requests open the matching device on Review, and disconnecting one leaves the other live. | **Pending** |
| **Forwarded alerts** | Forward a harmless alert, background the app, and reopen. Source and decision appear once without manual host selection. | **Pending** |
| **Screen insets** | Check bottom safe area, pairing controls, and tab bar in portrait and landscape with the keyboard open and closed. | **Pending** |
| **Approval** | Request a harmless privileged operation on the isolated host. Verify the exact command, cancel the first passkey prompt, and retry; only a confirmed assertion approves. | **Pending** |
| **Denial** | Deny a separate request with a short note. The terminal receives the note and falls back to local authentication. | **Pending** |
| **Push** | With `sudoloco-hub` configured, lock the phone, request approval, verify the neutral blind wake banner, then confirm the app badge clears after handling. | **Partial** on physical iPhone 15: live subscription and blind Web Push delivery verified (`POST /api/push/wake` → `{"sent":1,"removed":0,"failed":0}`, HTTP 200 to Apple Web Push via deployed `sudoloco-hub`). Lock-screen wake and badge-clear check on a real approval remain **Pending**. |
| **Signed audit log** | Confirm live notification and tamper-evident signed audit entries appear on the matching host. | **Pending** |
| **Live Peek** | Stream a harmless window, then stop. Confirm blocklisted windows stay hidden. | **Pending** |
| **Shell** | Run a read-only command on the selected workstation and confirm the session runs unprivileged. | **Pending** |
| **Vault** | With the optional `--features deadbolt-plugin` bridge enabled, read a dummy field, lock, reopen, and confirm the field is gone. | **Pending** |
| **Offline fallback** | On a direct-only test host, disconnect the phone and confirm `sudo` falls back cleanly to local authentication. | **Pending** |

Stop immediately on any certificate warning, unexpected host identity, unrelated prompt, or failed local fallback. Record the device model, OS version, and failing step without sensitive data.

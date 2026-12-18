# Phone acceptance checklist

Release requirement: verify pairing, reconnects, approvals and background notifications across separate networks with Tailscale and other VPNs disabled. The private test route is temporary.
Use a separate v2 host or VM with a working fallback login. Keep the existing production sudo integration running unchanged. Never share QR codes, pairing URLs, device seeds, tokens or screenshots of secrets.

| Check | Expected result | Device result |
| --- | --- | --- |
| HTTPS and launch | Safari trusts the certificate. Home Screen launch shows setup without sample approvals. | Verified on physical iPhone 15 over public Cloudflare Workers HTTPS (`sudo-touch-hub.newbpwn.workers.dev`, `sudoloco-9be1f4042554ec66`, no Design Lab banner) |
| Pairing | Scan or paste a new host code, compare identity and register a passkey. The host shows the device with passkey enrollment. | Verified on physical iPhone 15: live camera QR scan, Face ID passkey creation, native macOS host confirmation dialog, and live iroh relay connection (`• sudoLoco Mac Test`, `Remote sudo disarmed`, `Passkeys` enrolled on host) |
| Reopen | Fully close and reopen the app. The same host reconnects without another registration. | Pending |
| Multiple devices | Pair a second host. Check simultaneous requests and confirm Review opens the matching device. Disconnect one and verify the other stays live. | Pending |
| Activity | Forward a harmless alert, background the app and reopen. Check that the source and decision appear once without manual host selection. | Pending |
| Screen insets | Check the bottom edge, pairing controls and tab bar in landscape and portrait with the keyboard open and closed. | Pending |
| Approval | On the isolated host request a harmless privileged operation. Verify the exact command. Cancel the first passkey prompt and retry. Only a confirmed assertion approves. | Pending |
| Denial | Deny a separate request with a short note. The terminal receives the note and falls back to local authentication. | Pending |
| Push | With the Worker configured, lock the phone, request approval, check the neutral notification, then check that the badge clears. | Verified live subscription and blind Web Push delivery (`POST /api/push/wake` -> `{"sent":1,"removed":0,"failed":0}` HTTP 200 to Apple Web Push) on physical iPhone 15 via deployed `sudo-touch-hub`; lock-screen badge-clear check on real approval pending |
| Activity | Confirm the live notification and signed audit entries on the correct host. | Pending |
| Live Peek | Verify a harmless window, then stop. Check that blocked windows stay hidden. | Pending |
| Shell | Check the selected workstation with a read-only command. Confirm the user is unprivileged. | Pending |
| Vault | With the optional plugin, check a dummy field, lock, reopen and verify the field is gone. | Pending |
| Offline | On a direct-only test host, disconnect the phone and confirm local fallback. | Pending |

Stop on a certificate warning, unexpected host, unrelated prompt or failed fallback. Record the device model, OS version and failed step without sensitive data.

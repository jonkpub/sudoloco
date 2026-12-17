# One passkey for Activity and Linux

The [preview Worker](src/index.mjs) lets an enrolled agent **request one SHA-256 digest of public sample text**. The coordinator waits for human approval, then runs that one computation on the edge. No provider login, password, vault entry, shell access or delegated browser session is involved.

## Try it from the iPhone

1. Open **SudoLoco** from the private owner page. In Safari choose **Share → Add to Home Screen**, then launch the installed app. Keep the same preview origin throughout.
2. In **Activity → Pair this app**, choose **Pair on this network** if available on the owner's private network. This button appears only when the app has a configured owner endpoint. Otherwise use **Show device QR and code** on the owner page. Select **Pair via QR Code** in the app to scan another screen, or copy the code and select **Paste**, then **Connect**. If clipboard permission is denied, paste manually in the masked field. Keep the QR and code private. Each invitation is valid once for ten minutes.
3. Confirm **Create passkey**, then verify the passkey to sign in. After the session ends, choose **Review with passkey**. The same credential unlocks Activity and a temporary Linux machine. In Activity choose **Machine** and use Terminal and Files on the same guest. Save work you need elsewhere before the session ends.
4. On the owner page, select **Request a sample digest**. In Activity, inspect the requesting agent, operation, input, executor and expiry before approving. Confirm the decision with the passkey. Look for completion and the SHA-256 digest. Submit another sample to exercise denial. Comments record instructions and confer no access.
5. **Revoke all preview devices** removes every preview credential, session, pending invitation and outstanding verification challenge. The Worker requests closure of enrolled machines at the configured host. Check the result. Revocation cannot undo completed work. Agent keys, CLI credentials, older standalone machines and production host pairings have separate lifecycles.

A device invitation grants review access to **all workflows in this preview workspace** and a machine scoped to the credential. Use public test data. The coordinator sees workflow inputs and comments. Older Activity-only enrollments retain their original scope. A new device invitation must be redeemed with a new credential for machine access. Production host approvals continue through the paired host's iroh connection and daemon verifier. A production passkey scoped to a different domain cannot authenticate this preview.

## What gets verified

| Boundary | Enforcement |
|---|---|
| Enrollment | An owner-authorized invitation pins a credential ID and ES256 public key at the exact issuing origin. The invitation establishes trust in the registering client. Hardware attestation is outside this preview. |
| Sessions | A WebAuthn assertion starts a ten-minute session. The app keeps the session in tab-scoped session storage through reloads and stores the credential ID in local storage. Sign-out clears this session. Four sessions per credential are supported. Enrolled credentials and pending invitations share a budget of 16 slots. |
| Machine | The registry assigns one random opaque machine ID per device credential. The caller cannot select a machine. The host issues a connection ticket for the remaining session, with at most 15 seconds to redeem it. The identifier routes the connection and confers no authority by itself. A stable identifier does not guarantee guest persistence. Treat all same-origin code as trusted while a session is active. |
| Writes | Each mobile review action uses a fresh 90-second challenge bound to the exact session, path and body, including the workflow revision. The Worker checks the credential ID, RP ID hash, origin, user presence and verification flags, challenge, type and ES256 signature. The registry consumes each valid assertion once, even across concurrent submissions. A stale revision requires a new decision. |
| Agent identity | An adapter signs a fixed request with its enrolled Ed25519 key. The signature covers the preview origin, agent ID, nonce, timestamp, edge executor, SHA-256 operation and input. A deterministic workflow ID and insert-only creation reject duplicate requests. A signed request cannot be edited or approved using owner or reviewer bearer tokens. |
| Scope | The coordinator accepts up to 1,024 UTF-8 bytes of sample text. It requires a submission timestamp within 60 seconds and expires approval ten minutes after that timestamp. The requested operation can run once. A request returns an ID and expiry only. The agent has no workflow read or decision authority from this endpoint. |

The Worker and its SQLite Durable Objects are trusted to check assertions and enforce approval in this preview. Ordinary CLI fixture workflows retain their existing bearer authorization. Only the signed agent route establishes agent identity. Treat an arbitrary plan's agent label as descriptive. To disable an adapter, remove its public key from the configured allowlist and cancel outstanding requests independently.

## Protocol and tests

Send JSON POSTs to `/v1/passkeys/` with one of the following suffixes. Browser calls require the exact same origin. Use `referrerPolicy: "same-origin"` so WebKit preserves the Origin header. Never put enrollment codes or session tokens in a URL.

| Suffix | Request and result |
|---|---|
| `device-invite` | Owner bearer and an empty object. Returns `code` and `expiresAt`. The QR format is `sl-device:<code>` and the code is 43 base64url characters. Each invitation has an independent slot. |
| `invite` | Legacy Activity-only invitation. Owner bearer and an empty object. Replaces any pending legacy invitation. |
| `revoke` | Owner bearer and an empty object. Applies to the entire preview workspace. |
| `enroll` | Send only `code`, `credentialId` and `publicKeyB64` (64 bytes of P-256 x and y coordinates). |
| `challenge`, `login` | Send `credentialId` for a login challenge. Send the result as `challengeB64` alongside `assertion` to login for a `session` and `expiresAt`. |
| `challenge` for a write | Use the Passkey authorization scheme and session token. Include `credentialId`, the exact `/v1/workflows/…` action path as `path`, and the review `body`. POST `challengeB64`, `assertion` and the unchanged `body` to that action path with the same authorization. |
| `machine` | Send an empty object with the Passkey authorization scheme. A live device session can obtain `machine`, `ticket` and `expiresAt` from the bound host. Missing or expired sessions return 401, Activity-only access returns 403 and an unconfigured host returns 503. |
| `logout`, `remove` | Send an empty object with the Passkey authorization scheme. Logout ends the current session. Remove revokes only this credential, its sessions and its challenges. Both request closure of the associated machine at the configured host. |

WebAuthn wire fields use standard padded base64. The assertion contains `credentialId`, `authenticatorData`, `clientDataJSON` and a DER-encoded `signature`. The [verifier](src/passkeys.mjs) stores hashes of session tokens and invitation codes.

For `POST /v1/agent/request`, configure `MESH_AGENT_KEYS` as a JSON mapping of adapter IDs to base64-encoded 32-byte Ed25519 public keys. Use [the signing helper](submit-agent.mjs) from a trusted adapter only. Check its configured origin before use. Keep signing keys outside the model, client, repository and guest. [The request parser](src/agents.mjs) accepts only `agent`, `nonce` (24 random bytes as lowercase hex), `time` (Unix milliseconds), `input` and `signature`.

Run `npm test` in `worker/mesh` with its development dependencies installed. [The local workerd test](test/passkeys.mjs) uses synthetic ES256 assertions and an ephemeral Ed25519 adapter. It covers invalid origins and signing keys, missing user verification, changed requests, concurrent replay, worker restart, logout, revocation and a signed agent request through approval and digest verification. [Registry tests](test/device.test.mjs) check invitation isolation, expiry, concurrent redemption, enrollment limits, distinct machine IDs, session removal, revocation and legacy scope. The local workerd fixture checks the unavailable-host response. A successful live machine attach, physical iPhone enrollment and Face ID require separate checks.

### Mobile bridge checks

Stage the matching installable app under `/app/` on an isolated local Worker. Use disposable owner and node credentials with separate `linux` and `browser` nodes. Each test run registers new device credentials. Leave the private owner endpoint unset. Keep the fixture workspace separate from any shared or live deployment. Run these from the checkout root with the site's Playwright dependencies, full Chromium and WebKit installed. Set `MESH_TEST_PORT` to the Worker port and `LOCAL_ENV` to its private local environment file.

```sh
node --env-file="$LOCAL_ENV" scripts/mesh-phone-check.mjs
node --env-file="$LOCAL_ENV" scripts/mesh-transfer-check.mjs
node --env-file="$LOCAL_ENV" scripts/mesh-transfer-check.mjs wk
```

The checks use Rune mirror geometry to tap the actual Activity and pairing controls. The phone check confirms that both animated cards appear, feeds generated QR pixels through a synthetic camera to the shipped decoder, and verifies camera release. It covers passkey enrollment, comments, approval, denial, session reuse on reload, sign-out and signing in again. The transfer check fills the masked invitation field and verifies single-use delivery with two fixture node clients. Both checks use the installed bridge API for review actions. Chromium uses a virtual passkey. WebKit runs its own page and network calls while a same-origin Chromium virtual authenticator handles the credential calls. These checks do not verify the iOS credential picker, native biometrics or every canvas control.

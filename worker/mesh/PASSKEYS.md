# One Passkey for Activity and Linux

> **Maturity:** 🟢 **Hardened & `workerd`-Tested** (Preview Workspace Scope)
> - **Verified in CI (`mesh-worker`):** [`src/passkeys.mjs`](src/passkeys.mjs) and [`src/agents.mjs`](src/agents.mjs) are exercised against real local `workerd` via [`test/worker.test.mjs`](test/worker.test.mjs) -> [`test/passkeys.mjs`](test/passkeys.mjs), plus unit suites [`test/device.test.mjs`](test/device.test.mjs) and [`test/agents.test.mjs`](test/agents.test.mjs).
> - **Disclosures & Remaining Gaps:** Scoped to 1,024-byte UTF-8 SHA-256 sample requests and scoped temporary Unkernel Linux grants (no provider login, vault entry, or host `sudo`). `POST /v1/passkeys/machine-control` is verified in unit tests ([`test/device.test.mjs`](test/device.test.mjs)) and still needs an HTTP router `workerd` integration test (tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)). Physical iPhone Face ID enrollment, live machine attach, and Playwright bridge checks are manual and **not** run in CI.

The [preview Worker](src/index.mjs) lets an enrolled agent **request one SHA-256 digest of public sample text**. The coordinator waits for human approval, then runs that one computation on the edge. No provider login, password, vault entry, host shell access, or delegated browser session is involved.

## Try It from the iPhone

1. Open **SudoLoco** from the private owner page. In Safari choose **Share → Add to Home Screen**, then launch the installed app. Keep the same preview origin throughout.
2. In **Activity → Pair this app**, choose **Pair on this network** if available on the owner's private network (this button appears only when the app has a configured owner endpoint). Otherwise use **Show device QR and code** on the owner page. Select **Pair via QR Code** in the app to scan another screen, or copy the code and select **Paste**, then **Connect**. If clipboard permission is denied, paste manually in the masked field. Keep the QR and code private; each invitation is single-use and valid for ten minutes.
3. Confirm **Create passkey**, then verify the passkey to sign in. After the session ends, choose **Review with passkey**. The same credential unlocks Activity and a temporary Linux machine. In Activity choose **Machine** and use Terminal and Files on the same guest; save any work you need elsewhere before the session ends.
4. On the owner page, select **Request a sample digest**. In Activity, inspect the requesting agent, operation, input, executor, and expiry before approving. Confirm the decision with the passkey and check completion and the SHA-256 digest. Submit another sample to exercise denial. Comments record instructions and confer no access.
5. **Revoke all preview devices** removes every preview credential, session, pending invitation, and outstanding verification challenge, and requests closure of enrolled machines at the configured `MACHINE_HOST`. Revocation cannot undo completed work. Agent keys, CLI credentials, standalone machines, and production host pairings have separate lifecycles.

A device invitation grants review access to **all workflows in this preview workspace** and one machine scoped to the credential. Use public test data: the coordinator sees workflow inputs and comments. Older Activity-only enrollments retain their original scope; a new device invitation must be redeemed with a new credential for machine access. Production host `sudo` approvals continue through the paired host's direct iroh connection and daemon verifier; a production passkey scoped to a different domain cannot authenticate this preview.

## What Gets Verified

| Boundary | Enforcement |
| :--- | :--- |
| Enrollment | An owner-authorized invitation pins a credential ID and ES256 public key at the exact issuing origin. The invitation establishes trust in the registering client; hardware attestation is outside this preview. |
| Sessions | A WebAuthn assertion starts a ten-minute session. The app keeps the session in tab-scoped session storage through reloads and stores the credential ID in local storage. Sign-out clears this session. Up to four sessions per credential are supported; enrolled credentials and pending invitations share a budget of 16 slots. |
| Machine | The registry assigns one random opaque machine ID per device credential; callers cannot select a machine. The host issues a connection ticket for the remaining session, redeemable for at most 15 seconds. The identifier routes the connection and confers no authority by itself, and does not guarantee guest persistence. Treat all same-origin code as trusted while a session is active. |
| Writes | Each mobile review action uses a fresh 90-second challenge bound to the exact session, path, and body (including workflow revision). The Worker checks credential ID, RP ID hash, origin, UP + UV flags, challenge, type, and ES256 signature. Each valid assertion is consumed once even across concurrent submissions; stale revisions require a new decision. |
| Agent identity | An adapter signs a fixed request with its enrolled Ed25519 key covering preview origin, agent ID, nonce, timestamp, edge executor, SHA-256 operation, and input. A deterministic workflow ID and insert-only creation reject duplicates. A signed request cannot be edited or approved with owner or reviewer bearer tokens. |
| Scope | Up to 1,024 UTF-8 bytes of sample text; submission timestamp within 60 seconds; approval expires 10 minutes after submission. The operation runs once, returning only an ID and expiry; the agent receives no workflow read or decision authority. |

The Worker and its SQLite Durable Objects are trusted to check assertions and enforce approval in this preview. Ordinary CLI fixture workflows retain their bearer authorization. Only `POST /v1/agent/request` establishes agent identity; treat an arbitrary plan's `agent` label as descriptive. To disable an adapter, remove its public key from `MESH_AGENT_KEYS` and cancel outstanding requests independently.

## Protocol & Endpoints

Send JSON `POST` requests to `/v1/passkeys/<suffix>`. Browser calls require the exact same origin (use `referrerPolicy: "same-origin"` so WebKit preserves `Origin`). Never place enrollment codes or session tokens in URLs.

| Suffix | Request and Result |
| :--- | :--- |
| `device-invite` | Owner bearer + `{}` (or `{ scopes: [...] }` — see [`MACHINE_ACCESS.md`](MACHINE_ACCESS.md)). Returns `code` (43 base64url chars; QR format `sl-device:<code>`) and `expiresAt`. Each invitation uses an independent slot. |
| `invite` | Legacy Activity-only invitation (owner bearer + `{}`). Replaces any pending legacy invitation. |
| `revoke` | Owner bearer + `{}`. Revokes all credentials, sessions, invitations, and challenges workspace-wide and requests closure of bound machines. |
| `enroll` | `{ code, credentialId, publicKeyB64 }` (64-byte uncompressed P-256 `x \|\| y`). |
| `challenge`, `login` | Send `{ credentialId }` for a login challenge, then `{ challengeB64, assertion }` to `login` for `{ session, expiresAt }`. |
| `challenge` (for writes) | `Authorization: Passkey <session>` + `{ credentialId, path, body }` where `path` is `/v1/workflows/…` or `/v1/passkeys/machine-control`. Submit `{ challengeB64, assertion, body }` to that exact path with the same session header. |
| `machine` | `Authorization: Passkey <session>` + `{}` (or narrower `scopes`). Returns `{ machine, ticket, expiresAt, scopes, canApproveControl }` from `MACHINE_HOST` (`401` missing/expired session, `403` Activity-only, `503` unconfigured host). |
| `machine-control` | `Authorization: Passkey <session>` + fresh user-verified assertion bound to `{ machine, operation: "terminal.control", expiresAt }` to unlock writer control on the active session (see [`MACHINE_ACCESS.md`](MACHINE_ACCESS.md)). |
| `logout`, `remove` | `Authorization: Passkey <session>` + `{}`. `logout` ends the current session; `remove` revokes only this credential, its sessions, and its challenges. Both request machine closure at `MACHINE_HOST`. |

WebAuthn wire fields use standard padded base64. The assertion carries `credentialId`, `authenticatorData`, `clientDataJSON`, and a DER-encoded `signature`. [`src/passkeys.mjs`](src/passkeys.mjs) stores hashes of session tokens and invitation codes.

For `POST /v1/agent/request`, configure `MESH_AGENT_KEYS` as a JSON map of adapter IDs to base64-encoded 32-byte Ed25519 public keys. Use [`submit-agent.mjs`](submit-agent.mjs) only from a trusted adapter after verifying its target origin; keep signing keys outside models, clients, the repo, and guests. [`src/agents.mjs`](src/agents.mjs) accepts only `{ agent, nonce (24 random bytes lowercase hex), time (Unix ms), input, signature }`.

## Automated Tests

```sh
cd worker/mesh
(cd volumes && npm ci)
npm ci
npm test
```

- [`test/worker.test.mjs`](test/worker.test.mjs) -> [`test/passkeys.mjs`](test/passkeys.mjs) (**real local `workerd`**, CI job `mesh-worker`): synthetic ES256 assertions and an ephemeral Ed25519 adapter testing invalid origins/keys, missing UV, mutated bodies, concurrent replay, Worker restart, logout, revocation, unavailable-host `503`, and end-to-end signed agent approval + digest verification.
- [`test/device.test.mjs`](test/device.test.mjs) (CI job `mesh-worker`): unit tests for invitation isolation, expiry, concurrent redemption, 16-slot budget, distinct machine IDs, session removal, revocation, legacy scope, and `machine-control` elevation. **Gap:** `machine-control` still needs an HTTP router `workerd` integration test in [`test/passkeys.mjs`](test/passkeys.mjs) (tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)).
- [`test/agents.test.mjs`](test/agents.test.mjs) (CI job `mesh-worker`): Ed25519 agent request parser/verifier unit tests.
- [`test/machine-grant.test.mjs`](test/machine-grant.test.mjs) (**real Miniflare / `workerd`**, CI job `mesh-worker`): signed coordinator-to-host grants and `Machine` DO WebSocket scope enforcement (see [`MACHINE_ACCESS.md`](MACHINE_ACCESS.md)).

### Manual Mobile Bridge Checks (Local Only — Not in CI)

> [!NOTE]
> `scripts/mesh-phone-check.mjs` and `scripts/mesh-transfer-check.mjs` import `scripts/mesh-review-test.mjs`, which currently resolves `playwright` and `qrcode` from `../site/package.json` — broken after `site/` was extracted from this repository (tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)).

Once Playwright (`chromium` + `webkit`) and `qrcode` dependencies are available, stage the matching installable app under `/app/` on an isolated local Worker with disposable owner and `linux`/`browser` node credentials (leaving the private owner endpoint unset), set `MESH_TEST_PORT` and `LOCAL_ENV`, and run from the checkout root:

```sh
node --env-file="$LOCAL_ENV" scripts/mesh-phone-check.mjs
node --env-file="$LOCAL_ENV" scripts/mesh-transfer-check.mjs
node --env-file="$LOCAL_ENV" scripts/mesh-transfer-check.mjs wk
```

These checks tap Activity and pairing controls using Rune mirror geometry, feed synthetic QR pixels through a mock camera, and exercise passkey enrollment, comments, approval, denial, reload session reuse, sign-out/sign-in, and single-use fixture transfers (Chromium uses a virtual authenticator; WebKit delegates credential calls to a same-origin Chromium virtual authenticator). They do not verify the native iOS credential picker, hardware biometrics, or every canvas control.

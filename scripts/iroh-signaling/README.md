# Standalone Iroh signaling prototype (native host-side)

This opt-in unprivileged Node 24 sidecar implements the separately versioned
`iroh-discovery-v1` contract from [iroh-signaling](https://github.com/jonkpub/iroh-signaling).
It is not linked into the root daemon and does not open the PAM, agent or vault
sockets, read daemon state, use existing SudoLoco host secrets, register peers,
or forward any application payload. It does not replace the existing Worker
history, encrypted audit, notification/rules and Web Push plane.

Use an owner-pre-enrolled, separate Ed25519 signing identity, held in a
user-owned regular file mode 0600. Use a dedicated test endpoint and verify the
canonical 64-lowercase-hex Iroh public-key pin through independent trusted
enrollment. Do not assume the registry is trusted to authorize a direct peer.
This prototype does not open an Iroh connection. The consumer must compare
the pin to its locally enrolled peer and use its existing Iroh 1.7 direct
endpoint and ordinary app authorization, never a registry response as authority.

Install: `npm ci --ignore-scripts`.
Commands (replace the placeholder values locally):
```
node sidecar.mjs watch host https://example.invalid registry-id host-id host-id HOST_PIN key.pem
node sidecar.mjs watch client https://example.invalid registry-id client-id host-id HOST_PIN key.pem
node sidecar.mjs discover client https://example.invalid registry-id client-id host-id HOST_PIN key.pem
node sidecar.mjs wake client https://example.invalid registry-id client-id host-id HOST_PIN key.pem
```
HOST_PIN is the actual 64-character hex key (not the literal placeholder).
The watch process consumes metadata events only. It emits presence/offline
notices and observes blind wake requests. No local command is run in response.
It schedules at most one retry after a closed control session, five attempts
within two minutes, and stops on protocol revocation. A healthy connection
has no polling or timers. WakeGate is provided for a future long-lived client
to coalesce explicit wake attempts and respect the current 15-second Worker
budget. The one-shot CLI never retries. Re-run manually only after 15 seconds,
or any larger Worker-reported delay.

## Verification

`npm test` tests local logic. For interop, clone the separate repo at tested
commit `2e7912b7bdb17ea1f45900eabdc639d70dc4a5e0`, install its locked
dependencies, then run `IROH_SIGNALING_CHECKOUT=/absolute/path/to/checkout npm test`.
The test executes the real SQLite Durable Object in local workerd including
forced hibernation, signed discovery, connect and blind wake; the supervisor
timing tests use simulated socket events. No physical Iroh or browser client
test is implied.

## Migration boundaries

An eventual native Rust integration can replace the separate sidecar with
a narrowly scoped control-only module, using existing reqwest and
tokio-tungstenite dependencies and a separate signing key. The existing
daemon startup uses `iroh_node::start_endpoint` and mounts explicit auth,
stream, and vault ALPNs. Keep those untouched, including the existing paired
peer and WebAuthn rules; independently encode the enrolled Iroh key for this
registry contract (verify canonical encoding on actual pinned Iroh version).
A wake event must not alter policy, enroll a peer or initiate privileged
actions. Keep sealed notifications/history on the existing Worker. PWA and
native iOS clients need their own separately reviewed integration; this
prototype introduces no new credentials, network listeners or live service.

Current protocol limitations: Worker wake budget is per host, and client wait
must be at least 15 seconds for retrying wake requests; early reconnect hints
do not override that. Host reconnect/disconnect presence is advisory and never
authorizes a direct call. Do not enable automatic privileged action or relay.

## Optional PWA staged adapter

This branch also adds `crates/app/web/signaling-client.mjs` and
`signaling-presence.mjs` and copies them into the built shell. Its explicit
`locoBridge.startSignaling(config)` accepts only the currently paired host,
with an independently verified canonical hex pin and a dedicated non-extractable
Ed25519 key. It is off by default; no user credential onboarding or persistence
is implemented. Callers must provide an origin-appropriate key and independently
owner-enrolled registry configuration. `stopSignaling()` fences the active
session on app lock, page leave, host switch, or forget. Presence status is
advisory, not connected to approval, direct Iroh dial or service execution.

Actual Chromium/HTTPS workerd signaling harness lives in standalone repository
branch `test/browser-smoke`. That checks the browser modules, not this complete
WASM app. The full PWA build and physical WebKit/phone verification are still
required; canonical pin conversion for non-hex paired node representations
is deliberately unsupported. No production activation performed.

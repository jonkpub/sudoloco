# Remote Unkernel interface access

The preview has one temporary Linux guest per device enrollment. Its browser
can attach up to four sockets at once. A viewer can observe the terminal
while a different viewer lists files. Neither needs a graphical desktop.

## What the owner grants

An owner can restrict a new device invitation by sending a `scopes` array to
`POST /v1/passkeys/device-invite`. For a file browser, send
`{"scopes":["filesystem.list","filesystem.read"]}`. An empty object is the
full device invitation used by the private pairing page. Reviewer invitations
have no machine access. The registry stores the ceiling against the one-use
invitation, then against the credential's assigned machine. Missing policy
records fail closed.

| Scope | What the Linux host accepts |
| --- | --- |
| terminal.read | Subscribe to a PTY, including replay and shell metadata |
| terminal.spawn | Start the initial shell when none exists |
| terminal.input | Type while holding the current writer lease and release it |
| terminal.resize | Resize a PTY while holding its writer lease |
| terminal.control | Acquire an available writer lease or start another shell |
| filesystem.list | List directories under /root |
| filesystem.read | Read bounded file contents under /root |

Every terminal scope requires terminal.read. Control also requires input.
Starting another shell requires both spawn and control. Neither the invitation
nor a login automatically activates control. Existing device records retain
their previous six interfaces and can request control. Control is unavailable
to invitations whose ceiling excludes it.

**Grant terminal input only to a trusted operator.** The shell runs as root
inside the disposable Linux guest. A writer can use shell commands to access
guest files, including when the structured file API is unavailable. These
scopes protect interfaces. Confining untrusted workloads would also need
guest or OS isolation. The guest has no network adapter enabled.

## From session to socket

1. A passkey session lasts up to ten minutes. POST an empty object to
   `/v1/passkeys/machine` for the active scopes or request a narrower
   `scopes` array. An attempted expansion fails. The browser cannot select
   another credential or machine.
2. To enable control, request a challenge with the registered credential,
   the exact path `/v1/passkeys/machine-control` and the body containing
   `machine`, `operation` set to `terminal.control`, and the existing
   `expiresAt`. Submit that body, the challenge and a fresh user-verified
   assertion to the same path. One assertion covers only that session,
   machine, operation and deadline. Reconnect to request the new scope.
   Already open sockets retain their prior scopes.
3. The coordinator sends an HMAC-SHA256 grant over a private service binding.
   Its signed tuple covers the host audience, policy version, machine, action,
   credential and session digests, exact scopes, issue time, expiry and nonce.
   The Machine DO checks its own identity, verifies the MAC and consumes the
   nonce in SQLite. It issues a separate one-use bearer socket ticket for at
   most 15 seconds. Keep tickets and session information private. A copied
   unused ticket can be raced during this window.
4. Each peer keeps its own expiry. An allowlist filters incoming commands
   and outgoing data. The guest adapter applies the bounded PsychoScript
   policy before protected work and rechecks the peer after asynchronous
   decisions. A new lease cannot extend an older socket. A closed peer
   loses input and output immediately at the enforcing host.
5. Signing out or removing the credential requests a close of all sockets
   and outstanding tickets on that machine. The existing private service
   binding can also close during a rolling upgrade. If that RPC fails, the
   host still enforces its own expiry. The guest may disappear on eviction
   or after 90 seconds with no viewers. A machine ID does not promise a
   persistent filesystem.

## Reproduce the checks

In worker/mesh run `npm ci` and `npm test`. The Machine test uses local
workerd and a deliberately over-sharing guest to check the outbound filter.
To verify actual Linux, install the pinned dependencies inside volumes, copy
`node_modules/unkernel/dist/unkernel.wasm` to `unkernel.wasm` there and run
`bash bundle`. From worker/mesh run
`REAL_GUEST=1 node --test test/machine-grant.test.mjs`.
It checks simultaneous shell input, a read-only observer and file access on
one boot, denied actions, ticket replay, expiry and revocation. All fixtures
are synthetic and local. Physical iPhone and hosted tests are separate.

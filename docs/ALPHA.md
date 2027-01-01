# SudoLoco 0.2.0 alpha

**Target: `v0.2.0-alpha.1` · development builds only.** No installer or host is
approved for production use. Use disposable Macs and Linux VMs with an
independent recovery login. Keep the current sign-in and sudo setup on your
daily machine intact.

A developer starts a task, then steps away. The phone identifies the requesting
host, shows the command and available process context, and offers **Approve**,
**Reply** and **Decline**. A reply such as “Show me the config test first” grants
no access. Where a terminal is available the caller receives the message and
can make a fresh request.

## Scope

One installation covers a single developer and one host. Test the same phone
build against each platform separately. Revoke the old pairing before switching.

| First test target | Files under review | Local recovery |
| --- | --- | --- |
| Apple silicon Mac, macOS 26 | `loco` and `pam_sudoloco.so` | Original `sudo_local`, password and any existing Touch ID path |
| Ubuntu 24.04 LTS, x86-64 | `loco` and `sudoloco-pam` | Original sudo service and password path |

| Area | Initial private test | Deferred |
| --- | --- | --- |
| Host | One terminal host, platform PAM integration and local recovery | Menu-bar app, desktop control and fingerprint helper |
| Phone | One paired iPhone, installed web app, foreground review | Native iOS app, additional hosts and background push |
| Authority | Host-confirmed pairing, passkey verification, manual decisions, expiry, disarm and revocation | Automatic approval, VM gates, credentials, Vault and Deadbolt |
| Context | Host, requester, PAM account, command, available process context and decision history | Screenshots, Live Peek, Quick Shell, transfers and desktop alerts |
| Connectivity | Direct authenticated peer communication, existing transport | Required hosted accounts, Mesh execution and remote orchestration |

The table describes the target. A check below stays open until the corresponding
behavior has been verified. Keep optional capabilities in development. Omit
unneeded services from the alpha distribution, close their host entry points
and remove the corresponding controls. A hidden button is insufficient.

A decision describes **authentication**. Local sudo policy still applies,
cached credentials may avoid a prompt, and local authentication can still
succeed after a remote refusal. The log records the decision. It does not
establish that a command ran or identify which biometric sensor was used.

### What the phone can show

On [Ubuntu](https://manpages.ubuntu.com/manpages/noble/en/man5/sudoers.5.html),
sudo usually authenticates the caller. **Requester** is `PAM_RUSER` and
**PAM account** is `PAM_USER`. They can be identical. Neither field tells
you which account will run a command. Compare both with the terminal.

The Linux helper reads the parent process's arguments from `/proc`. It
sends up to five short process names for ancestry. On macOS the module
reads the current sudo process's argument vector, without reading the
environment, and reports only `sudo` in the process chain. It requires
the requester and authentication account to match the configured owner.
See [Apple's sudo PAM integration](https://github.com/apple-oss-distributions/sudo/blob/802f972bdc92b5d54dea338bfcc1ac7ad30d1ef6/sudo/plugins/sudoers/auth/pam.c#L216-L240).

Both preserve argument boundaries and quote empty or complex arguments
as JSON strings. Treat this display as observed context. Do not copy and
execute it. Directory and process names can be incomplete or user-controlled.
Only approve a request you recognize and initiated yourself.

On the phone, read to the end of the command before responding. Long
arguments wrap across lines. Scroll to compare the entire request with the
terminal. If the list of requests changes, review it again from the top.
When anything is missing or unexpected, decline and check the terminal.

Only the `sudo` authentication phase is eligible. The alpha requires a
process ID, two printable ASCII account names (up to 64 bytes each)
and a printable ASCII command (up to 1,024 bytes after quoting). Missing,
partial or unsupported context leaves authentication local. Rejected
input creates no phone request and no signed phone decision. The host and
helper bound each socket message while reading and require a complete line.

## Opt-in host build

### Apple silicon package

Use a disposable Mac and an unprivileged account. The module check needs
the Apple command line tools. It builds both variants, opens the alpha
bundle in a test process and checks synthetic requests and replies over a
socket pair. It never starts a live authentication session.

```sh
bash scripts/build-alpha-mac.sh --check-module
```

For the complete host check use a clean checkout with Python 3.11+ and
Rust 1.101.0. Fetch the locked dependencies before going offline. The
test sends the native fixture through the Rust socket handler and checks
that an unpaired host refuses it. The live `sudo` service remains untouched.

```sh
cargo fetch --locked --target aarch64-apple-darwin
bash scripts/build-alpha-mac.sh --test
mkdir -p dist
bash scripts/build-alpha-mac.sh dist/alpha-macos
python3 scripts/check-alpha-host.py dist/alpha-macos --check-phone
```

The output is a terminal host and native PAM bundle. The package check
verifies the arm64 Mach-O roles, local code signatures, fixed module
socket and offline CLI controls. `--check-phone` also passes the QR
payload to the same parser used on the iPhone. For two fresh release
builds, run `bash scripts/check-alpha-rebuild.sh macos`. The macOS
job uses frozen Cargo and Clang on a disposable runner. The deployment
target is 14.0; only macOS 26 is in the initial acceptance matrix.

Apple's linker adds an ad hoc signature. It establishes neither the
publisher's identity nor whether system sudo can load the module. Verify
the final signing and distribution requirements, live loading, local
fallback and restoration independently before trials. Never use the
development app's system installer or change platform protections.

For the [proposed trial](ALPHA-TRIAL.md), the root host requires
`/var/db/sudoloco-alpha` (`0700`) and its fixed `pam.sock` (`0600`).
The module checks the directory, socket, root peer and a root-only
`owner` file naming the enrolled local UID. Test both platforms with
the same pairing rules, expiry, disarm and revocation checks below.

### Linux package

Development builds keep the existing features. For an isolated **Linux**
test build, enable `alpha` on **both** the daemon and the PAM helper. These
commands build and test local artifacts; they do not install either binary:

```sh
cargo test --locked -p sudoloco-daemon -p sudoloco-pam --features alpha
cargo build --locked --target-dir target/alpha -p sudoloco-daemon --bin loco --features alpha
cargo build --locked --target-dir target/alpha -p sudoloco-pam --features alpha
target/alpha/debug/loco --help
```

Only `loco` and `sudoloco-pam` belong in the Linux bundle. Do not use the
full-product installer. No live PAM change is part of this check.

### Shared pairing rules

- Use a clean host. On Linux the profile defaults to `/var/lib/sudoloco-alpha`,
  `/etc/sudoloco-alpha/env` and `/run/sudoloco-alpha/pam.sock`. Keep data,
  sockets, and browser storage separate from every other build. Never point a
  test at existing keys, a development state file or a real service socket.
- Set `SUDOLOCO_RP_ID` to the exact lowercase hostname serving the trusted
  phone app at `https://<hostname>` (default port). Leave
  `SUDOLOCO_WORKER_URL` unset. The host pins that origin even without a
  Worker. iroh still uses its configured discovery and relay infrastructure.
- Stop any existing alpha daemon before starting `loco pair` in a foreground
  terminal. Keep the session open. An alpha QR is private, single-use, and
  expires five minutes after issue. A new QR invalidates the previous one.
  `loco qr` alone does not start the host or give a service a terminal. If
  saving a QR, use a new file in a private directory. Never share it, send
  it to the log or include it in a screenshot.
- Compare the full host NodeID before creating a passkey. Compare the entire
  fingerprint on both devices, then type all 64 lowercase hex characters
  at the terminal and press Enter within 50 seconds. A mismatch, timeout or
  missing terminal stops enrollment. There is no background GUI confirmation.
- If the phone stops waiting after sending the enrollment, check `loco status`
  on the host. A lost acknowledgement can leave a confirmed phone paired.
  Revoke the old phone before trying a new pairing, even on the same device.
- Only the auth protocol is registered. The allowlist covers pairing, status,
  liveness, decisions and requests for activity. It rejects delivery changes,
  screenshots, transfers, shell, stream and credential operations even from a
  paired client. The local admin socket only revokes. No desktop agent,
  secrets broker, policy evaluation or fingerprint helper starts.
- Use `loco toggle --armed false` to pause remote approval. Re-arming with
  `loco toggle --armed true` requires a fresh request. The host tracks each
  pause even when the two commands occur between status checks. Pausing
  with pending requests disconnects the phone to clear its prompts. Use
  `loco status` and `loco revoke <full-node-id>` with the running daemon.
  The host can replay recent signed decisions to the same pairing. Verify
  reconnects and revocation on physical hardware before inviting testers.

### Isolated Linux package checks

The Linux verification target is **Ubuntu 24.04 LTS, x86-64**, on a clean
disposable VM. This is a test target. Hardware and recovery sign-off are
still open. Start from a reviewed revision and record the commit, OS,
`rustc -Vv`, `cargo -V`, Casket version and binary checksums. Use a regular
user, a clean checkout, the locked Cargo dependency cache, and the project's
pinned Casket runner. With those prerequisites already in place:

```sh
mkdir -p dist
python3 scripts/casket-build.py dist/alpha-linux --alpha
python3 scripts/check-alpha-host.py dist/alpha-linux/host
sha256sum dist/alpha-linux/host/{loco,sudoloco-pam}
```

Use a new destination for each build. Inspect only binaries you just built
from trusted source. The checker runs `loco` with synthetic settings and a
temporary state directory. It validates the file list, helper socket, CLI,
QR profile, disarm and rearm. It never runs `sudoloco-pam`, starts iroh,
installs a service or changes system authentication. CI runs the same inner
Cargo build in debug mode and checks the output; the Casket sandbox and
release builds have a separate check below. The CI check also
passes the newly generated, offline QR and command output directly to the
phone parser. No enrollment or network connection occurs.

To check fallback without installing anything, run this as a regular user
on the Linux target:

```sh
python3 scripts/check-alpha-recovery.py
```

The check asks Linux-PAM to load a private test service using
`pam_start_confdir`. Two temporary programs model the phone and local
authentication. It checks call order, refusal, missing helper, fallback
and restoration of the fixture's bytes, permissions, owner and group. It
never invokes the real helper, asks for a password, calls sudo, or edits
a system service. `--files-only` checks just the backup and restoration
on other Unix systems. Neither check proves real password recovery.

**Stop after these checks.** The full-product setup, install and uninstall
scripts manage a different service and PAM configuration. An alpha installer
and tested rollback are still required. See the [disposable-host trial](ALPHA-TRIAL.md)
for the acceptance procedure and evidence to collect.

### Repeatable build check

The [alpha build rehearsal](../.github/workflows/alpha-build.yml) runs
on the release line and on pull requests that change host or phone
sources, Cargo dependencies or the build scripts.
It records the commit, Git tree, toolchain and SHA-256 file list for two
fresh builds of each target. Compare both the tree and the manifest digest
for the same target across runners. It retains no executables and publishes no release.

Use the Apple silicon commands above for the Mac. Use separate clean,
disposable x86-64 build runners for Linux and the phone. The Linux host check
uses Ubuntu 22.04 with unprivileged namespaces. The Ubuntu 24.04 hosted
runner refused Casket's user mapping. The target for the login and recovery
trial remains Ubuntu 24.04. The phone build runs on Ubuntu 24.04 and needs
the native dependencies for build scripts as well as the WASM graph.

Use Python 3.11+, Rust 1.101.0, the `wasm32-unknown-unknown` target, Node 24,
`wasm-bindgen-cli` 0.2.130 and the verified Casket 0.1.0 runner. Follow
the [Casket host contract](https://github.com/anomalyco/casket/tree/v0.1.0#host-contract).
On Ubuntu 22.04, set `CASKET_LIBC_DEB` to the architecture-specific Ubuntu
package downloaded in the workflow. The script checks the SHA-256 pin and
uses the runner’s `patchelf` to point a temporary copy of Casket at that
loader and library directory. Both Casket processes need the same runtime.
The script compares the executable code and read-only data with the pinned
binary. It leaves the original binary, host libraries and build toolchain intact. On a compatible host, leave that variable unset.
Stop if the runner cannot create the workspace. Leave host protections enabled.

```sh
# Linux host runner
cargo fetch --locked --target x86_64-unknown-linux-gnu
bash scripts/check-alpha-rebuild.sh linux
# Phone build runner
cargo fetch --locked --target x86_64-unknown-linux-gnu --target wasm32-unknown-unknown
bash scripts/check-alpha-rebuild.sh web
```

The check verifies the unpacked Linux x64 runner against the digest from
the pinned archive and rejects extra crate inputs. Linux uses two offline
Casket release builds at fixed paths. The phone check uses fresh
target directories and the Rust release profile without the optional
Binaryen pass. Both check the resulting packages before comparing files.
A literal home, checkout or temporary build path stops the check.
Matching bytes on one runner show local repeatability. Before inviting
testers, compare an independent rebuild of the same revision and review
the exact proposed installation and recovery steps.

## Foreground iPhone build

Build the phone app separately in a fresh output directory. Use Node 24+
for the bundle check. The default web build still produces the complete app.

```sh
cargo test --locked -p sudoloco-app --features alpha
scripts/build-web.sh --alpha --opt
node scripts/check-alpha-web.mjs dist/alpha-web
```

The release profile enables Rust size optimization. `--opt` also runs
Binaryen's `wasm-opt` if installed. Check the build log and record its
version or the skipped pass when comparing builds.

Use a dedicated, trusted HTTPS origin with no development app, old service
worker or unrelated scripts. Anyone who can replace the app can change the
review screen. Open that origin in Safari, add it to the Home Screen, then
launch the installed app. Use the foreground `loco pair` QR or its pairing
JSON. Check the entire host NodeID before creating the passkey, then compare
the entire phone fingerprint before confirming in the host terminal.

The app has **Requests**, **History** and **Host**. It restores only its own
single pairing. The alpha marker in the QR prevents profile mix-ups; the
host enforces permissions independently. The client uses the auth lane and
ignores unrelated events. The service worker caches only the static app.
Keep the phone app open: no background notification or wake is available.
History covers recent signed decisions and may be incomplete.
Forgetting the host on the phone clears local pairing.
Revoke the phone on the host separately, including after a lost phone.

### Virtual WebAuthn check

On a development machine with Node 24+, a current Chromium binary and the
locked Rust dependencies, run the checks in a clean checkout. Set
`CHROMIUM_PATH` to the local browser executable or use the full Chromium
build installed for Playwright. The test dependency stays under
`scripts/alpha-browser/`; it is excluded from both packages.

```sh
npm ci --prefix scripts/alpha-browser --ignore-scripts
node scripts/alpha-browser/check.cjs --bridge
node scripts/alpha-browser/check.cjs --host
node scripts/alpha-browser/check.cjs --web
```

`--bridge` tests the browser code alone. `--host` checks two fresh Chromium
assertions against the Rust verifier. `--web` requires the compiled alpha
bundle. It pastes synthetic pairing JSON from a simulated clipboard, checks
that the full host NodeID is visible and returns to setup without creating
a passkey. It then exercises the bridge directly. The tests use
intercepted HTTPS requests, a simulated Home Screen launch and a virtual
authenticator. They exercise normal registration and a simulated
attestation-only response. No daemon connection, real user credential,
physical device, public TLS certificate or live camera is involved.
The passkey tests block service workers to isolate each new profile.
A separate `--web` profile lets the app register its real worker. Chromium
then goes offline and must reopen the compiled pairing screen from the
worker cache without an existing host. This checks the shell only. Live
requests and approvals require a connection to the paired host.

On the Ubuntu runner, `python3 scripts/check-alpha-host.py --build-for-ci --scan`
also routes the offline CLI's private QR PNG through a simulated camera.
The browser uses the shipped `jsQR` fallback, compares the decoded text
with the CLI payload and checks that the track stops. The fixture never
opens a physical camera or starts pairing.

## Decision history and privacy

The alpha host keeps a contiguous window of signed decisions **in memory**:
up to 32 records and 512 KiB of serialized records, whichever limit comes
first. A new pairing, revocation or daemon restart clears that window.
The durable state file retains the sequence, last hash and pause count.
This feature does not write commands, reply text or records to disk. Running
commands may still leave traces in shell, system and sudo logs.

On connection or when opening **History**, the phone asks the paired host
for that window over the authenticated channel. It verifies the full response
against the pinned signing key before displaying it. A missed live decision
can be recovered while it remains in the window. A gap between verified
windows, including a pause or an eviction, means earlier decisions may be
missing. History cannot reopen a prompt or grant access. The phone keeps
already verified records in the current view
until the app closes or they are replaced. Host revocation cannot erase
information already delivered to a phone.

Only use harmless commands and synthetic data for the trial. The phone can
see the command, working directory, process context and any feedback. Do not
put secrets in a command or in a message. Requests made while the host is
disarmed do not enter the phone's replay window.

## Evidence required before inviting testers

Record the commit, target, command or manual procedure, result and remaining
limitations in the [progress handbook](progress/README.md). Keep pairing
secrets, credentials and identifying host details out of evidence.

- [ ] **Scope:** build the full and reduced configurations in CI. Check the
  packaged file list, CLI, phone navigation, peer capabilities and reachable
  handlers. Direct calls to excluded operations must have no effect.
- [ ] **Trust:** verify full identity comparison, passkey enrollment, cancellation,
  approval, reply and denial. Test expiry, duplicate responses, disarm, revoked
  devices and reconnects. Never grant access because a response is missing.
- [ ] **Recovery:** on each disposable host verify setup, password fallback
  while offline, uninstall and restoration of the original configuration. Keep
  a separate recovery session open throughout.
- [ ] **Hardware:** complete the [alpha trial](ALPHA-TRIAL.md) on
  a physical iPhone with each host across separate networks. Check
  host identity, command display, delivery of feedback and the signed decision
  record. Record simulator results separately. Verify push before enabling it.
- [ ] **Distribution:** document the supported platforms, exact artifacts,
  reproducible build, rollback and known limitations. Inspect release files
  for private data. Stop rollout on any unexpected grant or lockout.

## Release sequence

1. **Interactive preview:** label the simulated phone and disposable Linux
   guest. Keep the existing forwarding exercise distinct from a live PAM test.
2. **Private trial:** after the gates above, start with five volunteers across
   both platforms. Observe
   installation, a harmless request, disarming and removal. Track where testers
   need help and whether anyone comes back.
3. **Public alpha:** after reviewing trial evidence, publish a numbered GitHub
   prerelease with checksums, installation and recovery instructions. A green
   build by itself does not authorize a release.

## Branch policy

- `dev` integrates the full product via focused `feat/*` and `fix/*` PRs.
  Squash reviewed changes. Check the exact PR head before merging.
- `release/0.2.0` starts at a verified `dev` commit. During stabilization accept
  only relevant fixes, packaging, tests and documentation. Bring release fixes
  back to `dev` promptly. Do not bulk-merge later development into the release.
- CI runs for pushes and PRs targeting `dev`, `release/**` and `master`. Use
  separate worktrees when developing and testing a candidate concurrently.
- Tag verified candidates on the release line as `v0.2.0-alpha.1`,
  `v0.2.0-alpha.2`, `v0.2.0-beta.1` and `v0.2.0-rc.1` as needed. Never move a
  published tag. Mark prereleases explicitly in GitHub.
- Keep `master` unchanged until stable review. Promote the reviewed release to
  `master`, tag the verified stable commit `v0.2.0`, reconcile fixes with `dev`
  and retire the release branch. Reserve `hotfix/*` for stable fixes.

See [trust boundaries](trust-boundary.md), [security reporting](../SECURITY.md)
and the [full development backlog](TODO.md). Features deferred here retain
their own test obligations before they can be enabled.

# Remote machine feasibility suite

## Interactive machine

The [phone setup guide](../../../docs/TASKS-PWA.md) covers the deployed preview. Machine is a separate Durable Object from the fixed TaskHost proofs below. Its authenticated WebSocket carries a real guest PTY and read-only structured file requests. Each device invitation is single-use. A signed reconnect uses a fresh nonce, a short-lived socket ticket and one active writer. Pairing metadata survives in SQLite. Guest memory, shell state and files can disappear on eviction. The phone path uses WSS. The independent iroh and volume proofs do not establish those features on this path.

The browser files in public/machine include xterm.js and its fit addon with their upstream licenses. The staging script copies them into the Rune preview scope and keeps them out of the shell cache. Use only disposable data. The shell owns its guest. Restricting the file browser does not restrict shell commands.

## Fixed TaskHost experiments

The authenticated preview runs short, fixed experiments. A TaskHost Durable
Object boots an Unkernel Linux instance with JSPI and a precompiled WASM
module. It uses the bundled initrd, one CPU, 64 MiB of guest memory, no JIT,
no display, no remote shell input and no guest network adapter. The custom
component is the Cloudflare host, not a recompiled kernel. A local 32 MiB
boot failed the kernel's minimum memory check.

## Reproduce

Use Node 26 with JSPI, Rust with wasm32-unknown-unknown, and wasm-bindgen
CLI 0.2.130. Install dependencies here, then run the following.

```sh
npm run build
npm test
```

The live validation used the matching prebuilt iroh 1.7.0 Rust libraries
from the app build and wasm-bindgen 0.2.130. The clean Cargo build recipe
is provided for portability and still needs a clean-room run. The generated
WASM and bundles are ignored. Check the upstream licenses before distributing
guest binaries. Keep credentials, private files and machine inventories out
of the guest and source tree.

Run the live checks against the existing isolated preview using the local
private volumes.env containing VOLUME_TEST_KEY. The test client uses the
fixed HTTPS preview origin and refuses redirects. It creates fresh task IDs
and persistent synthetic records. Never pass private data. Limit test runs
to stay within the free allowance. Test leases last 30 minutes. Expiration
and detach block future reads but do not delete the SQLite records.

```sh
node local-vms.mjs
node suite.mjs
```

The first command boots two local VMs against remote storage. The second
runs three remote checks and prints redacted evidence. An optional file
argument creates a new report without replacing previous results.

* machine-test.mjs checks two independent PTYs on one VM. A writer reattaches
  with the same PID and TTY. A reader inspects the created file. The host
  reads the process table and checks a prohibited write. These are fixed
  operations under PsychoScript. Both shells run as guest root. The policy
  does not sandbox arbitrary shell commands.
* overlap.mjs requires two live VMs to reach a rendezvous after reading
  their shared and private mounts. Each writes a proposal to a local output
  mount. TaskHost commits it through a shared Volume via RPC. The SQL
  transaction allows one compare-and-swap at revision 1. Both guests read
  the winner at revision 2. A mount materializes a 256-character maximum
  record as immutable /mnt/shared/rev-N or /mnt/own/rev-N on demand.
  This avoids stale reads at a reused path. The adapter is neither coherent
  shared RAM nor a general POSIX disk.
* peer-test.mjs uses RPC to exchange the two ephemeral iroh public IDs.
  A separate iroh QUIC connection over n0 carries fixed hello and ack
  messages. The adapter writes each received message into the local guest
  mount and BusyBox reads it. No guest-controlled traffic, persistent
  enrollment, blob transfer or direct UDP path is implied.

For storage recovery run `node remote.mjs start > /private/path/before.json`
before an authorized redeploy. After propagation, within the original
lease, run `node remote.mjs after /private/path/before.json`. This checks
the same object IDs, changed instance IDs, persistent contents and selective
detach. It also checks that an unauthenticated request is rejected in the
first phase. A deployment may briefly return an old route or HTTP 500.
Only retry these disposable tests with new IDs. Reconcile real side effects
before retrying them.

For a separate approved deployment, verify the worker name in
cloudflare.config.ts and use cf. Run bash prepare-preview.sh and check
the dry run before deploying with cf deploy --prebuilt --secrets-file
pointing to the dedicated volumes.env. The entrypoint uses one private
test credential. It is not a production enrollment service. No production
bindings, account secrets or reviewer keys belong in this preview.

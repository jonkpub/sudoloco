# Single-use native blob preview

Two disposable Rust processes communicate over iroh QUIC on IPv4 loopback.
The trusted Python launcher starts both endpoints and coordinates authorization
through private pipes. It sends only the grant and signed receipt over the
pipes. The source serves one raw artifact via iroh-blobs in ordered windows up to 8 MiB. Both endpoints run the bounded PsychoScript policy for each connection. The provider rejects collections, pushes and out-of-order requests.

## Run on macOS or Linux

Use an isolated build directory and Python 3.9+ with Rust 1.91 or newer.
Run from this directory. Keep the database and destination in a private
directory on a local filesystem supporting hard links and directory fsync.

```sh
cargo build --locked
cargo test --locked
python3 -B -m unittest
work=$(mktemp -d)
head -c 4194304 /dev/urandom > "$work/input"
python3 run.py "$work/grants.db" example "$work/input" "$work/output" > "$work/receipt.json"
cmp "$work/input" "$work/output"
"${CARGO_TARGET_DIR:-target}/debug/mesh-blob" verify "$work/output" < "$work/receipt.json"
```

The local operator grants authority by launching the command. Add
`--expect BLAKE3_HEX BYTE_COUNT` to pin a previously trusted artifact.
Otherwise the operator authorizes the source snapshot read at startup.
The optional `--binary` must refer to a trusted build.

## Require a Tasks decision

Set MESH_URL to the preview HTTPS origin and MESH_OWNER to the private owner
credential in the launcher's environment. Run with a fresh ID and output path.

```sh
python3 run.py "$work/grants.db" second "$work/input" "$work/reviewed" --review
```

Open Tasks using the separate reviewer credential. Review the matching
workflow ID printed by the launcher. The task explicitly authorizes a single
local transfer and hashes its exact manifest. The manifest discloses the
transfer ID, ephemeral endpoints, loopback port, length, BLAKE3 hash and
expiry. Use opaque IDs. No paths or file contents are sent to the Worker.
Only a reviewer approval on an unchanged manifest and matching Worker SHA-256
allows the launcher to proceed. This trusts the coordinator and its audit
events. It does not produce a passkey-signed capability. Workflow completion
records approval of the manifest. Delivery is tracked separately in SQLite.

## Failure and recovery

Authority expires after 90 seconds including review. Use a new ID after
denial or expiry. A timed-out review may remain visible in Tasks, but cannot
release the expired transfer. For local cancellation while reserved use
`python3 run.py DB ID --revoke`. The launcher polls while awaiting the
receipt. Revocation can prevent publication but cannot retract received
bytes. An interrupted reservation cannot be retried. Use a separate new
grant after reconciling the outcome.

The destination verifies BLAKE3 and signs the domain-separated grant after
fsync. The source verifies the signature. The ledger spends the grant and
records the signed receipt and private staging path in one transaction.
If publishing fails, resolve any target conflict without overwriting existing
data and run `python3 run.py DB ID --publish`. This rechecks the signature
and staged file and retries publication locally. A crash may leave private
staging files. The standalone verify command checks internal consistency.
Compare the manifest to trusted records before attributing it to a peer.

## Progress and the Unkernel receiver

The native path uses disposable disk-backed stores and 256 KiB application
buffers. The admission ceiling is 4 GiB. Allow space for both stores, the
staged output and metadata. The largest tested transfer is 33 MiB + 1 byte.
Multi-GiB throughput within the lease has not been demonstrated.

Run `python3 run.py DB ID --inspect` to see the current verified offset.
Use `--pause`, `--resume` and `--revoke` with the same DB and ID. Pause
takes effect at the next window boundary while the connection stays alive.
The 90 second deadline still applies. Reconnecting after network loss
and resuming after process death require further work.

Use `--track-mac` in place of `--review` to require a reviewer decision
and a signed Mac claim. Set MESH_NODE_SECRET to the registered Mac secret
in addition to the owner configuration. Use only on the trusted operator
Mac. The owner submits progress comments to Tasks, the Mac reports the
SHA-256 of the manifest only after receipt verification. The coordinator
does not independently authenticate the Linux result. Cancellation is
checked at checkpoints and before confirmation. The local ledger records
publication separately. An interrupted confirmation requires reconciliation.

Add `--guest-assets DIR` to require a local Chromium Unkernel guest for
artifacts up to 8 MiB. DIR contains guest/ from the staged browser demo.
Requires Node 22+, Playwright and Chromium. The host intercepts requests
in-process and mounts only the approved sample read-only. Linux copies it
and runs BusyBox sha256sum. The native adapter terminates iroh and checks
the guest output before signing the target-bound manifest. The guest field
in the returned JSON is diagnostic metadata outside the signature. Both
native processes run as the same OS user. No remote iroh endpoint is implied.

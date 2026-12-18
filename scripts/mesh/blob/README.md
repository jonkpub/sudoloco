# Single-Use Native `iroh-blobs` Preview (`mesh-blob`)

> **Maturity:** 🟢 **Hardened Loopback Core (Local Tests Only — Not Yet Wired to CI or Hosted Mesh)**
> - **Verified Core:** Two disposable Rust processes ([`src/main.rs`](src/main.rs), `iroh 1.7.0` + `iroh-blobs 0.105.0` + `psychoscript`) transfer one raw artifact over **IPv4 loopback** in ordered `8 MiB` windows (admission cap `4 GiB`), gated by bounded PsychoScript policy, Ed25519 domain-separated receipts (`sudoloco/blob-received/1`), and a crash-safe SQLite ledger ([`ledger.py`](ledger.py)).
> - **Disclosures & Remaining Gaps (Tracked in [`docs/IMPROVEMENTS.md`](../../../docs/IMPROVEMENTS.md)):**
>   - **Local tests only — not in CI:** Standalone [`Cargo.toml`](Cargo.toml) / [`Cargo.lock`](Cargo.lock) outside the root Rust workspace; omitted from `.github/workflows/ci.yml`, `scripts/verify.sh`, `scripts/check-anomaly-pins.py`, and `cd scripts/mesh && python3 -m unittest`.
>   - **Loopback only:** Not wired to remote `iroh` discovery or the hosted `worker/mesh/` transfer routes; both processes run as the same OS user.
>   - **Untested optional flags & `site/` dependency:** `--track-mac` and `--guest-assets` have no automated unit tests yet, and [`guest.mjs`](guest.mjs) currently resolves `playwright` via `../../../site/package.json` (broken after `site/` was extracted from the repo).
>   - **Tested size ceiling:** Largest verified transfer is `33 MiB + 1` byte; multi-GiB throughput within the 90-second lease has not been demonstrated.

The trusted Python launcher ([`run.py`](run.py)) starts both ephemeral Rust endpoints and coordinates authorization exclusively over private pipes (only grant metadata and signed receipts cross the pipes). The provider serves one raw blob via `iroh-blobs` in ordered windows up to `8 MiB` and rejects collections, pushes, and out-of-order requests. Both endpoints evaluate bounded PsychoScript policy ([`src/policy.rs`](src/policy.rs)) on every connection.

## Build, Test & Run Locally (macOS or Linux)

Prerequisites: Python 3.9+ and Rust 1.91+ (edition 2024). Keep the SQLite ledger and destination inside a private directory on a local filesystem supporting hard links (`os.link`) and directory `fsync`.

### Run the Test Suite

From `scripts/mesh/blob/`:

```sh
cargo build --locked
cargo test --locked
python3 -B -m unittest -v
```

Or from the repository root (note that [`test_native.py`](test_native.py) locates `debug/mesh-blob` via `CARGO_TARGET_DIR`, defaulting to `./target`):

```sh
cargo build --locked --manifest-path scripts/mesh/blob/Cargo.toml
cargo test --locked --manifest-path scripts/mesh/blob/Cargo.toml
CARGO_TARGET_DIR=scripts/mesh/blob/target python3 -m unittest discover -s scripts/mesh/blob -v
```

To run only the SQLite ledger unit tests without building the Rust binary:

```sh
python3 -m unittest discover -s scripts/mesh/blob -p "test_ledger.py" -v
```

### Run an End-to-End Loopback Transfer

From `scripts/mesh/blob/` (after `cargo build --locked`):

```sh
work=$(mktemp -d)
head -c 4194304 /dev/urandom > "$work/input"
python3 run.py "$work/grants.db" example "$work/input" "$work/output" > "$work/receipt.json"
cmp "$work/input" "$work/output"
"${CARGO_TARGET_DIR:-target}/debug/mesh-blob" verify "$work/output" < "$work/receipt.json"
```

Launching the command grants local authority for the source snapshot read at startup. Add `--expect BLAKE3_HEX BYTE_COUNT` to pin a previously trusted artifact. Any custom `--binary` path must point to a trusted build.

## Require a Tasks Decision (`--review`)

Set `MESH_URL` to the preview HTTPS origin and `MESH_OWNER` to the owner credential, then run with a fresh transfer ID and output path:

```sh
python3 run.py "$work/grants.db" second "$work/input" "$work/reviewed" --review
```

Open Tasks with the separate reviewer credential and approve the printed workflow ID. The review task hashes the exact manifest (`transfer_id`, ephemeral endpoints, loopback port, byte length, BLAKE3 hash, expiry, target — no file paths or contents cross to the Worker; use opaque IDs). Only a reviewer approval on an unchanged manifest with a matching Worker SHA-256 allows transfer to proceed. This trusts the coordinator and its audit events and does not produce a passkey-signed capability; delivery state is tracked separately in SQLite.

## Failure, Revocation & Recovery

- Authority expires after **90 seconds** (including review). Use a new transfer ID after denial, revocation, or expiry; a timed-out review cannot release an expired transfer.
- Cancel locally while reserved with `python3 run.py DB ID --revoke`. Revocation prevents publication but cannot retract bytes already written to staging. Never retry an interrupted reservation under the same ID — reconcile first, then issue a new grant.
- The destination verifies BLAKE3 after `fsync` and signs `sudoloco/blob-received/1\n<manifest>` with its ephemeral Ed25519 endpoint key. The source verifies the signature, and the ledger atomically spends the grant while recording the receipt and private staging path.
- If final hard-link publication fails (e.g., target path conflict), resolve the conflict without overwriting existing data and run `python3 run.py DB ID --publish` to re-verify the signature and staged file and retry publication locally.
- The standalone `mesh-blob verify` command checks internal signature and BLAKE3 consistency; compare the manifest against trusted records before attributing it to a peer.

## Progress Controls, `--track-mac` & Unkernel Guest Verification

The native transfer uses disposable disk-backed `FsStore` instances and `256 KiB` application buffers up to the `4 GiB` admission ceiling (allow disk space for both stores, staged output, and metadata).

- Inspect verified byte progress: `python3 run.py DB ID --inspect`
- Pause / resume / revoke while active: `--pause`, `--resume`, `--revoke` (pause takes effect at the next `8 MiB` window boundary while the connection stays open; the 90-second lease still applies; reconnecting after network loss or process death is not implemented).
- **`--track-mac` (untested in automated suite):** Replaces `--review` to require a reviewer decision plus a signed Mac claim (`MESH_NODE_SECRET` + `MESH_OWNER`; trusted operator Mac only). The owner posts progress comments to Tasks, and the Mac reports the manifest SHA-256 only after receipt verification.
- **`--guest-assets DIR` (untested in automated suite; `guest.mjs` requires Playwright):** Requires a local Chromium Alpine Unkernel guest for artifacts up to `8 MiB` (`DIR` containing staged `guest/` files). [`guest.mjs`](guest.mjs) fulfills requests in-process, mounts the sample read-only, runs BusyBox `sha256sum`, and returns diagnostic metadata outside the Ed25519 receipt signature. Currently blocked on `guest.mjs` resolving Playwright from `../../../site/package.json` (tracked in [`docs/IMPROVEMENTS.md`](../../../docs/IMPROVEMENTS.md)).

See [`../README.md`](../README.md) for the mesh planning and Worker-relayed fixture transfer CLI.

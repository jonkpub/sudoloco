# iroh relay feasibility probe

This local Workerd test uses two distinct transient Durable Objects. Each
object opens an ephemeral iroh endpoint over the standard US East n0 relay.
The Worker pins both public IDs in memory and requests a single fixed
hello and acknowledgement. Neither peer accepts arbitrary payloads.
No lookup, blobs, disk persistence, resume, user input or PWA enrollment
is involved. Outbound WebSockets to n0 are necessary. Peers and the relay
see ephemeral identifiers.

From this directory, build the WASM and place the generated files beside
local.mjs. Use the Rust wasm32-unknown-unknown target and wasm-bindgen CLI
0.2.130. Use a separate output directory for builds on constrained hosts.

```sh
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --remove-name-section --out-dir . \
  "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/probe.wasm"
WORKERD=/path/to/workerd bash local-test.sh
```

A passing check prints `["hello","ack"]`. This is an unauthenticated,
loopback-only diagnostic. Do not publish the harness. A hosted test needs
an authenticated entry point, bounded lifetime and limits on invocation.
The handshake authenticates the in-memory IDs only. The probe grants no
workload authority. During development the build used rustc with pinned
existing dependency artifacts instead of a fresh Cargo build.

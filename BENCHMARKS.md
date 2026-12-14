# sudo-touch-v2 / sudoloco Benchmarks

Measured directly on this host using:

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo run --release -p sudo-touchd --bin bench_sudoloco
```

## Test Environment

- **Host / Kernel**: `Linux 7.3.0-11-1-ARCH aarch64 GNU/Linux` (`Arch Linux ARM`)
- **CPU**: Apple M1 Pro (`Icestorm-M1-Pro` / `Firestorm-M1-Pro`), 8 CPUs (`aarch64`)
- **Rust Toolchain**: `rustc 1.100.0 (0ef1bc386 2026-11-09)` / `cargo 1.100.0 (3acc79c0c 2026-11-05)`
- **Build Profile**: `--release` (`opt-level = "s"`)

---

## Local run on December 13, 2026

The benchmark uses loopback QUIC with relays disabled. The cold measurement includes binding, connecting and the first verified reply. Steady-state measurements reuse a connection. The screenshot case transfers a 64 KiB payload. Signed requests use a software test key. These measurements exclude phone gestures, camera capture, internet latency and push delivery.

The offline measurement exercises the isolated decision path. The bundle measurement uses the benchmark's gzip implementation, so the compressed size can differ from the web build script.

## Raw output

```text
=== 1. Direct iroh 1.7 QUIC Connection & Signed Challenge Round-Trip (N=30) ===
cold_handshake_ms: 5.466 ms
signed_roundtrip_ms (N=30): min=0.393 mean=0.495 p50=0.453 p95=0.948 p99=1.175 max=1.175

=== 2. Direct iroh Context Screenshot Payload Transfer (N=20, 64 KiB) ===
context_64kib_transfer (N=20): p50=0.562 ms p95=0.627 ms mean=0.555 ms throughput=111.22 MiB/s

=== 3. Cryptographic Sign / Verify / E2EE Seal-Open (N=1000) ===
ed25519_sign (N=1000): mean=17.13 us/op p50=16.38 us (58378 ops/s)
ed25519_verify (N=1000): mean=38.34 us/op p50=37.00 us (26080 ops/s)
audit_sign_and_verify_chain (N=1000): mean=65.76 us/op p50=63.88 us (15206 ops/s)
aes256gcm_1kib_seal (N=1000): mean=11.64 us/op p50=11.25 us (85917 ops/s)
aes256gcm_1kib_open (N=1000): mean=11.48 us/op p50=11.21 us (87131 ops/s)
aes256gcm_1kib_seal_open (N=1000): mean=23.12 us/op p50=22.42 us (43260 ops/s)

=== 4. PsychoScript Policy Sandbox (N=500) ===
routeNotification (N=500): mean=35.08 us/op p50=33.50 us p95=39.96 us (28510 ops/s)
evaluateSudo (N=500): mean=38.25 us/op p50=36.79 us p95=46.29 us (26140 ops/s)
ForbiddenAutoAllow (N=500): mean=29.02 us/op p50=28.12 us p95=34.75 us (34463 ops/s)

=== 5. Offline Fail-Fast Decision (N=100) ===
offline_fail_fast (N=100): min=86.50 us mean=91.47 us p50=87.96 us p95=114.79 us p99=125.00 us max=127.42 us (vs 60s legacy: 682128x faster)

=== 6. PWA WASM Bundle Size ===
app_bg.wasm: raw=23193808 bytes (22.12 MiB) | gzip=8554617 bytes (8.16 MiB)
```

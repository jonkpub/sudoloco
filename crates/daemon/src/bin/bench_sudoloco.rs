//! Real-hardware benchmark suite for `loco` / `sudoloco`.
//!
//! Run in release mode:
//!   CARGO_PROFILE_DEV_DEBUG=0 cargo run --release -p loco --bin bench_sudoloco

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine as _;
use ed25519_dalek::{Signer as _, SigningKey as EdSigningKey, Verifier as _};
use iroh::endpoint::presets;
use iroh::{Endpoint, RelayMode};
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature as P256Sig, SigningKey as P256SigningKey, VerifyingKey as P256VerifyingKey};
use sha2::{Digest, Sha256};
use sudoloco_policy::{PolicyError, evaluate_notification_policy, evaluate_sudo_policy};
use sudoloco_protocol::{
    DesktopNotification, GENESIS_HASH, IROH_ALPN_AUTH, IrohMessage, NotificationPriority,
    PamSocketRequest, PeerCapabilities, SudoDecision, SudoRequestPayload, WindowContext,
    open_bytes, seal_bytes, sign_audit_record, verify_chain, DecisionMethod,
};
use sudoloco_daemon::iroh_node::{read_msg, write_msg};
use sudoloco_daemon::state::{PairedPeer, State};
use sudoloco_daemon::webauthn::{AssertionChecks, verify_assertion};
use sudoloco_daemon::{Config, Ctx};

const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
struct Stats {
    n: usize,
    min_us: f64,
    mean_us: f64,
    p50_us: f64,
    p95_us: f64,
    p99_us: f64,
    max_us: f64,
}

impl Stats {
    fn from_durations(samples: &[Duration]) -> Self {
        assert!(!samples.is_empty());
        let mut us: Vec<f64> = samples.iter().map(|d| d.as_secs_f64() * 1_000_000.0).collect();
        us.sort_by(|a, b| a.total_cmp(b));
        let n = us.len();
        let sum: f64 = us.iter().sum();
        let pct = |p: f64| -> f64 {
            let idx = ((p / 100.0) * ((n - 1) as f64)).round() as usize;
            us[idx.min(n - 1)]
        };
        Self {
            n,
            min_us: us[0],
            mean_us: sum / (n as f64),
            p50_us: pct(50.0),
            p95_us: pct(95.0),
            p99_us: pct(99.0),
            max_us: us[n - 1],
        }
    }

    fn ops_per_sec(&self) -> f64 {
        1_000_000.0 / self.mean_us
    }
}

fn build_signed_webauthn_approve(
    p256_key: &P256SigningKey,
    challenge: &[u8; 32],
    request_id: &str,
    rp_id: &str,
) -> IrohMessage {
    let challenge_b64url = B64URL.encode(challenge);
    let client_json = serde_json::json!({
        "type": "webauthn.get",
        "challenge": challenge_b64url,
        "origin": format!("https://{rp_id}"),
    })
    .to_string();
    let rp_hash = Sha256::digest(rp_id.as_bytes());
    let mut auth_data = Vec::with_capacity(37);
    auth_data.extend_from_slice(&rp_hash);
    auth_data.push(0x05); // UP | UV
    auth_data.extend_from_slice(&1u32.to_be_bytes());
    let client_hash = Sha256::digest(client_json.as_bytes());
    let mut signed = Vec::with_capacity(auth_data.len() + client_hash.len());
    signed.extend_from_slice(&auth_data);
    signed.extend_from_slice(&client_hash);
    let sig: P256Sig = p256_key.sign(&signed);
    IrohMessage::ApproveWebAuthn {
        request_id: request_id.to_string(),
        message: None,
        credential_id: "bench-cred-1".to_string(),
        authenticator_data_b64: B64.encode(&auth_data),
        client_data_json_b64: B64.encode(client_json.as_bytes()),
        signature_b64: B64.encode(sig.to_der().as_bytes()),
    }
}

async fn bench_iroh_quic() -> anyhow::Result<()> {
    println!("=== 1. Direct iroh 1.7 QUIC Connection & Signed Challenge Round-Trip (N=30) ===");
    let p256_key = P256SigningKey::from_bytes((&[17u8; 32]).into())
        .map_err(|e| anyhow::anyhow!("p256 key: {e}"))?;
    let p256_pub = P256VerifyingKey::from(&p256_key);
    let rp_id = "sudoloco.local";
    let challenge = [42u8; 32];
    let screenshot_64k = vec![0xABu8; 64 * 1024];
    let screenshot_b64 = Arc::new(B64.encode(&screenshot_64k));

    let cold_start = Instant::now();
    let server = tokio::time::timeout(
        TIMEOUT,
        Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .alpns(vec![IROH_ALPN_AUTH.to_vec()])
            .bind(),
    )
    .await
    .context("server bind timeout")?
    .context("server bind")?;

    let client = tokio::time::timeout(
        TIMEOUT,
        Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .bind(),
    )
    .await
    .context("client bind timeout")?
    .context("client bind")?;

    let server_pub = p256_pub;
    let server_shot = Arc::clone(&screenshot_b64);
    let server_task = tokio::spawn({
        let server = server.clone();
        async move {
            let Some(incoming) = server.accept().await else {
                return Ok::<_, anyhow::Error>(());
            };
            let conn = incoming.await?;
            while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                let pubkey = server_pub;
                let shot_b64 = Arc::clone(&server_shot);
                tokio::spawn(async move {
                    while let Ok(Some(msg)) = read_msg(&mut recv).await {
                        match msg {
                            IrohMessage::ApproveWebAuthn {
                                request_id,
                                credential_id,
                                authenticator_data_b64,
                                client_data_json_b64,
                                signature_b64, ..
                            } => {
                                let auth_data = B64.decode(&authenticator_data_b64)?;
                                let client_json = B64.decode(&client_data_json_b64)?;
                                let sig = B64.decode(&signature_b64)?;
                                let verified = verify_assertion(&AssertionChecks {
                                    rp_id,
                                    expected_origin: None,
                                    expected_challenge: &challenge,
                                    expected_cred_id: Some("bench-cred-1"),
                                    pubkey: &pubkey,
                                    credential_id: &credential_id,
                                    authenticator_data: &auth_data,
                                    client_data_json: &client_json,
                                    signature: &sig,
                                });
                                let reply = IrohMessage::DecisionResult {
                                    request_id,
                                    accepted: verified.is_ok(),
                                    message: if verified.is_ok() {
                                        "approved".into()
                                    } else {
                                        "rejected".into()
                                    },
                                };
                                write_msg(&mut send, &reply).await?;
                            }
                            IrohMessage::ContextFetch { request_id } => {
                                let blob = IrohMessage::ContextBlob {
                                    request_id,
                                    mime: "image/jpeg".into(),
                                    chunk_idx: 0,
                                    total_chunks: 1,
                                    data_b64: (*shot_b64).clone(),
                                };
                                write_msg(&mut send, &blob).await?;
                            }
                            _ => {}
                        }
                    }
                    let _ = send.finish();
                    Ok::<_, anyhow::Error>(())
                });
            }
            Ok(())
        }
    });

    let server_addr = server.addr();
    let conn = tokio::time::timeout(TIMEOUT, client.connect(server_addr, IROH_ALPN_AUTH))
        .await
        .context("client connect timeout")?
        .context("client connect")?;

    // Complete first signed challenge on the cold connection to measure full cold handshake.
    let (mut send, mut recv) = tokio::time::timeout(TIMEOUT, conn.open_bi())
        .await
        .context("cold open_bi timeout")??;
    let first_req = build_signed_webauthn_approve(&p256_key, &challenge, "cold-0", rp_id);
    write_msg(&mut send, &first_req).await?;
    let first_reply = tokio::time::timeout(TIMEOUT, read_msg(&mut recv))
        .await
        .context("cold read timeout")??
        .context("cold eof")?;
    assert!(matches!(first_reply, IrohMessage::DecisionResult { accepted: true, .. }));
    let _ = send.finish();
    let cold_ms = cold_start.elapsed().as_secs_f64() * 1000.0;

    // Steady-state N=30 signed challenge round-trips (new bi-stream per request).
    let mut rtt_samples = Vec::with_capacity(30);
    for i in 0..30 {
        let req_id = format!("req-{i}");
        let t0 = Instant::now();
        let (mut s, mut r) = tokio::time::timeout(TIMEOUT, conn.open_bi())
            .await
            .context("open_bi timeout")??;
        let msg = build_signed_webauthn_approve(&p256_key, &challenge, &req_id, rp_id);
        write_msg(&mut s, &msg).await?;
        let reply = tokio::time::timeout(TIMEOUT, read_msg(&mut r))
            .await
            .context("read_msg timeout")??
            .context("unexpected eof")?;
        let _ = s.finish();
        let elapsed = t0.elapsed();
        assert!(matches!(reply, IrohMessage::DecisionResult { accepted: true, .. }));
        rtt_samples.push(elapsed);
    }
    let rtt_stats = Stats::from_durations(&rtt_samples);
    println!(
        "cold_handshake_ms: {:.3} ms",
        cold_ms
    );
    println!(
        "signed_roundtrip_ms (N={}): min={:.3} mean={:.3} p50={:.3} p95={:.3} p99={:.3} max={:.3}",
        rtt_stats.n,
        rtt_stats.min_us / 1000.0,
        rtt_stats.mean_us / 1000.0,
        rtt_stats.p50_us / 1000.0,
        rtt_stats.p95_us / 1000.0,
        rtt_stats.p99_us / 1000.0,
        rtt_stats.max_us / 1000.0,
    );

    println!("\n=== 2. Direct iroh Context Screenshot Payload Transfer (N=20, 64 KiB) ===");
    let mut xfer_samples = Vec::with_capacity(20);
    for i in 0..20 {
        let req_id = format!("shot-{i}");
        let t0 = Instant::now();
        let (mut s, mut r) = tokio::time::timeout(TIMEOUT, conn.open_bi())
            .await
            .context("shot open_bi timeout")??;
        write_msg(&mut s, &IrohMessage::ContextFetch { request_id: req_id }).await?;
        let reply = tokio::time::timeout(TIMEOUT, read_msg(&mut r))
            .await
            .context("shot read timeout")??
            .context("shot eof")?;
        let _ = s.finish();
        let IrohMessage::ContextBlob { data_b64, .. } = reply else {
            anyhow::bail!("unexpected reply to ContextFetch");
        };
        let decoded = B64.decode(&data_b64)?;
        assert_eq!(decoded.len(), 64 * 1024);
        xfer_samples.push(t0.elapsed());
    }
    let xfer_stats = Stats::from_durations(&xfer_samples);
    let payload_mib = (64.0 * 1024.0) / (1024.0 * 1024.0);
    let median_secs = xfer_stats.p50_us / 1_000_000.0;
    let mib_per_sec = payload_mib / median_secs;
    println!(
        "context_64kib_transfer (N={}): p50={:.3} ms p95={:.3} ms mean={:.3} ms throughput={:.2} MiB/s",
        xfer_stats.n,
        xfer_stats.p50_us / 1000.0,
        xfer_stats.p95_us / 1000.0,
        xfer_stats.mean_us / 1000.0,
        mib_per_sec,
    );

    conn.close(0u32.into(), b"bench-done");
    client.close().await;
    server.close().await;
    server_task.abort();
    Ok(())
}

fn sample_request(id: &str, command: &str) -> SudoRequestPayload {
    SudoRequestPayload {
        id: id.into(),
        host_id: "semac-bench".into(),
        hostname: "semac".into(),
        user: "root".into(),
        ruser: "jon".into(),
        command: command.into(),
        cwd: "/home/jon".into(),
        process_chain: vec!["antigravity".into(), "bash".into(), "sudo".into()],
        active_window: Some(WindowContext {
            class_name: "ghostty".into(),
            title: "jon@semac".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1200, 800]),
        }),
        screenshot_id: None,
        created_at: 1_800_000_000,
        expires_at: 1_800_000_060,
        webauthn_challenge_b64: "Y2hhbGxlbmdl".into(),
    }
}

fn bench_crypto() -> anyhow::Result<()> {
    println!("\n=== 3. Cryptographic Sign / Verify / E2EE Seal-Open (N=1000) ===");
    let signing_key = EdSigningKey::from_bytes(&[7u8; 32]);
    let verifying_key = signing_key.verifying_key();
    let req = sample_request("audit-1", "pacman -Syu");
    let dec = SudoDecision {
        request_id: "audit-1".into(),
        approved: true,
        reason: "face id over direct iroh".into(),
        method: DecisionMethod::FaceIdIroh,
        decided_at: 1_800_000_002,
    };

    let mut ed_sign_samples = Vec::with_capacity(1000);
    let mut ed_verify_samples = Vec::with_capacity(1000);
    let mut chain_samples = Vec::with_capacity(1000);
    let msg = [0x5Au8; 32];

    for i in 0..1000 {
        let t0 = Instant::now();
        let sig = signing_key.sign(&msg);
        ed_sign_samples.push(t0.elapsed());

        let t1 = Instant::now();
        verifying_key.verify(&msg, &sig)?;
        ed_verify_samples.push(t1.elapsed());

        let t2 = Instant::now();
        let rec = sign_audit_record(
            &signing_key,
            1,
            GENESIS_HASH,
            req.clone(),
            dec.clone(),
            Some(0),
            Some(42),
        )?;
        verify_chain(std::slice::from_ref(&rec), &verifying_key)?;
        chain_samples.push(t2.elapsed());
        let _ = i;
    }

    let ed_sign = Stats::from_durations(&ed_sign_samples);
    let ed_verify = Stats::from_durations(&ed_verify_samples);
    let chain = Stats::from_durations(&chain_samples);
    println!(
        "ed25519_sign (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        ed_sign.n, ed_sign.mean_us, ed_sign.p50_us, ed_sign.ops_per_sec()
    );
    println!(
        "ed25519_verify (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        ed_verify.n, ed_verify.mean_us, ed_verify.p50_us, ed_verify.ops_per_sec()
    );
    println!(
        "audit_sign_and_verify_chain (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        chain.n, chain.mean_us, chain.p50_us, chain.ops_per_sec()
    );

    // AES-256-GCM 1 KiB envelope seal + open
    let aes_key = [9u8; 32];
    let sender_pub = *verifying_key.as_bytes();
    let payload_1k = vec![0x3Cu8; 1024];
    let mut seal_samples = Vec::with_capacity(1000);
    let mut open_samples = Vec::with_capacity(1000);
    let mut seal_open_samples = Vec::with_capacity(1000);

    for _ in 0..1000 {
        let t0 = Instant::now();
        let env = seal_bytes(&aes_key, &sender_pub, &payload_1k)?;
        let d_seal = t0.elapsed();

        let t1 = Instant::now();
        let pt = open_bytes(&aes_key, &env)?;
        let d_open = t1.elapsed();
        assert_eq!(pt.len(), 1024);

        seal_samples.push(d_seal);
        open_samples.push(d_open);
        seal_open_samples.push(d_seal + d_open);
    }
    let seal_st = Stats::from_durations(&seal_samples);
    let open_st = Stats::from_durations(&open_samples);
    let both_st = Stats::from_durations(&seal_open_samples);
    println!(
        "aes256gcm_1kib_seal (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        seal_st.n, seal_st.mean_us, seal_st.p50_us, seal_st.ops_per_sec()
    );
    println!(
        "aes256gcm_1kib_open (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        open_st.n, open_st.mean_us, open_st.p50_us, open_st.ops_per_sec()
    );
    println!(
        "aes256gcm_1kib_seal_open (N={}): mean={:.2} us/op p50={:.2} us ({:.0} ops/s)",
        both_st.n, both_st.mean_us, both_st.p50_us, both_st.ops_per_sec()
    );
    Ok(())
}

fn bench_psychoscript() -> anyhow::Result<()> {
    println!("\n=== 4. PsychoScript Policy Sandbox (N=500) ===");
    let script = r#"
function routeNotification(ctx) {
  if (ctx.app === "Discord") return "mute";
  if (ctx.hour >= 23 || ctx.hour < 7) return "mute";
  if (ctx.summary.includes("DEPLOY")) return "priority";
  return "normal";
}
function evaluateSudo(ctx) {
  if (ctx.command.includes("rm -rf /")) return "deny";
  if (ctx.process_chain[0] === "antigravity") return "require_faceid_and_screenshot";
  return "require_faceid";
}
"#;
    let evil_script = r#"function evaluateSudo(ctx) { return "allow"; }"#;
    let notif = DesktopNotification {
        icon_png: None,
        id: "n-1".into(),
        host_id: "semac".into(),
        app_name: "Antigravity".into(),
        summary: "DEPLOY ready".into(),
        body: "Release artifact built".into(),
        urgency: 1,
        priority: NotificationPriority::Normal,
        timestamp: 1_800_000_000,
        read: false,
    };
    let req = sample_request("p-1", "pacman -Syu");

    let mut route_samples = Vec::with_capacity(500);
    let mut sudo_samples = Vec::with_capacity(500);
    let mut forbid_samples = Vec::with_capacity(500);

    for _ in 0..500 {
        let t0 = Instant::now();
        let _ = evaluate_notification_policy(script, &notif, 14)?;
        route_samples.push(t0.elapsed());

        let t1 = Instant::now();
        let _ = evaluate_sudo_policy(script, &req)?;
        sudo_samples.push(t1.elapsed());

        let t2 = Instant::now();
        let err = evaluate_sudo_policy(evil_script, &req).unwrap_err();
        assert!(matches!(err, PolicyError::ForbiddenAutoAllow));
        forbid_samples.push(t2.elapsed());
    }
    let r_st = Stats::from_durations(&route_samples);
    let s_st = Stats::from_durations(&sudo_samples);
    let f_st = Stats::from_durations(&forbid_samples);
    println!(
        "routeNotification (N={}): mean={:.2} us/op p50={:.2} us p95={:.2} us ({:.0} ops/s)",
        r_st.n, r_st.mean_us, r_st.p50_us, r_st.p95_us, r_st.ops_per_sec()
    );
    println!(
        "evaluateSudo (N={}): mean={:.2} us/op p50={:.2} us p95={:.2} us ({:.0} ops/s)",
        s_st.n, s_st.mean_us, s_st.p50_us, s_st.p95_us, s_st.ops_per_sec()
    );
    println!(
        "ForbiddenAutoAllow (N={}): mean={:.2} us/op p50={:.2} us p95={:.2} us ({:.0} ops/s)",
        f_st.n, f_st.mean_us, f_st.p50_us, f_st.p95_us, f_st.ops_per_sec()
    );
    Ok(())
}

async fn bench_offline_fail_fast() -> anyhow::Result<()> {
    println!("\n=== 5. Offline Fail-Fast Decision (N=100) ===");
    let dir = std::env::temp_dir().join(format!("bench-sudoloco-ff-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;

    let mut state = State::new("semac-bench")?;
    state.upsert_peer(PairedPeer {
        peer_node_id: "01".repeat(32),
        device_name: "bench-phone".into(),
        webauthn_cred_id: Some("cred-1".into()),
        webauthn_pubkey_b64: None,
        capabilities: PeerCapabilities::default(),
    });
    let cfg = Config {
        pam_socket: dir.join("pam.sock"),
        agent_socket: dir.join("agent.sock"),
        data_dir: dir.clone(),
        worker_url: None,
        webauthn_rp_id: "localhost".into(),
        hostname_override: None,
        disarmed: false,
    };
    let ctx = Ctx::new(&cfg, state)?;
    let pam = PamSocketRequest {
        user: "root".into(),
        ruser: "jon".into(),
        tty: "/dev/pts/0".into(),
        command: "id".into(),
        cwd: "/home/jon".into(),
        pid: 1234,
        process_chain: vec!["bash".into(), "sudo".into()],
    };

    let mut samples = Vec::with_capacity(100);
    for _ in 0..100 {
        let t0 = Instant::now();
        let (resp, _rec) = sudoloco_daemon::decision::decide_sudo(&ctx, &pam).await;
        let elapsed = t0.elapsed();
        assert!(!resp.approved);
        assert_eq!(resp.reason, "offline_fail_fast");
        samples.push(elapsed);
    }
    let st = Stats::from_durations(&samples);
    let legacy_us = 60_000_000.0;
    let speedup = legacy_us / st.p50_us;
    println!(
        "offline_fail_fast (N={}): min={:.2} us mean={:.2} us p50={:.2} us p95={:.2} us p99={:.2} us max={:.2} us (vs 60s legacy: {:.0}x faster)",
        st.n, st.min_us, st.mean_us, st.p50_us, st.p95_us, st.p99_us, st.max_us, speedup
    );
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
}

fn bench_wasm_bundle_size() -> anyhow::Result<()> {
    println!("\n=== 6. PWA WASM Bundle Size ===");
    let candidates = [
        PathBuf::from("dist/web/app_bg.wasm"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/web/app_bg.wasm"),
    ];
    let Some(path) = candidates.into_iter().find(|p| p.exists()) else {
        println!("dist/web/app_bg.wasm: not present (run ./scripts/build-web.sh first)");
        return Ok(());
    };
    let raw_bytes = std::fs::metadata(&path)?.len();
    let gz_out = Command::new("gzip")
        .arg("-c")
        .arg(&path)
        .stdout(Stdio::piped())
        .output();
    let gz_bytes = match gz_out {
        Ok(o) if o.status.success() => Some(o.stdout.len() as u64),
        _ => None,
    };
    match gz_bytes {
        Some(gz) => println!(
            "app_bg.wasm: raw={} bytes ({:.2} MiB) | gzip={} bytes ({:.2} MiB)",
            raw_bytes,
            (raw_bytes as f64) / (1024.0 * 1024.0),
            gz,
            (gz as f64) / (1024.0 * 1024.0),
        ),
        None => println!(
            "app_bg.wasm: raw={} bytes ({:.2} MiB) | gzip=unavailable",
            raw_bytes,
            (raw_bytes as f64) / (1024.0 * 1024.0),
        ),
    }
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    bench_iroh_quic().await?;
    bench_crypto()?;
    bench_psychoscript()?;
    bench_offline_fail_fast().await?;
    bench_wasm_bundle_size()?;
    Ok(())
}

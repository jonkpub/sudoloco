//! Phase 4 (`vm-gate`): suspend a PsychoScript gate program, teleport the
//! suspended VM state to a paired device over the iroh plane, wait for the
//! device's decision, and return the result to the caller.
//!
//! Flow:
//!   1. `sudoloco_policy::start_gate_program` runs the script until it
//!      `await requestApproval(...)` and suspends cleanly. (A script that
//!      finishes without gating returns its outcome directly — no teleport.)
//!   2. Every paired device that connects receives `IrohMessage::VmTeleport`
//!      carrying the snapshot; a blind `{ kind: "sudo", id: vm_id }` push wake
//!      tells phones something needs attention without leaking what.
//!   3. A pinned peer can send `VmResume` with an approval or decline,
//!      or `VmReply` to return instructions without running any more script.
//!
//! SECURITY: the gate state only ever moves between TLS-authenticated pinned
//! NodeIDs (the iroh plane) — never through the Worker. Only peers pinned in
//! the state's paired-peer table are served; anything else is dropped.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, bail};
use iroh::endpoint::{Connection, SendStream};
use iroh::protocol::{AcceptError, ProtocolHandler};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use rand::RngCore;
use sha2::{Digest, Sha256};
use sudoloco_policy::{GateOutcome, SuspendedGate, resume_gate_program, start_gate_program};
use sudoloco_protocol::IrohMessage;
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

use crate::Ctx;

/// Default wait for a device to resume the gate.
pub const DEFAULT_RESUME_TIMEOUT: Duration = Duration::from_secs(60);

/// Domain-separated SHA-256 WebAuthn challenge binding a fresh 32-byte nonce to
/// the exact suspended gate `(vm_id, metadata_json, snapshot_b64)`.
pub fn vm_gate_challenge(
    nonce: &[u8; 32],
    vm_id: &str,
    metadata_json: &str,
    snapshot_b64: &str,
) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"sudoloco-vm-gate-v1\0");
    h.update(nonce);
    for field in [vm_id, metadata_json, snapshot_b64] {
        h.update((field.len() as u64).to_be_bytes());
        h.update(field.as_bytes());
    }
    h.finalize().into()
}

/// A reply carries no snapshot and cannot resume the program.
#[derive(Debug, Clone)]
pub enum VmResumeEvent {
    Decision {
        approved: bool,
        reason: Option<String>,
    },
    Reply(String),
}

impl VmResumeEvent {
    fn acknowledgment(&self) -> &'static str {
        match self {
            Self::Reply(_) => "Reply received",
            Self::Decision { approved: true, .. } => "Approved",
            Self::Decision { approved: false, .. } => "Declined",
        }
    }

    fn finish(self, snapshot: &str) -> anyhow::Result<GateOutcome> {
        match self {
            Self::Reply(message) => Ok(GateOutcome {
                result_json: serde_json::json!({
                    "decision": "reply",
                    "approved": false,
                    "message": message,
                }),
                logs: Vec::new(),
            }),
            Self::Decision { approved, reason } => {
                // Always resume the host's own suspended snapshot; never trust
                // any peer-supplied snapshot bytes.
                let mut outcome = resume_gate_program(snapshot, approved)
                    .context("resuming gate program")?;
                // Keep the original stdout shape when no note was supplied.
                // Never interpolate human text into the program or its logs.
                if let Some(message) = reason {
                    outcome.result_json = serde_json::json!({
                        "decision": if approved { "approve" } else { "decline" },
                        "approved": approved,
                        "message": message,
                        "result": outcome.result_json,
                    });
                }
                Ok(outcome)
            }
        }
    }
}

/// Validate a reply or decision against the gate we suspended: the peer must
/// hold `can_sudo`, the vm id must match exactly, and any `approved: true`
/// resume must carry a valid WebAuthn assertion (UP+UV, RP ID, origin,
/// enrolled credential & ES256 signature) over `expected_challenge`.
pub fn verify_resume(
    ctx: &Ctx,
    peer_hex: &str,
    expected_vm_id: &str,
    expected_challenge: &[u8; 32],
    msg: &IrohMessage,
) -> Result<VmResumeEvent, String> {
    let peer = {
        let state = ctx.state.lock().unwrap();
        state.find_peer(peer_hex).cloned()
    };
    let Some(peer) = peer else {
        return Err("peer is not paired".into());
    };
    if !peer.capabilities.can_sudo {
        return Err("peer lacks sudo authority".into());
    }

    match msg {
        IrohMessage::VmReply { vm_id, message } => {
            if vm_id != expected_vm_id {
                return Err("Wrong gate".into());
            }
            sudoloco_protocol::sanitize_deny_reason(Some(message))
                .map(VmResumeEvent::Reply)
                .ok_or_else(|| "Empty reply".into())
        }
        IrohMessage::VmResume {
            vm_id,
            approved,
            reason,
            credential_id,
            authenticator_data_b64,
            client_data_json_b64,
            signature_b64,
        } => {
            if vm_id != expected_vm_id {
                debug!(vm = %vm_id, "ignoring vm resume for a different gate");
                return Err("Wrong gate".into());
            }
            let clean_reason = sudoloco_protocol::sanitize_deny_reason(reason.as_deref());
            if !*approved {
                return Ok(VmResumeEvent::Decision {
                    approved: false,
                    reason: clean_reason,
                });
            }
            if ctx.disarmed() {
                return Err("remote approvals paused".into());
            }
            let expected_cred_id = peer
                .webauthn_cred_id
                .as_deref()
                .ok_or_else(|| "peer has no enrolled passkey".to_string())?;
            let pubkey_b64 = peer
                .webauthn_pubkey_b64
                .as_deref()
                .ok_or_else(|| "peer has no enrolled passkey pubkey".to_string())?;
            let pubkey = crate::webauthn::parse_passkey_pubkey(pubkey_b64)
                .map_err(|e| format!("invalid enrolled passkey pubkey: {e:#}"))?;

            let cred_id = credential_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "missing WebAuthn credential_id".to_string())?;
            let auth_data_b64 = authenticator_data_b64
                .as_deref()
                .ok_or_else(|| "missing WebAuthn authenticator_data_b64".to_string())?;
            let client_data_b64 = client_data_json_b64
                .as_deref()
                .ok_or_else(|| "missing WebAuthn client_data_json_b64".to_string())?;
            let sig_b64 = signature_b64
                .as_deref()
                .ok_or_else(|| "missing WebAuthn signature_b64".to_string())?;

            let auth_data = crate::webauthn::b64url_decode(auth_data_b64)
                .map_err(|e| format!("bad authenticator_data: {e:#}"))?;
            let client_data = crate::webauthn::b64url_decode(client_data_b64)
                .map_err(|e| format!("bad client_data_json: {e:#}"))?;
            let signature = crate::webauthn::b64url_decode(sig_b64)
                .map_err(|e| format!("bad signature: {e:#}"))?;

            crate::webauthn::verify_assertion(&crate::webauthn::AssertionChecks {
                pubkey: &pubkey,
                rp_id: &ctx.rp_id,
                expected_challenge,
                expected_origin: ctx.expected_origin.as_deref(),
                expected_cred_id: Some(expected_cred_id),
                credential_id: cred_id,
                authenticator_data: &auth_data,
                client_data_json: &client_data,
                signature: &signature,
            })
            .map_err(|e| format!("webauthn verification failed: {e:#}"))?;

            Ok(VmResumeEvent::Decision {
                approved: true,
                reason: clean_reason,
            })
        }
        _ => Err("Unsupported message".into()),
    }
}

/// The `metadata_json` shown next to the teleport on the approving device.
/// Public identity + the gate's own reason string; no secrets.
pub fn gate_metadata(host_id: &str, hostname: &str, gate: &SuspendedGate) -> String {
    serde_json::json!({
        "host_id": host_id,
        "hostname": hostname,
        "title": gate.title,
        "reason": gate.reason,
    })
    .to_string()
}

/// Runs one gate program end-to-end and returns its final outcome.
///
/// When the script suspends at `requestApproval`, the endpoint stays up
/// (accepting paired peers and answering their pings) until one sends a
/// matching decision or reply, or `resume_timeout` elapses (an error).
pub async fn run_vm_gate(
    ctx: &Arc<Ctx>,
    script: &str,
    title: &str,
    resume_timeout: Duration,
) -> anyhow::Result<GateOutcome> {
    // 1. Suspend (or complete without a gate at all). The inner result is
    // `Ok(SuspendedGate)` (paused at requestApproval) or `Err(GateOutcome)`
    // (the script finished without ever gating — already final, no
    // teleport needed).
    let gate = match start_gate_program(script, title).context("starting gate program")? {
        Err(completed) => return Ok(completed),
        Ok(suspended) => suspended,
    };

    let paired = ctx.state.lock().unwrap().paired_peers.len();
    if paired == 0 {
        bail!("no paired devices to resume the gate: run `loco pair` first");
    }

    // 2. Teleport setup: fresh vm id, fresh nonce-bound WebAuthn challenge,
    // prebuilt message, resume channel.
    let vm_id = crate::decision::new_request_id();
    let metadata_json = gate_metadata(&ctx.host_id(), &ctx.hostname(), &gate);
    let mut nonce = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut nonce);
    let challenge = vm_gate_challenge(&nonce, &vm_id, &metadata_json, &gate.snapshot_b64);
    let teleport = IrohMessage::VmTeleport {
        vm_id: vm_id.clone(),
        title: gate.title.clone(),
        snapshot_b64: gate.snapshot_b64.clone(),
        metadata_json,
        webauthn_challenge_b64: B64URL.encode(challenge),
    };
    let (tx, mut rx) = mpsc::channel(1);

    let (endpoint, router) = crate::iroh_node::start_endpoint_with(
        ctx,
        VmGateHandler {
            ctx: ctx.clone(),
            vm_id: vm_id.clone(),
            challenge,
            teleport,
            tx,
        },
    )
    .await
    .context("starting the iroh endpoint")?;
    info!(
        vm = %vm_id,
        title = %title,
        peers = paired,
        "gate suspended; teleporting to paired devices"
    );

    // Blind push wake: { kind: "sudo", id: vm_id } — zero plaintext.
    if let Some(worker) = ctx.worker.clone() {
        let id = vm_id.clone();
        tokio::spawn(async move {
            match worker
                .push_wake("sudo", &id, crate::PUSH_WAKE_TIMEOUT)
                .await
            {
                Ok(()) => debug!("blind sudo wake delivered for the vm gate"),
                Err(e) => warn!(
                    "blind wake failed; open the paired device manually ({e:#})"
                ),
            }
        });
    }

    // 3. Wait for a pinned peer's resume verdict.
    let (resume, mut send) = match tokio::time::timeout(resume_timeout, rx.recv()).await {
        Ok(Some(event)) => event,
        Ok(None) => bail!("vm gate channel closed unexpectedly"),
        Err(_) => {
            let _ = router.shutdown().await;
            endpoint.close().await;
            bail!(
                "timed out after {}s waiting for a device to resume the gate",
                resume_timeout.as_secs()
            );
        }
    };
    // Acknowledge only the winning response. Wait briefly for QUIC delivery
    // before closing the endpoint so the caller can clear this specific draft.
    rx.close();
    let ack = IrohMessage::DecisionResult {
        request_id: vm_id.clone(),
        accepted: true,
        message: resume.acknowledgment().into(),
    };
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        if crate::iroh_node::write_msg(&mut send, &ack).await.is_ok() && send.finish().is_ok() {
            let _ = send.stopped().await;
        }
    }).await;
    let _ = router.shutdown().await;
    endpoint.close().await;

    info!(vm = %vm_id, decision = resume.acknowledgment(), "gate answered");
    resume.finish(&gate.snapshot_b64)
}

/// Accepts paired peers, hands each the teleport, and watches for the
/// matching decision or reply.
pub struct VmGateHandler {
    pub ctx: Arc<Ctx>,
    pub vm_id: String,
    pub challenge: [u8; 32],
    pub teleport: IrohMessage,
    pub tx: mpsc::Sender<(VmResumeEvent, SendStream)>,
}

impl std::fmt::Debug for VmGateHandler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VmGateHandler")
            .field("vm_id", &self.vm_id)
            .finish_non_exhaustive()
    }
}

impl ProtocolHandler for VmGateHandler {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        let peer = connection.remote_id();
        let peer_hex = peer.to_string();
        if !crate::iroh_node::can_receive_activity(&self.ctx, &peer_hex) {
            debug!(peer = %peer_hex, "ignoring unauthorized vm-gate peer");
            return Ok(());
        }

        self.ctx.peers.insert(peer, connection.clone());
        info!(peer = %peer_hex, "teleporting suspended gate to paired device");

        // Hand the freshly connected device the suspended VM...
        let conn = connection.clone();
        let teleport = self.teleport.clone();
        tokio::spawn(async move {
            if let Err(e) = send_teleport(&conn, &teleport).await {
                debug!("vm teleport send failed: {e:#}");
            }
        });

        // ...then watch every inbound stream for the resume verdict.
        let vm_id = self.vm_id.clone();
        let challenge = self.challenge;
        let tx = self.tx.clone();
        let closed = connection.closed();
        let accept_loop = async {
            while let Ok((mut send, mut recv)) = connection.accept_bi().await {
                let vm_id = vm_id.clone();
                let peer_hex = peer_hex.clone();
                let tx = tx.clone();
                let ctx = self.ctx.clone();
                tokio::spawn(async move {
                    // The PWA requires Hello → HostStatus before listening for
                    // the teleport. The gate endpoint serves no other host RPCs.
                    let Ok(Some(msg)) = crate::iroh_node::read_msg(&mut recv).await else { return };
                    let response = match msg {
                        IrohMessage::Hello { .. } => crate::iroh_node::host_status(&ctx),
                        IrohMessage::Ping { ts } => IrohMessage::Pong { ts },
                        IrohMessage::VmReply { .. } | IrohMessage::VmResume { .. } => {
                            match verify_resume(&ctx, &peer_hex, &vm_id, &challenge, &msg) {
                                Ok(event) => {
                                    let _ = tx.try_send((event, send));
                                    return;
                                }
                                Err(err) => IrohMessage::DecisionResult {
                                    request_id: vm_id,
                                    accepted: false,
                                    message: err,
                                },
                            }
                        }
                        _ => return,
                    };
                    let _ = crate::iroh_node::write_msg(&mut send, &response).await;
                    let _ = send.finish();
                });
            }
        };
        tokio::select! {
            _ = closed => {},
            _ = accept_loop => {},
        }
        self.ctx.peers.remove_current(&peer, &connection);
        debug!(peer = %peer_hex, "vm-gate peer disconnected");
        Ok(())
    }
}

/// One-way teleport push: fresh bi stream, one message, finished.
async fn send_teleport(conn: &Connection, teleport: &IrohMessage) -> anyhow::Result<()> {
    let (mut send, recv) = conn.open_bi().await?;
    crate::iroh_node::write_msg(&mut send, teleport).await?;
    let _ = send.finish();
    drop(recv);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};

    fn test_ctx_with_peer(
        peer_hex: &str,
        can_sudo: bool,
        cred_id: Option<&str>,
        pubkey_b64: Option<String>,
        disarmed: bool,
    ) -> Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "loco-vmgate-{}-{}",
            std::process::id(),
            crate::decision::new_request_id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = crate::state::State::new("semac").unwrap();
        state.disarmed = disarmed;
        state.upsert_peer(crate::state::PairedPeer {
            peer_node_id: peer_hex.into(),
            device_name: "Phone".into(),
            webauthn_cred_id: cred_id.map(str::to_owned),
            webauthn_pubkey_b64: pubkey_b64,
            capabilities: sudoloco_protocol::PeerCapabilities {
                can_sudo,
                ..Default::default()
            },
        });
        let cfg = crate::Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir,
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed,
        };
        crate::Ctx::new(&cfg, state).unwrap()
    }

    fn signed_vm_resume(
        sk: &SigningKey,
        rp_id: &str,
        origin: &str,
        cred_id: &str,
        vm_id: &str,
        challenge: &[u8; 32],
        reason: Option<&str>,
    ) -> IrohMessage {
        let mut auth_data = Vec::with_capacity(37);
        auth_data.extend_from_slice(&Sha256::digest(rp_id.as_bytes()));
        auth_data.push(0x05); // UP | UV
        auth_data.extend_from_slice(&1u32.to_be_bytes());
        let client_data = serde_json::json!({
            "type": "webauthn.get",
            "challenge": B64URL.encode(challenge),
            "origin": origin,
        })
        .to_string();
        let mut signed = auth_data.clone();
        signed.extend_from_slice(&Sha256::digest(client_data.as_bytes()));
        let sig: Signature = sk.sign(&signed);
        IrohMessage::VmResume {
            vm_id: vm_id.into(),
            approved: true,
            reason: reason.map(str::to_owned),
            credential_id: Some(cred_id.into()),
            authenticator_data_b64: Some(B64URL.encode(&auth_data)),
            client_data_json_b64: Some(B64URL.encode(client_data.as_bytes())),
            signature_b64: Some(B64URL.encode(sig.to_der().as_bytes())),
        }
    }

    fn pubkey_b64(sk: &SigningKey) -> String {
        let point = sk.verifying_key().to_sec1_point(false);
        B64.encode(&point.as_bytes()[1..])
    }

    #[test]
    fn vm_resume_requires_valid_webauthn_assertion_for_approval() {
        let sk = SigningKey::from_bytes(&[7u8; 32].into()).unwrap();
        let peer_hex = "a".repeat(64);
        let ctx = test_ctx_with_peer(&peer_hex, true, Some("cred-1"), Some(pubkey_b64(&sk)), false);
        let challenge = vm_gate_challenge(&[9u8; 32], "cafebabe", "{}", "host-snap");

        // Valid WebAuthn assertion succeeds.
        let valid = signed_vm_resume(
            &sk,
            "localhost",
            "https://app.example",
            "cred-1",
            "cafebabe",
            &challenge,
            None,
        );
        let event = verify_resume(&ctx, &peer_hex, "cafebabe", &challenge, &valid)
            .expect("valid signed approval accepted");
        assert!(matches!(event, VmResumeEvent::Decision { approved: true, reason: None }));

        // Missing WebAuthn assertion is rejected.
        let unsigned = IrohMessage::VmResume {
            vm_id: "cafebabe".into(),
            approved: true,
            reason: None,
            credential_id: None,
            authenticator_data_b64: None,
            client_data_json_b64: None,
            signature_b64: None,
        };
        assert!(verify_resume(&ctx, &peer_hex, "cafebabe", &challenge, &unsigned).is_err());

        // Wrong challenge is rejected.
        let wrong_challenge = vm_gate_challenge(&[1u8; 32], "cafebabe", "{}", "host-snap");
        let bad_sig = signed_vm_resume(
            &sk,
            "localhost",
            "https://app.example",
            "cred-1",
            "cafebabe",
            &wrong_challenge,
            None,
        );
        assert!(verify_resume(&ctx, &peer_hex, "cafebabe", &challenge, &bad_sig).is_err());

        // Wrong gate id is rejected.
        let other_gate = signed_vm_resume(
            &sk,
            "localhost",
            "https://app.example",
            "cred-1",
            "deadbeef",
            &challenge,
            None,
        );
        assert!(verify_resume(&ctx, &peer_hex, "cafebabe", &challenge, &other_gate).is_err());

        // Non-can_sudo peer is rejected even with valid signature.
        let no_sudo_ctx = test_ctx_with_peer(&peer_hex, false, Some("cred-1"), Some(pubkey_b64(&sk)), false);
        assert!(verify_resume(&no_sudo_ctx, &peer_hex, "cafebabe", &challenge, &valid).is_err());

        // Disarmed host rejects approval.
        let disarmed_ctx = test_ctx_with_peer(&peer_hex, true, Some("cred-1"), Some(pubkey_b64(&sk)), true);
        assert!(verify_resume(&disarmed_ctx, &peer_hex, "cafebabe", &challenge, &valid).is_err());
    }

    #[test]
    fn reply_returns_data_to_caller_without_resuming() {
        let peer_hex = "b".repeat(64);
        let ctx = test_ctx_with_peer(&peer_hex, true, None, None, false);
        let challenge = [3u8; 32];
        let reply = IrohMessage::VmReply {
            vm_id: "agent".into(),
            message: "Check \x1b[31mdiff\x1b[0m\nfirst".into(),
        };
        let encoded = serde_json::to_string(&reply).unwrap();
        let reply = serde_json::from_str(&encoded).unwrap();
        assert!(verify_resume(&ctx, &peer_hex, "other", &challenge, &reply).is_err());
        assert!(verify_resume(&ctx, &peer_hex, "agent", &challenge, &IrohMessage::VmReply {
            vm_id: "agent".into(),
            message: " \n\x1b[2K ".into(),
        }).is_err());
        let response = verify_resume(&ctx, &peer_hex, "agent", &challenge, &reply).unwrap();
        // An invalid snapshot is intentional. The reply path must not read it.
        let outcome = response.finish("invalid").unwrap();
        assert_eq!(outcome.result_json, serde_json::json!({
            "decision": "reply", "approved": false, "message": "Check diff first"
        }));
        assert!(outcome.logs.is_empty());
    }

    #[test]
    fn decision_messages_preserve_the_script_result() {
        let sk = SigningKey::from_bytes(&[5u8; 32].into()).unwrap();
        let peer_hex = "c".repeat(64);
        let ctx = test_ctx_with_peer(&peer_hex, true, Some("cred-2"), Some(pubkey_b64(&sk)), false);
        let gate = start_gate_program(r#"return await requestApproval("test");"#, "Test")
            .unwrap().unwrap();
        let challenge = vm_gate_challenge(&[4u8; 32], "agent", "{}", &gate.snapshot_b64);
        for approved in [true, false] {
            for message in [None, Some("check \x1b[31mdiff")] {
                let verdict = if approved {
                    signed_vm_resume(&sk, "localhost", "https://app.example", "cred-2", "agent", &challenge, message)
                } else {
                    IrohMessage::VmResume {
                        vm_id: "agent".into(),
                        approved: false,
                        reason: message.map(str::to_owned),
                        credential_id: None,
                        authenticator_data_b64: None,
                        client_data_json_b64: None,
                        signature_b64: None,
                    }
                };
                let outcome = verify_resume(&ctx, &peer_hex, "agent", &challenge, &verdict).unwrap()
                    .finish(&gate.snapshot_b64).unwrap();
                let expected = if message.is_some() {
                    serde_json::json!({
                        "decision": if approved { "approve" } else { "decline" },
                        "approved": approved, "message": "check diff", "result": approved
                    })
                } else {
                    serde_json::json!(approved)
                };
                assert_eq!(outcome.result_json, expected);
            }
        }
    }

    #[test]
    fn gate_metadata_carries_public_identity_and_reason() {
        let gate = SuspendedGate {
            title: "Nginx Restart".into(),
            reason: "Restart nginx on semac".into(),
            snapshot_b64: "snap".into(),
        };
        let metadata = gate_metadata("h0st", "semac", &gate);
        let value: serde_json::Value = serde_json::from_str(&metadata).unwrap();
        assert_eq!(value["host_id"], "h0st");
        assert_eq!(value["hostname"], "semac");
        assert_eq!(value["title"], "Nginx Restart");
        assert_eq!(value["reason"], "Restart nginx on semac");
        // No snapshot or key material leaks into the metadata.
        assert!(value.get("snapshot_b64").is_none());
        assert!(value.get("e2ee_key_b64").is_none());
    }

    #[tokio::test]
    async fn gateless_script_completes_without_any_network() {
        // A script that never calls requestApproval finishes inline: no
        // endpoint, no peers needed, no teleport.
        let dir = std::env::temp_dir().join(format!(
            "loco-vmgate-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = crate::state::State::new("semac").unwrap();
        let cfg = crate::Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        let ctx = crate::Ctx::new(&cfg, state).unwrap();

        let script = r#"return { stage: "pre-check", status: "complete" };"#;
        let outcome = run_vm_gate(&ctx, script, "No Gate", DEFAULT_RESUME_TIMEOUT)
            .await
            .expect("gateless script completes");
        assert_eq!(
            outcome.result_json,
            serde_json::json!({ "stage": "pre-check", "status": "complete" })
        );
    }
}
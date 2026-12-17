//! Phase 4 (`vm-gate`): suspend a PsychoScript gate program, teleport the
//! suspended VM state to a paired device over the iroh plane, wait for the
//! device's Face ID verdict, resume the VM, and return the result.
//!
//! Flow:
//!   1. `sudo_touch_policy::start_gate_program` runs the script until it
//!      `await requestApproval(...)` and suspends cleanly. (A script that
//!      finishes without gating returns its outcome directly — no teleport.)
//!   2. Every paired device that connects receives `IrohMessage::VmTeleport`
//!      carrying the snapshot; a blind `{ kind: "sudo", id: vm_id }` push wake
//!      tells phones something needs attention without leaking what.
//!   3. A `can_sudo` peer replies `IrohMessage::VmResume` with a fresh
//!      user-verifying WebAuthn assertion for approvals;
//!      `sudo_touch_policy::resume_gate_program` finishes the host-owned
//!      snapshot with the verified verdict and prints the resumed JSON result.
//!
//! SECURITY: the gate state only ever moves between TLS-authenticated pinned
//! NodeIDs (the iroh plane) — never through the Worker. Only peers pinned in
//! the state's paired-peer table with `can_sudo` are served; approvals also
//! require their enrolled passkey and never accept device-returned VM state.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, bail};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use rand::Rng;
use sha2::{Digest, Sha256};
use sudo_touch_policy::{GateOutcome, SuspendedGate, resume_gate_program, start_gate_program};
use sudo_touch_protocol::IrohMessage;
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

use crate::state::PairedPeer;
use crate::Ctx;

/// Default wait for a device to resume the gate.
pub const DEFAULT_RESUME_TIMEOUT: Duration = Duration::from_secs(60);

/// The device's resume verdict for our suspended gate.
#[derive(Debug, Clone)]
pub struct VmResumeEvent {
    pub vm_id: String,
    pub approved: bool,
    pub reason: Option<String>,
}

/// Domain-separated WebAuthn challenge for one immutable host-owned gate.
/// The nonce makes every invocation fresh; the remaining inputs bind the
/// assertion to this VM id and exact metadata/snapshot rather than a reusable
/// approval bit.
pub fn derive_gate_challenge(
    nonce: &[u8; 32],
    vm_id: &str,
    metadata_json: &str,
    snapshot_b64: &str,
) -> [u8; 32] {
    let metadata_hash = Sha256::digest(metadata_json.as_bytes());
    let snapshot_hash = Sha256::digest(snapshot_b64.as_bytes());
    let mut digest = Sha256::new();
    digest.update(b"sudo-touch/vm-gate/webauthn/v1\0");
    digest.update(nonce);
    digest.update((vm_id.len() as u64).to_be_bytes());
    digest.update(vm_id.as_bytes());
    digest.update(metadata_hash);
    digest.update(snapshot_hash);
    digest.finalize().into()
}

fn new_gate_challenge(vm_id: &str, metadata_json: &str, snapshot_b64: &str) -> [u8; 32] {
    let mut nonce = [0u8; 32];
    rand::thread_rng().fill(&mut nonce);
    derive_gate_challenge(&nonce, vm_id, metadata_json, snapshot_b64)
}

/// Validate an inbound `VmResume` against the authorized peer and exact gate.
/// Denials need no biometric proof, but approvals require a fresh UP+UV
/// assertion from the peer's enrolled passkey.
pub fn match_resume(
    peer: &PairedPeer,
    rp_id: &str,
    expected_origin: Option<&str>,
    expected_vm_id: &str,
    expected_challenge: &[u8; 32],
    msg: &IrohMessage,
) -> anyhow::Result<Option<VmResumeEvent>> {
    match msg {
        IrohMessage::VmResume {
            vm_id,
            approved,
            reason,
            ..
        } => {
            if vm_id != expected_vm_id {
                debug!(vm = %vm_id, "ignoring vm resume for a different gate");
                return Ok(None);
            }
            if !peer.capabilities.can_sudo {
                bail!("peer lacks can_sudo capability");
            }
            if *approved {
                let expected_cred_id = peer
                    .webauthn_cred_id
                    .as_deref()
                    .ok_or_else(|| anyhow::anyhow!("peer has no enrolled passkey"))?;
                let pubkey_b64 = peer
                    .webauthn_pubkey_b64
                    .as_deref()
                    .ok_or_else(|| anyhow::anyhow!("peer has no enrolled passkey pubkey"))?;
                let pubkey = crate::webauthn::parse_passkey_pubkey(pubkey_b64)?;
                let (credential_id, auth_data, client_data, signature) =
                    crate::webauthn::decode_assertion_fields(msg)?;
                crate::webauthn::verify_assertion(&crate::webauthn::AssertionChecks {
                    pubkey: &pubkey,
                    rp_id,
                    expected_challenge,
                    expected_origin,
                    expected_cred_id: Some(expected_cred_id),
                    credential_id,
                    authenticator_data: &auth_data,
                    client_data_json: &client_data,
                    signature: &signature,
                })
                .map_err(|e| anyhow::anyhow!("webauthn verification failed: {e:#}"))?;
            }
            Ok(Some(VmResumeEvent {
                vm_id: vm_id.clone(),
                approved: *approved,
                reason: sudo_touch_protocol::sanitize_deny_reason(reason.as_deref()),
            }))
        }
        _ => Ok(None),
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
/// matching `VmResume`, or `resume_timeout` elapses (an error).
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

    let approvers = ctx
        .state
        .lock()
        .unwrap()
        .paired_peers
        .iter()
        .filter(|peer| {
            peer.capabilities.can_sudo
                && peer.webauthn_cred_id.is_some()
                && peer.webauthn_pubkey_b64.is_some()
        })
        .count();
    if approvers == 0 {
        bail!("no can_sudo paired device with an enrolled passkey can resume the gate");
    }

    // 2. Teleport setup: fresh vm id and a separate fresh challenge bound to
    // the exact host-owned gate data, plus the resume channel.
    let vm_id = crate::decision::new_request_id();
    let metadata_json = gate_metadata(&ctx.host_id(), &ctx.hostname(), &gate);
    let challenge = new_gate_challenge(&vm_id, &metadata_json, &gate.snapshot_b64);
    let teleport = IrohMessage::VmTeleport {
        vm_id: vm_id.clone(),
        title: gate.title.clone(),
        snapshot_b64: gate.snapshot_b64.clone(),
        metadata_json,
        webauthn_challenge_b64: B64.encode(challenge),
    };
    let (tx, mut rx) = mpsc::unbounded_channel();

    let (endpoint, router) = crate::iroh_node::start_endpoint_with(
        ctx,
        VmGateHandler {
            ctx: ctx.clone(),
            vm_id: vm_id.clone(),
            challenge,
            teleport,
            tx: tx.clone(),
        },
    )
    .await
    .context("starting the iroh endpoint")?;
    info!(
        vm = %vm_id,
        title = %title,
        peers = approvers,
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
    let resume = match tokio::time::timeout(resume_timeout, rx.recv()).await {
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
    let _ = router.shutdown().await;
    endpoint.close().await;

    // 4. Resume only the immutable snapshot retained by the host. The peer
    // supplies a verdict and assertion, never executable VM state.
    info!(
        vm = %vm_id,
        approved = resume.approved,
        reason = resume.reason.as_deref().unwrap_or(""),
        "gate resumed by device; finishing program"
    );
    let outcome = resume_gate_program(&gate.snapshot_b64, resume.approved)
        .context("resuming gate program")?;
    Ok(outcome)
}

/// Accepts paired peers, hands each the teleport, and watches for the
/// matching `VmResume`.
pub struct VmGateHandler {
    pub ctx: Arc<Ctx>,
    pub vm_id: String,
    pub challenge: [u8; 32],
    pub teleport: IrohMessage,
    pub tx: mpsc::UnboundedSender<VmResumeEvent>,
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
        let authorized_peer = {
            let state = self.ctx.state.lock().unwrap();
            state.find_peer(&peer_hex).cloned()
        };
        let Some(authorized_peer) = authorized_peer else {
            debug!(peer = %peer_hex, "ignoring vm-gate connection from an unpaired peer");
            return Ok(());
        };
        if !authorized_peer.capabilities.can_sudo {
            warn!(peer = %peer_hex, "ignoring vm-gate peer without can_sudo capability");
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
        let expected_challenge = self.challenge;
        let rp_id = self.ctx.rp_id.clone();
        let expected_origin = self.ctx.expected_origin.clone();
        let tx = self.tx.clone();
        let closed = connection.closed();
        let accept_loop = async {
            while let Ok((mut send, mut recv)) = connection.accept_bi().await {
                let vm_id = vm_id.clone();
                let authorized_peer = authorized_peer.clone();
                let rp_id = rp_id.clone();
                let expected_origin = expected_origin.clone();
                let tx = tx.clone();
                tokio::spawn(async move {
                    while let Ok(Some(msg)) = crate::iroh_node::read_msg(&mut recv).await {
                        let resume_id = match &msg {
                            IrohMessage::VmResume { vm_id, .. } => Some(vm_id.clone()),
                            _ => None,
                        };
                        match match_resume(
                            &authorized_peer,
                            &rp_id,
                            expected_origin.as_deref(),
                            &vm_id,
                            &expected_challenge,
                            &msg,
                        ) {
                            Ok(Some(event)) => {
                                let request_id = event.vm_id.clone();
                                let accepted = !tx.is_closed();
                                let _ = crate::iroh_node::write_msg(
                                    &mut send,
                                    &IrohMessage::DecisionResult {
                                        request_id,
                                        accepted,
                                        message: if accepted {
                                            "VM gate verdict accepted".into()
                                        } else {
                                            "VM gate is no longer pending".into()
                                        },
                                    },
                                )
                                .await;
                                if accepted {
                                    let _ = tx.send(event);
                                }
                                break;
                            }
                            Ok(None) => {
                                if let IrohMessage::Ping { ts } = msg {
                                    // Keepalive: iroh connections die without
                                    // traffic, so answer pings while waiting.
                                    let _ = crate::iroh_node::write_msg(
                                        &mut send,
                                        &IrohMessage::Pong { ts },
                                    )
                                    .await;
                                } else if let Some(request_id) = resume_id {
                                    let _ = crate::iroh_node::write_msg(
                                        &mut send,
                                        &IrohMessage::DecisionResult {
                                            request_id,
                                            accepted: false,
                                            message: "VM resume does not match this gate".into(),
                                        },
                                    )
                                    .await;
                                    break;
                                }
                            }
                            Err(e) => {
                                warn!(peer = %authorized_peer.peer_node_id, "vm resume rejected: {e:#}");
                                if let Some(request_id) = resume_id {
                                    let _ = crate::iroh_node::write_msg(
                                        &mut send,
                                        &IrohMessage::DecisionResult {
                                            request_id,
                                            accepted: false,
                                            message: format!("VM resume rejected: {e}"),
                                        },
                                    )
                                    .await;
                                    break;
                                }
                            }
                        }
                    }
                });
            }
        };
        tokio::select! {
            _ = closed => {},
            _ = accept_loop => {},
        }
        self.ctx.peers.remove(&peer);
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
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{Signature, SigningKey};
    use sudo_touch_protocol::PeerCapabilities;

    const RP_ID: &str = "sudo-touch.example.workers.dev";
    const ORIGIN: &str = "https://sudo-touch.example.workers.dev";

    fn test_peer(key: &SigningKey, can_sudo: bool) -> PairedPeer {
        let point = key.verifying_key().to_encoded_point(false);
        PairedPeer {
            peer_node_id: "ab".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: Some("cred-1".into()),
            webauthn_pubkey_b64: Some(B64.encode(&point.as_bytes()[1..])),
            capabilities: PeerCapabilities {
                can_sudo,
                ..Default::default()
            },
        }
    }

    fn unsigned_resume(vm_id: &str, approved: bool) -> IrohMessage {
        IrohMessage::VmResume {
            vm_id: vm_id.into(),
            approved,
            reason: None,
            credential_id: None,
            authenticator_data_b64: None,
            client_data_json_b64: None,
            signature_b64: None,
        }
    }

    #[test]
    fn challenge_binds_every_host_owned_gate_field() {
        let nonce = [0x42; 32];
        let base = derive_gate_challenge(&nonce, "vm-1", "metadata", "snapshot");
        assert_eq!(
            base,
            derive_gate_challenge(&nonce, "vm-1", "metadata", "snapshot")
        );
        assert_ne!(
            base,
            derive_gate_challenge(&nonce, "vm-2", "metadata", "snapshot")
        );
        assert_ne!(
            base,
            derive_gate_challenge(&nonce, "vm-1", "changed", "snapshot")
        );
        assert_ne!(
            base,
            derive_gate_challenge(&nonce, "vm-1", "metadata", "changed")
        );
        assert_ne!(
            base,
            derive_gate_challenge(&[0x43; 32], "vm-1", "metadata", "snapshot")
        );
    }

    #[test]
    fn unsigned_and_uncapable_resumes_are_rejected() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let challenge = [0x55; 32];
        let unsigned = unsigned_resume("cafebabe", true);
        let err = match_resume(
            &test_peer(&key, true),
            RP_ID,
            Some(ORIGIN),
            "cafebabe",
            &challenge,
            &unsigned,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("WebAuthn assertion"), "{err}");

        let denial = unsigned_resume("cafebabe", false);
        let err = match_resume(
            &test_peer(&key, false),
            RP_ID,
            Some(ORIGIN),
            "cafebabe",
            &challenge,
            &denial,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("can_sudo"), "{err}");
    }

    #[test]
    fn valid_assertion_approves_and_authorized_denial_still_works() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let peer = test_peer(&key, true);
        let challenge = [0x55; 32];
        let mut auth_data = Sha256::digest(RP_ID.as_bytes()).to_vec();
        auth_data.push(crate::webauthn::FLAG_UP | crate::webauthn::FLAG_UV);
        auth_data.extend_from_slice(&1u32.to_be_bytes());
        let client_data = serde_json::json!({
            "type": "webauthn.get",
            "challenge": URL_SAFE_NO_PAD.encode(challenge),
            "origin": ORIGIN,
            "crossOrigin": false,
        })
        .to_string()
        .into_bytes();
        let signed: Vec<u8> = auth_data
            .iter()
            .chain(Sha256::digest(&client_data).iter())
            .copied()
            .collect();
        let signature: Signature = key.sign(&signed);
        let approval = IrohMessage::VmResume {
            vm_id: "cafebabe".into(),
            approved: true,
            reason: None,
            credential_id: Some("cred-1".into()),
            authenticator_data_b64: Some(B64.encode(&auth_data)),
            client_data_json_b64: Some(B64.encode(&client_data)),
            signature_b64: Some(B64.encode(signature.to_der().as_bytes())),
        };
        let event = match_resume(
            &peer,
            RP_ID,
            Some(ORIGIN),
            "cafebabe",
            &challenge,
            &approval,
        )
        .unwrap()
        .expect("valid assertion accepted");
        assert!(event.approved);

        let denial = unsigned_resume("cafebabe", false);
        let event = match_resume(
            &peer,
            RP_ID,
            Some(ORIGIN),
            "cafebabe",
            &challenge,
            &denial,
        )
        .unwrap()
        .expect("authorized denial accepted without biometric proof");
        assert!(!event.approved);

        // Different gate id: ignored.
        let other_gate = unsigned_resume("deadbeef", false);
        assert!(
            match_resume(
                &peer,
                RP_ID,
                Some(ORIGIN),
                "cafebabe",
                &challenge,
                &other_gate,
            )
            .unwrap()
            .is_none()
        );

        // Non-resume messages: ignored.
        assert!(
            match_resume(
                &peer,
                RP_ID,
                Some(ORIGIN),
                "cafebabe",
                &challenge,
                &IrohMessage::Ping { ts: 1 },
            )
            .unwrap()
            .is_none()
        );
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
            "sudo-touchd-vmgate-{}-{}",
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

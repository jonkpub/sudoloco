//! Phase 4 (`vm-gate`): suspend a PsychoScript gate program, teleport the
//! suspended VM state to a paired device over the iroh plane, wait for the
//! device's decision, and return the result to the caller.
//!
//! Flow:
//!   1. `sudo_touch_policy::start_gate_program` runs the script until it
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
use sudo_touch_policy::{GateOutcome, SuspendedGate, resume_gate_program, start_gate_program};
use sudo_touch_protocol::IrohMessage;
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

use crate::Ctx;

/// Default wait for a device to resume the gate.
pub const DEFAULT_RESUME_TIMEOUT: Duration = Duration::from_secs(60);

/// A reply carries no snapshot and cannot resume the program.
#[derive(Debug, Clone)]
pub enum VmResumeEvent {
    Decision {
        snapshot_b64: String,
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
            Self::Decision { snapshot_b64, approved, reason } => {
                let snapshot = choose_resume_snapshot(&snapshot_b64, snapshot);
                let mut outcome = resume_gate_program(&snapshot, approved)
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

/// Which snapshot to resume with: the device's returned copy (the teleport
/// round-trip), falling back to ours when the device sent none.
pub fn choose_resume_snapshot(returned_b64: &str, ours: &str) -> String {
    let returned = returned_b64.trim();
    if returned.is_empty() {
        ours.to_string()
    } else {
        returned.to_string()
    }
}

/// Validate a reply or decision against the gate we suspended: the vm id
/// must match exactly, anything else is ignored.
pub fn match_resume(expected_vm_id: &str, msg: &IrohMessage) -> Option<VmResumeEvent> {
    match msg {
        IrohMessage::VmReply { vm_id, message } if vm_id == expected_vm_id => {
            sudo_touch_protocol::sanitize_deny_reason(Some(message)).map(VmResumeEvent::Reply)
        }
        IrohMessage::VmResume {
            vm_id,
            snapshot_b64,
            approved,
            reason,
        } => {
            if vm_id != expected_vm_id {
                debug!(vm = %vm_id, "ignoring vm resume for a different gate");
                return None;
            }
            Some(VmResumeEvent::Decision {
                snapshot_b64: snapshot_b64.clone(),
                approved: *approved,
                reason: sudo_touch_protocol::sanitize_deny_reason(reason.as_deref()),
            })
        }
        _ => None,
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
        bail!("no paired devices to resume the gate: run `sudo-touchd pair` first");
    }

    // 2. Teleport setup: fresh vm id, prebuilt message, resume channel.
    let vm_id = crate::decision::new_request_id();
    let teleport = IrohMessage::VmTeleport {
        vm_id: vm_id.clone(),
        title: gate.title.clone(),
        snapshot_b64: gate.snapshot_b64.clone(),
        metadata_json: gate_metadata(&ctx.host_id(), &ctx.hostname(), &gate),
    };
    let (tx, mut rx) = mpsc::channel(1);

    let (endpoint, router) = crate::iroh_node::start_endpoint_with(
        ctx,
        VmGateHandler {
            ctx: ctx.clone(),
            vm_id: vm_id.clone(),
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
        let tx = self.tx.clone();
        let closed = connection.closed();
        let accept_loop = async {
            while let Ok((mut send, mut recv)) = connection.accept_bi().await {
                let vm_id = vm_id.clone();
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
                            if let Some(event) = match_resume(&vm_id, &msg) {
                                let _ = tx.try_send((event, send));
                                return;
                            }
                            IrohMessage::DecisionResult {
                                request_id: vm_id,
                                accepted: false,
                                message: "Wrong gate or empty reply".into(),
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

    #[test]
    fn resume_snapshot_prefers_the_devices_copy() {
        assert_eq!(choose_resume_snapshot("returned", "ours"), "returned");
        // Empty/blank returned snapshots fall back to the host's own copy.
        assert_eq!(choose_resume_snapshot("", "ours"), "ours");
        assert_eq!(choose_resume_snapshot("   ", "ours"), "ours");
    }

    #[test]
    fn resume_matches_only_our_gate() {
        let vm_id = "cafebabe".to_string();
        let matching = IrohMessage::VmResume {
            vm_id: vm_id.clone(),
            snapshot_b64: "snap".into(),
            approved: true,
            reason: None,
        };
        let event = match_resume(&vm_id, &matching).expect("matching resume accepted");
        assert!(matches!(event, VmResumeEvent::Decision {
            approved: true, ref snapshot_b64, ..
        } if snapshot_b64 == "snap"));

        // Different gate id: ignored.
        let other_gate = IrohMessage::VmResume {
            vm_id: "deadbeef".into(),
            snapshot_b64: "snap".into(),
            approved: true,
            reason: Some("not ready".into()),
        };
        assert!(match_resume(&vm_id, &other_gate).is_none());

        // Non-resume messages: ignored.
        assert!(match_resume(&vm_id, &IrohMessage::Ping { ts: 1 }).is_none());
        assert!(match_resume(&vm_id, &IrohMessage::StreamStop).is_none());
    }

    #[test]
    fn reply_returns_data_to_caller_without_resuming() {
        let reply = IrohMessage::VmReply {
            vm_id: "agent".into(),
            message: "Check \x1b[31mdiff\x1b[0m\nfirst".into(),
        };
        let encoded = serde_json::to_string(&reply).unwrap();
        let reply = serde_json::from_str(&encoded).unwrap();
        assert!(match_resume("other", &reply).is_none());
        assert!(match_resume("agent", &IrohMessage::VmReply {
            vm_id: "agent".into(),
            message: " \n\x1b[2K ".into(),
        }).is_none());
        let response = match_resume("agent", &reply).unwrap();
        // An invalid snapshot is intentional. The reply path must not read it.
        let outcome = response.finish("invalid").unwrap();
        assert_eq!(outcome.result_json, serde_json::json!({
            "decision": "reply", "approved": false, "message": "Check diff first"
        }));
        assert!(outcome.logs.is_empty());
    }

    #[test]
    fn decision_messages_preserve_the_script_result() {
        let gate = start_gate_program(r#"return await requestApproval("test");"#, "Test")
            .unwrap().unwrap();
        for approved in [true, false] {
            for message in [None, Some("check \x1b[31mdiff")] {
                let verdict = IrohMessage::VmResume {
                    vm_id: "agent".into(),
                    snapshot_b64: String::new(),
                    approved,
                    reason: message.map(str::to_owned),
                };
                let outcome = match_resume("agent", &verdict).unwrap()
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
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
//!   3. A pinned peer replies `IrohMessage::VmResume { vm_id, approved }`;
//!      `sudo_touch_policy::resume_gate_program` finishes the program with
//!      the verified verdict and the caller prints the resumed JSON result.
//!
//! SECURITY: the gate state only ever moves between TLS-authenticated pinned
//! NodeIDs (the iroh plane) — never through the Worker. Only peers pinned in
//! the state's paired-peer table are served; anything else is dropped.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, bail};
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use sudo_touch_policy::{GateOutcome, SuspendedGate, resume_gate_program, start_gate_program};
use sudo_touch_protocol::IrohMessage;
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

use crate::Ctx;

/// Default wait for a device to resume the gate.
pub const DEFAULT_RESUME_TIMEOUT: Duration = Duration::from_secs(60);

/// The device's resume verdict for our suspended gate.
#[derive(Debug, Clone)]
pub struct VmResumeEvent {
    pub vm_id: String,
    pub snapshot_b64: String,
    pub approved: bool,
    pub reason: Option<String>,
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

/// Validate an inbound `VmResume` against the gate we suspended: the vm id
/// must match exactly, anything else is ignored.
pub fn match_resume(expected_vm_id: &str, msg: &IrohMessage) -> Option<VmResumeEvent> {
    match msg {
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
            Some(VmResumeEvent {
                vm_id: vm_id.clone(),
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
    let (tx, mut rx) = mpsc::unbounded_channel();

    let (endpoint, router) = crate::iroh_node::start_endpoint_with(
        ctx,
        VmGateHandler {
            ctx: ctx.clone(),
            vm_id: vm_id.clone(),
            teleport,
            tx: tx.clone(),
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

    // 4. Resume with the device's returned snapshot (or ours as fallback).
    let snapshot = choose_resume_snapshot(&resume.snapshot_b64, &gate.snapshot_b64);
    info!(
        vm = %vm_id,
        approved = resume.approved,
        reason = resume.reason.as_deref().unwrap_or(""),
        "gate resumed by device; finishing program"
    );
    let outcome = resume_gate_program(&snapshot, resume.approved)
        .context("resuming gate program")?;
    Ok(outcome)
}

/// Accepts paired peers, hands each the teleport, and watches for the
/// matching `VmResume`.
pub struct VmGateHandler {
    pub ctx: Arc<Ctx>,
    pub vm_id: String,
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
        let paired = {
            let state = self.ctx.state.lock().unwrap();
            state.find_peer(&peer_hex).is_some()
        };
        if !paired {
            debug!(peer = %peer_hex, "ignoring vm-gate connection from an unpaired peer");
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
                tokio::spawn(async move {
                    while let Ok(Some(msg)) = crate::iroh_node::read_msg(&mut recv).await {
                        if let Some(event) = match_resume(&vm_id, &msg) {
                            let _ = tx.send(event);
                        } else if let IrohMessage::Ping { ts } = msg {
                            // Keepalive: iroh connections die without
                            // traffic, so answer pings while waiting.
                            let _ = crate::iroh_node::write_msg(
                                &mut send,
                                &IrohMessage::Pong { ts },
                            )
                            .await;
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
        assert!(event.approved);
        assert_eq!(event.snapshot_b64, "snap");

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
            worker_token: None,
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

//! The sudo decision engine: fail-fast offline precheck, live iroh approval
//! wait, audit hash-chain bookkeeping, and the E2EE uplink of results.
//!
//! `sudo` must NEVER hang when no device can possibly approve:
//!
//! | condition                                           | immediate reply |
//! |-----------------------------------------------------|-----------------|
//! | daemon disarmed                                     | `Disarmed`     |
//! | no paired peers (no passkey anywhere)               | `NoPasskey`    |
//! | no live peer AND (no worker URL OR wake failed)     | `OfflineFailFast` |
//!
//! Only when a paired peer is connected, or a blind Web Push wake was
//! successfully delivered (the PWA will now connect over iroh), does the
//! request stay open for the full approval window.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::bail;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
#[cfg(any(test, not(feature = "alpha")))]
use sudoloco_policy::{PolicyError, SudoPolicyAction};
use sudoloco_protocol::{
    AuditRecord, DecisionMethod, EncryptedEnvelope, IrohMessage,
    PamSocketRequest, PamSocketResponse, SudoDecision,
    SudoRequestPayload, seal_json,
};
use tokio::sync::oneshot;
use tracing::{debug, info, warn};

use crate::worker::WorkerClient;
use crate::{Ctx, PUSH_WAKE_TIMEOUT};
#[cfg(not(feature = "alpha"))]
use crate::AGENT_CONTEXT_TIMEOUT;
#[cfg(not(feature = "alpha"))]
use sudoloco_protocol::{AgentIpcMessage, ScreenshotMode};
#[cfg(any(test, not(feature = "alpha")))]
use sudoloco_protocol::NotificationRules;

/// Best-effort budget for uploading one audit record to the Worker.
const AUDIT_UPLOAD_TIMEOUT: Duration = Duration::from_secs(8);

/// Verdicts a paired device can deliver over the iroh auth lane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PeerVerdict {
    #[cfg(not(feature = "alpha"))]
    LocalFingerprint,
    Approve { message: Option<String> },
    Reply(String),
    Deny { reason: Option<String> },
}

/// A live sudo request awaiting a device decision.
///
/// The verdict sender sits behind an `Arc<Mutex<Option<_>>>` so a FAILED
/// WebAuthn attempt (wrong challenge, glitched signature, ...) leaves the
/// request pending: the device can retry, and only a verified verdict (or the
/// engine's timeout) consumes it.
#[derive(Debug)]
pub struct PendingEntry {
    pub request: SudoRequestPayload,
    /// Raw challenge bytes bound into the WebAuthn assertion.
    pub challenge: [u8; 32],
    #[cfg(feature = "alpha")]
    deadline: Instant,
    pub tx: Arc<Mutex<Option<oneshot::Sender<PeerVerdict>>>>,
}

impl PendingEntry {
    /// Take the verdict sender (first successful verdict wins; `None` when the
    /// request was already decided).
    pub fn take_tx(&self) -> Option<oneshot::Sender<PeerVerdict>> {
        self.tx.lock().unwrap().take()
    }
}

/// Reasons for immediate (fail-fast) decisions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImmediateDecision {
    Disarmed,
    NoPasskey,
    OfflineFailFast,
}

impl ImmediateDecision {
    pub fn method(self) -> DecisionMethod {
        match self {
            ImmediateDecision::Disarmed => DecisionMethod::Disarmed,
            ImmediateDecision::NoPasskey => DecisionMethod::NoPasskey,
            ImmediateDecision::OfflineFailFast => DecisionMethod::OfflineFailFast,
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            ImmediateDecision::Disarmed => "disarmed",
            ImmediateDecision::NoPasskey => "no_passkey",
            ImmediateDecision::OfflineFailFast => "offline_fail_fast",
        }
    }
}

/// Pure fail-fast precheck. The order matters: a disarmed daemon and a
/// passkey-less daemon reply immediately regardless of connectivity, and an
/// offline daemon with no reachable wake never waits out the full window.
///
/// Returns `None` when the request should proceed to the live approval phase.
pub fn precheck(
    disarmed: bool,
    paired_peers: usize,
    fail_fast: bool,
    peer_connected: bool,
    worker_set: bool,
    wake_ok: bool,
) -> Option<ImmediateDecision> {
    if disarmed {
        return Some(ImmediateDecision::Disarmed);
    }
    if paired_peers == 0 {
        return Some(ImmediateDecision::NoPasskey);
    }
    if fail_fast && !peer_connected && !(worker_set && wake_ok) {
        return Some(ImmediateDecision::OfflineFailFast);
    }
    None
}

/// Random request/challenge identifier.
pub fn new_request_id() -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    let mut bytes = [0u8; 16];
    rng.fill(&mut bytes);
    crate::hex_encode(&bytes)
}

fn random_challenge() -> [u8; 32] {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    let mut challenge = [0u8; 32];
    rng.fill(&mut challenge);
    challenge
}

#[cfg(not(feature = "alpha"))]
// Root service opt-in only. Never accept a local verdict from the wire.
async fn local_fingerprint(ctx: &Arc<Ctx>, pam: &PamSocketRequest, id: &str) {
    if std::env::var("SUDOLOCO_LOCAL_FINGERPRINT").as_deref() != Ok("1")
        || pam.user.is_empty() || pam.user != pam.ruser || pam.pid < 2 { return; }
    let status = tokio::process::Command::new("/usr/local/libexec/sudoloco/fingerprint")
        .env_clear().arg(&pam.user).arg(pam.pid.to_string())
        .stdin(std::process::Stdio::null()).kill_on_drop(true).status().await;
    if status.is_ok_and(|s| s.success())
        && let Some(tx) = ctx.pending.lock().unwrap().get(id).and_then(PendingEntry::take_tx)
    {
        let _ = tx.send(PeerVerdict::LocalFingerprint);
    }
}

/// An in-flight request belongs to the pairing that was current at creation.
/// Disarming or revoking a phone (even with a later re-pair) ends that scope.
struct RequestStart {
    at: Instant,
    #[cfg(feature = "alpha")]
    generation: Arc<()>,
}

/// Run a sudo request to completion and produce the PAM reply plus the signed
/// audit record. Bounded by `ctx.sudo_wait` (plus at most ~10s of best-effort
/// context/upload/wake work before the wait).
pub async fn decide_sudo(
    ctx: &Arc<Ctx>,
    pam: &PamSocketRequest,
) -> (PamSocketResponse, AuditRecord) {
    let started_at = Instant::now();
    let disarmed = ctx.disarmed();
    let (started, paired_peers) = {
        let state = ctx.state.lock().unwrap();
        (RequestStart {
            at: started_at,
            #[cfg(feature = "alpha")]
            generation: state.history.generation(),
        }, state.paired_peers.len())
    };
    let rules = ctx.rules();
    let host_id = ctx.host_id();
    let hostname = ctx.hostname();

    let request_id = new_request_id();
    let challenge = random_challenge();
    let now = crate::unix_now();

    let request = SudoRequestPayload {
        id: request_id.clone(),
        host_id,
        hostname,
        user: pam.user.clone(),
        ruser: pam.ruser.clone(),
        command: pam.command.clone(),
        cwd: pam.cwd.clone(),
        process_chain: pam.process_chain.clone(),
        active_window: None,
        screenshot_id: None,
        created_at: now,
        expires_at: now + ctx.sudo_wait.as_secs().max(1),
        webauthn_challenge_b64: B64.encode(challenge),
    };

    // Master kill-switch: a DISARMED daemon does no context, policy, or
    // network work at all — it replies before touching anything else.
    if disarmed {
        info!(request = %request_id, "fail-fast decision: daemon is disarmed");
        return immediate_decision(
            ctx,
            request,
            ImmediateDecision::Disarmed.reason(),
            ImmediateDecision::Disarmed.method(),
            started,
        )
        .await;
    }

    #[cfg(not(feature = "alpha"))]
    let request = {
        let mut request = request;
        // Advisory desktop context (never blocks the decision for long).
        let (active_window, mut screenshot_bytes) =
            fetch_advisory_context(ctx, &request_id, &rules).await;
        request.active_window = active_window;

        // Phase 4: the user's policy script gates the request BEFORE any wake
        // probe or live wait (a doomed request never burns the wake budget).
        match policy_gate(&rules, &request).await {
            PolicyGate::Deny => {
                info!(request = %request_id, "fail-fast decision: denied by policy script");
                return immediate_decision(
                    ctx,
                    request,
                    POLICY_DENIED_REASON,
                    DecisionMethod::Disarmed,
                    started,
                )
                .await;
            }
            PolicyGate::RequireFaceIdAndScreenshot => {
                if screenshot_bytes.is_none() {
                    screenshot_bytes = force_screenshot_capture(
                        ctx,
                        &request_id,
                        &rules,
                        request.active_window.as_ref(),
                    )
                    .await;
                }
            }
            PolicyGate::RequireFaceId => {}
        }

        // Phase 2: the live capture is cached for iroh `ContextFetch`; screenshots
        // never leave the host through the control plane.
        request.screenshot_id =
            publish_screenshot(ctx, screenshot_bytes.as_deref(), &request_id);
        request
    };

    // Connectivity facts + (if needed) the blind Web Push wake, measured
    // BEFORE the precheck so fail-fast can fail on the wake's result.
    let peer_connected = ctx.has_connected_paired_peer();
    let worker_set = ctx.worker.is_some();
    let mut wake_ok = true;
    // A suspended phone can retain an apparently live QUIC connection.
    // Wake it without delaying delivery to a foreground phone.
    if peer_connected && let Some(worker) = ctx.worker.clone() {
        let id = request_id.clone();
        tokio::spawn(async move {
            if let Err(e) = worker.push_wake("sudo", &id, PUSH_WAKE_TIMEOUT).await {
                debug!("Background approval wake failed: {e}");
            }
        });
    }
    if !peer_connected {
        wake_ok = match &ctx.worker {
            Some(worker) => {
                worker
                    .push_wake("sudo", &request_id, PUSH_WAKE_TIMEOUT)
                    .await
                    .is_ok()
            }
            None => false,
        };
    }

    if let Some(immediate) = precheck(
        disarmed,
        paired_peers,
        rules.fail_fast_offline,
        peer_connected,
        worker_set,
        wake_ok,
    ) {
        info!(request = %request_id, immediate = ?immediate, "fail-fast decision");
        return immediate_decision(
            ctx,
            request,
            immediate.reason(),
            immediate.method(),
            started,
        )
        .await;
    }

    // Live phase: register the pending request and fan it out to every
    // connected paired peer over the iroh plane.
    let (tx, rx) = oneshot::channel();
    let register = || {
        ctx.pending.lock().unwrap().insert(
            request.id.clone(),
            PendingEntry {
                request: request.clone(),
                challenge,
                #[cfg(feature = "alpha")]
                deadline: started.at + ctx.sudo_wait,
                tx: Arc::new(Mutex::new(Some(tx))),
            },
        );
    };
    #[cfg(feature = "alpha")]
    {
        let state = ctx.state.lock().unwrap();
        if !state.disarmed && state.history.current(&started.generation) {
            register();
        } else {
            // Drop the sender so the request immediately falls back locally.
            drop(register);
        }
    }
    #[cfg(not(feature = "alpha"))]
    register();

    broadcast_pending_requests(ctx).await;

    // Sync a non-actionable activity entry. Only the direct auth stream has
    // the live challenge. Never serialize a credential or assertion here.
    if let Some(worker) = ctx.worker.clone() {
        let summary = sudoloco_protocol::DesktopNotification {
            icon_png: None,
            id: format!("request-{}", request.id),
            host_id: request.host_id.clone(),
            app_name: "sudoLoco".into(),
            summary: format!("Approval requested · {}", request.hostname),
            body: request.command.clone(),
            urgency: 2,
            priority: sudoloco_protocol::NotificationPriority::Priority,
            timestamp: request.created_at,
            read: true,
        };
        if let Ok(blob) = seal_json(&ctx.e2ee_key(), &ctx.host_pubkey_bytes(), &summary) {
            tokio::spawn(async move {
                if let Err(e) = worker.post_notification(&blob, false, Duration::from_secs(5)).await {
                    debug!("Approval activity sync failed: {e}");
                }
            });
        }
    }

    let deadline = started.at + ctx.sudo_wait;
    #[cfg(feature = "alpha")]
    let verdict = tokio::time::timeout_at(tokio::time::Instant::from_std(deadline), rx).await;
    #[cfg(not(feature = "alpha"))]
    let verdict = {
        let wait = tokio::time::timeout_at(
            tokio::time::Instant::from_std(deadline),
            rx,
        );
        tokio::pin!(wait);
        tokio::select! {
            biased;
            result = &mut wait => result,
            () = local_fingerprint(ctx, pam, &request.id), if rules.policy_script.is_none() => wait.await,
        }
    };
    ctx.pending.lock().unwrap().remove(&request.id);

    use sudoloco_protocol::AgentFeedback;
    let feedback = match &verdict {
        Ok(Ok(PeerVerdict::Approve { message: Some(text) })) => Some(AgentFeedback::Approve(text.clone())),
        Ok(Ok(PeerVerdict::Reply(text))) => Some(AgentFeedback::Reply(text.clone())),
        Ok(Ok(PeerVerdict::Deny { reason: Some(text) })) => Some(AgentFeedback::Decline(text.clone())),
        _ => None,
    };
    let (approved, reason, method) = match verdict {
        #[cfg(not(feature = "alpha"))]
        Ok(Ok(PeerVerdict::LocalFingerprint)) => (true, "approved".to_string(), DecisionMethod::LocalFingerprint),
        Ok(Ok(PeerVerdict::Approve { message })) => (true, message.unwrap_or_else(|| "approved".into()), DecisionMethod::FaceIdIroh),
        Ok(Ok(PeerVerdict::Reply(text))) => (false, text, DecisionMethod::Replied),
        Ok(Ok(PeerVerdict::Deny { reason })) => (
            false,
            reason.unwrap_or_else(|| "denied_by_user".to_string()),
            DecisionMethod::DeniedByUser,
        ),
        Ok(Err(_dropped)) => (false, "timeout".to_string(), DecisionMethod::Timeout),
        Err(_elapsed) => (false, "timeout".to_string(), DecisionMethod::Timeout),
    };

    let decision = SudoDecision {
        request_id: request.id.clone(),
        approved,
        reason: reason.clone(),
        method,
        decided_at: crate::unix_now(),
    };
    let record = finalize(ctx, request, decision, started).await;
    info!(request = %request_id, approved, ?method, "sudo decision complete");
    (
        PamSocketResponse {
            feedback,
            approved,
            reason: reason.to_string(),
        },
        record,
    )
}

/// Reply to PAM immediately with a denial and audit it: disarmed,
/// no-passkey, offline-fail-fast, and policy-denied all land here.
async fn immediate_decision(
    ctx: &Arc<Ctx>,
    request: SudoRequestPayload,
    reason: &str,
    method: DecisionMethod,
    started: RequestStart,
) -> (PamSocketResponse, AuditRecord) {
    let decision = SudoDecision {
        request_id: request.id.clone(),
        approved: false,
        reason: reason.to_string(),
        method,
        decided_at: crate::unix_now(),
    };
    let record = finalize(ctx, request, decision, started).await;
    (
        PamSocketResponse {
            feedback: None,
            approved: false,
            reason: reason.to_string(),
        },
        record,
    )
}

/// Ask the desktop agent for context (window + optional screenshot) with a
/// hard 1.5s budget so a missing or slow agent never delays sudo.
#[cfg(not(feature = "alpha"))]
async fn request_agent_context(
    ctx: &Arc<Ctx>,
    request_id: &str,
    screenshot_mode: ScreenshotMode,
    blocklist: &[String],
) -> Option<crate::agent::ContextResponseData> {
    if !ctx.agent.connected() {
        return None;
    }
    let slot = ctx.agent.context_slot(request_id.to_string());
    ctx.agent.broadcast(&AgentIpcMessage::ContextRequest {
        request_id: request_id.to_string(),
        screenshot_mode,
        blocklist: blocklist.to_vec(),
    });
    match tokio::time::timeout(AGENT_CONTEXT_TIMEOUT, slot).await {
        Ok(Ok(resp)) => Some(resp),
        _ => {
            debug!("agent context timed out or vanished");
            None
        }
    }
}

/// Advisory desktop context for a sudo request (never blocks for long).
#[cfg(not(feature = "alpha"))]
async fn fetch_advisory_context(
    ctx: &Arc<Ctx>,
    request_id: &str,
    rules: &NotificationRules,
) -> (
    Option<sudoloco_protocol::WindowContext>,
    Option<Vec<u8>>,
) {
    let Some(resp) = request_agent_context(
        ctx,
        request_id,
        rules.screenshot_mode,
        &rules.screenshot_blocklist,
    )
    .await
    else {
        return (None, None);
    };
    let screenshot = if resp.blocked_by_policy {
        None
    } else {
        resp.screenshot_bytes_b64
            .as_deref()
            .and_then(|b64| B64.decode(b64).ok())
    };
    (resp.active_window, screenshot)
}

/// Phase 4: a policy script demanded a screenshot the normal flow did not
/// capture (mode off, or the agent returned none). Force an ACTIVE-WINDOW
/// capture — unless the active window is in the blocklist, in which case
/// privacy wins and nothing is captured.
#[cfg(not(feature = "alpha"))]
async fn force_screenshot_capture(
    ctx: &Arc<Ctx>,
    request_id: &str,
    rules: &NotificationRules,
    active_window: Option<&sudoloco_protocol::WindowContext>,
) -> Option<Vec<u8>> {
    if rules.is_window_blocked(active_window) {
        info!(
            "policy demanded a screenshot but the active window is blocklisted: skipping capture"
        );
        return None;
    }
    if !ctx.agent.connected() {
        debug!("policy demanded a screenshot but no agent is connected");
        return None;
    }
    info!("policy demanded a screenshot: forcing an active-window capture");
    // Fresh slot id: the request's own context slot was already consumed.
    let slot_id = format!("{request_id}:shot");
    let resp = request_agent_context(
        ctx,
        &slot_id,
        ScreenshotMode::ActiveWindow,
        &rules.screenshot_blocklist,
    )
    .await?;
    if resp.blocked_by_policy {
        info!("forced screenshot capture was blocked by the agent's blocklist");
        return None;
    }
    resp.screenshot_bytes_b64
        .as_deref()
        .and_then(|b64| B64.decode(b64).ok())
}

/// Phase 2: keep the live capture in the in-memory cache so paired devices
/// `ContextFetch` the bytes directly over the iroh plane. Returns the
/// screenshot id to embed in the request payload, or `None` when there was
/// nothing to capture.
pub fn publish_screenshot(
    ctx: &Arc<Ctx>,
    bytes: Option<&[u8]>,
    request_id: &str,
) -> Option<String> {
    let bytes = bytes?;
    if bytes.is_empty() {
        return None;
    }
    let id = new_request_id();
    ctx.screens.insert(
        Some(request_id),
        &id,
        crate::screens::detect_mime(bytes),
        bytes.to_vec(),
    );
    Some(id)
}

/// Phase 4 gate outcome for a request under an optional user policy script.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg(any(test, not(feature = "alpha")))]
enum PolicyGate {
    /// The script denied this command outright.
    Deny,
    /// Face ID proceeds as usual.
    RequireFaceId,
    /// Face ID proceeds AND an active-window screenshot is attached.
    RequireFaceIdAndScreenshot,
}

/// PAM `reason` recorded when a policy script denies a sudo request. The
/// control-plane `decision` label stays `disarmed` (an administrative
/// denial), keeping the wire vocabulary closed.
pub const POLICY_DENIED_REASON: &str = "policy_denied";

/// Evaluate `rules.policy_script` against the request during the PAM
/// precheck (on the blocking pool: PsychoScript runs are CPU-bounded).
///
/// SECURITY INVARIANT: a script can never bypass Face ID — a
/// `ForbiddenAutoAllow` attempt (or any script error) is logged and the
/// request proceeds with Face ID enforced anyway. The policy can only ADD
/// constraints: deny, or demand a screenshot.
#[cfg(any(test, not(feature = "alpha")))]
async fn policy_gate(rules: &NotificationRules, request: &SudoRequestPayload) -> PolicyGate {
    let Some(script) = rules.policy_script.clone() else {
        return PolicyGate::RequireFaceId;
    };
    let req = request.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        sudoloco_policy::evaluate_sudo_policy(&script, &req)
    })
    .await;
    match outcome {
        Ok(Ok(SudoPolicyAction::Deny)) => PolicyGate::Deny,
        Ok(Ok(SudoPolicyAction::RequireFaceId)) => PolicyGate::RequireFaceId,
        Ok(Ok(SudoPolicyAction::RequireFaceIdAndScreenshot)) => {
            PolicyGate::RequireFaceIdAndScreenshot
        }
        Ok(Err(PolicyError::ForbiddenAutoAllow)) => {
            warn!("policy script attempted a forbidden auto-allow bypass; enforcing Face ID anyway");
            PolicyGate::RequireFaceId
        }
        Ok(Err(e)) => {
            warn!("policy script failed ({e}); enforcing Face ID anyway");
            PolicyGate::RequireFaceId
        }
        Err(e) => {
            warn!("policy evaluation task failed: {e}; enforcing Face ID anyway");
            PolicyGate::RequireFaceId
        }
    }
}

/// Fan the current pending requests out to every connected paired peer. Each
/// peer gets a fresh bi stream; responses (ApproveWebAuthn/DenyRequest) may
/// come back on that same stream or on any later stream — both are routed
/// through `apply_peer_verdict`.
pub async fn broadcast_pending_requests(ctx: &Arc<Ctx>) {
    #[cfg(feature = "alpha")]
    let (requests, recipients) = {
        // Revocation takes these locks in this order and clears the queue.
        // Snapshot both together to avoid pairing old prompts with a new phone.
        let state = ctx.state.lock().unwrap();
        let requests = ctx.pending.lock().unwrap().values()
            .map(|entry| entry.request.clone()).collect::<Vec<_>>();
        let recipients = state.paired_peers.iter().filter(|p| p.capabilities.can_sudo)
            .filter_map(|p| ctx.peers.find_by_hex(&p.peer_node_id)
                .map(|conn| (p.peer_node_id.clone(), conn))).collect::<Vec<_>>();
        (requests, recipients)
    };
    #[cfg(not(feature = "alpha"))]
    let requests: Vec<SudoRequestPayload> = ctx
        .pending
        .lock()
        .unwrap()
        .values()
        .map(|entry| entry.request.clone())
        .collect();
    if requests.is_empty() {
        return;
    }
    #[cfg(not(feature = "alpha"))]
    let recipients = ctx.connected_paired_conns();
    for (peer_hex, conn) in recipients {
        if !crate::iroh_node::can_receive_activity(ctx, &peer_hex) { continue; }
        let ctx = ctx.clone();
        let requests = requests.clone();
        tokio::spawn(async move {
            match conn.open_bi().await {
                Ok((mut send, recv)) => {
                    let msg = IrohMessage::PendingRequests { requests };
                    if let Err(e) = crate::iroh_node::write_msg(&mut send, &msg).await {
                        debug!(peer = %peer_hex, "broadcast open failed: {e:#}");
                        return;
                    }
                    if let Err(e) = crate::iroh_node::serve_inbound_stream(
                        ctx,
                        peer_hex.clone(),
                        send,
                        recv,
                    )
                    .await
                    {
                        debug!(peer = %peer_hex, "broadcast stream ended: {e:#}");
                    }
                }
                Err(e) => debug!(peer = %peer_hex, "open_bi failed: {e:#}"),
            }
        });
    }
}

/// Apply an `ApproveWebAuthn` or `DenyRequest` from a pinned peer to the
/// pending request. Runs full WebAuthn verification for approvals and
/// notifies the waiting engine via the pending entry's oneshot.
///
/// Returns the `(accepted, message)` pair the caller should send back to the
/// peer in a `DecisionResult`. Pure enough to unit-test without any iroh
/// connection: tests drive it directly against a constructed `Ctx`.
pub fn apply_peer_verdict(
    ctx: &Arc<Ctx>,
    peer_hex: &str,
    msg: &IrohMessage,
) -> anyhow::Result<(bool, String)> {
    let request_id = match msg {
        IrohMessage::ApproveWebAuthn { request_id, .. } => request_id,
        IrohMessage::ReplyRequest { request_id, .. } | IrohMessage::DenyRequest { request_id, .. } => request_id,
        other => bail!("not a verdict message: {other:?}"),
    };

    // Only PAIRED peers with `can_sudo` capability may decide anything.
    let peer = {
        let state = ctx.state.lock().unwrap();
        state
            .find_peer(peer_hex)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("peer {peer_hex} is not paired"))?
    };
    if !peer.capabilities.can_sudo {
        bail!("peer {peer_hex} lacks can_sudo capability");
    }

    // Look up the pending request WITHOUT consuming it, so a failed
    // verification leaves the prompt alive for a retry.
    let (challenge, tx_slot) = {
        let pending = ctx.pending.lock().unwrap();
        let entry = pending
            .get(request_id)
            .ok_or_else(|| anyhow::anyhow!("unknown or expired request {request_id}"))?;
        if entry.tx.lock().unwrap().is_none() {
            bail!("request {request_id} was already decided");
        }
        (entry.challenge, entry.tx.clone())
    };

    // Recheck after any WebAuthn work, at the point the request is
    // consumed. Use the same lock order as revocation for every response.
    let deliver = |verdict: PeerVerdict| -> anyhow::Result<()> {
        #[cfg(feature = "alpha")]
        let _guards = {
            let state = ctx.state.lock().unwrap();
            let file = crate::state_lock(&ctx.state_path)?;
            let disk = crate::state::State::load(&ctx.state_path)?;
            if disk.host_id != state.host_id || disk.disarmed || state.disarmed
                || disk.pause_count != state.pause_count
            {
                bail!("remote approvals paused");
            }
            for current in [&*state, &disk] {
                if !current.find_peer(peer_hex).is_some_and(|p| {
                    p.capabilities.can_sudo
                        && p.webauthn_cred_id == peer.webauthn_cred_id
                        && p.webauthn_pubkey_b64 == peer.webauthn_pubkey_b64
                }) {
                    bail!("pairing changed");
                }
            }
            let pending = ctx.pending.lock().unwrap();
            if !pending.get(request_id).is_some_and(|p| {
                Arc::ptr_eq(&tx_slot, &p.tx) && Instant::now() < p.deadline
            }) {
                bail!("request expired");
            }
            (state, file, pending)
        };
        let tx = tx_slot.lock().unwrap().take()
            .ok_or_else(|| anyhow::anyhow!("request already decided"))?;
        tx.send(verdict).map_err(|_| anyhow::anyhow!("request expired"))
    };

    match msg {
        IrohMessage::ReplyRequest { message, .. } => {
            let text = sudoloco_protocol::sanitize_deny_reason(Some(message))
                .ok_or_else(|| anyhow::anyhow!("a reply requires a message"))?;
            deliver(PeerVerdict::Reply(text))?;
            Ok((true, "Replied without approval".into()))
        }
        IrohMessage::DenyRequest { reason, .. } => {
            let clean_reason = sudoloco_protocol::sanitize_deny_reason(reason.as_deref());
            let reply_msg = match &clean_reason {
                Some(note) => format!("request denied: {note}"),
                None => "request denied".to_string(),
            };
            deliver(PeerVerdict::Deny { reason: clean_reason })?;
            Ok((true, reply_msg))
        }
        IrohMessage::ApproveWebAuthn { message, .. } => {
            let (credential_id, auth_data, client_data, signature) =
                crate::webauthn::decode_assertion_fields(msg)?;

            let cred_id = peer.webauthn_cred_id.as_deref();
            if cred_id.is_none() {
                bail!("peer has no enrolled passkey");
            }
            let pubkey_b64 = peer
                .webauthn_pubkey_b64
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("peer has no enrolled passkey pubkey"))?;
            let pubkey = crate::webauthn::parse_passkey_pubkey(pubkey_b64)?;

            crate::webauthn::verify_assertion(&crate::webauthn::AssertionChecks {
                pubkey: &pubkey,
                rp_id: &ctx.rp_id,
                expected_challenge: &challenge,
                expected_origin: ctx.expected_origin.as_deref(),
                expected_cred_id: cred_id,
                credential_id,
                authenticator_data: &auth_data,
                client_data_json: &client_data,
                signature: &signature,
            })
            .map_err(|e| anyhow::anyhow!("webauthn verification failed: {e:#}"))?;

            #[cfg(not(feature = "alpha"))]
            if ctx.disarmed() { bail!("remote approvals paused"); }
            deliver(PeerVerdict::Approve {
                message: sudoloco_protocol::sanitize_deny_reason(message.as_deref()),
            })?;
            Ok((true, "approved".to_string()))
        }
        _ => unreachable!("checked above"),
    }
}

/// Append the signed audit record to the hash chain, persist state, and
/// (best-effort, without blocking the PAM reply) POST the E2EE record to the
/// Worker for the control-plane history.
async fn finalize(
    ctx: &Arc<Ctx>,
    request: SudoRequestPayload,
    decision: SudoDecision,
    started: RequestStart,
) -> AuditRecord {
    let duration_ms = u64::try_from(started.at.elapsed().as_millis()).unwrap_or(u64::MAX);
    #[cfg(feature = "alpha")]
    let mut recipient = None;
    let record = {
        let mut state = ctx.state.lock().unwrap();
        let record = state
            .append_audit(request, decision, None, Some(duration_ms))
            .expect("audit chain append must not fail (state keys are validated on load)");
        #[cfg(feature = "alpha")]
        if state.history.current(&started.generation)
            && !state.disarmed
            && record.decision.method != DecisionMethod::Disarmed
            && let [phone] = state.paired_peers.as_slice()
            && phone.capabilities == crate::alpha::PHONE
        {
            recipient = ctx.peers.find_by_hex(&phone.peer_node_id);
            state.history.push(&record);
        }
        record
    };
    if let Err(e) = ctx.persist_state() {
        warn!("persisting state after audit append failed: {e:#}");
    }
    #[cfg(feature = "alpha")]
    if let Some(conn) = recipient {
        // Send only on the connection selected before releasing the state
        // lock. A subsequent phone must not receive an earlier phone's record.
        let msg = IrohMessage::HostAudit { record: Box::new(record.clone()) };
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(4),
                crate::iroh_node::send_to_peer(&conn, &msg)).await;
        });
    }
    #[cfg(not(feature = "alpha"))]
    crate::iroh_node::publish_activity(ctx, IrohMessage::HostAudit { record: Box::new(record.clone()) });

    if let Some(worker) = &ctx.worker {
        let worker: Arc<WorkerClient> = worker.clone();
        let ctx = ctx.clone();
        let record = record.clone();
        tokio::spawn(async move {
            let envelope: Option<EncryptedEnvelope> = seal_json(
                &ctx.e2ee_key(),
                &ctx.host_pubkey_bytes(),
                &record,
            )
            .ok();
            if let Some(envelope) = envelope {
                // push=false: the decision phase already fired its own wake;
                // the DO must not wake devices a second time for the record.
                if let Err(e) = worker
                    .post_audit(&record, &envelope, false, AUDIT_UPLOAD_TIMEOUT)
                    .await
                {
                    debug!("audit upload failed (will be lost to the worker plane): {e:#}");
                }
            }
        });
    }

    record
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{PairedPeer, State};
    use crate::{Config, Ctx};
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{Signature, SigningKey};
    use sha2::{Digest, Sha256};
    #[cfg(not(feature = "alpha"))]
    use sudoloco_protocol::AgentIpcMessage;
    use sudoloco_protocol::{DecisionMethod, GENESIS_HASH, WindowContext, verify_chain};
    use std::path::PathBuf;

    static DIR_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let n = DIR_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "loco-decision-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_ctx(tag: &str, state: State, worker_url: Option<&str>) -> Arc<Ctx> {
        let dir = temp_dir(tag);
        let path = dir.join("state.json");
        state.save(&path).unwrap();
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: worker_url.map(|s| s.to_string()),
            webauthn_rp_id: "localhost".to_string(),
            hostname_override: None,
            disarmed: false,
        };
        let ctx = Ctx::new(&cfg, state).unwrap();
        // tests use a tiny approval window; rebuild with the shortened wait
        let mut short = Ctx::new_shallow_clone(&ctx);
        short.sudo_wait = Duration::from_millis(250);
        Arc::new(short)
    }

    fn fresh_state() -> State {
        State::new("semac").unwrap()
    }

    fn pam_request() -> PamSocketRequest {
        PamSocketRequest {
            user: "root".into(),
            ruser: "jon".into(),
            tty: "/dev/pts/3".into(),
            cwd: "/home/jon".into(),
            command: "sudo id".into(),
            pid: 4321,
            process_chain: vec!["antigravity".into(), "bash".into(), "sudo id".into()],
        }
    }

    // ---- precheck truth table ----

    #[test]
    fn precheck_disarmed_short_circuits_everything() {
        assert_eq!(
            precheck(true, 3, true, true, true, true),
            Some(ImmediateDecision::Disarmed)
        );
        assert_eq!(
            precheck(true, 0, true, false, false, false),
            Some(ImmediateDecision::Disarmed)
        );
    }

    #[test]
    fn precheck_no_passkey_when_no_paired_peers() {
        assert_eq!(
            precheck(false, 0, true, false, false, false),
            Some(ImmediateDecision::NoPasskey)
        );
        // even when a peer is somehow connected, pairing is the source of truth
        assert_eq!(
            precheck(false, 0, true, true, true, true),
            Some(ImmediateDecision::NoPasskey)
        );
    }

    #[test]
    fn precheck_offline_no_worker_fails_fast() {
        // no peer connected, no worker configured
        assert_eq!(
            precheck(false, 2, true, false, false, false),
            Some(ImmediateDecision::OfflineFailFast)
        );
    }

    #[test]
    fn precheck_offline_wake_failed_fails_fast() {
        // worker configured but the blind push wake failed
        assert_eq!(
            precheck(false, 2, true, false, true, false),
            Some(ImmediateDecision::OfflineFailFast)
        );
    }

    #[test]
    fn precheck_offline_wake_delivered_proceeds_to_live_wait() {
        // wake delivered: the PWA should now connect over iroh and approve
        assert_eq!(precheck(false, 2, true, false, true, true), None);
    }

    #[test]
    fn precheck_peer_connected_proceeds() {
        assert_eq!(precheck(false, 2, true, true, false, false), None);
        assert_eq!(precheck(false, 2, true, true, true, true), None);
    }

    #[test]
    fn precheck_fail_fast_disabled_waits_even_offline() {
        // user disabled fail-fast: an offline request still waits the window
        assert_eq!(precheck(false, 2, false, false, false, false), None);
        assert_eq!(precheck(false, 2, false, false, true, false), None);
        // ...but disarmed/no-passkey remain immediate
        assert_eq!(
            precheck(false, 0, false, false, false, false),
            Some(ImmediateDecision::NoPasskey)
        );
    }

    // ---- audit chain chaining across sequential decisions ----

    #[test]
    fn audit_chain_chains_across_sequential_decisions() {
        let mut state = fresh_state();
        let pubkey = state.host_pubkey_bytes().unwrap();
        let signing = state.host_signing_key().unwrap();
        let _ = signing; // used implicitly via append_audit

        let mut records: Vec<AuditRecord> = Vec::new();
        for seq in 1..=3u64 {
            let request = SudoRequestPayload {
                id: format!("req-{seq}"),
                host_id: state.host_id.clone(),
                hostname: state.hostname.clone(),
                user: "root".into(),
                ruser: "jon".into(),
                command: format!("sudo cmd-{seq}"),
                cwd: "/home/jon".into(),
                process_chain: vec!["bash".into()],
                active_window: Some(WindowContext {
                    class_name: "ghostty".into(),
                    title: "test".into(),
                    workspace: None,
                    at: None,
                    size: None,
                }),
                screenshot_id: None,
                created_at: 1_700_000_000 + seq,
                expires_at: 1_700_000_060 + seq,
                webauthn_challenge_b64: format!("challenge-{seq}"),
            };
            let decision = SudoDecision {
                request_id: format!("req-{seq}"),
                approved: seq == 2,
                reason: if seq == 2 { "approved".into() } else { "denied".into() },
                method: if seq == 2 {
                    DecisionMethod::FaceIdIroh
                } else {
                    DecisionMethod::DeniedByUser
                },
                decided_at: 1_700_000_005 + seq,
            };
            let record = state
                .append_audit(request, decision, None, Some(seq * 10))
                .unwrap();
            assert_eq!(record.seq, seq);
            // prev_hash links to the previous record's hash (genesis for #1)
            match records.last() {
                Some(prev) => assert_eq!(record.prev_hash, prev.hash),
                None => assert_eq!(record.prev_hash, GENESIS_HASH),
            }
            records.push(record);
            // the state cursor advanced in lock-step
            assert_eq!(state.audit_seq, seq);
            assert_eq!(state.last_audit_hash, records.last().unwrap().hash);
        }

        // The full chain verifies with the host public key.
        let vk = ed25519_dalek::VerifyingKey::from_bytes(&pubkey).unwrap();
        verify_chain(&records, &vk).unwrap();

        // Tampering with any record breaks the chain.
        let mut tampered = records.clone();
        tampered[1].request.command = "sudo rm -rf /".into();
        assert!(verify_chain(&tampered, &vk).is_err());

        // Removing a middle record breaks contiguity.
        let mut spliced = records.clone();
        spliced.remove(1);
        assert!(verify_chain(&spliced, &vk).is_err());
    }

    // ---- end-to-end decisions (no iroh network required) ----

    #[tokio::test]
    async fn decide_disarmed_replies_disarmed_immediately() {
        let mut state = fresh_state();
        state.disarmed = true;
        let ctx = test_ctx("disarmed", state, None);

        let started = Instant::now();
        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        assert!(!resp.approved);
        assert_eq!(resp.reason, "disarmed");
        assert_eq!(record.decision.method, DecisionMethod::Disarmed);
        assert!(started.elapsed() < Duration::from_secs(3));

        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
        assert_eq!(ctx.state.lock().unwrap().last_audit_hash, record.hash);
    }

    #[tokio::test]
    async fn decide_without_passkey_replies_no_passkey_immediately() {
        let ctx = test_ctx("nopasskey", fresh_state(), None);

        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        assert!(!resp.approved);
        assert_eq!(resp.reason, "no_passkey");
        assert_eq!(record.decision.method, DecisionMethod::NoPasskey);
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
    }

    #[tokio::test]
    async fn decide_offline_without_worker_fails_fast_without_waiting() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: Some("cred-1".into()),
            webauthn_pubkey_b64: Some("x".into()), // not exercised here
            capabilities: Default::default(),
        });
        let ctx = test_ctx("offline", state, None);

        let started = Instant::now();
        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        // The 250ms approval window must NOT have been consumed.
        assert!(started.elapsed() < Duration::from_millis(240));
        assert!(!resp.approved);
        assert_eq!(resp.reason, "offline_fail_fast");
        assert_eq!(record.decision.method, DecisionMethod::OfflineFailFast);
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
    }

    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn decide_offline_with_failing_wake_fails_fast() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        // A worker URL pointing at a closed local port: wake fails instantly.
        let ctx = test_ctx("wakerefused", state, Some("http://127.0.0.1:1"));

        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        assert!(!resp.approved);
        assert_eq!(resp.reason, "offline_fail_fast");
        assert_eq!(record.decision.method, DecisionMethod::OfflineFailFast);
    }

    #[tokio::test]
    async fn decide_offline_with_fail_fast_disabled_waits_and_times_out() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        state.rules.fail_fast_offline = false;
        let ctx = test_ctx("slowwait", state, None);

        let started = Instant::now();
        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        // The full (shortened) window elapsed.
        assert!(started.elapsed() >= Duration::from_millis(250));
        assert!(!resp.approved);
        assert_eq!(resp.reason, "timeout");
        assert_eq!(record.decision.method, DecisionMethod::Timeout);
        // pending map is cleaned up after the decision
        assert!(ctx.pending.lock().unwrap().is_empty());
    }

    // ---- live approval via apply_peer_verdict ----

    struct Passkey {
        key: SigningKey,
        cred_id: String,
        pubkey_b64_raw: String,
    }

    fn make_passkey() -> Passkey {
        use rand::Rng;
        let mut seed = [0u8; 32];
        rand::thread_rng().fill(&mut seed);
        let key = SigningKey::from_slice(&seed).unwrap();
        let sec1 = key.verifying_key().to_sec1_bytes();
        let mut raw = [0u8; 64];
        raw[..32].copy_from_slice(&sec1[1..33]);
        raw[32..].copy_from_slice(&sec1[33..65]);
        Passkey {
            key,
            cred_id: "test-cred-id".into(),
            pubkey_b64_raw: B64.encode(raw),
        }
    }

    fn rp_id() -> String {
        "localhost".to_string()
    }

    fn sign_assertion(
        passkey: &Passkey,
        challenge: &[u8],
        rp: &str,
    ) -> (String, String, String) {
        let auth_data: Vec<u8> = Sha256::digest(rp.as_bytes())
            .iter()
            .copied()
            .chain([crate::webauthn::FLAG_UP | crate::webauthn::FLAG_UV])
            .chain(7u32.to_be_bytes())
            .collect();
        let challenge_b64url = {
            let s = B64.encode(challenge);
            s.trim_end_matches('=').replace('+', "-").replace('/', "_")
        };
        let client_data = serde_json::json!({
            "type": "webauthn.get",
            "challenge": challenge_b64url,
            "origin": "https://localhost",
        })
        .to_string();
        let message: Vec<u8> = auth_data
            .iter()
            .chain(Sha256::digest(client_data.as_bytes()).iter())
            .copied()
            .collect();
        let sig: Signature = passkey.key.sign(&message);
        (
            B64.encode(&auth_data),
            B64.encode(client_data.as_bytes()),
            B64.encode(sig.to_der().as_bytes()),
        )
    }

    fn paired_ctx_with_passkey(passkey: &Passkey, fail_fast: bool) -> Arc<Ctx> {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "ab".repeat(32),
            device_name: "test-phone".into(),
            webauthn_cred_id: Some(passkey.cred_id.clone()),
            webauthn_pubkey_b64: Some(passkey.pubkey_b64_raw.clone()),
            capabilities: Default::default(),
        });
        state.rules.fail_fast_offline = fail_fast;
        test_ctx("live", state, None)
    }

    #[tokio::test]
    async fn decide_approves_via_verified_passkey_over_peer_plane() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        // Wait for the engine to publish the pending request, then approve it
        // through the same code path the iroh stream handler uses.
        let challenge = loop {
            let found = {
                let pending = ctx.pending.lock().unwrap();
                pending.values().next().map(|entry| entry.challenge)
            };
            if let Some(challenge) = found {
                break challenge;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };

        let (auth, client, sig) = sign_assertion(&passkey, &challenge, &rp_id());
        let msg = IrohMessage::ApproveWebAuthn {
            message: Some("  Run tests next ".into()),
            request_id: ctx
                .pending
                .lock()
                .unwrap()
                .values()
                .next()
                .unwrap()
                .request
                .id
                .clone(),
            credential_id: passkey.cred_id.clone(),
            authenticator_data_b64: auth,
            client_data_json_b64: client,
            signature_b64: sig,
        };
        let (accepted, message) = apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).unwrap();
        assert!(accepted);
        assert_eq!(message, "approved");

        let (resp, record) = decide.await.unwrap();
        assert!(resp.approved);
        assert_eq!(resp.feedback, Some(sudoloco_protocol::AgentFeedback::Approve("Run tests next".into())));
        assert_eq!(record.decision.method, DecisionMethod::FaceIdIroh);
        assert!(ctx.pending.lock().unwrap().is_empty());
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
        assert_eq!(ctx.state.lock().unwrap().last_audit_hash, record.hash);
    }

    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn local_winner_consumes_the_same_slot_as_phone() {
        let ctx = paired_ctx_with_passkey(&make_passkey(), false);
        let engine = ctx.clone();
        let task = tokio::spawn(async move { decide_sudo(&engine, &pam_request()).await });
        let slot = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let slot = ctx.pending.lock().unwrap().values().next().map(|e| e.tx.clone());
                if let Some(slot) = slot { break slot; }
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
        assert!(slot.lock().unwrap().take().unwrap().send(PeerVerdict::LocalFingerprint).is_ok());
        assert!(slot.lock().unwrap().take().is_none());
        let (reply, record) = task.await.unwrap();
        assert!(reply.approved);
        assert_eq!(record.decision.method, DecisionMethod::LocalFingerprint);
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
        assert!(ctx.pending.lock().unwrap().is_empty());
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_only_replays_decisions_from_the_current_pairing() {
        let mut state = fresh_state();
        let phone = PairedPeer {
            peer_node_id: "ab".repeat(32), device_name: "phone".into(),
            webauthn_cred_id: None, webauthn_pubkey_b64: None,
            capabilities: crate::alpha::PHONE,
        };
        state.upsert_peer(phone.clone());
        let ctx = test_ctx("history", state, None);
        let (_, record) = decide_sudo(&ctx, &pam_request()).await;
        assert_eq!(record.decision.method, DecisionMethod::OfflineFailFast);
        {
            let mut state = ctx.state.lock().unwrap();
            assert_eq!(state.history.page(None), vec![record]);
            state.rules.fail_fast_offline = false;
        }
        let engine = ctx.clone();
        let task = tokio::spawn(async move { decide_sudo(&engine, &pam_request()).await });
        tokio::time::timeout(Duration::from_secs(2), async {
            while ctx.pending.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
        {
            let mut state = ctx.state.lock().unwrap();
            assert!(state.remove_peer(&phone.peer_node_id));
            ctx.pending.lock().unwrap().clear();
            state.upsert_peer(phone);
        }
        let (reply, _) = task.await.unwrap();
        assert!(!reply.approved);
        assert!(ctx.state.lock().unwrap().history.page(None).is_empty());
        let mut disk = State::load(&ctx.state_path).unwrap();
        disk.disarmed = true;
        disk.save(&ctx.state_path).unwrap();
        let (_, paused) = decide_sudo(&ctx, &pam_request()).await;
        assert_eq!(paused.decision.method, DecisionMethod::Disarmed);
        assert!(ctx.state.lock().unwrap().history.page(None).is_empty());
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_rearming_between_refreshes_never_revives_a_pending_prompt() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);
        let cfg = Config {
            pam_socket: ctx.state_path.with_file_name("pam.sock"),
            agent_socket: ctx.state_path.with_file_name("agent.sock"),
            data_dir: ctx.state_path.parent().unwrap().to_owned(),
            hostname_override: None, disarmed: false, worker_url: None,
            webauthn_rp_id: ctx.rp_id.clone(),
        };
        let engine = ctx.clone();
        let task = tokio::spawn(async move { decide_sudo(&engine, &pam_request()).await });
        let (id, challenge) = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let current = ctx.pending.lock().unwrap().values().next()
                    .map(|p| (p.request.id.clone(), p.challenge));
                if let Some(entry) = current { break entry; }
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
        let (auth, client, sig) = sign_assertion(&passkey, &challenge, &rp_id());
        let msg = IrohMessage::ApproveWebAuthn {
            message: None, request_id: id.clone(), credential_id: passkey.cred_id,
            authenticator_data_b64: auth, client_data_json_b64: client, signature_b64: sig,
        };
        let peer = "ab".repeat(32);
        crate::toggle_state(&cfg, Some(false), None, None).unwrap();
        crate::toggle_state(&cfg, Some(true), None, None).unwrap();
        // Even before the periodic refresh runs, the disk guard must hold.
        assert!(apply_peer_verdict(&ctx, &peer, &msg).is_err());
        assert!(apply_peer_verdict(&ctx, &peer, &IrohMessage::ReplyRequest {
            request_id: id, message: "late".into(),
        }).is_err());
        ctx.refresh_controls().unwrap();
        assert!(ctx.pending.lock().unwrap().is_empty());
        assert!(!ctx.disarmed());
        assert!(apply_peer_verdict(&ctx, &peer, &msg).is_err());
        let (reply, record) = task.await.unwrap();
        assert!(!reply.approved && !record.decision.approved);
        assert_eq!(State::load(&ctx.state_path).unwrap().pause_count, 1);
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_verified_assertions_still_require_an_active_request_and_phone() {
        for case in ["disarm", "revoked", "expired", "lost_state", "changed_key"] {
            let passkey = make_passkey();
            let ctx = paired_ctx_with_passkey(&passkey, false);
            let engine = ctx.clone();
            let task = tokio::spawn(async move { decide_sudo(&engine, &pam_request()).await });
            let (id, challenge) = tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    let entry = ctx.pending.lock().unwrap().values().next()
                        .map(|p| (p.request.id.clone(), p.challenge));
                    if let Some(entry) = entry { break entry; }
                    tokio::task::yield_now().await;
                }
            }).await.unwrap();
            let (auth, client, sig) = sign_assertion(&passkey, &challenge, &rp_id());
            let msg = IrohMessage::ApproveWebAuthn {
                message: None,
                request_id: id.clone(),
                credential_id: passkey.cred_id,
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            };
            let mut disk = State::load(&ctx.state_path).unwrap();
            match case {
                "disarm" => disk.disarmed = true,
                "revoked" => disk.paired_peers.clear(),
                "expired" => ctx.pending.lock().unwrap().get_mut(&id).unwrap().deadline = Instant::now(),
                "lost_state" => std::fs::remove_file(&ctx.state_path).unwrap(),
                _ => disk.paired_peers[0].webauthn_pubkey_b64 = None,
            }
            if case != "lost_state" { disk.save(&ctx.state_path).unwrap(); }
            assert!(apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).is_err(), "{case}");
            ctx.pending.lock().unwrap().clear();
            let (reply, record) = task.await.unwrap();
            assert!(!reply.approved && !record.decision.approved, "{case}");
            if case == "lost_state" { assert!(!ctx.state_path.exists()); }
        }
    }

    #[tokio::test]
    async fn decide_denies_when_peer_sends_deny() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        let request_id = loop {
            let found = {
                let pending = ctx.pending.lock().unwrap();
                pending.values().next().map(|entry| entry.request.id.clone())
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };

        let msg = IrohMessage::DenyRequest {
            request_id,
            reason: None,
        };
        let (accepted, message) = apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).unwrap();
        assert!(accepted);
        assert_eq!(message, "request denied");

        let (resp, record) = decide.await.unwrap();
        assert!(!resp.approved);
        assert_eq!(resp.reason, "denied_by_user");
        assert_eq!(record.decision.method, DecisionMethod::DeniedByUser);
    }

    #[tokio::test]
    async fn reply_requires_text_and_never_approves() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        let request_id = loop {
            let found = {
                let pending = ctx.pending.lock().unwrap();
                pending.values().next().map(|entry| entry.request.id.clone())
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };

        let send = |message: &str| apply_peer_verdict(&ctx, &"ab".repeat(32), &IrohMessage::ReplyRequest {
            request_id: request_id.clone(), message: message.into(),
        });
        assert!(send(" \n\x1b[31m ").is_err());
        assert!(send("Show the diff first").unwrap().0);
        assert!(send("duplicate").is_err());
        let (response, record) = decide.await.unwrap();
        assert!(!response.approved);
        assert_eq!(record.decision.method, DecisionMethod::Replied);
        assert_eq!(response.feedback, Some(sudoloco_protocol::AgentFeedback::Reply("Show the diff first".into())));
    }

    #[tokio::test]
    async fn decide_sanitizes_and_propagates_optional_deny_reason() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        let request_id = loop {
            let found = {
                let pending = ctx.pending.lock().unwrap();
                pending.values().next().map(|entry| entry.request.id.clone())
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };

        let msg = IrohMessage::DenyRequest {
            request_id,
            reason: Some("  use \x1b[31msandbox\x1b[0m instead\x07 ".into()),
        };
        let (accepted, message) = apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).unwrap();
        assert!(accepted);
        assert_eq!(message, "request denied: use sandbox instead");

        let (resp, record) = decide.await.unwrap();
        assert!(!resp.approved);
        assert_eq!(resp.reason, "use sandbox instead");
        assert_eq!(resp.feedback, Some(sudoloco_protocol::AgentFeedback::Decline("use sandbox instead".into())));
        assert_eq!(record.decision.reason, "use sandbox instead");
        assert_eq!(record.decision.method, DecisionMethod::DeniedByUser);
    }

    #[tokio::test]
    async fn peer_without_can_sudo_cannot_approve_or_deny() {
        let passkey = make_passkey();
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "ab".repeat(32),
            device_name: "stream-only-tablet".into(),
            webauthn_cred_id: Some(passkey.cred_id.clone()),
            webauthn_pubkey_b64: Some(passkey.pubkey_b64_raw.clone()),
            capabilities: sudoloco_protocol::PeerCapabilities {
                can_sudo: false,
                can_stream: true,
                can_terminal: false,
                can_vault: false,
                can_vault_write: false,
            },
        });
        let ctx = test_ctx("nosudocap", state, None);
        let msg = IrohMessage::DenyRequest {
            request_id: "req-1".into(),
            reason: Some("nope".into()),
        };
        let err = apply_peer_verdict(&ctx, &"ab".repeat(32), &msg)
            .unwrap_err()
            .to_string();
        assert!(err.contains("can_sudo"), "{err}");
    }

    #[tokio::test]
    async fn decide_rejects_replayed_challenge_from_other_request() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, false);

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        // Wait for the engine's challenge, then sign a DIFFERENT challenge
        // (an approval replayed from an unrelated prompt).
        let _ = loop {
            let found = {
                let pending = ctx.pending.lock().unwrap();
                pending.values().next().map(|entry| entry.request.id.clone())
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        let wrong_challenge = [0x55u8; 32];
        let (auth, client, sig) = sign_assertion(&passkey, &wrong_challenge, &rp_id());
        let request_id = ctx
            .pending
            .lock()
            .unwrap()
            .values()
            .next()
            .unwrap()
            .request
            .id
            .clone();
        let msg = IrohMessage::ApproveWebAuthn {
            message: None,
            request_id,
            credential_id: passkey.cred_id.clone(),
            authenticator_data_b64: auth,
            client_data_json_b64: client,
            signature_b64: sig,
        };
        // A failed verification surfaces as a rejected verdict — the iroh
        // stream handler maps Err exactly like this before replying.
        let (accepted, message) =
            apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).unwrap_or_else(|e| (false, e.to_string()));
        assert!(!accepted);
        assert!(message.contains("webauthn"), "{message}");

        // The request is still pending after the failed attempt; nothing was
        // removed, and the engine eventually times out.
        assert_eq!(ctx.pending.lock().unwrap().len(), 1);
        let (resp, record) = decide.await.unwrap();
        assert!(!resp.approved);
        assert_eq!(resp.reason, "timeout");
        assert_eq!(record.decision.method, DecisionMethod::Timeout);
    }

    #[tokio::test]
    async fn apply_verdict_rejects_unpaired_and_unknown() {
        let passkey = make_passkey();
        let ctx = paired_ctx_with_passkey(&passkey, true);

        // a peer that is not paired cannot approve anything
        let msg = IrohMessage::DenyRequest {
            request_id: "whatever".into(),
            reason: None,
        };
        let err = apply_peer_verdict(&ctx, &"cd".repeat(32), &msg).unwrap_err().to_string();
        assert!(err.contains("not paired"), "{err}");

        // a paired peer referencing an unknown request
        let err = apply_peer_verdict(&ctx, &"ab".repeat(32), &msg).unwrap_err().to_string();
        assert!(err.contains("unknown or expired"), "{err}");

        // non-verdict messages are rejected
        let err = apply_peer_verdict(&ctx, &"ab".repeat(32), &IrohMessage::Ping { ts: 1 })
            .unwrap_err()
            .to_string();
        assert!(err.contains("verdict"), "{err}");
    }

    #[tokio::test]
    async fn sequential_decisions_chain_the_audit_state() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        let ctx = test_ctx("seqfail", state, None);

        let (_, r1) = decide_sudo(&ctx, &pam_request()).await;
        let (_, r2) = decide_sudo(&ctx, &pam_request()).await;

        assert_eq!(r1.seq, 1);
        assert_eq!(r2.seq, 2);
        assert_eq!(r2.prev_hash, r1.hash);
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 2);
        assert_eq!(ctx.state.lock().unwrap().last_audit_hash, r2.hash);

        // The two records form a valid chain on their own.
        let vk = ed25519_dalek::VerifyingKey::from_bytes(
            &ctx.host_signing_key().unwrap().verifying_key().to_bytes(),
        )
        .unwrap();
        verify_chain(&[r1, r2], &vk).unwrap();
    }

    // ---- Phase 4: PsychoScript sudo policy enforcement ----

    fn policy_payload() -> SudoRequestPayload {
        SudoRequestPayload {
            id: "req-p".into(),
            host_id: "h".into(),
            hostname: "semac".into(),
            user: "root".into(),
            ruser: "jon".into(),
            command: "sudo pacman -Syu".into(),
            cwd: "/home/jon".into(),
            process_chain: vec!["antigravity".into(), "bash".into()],
            active_window: None,
            screenshot_id: None,
            created_at: 1,
            expires_at: 2,
            webauthn_challenge_b64: "Y2g".into(),
        }
    }

    #[tokio::test]
    async fn policy_gate_maps_actions_and_fails_closed() {
        let rules_with = |script: &str| NotificationRules {
            policy_script: Some(script.to_string()),
            ..Default::default()
        };
        let payload = policy_payload();

        assert_eq!(
            policy_gate(&rules_with("return 'deny';"), &payload).await,
            PolicyGate::Deny
        );
        assert_eq!(
            policy_gate(
                &rules_with("return 'require_faceid_and_screenshot';"),
                &payload
            )
            .await,
            PolicyGate::RequireFaceIdAndScreenshot
        );
        assert_eq!(
            policy_gate(&rules_with("return 'require_faceid';"), &payload).await,
            PolicyGate::RequireFaceId
        );
        // Auto-allow bypass attempts, invalid decisions and broken scripts all
        // fail CLOSED to Face ID — never to an approval.
        assert_eq!(
            policy_gate(&rules_with("return 'allow';"), &payload).await,
            PolicyGate::RequireFaceId
        );
        assert_eq!(
            policy_gate(&rules_with("return 'explode';"), &payload).await,
            PolicyGate::RequireFaceId
        );
        assert_eq!(
            policy_gate(&rules_with("while (true) {}"), &payload).await,
            PolicyGate::RequireFaceId
        );
        assert_eq!(
            policy_gate(&rules_with("this is not javascript"), &payload).await,
            PolicyGate::RequireFaceId
        );
        // No script configured: the default gate.
        assert_eq!(
            policy_gate(&NotificationRules::default(), &payload).await,
            PolicyGate::RequireFaceId
        );
    }

    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn policy_deny_immediately_denies_and_audits() {
        let mut state = fresh_state();
        state.rules.policy_script =
            Some(r#"function evaluateSudo(ctx) { return "deny"; }"#.into());
        let ctx = test_ctx("policydeny", state, None);

        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        assert!(!resp.approved);
        assert_eq!(resp.reason, POLICY_DENIED_REASON);
        assert_eq!(record.decision.reason, POLICY_DENIED_REASON);
        // The wire vocabulary stays closed: a policy denial is audited with
        // the Disarmed method (label "disarmed").
        assert_eq!(record.decision.method, DecisionMethod::Disarmed);
        assert_eq!(crate::worker::decision_label(record.decision.method), "disarmed");
        // ...and it IS audited: the chain advanced by exactly one record.
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
        assert_eq!(ctx.state.lock().unwrap().last_audit_hash, record.hash);
    }

    #[tokio::test]
    async fn policy_auto_allow_is_refused_face_id_enforced_anyway() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        state.rules.policy_script =
            Some(r#"function evaluateSudo(ctx) { return "allow"; }"#.into());
        let ctx = test_ctx("policyevil", state, None);

        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        // NOT policy-denied and NOT approved: the bypass attempt was refused
        // and the request proceeded through the normal Face ID gate, failing
        // fast offline (no passkey-bearing device connected).
        assert_ne!(resp.reason, POLICY_DENIED_REASON);
        assert!(!resp.approved);
        assert_eq!(resp.reason, "offline_fail_fast");
        assert_eq!(record.decision.method, DecisionMethod::OfflineFailFast);
    }

    #[tokio::test]
    async fn policy_script_errors_fail_open_to_the_normal_gate() {
        // A syntactically broken script must not brick sudo: the request
        // falls through to the standard precheck (here: no paired passkey).
        let mut state = fresh_state();
        state.rules.policy_script = Some("this is not javascript".into());
        let ctx = test_ctx("policyerr", state, None);

        let (resp, record) = decide_sudo(&ctx, &pam_request()).await;
        assert!(!resp.approved);
        assert_eq!(resp.reason, "no_passkey");
        assert_eq!(record.decision.method, DecisionMethod::NoPasskey);
    }

    // ---- Phase 4: RequireFaceIdAndScreenshot forces an active-window shot ----

    #[cfg(not(feature = "alpha"))]
    async fn wait_for_socket(sock: &std::path::Path) {
        for _ in 0..500 {
            if sock.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("agent socket never appeared at {}", sock.display());
    }

    #[cfg(not(feature = "alpha"))]
    async fn read_agent_line(
        reader: &mut tokio::net::unix::OwnedReadHalf,
    ) -> Option<AgentIpcMessage> {
        match tokio::time::timeout(
            Duration::from_millis(400),
            crate::agent::read_frame(reader),
        )
        .await
        {
            Ok(Ok(Some(msg))) => Some(msg),
            _ => None,
        }
    }

    #[cfg(not(feature = "alpha"))]
    fn reply_context(
        request_id: String,
        window_class: &str,
        screenshot: Option<Vec<u8>>,
    ) -> AgentIpcMessage {
        use base64::engine::general_purpose::STANDARD as B64ENC;
        use base64::Engine as _;
        AgentIpcMessage::ContextResponse {
            request_id,
            active_window: Some(WindowContext {
                class_name: window_class.into(),
                title: format!("{window_class} window"),
                workspace: None,
                at: None,
                size: None,
            }),
            screenshot_bytes_b64: screenshot.map(|b| B64ENC.encode(b)),
            blocked_by_policy: false,
        }
    }

    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn policy_screenshot_demand_forces_active_window_capture() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        // Normal screenshot mode is OFF; the policy script demands one anyway.
        state.rules.screenshot_mode = ScreenshotMode::Off;
        state.rules.policy_script = Some(
            r#"function evaluateSudo(ctx) { return "require_faceid_and_screenshot"; }"#.into(),
        );
        let ctx = test_ctx("policyshot", state, None);
        let sock = ctx.state_path.parent().unwrap().join("agent.sock");
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;

        let agent = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let (mut reader, mut write_half) = agent.into_split();
        // consume the initial RulesUpdated broadcast
        assert!(matches!(
            read_agent_line(&mut reader).await,
            Some(AgentIpcMessage::RulesUpdated(_))
        ));

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        // First request: advisory context with screenshot_mode OFF.
        match read_agent_line(&mut reader).await.expect("context request #1") {
            AgentIpcMessage::ContextRequest { request_id, screenshot_mode, .. } => {
                assert_eq!(screenshot_mode, ScreenshotMode::Off);
                let reply = reply_context(request_id, "ghostty", None);
                crate::agent::write_frame(&mut write_half, &reply)
                    .await
                    .unwrap();
            }
            other => panic!("expected ContextRequest, got {other:?}"),
        }

        // Second request: the policy forced an ACTIVE-WINDOW capture.
        let shot_bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4];
        match read_agent_line(&mut reader).await.expect("forced context request #2") {
            AgentIpcMessage::ContextRequest { request_id, screenshot_mode, .. } => {
                assert_eq!(
                    screenshot_mode,
                    ScreenshotMode::ActiveWindow,
                    "policy must force an active-window capture"
                );
                assert!(request_id.ends_with(":shot"));
                let reply = reply_context(request_id, "ghostty", Some(shot_bytes.clone()));
                crate::agent::write_frame(&mut write_half, &reply)
                    .await
                    .unwrap();
            }
            other => panic!("expected forced ContextRequest, got {other:?}"),
        }

        let (resp, record) = decide.await.unwrap();
        // Offline fail-fast afterwards — but the forced screenshot was
        // captured, cached, and embedded in the request.
        assert_eq!(resp.reason, "offline_fail_fast");
        let screenshot_id = record.request.screenshot_id.expect("screenshot embedded");
        let shot = ctx.screens.get(&screenshot_id).expect("screenshot cached");
        assert_eq!(shot.bytes, shot_bytes);
        assert_eq!(shot.mime, "image/jpeg");
        server.abort();
    }

    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn policy_screenshot_demand_respects_the_blocklist() {
        let mut state = fresh_state();
        state.upsert_peer(PairedPeer {
            peer_node_id: "01".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: Default::default(),
        });
        state.rules.screenshot_mode = ScreenshotMode::Off;
        // The active window's app is blocklisted: privacy wins, the policy's
        // demand must NOT produce a capture.
        state.rules.screenshot_blocklist = vec!["deadbolt".into()];
        state.rules.policy_script = Some(
            r#"function evaluateSudo(ctx) { return "require_faceid_and_screenshot"; }"#.into(),
        );
        let ctx = test_ctx("policyblock", state, None);
        let sock = ctx.state_path.parent().unwrap().join("agent.sock");
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;

        let agent = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let (mut reader, mut write_half) = agent.into_split();
        assert!(matches!(
            read_agent_line(&mut reader).await,
            Some(AgentIpcMessage::RulesUpdated(_))
        ));

        let decide = {
            let ctx = ctx.clone();
            tokio::spawn(async move { decide_sudo(&ctx, &pam_request()).await })
        };

        match read_agent_line(&mut reader).await.expect("context request") {
            AgentIpcMessage::ContextRequest { request_id, .. } => {
                let reply = reply_context(request_id, "deadbolt", None);
                crate::agent::write_frame(&mut write_half, &reply)
                    .await
                    .unwrap();
            }
            other => panic!("expected ContextRequest, got {other:?}"),
        }

        let (resp, record) = decide.await.unwrap();
        assert_eq!(resp.reason, "offline_fail_fast");
        // No forced capture happened: no second request, no screenshot id.
        assert!(
            read_agent_line(&mut reader).await.is_none(),
            "blocklisted window must not be captured"
        );
        assert_eq!(record.request.screenshot_id, None);
        server.abort();
    }

    // ---- Phase 2: live cache only; screenshots never touch the Worker ----

    #[tokio::test]
    async fn publish_screenshot_keeps_capture_in_the_live_cache() {
        // A real local TCP "worker" counts connections so the test can prove
        // publishing a screenshot never contacts the control plane.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let connections = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = connections.clone();
        tokio::spawn(async move {
            loop {
                if listener.accept().await.is_ok() {
                    counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
        });

        let worker = format!("http://{addr}");
        let ctx = test_ctx(
            "livecache",
            fresh_state(),
            (!cfg!(feature = "alpha")).then_some(worker.as_str()),
        );

        let id = publish_screenshot(&ctx, Some(&[0xFF, 0xD8, 0xFF, 1, 2, 3]), "req-1")
            .expect("screenshot must publish to the live cache");

        // The live cache holds the bytes for iroh ContextFetch.
        let shot = ctx.screens.get(&id).unwrap();
        assert_eq!(shot.mime, "image/jpeg");
        assert_eq!(shot.bytes, vec![0xFF, 0xD8, 0xFF, 1, 2, 3]);
        assert!(ctx.screens.get_by_request("req-1").is_some());

        // Give a would-be upload every chance to appear — it must not.
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert_eq!(
            connections.load(std::sync::atomic::Ordering::Relaxed),
            0,
            "screenshots must never be uploaded to the Worker"
        );
    }

    #[test]
    fn publish_screenshot_handles_empty_and_missing_bytes() {
        let ctx = test_ctx("pubplain", fresh_state(), None);
        assert!(publish_screenshot(&ctx, None, "r").is_none());
        assert!(publish_screenshot(&ctx, Some(&[]), "r").is_none());
        let id = publish_screenshot(&ctx, Some(&[1, 2, 3]), "r").unwrap();
        assert!(ctx.screens.get(&id).is_some());
    }
}

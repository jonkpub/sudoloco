//! `agent.sock` (mode 0660): the advisory bridge to the unprivileged
//! desktop agent.
//!
//! The agent connects TO the daemon. Three flows cross this socket and none
//! of them can ever approve a sudo request:
//!
//! - outbound: `ContextRequest` (window + screenshot for the current sudo
//!   prompt, 1.5s budget), `RulesUpdated`, `VaultBridgeRequest`.
//! - inbound: `NotificationEvent` (forwarded, E2EE-sealed, rule-filtered to
//!   the Worker), `ContextResponse`, `VaultBridgeResponse`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use chrono::Timelike;
use sudo_touch_protocol::{
    AgentIpcMessage, AppRule, DesktopNotification, NotificationPriority, NotificationRules,
    QuietHours, WindowContext, seal_json,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::oneshot;
use tracing::{debug, info, warn};

use crate::Ctx;

/// Hard frame ceiling matching `sudo-touch-agent::ipc::MAX_FRAME_BYTES` (8 MiB),
/// preventing an unprivileged agent from exhausting daemon memory.
pub const MAX_FRAME_BYTES: u32 = 8 * 1024 * 1024;

/// Encode one `AgentIpcMessage` as a 4-byte little-endian length prefix
/// followed by JSON bytes (shared contract with `crates/agent/src/ipc.rs`).
pub fn encode_frame(msg: &AgentIpcMessage) -> anyhow::Result<Vec<u8>> {
    let json = serde_json::to_vec(msg)?;
    if json.len() > MAX_FRAME_BYTES as usize {
        anyhow::bail!(
            "agent IPC frame of {} bytes exceeds {} byte ceiling",
            json.len(),
            MAX_FRAME_BYTES
        );
    }
    let mut frame = Vec::with_capacity(4 + json.len());
    frame.extend_from_slice(&(json.len() as u32).to_le_bytes());
    frame.extend_from_slice(&json);
    Ok(frame)
}

/// Write one length-prefixed `AgentIpcMessage`.
pub async fn write_frame<W: AsyncWriteExt + Unpin>(
    writer: &mut W,
    msg: &AgentIpcMessage,
) -> anyhow::Result<()> {
    let frame = encode_frame(msg)?;
    writer.write_all(&frame).await?;
    writer.flush().await?;
    Ok(())
}

/// Read one length-prefixed `AgentIpcMessage`; returns `Ok(None)` on clean EOF.
pub async fn read_frame<R: AsyncReadExt + Unpin>(
    reader: &mut R,
) -> anyhow::Result<Option<AgentIpcMessage>> {
    let mut header = [0u8; 4];
    match reader.read_exact(&mut header).await {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let len = u32::from_le_bytes(header);
    if len == 0 || len > MAX_FRAME_BYTES {
        anyhow::bail!("refusing agent IPC frame of {len} bytes");
    }
    let mut body = vec![0u8; len as usize];
    reader.read_exact(&mut body).await?;
    Ok(Some(serde_json::from_slice(&body)?))
}

/// Decoded `ContextResponse` payload delivered to a waiting sudo decision.
#[derive(Debug, Clone)]
pub struct ContextResponseData {
    pub active_window: Option<WindowContext>,
    pub screenshot_bytes_b64: Option<String>,
    pub blocked_by_policy: bool,
}

#[derive(Default)]
struct BusInner {
    next_id: u64,
    /// One sender per connected agent (each feeds a per-connection writer).
    writers: HashMap<u64, tokio::sync::mpsc::UnboundedSender<Vec<u8>>>,
    shell_agents: HashMap<String, u64>,
    context_slots: HashMap<String, oneshot::Sender<ContextResponseData>>,
    vault_slots: HashMap<String, oneshot::Sender<(bool, String)>>,
}

/// Multi-connection message bus for the agent socket.
#[derive(Default)]
pub struct AgentBus {
    inner: Mutex<BusInner>,
}

impl AgentBus {
    pub fn new() -> AgentBus {
        AgentBus::default()
    }

    /// Register a new agent connection; the returned receiver feeds the
    /// connection's writer task.
    pub fn register(&self) -> (u64, tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>) {
        let mut inner = self.inner.lock().unwrap();
        inner.next_id += 1;
        let id = inner.next_id;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        inner.writers.insert(id, tx);
        (id, rx)
    }

    fn unregister(&self, id: u64) -> Vec<String> {
        let mut inner = self.inner.lock().unwrap();
        inner.writers.remove(&id);
        let mut disconnected = Vec::new();
        inner.shell_agents.retain(|session, owner| {
            if *owner == id { disconnected.push(session.clone()); }
            *owner != id
        });
        disconnected
    }

    /// Never broadcast commands or keyboard input to other login sessions.
    /// Until an explicit desktop selector exists, refuse an ambiguous open.
    pub fn route_shell(&self, msg: &AgentIpcMessage) -> bool {
        let Ok(frame) = encode_frame(msg) else { return false };
        let mut inner = self.inner.lock().unwrap();
        match msg {
            AgentIpcMessage::ShellOpen { session_id, .. } => {
                if inner.writers.len() != 1 || inner.shell_agents.contains_key(session_id) {
                    return false;
                }
                let (&id, tx) = inner.writers.iter().next().unwrap();
                if tx.send(frame).is_err() { return false; }
                inner.shell_agents.insert(session_id.clone(), id);
                true
            }
            AgentIpcMessage::ShellInput { session_id, .. }
            | AgentIpcMessage::ShellResize { session_id, .. }
            | AgentIpcMessage::ShellClose { session_id } => inner.shell_agents.get(session_id)
                .and_then(|id| inner.writers.get(id))
                .is_some_and(|tx| tx.send(frame).is_ok()),
            _ => false,
        }
    }

    fn accepts_output(&self, session: &str, id: u64, exited: bool) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.shell_agents.get(session) != Some(&id) { return false; }
        if exited { inner.shell_agents.remove(session); }
        true
    }

    /// Is any agent connected?
    pub fn connected(&self) -> bool {
        !self.inner.lock().unwrap().writers.is_empty()
    }

    /// Send a message to every connected agent (encoded once).
    pub fn broadcast(&self, msg: &AgentIpcMessage) {
        let frame = match encode_frame(msg) {
            Ok(f) => f,
            Err(e) => {
                warn!("failed to encode agent message: {e:#}");
                return;
            }
        };
        let mut inner = self.inner.lock().unwrap();
        inner.writers.retain(|_, tx| tx.send(frame.clone()).is_ok());
    }

    /// Reserve the reply slot for a context request.
    pub fn context_slot(&self, request_id: String) -> oneshot::Receiver<ContextResponseData> {
        let mut inner = self.inner.lock().unwrap();
        let (tx, rx) = oneshot::channel();
        inner.context_slots.insert(request_id, tx);
        rx
    }

    pub fn fulfill_context(&self, request_id: &str, data: ContextResponseData) {
        if let Some(tx) = self.inner.lock().unwrap().context_slots.remove(request_id) {
            let _ = tx.send(data);
        }
    }

    /// Forward a vault call to the agent and await its response.
    pub async fn request_vault_bridge(
        &self,
        call_id: &str,
        action: &str,
        payload_json: &str,
        timeout: Duration,
    ) -> (bool, String) {
        if !self.connected() {
            return (
                false,
                serde_json::json!({ "error": "agent not connected" }).to_string(),
            );
        }
        let rx = {
            let mut inner = self.inner.lock().unwrap();
            let (tx, rx) = oneshot::channel();
            inner.vault_slots.insert(call_id.to_string(), tx);
            rx
        };
        self.broadcast(&AgentIpcMessage::VaultBridgeRequest {
            call_id: call_id.to_string(),
            action: action.to_string(),
            payload_json: payload_json.to_string(),
        });
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            _ => (
                false,
                serde_json::json!({ "error": "vault bridge timed out" }).to_string(),
            ),
        }
    }

    pub fn fulfill_vault(&self, call_id: &str, ok: bool, payload_json: String) {
        if let Some(tx) = self.inner.lock().unwrap().vault_slots.remove(call_id) {
            let _ = tx.send((ok, payload_json));
        }
    }
}

/// Accept loop for the agent socket.
pub async fn serve(ctx: std::sync::Arc<Ctx>, path: &Path) -> anyhow::Result<()> {
    let listener = crate::bind_unix_socket(path, 0o660)?;
    info!("agent socket listening at {}", path.display());
    loop {
        match listener.accept().await {
            Ok((stream, _addr)) => {
                let ctx = ctx.clone();
                tokio::spawn(async move {
                    handle_agent_conn(ctx, stream).await;
                });
            }
            Err(e) => {
                warn!("agent accept failed: {e:#}");
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

async fn handle_agent_conn(ctx: std::sync::Arc<Ctx>, stream: UnixStream) {
    let (conn_id, mut writer_rx) = ctx.agent.register();
    let (mut read_half, mut write_half) = stream.into_split();

    let writer = tokio::spawn(async move {
        while let Some(frame) = writer_rx.recv().await {
            if write_half.write_all(&frame).await.is_err() {
                break;
            }
            let _ = write_half.flush().await;
        }
    });

    // Hand the freshly connected agent the current rules so it can filter
    // notifications locally right away.
    ctx.agent
        .broadcast(&AgentIpcMessage::RulesUpdated(ctx.rules()));

    loop {
        let msg = match read_frame(&mut read_half).await {
            Ok(Some(msg)) => msg,
            Ok(None) => break,
            Err(e) => {
                debug!("closing malformed agent stream: {e:#}");
                break;
            }
        };
        match msg {
            AgentIpcMessage::NotificationEvent(notification) => {
                forward_notification(&ctx, notification).await;
            }
            AgentIpcMessage::ContextResponse {
                request_id,
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
            } => {
                ctx.agent.fulfill_context(
                    &request_id,
                    ContextResponseData {
                        active_window,
                        screenshot_bytes_b64,
                        blocked_by_policy,
                    },
                );
            }
            AgentIpcMessage::VaultBridgeResponse { call_id, ok, payload_json } => {
                ctx.agent.fulfill_vault(&call_id, ok, payload_json);
            }
            // Phase 3: the agent captured a Live Peek frame — relay it out
            // over the iroh plane to every active viewer.
            AgentIpcMessage::StreamFrame { seq, ts_us, width, height, keyframe, codec, data_b64 } => {
                crate::stream::forward_frame(
                    &ctx, seq, ts_us, width, height, keyframe, codec, data_b64,
                );
            }
            // The agent's blocklist stopped a stream (vault window etc.):
            // frames simply stop flowing until the window changes.
            AgentIpcMessage::StreamBlocked { reason } => {
                warn!("live peek blocked by policy: {reason}");
                crate::stream::notify_unavailable(&ctx);
            }
            // Quick Shell output from the unprivileged user session -> stream lane.
            AgentIpcMessage::ShellOutput { session_id, data_b64, exited } => {
                if ctx.agent.accepts_output(&session_id, conn_id, exited.is_some()) {
                    crate::iroh_node::forward_shell_output(&ctx, session_id, data_b64, exited);
                }
            }
            // The agent never sends these over its own socket; ignore.
            AgentIpcMessage::ContextRequest { .. }
            | AgentIpcMessage::RulesUpdated(_)
            | AgentIpcMessage::VaultBridgeRequest { .. }
            | AgentIpcMessage::StreamStart { .. }
            | AgentIpcMessage::StreamStop
            | AgentIpcMessage::StreamInput { .. }
            | AgentIpcMessage::ShellOpen { .. }
            | AgentIpcMessage::ShellInput { .. }
            | AgentIpcMessage::ShellResize { .. }
            | AgentIpcMessage::ShellClose { .. } => {}
        }
    }

    // Lost IPC means there is no reliable exit status. The client marks
    // affected sessions unconfirmed on stream closure and never replays them.
    for id in ctx.agent.unregister(conn_id) {
        let owner = ctx.shell_sessions.lock().unwrap().remove(&id);
        if let Some(conn) = owner.and_then(|peer| ctx.stream_peers.find_by_hex(&peer)) {
            conn.close(0u32.into(), b"terminal agent lost");
        }
    }
    writer.abort();
    debug!("agent connection {conn_id} closed");
}

/// Decide a notification's fate and, when it survives, seal it E2EE and ship
/// it to the Worker (plus a blind wake so phones wake up).
async fn forward_notification(ctx: &std::sync::Arc<Ctx>, mut notification: DesktopNotification) {
    let rules = ctx.rules();
    let now_hour = chrono::Local::now().hour() as u8;
    let Some(priority) = notification_gate(&rules, &notification.app_name, now_hour) else {
        debug!("notification from {} dropped by host rules", notification.app_name);
        return;
    };
    notification.priority = priority;
    notification.host_id = ctx.host_id();
    crate::iroh_node::publish_activity(ctx, sudo_touch_protocol::IrohMessage::HostNotification {
        notification: notification.clone(),
    });

    let Some(worker) = ctx.worker.clone() else {
        return;
    };
    let Ok(envelope) = seal_json(
        &ctx.e2ee_key(),
        &ctx.host_pubkey_bytes(),
        &notification,
    ) else {
        warn!("failed to seal notification envelope");
        return;
    };
    tokio::spawn(async move {
        // push=true: the DO fires the blind "notification" wake itself when
        // it stores the row, so no second wake call is needed here.
        if let Err(e) = worker
            .post_notification(&envelope, true, Duration::from_secs(8))
            .await
        {
            debug!("notification upload failed: {e:#}");
        }
    });
}

/// Pure rule gate: returns the delivery priority, or `None` to drop.
///
/// Muted apps are dropped always; during quiet hours everything except
/// priority apps is dropped; `forward_enabled == false` drops everything.
pub fn notification_gate(
    rules: &NotificationRules,
    app_name: &str,
    now_hour: u8,
) -> Option<NotificationPriority> {
    if !rules.forward_enabled {
        return None;
    }
    let classify = rules.classify_app(app_name);
    if classify == AppRule::Muted {
        return None;
    }
    if quiet_hours_active_at(rules.quiet_hours.as_ref(), now_hour)
        && classify != AppRule::Priority
    {
        return None;
    }
    Some(match classify {
        AppRule::Priority => NotificationPriority::Priority,
        _ => NotificationPriority::Normal,
    })
}

/// Quiet-hours window check; supports windows that wrap midnight.
/// A degenerate window (start == end) is treated as inactive.
pub fn quiet_hours_active_at(qh: Option<&QuietHours>, now_hour: u8) -> bool {
    let Some(qh) = qh else { return false };
    if !qh.enabled {
        return false;
    }
    if qh.start_hour == qh.end_hour {
        return false;
    }
    if qh.start_hour < qh.end_hour {
        now_hour >= qh.start_hour && now_hour < qh.end_hour
    } else {
        // e.g. 23:00 -> 07:00 wraps midnight
        now_hour >= qh.start_hour || now_hour < qh.end_hour
    }
}

// Test-only helper lives on Ctx in a private impl block to keep the main API tidy.
#[cfg(test)]
impl Ctx {
    fn agent_socket_path_for_test(&self) -> std::path::PathBuf {
        // use the configured agent socket from data_dir to avoid collisions
        let dir = &self.state_path;
        dir.parent().unwrap().join("agent.sock")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    use sudo_touch_protocol::ScreenshotMode;

    #[test]
    fn shell_delivery_stays_with_one_desktop() {
        let bus = AgentBus::new();
        let open = AgentIpcMessage::ShellOpen {
            session_id: "a".into(), cols: 80, rows: 24, command: None,
        };
        assert!(!bus.route_shell(&open));
        let (first, mut commands) = bus.register();
        assert!(bus.route_shell(&open));
        assert!(commands.try_recv().is_ok());
        let (second, mut other) = bus.register();
        assert!(!bus.route_shell(&AgentIpcMessage::ShellOpen {
            session_id: "b".into(), cols: 80, rows: 24, command: None,
        }));
        assert!(bus.route_shell(&AgentIpcMessage::ShellClose { session_id: "a".into() }));
        assert!(commands.try_recv().is_ok());
        assert!(other.try_recv().is_err());
        assert!(!bus.accepts_output("a", second, true));
        assert!(bus.accepts_output("a", first, false));
        assert_eq!(bus.unregister(first), vec!["a".to_string()]);
        assert!(bus.route_shell(&open));
        assert!(bus.accepts_output("a", second, true));
        assert!(bus.unregister(second).is_empty());
    }

    fn rules_with(f: impl FnOnce(&mut NotificationRules)) -> NotificationRules {
        let mut rules = NotificationRules::default();
        f(&mut rules);
        rules
    }

    #[test]
    fn gate_drops_muted_and_disabled_forwarding() {
        let rules = rules_with(|r| {
            r.app_rules.insert("Slack".into(), AppRule::Muted);
        });
        assert!(notification_gate(&rules, "slack", 12).is_none());
        assert!(notification_gate(&rules, "SLACK", 12).is_none());
        assert_eq!(
            notification_gate(&rules, "Firefox", 12),
            Some(NotificationPriority::Normal)
        );

        let disabled = rules_with(|r| r.forward_enabled = false);
        assert!(notification_gate(&disabled, "Firefox", 12).is_none());
    }

    #[test]
    fn gate_passes_priority_apps_during_quiet_hours() {
        let rules = rules_with(|r| {
            r.app_rules.insert("Antigravity".into(), AppRule::Priority);
            r.quiet_hours = Some(QuietHours {
                enabled: true,
                start_hour: 23,
                end_hour: 7,
            });
        });
        // priority survives the night
        assert_eq!(
            notification_gate(&rules, "antigravity", 2),
            Some(NotificationPriority::Priority)
        );
        // normal is silenced during quiet hours...
        assert!(notification_gate(&rules, "Firefox", 2).is_none());
        assert!(notification_gate(&rules, "Firefox", 23).is_none());
        // ...but flows during the day
        assert!(notification_gate(&rules, "Firefox", 12).is_some());
    }

    #[test]
    fn quiet_hours_wrap_midnight_and_degenerate_windows() {
        let wrap = QuietHours { enabled: true, start_hour: 23, end_hour: 7 };
        assert!(quiet_hours_active_at(Some(&wrap), 23));
        assert!(quiet_hours_active_at(Some(&wrap), 3));
        assert!(!quiet_hours_active_at(Some(&wrap), 12));
        assert!(!quiet_hours_active_at(Some(&wrap), 7)); // exclusive end

        let plain = QuietHours { enabled: true, start_hour: 9, end_hour: 17 };
        assert!(quiet_hours_active_at(Some(&plain), 9));
        assert!(!quiet_hours_active_at(Some(&plain), 17));
        assert!(!quiet_hours_active_at(Some(&plain), 8));

        let degenerate = QuietHours { enabled: true, start_hour: 5, end_hour: 5 };
        assert!(!quiet_hours_active_at(Some(&degenerate), 5));

        let disabled = QuietHours { enabled: false, start_hour: 0, end_hour: 24 };
        assert!(!quiet_hours_active_at(Some(&disabled), 12));
        assert!(!quiet_hours_active_at(None, 12));
    }

    // ---- full socket round trip against a fake agent ----

    fn test_ctx(tag: &str) -> std::sync::Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "sudo-touchd-agent-{tag}-{}-{}",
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
        Ctx::new(&cfg, state).unwrap()
    }

    /// Wait for the spawned agent-socket server to bind.
    async fn wait_for_socket(sock: &std::path::Path) {
        for _ in 0..500 {
            if sock.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("agent socket never appeared at {}", sock.display());
    }

    #[tokio::test]
    async fn context_request_round_trips_within_budget() {
        let ctx = test_ctx("context");
        let sock = ctx.agent_socket_path_for_test();
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;

        // Fake agent connects.
        let agent = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let (mut reader, mut agent_writer) = agent.into_split();

        // First inbound broadcast is RulesUpdated.
        let rules_msg = read_frame(&mut reader).await.unwrap().unwrap();
        assert!(matches!(rules_msg, AgentIpcMessage::RulesUpdated(_)));

        // Daemon asks for context; the fake agent replies.
        let slot_ctx = ctx.clone();
        let request = tokio::spawn(async move {
            let rx = slot_ctx.agent.context_slot("ctx-1".into());
            slot_ctx.agent.broadcast(&AgentIpcMessage::ContextRequest {
                request_id: "ctx-1".into(),
                screenshot_mode: ScreenshotMode::ActiveWindow,
                blocklist: vec!["deadbolt".into()],
            });
            tokio::time::timeout(Duration::from_secs(2), rx).await.unwrap().unwrap()
        });

        let req = read_frame(&mut reader).await.unwrap().unwrap();
        let AgentIpcMessage::ContextRequest { request_id, .. } = req else {
            panic!("expected ContextRequest, got {req:?}");
        };
        assert_eq!(request_id, "ctx-1");

        let reply = AgentIpcMessage::ContextResponse {
            request_id,
            active_window: Some(WindowContext {
                class_name: "ghostty".into(),
                title: "cargo test".into(),
                workspace: Some("2".into()),
                at: Some([10, 20]),
                size: Some([800, 600]),
            }),
            screenshot_bytes_b64: Some(B64.encode(vec![1, 2, 3, 4])),
            blocked_by_policy: false,
        };
        write_frame(&mut agent_writer, &reply).await.unwrap();

        let response = request.await.unwrap();
        assert!(!response.blocked_by_policy);
        assert_eq!(response.active_window.as_ref().unwrap().class_name, "ghostty");
        assert_eq!(
            response.screenshot_bytes_b64.as_deref(),
            Some(B64.encode(vec![1, 2, 3, 4]).as_str())
        );
        server.abort();
    }

    #[tokio::test]
    async fn vault_bridge_round_trips() {
        let ctx = test_ctx("vault");
        let sock = ctx.agent_socket_path_for_test();
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;

        let agent = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let (mut reader, mut agent_writer) = agent.into_split();
        // consume the initial RulesUpdated broadcast
        let init = read_frame(&mut reader).await.unwrap().unwrap();
        assert!(matches!(init, AgentIpcMessage::RulesUpdated(_)));

        let asker = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                ctx.agent
                    .request_vault_bridge(
                        "call-1",
                        "deadbolt.read",
                        "{\"item\":\"GitHub\"}",
                        Duration::from_secs(2),
                    )
                    .await
            })
        };

        let req = read_frame(&mut reader).await.unwrap().unwrap();
        let AgentIpcMessage::VaultBridgeRequest { call_id, action, payload_json: _ } = req else {
            panic!("expected VaultBridgeRequest, got {req:?}");
        };
        assert_eq!(call_id, "call-1");
        assert_eq!(action, "deadbolt.read");

        let reply = AgentIpcMessage::VaultBridgeResponse {
            call_id,
            ok: true,
            payload_json: "{\"secret\":\"ok\"}".into(),
        };
        write_frame(&mut agent_writer, &reply).await.unwrap();

        let (ok, payload) = asker.await.unwrap();
        assert!(ok);
        assert!(payload.contains("secret"));
        server.abort();
    }

    #[tokio::test]
    async fn vault_bridge_without_agent_fails_cleanly() {
        let ctx = test_ctx("noagent");
        let (ok, payload) = ctx
            .agent
            .request_vault_bridge("call-2", "deadbolt.read", "{}", Duration::from_millis(200))
            .await;
        assert!(!ok);
        assert!(payload.contains("agent not connected"));
    }

    #[tokio::test]
    async fn context_request_with_no_agent_returns_nothing() {
        let ctx = test_ctx("noserver");
        // No serve() ever ran: bus is empty, slot would never resolve. The
        // decision engine short-circuits on !connected() before even trying.
        assert!(!ctx.agent.connected());

        // A late fulfill (agent vanished) simply drops the slot.
        let rx = ctx.agent.context_slot("ctx-9".into());
        drop(rx);
        ctx.agent.fulfill_context(
            "ctx-9",
            ContextResponseData {
                active_window: None,
                screenshot_bytes_b64: None,
                blocked_by_policy: false,
            },
        );
    }
}

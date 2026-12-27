//! Local IPC bridges to the unprivileged desktop agent.
//!
//! The agent connects TO the daemon. The general `agent.sock` bus carries
//! advisory desktop traffic and can never approve a sudo request:
//!
//! - outbound: `ContextRequest` (window + screenshot for the current sudo
//!   prompt, 1.5s budget), `RulesUpdated`.
//! - inbound: `NotificationEvent` (forwarded, E2EE-sealed, rule-filtered to
//!   the Worker), `ContextResponse`.
//!
//! Secret-bearing `VaultBridgeRequest` messages use the dedicated
//! `vault-agent.sock` broker. That listener validates the kernel-reported peer
//! UID, admits exactly one broker connection, and binds replies to that
//! connection so general bus clients can neither observe nor satisfy calls.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use chrono::Timelike;
use sudoloco_protocol::{
    AgentIpcMessage, AppRule, DesktopNotification, NotificationPriority, NotificationRules,
    QuietHours, WindowContext, seal_json,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::{Semaphore, oneshot};
use tokio::time::timeout;
use tracing::{debug, info, warn};

use crate::Ctx;

/// Hard per-frame ceiling matching `sudoloco-agent::ipc::MAX_FRAME_BYTES` (8 MiB).
/// Aggregate body allocations are separately bounded by the shared semaphore.
pub const MAX_FRAME_BYTES: u32 = 8 * 1024 * 1024;
/// Bound accepted clients before spawning connection tasks. The desktop agent
/// reconnects after a dropped session, so a small amount of overlap is enough.
const MAX_AGENT_CONNECTIONS: usize = 4;
/// At most two maximum-sized frames may be allocated across all clients.
const MAX_IN_FLIGHT_FRAME_BYTES: usize = 2 * MAX_FRAME_BYTES as usize;
/// An idle client cannot hold a connection slot without completing a header.
const FRAME_HEADER_TIMEOUT: Duration = Duration::from_secs(30);
/// Local Unix-socket frames must acquire their budget and arrive promptly.
const FRAME_BODY_TIMEOUT: Duration = Duration::from_secs(10);
/// Read bounded bodies in chunks so the body deadline covers incremental I/O.
const FRAME_READ_CHUNK_BYTES: usize = 64 * 1024;
const AGENT_UID_ENV: &str = "SUDOLOCO_AGENT_UID";

/// Dedicated socket for secret-bearing vault operations.
pub const DEFAULT_VAULT_AGENT_SOCKET: &str = "/run/sudoloco/vault-agent.sock";

/// Resolve the dedicated vault socket path without coupling it to `Config`.
pub fn vault_socket_path_from_env(env_value: Option<&OsStr>) -> PathBuf {
    env_value
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_VAULT_AGENT_SOCKET))
}

pub fn vault_socket_path() -> PathBuf {
    vault_socket_path_from_env(std::env::var_os("SUDOLOCO_VAULT_AGENT_SOCKET").as_deref())
}

/// The installer pins this to the desktop account running the broker.
pub fn configured_agent_uid_from_env(env_value: Option<&OsStr>) -> anyhow::Result<u32> {
    let value = env_value
        .and_then(OsStr::to_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("SUDOLOCO_AGENT_UID is required for the vault broker"))?;
    value
        .parse::<u32>()
        .map_err(|_| anyhow::anyhow!("SUDOLOCO_AGENT_UID must be a numeric UID"))
}

pub fn configured_agent_uid() -> anyhow::Result<u32> {
    configured_agent_uid_from_env(std::env::var_os("SUDOLOCO_AGENT_UID").as_deref())
}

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
    let frame_budget = Semaphore::new(MAX_FRAME_BYTES as usize);
    read_frame_with_budget(reader, &frame_budget).await
}

async fn read_frame_with_budget<R: AsyncReadExt + Unpin>(
    reader: &mut R,
    frame_budget: &Semaphore,
) -> anyhow::Result<Option<AgentIpcMessage>> {
    let mut header = [0u8; 4];
    // Wait without an idle timeout for byte 0 on an authenticated agent socket;
    // once a frame starts arriving, bytes 1..4 must complete within FRAME_HEADER_TIMEOUT.
    match reader.read(&mut header[..1]).await {
        Ok(0) => return Ok(None),
        Ok(_) => {}
        Err(e) => return Err(e.into()),
    }
    match timeout(FRAME_HEADER_TIMEOUT, reader.read_exact(&mut header[1..])).await {
        Ok(Ok(_)) => {}
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
            anyhow::bail!("unexpected EOF reading agent IPC frame header");
        }
        Ok(Err(e)) => return Err(e.into()),
        Err(_) => anyhow::bail!("timed out reading agent IPC frame header"),
    }
    let len = u32::from_le_bytes(header);
    if len == 0 || len > MAX_FRAME_BYTES {
        anyhow::bail!("refusing agent IPC frame of {len} bytes");
    }

    let message = timeout(FRAME_BODY_TIMEOUT, async {
        // Hold the global byte permit through parsing so concurrent clients
        // cannot multiply maximum-sized partial-body allocations.
        let _frame_permit = frame_budget.acquire_many(len).await?;
        let mut body = vec![0u8; len as usize];
        for chunk in body.chunks_mut(FRAME_READ_CHUNK_BYTES) {
            reader.read_exact(chunk).await?;
        }
        Ok::<AgentIpcMessage, anyhow::Error>(serde_json::from_slice(&body)?)
    })
    .await
    .map_err(|_| anyhow::anyhow!("timed out reading agent IPC frame body"))??;
    Ok(Some(message))
}

fn expected_agent_uid() -> anyhow::Result<u32> {
    match std::env::var(AGENT_UID_ENV) {
        Ok(raw) => raw
            .parse::<u32>()
            .map_err(|_| anyhow::anyhow!("{AGENT_UID_ENV} must be a numeric UID, got {raw:?}")),
        Err(std::env::VarError::NotPresent) => {
            // A manually launched daemon without installer configuration
            // fails closed to its own UID (normally root), not the socket group.
            use std::os::unix::fs::MetadataExt;
            let uid = std::fs::metadata("/proc/self")?.uid();
            warn!("{AGENT_UID_ENV} is unset; agent socket accepts only daemon UID {uid}");
            Ok(uid)
        }
        Err(e) => Err(e.into()),
    }
}

fn peer_uid_allowed(expected_uid: u32, peer_uid: u32) -> bool {
    expected_uid == peer_uid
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
    next_vault_id: u64,
    vault_writer: Option<VaultWriter>,
    vault_slots: HashMap<String, VaultSlot>,
}

struct VaultWriter {
    connection_id: u64,
    tx: tokio::sync::mpsc::UnboundedSender<Vec<u8>>,
}

struct VaultSlot {
    connection_id: u64,
    tx: oneshot::Sender<(bool, String)>,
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
        if matches!(msg, AgentIpcMessage::VaultBridgeRequest { .. }) {
            warn!("refusing to broadcast a vault request on the advisory agent bus");
            return;
        }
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

    /// Reserve the sole authenticated vault-broker connection.
    pub(crate) fn register_vault(
        &self,
    ) -> Option<(u64, tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>)> {
        let mut inner = self.inner.lock().unwrap();
        if inner.vault_writer.is_some() {
            return None;
        }
        inner.next_vault_id += 1;
        let connection_id = inner.next_vault_id;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        inner.vault_writer = Some(VaultWriter { connection_id, tx });
        Some((connection_id, rx))
    }

    fn unregister_vault(&self, connection_id: u64) {
        let mut inner = self.inner.lock().unwrap();
        if inner
            .vault_writer
            .as_ref()
            .is_some_and(|writer| writer.connection_id == connection_id)
        {
            inner.vault_writer = None;
        }

        let call_ids: Vec<String> = inner
            .vault_slots
            .iter()
            .filter(|(_, slot)| slot.connection_id == connection_id)
            .map(|(call_id, _)| call_id.clone())
            .collect();
        let payload = serde_json::json!({ "error": "vault broker disconnected" }).to_string();
        for call_id in call_ids {
            if let Some(slot) = inner.vault_slots.remove(&call_id) {
                let _ = slot.tx.send((false, payload.clone()));
            }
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
        let frame = match encode_frame(&AgentIpcMessage::VaultBridgeRequest {
            call_id: call_id.to_string(),
            action: action.to_string(),
            payload_json: payload_json.to_string(),
        }) {
            Ok(frame) => frame,
            Err(error) => {
                return (
                    false,
                    serde_json::json!({ "error": format!("vault request encoding failed: {error}") })
                        .to_string(),
                );
            }
        };

        let (connection_id, rx) = {
            let mut inner = self.inner.lock().unwrap();
            let Some(writer) = inner.vault_writer.as_ref() else {
                return (
                    false,
                    serde_json::json!({ "error": "vault broker not connected" }).to_string(),
                );
            };
            let connection_id = writer.connection_id;
            let writer_tx = writer.tx.clone();
            if inner.vault_slots.contains_key(call_id) {
                return (
                    false,
                    serde_json::json!({ "error": "duplicate vault call_id" }).to_string(),
                );
            }
            let (tx, rx) = oneshot::channel();
            inner.vault_slots.insert(
                call_id.to_string(),
                VaultSlot {
                    connection_id,
                    tx,
                },
            );
            if writer_tx.send(frame).is_err() {
                inner.vault_slots.remove(call_id);
                inner.vault_writer = None;
                return (
                    false,
                    serde_json::json!({ "error": "vault broker not connected" }).to_string(),
                );
            }
            (connection_id, rx)
        };
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            _ => {
                let mut inner = self.inner.lock().unwrap();
                if inner
                    .vault_slots
                    .get(call_id)
                    .is_some_and(|slot| slot.connection_id == connection_id)
                {
                    inner.vault_slots.remove(call_id);
                }
                (
                    false,
                    serde_json::json!({ "error": "vault bridge timed out" }).to_string(),
                )
            }
        }
    }

    pub(crate) fn fulfill_vault(
        &self,
        connection_id: u64,
        call_id: &str,
        ok: bool,
        payload_json: String,
    ) {
        let mut inner = self.inner.lock().unwrap();
        if inner
            .vault_slots
            .get(call_id)
            .is_some_and(|slot| slot.connection_id == connection_id)
        {
            if let Some(slot) = inner.vault_slots.remove(call_id) {
                let _ = slot.tx.send((ok, payload_json));
            }
        }
    }
}

/// Accept loop for the agent socket.
pub async fn serve(ctx: std::sync::Arc<Ctx>, path: &Path) -> anyhow::Result<()> {
    let expected_uid = expected_agent_uid()?;
    let listener = crate::bind_unix_socket(path, 0o660)?;
    let client_slots = std::sync::Arc::new(Semaphore::new(MAX_AGENT_CONNECTIONS));
    let frame_budget = std::sync::Arc::new(Semaphore::new(MAX_IN_FLIGHT_FRAME_BYTES));
    info!(
        "agent socket listening at {} for uid {expected_uid}",
        path.display()
    );
    loop {
        // Acquire before accept/spawn so userspace connection tasks are
        // bounded even when the socket backlog is flooded.
        let client_permit = client_slots.clone().acquire_owned().await?;
        match listener.accept().await {
            Ok((stream, _addr)) => {
                let peer_uid = match stream.peer_cred() {
                    Ok(cred) => cred.uid(),
                    Err(e) => {
                        warn!("rejecting agent connection without peer credentials: {e:#}");
                        continue;
                    }
                };
                if !peer_uid_allowed(expected_uid, peer_uid) {
                    warn!(
                        "rejecting agent connection from uid {peer_uid}; expected {expected_uid}"
                    );
                    continue;
                }
                let ctx = ctx.clone();
                let frame_budget = frame_budget.clone();
                tokio::spawn(async move {
                    handle_agent_conn(ctx, stream, &frame_budget).await;
                    drop(client_permit);
                });
            }
            Err(e) => {
                warn!("agent accept failed: {e:#}");
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

/// Accept exactly one vault broker from the configured desktop UID.
pub async fn serve_vault(
    ctx: std::sync::Arc<Ctx>,
    path: &Path,
    expected_uid: u32,
) -> anyhow::Result<()> {
    let listener = crate::bind_unix_socket(path, 0o660)?;
    info!(
        "vault-agent socket listening at {} for uid {expected_uid}",
        path.display()
    );
    loop {
        match listener.accept().await {
            Ok((stream, _addr)) => {
                let peer_uid = match stream.peer_cred() {
                    Ok(credentials) => credentials.uid(),
                    Err(error) => {
                        warn!("rejecting vault broker without peer credentials: {error:#}");
                        continue;
                    }
                };
                if peer_uid != expected_uid {
                    warn!(
                        "rejecting vault broker uid {peer_uid}; expected configured uid {expected_uid}"
                    );
                    continue;
                }
                let Some((connection_id, writer_rx)) = ctx.agent.register_vault() else {
                    warn!("rejecting duplicate vault broker connection");
                    continue;
                };
                let ctx = ctx.clone();
                tokio::spawn(async move {
                    handle_vault_conn(ctx, connection_id, writer_rx, stream).await;
                });
            }
            Err(error) => {
                warn!("vault broker accept failed: {error:#}");
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

async fn handle_agent_conn(ctx: std::sync::Arc<Ctx>, stream: UnixStream, frame_budget: &Semaphore) {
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
        let msg = match read_frame_with_budget(&mut read_half, frame_budget).await {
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
            AgentIpcMessage::VaultBridgeResponse { call_id, .. } => {
                warn!(
                    "ignoring vault response for {call_id} received on the advisory agent socket"
                );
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

async fn handle_vault_conn(
    ctx: std::sync::Arc<Ctx>,
    connection_id: u64,
    mut writer_rx: tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>,
    stream: UnixStream,
) {
    let (mut read_half, mut write_half) = stream.into_split();
    let writer = tokio::spawn(async move {
        while let Some(frame) = writer_rx.recv().await {
            if write_half.write_all(&frame).await.is_err() {
                break;
            }
            let _ = write_half.flush().await;
        }
    });

    loop {
        let msg = match read_frame(&mut read_half).await {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(error) => {
                debug!("closing malformed vault broker stream: {error:#}");
                break;
            }
        };
        match msg {
            AgentIpcMessage::VaultBridgeResponse {
                call_id,
                ok,
                payload_json,
            } => ctx
                .agent
                .fulfill_vault(connection_id, &call_id, ok, payload_json),
            _ => {
                warn!("closing vault broker after unexpected message");
                break;
            }
        }
    }

    ctx.agent.unregister_vault(connection_id);
    writer.abort();
    debug!("vault broker connection {connection_id} closed");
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
    crate::iroh_node::publish_activity(ctx, sudoloco_protocol::IrohMessage::HostNotification {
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

    fn vault_socket_path_for_test(&self) -> std::path::PathBuf {
        self.state_path
            .parent()
            .unwrap()
            .join("vault-agent.sock")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    use sudoloco_protocol::ScreenshotMode;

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

    fn current_uid() -> u32 {
        use std::os::unix::fs::MetadataExt;

        std::fs::metadata("/proc/self").unwrap().uid()
    }

    #[test]
    fn configured_agent_uid_must_be_explicit_and_numeric() {
        assert_eq!(
            configured_agent_uid_from_env(Some(OsStr::new("1000"))).unwrap(),
            1000
        );
        assert!(configured_agent_uid_from_env(None).is_err());
        assert!(configured_agent_uid_from_env(Some(OsStr::new("desktop"))).is_err());
    }

    #[test]
    fn vault_broker_allows_only_one_connection() {
        let bus = AgentBus::new();
        let (connection_id, _rx) = bus.register_vault().unwrap();
        assert!(bus.register_vault().is_none());
        bus.unregister_vault(connection_id);
        assert!(bus.register_vault().is_some());
    }

    #[tokio::test]
    async fn vault_requests_bypass_general_bus_and_bind_replies() {
        let bus = std::sync::Arc::new(AgentBus::new());
        let (_general_id, mut general_rx) = bus.register();
        let (connection_id, mut vault_rx) = bus.register_vault().unwrap();

        bus.broadcast(&AgentIpcMessage::VaultBridgeRequest {
            call_id: "must-not-broadcast".into(),
            action: "unlock".into(),
            payload_json: r#"{"passphrase":"secret"}"#.into(),
        });
        assert!(matches!(
            general_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));

        let requester = {
            let bus = bus.clone();
            tokio::spawn(async move {
                bus.request_vault_bridge(
                    "bound-call",
                    "unlock",
                    r#"{"passphrase":"secret"}"#,
                    Duration::from_secs(2),
                )
                .await
            })
        };

        let frame = vault_rx.recv().await.unwrap();
        let request: AgentIpcMessage = serde_json::from_slice(&frame[4..]).unwrap();
        assert!(matches!(
            request,
            AgentIpcMessage::VaultBridgeRequest { ref call_id, .. } if call_id == "bound-call"
        ));
        assert!(matches!(
            general_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));

        // A reply carrying the right call id but coming from another session
        // cannot consume the pending slot.
        bus.fulfill_vault(
            connection_id + 1,
            "bound-call",
            true,
            r#"{"stolen":true}"#.into(),
        );
        bus.fulfill_vault(
            connection_id,
            "bound-call",
            true,
            r#"{"ok":true}"#.into(),
        );
        let (ok, payload) = requester.await.unwrap();
        assert!(ok);
        assert_eq!(payload, r#"{"ok":true}"#);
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

    #[test]
    fn agent_peer_uid_must_match_exactly() {
        assert!(peer_uid_allowed(1000, 1000));
        assert!(!peer_uid_allowed(1000, 1001));
        assert!(!peer_uid_allowed(1000, 0));
    }

    #[test]
    fn agent_resource_limits_cover_maximum_frames() {
        assert_eq!(MAX_AGENT_CONNECTIONS, 4);
        assert_eq!(MAX_IN_FLIGHT_FRAME_BYTES, 2 * MAX_FRAME_BYTES as usize);
        assert_eq!(FRAME_READ_CHUNK_BYTES, 64 * 1024);
        assert!(FRAME_BODY_TIMEOUT < FRAME_HEADER_TIMEOUT);
    }

    // ---- full socket round trip against a fake agent ----

    fn test_ctx(tag: &str) -> std::sync::Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "loco-agent-{tag}-{}-{}",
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
        let sock = ctx.vault_socket_path_for_test();
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { serve_vault(ctx, &serve_sock, current_uid()).await })
        };
        wait_for_socket(&sock).await;

        let agent = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let (mut reader, mut agent_writer) = agent.into_split();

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
        assert!(payload.contains("vault broker not connected"));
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

    #[tokio::test(start_paused = true)]
    async fn idle_agent_connection_survives_past_header_timeout_while_partial_header_times_out() {
        // 1. Idle connection (>60s before byte 0) stays open and delivers the next frame.
        let (mut client, mut server) = tokio::io::duplex(4096);
        let reader_task = tokio::spawn(async move { read_frame(&mut server).await });
        tokio::time::advance(Duration::from_secs(65)).await;
        write_frame(&mut client, &AgentIpcMessage::StreamStop).await.unwrap();
        let got = reader_task.await.unwrap().expect("idle connection must survive >60s");
        assert_eq!(got, Some(AgentIpcMessage::StreamStop));

        // 2. Partial header (1 byte written then stalled) still times out after FRAME_HEADER_TIMEOUT.
        let (mut client2, mut server2) = tokio::io::duplex(4096);
        let reader_task2 = tokio::spawn(async move { read_frame(&mut server2).await });
        client2.write_all(&[0x04]).await.unwrap();
        tokio::time::advance(FRAME_HEADER_TIMEOUT + Duration::from_secs(1)).await;
        let err = reader_task2.await.unwrap().expect_err("partial header must time out");
        assert!(err.to_string().contains("timed out reading agent IPC frame header"));
    }
}

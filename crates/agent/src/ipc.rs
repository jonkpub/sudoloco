//! IPC client for `/run/sudoloco/agent.sock`, which the root daemon owns.
//!
//! The agent is the *client* here: `loco` creates the socket (0660)
//! and the agent dials it, so nothing privileged has to exist before the user
//! session starts. `SUDOLOCO_AGENT_SOCKET` overrides the path.
//!
//! **Wire contract:** each frame is a `u32` little-endian length prefix
//! followed by `serde_json(AgentIpcMessage)` bytes, one message per frame,
//! with a hard 8 MiB ceiling. Both directions use the same framing.
//!
//! **Security note:** `agent.sock` is strictly advisory — context responses
//! and forwarded notifications. Secret-bearing vault requests and their
//! replies use a separate, single-client `vault-agent.sock` session.
//! Approval decisions NEVER cross either socket; they live only on the
//! verified `iroh` plane.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, bail};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use sudoloco_protocol::{AgentIpcMessage, ScreenshotMode, WindowContext};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::mpsc;

use crate::screenshot::{self, CaptureDecision};
use crate::shell::ShellManager;
use crate::stream::{self, StreamManager};
use crate::{AgentState, deadbolt, log_info, log_warn};

/// Default socket owned by the root daemon.
pub const DEFAULT_SOCKET_PATH: &str = "/run/sudoloco/agent.sock";
/// Dedicated point-to-point socket for secret-bearing vault operations.
pub const DEFAULT_VAULT_SOCKET_PATH: &str = "/run/sudoloco/vault-agent.sock";
/// One ContextResponse with a compressed screenshot fits comfortably;
/// anything larger is bogus and refused.
pub const MAX_FRAME_BYTES: u32 = 8 * 1024 * 1024;
/// Ceiling for reconnect backoff.
const RECONNECT_DELAY_MAX: Duration = Duration::from_secs(30);

/// Socket path resolution, split out for testing.
pub fn socket_path_from_env(env_value: Option<&OsStr>) -> PathBuf {
    env_value
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SOCKET_PATH))
}

/// The daemon-owned socket path (`SUDOLOCO_AGENT_SOCKET` overrides).
pub fn socket_path() -> PathBuf {
    socket_path_from_env(std::env::var_os("SUDOLOCO_AGENT_SOCKET").as_deref())
}

/// Dedicated vault socket path resolution, split out for testing.
pub fn vault_socket_path_from_env(env_value: Option<&OsStr>) -> PathBuf {
    env_value
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_VAULT_SOCKET_PATH))
}

/// The daemon-owned vault socket (`SUDOLOCO_VAULT_AGENT_SOCKET` overrides).
pub fn vault_socket_path() -> PathBuf {
    vault_socket_path_from_env(std::env::var_os("SUDOLOCO_VAULT_AGENT_SOCKET").as_deref())
}

/// Encode one `AgentIpcMessage` as a length-prefixed frame.
pub fn encode_frame(msg: &AgentIpcMessage) -> anyhow::Result<Vec<u8>> {
    let json = serde_json::to_vec(msg).context("serialize AgentIpcMessage")?;
    if json.len() > MAX_FRAME_BYTES as usize {
        bail!(
            "frame of {} bytes exceeds the {} byte ceiling",
            json.len(),
            MAX_FRAME_BYTES
        );
    }
    let mut frame = Vec::with_capacity(4 + json.len());
    frame.extend_from_slice(&(json.len() as u32).to_le_bytes());
    frame.extend_from_slice(&json);
    Ok(frame)
}

/// Write one framed message.
pub async fn write_frame<W: AsyncWriteExt + Unpin>(
    writer: &mut W,
    msg: &AgentIpcMessage,
) -> anyhow::Result<()> {
    let frame = encode_frame(msg)?;
    writer.write_all(&frame).await.context("write IPC frame")?;
    writer.flush().await.context("flush IPC frame")?;
    Ok(())
}

/// Read one framed message, refusing absurd lengths.
pub async fn read_frame<R: AsyncReadExt + Unpin>(
    reader: &mut R,
) -> anyhow::Result<AgentIpcMessage> {
    let mut header = [0u8; 4];
    reader
        .read_exact(&mut header)
        .await
        .context("read IPC frame header")?;
    let len = u32::from_le_bytes(header);
    if len == 0 || len > MAX_FRAME_BYTES {
        bail!("refusing IPC frame of {len} bytes");
    }
    let mut body = vec![0u8; len as usize];
    reader
        .read_exact(&mut body)
        .await
        .context("read IPC frame body")?;
    serde_json::from_slice(&body).context("decode AgentIpcMessage")
}

/// Connect to the daemon and serve the session; reconnect forever.
///
/// `out_rx` is handed back out of each session so producers (the D-Bus
/// monitor, spawned request handlers) survive reconnects through the channel.
pub async fn run_session_loop(
    state: Arc<AgentState>,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    mut out_rx: mpsc::Receiver<AgentIpcMessage>,
) {
    let path = socket_path();
    loop {
        log_info(&format!("connecting to {}", path.display()));
        let stream = connect_until_ready(&path).await;
        log_info("connected to loco over agent.sock");
        out_rx = run_session(&state, &out_tx, out_rx, stream).await;
        #[cfg(target_os = "macos")]
        {
            state.rules.write().await.forward_enabled = false;
        }
        log_warn("agent.sock session ended; reconnecting");
    }
}

/// Connect to the dedicated vault broker socket and serve only vault calls.
pub async fn run_vault_session_loop() {
    let path = vault_socket_path();
    loop {
        log_info(&format!("connecting to vault broker at {}", path.display()));
        let stream = connect_until_ready(&path).await;
        log_info("connected to loco over vault-agent.sock");
        match run_vault_session(stream).await {
            Ok(()) => log_warn("vault-agent.sock closed by peer"),
            Err(error) => log_warn(&format!("vault-agent.sock session failed: {error}")),
        }
        log_warn("vault-agent.sock session ended; reconnecting");
    }
}

async fn run_vault_session(socket: UnixStream) -> anyhow::Result<()> {
    let (reader, mut writer) = socket.into_split();
    let (out_tx, mut out_rx) = mpsc::channel::<AgentIpcMessage>(16);
    let writer_task = tokio::spawn(async move {
        while let Some(message) = out_rx.recv().await {
            write_frame(&mut writer, &message).await?;
        }
        Ok::<(), anyhow::Error>(())
    });

    let read_result = read_vault_requests(reader, out_tx).await;

    writer_task.abort();
    read_result
}

async fn read_vault_requests(
    mut reader: tokio::net::unix::OwnedReadHalf,
    out_tx: mpsc::Sender<AgentIpcMessage>,
) -> anyhow::Result<()> {
    loop {
        match read_frame(&mut reader).await? {
            AgentIpcMessage::VaultBridgeRequest {
                call_id,
                action,
                payload_json,
            } => {
                let out_tx = out_tx.clone();
                tokio::spawn(async move {
                    let response =
                        deadbolt::handle_vault_bridge(call_id, action, payload_json).await;
                    if out_tx.send(response).await.is_err() {
                        log_warn("vault bridge response dropped: broker session closed");
                    }
                });
            }
            _ => bail!("unexpected non-vault request on vault-agent.sock"),
        }
    }
}

async fn connect_until_ready(path: &Path) -> UnixStream {
    let mut delay = Duration::from_secs(1);
    loop {
        match UnixStream::connect(path).await {
            Ok(stream) => return stream,
            Err(err) => {
                log_warn(&format!(
                    "connect {} failed: {err}; retrying in {delay:?}",
                    path.display()
                ));
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(RECONNECT_DELAY_MAX);
            }
        }
    }
}

/// Serve one connection. Returns the out-channel receiver so the next
/// session can keep draining the same producers.
async fn run_session(
    state: &Arc<AgentState>,
    out_tx: &mpsc::Sender<AgentIpcMessage>,
    out_rx: mpsc::Receiver<AgentIpcMessage>,
    socket: UnixStream,
) -> mpsc::Receiver<AgentIpcMessage> {
    let (reader, writer) = socket.into_split();
    // Live-peek streams are session-scoped: any stream still running when
    // the daemon hangs up is stopped at session end, so nothing keeps
    // capturing (or burning CPU) against a dead connection.
    let mut stream_manager = StreamManager::new();
    let mut shell_manager = ShellManager::new();
    let (stop_tx, mut stop_rx) = mpsc::channel::<()>(1);

    // Single writer task: every producer funnels through the channel, so the
    // socket is only ever written from here, in order.
    let mut writer = writer;
    let writer_task = tokio::spawn(async move {
        let mut out_rx = out_rx;
        loop {
            tokio::select! {
                biased;
                _ = stop_rx.recv() => break,
                msg = out_rx.recv() => {
                    let Some(msg) = msg else { break };
                    if write_frame(&mut writer, &msg).await.is_err() {
                        break;
                    }
                }
            }
        }
        out_rx
    });

    let session_result = read_loop(
        reader,
        state,
        out_tx,
        &mut stream_manager,
        &mut shell_manager,
    )
    .await;
    match &session_result {
        Ok(()) => log_warn("agent.sock closed by peer"),
        Err(err) => log_warn(&format!("agent.sock read failed: {err}")),
    }

    // Stop any live stream and child shells BEFORE tearing down the writer.
    stream_manager.shutdown().await;
    shell_manager.shutdown().await;

    let _ = stop_tx.send(()).await;
    writer_task.await.unwrap_or_else(|join_err| {
        log_warn(&format!("IPC writer task panicked: {join_err}"));
        mpsc::channel::<AgentIpcMessage>(1).1
    })
}

async fn read_loop(
    mut reader: tokio::net::unix::OwnedReadHalf,
    state: &Arc<AgentState>,
    out_tx: &mpsc::Sender<AgentIpcMessage>,
    stream_manager: &mut StreamManager,
    shell_manager: &mut ShellManager,
) -> anyhow::Result<()> {
    loop {
        let msg = read_frame(&mut reader).await?;
        dispatch(state, out_tx, stream_manager, shell_manager, msg).await?;
    }
}

/// Route one message from the daemon.
async fn dispatch(
    state: &Arc<AgentState>,
    out_tx: &mpsc::Sender<AgentIpcMessage>,
    stream_manager: &mut StreamManager,
    shell_manager: &mut ShellManager,
    msg: AgentIpcMessage,
) -> anyhow::Result<()> {
    // The preview service accepts only alerts and on-demand active-window viewing.
    if std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() == Ok("1")
        && !matches!(
            &msg,
            AgentIpcMessage::RulesUpdated(_)
                | AgentIpcMessage::StreamStop
                | AgentIpcMessage::StreamStart {
                    mode: sudoloco_protocol::StreamMode::ActiveWindow,
                    ..
                }
        )
    {
        return Ok(());
    }
    if std::env::var("SUDOLOCO_NOTIFICATIONS_ONLY").as_deref() == Ok("1")
        && !matches!(&msg, AgentIpcMessage::RulesUpdated(_))
    {
        return Ok(());
    }
    match msg {
        AgentIpcMessage::RulesUpdated(rules) => {
            log_info("rules updated by loco");
            #[cfg(target_os = "macos")]
            if state.rules().await != rules {
                stream_manager.stop();
            }
            state.set_rules(rules).await;
        }
        AgentIpcMessage::ContextRequest {
            request_id,
            screenshot_mode,
            blocklist,
        } => {
            // Screenshot capture can take a moment; keep the reader flowing.
            let state = Arc::clone(state);
            let out_tx = out_tx.clone();
            tokio::spawn(async move {
                handle_context_request(state, out_tx, request_id, screenshot_mode, blocklist).await;
            });
        }
        AgentIpcMessage::StreamStart {
            mode,
            max_fps,
            max_width,
            blocklist,
        } => {
            // The stream runs ONLY while a session is live; the manager
            // replaces any previous stream and stops it on StreamStop or
            // disconnect.
            let rules = state.rules().await;
            #[cfg(target_os = "macos")]
            if rules.screenshot_mode == ScreenshotMode::Off
                || (rules.screenshot_mode == ScreenshotMode::ActiveWindow
                    && mode == sudoloco_protocol::StreamMode::FullDisplay)
            {
                stream_manager.stop();
                let _ = out_tx.send(stream::blocked_stream_message()).await;
                return Ok(());
            }
            let cfg =
                stream::EffectiveConfig::resolve(mode, max_fps, max_width, &blocklist, &rules);
            let replacing = stream_manager.is_running();
            log_info(&format!(
                "live peek stream start ({}): mode {:?}, {} fps, max width {}",
                if replacing {
                    "replacing the active stream"
                } else {
                    "new"
                },
                cfg.mode,
                cfg.fps,
                cfg.max_width
            ));
            stream_manager.start(cfg, out_tx.clone());
        }
        AgentIpcMessage::StreamStop => {
            log_info("live peek stream stop requested");
            stream_manager.stop();
        }
        AgentIpcMessage::StreamInput { event } => {
            #[cfg(target_os = "macos")]
            if !stream_manager.is_running() {
                return Ok(());
            }
            // Input tools can block for their full timeout budget; keep the
            // reader flowing.
            let state = Arc::clone(state);
            let ticket = state.next_input_ticket();
            tokio::spawn(async move {
                stream::handle_stream_input_ticket(state, event, Some(ticket)).await;
            });
        }
        AgentIpcMessage::ShellOpen {
            session_id,
            cols,
            rows,
            command,
        } => {
            #[cfg(target_os = "macos")]
            if std::env::var("SUDOLOCO_ALLOW_SHELL").as_deref() != Ok("1") {
                let _ = out_tx
                    .send(AgentIpcMessage::ShellOutput {
                        session_id,
                        data_b64: String::new(),
                        exited: Some(126),
                    })
                    .await;
                return Ok(());
            }
            shell_manager.open(session_id, cols, rows, command, out_tx.clone());
        }
        AgentIpcMessage::ShellInput {
            session_id,
            data_b64,
        } => {
            shell_manager.send_input(&session_id, &data_b64).await;
        }
        AgentIpcMessage::ShellResize {
            session_id,
            cols,
            rows,
        } => {
            shell_manager.resize(&session_id, cols, rows);
        }
        AgentIpcMessage::ShellClose { session_id } => {
            shell_manager.close(&session_id);
        }
        AgentIpcMessage::NotificationEvent(_)
        | AgentIpcMessage::ContextResponse { .. }
        | AgentIpcMessage::VaultBridgeRequest { .. }
        | AgentIpcMessage::StreamFrame { .. }
        | AgentIpcMessage::StreamBlocked { .. }
        | AgentIpcMessage::ShellOutput { .. }
        | AgentIpcMessage::VaultBridgeResponse { .. } => {
            log_warn("unexpected message from loco (the agent sends these, never receives them)");
        }
    }
    Ok(())
}

/// Handle one `ContextRequest`: query Hyprland for active and visible windows,
/// enforce screenshot policy, maybe capture, and answer with a `ContextResponse`.
///
/// Blocked windows (deadbolt, 1password, keepassxc, bitwarden, gnome-keyring,
/// ...) answer `blocked_by_policy: true` with NO screenshot and NO window
/// context, so the blocked app's title cannot leak either.
pub async fn handle_context_request(
    state: Arc<AgentState>,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    request_id: String,
    requested: ScreenshotMode,
    blocklist: Vec<String>,
) {
    handle_context_request_with(
        state,
        out_tx,
        request_id,
        requested,
        blocklist,
        stream::query_window_snapshot,
    )
    .await;
}

/// Testable core of `handle_context_request` accepting an injectable window-snapshot provider.
pub async fn handle_context_request_with<P, F>(
    state: Arc<AgentState>,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    request_id: String,
    requested: ScreenshotMode,
    blocklist: Vec<String>,
    snapshot_provider: P,
) where
    P: Fn() -> F,
    F: std::future::Future<Output = anyhow::Result<stream::WindowSnapshot>>,
{
    let rules = state.rules().await;
    let snapshot = match snapshot_provider().await {
        Ok(snapshot) => snapshot,
        Err(err) => {
            log_warn(&format!("window snapshot query failed: {err}"));
            stream::WindowSnapshot::default()
        }
    };
    let mut decision =
        screenshot::decide_capture_snapshot(requested, &blocklist, &rules, &snapshot);
    if matches!(decision, CaptureDecision::BlockedByPolicy) {
        log_info("context request blocked by screenshot policy");
    }
    let capture = screenshot::capture(&decision);
    #[cfg(target_os = "macos")]
    let capture = crate::macos::WINDOW.scope(
        snapshot.active.as_ref().and_then(|w| w.workspace.clone()),
        capture,
    );
    let mut bytes = match capture.await {
        Ok(bytes) => bytes,
        Err(err) => {
            log_warn(&format!("screenshot capture failed: {err}"));
            None
        }
    };
    if bytes.is_some() {
        match snapshot_provider().await {
            Ok(after) => {
                let after_decision =
                    screenshot::decide_capture_snapshot(requested, &blocklist, &rules, &after);
                if after_decision != decision {
                    log_info("context request discarded: window visibility changed during capture");
                    decision = CaptureDecision::BlockedByPolicy;
                    bytes = None;
                }
            }
            Err(err) => {
                log_warn(&format!(
                    "window snapshot re-check failed after capture: {err}"
                ));
                decision = CaptureDecision::BlockedByPolicy;
                bytes = None;
            }
        }
    }
    let active = if matches!(decision, CaptureDecision::BlockedByPolicy) {
        None
    } else {
        snapshot.active
    };
    let response = context_response(request_id, &decision, active, bytes);
    if out_tx.send(response).await.is_err() {
        log_warn("context response dropped: IPC channel closed");
    }
}

/// Assemble the `ContextResponse`. Pure: unit-testable without Hyprland/grim.
pub fn context_response(
    request_id: String,
    decision: &CaptureDecision,
    win: Option<WindowContext>,
    screenshot: Option<Vec<u8>>,
) -> AgentIpcMessage {
    match decision {
        CaptureDecision::BlockedByPolicy => AgentIpcMessage::ContextResponse {
            request_id,
            // Withhold the window context too: the blocked window's title
            // may name vault items and must not leak to the remote device.
            active_window: None,
            screenshot_bytes_b64: None,
            blocked_by_policy: true,
        },
        _ => AgentIpcMessage::ContextResponse {
            request_id,
            active_window: win,
            screenshot_bytes_b64: screenshot.map(|bytes| B64.encode(bytes)),
            blocked_by_policy: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;

    use base64::engine::general_purpose::STANDARD as B64;

    use super::*;

    fn sample_window() -> WindowContext {
        WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: Some("1".into()),
            at: Some([10, 20]),
            size: Some([640, 480]),
        }
    }

    #[test]
    fn socket_path_defaults_and_env_override() {
        assert_eq!(
            socket_path_from_env(None),
            PathBuf::from(DEFAULT_SOCKET_PATH)
        );
        assert_eq!(
            socket_path_from_env(Some(OsStr::new(""))),
            PathBuf::from(DEFAULT_SOCKET_PATH)
        );
        assert_eq!(
            socket_path_from_env(Some(OsStr::new("/tmp/agent-test.sock"))),
            PathBuf::from("/tmp/agent-test.sock")
        );
        let from_string: Option<OsString> = Some("/tmp/other.sock".into());
        assert_eq!(
            socket_path_from_env(from_string.as_deref()),
            PathBuf::from("/tmp/other.sock")
        );

        assert_eq!(
            vault_socket_path_from_env(None),
            PathBuf::from(DEFAULT_VAULT_SOCKET_PATH)
        );
        assert_eq!(
            vault_socket_path_from_env(Some(OsStr::new("/tmp/vault-agent-test.sock"))),
            PathBuf::from("/tmp/vault-agent-test.sock")
        );
    }

    #[tokio::test]
    async fn frame_round_trip_all_message_kinds() {
        let messages = vec![
            AgentIpcMessage::NotificationEvent(sudoloco_protocol::DesktopNotification {
                icon_png: None,
                id: "n1".into(),
                host_id: "semac".into(),
                app_name: "Firefox".into(),
                summary: "s".into(),
                body: "b".into(),
                urgency: 1,
                priority: sudoloco_protocol::NotificationPriority::Normal,
                timestamp: 42,
                read: false,
            }),
            AgentIpcMessage::ContextRequest {
                request_id: "r1".into(),
                screenshot_mode: ScreenshotMode::ActiveWindow,
                blocklist: vec!["deadbolt".into()],
            },
            AgentIpcMessage::ContextResponse {
                request_id: "r1".into(),
                active_window: Some(sample_window()),
                screenshot_bytes_b64: Some(B64.encode([0xFF, 0xD8, 0x01])),
                blocked_by_policy: false,
            },
            AgentIpcMessage::RulesUpdated(sudoloco_protocol::NotificationRules::default()),
            AgentIpcMessage::StreamStart {
                mode: sudoloco_protocol::StreamMode::FullDisplay,
                max_fps: 15,
                max_width: 1280,
                blocklist: vec!["deadbolt".into()],
            },
            AgentIpcMessage::StreamStop,
            AgentIpcMessage::StreamFrame {
                seq: 7,
                ts_us: 1_700_000_123_456,
                width: 800,
                height: 600,
                keyframe: true,
                codec: "jpeg".into(),
                data_b64: B64.encode([0xFF, 0xD8, 0xFF]),
            },
            AgentIpcMessage::StreamBlocked {
                reason: "active_window_blocklist".into(),
            },
            AgentIpcMessage::StreamInput {
                event: sudoloco_protocol::InputEvent::KeyDown { key: "a".into() },
            },
        ];
        for msg in messages {
            let (mut client, mut server) = tokio::io::duplex(4096);
            let frame = encode_frame(&msg).unwrap();
            client.write_all(&frame).await.unwrap();
            let decoded = read_frame(&mut server).await.unwrap();
            assert_eq!(decoded, msg);
        }
    }

    #[tokio::test]
    async fn frame_header_is_little_endian_length() {
        let msg = AgentIpcMessage::ContextRequest {
            request_id: "r9".into(),
            screenshot_mode: ScreenshotMode::FullDisplay,
            blocklist: vec![],
        };
        let frame = encode_frame(&msg).unwrap();
        let json = serde_json::to_vec(&msg).unwrap();
        assert_eq!(&frame[..4], &(json.len() as u32).to_le_bytes());
        assert_eq!(&frame[4..], &json[..]);
    }

    #[tokio::test]
    async fn zero_length_frames_are_refused() {
        let (mut client, mut server) = tokio::io::duplex(64);
        client.write_all(&0u32.to_le_bytes()).await.unwrap();
        assert!(read_frame(&mut server).await.is_err());
    }

    #[tokio::test]
    async fn oversize_frames_are_refused_without_reading() {
        let (mut client, mut server) = tokio::io::duplex(64);
        client
            .write_all(&(MAX_FRAME_BYTES + 1).to_le_bytes())
            .await
            .unwrap();
        assert!(read_frame(&mut server).await.is_err());
    }

    #[tokio::test]
    async fn truncated_frame_body_is_an_error() {
        let (mut client, mut server) = tokio::io::duplex(64);
        let mut frame = 8u32.to_le_bytes().to_vec();
        // Claim 8 bytes of body but deliver only 7.
        frame.extend_from_slice(br#"{"type""#);
        assert_eq!(frame.len(), 4 + 7);
        client.write_all(&frame).await.unwrap();
        drop(client);
        assert!(read_frame(&mut server).await.is_err());
    }

    #[tokio::test]
    async fn garbage_frame_body_is_an_error() {
        let (mut client, mut server) = tokio::io::duplex(64);
        let mut frame = 7u32.to_le_bytes().to_vec();
        frame.extend_from_slice(b"not ok");
        frame.push(b'!');
        client.write_all(&frame).await.unwrap();
        drop(client);
        assert!(read_frame(&mut server).await.is_err());
    }

    #[test]
    fn context_response_blocked_withholds_window_and_screenshot() {
        let decision = CaptureDecision::BlockedByPolicy;
        let response = context_response(
            "req-1".into(),
            &decision,
            Some(sample_window()),
            Some(vec![1, 2, 3]),
        );
        match response {
            AgentIpcMessage::ContextResponse {
                request_id,
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
            } => {
                assert_eq!(request_id, "req-1");
                assert!(blocked_by_policy);
                assert_eq!(active_window, None);
                assert_eq!(screenshot_bytes_b64, None);
            }
            _ => panic!("expected ContextResponse"),
        }
    }

    #[test]
    fn context_response_normal_carries_window_and_b64_bytes() {
        for decision in [
            CaptureDecision::Off,
            CaptureDecision::ActiveWindow("10,20 640x480".into()),
            CaptureDecision::FullDisplay,
        ] {
            let bytes = vec![0xFF, 0xD8, 0x02, 0x03];
            let response = context_response(
                "req-2".into(),
                &decision,
                Some(sample_window()),
                Some(bytes.clone()),
            );
            match response {
                AgentIpcMessage::ContextResponse {
                    active_window,
                    screenshot_bytes_b64,
                    blocked_by_policy,
                    ..
                } => {
                    assert!(!blocked_by_policy);
                    assert_eq!(active_window, Some(sample_window()));
                    assert_eq!(
                        screenshot_bytes_b64.as_deref(),
                        Some(B64.encode(bytes).as_str())
                    );
                }
                _ => panic!("expected ContextResponse"),
            }
        }
    }

    #[test]
    fn context_response_without_screenshot_still_carries_window() {
        let decision = CaptureDecision::Off;
        let response = context_response("req-3".into(), &decision, Some(sample_window()), None);
        match response {
            AgentIpcMessage::ContextResponse {
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
                ..
            } => {
                assert!(!blocked_by_policy);
                assert_eq!(active_window, Some(sample_window()));
                assert_eq!(screenshot_bytes_b64, None);
            }
            _ => panic!("expected ContextResponse"),
        }
    }

    #[tokio::test]
    async fn context_request_blocks_unfocused_overlapping_secret_manager() {
        let state = Arc::new(AgentState::new());
        let (out_tx, mut out_rx) = mpsc::channel(4);
        let active = WindowContext {
            class_name: "ghostty".into(),
            title: "sudo pacman -Syu".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1280, 1440]),
        };
        let overlapping_secret = WindowContext {
            class_name: "1Password".into(),
            title: "Vault".into(),
            workspace: Some("1".into()),
            at: Some([200, 150]),
            size: Some([600, 400]),
        };
        let snapshot = stream::WindowSnapshot {
            active: Some(active.clone()),
            visible: Some(vec![active, overlapping_secret]),
        };

        handle_context_request_with(
            state,
            out_tx,
            "req-overlap".into(),
            ScreenshotMode::ActiveWindow,
            vec![],
            {
                let snapshot = snapshot.clone();
                move || std::future::ready(Ok(snapshot.clone()))
            },
        )
        .await;

        let msg = out_rx.recv().await.expect("expected ContextResponse");
        match msg {
            AgentIpcMessage::ContextResponse {
                request_id,
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
            } => {
                assert_eq!(request_id, "req-overlap");
                assert!(blocked_by_policy);
                assert_eq!(active_window, None);
                assert_eq!(screenshot_bytes_b64, None);
            }
            other => panic!("expected ContextResponse, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn context_request_blocks_floating_secret_panel_and_returns_no_image() {
        let state = Arc::new(AgentState::new());
        let mut rules = sudoloco_protocol::NotificationRules::default();
        rules.screenshot_mode = ScreenshotMode::FullDisplay;
        state.set_rules(rules).await;

        let (out_tx, mut out_rx) = mpsc::channel(4);
        let active = WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1280, 800]),
        };
        let floating_panel = WindowContext {
            class_name: "1Password".into(),
            title: "Unlock".into(),
            workspace: Some("1".into()),
            at: Some([420, 180]),
            size: Some([360, 240]),
        };
        let snapshot = stream::WindowSnapshot {
            active: Some(active.clone()),
            visible: Some(vec![active, floating_panel]),
        };

        handle_context_request_with(
            state,
            out_tx,
            "req-float".into(),
            ScreenshotMode::FullDisplay,
            vec![],
            {
                let snapshot = snapshot.clone();
                move || std::future::ready(Ok(snapshot.clone()))
            },
        )
        .await;

        let msg = out_rx.recv().await.expect("expected ContextResponse");
        match msg {
            AgentIpcMessage::ContextResponse {
                request_id,
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
            } => {
                assert_eq!(request_id, "req-float");
                assert!(blocked_by_policy);
                assert_eq!(active_window, None);
                assert_eq!(screenshot_bytes_b64, None);
            }
            other => panic!("expected ContextResponse, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn context_request_blocks_unfocused_visible_secret_manager_in_full_display() {
        let state = Arc::new(AgentState::new());
        let mut rules = sudoloco_protocol::NotificationRules::default();
        rules.screenshot_mode = ScreenshotMode::FullDisplay;
        state.set_rules(rules).await;

        let (out_tx, mut out_rx) = mpsc::channel(4);
        let active = WindowContext {
            class_name: "ghostty".into(),
            title: "sudo ls".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1000, 1000]),
        };
        let side_by_side_secret = WindowContext {
            class_name: "keepassxc".into(),
            title: "Passwords.kdbx".into(),
            workspace: Some("1".into()),
            at: Some([1000, 0]),
            size: Some([1000, 1000]),
        };
        let snapshot = stream::WindowSnapshot {
            active: Some(active.clone()),
            visible: Some(vec![active, side_by_side_secret]),
        };

        handle_context_request_with(
            state,
            out_tx,
            "req-full".into(),
            ScreenshotMode::FullDisplay,
            vec![],
            {
                let snapshot = snapshot.clone();
                move || std::future::ready(Ok(snapshot.clone()))
            },
        )
        .await;

        let msg = out_rx.recv().await.expect("expected ContextResponse");
        match msg {
            AgentIpcMessage::ContextResponse {
                request_id,
                active_window,
                screenshot_bytes_b64,
                blocked_by_policy,
            } => {
                assert_eq!(request_id, "req-full");
                assert!(blocked_by_policy);
                assert_eq!(active_window, None);
                assert_eq!(screenshot_bytes_b64, None);
            }
            other => panic!("expected ContextResponse, got {other:?}"),
        }
    }
}

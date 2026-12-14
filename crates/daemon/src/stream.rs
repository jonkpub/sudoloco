//! Phase 3 (`voxl` Live Peek): relaying screen streams between the iroh
//! plane and `agent.sock`.
//!
//! `IrohMessage::StreamStart` / `StreamStop` from a paired device become
//! `AgentIpcMessage::StreamStart` (carrying the CURRENT screenshot
//! blocklist, so the agent enforces it even mid-stream) / `StreamStop` on
//! the agent socket; the agent's `StreamFrame` captures flow back out over
//! the iroh connection of every device watching a stream.
//!
//! Remote input (`IrohMessage::StreamInput`) is forwarded to the agent ONLY
//! when `rules.allow_remote_input` is enabled — otherwise the event is
//! dropped and warned about, so a flipped toggle can never silently turn a
//! paired phone into a remote keyboard.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use sudo_touch_protocol::{AgentIpcMessage, InputEvent, IrohMessage, StreamMode};
use tracing::{debug, info, warn};

use crate::Ctx;

#[derive(Debug, Clone)]
pub struct StreamSession {
    pub mode: StreamMode,
    pub max_fps: u8,
    pub max_width: u16,
    pub started_at: Instant,
}

/// Active Live Peek viewers, keyed by authenticated peer NodeID (hex).
#[derive(Default)]
pub struct StreamSessions {
    inner: Mutex<HashMap<String, StreamSession>>,
}

impl StreamSessions {
    pub fn new() -> StreamSessions {
        StreamSessions::default()
    }

    fn snapshot(&self) -> Vec<(String, StreamSession)> {
        self.inner
            .lock()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }

    fn insert(&self, peer_hex: &str, session: StreamSession) {
        self.inner
            .lock()
            .unwrap()
            .insert(peer_hex.to_string(), session);
    }

    fn remove(&self, peer_hex: &str) -> bool {
        self.inner.lock().unwrap().remove(peer_hex).is_some()
    }

    fn is_empty(&self) -> bool {
        self.inner.lock().unwrap().is_empty()
    }
}

/// Relay `IrohMessage::StreamStart` from a paired peer to the desktop agent.
pub fn start(ctx: &Arc<Ctx>, peer_hex: &str, mode: StreamMode, max_fps: u8, max_width: u16) {
    ctx.stream.insert(
        peer_hex,
        StreamSession {
            mode,
            max_fps,
            max_width,
            started_at: Instant::now(),
        },
    );
    // The blocklist travels WITH the request so the agent re-checks the
    // active window on every frame, not just at stream start.
    let blocklist = ctx.rules().screenshot_blocklist;
    ctx.agent.broadcast(&AgentIpcMessage::StreamStart {
        mode,
        max_fps,
        max_width,
        blocklist,
    });
    info!(peer = %peer_hex, mode = ?mode, max_fps, "live peek stream started");
}

/// Relay `IrohMessage::StreamStop`; stops the agent capture when the last
/// viewer goes away.
pub fn stop(ctx: &Arc<Ctx>, peer_hex: &str) {
    let removed = ctx.stream.remove(peer_hex);
    if ctx.stream.is_empty() {
        ctx.agent.broadcast(&AgentIpcMessage::StreamStop);
    }
    if removed {
        info!(peer = %peer_hex, "live peek stream stopped");
    }
}

/// Forward one agent-captured frame to every active viewer over iroh.
///
/// Sessions whose peer is no longer connected are reaped (the device can
/// simply `StreamStart` again when it reconnects); the agent capture is
/// stopped when the last viewer disappears. Returns the number of peers the
/// frame was sent to.
#[allow(clippy::too_many_arguments)]
pub fn forward_frame(
    ctx: &Arc<Ctx>,
    seq: u64,
    ts_us: u64,
    width: u16,
    height: u16,
    keyframe: bool,
    codec: String,
    data_b64: String,
) -> usize {
    let viewers = ctx.stream.snapshot();
    if viewers.is_empty() {
        return 0;
    }
    let mut sent = 0;
    let mut dead: Vec<String> = Vec::new();
    for (peer_hex, _) in &viewers {
        let Some(conn) = ctx.stream_peers.find_by_hex(peer_hex) else {
            dead.push(peer_hex.clone());
            continue;
        };
        let msg = IrohMessage::StreamFrame {
            seq,
            ts_us,
            width,
            height,
            keyframe,
            codec: codec.clone(),
            data_b64: data_b64.clone(),
        };
        let peer_hex = peer_hex.clone();
        tokio::spawn(async move {
            match conn.open_bi().await {
                Ok((mut send, recv)) => {
                    if let Err(e) = crate::iroh_node::write_msg(&mut send, &msg).await {
                        debug!(peer = %peer_hex, "stream frame write failed: {e:#}");
                    }
                    let _ = send.finish();
                    drop(recv);
                }
                Err(e) => debug!(peer = %peer_hex, "stream frame open failed: {e:#}"),
            }
        });
        sent += 1;
    }
    let reaped = !dead.is_empty();
    for peer in &dead {
        ctx.stream.remove(peer);
    }
    if reaped && ctx.stream.is_empty() {
        ctx.agent.broadcast(&AgentIpcMessage::StreamStop);
    }
    sent
}

/// Do not disclose the name of a protected window to viewers.
pub fn notify_unavailable(ctx: &Arc<Ctx>) {
    for (peer, _) in ctx.stream.snapshot() {
        ctx.stream.remove(&peer);
        if let Some(conn) = ctx.stream_peers.find_by_hex(&peer) {
            tokio::spawn(async move {
                let _ = crate::iroh_node::send_to_peer(&conn, &IrohMessage::StreamUnavailable).await;
            });
        }
    }
}

/// Relay `IrohMessage::StreamInput` to the agent ONLY when
/// `rules.allow_remote_input` is enabled. Returns whether the event was
/// forwarded; otherwise it is dropped (and warned) here.
pub fn relay_input(ctx: &Arc<Ctx>, event: InputEvent) -> bool {
    let rules = ctx.rules();
    if !rules.allow_remote_input {
        warn!("dropped remote input event: allow_remote_input is disabled in the rules");
        return false;
    }
    ctx.agent.broadcast(&AgentIpcMessage::StreamInput { event });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    use std::path::PathBuf;
    use std::time::Duration;

    fn test_ctx(tag: &str, rules: sudo_touch_protocol::NotificationRules) -> (Arc<Ctx>, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "sudo-touchd-stream-{tag}-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = crate::state::State::new("semac").unwrap();
        state.rules = rules;
        let sock = dir.join("agent.sock");
        let cfg = crate::Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: sock.clone(),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        (crate::Ctx::new(&cfg, state).unwrap(), sock)
    }

    async fn wait_for_socket(sock: &std::path::Path) {
        for _ in 0..500 {
            if sock.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("agent socket never appeared at {}", sock.display());
    }

    /// Connect a fake agent and consume the initial RulesUpdated broadcast.
    async fn connect_fake_agent(
        sock: &std::path::Path,
    ) -> (
        tokio::net::unix::OwnedReadHalf,
        tokio::net::unix::OwnedWriteHalf,
    ) {
        let stream = tokio::net::UnixStream::connect(sock).await.unwrap();
        let (mut reader, write_half) = stream.into_split();
        let msg = crate::agent::read_frame(&mut reader).await.unwrap().unwrap();
        assert!(matches!(msg, AgentIpcMessage::RulesUpdated(_)));
        (reader, write_half)
    }

    async fn read_agent_msg(
        reader: &mut tokio::net::unix::OwnedReadHalf,
    ) -> Option<AgentIpcMessage> {
        match tokio::time::timeout(
            Duration::from_millis(300),
            crate::agent::read_frame(reader),
        )
        .await
        {
            Ok(Ok(Some(msg))) => Some(msg),
            _ => None,
        }
    }

    #[tokio::test]
    async fn stream_start_relays_blocklist_to_the_agent() {
        let rules = sudo_touch_protocol::NotificationRules::default();
        let blocklist = rules.screenshot_blocklist.clone();
        let (ctx, sock) = test_ctx("start", rules);
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;
        let (mut reader, _write) = connect_fake_agent(&sock).await;

        start(&ctx, &"ab".repeat(32), StreamMode::ActiveWindow, 8, 1280);

        let msg = read_agent_msg(&mut reader).await.expect("StreamStart must arrive");
        match msg {
            AgentIpcMessage::StreamStart { mode, max_fps, max_width, blocklist: sent } => {
                assert_eq!(mode, StreamMode::ActiveWindow);
                assert_eq!(max_fps, 8);
                assert_eq!(max_width, 1280);
                assert_eq!(sent, blocklist);
            }
            other => panic!("expected StreamStart, got {other:?}"),
        }
        server.abort();
    }

    #[tokio::test]
    async fn stream_stop_reaches_agent_only_after_last_viewer() {
        let (ctx, sock) = test_ctx("stop", sudo_touch_protocol::NotificationRules::default());
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;
        let (mut reader, _write) = connect_fake_agent(&sock).await;

        start(&ctx, &"ab".repeat(32), StreamMode::FullDisplay, 5, 800);
        start(&ctx, &"cd".repeat(32), StreamMode::FullDisplay, 5, 800);
        assert!(read_agent_msg(&mut reader).await.is_some());
        assert!(read_agent_msg(&mut reader).await.is_some());

        // First viewer leaving must NOT stop the capture...
        stop(&ctx, &"ab".repeat(32));
        assert!(
            read_agent_msg(&mut reader).await.is_none(),
            "StreamStop must wait for the last viewer"
        );
        // ...the last one does.
        stop(&ctx, &"cd".repeat(32));
        match read_agent_msg(&mut reader).await.expect("StreamStop must arrive") {
            AgentIpcMessage::StreamStop => {}
            other => panic!("expected StreamStop, got {other:?}"),
        }
        server.abort();
    }

    #[tokio::test]
    async fn stream_input_dropped_when_remote_input_disabled() {
        let rules = sudo_touch_protocol::NotificationRules {
            allow_remote_input: false,
            ..Default::default()
        };
        let (ctx, sock) = test_ctx("inputoff", rules);
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;
        let (mut reader, _write) = connect_fake_agent(&sock).await;

        let forwarded = relay_input(
            &ctx,
            InputEvent::KeyDown { key: "X".into() },
        );
        assert!(!forwarded, "input must be dropped when disabled");
        assert!(
            read_agent_msg(&mut reader).await.is_none(),
            "no StreamInput may reach the agent"
        );
        server.abort();
    }

    #[tokio::test]
    async fn stream_input_forwarded_when_remote_input_enabled() {
        let rules = sudo_touch_protocol::NotificationRules {
            allow_remote_input: true,
            ..Default::default()
        };
        let (ctx, sock) = test_ctx("inputon", rules);
        let serve_sock = sock.clone();
        let server = {
            let ctx = ctx.clone();
            tokio::spawn(async move { crate::agent::serve(ctx, &serve_sock).await })
        };
        wait_for_socket(&sock).await;
        let (mut reader, _write) = connect_fake_agent(&sock).await;

        assert!(relay_input(
            &ctx,
            InputEvent::PointerMove { x_norm: 0.5, y_norm: 0.25 },
        ));
        match read_agent_msg(&mut reader).await.expect("StreamInput must arrive") {
            AgentIpcMessage::StreamInput { event } => match event {
                InputEvent::PointerMove { x_norm, y_norm } => {
                    assert_eq!(x_norm, 0.5);
                    assert_eq!(y_norm, 0.25);
                }
                other => panic!("expected PointerMove, got {other:?}"),
            },
            other => panic!("expected StreamInput, got {other:?}"),
        }
        server.abort();
    }

    #[tokio::test]
    async fn frames_without_viewers_are_dropped() {
        let (ctx, _sock) = test_ctx("noviewer", sudo_touch_protocol::NotificationRules::default());
        assert_eq!(
            forward_frame(&ctx, 1, 2, 3, 4, true, "vp8".into(), B64.encode([9u8])),
            0
        );
        // A registered viewer whose peer is not connected is reaped, and the
        // frame is still not "sent" anywhere.
        start(&ctx, &"ef".repeat(32), StreamMode::ActiveWindow, 5, 640);
        assert_eq!(
            forward_frame(&ctx, 1, 2, 3, 4, true, "vp8".into(), B64.encode([9u8])),
            0
        );
        assert!(ctx.stream.is_empty());
    }

}

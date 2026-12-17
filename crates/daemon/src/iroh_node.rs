//! The direct device-auth, streaming, and vault planes over `iroh` QUIC.
//!
//! One persisted `iroh::Endpoint` serves three dedicated ALPNs mounted on its
//! `Router`:
//! - `/sudo-touch/auth/1`: pairing completion, live `sudo` challenges, Face ID
//!   WebAuthn assertions, `ContextFetch`, and `PeerTransfer*`.
//! - `/sudo-touch/stream/1`: `voxl`-style Live Peek frames & opt-in remote input
//!   (requires `can_stream`).
//! - `/sudo-touch/vault/1`: Deadbolt `VaultRpc`, gated by both `can_vault` AND
//!   a short-lived Face ID `VaultUnlock` session (never callable from Auth or
//!   Stream lanes).

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::anyhow;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use iroh::endpoint::{Connection, RecvStream, SendStream};
use iroh::protocol::{AcceptError, ProtocolHandler, Router};
use iroh::{Endpoint, EndpointId, SecretKey};
use rand::Rng;
use sudo_touch_protocol::{
    AgentIpcMessage, IROH_ALPN, IROH_ALPN_AUTH, IROH_ALPN_STREAM, IROH_ALPN_VAULT, IrohMessage,
    PeerCapabilities,
};
use tracing::{debug, info, warn};

use crate::state::PairedPeer;
use crate::{Ctx, VAULT_BRIDGE_TIMEOUT};

/// Isolated protocol lanes served on the host endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IrohLane {
    Auth,
    Stream,
    Vault,
}

/// Vault challenge lifetime before WebAuthn unlock must request a fresh one.
const VAULT_CHALLENGE_TTL: Duration = Duration::from_secs(60);

struct PendingVaultChallenge {
    challenge: [u8; 32],
    expires_at: Instant,
}

/// Manages single-use WebAuthn unlock challenges and TTL-bounded vault sessions
/// per pinned peer NodeID.
pub struct VaultSessions {
    ttl: Duration,
    inner: Mutex<VaultSessionMap>,
}

#[derive(Default)]
struct VaultSessionMap {
    challenges: HashMap<String, PendingVaultChallenge>,
    unlocked_until: HashMap<String, Instant>,
}

impl VaultSessions {
    pub fn new(ttl: Duration) -> VaultSessions {
        VaultSessions {
            ttl,
            inner: Mutex::new(VaultSessionMap::default()),
        }
    }

    pub fn ttl_secs(&self) -> u64 {
        self.ttl.as_secs().max(1)
    }

    /// Issue a fresh 32-byte single-use challenge for `peer_hex`.
    pub fn issue_challenge(&self, peer_hex: &str) -> [u8; 32] {
        let mut challenge = [0u8; 32];
        rand::thread_rng().fill(&mut challenge);
        let mut inner = self.inner.lock().unwrap();
        inner.challenges.insert(
            peer_hex.to_ascii_lowercase(),
            PendingVaultChallenge {
                challenge,
                expires_at: Instant::now() + VAULT_CHALLENGE_TTL,
            },
        );
        challenge
    }

    /// Consume the active challenge if present and unexpired.
    pub fn take_challenge(&self, peer_hex: &str) -> Option<[u8; 32]> {
        let key = peer_hex.to_ascii_lowercase();
        let mut inner = self.inner.lock().unwrap();
        let entry = inner.challenges.remove(&key)?;
        if Instant::now() > entry.expires_at {
            return None;
        }
        Some(entry.challenge)
    }

    /// Record a successful Face ID verification on `/sudo-touch/vault/1`,
    /// unlocking `VaultRpc` until `now + ttl`.
    pub fn mark_unlocked(&self, peer_hex: &str) -> u64 {
        let mut inner = self.inner.lock().unwrap();
        inner
            .unlocked_until
            .insert(peer_hex.to_ascii_lowercase(), Instant::now() + self.ttl);
        self.ttl_secs()
    }

    /// Remaining seconds for an active session (`0` when locked or expired).
    pub fn remaining_secs(&self, peer_hex: &str) -> u64 {
        let key = peer_hex.to_ascii_lowercase();
        let mut inner = self.inner.lock().unwrap();
        let Some(&deadline) = inner.unlocked_until.get(&key) else {
            return 0;
        };
        let now = Instant::now();
        if now >= deadline {
            inner.unlocked_until.remove(&key);
            return 0;
        }
        deadline.saturating_duration_since(now).as_secs().max(1)
    }

    pub fn is_unlocked(&self, peer_hex: &str) -> bool {
        self.remaining_secs(peer_hex) > 0
    }

    /// Immediately seal the vault session (on explicit `VaultLock` or disconnect).
    pub fn lock(&self, peer_hex: &str) {
        let key = peer_hex.to_ascii_lowercase();
        let mut inner = self.inner.lock().unwrap();
        inner.unlocked_until.remove(&key);
        inner.challenges.remove(&key);
    }
}

/// Phase 2: concurrent routed peer transfers kept in the routing table.
const MAX_ACTIVE_TRANSFERS: usize = 64;

/// Cap for a single JSON line on any stream.
const MAX_LINE_BYTES: usize = 1024 * 1024;

/// Live connections indexed by authenticated remote NodeID.
#[derive(Default)]
pub struct PeerRegistry {
    inner: Mutex<HashMap<EndpointId, Connection>>,
}

impl PeerRegistry {
    pub fn new() -> PeerRegistry {
        PeerRegistry::default()
    }

    pub fn insert(&self, id: EndpointId, conn: Connection) {
        self.inner.lock().unwrap().insert(id, conn);
    }

    pub fn remove(&self, id: &EndpointId) {
        self.inner.lock().unwrap().remove(id);
    }

    // A page reload can reconnect before the old connection finishes closing.
    fn remove_current(&self, id: &EndpointId, conn: &Connection) -> bool {
        let mut peers = self.inner.lock().unwrap();
        if peers.get(id).is_some_and(|c| c.stable_id() == conn.stable_id()) {
            peers.remove(id);
            return true;
        }
        false
    }

    pub fn is_connected(&self, id: &EndpointId) -> bool {
        self.inner.lock().unwrap().contains_key(id)
    }

    pub fn connected_count(&self) -> usize {
        self.inner.lock().unwrap().len()
    }

    /// (hex node id, connection) for live connections whose NodeID is paired.
    pub fn connected_paired(&self, paired_hex: &HashSet<String>) -> Vec<(String, Connection)> {
        self.inner
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, _)| paired_hex.contains(&id.to_string()))
            .map(|(id, conn)| (id.to_string(), conn.clone()))
            .collect()
    }

    pub fn has_connected_paired(&self, paired_hex: &HashSet<String>) -> bool {
        !self.connected_paired(paired_hex).is_empty()
    }

    /// Live connection for a peer's hex NodeID, if one exists.
    pub fn find_by_hex(&self, peer_hex: &str) -> Option<Connection> {
        let inner = self.inner.lock().unwrap();
        inner
            .iter()
            .find(|(id, _)| id.to_string() == peer_hex)
            .map(|(_, conn)| conn.clone())
    }
}

/// Routing state for one Brain-coordinated P2P transfer: which paired peer
/// offered it and which paired peer receives the chunks.
#[derive(Debug, Clone)]
pub struct TransferRoute {
    pub from_hex: String,
    pub to_hex: String,
}

/// Bounded table of transfers currently being relayed between paired peers.
#[derive(Default)]
pub struct TransferTable {
    inner: Mutex<HashMap<String, TransferRoute>>,
}

impl TransferTable {
    pub fn new() -> TransferTable {
        TransferTable::default()
    }

    /// Record a route; `false` when the table is full (offer dropped).
    pub fn insert(&self, transfer_id: &str, route: TransferRoute) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.len() >= MAX_ACTIVE_TRANSFERS && !inner.contains_key(transfer_id) {
            return false;
        }
        inner.insert(transfer_id.to_string(), route);
        true
    }

    pub fn get(&self, transfer_id: &str) -> Option<TransferRoute> {
        self.inner.lock().unwrap().get(transfer_id).cloned()
    }

    pub fn remove(&self, transfer_id: &str) -> Option<TransferRoute> {
        self.inner.lock().unwrap().remove(transfer_id)
    }

    pub fn len(&self) -> usize {
        self.inner.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// JSON-line framing helpers shared by every iroh stream.
pub async fn write_msg(send: &mut SendStream, msg: &IrohMessage) -> anyhow::Result<()> {
    let mut line = serde_json::to_string(msg)?;
    line.push('\n');
    send.write_all(line.as_bytes())
        .await
        .map_err(|e| anyhow!("write: {e}"))?;
    Ok(())
}

/// Read one newline-terminated JSON message. `Ok(None)` = stream finished.
pub async fn read_msg(recv: &mut RecvStream) -> anyhow::Result<Option<IrohMessage>> {
    let mut line = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        // Deliver any complete line already buffered.
        if let Some(pos) = line.iter().position(|&b| b == b'\n') {
            let msg_line: Vec<u8> = line.drain(..=pos).collect();
            let text = String::from_utf8_lossy(&msg_line[..msg_line.len() - 1]);
            let msg: IrohMessage = serde_json::from_str(text.trim())
                .map_err(|e| anyhow!("bad iroh message json: {e}"))?;
            return Ok(Some(msg));
        }
        if line.len() > MAX_LINE_BYTES {
            anyhow::bail!("iroh message exceeded {MAX_LINE_BYTES} bytes");
        }
        match recv.read(&mut chunk).await {
            Ok(Some(0)) => continue,
            Ok(Some(n)) => line.extend_from_slice(&chunk[..n]),
            Ok(None) => {
                if line.is_empty() {
                    return Ok(None);
                }
                // Peer finished without a trailing newline; try to parse.
                let text = String::from_utf8_lossy(&line);
                let msg: IrohMessage = serde_json::from_str(text.trim())
                    .map_err(|e| anyhow!("bad iroh message json: {e}"))?;
                return Ok(Some(msg));
            }
            Err(e) => return Err(anyhow!("read: {e}")),
        }
    }
}

/// Bind the host endpoint with the persisted secret (stable NodeID) and spawn
/// the router accepting all three isolated ALPN lanes (`/sudo-touch/auth/1`,
/// `/sudo-touch/stream/1`, `/sudo-touch/vault/1`).
pub async fn start_endpoint(ctx: &std::sync::Arc<Ctx>) -> anyhow::Result<(Endpoint, Router)> {
    let secret_bytes = ctx.state.lock().unwrap().iroh_secret_key()?;
    let secret = SecretKey::from_bytes(&secret_bytes);
    let endpoint = Endpoint::builder(iroh::endpoint::presets::N0)
        .secret_key(secret)
        .alpns(vec![
            IROH_ALPN_AUTH.to_vec(),
            IROH_ALPN_STREAM.to_vec(),
            IROH_ALPN_VAULT.to_vec(),
        ])
        .bind()
        .await
        .map_err(|e| anyhow!("iroh bind failed: {e:#}"))?;

    let router = Router::builder(endpoint.clone())
        .accept(
            IROH_ALPN_AUTH,
            LaneHandler { ctx: ctx.clone(), lane: IrohLane::Auth },
        )
        .accept(
            IROH_ALPN_STREAM,
            LaneHandler { ctx: ctx.clone(), lane: IrohLane::Stream },
        )
        .accept(
            IROH_ALPN_VAULT,
            LaneHandler { ctx: ctx.clone(), lane: IrohLane::Vault },
        )
        .spawn();

    let reporter = endpoint.clone();
    tokio::spawn(async move {
        reporter.online().await;
        debug!("iroh endpoint is online (3 lanes registered)");
    });

    Ok((endpoint, router))
}

/// Bind the host endpoint with the persisted secret and mount a single custom
/// handler on `IROH_ALPN_AUTH` (used by `vm-gate`).
pub async fn start_endpoint_with<P: ProtocolHandler>(
    ctx: &std::sync::Arc<Ctx>,
    handler: P,
) -> anyhow::Result<(Endpoint, Router)> {
    let secret_bytes = ctx.state.lock().unwrap().iroh_secret_key()?;
    let secret = SecretKey::from_bytes(&secret_bytes);
    let endpoint = Endpoint::builder(iroh::endpoint::presets::N0)
        .secret_key(secret)
        .alpns(vec![IROH_ALPN.to_vec()])
        .bind()
        .await
        .map_err(|e| anyhow!("iroh bind failed: {e:#}"))?;

    let router = Router::builder(endpoint.clone())
        .accept(IROH_ALPN, handler)
        .spawn();

    let reporter = endpoint.clone();
    tokio::spawn(async move {
        reporter.online().await;
        debug!("iroh endpoint is online (custom handler)");
    });

    Ok((endpoint, router))
}

/// Protocol handler bound to one specific [`IrohLane`].
pub struct LaneHandler {
    pub ctx: std::sync::Arc<Ctx>,
    pub lane: IrohLane,
}

impl std::fmt::Debug for LaneHandler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LaneHandler")
            .field("lane", &self.lane)
            .finish_non_exhaustive()
    }
}

impl ProtocolHandler for LaneHandler {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        let peer = connection.remote_id();
        let peer_hex = peer.to_string();
        match self.lane {
            IrohLane::Auth => {
                debug!(peer = %peer, "auth lane accepted");
                run_lane_connection(self.ctx.clone(), IrohLane::Auth, peer, connection).await;
            }
            IrohLane::Stream => {
                if !peer_has_cap(&self.ctx, &peer_hex, |c| c.can_stream) {
                    warn!(peer = %peer, "stream lane rejected: peer unpaired or lacks can_stream");
                    return Ok(());
                }
                debug!(peer = %peer, "stream lane accepted");
                run_lane_connection(self.ctx.clone(), IrohLane::Stream, peer, connection).await;
            }
            IrohLane::Vault => {
                if !peer_has_cap(&self.ctx, &peer_hex, |c| c.can_vault) {
                    warn!(peer = %peer, "vault lane rejected: peer unpaired or lacks can_vault");
                    return Ok(());
                }
                debug!(peer = %peer, "vault lane accepted");
                run_lane_connection(self.ctx.clone(), IrohLane::Vault, peer, connection).await;
            }
        }
        Ok(())
    }
}

/// Drop all per-peer resources. Called under the state lock after durable removal.
pub(crate) fn close_device(ctx: &std::sync::Arc<Ctx>, node: &str) {
    // The registries track the latest auth and stream connection only.
    // Also notify superseded connections and every vault lane.
    let _ = ctx.revocations.send(node.to_owned());
    for registry in [&ctx.peers, &ctx.stream_peers] {
        if let Some(c) = registry.find_by_hex(node) {
            c.close(0u32.into(), b"device revoked");
        }
    }
    ctx.vault_sessions.lock(node);
    ctx.transfers.inner.lock().unwrap()
        .retain(|_, route| route.from_hex != node && route.to_hex != node);
    stop_peer_sessions(ctx, node);
}

fn stop_peer_sessions(ctx: &std::sync::Arc<Ctx>, peer_hex: &str) {
    crate::stream::stop(ctx, peer_hex);
    let closed: Vec<String> = {
        let mut shells = ctx.shell_sessions.lock().unwrap();
        let owned = shells.iter().filter(|(_, owner)| *owner == peer_hex)
            .map(|(id, _)| id.clone()).collect::<Vec<_>>();
        for id in &owned { shells.remove(id); }
        owned
    };
    for session_id in closed {
        ctx.agent.route_shell(&AgentIpcMessage::ShellClose { session_id });
    }
}

/// Keep the connection in its lane registry while it lives, dispatch inbound
/// streams on that lane, and tear down lane state on disconnect.
async fn run_lane_connection(
    ctx: std::sync::Arc<Ctx>,
    lane: IrohLane,
    peer: EndpointId,
    conn: Connection,
) {
    let peer_hex = peer.to_string();
    let mut revoked = ctx.revocations.subscribe();
    if lane != IrohLane::Auth && !ctx.paired_node_ids().contains(&peer_hex) {
        conn.close(0u32.into(), b"unpaired");
        return;
    }
    match lane {
        IrohLane::Auth => {
            ctx.peers.insert(peer, conn.clone());
            crate::decision::broadcast_pending_requests(&ctx).await;
        }
        IrohLane::Stream => {
            ctx.stream_peers.insert(peer, conn.clone());
        }
        IrohLane::Vault => {}
    }

    let closed = conn.closed();
    let accept_loop = async {
        while let Ok((send, recv)) = conn.accept_bi().await {
            let ctx = ctx.clone();
            let peer_hex = peer_hex.clone();
            tokio::spawn(async move {
                if let Err(e) =
                    serve_inbound_lane_stream(ctx, lane, peer_hex, send, recv).await
                {
                    debug!("inbound {lane:?} stream ended: {e:#}");
                }
            });
        }
    };
    tokio::select! {
        _ = closed => {},
        _ = accept_loop => {},
        _ = async {
            while let Ok(node) = revoked.recv().await {
                if node == peer_hex { break; }
            }
        } => conn.close(0u32.into(), b"device revoked"),
    }

    match lane {
        IrohLane::Auth => { ctx.peers.remove_current(&peer, &conn); }
        IrohLane::Stream => {
            if !ctx.stream_peers.remove_current(&peer, &conn) { return; }
            stop_peer_sessions(&ctx, &peer_hex);
        }
        IrohLane::Vault => {
            ctx.vault_sessions.lock(&peer_hex);
        }
    }
    debug!("iroh {lane:?} peer {peer} disconnected");
}

/// Read messages from one auth-lane bi stream (used by `decision.rs`).
pub async fn serve_inbound_stream(
    ctx: std::sync::Arc<Ctx>,
    peer_hex: String,
    send: SendStream,
    recv: RecvStream,
) -> anyhow::Result<()> {
    serve_inbound_lane_stream(ctx, IrohLane::Auth, peer_hex, send, recv).await
}

/// Read messages from one bi stream on `lane` and answer each in place.
pub async fn serve_inbound_lane_stream(
    ctx: std::sync::Arc<Ctx>,
    lane: IrohLane,
    peer_hex: String,
    mut send: SendStream,
    mut recv: RecvStream,
) -> anyhow::Result<()> {
    let mut sink = ReplySink::Stream(&mut send);
    while let Some(msg) = read_msg(&mut recv).await? {
        handle_lane_message(&ctx, lane, &peer_hex, &mut sink, msg).await?;
    }
    let _ = send.finish();
    Ok(())
}

/// Where `handle_lane_message` writes replies: a live QUIC stream in
/// production or an in-memory buffer in tests.
enum ReplySink<'a> {
    Stream(&'a mut SendStream),
    #[cfg(test)]
    Buffer(&'a mut Vec<IrohMessage>),
}

impl ReplySink<'_> {
    async fn send(&mut self, msg: &IrohMessage) -> anyhow::Result<()> {
        match self {
            ReplySink::Stream(s) => write_msg(s, msg).await,
            #[cfg(test)]
            ReplySink::Buffer(buf) => {
                buf.push(msg.clone());
                Ok(())
            }
        }
    }
}

async fn handle_lane_message(
    ctx: &std::sync::Arc<Ctx>,
    lane: IrohLane,
    peer_hex: &str,
    sink: &mut ReplySink<'_>,
    msg: IrohMessage,
) -> anyhow::Result<()> {
    match msg {
        IrohMessage::Hello { peer_name, protocol_version } => {
            debug!(?lane, "hello from {peer_name} (protocol v{protocol_version})");
            if lane == IrohLane::Auth && can_receive_activity(ctx, peer_hex) {
                return sink.send(&host_status(ctx)).await;
            }
            Ok(())
        }
        IrohMessage::ChangeDelivery { change } => {
            if lane != IrohLane::Auth || !can_receive_activity(ctx, peer_hex) { return Ok(()); }
            let host = ctx.clone();
            let node = peer_hex.to_owned();
            // Program evaluation is bounded but CPU-bound. Keep it off the async scheduler.
            let policy = matches!(change, sudo_touch_protocol::DeliveryChange::Policy { .. });
            let result = tokio::task::spawn_blocking(move || host.change_delivery(&node, change))
                .await?;
            if !can_receive_activity(ctx, peer_hex) { return Ok(()); }
            let rules = match result {
                // No success response on validation, base, or persistence errors.
                // Give this still-paired editor the authoritative policy to reconcile.
                Err(_) if policy => return sink.send(&host_status(ctx)).await,
                other => Box::new(other?),
            };
            if policy {
                let snapshot = host_status(ctx);
                for (peer, conn) in ctx.connected_paired_conns() {
                    if peer == peer_hex || !can_receive_activity(ctx, &peer) { continue; }
                    let snapshot = snapshot.clone();
                    tokio::spawn(async move {
                        let _ = tokio::time::timeout(Duration::from_secs(4),
                            send_to_peer(&conn, &snapshot)).await;
                    });
                }
            }
            sink.send(&IrohMessage::DeliverySaved { rules }).await
        }
        IrohMessage::DeliverySaved { .. } => Ok(()),
        IrohMessage::DecisionPoll { ids } => {
            if lane != IrohLane::Auth || !can_receive_activity(ctx, peer_hex)
                || ids.is_empty() || ids.len() > 64 { return Ok(()); }
            let Some(worker) = &ctx.worker else { return Ok(()); };
            let mut audits = worker.recent::<sudo_touch_protocol::AuditRecord>("audit", &ctx.e2ee_key())
                .await.unwrap_or_default();
            let host = ctx.host_id();
            audits.retain(|a| a.request.host_id == host);
            // Include intervening records so a missed push cannot create a
            // permanent gap in the primary phone's chain.
            if !audits.iter().any(|a| ids.contains(&a.request.id)) { audits.clear(); }
            if can_receive_activity(ctx, peer_hex) {
                sink.send(&IrohMessage::FeedHistory { notifications: vec![], audits, next: None }).await?;
            }
            Ok(())
        }
        IrohMessage::FeedHistoryRequest | IrohMessage::EarlierActivity { .. } => {
            let cursors = match msg {
                IrohMessage::EarlierActivity { before_id, before_seq } => (Some(before_id), Some(before_seq)),
                _ => (None, None),
            };
            if lane != IrohLane::Auth || !can_receive_activity(ctx, peer_hex) { return Ok(()); }
            let Some(worker) = &ctx.worker else {
                // Direct mode delivers live events without a history store. A
                // missing reply would look like a network failure to the PWA.
                return sink.send(&IrohMessage::FeedHistory {
                    notifications: vec![], audits: vec![], next: None,
                }).await;
            };
            let key = ctx.e2ee_key();
            let (notifications, audits) = tokio::join!(
                worker.history_page::<sudo_touch_protocol::DesktopNotification>("notifications", &key, cursors.0),
                worker.history_page::<sudo_touch_protocol::AuditRecord>("audit", &key, cursors.1)
            );
            let host = ctx.host_id();
            let (mut notifications, id) = notifications?;
            let (mut audits, seq) = audits?;
            let next = (id != 0 || seq != 0).then_some((id, seq));
            notifications.retain(|n| n.host_id == host);
            audits.retain(|a| a.request.host_id == host);
            if can_receive_activity(ctx, peer_hex) {
                sink.send(&IrohMessage::FeedHistory { notifications, audits, next }).await?;
            }
            Ok(())
        }
        IrohMessage::FeedHistory { .. } => Ok(()),
        IrohMessage::Ping { ts } => sink.send(&IrohMessage::Pong { ts }).await,
        IrohMessage::Pong { ts } => {
            debug!(?lane, "pong {ts}");
            Ok(())
        }
        IrohMessage::PairComplete {
            pairing_token,
            device_name,
            peer_node_id,
            webauthn_cred_id,
            webauthn_pubkey_b64,
        } => {
            if lane != IrohLane::Auth {
                warn!(?lane, peer = %peer_hex, "pairing rejected outside auth lane");
                return Ok(());
            }
            match complete_pairing(
                ctx,
                peer_hex,
                pairing_token,
                device_name,
                peer_node_id,
                webauthn_cred_id,
                webauthn_pubkey_b64,
                |candidate| match crate::pairing::confirm_pairing_on_tty(candidate) {
                    Ok(confirmed) => confirmed,
                    Err(e) => {
                        warn!(
                            peer = %peer_hex,
                            "pairing denied because trusted host confirmation was unavailable: {e:#}"
                        );
                        false
                    }
                },
            ) {
                Some(ack) => sink.send(&ack).await,
                None => {
                    warn!("pairing rejected for {peer_hex}");
                    Ok(())
                }
            }
        }
        IrohMessage::ApproveWebAuthn { .. } | IrohMessage::ReplyRequest { .. } | IrohMessage::DenyRequest { .. } => {
            let request_id = match &msg {
                IrohMessage::ApproveWebAuthn { request_id, .. } => request_id.clone(),
                IrohMessage::ReplyRequest { request_id, .. } | IrohMessage::DenyRequest { request_id, .. } => request_id.clone(),
                _ => unreachable!(),
            };
            if lane != IrohLane::Auth {
                warn!(?lane, peer = %peer_hex, "verdict rejected outside auth lane");
                return sink
                    .send(&IrohMessage::DecisionResult {
                        request_id,
                        accepted: false,
                        message: "wrong lane: verdicts require /sudo-touch/auth/1".into(),
                    })
                    .await;
            }
            let (accepted, message) =
                crate::decision::apply_peer_verdict(ctx, peer_hex, &msg)
                    .unwrap_or_else(|e| (false, e.to_string()));
            if !accepted {
                debug!("verdict rejected: {message}");
            }
            sink.send(&IrohMessage::DecisionResult {
                request_id,
                accepted,
                message,
            })
            .await
        }
        // ---- Phase 2: Skip-R2 direct context + P2P transfers (Auth lane) ----
        IrohMessage::ContextFetch { request_id } => {
            if lane != IrohLane::Auth || !can_receive_activity(ctx, peer_hex) {
                debug!(?lane, peer = %peer_hex, "context fetch rejected");
                return Ok(());
            }
            serve_context_fetch(ctx, sink, &request_id).await
        }
        IrohMessage::PeerTransferOffer {
            transfer_id,
            from_node_id,
            to_node_id,
            filename,
            size_bytes,
            sha256,
        } => {
            if lane != IrohLane::Auth {
                return Ok(());
            }
            relay_transfer_offer(
                ctx,
                peer_hex,
                transfer_id,
                from_node_id,
                to_node_id,
                filename,
                size_bytes,
                sha256,
            )
            .await
        }
        IrohMessage::PeerTransferAccept { transfer_id } => {
            if lane != IrohLane::Auth {
                return Ok(());
            }
            relay_transfer_accept(ctx, peer_hex, transfer_id).await
        }
        IrohMessage::PeerTransferChunk { transfer_id, chunk_idx, total_chunks, data_b64 } => {
            if lane != IrohLane::Auth {
                return Ok(());
            }
            relay_transfer_chunk(ctx, peer_hex, transfer_id, chunk_idx, total_chunks, data_b64)
                .await
        }
        // ---- Phase 3: voxl Live Peek relay (Stream lane only + can_stream) ----
        IrohMessage::StreamStart { mode, max_fps, max_width } => {
            if lane != IrohLane::Stream || !peer_has_cap(ctx, peer_hex, |c| c.can_stream)
                || ctx.rules().screenshot_mode == sudo_touch_protocol::ScreenshotMode::Off
                || (std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() == Ok("1")
                    && mode != sudo_touch_protocol::StreamMode::ActiveWindow) {
                warn!(?lane, peer = %peer_hex, "stream start rejected");
                return sink.send(&IrohMessage::StreamUnavailable).await;
            }
            crate::stream::start(ctx, peer_hex, mode, max_fps, max_width);
            Ok(())
        }
        IrohMessage::StreamStop => {
            if lane == IrohLane::Stream {
                crate::stream::stop(ctx, peer_hex);
            }
            Ok(())
        }
        IrohMessage::StreamInput { event } => {
            if lane != IrohLane::Stream || !peer_has_cap(ctx, peer_hex, |c| c.can_stream) {
                warn!(?lane, peer = %peer_hex, "remote input rejected");
                return Ok(());
            }
            crate::stream::relay_input(ctx, event);
            Ok(())
        }
        // ---- Quick Shell / PTY relay (Stream lane only + can_stream + can_terminal) ----
        IrohMessage::ShellOpen { session_id, cols, rows, command } => {
            if lane != IrohLane::Stream
                || std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() == Ok("1")
                || !peer_has_cap(ctx, peer_hex, |c| c.can_stream && c.can_terminal)
            {
                warn!(?lane, peer = %peer_hex, session = %session_id, "shell open rejected");
                return sink
                    .send(&IrohMessage::ShellOutput {
                        session_id,
                        data_b64: String::new(),
                        exited: Some(126),
                    })
                    .await;
            }
            let inserted = {
                let mut shells = ctx.shell_sessions.lock().unwrap();
                if shells.len() >= 16 || shells.contains_key(&session_id)
                    || !ctx.agent.route_shell(&AgentIpcMessage::ShellOpen {
                        session_id: session_id.clone(), cols, rows, command,
                    })
                {
                    false
                } else {
                    shells.insert(session_id.clone(), peer_hex.to_string());
                    true
                }
            };
            if !inserted {
                return sink
                    .send(&IrohMessage::ShellOutput {
                        session_id,
                        data_b64: String::new(),
                        exited: Some(126),
                    })
                    .await;
            }
            Ok(())
        }
        IrohMessage::ShellInput { session_id, data_b64 } => {
            if lane != IrohLane::Stream || !owns_shell_session(ctx, &session_id, peer_hex) {
                return Ok(());
            }
            ctx.agent
                .route_shell(&AgentIpcMessage::ShellInput { session_id, data_b64 });
            Ok(())
        }
        IrohMessage::ShellResize { session_id, cols, rows } => {
            if lane != IrohLane::Stream || !owns_shell_session(ctx, &session_id, peer_hex) {
                return Ok(());
            }
            ctx.agent
                .route_shell(&AgentIpcMessage::ShellResize { session_id, cols, rows });
            Ok(())
        }
        IrohMessage::ShellClose { session_id } => {
            if lane == IrohLane::Stream && owns_shell_session(ctx, &session_id, peer_hex) {
                // Keep the owner until forward_shell_output relays the final
                // exit status. Delivery of the close command is not an exit.
                ctx.agent
                    .route_shell(&AgentIpcMessage::ShellClose { session_id });
            }
            Ok(())
        }
        // ---- Deadbolt Vault lane only + can_vault + Face ID TTL ----
        IrohMessage::VaultChallengeRequest => {
            if lane != IrohLane::Vault || !peer_has_cap(ctx, peer_hex, |c| c.can_vault) {
                return sink
                    .send(&IrohMessage::VaultSessionState {
                        unlocked: false,
                        expires_in_secs: 0,
                        message: "wrong lane or missing can_vault capability".into(),
                    })
                    .await;
            }
            let challenge = ctx.vault_sessions.issue_challenge(peer_hex);
            sink.send(&IrohMessage::VaultChallenge {
                challenge_b64: B64.encode(challenge),
                ttl_secs: ctx.vault_sessions.ttl_secs(),
            })
            .await
        }
        IrohMessage::VaultUnlock { .. } => {
            if lane != IrohLane::Vault || !peer_has_cap(ctx, peer_hex, |c| c.can_vault) {
                return sink
                    .send(&IrohMessage::VaultSessionState {
                        unlocked: false,
                        expires_in_secs: 0,
                        message: "wrong lane or missing can_vault capability".into(),
                    })
                    .await;
            }
            let (unlocked, expires_in_secs, message) = unlock_vault_session(ctx, peer_hex, &msg);
            sink.send(&IrohMessage::VaultSessionState {
                unlocked,
                expires_in_secs,
                message,
            })
            .await
        }
        IrohMessage::VaultLock => {
            if lane == IrohLane::Vault {
                ctx.vault_sessions.lock(peer_hex);
            }
            sink.send(&IrohMessage::VaultSessionState {
                unlocked: false,
                expires_in_secs: 0,
                message: "vault locked".into(),
            })
            .await
        }
        IrohMessage::VaultRpc { call_id, action, payload_json } => {
            if lane != IrohLane::Vault {
                return sink
                    .send(&IrohMessage::VaultRpcResult {
                        call_id,
                        ok: false,
                        payload_json: serde_json::json!({
                            "error": "wrong lane: use /sudo-touch/vault/1"
                        })
                        .to_string(),
                    })
                    .await;
            }
            if !peer_has_cap(ctx, peer_hex, |c| c.can_vault) {
                return sink
                    .send(&IrohMessage::VaultRpcResult {
                        call_id,
                        ok: false,
                        payload_json: serde_json::json!({
                            "error": "peer is not paired or lacks can_vault"
                        })
                        .to_string(),
                    })
                    .await;
            }
            if !ctx.vault_sessions.is_unlocked(peer_hex) {
                return sink
                    .send(&IrohMessage::VaultRpcResult {
                        call_id,
                        ok: false,
                        payload_json: serde_json::json!({
                            "error": "vault session locked: verify Face ID first"
                        })
                        .to_string(),
                    })
                    .await;
            }
            let (ok, payload) = ctx
                .agent
                .request_vault_bridge(&call_id, &action, &payload_json, VAULT_BRIDGE_TIMEOUT)
                .await;
            sink.send(&IrohMessage::VaultRpcResult {
                call_id,
                ok,
                payload_json: payload,
            })
            .await
        }
        // ---- Phase 4: VM teleport ----
        IrohMessage::VmTeleport { .. } | IrohMessage::VmResume { .. }
        | IrohMessage::VmReply { .. } => Ok(()),
        // Host-side or device-bound messages that make no sense inbound:
        IrohMessage::HostStatus { .. }
        | IrohMessage::HostNotification { .. }
        | IrohMessage::HostAudit { .. }
        | IrohMessage::PendingRequests { .. }
        | IrohMessage::DecisionResult { .. }
        | IrohMessage::VaultChallenge { .. }
        | IrohMessage::VaultSessionState { .. }
        | IrohMessage::VaultRpcResult { .. }
        | IrohMessage::PairAck { .. }
        | IrohMessage::ContextBlob { .. }
        | IrohMessage::StreamUnavailable
        | IrohMessage::StreamFrame { .. }
        | IrohMessage::ShellOutput { .. } => Ok(()),
    }
}

fn owns_shell_session(ctx: &std::sync::Arc<Ctx>, session_id: &str, peer_hex: &str) -> bool {
    ctx.shell_sessions
        .lock()
        .unwrap()
        .get(session_id)
        .is_some_and(|owner| owner == peer_hex)
}

/// Forward an agent-emitted `ShellOutput` chunk to its owning paired peer over
/// `/sudo-touch/stream/1`.
pub fn forward_shell_output(
    ctx: &std::sync::Arc<Ctx>,
    session_id: String,
    data_b64: String,
    exited: Option<i32>,
) {
    let owner = {
        let mut shells = ctx.shell_sessions.lock().unwrap();
        let owner = shells.get(&session_id).cloned();
        if exited.is_some() {
            shells.remove(&session_id);
        }
        owner
    };
    let Some(peer_hex) = owner else {
        return;
    };
    let Some(conn) = ctx.stream_peers.find_by_hex(&peer_hex) else {
        return;
    };
    let msg = IrohMessage::ShellOutput {
        session_id,
        data_b64,
        exited,
    };
    tokio::spawn(async move {
        let _ = send_to_peer(&conn, &msg).await;
    });
}

fn peer_has_cap(
    ctx: &std::sync::Arc<Ctx>,
    peer_hex: &str,
    pred: impl FnOnce(PeerCapabilities) -> bool,
) -> bool {
    let state = ctx.state.lock().unwrap();
    state
        .find_peer(peer_hex)
        .is_some_and(|peer| pred(peer.capabilities))
}

/// Verify a Face ID WebAuthn assertion against a peer's enrolled passkey and
/// single-use Vault challenge, unlocking `/sudo-touch/vault/1` for `DEFAULT_VAULT_TTL`.
fn unlock_vault_session(
    ctx: &std::sync::Arc<Ctx>,
    peer_hex: &str,
    msg: &IrohMessage,
) -> (bool, u64, String) {
    let Some(challenge) = ctx.vault_sessions.take_challenge(peer_hex) else {
        return (false, 0, "no active vault challenge; request a fresh one".into());
    };
    let peer = {
        let state = ctx.state.lock().unwrap();
        state.find_peer(peer_hex).cloned()
    };
    let Some(peer) = peer else {
        return (false, 0, "peer is not paired".into());
    };
    if !peer.capabilities.can_vault {
        return (false, 0, "peer lacks can_vault capability".into());
    }
    let Some(pubkey_b64) = peer.webauthn_pubkey_b64.as_deref() else {
        return (false, 0, "peer has no enrolled passkey".into());
    };
    let decoded = crate::webauthn::decode_assertion_fields(msg);
    let Ok((cred_id, auth_data, client_data, signature)) = decoded else {
        return (false, 0, "malformed WebAuthn assertion".into());
    };
    let Ok(pubkey) = crate::webauthn::parse_passkey_pubkey(pubkey_b64) else {
        return (false, 0, "invalid stored passkey public key".into());
    };
    if let Err(err) = crate::webauthn::verify_assertion(&crate::webauthn::AssertionChecks {
        pubkey: &pubkey,
        rp_id: &ctx.rp_id,
        expected_challenge: &challenge,
        expected_origin: ctx.expected_origin.as_deref(),
        expected_cred_id: peer.webauthn_cred_id.as_deref(),
        credential_id: cred_id,
        authenticator_data: &auth_data,
        client_data_json: &client_data,
        signature: &signature,
    }) {
        return (false, 0, format!("webauthn verification failed: {err}"));
    }
    let ttl = ctx.vault_sessions.mark_unlocked(peer_hex);
    info!(peer = %peer_hex, ttl_secs = ttl, "vault lane unlocked via Face ID");
    (true, ttl, format!("vault unlocked for {ttl}s"))
}

/// True when the connection's authenticated NodeID is pinned in the paired
/// peer table.
fn is_paired(ctx: &std::sync::Arc<Ctx>, peer_hex: &str) -> bool {
    let state = ctx.state.lock().unwrap();
    state.find_peer(peer_hex).is_some()
}

/// Serve `IrohMessage::ContextFetch`: stream the cached live screenshot for
/// a sudo request back over this same iroh stream as 64 KiB `ContextBlob`
/// chunks. Nothing ever touches the Worker/R2 on this path.
async fn serve_context_fetch(
    ctx: &std::sync::Arc<Ctx>,
    sink: &mut ReplySink<'_>,
    request_id: &str,
) -> anyhow::Result<()> {
    let Some(shot) = ctx
        .screens
        .get_by_request(request_id)
        .or_else(|| ctx.screens.get(request_id))
    else {
        debug!(request = %request_id, "context fetch miss: no cached screenshot");
        return Ok(());
    };
    let total_chunks = crate::screens::chunk_count(&shot.bytes);
    for (idx, chunk) in shot
        .bytes
        .chunks(crate::screens::CONTEXT_CHUNK_BYTES)
        .enumerate()
    {
        let msg = IrohMessage::ContextBlob {
            request_id: request_id.to_string(),
            mime: shot.mime.clone(),
            chunk_idx: idx as u32,
            total_chunks,
            data_b64: B64.encode(chunk),
        };
        sink.send(&msg).await?;
    }
    debug!(
        request = %request_id,
        chunks = total_chunks,
        "context fetch served straight from the live cache"
    );
    Ok(())
}

pub(crate) fn host_status(ctx: &Ctx) -> IrohMessage {
    IrohMessage::HostStatus {
        view_only: std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() == Ok("1"),
        armed: !ctx.disarmed(),
        rules: Box::new(ctx.rules()),
        phone_token: ctx.worker.as_ref().and_then(|_| std::env::var("SUDO_TOUCH_PHONE_TOKEN").ok()),
    }
}

pub(crate) fn can_receive_activity(ctx: &Ctx, peer: &str) -> bool {
    ctx.state.lock().unwrap().find_peer(peer).is_some_and(|p| p.capabilities.can_sudo)
}

pub(crate) fn publish_activity(ctx: &Ctx, msg: IrohMessage) {
    for (peer, conn) in ctx.connected_paired_conns() {
        if !can_receive_activity(ctx, &peer) { continue; }
        let msg = msg.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(4), send_to_peer(&conn, &msg)).await;
        });
    }
}

/// One-way push of a message to a connected peer over a fresh bi stream.
pub(crate) async fn send_to_peer(conn: &Connection, msg: &IrohMessage) -> anyhow::Result<()> {
    let (mut send, recv) = conn.open_bi().await?;
    write_msg(&mut send, msg).await?;
    let _ = send.finish();
    drop(recv);
    Ok(())
}

/// Relay a paired peer's transfer offer to the paired destination peer and
/// record the route. The host is the coordination point ("Brain") between
/// pinned NodeIDs — the bytes never transit the Worker.
#[allow(clippy::too_many_arguments)]
async fn relay_transfer_offer(
    ctx: &std::sync::Arc<Ctx>,
    from_peer_hex: &str,
    transfer_id: String,
    from_node_id: String,
    to_node_id: String,
    filename: String,
    size_bytes: u64,
    sha256: String,
) -> anyhow::Result<()> {
    if !is_paired(ctx, from_peer_hex) {
        warn!(peer = %from_peer_hex, "transfer offer from an unpaired peer: ignored");
        return Ok(());
    }
    // The claimed source must match the connection's authenticated NodeID.
    if !from_node_id.trim().eq_ignore_ascii_case(from_peer_hex) {
        warn!(
            peer = %from_peer_hex,
            claimed = %from_node_id,
            "transfer offer from_node_id mismatch: dropped"
        );
        return Ok(());
    }
    let to_hex = to_node_id.trim().to_ascii_lowercase();
    if to_hex.is_empty() || to_hex == from_peer_hex {
        debug!(transfer = %transfer_id, "transfer addressed to its own sender: ignored");
        return Ok(());
    }
    if !is_paired(ctx, &to_hex) {
        warn!(transfer = %transfer_id, target = %to_hex, "transfer target is not paired: dropped");
        return Ok(());
    }
    let Some(conn) = ctx.peers.find_by_hex(&to_hex) else {
        debug!(transfer = %transfer_id, target = %to_hex, "transfer target not connected: dropped");
        return Ok(());
    };
    if !ctx.transfers.insert(
        &transfer_id,
        TransferRoute {
            from_hex: from_peer_hex.to_string(),
            to_hex: to_hex.clone(),
        },
    ) {
        warn!(transfer = %transfer_id, "transfer table full: offer dropped");
        return Ok(());
    }
    info!(
        transfer = %transfer_id,
        to = %to_hex,
        filename = %filename,
        size_bytes,
        "relaying peer transfer offer to destination peer"
    );
    let offer = IrohMessage::PeerTransferOffer {
        transfer_id,
        from_node_id,
        to_node_id,
        filename,
        size_bytes,
        sha256,
    };
    // Best effort: a failed forward leaves the route to expire unused.
    if let Err(e) = send_to_peer(&conn, &offer).await {
        debug!("transfer offer forward failed: {e:#}");
    }
    Ok(())
}

/// Relay the destination peer's acceptance back to the offer's source.
async fn relay_transfer_accept(
    ctx: &std::sync::Arc<Ctx>,
    from_peer_hex: &str,
    transfer_id: String,
) -> anyhow::Result<()> {
    let Some(route) = ctx.transfers.get(&transfer_id) else {
        debug!(transfer = %transfer_id, "transfer accept for an unknown transfer: ignored");
        return Ok(());
    };
    if route.to_hex != from_peer_hex {
        warn!(transfer = %transfer_id, peer = %from_peer_hex, "transfer accept from a peer that is not the destination: ignored");
        return Ok(());
    }
    let Some(conn) = ctx.peers.find_by_hex(&route.from_hex) else {
        debug!(transfer = %transfer_id, "transfer source no longer connected: dropped");
        ctx.transfers.remove(&transfer_id);
        return Ok(());
    };
    debug!(transfer = %transfer_id, "relaying transfer accept to the source peer");
    let accept = IrohMessage::PeerTransferAccept { transfer_id };
    if let Err(e) = send_to_peer(&conn, &accept).await {
        debug!("transfer accept forward failed: {e:#}");
    }
    Ok(())
}

/// Relay one chunk from the source peer to the destination peer; completes
/// (and forgets) the route on the final chunk.
async fn relay_transfer_chunk(
    ctx: &std::sync::Arc<Ctx>,
    from_peer_hex: &str,
    transfer_id: String,
    chunk_idx: u32,
    total_chunks: u32,
    data_b64: String,
) -> anyhow::Result<()> {
    let Some(route) = ctx.transfers.get(&transfer_id) else {
        debug!(transfer = %transfer_id, "chunk for an unknown transfer: ignored");
        return Ok(());
    };
    if route.from_hex != from_peer_hex {
        warn!(transfer = %transfer_id, peer = %from_peer_hex, "transfer chunk from a peer that is not the source: ignored");
        return Ok(());
    }
    let Some(conn) = ctx.peers.find_by_hex(&route.to_hex) else {
        debug!(transfer = %transfer_id, "transfer destination no longer connected: dropped");
        ctx.transfers.remove(&transfer_id);
        return Ok(());
    };
    let chunk = IrohMessage::PeerTransferChunk {
        transfer_id: transfer_id.clone(),
        chunk_idx,
        total_chunks,
        data_b64,
    };
    if let Err(e) = send_to_peer(&conn, &chunk).await {
        debug!("transfer chunk forward failed: {e:#}");
    }
    // Final chunk: the transfer is complete, forget the route.
    if total_chunks > 0 && chunk_idx + 1 >= total_chunks {
        ctx.transfers.remove(&transfer_id);
        info!(transfer = %transfer_id, "peer transfer complete");
    }
    Ok(())
}

/// Validate and authorize a pairing attempt. The bearer token only permits a
/// candidate to request enrollment: the authenticated NodeID and canonical
/// passkey must also receive independent host confirmation before any state is
/// changed or the E2EE key is returned.
fn complete_pairing<F>(
    ctx: &std::sync::Arc<Ctx>,
    peer_hex: &str,
    pairing_token: String,
    device_name: String,
    peer_node_id: String,
    webauthn_cred_id: Option<String>,
    webauthn_pubkey_b64: Option<String>,
    confirm: F,
) -> Option<IrohMessage>
where
    F: FnOnce(&crate::pairing::PairingConfirmation) -> bool,
{
    {
        let state = ctx.state.lock().unwrap();
        let _guard = crate::state_lock(&ctx.state_path).ok()?;
        let current = crate::state::State::load(&ctx.state_path).ok()?;
        if current.host_id != state.host_id || !current.pairing_token_matches(&pairing_token) {
            warn!("pairing attempt with invalid token from {peer_hex}");
            return None;
        }
    }
    let claimed = peer_node_id.trim().to_ascii_lowercase();
    if claimed != peer_hex.to_ascii_lowercase() {
        warn!(
            "pairing NodeID mismatch: claimed {claimed}, connection authenticated {peer_hex}"
        );
        return None;
    }

    let credential_id = webauthn_cred_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 4096)?;
    let supplied_pubkey = webauthn_pubkey_b64
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 16 * 1024)?;
    let verifying_key = match crate::webauthn::parse_passkey_pubkey(supplied_pubkey) {
        Ok(key) => key,
        Err(e) => {
            warn!(peer = %peer_hex, "pairing rejected invalid passkey public key: {e:#}");
            return None;
        }
    };
    let sec1 = verifying_key.to_sec1_bytes();
    let public_key_xy = &sec1[1..];
    let candidate = crate::pairing::pairing_confirmation(&claimed, credential_id, public_key_xy);
    if !confirm(&candidate) {
        warn!(peer = %peer_hex, fingerprint = %candidate.fingerprint, "pairing not confirmed on host");
        return None;
    }

    // The confirmation can take human time. Re-check under both the memory and
    // disk locks so token rotation or a concurrent enrollment invalidates this attempt.
    let mut state = ctx.state.lock().unwrap();
    let _guard = crate::state_lock(&ctx.state_path).ok()?;
    let mut current = crate::state::State::load(&ctx.state_path).ok()?;
    if current.host_id != state.host_id || !current.pairing_token_matches(&pairing_token) {
        warn!(peer = %peer_hex, "pairing token changed before confirmation completed");
        return None;
    }

    let canonical_pubkey_b64 = B64.encode(public_key_xy);

    current.upsert_peer(PairedPeer {
        peer_node_id: claimed,
        device_name,
        webauthn_cred_id: Some(credential_id.to_string()),
        webauthn_pubkey_b64: Some(canonical_pubkey_b64),
        capabilities: PeerCapabilities::default(),
    });
    current.audit_seq = state.audit_seq;
    current.last_audit_hash.clone_from(&state.last_audit_hash);
    current.active_pairing_token = None;
    if let Err(e) = current.save(&ctx.state_path) {
        warn!("persisting newly paired peer failed: {e:#}");
        return None;
    }
    *state = current;
    let ack = IrohMessage::PairAck {
        host_id: state.host_id.clone(),
        hostname: state.hostname.clone(),
        e2ee_key_b64: state.e2ee_key_b64.clone(),
    };
    info!(
        peer = %peer_hex,
        fingerprint = %candidate.fingerprint,
        "device paired after host confirmation"
    );
    Some(ack)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_starts_empty() {
        let registry = PeerRegistry::new();
        let paired: HashSet<String> = ["aa".to_string()].into_iter().collect();

        assert!(!registry.has_connected_paired(&paired));
        assert_eq!(registry.connected_paired(&paired).len(), 0);
        assert_eq!(registry.connected_count(), 0);

        // Valid EndpointIds (SecretKey::generate gives guaranteed-valid keys).
        let id_a = SecretKey::generate().public();
        assert!(!registry.is_connected(&id_a));
    }

    #[test]
    fn pairing_completion_requires_exact_host_confirmed_peer_and_passkey() {
        use crate::state::State;
        use p256::ecdsa::SigningKey;
        let dir = std::env::temp_dir().join(format!("sudo-touchd-iroh-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");

        let mut state = State::new("semac").unwrap();
        let token = state.new_pairing_token();
        state.save(&path).unwrap();

        let ctx = {
            let cfg = crate::Config {
                pam_socket: dir.join("pam.sock"),
                agent_socket: dir.join("agent.sock"),
                data_dir: dir.clone(),
                worker_url: None,
                webauthn_rp_id: "localhost".into(),
                hostname_override: None,
                disarmed: false,
            };
            crate::Ctx::new(&cfg, state).unwrap()
        };

        let peer_hex = "ab".repeat(32);

        // Wrong token -> rejected, nothing enrolled.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            "wrong-token".into(),
            "phone".into(),
            peer_hex.clone(),
            None,
            None,
            |_| panic!("invalid token must not request confirmation"),
        )
        .is_none());

        // Right token but a spoofed NodeID claim -> rejected.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "phone".into(),
            "cd".repeat(32),
            None,
            None,
            |_| panic!("spoofed NodeID must not request confirmation"),
        )
        .is_none());
        assert!(ctx.state.lock().unwrap().paired_peers.is_empty());

        // A CLI-generated QR supersedes the daemon's original token.
        let mut disk = State::load(&path).unwrap();
        let fresh = disk.new_pairing_token();
        disk.save(&path).unwrap();
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token,
            "old".into(),
            peer_hex.clone(),
            None,
            None,
            |_| panic!("rotated token must not request confirmation"),
        )
        .is_none());
        let token = fresh;

        // A token and matching NodeID are not enough without a credential key.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "phone".into(),
            peer_hex.clone(),
            None,
            None,
            |_| panic!("missing passkey must not request confirmation"),
        )
        .is_none());

        // Arbitrary caller-selected bytes cannot become an enrolled passkey.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "phone".into(),
            peer_hex.clone(),
            Some("cred-9".into()),
            Some(B64.encode(b"not-a-p256-key")),
            |_| panic!("malformed passkey must not request confirmation"),
        )
        .is_none());

        let key = SigningKey::from_bytes((&[17u8; 32]).into()).unwrap();
        let point = key.verifying_key().to_sec1_bytes();
        let public_key_xy = point[1..].to_vec();
        let public_key_b64 = B64.encode(&public_key_xy);

        // A valid bearer and key still cannot mutate state without the exact
        // out-of-band host confirmation.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "unconfirmed phone".into(),
            peer_hex.clone(),
            Some("cred-9".into()),
            Some(public_key_b64.clone()),
            |candidate| {
                assert_eq!(candidate.peer_node_id, peer_hex);
                assert_eq!(candidate.fingerprint.len(), 64);
                false
            },
        )
        .is_none());
        assert!(ctx.state.lock().unwrap().paired_peers.is_empty());

        // Exact host confirmation -> PairAck carries host identity + E2EE key.
        let ack = complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "Jons iPhone".into(),
            peer_hex.clone(),
            Some("cred-9".into()),
            Some(public_key_b64.clone()),
            |candidate| {
                assert_eq!(
                    candidate.fingerprint,
                    sudo_touch_protocol::pairing_fingerprint(
                        &peer_hex,
                        "cred-9",
                        &public_key_xy,
                    )
                );
                true
            },
        )
        .expect("valid pairing must produce an ack");
        let IrohMessage::PairAck { host_id, hostname, e2ee_key_b64 } = ack else {
            panic!("expected PairAck");
        };
        let state = ctx.state.lock().unwrap();
        assert_eq!(host_id, state.host_id);
        assert_eq!(hostname, "semac");
        assert_eq!(e2ee_key_b64, state.e2ee_key_b64.clone());
        let stored = state.find_peer(&peer_hex).unwrap();
        assert_eq!(stored.device_name, "Jons iPhone");
        assert_eq!(stored.webauthn_cred_id.as_deref(), Some("cred-9"));

        // The enrolment survived to disk.
        drop(state);
        let reloaded = crate::state::State::load(&path).unwrap();
        assert!(reloaded.find_peer(&peer_hex).is_some());
        assert!(!reloaded.pairing_token_matches(&token));
        // A confirmed token is one-time; replay cannot reach confirmation or
        // obtain another PairAck.
        assert!(complete_pairing(
            &ctx,
            &peer_hex,
            token,
            "replay".into(),
            peer_hex.clone(),
            Some("cred-9".into()),
            Some(public_key_b64),
            |_| panic!("consumed token must not request confirmation"),
        )
        .is_none());
    }

    #[tokio::test]
    async fn lanes_isolate_verdicts_streams_and_vault_with_ttl() {
        use p256::ecdsa::signature::Signer;
        use p256::ecdsa::{Signature, SigningKey};
        use sha2::{Digest, Sha256};

        let dir = std::env::temp_dir().join(format!(
            "sudo-touchd-lanes-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let key = SigningKey::from_bytes((&[17u8; 32]).into()).unwrap();
        let verifying = key.verifying_key();
        let pt = verifying.to_sec1_point(false);
        let mut raw_xy = Vec::with_capacity(64);
        raw_xy.extend_from_slice(pt.x().unwrap());
        raw_xy.extend_from_slice(pt.y().unwrap());

        let peer_hex = "ab".repeat(32);
        let mut state = crate::state::State::new("workstation").unwrap();
        state.upsert_peer(PairedPeer {
            peer_node_id: peer_hex.clone(),
            device_name: "phone".into(),
            webauthn_cred_id: Some("cred-1".into()),
            webauthn_pubkey_b64: Some(B64.encode(raw_xy)),
            capabilities: PeerCapabilities::default(),
        });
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

        ctx.persist_state().unwrap();
        let before = ctx.rules();
        let msg = IrohMessage::ChangeDelivery { change: sudo_touch_protocol::DeliveryChange::App {
            name: "Mail".into(), rule: sudo_touch_protocol::AppRule::Priority,
        }};
        let mut replies = Vec::new();
        handle_lane_message(&ctx, IrohLane::Auth, "unknown", &mut ReplySink::Buffer(&mut replies), msg.clone()).await.unwrap();
        assert_eq!(ctx.rules(), before);
        handle_lane_message(&ctx, IrohLane::Auth, &peer_hex, &mut ReplySink::Buffer(&mut replies), msg).await.unwrap();
        let mut expected = before;
        expected.app_rules.insert("Mail".into(), sudo_touch_protocol::AppRule::Priority);
        assert_eq!(crate::state::State::load(&ctx.state_path).unwrap().rules, expected);
        assert!(matches!(replies.first(), Some(IrohMessage::DeliverySaved { .. })));

        let update = |expected: Option<String>, script: Option<String>| IrohMessage::ChangeDelivery {
            change: sudo_touch_protocol::DeliveryChange::Policy { expected, script },
        };
        let script = Some("function evaluateSudo(ctx) { return 'deny'; }".to_string());
        let mut ack = Vec::new();
        handle_lane_message(&ctx, IrohLane::Auth, "unknown", &mut ReplySink::Buffer(&mut ack),
            update(None, script.clone())).await.unwrap();
        assert!(ack.is_empty());
        let valid = ctx.state.lock().unwrap().find_peer(&peer_hex).unwrap().clone();
        for case in ["bad_key", "read_only", "no_passkey"] {
            let mut peer = valid.clone();
            match case {
                "bad_key" => peer.webauthn_pubkey_b64 = Some("invalid".into()),
                "read_only" => peer.capabilities.can_sudo = false,
                _ => peer.webauthn_cred_id = None,
            }
            ctx.state.lock().unwrap().upsert_peer(peer);
            let mut replies = vec![];
            handle_lane_message(&ctx, IrohLane::Auth, &peer_hex, &mut ReplySink::Buffer(&mut replies),
                update(None, script.clone())).await.unwrap();
            assert!(!replies.iter().any(|r| matches!(r, IrohMessage::DeliverySaved { .. })));
            assert_eq!(ctx.rules(), expected);
            assert_eq!(crate::state::State::load(&ctx.state_path).unwrap().rules, expected);
        }
        ctx.state.lock().unwrap().upsert_peer(valid);
        handle_lane_message(&ctx, IrohLane::Auth, &peer_hex, &mut ReplySink::Buffer(&mut ack),
            update(None, script.clone())).await.unwrap();
        assert!(matches!(ack.as_slice(), [IrohMessage::DeliverySaved { rules }] if rules.policy_script == script));
        for change in [
            update(None, None), // stale base
            update(script.clone(), Some("function evaluateSudo(c) { return 'allow'; }".into())),
        ] {
            let mut rejected = Vec::new();
            handle_lane_message(&ctx, IrohLane::Auth, &peer_hex,
                &mut ReplySink::Buffer(&mut rejected), change).await.unwrap();
            assert!(matches!(rejected.as_slice(),
                [IrohMessage::HostStatus { rules, .. }] if rules.policy_script == script));
        }
        assert_eq!(ack.len(), 1);
        assert_eq!(crate::state::State::load(&ctx.state_path).unwrap().rules.policy_script, script);
        handle_lane_message(&ctx, IrohLane::Auth, &peer_hex, &mut ReplySink::Buffer(&mut ack),
            update(script, None)).await.unwrap();
        assert_eq!(ctx.rules(), expected);

        // A direct-only host returns an empty page, exclusively on a paired auth lane.
        for (lane, peer, allowed) in [
            (IrohLane::Auth, peer_hex.as_str(), true),
            (IrohLane::Auth, "unknown", false),
            (IrohLane::Stream, peer_hex.as_str(), false),
        ] {
            let mut history = vec![];
            handle_lane_message(&ctx, lane, peer, &mut ReplySink::Buffer(&mut history),
                IrohMessage::FeedHistoryRequest).await.unwrap();
            if allowed {
                assert!(matches!(history.as_slice(),
                    [IrohMessage::FeedHistory { notifications, audits, next: None }]
                    if notifications.is_empty() && audits.is_empty()));
            } else {
                assert!(history.is_empty());
            }
        }

        // 1. VaultRpc on the Auth lane is strictly refused.
        let mut out = Vec::new();
        handle_lane_message(
            &ctx,
            IrohLane::Auth,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::VaultRpc {
                call_id: "c1".into(),
                action: "get".into(),
                payload_json: "{}".into(),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            &out[0],
            IrohMessage::VaultRpcResult { ok: false, payload_json, .. }
                if payload_json.contains("/sudo-touch/vault/1")
        ));

        // 2. Verdict on the Stream lane is strictly refused.
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Stream,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::DenyRequest {
                request_id: "req-1".into(),
                reason: None,
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            &out[0],
            IrohMessage::DecisionResult { accepted: false, message, .. }
                if message.contains("/sudo-touch/auth/1")
        ));

        // 3. VaultRpc on the Vault lane fails while locked.
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Vault,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::VaultRpc {
                call_id: "c2".into(),
                action: "get".into(),
                payload_json: "{}".into(),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            &out[0],
            IrohMessage::VaultRpcResult { ok: false, payload_json, .. }
                if payload_json.contains("locked")
        ));

        // 4. VaultChallengeRequest -> Face ID WebAuthn VaultUnlock -> unlocked session.
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Vault,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::VaultChallengeRequest,
        )
        .await
        .unwrap();
        let IrohMessage::VaultChallenge { challenge_b64, .. } = &out[0] else {
            panic!("expected VaultChallenge");
        };
        let challenge = B64.decode(challenge_b64).unwrap();
        let challenge_b64url = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&challenge);
        let client_json = serde_json::json!({
            "type": "webauthn.get",
            "challenge": challenge_b64url,
            "origin": "https://localhost",
        })
        .to_string();
        let rp_hash = Sha256::digest(b"localhost");
        let mut auth_data = Vec::new();
        auth_data.extend_from_slice(&rp_hash);
        auth_data.push(0x05); // UP | UV
        auth_data.extend_from_slice(&1u32.to_be_bytes());
        let client_hash = Sha256::digest(client_json.as_bytes());
        let mut signed = Vec::new();
        signed.extend_from_slice(&auth_data);
        signed.extend_from_slice(&client_hash);
        let sig: Signature = key.sign(&signed);

        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Vault,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::VaultUnlock {
                credential_id: "cred-1".into(),
                authenticator_data_b64: B64.encode(&auth_data),
                client_data_json_b64: B64.encode(client_json.as_bytes()),
                signature_b64: B64.encode(sig.to_der().as_bytes()),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            &out[0],
            IrohMessage::VaultSessionState { unlocked: true, expires_in_secs, .. }
                if *expires_in_secs > 0
        ));
        assert!(ctx.vault_sessions.is_unlocked(&peer_hex));

        // 5. VaultLock seals the session immediately.
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Vault,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::VaultLock,
        )
        .await
        .unwrap();
        assert!(!ctx.vault_sessions.is_unlocked(&peer_hex));
        assert!(matches!(
            &out[0],
            IrohMessage::VaultSessionState { unlocked: false, expires_in_secs: 0, .. }
        ));

        // 6. ShellOpen is rejected on Auth and Vault lanes, accepted on Stream lane.
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Auth,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::ShellOpen {
                session_id: "sh-auth".into(),
                cols: 80,
                rows: 24,
                command: Some("pwd".into()),
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            &out[0],
            IrohMessage::ShellOutput { exited: Some(126), .. }
        ));
        assert!(!ctx.shell_sessions.lock().unwrap().contains_key("sh-auth"));

        let (_agent, _messages) = ctx.agent.register();
        out.clear();
        handle_lane_message(
            &ctx,
            IrohLane::Stream,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::ShellOpen {
                session_id: "sh-stream".into(),
                cols: 80,
                rows: 24,
                command: Some("pwd".into()),
            },
        )
        .await
        .unwrap();
        assert!(out.is_empty());
        assert_eq!(
            ctx.shell_sessions
                .lock()
                .unwrap()
                .get("sh-stream")
                .map(String::as_str),
            Some(peer_hex.as_str())
        );
        handle_lane_message(
            &ctx,
            IrohLane::Stream,
            &peer_hex,
            &mut ReplySink::Buffer(&mut out),
            IrohMessage::ShellClose { session_id: "sh-stream".into() },
        ).await.unwrap();
        assert!(owns_shell_session(&ctx, "sh-stream", &peer_hex));
        forward_shell_output(&ctx, "sh-stream".into(), String::new(), Some(137));
        assert!(!owns_shell_session(&ctx, "sh-stream", &peer_hex));
    }
}

//! The direct device-auth plane: an iroh endpoint speaking ALPN `/sudo-touch/1`.
//!
//! All live traffic — pairing completion, sudo challenges, Face ID WebAuthn
//! assertions, vault RPCs — flows ONLY over these QUIC streams between
//! TLS-authenticated NodeIDs. A connection is only useful when its NodeID is
//! pinned in the state's paired-peer table (or presents the active pairing
//! token during `PairComplete`).

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use anyhow::anyhow;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use iroh::endpoint::{Connection, RecvStream, SendStream};
use iroh::protocol::{AcceptError, ProtocolHandler, Router};
use iroh::{Endpoint, EndpointId, SecretKey};
use sudo_touch_protocol::{IROH_ALPN, IrohMessage};
use tracing::{debug, info, warn};

use crate::state::PairedPeer;
use crate::{Ctx, VAULT_BRIDGE_TIMEOUT};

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
/// the router that accepts `/sudo-touch/1` connections with the standard
/// full-protocol handler.
pub async fn start_endpoint(ctx: &std::sync::Arc<Ctx>) -> anyhow::Result<(Endpoint, Router)> {
    start_endpoint_with(ctx, SudoTouchHandler { ctx: ctx.clone() }).await
}

/// Bind the host endpoint with the persisted secret (stable NodeID) and spawn
/// the router serving `/sudo-touch/1` with a custom handler (the vm-gate
/// subcommand mounts its own teleport/resume-only handler this way).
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

    // Log (without blocking) once the endpoint has contacted a relay.
    let reporter = endpoint.clone();
    tokio::spawn(async move {
        reporter.online().await;
        debug!("iroh endpoint is online (home relay contacted)");
    });

    Ok((endpoint, router))
}

/// Protocol handler registered for `IROH_ALPN`.
pub struct SudoTouchHandler {
    pub ctx: std::sync::Arc<Ctx>,
}

impl std::fmt::Debug for SudoTouchHandler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SudoTouchHandler").finish_non_exhaustive()
    }
}

impl ProtocolHandler for SudoTouchHandler {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        let peer = connection.remote_id();
        debug!("iroh connection accepted from {peer}");
        run_connection(self.ctx.clone(), peer, connection).await;
        Ok(())
    }
}

/// Keep the connection in the registry while it lives, route every inbound
/// stream through the shared message handler, and hand late joiners the
/// current pending sudo requests.
async fn run_connection(ctx: std::sync::Arc<Ctx>, peer: EndpointId, conn: Connection) {
    ctx.peers.insert(peer, conn.clone());
    // A device that connects while a sudo prompt is open must see it.
    crate::decision::broadcast_pending_requests(&ctx).await;

    let closed = conn.closed();
    let accept_loop = async {
        while let Ok((send, recv)) = conn.accept_bi().await {
            let ctx = ctx.clone();
            let peer_hex = peer.to_string();
            tokio::spawn(async move {
                if let Err(e) =
                    serve_inbound_stream(ctx, peer_hex, send, recv).await
                {
                    debug!("inbound iroh stream ended: {e:#}");
                }
            });
        }
    };
    tokio::select! {
        _ = closed => {},
        _ = accept_loop => {},
    }
    ctx.peers.remove(&peer);
    debug!("iroh peer {peer} disconnected");
}

/// Read messages from one bi stream and answer each in place.
pub async fn serve_inbound_stream(
    ctx: std::sync::Arc<Ctx>,
    peer_hex: String,
    mut send: SendStream,
    mut recv: RecvStream,
) -> anyhow::Result<()> {
    loop {
        let msg = match read_msg(&mut recv).await? {
            Some(msg) => msg,
            None => break,
        };
        handle_message(&ctx, &peer_hex, &mut send, msg).await?;
    }
    let _ = send.finish();
    Ok(())
}

async fn handle_message(
    ctx: &std::sync::Arc<Ctx>,
    peer_hex: &str,
    send: &mut SendStream,
    msg: IrohMessage,
) -> anyhow::Result<()> {
    match msg {
        IrohMessage::Hello { peer_name, protocol_version } => {
            debug!("hello from {peer_name} (protocol v{protocol_version})");
            Ok(())
        }
        IrohMessage::Ping { ts } => {
            write_msg(send, &IrohMessage::Pong { ts }).await
        }
        IrohMessage::Pong { ts } => {
            debug!("pong {ts}");
            Ok(())
        }
        IrohMessage::PairComplete {
            pairing_token,
            device_name,
            peer_node_id,
            webauthn_cred_id,
            webauthn_pubkey_b64,
        } => {
            match complete_pairing(
                ctx,
                peer_hex,
                pairing_token,
                device_name,
                peer_node_id,
                webauthn_cred_id,
                webauthn_pubkey_b64,
            ) {
                Some(ack) => write_msg(send, &ack).await,
                None => {
                    warn!("pairing rejected for {peer_hex}");
                    // No PairAck error variant exists on purpose: closing the
                    // stream without one IS the rejection signal.
                    Ok(())
                }
            }
        }
        IrohMessage::ApproveWebAuthn { .. } | IrohMessage::DenyRequest { .. } => {
            let request_id = match &msg {
                IrohMessage::ApproveWebAuthn { request_id, .. } => request_id.clone(),
                IrohMessage::DenyRequest { request_id } => request_id.clone(),
                _ => unreachable!(),
            };
            let (accepted, message) =
                crate::decision::apply_peer_verdict(ctx, peer_hex, &msg)
                    .unwrap_or_else(|e| (false, e.to_string()));
            if !accepted {
                debug!("verdict rejected: {message}");
            }
            write_msg(
                send,
                &IrohMessage::DecisionResult {
                    request_id,
                    accepted,
                    message,
                },
            )
            .await
        }
        IrohMessage::VaultRpc { call_id, action, payload_json } => {
            // Verified (paired) peers only; the agent may be absent. The
            // guard is scoped so the async block stays Send across awaits.
            let paired = {
                let state = ctx.state.lock().unwrap();
                state.find_peer(peer_hex).is_some()
            };
            if !paired {
                return write_msg(
                    send,
                    &IrohMessage::VaultRpcResult {
                        call_id,
                        ok: false,
                        payload_json: serde_json::json!({
                            "error": "peer is not paired"
                        })
                        .to_string(),
                    },
                )
                .await;
            }
            let (ok, payload) = ctx
                .agent
                .request_vault_bridge(&call_id, &action, &payload_json, VAULT_BRIDGE_TIMEOUT)
                .await;
            write_msg(
                send,
                &IrohMessage::VaultRpcResult { call_id, ok, payload_json: payload },
            )
            .await
        }
        // ---- Phase 2: Skip-R2 direct context + P2P transfers ----
        IrohMessage::ContextFetch { request_id } => {
            if !is_paired(ctx, peer_hex) {
                debug!(peer = %peer_hex, "context fetch from an unpaired peer: ignored");
                return Ok(());
            }
            serve_context_fetch(ctx, send, &request_id).await
        }
        IrohMessage::PeerTransferOffer {
            transfer_id,
            from_node_id,
            to_node_id,
            filename,
            size_bytes,
            sha256,
        } => {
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
            relay_transfer_accept(ctx, peer_hex, transfer_id).await
        }
        IrohMessage::PeerTransferChunk { transfer_id, chunk_idx, total_chunks, data_b64 } => {
            relay_transfer_chunk(ctx, peer_hex, transfer_id, chunk_idx, total_chunks, data_b64)
                .await
        }
        // ---- Phase 3: voxl Live Peek relay ----
        IrohMessage::StreamStart { mode, max_fps, max_width } => {
            if !is_paired(ctx, peer_hex) {
                warn!(peer = %peer_hex, "stream start from an unpaired peer: ignored");
                return Ok(());
            }
            crate::stream::start(ctx, peer_hex, mode, max_fps, max_width);
            Ok(())
        }
        IrohMessage::StreamStop => {
            crate::stream::stop(ctx, peer_hex);
            Ok(())
        }
        IrohMessage::StreamInput { event } => {
            if !is_paired(ctx, peer_hex) {
                warn!(peer = %peer_hex, "remote input from an unpaired peer: ignored");
                return Ok(());
            }
            // Drops (with a warning) unless rules.allow_remote_input is on.
            crate::stream::relay_input(ctx, event);
            Ok(())
        }
        // ---- Phase 4: VM teleport (only the host suspends gates; a resume
        // is consumed by the vm-gate handler, never by serve mode) ----
        IrohMessage::VmTeleport { .. } => {
            warn!("ignoring inbound vm teleport: only the host suspends gates");
            Ok(())
        }
        IrohMessage::VmResume { .. } => {
            debug!("ignoring inbound vm resume: no gate is suspended in serve mode");
            Ok(())
        }
        // Host-side or device-bound messages that make no sense inbound:
        IrohMessage::PendingRequests { .. }
        | IrohMessage::DecisionResult { .. }
        | IrohMessage::VaultRpcResult { .. }
        | IrohMessage::PairAck { .. }
        | IrohMessage::ContextBlob { .. }
        | IrohMessage::StreamFrame { .. } => Ok(()),
    }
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
    send: &mut SendStream,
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
        write_msg(send, &msg).await?;
    }
    debug!(
        request = %request_id,
        chunks = total_chunks,
        "context fetch served straight from the live cache"
    );
    Ok(())
}

/// One-way push of a message to a connected peer over a fresh bi stream.
async fn send_to_peer(conn: &Connection, msg: &IrohMessage) -> anyhow::Result<()> {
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

/// Validate a pairing attempt: the token must match the active one (constant
/// time) and the claimed NodeID must equal the connection's authenticated
/// NodeID. On success the peer is enrolled and a `PairAck` (with the E2EE key)
/// is returned; `None` rejects.
fn complete_pairing(
    ctx: &std::sync::Arc<Ctx>,
    peer_hex: &str,
    pairing_token: String,
    device_name: String,
    peer_node_id: String,
    webauthn_cred_id: Option<String>,
    webauthn_pubkey_b64: Option<String>,
) -> Option<IrohMessage> {
    let mut state = ctx.state.lock().unwrap();

    if !state.pairing_token_matches(&pairing_token) {
        warn!("pairing attempt with invalid token from {peer_hex}");
        return None;
    }
    let claimed = peer_node_id.trim().to_ascii_lowercase();
    if claimed != peer_hex.to_ascii_lowercase() {
        warn!(
            "pairing NodeID mismatch: claimed {claimed}, connection authenticated {peer_hex}"
        );
        return None;
    }

    state.upsert_peer(PairedPeer {
        peer_node_id: claimed,
        device_name,
        webauthn_cred_id,
        webauthn_pubkey_b64,
    });
    let ack = IrohMessage::PairAck {
        host_id: state.host_id.clone(),
        hostname: state.hostname.clone(),
        e2ee_key_b64: state.e2ee_key_b64.clone(),
    };
    if let Err(e) = state.save(&ctx.state_path) {
        warn!("persisting newly paired peer failed: {e:#}");
    }
    info!("device paired over iroh plane: {peer_hex}");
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
    fn pairing_completion_requires_matching_token_and_node() {
        use crate::state::State;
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
        )
        .is_none());
        assert!(ctx.state.lock().unwrap().paired_peers.is_empty());

        // Correct pairing -> PairAck carries host identity + E2EE key.
        let ack = complete_pairing(
            &ctx,
            &peer_hex,
            token.clone(),
            "Jons iPhone".into(),
            peer_hex.clone(),
            Some("cred-9".into()),
            Some("cHVia2V5".into()),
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
        // The token stays active so more devices can pair until reset.
        assert!(reloaded.pairing_token_matches(&token));
    }
}

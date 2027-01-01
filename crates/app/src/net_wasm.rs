//! The browser-side iroh client — the **direct device-auth plane**.
//!
//! Dials the paired host's *pinned* `NodeID` over QUIC (ALPN `/sudoloco/1`),
//! authenticated by NodeID, through n0 relays with hole punching. Nothing here
//! touches Cloudflare: every `sudo` challenge, WebAuthn assertion, pairing
//! handshake, Deadbolt vault RPC, pending-request screenshot fetch (`ContextFetch`),
//! Live Peek video stream, remote input, and VM gate resume transits only this
//! stream.
//!
//! Wire framing: one JSON [`IrohMessage`] per bidirectional stream. The sender
//! writes the frame and half-closes; the receiver reads to end and parses.
//! Host-initiated events (a new `sudo` challenge arriving, `ContextBlob` chunks,
//! `StreamFrame`s, `VmTeleport` gates) come in on streams the host opens over the
//! same connection, which this client accepts.
//!
//! Verified early in the build: `iroh` 1.7 (`default-features = false` +
//! `tls-ring`) and `rune` compile together cleanly on `wasm32-unknown-unknown`
//! with the pinned `wasm-bindgen 0.2.130` — the app's two `getrandom` versions
//! (0.2 `js` from the protocol crate, 0.4 `wasm_js` from iroh) coexist as
//! separate major versions with no conflict, so no bridge sub-crate is needed.

use std::cell::{Cell, RefCell};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use sudoloco_protocol::{
    IROH_ALPN_AUTH, IROH_ALPN_STREAM, IROH_ALPN_VAULT, InputEvent, IrohMessage, StreamMode,
    pairing_fingerprint,
};

use iroh::{Endpoint, EndpointAddr, endpoint::presets};

// Private builds can route every lane through a known relay without public lookup.
// The QR-pinned node identity is still verified by QUIC.
fn pinned_relay() -> Result<Option<iroh::RelayUrl>, String> {
    option_env!("SUDOLOCO_BROWSER_RELAY")
        .map(|url| url.parse().map_err(|_| "Invalid relay URL".to_string()))
        .transpose()
}

fn browser_endpoint() -> Result<iroh::endpoint::Builder, String> {
    Ok(match pinned_relay()? {
        Some(relay) => Endpoint::builder(presets::Minimal)
            .relay_mode(iroh::RelayMode::custom([relay])),
        None => Endpoint::builder(presets::N0),
    })
}

fn host_addr(id: iroh::EndpointId) -> Result<EndpointAddr, String> {
    let addr = EndpointAddr::new(id);
    Ok(match pinned_relay()? {
        Some(relay) => addr.with_relay_url(relay),
        None => addr,
    })
}
use iroh::endpoint::{Connection, PathId};

use crate::bridge;
use crate::state::{App, Link, PendingSudo, RequestKey, Response};

thread_local! {
    static VAULT_EPOCH: Cell<u64> = const { Cell::new(0) };
    /// The Remote Input opt-in, mirrored from the UI toggle so the net task can
    /// drop `StreamInput` commands without a state round trip. The JS canvas
    /// gates capture on the same flag; this is the second half of the defense.
    static PRIMARY_PEEK: Cell<Option<(u64, Option<usize>)>> = const { Cell::new(None) };
    static REMOTE_INPUT: Cell<bool> = const { Cell::new(false) };
    /// The cloneable handle the JS-exported `stream_input_event` forwards
    /// through (the live one also lives in `App::net`).
    static NET: RefCell<Option<NetHandle>> = const { RefCell::new(None) };
}

/// Commands the UI posts to the client task.
pub fn change_delivery(net: &NetHandle, change: sudoloco_protocol::DeliveryChange) -> bool {
    net.tx.send(Cmd::Delivery(change)).is_ok()
}

enum Cmd {
    Delivery(sudoloco_protocol::DeliveryChange),
    Approve { request_id: String, challenge_b64: String, message: Option<String> },
    Respond(RequestKey, Box<IrohMessage>),
    VaultUnlock(u64),
    VaultLock,
    Vault { action: String, payload: String, epoch:u64 },
    SecretApprove { request_id: String, challenge_b64: String },
    SecretDeny { request_id: String },
    SecretRevoke { lease_id: String },
    /// Phase 2: pull a pending request's screenshot straight over iroh auth lane.
    ContextFetch { request_id: String },
    /// Phase 3: the voxl Live Peek stream over `/sudoloco/stream/1`.
    StreamStart { epoch: u64, mode: StreamMode, max_fps: u8, max_width: u16 },
    StreamStop,
    StreamInput { epoch: u64, event: InputEvent },
    /// Quick Shell over `/sudoloco/stream/1`.
    ShellOpen { session_id: String, cols: u16, rows: u16, command: Option<String> },
    ShellControl { session_id: String, message: IrohMessage },
    ShellClose { session_id: String },
    /// Pairing completion over `/sudoloco/auth/1`.
    PairComplete {
        pairing_token: String,
        device_name: String,
        rp_id: String,
    },
    /// Phase 4: resume or abort a paused `psychoscript` VM gate.
    #[allow(dead_code)]
    VmApprove { vm_id: String, challenge_b64: String, reason: Option<String> },
    Ping,
}

/// A cloneable handle onto the spawned client task.
#[derive(Clone)]
pub struct NetHandle {
    tx: tokio::sync::mpsc::UnboundedSender<Cmd>,
}

/// Spawns the client that dials `node_id` and feeds events into the app.
///
/// Events land through [`rune::AppHandle::update`]; the state stays plain data.
pub fn connect(node_id: &str, app: rune::AppHandle<App>) -> NetHandle {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Cmd>();
    let node = node_id.to_string();

    let handle = NetHandle { tx };
    // The JS-exported `stream_input_event` forwards remote input through this
    // stashed clone (it cannot reach `App::net` from a free function).
    #[cfg(not(feature = "alpha"))]
    NET.with(|n| *n.borrow_mut() = Some(handle.clone()));
    wasm_bindgen_futures::spawn_local(async move {
        let mut receiver = rx;
        loop {
            if run(node.clone(), app.clone(), &mut receiver).await.is_ok() { break; }
            #[cfg(not(feature = "alpha"))]
            bridge::set_phone_token("", &node);
            app.update(move |s, tx| {
                s.pending.clear();
                #[cfg(not(feature = "alpha"))]
                {
                    bridge::cancel_release("");
                    s.pending_secrets.clear();
                    s.secret_leases.clear();
                    s.suspend_gates();
                    s.policy_saving = false;
                    s.fail_shells(None);
                    if s.stream.active && s.peek_secondary.is_none() {
                        s.end_stream(false);
                        s.stream.blocked_reason = Some("Computer disconnected. Retry once it reconnects.".into());
                    }
                }
                s.sync_app_badge();
                let lost_connection = !matches!(s.link, Link::Offline { .. });
                #[cfg(not(feature = "alpha"))]
                s.lock_vault();
                s.link = Link::Offline { fail_fast: s.rules.fail_fast_offline };
                if let Some(host) = s.hosts.first_mut() { host.link = s.link; }
                if lost_connection { s.show_toast("Reconnecting to host…"); }
                tx.instant();
            });
            bridge::sleep(3000.0).await;
            // Never replay an approval, vault or input command after disconnect.
            while receiver.try_recv().is_ok() {}
        }
    });
    handle
}

/// Each additional device has its own pinned identity and read-only event loop.
/// Never route a secondary connection into the selected device's command handler.
pub fn watch_host(node: String, app: rune::AppHandle<App>) {
    wasm_bindgen_futures::spawn_local(async move {
        loop {
            let _ = observe(&node, &app).await;
            let id = node.clone();
            app.update(move |s, tx| {
                s.other_requests.remove(&id);
                s.peek_sources.remove(&id);
                if s.stream.active && s.peek_secondary.as_ref() == Some(&id) {
                    s.end_stream(false);
                    s.stream.blocked_reason = Some("Computer disconnected. Retry once it reconnects.".into());
                }
                if let Some(h) = s.hosts.iter_mut().find(|h| h.node_id == id) {
                    h.link = Link::Offline { fail_fast: false };
                }
                s.sync_app_badge();
                tx.instant();
            });
            bridge::sleep(5000.0).await;
        }
    });
}

// One page at connection time. Older pages are fetched only on demand.
// Keep the reduced client within the auth frame budget. Full builds allow
// larger pages that also carry desktop notifications.
const HISTORY_FRAME_LIMIT: usize = if cfg!(feature = "alpha") { 1 << 20 } else { 8 << 20 };

fn history_pages(conn: Connection, app: rune::AppHandle<App>, node: String,
    secondary: Option<ed25519_dalek::VerifyingKey>) {
    wasm_bindgen_futures::spawn_local(async move {
        let (sender, mut clicks) = tokio::sync::mpsc::channel::<()>(1);
        let (refresh, mut pulls) = tokio::sync::mpsc::channel::<tokio::sync::oneshot::Sender<bool>>(1);
        let peer = node.clone();
        app.update(move |s, _| { s.inbox.latest.insert(peer, refresh); });
        let mut page = None;
        let mut done: Option<tokio::sync::oneshot::Sender<bool>> = None;
        let mut query = IrohMessage::FeedHistoryRequest;
        loop {
            let result = tokio::select! {
                _ = conn.closed() => break,
                _ = bridge::sleep(12000.0) => None,
                response = exchange(&conn, &query, HISTORY_FRAME_LIMIT) =>
                    response.ok().and_then(|bytes| serde_json::from_slice::<IrohMessage>(&bytes).ok()),
            };
            let source = node.clone();
            let load = sender.clone();
            if let Some(IrohMessage::FeedHistory { notifications, mut audits, next }) = result {
                let older = matches!(query, IrohMessage::EarlierActivity { .. });
                // Refresh the head without rewinding an existing pagination cursor.
                if done.is_none() || page.is_none() { page = next; }
                let has_earlier = page.is_some();
                audits.sort_by_key(|a| a.seq);
                #[cfg(feature = "alpha")]
                let page_conn = conn.clone();
                app.update(move |s, tx| {
                    if secondary.is_none() && s.host.node_id != source { return; }
                    #[cfg(feature = "alpha")]
                    {
                        if page_conn.close_reason().is_some() || secondary.is_some() || older
                            || has_earlier || !notifications.is_empty()
                        {
                            return;
                        }
                        s.accept_alpha_records(audits, true);
                        tx.instant();
                    }
                    #[cfg(not(feature = "alpha"))]
                    {
                        if has_earlier { s.inbox.earlier.insert(source.clone(), load); }
                        else { s.inbox.earlier.remove(&source); }
                        for mut notification in notifications {
                            notification.host_id = source.clone();
                            s.merge_feed(crate::state::FeedRow { notification, request_id: None, kind: crate::state::FeedKind::Notification });
                        }
                        for record in audits {
                            if secondary.is_none() && !older {
                                s.accept_audit(record);
                            } else if let Some(key) = secondary.or(s.audit_key)
                                && sudoloco_protocol::verify_chain(std::slice::from_ref(&record), &key).is_ok() {
                                if let Some(rows) = s.other_requests.get_mut(&source) {
                                    rows.retain(|r| r.0 != record.request.id);
                                }
                                s.record_outcome(&record, source.clone());
                            }
                        }
                        s.sync_app_badge();
                        tx.instant();
                    }
                });
                if let Some(reply) = done.take() { let _ = reply.send(true); }
            } else if let Some(reply) = done.take() {
                let _ = reply.send(false);
            } else {
                app.update(move |s, tx| {
                    #[cfg(feature = "alpha")]
                    {
                        let _ = (source, load);
                        s.show_toast("History unavailable. Tap History to retry.");
                    }
                    #[cfg(not(feature = "alpha"))]
                    {
                        s.inbox.earlier.insert(source, load);
                        s.show_toast("History unavailable. Tap Load earlier activity to retry.");
                    }
                    tx.instant();
                });
            }
            query = tokio::select! {
                _ = conn.closed() => break,
                Some(reply) = pulls.recv() => {
                    done = Some(reply);
                    IrohMessage::FeedHistoryRequest
                }
                _ = clicks.recv() => match page.clone() {
                    Some((before_id, before_seq)) => IrohMessage::EarlierActivity { before_id, before_seq },
                    None => IrohMessage::FeedHistoryRequest,
                },
            };
        }
    });
}

// Push is the fast path. Read encrypted history through the paired host only
// while a challenge is outstanding. An empty result never resolves a request.
fn poll_decisions(conn: Connection, app: rune::AppHandle<App>, node: String,
    secondary: Option<ed25519_dalek::VerifyingKey>) {
    wasm_bindgen_futures::spawn_local(async move {
        loop {
            tokio::select! {
                _ = conn.closed() => break,
                _ = bridge::sleep(4000.0) => {}
            }
            let (send, receive) = tokio::sync::oneshot::channel::<Vec<String>>();
            let source = node.clone();
            app.update(move |s, _| {
                let ids = if secondary.is_some() {
                    s.other_requests.get(&source).into_iter().flatten().take(64).map(|r| r.0.clone()).collect()
                } else if s.host.node_id == source {
                    s.pending.iter().take(64).map(|p| p.request.id.clone()).collect()
                } else { vec![] };
                let _ = send.send(ids);
            });
            let Ok(ids) = receive.await else { break };
            if ids.is_empty() { continue; }
            let poll = IrohMessage::DecisionPoll { ids };
            let bytes = tokio::select! {
                _ = bridge::sleep(5000.0) => continue,
                result = exchange(&conn, &poll, HISTORY_FRAME_LIMIT) => result,
            };
            let Ok(bytes) = bytes else { continue };
            let Ok(IrohMessage::FeedHistory { mut audits, notifications, next }) =
                serde_json::from_slice(&bytes) else { continue };
            if cfg!(feature = "alpha") && (next.is_some() || !notifications.is_empty()) { continue; }
            audits.sort_by_key(|a| a.seq);
            let source = node.clone();
            #[cfg(feature = "alpha")]
            let active = conn.clone();
            app.update(move |s, tx| {
                #[cfg(feature = "alpha")]
                if secondary.is_none() && s.host.node_id == source && active.close_reason().is_none() {
                    s.accept_alpha_records(audits, true);
                }
                #[cfg(not(feature = "alpha"))]
                for record in audits {
                    if let Some(key) = secondary {
                        if sudoloco_protocol::verify_chain(std::slice::from_ref(&record), &key).is_err() { continue; }
                        if let Some(rows) = s.other_requests.get_mut(&source) {
                            rows.retain(|r| r.0 != record.request.id);
                        }
                        s.record_outcome(&record, source.clone());
                    } else if s.host.node_id == source { s.accept_audit(record); }
                }
                s.sync_app_badge();
                tx.instant();
            });
        }
    });
}

async fn observe(node: &str, app: &rune::AppHandle<App>) -> Result<(), String> {
    let id = node.parse().map_err(|_| "Invalid node")?;
    let key = parse_audit_key(&bridge::audit_key(node).map_err(|_| "Missing key")?)?;
    let seed = bridge::device_seed(node).map_err(|_| "Missing identity")?;
    let endpoint = browser_endpoint()?.secret_key(device_key(&seed)?)
        .bind().await.map_err(|_| "Endpoint unavailable")?;
    let conn = endpoint.connect(host_addr(id)?, IROH_ALPN_AUTH).await.map_err(|_| "Offline")?;
    let hello = IrohMessage::Hello { peer_name: "sudoLoco activity".into(), protocol_version: 1 };
    if !matches!(request(&conn, &hello).await?, Some(IrohMessage::HostStatus { .. })) {
        return Err("Unpaired".into());
    }
    let name = node.to_owned();
    let rtt_ms = conn.rtt(PathId::ZERO).map(|d| d.as_millis() as u32).unwrap_or_default();
    app.update(move |s, tx| {
        s.peek_sources.insert(name.clone(), endpoint);
        s.record_beat(&name, bridge::now_fractional());
        if let Some(h) = s.hosts.iter_mut().find(|h| h.node_id == name) {
            h.link = Link::Direct { rtt_ms };
        }
        tx.instant();
    });
    poll_decisions(conn.clone(), app.clone(), node.to_owned(), Some(key));
    history_pages(conn.clone(), app.clone(), node.to_owned(), Some(key));
    loop {
        let (mut send, mut recv) = tokio::select! {
            stream = conn.accept_bi() => stream.map_err(|_| "Closed")?,
            _ = bridge::sleep(10000.0) => {
                let ping = IrohMessage::Ping { ts: bridge::now_secs() };
                let reply = tokio::select! {
                    result = request(&conn, &ping) => result?,
                    _ = bridge::sleep(6000.0) => return Err("Host timed out".into()),
                };
                if !matches!(reply, Some(IrohMessage::Pong { .. })) { return Err("Missing pong".into()); }
                let source = node.to_owned();
                let rtt = conn.rtt(PathId::ZERO).map(|d| d.as_millis() as u32);
                app.update(move |s, tx| {
                    s.record_beat(&source, bridge::now_fractional());
                    if let (Some(h), Some(rtt_ms)) = (s.hosts.iter_mut().find(|h| h.node_id == source), rtt) {
                        h.link = Link::Direct { rtt_ms };
                    }
                    tx.instant();
                });
                continue;
            }
        };
        let _ = send.finish();
        let bytes = recv.read_to_end(1 << 20).await.map_err(|_| "Read failed")?;
        let Ok(msg) = serde_json::from_slice::<IrohMessage>(&bytes) else { continue; };
        let source = node.to_owned();
        app.update(move |s, tx| {
            s.record_beat(&source, bridge::now_fractional());
            let (notes, records) = match msg {
                IrohMessage::PendingRequests { requests } => {
                    let now = bridge::now_secs();
                    s.other_requests.insert(source.clone(), requests.into_iter()
                        .filter(|r| r.expires_at > now).map(|r| (r.id, r.command, r.expires_at)).collect());
                    (vec![], vec![])
                }
                IrohMessage::HostNotification { notification } => (vec![notification], vec![]),
                IrohMessage::HostAudit { record } => (vec![], vec![*record]),
                _ => return,
            };
            for mut notification in notes {
                notification.host_id = source.clone();
                s.merge_feed(crate::state::FeedRow { notification, request_id: None, kind: crate::state::FeedKind::Notification });
            }
            for record in records {
                if sudoloco_protocol::verify_chain(std::slice::from_ref(&record), &key).is_err() { continue; }
                if let Some(rows) = s.other_requests.get_mut(&source) {
                    rows.retain(|r| r.0 != record.request.id);
                }
                s.record_outcome(&record, source.clone());
            }
            s.sync_app_badge();
            tx.instant();
        });
    }
}

async fn run(
    node_id: String,
    app: rune::AppHandle<App>,
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<Cmd>,
) -> Result<(), String> {
    let endpoint_id: iroh::EndpointId = node_id
        .parse()
        .map_err(|e| format!("invalid pinned NodeID {node_id:?}: {e}"))?;

    // Advertise only the protocols used by this build.
    let seed = bridge::device_seed(&node_id).map_err(|_| "Device identity unavailable")?;
    let endpoint = browser_endpoint()?
        .secret_key(device_key(&seed)?)
        .alpns(vec![
            IROH_ALPN_AUTH.to_vec(),
            #[cfg(not(feature = "alpha"))]
            IROH_ALPN_STREAM.to_vec(),
            #[cfg(not(feature = "alpha"))]
            IROH_ALPN_VAULT.to_vec(),
        ])
        .bind()
        .await
        .map_err(|e| format!("endpoint bind failed: {e}"))?;

    let auth_conn = endpoint
        .connect(host_addr(endpoint_id)?, IROH_ALPN_AUTH)
        .await
        .map_err(|e| format!("auth lane dial failed: {e}"))?;

    let audit_key = parse_audit_key(&bridge::audit_key(&node_id).map_err(|_| "Missing audit key")?)?;
    app.update(move |s, _| s.audit_key = Some(audit_key));

    // Handshake: identify ourselves on the auth lane.
    let hello = IrohMessage::Hello { peer_name: "sudoloco PWA".into(), protocol_version: 1 };
    match request(&auth_conn, &hello).await? {
        Some(status @ IrohMessage::HostStatus { .. }) => {
            publish_link(&auth_conn, &app);
            apply_event(&app, &auth_conn, status);
        }
        _ => return Err("Host did not confirm pairing. Check host version or pair again.".into()),
    }

    // Host-pushed events (new sudo challenges, ContextBlob, VmTeleport) arrive on auth_conn.
    wasm_bindgen_futures::spawn_local(accept_loop(auth_conn.clone(), app.clone(), true));

    poll_decisions(auth_conn.clone(), app.clone(), node_id.clone(), None);
    history_pages(auth_conn.clone(), app.clone(), node_id.clone(), None);
    let mut stream_conn: Option<Connection> = None;
    let mut vault_conn: Option<Connection> = None;
    // Keep `/sudoloco/vault/1` open so secret-release prompts arrive even while
    // the vault session itself is sealed. Phone-side Deadbolt reads still
    // require a Face ID vault unlock.
    #[cfg(not(feature = "alpha"))]
    if let Ok(conn) = endpoint.connect(host_addr(endpoint_id)?, IROH_ALPN_VAULT).await {
        wasm_bindgen_futures::spawn_local(vault_accept_loop(conn.clone(), app.clone()));
        if let Ok(Some(msg)) = request(&conn, &IrohMessage::SecretLeaseListRequest).await {
            apply_event(&app, &conn, msg);
        }
        vault_conn = Some(conn);
    }

    // UI commands routed strictly to their dedicated ALPN lane.
    let mut last_ping = bridge::now_secs();
    loop {
        let cmd = tokio::select! {
            _ = auth_conn.closed() => return Err("Disconnected".into()),
            _ = bridge::sleep(5000.0) => {
                let now = bridge::now_secs();
                if now.saturating_sub(last_ping) >= 10 {
                    last_ping = now;
                    // Refresh arm state even when the connection stays open.
                    #[cfg(feature = "alpha")]
                    let ping = hello.clone();
                    #[cfg(not(feature = "alpha"))]
                    let ping = IrohMessage::Ping { ts: now };
                    tokio::select! {
                        result = request(&auth_conn, &ping) => {
                            match result? {
                                #[cfg(feature = "alpha")]
                                Some(status @ IrohMessage::HostStatus { .. }) => {
                                    publish_link(&auth_conn, &app);
                                    apply_event(&app, &auth_conn, status);
                                }
                                #[cfg(feature = "alpha")]
                                _ => return Err("Host no longer confirms this pairing".into()),
                                #[cfg(not(feature = "alpha"))]
                                Some(IrohMessage::Pong { .. }) => publish_link(&auth_conn, &app),
                                #[cfg(not(feature = "alpha"))]
                                _ => {}
                            }
                        }
                        _ = bridge::sleep(6000.0) => return Err("Host timed out".into()),
                    }
                }
                continue;
            }
            cmd = rx.recv() => match cmd { Some(c) => c, None => break },
        };
        #[cfg(feature = "alpha")]
        if !match &cmd {
            Cmd::Ping | Cmd::Approve { .. } => true,
            Cmd::Respond(RequestKey::Sudo(id), msg) => matches!(
                msg.as_ref(),
                IrohMessage::ReplyRequest { request_id, .. }
                    | IrohMessage::DenyRequest { request_id, .. } if request_id == id
            ),
            _ => false,
        } {
            continue;
        }
        match cmd {
            Cmd::Approve { request_id, challenge_b64, message } => {
                let key = RequestKey::Sudo(request_id.clone());
                let fields = bridge::webauthn_assert(&challenge_b64, &node_id).await
                    .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string()));
                match fields {
                    Ok(fields) => {
                        let msg = IrohMessage::ApproveWebAuthn {
                            request_id, message,
                            credential_id: fields["credentialId"].as_str().unwrap_or_default().into(),
                            authenticator_data_b64: fields["authenticatorData"].as_str().unwrap_or_default().into(),
                            client_data_json_b64: fields["clientDataJSON"].as_str().unwrap_or_default().into(),
                            signature_b64: fields["signature"].as_str().unwrap_or_default().into(),
                        };
                        send_response(&app, &auth_conn, key, &msg).await;
                    }
                    Err(e) => app.update(move |s, tx| {
                        s.finish_response(&key, false, format!("Passkey cancelled: {e}"));
                        tx.instant();
                    }),
                }
            }
            Cmd::Respond(key, msg) => send_response(&app, &auth_conn, key, &msg).await,
            Cmd::ContextFetch { request_id } => {
                let msg = IrohMessage::ContextFetch { request_id: request_id.clone() };
                match exchange(&auth_conn, &msg, 12 << 20).await {
                    Ok(bytes) if !bytes.is_empty() => {
                        for line in bytes.split(|&b| b == b'\n').take(128) {
                            if let Ok(chunk @ IrohMessage::ContextBlob { .. }) = serde_json::from_slice(line) {
                                apply_event(&app, &auth_conn, chunk);
                            }
                        }
                    }
                    _ => app.update(move |s, tx| {
                        if let Some(p) = s.pending.iter_mut().find(|p| p.request.id == request_id) {
                            p.screenshot_revealed = false;
                        }
                        s.show_toast("No capture available from this host");
                        tx.instant();
                    }),
                }
            }
            Cmd::Delivery(change) => {
                let policy = match &change {
                    sudoloco_protocol::DeliveryChange::Policy { script, .. } => Some(script.clone()),
                    _ => None,
                };
                let query = IrohMessage::ChangeDelivery { change };
                let reply = tokio::select! {
                    response = request(&auth_conn, &query) => response.ok().flatten(),
                    _ = bridge::sleep(5000.0) => None,
                };
                let node = node_id.clone();
                app.update(move |s, tx| {
                    if s.host.node_id != node { return; }
                    if let Some(submitted) = &policy {
                        s.policy_saving = false;
                        if !matches!(&reply,Some(IrohMessage::DeliverySaved {rules}) if &rules.policy_script == submitted) {
                            if let Some(IrohMessage::HostStatus { rules, .. }) = &reply {
                                s.receive_rules((**rules).clone());
                                s.discovered_apps = s.rules.app_rules.keys().cloned().collect();
                                s.show_toast(if s.policy_conflict { "Host policy changed. Review your draft." }
                                    else { "Host rejected this policy. Check the script." });
                            } else {
                                s.show_toast("Policy unconfirmed. Check the host rules and connection.");
                            }
                            tx.instant();
                            return;
                        }
                    }
                    if let Some(IrohMessage::DeliverySaved { rules }) = reply {
                        s.receive_rules(*rules);
                        // A later local edit is a new draft, not a conflict with our own save.
                        if policy.is_some() { s.policy_conflict = false; }
                        s.discovered_apps = s.rules.app_rules.keys().cloned().collect();
                        s.show_toast(format!("Saved on {}", s.host.hostname));
                    } else { s.show_toast("Couldn’t confirm settings. Reconnect and try again."); }
                    tx.instant();
                });
            }
            Cmd::VmApprove { vm_id, challenge_b64, reason } => {
                let key = RequestKey::Gate(vm_id.clone());
                let fields = bridge::webauthn_assert(&challenge_b64, &node_id).await
                    .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string()));
                match fields {
                    Ok(fields) => {
                        let msg = IrohMessage::VmResume {
                            vm_id,
                            approved: true,
                            reason,
                            credential_id: Some(fields["credentialId"].as_str().unwrap_or_default().into()),
                            authenticator_data_b64: Some(fields["authenticatorData"].as_str().unwrap_or_default().into()),
                            client_data_json_b64: Some(fields["clientDataJSON"].as_str().unwrap_or_default().into()),
                            signature_b64: Some(fields["signature"].as_str().unwrap_or_default().into()),
                        };
                        send_response(&app, &auth_conn, key, &msg).await;
                    }
                    Err(e) => app.update(move |s, tx| {
                        s.finish_response(&key, false, format!("Passkey cancelled: {e}"));
                        tx.instant();
                    }),
                }
            }
            Cmd::PairComplete {
                pairing_token,
                device_name,
                rp_id,
            } => {
                let enrollment = match bridge::enroll_passkey(&rp_id).await {
                    Ok(json) => json,
                    Err(e) => {
                        app.update(move |s, tx| {
                            s.show_toast(format!("Passkey enrollment failed: {e}"));
                            tx.instant();
                        });
                        continue;
                    }
                };
                let fields: serde_json::Value = match serde_json::from_str(&enrollment) {
                    Ok(fields) => fields,
                    Err(e) => {
                        app.update(move |s, tx| {
                            s.show_toast(format!("Invalid passkey enrollment: {e}"));
                            tx.instant();
                        });
                        continue;
                    }
                };
                let credential_id = fields["credentialId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let public_key_b64 = fields["publicKeyB64"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let public_key_xy = match B64.decode(&public_key_b64) {
                    Ok(bytes) if bytes.len() == 64 && !credential_id.is_empty() => bytes,
                    _ => {
                        app.update(|s, tx| {
                            s.show_toast("Passkey enrollment returned an invalid P-256 key");
                            tx.instant();
                        });
                        continue;
                    }
                };
                let peer_node_id = endpoint.id().to_string();
                let fingerprint = pairing_fingerprint(
                    &peer_node_id,
                    &credential_id,
                    &public_key_xy,
                );
                let fingerprint_for_ui = fingerprint.clone();
                app.update(move |s, tx| {
                    s.passkey_enrolled = true;
                    s.show_toast(format!(
                        "Confirm this full fingerprint on the host: {fingerprint_for_ui}"
                    ));
                    tx.instant();
                });
                let msg = IrohMessage::PairComplete {
                    pairing_token,
                    device_name,
                    peer_node_id,
                    webauthn_cred_id: Some(credential_id),
                    webauthn_pubkey_b64: Some(public_key_b64),
                };
                match request(&auth_conn, &msg).await {
                    Ok(Some(reply)) => apply_event(&app, &auth_conn, reply),
                    Ok(None) | Err(_) => app.update(|s, tx| {
                        s.show_toast("Pairing was not confirmed on the host");
                        tx.instant();
                    }),
                }
            }
            Cmd::Ping => {
                let msg = IrohMessage::Ping { ts: bridge::now_secs() };
                if let Ok(Some(reply)) = request(&auth_conn, &msg).await {
                    apply_event(&app, &auth_conn, reply);
                }
            }
            Cmd::StreamStart { epoch, mode, max_fps, max_width } => {
                if PRIMARY_PEEK.get() != Some((epoch, None)) { continue; }
                if stream_conn.as_ref().is_some_and(|c| c.close_reason().is_some()) { stream_conn = None; }
                let conn = match &stream_conn {
                    Some(c) => c.clone(),
                    None => {
                        match endpoint.connect(host_addr(endpoint_id)?, IROH_ALPN_STREAM).await {
                            Ok(c) => {
                                wasm_bindgen_futures::spawn_local(accept_loop(c.clone(), app.clone(), false));
                                stream_conn = Some(c.clone());
                                c
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    if s.peek_epoch != epoch || s.peek_secondary.is_some() || !s.stream.active { return; }
                                    s.end_stream(false);
                                    s.stream.blocked_reason = Some(format!("Couldn’t connect to the computer: {e}"));
                                    tx.instant();
                                });
                                continue;
                            }
                        }
                    }
                };
                if PRIMARY_PEEK.get() != Some((epoch, None)) { continue; }
                PRIMARY_PEEK.set(Some((epoch, Some(conn.stable_id()))));
                let start = IrohMessage::StreamStart { mode, max_fps, max_width };
                let result = tokio::select! {
                    result = request(&conn, &start) => result,
                    _ = bridge::sleep(5000.0) => Err("Host timed out".into()),
                };
                if let Ok(Some(reply)) = result {
                    apply_peek(&app, node_id.clone(), epoch, reply);
                } else if result.is_err() {
                    app.update(move |s, tx| {
                        if s.peek_epoch != epoch || s.peek_secondary.is_some() || !s.stream.active { return; }
                        s.end_stream(true);
                        s.stream.blocked_reason = Some("Couldn’t start the stream. Check the host connection.".into());
                        tx.instant();
                    });
                }
            }
            Cmd::StreamStop => {
                if let Some(conn) = &stream_conn {
                    tokio::select! {
                        _ = request(conn, &IrohMessage::StreamStop) => {},
                        _ = bridge::sleep(3000.0) => conn.close(0u32.into(), b"stop timed out"),
                    }
                }
            }
            Cmd::StreamInput { epoch, event } => {
                if !remote_input_enabled() { continue; }
                if let Some(conn) = &stream_conn
                    && PRIMARY_PEEK.get() == Some((epoch, Some(conn.stable_id()))) {
                    let _ = request(conn, &IrohMessage::StreamInput { event }).await;
                }
            }
            Cmd::ShellOpen { session_id, cols, rows, command } => {
                if stream_conn.as_ref().is_some_and(|c| c.close_reason().is_some()) {
                    stream_conn = None;
                }
                let conn = if let Some(c) = &stream_conn {
                    c.clone()
                } else {
                    let addr = host_addr(endpoint_id)?;
                    let result = tokio::select! {
                        result = endpoint.connect(addr, IROH_ALPN_STREAM) => result.ok(),
                        _ = bridge::sleep(8000.) => None,
                    };
                    let Some(c) = result else {
                        app.update(move |s, tx| {
                            s.unconfirmed_session(&session_id, "Could not open a terminal connection.");
                            tx.instant();
                        });
                        continue;
                    };
                    wasm_bindgen_futures::spawn_local(accept_loop(c.clone(), app.clone(), false));
                    stream_conn = Some(c.clone());
                    c
                };
                let lane = conn.stable_id();
                let sid = session_id.clone();
                app.update(move |s, tx| {
                    for shell in std::iter::once(&mut s.shell).chain(s.other_shells.iter_mut()) {
                        if shell.session_id.as_ref() == Some(&sid) { shell.connection_id = Some(lane); }
                    }
                    tx.instant();
                });
                let open = IrohMessage::ShellOpen { session_id: session_id.clone(), cols, rows, command };
                let reply = tokio::select! {
                    response = request(&conn, &open) => response,
                    _ = bridge::sleep(8000.) => Err("Host timed out".into()),
                };
                match reply {
                    Ok(Some(msg @ IrohMessage::ShellOutput { .. })) => apply_event(&app, &conn, msg),
                    Ok(None) => {} // Stream output arrives asynchronously.
                    _ => app.update(move |s, tx| {
                        s.unconfirmed_session(&session_id, "Command unconfirmed. Check the host before retrying.");
                        tx.instant();
                    }),
                }
            }
            Cmd::ShellControl { session_id, message } => {
                let delivered = if let Some(conn) = &stream_conn {
                    tokio::select! {
                        result = request(conn, &message) => result.is_ok(),
                        _ = bridge::sleep(5000.) => false,
                    }
                } else { false };
                if !delivered {
                    app.update(move |s, tx| {
                        s.unconfirmed_session(&session_id, "Terminal input unconfirmed. Check the computer.");
                        tx.instant();
                    });
                }
            }
            Cmd::ShellClose { session_id } => {
                // An empty response only acknowledges delivery. Wait for the agent's exit frame.
                let conn = stream_conn.clone();
                let app = app.clone();
                wasm_bindgen_futures::spawn_local(async move {
                    if let Some(conn) = conn {
                        let stop = IrohMessage::ShellClose { session_id: session_id.clone() };
                        tokio::select! {
                            _ = async { let _ = request(&conn, &stop).await; bridge::sleep(5000.).await; } => {},
                            _ = bridge::sleep(8000.) => {},
                        }
                    }
                    app.update(move |s, tx| {
                        s.unconfirmed_session(&session_id, "Stop unconfirmed. Check the computer.");
                        tx.instant();
                    });
                });
            }
            Cmd::SecretApprove { request_id, challenge_b64 } => {
                let Some(conn) = vault_conn.clone() else {
                    app.update(move |s, tx| {
                        s.finish_secret_response(&request_id, false, "Vault lane unavailable".into());
                        tx.instant();
                    });
                    continue;
                };
                match bridge::approve_release(&challenge_b64, &node_id,&request_id).await
                    .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string()))
                {
                    Ok(fields) => {
                        let msg = IrohMessage::SecretReleaseApprove {
                            request_id: request_id.clone(),
                            credential_id: fields["credentialId"].as_str().unwrap_or_default().into(),
                            authenticator_data_b64: fields["authenticatorData"].as_str().unwrap_or_default().into(),
                            client_data_json_b64: fields["clientDataJSON"].as_str().unwrap_or_default().into(),
                            signature_b64: fields["signature"].as_str().unwrap_or_default().into(),
                        };
                        match request(&conn, &msg).await {
                            Ok(Some(IrohMessage::SecretReleaseResult { request_id, accepted, message })) => {
                                app.update(move |s, tx| {
                                    s.finish_secret_response(&request_id, accepted, message);
                                    tx.instant();
                                });
                            }
                            _ => app.update(move |s, tx| {
                                s.finish_secret_response(&request_id, false, "Host did not confirm secret release".into());
                                tx.instant();
                            }),
                        }
                    }
                    Err(e) => app.update(move |s, tx| {
                        s.finish_secret_response(&request_id, false, format!("Passkey cancelled: {e}"));
                        tx.instant();
                    }),
                }
            }
            Cmd::SecretDeny { request_id } => {
                let Some(conn) = vault_conn.clone() else {
                    app.update(move |s, tx| {
                        s.finish_secret_response(&request_id, false, "Vault lane unavailable".into());
                        tx.instant();
                    });
                    continue;
                };
                let msg = IrohMessage::SecretReleaseDeny { request_id: request_id.clone(), reason: None };
                match request(&conn, &msg).await {
                    Ok(Some(IrohMessage::SecretReleaseResult { request_id, accepted, message })) => {
                        app.update(move |s, tx| {
                            s.finish_secret_response(&request_id, accepted, message);
                            tx.instant();
                        });
                    }
                    _ => app.update(move |s, tx| {
                        s.finish_secret_response(&request_id, false, "Host did not confirm denial".into());
                        tx.instant();
                    }),
                }
            }
            Cmd::SecretRevoke { lease_id } => {
                let Some(conn) = vault_conn.clone() else {
                    app.update(|s, tx| {
                        s.show_toast("Vault lane unavailable");
                        tx.instant();
                    });
                    continue;
                };
                match request(&conn, &IrohMessage::SecretLeaseRevoke { lease_id: lease_id.clone() }).await {
                    Ok(Some(IrohMessage::SecretLeaseRevoked { ok, message, .. })) => {
                        app.update(move |s, tx| {
                            if ok { s.secret_leases.retain(|lease| lease.lease_id != lease_id); }
                            s.show_toast(message);
                            tx.instant();
                        });
                    }
                    _ => app.update(|s, tx| {
                        s.show_toast("Could not revoke lease");
                        tx.instant();
                    }),
                }
            }
            Cmd::VaultUnlock(epoch) => {
                if vault_conn.as_ref().is_some_and(|c|c.close_reason().is_some()){vault_conn=None;}
                let conn = match &vault_conn {
                    Some(c) => c.clone(),
                    None => {
                        match endpoint.connect(host_addr(endpoint_id)?, IROH_ALPN_VAULT).await {
                            Ok(c) => {
                                wasm_bindgen_futures::spawn_local(vault_accept_loop(c.clone(), app.clone()));
                                vault_conn = Some(c.clone());
                                c
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    s.show_toast(format!("Vault lane failed: {e}"));
                                    tx.instant();
                                });
                                continue;
                            }
                        }
                    }
                };
                match request(&conn, &IrohMessage::VaultChallengeRequest).await {
                    Ok(Some(IrohMessage::VaultChallenge { challenge_b64, .. })) => {
                        match bridge::webauthn_assert(&challenge_b64, &node_id).await {
                            Ok(json) => {
                                let Ok(fields) = serde_json::from_str::<serde_json::Value>(&json) else {
                                    continue;
                                };
                                let unlock = IrohMessage::VaultUnlock {
                                    credential_id: fields["credentialId"].as_str().unwrap_or_default().into(),
                                    authenticator_data_b64: fields["authenticatorData"].as_str().unwrap_or_default().into(),
                                    client_data_json_b64: fields["clientDataJSON"].as_str().unwrap_or_default().into(),
                                    signature_b64: fields["signature"].as_str().unwrap_or_default().into(),
                                };
                                match request(&conn, &unlock).await {
                                    Ok(Some(IrohMessage::VaultSessionState {
                                        unlocked: true, expires_in_secs, ..
                                    })) if conn.close_reason().is_none() => {
                                        app.update(move |s, tx| {
                                            s.accept_vault_unlock(epoch, expires_in_secs);
                                            tx.instant();
                                        });
                                    }
                                    Ok(Some(reply)) => apply_event(&app, &conn, reply),
                                    _ => app.update(|s, tx| {
                                        s.seal_vault();
                                        s.show_toast("Vault unlock unavailable");
                                        tx.instant();
                                    }),
                                }
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    s.seal_vault();
                                    s.show_toast(format!("Vault Face ID cancelled: {e}"));
                                    tx.instant();
                                });
                            }
                        }
                    }
                    Ok(Some(reply)) => apply_event(&app, &conn, reply),
                    _ => {
                        app.update(|s, tx| {
                            s.show_toast("Vault challenge unavailable");
                            tx.instant();
                        });
                    }
                }
            }
            Cmd::VaultLock => {
                if let Some(conn) = &vault_conn {
                    // The UI sealed synchronously. Reapplying the acknowledgement
                    // would invalidate a fresh unlock queued while it was in flight.
                    let sealed = tokio::select! {
                        result = request(conn, &IrohMessage::VaultLock) =>
                            matches!(result, Ok(Some(IrohMessage::VaultSessionState {
                                unlocked: false, expires_in_secs: 0, ..
                            }))),
                        _ = bridge::sleep(4000.) => false,
                    };
                    if !sealed {
                        conn.close(0u32.into(), b"vault lock unconfirmed");
                    }
                }
            }
            Cmd::Vault { action, payload, epoch } => {
                let Some(conn)=&vault_conn else{
                    app.update(|s,tx|{s.lock_vault();tx.instant();});
                    continue;
                };
                let label=serde_json::from_str::<serde_json::Value>(&payload).ok()
                    .and_then(|v|v["field"].as_str().or(v["reference"].as_str()).map(str::to_owned))
                    .unwrap_or_default();
                let result=vault_operation(conn,&node_id,&action,payload,epoch).await;
                app.update(move |s,tx|{
                    s.vault_reply(epoch,&action,label,result);
                    tx.instant();
                });
            }
        }
    }

    Ok(())
}

async fn vault_call(conn:&Connection, action:&str,payload_json:String)->Result<String,String>{
    let call_id=new_call_id();
    let msg=IrohMessage::VaultRpc{call_id:call_id.clone(),action:action.into(),payload_json};
    let reply=tokio::select!{
        r=request(conn,&msg)=>r,
        _=bridge::sleep(32000.)=>return Err("timeout".into()),
    };
    match reply{
        Ok(Some(IrohMessage::VaultRpcResult{call_id:id,ok,payload_json})) if id==call_id=>{
            if ok{return Ok(payload_json)}
            let err:serde_json::Value=serde_json::from_str(&payload_json).unwrap_or_default();
            Err(err["error"].as_str().unwrap_or("failed").to_owned())
        }
        _=>Err("failed".into())
    }
}

async fn vault_operation(conn:&Connection,node:&str,action:&str,payload:String,epoch:u64)->Result<String,String>{
    use sudoloco_protocol::vault::{LoginChange,Commit};
    let active=|| VAULT_EPOCH.get()==epoch && conn.close_reason().is_none();
    if !active(){return Err("cancelled".into())}
    if action!="prepare_login"{return vault_call(conn,action,payload).await}
    let change:LoginChange=serde_json::from_str(&payload).map_err(|_|"invalid_login")?;
    let reply=vault_call(conn,action,payload).await?;
    let reply:serde_json::Value=serde_json::from_str(&reply).map_err(|_|"failed")?;
    let challenge=reply["challenge"].as_str().ok_or("failed")?;
    if !active(){return Err("cancelled".into())}
    let json=bridge::webauthn_assert(challenge,node).await.map_err(|_|"cancelled")?;
    if !active(){return Err("cancelled".into())}
    let assertion=serde_json::from_str(&json).map_err(|_|"cancelled")?;
    let body=serde_json::to_string(&Commit{change,assertion}).map_err(|_|"invalid_login")?;
    vault_call(conn,"commit_login",body).await.map_err(|e|match e.as_str(){
        "read_only"|"approval_failed"|"invalid_login"|"session_locked"=>e,_=>"uncertain".into()
    })
}

/// One request/response round trip over a fresh bidirectional stream.
async fn request(conn: &Connection, msg: &IrohMessage) -> Result<Option<IrohMessage>, String> {
    let reply = exchange(conn, msg, 1 << 20).await?;
    if reply.is_empty() { return Ok(None); }
    serde_json::from_slice(&reply).map(Some).map_err(|e| format!("decode reply: {e}"))
}

async fn exchange(conn: &Connection, msg: &IrohMessage, limit: usize) -> Result<Vec<u8>, String> {
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| format!("open stream: {e}"))?;
    let frame = serde_json::to_vec(msg).map_err(|e| format!("encode: {e}"))?;
    send.write_all(&frame).await.map_err(|e| format!("write: {e}"))?;
    send.finish().map_err(|e| format!("finish: {e}"))?;
    recv.read_to_end(limit).await.map_err(|e| format!("read reply: {e}"))
}

/// Accepts host-initiated streams on the established connection.
async fn accept_loop(conn: Connection, app: rune::AppHandle<App>, auth: bool) {
    loop {
        let incoming = match conn.accept_bi().await {
            Ok(incoming) => incoming,
            Err(_) => {
                if !auth {
                    let lane = conn.stable_id();
                    app.update(move |s, tx| {
                        s.fail_shells(Some(lane));
                        tx.instant();
                    });
                }
                return;
            }
        };
        // accept_bi yields (SendStream, RecvStream); we only read host pushes.
        let (mut send_half, mut recv) = incoming;
        let _ = send_half.finish();
        let conn = conn.clone();
        let app = app.clone();
        let peek = PRIMARY_PEEK.get().filter(|(_,lane)| *lane == Some(conn.stable_id()));
        wasm_bindgen_futures::spawn_local(async move {
            let Ok(bytes) = recv.read_to_end(if auth { 1 << 20 } else { 5 << 20 }).await else { return };
            let Ok(msg) = serde_json::from_slice::<IrohMessage>(&bytes) else { return };
            if !auth && !matches!(msg, IrohMessage::ShellOutput { .. }) {
                if let Some((epoch,_)) = peek {
                    apply_peek(&app, conn.remote_id().to_string(), epoch, msg);
                }
                return;
            }
            apply_event(&app, &conn, msg);
        });
    }
}

/// Host-pushed secret-release prompts and lease snapshots on `/sudoloco/vault/1`.
async fn vault_accept_loop(conn: Connection, app: rune::AppHandle<App>) {
    loop {
        let incoming = match conn.accept_bi().await {
            Ok(incoming) => incoming,
            Err(_) => {bridge::cancel_release("");app.update(|s,tx|{s.receive_secret_requests(vec![]);s.secret_leases.clear();if s.vault_unlocked{s.lock_vault();}tx.instant();});return},
        };
        let (mut send_half, mut recv) = incoming;
        let _ = send_half.finish();
        let conn = conn.clone();
        let app = app.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let Ok(bytes) = recv.read_to_end(1 << 20).await else { return };
            let Ok(msg) = serde_json::from_slice::<IrohMessage>(&bytes) else { return };
            apply_event(&app, &conn, msg);
        });
    }
}

/// Maps a host message onto the app state on the UI thread.
fn apply_event(app: &rune::AppHandle<App>, conn: &Connection, msg: IrohMessage) {
    #[cfg(feature = "alpha")]
    if !matches!(&msg, IrohMessage::HostStatus { .. } | IrohMessage::HostAudit { .. }
        | IrohMessage::PendingRequests { .. } | IrohMessage::Pong { .. }) {
        return;
    }
    let rtt_ms = conn
        .rtt(PathId::ZERO)
        .map(|d| d.as_millis().min(u32::MAX as u128) as u32)
        .unwrap_or(999);
    match msg {
        IrohMessage::Hello { peer_name, .. } => {
            app.update(move |s, tx| {
                s.link = Link::Direct { rtt_ms };
                s.show_toast(format!("Connected to {peer_name}"));
                tx.instant();
            });
        }
        IrohMessage::HostStatus { armed, rules, phone_token, view_only } => {
            let node = conn.remote_id().to_string();
            let lane = conn.clone();
            app.update(move |s, tx| {
                if node != s.host.node_id || lane.close_reason().is_some() { return; }
                #[cfg(not(feature = "alpha"))]
                bridge::set_phone_token(phone_token.as_deref().unwrap_or_default(), &node);
                s.view_only = view_only;
                s.remote_armed = armed;
                #[cfg(feature = "alpha")]
                if !armed || view_only { s.pending.clear(); }
                #[cfg(not(feature = "alpha"))]
                {
                    s.receive_rules(*rules);
                    s.discovered_apps = s.rules.app_rules.keys().cloned().collect();
                }
                #[cfg(feature = "alpha")]
                { let _ = (rules, phone_token); }
                tx.instant();
            });
        }
        IrohMessage::HostNotification { mut notification } => {
            app.update(move |s, tx| {
                notification.host_id = s.host.node_id.clone();
                s.merge_feed(crate::state::FeedRow {
                    notification, request_id: None, kind: crate::state::FeedKind::Notification,
                });
                s.sync_app_badge();
                tx.instant();
            });
        }
        IrohMessage::HostAudit { record } => {
            #[cfg(feature = "alpha")]
            let lane = conn.clone();
            app.update(move |s, tx| {
                #[cfg(feature = "alpha")]
                if lane.close_reason().is_some() || lane.remote_id().to_string() != s.host.node_id {
                    return;
                }
                s.accept_audit(*record);
                #[cfg(feature = "alpha")]
                if !s.chain.verified { s.refresh_alpha_history(); }
                s.sync_app_badge();
                tx.instant();
            });
        }
        IrohMessage::PendingRequests { requests } => {
            let now = bridge::now_secs();
            #[cfg(feature = "alpha")]
            let lane = conn.clone();
            app.update(move |s, tx| {
                #[cfg(feature = "alpha")]
                if lane.close_reason().is_some() || lane.remote_id().to_string() != s.host.node_id {
                    return;
                }
                let mut previous = std::mem::take(&mut s.pending);
                s.pending = requests
                    .into_iter()
                    .filter(|r| r.expires_at > now && !s.audit.iter().any(|a| a.record.request.id == r.id))
                    .map(|request| PendingSudo {
                        seconds_left: (request.expires_at.saturating_sub(now))
                            .min(60) as u32,
                        screenshot_revealed: false,
                        draft: previous.iter_mut().find(|p| p.request.id == request.id
                            && p.request.host_id == request.host_id
                            && p.request.webauthn_challenge_b64 == request.webauthn_challenge_b64)
                            .map(|p| std::mem::take(&mut p.draft)).unwrap_or_default(),
                        context: crate::state::ContextFetch::default(),
                        request,
                    })
                    .collect();
                s.tab = crate::state::Tab::Feed;
                s.sync_app_badge();
                if !s.pending.is_empty() { s.show_toast("sudo approval requested"); }
                tx.instant();
            });
        }
        // Only the matching request stream can acknowledge an in-flight response.
        IrohMessage::DecisionResult { .. } => {}
        // A push may seal the vault. Only the matching unlock request can open it.
        IrohMessage::VaultSessionState { unlocked: false, message, .. } => {
            app.update(move |s, tx| {
                s.seal_vault();
                s.show_toast(message);
                tx.instant();
            });
        }
        IrohMessage::VaultSessionState { unlocked: true, .. } => {}
        IrohMessage::VaultRpcResult { ok, .. } => {
            app.update(move |s, tx| {
                s.show_toast(if ok { "Vault request completed" } else { "Vault request failed" });
                tx.instant();
            });
        }
        IrohMessage::SecretReleasePending { requests } => {
            app.update(move |s, tx| {
                s.receive_secret_requests(requests);
                tx.instant();
            });
        }
        IrohMessage::SecretLeaseSnapshot { leases } => {
            app.update(move |s, tx| {
                s.receive_secret_leases(leases);
                tx.instant();
            });
        }
        IrohMessage::SecretReleaseResult { .. } | IrohMessage::SecretLeaseRevoked { .. } => {}
        // Phase 2: one chunk of a directly-fetched screenshot. Chunks arrive as
        // host-pushed streams (and the first may ride the ContextFetch reply);
        // the app state reassembles them into the pending request's capture.
        IrohMessage::ContextBlob { request_id, mime, chunk_idx, total_chunks, data_b64 } => {
            app.update(move |s, tx| {
                if let Some(p) = s.pending.iter_mut().find(|p| p.request.id == request_id) {
                    if !p.screenshot_revealed { return; }
                    p.context.ingest(&mime, chunk_idx, total_chunks, &data_b64);
                    if p.context.complete() {
                        s.show_toast("Screenshot received over direct iroh");
                    }
                }
                tx.instant();
            });
        }
        // Phase 4: a psychoscript gate suspended mid-run and teleported its VM
        // here. The gate's own `requestApproval(reason)` string rides inside
        // `metadata_json`; the snapshot resumes on the host after Face ID.
        IrohMessage::VmTeleport { vm_id, title, snapshot_b64, metadata_json, webauthn_challenge_b64 } => {
            let reason = vm_gate_reason(&metadata_json, &title);
            app.update(move |s, tx| {
                if s.vm_gates.iter().any(|g| g.vm_id == vm_id) { return; }
                let draft = s.gate_draft(&vm_id);
                s.vm_gates.push(crate::state::VmGate {
                    draft,
                    vm_id,
                    title,
                    reason,
                    metadata_json,
                    snapshot_b64,
                    webauthn_challenge_b64,
                });
                s.tab = crate::state::Tab::Feed;
                s.sync_app_badge();
                s.show_toast("psychoscript gate paused — VM teleported to this device");
                tx.instant();
            });
        }
        IrohMessage::ShellOutput { session_id, data_b64, exited } => {
            let text = B64
                .decode(data_b64)
                .map(|b| String::from_utf8_lossy(&b).into_owned())
                .unwrap_or_default();
            app.update(move |s, tx| {
                s.route_output(&session_id, text, exited);
                tx.instant();
            });
        }
        IrohMessage::Pong { .. } => {
            app.update(move |s, tx| {
                s.link = Link::Direct { rtt_ms };
                tx.instant();
            });
        }
        IrohMessage::PairAck { hostname, .. } => {
            app.update(move |s, tx| {
                s.host.hostname = hostname;
                s.show_toast("Pairing confirmed on host — device authority enabled");
                tx.instant();
            });
        }
        _ => {}
    }
}

fn publish_link(conn: &Connection, app: &rune::AppHandle<App>) {
    let rtt_ms = conn
        .rtt(PathId::ZERO)
        .map(|d| d.as_millis().min(u32::MAX as u128) as u32)
        .unwrap_or(999);
    app.update(move |s, tx| {
        s.record_beat(&s.host.node_id.clone(), bridge::now_fractional());
        s.link = Link::Direct { rtt_ms };
        if let Some(host) = s.hosts.get_mut(s.active_host_idx) { host.link = s.link; }
        tx.instant();
    });
}

fn new_call_id() -> String {
    bridge::new_id()
}

/// The codec badge label for a `StreamFrame`'s host-reported codec.
fn normalize_codec(codec: &str) -> String {
    let c = codec.to_ascii_lowercase();
    if c.contains("264") || c.contains("avc") {
        "H.264".into()
    } else {
        "JPEG".into()
    }
}

/// The gate's `requestApproval(reason)` string, packed by the host into
/// `VmTeleport`'s metadata — falling back to the title when absent.
fn vm_gate_reason(metadata_json: &str, title: &str) -> String {
    serde_json::from_str::<serde_json::Value>(metadata_json)
        .ok()
        .and_then(|v| {
            v.get("reason")
                .and_then(|r| r.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("Approval requested for {title}"))
}

fn remote_input_enabled() -> bool {
    REMOTE_INPUT.with(Cell::get)
}

/// Mirrors the Remote Input opt-in into the net task's `StreamInput` gate.
/// Called by [`crate::bridge::stream_set_input`], which also gates the JS side.
pub fn set_remote_input(enabled: bool) {
    REMOTE_INPUT.with(|c| c.set(enabled));
}

/// JS → Rust: one remote-input event captured on the voxl canvas, exported to
/// `globalThis.locoWasm.stream_input_event(json)` by wasm-bindgen and forwarded
/// over the direct iroh stream — only while the opt-in is enabled.
#[cfg(not(feature = "alpha"))]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn stream_input_event(json: &str) {
    if !remote_input_enabled() {
        return;
    }
    let Ok(event) = serde_json::from_str::<InputEvent>(json) else { return };
    NET.with(|n| {
        if let Some(net) = n.borrow().as_ref() {
            stream_input(net.clone(), event);
        }
    });
}

// # UI-side entry points (called from `state.rs` handlers)

pub fn respond(net: &NetHandle, app: &App, key: RequestKey, action: Response, message: Option<String>) -> bool {
    let msg = match &key {
        RequestKey::Sudo(id) => match action {
            Response::Approve => {
                let Some(p) = app.pending.iter().find(|p| p.request.id == *id) else { return false };
                return net.tx.send(Cmd::Approve {
                    request_id: id.clone(), challenge_b64: p.request.webauthn_challenge_b64.clone(), message,
                }).is_ok();
            }
            Response::Reply => IrohMessage::ReplyRequest { request_id: id.clone(), message: message.unwrap_or_default() },
            Response::Decline => IrohMessage::DenyRequest { request_id: id.clone(), reason: message },
        },
        RequestKey::Gate(id) if action == Response::Reply =>
            IrohMessage::VmReply { vm_id: id.clone(), message: message.unwrap_or_default() },
        RequestKey::Gate(id) if action == Response::Approve => {
            let Some(gate) = app.vm_gates.iter().find(|g| g.vm_id == *id) else { return false };
            return net.tx.send(Cmd::VmApprove {
                vm_id: id.clone(),
                challenge_b64: gate.webauthn_challenge_b64.clone(),
                reason: message,
            }).is_ok();
        }
        RequestKey::Gate(id) => {
            if !app.vm_gates.iter().any(|g| g.vm_id == *id) { return false; }
            IrohMessage::VmResume {
                vm_id: id.clone(),
                approved: false,
                reason: message,
                credential_id: None,
                authenticator_data_b64: None,
                client_data_json_b64: None,
                signature_b64: None,
            }
        }
    };
    net.tx.send(Cmd::Respond(key, Box::new(msg))).is_ok()
}

async fn send_response(app: &rune::AppHandle<App>, conn: &Connection, key: RequestKey, msg: &IrohMessage) {
    let id = match &key { RequestKey::Gate(id) | RequestKey::Sudo(id) => id };
    let reply = tokio::select! {
        result = request(conn, msg) => result.ok().flatten(),
        _ = bridge::sleep(8000.0) => None,
    };
    let (accepted, status) = match reply {
        Some(IrohMessage::DecisionResult { request_id, accepted, message }) if &request_id == id =>
            (accepted, if accepted { message } else { format!("Rejected — {message}") }),
        _ => (false, "No confirmation. Check the host before retrying.".into()),
    };
    app.update(move |s, tx| {
        s.finish_response(&key, accepted, status);
        tx.instant();
    });
}

/// Request a Face ID WebAuthn challenge + unlock on `/sudoloco/vault/1`.
pub fn vault_unlock(net: NetHandle, epoch: u64) {
    let _ = net.tx.send(Cmd::VaultUnlock(epoch));
}

/// A host-initiated seal must also cancel a pending WebAuthn write.
pub fn invalidate_vault() {
    VAULT_EPOCH.set(0);
    bridge::set_vault_open(false);
}

/// Immediately lock the `/sudoloco/vault/1` session.
pub fn vault_lock(net: NetHandle) {
    let _ = net.tx.send(Cmd::VaultLock);
}

/// Run a Deadbolt vault RPC strictly over `/sudoloco/vault/1`.
pub fn vault_rpc(net: NetHandle,action:&str,payload:String,epoch:u64)->bool {
    VAULT_EPOCH.set(epoch);
    net.tx.send(Cmd::Vault{action:action.into(),payload,epoch}).is_ok()
}

pub fn respond_secret(net: &NetHandle, request_id: String, challenge_b64: String, approve: bool) -> bool {
    if approve {
        net.tx.send(Cmd::SecretApprove { request_id, challenge_b64 }).is_ok()
    } else {
        net.tx.send(Cmd::SecretDeny { request_id }).is_ok()
    }
}

pub fn revoke_secret_lease(net: NetHandle, lease_id: String) {
    let _ = net.tx.send(Cmd::SecretRevoke { lease_id });
}

/// Phase 2: fetch a pending request's screenshot `ContextFetch` → `ContextBlob`
/// over the direct stream.
pub fn context_fetch(net: NetHandle, request_id: String) {
    let _ = net.tx.send(Cmd::ContextFetch { request_id });
}

/// Associate every pending start, input and received frame with the viewer
/// that requested it. Shell output stays on the primary lane during a switch.
pub fn stream_start(net: NetHandle, epoch: u64, mode: StreamMode, max_fps: u8, max_width: u16) {
    PRIMARY_PEEK.set(Some((epoch, None)));
    let _ = net.tx.send(Cmd::StreamStart { epoch, mode, max_fps, max_width });
}

pub fn stream_stop(net: Option<&NetHandle>) {
    PRIMARY_PEEK.set(None);
    if let Some(net) = net { let _ = net.tx.send(Cmd::StreamStop); }
}

fn stream_input(net: NetHandle, event: InputEvent) {
    if let Some((epoch, Some(_))) = PRIMARY_PEEK.get() {
        let _ = net.tx.send(Cmd::StreamInput { epoch, event });
    }
}

/// A secondary source uses the existing paired observer's identity. It has no
/// command receiver, input channel, or access to the primary host event path.
pub fn view_secondary(endpoint: Endpoint, node: String, epoch: u64, app: rune::AppHandle<App>)
    -> tokio::sync::oneshot::Sender<()>
{
    let (stop, cancel) = tokio::sync::oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let watch = async {
            let addr = host_addr(node.parse().map_err(|_| "Invalid host")?)?;
            let conn = endpoint.connect(addr, IROH_ALPN_STREAM).await.map_err(|_| "Offline")?;
            let start = IrohMessage::StreamStart { mode: StreamMode::ActiveWindow, max_fps: 12, max_width: 1280 };
            if let Some(reply) = request(&conn, &start).await? {
                apply_peek(&app, node.clone(), epoch, reply);
            }
            loop {
                let Ok((mut send, mut recv)) = conn.accept_bi().await else { break };
                let _ = send.finish();
                let bytes = recv.read_to_end(5 << 20).await.map_err(|_| "Read failed")?;
                if let Ok(frame) = serde_json::from_slice(&bytes) {
                    apply_peek(&app, node.clone(), epoch, frame);
                }
            }
            Ok::<(), String>(())
        };
        // Dropping this connection closes only this viewer's stream lane.
        tokio::select! {
            _ = cancel => return,
            _ = watch => {}
        }
        app.update(move |s, tx| {
            if !s.accepts_peek(&node, epoch) { return; }
            s.end_stream(false);
            s.stream.blocked_reason = Some("The other computer stopped sharing. Retry or choose another device.".into());
            tx.instant();
        });
    });
    stop
}

fn apply_peek(app: &rune::AppHandle<App>, node: String, epoch: u64, msg: IrohMessage) {
    app.update(move |s, tx| {
        if !s.accepts_peek(&node, epoch) { return; }
        match msg {
            IrohMessage::StreamFrame { seq, ts_us, width, height, keyframe, codec, data_b64 } => {
                bridge::stream_frame(seq, ts_us, width, height, keyframe, &codec, &data_b64);
                s.stream.codec = normalize_codec(&codec);
            }
            IrohMessage::StreamUnavailable => {
                s.end_stream(true);
                s.stream.blocked_reason = Some("Check sharing permissions or switch to a non-private window.".into());
            }
            IrohMessage::StreamStop => {
                s.end_stream(false);
                drop(s.live_peek_sheet.close());
                s.show_toast("Live Peek stopped by the host");
            }
            _ => return,
        }
        tx.instant();
    });
}

/// Complete QR pairing over `/sudoloco/auth/1`.
pub fn pair_complete(
    net: NetHandle,
    pairing_token: String,
    device_name: String,
    rp_id: String,
) {
    let _ = net.tx.send(Cmd::PairComplete {
        pairing_token,
        device_name,
        rp_id,
    });
}

/// Start a Quick Shell command or session over `/sudoloco/stream/1`.
pub fn shell_open(net: NetHandle, session_id: String, cols: u16, rows: u16, command: Option<String>) -> bool {
    net.tx.send(Cmd::ShellOpen { session_id, cols, rows, command }).is_ok()
}

/// Forward base64-encoded stdin bytes to an open Quick Shell session.
pub fn shell_input(net: &NetHandle, id: &str, bytes: &[u8]) -> bool {
    let message = IrohMessage::ShellInput { session_id: id.into(), data_b64: B64.encode(bytes) };
    net.tx.send(Cmd::ShellControl { session_id: id.into(), message }).is_ok()
}

pub fn resize_terminal(net: &NetHandle, id: &str, (cols, rows): (u16,u16)) {
    let message = IrohMessage::ShellResize { session_id: id.into(), cols, rows };
    let _ = net.tx.send(Cmd::ShellControl { session_id: id.into(), message });
}

/// Close an open Quick Shell session.
pub fn shell_close(net: NetHandle, session_id: String) -> bool {
    net.tx.send(Cmd::ShellClose { session_id }).is_ok()
}

/// Run an ephemeral edge check via Worker `POST /api/sandbox/check`.
pub fn run_sandbox_check(app: rune::AppHandle<App>, command: String, box_id: String, sid: String) {
    wasm_bindgen_futures::spawn_local(async move {
        let result = bridge::sandbox_check(&command, &box_id).await;
        app.update(move |s, tx| {
            let parsed = result.as_ref().ok().and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok());
            match parsed {
                Some(v) if v["engine"] == "edge-stub" => {
                    s.unconfirmed_session(&sid, "Simulation only. No command was executed.");
                }
                Some(v) if v["engine"] == "unkernel" => {
                    let mut output = String::from("Unkernel sandbox\n");
                    for key in ["stdout", "stderr"] {
                        if let Some(data) = v[key].as_str().filter(|s| !s.is_empty()) {
                            output.push_str(&format!("{key}:\n{data}\n"));
                        }
                    }
                    let exit = v["exit_code"].as_i64().and_then(|i| i32::try_from(i).ok())
                        .filter(|code| *code != 0 || v["ok"] == true);
                    s.route_output(&sid, output, exit);
                    if exit.is_none() { s.unconfirmed_session(&sid, "Execution unconfirmed. Check the sandbox."); }
                }
                _ => s.unconfirmed_session(&sid, "Sandbox unavailable. Execution unconfirmed."),
            }
            tx.instant();
        });
    });
}

/// Trigger browser QR scanner and auto-pair from result.
pub fn scan_qr_into_app(app: rune::AppHandle<App>, origin: [f32; 2]) {
    wasm_bindgen_futures::spawn_local(async move {
        match bridge::scan_qr_code(origin).await {
            Ok(raw) => {
                app.update(move |s, tx| {
                    s.pair_input.text = raw;
                    s.pair_from_input();
                    tx.instant();
                });
            }
            Err(e) => {
                app.update(move |s, tx| {
                    s.show_toast(e);
                    tx.instant();
                });
            }
        }
    });
}

fn parse_audit_key(value: &str) -> Result<ed25519_dalek::VerifyingKey, String> {
    let raw: [u8; 32] = B64.decode(value).ok().and_then(|v| v.try_into().ok())
        .ok_or("Invalid host signing key")?;
    ed25519_dalek::VerifyingKey::from_bytes(&raw).map_err(|_| "Invalid host signing key".into())
}

fn device_key(seed: &str) -> Result<iroh::SecretKey, String> {
    let bytes: [u8; 32] = B64.decode(seed).ok().and_then(|b| b.try_into().ok())
        .ok_or("Invalid device identity")?;
    Ok(iroh::SecretKey::from_bytes(&bytes))
}

// Pair separately so a bad code or cancelled prompt cannot replace a working connection.
async fn enroll(app: &rune::AppHandle<App>, info: crate::state::ParsedPairing, submitted: &mut bool) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Registration { credential_id: String, public_key_b64: String, seed: String }
    let node = info.node_id.parse::<iroh::EndpointId>().map_err(|_| "Invalid host")?;
    parse_audit_key(&info.host_pubkey_b64)?;
    let json = bridge::enroll_passkey(&info.rp_id).await?;
    let reg: Registration = serde_json::from_str(&json).map_err(|_| "Invalid passkey response")?;
    // Leave cancellation of the native prompt to the browser. Once it
    // returns, let the user cancel the network wait from the same button.
    let (cancel, mut cancelled) = tokio::sync::oneshot::channel();
    app.update(move |s, tx| {
        s.cancel_pairing = Some(cancel);
        tx.instant();
    });
    let addr = host_addr(node)?;
    let pending = async {
        let endpoint = browser_endpoint()?
            .secret_key(device_key(&reg.seed)?)
            .bind().await.map_err(|_| "Cannot start pairing")?;
        let conn = endpoint.connect(addr, IROH_ALPN_AUTH).await
            .map_err(|_| "Cannot reach host. Retry when online.")?;
        Ok::<_, String>((endpoint, conn))
    };
    let (endpoint, conn) = tokio::select! {
        biased;
        _ = &mut cancelled => return Err("Pairing cancelled. You can retry this code.".into()),
        result = pending => result?,
        _ = bridge::sleep(12000.) => return Err("Host unavailable. Retry when online.".into()),
    };
    // Show the phone's independently computed fingerprint until the host
    // answers. A transient toast can disappear before the user compares it.
    let peer_node_id = endpoint.id().to_string();
    let public_key = B64.decode(&reg.public_key_b64)
        .ok().filter(|key| key.len() == 64 && !reg.credential_id.is_empty())
        .ok_or("Invalid passkey response")?;
    let fingerprint = pairing_fingerprint(&peer_node_id, &reg.credential_id, &public_key);
    app.update(move |s, tx| {
        s.pair_fingerprint = Some(fingerprint);
        tx.instant();
    });
    let msg = IrohMessage::PairComplete {
        pairing_token: info.pairing_token,
        device_name: "sudoloco phone".into(),
        peer_node_id,
        webauthn_cred_id: Some(reg.credential_id.clone()),
        webauthn_pubkey_b64: Some(reg.public_key_b64),
    };
    *submitted = true;
    let response = tokio::select! {
        biased;
        result = request(&conn, &msg) => result.map_err(|_| "No confirmation. Scan a fresh QR code.")?,
        _ = &mut cancelled => return Err("Stopped waiting. Check the host and scan a fresh QR code.".into()),
        _ = bridge::sleep(60000.) => return Err("Pairing timed out. Scan a fresh QR code.".into()),
    };
    let Some(IrohMessage::PairAck { hostname, .. }) = response else {
        return Err("Host rejected pairing. Scan a fresh QR code.".into());
    };
    // After a confirmed commit, finishing local persistence is mandatory.
    app.update(|s, tx| {
        s.cancel_pairing = None;
        s.pair_fingerprint = None;
        tx.instant();
    });
    bridge::remember_host(&info.node_id, &hostname, &reg.seed, &reg.credential_id, &info.rp_id, &info.host_pubkey_b64).await
        .map_err(|_| "Unable to save pairing. Check browser storage.")?;
    #[cfg(not(feature = "alpha"))]
    bridge::finish_setup();
    tokio::select! {
        _ = endpoint.close() => {},
        _ = bridge::sleep(1500.) => {},
    }
    bridge::activate_host(&info.node_id).map_err(|_| "Reopen the app to connect".into())
}

pub fn enroll_passkey_in_app(app: rune::AppHandle<App>, info: crate::state::ParsedPairing) {
    wasm_bindgen_futures::spawn_local(async move {
        let mut submitted = false;
        if let Err(e) = enroll(&app, info, &mut submitted).await {
            app.update(move |s, tx| {
                s.interrupt_pairing(submitted, e);
                tx.instant();
            });
        }
    });
}

/// Subscribe to blind push notifications and show the real browser result.
pub fn subscribe_push_in_app(app: rune::AppHandle<App>) {
    wasm_bindgen_futures::spawn_local(async move {
        let status = bridge::notification_status();
        if status == "needs-homescreen" {
            app.update(|s, tx| {
                s.show_toast("iPhone: Share -> Add to Home Screen first for Web Push & badges");
                tx.instant();
            });
            return;
        }
        match bridge::push_subscribe().await {
            Ok(_endpoint) => {
                app.update(move |s, tx| {
                    s.push_subscribed = true;
                    s.sync_app_badge();
                    s.show_toast("Push notifications and badges enabled");
                    tx.instant();
                });
            }
            Err(e) => {
                app.update(move |s, tx| {
                    s.show_toast(format!("Push setup failed: {e}"));
                    tx.instant();
                });
            }
        }
    });
}

/// Keepalive + RTT sample (also proves the direct path is still alive).
pub fn ping(net: NetHandle) {
    let _ = net.tx.send(Cmd::Ping);
}

//! The browser-side iroh client — the **direct device-auth plane**.
//!
//! Dials the paired host's *pinned* `NodeID` over QUIC (ALPN `/sudo-touch/1`),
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

use sudo_touch_protocol::{InputEvent, IrohMessage, StreamMode};

use iroh::{Endpoint, EndpointAddr, endpoint::presets};
use iroh::endpoint::{Connection, PathId};

use crate::bridge;
use crate::state::{App, Link, PendingSudo};

thread_local! {
    /// The Remote Input opt-in, mirrored from the UI toggle so the net task can
    /// drop `StreamInput` commands without a state round trip. The JS canvas
    /// gates capture on the same flag; this is the second half of the defense.
    static REMOTE_INPUT: Cell<bool> = const { Cell::new(false) };
    /// The cloneable handle the JS-exported `stream_input_event` forwards
    /// through (the live one also lives in `App::net`).
    static NET: RefCell<Option<NetHandle>> = const { RefCell::new(None) };
}

/// Commands the UI posts to the client task.
enum Cmd {
    Approve { request_id: String, challenge_b64: String },
    Deny { request_id: String },
    Vault { action: String, payload: String },
    /// Phase 2: pull a pending request's screenshot straight over iroh,
    /// skipping the R2 archive entirely.
    ContextFetch { request_id: String },
    /// Phase 3: the voxl Live Peek stream over the same direct connection.
    StreamStart { mode: StreamMode, max_fps: u8, max_width: u16 },
    StreamStop,
    StreamInput { event: InputEvent },
    /// Phase 4: resume or abort a paused `psychoscript` VM gate.
    VmResume { vm_id: String, snapshot_b64: String, approved: bool },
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
    let err_handle = app.clone();
    let handle = NetHandle { tx };
    // The JS-exported `stream_input_event` forwards remote input through this
    // stashed clone (it cannot reach `App::net` from a free function).
    NET.with(|n| *n.borrow_mut() = Some(handle.clone()));
    wasm_bindgen_futures::spawn_local(async move {
        if let Err(e) = run(node, app, rx).await {
            err_handle.update(move |s, tx| {
                s.link = Link::Offline { fail_fast: s.rules.fail_fast_offline };
                s.show_toast(format!("iroh: {e}"));
                tx.instant();
            });
        }
    });
    handle
}

async fn run(
    node_id: String,
    app: rune::AppHandle<App>,
    mut rx: tokio::sync::mpsc::UnboundedReceiver<Cmd>,
) -> Result<(), String> {
    let endpoint_id: iroh::EndpointId = node_id
        .parse()
        .map_err(|e| format!("invalid pinned NodeID {node_id:?}: {e}"))?;

    // The browser endpoint: n0 relays for discovery and fallback, ring TLS.
    let endpoint = Endpoint::builder(presets::N0)
        .alpns(vec![sudo_touch_protocol::IROH_ALPN.to_vec()])
        .bind()
        .await
        .map_err(|e| format!("endpoint bind failed: {e}"))?;

    let conn = endpoint
        .connect(EndpointAddr::new(endpoint_id), sudo_touch_protocol::IROH_ALPN)
        .await
        .map_err(|e| format!("dial failed: {e}"))?;

    publish_link(&conn, &app);

    // Handshake: identify ourselves; the host may answer with anything.
    let hello = IrohMessage::Hello { peer_name: "sudo-touch PWA".into(), protocol_version: 1 };
    match request(&conn, &hello).await {
        Ok(reply) => {
            if let Some(reply) = reply {
                apply_event(&app, &conn, reply);
            }
        }
        Err(e) => return Err(format!("handshake failed: {e}")),
    }

    // Host-pushed events (new sudo challenges) arrive on streams the host opens.
    wasm_bindgen_futures::spawn_local(accept_loop(conn.clone(), app.clone()));

    // UI commands, one request/response stream each.
    while let Some(cmd) = rx.recv().await {
        let msg = match cmd {
            Cmd::Approve { request_id, challenge_b64 } => {
                // Face ID first: the assertion is produced by the browser's
                // platform authenticator, then shipped strictly over iroh.
                let assertion = bridge::webauthn_assert(&challenge_b64, "sudo-touch").await;
                match assertion {
                    Ok(json) => {
                        let fields: serde_json::Value =
                            serde_json::from_str(&json).map_err(|e| format!("assertion: {e}"))?;
                        IrohMessage::ApproveWebAuthn {
                            request_id,
                            credential_id: fields["credentialId"].as_str().unwrap_or_default().into(),
                            authenticator_data_b64: fields["authenticatorData"].as_str().unwrap_or_default().into(),
                            client_data_json_b64: fields["clientDataJSON"].as_str().unwrap_or_default().into(),
                            signature_b64: fields["signature"].as_str().unwrap_or_default().into(),
                        }
                    }
                    Err(e) => {
                        // Cancelled Face ID: unblock the card, tell the user.
                        app.update(move |s, tx| {
                            if let Some(p) = s.pending.iter_mut().find(|p| p.request.id == request_id) {
                                p.approving = false;
                            }
                            s.show_toast(format!("Face ID cancelled: {e}"));
                            tx.instant();
                        });
                        continue;
                    }
                }
            }
            Cmd::Deny { request_id } => IrohMessage::DenyRequest { request_id },
            Cmd::Vault { action, payload } => IrohMessage::VaultRpc { call_id: new_call_id(), action, payload_json: payload },
            Cmd::ContextFetch { request_id } => IrohMessage::ContextFetch { request_id },
            Cmd::StreamStart { mode, max_fps, max_width } => {
                IrohMessage::StreamStart { mode, max_fps, max_width }
            }
            Cmd::StreamStop => IrohMessage::StreamStop,
            Cmd::StreamInput { event } => {
                // Second half of the Remote Input gate: even if a JS listener
                // slipped through, the opt-in is checked here too.
                if !remote_input_enabled() {
                    continue;
                }
                IrohMessage::StreamInput { event }
            }
            Cmd::VmResume { vm_id, snapshot_b64, approved } => {
                IrohMessage::VmResume { vm_id, snapshot_b64, approved }
            }
            Cmd::Ping => IrohMessage::Ping { ts: bridge::now_secs() },
        };
        if let Ok(Some(reply)) = request(&conn, &msg).await {
            apply_event(&app, &conn, reply);
        }
    }

    Ok(())
}

/// One request/response round trip over a fresh bidirectional stream.
async fn request(conn: &Connection, msg: &IrohMessage) -> Result<Option<IrohMessage>, String> {
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| format!("open stream: {e}"))?;
    let frame = serde_json::to_vec(msg).map_err(|e| format!("encode: {e}"))?;
    send.write_all(&frame).await.map_err(|e| format!("write: {e}"))?;
    send.finish().map_err(|e| format!("finish: {e}"))?;
    let reply = recv
        .read_to_end(1 << 20)
        .await
        .map_err(|e| format!("read reply: {e}"))?;
    if reply.is_empty() {
        return Ok(None);
    }
    let msg: IrohMessage = serde_json::from_slice(&reply).map_err(|e| format!("decode reply: {e}"))?;
    Ok(Some(msg))
}

/// Accepts host-initiated streams on the established connection.
async fn accept_loop(conn: Connection, app: rune::AppHandle<App>) {
    loop {
        let incoming = match conn.accept_bi().await {
            Ok(incoming) => incoming,
            Err(_) => {
                app.update(|s, tx| {
                    s.link = Link::Offline { fail_fast: s.rules.fail_fast_offline };
                    s.show_toast("iroh stream closed");
                    tx.instant();
                });
                return;
            }
        };
        // accept_bi yields (SendStream, RecvStream); we only read host pushes.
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
    let rtt_ms = conn
        .rtt(PathId::ZERO)
        .map(|d| d.as_millis().min(u32::MAX as u128) as u32)
        .unwrap_or(999);
    match msg {
        IrohMessage::Hello { peer_name, .. } => {
            app.update(move |s, tx| {
                s.link = Link::Direct { rtt_ms };
                s.show_toast(format!("host handshake: {peer_name}"));
                tx.instant();
            });
        }
        IrohMessage::PendingRequests { requests } => {
            let now = bridge::now_secs();
            app.update(move |s, tx| {
                s.pending = requests
                    .into_iter()
                    .map(|request| PendingSudo {
                        seconds_left: (request.expires_at.saturating_sub(now))
                            .min(60) as u32,
                        screenshot_revealed: false,
                        approving: false,
                        context: crate::state::ContextFetch::default(),
                        request,
                    })
                    .collect();
                s.tab = crate::state::Tab::Feed;
                s.show_toast("sudo approval requested");
                tx.instant();
            });
        }
        IrohMessage::DecisionResult { request_id, accepted, message } => {
            app.update(move |s, tx| {
                s.pending.retain(|p| p.request.id != request_id);
                s.show_toast(if accepted {
                    format!("Approved — {message}")
                } else {
                    format!("Rejected — {message}")
                });
                tx.instant();
            });
        }
        IrohMessage::VaultRpcResult { ok, payload_json, .. } => {
            app.update(move |s, tx| {
                s.show_toast(if ok {
                    format!("vault: {payload_json}")
                } else {
                    format!("vault error: {payload_json}")
                });
                tx.instant();
            });
        }
        // Phase 2: one chunk of a directly-fetched screenshot. Chunks arrive as
        // host-pushed streams (and the first may ride the ContextFetch reply);
        // the app state reassembles them into the pending request's capture.
        IrohMessage::ContextBlob { request_id, mime, chunk_idx, total_chunks, data_b64 } => {
            app.update(move |s, tx| {
                if let Some(p) = s.pending.iter_mut().find(|p| p.request.id == request_id) {
                    p.context.ingest(&mime, chunk_idx, total_chunks, &data_b64);
                    if p.context.complete() {
                        s.show_toast("Screenshot received over direct iroh — R2 skipped");
                    }
                }
                tx.instant();
            });
        }
        // Phase 3: one Live Peek frame. Decoded off-state on the JS canvas
        // (`VideoDecoder` for H.264, bitmap fallback for JPEG); state only
        // tracks the sequence, codec, and measured fps.
        IrohMessage::StreamFrame { seq, ts_us, width, height, keyframe, codec, data_b64 } => {
            bridge::stream_frame(seq, ts_us, width, height, keyframe, &codec, &data_b64);
            let codec = normalize_codec(&codec);
            app.update(move |s, tx| {
                if s.stream.active {
                    s.stream.frame_seq = s.stream.frame_seq.max(seq);
                    s.stream.codec = codec;
                    s.stream.blocked_reason = None;
                    tx.instant();
                }
            });
        }
        // The host ended the stream (blocklist hit, disarm, or its own stop).
        IrohMessage::StreamStop => {
            app.update(move |s, tx| {
                s.end_stream(false);
                drop(s.live_peek_sheet.close());
                s.show_toast("Live Peek stopped by the host");
                tx.instant();
            });
        }
        // Phase 4: a psychoscript gate suspended mid-run and teleported its VM
        // here. The gate's own `requestApproval(reason)` string rides inside
        // `metadata_json`; the snapshot resumes on the host after Face ID.
        IrohMessage::VmTeleport { vm_id, title, snapshot_b64, metadata_json } => {
            let reason = vm_gate_reason(&metadata_json, &title);
            app.update(move |s, tx| {
                s.vm_gates.push(crate::state::VmGate {
                    vm_id,
                    title,
                    reason,
                    metadata_json,
                    snapshot_b64,
                });
                s.tab = crate::state::Tab::Feed;
                s.show_toast("psychoscript gate paused — VM teleported to this device");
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
        s.link = Link::Direct { rtt_ms };
        tx.instant();
    });
}

fn new_call_id() -> String {
    format!("call-{}", bridge::now_secs())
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
/// `globalThis.stWasm.stream_input_event(json)` by wasm-bindgen and forwarded
/// over the direct iroh stream — only while the opt-in is enabled.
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

/// Approve a pending request with a Face ID assertion.
pub fn approve(net: NetHandle, request_id: String, challenge_b64: String) {
    let _ = net.tx.send(Cmd::Approve { request_id, challenge_b64 });
}

/// Deny a pending request — never needs the authenticator.
pub fn deny(net: NetHandle, request_id: String) {
    let _ = net.tx.send(Cmd::Deny { request_id });
}

/// Run a Deadbolt vault RPC over the direct stream (unlock/new/search/copy).
pub fn vault_rpc(net: NetHandle, action: &str, payload: &str) {
    let _ = net.tx.send(Cmd::Vault {
        action: action.into(),
        payload: payload.into(),
    });
}

/// Phase 2: fetch a pending request's screenshot `ContextFetch` → `ContextBlob`
/// over the direct stream — R2 is never involved.
pub fn context_fetch(net: NetHandle, request_id: String) {
    let _ = net.tx.send(Cmd::ContextFetch { request_id });
}

/// Phase 3: start the voxl Live Peek stream over the direct connection.
pub fn stream_start(net: NetHandle, mode: StreamMode, max_fps: u8, max_width: u16) {
    let _ = net.tx.send(Cmd::StreamStart { mode, max_fps, max_width });
}

/// Phase 3: stop the Live Peek stream.
pub fn stream_stop(net: NetHandle) {
    let _ = net.tx.send(Cmd::StreamStop);
}

/// Phase 3: forward one remote-input event (gated by the opt-in again in `run`).
pub fn stream_input(net: NetHandle, event: InputEvent) {
    let _ = net.tx.send(Cmd::StreamInput { event });
}

/// Phase 4: resume (Face ID) or abort a paused psychoscript VM gate.
pub fn vm_resume(net: NetHandle, vm_id: String, snapshot_b64: String, approved: bool) {
    let _ = net.tx.send(Cmd::VmResume { vm_id, snapshot_b64, approved });
}

/// Keepalive + RTT sample (also proves the direct path is still alive).
pub fn ping(net: NetHandle) {
    let _ = net.tx.send(Cmd::Ping);
}
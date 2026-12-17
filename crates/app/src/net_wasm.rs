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

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use sudo_touch_protocol::{
    IROH_ALPN_AUTH, IROH_ALPN_STREAM, IROH_ALPN_VAULT, InputEvent, IrohMessage, StreamMode,
    pairing_fingerprint,
};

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
    Deny { request_id: String, reason: Option<String> },
    VaultUnlock,
    VaultLock,
    Vault { action: String, payload: String },
    /// Phase 2: pull a pending request's screenshot straight over iroh auth lane.
    ContextFetch { request_id: String },
    /// Phase 3: the voxl Live Peek stream over `/sudo-touch/stream/1`.
    StreamStart { mode: StreamMode, max_fps: u8, max_width: u16 },
    StreamStop,
    StreamInput { event: InputEvent },
    /// Quick Shell over `/sudo-touch/stream/1`.
    ShellOpen { session_id: String, cols: u16, rows: u16, command: Option<String> },
    ShellInput { session_id: String, data_b64: String },
    ShellClose { session_id: String },
    /// Pairing completion over `/sudo-touch/auth/1`.
    PairComplete {
        pairing_token: String,
        device_name: String,
        rp_id: String,
    },
    /// Phase 4: resume or abort a paused `psychoscript` VM gate.
    VmResume {
        vm_id: String,
        challenge_b64: String,
        approved: bool,
        reason: Option<String>,
    },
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

    // The browser endpoint advertises all three ALPN lanes on one UDP/relay identity.
    let endpoint = Endpoint::builder(presets::N0)
        .alpns(vec![
            IROH_ALPN_AUTH.to_vec(),
            IROH_ALPN_STREAM.to_vec(),
            IROH_ALPN_VAULT.to_vec(),
        ])
        .bind()
        .await
        .map_err(|e| format!("endpoint bind failed: {e}"))?;

    let auth_conn = endpoint
        .connect(EndpointAddr::new(endpoint_id), IROH_ALPN_AUTH)
        .await
        .map_err(|e| format!("auth lane dial failed: {e}"))?;

    publish_link(&auth_conn, &app);

    // Handshake: identify ourselves on the auth lane.
    let hello = IrohMessage::Hello { peer_name: "sudo-touch PWA".into(), protocol_version: 1 };
    match request(&auth_conn, &hello).await {
        Ok(reply) => {
            if let Some(reply) = reply {
                apply_event(&app, &auth_conn, reply);
            }
        }
        Err(e) => return Err(format!("handshake failed: {e}")),
    }

    // Host-pushed events (new sudo challenges, ContextBlob, VmTeleport) arrive on auth_conn.
    wasm_bindgen_futures::spawn_local(accept_loop(auth_conn.clone(), app.clone()));

    let mut stream_conn: Option<Connection> = None;
    let mut vault_conn: Option<Connection> = None;

    // UI commands routed strictly to their dedicated ALPN lane.
    while let Some(cmd) = rx.recv().await {
        match cmd {
            Cmd::Approve { request_id, challenge_b64 } => {
                // Face ID first: the assertion is produced by the browser's
                // platform authenticator, then shipped strictly over the auth lane.
                let assertion = bridge::webauthn_assert(&challenge_b64, "sudo-touch").await;
                let msg = match assertion {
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
                        app.update(move |s, tx| {
                            if let Some(p) = s.pending.iter_mut().find(|p| p.request.id == request_id) {
                                p.approving = false;
                            }
                            s.show_toast(format!("Face ID cancelled: {e}"));
                            tx.instant();
                        });
                        continue;
                    }
                };
                if let Ok(Some(reply)) = request(&auth_conn, &msg).await {
                    apply_event(&app, &auth_conn, reply);
                }
            }
            Cmd::Deny { request_id, reason } => {
                let msg = IrohMessage::DenyRequest { request_id, reason };
                if let Ok(Some(reply)) = request(&auth_conn, &msg).await {
                    apply_event(&app, &auth_conn, reply);
                }
            }
            Cmd::ContextFetch { request_id } => {
                let msg = IrohMessage::ContextFetch { request_id };
                if let Ok(Some(reply)) = request(&auth_conn, &msg).await {
                    apply_event(&app, &auth_conn, reply);
                }
            }
            Cmd::VmResume { vm_id, challenge_b64, approved, reason } => {
                let assertion = if approved {
                    match bridge::webauthn_assert(&challenge_b64, "sudo-touch").await {
                        Ok(json) => {
                            let fields: serde_json::Value = match serde_json::from_str(&json) {
                                Ok(fields) => fields,
                                Err(e) => {
                                    app.update(move |s, tx| {
                                        s.show_toast(format!("VM gate assertion failed: {e}"));
                                        tx.instant();
                                    });
                                    continue;
                                }
                            };
                            (
                                Some(fields["credentialId"].as_str().unwrap_or_default().into()),
                                Some(fields["authenticatorData"].as_str().unwrap_or_default().into()),
                                Some(fields["clientDataJSON"].as_str().unwrap_or_default().into()),
                                Some(fields["signature"].as_str().unwrap_or_default().into()),
                            )
                        }
                        Err(e) => {
                            app.update(move |s, tx| {
                                s.show_toast(format!("VM gate Face ID cancelled: {e}"));
                                tx.instant();
                            });
                            continue;
                        }
                    }
                } else {
                    (None, None, None, None)
                };
                let msg = IrohMessage::VmResume {
                    vm_id: vm_id.clone(),
                    approved,
                    reason,
                    credential_id: assertion.0,
                    authenticator_data_b64: assertion.1,
                    client_data_json_b64: assertion.2,
                    signature_b64: assertion.3,
                };
                match request(&auth_conn, &msg).await {
                    Ok(Some(IrohMessage::DecisionResult {
                        request_id,
                        accepted,
                        message,
                    })) if request_id == vm_id => {
                        app.update(move |s, tx| {
                            if accepted {
                                s.vm_gates.retain(|gate| gate.vm_id != vm_id);
                                s.sync_app_badge();
                                s.show_toast(if approved {
                                    "VM resumed · Face ID — the psychoscript gate continues on the host"
                                } else {
                                    "VM aborted — the gate program returns { status: \"aborted\" }"
                                });
                            } else {
                                s.show_toast(format!("VM gate rejected — {message}"));
                            }
                            tx.instant();
                        });
                    }
                    Ok(Some(reply)) => apply_event(&app, &auth_conn, reply),
                    Ok(None) => {
                        app.update(|s, tx| {
                            s.show_toast("VM gate response unavailable");
                            tx.instant();
                        });
                    }
                    Err(e) => {
                        app.update(move |s, tx| {
                            s.show_toast(format!("VM gate response failed: {e}"));
                            tx.instant();
                        });
                    }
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
            Cmd::StreamStart { mode, max_fps, max_width } => {
                let conn = match &stream_conn {
                    Some(c) => c.clone(),
                    None => {
                        match endpoint.connect(EndpointAddr::new(endpoint_id), IROH_ALPN_STREAM).await {
                            Ok(c) => {
                                wasm_bindgen_futures::spawn_local(accept_loop(c.clone(), app.clone()));
                                stream_conn = Some(c.clone());
                                c
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    s.stream.blocked_reason = Some(format!("Stream lane failed: {e}"));
                                    tx.instant();
                                });
                                continue;
                            }
                        }
                    }
                };
                let _ = request(&conn, &IrohMessage::StreamStart { mode, max_fps, max_width }).await;
            }
            Cmd::StreamStop => {
                if let Some(conn) = stream_conn.take() {
                    let _ = request(&conn, &IrohMessage::StreamStop).await;
                    conn.close(0u32.into(), b"stream stopped");
                }
            }
            Cmd::StreamInput { event } => {
                if !remote_input_enabled() {
                    continue;
                }
                if let Some(conn) = &stream_conn {
                    let _ = request(conn, &IrohMessage::StreamInput { event }).await;
                }
            }
            Cmd::ShellOpen { session_id, cols, rows, command } => {
                let conn = match &stream_conn {
                    Some(c) => c.clone(),
                    None => {
                        match endpoint.connect(EndpointAddr::new(endpoint_id), IROH_ALPN_STREAM).await {
                            Ok(c) => {
                                wasm_bindgen_futures::spawn_local(accept_loop(c.clone(), app.clone()));
                                stream_conn = Some(c.clone());
                                c
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    s.push_shell_output(format!("stream lane failed: {e}"), Some(1));
                                    tx.instant();
                                });
                                continue;
                            }
                        }
                    }
                };
                if let Ok(Some(reply)) = request(
                    &conn,
                    &IrohMessage::ShellOpen { session_id, cols, rows, command },
                )
                .await
                {
                    apply_event(&app, &conn, reply);
                }
            }
            Cmd::ShellInput { session_id, data_b64 } => {
                if let Some(conn) = &stream_conn {
                    let _ = request(conn, &IrohMessage::ShellInput { session_id, data_b64 }).await;
                }
            }
            Cmd::ShellClose { session_id } => {
                if let Some(conn) = &stream_conn {
                    let _ = request(conn, &IrohMessage::ShellClose { session_id }).await;
                }
            }
            Cmd::VaultUnlock => {
                let conn = match &vault_conn {
                    Some(c) => c.clone(),
                    None => {
                        match endpoint.connect(EndpointAddr::new(endpoint_id), IROH_ALPN_VAULT).await {
                            Ok(c) => {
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
                        match bridge::webauthn_assert(&challenge_b64, "sudo-touch").await {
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
                                if let Ok(Some(reply)) = request(&conn, &unlock).await {
                                    apply_event(&app, &conn, reply);
                                }
                            }
                            Err(e) => {
                                app.update(move |s, tx| {
                                    s.vault_unlocked = false;
                                    s.vault_ttl_secs = 0;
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
                if let Some(conn) = vault_conn.take() {
                    if let Ok(Some(reply)) = request(&conn, &IrohMessage::VaultLock).await {
                        apply_event(&app, &conn, reply);
                    }
                    conn.close(0u32.into(), b"vault locked");
                }
            }
            Cmd::Vault { action, payload } => {
                let Some(conn) = &vault_conn else {
                    app.update(|s, tx| {
                        s.vault_unlocked = false;
                        s.show_toast("Unlock Vault with Face ID first");
                        tx.instant();
                    });
                    continue;
                };
                let msg = IrohMessage::VaultRpc {
                    call_id: new_call_id(),
                    action,
                    payload_json: payload,
                };
                if let Ok(Some(reply)) = request(conn, &msg).await {
                    apply_event(&app, conn, reply);
                }
            }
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
                s.sync_app_badge();
                s.show_toast("sudo approval requested");
                tx.instant();
            });
        }
        IrohMessage::DecisionResult { request_id, accepted, message } => {
            app.update(move |s, tx| {
                s.pending.retain(|p| p.request.id != request_id);
                s.sync_app_badge();
                s.show_toast(if accepted {
                    format!("Approved — {message}")
                } else {
                    format!("Rejected — {message}")
                });
                tx.instant();
            });
        }
        IrohMessage::VaultSessionState { unlocked, expires_in_secs, message } => {
            app.update(move |s, tx| {
                s.vault_unlocked = unlocked;
                s.vault_ttl_secs = expires_in_secs;
                s.show_toast(message);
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
        IrohMessage::VmTeleport {
            vm_id,
            title,
            snapshot_b64: _,
            metadata_json,
            webauthn_challenge_b64,
        } => {
            let reason = vm_gate_reason(&metadata_json, &title);
            app.update(move |s, tx| {
                s.vm_gates.push(crate::state::VmGate {
                    vm_id,
                    title,
                    reason,
                    metadata_json,
                    webauthn_challenge_b64,
                });
                s.tab = crate::state::Tab::Feed;
                s.sync_app_badge();
                s.show_toast("psychoscript gate paused — VM teleported to this device");
                tx.instant();
            });
        }
        IrohMessage::ShellOutput { session_id: _, data_b64, exited } => {
            let text = B64
                .decode(data_b64)
                .map(|b| String::from_utf8_lossy(&b).into_owned())
                .unwrap_or_default();
            app.update(move |s, tx| {
                s.push_shell_output(text, exited);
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

/// Deny a pending request with an optional sanitized note — never needs the authenticator.
pub fn deny(net: NetHandle, request_id: String, reason: Option<String>) {
    let _ = net.tx.send(Cmd::Deny { request_id, reason });
}

/// Request a Face ID WebAuthn challenge + unlock on `/sudo-touch/vault/1`.
pub fn vault_unlock(net: NetHandle) {
    let _ = net.tx.send(Cmd::VaultUnlock);
}

/// Immediately lock the `/sudo-touch/vault/1` session.
pub fn vault_lock(net: NetHandle) {
    let _ = net.tx.send(Cmd::VaultLock);
}

/// Run a Deadbolt vault RPC strictly over `/sudo-touch/vault/1`.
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

/// Start a Quick Shell command or session over `/sudo-touch/stream/1`.
pub fn shell_open(net: NetHandle, session_id: String, cols: u16, rows: u16, command: Option<String>) {
    let _ = net.tx.send(Cmd::ShellOpen { session_id, cols, rows, command });
}

/// Forward base64-encoded stdin bytes to an open Quick Shell session.
pub fn shell_input(net: NetHandle, session_id: String, data_b64: String) {
    let _ = net.tx.send(Cmd::ShellInput { session_id, data_b64 });
}

/// Close an open Quick Shell session.
pub fn shell_close(net: NetHandle, session_id: String) {
    let _ = net.tx.send(Cmd::ShellClose { session_id });
}

/// Complete QR pairing over `/sudo-touch/auth/1`.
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

/// Run an ephemeral edge check via Worker `POST /api/sandbox/check`.
pub fn run_sandbox_check(app: rune::AppHandle<App>, command: String, box_id: String) {
    wasm_bindgen_futures::spawn_local(async move {
        let out = match bridge::sandbox_check(&command, &box_id).await {
            Ok(json) => {
                let v: serde_json::Value = serde_json::from_str(&json).unwrap_or_default();
                let stdout = v["stdout"].as_str().unwrap_or(&json).to_string();
                let exit = v["exit_code"].as_i64().map(|c| c as i32);
                (stdout, exit)
            }
            Err(err) => (err, Some(1)),
        };
        app.update(move |s, tx| {
            s.push_shell_output(out.0, out.1);
            tx.instant();
        });
    });
}

/// Trigger browser QR scanner and auto-pair from result.
pub fn scan_qr_into_app(app: rune::AppHandle<App>) {
    wasm_bindgen_futures::spawn_local(async move {
        match bridge::scan_qr_code().await {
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

/// Enroll platform Face ID / Touch ID passkey from Setup sheet.
pub fn enroll_passkey_in_app(app: rune::AppHandle<App>, rp_id: String) {
    wasm_bindgen_futures::spawn_local(async move {
        match bridge::enroll_passkey(&rp_id).await {
            Ok(_) => {
                app.update(|s, tx| {
                    s.passkey_enrolled = true;
                    s.show_toast("Face ID passkey enrolled on this device");
                    tx.instant();
                });
            }
            Err(e) => {
                app.update(move |s, tx| {
                    s.show_toast(format!("Passkey enrollment failed: {e}"));
                    tx.instant();
                });
            }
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
            Ok(endpoint) => {
                app.update(move |s, tx| {
                    s.push_subscribed = true;
                    s.sync_app_badge();
                    s.show_toast(format!("Push & icon badges enabled ({endpoint})"));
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

/// Phase 4: resume (Face ID) or abort a paused psychoscript VM gate.
pub fn vm_resume(
    net: NetHandle,
    vm_id: String,
    challenge_b64: String,
    approved: bool,
    reason: Option<String>,
) {
    let _ = net.tx.send(Cmd::VmResume {
        vm_id,
        challenge_b64,
        approved,
        reason,
    });
}

/// Keepalive + RTT sample (also proves the direct path is still alive).
pub fn ping(net: NetHandle) {
    let _ = net.tx.send(Cmd::Ping);
}

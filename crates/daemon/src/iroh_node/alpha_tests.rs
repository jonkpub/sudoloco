//! Run against the production router with discovery and relays disabled.
use super::*;
use sudoloco_protocol::DeliveryChange;

fn loopback() -> anyhow::Result<iroh::endpoint::Builder> {
    Ok(Endpoint::builder(iroh::endpoint::presets::Minimal)
        .relay_mode(iroh::RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?)
}

async fn request(conn: &Connection, msg: IrohMessage) -> anyhow::Result<Option<IrohMessage>> {
    let (mut send, mut recv) = conn.open_bi().await?;
    // The WASM client writes one JSON message and half-closes the stream.
    send.write_all(&serde_json::to_vec(&msg)?).await?;
    send.finish()?;
    let bytes = recv.read_to_end(1 << 20).await?;
    if bytes.is_empty() { return Ok(None); }
    Ok(Some(serde_json::from_slice(&bytes)?))
}

#[tokio::test]
async fn alpha_router_is_auth_only_and_rejects_other_commands() -> anyhow::Result<()> {
    assert_eq!(HOST_LANES, &[(IROH_ALPN_AUTH, IrohLane::Auth)]);
    let phone = loopback()?.bind().await?;
    let dir = std::env::temp_dir().join(format!("sl-alpha-{}", crate::decision::new_request_id()));
    let cfg = crate::Config {
        pam_socket: dir.join("pam.sock"),
        agent_socket: dir.join("agent.sock"),
        data_dir: dir.clone(),
        worker_url: None,
        webauthn_rp_id: "phone.example.org".into(),
        hostname_override: None,
        disarmed: false,
    };
    let mut state = crate::state::State::new("test")?;
    let peer = phone.id().to_string();
    state.upsert_peer(PairedPeer {
        peer_node_id: peer.clone(),
        device_name: "phone".into(),
        webauthn_cred_id: None,
        webauthn_pubkey_b64: None,
        capabilities: crate::alpha::PHONE,
    });
    state.save(&cfg.state_path())?;
    let saved = std::fs::read(cfg.state_path())?;
    let ctx = Ctx::new(&cfg, state)?;
    ctx.screens.insert(Some("r"), "shot", "image/webp", b"test".to_vec());
    let (host, router) = bind_host(&ctx, loopback()?).await?;
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        let auth = phone.connect(host.addr(), IROH_ALPN_AUTH).await?;
        let status = request(&auth, IrohMessage::Hello {
            peer_name: "phone".into(), protocol_version: 1,
        }).await?;
        assert!(matches!(status, Some(IrohMessage::HostStatus { rules, phone_token: None, .. })
            if *rules == crate::alpha::rules()));
        for protocol in [IROH_ALPN_STREAM, IROH_ALPN_VAULT] {
            assert!(phone.connect(host.addr(), protocol).await.is_err());
        }
        for message in [
            IrohMessage::ContextFetch { request_id: "r".into() },
            IrohMessage::ChangeDelivery { change: DeliveryChange::Forward(true) },
            IrohMessage::ChangeDelivery { change: DeliveryChange::Policy { expected: None, script: None } },
            IrohMessage::PeerTransferAccept { transfer_id: "id".into() },
            IrohMessage::StreamStop,
            IrohMessage::ShellOpen { session_id: "id".into(), cols: 80, rows: 24, command: None },
            IrohMessage::SecretLeaseListRequest,
            IrohMessage::VaultChallengeRequest,
            IrohMessage::VaultRpc { call_id: "id".into(), action: "list".into(), payload_json: "{}".into() },
        ] {
            assert!(request(&auth, message).await?.is_none());
        }
        assert_eq!(std::fs::read(cfg.state_path())?, saved);
        assert!(ctx.transfers.is_empty());
        assert!(ctx.shell_sessions.lock().unwrap().is_empty());
        assert!(!ctx.vault_sessions.is_unlocked(&peer));
        assert!(matches!(request(&auth, IrohMessage::DenyRequest {
            request_id: "missing".into(), reason: None,
        }).await?, Some(IrohMessage::DecisionResult { accepted: false, .. })));
        assert!(matches!(request(&auth, IrohMessage::Ping { ts: 12 }).await?,
            Some(IrohMessage::Pong { ts: 12 })));

        // Complete a synthetic request, skip the live event and reconnect.
        // A history response is read-only and grants no new approval.
        let engine = ctx.clone();
        let task = tokio::spawn(async move {
            crate::decision::decide_sudo(&engine, &sudoloco_protocol::PamSocketRequest {
                user: "root".into(), ruser: "user".into(), pid: 123,
                cwd: "/".into(), tty: String::new(), command: "sudo id".into(),
                process_chain: vec!["shell".into(), "sudo".into()],
            }).await
        });
        let (mut send, mut recv) = auth.accept_bi().await?;
        send.finish()?;
        let Some(IrohMessage::PendingRequests { requests }) = read_msg(&mut recv).await? else {
            anyhow::bail!("missing approval prompt");
        };
        assert_eq!(requests.len(), 1);
        let id = requests[0].id.clone();
        let reply = IrohMessage::ReplyRequest { request_id: id.clone(), message: "Show the test".into() };
        assert!(matches!(request(&auth, reply.clone()).await?,
            Some(IrohMessage::DecisionResult { accepted: true, .. })));
        let (outcome, record) = task.await?;
        assert!(!outcome.approved);
        assert_eq!(record.decision.method, sudoloco_protocol::DecisionMethod::Replied);
        assert_eq!(outcome.feedback, Some(sudoloco_protocol::AgentFeedback::Reply("Show the test".into())));
        auth.close(0u32.into(), b"page closed");
        let again = phone.connect(host.addr(), IROH_ALPN_AUTH).await?;
        for query in [
            IrohMessage::FeedHistoryRequest,
            IrohMessage::DecisionPoll { ids: vec![id] },
        ] {
            let Some(IrohMessage::FeedHistory { audits, notifications, next: None }) = request(&again, query).await? else {
                anyhow::bail!("missing signed history");
            };
            assert!(notifications.is_empty());
            assert_eq!(audits, vec![record.clone()]);
            sudoloco_protocol::verify_chain(&audits, &ctx.host_signing_key()?.verifying_key())?;
        }
        assert!(matches!(request(&again, IrohMessage::DecisionPoll { ids: vec!["missing".into()] }).await?,
            Some(IrohMessage::FeedHistory { audits, .. }) if audits.is_empty()));
        assert!(request(&again, IrohMessage::DecisionPoll { ids: vec![] }).await?.is_none());
        assert!(request(&again, IrohMessage::DecisionPoll { ids: vec!["x".into(); 65] }).await?.is_none());
        assert!(matches!(request(&again, reply).await?,
            Some(IrohMessage::DecisionResult { accepted: false, .. })));
        assert!(ctx.pending.lock().unwrap().is_empty());
        let saved = std::fs::read_to_string(cfg.state_path())?;
        assert!(!saved.contains("sudo id") && !saved.contains("Show the test"));
        for (lane, node) in [(IrohLane::Auth, "unknown"), (IrohLane::Stream, peer.as_str())] {
            let mut out = Vec::new();
            handle_lane_message(&ctx, lane, node, &mut ReplySink::Buffer(&mut out),
                IrohMessage::FeedHistoryRequest).await?;
            assert!(out.is_empty());
        }
        // An active phone must also lose the stale prompt when both CLI
        // changes happen before a single control refresh.
        let engine = ctx.clone();
        let pending = tokio::spawn(async move {
            crate::decision::decide_sudo(&engine, &sudoloco_protocol::PamSocketRequest {
                user: "root".into(), ruser: "user".into(), pid: 456,
                cwd: "/".into(), tty: String::new(), command: "sudo id".into(),
                process_chain: vec![],
            }).await
        });
        let (mut send, mut recv) = again.accept_bi().await?;
        send.finish()?;
        assert!(matches!(read_msg(&mut recv).await?, Some(IrohMessage::PendingRequests { .. })));
        crate::toggle_state(&cfg, Some(false), None, None)?;
        crate::toggle_state(&cfg, Some(true), None, None)?;
        ctx.refresh_controls()?;
        let _ = again.closed().await;
        let (refused, _) = pending.await?;
        assert!(!refused.approved && ctx.pending.lock().unwrap().is_empty());
        assert_eq!(ctx.state.lock().unwrap().history.page(None), vec![record.clone()]);
        // Revoking an active pairing drops the window immediately. A later
        // enrollment, even using the same NodeID, must start with an empty page.
        let prior = {
            let mut state = ctx.state.lock().unwrap();
            let saved_peer = state.find_peer(&peer).unwrap().clone();
            assert!(state.remove_peer(&peer));
            saved_peer
        };
        let mut denied = Vec::new();
        handle_lane_message(&ctx, IrohLane::Auth, &peer, &mut ReplySink::Buffer(&mut denied),
            IrohMessage::FeedHistoryRequest).await?;
        assert!(denied.is_empty());
        ctx.state.lock().unwrap().upsert_peer(prior);
        let mut fresh = Vec::new();
        handle_lane_message(&ctx, IrohLane::Auth, &peer, &mut ReplySink::Buffer(&mut fresh),
            IrohMessage::FeedHistoryRequest).await?;
        assert!(matches!(fresh.as_slice(), [IrohMessage::FeedHistory { audits, .. }] if audits.is_empty()));
        Ok::<_, anyhow::Error>(())
    }).await;
    router.shutdown().await?;
    phone.close().await;
    std::fs::remove_dir_all(dir)?;
    result?
}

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
    write_msg(&mut send, &msg).await?;
    send.finish()?;
    read_msg(&mut recv).await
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
        Ok::<_, anyhow::Error>(())
    }).await;
    router.shutdown().await?;
    phone.close().await;
    std::fs::remove_dir_all(dir)?;
    result?
}

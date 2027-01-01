//! Owner-only local device control. The running daemon is the sole writer.
//! This removes a direct pairing. Worker grants and push endpoints have a
//! separate lifetime and must be retired separately.
use crate::{Config, Ctx, state::State};
use anyhow::{Context, ensure};
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

pub async fn request(cfg: &Config, node: &str) -> anyhow::Result<()> {
    control(cfg, node, None).await
}

pub async fn vault_writes(cfg: &Config, node: &str, enabled: bool) -> anyhow::Result<()> {
    control(cfg, node, Some(enabled)).await
}

async fn control(cfg: &Config, node: &str, write: Option<bool>) -> anyhow::Result<()> {
    let id = node.trim().to_ascii_lowercase();
    ensure!(
        id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()),
        "supply the full 64-character NodeID from loco status"
    );
    let current = State::load(&cfg.state_path())?;
    ensure!(current.find_peer(&id).is_some(), "device not paired");
    let host = current.iroh_node_id()?;
    tokio::time::timeout(TIMEOUT, async {
        let mut socket = UnixStream::connect(cfg.data_dir.join("revoke.sock"))
            .await
            .context("start loco before changing a pairing")?;
        ensure!(
            socket.peer_cred()?.uid() == std::fs::metadata(cfg.state_path())?.uid(),
            "unexpected daemon user"
        );
        if let Some(enabled) = write {
            socket.write_all(&[b'W', u8::from(enabled)]).await?;
        }
        socket.write_all(host.as_bytes()).await?;
        socket.write_all(id.as_bytes()).await?;
        ensure!(
            socket.read_u8().await? == 1,
            "host did not confirm change, check status"
        );
        Ok(())
    })
    .await
    .context("no control acknowledgement, check host status")?
}

pub async fn serve(ctx: Arc<Ctx>) -> anyhow::Result<()> {
    let path = ctx.state_path.with_file_name("revoke.sock");
    if let Ok(meta) = std::fs::symlink_metadata(&path) {
        ensure!(
            meta.file_type().is_socket(),
            "unexpected file in socket path"
        );
        ensure!(
            UnixStream::connect(&path).await.is_err(),
            "host control already running"
        );
    }
    let listener = crate::bind_unix_socket(&path, 0o600)?;
    let owner = std::fs::metadata(path)?.uid();
    loop {
        let (mut socket, _) = listener.accept().await?;
        if socket.peer_cred().ok().is_none_or(|who| who.uid() != owner) {
            continue;
        }
        // A non-hex prefix makes old daemons reject this instead of revoking.
        let mut ids = [0u8; 128];
        let frame = async {
            let first = socket.read_u8().await?;
            let mode = if first == b'W' {
                let mode = socket.read_u8().await?;
                socket.read_exact(&mut ids).await?;
                Some(mode)
            } else {
                ids[0] = first;
                socket.read_exact(&mut ids[1..]).await?;
                None
            };
            Ok::<_, std::io::Error>(mode)
        };
        let Ok(Ok(mode)) = tokio::time::timeout(TIMEOUT, frame).await else {
            continue;
        };
        let ok = std::str::from_utf8(&ids)
            .ok()
            .filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit()))
            .is_some_and(|s| match mode {
                None => revoke(&ctx, &s[..64], &s[64..]).is_ok(),
                #[cfg(not(feature = "alpha"))]
                Some(value @ 0..=1) => permit_write(&ctx, &s[..64], &s[64..], value == 1).is_ok(),
                _ => false,
            });
        let _ = socket.write_u8(u8::from(ok)).await;
    }
}

#[cfg(not(feature = "alpha"))]
fn permit_write(ctx: &Arc<Ctx>, host: &str, node: &str, allowed: bool) -> anyhow::Result<()> {
    let mut st = ctx.state.lock().unwrap();
    let _guard = crate::state_lock(&ctx.state_path)?;
    let mut disk = State::load(&ctx.state_path)?;
    ensure!(
        disk.host_id == st.host_id && disk.iroh_node_id()? == host && st.iroh_node_id()? == host,
        "host identity changed"
    );
    let local = st
        .paired_peers
        .iter_mut()
        .find(|p| p.peer_node_id == node)
        .context("unpaired")?;
    let saved = disk
        .paired_peers
        .iter_mut()
        .find(|p| p.peer_node_id == node)
        .context("unpaired")?;
    ensure!(
        local.webauthn_pubkey_b64 == saved.webauthn_pubkey_b64,
        "pairing changed"
    );
    ensure!(
        !allowed || local.capabilities.can_vault,
        "vault unavailable"
    );
    saved.capabilities.can_vault_write = allowed;
    disk.save(&ctx.state_path)?;
    local.capabilities.can_vault_write = allowed;
    ctx.vault_sessions.grant_changed(node);
    Ok(())
}

fn revoke(ctx: &Arc<Ctx>, host: &str, node: &str) -> anyhow::Result<()> {
    let mut st = ctx.state.lock().unwrap();
    let _guard = crate::state_lock(&ctx.state_path)?;
    let mut disk = State::load(&ctx.state_path)?;
    ensure!(
        disk.host_id == st.host_id && disk.iroh_node_id()? == host && st.iroh_node_id()? == host,
        "host identity changed"
    );
    ensure!(disk.remove_peer(node), "device no longer paired");
    disk.save(&ctx.state_path)?;
    st.remove_peer(node);
    // A replacement phone must never inherit the old phone’s live prompts.
    #[cfg(feature = "alpha")]
    ctx.pending.lock().unwrap().clear();
    // Stop old connections before a new pairing can be committed.
    crate::iroh_node::close_device(ctx, node);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::iroh_node::TransferRoute;
    use crate::state::PairedPeer;

    fn two_phones(a: &str, b: &str) -> (Config, Arc<Ctx>) {
        let dir = std::env::temp_dir().join(format!("sl-admin-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".to_owned(),
            hostname_override: None,
            disarmed: false,
        };
        let mut state = State::new("workstation").unwrap();
        for node in [a, b] {
            state.upsert_peer(PairedPeer {
                peer_node_id: node.to_owned(),
                device_name: "phone".into(),
                webauthn_cred_id: None,
                webauthn_pubkey_b64: None,
                capabilities: Default::default(),
            });
        }
        state.save(&cfg.state_path()).unwrap();
        let ctx = Ctx::new(&cfg, state).unwrap();
        (cfg, ctx)
    }

    #[tokio::test]
    async fn revoke_disconnects_one_device_and_survives_later_writes() {
        let (a, b) = ("ab".repeat(32), "cd".repeat(32));
        let (cfg, ctx) = two_phones(&a, &b);
        let dir = cfg.data_dir.clone();
        for node in [&a, &b] {
            ctx.vault_sessions.mark_unlocked(node);
            ctx.shell_sessions
                .lock()
                .unwrap()
                .insert(node.clone(), node.clone());
        }
        ctx.transfers.insert(
            "transfer",
            TransferRoute {
                from_hex: b.clone(),
                to_hex: a.clone(),
            },
        );
        let mut revoked = ctx.revocations.subscribe();
        assert!(revoke(&ctx, &b, &a).is_err());
        assert!(ctx.paired_node_ids().contains(&a));
        let listener = tokio::spawn(serve(ctx.clone()));
        for _ in 0..100 {
            if dir.join("revoke.sock").exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        // Force an atomic write failure without changing filesystem permissions.
        let blocked = cfg.state_path().with_extension("json.tmp");
        std::fs::create_dir(&blocked).unwrap();
        assert!(vault_writes(&cfg, &a, true).await.is_err());
        assert!(
            !ctx.state
                .lock()
                .unwrap()
                .find_peer(&a)
                .unwrap()
                .capabilities
                .can_vault_write
        );
        assert!(request(&cfg, &a).await.is_err());
        assert!(ctx.paired_node_ids().contains(&a));
        assert!(ctx.vault_sessions.is_unlocked(&a));
        assert!(revoked.try_recv().is_err());
        std::fs::remove_dir(&blocked).unwrap();
        #[cfg(feature = "alpha")]
        {
            // Send a real write request to the control socket, with a
            // previously vault-capable pairing. Only revoke is allowed.
            let before = std::fs::read(cfg.state_path()).unwrap();
            for enable in [true, false] {
                assert!(vault_writes(&cfg, &a, enable).await.is_err());
            }
            assert_eq!(std::fs::read(cfg.state_path()).unwrap(), before);
            assert!(ctx.vault_sessions.is_unlocked(&a));
        }
        #[cfg(not(feature = "alpha"))]
        {
            vault_writes(&cfg, &a, true).await.unwrap();
            assert!(!ctx.vault_sessions.is_unlocked(&a));
            assert!(ctx.vault_sessions.is_unlocked(&b));
            assert!(
                State::load(&cfg.state_path())
                    .unwrap()
                    .find_peer(&a)
                    .unwrap()
                    .capabilities
                    .can_vault_write
            );
            ctx.vault_sessions.mark_unlocked(&a);
            vault_writes(&cfg, &a, false).await.unwrap();
            assert!(!ctx.vault_sessions.is_unlocked(&a));
            assert!(ctx.vault_sessions.is_unlocked(&b));
            assert!(
                !State::load(&cfg.state_path())
                    .unwrap()
                    .find_peer(&a)
                    .unwrap()
                    .capabilities
                    .can_vault_write
            );
        }
        request(&cfg, &a).await.unwrap();
        assert!(request(&cfg, &a).await.is_err());
        assert!(request(&cfg, &b[..8]).await.is_err());
        assert_eq!(revoked.try_recv().unwrap(), a);
        assert!(!ctx.vault_sessions.is_unlocked(&a));
        assert!(ctx.vault_sessions.is_unlocked(&b));
        assert!(ctx.transfers.is_empty());
        assert!(!ctx.shell_sessions.lock().unwrap().contains_key(&a));
        assert!(ctx.shell_sessions.lock().unwrap().contains_key(&b));
        ctx.persist_state().unwrap();
        let persisted = State::load(&cfg.state_path()).unwrap();
        assert!(persisted.find_peer(&a).is_none());
        assert!(persisted.find_peer(&b).is_some());
        listener.abort();
        let _ = listener.await;
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(not(feature = "alpha"))]
    #[tokio::test]
    async fn revoked_key_loses_live_lanes_and_cannot_reconnect_to_activity() -> anyhow::Result<()> {
        use crate::iroh_node::{IrohLane, LaneHandler, read_msg, write_msg};
        use iroh::{
            Endpoint, RelayMode,
            endpoint::{Connection, presets},
            protocol::Router,
        };
        use sudoloco_protocol::{IROH_ALPN_AUTH, IROH_ALPN_STREAM, IROH_ALPN_VAULT, IrohMessage};

        async fn endpoint() -> anyhow::Result<Endpoint> {
            Ok(Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Disabled)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")?
                .bind()
                .await?)
        }
        async fn hello(conn: &Connection) -> anyhow::Result<Option<IrohMessage>> {
            let (mut send, mut recv) = conn.open_bi().await?;
            write_msg(
                &mut send,
                &IrohMessage::Hello {
                    peer_name: "phone".into(),
                    protocol_version: 1,
                },
            )
            .await?;
            send.finish()?;
            read_msg(&mut recv).await
        }
        async fn expect_sealed(conn: &Connection) -> anyhow::Result<()> {
            loop {
                let (_, mut recv) = conn.accept_bi().await?;
                match read_msg(&mut recv).await? {
                    Some(
                        IrohMessage::SecretReleasePending { .. }
                        | IrohMessage::SecretLeaseSnapshot { .. },
                    ) => continue,
                    Some(IrohMessage::VaultSessionState {
                        unlocked: false,
                        expires_in_secs: 0,
                        ..
                    }) => return Ok(()),
                    _ => anyhow::bail!("unexpected vault event"),
                }
            }
        }

        let server = endpoint().await?;
        let a = endpoint().await?;
        let b = endpoint().await?;
        let (cfg, ctx) = two_phones(&a.id().to_string(), &b.id().to_string());
        let mut router = Router::builder(server.clone());
        for (alpn, lane) in [
            (IROH_ALPN_AUTH, IrohLane::Auth),
            (IROH_ALPN_STREAM, IrohLane::Stream),
            (IROH_ALPN_VAULT, IrohLane::Vault),
        ] {
            router = router.accept(
                alpn,
                LaneHandler {
                    ctx: ctx.clone(),
                    lane,
                },
            );
        }
        let router = router.spawn();
        let result = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let auth = a.connect(server.addr(), IROH_ALPN_AUTH).await?;
            let stream = a.connect(server.addr(), IROH_ALPN_STREAM).await?;
            let vault = a.connect(server.addr(), IROH_ALPN_VAULT).await?;
            let unaffected = b.connect(server.addr(), IROH_ALPN_AUTH).await?;
            assert!(matches!(
                hello(&auth).await?,
                Some(IrohMessage::HostStatus { .. })
            ));
            assert!(matches!(
                hello(&unaffected).await?,
                Some(IrohMessage::HostStatus { .. })
            ));
            // EOF proves the non-auth handlers also accepted and served a stream.
            assert!(hello(&stream).await?.is_none());
            assert!(hello(&vault).await?.is_none());
            let host = ctx.state.lock().unwrap().iroh_node_id()?;
            // Both open copies of the same phone must hide a revealed field
            // before they make another request. Other devices stay unlocked.
            let second = a.connect(server.addr(), IROH_ALPN_VAULT).await?;
            assert!(hello(&second).await?.is_none());
            ctx.vault_sessions.mark_unlocked(&b.id().to_string());
            for allowed in [true, false] {
                ctx.vault_sessions.mark_unlocked(&a.id().to_string());
                if !allowed {
                    // A session can disappear on the host ahead of the UI.
                    ctx.vault_sessions.lock(&a.id().to_string());
                }
                permit_write(&ctx, &host, &a.id().to_string(), allowed)?;
                tokio::try_join!(expect_sealed(&vault), expect_sealed(&second))?;
                assert!(!ctx.vault_sessions.is_unlocked(&a.id().to_string()));
                assert!(ctx.vault_sessions.is_unlocked(&b.id().to_string()));
                assert!(hello(&vault).await?.is_none());
                assert!(hello(&stream).await?.is_none());
                assert!(matches!(
                    hello(&auth).await?,
                    Some(IrohMessage::HostStatus { .. })
                ));
            }
            revoke(&ctx, &host, &a.id().to_string())?;
            tokio::join!(
                auth.closed(),
                stream.closed(),
                vault.closed(),
                second.closed()
            );
            // Pairing may start on a new auth lane, but the revoked key alone
            // must no longer receive host state or the phone token.
            let reconnect = a.connect(server.addr(), IROH_ALPN_AUTH).await?;
            assert!(hello(&reconnect).await?.is_none());
            assert!(matches!(
                hello(&unaffected).await?,
                Some(IrohMessage::HostStatus { .. })
            ));
            Ok::<_, anyhow::Error>(())
        })
        .await;
        router.shutdown().await?;
        a.close().await;
        b.close().await;
        std::fs::remove_dir_all(cfg.data_dir)?;
        result?
    }
}

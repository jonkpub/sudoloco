//! Guest-side iroh transport for the browser demo. The network backend is off.
//! Accept only the guest's own invitation and dial the guest loopback endpoint.
use anyhow::{Context, Result, ensure};
use iroh::{Endpoint, EndpointAddr, RelayMode, endpoint::presets};
use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use sudoloco_protocol::{IROH_ALPN_AUTH, IrohMessage};
use sudoloco_daemon::iroh_node::{read_msg, write_msg};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let invitation: serde_json::Value = serde_json::from_reader(std::io::stdin())?;
    let host = invitation["iroh_node_id"]
        .as_str()
        .context("missing host")?
        .parse()?;
    let token = invitation["pairing_token"]
        .as_str()
        .context("missing token")?;
    let port = std::env::args()
        .nth(1)
        .context("missing guest port")?
        .parse()?;
    let addr = EndpointAddr::new(host).with_ip_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, port)));
    let client = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .bind()
        .await?;
    tokio::time::timeout(Duration::from_secs(12), async {
        let connection = client.connect(addr,IROH_ALPN_AUTH).await?;
        let (mut tx,mut rx)=connection.open_bi().await?;
        write_msg(&mut tx,&IrohMessage::PairComplete{
            pairing_token: token.to_owned(),
            device_name: "Virtual iPhone".into(),
            peer_node_id:client.id().to_string(),
            webauthn_cred_id:None,
            webauthn_pubkey_b64:None,
        }).await?;
        ensure!(matches!(read_msg(&mut rx).await?,Some(IrohMessage::PairAck{host_id,..}) if host_id == invitation["host_id"]), "pairing not acknowledged");
        println!("Paired over iroh");
        Ok::<_,anyhow::Error>(())
    }).await??;
    Ok(())
}

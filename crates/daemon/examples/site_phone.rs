//! Transport for the virtual phone in Rain Room's disposable, offline Linux VM.
//! The invitation stays in guest memory. A scan sees only a public room label.
//! PairComplete and the independent desktop confirmation still use the real
//! authentication lane. The disposable software key is not hardware WebAuthn.
#![forbid(unsafe_code)]

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use iroh::{Endpoint, EndpointAddr, RelayMode, endpoint::presets};
use p256::ecdsa::SigningKey;
use qrcode::{Color, QrCode};
use std::{
    io::Write,
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use sudoloco_daemon::iroh_node::{read_msg, write_msg};
use sudoloco_protocol::{IROH_ALPN_AUTH, IrohMessage, pairing_fingerprint};

// A room label works only as a visual match between the two screens. It
// contains neither an invitation nor anything a real client could redeem.
fn card(host: &str) -> Result<()> {
    ensure!(host.len() == 64 && host.bytes().all(|b| b.is_ascii_hexdigit()));
    let label = format!(
        "ROOM:{}:{:016X}",
        host[..12].to_ascii_uppercase(),
        rand::random::<u64>()
    );
    let qr = QrCode::new(label.as_bytes())?;
    let modules: String = qr
        .into_colors()
        .into_iter()
        .map(|c| if c == Color::Dark { '1' } else { '0' })
        .collect();
    println!("{label} {modules}");
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let command = std::env::args().nth(1).context("missing guest port")?;
    let invitation: serde_json::Value = serde_json::from_reader(std::io::stdin())?;
    let host = invitation["iroh_node_id"]
        .as_str()
        .context("missing host")?;
    if command == "card" {
        return card(host);
    }
    let token = invitation["pairing_token"]
        .as_str()
        .context("missing invitation")?;
    let host_id = invitation["host_id"].as_str().context("missing host id")?;
    let addr = EndpointAddr::new(host.parse()?).with_ip_addr(SocketAddr::from((
        Ipv4Addr::LOCALHOST,
        command.parse::<u16>()?,
    )));
    let client = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
        .net_report_config(iroh::endpoint::NetReportConfig::minimal())
        .clear_ip_transports()
        .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?
        .bind()
        .await?;
    let peer = client.id().to_string();
    let id = B64.encode(rand::random::<[u8; 32]>());
    let key = SigningKey::from_slice(&rand::random::<[u8; 32]>())?;
    let point = key.verifying_key().to_sec1_bytes();
    let xy = &point[1..];
    let fingerprint = pairing_fingerprint(&peer, &id, xy);
    tokio::time::timeout(Duration::from_secs(65), async {
        let connection = client.connect(addr, IROH_ALPN_AUTH).await?;
        let (mut tx, mut rx) = connection.open_bi().await?;
        write_msg(
            &mut tx,
            &IrohMessage::PairComplete {
                pairing_token: token.to_owned(),
                device_name: "Rain Room phone".into(),
                peer_node_id: peer,
                webauthn_cred_id: Some(id),
                webauthn_pubkey_b64: Some(B64.encode(xy)),
            },
        )
        .await?;
        // Independently display the phone's complete comparison value. The
        // daemon serializes its own candidate for the laptop's GUI dialog.
        println!("{fingerprint}");
        std::io::stdout().flush()?;
        ensure!(
            matches!(
                read_msg(&mut rx).await?,
                Some(IrohMessage::PairAck { host_id: ack, .. }) if ack == host_id
            ),
            "pairing not acknowledged"
        );
        println!("Paired over iroh");
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    Ok(())
}

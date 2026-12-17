//! Ephemeral, single-use relay probe. No discovery, arbitrary payloads or host operations.
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, endpoint::presets};
use std::cell::Cell;
use wasm_bindgen::prelude::*;

const RELAY: &str = "https://use1-1.relay.n0.iroh.link./";
const ALPN: &[u8] = b"/sudoloco/hello/1";
const HELLO: &[u8] = b"hello";
const ACK: &[u8] = b"ack";

fn fail(error: impl std::fmt::Display) -> JsValue {
    js_sys::Error::new(&error.to_string()).into()
}

#[wasm_bindgen]
pub struct Probe {
    ep: Endpoint,
    relay: RelayUrl,
    used: Cell<bool>,
}

#[wasm_bindgen]
pub async fn open() -> Result<Probe, JsValue> {
    let relay = RELAY.parse::<RelayUrl>().map_err(fail)?;
    let ep = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::custom([relay.clone()]))
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(fail)?;
    Ok(Probe {
        ep,
        relay,
        used: Cell::new(false),
    })
}

impl Probe {
    fn reserve(&self, peer: &str) -> Result<EndpointId, JsValue> {
        let remote = peer.parse::<EndpointId>().map_err(fail)?;
        if remote.to_string() != peer || remote == self.ep.id() {
            return Err(fail("Expected a distinct canonical peer ID"));
        }
        if self.used.replace(true) {
            return Err(fail("Probe already spent"));
        }
        Ok(remote)
    }
}

#[wasm_bindgen]
impl Probe {
    pub fn id(&self) -> String {
        self.ep.id().to_string()
    }

    pub async fn online(&self) {
        self.ep.online().await;
    }

    pub async fn listen(&self, peer: String) -> Result<String, JsValue> {
        let remote = self.reserve(&peer)?;
        let conn = self
            .ep
            .accept()
            .await
            .ok_or_else(|| fail("Closed"))?
            .await
            .map_err(fail)?;
        if conn.remote_id() != remote {
            conn.close(1u32.into(), b"denied");
            return Err(fail("Remote ID mismatch"));
        }
        let (mut tx, mut rx) = conn.accept_bi().await.map_err(fail)?;
        if rx.read_to_end(HELLO.len()).await.map_err(fail)? != HELLO {
            return Err(fail("Unexpected request"));
        }
        tx.write_all(ACK).await.map_err(fail)?;
        tx.finish().map_err(fail)?;
        conn.closed().await;
        Ok("hello".into())
    }

    pub async fn send(&self, peer: String) -> Result<String, JsValue> {
        let remote = self.reserve(&peer)?;
        let addr = EndpointAddr::new(remote).with_relay_url(self.relay.clone());
        let conn = self.ep.connect(addr, ALPN).await.map_err(fail)?;
        if conn.remote_id() != remote {
            return Err(fail("Remote ID mismatch"));
        }
        let (mut tx, mut rx) = conn.open_bi().await.map_err(fail)?;
        tx.write_all(HELLO).await.map_err(fail)?;
        tx.finish().map_err(fail)?;
        if rx.read_to_end(ACK.len()).await.map_err(fail)? != ACK {
            return Err(fail("Unexpected reply"));
        }
        conn.close(0u32.into(), b"complete");
        Ok("ack".into())
    }

    pub async fn close(&self) {
        self.used.set(true);
        self.ep.close().await;
    }
}

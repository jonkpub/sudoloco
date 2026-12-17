//! Control-plane uplink to the Cloudflare Worker.
//!
//! The Worker is a blind relay: every payload is an `EncryptedEnvelope`
//! (AES-256-GCM under the host's E2EE key) that only paired devices can open.
//! The unencrypted fields below exist solely so the Worker's Durable Object
//! can route, paginate and expire records; no secrets or approvals ever
//! appear here, and no approval can be proxied through the Worker.
//!
//! Wire contracts, matching `worker/src/index.ts` EXACTLY (its
//! `strictFields` rejects any extra key, so bodies must be precise):
//!
//! - `POST /api/host/register` body:
//!   `{ host_id, hostname, iroh_node_id, pubkey }` (called on startup when a
//!   worker URL is configured).
//! - `POST /api/host/audit` body:
//!   `{ host_id, seq, prev_hash, hash, decision, encrypted_blob,
//!   screenshot_key, push }` where `encrypted_blob` is the serialized JSON
//!   *string* of the `EncryptedEnvelope` sealing the `AuditRecord`,
//!   `decision` is one of the worker's `isDecisionLabel` labels (see
//!   [`decision_label`]), and `screenshot_key` is the R2 object key
//!   `screenshots/<host_id>/<id>.enc` (or null).
//! - `POST /api/host/notifications` body:
//!   `{ host_id, encrypted_blob, push }` sealing a `DesktopNotification`.
//! - `PUT /api/screenshots/{host_id}/{id}?ttl={seconds}` body: the raw JSON
//!   bytes of an `EncryptedEnvelope`; `ttl` clamped to 1..=3600.
//! - `POST /api/push/wake` body: `{ kind, id }` — NO `host_id`, the worker
//!   rejects unexpected fields. A blind wake; the device then connects over
//!   iroh for the real content.
//! - `GET /api/ws?role=host&hostId=<host_id>`: WebSocket sync. When the DO
//!   broadcasts `{"type":"rules_updated", ...}` the host fetches
//!   `GET /api/rules`, parses `{ encrypted_blob }`, decrypts the
//!   `EncryptedEnvelope`, verifies its host-signed `SignedRulesUpdate`, then
//!   persists newer rules to state and re-broadcasts them to the desktop agent.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, bail};
use ed25519_dalek::VerifyingKey;
use sudo_touch_protocol::{
    AuditRecord, DecisionMethod, EncryptedEnvelope, NotificationRules, SignedRulesUpdate,
    open_json, verify_rules_update,
};
use tokio_tungstenite::tungstenite::Message;
use tracing::{debug, info, warn};

use crate::Ctx;

const USER_AGENT: &str = concat!("sudo-touchd/", env!("CARGO_PKG_VERSION"));

/// Best-effort budget for one control-plane call that must not stall a
/// decision (rules fetch, registration).
const CONTROL_PLANE_TIMEOUT: Duration = Duration::from_secs(8);

/// Coarse decision labels accepted by the worker's `isDecisionLabel`
/// (`^[A-Za-z0-9_]{1,32}$`). These are the ONLY decision strings the
/// control plane ever stores — never free text.
pub fn decision_label(method: DecisionMethod) -> &'static str {
    match method {
        DecisionMethod::FaceIdIroh | DecisionMethod::LocalFingerprint => "approved",
        DecisionMethod::DeniedByUser => "denied",
        DecisionMethod::Replied => "replied",
        DecisionMethod::Timeout => "timeout",
        DecisionMethod::OfflineFailFast => "offline_fail_fast",
        DecisionMethod::Disarmed => "disarmed",
        DecisionMethod::NoPasskey => "no_passkey",
        DecisionMethod::LocalFallback => "local_fallback",
    }
}

/// R2 object key for a screenshot, matching the worker's `R2_KEY_PATTERN`
/// (`screenshots/<host>/<id>.enc`).
pub fn screenshot_key(host_id: &str, screenshot_id: &str) -> String {
    format!("screenshots/{host_id}/{screenshot_id}.enc")
}

/// `PUT /api/screenshots` accepts `ttl` seconds in 1..=3600 only.
pub fn clamp_screenshot_ttl_seconds(ttl_seconds: u64) -> u64 {
    ttl_seconds.clamp(1, 3600)
}

/// Convert the rules' TTL (hours) into a worker-legal `ttl` seconds value.
pub fn ttl_seconds_from_hours(hours: u32) -> u64 {
    clamp_screenshot_ttl_seconds(u64::from(hours) * 3600)
}

// ---------------------------------------------------------------------------
// Wire bodies (pure functions so tests can pin the exact contracts).
// ---------------------------------------------------------------------------

fn register_body(host_id: &str, hostname: &str, iroh_node_id: &str, pubkey: &str) -> serde_json::Value {
    serde_json::json!({
        "host_id": host_id,
        "hostname": hostname,
        "iroh_node_id": iroh_node_id,
        "pubkey": pubkey,
    })
}

fn audit_body(
    host_id: &str,
    record: &AuditRecord,
    encrypted_blob: &str,
    push: bool,
) -> serde_json::Value {
    let screenshot_key = record
        .request
        .screenshot_id
        .as_ref()
        .map(|id| screenshot_key(host_id, id));
    serde_json::json!({
        "host_id": host_id,
        "seq": record.seq,
        "prev_hash": record.prev_hash,
        "hash": record.hash,
        "decision": decision_label(record.decision.method),
        "encrypted_blob": encrypted_blob,
        "screenshot_key": screenshot_key,
        "push": push,
    })
}

fn notification_body(host_id: &str, encrypted_blob: &str, push: bool) -> serde_json::Value {
    serde_json::json!({
        "host_id": host_id,
        "encrypted_blob": encrypted_blob,
        "push": push,
    })
}

/// `{ kind, id }` ONLY: the worker's `strictFields` rejects a `host_id` key.
fn wake_body(kind: &str, id: &str) -> serde_json::Value {
    serde_json::json!({ "kind": kind, "id": id })
}

fn screenshot_upload_url(base: &str, host_id: &str, id: &str, ttl_seconds: u64) -> String {
    format!(
        "{base}/api/screenshots/{host_id}/{id}?ttl={}",
        clamp_screenshot_ttl_seconds(ttl_seconds)
    )
}

/// The serialized JSON string of an `EncryptedEnvelope` — the form every
/// `*_blob` field on the wire takes.
fn envelope_blob(envelope: &EncryptedEnvelope) -> anyhow::Result<String> {
    Ok(serde_json::to_string(envelope)?)
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

pub struct WorkerClient {
    http: reqwest::Client,
    relay_header: Option<reqwest::header::HeaderValue>,
    base: String,
    ws_base: String,
    host_id: String,
}

impl WorkerClient {
    pub fn new(worker_url: &str, host_id: &str) -> anyhow::Result<WorkerClient> {
        let base = worker_url.trim().trim_end_matches('/').to_string();
        let (ws_base, valid) = match base.split_once("://") {
            Some(("https", rest)) => (format!("wss://{rest}"), true),
            Some(("http", rest)) => (format!("ws://{rest}"), true),
            _ => (String::new(), false),
        };
        if !valid || base.is_empty() {
            bail!("worker URL must be http(s): got {worker_url:?}");
        }
        let mut headers = reqwest::header::HeaderMap::new();
        let mut relay_header = None;
        if let Ok(token) = std::env::var("SUDO_TOUCH_HOST_TOKEN") {
            if !base.starts_with("https://") { bail!("relay credentials require HTTPS"); }
            let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {token}"))?;
            value.set_sensitive(true);
            headers.insert(reqwest::header::AUTHORIZATION, value.clone());
            relay_header = Some(value);
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .default_headers(headers)
            .user_agent(USER_AGENT)
            .build()
            .map_err(|e| anyhow!("http client: {e}"))?;
        Ok(WorkerClient {
            relay_header,
            http,
            base,
            ws_base,
            host_id: host_id.to_string(),
        })
    }

    /// `POST /api/host/register` — announce this host's identity (NodeID and
    /// audit pubkey) so devices can discover it through the control plane.
    /// Called once on daemon startup.
    pub async fn register(
        &self,
        hostname: &str,
        iroh_node_id: &str,
        pubkey: &str,
        anchor: (u64, String),
        timeout: Duration,
    ) -> anyhow::Result<()> {
        let url = format!("{}/api/host/register", self.base);
        let mut body = register_body(&self.host_id, hostname, iroh_node_id, pubkey);
        if anchor.0 > 0 {
            body["audit_seq"] = anchor.0.into();
            body["audit_hash"] = anchor.1.into();
        }
        let response = self
            .http
            .post(url)
            .timeout(timeout)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow!("host register: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("host register returned {status}");
        }
        Ok(())
    }

    /// Blind Web Push wake: `{ kind, id }`. Used both by the fail-fast probe
    /// (a delivered wake means a device can still reach the host over iroh)
    /// and by the vm-gate teleport. The worker relays it as an encrypted
    /// push containing no plaintext whatsoever.
    pub async fn push_wake(&self, kind: &str, id: &str, timeout: Duration) -> anyhow::Result<()> {
        let url = format!("{}/api/push/wake", self.base);
        let response = self
            .http
            .post(url)
            .timeout(timeout)
            .json(&wake_body(kind, id))
            .send()
            .await
            .map_err(|e| anyhow!("push wake: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("push wake returned {status}");
        }
        let stats: serde_json::Value = serde_json::from_slice(&response.bytes().await?)?;
        if stats["sent"].as_u64().unwrap_or(0) == 0 {
            bail!("no push provider accepted the wake");
        }
        Ok(())
    }

    /// `POST /api/host/audit` — append the encrypted `AuditRecord` metadata
    /// to the control-plane history. `push == false` keeps the DO from firing
    /// a second (redundant) sudo wake: the decision phase already sent its
    /// own wake before the request stayed open.
    pub async fn post_audit(
        &self,
        record: &AuditRecord,
        envelope: &EncryptedEnvelope,
        push: bool,
        timeout: Duration,
    ) -> anyhow::Result<()> {
        let url = format!("{}/api/host/audit", self.base);
        let body = audit_body(&self.host_id, record, &envelope_blob(envelope)?, push);
        let response = self
            .http
            .post(url)
            .timeout(timeout)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow!("audit upload: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("audit upload returned {status}");
        }
        Ok(())
    }

    /// `POST /api/host/notifications` — store one encrypted desktop
    /// notification. `push == true` makes the DO fire the blind
    /// `notification` wake itself.
    pub async fn post_notification(
        &self,
        envelope: &EncryptedEnvelope,
        push: bool,
        timeout: Duration,
    ) -> anyhow::Result<()> {
        let url = format!("{}/api/host/notifications", self.base);
        let body = notification_body(&self.host_id, &envelope_blob(envelope)?, push);
        let response = self
            .http
            .post(url)
            .timeout(timeout)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow!("notification upload: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("notification upload returned {status}");
        }
        Ok(())
    }

    /// `PUT /api/screenshots/{host_id}/{id}?ttl=` — archive the encrypted
    /// screenshot bytes to R2 (only called when
    /// `rules.archive_screenshots_offline` is on). The body is the raw JSON
    /// of the `EncryptedEnvelope`; `ttl` is clamped to 1..=3600.
    pub async fn put_screenshot(
        &self,
        id: &str,
        envelope: &EncryptedEnvelope,
        ttl_seconds: u64,
        timeout: Duration,
    ) -> anyhow::Result<()> {
        let url = screenshot_upload_url(&self.base, &self.host_id, id, ttl_seconds);
        let response = self
            .http
            .put(url)
            .timeout(timeout)
            .json(envelope)
            .send()
            .await
            .map_err(|e| anyhow!("screenshot upload: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("screenshot upload returned {status}");
        }
        Ok(())
    }

    // Only the host opens encrypted history. Never send the history key to a browser.
    pub async fn recent<T: serde::de::DeserializeOwned>(&self, path: &str, key: &[u8; 32]) -> anyhow::Result<Vec<T>> {
        Ok(self.history_page(path, key, None).await?.0)
    }

    // Independent cursors for notifications and signed decisions. Zero ends a stream.
    pub async fn history_page<T: serde::de::DeserializeOwned>(&self, path: &str, key: &[u8; 32],
        before: Option<u64>) -> anyhow::Result<(Vec<T>, u64)> {
        if before == Some(0) { return Ok((vec![], 0)); }
        let (param, field) = if path == "audit" { ("before_seq","seq") } else { ("before_id","id") };
        let mut req = self.http.get(format!("{}/api/{path}", self.base))
            .query(&[("limit","100"), ("hostId", self.host_id.as_str())]);
        if let Some(cursor) = before { req = req.query(&[(param, cursor)]); }
        let mut res = req
            .timeout(Duration::from_secs(5)).send().await?.error_for_status()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await? {
            if bytes.len() + chunk.len() > 8 * 1024 * 1024 { bail!("history page too large"); }
            bytes.extend_from_slice(&chunk);
        }
        let page: serde_json::Value = serde_json::from_slice(&bytes)?;
        let rows = page["rows"].as_array().ok_or_else(|| anyhow!("missing rows"))?;
        let next = if page["has_more"] == true {
            rows.last().and_then(|r| r[field].as_u64())
                .filter(|v| *v > 0 && before.is_none_or(|old| *v < old))
                .ok_or_else(|| anyhow!("invalid history cursor"))?
        } else { 0 };
        let items = rows.iter().filter_map(|row| {
            if row["host_id"].as_str()? != self.host_id { return None; }
            let env: EncryptedEnvelope = serde_json::from_str(row["encrypted_blob"].as_str()?).ok()?;
            open_json(key, &env).ok()
        }).collect();
        Ok((items, next))
    }

    /// `GET /api/rules` — fetch the raw `{ encrypted_blob }` response
    /// body. Fails when the DO has no rules stored yet.
    pub async fn fetch_rules(&self, timeout: Duration) -> anyhow::Result<String> {
        let url = format!("{}/api/rules", self.base);
        let response = self
            .http
            .get(url)
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| anyhow!("rules fetch: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            bail!("rules fetch returned {status}");
        }
        let text = response
            .text()
            .await
            .map_err(|e| anyhow!("rules fetch body: {e}"))?;
        Ok(text)
    }

    pub fn ws_url(&self) -> String {
        format!("{}/api/ws?role=host&hostId={}", self.ws_base, self.host_id)
    }

    /// Maintain the WebSocket sync link forever: reconnect with backoff,
    /// pull rules on (re)connect and on every `rules_updated` nudge, answer
    /// pings.
    pub async fn run_ws_sync(self: Arc<Self>, ctx: Arc<Ctx>) {
        let mut backoff = Duration::from_secs(1);
        loop {
            let url = self.ws_url();
            use tokio_tungstenite::tungstenite::client::IntoClientRequest;
            let Ok(mut request) = url.as_str().into_client_request() else {
                warn!("invalid Worker WebSocket URL");
                return;
            };
            if let Some(value) = self.relay_header.clone() {
                request.headers_mut().insert("authorization", value);
            }
            match tokio_tungstenite::connect_async(request).await {
                Ok((mut stream, _response)) => {
                    info!("worker ws connected ({url})");
                    backoff = Duration::from_secs(1);
                    // Catch up immediately: a host that was offline while the
                    // rules changed converges on reconnect.
                    self.refresh_rules(&ctx).await;
                    loop {
                        use futures_util::StreamExt;
                        let next = stream.next().await;
                        match next {
                            Some(Ok(Message::Text(text))) => {
                                if is_rules_update_event(text.as_str()) {
                                    self.refresh_rules(&ctx).await;
                                } else {
                                    debug!(
                                        "worker ws frame ignored ({} bytes)",
                                        text.len()
                                    );
                                }
                            }
                            Some(Ok(Message::Binary(bytes))) => {
                                if is_rules_update_event(&String::from_utf8_lossy(&bytes)) {
                                    self.refresh_rules(&ctx).await;
                                }
                            }
                            Some(Ok(Message::Ping(payload))) => {
                                use futures_util::SinkExt;
                                let _ = stream.send(Message::Pong(payload)).await;
                            }
                            Some(Ok(_)) => {}
                            Some(Err(e)) => {
                                debug!("worker ws error: {e}");
                                break;
                            }
                            None => break,
                        }
                    }
                    warn!("worker ws closed; reconnecting");
                }
                Err(e) => {
                    debug!("worker ws connect failed: {e:#}");
                }
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    }

    /// Fetch `GET /api/rules`, decode the `{ encrypted_blob }` body into
    /// `NotificationRules` and apply them (persist + tell the agent).
    async fn refresh_rules(&self, ctx: &Arc<Ctx>) {
        let text = match self.fetch_rules(CONTROL_PLANE_TIMEOUT).await {
            Ok(text) => text,
            Err(e) => {
                debug!("no worker rules to pull ({e:#})");
                return;
            }
        };
        match parse_rules_response(ctx, &text) {
            Some(update) => {
                if !apply_rules_update(ctx, update) {
                    debug!("worker rules response was stale or could not be persisted");
                }
            }
            None => warn!("worker rules response did not authenticate and decode into rules"),
        }
    }
}

/// True when a WS frame is the DO's `rules_updated` nudge.
fn is_rules_update_event(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| v.get("type").and_then(|t| t.as_str()).map(str::to_string))
        .is_some_and(|t| t == "rules_updated")
}

struct VerifiedRulesUpdate {
    version: u64,
    rules: NotificationRules,
}

/// Decode and authenticate a `GET /api/rules` response body.
fn parse_rules_response(ctx: &Arc<Ctx>, text: &str) -> Option<VerifiedRulesUpdate> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let blob = value.get("encrypted_blob")?.as_str()?;
    let envelope: EncryptedEnvelope = serde_json::from_str(blob).ok()?;
    let update = open_json::<SignedRulesUpdate>(&ctx.e2ee_key(), &envelope).ok()?;

    // The claimed envelope sender is attacker-editable metadata unless it is
    // tied to the author inside the signed document.
    if envelope.sender_pubkey_b64 != update.author_pubkey_b64 {
        return None;
    }
    let host_pubkey = VerifyingKey::from_bytes(&ctx.host_pubkey_bytes()).ok()?;
    verify_rules_update(&update, &ctx.host_id(), &host_pubkey).ok()?;
    Some(VerifiedRulesUpdate {
        version: update.version,
        rules: update.rules,
    })
}

fn apply_rules_update(ctx: &Arc<Ctx>, update: VerifiedRulesUpdate) -> bool {
    let mut rules = update.rules;
    {
        let mut state = ctx.state.lock().unwrap();
        if update.version <= state.rules_version {
            return false;
        }
        // Worker refreshes cannot replace the host's authoritative PsychoScript policy.
        rules.policy_script = state.rules.policy_script.clone();
        let previous_rules = state.rules.clone();
        let previous_version = state.rules_version;
        state.rules = rules.clone();
        state.rules_version = update.version;
        if let Err(e) = state.save(&ctx.state_path) {
            state.rules = previous_rules;
            state.rules_version = previous_version;
            warn!("persisting rules update failed: {e:#}");
            return false;
        }
    }
    info!("notification rules updated from worker plane");
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;
    use sudo_touch_protocol::{
        GENESIS_HASH, SudoDecision, SudoRequestPayload, WindowContext, seal_json,
        sign_audit_record, sign_rules_update,
    };

    fn test_ctx(tag: &str) -> Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "sudo-touchd-worker-{tag}-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = crate::state::State::new("semac").unwrap();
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
    }

    fn sample_record(seq: u64, method: DecisionMethod, screenshot_id: Option<&str>) -> AuditRecord {
        let sk = SigningKey::from_bytes(&[9u8; 32]);
        let prev = if seq == 1 {
            GENESIS_HASH.to_string()
        } else {
            // a fake but well-formed previous hash
            "aa".repeat(32)
        };
        sign_audit_record(
            &sk,
            seq,
            &prev,
            SudoRequestPayload {
                id: format!("req-{seq}"),
                host_id: "host-1".into(),
                hostname: "semac".into(),
                user: "root".into(),
                ruser: "jon".into(),
                command: "sudo id".into(),
                cwd: "/home/jon".into(),
                process_chain: vec!["bash".into()],
                active_window: Some(WindowContext {
                    class_name: "ghostty".into(),
                    title: "term".into(),
                    workspace: None,
                    at: None,
                    size: None,
                }),
                screenshot_id: screenshot_id.map(str::to_string),
                created_at: 1_700_000_000,
                expires_at: 1_700_000_060,
                webauthn_challenge_b64: "Y2hhbGxlbmdl".into(),
            },
            SudoDecision {
                request_id: format!("req-{seq}"),
                approved: false,
                reason: "denied".into(),
                method,
                decided_at: 1_700_000_005,
            },
            None,
            Some(42),
        )
        .unwrap()
    }

    #[test]
    fn builds_urls_from_worker_base() {
        let worker = WorkerClient::new("https://sudo-touch.example.workers.dev/", "abcd1234")
            .unwrap();
        assert_eq!(worker.base, "https://sudo-touch.example.workers.dev");
        assert_eq!(
            worker.ws_url(),
            "wss://sudo-touch.example.workers.dev/api/ws?role=host&hostId=abcd1234"
        );

        let dev = WorkerClient::new("http://localhost:8787", "abcd1234").unwrap();
        assert_eq!(
            dev.ws_url(),
            "ws://localhost:8787/api/ws?role=host&hostId=abcd1234"
        );
    }

    #[test]
    fn rejects_non_http_worker_urls() {
        assert!(WorkerClient::new("ftp://example.com", "h").is_err());
        assert!(WorkerClient::new("example.com", "h").is_err());
        assert!(WorkerClient::new("", "h").is_err());
    }

    // ---- exact wire bodies ---------------------------------------------

    #[test]
    fn register_body_has_exactly_the_worker_fields() {
        let body = register_body("h0st", "semac", &"ab".repeat(32), "aG9zdA==");
        let obj = body.as_object().unwrap();
        assert_eq!(obj.len(), 4, "no extra keys: strictFields rejects them");
        assert_eq!(obj["host_id"], "h0st");
        assert_eq!(obj["hostname"], "semac");
        assert_eq!(obj["iroh_node_id"], "ab".repeat(32));
        assert_eq!(obj["pubkey"], "aG9zdA==");
    }

    #[test]
    fn wake_body_carries_kind_and_id_but_no_host_id() {
        let body = wake_body("sudo", "req-1");
        let obj = body.as_object().unwrap();
        // strictFields(/api/push/wake) allows ONLY kind + id.
        assert_eq!(obj.len(), 2);
        assert_eq!(obj["kind"], "sudo");
        assert_eq!(obj["id"], "req-1");
        assert!(obj.get("host_id").is_none());
    }

    #[test]
    fn audit_body_matches_the_worker_contract_exactly() {
        let record = sample_record(1, DecisionMethod::FaceIdIroh, Some("deadbeef"));
        let ctx = test_ctx("auditbody");
        let envelope =
            seal_json(&ctx.e2ee_key(), &ctx.host_pubkey_bytes(), &record).unwrap();
        let blob = envelope_blob(&envelope).unwrap();

        let body = audit_body(&ctx.host_id(), &record, &blob, false);
        let obj = body.as_object().unwrap();
        assert_eq!(
            obj.len(),
            8,
            "fields: host_id, seq, prev_hash, hash, decision, encrypted_blob, screenshot_key, push"
        );
        assert_eq!(obj["host_id"], ctx.host_id());
        assert_eq!(obj["seq"], 1);
        assert_eq!(obj["prev_hash"], GENESIS_HASH);
        assert_eq!(obj["hash"], record.hash);
        assert_eq!(obj["decision"], "approved");
        assert_eq!(obj["push"], false);
        // encrypted_blob is the serialized JSON STRING of the envelope and
        // parses back into the same envelope.
        assert!(obj["encrypted_blob"].is_string());
        let round: EncryptedEnvelope =
            serde_json::from_str(obj["encrypted_blob"].as_str().unwrap()).unwrap();
        assert_eq!(round, envelope);
        // screenshot_key is the R2 object key, not the bare id.
        assert_eq!(obj["screenshot_key"], screenshot_key(&ctx.host_id(), "deadbeef"));
        assert_eq!(
            obj["screenshot_key"],
            format!("screenshots/{}/deadbeef.enc", ctx.host_id())
        );
    }

    #[test]
    fn audit_body_decision_labels_cover_every_method() {
        for (method, label) in [
            (DecisionMethod::LocalFingerprint, "approved"),
            (DecisionMethod::FaceIdIroh, "approved"),
            (DecisionMethod::DeniedByUser, "denied"),
            (DecisionMethod::Timeout, "timeout"),
            (DecisionMethod::OfflineFailFast, "offline_fail_fast"),
            (DecisionMethod::Disarmed, "disarmed"),
            (DecisionMethod::NoPasskey, "no_passkey"),
            (DecisionMethod::LocalFallback, "local_fallback"),
        ] {
            assert_eq!(decision_label(method), label);
            // and every label satisfies the worker's isDecisionLabel regex.
            assert!(
                !label.is_empty()
                    && label.len() <= 32
                    && label
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_')
            );
        }
    }

    #[test]
    fn audit_body_without_screenshot_has_a_null_key() {
        let record = sample_record(2, DecisionMethod::OfflineFailFast, None);
        let body = audit_body("h0st", &record, "blob", true);
        assert_eq!(body["screenshot_key"], serde_json::Value::Null);
        assert_eq!(body["push"], true);
    }

    #[test]
    fn notification_body_has_exactly_the_worker_fields() {
        let body = notification_body("h0st", "{\"version\":1}", true);
        let obj = body.as_object().unwrap();
        // strictFields(/api/host/notifications) allows ONLY these three.
        assert_eq!(obj.len(), 3);
        assert_eq!(obj["host_id"], "h0st");
        assert_eq!(obj["encrypted_blob"], "{\"version\":1}");
        assert_eq!(obj["push"], true);
    }

    #[test]
    fn screenshot_upload_url_clamps_ttl_into_the_query() {
        assert_eq!(
            screenshot_upload_url("http://w", "h0st", "ab12", 300),
            "http://w/api/screenshots/h0st/ab12?ttl=300"
        );
        assert!(screenshot_upload_url("http://w", "h0st", "ab12", 0).ends_with("?ttl=1"));
        assert!(
            screenshot_upload_url("http://w", "h0st", "ab12", 999_999)
                .ends_with("?ttl=3600")
        );
        assert_eq!(clamp_screenshot_ttl_seconds(0), 1);
        assert_eq!(clamp_screenshot_ttl_seconds(1), 1);
        assert_eq!(clamp_screenshot_ttl_seconds(3600), 3600);
        assert_eq!(clamp_screenshot_ttl_seconds(86400), 3600);
        // rules express TTL in hours; the worker caps at one hour.
        assert_eq!(ttl_seconds_from_hours(24), 3600);
        assert_eq!(ttl_seconds_from_hours(0), 1);
    }

    // ---- WS rules_updated flow -----------------------------------------

    #[test]
    fn rules_update_events_are_recognised() {
        assert!(is_rules_update_event(
            r#"{"type":"rules_updated","updated_at":123}"#
        ));
        assert!(!is_rules_update_event(r#"{"type":"connected","role":"host"}"#));
        assert!(!is_rules_update_event(r#"{"type":"audit","row":{}}"#));
        assert!(!is_rules_update_event("not json"));
        assert!(!is_rules_update_event(""));
    }

    #[test]
    fn rules_response_blob_decodes_and_applies() {
        let ctx = test_ctx("rulesresp");
        let active = Some("function evaluateSudo(c) { return 'deny'; }".to_string());
        ctx.state.lock().unwrap().rules.policy_script = active.clone();
        ctx.persist_state().unwrap();

        let rules = NotificationRules {
            forward_enabled: false,
            ..Default::default()
        };
        let signed = sign_rules_update(
            &ctx.host_signing_key().unwrap(),
            &ctx.host_id(),
            1,
            rules,
        )
        .unwrap();
        let envelope = seal_json(&ctx.e2ee_key(), &ctx.host_pubkey_bytes(), &signed).unwrap();

        // The GET /api/rules response carries the envelope as a STRING.
        let response = serde_json::json!({
            "encrypted_blob": serde_json::to_string(&envelope).unwrap(),
            "updated_at": 1234,
        })
        .to_string();
        let decoded = parse_rules_response(&ctx, &response)
            .expect("rules response must decode");
        assert!(!decoded.rules.forward_enabled);

        // Applying persists to state and notifies the agent bus.
        assert!(apply_rules_update(&ctx, decoded));
        assert_eq!(ctx.rules().policy_script, active);
        assert!(!ctx.rules().forward_enabled);
        let persisted = crate::state::State::load(&ctx.state_path).unwrap();
        assert!(!persisted.rules.forward_enabled);
        assert_eq!(persisted.rules_version, 1);

        // A different host-signed document at the same version is stale and
        // cannot replace the rules that were already persisted.
        let stale = sign_rules_update(
            &ctx.host_signing_key().unwrap(),
            &ctx.host_id(),
            1,
            NotificationRules::default(),
        )
        .unwrap();
        assert!(!apply_rules_update(
            &ctx,
            VerifiedRulesUpdate {
                version: stale.version,
                rules: stale.rules,
            }
        ));
        assert!(!ctx.rules().forward_enabled);

        // Garbage, unsigned legacy rules, and non-rules envelopes decode to None.
        assert!(parse_rules_response(&ctx, "not json").is_none());
        let missing = serde_json::json!({ "updated_at": 1 }).to_string();
        assert!(parse_rules_response(&ctx, &missing).is_none());
        let unsigned = seal_json(
            &ctx.e2ee_key(),
            &ctx.host_pubkey_bytes(),
            &NotificationRules::default(),
        )
        .unwrap();
        let unsigned_response = serde_json::json!({
            "encrypted_blob": serde_json::to_string(&unsigned).unwrap()
        })
        .to_string();
        assert!(parse_rules_response(&ctx, &unsigned_response).is_none());
        let other = seal_json(
            &ctx.e2ee_key(),
            &ctx.host_pubkey_bytes(),
            &serde_json::json!({"kind": "wake", "id": "x"}),
        )
        .unwrap();
        let wrong = serde_json::json!({ "encrypted_blob": serde_json::to_string(&other).unwrap() })
            .to_string();
        assert!(parse_rules_response(&ctx, &wrong).is_none());
    }

    #[test]
    fn rules_response_rejects_group_key_forgery_and_sender_substitution() {
        let ctx = test_ctx("rules-forgery");
        let attacker = SigningKey::from_bytes(&[77u8; 32]);
        let forged = sign_rules_update(
            &attacker,
            &ctx.host_id(),
            1,
            NotificationRules {
                allow_remote_input: true,
                ..Default::default()
            },
        )
        .unwrap();
        let forged_envelope = seal_json(
            &ctx.e2ee_key(),
            attacker.verifying_key().as_bytes(),
            &forged,
        )
        .unwrap();
        let forged_response = serde_json::json!({
            "encrypted_blob": serde_json::to_string(&forged_envelope).unwrap()
        })
        .to_string();
        assert!(parse_rules_response(&ctx, &forged_response).is_none());

        let valid = sign_rules_update(
            &ctx.host_signing_key().unwrap(),
            &ctx.host_id(),
            1,
            NotificationRules::default(),
        )
        .unwrap();
        let mut substituted =
            seal_json(&ctx.e2ee_key(), &ctx.host_pubkey_bytes(), &valid).unwrap();
        substituted.sender_pubkey_b64 = forged.author_pubkey_b64;
        let substituted_response = serde_json::json!({
            "encrypted_blob": serde_json::to_string(&substituted).unwrap()
        })
        .to_string();
        assert!(parse_rules_response(&ctx, &substituted_response).is_none());
    }
}

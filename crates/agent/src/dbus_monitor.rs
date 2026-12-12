//! Passive session-bus mirroring of `org.freedesktop.Notifications`.
//!
//! The agent NEVER owns the `org.freedesktop.Notifications` well-known name
//! and never registers an object server: it converts its connection into a
//! D-Bus *monitor* via `org.freedesktop.DBus.Monitoring.BecomeMonitor`,
//! filtered to `Notify` method calls on `/org/freedesktop/Notifications`.
//! The session's real notification daemon (e.g. Quickshell) keeps serving
//! clients exactly as before; we only observe each `Notify` call in passing,
//! apply `NotificationRules`, and forward what survives over `agent.sock`.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use sudo_touch_protocol::AgentIpcMessage;
use tokio::sync::mpsc;
use zbus::fdo::MonitoringProxy;
use zbus::message::Type;
use zbus::zvariant::OwnedValue;
use zbus::{Connection, MatchRule, Message, MessageStream};

use crate::notify;
use crate::{local_hour, local_hostname, log_info, log_warn, now_unix, AgentState};

/// How long to wait before retrying after the session bus drops us.
const DBUS_RETRY: Duration = Duration::from_secs(30);

/// Positional `Notify` body, `susssasa{sv}i` per the spec.
type NotifyBody = (
    String, // app_name
    u32,    // replaces_id
    String, // app_icon
    String, // summary
    String, // body
    Vec<String>, // actions
    HashMap<String, OwnedValue>, // hints (a{sv})
    i32,    // expire_timeout
);

/// Run the monitor forever, reconnecting on any D-Bus failure.
pub async fn run(state: Arc<AgentState>, out_tx: mpsc::Sender<AgentIpcMessage>) -> anyhow::Result<()> {
    loop {
        if let Err(err) = monitor_once(&state, &out_tx).await {
            log_warn(&format!("notification monitor stopped: {err}; retrying in {DBUS_RETRY:?}"));
        }
        tokio::time::sleep(DBUS_RETRY).await;
    }
}

async fn monitor_once(
    state: &Arc<AgentState>,
    out_tx: &mpsc::Sender<AgentIpcMessage>,
) -> anyhow::Result<()> {
    let conn = Connection::session().await?;
    // BecomeMonitor is one-way from here on: the connection can no longer
    // send messages, which is exactly the guarantee we want.
    let proxy = MonitoringProxy::new(&conn).await?;
    let rule = MatchRule::builder()
        .msg_type(Type::MethodCall)
        .interface("org.freedesktop.Notifications")?
        .member("Notify")?
        .path("/org/freedesktop/Notifications")?
        .build();
    proxy.become_monitor(&[rule], 0).await?;
    log_info("passively monitoring org.freedesktop.Notifications (existing daemon untouched)");

    let mut stream = MessageStream::from(conn);
    let host_id = local_hostname();
    while let Some(item) = stream.next().await {
        let msg = match item {
            Ok(msg) => msg,
            Err(err) => {
                log_warn(&format!("D-Bus receive error: {err}"));
                continue;
            }
        };
        // The stream only delivers monitor traffic, plus the BecomeMonitor
        // method return; keep the member check as belt-and-braces.
        if !is_notify_call(&msg) {
            continue;
        }
        let rules = state.rules().await;
        forward_if_permitted(&msg, &rules, &host_id, out_tx).await;
    }
    Err(anyhow::anyhow!("session bus closed the monitor stream"))
}

fn is_notify_call(msg: &Message) -> bool {
    let header = msg.header();
    let member_ok = header.member().map(|m| m.as_str()) == Some("Notify");
    let interface_ok = header
        .interface()
        .map(|i| i.as_str())
        == Some("org.freedesktop.Notifications");
    member_ok && interface_ok
}

async fn forward_if_permitted(
    msg: &Message,
    rules: &sudo_touch_protocol::NotificationRules,
    host_id: &str,
    out_tx: &mpsc::Sender<AgentIpcMessage>,
) {
    let (app_name, _replaces_id, _app_icon, summary, body, _actions, hints, _expire_timeout) =
        match msg.body().deserialize::<NotifyBody>() {
            Ok(body) => body,
            Err(err) => {
                log_warn(&format!("undecodable Notify body (skipping): {err}"));
                return;
            }
        };
    let Some(raw) = notify::parse_notify(&app_name, &summary, &body, urgency_from_hints(&hints))
    else {
        return;
    };
    let now = now_unix();
    let hour = local_hour();
    let id = fresh_notification_id(now);
    match notify::build_notification(&raw, rules, host_id, now, hour, id) {
        Some(notification) => {
            log_info(&format!(
                "forwarding notification from {} ({:?})",
                notification.app_name, notification.priority
            ));
            if out_tx
                .send(AgentIpcMessage::NotificationEvent(notification))
                .await
                .is_err()
            {
                log_warn("notification dropped: IPC channel closed");
            }
        }
        None => log_info(&format!(
            "notification from {} dropped by rules",
            raw.app_name
        )),
    }
}

/// Monotonic notification id, unique per agent process.
fn fresh_notification_id(now_unix: u64) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("ntf-{now_unix}-{seq}")
}

/// Urgency byte from the `a{sv}` hints of a `Notify` call (0 low, 1 normal,
/// 2 critical).
///
/// The spec encodes it as a byte, but some toolkits stuff it into a wider
/// integer, so any int that fits `u8` is accepted; `notify::parse_notify`
/// then clamps the value into 0..=2.
fn urgency_from_hints(hints: &HashMap<String, OwnedValue>) -> Option<u8> {
    let value = hints.get("urgency")?;
    let attempts = [
        u8::try_from(value).ok(),
        u16::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
        u32::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
        i16::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
        i32::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
        i64::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
        u64::try_from(value).ok().and_then(|n| u8::try_from(n).ok()),
    ];
    attempts.into_iter().flatten().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hints(pairs: &[(&str, OwnedValue)]) -> HashMap<String, OwnedValue> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), v.try_clone().unwrap()))
            .collect()
    }

    #[test]
    fn urgency_from_hints_reads_spec_byte_encoding() {
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(0u8))])), Some(0));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(1u8))])), Some(1));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(2u8))])), Some(2));
    }

    #[test]
    fn urgency_from_hints_accepts_wider_integer_encodings() {
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(1u16))])), Some(1));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(2u32))])), Some(2));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(1i16))])), Some(1));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(1i32))])), Some(1));
    }

    #[test]
    fn urgency_from_hints_rejects_missing_and_nonsense() {
        assert_eq!(urgency_from_hints(&HashMap::new()), None);
        assert_eq!(urgency_from_hints(&hints(&[("other", OwnedValue::from(2u8))])), None);
        // Booleans and strings are not urgency values.
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(true))])), None);
        let urgency_str = OwnedValue::from(zbus::zvariant::Str::from("2"));
        assert_eq!(urgency_from_hints(&hints(&[("urgency", urgency_str)])), None);
    }

    #[test]
    fn urgency_from_hints_passthrough_of_out_of_range_bytes_is_normalized_later() {
        use crate::notify::URGENCY_CRITICAL;
        // The extraction layer stays faithful; parse_notify does the clamping.
        assert_eq!(urgency_from_hints(&hints(&[("urgency", OwnedValue::from(9u8))])), Some(9));
        let extracted = urgency_from_hints(&hints(&[("urgency", OwnedValue::from(9u8))]));
        assert_eq!(
            crate::notify::parse_notify("a", "s", "", extracted)
                .unwrap()
                .urgency,
            URGENCY_CRITICAL
        );
    }

    #[test]
    fn notification_ids_are_unique_and_timestamped() {
        let a = fresh_notification_id(1000);
        let b = fresh_notification_id(1000);
        assert_ne!(a, b);
        assert!(a.starts_with("ntf-1000-"), "unexpected id {a}");
    }
}

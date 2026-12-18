//! Pure notification parsing and rule filtering.
//!
//! Nothing in this module touches D-Bus, sockets, or clocks. The D-Bus
//! adapter extracts the raw `Notify` fields and the caller supplies `now`
//! and the local hour, so every `NotificationRules` policy (muted apps,
//! priority marking, forwarding toggle, quiet hours) is unit-testable
//! without a live D-Bus session.
//!
//! The one piece that *does* execute is the optional PsychoScript
//! `rules.policy_script` (Phase 4): [`resolve_effective_rule`] runs it in a
//! sandboxed, resource-bounded interpreter to override the static
//! `app_rules` verdict, always with a safe fallback on any script error.

use sudo_touch_protocol::{
    AppRule, DesktopNotification, NotificationPriority, NotificationRules, QuietHours,
};

/// `org.freedesktop.Notifications` urgency levels.
pub const URGENCY_LOW: u8 = 0;
pub const URGENCY_NORMAL: u8 = 1;
pub const URGENCY_CRITICAL: u8 = 2;

/// Raw fields of a `Notify` call, already extracted from D-Bus.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawNotification {
    pub app_name: String,
    pub summary: String,
    pub body: String,
    pub urgency: u8,
}

/// Parse and normalize raw `Notify` fields.
///
/// Returns `None` for notifications that carry nothing at all (no app name
/// and no summary). Urgency is clamped into the spec'd 0..=2 range; a missing
/// urgency hint defaults to `Normal`.
pub fn parse_notify(
    app_name: &str,
    summary: &str,
    body: &str,
    urgency_hint: Option<u8>,
) -> Option<RawNotification> {
    let app_name = app_name.trim();
    let summary = summary.trim();
    if app_name.is_empty() && summary.is_empty() {
        return None;
    }
    Some(RawNotification {
        app_name: app_name.to_string(),
        summary: summary.to_string(),
        body: body.trim().to_string(),
        urgency: urgency_hint
            .unwrap_or(URGENCY_NORMAL)
            .clamp(URGENCY_LOW, URGENCY_CRITICAL),
    })
}

/// Whether `hour` (local wall-clock, 0-23) falls inside the quiet window.
///
/// Windows may cross midnight (e.g. 23 -> 7). A start equal to the end is a
/// zero-length window and is never active.
pub fn is_quiet_hours(q: &QuietHours, hour: u8) -> bool {
    if !q.enabled || q.start_hour == q.end_hour {
        return false;
    }
    if q.start_hour < q.end_hour {
        hour >= q.start_hour && hour < q.end_hour
    } else {
        hour >= q.start_hour || hour < q.end_hour
    }
}

/// What the rules say should happen to a notification from an app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForwardVerdict {
    /// `forward_enabled` is off: nothing leaves the host at all.
    DroppedForwardDisabled,
    /// The app is muted: dropped on the host before encryption/upload.
    DroppedMuted,
    /// A normal-priority app inside quiet hours.
    DroppedQuietHours,
    /// Forward, marked with this priority.
    Forward(NotificationPriority),
}

/// Evaluate the effective [`AppRule`] for a notification (Phase 4).
///
/// With no `policy_script` configured this is exactly `classify_app`.
/// When the rules carry a PsychoScript policy, it runs
/// [`sudo_touch_policy::evaluate_notification_policy`] inside a sandboxed,
/// CPU/heap/time-bounded interpreter and lets the script dynamically
/// override the static `app_rules` verdict
/// (`"priority" | "normal" | "mute"`). Any script failure — syntax error,
/// an invalid decision string, or a runaway loop killed by the sandbox —
/// logs a warning and safely falls back to the static `app_rules` rule,
/// so a broken user policy can never wedge notification forwarding.
pub fn resolve_effective_rule(
    rules: &NotificationRules,
    notif: &DesktopNotification,
    local_hour: u8,
) -> AppRule {
    let static_rule = rules.classify_app(&notif.app_name);
    let Some(script) = rules.policy_script.as_deref() else {
        return static_rule;
    };
    match sudo_touch_policy::evaluate_notification_policy(script, notif, local_hour) {
        Ok(rule) => rule,
        Err(err) => {
            crate::log_warn(&format!(
                "policy_script failed for `{}` ({}); falling back to static app_rules",
                notif.app_name, err
            ));
            static_rule
        }
    }
}

/// Verdict for an already-resolved rule, shared by the static and scripted
/// paths so both agree on quiet hours and priority marking.
fn verdict_for_rule(
    rule: AppRule,
    rules: &NotificationRules,
    local_hour: u8,
) -> ForwardVerdict {
    match rule {
        AppRule::Muted => ForwardVerdict::DroppedMuted,
        AppRule::Priority => ForwardVerdict::Forward(NotificationPriority::Priority),
        AppRule::Normal => {
            let quiet = rules
                .quiet_hours
                .as_ref()
                .is_some_and(|q| is_quiet_hours(q, local_hour));
            if quiet {
                ForwardVerdict::DroppedQuietHours
            } else {
                ForwardVerdict::Forward(NotificationPriority::Normal)
            }
        }
    }
}

/// Evaluate `NotificationRules` for a notification from `app_name`, using
/// only the static `app_rules` (the scripted override is applied by
/// [`resolve_effective_rule`]).
pub fn evaluate(rules: &NotificationRules, app_name: &str, local_hour: u8) -> ForwardVerdict {
    if !rules.forward_enabled {
        return ForwardVerdict::DroppedForwardDisabled;
    }
    verdict_for_rule(rules.classify_app(app_name), rules, local_hour)
}

/// Build the `DesktopNotification` to forward, or `None` when the rules drop
/// it (muted, forwarding disabled, or a normal app inside quiet hours).
///
/// When `rules.policy_script` is set, the PsychoScript policy runs first and
/// may override the static rule in either direction — muting a statically
/// normal app, promoting a statically muted one — before the drop/forward
/// decision is made. Script errors never drop or forward anything on their
/// own: they fall back to the static `app_rules`.
#[allow(clippy::too_many_arguments)]
pub fn build_notification(
    raw: &RawNotification,
    rules: &NotificationRules,
    host_id: &str,
    now_unix: u64,
    local_hour: u8,
    id: String,
) -> Option<DesktopNotification> {
    let mut notif = DesktopNotification {
        icon_png: None,
        id,
        host_id: host_id.to_string(),
        app_name: raw.app_name.clone(),
        summary: raw.summary.clone(),
        body: raw.body.clone(),
        urgency: raw.urgency,
        // Placeholder priority; replaced by the resolved verdict below.
        priority: NotificationPriority::Normal,
        timestamp: now_unix,
        read: false,
    };
    let verdict = match rules.policy_script.as_deref() {
        // No script configured: the classic static path.
        None => evaluate(rules, &raw.app_name, local_hour),
        // A script is configured but forwarding is off: nothing leaves.
        Some(_) if !rules.forward_enabled => ForwardVerdict::DroppedForwardDisabled,
        // Phase 4: the sandboxed script may override the static rule.
        Some(_) => verdict_for_rule(
            resolve_effective_rule(rules, &notif, local_hour),
            rules,
            local_hour,
        ),
    };
    match verdict {
        ForwardVerdict::Forward(priority) => {
            notif.priority = priority;
            Some(notif)
        }
        ForwardVerdict::DroppedForwardDisabled
        | ForwardVerdict::DroppedMuted
        | ForwardVerdict::DroppedQuietHours => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudo_touch_protocol::AppRule;

    fn rules_with(app_rules: &[(&str, AppRule)]) -> NotificationRules {
        let mut rules = NotificationRules::default();
        for (name, rule) in app_rules {
            rules.app_rules.insert((*name).to_string(), *rule);
        }
        rules
    }

    fn quiet_rules(start: u8, end: u8, enabled: bool) -> NotificationRules {
        NotificationRules {
            quiet_hours: Some(QuietHours {
                enabled,
                start_hour: start,
                end_hour: end,
            }),
            ..Default::default()
        }
    }

    fn raw_from(app: &str) -> RawNotification {
        parse_notify(app, "summary", "body", Some(URGENCY_NORMAL)).unwrap()
    }

    #[test]
    fn parse_notify_normalizes_fields() {
        let raw = parse_notify("  Firefox ", " Build done ", " See the logs ", None).unwrap();
        assert_eq!(raw.app_name, "Firefox");
        assert_eq!(raw.summary, "Build done");
        assert_eq!(raw.body, "See the logs");
        assert_eq!(raw.urgency, URGENCY_NORMAL);
    }

    #[test]
    fn parse_notify_drops_totally_empty_notifications() {
        assert!(parse_notify("", "", "", None).is_none());
        // A body alone does not make a notification.
        assert!(parse_notify("", "", "only a body", None).is_none());
    }

    #[test]
    fn parse_notify_keeps_summary_only_notifications() {
        let raw = parse_notify("", "hello", "", Some(URGENCY_CRITICAL)).unwrap();
        assert_eq!(raw.app_name, "");
        assert_eq!(raw.summary, "hello");
        assert_eq!(raw.urgency, URGENCY_CRITICAL);
    }

    #[test]
    fn parse_notify_clamps_urgency_into_spec_range() {
        assert_eq!(
            parse_notify("a", "s", "", Some(3)).unwrap().urgency,
            URGENCY_CRITICAL
        );
        assert_eq!(
            parse_notify("a", "s", "", Some(200)).unwrap().urgency,
            URGENCY_CRITICAL
        );
    }

    #[test]
    fn muted_apps_are_dropped_before_forwarding() {
        let rules = rules_with(&[("Slack", AppRule::Muted)]);
        assert_eq!(
            evaluate(&rules, "slack", 12),
            ForwardVerdict::DroppedMuted
        );
        // Matching is case-insensitive (classify_app lowercases both sides).
        assert!(build_notification(&raw_from("SLACK"), &rules, "h", 1, 12, "id".into()).is_none());
        assert!(build_notification(&raw_from("Slack "), &rules, "h", 1, 12, "id".into()).is_none());
    }

    #[test]
    fn priority_and_normal_marking_per_app_rules() {
        let rules = rules_with(&[("Antigravity", AppRule::Priority)]);
        let prio = build_notification(&raw_from("antigravity"), &rules, "h", 7, 12, "n1".into())
            .unwrap();
        assert_eq!(prio.priority, NotificationPriority::Priority);
        let normal =
            build_notification(&raw_from("Firefox"), &rules, "h", 7, 12, "n2".into()).unwrap();
        assert_eq!(normal.priority, NotificationPriority::Normal);
    }

    #[test]
    fn forward_disabled_drops_everything_including_priority() {
        let mut rules = rules_with(&[("Antigravity", AppRule::Priority)]);
        rules.forward_enabled = false;
        assert_eq!(
            evaluate(&rules, "antigravity", 12),
            ForwardVerdict::DroppedForwardDisabled
        );
        assert!(build_notification(&raw_from("antigravity"), &rules, "h", 1, 12, "id".into()).is_none());
    }

    #[test]
    fn quiet_hours_drop_normal_but_not_priority() {
        let rules = quiet_rules(23, 7, true);
        assert_eq!(
            evaluate(&rules, "Firefox", 2),
            ForwardVerdict::DroppedQuietHours
        );
        assert!(build_notification(&raw_from("Firefox"), &rules, "h", 1, 2, "id".into()).is_none());

        let with_priority = {
            let mut r = rules.clone();
            r.app_rules.insert("Pager".into(), AppRule::Priority);
            r
        };
        let forwarded = build_notification(&raw_from("Pager"), &with_priority, "h", 1, 2, "id".into())
            .unwrap();
        assert_eq!(forwarded.priority, NotificationPriority::Priority);
    }

    #[test]
    fn quiet_hours_window_inside_one_day() {
        let rules = quiet_rules(9, 17, true);
        for hour in [9u8, 12, 16] {
            assert!(is_quiet_hours(rules.quiet_hours.as_ref().unwrap(), hour), "hour {hour}");
        }
        for hour in [8u8, 17, 23, 0] {
            assert!(!is_quiet_hours(rules.quiet_hours.as_ref().unwrap(), hour), "hour {hour}");
        }
    }

    #[test]
    fn quiet_hours_window_crossing_midnight() {
        let rules = quiet_rules(23, 7, true);
        let q = rules.quiet_hours.as_ref().unwrap();
        for hour in [23u8, 0, 2, 6] {
            assert!(is_quiet_hours(q, hour), "hour {hour} should be quiet");
        }
        // The end hour itself is outside the window (half-open interval).
        for hour in [7u8, 12, 22] {
            assert!(!is_quiet_hours(q, hour), "hour {hour} should not be quiet");
        }
    }

    #[test]
    fn quiet_hours_respect_enabled_flag() {
        let rules = quiet_rules(23, 7, false);
        assert_eq!(evaluate(&rules, "Firefox", 2), ForwardVerdict::Forward(
            NotificationPriority::Normal
        ));
    }

    #[test]
    fn quiet_hours_zero_length_window_is_never_active() {
        let rules = quiet_rules(5, 5, true);
        assert!(!is_quiet_hours(rules.quiet_hours.as_ref().unwrap(), 5));
        assert!(build_notification(&raw_from("Firefox"), &rules, "h", 1, 5, "id".into()).is_some());
    }

    #[test]
    fn build_notification_propagates_fields() {
        let raw = parse_notify("Firefox", "Build done", "Logs are ready", Some(URGENCY_LOW))
            .unwrap();
        let n = build_notification(&raw, &NotificationRules::default(), "semac", 1_700_000_123, 14, "ntf-42".into())
            .unwrap();
        assert_eq!(n.id, "ntf-42");
        assert_eq!(n.host_id, "semac");
        assert_eq!(n.app_name, "Firefox");
        assert_eq!(n.summary, "Build done");
        assert_eq!(n.body, "Logs are ready");
        assert_eq!(n.urgency, URGENCY_LOW);
        assert_eq!(n.priority, NotificationPriority::Normal);
        assert_eq!(n.timestamp, 1_700_000_123);
        assert!(!n.read);
    }

    // ----- Phase 4: PsychoScript notification policy -----

    fn rules_with_policy(app_rules: &[(&str, AppRule)], script: &str) -> NotificationRules {
        let mut rules = rules_with(app_rules);
        rules.policy_script = Some(script.to_string());
        rules
    }

    fn raw_app(app: &str, summary: &str) -> RawNotification {
        parse_notify(app, summary, "body", Some(URGENCY_NORMAL)).unwrap()
    }

    #[test]
    fn policy_script_mutes_a_statically_normal_app() {
        let rules = rules_with_policy(&[("Slack", AppRule::Normal)], "function routeNotification(ctx) { return 'mute'; }");
        assert_eq!(
            resolve_effective_rule(&rules, &proto("slack"), 14),
            AppRule::Muted
        );
        assert!(build_notification(&raw_app("Slack", "hi"), &rules, "h", 1, 14, "id".into()).is_none());
    }

    #[test]
    fn policy_script_promotes_a_statically_muted_app() {
        let script = r#"
            function routeNotification(ctx) {
                if (ctx.app === "Slack") return "priority";
                return "normal";
            }
        "#;
        let rules = rules_with_policy(&[("Slack", AppRule::Muted)], script);
        let notif = build_notification(&raw_app("Slack", "hi"), &rules, "h", 7, 14, "n1".into())
            .expect("the policy script must override the static mute");
        assert_eq!(notif.priority, NotificationPriority::Priority);
    }

    #[test]
    fn policy_script_sees_the_notification_context() {
        let script = r#"
            function routeNotification(ctx) {
                if (ctx.summary.includes("DEPLOY")) return "priority";
                if (ctx.app === "Slack" && ctx.hour >= 22) return "mute";
                return "normal";
            }
        "#;
        let rules = rules_with_policy(&[], script);
        let deploy = build_notification(&raw_app("GitHub", "DEPLOY failed"), &rules, "h", 9, 14, "n1".into()).unwrap();
        assert_eq!(deploy.priority, NotificationPriority::Priority);
        // Night Slack is muted by the script even though the static rules
        // have no entry for it.
        assert!(build_notification(&raw_app("Slack", "hi"), &rules, "h", 9, 23, "n2".into()).is_none());
        let day = build_notification(&raw_app("Slack", "hi"), &rules, "h", 9, 14, "n3".into()).unwrap();
        assert_eq!(day.priority, NotificationPriority::Normal);
    }

    #[test]
    fn policy_script_priority_bypasses_quiet_hours_like_static_priority() {
        let mut rules = rules_with_policy(&[("Pager", AppRule::Normal)], "function routeNotification(ctx) { return 'priority'; }");
        rules.quiet_hours = Some(QuietHours { enabled: true, start_hour: 23, end_hour: 7 });
        let notif = build_notification(&raw_app("Pager", "wake up"), &rules, "h", 3, 2, "n1".into())
            .expect("scripted priority must forward during quiet hours");
        assert_eq!(notif.priority, NotificationPriority::Priority);
    }

    #[test]
    fn policy_script_normal_still_respects_quiet_hours() {
        let mut rules = rules_with_policy(&[], "function routeNotification(ctx) { return 'normal'; }");
        rules.quiet_hours = Some(QuietHours { enabled: true, start_hour: 23, end_hour: 7 });
        assert!(build_notification(&raw_app("Firefox", "hi"), &rules, "h", 4, 2, "n1".into()).is_none());
    }

    #[test]
    fn policy_script_syntax_error_falls_back_to_static_rules() {
        let broken = "function routeNotification(ctx) { return";
        let rules = rules_with_policy(&[("Slack", AppRule::Muted)], broken);
        assert_eq!(resolve_effective_rule(&rules, &proto("slack"), 14), AppRule::Muted);
        assert!(build_notification(&raw_app("Slack", "hi"), &rules, "h", 1, 14, "id".into()).is_none());

        let rules = rules_with_policy(&[("Antigravity", AppRule::Priority)], broken);
        let notif = build_notification(&raw_app("Antigravity", "hi"), &rules, "h", 1, 14, "id".into()).unwrap();
        assert_eq!(notif.priority, NotificationPriority::Priority);
    }

    #[test]
    fn policy_script_invalid_decision_falls_back_to_static_rules() {
        let rules = rules_with_policy(&[("Slack", AppRule::Muted)], "function routeNotification(ctx) { return 'banana'; }");
        assert_eq!(resolve_effective_rule(&rules, &proto("slack"), 14), AppRule::Muted);
        assert!(build_notification(&raw_app("Slack", "hi"), &rules, "h", 1, 14, "id".into()).is_none());
    }

    #[test]
    fn policy_script_mute_wins_over_static_priority() {
        let rules = rules_with_policy(&[("Pager", AppRule::Priority)], "function routeNotification(ctx) { return 'mute'; }");
        assert!(build_notification(&raw_app("Pager", "wake up"), &rules, "h", 9, 14, "id".into()).is_none());
    }

    #[test]
    fn policy_script_never_overrides_forward_disabled() {
        let mut rules = rules_with_policy(&[], "function routeNotification(ctx) { return 'priority'; }");
        rules.forward_enabled = false;
        assert!(build_notification(&raw_app("Pager", "hi"), &rules, "h", 1, 14, "id".into()).is_none());
    }

    #[test]
    fn no_policy_script_behaves_exactly_like_static_rules() {
        let rules = rules_with(&[("Slack", AppRule::Muted)]);
        assert_eq!(rules.policy_script, None);
        assert_eq!(resolve_effective_rule(&rules, &proto("slack"), 14), AppRule::Muted);
    }

    /// A minimal notification for `resolve_effective_rule` calls.
    fn proto(app: &str) -> DesktopNotification {
        DesktopNotification {
            icon_png: None,
            id: "n".into(),
            host_id: "h".into(),
            app_name: app.into(),
            summary: "summary".into(),
            body: "body".into(),
            urgency: URGENCY_NORMAL,
            priority: NotificationPriority::Normal,
            timestamp: 1,
            read: false,
        }
    }
}

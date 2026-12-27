use serde::Deserialize;
use sudoloco_policy::{
    evaluate_notification_policy, evaluate_secret_release_policy, evaluate_sudo_policy,
    PolicyError, SecretReleasePolicyAction, SudoPolicyAction,
};
use sudoloco_protocol::{
    secret::SecretReleasePayload, AppRule, DesktopNotification, SudoRequestPayload,
};

#[derive(Deserialize)]
struct PolicyContract {
    contract: String,
    notification_cases: Vec<NotifCase>,
    sudo_cases: Vec<SudoCase>,
    #[serde(default)]
    secret_release_cases: Vec<SecretCase>,
}

#[derive(Deserialize)]
struct SecretCase {
    name: String,
    script: String,
    reference: String,
    requester: String,
    purpose: String,
    ttl_secs: u64,
    expected: Option<String>,
    expected_error: Option<String>,
}

#[derive(Deserialize)]
struct NotifCase {
    name: String,
    script: String,
    app: String,
    summary: String,
    body: String,
    urgency: u8,
    hour: u8,
    expected: Option<String>,
    expected_error: Option<String>,
}

#[derive(Deserialize)]
struct SudoCase {
    name: String,
    script: String,
    command: String,
    process_chain: Vec<String>,
    expected: Option<String>,
    expected_error: Option<String>,
}

#[test]
fn policy_matches_v1_contract_vectors() {
    let raw = include_str!("../../../contracts/v1/policy-vectors.json");
    let contract: PolicyContract = serde_json::from_str(raw).expect("valid policy-vectors.json");
    assert_eq!(contract.contract, "sudoloco-policy-v1");

    for case in &contract.notification_cases {
        let notif = DesktopNotification {
            id: "n-1".into(),
            host_id: "h-1".into(),
            app_name: case.app.clone(),
            summary: case.summary.clone(),
            body: case.body.clone(),
            urgency: case.urgency,
            timestamp: 1,
            icon_png: None,
            priority: sudoloco_protocol::NotificationPriority::Normal,
            read: false,
        };
        let res = evaluate_notification_policy(&case.script, &notif, case.hour);
        if let Some(exp) = &case.expected {
            let rule = res.unwrap_or_else(|e| panic!("case {} failed: {e}", case.name));
            let actual = match rule {
                AppRule::Priority => "priority",
                AppRule::Normal => "normal",
                AppRule::Muted => "muted",
            };
            assert_eq!(actual, exp, "case {}", case.name);
        } else if let Some(err_kind) = &case.expected_error {
            let err = res.expect_err(&format!("case {} expected error", case.name));
            match err_kind.as_str() {
                "invalid_decision" => assert!(matches!(err, PolicyError::InvalidDecision(_)), "case {}", case.name),
                other => panic!("unknown expected_error {other}"),
            }
        }
    }

    for case in &contract.sudo_cases {
        let req = SudoRequestPayload {
            id: "req-1".into(),
            host_id: "h-1".into(),
            hostname: "host".into(),
            user: "root".into(),
            ruser: "user".into(),
            command: case.command.clone(),
            cwd: "/".into(),
            created_at: 0,
            process_chain: case.process_chain.clone(),
            active_window: None,
            screenshot_id: None,
            webauthn_challenge_b64: String::new(),
            expires_at: 0,
        };
        let res = evaluate_sudo_policy(&case.script, &req);
        if let Some(exp) = &case.expected {
            let action = res.unwrap_or_else(|e| panic!("case {} failed: {e}", case.name));
            let actual = match action {
                SudoPolicyAction::RequireFaceId => "require_faceid",
                SudoPolicyAction::RequireFaceIdAndScreenshot => "require_faceid_and_screenshot",
                SudoPolicyAction::Deny => "deny",
            };
            assert_eq!(actual, exp, "case {}", case.name);
        } else if let Some(err_kind) = &case.expected_error {
            let err = res.expect_err(&format!("case {} expected error", case.name));
            match err_kind.as_str() {
                "forbidden_auto_allow" => assert!(matches!(err, PolicyError::ForbiddenAutoAllow), "case {}", case.name),
                "invalid_decision" => assert!(matches!(err, PolicyError::InvalidDecision(_)), "case {}", case.name),
                other => panic!("unknown expected_error {other}"),
            }
        }
    }

    for case in &contract.secret_release_cases {
        let req = SecretReleasePayload {
            id: "sec-1".into(),
            host_id: "h-1".into(),
            hostname: "host".into(),
            reference: case.reference.clone(),
            requester: case.requester.clone(),
            claimed_requester: None,
            peer_uid: 0,
            peer_pid: 0,
            peer_exe: String::new(),
            exec_env: None,
            exec_command: None,
            purpose: case.purpose.clone(),
            ttl_secs: case.ttl_secs,
            created_at: 0,
            expires_at: case.ttl_secs,
            webauthn_challenge_b64: String::new(),
        };
        let res = evaluate_secret_release_policy(&case.script, &req);
        if let Some(exp) = &case.expected {
            let action = res.unwrap_or_else(|e| panic!("case {} failed: {e}", case.name));
            let actual = match action {
                SecretReleasePolicyAction::RequireFaceId => "require_faceid",
                SecretReleasePolicyAction::Deny => "deny",
            };
            assert_eq!(actual, exp, "case {}", case.name);
        } else if let Some(err_kind) = &case.expected_error {
            let err = res.expect_err(&format!("case {} expected error", case.name));
            match err_kind.as_str() {
                "forbidden_auto_allow" => {
                    assert!(matches!(err, PolicyError::ForbiddenAutoAllow), "case {}", case.name)
                }
                "invalid_decision" => {
                    assert!(matches!(err, PolicyError::InvalidDecision(_)), "case {}", case.name)
                }
                other => panic!("unknown expected_error {other}"),
            }
        }
    }
}

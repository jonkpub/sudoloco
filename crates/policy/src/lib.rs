#![forbid(unsafe_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
#[cfg(not(target_arch = "wasm32"))]
use psychoscript::{to_bytes, ProgramOptions};
use psychoscript::{from_bytes, HostFunction, HostValue, Limits, RunOutcome, Runtime};
use serde::{Deserialize, Serialize};
use sudoloco_protocol::{
    secret::SecretReleasePayload, AppRule, DesktopNotification, SudoRequestPayload,
};
use thiserror::Error;

const DEFAULT_TIMEOUT_MS: u64 = 150;
const DEFAULT_MAX_HEAP_BYTES: u64 = 4 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES: usize = 32 * 1024;
const DEFAULT_MAX_STEPS: u64 = 50_000;
const DEFAULT_MAX_VALUE_DEPTH: usize = 32;
const DEFAULT_MAX_SOURCE_BYTES: usize = 64 * 1024;
const DEFAULT_MAX_OBJECTS: usize = 4_096;
const DEFAULT_MAX_STRINGS: usize = 4_096;
const DEFAULT_MAX_ARRAY_LENGTH: usize = 4_096;
const DEFAULT_MAX_RESULT_BYTES: usize = 256 * 1024;

const FORBIDDEN_AUTO_ALLOW_DECISIONS: &[&str] = &["allow", "bypass", "skip_auth", "auto_approve"];

#[derive(Debug, Error)]
pub enum PolicyError {
    #[error("policy execution failed: {0}")]
    Execution(String),
    #[error("invalid policy decision `{0}`")]
    InvalidDecision(String),
    #[error("policy attempted forbidden auto-allow bypass")]
    ForbiddenAutoAllow,
    #[error("snapshot error: {0}")]
    Snapshot(String),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SudoPolicyAction {
    RequireFaceId,
    RequireFaceIdAndScreenshot,
    Deny,
}

/// Outcome of `evaluateSecretRelease`. A policy may deny a request or require
/// Face ID; it can never auto-release a secret.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SecretReleasePolicyAction {
    RequireFaceId,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SuspendedGate {
    pub title: String,
    pub reason: String,
    pub snapshot_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GateOutcome {
    pub result_json: serde_json::Value,
    pub logs: Vec<String>,
}

fn sandboxed_limits() -> Limits {
    Limits {
        timeout_ms: Some(DEFAULT_TIMEOUT_MS),
        max_output_bytes: Some(DEFAULT_MAX_OUTPUT_BYTES),
        max_heap_bytes: Some(DEFAULT_MAX_HEAP_BYTES),
        max_steps: Some(DEFAULT_MAX_STEPS),
        max_value_depth: Some(DEFAULT_MAX_VALUE_DEPTH),
        max_source_bytes: Some(DEFAULT_MAX_SOURCE_BYTES),
        max_objects: Some(DEFAULT_MAX_OBJECTS),
        max_strings: Some(DEFAULT_MAX_STRINGS),
        max_array_length: Some(DEFAULT_MAX_ARRAY_LENGTH),
        max_result_bytes: Some(DEFAULT_MAX_RESULT_BYTES),
        ..Limits::default()
    }
}

fn base_runtime() -> Runtime {
    Runtime::make().limits(sandboxed_limits())
}

/// Smoke-test both hooks in the same bounded runtime used at decision time.
/// These synthetic inputs cannot prove that every branch is safe. Each real
/// action is still checked against its allowlist on every invocation.
pub fn validate_policy(script: &str) -> Result<(), PolicyError> {
    let invalid = || PolicyError::Execution("invalid policy".into());
    if script.trim().is_empty() || script.len() > 8192 {
        return Err(invalid());
    }
    // Invoke separately, with the same global ctx binding as each live call.
    // A missing hook uses its safe runtime default. A hook that actually runs
    // must return a recognized string, including when both hooks are defined.
    let mut found_hook = false;
    for (hook, ctx, allowed) in [
        ("routeNotification", "{app:'Mail',summary:'Build',body:'Test',urgency:1,hour:14}",
            &["normal", "mute", "muted", "priority"][..]),
        ("evaluateSudo", "{command:'id',user:'root',ruser:'user',cwd:'/',process_chain:['sh'],active_window:null}",
            &["deny", "require_faceid", "faceid", "require_faceid_and_screenshot", "screenshot"][..]),
        ("evaluateSecretRelease", "{reference:'deadbolt://item/field',requester:'agent',purpose:'ci',ttl_secs:60}",
            &["deny", "require_faceid", "faceid"][..]),
    ] {
        let wrapper = format!(
            "const ctx = {ctx};\n{script}\n\
             if (typeof {hook} !== 'function') return null;\n\
             return [{hook}(ctx)];"
        );
        let result = base_runtime().execute(wrapper.as_str()).json().map_err(|_| invalid())?;
        if result.is_null() { continue; }
        let Some([answer]) = result.as_array().map(Vec::as_slice) else { return Err(invalid()); };
        let decision = answer.as_str().ok_or_else(invalid)?.trim().to_ascii_lowercase();
        if (hook == "evaluateSudo" || hook == "evaluateSecretRelease")
            && FORBIDDEN_AUTO_ALLOW_DECISIONS.contains(&decision.as_str())
        {
            return Err(PolicyError::ForbiddenAutoAllow);
        }
        if !allowed.contains(&decision.as_str()) { return Err(invalid()); }
        found_hook = true;
    }
    if !found_hook { return Err(invalid()); }
    Ok(())
}

/// Evaluates a user-supplied PsychoScript notification routing policy:
/// `function routeNotification(ctx)` (or top-level return) returning
/// `"priority" | "normal" | "mute"`.
///
/// Always bounded by CPU/heap limits with zero host FS/network globals.
pub fn evaluate_notification_policy(
    script: &str,
    notif: &DesktopNotification,
    hour: u8,
) -> Result<AppRule, PolicyError> {
    let ctx_json = serde_json::json!({
        "app": notif.app_name,
        "summary": notif.summary,
        "body": notif.body,
        "urgency": notif.urgency,
        "hour": hour,
    });
    let wrapper = format!(
        "const ctx = {ctx_json};\n\
         {script}\n\
         if (typeof routeNotification === 'function') {{ return routeNotification(ctx); }}\n\
         return 'normal';"
    );
    let rt = base_runtime();
    let outcome = rt.execute(wrapper.as_str());
    let val = outcome
        .json()
        .map_err(|d| PolicyError::Execution(d.message.to_string()))?;

    let s = val
        .as_str()
        .map(|v| v.trim().to_ascii_lowercase())
        .ok_or_else(|| PolicyError::InvalidDecision(val.to_string()))?;

    match s.as_str() {
        "priority" => Ok(AppRule::Priority),
        "normal" => Ok(AppRule::Normal),
        "mute" | "muted" => Ok(AppRule::Muted),
        other => Err(PolicyError::InvalidDecision(other.to_string())),
    }
}

/// Evaluates a user-supplied PsychoScript `sudo` escalation policy:
/// `function evaluateSudo(ctx)` returning
/// `"require_faceid" | "require_faceid_and_screenshot" | "deny"`.
///
/// SECURITY INVARIANT: A policy script can NEVER return `"allow"` or bypass
/// Face ID authentication. Any such attempt returns `PolicyError::ForbiddenAutoAllow`.
pub fn evaluate_sudo_policy(
    script: &str,
    req: &SudoRequestPayload,
) -> Result<SudoPolicyAction, PolicyError> {
    let ctx_json = serde_json::json!({
        "command": req.command,
        "user": req.user,
        "ruser": req.ruser,
        "cwd": req.cwd,
        "process_chain": req.process_chain,
        "active_window": req.active_window.as_ref().map(|w| serde_json::json!({
            "class_name": w.class_name,
            "title": w.title,
        })),
    });
    let wrapper = format!(
        "const ctx = {ctx_json};\n\
         {script}\n\
         if (typeof evaluateSudo === 'function') {{ return evaluateSudo(ctx); }}\n\
         return 'require_faceid';"
    );
    let rt = base_runtime();
    let outcome = rt.execute(wrapper.as_str());
    let val = outcome
        .json()
        .map_err(|d| PolicyError::Execution(d.message.to_string()))?;

    let s = val
        .as_str()
        .map(|v| v.trim().to_ascii_lowercase())
        .ok_or_else(|| PolicyError::InvalidDecision(val.to_string()))?;

    if FORBIDDEN_AUTO_ALLOW_DECISIONS.contains(&s.as_str()) {
        return Err(PolicyError::ForbiddenAutoAllow);
    }

    match s.as_str() {
        "require_faceid" | "faceid" => Ok(SudoPolicyAction::RequireFaceId),
        "require_faceid_and_screenshot" | "screenshot" => {
            Ok(SudoPolicyAction::RequireFaceIdAndScreenshot)
        }
        "deny" => Ok(SudoPolicyAction::Deny),
        other => Err(PolicyError::InvalidDecision(other.to_string())),
    }
}

/// Evaluates a user-supplied PsychoScript secret-release policy:
/// `function evaluateSecretRelease(ctx)` returning
/// `"require_faceid" | "deny"`.
///
/// SECURITY INVARIANT: a policy script can NEVER return `"allow"` or bypass
/// Face ID. Missing hooks default to `RequireFaceId`.
pub fn evaluate_secret_release_policy(
    script: &str,
    req: &SecretReleasePayload,
) -> Result<SecretReleasePolicyAction, PolicyError> {
    let ctx_json = serde_json::json!({
        "reference": req.reference,
        "requester": req.requester,
        "claimed_requester": req.claimed_requester,
        "peer_uid": req.peer_uid,
        "peer_pid": req.peer_pid,
        "peer_exe": req.peer_exe,
        "exec_env": req.exec_env,
        "exec_command": req.exec_command,
        "purpose": req.purpose,
        "ttl_secs": req.ttl_secs,
    });
    let wrapper = format!(
        "const ctx = {ctx_json};\n\
         {script}\n\
         if (typeof evaluateSecretRelease === 'function') {{ return evaluateSecretRelease(ctx); }}\n\
         return 'require_faceid';"
    );
    let rt = base_runtime();
    let outcome = rt.execute(wrapper.as_str());
    let val = outcome
        .json()
        .map_err(|d| PolicyError::Execution(d.message.to_string()))?;

    let s = val
        .as_str()
        .map(|v| v.trim().to_ascii_lowercase())
        .ok_or_else(|| PolicyError::InvalidDecision(val.to_string()))?;

    if FORBIDDEN_AUTO_ALLOW_DECISIONS.contains(&s.as_str()) {
        return Err(PolicyError::ForbiddenAutoAllow);
    }

    match s.as_str() {
        "require_faceid" | "faceid" => Ok(SecretReleasePolicyAction::RequireFaceId),
        "deny" => Ok(SecretReleasePolicyAction::Deny),
        other => Err(PolicyError::InvalidDecision(other.to_string())),
    }
}

fn gate_runtime(
    reason_slot: Arc<Mutex<Option<String>>>,
    entered: Arc<AtomicBool>,
    resumed_answer: Option<bool>,
) -> Runtime {
    base_runtime().globals(move |_| {
        let reason_slot = Arc::clone(&reason_slot);
        let entered = Arc::clone(&entered);
        [(
            "requestApproval",
            HostFunction::new_async(move |args, _| {
                let reason_slot = Arc::clone(&reason_slot);
                let entered = Arc::clone(&entered);
                let reason = match args.into_iter().next() {
                    Some(HostValue::String(s)) => s.to_string_lossy().into_owned(),
                    _ => "Approval requested".to_string(),
                };
                async move {
                    if let Some(ans) = resumed_answer {
                        return Ok(HostValue::Bool(ans));
                    }
                    *reason_slot.lock().unwrap() = Some(reason);
                    entered.store(true, Ordering::SeqCst);
                    std::future::pending::<()>().await;
                    unreachable!("suspended before pending resolves")
                }
            })
            .idempotent(),
        )]
    })
}

/// Starts a resumable PsychoScript gate program.
/// When the script executes `await requestApproval(reason)`, execution suspends
/// cleanly and returns `Ok(Ok(SuspendedGate { ... }))` with serialized snapshot bytes.
/// If the script finishes without calling `requestApproval`, returns `Ok(Err(GateOutcome))`.
#[cfg(not(target_arch = "wasm32"))]
pub fn start_gate_program(
    script: &str,
    title: &str,
) -> Result<Result<SuspendedGate, GateOutcome>, PolicyError> {
    let reason_slot = Arc::new(Mutex::new(None));
    let entered = Arc::new(AtomicBool::new(false));
    let rt = gate_runtime(Arc::clone(&reason_slot), Arc::clone(&entered), None);
    let program = rt.program(script, &ProgramOptions::new());
    let suspender = program.suspender();

    let (outcome, suspend_res) = std::thread::scope(|s| {
        let e = Arc::clone(&entered);
        let h = s.spawn(move || {
            let start = std::time::Instant::now();
            while !e.load(Ordering::SeqCst) {
                if start.elapsed() > std::time::Duration::from_millis(DEFAULT_TIMEOUT_MS + 100) {
                    return Ok(RunOutcome::Done(psychoscript::Outcome {
                        result: Ok(psychoscript::Data::Null),
                        warnings: vec![],
                        logs: vec![],
                        truncated: false,
                        metadata: psychoscript::Data::Null,
                    }));
                }
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            suspender.suspend(None)
        });
        let outcome = program.run_resumable();
        (outcome, h.join().unwrap())
    });

    let run_outcome = outcome.map_err(|i| PolicyError::Execution(format!("{i:?}")))?;
    match run_outcome {
        RunOutcome::Suspended(suspended) => {
            let _ = suspend_res.map_err(|e| PolicyError::Snapshot(e.to_string()))?;
            let bytes = to_bytes(&suspended.state);
            let reason = reason_slot
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_else(|| "Approval requested".to_string());
            Ok(Ok(SuspendedGate {
                title: title.to_string(),
                reason,
                snapshot_b64: B64.encode(bytes),
            }))
        }
        RunOutcome::Done(done) => {
            let logs = done.log_lines();
            let result_json = done
                .json()
                .map_err(|d| PolicyError::Execution(d.message.to_string()))?;
            Ok(Err(GateOutcome { result_json, logs }))
        }
    }
}

/// Resumes a suspended PsychoScript gate snapshot on either native or wasm32
/// with the verified Face ID `approved` decision.
pub fn resume_gate_program(
    snapshot_b64: &str,
    approved: bool,
) -> Result<GateOutcome, PolicyError> {
    let bytes = B64
        .decode(snapshot_b64)
        .map_err(|e| PolicyError::Snapshot(format!("invalid base64: {e}")))?;
    let snap = from_bytes(&bytes).map_err(|e| PolicyError::Snapshot(e.to_string()))?;

    let reason_slot = Arc::new(Mutex::new(None));
    let entered = Arc::new(AtomicBool::new(false));
    let rt = gate_runtime(reason_slot, entered, Some(approved));
    let program = rt
        .resume(&snap)
        .map_err(|e| PolicyError::Snapshot(e.to_string()))?;
    let run_outcome = program
        .run_resumable()
        .map_err(|i| PolicyError::Execution(format!("{i:?}")))?;

    match run_outcome {
        RunOutcome::Done(done) => {
            let logs = done.log_lines();
            let result_json = done
                .json()
                .map_err(|d| PolicyError::Execution(d.message.to_string()))?;
            Ok(GateOutcome { result_json, logs })
        }
        RunOutcome::Suspended(_) => Err(PolicyError::Snapshot(
            "resumed program unexpectedly suspended again".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudoloco_protocol::{NotificationPriority, WindowContext};

    fn sample_notif(app: &str, summary: &str) -> DesktopNotification {
        DesktopNotification {
            icon_png: None,
            id: "n-1".into(),
            host_id: "h-1".into(),
            app_name: app.into(),
            summary: summary.into(),
            body: "body".into(),
            urgency: 1,
            priority: NotificationPriority::Normal,
            timestamp: 1_700_000_000,
            read: false,
        }
    }

    fn sample_req(cmd: &str) -> SudoRequestPayload {
        SudoRequestPayload {
            id: "req-1".into(),
            host_id: "h-1".into(),
            hostname: "semac".into(),
            user: "root".into(),
            ruser: "jon".into(),
            command: cmd.into(),
            cwd: "/home/jon".into(),
            process_chain: vec!["antigravity".into(), "bash".into(), cmd.into()],
            active_window: Some(WindowContext {
                class_name: "ghostty".into(),
                title: "term".into(),
                workspace: None,
                at: None,
                size: None,
            }),
            screenshot_id: None,
            created_at: 100,
            expires_at: 160,
            webauthn_challenge_b64: "Y2g".into(),
        }
    }

    #[test]
    fn policy_commit_requires_valid_bounded_hooks() {
        assert!(validate_policy("function routeNotification(c) { return 'mute'; }").is_ok());
        assert!(validate_policy("function evaluateSudo(c) { return 'deny'; }").is_ok());
        assert!(validate_policy("const n='mute'; function routeNotification() { return n; }").is_ok());
        for script in ["", "invalid syntax !", "return ['normal', 'deny'];", "function evaluateSudo(){return null;}", "function evaluateSudo(c){ return 'allow'; }",
            "function routeNotification(c){return 1;}", "function evaluateSudo(c){return 'unknown';}"] {
            assert!(validate_policy(script).is_err());
        }
        assert!(validate_policy(&"x".repeat(8193)).is_err());
    }

    #[test]
    fn notification_policy_routes_apps_and_hours() {
        let script = r#"
            function routeNotification(ctx) {
                if (ctx.app === "Slack" && ctx.hour >= 22) return "mute";
                if (ctx.summary.includes("DEPLOY")) return "priority";
                return "normal";
            }
        "#;
        assert_eq!(
            evaluate_notification_policy(script, &sample_notif("Slack", "hi"), 23).unwrap(),
            AppRule::Muted
        );
        assert_eq!(
            evaluate_notification_policy(script, &sample_notif("GitHub", "DEPLOY failed"), 14)
                .unwrap(),
            AppRule::Priority
        );
        assert_eq!(
            evaluate_notification_policy(script, &sample_notif("Slack", "hi"), 14).unwrap(),
            AppRule::Normal
        );
    }

    #[test]
    fn secret_release_policy_never_auto_releases() {
        let payload = sudoloco_protocol::secret::SecretReleasePayload {
            id: "sec-1".into(),
            host_id: "h-1".into(),
            hostname: "host".into(),
            reference: "deadbolt://GitHub/token".into(),
            requester: "uid=1000 pid=42 exe=/usr/bin/loco".into(),
            claimed_requester: Some("deploy-agent".into()),
            peer_uid: 1000,
            peer_pid: 42,
            peer_exe: "/usr/bin/loco".into(),
            exec_env: None,
            exec_command: None,
            purpose: "release".into(),
            ttl_secs: 60,
            created_at: 0,
            expires_at: 60,
            webauthn_challenge_b64: String::new(),
        };
        let evil = r#"function evaluateSecretRelease(ctx) { return "allow"; }"#;
        assert!(matches!(
            evaluate_secret_release_policy(evil, &payload),
            Err(PolicyError::ForbiddenAutoAllow)
        ));
        assert!(matches!(
            validate_policy(evil),
            Err(PolicyError::ForbiddenAutoAllow)
        ));

        let deny = r#"
            function evaluateSecretRelease(ctx) {
                if (ctx.reference.includes("prod")) return "deny";
                return "require_faceid";
            }
        "#;
        assert_eq!(
            evaluate_secret_release_policy(deny, &payload).unwrap(),
            SecretReleasePolicyAction::RequireFaceId
        );
        let mut prod = payload.clone();
        prod.reference = "deadbolt://prod/GitHub/token".into();
        assert_eq!(
            evaluate_secret_release_policy(deny, &prod).unwrap(),
            SecretReleasePolicyAction::Deny
        );
        assert_eq!(
            evaluate_secret_release_policy("function evaluateSudo(ctx) { return 'deny'; }", &payload)
                .unwrap(),
            SecretReleasePolicyAction::RequireFaceId
        );
    }

    #[test]
    fn sudo_policy_structurally_blocks_auto_allow() {
        let evil = r#"function evaluateSudo(ctx) { return "allow"; }"#;
        let err = evaluate_sudo_policy(evil, &sample_req("sudo id")).unwrap_err();
        assert!(matches!(err, PolicyError::ForbiddenAutoAllow));

        let good = r#"
            function evaluateSudo(ctx) {
                if (ctx.command.includes("rm -rf /")) return "deny";
                if (ctx.process_chain[0] === "antigravity") return "require_faceid_and_screenshot";
                return "require_faceid";
            }
        "#;
        assert_eq!(
            evaluate_sudo_policy(good, &sample_req("sudo rm -rf /")).unwrap(),
            SudoPolicyAction::Deny
        );
        assert_eq!(
            evaluate_sudo_policy(good, &sample_req("sudo pacman -Syu")).unwrap(),
            SudoPolicyAction::RequireFaceIdAndScreenshot
        );
    }

    #[test]
    fn busy_loop_is_terminated_by_sandbox_timeout() {
        let loop_script = "while (true) {}";
        let res = evaluate_notification_policy(loop_script, &sample_notif("App", "hi"), 12);
        assert!(matches!(res, Err(PolicyError::Execution(_))));
    }

    #[test]
    fn gate_program_suspends_and_resumes_mid_execution() {
        let script = r#"
            async function deployStep() {
                let stage = "pre-check";
                let ok = await requestApproval("Restart nginx on semac");
                if (!ok) {
                    return { stage, status: "aborted" };
                }
                stage = "restarted";
                return { stage, status: "complete" };
            }
            return await deployStep();
        "#;

        let suspended = start_gate_program(script, "Nginx Restart")
            .unwrap()
            .expect("should suspend at requestApproval");
        assert_eq!(suspended.reason, "Restart nginx on semac");

        let approved_out = resume_gate_program(&suspended.snapshot_b64, true).unwrap();
        assert_eq!(
            approved_out.result_json,
            serde_json::json!({ "stage": "restarted", "status": "complete" })
        );

        let denied_out = resume_gate_program(&suspended.snapshot_b64, false).unwrap();
        assert_eq!(
            denied_out.result_json,
            serde_json::json!({ "stage": "pre-check", "status": "aborted" })
        );
    }

    #[test]
    fn policy_rejects_non_string_and_empty_decisions_and_surfaces_forbidden_auto_allow() {
        assert!(matches!(
            validate_policy("function evaluateSudo(c){ return 'allow'; }"),
            Err(PolicyError::ForbiddenAutoAllow)
        ));
        assert!(matches!(
            evaluate_sudo_policy("function evaluateSudo(c){ return 123; }", &sample_req("sudo id")),
            Err(PolicyError::InvalidDecision(_))
        ));
        assert!(matches!(
            evaluate_sudo_policy("function evaluateSudo(c){ return ''; }", &sample_req("sudo id")),
            Err(PolicyError::InvalidDecision(_))
        ));
        assert!(matches!(
            evaluate_notification_policy(
                "function routeNotification(c){ return null; }",
                &sample_notif("App", "hi"),
                12,
            ),
            Err(PolicyError::InvalidDecision(_))
        ));
        assert!(matches!(
            evaluate_notification_policy(
                "function routeNotification(c){ return '  '; }",
                &sample_notif("App", "hi"),
                12,
            ),
            Err(PolicyError::InvalidDecision(_))
        ));
    }
}

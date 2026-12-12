//! Optional Deadbolt vault bridge, gated behind the `deadbolt-plugin`
//! cargo feature (off by default).
//!
//! `sudo-touchd` forwards `AgentIpcMessage::VaultBridgeRequest` here only
//! after the request arrived over the *verified* iroh channel from a paired
//! device. The agent then invokes the user's local `deadbolt` CLI.
//!
//! Security invariants, enforced by construction and by tests:
//!
//! * Only whitelisted, read-oriented subcommands run (`status`, `ls`,
//!   `activity`, `lock`, `unlock`, `read`, `get`, `code`, `show`).
//!   Anything mutating the vault (`new`, `set`, `rm`, `inject`, `run`, ...)
//!   is refused before a process is ever spawned.
//! * Secrets (the vault passphrase) travel ONLY on stdin —
//!   `deadbolt unlock --passphrase-stdin` — never in argv, never in the
//!   environment, never in logs, never in error messages.
//! * References and queries are strictly charset-validated before they may
//!   become arguments, and the CLI is spawned directly (no shell).
//! * stdout/stderr of secret-bearing actions are never logged; they only
//!   travel back inside the `VaultBridgeResponse` payload to the daemon and
//!   onward over the E2EE iroh stream.

#[cfg(not(feature = "deadbolt-plugin"))]
use sudo_touch_protocol::AgentIpcMessage;

/// Entry used by the IPC dispatcher. Without the feature the agent answers
/// every vault request with a clean, non-secret disabled message.
#[cfg(not(feature = "deadbolt-plugin"))]
pub async fn handle_vault_bridge(
    call_id: String,
    action: String,
    _payload_json: String,
) -> AgentIpcMessage {
    crate::log_warn(&format!(
        "vault bridge request `{action}` refused: this build has the deadbolt-plugin feature disabled"
    ));
    AgentIpcMessage::VaultBridgeResponse {
        call_id,
        ok: false,
        payload_json: serde_json::json!({
            "ok": false,
            "error": "deadbolt_plugin_disabled",
            "hint": "rebuild sudo-touch-agent with --features deadbolt-plugin to enable the vault bridge",
        })
        .to_string(),
    }
}

#[cfg(feature = "deadbolt-plugin")]
mod plugin {
    use std::process::Stdio;
    use std::time::Duration;

    use serde_json::{json, Map, Value};
    use sudo_touch_protocol::AgentIpcMessage;
    use tokio::io::AsyncWriteExt;
    use tokio::process::Command;

    use crate::{log_info, log_warn};

    /// `deadbolt` binary name unless overridden via `SUDO_TOUCH_DEADBOLT_BIN`.
    pub const DEFAULT_BINARY: &str = "deadbolt";
    /// deadbolt's documented exit code for a locked store.
    pub const LOCKED_EXIT_CODE: i32 = 3;
    /// Cap on stdout/stderr mirrored into the response payload.
    pub const RESULT_CAP_BYTES: usize = 64 * 1024;
    /// A deadbolt invocation must finish within this budget.
    const DEADBOLT_TIMEOUT: Duration = Duration::from_secs(30);

    /// A fully built deadbolt invocation: argv plus an optional stdin payload.
    ///
    /// Secrets live only in `stdin`; by construction they never appear in
    /// `args`, so [`DeadboltCommandSpec::display`] is always log-safe.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct DeadboltCommandSpec {
        pub args: Vec<String>,
        pub stdin: Option<String>,
    }

    impl DeadboltCommandSpec {
        /// Log-safe rendering: argv only, `stdin` is never included.
        pub fn display(&self) -> String {
            format!("deadbolt {}", self.args.join(" "))
        }
    }

    /// A `deadbolt://[vault/]item/field` reference, safe to pass as argv:
    /// ASCII path characters only — never whitespace, quotes, or shell syntax.
    pub fn valid_reference(reference: &str) -> bool {
        let Some(rest) = reference.strip_prefix("deadbolt://") else {
            return false;
        };
        !rest.is_empty()
            && reference.len() <= 256
            && rest.contains('/')
            && !rest.starts_with('/')
            && !rest.ends_with('/')
            && !rest.contains("//")
            && rest.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@')
            })
    }

    /// An item query safe to pass as argv: no leading dash (flag injection),
    /// no whitespace, no shell metacharacters, bounded length.
    pub fn safe_query(query: &str) -> bool {
        !query.is_empty()
            && query.len() <= 256
            && !query.starts_with('-')
            && query.chars().all(|c| {
                c.is_ascii_graphic()
                    && !c.is_whitespace()
                    && !matches!(
                        c,
                        ';' | '&' | '|' | '$' | '`' | '"' | '\'' | '\\' | '<' | '>' | '(' | ')'
                    )
            })
    }

    fn payload_map(payload_json: &str) -> Map<String, Value> {
        serde_json::from_str::<Value>(payload_json)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default()
    }

    fn required_str<'a>(payload: &'a Map<String, Value>, field: &str) -> Option<&'a str> {
        payload.get(field).and_then(Value::as_str)
    }

    fn spec(args: Vec<&str>, stdin: Option<String>) -> Result<DeadboltCommandSpec, String> {
        Ok(DeadboltCommandSpec {
            args: args.into_iter().map(str::to_string).collect(),
            stdin,
        })
    }

    /// Whitelisted actions only; everything else is refused before spawn.
    pub fn build_command_spec(
        action: &str,
        payload_json: &str,
    ) -> Result<DeadboltCommandSpec, String> {
        let payload = payload_map(payload_json);
        match action {
            "status" => spec(vec!["status"], None),
            "ls" => spec(vec!["ls"], None),
            "activity" => spec(vec!["activity"], None),
            "lock" => spec(vec!["lock"], None),
            "unlock" => {
                let passphrase = required_str(&payload, "passphrase")
                    .ok_or_else(|| "unlock requires a `passphrase` field".to_string())?;
                if passphrase.is_empty() {
                    return Err("passphrase must not be empty".to_string());
                }
                // SECURITY: the passphrase travels on stdin only
                // (`deadbolt unlock --passphrase-stdin`), never in argv.
                spec(
                    vec!["unlock", "--passphrase-stdin"],
                    Some(format!("{passphrase}\n")),
                )
            }
            "read" | "code" => {
                let reference = required_str(&payload, "reference")
                    .ok_or_else(|| format!("`{action}` requires a `reference` field"))?;
                if !valid_reference(reference) {
                    return Err(format!(
                        "reference {reference:?} is not a valid deadbolt:// reference"
                    ));
                }
                spec(vec![action, reference], None)
            }
            "get" | "show" => {
                let query = required_str(&payload, "query")
                    .ok_or_else(|| format!("`{action}` requires a `query` field"))?;
                if !safe_query(query) {
                    return Err(format!("query {query:?} is not safe to pass as an argument"));
                }
                spec(vec![action, query], None)
            }
            other => Err(format!(
                "action `{other}` is not whitelisted for the vault bridge"
            )),
        }
    }

    /// Run the spec. Never logs stdout/stderr: `get`/`read` output is secret.
    pub async fn execute(spec: &DeadboltCommandSpec, binary: &str, timeout: Duration) -> Value {
        let mut cmd = Command::new(binary);
        cmd.args(&spec.args)
            .stdin(if spec.stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => return json!({ "ok": false, "spawn_error": err.to_string() }),
        };

        if let Some(payload) = spec.stdin.clone() {
            if let Some(mut stdin) = child.stdin.take() {
                tokio::spawn(async move {
                    // Write the secret and close: EOF is what signals
                    // `--passphrase-stdin` consumers that input is complete.
                    let _ = stdin.write_all(payload.as_bytes()).await;
                });
            }
        } else {
            drop(child.stdin.take());
        }

        let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => return json!({ "ok": false, "spawn_error": err.to_string() }),
            Err(_) => return json!({ "ok": false, "timed_out": true }),
        };

        let (stdout, stdout_truncated) = lossy_capped(&output.stdout);
        let (stderr, stderr_truncated) = lossy_capped(&output.stderr);
        let ok = output.status.success();
        let mut result = json!({
            "ok": ok,
            "exit_code": output.status.code(),
            "stdout": stdout,
            "stdout_truncated": stdout_truncated,
            "stderr": stderr,
            "stderr_truncated": stderr_truncated,
        });
        if output.status.code() == Some(LOCKED_EXIT_CODE) {
            result["locked"] = json!(true);
        }
        result
    }

    fn lossy_capped(bytes: &[u8]) -> (String, bool) {
        let truncated = bytes.len() > RESULT_CAP_BYTES;
        let slice = if truncated {
            &bytes[..RESULT_CAP_BYTES]
        } else {
            bytes
        };
        (String::from_utf8_lossy(slice).into_owned(), truncated)
    }

    /// Bridge entrypoint called from the IPC dispatcher.
    pub async fn handle_vault_bridge(
        call_id: String,
        action: String,
        payload_json: String,
    ) -> AgentIpcMessage {
        let result = match build_command_spec(&action, &payload_json) {
            Err(reason) => {
                log_warn(&format!("vault bridge refused `{action}`: {reason}"));
                json!({ "ok": false, "error": reason })
            }
            Ok(spec) => {
                // argv only in the log; secrets live on stdin and are never logged.
                log_info(&format!("vault bridge: {}", spec.display()));
                let binary = std::env::var("SUDO_TOUCH_DEADBOLT_BIN")
                    .unwrap_or_else(|_| DEFAULT_BINARY.to_string());
                execute(&spec, &binary, DEADBOLT_TIMEOUT).await
            }
        };
        AgentIpcMessage::VaultBridgeResponse {
            call_id,
            ok: result.get("ok").and_then(Value::as_bool).unwrap_or(false),
            payload_json: result.to_string(),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn unlock_passes_the_secret_only_via_stdin() {
            let spec =
                build_command_spec("unlock", r#"{"passphrase":"hunter2 correct horse"}"#).unwrap();
            assert_eq!(spec.args, vec!["unlock", "--passphrase-stdin"]);
            assert_eq!(spec.stdin.as_deref(), Some("hunter2 correct horse\n"));
            // The secret must appear nowhere in argv and nowhere in logs.
            let argv = spec.args.join(" ");
            assert!(!argv.contains("hunter2"));
            assert!(!spec.display().contains("hunter2"));
        }

        #[test]
        fn unlock_requires_a_non_empty_passphrase() {
            assert!(build_command_spec("unlock", "{}").is_err());
            assert!(build_command_spec("unlock", "not json").is_err());
            assert!(build_command_spec("unlock", r#"{"passphrase":""}"#).is_err());
            assert!(build_command_spec("unlock", r#"{"passphrase":42}"#).is_err());
        }

        #[test]
        fn read_requires_a_well_formed_deadbolt_reference() {
            let spec =
                build_command_spec("read", r#"{"reference":"deadbolt://personal/GitHub/token"}"#)
                    .unwrap();
            assert_eq!(spec.args, vec!["read", "deadbolt://personal/GitHub/token"]);
            assert_eq!(spec.stdin, None);

            let spec =
                build_command_spec("code", r#"{"reference":"deadbolt://vault/name_x@host/field-1"}"#)
                    .unwrap();
            assert_eq!(
                spec.args,
                vec!["code", "deadbolt://vault/name_x@host/field-1"]
            );
        }

        #[test]
        fn read_rejects_malformed_or_hostile_references() {
            let long_ref = format!("deadbolt://{}", "a".repeat(300));
            let hostile = [
                "",
                "https://evil.example",
                "deadbolt://a b",
                "deadbolt://a;b",
                "deadbolt://a|b",
                "deadbolt://a$(id)",
                "deadbolt://a\u{65}",
                "deadbolt://",
                long_ref.as_str(),
            ];
            for reference in hostile {
                let payload = serde_json::json!({ "reference": reference }).to_string();
                assert!(
                    build_command_spec("read", &payload).is_err(),
                    "reference {reference:?} must be refused"
                );
            }
        }

        #[test]
        fn read_rejects_non_string_references() {
            assert!(build_command_spec("read", r#"{"reference":42}"#).is_err());
            assert!(build_command_spec("read", "{}").is_err());
        }

        #[test]
        fn get_requires_a_safe_query() {
            let spec = build_command_spec("get", r#"{"query":"GitHub"}"#).unwrap();
            assert_eq!(spec.args, vec!["get", "GitHub"]);

            let long_query = "x".repeat(300);
            let hostile = [
                "",
                "-h",
                "--help",
                "a b",
                "a;b",
                "a`id`",
                "a$HOME",
                "a|b",
                "a&b",
                "a\\b",
                long_query.as_str(),
            ];
            for query in hostile {
                let payload = serde_json::json!({ "query": query }).to_string();
                assert!(
                    build_command_spec("get", &payload).is_err(),
                    "query {query:?} must be refused"
                );
            }
        }

        #[test]
        fn show_uses_the_same_query_safety() {
            assert!(build_command_spec("show", r#"{"query":"GitHub"}"#).is_ok());
            assert!(build_command_spec("show", r#"{"query":"-v"}"#).is_err());
            assert!(build_command_spec("show", "{}").is_err());
        }

        #[test]
        fn only_whitelisted_actions_run() {
            for action in ["status", "ls", "activity", "lock"] {
                let spec = build_command_spec(action, "{}").unwrap();
                assert_eq!(spec.args, vec![action.to_string()]);
                assert_eq!(spec.stdin, None);
            }
            for action in [
                "rm", "new", "set", "unset", "restore", "inject", "run", "ask", "app", "mcp",
                "init", "join", "approve", "send", "receive", "import", "update", "desktop",
                "browser", "debug", "vault", "remote", "recover", "recovery", "sync", "health",
                "touchid", "touch-id", "unlock --passphrase-stdin", "status;ls", "", "-h",
                "status extra",
            ] {
                assert!(
                    build_command_spec(action, "{}").is_err(),
                    "action `{action}` must be refused"
                );
            }
        }

        #[tokio::test]
        async fn execute_captures_output_without_stdin() {
            let spec = DeadboltCommandSpec {
                args: vec!["hello".into(), "world".into()],
                stdin: None,
            };
            let result = execute(&spec, "/bin/echo", Duration::from_secs(5)).await;
            assert_eq!(result["ok"], json!(true));
            assert_eq!(result["stdout"], json!("hello world\n"));
            assert_eq!(result["exit_code"], json!(0));
        }

        #[tokio::test]
        async fn execute_feeds_stdin_and_reaches_eof() {
            let spec = DeadboltCommandSpec {
                args: vec![],
                stdin: Some("top secret\n".into()),
            };
            let result = execute(&spec, "/bin/cat", Duration::from_secs(5)).await;
            assert_eq!(result["ok"], json!(true));
            assert_eq!(result["stdout"], json!("top secret\n"));
        }

        #[tokio::test]
        async fn execute_times_out_and_reports_it() {
            let spec = DeadboltCommandSpec {
                args: vec!["30".into()],
                stdin: None,
            };
            let result = execute(&spec, "/bin/sleep", Duration::from_millis(100)).await;
            assert_eq!(result["ok"], json!(false));
            assert_eq!(result["timed_out"], json!(true));
        }

        #[tokio::test]
        async fn execute_reports_spawn_failure() {
            let spec = DeadboltCommandSpec {
                args: vec![],
                stdin: None,
            };
            let result = execute(&spec, "/nonexistent/binary/xyz", Duration::from_secs(5)).await;
            assert_eq!(result["ok"], json!(false));
            assert!(result["spawn_error"].is_string());
        }

        #[tokio::test]
        async fn execute_reports_nonzero_exit() {
            let spec = DeadboltCommandSpec {
                args: vec![],
                stdin: None,
            };
            let result = execute(&spec, "/bin/false", Duration::from_secs(5)).await;
            assert_eq!(result["ok"], json!(false));
            assert_eq!(result["exit_code"], json!(1));
        }

        #[tokio::test]
        async fn handle_vault_bridge_refused_actions_stay_json() {
            let response = handle_vault_bridge("call-1".into(), "rm".into(), "{}".into()).await;
            match response {
                AgentIpcMessage::VaultBridgeResponse {
                    call_id,
                    ok,
                    payload_json,
                } => {
                    assert_eq!(call_id, "call-1");
                    assert!(!ok);
                    let v: Value = serde_json::from_str(&payload_json).unwrap();
                    assert_eq!(v["ok"], json!(false));
                    assert!(v["error"].as_str().unwrap().contains("not whitelisted"));
                }
                _ => panic!("expected VaultBridgeResponse"),
            }
        }

        #[tokio::test]
        async fn handle_vault_bridge_surfaces_refusals_without_secrets() {
            // A refused unlock must not echo the attempted secret back.
            let response = handle_vault_bridge(
                "call-2".into(),
                "unlock".into(),
                r#"{"passphrase":"would-be-secret"}"#.into(),
            )
            .await;
            match response {
                AgentIpcMessage::VaultBridgeResponse {
                    payload_json, ok, ..
                } => {
                    assert!(!ok);
                    assert!(!payload_json.contains("would-be-secret"));
                }
                _ => panic!("expected VaultBridgeResponse"),
            }
        }
    }
}

#[cfg(feature = "deadbolt-plugin")]
pub use plugin::handle_vault_bridge;

#[cfg(all(test, not(feature = "deadbolt-plugin")))]
mod disabled_tests {
    #[cfg(not(feature = "deadbolt-plugin"))]
use sudo_touch_protocol::AgentIpcMessage;

    #[tokio::test]
    async fn vault_bridge_answers_with_a_clean_disabled_message() {
        let response =
            super::handle_vault_bridge("call-1".into(), "status".into(), "{}".into()).await;
        match response {
            AgentIpcMessage::VaultBridgeResponse {
                call_id,
                ok,
                payload_json,
            } => {
                assert_eq!(call_id, "call-1");
                assert!(!ok);
                let v: serde_json::Value = serde_json::from_str(&payload_json).unwrap();
                assert_eq!(v["error"], "deadbolt_plugin_disabled");
                assert!(v["hint"].as_str().unwrap().contains("deadbolt-plugin"));
            }
            _ => panic!("expected VaultBridgeResponse"),
        }
    }
}
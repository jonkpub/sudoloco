//! MCP for structured, value-free metadata; fixed CLI calls for individual fields
//! and approved login changes. No remote tool names, paths or free-form argv.
use super::plugin::{DeadboltCommandSpec, execute};
use serde_json::{Value, json};
use std::time::Duration;
use sudoloco_protocol::vault::{Browse, Catalog, Entry, Field, LoginChange, Vault, full_id};

type Result<T> = std::result::Result<T, &'static str>;

async fn command(bin: &str, spec: DeadboltCommandSpec) -> Result<String> {
    let value = execute(&spec, bin, Duration::from_secs(8)).await;
    if value["spawn_error"].is_string() {
        return Err("missing");
    }
    if value["locked"] == true {
        return Err("locked");
    }
    if value["ok"] != true {
        return Err("unavailable");
    }
    if value["stdout_truncated"] == true {
        return Err("too_large");
    }
    Ok(value["stdout"].as_str().ok_or("unavailable")?.to_owned())
}

async fn metadata(bin: &str, name: &str, arguments: Value) -> Result<Value> {
    let req = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}});
    let raw = command(
        bin,
        DeadboltCommandSpec {
            args: vec!["mcp".into()],
            stdin: Some(format!("{req}\n")),
        },
    )
    .await?;
    let mut reply: Value = serde_json::from_str(&raw).map_err(|_| "incompatible")?;
    if reply["id"] != 1 || !reply["result"]["structuredContent"].is_object() {
        return Err("incompatible");
    }
    if reply["result"]["isError"] == true {
        return Err("unavailable");
    }
    Ok(reply["result"]["structuredContent"].take())
}

async fn catalog(bin: &str, request: Browse) -> Result<Value> {
    if request.query.len() > 256 {
        return Err("invalid_request");
    }
    let status = metadata(bin, "deadbolt_status", json!({})).await?;
    match status["state"].as_str() {
        Some("unlocked") => (),
        Some("locked") => return Err("locked"),
        Some("stopped") => return Err("stopped"),
        Some("not set up") => return Err("not set up"),
        _ => return Err("incompatible"),
    }
    let list = metadata(bin, "deadbolt_list_vaults", json!({})).await?;
    let vaults: Vec<Vault> = list["vaults"]
        .as_array()
        .ok_or("incompatible")?
        .iter()
        .filter(|row| row["member"] == true && row["unavailable"].is_null())
        .filter_map(|row| serde_json::from_value::<Vault>(row.clone()).ok())
        .filter(|v| full_id(&v.id, 64))
        .collect();
    let vault = vaults
        .iter()
        .find(|v| {
            if request.vault.is_empty() {
                v.default
            } else {
                v.id == request.vault
            }
        })
        .ok_or("unavailable")?
        .id
        .clone();
    let mut data = metadata(
        bin,
        "deadbolt_list_items",
        json!({"vault":vault,"query":request.query,"limit":100}),
    )
    .await?;
    let items: Vec<Entry> =
        serde_json::from_value(data["items"].take()).map_err(|_| "incompatible")?;
    if !items.iter().all(|e| full_id(&e.id, 32)) {
        return Err("incompatible");
    }
    let health = match metadata(bin, "deadbolt_health_summary", json!({"vault":vault})).await {
        Ok(mut h) => serde_json::from_value(h["counts"].take()).ok(),
        Err(_) => None,
    };
    let result = Catalog {
        vaults,
        vault,
        items,
        health,
        truncated: data["truncated"] == true,
        writable: false,
        history: vec![],
    };
    if serde_json::to_vec(&result)
        .map_err(|_| "incompatible")?
        .len()
        > 256 * 1024
    {
        return Err("too_large");
    }
    serde_json::to_value(result).map_err(|_| "incompatible")
}

fn login_spec(change: &LoginChange) -> Result<DeadboltCommandSpec> {
    if !change.valid() {
        return Err("invalid_login");
    }
    // The daemon fills in generated passwords after it verifies the write.
    let password = change.password.as_deref().ok_or("invalid_login")?;
    let mut args = vec!["--vault".into(), change.vault.clone()];
    let stdin = if let Some(id) = &change.item {
        args.extend(["set".into(), id.clone(), "password=-".into()]);
        format!("{password}\n")
    } else {
        // `new` can read just one field via stdin. Use Deadbolt's one-item
        // JSON import so the entire login stays off argv. Build this document
        // here; never forward an export or a file path supplied by the phone.
        args.extend(["import".into(), "-".into()]);
        let mut login = json!({"password":password});
        if !change.username.is_empty() {
            login["username"] = json!(change.username);
        }
        if !change.site.is_empty() {
            login["uris"] = json!([{"uri":change.site}]);
        }
        let mut item = json!({
            "type":1, "name":change.title, "favorite":change.favorite, "login":login,
        });
        let mut folders = Vec::new();
        if !change.tag.is_empty() {
            item["folderId"] = json!("tag");
            folders.push(json!({"id":"tag","name":change.tag}));
        }
        let document = json!({"folders":folders,"items":[item]});
        format!("{document}\n")
    };
    Ok(DeadboltCommandSpec {
        args,
        stdin: Some(stdin),
    })
}

async fn save(bin: &str, change: LoginChange) -> Result<Value> {
    let spec = login_spec(&change)?;
    if let Some(id) = &change.item {
        let found = metadata(
            bin,
            "deadbolt_list_items",
            json!({"vault":change.vault,"kind":"login","query":id,"limit":2}),
        )
        .await?;
        if found["count"] != 1
            || found["items"][0]["id"] != *id
            || found["items"][0]["kind"] != "login"
        {
            return Err("invalid_login");
        }
    } else {
        // Reject duplicates, lossy conversions and incompatible CLIs before
        // writing. Never echo arbitrary CLI output or silently retry a write.
        let mut preview = spec.clone();
        preview.args.push("--dry-run".into());
        let report = command(bin, preview).await?;
        if report.trim() != "dry run: would import 1 from Bitwarden (logins 1, cards 0)" {
            return Err("invalid_login");
        }
    }
    let output = command(bin, spec).await?;
    if let Some(id) = &change.item {
        let short = output.trim();
        if !(4..=32).contains(&short.len()) || !id.starts_with(short) {
            return Err("incompatible");
        }
    } else if output.trim() != "imported 1 from Bitwarden (logins 1, cards 0)" {
        return Err("incompatible");
    }
    Ok(json!({"ok":true}))
}

async fn field(bin: &str, field: Field) -> Result<Value> {
    if !full_id(&field.vault, 64) || !full_id(&field.item, 32) {
        return Err("invalid_request");
    }
    let mut args = vec!["--vault".into(), field.vault];
    match field.field.as_str() {
        "password" | "username" => {
            args.extend(["get".into(), field.item, "--field".into(), field.field])
        }
        "code" => args.extend(["code".into(), field.item]),
        _ => return Err("invalid_request"),
    }
    let value = command(bin, DeadboltCommandSpec { args, stdin: None }).await?;
    Ok(json!({"ok":true,"stdout":value}))
}

pub(super) async fn run(bin: &str, action: &str, raw: &str) -> Result<Value> {
    match action {
        "catalog" => {
            catalog(
                bin,
                serde_json::from_str(raw).map_err(|_| "invalid_request")?,
            )
            .await
        }
        "field" => {
            field(
                bin,
                serde_json::from_str(raw).map_err(|_| "invalid_request")?,
            )
            .await
        }
        "apply_login" => save(bin, serde_json::from_str(raw).map_err(|_| "invalid_login")?).await,
        _ => Err("invalid_request"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft() -> LoginChange {
        LoginChange {
            vault: "b".repeat(64),
            item: None,
            title: "Example".into(),
            username: "fixture".into(),
            site: "https://example.org".into(),
            password: None,
            length: 28,
            symbols: true,
            favorite: true,
            tag: "testing".into(),
        }
    }
    #[test]
    fn login_fields_never_reach_arguments() {
        let mut d = draft();
        assert!(login_spec(&d).is_err());
        d.password = Some("fixture \"value\", space ".into());
        let spec = login_spec(&d).unwrap();
        assert_eq!(spec.args, ["--vault", &d.vault, "import", "-"]);
        let doc: Value = serde_json::from_str(spec.stdin.as_deref().unwrap()).unwrap();
        let item = &doc["items"][0];
        assert_eq!(doc["items"].as_array().unwrap().len(), 1);
        assert_eq!(item["type"], 1);
        assert_eq!(item["name"], d.title);
        assert_eq!(item["login"]["password"], d.password.as_deref().unwrap());
        assert_eq!(item["login"]["username"], d.username);
        assert_eq!(item["login"]["uris"][0]["uri"], d.site);
        assert_eq!(item["folderId"], doc["folders"][0]["id"]);
        assert_eq!(doc["folders"][0]["name"], d.tag);
        assert_eq!(item["favorite"], d.favorite);
        for value in ["-", " ", "a\nb"] {
            d.username = value.into();
            assert!(login_spec(&d).is_err());
        }
        d.username.clear();
        d.site.clear();
        d.tag.clear();
        d.title.clear();
        d.favorite = false;
        d.item = Some("partial".into());
        assert!(login_spec(&d).is_err());
        d.item = Some("a".repeat(32));
        let spec = login_spec(&d).unwrap();
        assert_eq!(
            spec.args,
            [
                "--vault",
                &d.vault,
                "set",
                d.item.as_deref().unwrap(),
                "password=-"
            ]
        );
        assert_eq!(spec.stdin.as_deref(), Some("fixture \"value\", space \n"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fixture_catalog_and_field_are_separate() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("loco-fixture-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let bin = dir.join("deadbolt");
        let script=r#"#!/bin/sh
if [ "$1" = mcp ]; then
    read -r frame
    case "$frame" in
      *deadbolt_status*) body='{"state":"unlocked"}';;
      *deadbolt_list_vaults*) body='{"vaults":[{"id":"VAULT_ID","name":"Personal","member":true,"default":true}]}';;
      *deadbolt_list_items*) body='{"items":[{"id":"ITEM_ID","title":"Test","kind":"login","favorite":true,"tags":[],"password":"discard-me"}],"truncated":true}';;
      *deadbolt_health_summary*) body='{"counts":{"weak":1,"risk_items":1,"reused":0},"items":["discard-me"]}';;
      *) exit 1;;
    esac
    printf '{"id":1,"result":{"structuredContent":%s}}\n' "$body"
elif [ "$1 $2 $3 $4 $5 $6" = "--vault VAULT_ID get ITEM_ID --field username" ]; then
    echo fixture-user
elif [ "$1 $2 $3 $4" = "--vault VAULT_ID code ITEM_ID" ]; then
    echo 123456
else
    exit 1
fi
"#.replace("VAULT_ID",&"a".repeat(64)).replace("ITEM_ID",&"b".repeat(32));
        std::fs::write(&bin, script).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let bin = bin.to_str().unwrap();
        let result = run(bin, "catalog", "{}").await.unwrap();
        assert!(result["items"][0]["favorite"] == true && result["truncated"] == true);
        assert!(!result.to_string().contains("discard-me"));
        assert_eq!(result["health"]["weak"], 1);
        for (name, expected) in [("username", "fixture-user"), ("code", "123456")] {
            let request = json!({"vault":"a".repeat(64),"item":"b".repeat(32),"field":name});
            let value = run(bin, "field", &request.to_string()).await.unwrap();
            assert!(value["stdout"].as_str().unwrap().trim() == expected);
        }
        std::fs::remove_file(bin).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    // Explicit opt-in only. Soft-delete exactly the test login by full ID even
    // if verification fails. Never print credentials, IDs or command output.
    #[tokio::test]
    #[ignore = "creates and soft-deletes a disposable login in an unlocked Deadbolt vault"]
    async fn live_login_round_trip() {
        assert!(
            std::env::var_os("DEADBOLT_HOME").is_some_and(|home| !home.is_empty()),
            "set DEADBOLT_HOME to a disposable store"
        );
        let bin = std::env::var("SUDOLOCO_DEADBOLT_BIN").expect("set the Deadbolt CLI path");
        let label = format!(
            "SudoLocoFixture{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let mut change = draft();
        let query = Browse {
            vault: String::new(),
            query: label.clone(),
        };
        let before = catalog(&bin, query).await.expect("initial catalog");
        assert!(before["items"].as_array().unwrap().is_empty());
        change.vault = before["vault"].as_str().unwrap().to_owned();
        change.title = label.clone();
        let vault = change.vault.clone();
        let expected = format!(" {}\"\\, ", label);
        change.password = Some(expected.clone());
        let duplicate = change.clone();
        save(&bin, change).await.expect("create");
        let result = catalog(
            &bin,
            Browse {
                vault: vault.clone(),
                query: label.clone(),
            },
        )
        .await
        .expect("refresh");
        let rows = result["items"].as_array().unwrap();
        assert!(rows.len() == 1 && rows[0]["title"] == label && rows[0]["favorite"] == true);
        let id = rows[0]["id"].as_str().unwrap().to_owned();
        assert!(full_id(&id, 32) && rows[0]["tags"] == json!(["testing"]));
        let read = || {
            field(
                &bin,
                Field {
                    vault: vault.clone(),
                    item: id.clone(),
                    field: "password".into(),
                },
            )
        };
        let check = async {
            let value = read().await?;
            let password = value["stdout"]
                .as_str()
                .ok_or("empty")?
                .trim_end_matches('\n');
            if password != expected || save(&bin, duplicate).await.is_ok() {
                return Err("creation");
            }
            let user = field(
                &bin,
                Field {
                    vault: vault.clone(),
                    item: id.clone(),
                    field: "username".into(),
                },
            )
            .await?;
            if user["stdout"]
                .as_str()
                .is_none_or(|s| s.trim_end_matches('\n') != "fixture")
            {
                return Err("username");
            }
            let replacement = format!("X{password}Y");
            save(
                &bin,
                LoginChange {
                    vault: vault.clone(),
                    item: Some(id.clone()),
                    password: Some(replacement.clone()),
                    title: String::new(),
                    username: String::new(),
                    site: String::new(),
                    length: 24,
                    symbols: true,
                    favorite: false,
                    tag: String::new(),
                },
            )
            .await?;
            if read().await?["stdout"]
                .as_str()
                .is_none_or(|p| p.trim_end_matches('\n') != replacement)
            {
                return Err("readback");
            }
            Ok(())
        }
        .await;
        command(
            &bin,
            DeadboltCommandSpec {
                args: vec!["--vault".into(), vault.clone(), "rm".into(), id],
                stdin: None,
            },
        )
        .await
        .expect("remove fixture");
        assert!(
            catalog(
                &bin,
                Browse {
                    vault,
                    query: label
                }
            )
            .await
            .unwrap()["items"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        check.expect("live login round trip");
    }
}

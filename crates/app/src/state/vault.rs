//! Ephemeral only. Never include drafts or results in a persisted app snapshot.
use super::*;
use sudoloco_protocol::vault::{Browse, Catalog, Field, LoginChange};

pub struct Editor {
    pub item: Option<String>,
    pub title: TextEdit,
    pub username: TextEdit,
    pub site: TextEdit,
    pub password: TextEdit,
    pub tag: TextEdit,
    pub generate: bool,
    pub length: u16,
    pub symbols: bool,
    pub favorite: bool,
}

impl Editor {
    pub fn new(item: Option<String>) -> Self {
        Self {
            generate: item.is_none(),
            item,
            title: TextEdit::new(""),
            username: TextEdit::new(""),
            site: TextEdit::new(""),
            password: TextEdit::new("").secure(),
            tag: TextEdit::new(""),
            length: 24,
            symbols: true,
            favorite: false,
        }
    }
    pub fn change(&self, vault: &str) -> LoginChange {
        LoginChange {
            vault: vault.to_owned(),
            item: self.item.clone(),
            title: self.title.text.trim().into(),
            username: self.username.text.clone(),
            site: self.site.text.trim().into(),
            password: (!self.generate).then(|| self.password.text.clone()),
            length: self.length,
            symbols: self.symbols,
            favorite: self.favorite,
            tag: self.tag.text.trim().into(),
        }
    }
}

#[derive(Default)]
pub struct Browser {
    pub catalog: Catalog,
    pub editor: Option<Editor>,
    pub selected: Option<String>,
    pub favorites: bool,
    pub category: Option<String>,
    pub busy: bool,
    pub notice: Option<&'static str>,
    pub field_secs: u64,
    pub reveal_secs: u64,
}

impl App {
    pub fn purge_vault(&mut self) {
        self.vault.clear();
        self.browser = Browser::default();
        self.vault_query = TextEdit::new("");
        self.vault_epoch = self.vault_epoch.wrapping_add(1);
    }

    pub fn seal_vault(&mut self) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        crate::net_wasm::invalidate_vault();
        self.purge_vault();
        self.vault_unlocked = false;
        self.vault_ttl_secs = 0;
    }

    pub fn accept_vault_unlock(&mut self, epoch: u64, expires_in_secs: u64) {
        if epoch != self.vault_epoch || !self.link.is_direct() || expires_in_secs == 0 {
            return;
        }
        self.purge_vault();
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        crate::bridge::set_vault_open(true);
        self.vault_unlocked = true;
        self.vault_ttl_secs = expires_in_secs;
        self.announce_unlock();
        self.browse(String::new(), String::new());
    }

    fn send_vault(&mut self, action: &str, body: impl serde::Serialize) {
        if !self.vault_unlocked || !self.link.is_direct() || self.browser.busy {
            return;
        }
        self.browser.notice = None;
        self.vault.clear();
        self.vault_epoch = self.vault_epoch.wrapping_add(1);
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = self.net.clone() {
            if let Ok(payload) = serde_json::to_string(&body) {
                self.browser.busy =
                    crate::net_wasm::vault_rpc(net, action, payload, self.vault_epoch);
                if self.browser.busy {
                    return;
                }
            }
        }
        let _ = (action, body);
        self.browser.notice = Some("Connect a paired host to use Deadbolt.");
    }

    pub fn browse(&mut self, vault: String, query: String) {
        if self.browser.busy {
            return;
        }
        if vault != self.browser.catalog.vault {
            self.browser.catalog = Catalog::default();
        }
        self.browser.selected = None;
        self.browser.category = None;
        self.browser.favorites = false;
        self.browser.editor = None;
        self.send_vault("catalog", Browse { vault, query });
    }
    pub fn request_field(&mut self, item: String, field: &str) {
        self.send_vault(
            "field",
            Field {
                vault: self.browser.catalog.vault.clone(),
                item,
                field: field.into(),
            },
        );
    }
    pub fn read_reference(&mut self) {
        let reference = self.vault_query.text.trim();
        if !sudoloco_protocol::secret::valid_deadbolt_reference(reference) {
            self.browser.notice = Some("Enter a deadbolt://item/field reference.");
            return;
        }
        self.send_vault("read", serde_json::json!({"reference":reference}));
    }
    pub fn save_login(&mut self) {
        let Some(editor) = &self.browser.editor else {
            return;
        };
        if !self.browser.catalog.writable || self.view_only || self.browser.busy {
            return;
        }
        let change = editor.change(&self.browser.catalog.vault);
        if !change.valid() {
            self.browser.notice =
                Some("Check the name, HTTPS site and password. Use one line per field.");
            return;
        }
        self.send_vault("prepare_login", change);
    }

    pub fn vault_reply(
        &mut self,
        epoch: u64,
        action: &str,
        label: String,
        result: Result<String, String>,
    ) {
        if epoch != self.vault_epoch
            || !self.vault_unlocked
            || !self.link.is_direct()
            || self.vault_ttl_secs == 0
        {
            return;
        }
        self.browser.busy = false;
        let raw = match result {
            Ok(raw) => raw,
            Err(error) => {
                // Older daemons reported closed sessions as prose. A locked
                // desktop store ("locked") is distinct from a lost phone grant.
                if matches!(
                    error.as_str(),
                    "session_locked"
                        | "read_only"
                        | "vault session locked: verify Face ID first"
                        | "peer is not paired or lacks can_vault"
                ) {
                    self.seal_vault();
                    self.show_toast(if action == "prepare_login" {
                        "Vault locked. Check the host before retrying."
                    } else {
                        "Vault access changed. Unlock again."
                    });
                    return;
                }
                self.browser.notice = Some(match error.as_str() {
                    "deadbolt_plugin_disabled" => "This agent needs the Deadbolt plugin.",
                    "stopped" | "not set up" => "Open Deadbolt and set up a vault on the host.",
                    "locked" => "Unlock Deadbolt on the host, then refresh.",
                    "missing" => "Deadbolt CLI not found on the host.",
                    "incompatible" => "Update Deadbolt on the host.",
                    "too_large" => "Too many results. Try a narrower search.",
                    "cancelled" => "Save cancelled. No change sent.",
                    "approval_failed" => "Approval expired or refused. Unlock and retry.",
                    "uncertain" => "Save unconfirmed. Refresh and check before retrying.",
                    "invalid_login" => "Check the login details and refresh.",
                    _ => "Vault unavailable. Check the host, field and plugin.",
                });
                if error == "uncertain" {
                    self.browser.editor = None;
                }
                if matches!(error.as_str(), "locked" | "stopped") {
                    self.browser.catalog = Catalog::default();
                    self.browser.editor = None;
                }
                return;
            }
        };
        match action {
            "catalog" => match serde_json::from_str::<Catalog>(&raw) {
                Ok(list) => self.browser.catalog = list,
                Err(_) => self.browser.notice = Some("Invalid host response."),
            },
            "field" | "read" => self.receive_field(label, &raw),
            "prepare_login" => {
                self.browser.editor = None;
                self.vault_query = TextEdit::new("");
                self.show_toast("Login saved in Deadbolt");
                self.browse(self.browser.catalog.vault.clone(), String::new());
            }
            _ => (),
        }
    }
    pub fn tick_vault_fields(&mut self, ticks: u64) {
        self.browser.field_secs = self.browser.field_secs.saturating_sub(ticks);
        self.browser.reveal_secs = self.browser.reveal_secs.saturating_sub(ticks);
        if self.browser.reveal_secs == 0 {
            for item in &mut self.vault {
                item.revealed = false
            }
        }
        if self.browser.field_secs == 0 {
            self.vault.retain(|v| v.id != "field");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_seal_drops_display_and_rejects_late_unlock_and_field_replies() {
        for error in [
            None,
            Some("session_locked"),
            Some("read_only"),
            Some("vault session locked: verify Face ID first"),
            Some("peer is not paired or lacks can_vault"),
        ] {
            let mut s = sample();
            s.unlock_vault();
            s.receive_field("password".into(), r#"{"ok":true,"stdout":"fixture"}"#);
            s.vault[0].revealed = true;
            s.browser.catalog.writable = true;
            s.browser.editor = Some(Editor::new(None));
            s.browser.busy = true;
            s.vault_query = TextEdit::new("query");
            let epoch = s.vault_epoch;
            match error {
                Some(code) => s.vault_reply(epoch, "field", String::new(), Err(code.into())),
                None => s.seal_vault(),
            }
            s.accept_vault_unlock(epoch, 60);
            s.vault_reply(
                epoch,
                "field",
                "password".into(),
                Ok(r#"{"ok":true,"stdout":"late"}"#.into()),
            );
            assert!(!s.vault_unlocked);
            assert_eq!(s.vault_ttl_secs, 0);
            assert!(s.vault.is_empty() && s.vault_query.text.is_empty());
            assert!(!s.browser.catalog.writable && !s.browser.busy && s.browser.editor.is_none());
            s.accept_vault_unlock(s.vault_epoch, 60);
            assert!(s.vault_unlocked && s.vault.is_empty());
        }
    }

    #[test]
    fn locks_drop_drafts_and_late_results() {
        let mut s = sample();
        s.vault_unlocked = true;
        s.vault_ttl_secs = 60;
        s.browser.editor = Some(Editor::new(None));
        let old = s.vault_epoch;
        s.lock_vault();
        assert!(s.browser.editor.is_none());
        s.unlock_vault();
        s.vault_reply(
            old,
            "field",
            "password".into(),
            Ok(r#"{"ok":true,"stdout":"stale"}"#.into()),
        );
        assert!(s.vault.is_empty());
        s.receive_field("field".into(), r#"{"ok":true,"stdout":"fresh"}"#);
        s.vault[0].revealed = true;
        s.browser.reveal_secs = 10;
        s.tick_vault_fields(10);
        assert!(!s.vault[0].revealed);
        s.tick_vault_fields(20);
        assert!(s.vault.is_empty());
    }
}

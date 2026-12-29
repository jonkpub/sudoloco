//! Narrow, versioned desktop vault operations. Never derive Debug for a write.
use serde::{Deserialize, Serialize};

pub fn full_id(id: &str, len: usize) -> bool {
    id.len() == len
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct LoginChange {
    pub vault: String,
    /// None creates a login; an exact item ID replaces only its password.
    pub item: Option<String>,
    pub title: String,
    pub username: String,
    pub site: String,
    /// None asks the host to generate the password.
    pub password: Option<String>,
    pub length: u16,
    pub symbols: bool,
    pub favorite: bool,
    pub tag: String,
}

impl LoginChange {
    pub fn valid(&self) -> bool {
        let safe = |s: &str| {
            s.len() <= 256 && s != "-" && !s.chars().any(|c| c.is_control() || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        };
        if !full_id(&self.vault, 64)
            || !(12..=128).contains(&self.length)
            || self.password.as_ref().is_some_and(|p| {
                p.trim().is_empty() || p.len() > 4096 || p.contains(['\0', '\n', '\r'])
            })
        {
            return false;
        }
        if let Some(id) = &self.item {
            return full_id(id, 32)
                && self.title.is_empty()
                && self.username.is_empty()
                && self.site.is_empty()
                && !self.favorite
                && self.tag.is_empty();
        }
        !self.title.trim().is_empty()
            && self.title.chars().count() <= 128
            && self.title.trim() == self.title
            && (self.username.is_empty() || !self.username.trim().is_empty())
            && (self.tag.is_empty()
                || (self.tag.chars().count() <= 128
                    && !self.tag.starts_with('#')
                    && self.tag.split('/').all(|part| {
                        !part.is_empty()
                            && part.trim() == part
                            && !part.contains("  ")
                            && !part.chars().any(|c| c.is_whitespace() && c != ' ')
                    })))
            && [&self.title, &self.username, &self.site, &self.tag]
                .into_iter()
                .all(|s| safe(s))
            && (self.site.is_empty()
                || (self.site.starts_with("https://")
                    && !self.site.contains(['@', '?', '#', ' '])
                    && self.site.len() > 8))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub change: LoginChange,
    pub assertion: Assertion,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assertion {
    pub credential_id: String,
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    pub authenticator_data: String,
    pub signature: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Vault {
    pub id: String,
    pub name: String,
    pub default: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub detail: Option<String>,
    pub favorite: bool,
    pub tags: Vec<String>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Health {
    pub risk_items: usize,
    pub weak: usize,
    pub reused: usize,
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Catalog {
    pub vaults: Vec<Vault>,
    pub vault: String,
    pub items: Vec<Entry>,
    pub truncated: bool,
    pub health: Option<Health>,
    #[serde(default)]
    pub writable: bool,
    #[serde(default)]
    pub history: Vec<WriteEvent>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
pub struct Browse {
    pub vault: String,
    pub query: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub vault: String,
    pub item: String,
    pub field: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct WriteEvent {
    pub timestamp: u64,
    pub create: bool,
    pub confirmed: bool,
}

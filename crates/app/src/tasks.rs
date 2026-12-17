//! Agent activity shares the phone feed, while reviewer authorization stays in
//! the bridge. No machine pairing material, passkeys or grants enter this state.
use crate::state::App;
use rune::TextEdit;
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct Node {
    pub id: String,
    pub status: String,
    #[serde(rename = "lastSeen")]
    pub last_seen: Option<u64>,
}

#[derive(Deserialize)]
pub(crate) struct Summary {
    pub id: String,
    pub objective: String,
    pub status: String,
    #[serde(rename = "pendingTransfers", default)]
    pub pending_transfers: u64,
}

#[derive(Deserialize)]
pub(crate) struct VerifiedAgent {
    pub agent: String,
    pub expires: u64,
    #[serde(rename = "keyId")]
    pub key_id: String,
}
#[derive(Deserialize)]
pub(crate) struct Workflow {
    #[serde(rename = "verifiedAgent")]
    pub verified_agent: Option<VerifiedAgent>,
    pub id: String,
    pub objective: String,
    pub agent: String,
    pub status: String,
    pub revision: u64,
    pub tasks: Vec<Task>,
    pub events: Vec<Event>,
    #[serde(default)]
    pub transfers: Vec<Transfer>,
}
impl Workflow {
    /// The coordinator authenticates submitted plans. A display label alone
    /// grants no authority. Never downgrade bad proof to an unsigned plan.
    pub fn proof_status(&self) -> &'static str {
        let Some(proof) = &self.verified_agent else {
            return "Unverified label";
        };
        if proof.agent != self.agent
            || proof.key_id.len() != 64
            || !proof.key_id.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return "Invalid agent identity";
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        let now = (crate::bridge::now_fractional() * 1000.) as u64;
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        let now = crate::state::SAMPLE_NOW * 1000;
        if proof.expires <= now {
            "Agent signature expired"
        } else {
            "Verified by coordinator"
        }
    }
    pub fn can_approve(&self) -> bool {
        self.verified_agent.is_none() || self.proof_status() == "Verified by coordinator"
    }
}
#[derive(Deserialize)]
pub(crate) struct Transfer {
    pub id: String,
    #[serde(rename = "taskId")]
    pub task_id: String,
    pub source: String,
    pub destination: String,
    pub sha256: String,
    pub bytes: u64,
    pub status: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: u64,
}
impl Transfer {
    pub fn active(&self) -> bool {
        matches!(
            self.status.as_str(),
            "approval" | "approved" | "offered" | "ready" | "claimed"
        )
    }
    pub fn matches_output(&self, w: &Workflow) -> bool {
        self.sha256.len() == 64
            && self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            && self.source != self.destination
            && w.tasks.iter().any(|t| {
                t.id == self.task_id
                    && t.node == self.source
                    && t.status == "completed"
                    && t.operation == "sha256"
                    && t.input.len() as u64 == self.bytes
                    && t.output.as_deref() == Some(self.sha256.as_str())
            })
    }
}
#[derive(Deserialize)]
pub(crate) struct Task {
    pub id: String,
    pub title: String,
    pub node: String,
    pub status: String,
    pub operation: String,
    pub input: String,
    pub output: Option<String>,
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<u64>,
    #[serde(rename = "executionUnconfirmed", default)]
    pub unconfirmed: bool,
    #[serde(rename = "dependsOn", default)]
    pub depends: Vec<String>,
}
#[derive(Deserialize)]
pub(crate) struct Event {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "taskId")]
    pub task: Option<String>,
    pub actor: String,
    pub at: u64,
    pub comment: Option<String>,
}
#[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
#[derive(Deserialize)]
struct Snapshot {
    workflow: Option<Workflow>,
    workflows: Option<Vec<Summary>>,
    nodes: Option<Vec<Node>>,
}
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum Page {
    #[default]
    Activity,
    Workflows,
    Nodes,
    History,
}

#[derive(Default)]
pub(crate) struct Dashboard {
    pub available: bool,
    pub enrolled: bool,
    pub expanded: bool,
    pub connected: bool,
    pub stale: bool,
    pub message: Option<&'static str>,
    pub page: Page,
    pub workflow: Option<Workflow>,
    pub workflows: Vec<Summary>,
    pub nodes: Vec<Node>,
    pub inspected: Option<String>,
    pub transfer: Option<String>,
    pub paused: bool,
    pub cancel_revision: Option<u64>,
    pub reviewed_revision: Option<u64>,
    pub draft: Option<TextEdit>,
    pub sending: Option<&'static str>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    generation: u64,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    refreshing: bool,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    last_update: f64,
}

impl Dashboard {
    pub fn detail_open(&self) -> bool {
        self.connected
            && (self.page != Page::Activity || self.inspected.is_some() || self.transfer.is_some())
    }

    pub fn inspect(&mut self, id: Option<String>) {
        if self.transfer.take().is_some() || self.inspected != id {
            self.draft = id.as_ref().map(|_| TextEdit::new(""));
            self.cancel_revision = None;
            self.reviewed_revision = id
                .as_ref()
                .and_then(|_| self.workflow.as_ref().map(|w| w.revision));
            self.inspected = id;
            self.message = None;
        }
        self.page = Page::Activity;
    }

    pub fn inspect_transfer(&mut self, id: String) {
        self.inspect(None);
        self.message = None;
        self.transfer = Some(id);
        self.reviewed_revision = self.workflow.as_ref().map(|w| w.revision);
    }
    #[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
    fn interval(&self) -> f64 {
        if self.stale {
            return 8.;
        }
        match &self.workflow {
            Some(w)
                if w.tasks.iter().any(Task::active) || w.transfers.iter().any(Transfer::active) =>
            {
                2.
            }
            _ => 30.,
        }
    }
    #[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
    fn apply(&mut self, data: Snapshot, action: &str) {
        if let Some(nodes) = data.nodes {
            self.nodes = nodes;
        }
        if let Some(workflows) = data.workflows {
            self.workflows = workflows;
        }
        if self.workflow.as_ref().map(|w| &w.id) != data.workflow.as_ref().map(|w| &w.id) {
            self.inspect(None);
        }
        self.available = true;
        self.enrolled = true;
        self.connected = true;
        self.paused = false;
        if self.stale
            && self.message == Some("Connection interrupted. Showing the last known state.")
        {
            self.message = None;
        }
        self.stale = false;
        self.workflow = data.workflow;
        // A live transfer status supersedes the earlier review acknowledgement.
        if self.transfer.is_some()
            && action == "poll"
            && self.message == Some("Transfer approved once.")
        {
            self.message = None;
        }
        match action {
            "transfer-approve" | "transfer-deny" | "transfer-revoke" => {
                self.reviewed_revision = self.workflow.as_ref().map(|w| w.revision);
                self.message = Some(match action {
                    "transfer-approve" => "Transfer approved once.",
                    "transfer-deny" => "Transfer denied.",
                    _ => "Transfer revoked. Received bytes may remain.",
                });
            }
            "comment" => {
                self.reviewed_revision = self.workflow.as_ref().map(|w| w.revision);
                self.draft = Some(TextEdit::new(""));
                self.message = Some("Comment recorded. Check history for the new revision.");
            }
            "approve" => self.message = Some("Approval recorded."),
            "deny" => self.message = Some("Denial recorded."),
            "cancel" => self.message = Some("Cancellation requested."),
            "select" => {
                self.inspect(None);
                self.expanded = true;
                self.message = None;
            }
            "connect" => self.message = None,
            _ => (),
        }
    }
    #[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
    fn command(&self, id: &str, revision: u64, action: &str) -> Option<serde_json::Value> {
        if !self.connected || self.stale || self.paused || self.sending.is_some() {
            return None;
        }
        let w = self.workflow.as_ref()?;
        if w.revision != revision || self.reviewed_revision != Some(revision) {
            return None;
        }
        if matches!(action, "approve" | "transfer-approve") && !w.can_approve() {
            return None;
        }
        if let Some(op) = action.strip_prefix("transfer-") {
            if self.transfer.as_deref() != Some(id) {
                return None;
            }
            let transfer = w.transfers.iter().find(|x| x.id == id)?;
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            if transfer.expires_at <= (crate::bridge::now_fractional() * 1000.) as u64 {
                return None;
            }
            match op {
                "approve" if transfer.status == "approval" && transfer.matches_output(w) => (),
                "deny" if transfer.status == "approval" => (),
                "revoke" if transfer.active() && transfer.status != "approval" => (),
                _ => return None,
            }
            return Some(
                serde_json::json!({"action":action,"transfer":id,"workflow":w.id,"revision":revision}),
            );
        }
        if self.inspected.as_deref() != Some(id) {
            return None;
        }
        let task = w.tasks.iter().find(|t| t.id == id)?;
        let mut cmd =
            serde_json::json!({"action":action,"workflow":w.id,"task":id,"revision":revision});
        match action {
            "approve" | "deny" if task.status == "approval" && task.operation == "sha256" => (),
            "comment" if task.active() => {
                let comment = self.draft.as_ref()?.text.trim();
                if comment.is_empty() || comment.encode_utf16().count() > 1024 {
                    return None;
                }
                cmd["comment"] = comment.into();
            }
            "cancel" if task.active() && self.cancel_revision == Some(revision) => (),
            _ => return None,
        }
        Some(cmd)
    }
}
impl Task {
    pub fn active(&self) -> bool {
        matches!(
            self.status.as_str(),
            "waiting" | "approval" | "queued" | "running"
        )
    }
}
impl App {
    pub(crate) fn close_tasks(&mut self) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            crate::bridge::forget_review();
            self.tasks = Dashboard {
                available: self.tasks.available,
                enrolled: self.tasks.available && crate::bridge::review_paired(),
                generation: self.tasks.generation.wrapping_add(1),
                ..Default::default()
            };
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        {
            self.tasks = Dashboard {
                available: self.tasks.available,
                ..Default::default()
            };
        }
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) fn poll_tasks(&mut self) -> bool {
        let d = &mut self.tasks;
        if !d.connected {
            return false;
        }
        if !crate::bridge::review_visible()
            || self.tab != crate::state::Tab::Feed
            || self.devices_open
            || self.host_switcher_sheet.is_open()
            || self.live_peek_sheet.is_open()
            || self.shell_sheet.is_open()
            || self.pair_sheet.is_open()
        {
            let changed = !d.paused;
            d.paused = true;
            return changed;
        }
        let elapsed = crate::bridge::now_fractional() - d.last_update;
        let expired = !d.stale && !(0.0..d.interval() + 10.).contains(&elapsed);
        if expired {
            d.stale = true;
        }
        if !d.refreshing
            && d.sending.is_none()
            && (d.paused || !(0.0..d.interval()).contains(&elapsed))
        {
            self.review("poll", "", 0);
        }
        expired
    }

    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    pub(crate) fn review(&mut self, _action: &'static str, _id: &str, _revision: u64) {
        self.tasks.message = Some("Open the installed app to review agent requests.");
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) fn review(&mut self, action: &'static str, id: &str, revision: u64) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        if self.tasks.sending.is_some() {
            return;
        }
        let open_machine = action == "machine-connect"
            || (action == "connect"
                && self.device_invite.is_some()
                && matches!(
                    self.pair_target,
                    crate::state::PairTarget::Device { open_machine: true }
                ));
        let action = if action == "machine-connect" {
            "connect"
        } else {
            action
        };
        let invite = if action == "connect" {
            if !self.tasks.available || self.tasks.connected {
                return;
            }
            if let Some(code) = self.device_invite.take() {
                self.clear_pair_form();
                drop(self.pair_sheet.close());
                self.tab = crate::state::Tab::Feed;
                self.devices_open = false;
                self.feed_filter = crate::state::FeedFilter::All;
                Some(code)
            } else if !crate::bridge::review_paired() {
                self.open_mesh_pair(open_machine);
                return;
            } else {
                None
            }
        } else {
            None
        };
        let d = &mut self.tasks;
        let cmd = if let Some(code) = invite {
            serde_json::json!({"workflow":"","action":action,"code":code})
        } else if matches!(action, "poll" | "connect" | "select" | "refresh") {
            let current = if action == "select" {
                id
            } else {
                d.workflow.as_ref().map_or("", |w| &w.id)
            };
            serde_json::json!({"workflow":current,"action":action})
        } else {
            if !crate::bridge::review_visible()
                || !(0.0..10.).contains(&(crate::bridge::now_fractional() - d.last_update))
            {
                d.stale = true;
            }
            let Some(cmd) = d.command(id, revision, action) else {
                d.message = Some("Task changed. Review the latest version before sending.");
                return;
            };
            cmd
        };
        // A tap may supersede an in-flight GET. Ignore the old response even
        // if it arrives after the decision, sign-out or workflow change.
        d.generation = d.generation.wrapping_add(1);
        let epoch = d.generation;
        d.refreshing = action == "poll";
        if !d.refreshing {
            d.sending = Some(action);
            d.message = None;
        }
        wasm_bindgen_futures::spawn_local(async move {
            let result = crate::bridge::review_tasks(&cmd.to_string())
                .await
                .map_err(|e| e.as_string().unwrap_or_default())
                .and_then(|json| {
                    serde_json::from_str::<Snapshot>(&json.as_string().unwrap_or_default())
                        .map_err(|_| "invalid".into())
                });
            handle.update(move |s, tx| {
                if epoch != s.tasks.generation {
                    return;
                }
                let d = &mut s.tasks;
                d.refreshing = false;
                d.paused = false;
                d.sending = None;
                d.last_update = crate::bridge::now_fractional();
                match result {
                    Ok(data) => {
                        d.apply(data,action);
                        if open_machine && s.tab==crate::state::Tab::Feed && !s.pair_sheet.is_open() {
                            crate::bridge::open_machine();
                        }
                    },
                    Err(err) if action == "connect" || err == "auth" => {
                        s.close_tasks();
                        s.tasks.message = match err.as_str() {
                            "cancelled" => None,
                            "auth" => {
                                Some("Couldn’t verify access. Try your passkey again or pair with a fresh invitation.")
                            }
                            "context" => Some("Open this PWA directly on a secure origin."),
                            _ => Some("Couldn’t load agent requests. Check your connection and try again."),
                        };
                    }
                    Err(err) => {
                        d.stale = true;
                        d.message = match (err.as_str(), action) {
                            ("conflict", _) => {
                                Some("Revision changed. Review the latest task and try again.")
                            }
                            (_, "poll" | "refresh" | "select") => {
                                Some("Connection interrupted. Showing the last known state.")
                            }
                            _ => Some("Result unknown. Check history before sending again."),
                        };
                    }
                }
                tx.instant();
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(workflow: &str, revision: u64) -> Snapshot {
        serde_json::from_value(serde_json::json!({
            "workflow":{"id":workflow,"objective":"Test a payload","agent":"planner","revision":revision,"status":"approval",
                "tasks":[{"id":"hash","node":"edge","title":"Compute a baseline","operation":"sha256","input":"text","status":"approval"}],
                "events":[{"at":1234,"type":"approval_requested","actor":"coordinator","taskId":"hash"}]},
            "nodes":[{"id":"edge","lastSeen":1234,"status":"available"}]
        })).unwrap()
    }
    #[test]
    fn expired_or_mismatched_agent_cannot_be_approved() {
        let mut d = Dashboard::default();
        let mut data = sample("one", 7);
        let proof = VerifiedAgent {
            agent: "planner".into(),
            key_id: "ab".repeat(32),
            expires: crate::state::SAMPLE_NOW * 1000,
        };
        data.workflow.as_mut().unwrap().verified_agent = Some(proof);
        d.apply(data, "connect");
        d.inspect(Some("hash".into()));
        assert!(d.command("hash", 7, "approve").is_none());
        assert!(d.command("hash", 7, "deny").is_some());
        d.workflow
            .as_mut()
            .unwrap()
            .verified_agent
            .as_mut()
            .unwrap()
            .expires += 1000;
        assert!(d.command("hash", 7, "approve").is_some());
        d.workflow.as_mut().unwrap().agent = "other".into();
        assert!(d.command("hash", 7, "approve").is_none());
    }
    #[test]
    fn changing_revision_locks_actions_preserving_draft() {
        let mut d = Dashboard::default();
        d.apply(sample("a", 1), "connect");
        assert!(d.command("hash", 1, "approve").is_none());
        d.inspect(Some("hash".into()));
        assert!(d.command("hash", 1, "approve").is_some());
        assert!(d.command("hash", 1, "cancel").is_none());
        d.draft.as_mut().unwrap().text = "Check permissions".into();
        d.apply(sample("a", 2), "poll");
        assert!(d.command("hash", 1, "approve").is_none());
        assert!(d.command("hash", 2, "approve").is_none());
        d.reviewed_revision = Some(2);
        let comment = d.command("hash", 2, "comment").unwrap();
        assert_eq!(comment["comment"], "Check permissions");
        assert!(comment.get("input").is_none());
        d.stale = true;
        assert!(d.command("hash", 2, "deny").is_none());
        d.apply(sample("b", 2), "poll");
        assert!(d.command("hash", 2, "approve").is_none());
        assert!(d.draft.is_none());
    }
    #[test]
    fn pending_renders_and_sign_out_erases_workflow() {
        let mut app = App::unpaired();
        app.feed_filter = crate::state::FeedFilter::Approvals;
        app.tasks.apply(sample("a", 1), "connect");
        let mut rt =
            rune::Runtime::new(app, crate::ui::view, (320., 690.), rune::Env::new(true, 2.));
        rt.frame(0.);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(rt.find("nav-tasks").is_none());
        assert!(rt.find("open-machine").is_some());
        assert!(rt.find("all-quiet").is_none());
        let (x, y) = rt.find("tasks-inspect-hash").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(rt.find("tasks-approve").is_some());
        let (x, y) = rt.find("tasks-sign-out").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(!rt.state.tasks.connected);
        assert!(rt.state.tasks.workflow.is_none());
        assert!(rt.find("tasks-connect").is_some());
    }
    #[test]
    fn transfer_checks_source_task_before_approving_and_stops_fast_polling() {
        let mut data = sample("one", 7);
        let w = data.workflow.as_mut().unwrap();
        let hash = "67".repeat(32);
        w.tasks[0].output = Some(hash.clone());
        w.tasks[0].status = "completed".into();
        w.tasks[0].node = "linux".into();
        w.transfers.push(Transfer {
            id: "gift".into(),
            source: "linux".into(),
            destination: "browser".into(),
            sha256: hash,
            bytes: 4,
            task_id: "hash".into(),
            status: "approval".into(),
            expires_at: 123000,
        });
        let mut d = Dashboard::default();
        d.apply(data, "connect");
        d.inspect_transfer("gift".into());
        assert_eq!(d.interval(), 2.);
        assert!(d.command("hash", 7, "approve").is_none());
        assert!(d.command("gift", 6, "transfer-approve").is_none());
        let cmd = d.command("gift", 7, "transfer-approve").unwrap();
        assert_eq!(cmd["transfer"], "gift");
        assert_eq!(cmd["revision"], 7);
        assert!(cmd.get("input").is_none());
        d.paused = true;
        assert!(d.command("gift", 7, "transfer-approve").is_none());
        d.paused = false;
        d.workflow.as_mut().unwrap().transfers[0].bytes = 3;
        assert!(d.command("gift", 7, "transfer-approve").is_none());
        assert!(d.command("gift", 7, "transfer-deny").is_some());
        d.workflow.as_mut().unwrap().transfers[0].status = "ready".into();
        assert!(d.command("gift", 7, "transfer-revoke").is_some());
        d.workflow.as_mut().unwrap().transfers[0].status = "consumed".into();
        assert_eq!(d.interval(), 30.);
        assert!(d.command("gift", 7, "transfer-approve").is_none());
        assert!(d.command("gift", 7, "transfer-revoke").is_none());
    }
}

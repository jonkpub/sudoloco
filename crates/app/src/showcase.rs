//! Website-only local transport. No production service worker, storage or iroh.
//! Only decisions, guest shell commands and view state leave the demo.
use crate::{App, SCENES, state::Tab};
use std::cell::Cell;
use wasm_bindgen::prelude::*;

thread_local! {
    pub(crate) static APPEARANCE: Cell<&'static str> = const { Cell::new("dark") };
    static SCREEN: Cell<&'static str> = const { Cell::new("") };
    static RESULT: Cell<&'static str> = const { Cell::new("pending") };
}

pub fn initial() -> App {
    let mut app = App::default();
    SCENES.iter().find(|(name, _)| *name == "feed").unwrap().1(&mut app);
    app.pending[0].seconds_left = 300;
    app
}

pub fn observe(app: &App) {
    if let Some(screen) = setup_view(app) {
        SCREEN.set(screen);
        return;
    }
    if app.pending.is_empty() {
        if let Some(toast) = &app.toast {
            if toast.text.starts_with("Approved") {
                RESULT.set("approved");
            } else if toast.text.starts_with("Declined") {
                RESULT.set("declined");
            }
        }
        if RESULT.get() == "pending" {
            RESULT.set("activity");
        }
    }
    SCREEN.set(if app.shell_sheet.is_open() {
        "shell"
    } else if app.live_peek_sheet.is_open() {
        "peek"
    } else if app.devices_open && app.tab == Tab::Feed {
        "devices"
    } else {
        match app.tab {
            Tab::Feed => RESULT.get(),
            Tab::Settings => "settings",
            Tab::Audit => "audit",
            Tab::Deadbolt if app.vault_unlocked => "unlocked",
            Tab::Deadbolt => "vault",
        }
    });
}

#[wasm_bindgen]
pub fn preview_screen() -> String {
    SCREEN.get().into()
}

// Local Unkernel transport. Only this frame's runtime can read these queues.
// The install request is a fixed action. No guest text becomes an approval.
use crate::state::{RequestKey, Response};
use std::{cell::RefCell, collections::VecDeque};

thread_local! {
    static INBOX: RefCell<VecDeque<(String,String)>> = RefCell::default();
    static OUTBOX: RefCell<VecDeque<String>> = RefCell::default();
    static LINK: Cell<bool> = const { Cell::new(false) };
}

#[wasm_bindgen]
pub fn guest_event(kind: String, value: String) {
    INBOX.with_borrow_mut(|q| {
        if q.len() < 32 && value.len() <= 65536 {
            q.push_back((kind, value));
        }
    });
}

#[wasm_bindgen]
pub fn guest_action() -> Option<String> {
    OUTBOX.with_borrow_mut(|q| q.pop_front())
}

#[wasm_bindgen]
pub fn guest_viewing() -> bool {
    VIEWING.get() && LINK.get()
}

thread_local! {static VIEWING: Cell<bool> = const { Cell::new(false) };}

pub fn shell(command: &str) -> bool {
    if !LINK.get() {
        return false;
    }
    OUTBOX.with_borrow_mut(|q| q.push_back(format!("shell:{command}")));
    true
}

// With the paired demo, only an acknowledged Linux result can retire the
// request. Even a reply sends just the choice; its text stays in the UI.
pub fn decide(key: &RequestKey, action: Response) -> bool {
    if !LINK.get() || !matches!(key, RequestKey::Sudo(id) if id=="guest-setup") {
        return false;
    }
    emit(match action {
        Response::Approve => "allow",
        Response::Decline => "deny",
        Response::Reply => "reply",
    });
    SETUP.get() == Setup::Ready
}

fn receipt(s: &mut App, value: &str) -> bool {
    let key = RequestKey::Sudo("guest-setup".into());
    let Some(draft) = s.draft_mut(&key) else { return false };
    if value == "expired" {
        RESULT.set("activity");
        s.finish_response(&key, true, "Request expired".into());
        return true;
    }
    let (result, message) = match (draft.sending, value) {
        (Some(Response::Approve), "allow") => ("approved", "Approved · Forwarding on"),
        (Some(Response::Decline), "deny") => ("declined", "Declined · Forwarding off"),
        (Some(Response::Reply), "reply") => ("declined", "Replied without approval"),
        (Some(_), "retry") => {
            s.finish_response(&key, false, "Check the request and try again".into());
            return true;
        }
        _ => return false,
    };
    RESULT.set(result);
    s.finish_response(&key, true, message.into());
    true
}

// Only the offline `site_preview` ever compiles this transport. Production
// uses the normal camera, clipboard, iroh and authenticator implementations.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Setup {
    Original,
    Browser,
    Installed,
    Alerts,
    Ready,
}

thread_local! {
    static SETUP: Cell<Setup> = const { Cell::new(Setup::Original) };
    static PASTE: RefCell<String> = const { RefCell::new(String::new()) };
}

fn emit(action: &str) {
    OUTBOX.with_borrow_mut(|q| {
        if q.len() < 32 {
            q.push_back(action.to_owned());
        }
    });
}

pub(crate) fn setup_action(s: &mut App, action: &str) -> bool {
    let mode = SETUP.get();
    if mode == Setup::Original {
        return false;
    }
    match action {
        "recheck" if mode == Setup::Browser => emit("recheck"),
        "scan" | "paste" | "rescan" if mode == Setup::Installed => emit(action),
        "connect" if mode == Setup::Installed => {
            let matches = PASTE.with_borrow(|p| !p.is_empty() && *p == s.pair_input.text);
            if matches {
                emit("connect");
            } else {
                s.show_toast("Copy the link on the Rain Room laptop first");
            }
        }
        "passkey" if mode == Setup::Installed && s.pairing.is_some() => emit("passkey"),
        "alerts" if mode == Setup::Alerts => emit(action),
        _ => s.show_toast("Use the Rain Room phone setup"),
    }
    true
}

fn setup_view(s: &App) -> Option<&'static str> {
    match SETUP.get() {
        Setup::Browser => Some(if s.pair_sheet.is_open() { "install" } else { "website" }),
        Setup::Installed if !s.pair_sheet.is_open() => Some("unpaired"),
        Setup::Installed if s.pairing.is_some() => Some("enroll"),
        Setup::Installed => Some("pair"),
        Setup::Alerts => Some("alerts"),
        _ => None,
    }
}

fn step(s: &mut App, kind: &str, value: &str) -> bool {
    use crate::state::{HostKind, HostSummary, Link, PairedHost, ParsedPairing};
    let mode = SETUP.get();
    match kind {
        "browser" | "installed" if mode != Setup::Ready && mode != Setup::Alerts => {
            let installed = kind == "installed";
            SETUP.set(if installed { Setup::Installed } else { Setup::Browser });
            LINK.set(false);
            PASTE.with_borrow_mut(String::clear);
            *s = App::unpaired();
            s.tab = Tab::Feed;
            s.pwa_installed = installed;
            s.toast = None;
            if !installed {
                drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
            }
        }
        "forget" if mode == Setup::Installed => {
            // A retired laptop card must not leave a Connect action behind,
            // reopen a dismissed sheet, or erase text the visitor edited.
            PASTE.with_borrow_mut(|prior| {
                if !prior.is_empty() && *prior == s.pair_input.text {
                    s.pair_input.text.clear();
                }
                prior.clear();
            });
        }
        "copied" if mode == Setup::Installed => {
            if value.starts_with("ROOM:") && value.len() == 34 && value.is_ascii() {
                PASTE.with_borrow_mut(|p| value.clone_into(p));
                value.clone_into(&mut s.pair_input.text);
            } else {
                s.show_toast("Choose Copy on the laptop or scan its QR code");
            }
        }
        "scanned" if mode == Setup::Installed && s.pair_sheet.is_open() => {
            if value.len() != 12 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
                return false;
            }
            // Public host prefix only. Bootstrap material stays in the VM.
            s.pairing = Some(ParsedPairing {
                node_id: value.to_owned(),
                hostname: Some("Unkernel".into()),
                host_pubkey_b64: String::new(),
                pairing_token: String::new(),
                rp_id: String::new(),
                worker_url: None,
            });
            s.pair_input.text.clear();
            PASTE.with_borrow_mut(String::clear);
            s.toast = None;
        }
        "again" if mode == Setup::Installed => {
            s.pairing = None;
            s.toast = None;
            s.pair_input.text.clear();
            PASTE.with_borrow_mut(String::clear);
            drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
        }
        "paired" if mode == Setup::Installed => {
            let Some(info) = s.pairing.take() else { return false };
            let node_id = info.node_id;
            let hostname = "Unkernel".to_string();
            s.host = PairedHost { hostname: hostname.clone(), node_id: node_id.clone() };
            s.link = Link::Direct { rtt_ms: 0 };
            s.hosts = vec![HostSummary {
                host_id: node_id.clone(), hostname, node_id,
                kind: HostKind::Physical, link: s.link,
            }];
            s.active_host_idx = 0;
            // The unpaired app starts disarmed. Reflect the post-PairAck
            // status receipt without changing any of the guest's rules.
            s.remote_armed = value == "armed";
            s.adding_host = false;
            s.passkey_enrolled = true;
            s.push_subscribed = false;
            s.skip_alerts = false;
            s.toast = None;
            drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
            SETUP.set(Setup::Alerts);
        }
        "receipt" if mode == Setup::Ready && LINK.get() => return receipt(s, value),
        "permission" if mode == Setup::Alerts => {
            s.push_subscribed = value == "allow";
            s.skip_alerts = !s.push_subscribed;
            s.notification_status = if s.push_subscribed { "granted" } else { "denied" }.into();
            drop(s.pair_sheet.close());
        }
        _ => return false,
    }
    true
}

pub fn pump(app: &mut App) -> bool {
    if SETUP.get() == Setup::Alerts && !app.pair_sheet.is_open() {
        SETUP.set(Setup::Ready);
        emit("configured");
        return true;
    }
    VIEWING.set(app.live_peek_sheet.is_open() && app.stream.active && app.stream.frame_seq > 0);
    let Some((kind, value)) = INBOX.with_borrow_mut(|q| q.pop_front()) else {
        return false;
    };
    if step(app, &kind, &value) { return true; }
    match kind.as_str() {
        "standby" if SETUP.get() == Setup::Original => {
            app.pending.clear();
            app.vm_gates.clear();
            app.feed.clear();
            app.host.hostname = "Unkernel".into();
            app.hosts[0].hostname = "Unkernel".into();
            app.show_toast("Start setup on the computer");
        }
        "scan" if SETUP.get() == Setup::Original => {
            app.adding_host = true;
            app.pwa_installed = true;
            app.pairing = None;
            app.toast = None;
            app.tab = Tab::Settings;
            app.deal_time = 0.;
            drop(app.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
        }
        "link" if matches!(SETUP.get(), Setup::Original | Setup::Ready) && !app.hosts.is_empty() => {
            app.adding_host = false;
            drop(app.pair_sheet.close());
            LINK.set(true);
            RESULT.set("pending");
            app.tab = Tab::Feed;
            app.devices_open = false;
            app.close_quick_shell();
            app.shell = Default::default();
            app.shell.lines.clear();
            app.shell.last_exit = None;
            app.other_shells.clear();
            app.stop_live_peek();
            app.host.hostname = "Unkernel".into();
            app.hosts[0].hostname = "Unkernel".into();
            app.vm_gates.clear();
            app.feed.clear();
            let mut pending = App::default().pending.remove(0);
            pending.seconds_left = 300;
            let r = &mut pending.request;
            r.id = "guest-setup".into();
            r.hostname = "Unkernel".into();
            r.command = "loco toggle --forward true".into();
            r.ruser = "user".into();
            r.cwd = "/home/user".into();
            r.process_chain = vec!["SudoLoco".into(), "sudo".into()];
            r.active_window = None;
            r.screenshot_id = None;
            app.pending = vec![pending];
            app.show_toast("Forward notifications?");
        }
        "tour" if LINK.get() => {
            if app.live_peek_sheet.is_open() {
                app.stop_live_peek();
            }
            app.close_quick_shell();
            app.tab = Tab::Feed;
            match value.as_str() {
                "settings" => app.tab = Tab::Settings,
                "peek" => app.start_live_peek(),
                "shell" if !app.shell.running => {
                    app.set_shell_target(crate::state::ShellTarget::HostIroh);
                    app.open_quick_shell(crate::state::ShellTarget::HostIroh);
                    app.shell.input.text = "uname -sm".into();
                    app.run_shell_command();
                }
                "vault" => app.tab = Tab::Deadbolt,
                _ => {}
            }
        }
        "notice" if LINK.get() => {
            let mut row = App::default().feed.remove(0);
            thread_local! {static SEQ: Cell<u64> = const { Cell::new(0) };}
            SEQ.set(SEQ.get() + 1);
            let (name, summary) = value.split_once(" · ").unwrap_or(("SudoLoco", &value));
            row.notification.id = format!("guest-{}", SEQ.get());
            row.notification.app_name = name.into();
            row.notification.summary = summary.into();
            row.notification.read = false;
            row.notification.body = "Unkernel · Alpine Linux".into();
            app.merge_feed(row);
            app.show_toast(value);
        }
        "ok" | "fail" if LINK.get() => {
            app.push_shell_output(value, Some(if kind == "ok" { 0 } else { 1 }));
        }
        _ => return false,
    }
    true
}

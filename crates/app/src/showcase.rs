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

pub fn decide(key: &RequestKey, action: Response) {
    if !LINK.get() || !matches!(key, RequestKey::Sudo(id) if id=="guest-setup") {
        return;
    }
    let answer = match action {
        Response::Approve => "allow",
        Response::Decline => "deny",
        _ => return,
    };
    OUTBOX.with_borrow_mut(|q| q.push_back(answer.into()));
}

pub fn pump(app: &mut App) -> bool {
    VIEWING.set(app.live_peek_sheet.is_open() && app.stream.active && app.stream.frame_seq > 0);
    let Some((kind, value)) = INBOX.with_borrow_mut(|q| q.pop_front()) else {
        return false;
    };
    match kind.as_str() {
        "standby" => {
            app.pending.clear();
            app.vm_gates.clear();
            app.feed.clear();
            app.host.hostname = "Unkernel".into();
            app.hosts[0].hostname = "Unkernel".into();
            app.show_toast("Start setup on the computer");
        }
        "scan" => {
            app.adding_host = true;
            app.pwa_installed = true;
            app.pairing = None;
            app.toast = None;
            app.tab = Tab::Settings;
            app.deal_time = 0.;
            drop(app.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
        }
        "link" => {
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
            r.command = "sudo-touchd toggle --forward true".into();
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

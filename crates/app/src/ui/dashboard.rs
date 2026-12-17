//! Mesh operations are deliberately separate from host-level sudo decisions.
use super::*;
use crate::tasks::{Page, Task, Transfer, Workflow};

pub(super) static TASKS: Icon = Icon {
    name: "workflow",
    view: 24.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="2" y="3" width="7" height="7" rx="2"/><rect x="15" y="14" width="7" height="7" rx="2"/><path d="M9 6h8q2 0 2 2v6M6 10v6q0 2 2 2h7"/></g>"#,
};

fn button(
    k: &rune_kit::Kit,
    key: &str,
    label: &str,
    style: ButtonVariant,
    disabled: bool,
    run: impl Fn(&mut App) + Clone + 'static,
) -> El {
    Button::new(label.to_owned())
        .variant(style)
        .disabled(disabled)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            run(s);
            tx.instant();
        })
        .build(k)
        .h(44.)
        .radius(14.)
        .key(key.to_owned())
}
fn muted(k: &rune_kit::Kit, s: impl Into<String>) -> El {
    text(s.into())
        .font(k.ty.small)
        .color(k.c.text_muted)
        .wrap()
        .w_full()
}
fn title(k: &rune_kit::Kit, s: impl Into<String>) -> El {
    text(s.into())
        .font(k.ty.body_medium)
        .color(k.c.text_base)
        .wrap()
        .w_full()
}
fn status(k: &rune_kit::Kit, s: &str) -> El {
    text(if s == "approval" {
        "Needs approval".to_owned()
    } else {
        s.to_owned()
    })
    .font(k.ty.small_medium)
    .color(match s {
        "approval" | "disconnected" | "offline" => k.c.warning.fg,
        "completed" | "available" => k.c.success.fg,
        _ => k.c.text_accent,
    })
}
pub(super) fn header(s: &App, k: &rune_kit::Kit) -> El {
    let d = &s.tasks;
    let label = match d.page {
        Page::Workflows => "Plans",
        Page::Nodes => "Nodes",
        Page::History => "History",
        Page::Activity if d.transfer.is_some() => "Transfer",
        Page::Activity => "Task",
    };
    row()
        .key("header")
        .role("banner")
        .w_full()
        .center_y()
        .gap(10.)
        .child(back_button("tasks-back", "Back to Activity", k, |s| {
            s.tasks.inspect(None)
        }))
        .child(text(label).font(k.ty.body_medium).color(k.c.text_base))
        .child(el().grow(1.))
        .child(disconnect(k))
}

fn disconnect(k: &rune_kit::Kit) -> El {
    button(
        k,
        "tasks-sign-out",
        "Disconnect",
        ButtonVariant::Neutral,
        false,
        App::close_tasks,
    )
}

fn notices(mut body: El, s: &App, k: &rune_kit::Kit) -> El {
    let d = &s.tasks;
    if let Some(message) = d.message {
        body = body.child(muted(k, message));
    }
    if d.stale || d.paused {
        body = body
            .child(status(k, if d.stale { "Offline" } else { "Paused" }))
            .child(
                button(
                    k,
                    "tasks-refresh",
                    "Refresh",
                    ButtonVariant::Neutral,
                    d.sending.is_some(),
                    |s| s.review("refresh", "", 0),
                )
                .w_full(),
            );
    }
    body
}

fn identity(k: &rune_kit::Kit, w: &Workflow) -> El {
    let mut item = col()
        .w_full()
        .gap(4.)
        .child(muted(k, format!("{} · {:?}", w.proof_status(), w.agent)));
    if let Some(proof) = &w.verified_agent {
        item = item.child(muted(
            k,
            format!(
                "Signing key · {}
Expires {}:{:02} UTC",
                wrapped_token(&proof.key_id, 16),
                state::hhmm(proof.expires / 1000),
                proof.expires / 1000 % 60
            ),
        ));
        if !w.can_approve() {
            item = item.child(muted(k, "Approval blocked. Request a newly signed plan."));
        }
    }
    item
}

fn task_row(k: &rune_kit::Kit, w: &Workflow, task: &Task) -> El {
    let id = task.id.clone();
    let item = col()
        .w_full()
        .gap(5.)
        .child(status(k, &task.status))
        .child(title(k, &task.title))
        .child(muted(
            k,
            format!(
                "{} · {:?} · {} on {}",
                w.proof_status(),
                w.agent,
                task.operation,
                task.node
            ),
        ));
    card(item, k)
        .role("button")
        .label(format!("Inspect {}", task.id))
        .key(format!("tasks-inspect-{id}"))
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.tasks.inspect(Some(id.clone()));
            tx.instant();
        })
}

fn transfer_row(k: &rune_kit::Kit, w: &Workflow, t: &Transfer) -> El {
    let id = t.id.clone();
    let item = col()
        .w_full()
        .gap(5.)
        .child(status(k, &t.status))
        .child(title(k, format!("Transfer · {} bytes", t.bytes)))
        .child(muted(
            k,
            format!(
                "{} · {:?} · {} → {}",
                w.proof_status(),
                w.agent,
                t.source,
                t.destination
            ),
        ));
    card(item, k)
        .role("button")
        .label(format!("Inspect transfer {id}"))
        .key(format!("transfer-inspect-{id}"))
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.tasks.inspect_transfer(id.clone());
            tx.instant();
        })
}

fn workflow_row(k: &rune_kit::Kit, w: &crate::tasks::Summary, busy: bool) -> El {
    let id = w.id.clone();
    let item = col()
        .w_full()
        .gap(6.)
        .child(status(
            k,
            if w.pending_transfers > 0 {
                "Review transfer"
            } else {
                &w.status
            },
        ))
        .child(title(k, &w.objective))
        .child(muted(k, &w.id))
        .child(
            button(
                k,
                &format!("tasks-select-{id}"),
                "Open",
                ButtonVariant::Neutral,
                busy,
                move |s| s.review("select", &id, 0),
            )
            .w_full(),
        );
    card(item, k)
}

// Pending requests are first-class Activity rows. Only the reviewed, selected
// workflow can authorize a decision. Other plans must be loaded before review.
pub(super) fn activity(s: &App, k: &rune_kit::Kit) -> Option<El> {
    let d = &s.tasks;
    if !d.available || s.feed_filter == FeedFilter::Archive {
        return None;
    }
    let busy = d.sending.is_some();
    let mut body = col().key("agent-activity").w_full().gap(9.);
    if !d.connected {
        if s.feed_filter == FeedFilter::Priority {
            return None;
        }
        body = body
            .child(title(
                k,
                if d.enrolled {
                    "Agent requests"
                } else {
                    "Activity and Linux"
                },
            ))
            .child(muted(
                k,
                if d.enrolled {
                    "Sign in to review agent work and file transfers."
                } else {
                    "One passkey lets you review requests and open a temporary Linux machine."
                },
            ))
            .child(
                button(
                    k,
                    "tasks-connect",
                    if busy {
                        "Connecting…"
                    } else if d.enrolled {
                        "Review with passkey"
                    } else {
                        "Pair this app"
                    },
                    ButtonVariant::Submit,
                    busy,
                    |s| s.review("connect", "", 0),
                )
                .w_full(),
            );
        return Some(card(notices(body, s, k), k));
    }
    body = notices(body, s, k);
    let mut pending = false;
    if let Some(w) = &d.workflow {
        for t in w.transfers.iter().filter(|t| t.status == "approval") {
            pending = true;
            body = body.child(transfer_row(k, w, t));
        }
        for t in w.tasks.iter().filter(|t| t.status == "approval") {
            pending = true;
            body = body.child(task_row(k, w, t));
        }
    }
    for w in &d.workflows {
        if d.workflow
            .as_ref()
            .is_some_and(|current| current.id == w.id)
        {
            continue;
        }
        if w.pending_transfers > 0 || w.status == "approval" {
            pending = true;
            body = body.child(workflow_row(k, w, busy));
        }
    }
    if s.feed_filter != FeedFilter::All {
        return (pending || d.message.is_some() || d.stale || d.paused).then_some(body);
    }
    let summary = match &d.workflow {
        Some(w) => {
            let done = w.tasks.iter().filter(|t| t.status == "completed").count();
            format!("{} · {done} of {} complete", w.agent, w.tasks.len())
        }
        None => "No plans yet".to_owned(),
    };
    body = body.child(disclosure_row(
        "tasks-overview",
        &TASKS,
        "Agent work",
        summary,
        d.expanded,
        |s, tx| {
            s.tasks.expanded = !s.tasks.expanded;
            tx.animated();
        },
        k,
    ));
    if d.expanded {
        if let Some(w) = &d.workflow {
            body = body
                .child(status(k, &w.status))
                .child(title(k, &w.objective))
                .child(identity(k, w))
                .child(muted(k, format!("{} · Revision {}", w.id, w.revision)));
        }
        let mut links = row().w_full().gap(6.);
        for (key, label, page) in [
            ("tasks-all", "Plans", Page::Workflows),
            ("tasks-nodes", "Nodes", Page::Nodes),
            ("tasks-events", "History", Page::History),
        ] {
            links = links.child(
                button(
                    k,
                    key,
                    label,
                    ButtonVariant::Neutral,
                    busy || (page == Page::History && d.workflow.is_none()),
                    move |s| s.tasks.page = page,
                )
                .grow(1.),
            );
        }
        body = body.child(links);
        if let Some(w) = &d.workflow {
            for t in w.transfers.iter().filter(|t| t.status != "approval") {
                body = body.child(transfer_row(k, w, t));
            }
            for t in w.tasks.iter().filter(|t| t.status != "approval") {
                body = body.child(task_row(k, w, t));
            }
        }
        body = body.child(disconnect(k).w_full());
    }
    Some(body)
}

pub(super) fn view(s: &App, k: &rune_kit::Kit) -> El {
    let d = &s.tasks;
    let mut body = notices(col().w_full().gap(12.).py(14.), s, k);
    match d.page {
        Page::Nodes => {
            body = body.child(section_title("Registered nodes", k));
            if d.nodes.is_empty() {
                body = body.child(muted(k, "No execution nodes registered."));
            }
            for n in &d.nodes {
                let mut detail = col()
                    .w_full()
                    .gap(5.)
                    .child(title(k, &n.id))
                    .child(status(k, &n.status));
                if let Some(t) = n.last_seen {
                    detail =
                        detail.child(muted(k, format!("Last seen {} UTC", state::hhmm(t / 1000))));
                }
                body = body.child(card(detail, k));
            }
        }
        Page::Workflows => {
            body = body.child(section_title("Workflows", k));
            for w in &d.workflows {
                body = body.child(workflow_row(k, w, d.sending.is_some()));
            }
            if d.workflows.is_empty() {
                body = body.child(muted(k, "No workflows yet."));
            }
        }
        Page::Activity | Page::History => {
            let Some(w) = &d.workflow else {
                return scroll_panel(
                    body.child(muted(k, "Waiting for an agent to submit a plan.")),
                );
            };
            if d.page == Page::History {
                body = body
                    .child(title(k, &w.objective))
                    .child(muted(k, format!("{} · Revision {}", w.id, w.revision)));
                for e in w.events.iter().rev() {
                    let mut item = col()
                        .w_full()
                        .gap(4.)
                        .child(title(k, e.kind.replace('_', " ")))
                        .child(muted(
                            k,
                            format!(
                                "{} UTC · {} · {}",
                                state::hhmm(e.at / 1000),
                                e.actor,
                                e.task.as_deref().unwrap_or("Workflow")
                            ),
                        ));
                    if let Some(comment) = &e.comment {
                        item = item.child(title(k, comment));
                    }
                    body = body.child(card(item, k));
                }
            } else if let Some(transfer) = w
                .transfers
                .iter()
                .find(|t| Some(&t.id) == d.transfer.as_ref())
            {
                body = body.child(transfer_detail(s, k, w, transfer));
            } else if let Some(task) = w.tasks.iter().find(|t| Some(&t.id) == d.inspected.as_ref())
            {
                body = body.child(detail(s, k, w, task));
            } else {
                body = body.child(muted(k, "This request is no longer available."));
            }
        }
    }
    scroll_panel(body).key("agent-detail")
}
fn wrapped_token(input: &str, limit: usize) -> String {
    let mut out = String::new();
    let mut width = 0;
    for ch in input.chars() {
        let units = if ch.is_ascii() { 1 } else { 2 };
        if width + units > limit {
            out.push('\n');
            width = 0;
        }
        out.push(ch);
        width += units;
    }
    out
}
fn transfer_detail(s: &App, k: &rune_kit::Kit, w: &Workflow, t: &Transfer) -> El {
    let d = &s.tasks;
    let revision = w.revision;
    let changed = d.reviewed_revision != Some(revision);
    let busy = d.sending.is_some() || d.stale || d.paused;
    let mut body = col()
        .w_full()
        .gap(10.)
        .child(status(k, &t.status))
        .child(title(k, format!("One transfer · {} bytes", t.bytes)))
        .child(identity(k, w))
        .child(muted(k, format!("Revision {revision}")))
        .child(muted(k, format!("Task {}", wrapped_token(&t.task_id, 22))))
        .child(card(
            col()
                .w_full()
                .gap(4.)
                .child(section_title("From", k))
                .child(title(k, wrapped_token(&t.source, 22)))
                .child(section_title("To", k))
                .child(title(k, wrapped_token(&t.destination, 22))),
            k,
        ))
        .child(section_title("SHA-256", k))
        .child(
            text(wrapped_token(&t.sha256, 16))
                .font(k.ty.mono)
                .color(k.c.text_base)
                .w_full()
                .wrap(),
        )
        .child(muted(
            k,
            format!(
                "Grant expires {}:{:02} UTC",
                state::hhmm(t.expires_at / 1000),
                t.expires_at / 1000 % 60
            ),
        ));
    if changed && t.active() {
        body = body
            .child(muted(
                k,
                "This workflow changed. Check the updated transfer before deciding.",
            ))
            .child(
                button(
                    k,
                    "transfers-recheck",
                    "Use this revision",
                    ButtonVariant::Neutral,
                    busy,
                    move |s| s.tasks.reviewed_revision = Some(revision),
                )
                .w_full(),
            );
    }
    if t.status == "approval" {
        let verified = t.matches_output(w);
        if !verified {
            body = body.child(muted(
                k,
                "The source task does not match this transfer. Approval blocked.",
            ));
        }
        let mut actions = row().w_full().gap(8.);
        for (action, label, variant) in [
            ("transfer-approve", "Approve once", ButtonVariant::Submit),
            ("transfer-deny", "Deny", ButtonVariant::Danger),
        ] {
            let id = t.id.clone();
            actions = actions.child(
                button(
                    k,
                    action,
                    label,
                    variant,
                    busy || changed
                        || (action == "transfer-approve" && (!verified || !w.can_approve())),
                    move |s| s.review(action, &id, revision),
                )
                .grow(1.),
            );
        }
        body = body.child(actions).child(muted(
            k,
            "One-way access to this content only. Revoking cannot erase bytes already received.",
        ));
    } else if t.active() {
        let id = t.id.clone();
        body = body
            .child(
                button(
                    k,
                    "transfer-revoke",
                    "Revoke transfer",
                    ButtonVariant::Danger,
                    busy || changed,
                    move |s| s.review("transfer-revoke", &id, revision),
                )
                .w_full(),
            )
            .child(muted(
                k,
                "Revoking stops further access. Received data may remain on the destination.",
            ));
    } else if t.status == "consumed" {
        body = body.child(muted(
            k,
            "The transfer receipt was accepted. This grant has been consumed.",
        ));
    }
    body
}
fn detail(s: &App, k: &rune_kit::Kit, w: &Workflow, t: &Task) -> El {
    let d = &s.tasks;
    let id = t.id.clone();
    let revision = w.revision;
    let changed = d.reviewed_revision != Some(revision);
    let disabled = d.sending.is_some() || d.stale || d.paused || changed;
    let mut body = col()
        .w_full()
        .gap(10.)
        .child(status(k, &t.status))
        .child(title(k, &t.title))
        .child(identity(k, w))
        .child(muted(k, format!("{id} · Revision {revision}")))
        .child(section_title("Operation", k))
        .child(title(k, format!("{} on {}", t.operation, t.node)));
    if !t.depends.is_empty() {
        body = body.child(muted(k, format!("Depends on {}", t.depends.join(", "))));
    }
    if let Some(exp) = t.expires_at {
        body = body.child(muted(
            k,
            format!("Grant expires {} UTC", state::hhmm(exp / 1000)),
        ));
    }
    if t.unconfirmed {
        body = body.child(muted(
            k,
            "Execution may still be running. The node has not confirmed termination.",
        ));
    }
    // Rune’s line wrapping does not split long strings. Display every byte of
    // a digest, and keep bidi controls or embedded line feeds unambiguous.
    let payload = format!("{:?}", t.input);
    let payload = wrapped_token(&payload, 24);
    body = body
        .child(muted(k, format!("Input · {} bytes", t.input.len())))
        .child(card(
            text(payload)
                .font(k.ty.mono)
                .color(k.c.text_base)
                .wrap()
                .w_full(),
            k,
        ));
    if let Some(output) = &t.output {
        body = body.child(section_title("Result", k)).child(
            text(wrapped_token(output, 16))
                .font(k.ty.mono)
                .color(k.c.text_base)
                .w_full()
                .wrap(),
        );
    }
    if changed && t.active() {
        body=body.child(muted(k, "This workflow changed since you opened it. Review the current operation and input."))
            .child(button(k, "tasks-recheck", "Use this revision",ButtonVariant::Neutral,d.sending.is_some()||d.stale,
            move |s|s.tasks.reviewed_revision=Some(revision)).w_full());
    }
    if t.status == "approval" && t.operation == "sha256" {
        let mut controls = row().w_full().gap(8.);
        for (action, label, variant) in [
            ("approve", "Approve", ButtonVariant::Submit),
            ("deny", "Deny", ButtonVariant::Danger),
        ] {
            let target = id.clone();
            controls = controls.child(
                button(
                    k,
                    &format!("tasks-{action}"),
                    label,
                    variant,
                    disabled || (action == "approve" && !w.can_approve()),
                    move |s| s.review(action, &target, revision),
                )
                .grow(1.),
            );
        }
        body = body.child(controls).child(muted(
            k,
            "This approves only this digest on the named machine. Denying blocks dependent tasks.",
        ));
    }
    if t.active() {
        let target = id.clone();
        if let Some(draft) = &d.draft {
            body=body.child(TextInput::new(draft).placeholder("Leave a comment").on_edit_opt(|s:&mut App|
                if s.tasks.sending.is_some(){None}else{s.tasks.draft.as_mut()}).width(None).build(k).key("tasks-draft").h(44.).w_full())
                .child(button(k,"tasks-comment","Send comment",ButtonVariant::Neutral,disabled||draft.text.trim().is_empty()||draft.text.encode_utf16().count()>1024,move|s|s.review("comment",&target,revision)).w_full())
                .child(muted(k,"The coordinator can read this comment. Keep passwords and secrets out. Queued work returns to review."));
        }
        if d.cancel_revision == Some(revision) {
            body=body.child(muted(k,"Cancel this task and block its dependents? A running process may continue until the node stops it."))
                .child(button(k,"tasks-confirm-cancel","Confirm cancellation",ButtonVariant::Danger,disabled,move|s|s.review("cancel",&id,revision)).w_full())
                .child(button(k,"tasks-keep","Keep task",ButtonVariant::Neutral,disabled,|s|s.tasks.cancel_revision=None).w_full());
        } else {
            body = body.child(
                button(
                    k,
                    "tasks-cancel",
                    "Cancel task",
                    ButtonVariant::Neutral,
                    disabled,
                    move |s| s.tasks.cancel_revision = Some(revision),
                )
                .w_full(),
            );
        }
    }
    body
}

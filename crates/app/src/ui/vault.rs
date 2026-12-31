//! Phone-only controller for the paired host's Deadbolt instance.
use super::*;
use rune_kit::Kit;
use state::vault::Editor;

fn button(k: &Kit, label: impl Into<String>, action: impl Fn(&mut App) + 'static) -> El {
    Button::new(label.into())
        .variant(ButtonVariant::GhostMuted)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            if s.vault_unlocked && !s.browser.busy {
                action(s);
            }
            tx.instant();
        })
        .build(k)
        .h(44.)
        .radius(12.)
}

fn edit(k: &Kit, e: &Editor, s: &App) -> El {
    let creating = e.item.is_none();
    let mut form = col()
        .w_full()
        .gap(10.)
        .key("vault-editor")
        .child(section_title(
            if creating {
                "New login"
            } else {
                "Replace password"
            },
            k,
        ));
    if let Some(item) = s
        .browser
        .catalog
        .items
        .iter()
        .find(|i| Some(&i.id) == e.item.as_ref())
    {
        form = form.child(
            text(item.title.clone())
                .font(k.ty.ui_medium)
                .color(k.c.text_base),
        );
    }
    macro_rules! input {
        ($field:ident,$hint:literal) => {
            (if e.$field.is_secure() {
                TextInput::new(&e.$field).secure()
            } else {
                TextInput::new(&e.$field)
            })
            .placeholder($hint)
            .on_edit(|s: &mut App| match &mut s.browser.editor {
                Some(editor) => &mut editor.$field,
                None => &mut s.vault_query,
            })
            .width(None)
            .build(k)
            .key(concat!("login-", stringify!($field)))
            .w_full()
        };
    }
    if creating {
        form = form
            .child(input!(title, "Login name"))
            .child(input!(username, "Username"))
            .child(input!(site, "https://example.com"))
            .child(input!(tag, "Tag (optional)"))
            .child(
                row()
                    .gap(8.)
                    .child(button(
                        k,
                        if e.favorite {
                            "★ Favorite"
                        } else {
                            "☆ Favorite"
                        },
                        |s| {
                            if let Some(e) = &mut s.browser.editor {
                                e.favorite = !e.favorite
                            }
                        },
                    ))
                    .child(button(
                        k,
                        if e.generate {
                            "Enter password"
                        } else {
                            "Generate instead"
                        },
                        |s| {
                            if let Some(e) = &mut s.browser.editor {
                                e.generate = !e.generate;
                                e.password = rune::TextEdit::new("").secure();
                            }
                        },
                    )),
            );
    }
    if !creating {
        form = form.child(button(
            k,
            if e.generate {
                "Enter password"
            } else {
                "Generate instead"
            },
            |s| {
                if let Some(e) = &mut s.browser.editor {
                    e.generate = !e.generate;
                    e.password = rune::TextEdit::new("").secure();
                }
            },
        ));
    }
    if e.generate {
        form = form
            .child(
                text(format!("Generate on host · {} characters", e.length))
                    .font(k.ty.ui)
                    .color(k.c.text_base),
            )
            .child(
                row()
                    .gap(6.)
                    .child(button(k, "− 4", |s| {
                        if let Some(e) = &mut s.browser.editor {
                            e.length = (e.length - 4).max(12)
                        }
                    }))
                    .child(button(k, "+ 4", |s| {
                        if let Some(e) = &mut s.browser.editor {
                            e.length = (e.length + 4).min(128)
                        }
                    }))
                    .child(button(
                        k,
                        if e.symbols {
                            "Symbols on"
                        } else {
                            "Symbols off"
                        },
                        |s| {
                            if let Some(e) = &mut s.browser.editor {
                                e.symbols = !e.symbols
                            }
                        },
                    )),
            );
    } else {
        form = form.child(input!(password, "New password"));
    }
    form.child(
        row()
            .w_full()
            .gap(8.)
            .child(button(k, "Cancel", |s| {
                s.browser.editor = None;
                s.browser.notice = None;
            }))
            .child(
                Button::new("Save · Face ID")
                    .variant(ButtonVariant::Submit)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.save_login();
                        tx.instant();
                    })
                    .build(k)
                    .h(46.)
                    .key("save-login"),
            ),
    )
}

pub(super) fn controls(s: &App, k: &Kit) -> El {
    let b = &s.browser;
    let c = &b.catalog;
    let mut body = col().gap(10.).w_full();
    if let Some(msg) = b.notice {
        body = body.child(Callout::warning().title(msg).build(k));
    }
    if b.busy {
        return body.child(
            text(if b.editor.is_some() {
                "Waiting for confirmation…"
            } else {
                "Contacting Deadbolt…"
            })
            .font(k.ty.ui)
            .color(k.c.text_muted),
        );
    }
    if let Some(e) = &b.editor {
        return body.child(edit(k, e, s));
    }
    if let Some(item) = c.items.iter().find(|i| Some(&i.id) == b.selected.as_ref()) {
        body = body
            .child(button(k, "‹ All items", |s| {
                s.browser.selected = None;
                s.vault.clear();
                s.browser.notice = None;
            }))
            .child(
                text(item.title.clone())
                    .font(k.ty.ui_medium)
                    .color(k.c.text_base),
            )
            .child(
                text(format!(
                    "{} · {}",
                    item.kind,
                    item.detail.as_deref().unwrap_or("")
                ))
                .font(k.ty.ui)
                .color(k.c.text_muted)
                .truncate(),
            );
        if !item.tags.is_empty() {
            body = body.child(
                text(item.tags.join(" · "))
                    .font(k.ty.small)
                    .color(k.c.text_faint)
                    .truncate(),
            );
        }
        for (name, label) in [
            ("username", "Username"),
            ("password", "Password"),
            ("code", "One-time code"),
        ] {
            let id = item.id.clone();
            body = body.child(
                button(k, label, move |s| s.request_field(id.clone(), name))
                    .key(format!("fetch-{name}")),
            );
        }
        if c.writable && !s.view_only && item.kind == "login" {
            let id = item.id.clone();
            body = body.child(button(k, "Replace password", move |s| {
                s.vault.clear();
                s.browser.editor = Some(Editor::new(Some(id.clone())));
            }));
        }
        return body;
    }
    if c.vaults.len() > 1 {
        for v in &c.vaults {
            let id = v.id.clone();
            body = body.child(button(
                k,
                format!("{} {}", if v.id == c.vault { "✓" } else { "→" }, v.name),
                move |s| {
                    s.vault_query = rune::TextEdit::new("");
                    s.browse(id.clone(), String::new());
                },
            ));
        }
    }
    if let Some(h) = &c.health {
        body = body.child(card(
            col()
                .gap(4.)
                .w_full()
                .child(
                    text(format!("{} at risk", h.risk_items))
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base),
                )
                .child(
                    text(format!("{} weak · {} reused", h.weak, h.reused))
                        .font(k.ty.small)
                        .color(k.c.text_muted),
                ),
            k,
        ));
    }
    body = body.child(
        TextInput::new(&s.vault_query)
            .placeholder("Search or deadbolt:// reference")
            .leading_icon(&ic::MAGNIFYING_GLASS)
            .on_edit(|s: &mut App| &mut s.vault_query)
            .width(None)
            .build(k)
            .key("vault-search")
            .w_full(),
    );
    let query = s.vault_query.text.trim();
    let mut actions = row().gap(6.).w_full().child(button(
        k,
        if query.starts_with("deadbolt://") {
            "Read reference"
        } else if query.is_empty() {
            "Refresh"
        } else {
            "Search"
        },
        |s| {
            let q = s.vault_query.text.trim();
            if q.starts_with("deadbolt://") {
                s.read_reference()
            } else {
                s.browse(s.browser.catalog.vault.clone(), q.into())
            }
        },
    ));
    if c.writable && !s.view_only {
        actions = actions.child(
            button(k, "+ Login", |s| {
                s.vault.clear();
                s.browser.editor = Some(Editor::new(None));
            })
            .key("add-login"),
        );
    }
    body = body.child(actions);
    if !s.vault.is_empty() {
        return body;
    }
    let kinds: std::collections::BTreeSet<_> = c.items.iter().map(|i| i.kind.clone()).collect();
    body = body.child(
        row()
            .gap(6.)
            .child(button(
                k,
                if b.favorites {
                    "★ Favorites"
                } else {
                    "☆ Favorites"
                },
                |s| s.browser.favorites = !s.browser.favorites,
            ))
            .child(button(
                k,
                b.category.as_deref().unwrap_or("All categories"),
                move |s| {
                    s.browser.category = match &s.browser.category {
                        None => kinds.first().cloned(),
                        Some(cat) => kinds.iter().find(|x| *x > cat).cloned(),
                    };
                },
            )),
    );
    if c.truncated {
        body = body.child(
            text("Partial list · search to narrow results")
                .font(k.ty.small)
                .color(k.c.text_muted),
        );
    }
    let mut count = 0;
    for item in &c.items {
        if b.favorites && !item.favorite || b.category.as_ref().is_some_and(|v| v != &item.kind) {
            continue;
        }
        count += 1;
        let id = item.id.clone();
        body = body.child(
            row()
                .key(format!("entry-{id}"))
                .w_full()
                .gap(8.)
                .center_y()
                .px(12.)
                .py(12.)
                .fill(k.c.layer_01)
                .radius(12.)
                .role("button")
                .label(item.title.clone())
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .gap(4.)
                        .child(
                            text(format!(
                                "{}{}",
                                if item.favorite { "★ " } else { "" },
                                item.title
                            ))
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base)
                            .truncate(),
                        )
                        .child(
                            text(item.detail.clone().unwrap_or_else(|| item.kind.clone()))
                                .font(k.ty.small)
                                .color(k.c.text_muted)
                                .truncate(),
                        ),
                )
                .child(text("›").color(k.c.text_muted))
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    s.browser.selected = Some(id.clone());
                    s.browser.notice = None;
                    tx.instant();
                }),
        );
    }
    if count == 0 && !c.vault.is_empty() {
        body = body.child(
            text("No matching items")
                .font(k.ty.ui)
                .color(k.c.text_muted),
        );
    }
    if !c.history.is_empty() {
        body = body.child(section_title("Recent changes · this phone", k));
        for event in &c.history {
            let time = event.timestamp % 86400;
            body = body.child(
                text(format!(
                    "{:02}:{:02} UTC · {} · {}",
                    time / 3600,
                    time % 3600 / 60,
                    if event.create {
                        "New login"
                    } else {
                        "Password change"
                    },
                    if event.confirmed {
                        "Saved"
                    } else {
                        "Unconfirmed"
                    }
                ))
                .font(k.ty.small)
                .color(k.c.text_muted),
            );
        }
    }
    body
}

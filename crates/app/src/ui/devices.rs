//! Read-only fleet summary and first-party device actions.
use super::*;
use rune_psychoscript::{Data, Script, Sources};

fn summary(s: &App, k: &rune_kit::Kit) -> El {
    let total = s.hosts.len();
    let online = s
        .hosts
        .iter()
        .enumerate()
        .filter(|(i, h)| {
            let link = if *i == s.active_host_idx {
                s.link
            } else {
                h.link
            };
            !matches!(link, Link::Offline { .. })
        })
        .count();
    let script = s.summary_panel.get_or_init(|| {
        Script::new(
            "devices",
            Sources::new().with("init.js", include_str!("summary.js")),
        )
    });
    let panel = if script
        .query(
            "update",
            [
                Data::from(online.to_string()),
                Data::from(total.to_string()),
            ],
        )
        .is_ok()
    {
        script.render_uncached::<App>("render", theme::dark())
    } else {
        text(format!("{online} of {total} online"))
            .font(k.ty.ui_medium)
            .color(k.c.text_base)
    };
    row()
        .w_full()
        .gap(16.)
        .center_y()
        .child(col().w(1.).grow(1.).child(panel))
        .child(
            el().role("button")
                .key("add-device")
                .label("Add device")
                .size(44., 44.)
                .radius(22.)
                .fill(k.c.layer_02)
                .center()
                .child(icon(&QR_ICON, 21.).color(k.c.text_accent))
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.adding_host = true;
                    drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
                    tx.animated();
                }),
        )
}

fn waiting(s: &App, idx: usize) -> usize {
    if idx == s.active_host_idx {
        s.pending.iter().filter(|p| p.seconds_left > 0).count()
    } else {
        s.other_requests
            .get(&s.hosts[idx].node_id)
            .map_or(0, Vec::len)
    }
}

fn tile(s: &App, k: &rune_kit::Kit, idx: usize) -> El {
    let host = &s.hosts[idx];
    let active = idx == s.active_host_idx;
    let link = if active { s.link } else { host.link };
    let count = waiting(s, idx);
    let color = match link {
        Link::Offline { .. } => k.c.text_faint,
        Link::Direct { .. } => k.c.success.fg,
        Link::Relay => k.c.warning.fg,
    };
    let key = host.node_id.clone();
    let open = s.focus_device.as_ref() == Some(&key);
    let mut inner = col()
        .w_full()
        .gap(7.)
        .px(14.)
        .py(14.)
        .child(
            row()
                .center_y()
                .w_full()
                .gap(6.)
                .child(icon(&ic::SERVER, 18.).color(if active {
                    k.c.text_accent
                } else {
                    k.c.icon_muted
                }))
                .child(
                    text(if active {
                        "Selected"
                    } else if host.kind == HostKind::Sandbox {
                        "Sandbox"
                    } else {
                        "Computer"
                    })
                    .font(k.ty.small)
                    .color(k.c.text_muted)
                    .shrink()
                    .truncate(),
                )
                .child(el().grow(1.))
                .child(el().size(7., 7.).radius(4.).fill(color)),
        )
        .child(
            text(host.hostname.clone())
                .font(k.ty.body_medium)
                .color(k.c.text_base)
                .truncate_middle(),
        )
        .child(
            text(link.label())
                .font(k.ty.small)
                .color(k.c.text_muted)
                .truncate(),
        )
        .child(
            text(if count > 0 {
                format!("{count} waiting")
            } else {
                "No requests".into()
            })
            .font(k.ty.small_medium)
            .color(if count > 0 {
                k.c.text_accent
            } else {
                k.c.text_faint
            }),
        );
    if open {
        inner = inner.child(status::scene(s, &host.node_id, link, k)).child(
            text(format!(
                "Node  {}…",
                host.node_id.chars().take(16).collect::<String>()
            ))
            .font(k.ty.mono)
            .color(k.c.text_muted)
            .truncate(),
        );
    }
    let face = inner
        .role("button")
        .label(format!("{} details", host.hostname))
        .key(format!("device-{idx}"))
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.focus_device = if open { None } else { Some(key.clone()) };
            tx.animated();
        });
    let mut card = col()
        .w(1.)
        .grow(1.)
        .key(format!("device-card-{idx}"))
        .token_motion(k.motion.control)
        .child(face);
    if open {
        card = card.child(
            col().w_full().px(12.).pb(12.).child(
                Button::new(if active {
                    "View requests"
                } else {
                    "Switch to device"
                })
                .expanded(true)
                .variant(ButtonVariant::Submit)
                .control_size(ControlSize::Large)
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    if active {
                        s.devices_open = false;
                        s.feed_filter = FeedFilter::Approvals;
                    } else {
                        s.select_host(idx);
                    }
                    tx.animated();
                })
                .build(k).h(46.).radius(15.).w_full().max_w(276.).self_center(),
            ),
        );
    }
    theme::group(card)
}

pub(super) fn view(s: &App, k: &rune_kit::Kit) -> El {
    let gap = s.knobs.get(&theme::TILE_GAP);
    let mut body = col()
        .w_full()
        .gap(gap)
        .py(14.)
        .key("device-overview")
        .child(theme::glass(
            s,
            col().w_full().px(16.).py(12.).child(summary(s, k)),
            22.,
        ));
    let mut metrics = row().w_full().gap(gap);
    let waiting_count: usize = (0..s.hosts.len()).map(|i| waiting(s, i)).sum();
    for (i, (label, count)) in [("Waiting", waiting_count), ("Unread", s.unread_count())]
        .into_iter()
        .enumerate()
    {
        let mut number = k.ty.body_medium;
        number.size = 30.;
        number.line_height = 36.;
        metrics = metrics.child(theme::group(
            col()
                .w(1.)
                .grow(1.)
                .px(15.)
                .py(13.)
                .gap(3.)
                .role("button")
                .key(format!("metric-{i}"))
                .label(format!("{count} {label}"))
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .child(text(label).font(k.ty.ui_medium).color(k.c.text_muted))
                        .child(el().grow(1.))
                        .child(icon(&ic::CHEVRON_RIGHT, 14.).color(k.c.icon_faint)),
                )
                .child(
                    text(count.to_string())
                        .font(number)
                        .color(if i == 0 && count > 0 {
                            k.c.text_accent
                        } else {
                            k.c.text_base
                        }),
                )
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    s.devices_open = false;
                    s.feed_filter = if i == 0 {
                        FeedFilter::Approvals
                    } else {
                        FeedFilter::All
                    };
                    tx.animated();
                }),
        ));
    }
    body = body.child(metrics);
    let mut idx = 0;
    while idx < s.hosts.len() {
        let mut line = row().w_full().gap(gap).child(tile(s, k, idx));
        let expanded = |i: usize| s.focus_device.as_ref() == Some(&s.hosts[i].node_id);
        if idx + 1 < s.hosts.len() && !expanded(idx) && !expanded(idx + 1) {
            idx += 1;
            line = line.child(tile(s, k, idx));
        }
        body = body.child(line);
        idx += 1;
    }
    body = body.child(section_title("On this phone", k));
    let mut tools = row().w_full().gap(gap);
    for (i, (name, glyph, detail)) in [
        (
            "Terminals",
            &TERMINAL_ICON,
            format!(
                "{} workspace{}",
                1 + s.other_shells.len(),
                if s.other_shells.is_empty() { "" } else { "s" }
            ),
        ),
        (
            "Deadbolt",
            &ic::LOCK,
            if s.vault_unlocked {
                "Unlocked".to_owned()
            } else {
                "Locked".to_owned()
            },
        ),
    ]
    .into_iter()
    .enumerate()
    {
        tools = tools.child(theme::group(
            col()
                .w(1.)
                .grow(1.)
                .px(14.)
                .py(14.)
                .gap(6.)
                .key(format!("device-tool-{i}"))
                .role("button")
                .label(name)
                .child(icon(glyph, 20.).color(k.c.text_accent))
                .child(text(name).font(k.ty.ui_medium).color(k.c.text_base))
                .child(text(detail).font(k.ty.small).color(k.c.text_muted))
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    if i == 0 {
                        let target = s.shell.target;
                        s.open_quick_shell(target);
                        s.overview = true;
                    } else {
                        s.devices_open = false;
                        s.tab = Tab::Deadbolt;
                    }
                    tx.animated();
                }),
        ));
    }
    body = body.child(tools);
    #[cfg(feature = "design-lab")]
    {
        body = body.child(lab(s, k));
    }
    scroll_panel(body)
}

#[cfg(feature = "design-lab")]
pub(super) fn lab(s: &App, k: &rune_kit::Kit) -> El {
    let mut list = col().w_full().px(16.).py(10.).gap(9.).child(
        row()
            .w_full()
            .center_y()
            .child(icon(&ic::SLIDERS, 18.).color(k.c.text_accent))
            .child(
                text("  Design Lab")
                    .font(k.ty.ui_medium)
                    .color(k.c.text_base),
            )
            .child(el().grow(1.))
            .child(
                el().role("button")
                    .key("lab-reset")
                    .label("Reset controls")
                    .h(44.)
                    .px(6.)
                    .center()
                    .child(text("Reset").font(k.ty.ui_medium).color(k.c.text_accent))
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.knobs = Default::default();
                        tx.animated();
                    }),
            ),
    );
    for knob in [
        theme::BLUR,
        theme::TILE_GAP,
        theme::NAV_LIFT,
        theme::SLIDE_MS,
    ] {
        let value = s.knobs.get(&knob);
        list = list.child(
            rune_kit::Slider::new(format!("lab-{}", knob.name), value)
                .label(format!("{}   {:.0}", knob.name, value))
                .fill()
                .range(knob.min..=knob.max)
                .step(knob.step)
                .on_change(move |s: &mut App, v, _| s.knobs.set(&knob, v))
                .build(k),
        );
    }
    list = list.child(
        text("Preview changes last until you reload.")
            .font(k.ty.small)
            .color(k.c.text_muted)
            .wrap(),
    );
    theme::group(list)
}

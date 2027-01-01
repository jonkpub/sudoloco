//! The mobile-first view: four tabs over the obsidian token set, built from
//! `rune-kit` components skinned by [`crate::theme`].
//!
//! 390x844 (iPhone-shaped) with `cx.safe_area()` insets: a status header, a
//! scrolling tab panel, and a bottom `SegmentedControl` tab bar. The Phase 3
//! Live Peek sheet mounts as a `rune-kit` overlay while its stream is live.

use rune::{Cx, El, Icon, ScrollSpec, Tx, col, el, hairline, icon, row, text};
use rune_kit::{
    Badge, BadgeVariant, Button, ButtonVariant, Callout, ControlSize, ProgressCircle,
    Sheet, Switch, TextArea, TextInput,
};
use rune_theme_opencode::icons as ic;
use sudoloco_protocol::{AppRule, DecisionMethod, ScreenshotMode, StreamMode};

use crate::state::{
    self, App, ContextFetch, FeedFilter, FeedKind, HostKind, Link, PairTarget, PrefsPane, ShellLineKind,
    ShellTarget, Tab, VmGate,
};
use crate::theme;

/// Minimal terminal prompt mark (`>_`) for the Ghostty-style Quick Shell button.
static APP_TERMINAL: Icon = Icon {
    name: "terminal",
    view: 16.0,
    body: r#"<rect x="1.5" y="2.5" width="13" height="11" rx="2.2" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M4.5 6.2L7 8.5L4.5 10.8M8.2 10.8H11.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>"#,
};

/// Minimal QR corner mark for the Pairing CTA.
static QR_ICON: Icon = Icon {
    name: "qr-code",
    view: 16.0,
    body: r#"<path d="M2.5 2.5H6.5V6.5H2.5ZM9.5 2.5H13.5V6.5H9.5ZM2.5 9.5H6.5V13.5H2.5ZM9.5 9.5H11.5V11.5H9.5ZM11.5 11.5H13.5V13.5H11.5ZM9.5 13.5H10.5M13.5 9.5H12.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>"#,
};

static BRAND_ICON_PNG: &[u8] = include_bytes!("../web/icon-192x192.png");

/// Lazily decoded `sudoloco` brand mark (`icon-192x192.png`).
fn brand_icon() -> &'static rune::Image {
    static ICON: std::sync::OnceLock<(rune::ImageCache, rune::Image)> = std::sync::OnceLock::new();
    let (_, img) = ICON.get_or_init(|| {
        let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
        let img = cache.load(BRAND_ICON_PNG);
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = img.wait();
        }
        (cache, img)
    });
    img
}

#[cfg(feature = "alpha")]
pub mod alpha;
mod marks;
mod dashboard;
mod peek;
mod arrival;
mod notice;
mod safe;
mod pour;
mod secret;
mod vault;
use marks::{FACE_ID, TERMINAL_ICON};

/// The design viewport (iPhone 12/13/14 point size); the window scales around it.
#[cfg(test)]
const VIEW_W: f32 = 390.0;
#[cfg(test)]
const VIEW_H: f32 = 844.0;

pub fn view(s: &App, cx: &mut Cx<App>) -> El {
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    theme::SYSTEM_DARK.set(cx.system_dark());
    #[cfg(all(target_arch = "wasm32", site_preview))]
    crate::showcase::observe(s);
    let k = theme::kit();
    let [top, right, bottom, left] = cx.safe_area();


    let (vw,vh) = cx.window_size();
    let space = [vw-left-right,vh-top-bottom];
    if s.peek_close > 0. && !cx.is_reduced_motion() && !s.live_peek_sheet.is_open() {
        let stage = col().w_full().h_full().center().gap(12.);
        return rune_kit::root(peek::stage(stage,s,theme::terminal_kit(),false,space),vec![]);
    }
    if s.live_peek_sheet.is_open() {
        let tk = theme::terminal_kit();
        if s.peek_chooser {
            return rune_kit::root(peek_sources(s,tk,[top,right,bottom,left]), vec![]);
        }
        if s.stream.active && s.stream.frame_seq > 0 {
            return rune_kit::root(peek_viewer(s,tk,[vw,vh],[top,right,bottom,left]),vec![]);
        }
        let screen = col().w_full().h_full().fill(theme::c("#050608"))
            .pt(top+10.0).pb(bottom+12.0).pl(left+12.0).pr(right+12.0).gap(14.0)
            .child(el().h(44.).a11y_hidden())
            .child(live_peek_body(s, tk, cx.is_reduced_motion(), space))
            .child(live_peek_footer(s, tk))
            .child(el().absolute(0.,0.).size(vw,top+88.).inert().a11y_hidden()
                .gradient(theme::c("#050608"),theme::tint("#050608",0.68)))
            .child(row().key("header").pin(Some(left+12.),Some(top+10.),Some(right+12.),None).h(44.).center_y().gap(12.0)
                .child(back_button("peek-close","Close Live Peek",tk,App::stop_live_peek))
                .child(col().grow(1.0).shrink().gap(3.0)
                    .child(text("Live Peek").font(tk.ty.body_medium).color(tk.c.text_base))
                    .child(text(format!("{} · {}",s.peek_name(),stream_mode_label(s.stream.mode)))
                        .font(tk.ty.small).color(tk.c.text_muted).truncate()))
                .child(peek_source_button(s,tk)));
        let screen = if !cx.is_reduced_motion() && !s.stream.active && s.peek_time < 1.78 {
            screen.child(arrival::lids(s.peek_time,vw,vh))
        } else {screen};
        return rune_kit::root(screen, vec![]);
    }
    if s.shell_sheet.is_open() {
        return rune_kit::root(console_view(s, [top,right,bottom,left]), vec![]);
    }
    let body = match s.tab {
        Tab::Feed if s.devices_open => devices::view(s, k),
        Tab::Feed if s.tasks.detail_open() => dashboard::view(s, k),
        Tab::Feed => feed_view(s, k, vh - top, cx.is_reduced_motion()),
        Tab::Audit => audit_view(s, k),
        Tab::Deadbolt => deadbolt_view(s, k, cx.is_reduced_motion()),
        Tab::Settings => settings_view(s, k),
    };

    let header = header(s, k, space[0]);
    let tab_bar = tab_bar(s, k, [top, right, bottom, left]);

    // The tab pill is pinned out of flow over the panel, so the panel fills
    // the remaining height edge to edge and its content scrolls under glass.
    let mut frame = col()
        .key("app")
        .w_full()
        .h_full()
        .pt(10.0 + top)
        .pl(16.0 + left)
        .pr(16.0 + right)
        .linear_gradient(149.0, [
            (0.0,theme::c(theme::palette().sky[0])), (0.31,theme::c(theme::palette().sky[1])),
            (0.57,theme::c(theme::palette().sky[2])), (0.82,theme::c(theme::palette().sky[3])), (1.0,theme::c(theme::palette().sky[4]))])
        .child(header)
        .child(body)
        .child(tab_bar);
    if let Some(t) = &s.toast && !s.pair_sheet.is_open() {
        frame = frame.child(notice::floating(s, t, k, bottom, cx.is_reduced_motion()));
    }

    let mut overlays = Vec::<El>::new();

    // A single stop, measured in content points. Rune caps it above the keyboard.
    let inset = (bottom - cx.keyboard_inset()).max(0.);
    let panel = |source: &rune_kit::SheetState, index: usize, estimate: f32| {
        let mut state = source.clone();
        if source.is_dragging() { return state; }
        let h = match s.panel_heights[index] { 0. => estimate, h => h };
        let fraction = ((h + 28. + inset) / vh.max(1.)).clamp(0.15, 0.75);
        state.set_config((*source.config()).detents(&[rune_kit::SheetDetent::Medium])
            .medium_fraction(fraction).large_fraction(fraction));
        state
    };
    let measure = |content: El, index: usize| content.on_layout_tx(move |s: &mut App, [_,_,_,h], tx| {
        if h > 0. && (s.panel_heights[index] - h).abs() > 2. {
            s.panel_heights[index] = h;
            tx.instant();
        } else { tx.live_only(); }
    });
    let mut glass = k.clone();
    glass.c.layer_01 = theme::tint(theme::palette().card,0.92);
    glass.c.border_strong = k.c.text_accent;
    let motion = rune::Spring::new(0.32,0.);
    let hosts = panel(&s.host_switcher_sheet,0,95. + 136.*s.hosts.len() as f32);
    let host_body = col().key("host-content").w_full().px(16.).pb(14.).gap(12.)
        .child(text("Hosts & Sandboxes").font(k.ty.body_medium).color(k.c.text_base).self_center())
        .child(host_switcher_body(s,k));
    Sheet::new("host-switcher",&hosts).label("Hosts & Sandboxes").padding(0.)
        .grabber(true).motion(motion).child(measure(host_body,0))
        .bind(|s: &mut App| &mut s.host_switcher_sheet)
        .build(&glass,cx,&mut overlays);

    let pairing = s.dealing_pair();
    let pair = panel(&s.pair_sheet,1,if pairing {345.} else {240.});
    if pairing {
        glass.c.layer_01 = theme::tint(marks::FELT,0.87);
        glass.c.border_base = theme::c(marks::FELT);
        glass.c.border_strong = theme::c("#E7AC39");
    }
    let deal = if cx.is_reduced_motion() { App::DEAL_END } else { s.deal_time };
    let available = vh - cx.keyboard_inset();
    let mut content = pair_sheet_body(s, k, deal, bottom, available, vw, cx.is_reduced_motion());
    if !pairing { content = content.px(16.).pb(14.); }
    Sheet::new("pair-sheet",&pair).label(if pairing {s.pair_target.title()} else {"Setup"})
        .grabber(true).padding(0.).motion(motion).child(measure(content,1))
        .bind(|s: &mut App| &mut s.pair_sheet)
        .on_close_tx(|s: &mut App, tx: &mut Tx| {
            if !s.pairing_busy || s.pair_target != PairTarget::Host { s.clear_pair_form(); }
            tx.animated();
        })
        .build(&glass,cx,&mut overlays);

    rune_kit::root(frame, overlays)
}

/// The status header: wordmark, link pill, vault state.
fn header(s: &App, k: &rune_kit::Kit, width: f32) -> El {
    if s.tab == Tab::Feed && !s.devices_open && s.tasks.detail_open() { return dashboard::header(s,k); }
    let detail = s.tab == Tab::Settings && s.prefs_pane != PrefsPane::List;
    let mark = el()
        .key("brand-icon")
        .size(28.0, 28.0)
        .radius(7.0)
        .clip_rounded(7.0)
        .border(1.0, theme::c(theme::palette().hairline))
        .pixels_fit(brand_icon().pixels(), rune::SurfaceFit::Fill);
    let mut title = k.ty.body_medium;
    title.size = if detail && width < 370. {14.} else if detail {16.} else {19.};
    title.line_height = 25.0;
    title.weight = 650.0;
    let wordmark = text(match s.tab {
        Tab::Feed if s.devices_open => "Devices", Tab::Feed => "Activity", Tab::Audit => "Audit",
        Tab::Settings => match s.prefs_pane {
            PrefsPane::List => "Settings", PrefsPane::General => "General",
            PrefsPane::Notifications => "Notifications", PrefsPane::Hosts => "Hosts",
            PrefsPane::Privacy => "Privacy", PrefsPane::FaceId => "Face ID",
            PrefsPane::About => "About",
        }, Tab::Deadbolt => "Vault",
    }).font(title).color(k.c.text_base);

    let wordmark = if detail {wordmark.key("prefs-header")} else {wordmark};
    let mark = if detail {
        back_button("prefs-back","Back to Settings",k,|s| s.prefs_pane=PrefsPane::List)
    } else if s.devices_open && s.tab == Tab::Feed {
        back_button("back-activity", "Back to Activity", k, |s| s.devices_open=false)
    } else {mark};
    let link = host_switcher_pill(s, k, detail && width < 370.);

    let shell_btn = el().role("button").label("Quick Shell").center().size(44.,44.).press_scale(0.88)
        .child(icon(&TERMINAL_ICON,19.0).color(k.c.text_base))
        .on_press(|s: &mut App, tx: &mut Tx| {
            let target = match s.hosts.get(s.active_host_idx).map(|h| h.kind) {
                Some(HostKind::Sandbox) => ShellTarget::EdgeSandbox,
                _ => ShellTarget::HostIroh,
            };
            s.open_quick_shell(target);
            tx.instant();
        })
        .key("shell-header");

    // Phase 3: peek at the host's screen from anywhere — the stream rides the
    // same direct iroh connection as approvals.
    let live_peek = el().role("button").label("Live Peek").center().size(44.,44.).press_scale(0.88)
        .child(icon(&marks::EYES,19.0).color(k.c.text_base))
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.open_live_peek();
            tx.instant();
        })
        .key("live-peek-header");

    row()
        .key("header")
        .role("banner")
        .w_full()
        .gap(6.0)
        .center_y()
        .child(mark)
        .child(wordmark)
        .child(el().grow(1.0))
        .child(link)
        .child(theme::glass(s,row().center_y().child(shell_btn)
            .child(el().size(1.0,16.0).fill(theme::tint("#645235",0.14))).child(live_peek), 21.0))
}

/// Clickable Rex-inspired Host Switcher + Direct P2P latency pill.
fn host_switcher_pill(s: &App, k: &rune_kit::Kit, compact: bool) -> El {
    // The mesh passkey and a direct physical-host link are independent.
    let mesh_only = s.tasks.available && s.hosts.is_empty();
    let (name, dot, label) = if mesh_only {
        let paired = s.tasks.enrolled;
        let live = s.tasks.connected && !s.tasks.stale && !s.tasks.paused;
        let dot = if live { k.c.success.fg } else { k.c.icon_muted };
        let name = if paired { "Paired" } else { "Hosts" };
        (name.to_owned(), dot, format!("{name} · Manage physical hosts"))
    } else {
        let dot = match s.link {
            Link::Direct { .. } => k.c.success.fg,
            Link::Relay => k.c.warning.fg,
            Link::Offline { .. } => k.c.danger.fg,
        };
        let name = s.host.hostname.clone();
        let label = format!("Switch host ({} · {})", name, s.link.label());
        (name, dot, label)
    };
    let button = row().shrink()
        .key("link-pill")
        .role("button")
        .label(label)
        .h(44.)
        .px(8.0)

        .center()
        .gap(5.0)
        .on_press(|s: &mut App, tx: &mut Tx| {
            drop(s.host_switcher_sheet.open_at(rune_kit::SheetDetent::Medium));
            tx.animated();
        })
        .child(el().size(6.0, 6.0).radius(3.0).fill(dot));
    let button = if compact { button.w(44.) } else {
        button.child(text(name).font(k.ty.small_medium).color(k.c.text_base).shrink().truncate_middle())
    };
    theme::glass(s,button,22.).border_gradient(1.,rune::Color{a:0.48,..dot},rune::Color{a:0.14,..dot})
}

fn host_switcher_body(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(10.0);
    if s.tasks.available && s.hosts.is_empty() {
        body = body.child(text("Pair a physical host for Quick Shell and Live Peek. Open Machine in Activity for temporary Linux.")
            .font(k.ty.small).color(k.c.text_muted).w_full().wrap());
    }
    for (idx, h) in s.hosts.iter().enumerate() {
        let active = idx == s.active_host_idx;
        let kind_label = match h.kind {
            HostKind::Physical => "Physical",
            HostKind::Sandbox => "Unkernel Sandbox",
        };
        let link = if active { s.link } else { h.link };
        let dot = match link {
            Link::Direct { .. } => k.c.success.fg,
            Link::Relay => k.c.warning.fg,
            Link::Offline { .. } => k.c.danger.fg,
        };
        let node_short: String = h.node_id.chars().take(12).collect();
        let entry = col()
            .key(format!("host-row-{}", h.host_id))
            .role("button")
            .label(format!("Select {}", h.hostname))
            .w_full()
            .gap(4.0)
            .px(7.0)
            .py(7.0)
            .radius(15.0)
            .fill(if active { k.c.layer_02 } else { k.c.layer_01 })
            .border(1.0, if active { k.c.border_active } else { theme::c(theme::palette().hairline) })
            .on_press(move |s: &mut App, tx: &mut Tx| {
                s.select_host(idx);
                tx.instant();
            })
            .clip_rounded(15.0)
            .child(status::scene(s, &h.node_id, link, k))
            .child(row().w_full().px(4.).center_y().gap(6.)
                .child(text(h.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base).w(1.).grow(1.).shrink().truncate_middle())
                .child(Badge::new(kind_label).variant(if h.kind == HostKind::Sandbox {
                    BadgeVariant::Warning
                } else { BadgeVariant::Neutral }).build(k)))
            .child(row().w_full().px(4.).center_y().gap(6.)
                .child(text(format!("{node_short}…")).font(k.ty.small).color(k.c.text_muted).w(1.).grow(1.).shrink().truncate_middle())
                .child(el().size(7.,7.).radius(4.).fill(dot))
                .child(text(link.label()).font(k.ty.small).color(k.c.text_muted)));

        body = body.child(entry);
    }
    body.child(
        row()
            .w_full()
            .gap(8.0)
            .child(
                Button::new("Pair via QR")
                    .variant(ButtonVariant::Submit)
                    .control_size(ControlSize::Regular)
                    .icon(&marks::KINGS)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        drop(s.host_switcher_sheet.close());
                        s.adding_host = true;
                        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
                        tx.animated();
                    })
                    .build(k)
                    .grow(1.0)
                    .h(48.).radius(15.).key("pair-qr-cta"),
            )
            .child(
                Button::new("Quick Shell")
                    .variant(ButtonVariant::Contrast)
                    .control_size(ControlSize::Regular)
                    .icon(&TERMINAL_ICON)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        let target = match s.hosts.get(s.active_host_idx).map(|h| h.kind) {
                            Some(HostKind::Sandbox) => ShellTarget::EdgeSandbox,
                            _ => ShellTarget::HostIroh,
                        };
                        s.open_quick_shell(target);
                        tx.instant();
                    })
                    .build(k)
                    .h(48.).radius(15.).key("switcher-shell-cta"),
            ),
    )
}

fn round_control(id: &str, label: &str, glyph: &'static Icon, action: impl Fn(&mut App) + 'static) -> El {
    el().key(id).role("button").label(label).size(44.,44.).radius(22.)
        .gradient(theme::c("#2D323C"),theme::c("#20242C"))
        .border_gradient(1.0,theme::c("#464C58"),theme::c("#30343D")).center()
        .child(icon(glyph,19.0).color(theme::c("#F4F6FB")))
        .on_press(move |s: &mut App, tx: &mut Tx| { action(s); tx.instant(); })
}

fn ink(kind: ShellLineKind) -> rune::Color {
    theme::c(match kind {
        ShellLineKind::Prompt => "#83C7FF", ShellLineKind::DiffAdd => "#86E4A3",
        ShellLineKind::DiffDel => "#FF9B9B", ShellLineKind::Stderr => "#FFBF82",
        ShellLineKind::Meta => "#939FAF", ShellLineKind::Stdout => "#E0E5ED",
    })
}

fn console_name(sh: &state::ShellState) -> &str {
    sh.lines.iter().rev().find(|l| l.kind == ShellLineKind::Prompt)
        .map(|l| l.text.trim_start_matches("$ ")).unwrap_or(match sh.target {
            ShellTarget::HostIroh => "Terminal", ShellTarget::EdgeSandbox => "Sandbox check",
        })
}

fn console_view(s: &App, safe: [f32;4]) -> El {
    let [top,right,bottom,left] = safe;
    let k = theme::terminal_kit();
    let sh = &s.shell;
    let local = sh.target == ShellTarget::HostIroh;
    let locked = local && (s.view_only || !s.link.is_direct());
    let white = theme::c("#F5F6F9");
    let muted = theme::c("#A2ACBB");
    let mut page = col().w_full().h_full().pt(top+10.0).pb(bottom+10.0).pl(left+14.0).pr(right+14.0)
        .fill(theme::c(if s.overview { "#050608" } else { "#0D1016" })).gap(16.0);
    let header = row().w_full().center_y().gap(10.0).key("header")
        .child(round_control("console-close", "Back to activity", &ic::CLOSE, App::close_quick_shell))
        .child(el().size(31.0,31.0).radius(9.0).fill(theme::c("#28241E"))
            .center().child(marks::pop(&TERMINAL_ICON,23.,theme::c("#F5EDDA"))))
        .child(col().grow(1.0).shrink().gap(2.0)
            .child(text(if s.overview { "Terminals" } else { console_name(sh) }.to_owned())
                .font(k.ty.body_medium).color(white).truncate())
            .child(text(if local || s.overview { s.host.hostname.clone() } else { "Sandbox".into() })
                .font(k.ty.small).color(muted).truncate()))
        .child(round_control("console-grid", "Toggle terminal overview", if s.overview { &ic::CHEVRON_LEFT } else { &ic::DOT_GRID },
            |s| s.overview = !s.overview));
    page = page.child(header);
    if s.overview {
        let mut grid = col().w_full().gap(18.0);
        let mut tiles = Vec::new();
        for (i, session) in std::iter::once(sh).chain(s.other_shells.iter()).enumerate() {
            let mut font = k.ty.mono;
            font.size = 10.0;
            font.line_height = 14.0;
            let mut preview = col().w_full().h(176.0).clip_rounded(21.0).radius(21.0)
                .fill(theme::c("#11151D")).border(if i == 0 { 2.0 } else { 1.0 },
                    if i == 0 { white } else { theme::c("#272D38") }).px(11.0).py(14.0).gap(3.0);
            for line in session.lines.iter().rev().take(8).collect::<Vec<_>>().into_iter().rev() {
                preview = preview.child(text(line.text.clone()).font(font).color(ink(line.kind)).truncate());
            }
            if session.lines.is_empty() { preview = preview.child(text("$ ▏").font(font).color(muted)); }
            let subtitle = match session.target {
                ShellTarget::HostIroh => "Computer",
                ShellTarget::EdgeSandbox => "Sandbox",
            };
            tiles.push(col().key(format!("console-{i}")).role("button").label(format!("Open terminal {}",i+1))
                .grow(1.0).w(1.0).gap(7.0).child(preview)
                .child(row().w_full().gap(6.0).center_y()
                    .child(icon(&TERMINAL_ICON,16.0).color(if session.running { theme::c("#75EBAD") } else { muted }))
                    .child(text(console_name(session).to_owned()).font(k.ty.ui_medium).color(white).shrink().truncate()))
                .child(text(subtitle).font(k.ty.small).color(muted))
                .on_press(move |s: &mut App, tx: &mut Tx| { if i == 0 { s.overview = false; } else { s.switch_console(i-1); } tx.instant(); }));
        }
        let mut iter = tiles.into_iter();
        while let Some(tile) = iter.next() {
            grid = grid.child(row().w_full().gap(12.0).child(tile).child(iter.next().unwrap_or_else(|| el().w(1.0).grow(1.0))));
        }
        page = page.child(col().w_full().grow(1.0).shrink().scroll(ScrollSpec { stick_bottom:false }).child(grid));
        let mut bar = row().w_full().center().gap(12.0);
        if s.other_shells.len() < 5 {
            for (name,target) in [("New terminal",ShellTarget::HostIroh),("New check",ShellTarget::EdgeSandbox)] {
                if target == ShellTarget::HostIroh && s.view_only { continue; }
                bar = bar.child(el().role("button").label(name).px(14.0).h(44.0).radius(22.0)
                    .fill(theme::c("#252B36")).center().child(text(name).font(k.ty.ui_medium).color(white))
                    .on_press(move |s: &mut App, tx: &mut Tx| { s.new_console(target); tx.instant(); }));
            }
        }
        return page.child(bar);
    }
    let mut lines = col().key("shell-terminal").w_full().gap(7.0).py(6.0);
    if locked {
        lines = lines.child(text(if s.view_only { "This computer is in view-only mode." } else { "Computer offline" })
            .font(k.ty.body_medium).color(white).wrap())
            .child(text("Use Sandbox to check a command without running it on your computer.")
                .font(k.ty.ui).color(muted).wrap());
    } else if !local {
        lines = lines.child(text("Commands may run in a remote sandbox. Keep secrets out of your input.").font(k.ty.ui).color(muted).wrap());
    } else if sh.lines.is_empty() {
        lines = lines.child(el().w_full().center().py(8.).child(marks::pop(&TERMINAL_ICON,60.,theme::c("#E8B649"))))
            .child(text("Run a command on this computer").font(k.ty.ui).color(muted));
    }
    for line in &sh.lines {
        let mut item = text(line.text.clone()).font(k.ty.mono).color(ink(line.kind)).wrap();
        if line.kind == ShellLineKind::Prompt { item = item.pt(10.0); }
        lines = lines.child(item);
    }
    page = page.child(col().grow(1.0).shrink().w_full()
        .on_layout_tx(|s:&mut App, [_,_,w,h], tx| { s.resize_terminal(w,h); tx.live_only(); })
        .scroll(ScrollSpec { stick_bottom:true }).child(lines));
    if !locked {
        let mut actions = row().w_full().center_y().gap(9.0);
        if sh.running {
            if sh.interactive {
                actions = actions.child(TextInput::new(&sh.input).placeholder("Terminal input")
                    .on_edit(|s: &mut App| &mut s.shell.input)
                    .on_submit(|s:&mut App, tx:&mut Tx| { s.send_terminal(None); tx.instant(); })
                    .width(None).build(k).key("terminal-input").grow(1.0).shrink())
                    .child(round_control("terminal-send","Send line",&ic::ARROW_UP, |s| s.send_terminal(None)));
            } else {
                actions = actions.child(text("Running…").font(k.ty.mono).color(muted).grow(1.0));
            }
            if local {
                actions = actions.child(round_control("console-stop","Stop command",&ic::STOP,|s| {
                    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                    if let (Some(net),Some(id)) = (s.net.clone(),s.shell.session_id.clone()) {
                        if crate::net_wasm::shell_close(net,id.clone()) {
                            s.push_shell_output("Waiting for the host to stop the command…".into(), None);
                        } else {
                            s.unconfirmed_session(&id, "Stop unconfirmed. Check the computer.");
                        }
                        return;
                    }
                    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
                    s.push_shell_output("Stopped".into(),Some(130));
                }));
            }
        } else {
            actions = actions.child(TextInput::new(&sh.input).placeholder(if local { "$  Command" } else { "$  Check command" })
                .on_edit(|s: &mut App| &mut s.shell.input)
                .on_submit(|s: &mut App, tx: &mut Tx| { s.run_shell_command(); tx.instant(); })
                .width(None).build(k).key("shell-cmd-input").grow(1.0).shrink())
                .child(round_control("shell-run-btn",if local { "Run" } else { "Check" },&ic::ARROW_UP,App::run_shell_command));
        }
        page = page.child(actions);
    }
    let mut controls = row().w_full().center().gap(8.0);
    for (target,label) in [(ShellTarget::HostIroh,"Computer"),(ShellTarget::EdgeSandbox,"Sandbox")] {
        controls = controls.child(el().role("button").label(label).h(40.0).radius(20.0).px(11.0).center()
            .fill(theme::c(if sh.target == target { "#343C49" } else { "#181D26" }))
            .child(text(label).font(k.ty.small_medium).color(if sh.target == target { white } else { muted }))
            .on_press(move |s: &mut App, tx: &mut Tx| { s.set_shell_target(target); tx.instant(); }));
    }
    if local && !locked {
        if sh.interactive {
            for (caption, code) in [("Ctrl-C", 3), ("EOF", 4)] {
                controls = controls.child(el().role("button").label(caption).h(44.).px(5.).center()
                    .child(text(caption).font(k.ty.mono).color(white))
                    .on_press(move |s:&mut App,tx:&mut Tx| {s.send_terminal(Some(code));tx.instant();}));
            }
        } else if !sh.running {
            controls = controls.child(el().role("button").label("Start interactive shell")
                .key("terminal-open").h(44.).px(5.).center()
                .child(text("Start shell").font(k.ty.small_medium).color(white))
                .on_press(|s:&mut App,tx:&mut Tx| {s.start_terminal();tx.instant();}));
        }
    }
    if !sh.running {
        controls = controls.child(round_control("console-remove","Close this terminal",&ic::TRASH,|s| {
            if let Some(next) = s.other_shells.pop() { s.shell = next; }
            else { s.shell.lines.clear(); s.shell.last_exit = None; s.shell.input.text.clear(); }
        }));
    }
    page.child(controls)
}

fn pair_action(s: &App, k: &rune_kit::Kit, size: ControlSize) -> El {
    let paste = s.pair_input.text.trim().is_empty();
    Button::new(if paste { "Paste" } else { "Connect" })
        .disabled(s.pairing_busy)
        .variant(ButtonVariant::Neutral)
        .control_size(size)
        .expanded(true)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            // Keep the displayed action authoritative if a clipboard read just finished.
            if s.pairing_busy || paste != s.pair_input.text.trim().is_empty() { return; }
            if paste { s.paste_pair_input(tx); } else { s.pair_from_input(); }
            tx.blur();
            tx.instant();
        })
        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
        .key("pair-submit-btn")
}

/// Guided two-step phone onboarding sheet:
/// Rex-inspired, native iOS **one-step-at-a-time** onboarding sheet.
/// Only the single next incomplete step is presented — once a step is done,
/// it disappears completely so it never clogs the interface.
fn pair_waiting(s: &App) -> bool {
    if s.pairing.is_none() {
        return false;
    }
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    {
        s.pairing_busy || s.cancel_pairing.is_some()
    }
    #[cfg(not(all(target_arch = "wasm32", not(site_preview))))]
    {
        s.pairing_busy
    }
}

fn can_cancel_pairing(s: &App) -> bool {
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    {
        s.cancel_pairing.is_some()
    }
    #[cfg(not(all(target_arch = "wasm32", not(site_preview))))]
    {
        let _ = s;
        false
    }
}

fn pair_wait_detail(s: &App) -> &'static str {
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    {
        if s.cancel_pairing.is_some() {
            "Confirm on your computer"
        } else {
            "Finish the passkey prompt to connect"
        }
    }
    #[cfg(not(all(target_arch = "wasm32", not(site_preview))))]
    {
        let _ = s;
        "Confirm on your computer"
    }
}

fn pair_sheet_body(s: &App, k: &rune_kit::Kit, deal: f32, bottom: f32, available: f32, width: f32, reduced: bool) -> El {
    let compact = available < 540.;
    let mut body = col().key("pair-sheet-body").w_full().gap(10.).py(6.0).items_center();

    if s.dealing_pair() {
        if compact {
            body = body.gap(4.).py(0.);
        }
        body = body.px(16.).pb(if compact { 6. } else { 16. })
            .child(text(if cfg!(feature = "alpha") { "Scan or paste the host code" } else { s.pair_target.title() })
                .font(k.ty.body_medium).color(k.c.text_base));
    }
    if let Some(t) = &s.toast && !t.text.starts_with("Reconnecting") {
        body = body.child(text(t.text.clone()).font(k.ty.small).color(k.c.text_muted).align(rune::Align::Center).wrap());
    }
    // Compact centered hero mark + step pill.
    let step_badge = if !s.in_pwa_pair_stage() {
        "Step 1 of 4"
    } else if s.dealing_pair() {
        "Step 2 of 4"
    } else if s.device_invite.is_some() {
        "Device access"
    } else if !s.passkey_enrolled || s.pairing.is_some() {
        if cfg!(feature = "alpha") { "Confirm the host" } else { "Step 3 of 4" }
    } else if !s.push_subscribed && !s.skip_alerts {
        "Step 4 of 4"
    } else {
        "Ready"
    };

    if step_badge != "Step 2 of 4" {
        body = body.child(Badge::new(step_badge).variant(BadgeVariant::Neutral).build(k));
    }

    // Step 1: Browser Tab -> Add to Home Screen (only shown until installed).
    if !s.in_pwa_pair_stage() {
        let step = if s.pairing.is_some() {
            col()
                .key("install-pwa-guide")
                .w_full()
                .gap(9.).items_center()
                .child(
                    text("Pairing Link Ready")
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .align(rune::Align::Center).wrap(),
                )
                .child(
                    text("We received your Mac's pairing link. You can Add to Home Screen afterwards for push alerts.")
                        .font(k.ty.small)
                        .color(k.c.text_muted)
                        .align(rune::Align::Center).wrap(),
                )
                .child(
                    Button::new("Pairing Link Ready · Continue with Face ID")
                        .variant(ButtonVariant::Submit)
                        .control_size(ControlSize::Regular)
                        .icon(&FACE_ID)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.continue_in_browser();
                            tx.instant();
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("browser-continue-btn"),
                )
                .child(
                    Button::new("I've Added It · Continue")
                        .variant(ButtonVariant::Ghost)
                        .control_size(ControlSize::Small)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.refresh_pwa_status();
                            tx.instant();
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("pwa-recheck-btn"),
                )
        } else {
            col()
                .key("install-pwa-guide")
                .w_full()
                .gap(9.).items_center()
                .child(
                    text("Add sudoloco to Home Screen")
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .align(rune::Align::Center).wrap(),
                )
                .child(
                    text("Tap Share (↑) → Add to Home Screen in Safari to enable Face ID and push badges.")
                        .font(k.ty.small)
                        .color(k.c.text_muted)
                        .align(rune::Align::Center).wrap(),
                )
                .child(
                    Button::new("I've Added It · Continue")
                        .variant(ButtonVariant::Contrast)
                        .control_size(ControlSize::Regular)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.refresh_pwa_status();
                            tx.instant();
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("pwa-recheck-btn"),
                )
                .child(
                    Button::new("Continue in Browser")
                        .variant(ButtonVariant::Ghost)
                        .control_size(ControlSize::Small)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.continue_in_browser();
                            tx.instant();
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("browser-continue-btn"),
                )
        };
        return body.child(card(step, k));
    }

    // Step 2: Connect to Remote Host (only shown until a host is paired).
    if s.dealing_pair() {
        let mesh = s.pair_target != PairTarget::Host;
        let placeholder = if cfg!(feature = "alpha") { "Or paste the pairing JSON" }
            else if mesh { "Or paste the one-time code" } else { "Or paste the pairing link" };
        let field = TextInput::new(&s.pair_input).placeholder(placeholder).label(placeholder);
        let field = if s.tasks.available || cfg!(feature = "alpha") { field.secure().spellcheck(false) } else { field };
        let paste = field
            .on_edit_opt(|s: &mut App| (!s.pairing_busy).then_some(&mut s.pair_input))
            .on_submit(|_: &mut App, tx: &mut Tx| tx.blur())
            .width(None)
            .build(k)
            .h(44.).radius(14.).max_w(294.).self_center().key("pair-url-input")
            .w_full();
        let submit = pair_action(s, k, ControlSize::Regular);
        // The landscape software keyboard can leave less than 160 pt visible.
        if available < 365. && width >= 540. {
            return col().w_full().px(16.).py(4.).child(
                col().key("pair-sheet-body").w_full().child(
                    row().key("pair-host-step").w_full().gap(8.).center_y()
                        .child(paste.w(1.).grow(1.))
                        .child(submit.w(166.))
                )
            );
        }
        let mut step = col().key("pair-host-step").w_full()
            .gap(if compact { 5. } else { 9. }).items_center();
        if mesh && s.network_pairing {
            step = step.child(
                Button::new(if s.pairing_busy { "Connecting…" } else { "Pair on this network" })
                    .variant(ButtonVariant::Neutral)
                    .disabled(s.pairing_busy)
                    .control_size(ControlSize::Regular)
                    .expanded(true)
                    .on_press(|_s: &mut App, tx: &mut Tx| {
                        tx.blur();
                        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                        _s.pair_on_network();
                        tx.instant();
                    })
                    .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                    .key("pair-network-btn"),
            );
        } else if !mesh || s.toast.is_none() {
            let hint = if cfg!(feature = "alpha") { "Run loco pair in your Mac or Linux terminal. Keep it open to compare the fingerprint." }
                else if mesh { "Use the invitation from your private pairing page." }
                else { "Run loco qr on your computer.\nFor a system install, use sudo loco qr." };
            step = step.child(text(hint).font(k.ty.small).color(k.c.text_muted)
                .align(rune::Align::Center).wrap());
        }
        let step = step.child(
                Button::new("Pair via QR Code")
                    .disabled(s.pairing_busy)
                    .variant(ButtonVariant::Contrast)
                    .control_size(ControlSize::Regular)
                    .icon(&QR_ICON)
                    .expanded(true)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.scan_qr(s.pair_origin);
                        tx.instant();
                    })
                    .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                    .key("pair-scan-btn"),
            )
            .child(paste)
            .child(submit);
        return col().w_full().gap(4.)
            .child(el().pin(Some(0.), Some(0.), Some(0.), Some(-bottom))
                .fill(theme::tint(theme::palette().card,0.86)).inert().a11y_hidden())
            .child(marks::pocket(deal).h(if compact { 86. } else { 101. }))
            .child(body.child(step));
    }

    // Step 3: Enroll Face ID Passkey (only shown until enrolled).
    if !s.passkey_enrolled || s.pairing.is_some() || s.device_invite.is_some() {
        let waiting = pair_waiting(s);
        let can_cancel = can_cancel_pairing(s);
        let mut step = col()
            .key("enroll-faceid-step")
            .w_full()
            .gap(9.).items_center();
        let passkey_btn = if can_cancel {
            Button::new(s.pairing_label())
                .variant(ButtonVariant::GhostMuted)
                .control_size(ControlSize::Regular)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.enroll_passkey();
                    tx.instant();
                })
                .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                .key("enroll-passkey-btn")
        } else {
            Button::new(s.pairing_label())
                .variant(ButtonVariant::Contrast)
                .control_size(ControlSize::Regular)
                .icon(&FACE_ID)
                .disabled(s.pairing_busy)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    if s.pairing_busy { return; }
                    s.enroll_passkey();
                    tx.instant();
                })
                .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                .key("enroll-passkey-btn")
        };
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(fingerprint) = &s.pair_fingerprint {
            step = step.child(text("Compare with your computer")
                .font(k.ty.ui_medium).color(k.c.text_base).align(rune::Align::Center).wrap());
            let mut lines = col().gap(2.).items_center();
            // Match the four rows in the Mac confirmation card.
            for row in fingerprint.as_bytes().chunks(16) {
                let groups = row.chunks(4).map(String::from_utf8_lossy).collect::<Vec<_>>();
                lines = lines.child(text(groups.join(" ")).font(k.ty.mono).color(k.c.text_base));
            }
            step = step.child(lines)
                .child(text("Confirm on your computer only if every group matches.")
                    .font(k.ty.small).color(k.c.text_muted).align(rune::Align::Center).wrap())
                .child(passkey_btn);
            return body.child(card(step, k));
        }
        if waiting {
            step = step.child(pour::connecting(
                k,
                reduced,
                "Pouring a connection…",
                pair_wait_detail(s),
            ));
        }
        step = step
            .child(
                text(if waiting { "Connecting to host" } else { "Protect with a passkey" })
                    .font(k.ty.ui_medium)
                    .color(k.c.text_base)
                    .align(rune::Align::Center).wrap(),
            )
            .child(
                text(if s.device_invite.is_some() {
                    "This passkey lets you review all workflows in Activity and use the terminal and files on a temporary Linux machine. You'll confirm each approval with your passkey.".into()
                } else if let Some(info) = &s.pairing {
                    if cfg!(feature = "alpha") {
                        let rows = info.node_id.as_bytes().chunks(16).map(String::from_utf8_lossy).collect::<Vec<_>>();
                        format!("Compare the host NodeID with your terminal:\n{}", rows.join("\n"))
                    } else {
                        format!("Confirm host {}… with your passkey. Only continue if you requested this pairing.", info.node_id.chars().take(12).collect::<String>())
                    }
                } else { "Use your passkey to approve requests and unlock Deadbolt.".into() })
                    .font(k.ty.small)
                    .color(k.c.text_muted)
                    .align(rune::Align::Center).wrap(),
            )
            .child(passkey_btn);
        if !waiting && !s.pairing_busy && s.pairing.is_some() {
            step = step.child(
                Button::new("Scan a different QR")
                    .variant(ButtonVariant::GhostMuted)
                    .control_size(ControlSize::Small)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        #[cfg(all(target_arch = "wasm32", site_preview))]
                        let _ = crate::showcase::setup_action(s, "rescan");
                        s.pairing = None;
                        s.toast = None;
                        tx.instant();
                    })
                    .build(k)
                    .key("pair-different-qr-btn"),
            );
        }
        return body.child(card(step, k));
    }

    // Step 4: Enable Instant Approval Alerts (only shown until subscribed).
    if !s.push_subscribed && !s.skip_alerts {
        let waiting_host = !s.hosts.is_empty() && matches!(s.link, Link::Offline { .. });
        let push_label = if s.push_busy {
            "Enabling…"
        } else if waiting_host {
            "Connecting to host…"
        } else {
            "Enable Notifications"
        };
        let push_disabled = s.push_busy || waiting_host;
        let skip_btn = |primary: bool| {
            let btn = Button::new("Continue without alerts")
                .variant(if primary { ButtonVariant::Contrast } else { ButtonVariant::GhostMuted })
                .control_size(if primary { ControlSize::Regular } else { ControlSize::Small })
                .disabled(s.push_busy)
                .expanded(primary)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.skip_alerts = true;
                    s.toast = None;
                    drop(s.pair_sheet.close());
                    tx.haptic(rune::Haptic::Selection);
                    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                    crate::bridge::selection_tick();
                    tx.animated();
                })
                .build(k);
            if primary {
                btn.h(46.).radius(15.).w_full().max_w(294.).self_center().key("skip-alerts-btn")
            } else {
                btn.key("skip-alerts-btn")
            }
        };
        let mut step = col()
            .key("enable-alerts-step")
            .w_full()
            .gap(9.).items_center()
            .child(
                text("Turn On Approval Alerts")
                    .font(k.ty.ui_medium)
                    .color(k.c.text_base)
                    .align(rune::Align::Center).wrap(),
            );
        if s.notification_status == "denied" {
            step = step
                .child(
                    Callout::warning()
                        .title("Notifications blocked")
                        .description("Notifications are blocked. Open iOS Settings → Notifications → SudoLoco → Allow Notifications.")
                        .build(k)
                        .key("push-denied-callout"),
                )
                .child(
                    Button::new("Re-check")
                        .variant(ButtonVariant::Contrast)
                        .control_size(ControlSize::Regular)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.refresh_notification_status();
                            tx.instant();
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("push-recheck-btn"),
                )
                .child(skip_btn(false));
        } else if s.notification_status == "needs-homescreen" {
            step = step
                .child(
                    Callout::warning()
                        .title("Add to Home Screen")
                        .description("Add SudoLoco to your Home Screen (Share ↑ → Add to Home Screen) to receive push alerts.")
                        .build(k)
                        .key("push-homescreen-callout"),
                )
                .child(skip_btn(true))
                .child(
                    Button::new("Re-check")
                        .variant(ButtonVariant::GhostMuted)
                        .control_size(ControlSize::Small)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.refresh_notification_status();
                            tx.instant();
                        })
                        .build(k)
                        .key("push-recheck-btn"),
                );
        } else {
            step = step
                .child(
                    text("Get instant blind push wakes and Home Screen badges whenever a host needs your approval.")
                        .font(k.ty.small)
                        .color(k.c.text_muted)
                        .align(rune::Align::Center).wrap(),
                )
                .child(
                    Button::new(push_label)
                        .variant(ButtonVariant::Contrast)
                        .control_size(ControlSize::Regular)
                        .disabled(push_disabled)
                        .expanded(true)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            if s.push_busy { return; }
                            s.enable_push_notifications();
                            if !s.pair_sheet.is_open() {
                                tx.haptic(rune::Haptic::Selection);
                                tx.animated();
                            } else {
                                tx.instant();
                            }
                        })
                        .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                        .key("enable-push-btn"),
                )
                .child(skip_btn(false));
        }
        return body.child(card(step, k));
    }

    // All steps complete — clean, calm summary + single Pair Another Host action.
    let paste = TextInput::new(&s.pair_input)
        .placeholder("Paste #/pair?node=… link to add another host")
        .on_edit(|s: &mut App| &mut s.pair_input)
        .width(None)
        .build(k)
        .h(44.).radius(14.).max_w(294.).self_center().key("pair-url-input")
        .w_full();
    let ready = col()
        .key("pair-ready-step")
        .w_full()
        .gap(9.).items_center()
        .child(
            text("Connected & Protected")
                .font(k.ty.ui_medium)
                .color(k.c.text_base)
                .align(rune::Align::Center).wrap(),
        )
        .child(
            text(format!(
                "{} paired · Passkey enrolled · Alerts {}",
                s.hosts.len(), if s.push_subscribed { "active" } else { "off" }
            ))
            .font(k.ty.small)
            .color(k.c.text_muted)
            .align(rune::Align::Center).wrap(),
        )
        .child(
            Button::new("Done")
                .variant(ButtonVariant::Contrast)
                .control_size(ControlSize::Regular)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.toast = None;
                    drop(s.pair_sheet.close());
                    tx.haptic(rune::Haptic::Selection);
                    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                    crate::bridge::selection_tick();
                    tx.animated();
                })
                .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                .key("pair-done-btn"),
        )
        .child(
            Button::new("Pair Another Host via QR")
                .variant(ButtonVariant::Neutral)
                .control_size(ControlSize::Regular)
                .icon(&QR_ICON)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.scan_qr([0.; 2]);
                    tx.instant();
                })
                .build(k).h(46.).radius(15.).w_full().max_w(294.).self_center()
                .key("pair-scan-btn"),
        )
        .child(paste)
        .child(pair_action(s, k, ControlSize::Small));
    body.child(card(ready, k))
}

fn segment_weight(position:f32,index:usize)->f32 {
    let x=(1.-(position-index as f32).abs()).clamp(0.,1.);
    x*x*(3.-2.*x)
}

/// One moving thumb per bar. Keep the current page mounted during a scrub.
fn sliding_bar(
    s: &App, k: &rune_kit::Kit, id: &str, label: &str, selected: usize,
    items: &[(&str, &str, Option<&'static Icon>)],
    choose: impl Fn(&mut App, usize, &mut Tx) + Clone + 'static,
) -> El {
    let nav = id == "tab-bar";
    let n = items.len();
    let h = if nav { 50. } else { 44. };
    let track = id.to_owned();
    let drag = s.scrub.as_ref().filter(|(key,_,_,_)| key == id);
    let (preview,offset,step) = drag.map(|(_,i,x,width)| (*i,*x,*width))
        .unwrap_or((selected,0.,1.));
    let position = preview as f32 + offset/step;
    let held = drag.is_some();
    let ink = theme::palette().accent;
    let pill = theme::tint(ink, if theme::dark() {0.16} else {0.12});
    let motion = rune::Spring::new(s.knobs.get(&theme::SLIDE_MS)/1000.,0.04);
    // Paint outside the cell while dragging, leaving layout and hit bounds unchanged.
    let dx = if held {4.} else {0.};
    let dy = if held {if nav {5.} else {3.}} else {0.};
    let mut lens = el().pin(Some(-dx),Some(-dy),Some(-dx),Some(-dy))
        .radius(h/2.+dy).fill(pill).token_motion(motion);
    if held {
        // Composite against the track first so the small glyphs cannot ghost through the lens.
        let palette = theme::palette();
        let gold = theme::c("#F1C876");
        let (top,bottom) = if theme::dark() {(0.10,0.045)} else {(0.25,0.14)};
        lens = lens.clip_rounded(h/2.+dy)
            .gradient(theme::c(palette.glass[0]).mix(gold,top),theme::c(palette.glass[1]).mix(gold,bottom))
            .border_gradient(1.2,theme::tint("#FFFFFF",0.68),theme::tint(ink,0.42))
            .box_shadow(rune::Shadow {x:0.,y:3.,blur:9.,spread:0.,inset:false,color:theme::tint("#000000",0.2)});
        for (i,&(key,title,glyph)) in items.iter().enumerate() {
            let distance = (i as f32-position)*step;
            if distance.abs() > step+dx {continue;}
            let zoom = 1.14;
            let mut font = k.ty.small_medium;
            font.size *= zoom;
            font.line_height *= zoom;
            let mut face = col().absolute(dx+distance*zoom-step*(zoom-1.)/2.,dy)
                .size(step*zoom,h).center().gap(2.);
            if let Some(glyph) = glyph {
                let color = if key=="nav-0" {theme::c(if theme::dark() {"#FF7766"} else {"#BA3028"})} else {theme::c(ink)};
                face=face.child(icon(glyph,21.*zoom).color(color));
            }
            lens=lens.child(face.child(text(title).font(font).color(theme::c(ink)).truncate()));
        }
    }
    let thumb = el().key(format!("{id}-thumb")).grid_cell(preview).h(h)
        .offset(offset,0.).token_motion(motion).a11y_hidden().inert().child(lens);
    let mut bar = row().key(id).role(if nav {"tablist"} else {"radiogroup"}).label(label)
        .w_full().equal_columns(n);
    for (i, &(key,title,glyph)) in items.iter().enumerate() {
        let commit = choose.clone();
        let weight = segment_weight(position,i);
        let base = if nav {k.c.text_muted} else {k.c.text_base};
        let color = base.mix(theme::c(ink),weight);
        let mut segment = col().key(key).grid_cell(i).h(h).center().gap(2.)
            .role(if nav {"tab"} else {"radio"}).label(title).checked(i == selected);
        if let Some(glyph) = glyph {
            let glyph_color = if key=="nav-0" {
                base.mix(theme::c(if theme::dark() {"#FF7766"} else {"#BA3028"}),weight)
            } else {color};
            segment = segment.child(icon(glyph,21.).color(glyph_color).token_motion(motion));
        }
        if !held {
            let down = if i==selected {if nav {theme::tint(ink,0.3)} else {pill.mix(rune::Color::WHITE,0.14)}}
                else {theme::tint(ink,0.15)};
            segment = segment.radius(h/2.).press_fill(down).press_scale(1.09)
                .press_motion(rune::Spring::new(0.16,0.),rune::Spring::new(0.24,0.08));
        }
        segment = segment.child(text(title).font(k.ty.small_medium).color(color).token_motion(motion).truncate());
        bar = bar.child(segment
            .on_press(move |s: &mut App, tx: &mut Tx| {
                s.scrub = None;
                commit(s,i,tx);
                tx.animated();
            }));
    }
    bar.child(thumb).claims_drag_axis(true).touch_drag_axis(true)
        .on_drag(move |s: &mut App, d: &mut rune::Drag, tx: &mut Tx| {
            let step = (d.w / n as f32).max(1.);
            let pos = (d.x / step - 0.5).clamp(0., (n-1) as f32);
            let i = pos.round() as usize;
            if d.phase == rune::Phase::Up {
                s.scrub = None;
                if !d.cancelled() && d.dy.abs() < d.h + 30. { choose(s,i,tx); }
                tx.animated();
            } else {
                let previous = s.scrub.as_ref().filter(|v| v.0 == track).map_or(selected, |v| v.1);
                if !d.cancelled() && previous != i {
                    tx.haptic(rune::Haptic::Selection);
                    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                    crate::bridge::selection_tick();
                }
                s.scrub = Some((track.clone(),i,(pos-i as f32)*step,step));
                tx.instant();
            }
        })
}

fn nav_lift(s: &App, safe_bottom: f32) -> f32 {
    (safe_bottom * 0.6).clamp(8., 22.) + s.knobs.get(&theme::NAV_LIFT)
}

fn tab_bar(s: &App, k: &rune_kit::Kit, [_, right, safe_bottom, left]: [f32; 4]) -> El {
    let tabs = sliding_bar(s,k,"tab-bar","Primary",s.tab.index(),&[
        ("nav-0","Activity",Some(&marks::SAUCE)), ("nav-1","Audit",Some(&marks::RECEIPT)),
        ("nav-2","Vault",Some(if s.vault_unlocked && s.link.is_direct() { &marks::SAFE_OPEN } else { &marks::SAFE })), ("nav-3","Settings",Some(&marks::MIXER))
    ], |s,i,_| {
        if s.tab == Tab::Feed && i == 0 { s.tasks.inspect(None); }
        s.devices_open=false;
        s.tab=Tab::from_index(i);
    });
    // The glass can overlap the upper safe inset. Leave the home gesture clear.
    let lift = nav_lift(s, safe_bottom);
    col().pin(Some(left + 12.), None, Some(right + 12.), Some(lift))
        .child(theme::glass(s,col().w_full().px(5.).py(5.),32.).child(tabs))
}

// # Feed

fn feed_view(s: &App, k: &rune_kit::Kit, height: f32, reduced: bool) -> El {
    let mut body = col().w_full().gap(12.0).py(14.0);

    if !s.remote_armed && !s.hosts.is_empty() && s.link.is_direct() {
        body = body.child(
            Callout::warning()
                .title("Remote sudo disarmed")
                .description("The host answers every challenge locally until you re-arm it.")
                .build(k)
                .key("disarmed-callout"),
        );
    }

    // The prominent hero: the pending sudo challenge, above everything else.
    let mut pending = s.pending.iter().collect::<Vec<_>>();
    pending.sort_by_key(|p| s.review_id.as_ref() != Some(&p.request.id));
    for p in pending {
        if s.review_id.as_ref() == Some(&p.request.id) {
            body = body.child(text("From your notification").font(k.ty.small_medium).color(k.c.text_accent));
        }
        body = body.child(approval_card(s, p, k));
    }

    for card in secret::pending_cards(s, k) {
        body = body.child(card);
    }

    // A secondary summary never authorizes a decision on the selected connection.
    for (index, host) in s.hosts.iter().enumerate() {
        let Some(items) = s.other_requests.get(&host.node_id) else { continue; };
        for (id, command, _) in items {
            body = body.child(row().key(format!("review-{}-{id}", host.node_id))
                .w_full().center_y().gap(12.0).px(15.0).py(14.0)
                .radius(18.0).fill(k.c.layer_01)
                .child(icon(&ic::SHIELD, 20.0).color(k.c.warning.fg))
                .child(col().grow(1.0).shrink().gap(3.0)
                    .child(text(format!("Approval · {}", host.hostname)).font(k.ty.body_medium).color(k.c.text_base))
                    .child(text(command.clone()).font(k.ty.mono).color(k.c.text_muted).truncate()))
                .child(Button::new("Review").variant(ButtonVariant::Submit)
                    .on_press(move |s: &mut App, tx: &mut Tx| { s.select_host(index); tx.instant(); }).build(k).h(44.).radius(14.)));
        }
    }

    let agent_activity = dashboard::activity(s, k);
    let has_requests = agent_activity.is_some()
        || !s.pending.is_empty()
        || !s.pending_secrets.is_empty()
        || s.other_requests.values().any(|v| !v.is_empty());
    if let Some(activity) = agent_activity { body = body.child(activity); }

    if s.feed_filter == FeedFilter::All && !has_requests && s.feed.is_empty() {
        let mut quiet = col()
            .key("all-quiet")
            .w_full()
            .py(30.0)
            .gap(8.0)
            .center()
            .child(icon(&ic::SHIELD, 22.0).color(k.c.icon_faint))
            .child(text("No recent activity").font(k.ty.ui_medium).color(k.c.text_muted))
            .child(
                text("Requests and desktop notifications will appear here.")
                    .font(k.ty.small)
                    .color(k.c.text_faint),
            );
        if s.hosts.is_empty() {
            quiet = quiet.child(
                Button::new("Pair a computer")
                    .variant(ButtonVariant::Submit)
                    .control_size(ControlSize::Regular)
                    .icon(&QR_ICON)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        let detent = if s.in_pwa_pair_stage() {
                            rune_kit::SheetDetent::Medium
                        } else {
                            rune_kit::SheetDetent::Large
                        };
                        drop(s.pair_sheet.open_at(detent));
                        tx.animated();
                    })
                    .build(k)
                    .h(46.)
                    .radius(15.)
                    .px(20.)
                    .key("empty-feed-pair-btn"),
            );
        }
        body = body.child(quiet);
    }

    // Phase 4: paused psychoscript VM gates, collapsed behind one disclosure row.
    if !s.vm_gates.is_empty() {
        let expanded = s.vm_gates_expanded;
        body = body.child(disclosure_row(
            "vm-gates-disclosure",
            &ic::BRAIN,
            "Paused VM Gates",
            format!("{} waiting", s.vm_gates.len()),
            expanded,
            |s: &mut App, tx: &mut Tx| {
                s.toggle_vm_gates();
                if s.vm_gates_expanded && let Some(g) = s.vm_gates.first() {
                    tx.scroll_center_unless_visible_in_instant("tabpanel",format!("vm-gate-{}",g.vm_id));
                }
            },
            k,
        ));
        if expanded {
            for g in &s.vm_gates {
                body = body.child(vm_gate_card(g, k));
            }
        }
    }

    // Forwarded notifications, one section per origin host (Rex-style: the
    // host's icon + name head the section, its rows sit beneath), each
    // collapsed behind its own tappable disclosure row.

    if !has_requests && (!s.feed.is_empty() || s.feed_filter != FeedFilter::All) && s.filtered_feed().is_empty() {
        body = body.child(text("Nothing matches this filter.").font(k.ty.small).color(k.c.text_muted));
    }
    for (host_id, rows) in s.feed_by_host() {
        if rows.is_empty() && s.feed_filter != FeedFilter::All {
            continue;
        }
        let expanded = s.notif_host_expanded(host_id);
        let mut group = col().w_full().gap(6.0)
            .child(host_section_row(s, host_id, &rows, expanded, k));
        if expanded {
            let mut list = theme::group(col().w_full().clip_rounded(22.0));
            for (index, r) in rows.into_iter().enumerate() {
                if index > 0 { list = list.child(col().w_full().pl(55.0).child(el().w_full().h(1.0).fill(theme::c(theme::palette().hairline)))); }
                list = list.child(feed_row(s, r, k));
            }
            group = group.child(list);
        }
        body = body.child(group);
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    if s.inbox.earlier.values().any(|sender| !sender.is_closed()) {
        body = body.child(Button::new("Load earlier activity").on_press(|s: &mut App, tx: &mut Tx| {
            for sender in s.inbox.earlier.values() { let _ = sender.try_send(()); }
            tx.instant();
        }).build(k).h(46.).radius(14.).self_center());
    }
    use state::Pull;
    let pull = s.inbox.pull.clone();
    let distance = s.inbox.pull_distance.clone();
    let mut controls = col().w_full().pt(14.).child(filter_pills(s, k));
    // Only one indicator exists, even while the thread springs back after release.
    match pull.get() {
        Pull::Loading => controls = controls.child(pour::indicator(true, s.inbox.pour_time, reduced, 60.)),
        Pull::Pouring | Pull::Armed => {
            let gap = distance.get().max(72.);
            body = body.child(pour::indicator(false, s.inbox.pour_time, reduced, gap).absolute(0., -gap));
        }
        Pull::Idle | Pull::Released => {}
    }
    // Keep elastic scrolling available on short and empty threads.
    let thread = scroll_panel(body.min_h((height - 220.).max(1.))).on_scroll_offset(move |pos| {
        match pos.source {
            rune::ScrollSource::Direct if !matches!(pull.get(), Pull::Released | Pull::Loading) => {
                distance.set((-pos.offset[1]).max(0.));
                pull.set(if pos.offset[1] <= -42. { Pull::Armed }
                    else if pos.offset[1] < -2. { Pull::Pouring } else { Pull::Idle });
            }
            rune::ScrollSource::EdgeReturn => match pull.get() {
                Pull::Armed => pull.set(Pull::Released),
                Pull::Pouring => pull.set(Pull::Idle),
                _ => {}
            },
            _ => {}
        }
    });
    col().w_full().grow(1.).shrink().child(controls).child(thread)
}

/// An iOS-style disclosure row: a small leading icon tile, the title, a short
/// value line, and a chevron that tips down while the section is open.
fn disclosure_row(
    key: &str,
    glyph: &'static Icon,
    title: &str,
    value: String,
    expanded: bool,
    toggle: impl Fn(&mut App, &mut Tx) + Clone + 'static,
    k: &rune_kit::Kit,
) -> El {
    row()
        .key(key)
        .role("button")
        .label(if expanded {
            format!("Hide {title}")
        } else {
            format!("Show {title}")
        })
        .w_full()
        .gap(10.0)
        .px(14.0)
        .py(11.0)
        .radius(k.radius.md)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::palette().hairline))
        .center_y()
        .on_press(move |s: &mut App, tx: &mut Tx| toggle(s, tx))
        .child(
            el()
                .size(28.0, 28.0)
                .radius(8.0)
                .fill(k.c.layer_02)
                .center()
                .child(icon(glyph, 14.0).color(k.c.icon_base)),
        )
        .child(
            col()
                .gap(2.0)
                .grow(1.0)
                .child(
                    text(title.to_string())
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base),
                )
                .child(
                    text(value)
                        .font(k.ty.small)
                        .color(k.c.text_faint)
                        .truncate(),
                ),
        )
        .child(
            icon(&ic::CHEVRON_RIGHT, 12.0)
                .color(k.c.icon_muted)
                .rotate(if expanded { 90.0 } else { 0.0 }),
        )
}

/// One host's forwarded-notification section header: the host's icon + name
/// as the section head, its forwarded/new counts as the value line.
fn host_section_row(s: &App, host_id: &str, rows: &[&state::FeedRow], expanded: bool, k: &rune_kit::Kit) -> El {
    let hostname = s
        .hosts
        .iter()
        .find(|h| h.host_id == host_id || h.node_id == host_id)
        .map(|h| h.hostname.as_str())
        .unwrap_or(host_id);
    let unread = rows.iter().filter(|r| !r.notification.read).count();
    let value = if unread > 0 {
        format!("{unread} new")
    } else if rows.len() == 1 {
        "1 item".into()
    } else {
        format!("{} items", rows.len())
    };
    let host_key = host_id.to_string();
    row().key(format!("host-section-{host_id}")).role("button")
        .label(format!("Toggle {hostname}")).w_full().px(5.0).py(7.0).gap(8.0).center_y()
        .on_press(move |s: &mut App, tx: &mut Tx| { s.toggle_notif_host(&host_key); tx.instant(); })
        .child(icon(&marks::COMPUTERS, 16.0).color(k.c.icon_muted))
        .child(text(hostname.to_owned()).font(k.ty.body_medium).color(k.c.text_base).truncate())
        .child(el().grow(1.0))
        .child(text(value).font(k.ty.small_medium).color(k.c.text_muted))
        .child(icon(&ic::CHEVRON_RIGHT, 13.0).color(k.c.icon_muted).rotate(if expanded {90.0} else {0.0}))
}

// PAM identifies the requester and the account sudo authenticates. It
// does not report the effective account of the eventual command here.
fn pam_identities(r: &sudoloco_protocol::SudoRequestPayload, k: &rune_kit::Kit) -> El {
    col().key(format!("alpha-identities-{}", r.id)).gap(4.).w_full()
        .child(text(format!("Requester: {}", r.ruser)).font(k.ty.mono).color(k.c.text_base).wrap())
        .child(text(format!("PAM account: {}", r.user)).font(k.ty.mono).color(k.c.text_base).wrap())
        .child(text("The PAM account is the user sudo authenticates.").font(k.ty.small)
            .color(k.c.text_muted).wrap())
}

/// The pinned pending-`sudo` approval card.
fn request_details(p: &state::PendingSudo, k: &rune_kit::Kit) -> El {
    let r = &p.request;
    let frac = 1.0 - (p.seconds_left as f32 / 60.0);

    let countdown = row()
        .gap(6.0)
        .center_y()
        .child(ProgressCircle::new(frac).size(16.0).label("Approval countdown").build(k))
        .child(
            text(format!("{}s", p.seconds_left))
                .font(k.ty.mono)
                .color(k.c.warning.fg),
        );

    let head = row()
        .w_full()
        .center_y()
        .child(
            text(format!("Approval · {}", r.hostname))
                .font(k.ty.small_medium)
                .color(k.c.warning.fg),
        )
        .child(el().grow(1.0))
        .child(countdown);

    #[cfg(feature = "alpha")]
    let as_row = pam_identities(r, k);
    #[cfg(not(feature = "alpha"))]
    let as_row = row()
        .key("ruser-row")
        .gap(8.0)
        .center_y()
        .child(text(r.ruser.clone()).font(k.ty.mono).color(k.c.text_base))
        .child(icon(&ic::ARROW_RIGHT, 12.0).color(k.c.icon_muted))
        .child(text(r.user.clone()).font(k.ty.mono).color(k.c.text_accent));

    // Command block
    let command = col()
        .w_full()
        .gap(6.0)
        .px(12.0)
        .py(10.0)
        .radius(k.radius.md)
        .fill(k.c.bg_deep)
        .border(1.0, theme::c(theme::palette().hairline))
        .child(
            text(r.command.clone())
                .font(k.ty.mono)
                .color(k.c.text_base)
                .wrap()
                .key("command"),
        )
        .child(
            row()
                .gap(6.0)
                .center_y()
                .child(icon(&ic::FOLDER, 11.0).color(k.c.icon_faint))
                .child(if cfg!(feature = "alpha") {
                    let dir = if r.cwd.is_empty() { "Directory unavailable" } else { &r.cwd };
                    text(dir.to_owned()).font(k.ty.small).color(k.c.text_muted).wrap().grow(1.)
                } else {
                    text(r.cwd.clone()).font(k.ty.small).color(k.c.text_faint)
                }),
        );

    // Process ancestry chips
    let mut chain = row().key("process-chain").w_full().wrap().gap(5.0).center_y();
    let last = r.process_chain.len().saturating_sub(1);
    for (i, proc) in r.process_chain.iter().enumerate() {
        chain = chain.child(
            el()
                .px(8.0)
                .py(3.0)
                .radius(9.0)
                .fill(k.c.layer_02)
                .border(1.0, theme::c(theme::palette().hairline))
                .child(text(proc.clone()).font(k.ty.small).color(k.c.text_muted)),
        );
        if i != last {
            chain = chain.child(icon(&ic::CHEVRON_RIGHT, 9.0).color(k.c.icon_faint));
        }
    }

    col()
        .key(format!("sudo-card-{}", r.id))
        .role("alertdialog")
        .label("sudo approval request")
        .w_full()
        .gap(8.0)
        .px(14.0)
        .py(14.0)
        .radius(20.0)
        .fill(k.c.layer_01)
        .child(head)
        .child(as_row)
        .child(command)
        .child(chain)
}

fn approval_card(_s: &App, p: &state::PendingSudo, k: &rune_kit::Kit) -> El {
    let r = &p.request;
    // Active window context
    let window_badge = row()
        .key("window-context")
        .grow(1.0)
        .gap(6.0)
        .center_y()
        .px(8.0)
        .py(4.0)
        .radius(8.0)
        .fill(k.c.layer_02)
        .child(icon(&ic::MONITOR, 11.0).color(k.c.icon_muted))
        .child(
            text(format!(
                "{} · {}",
                r.active_window
                    .as_ref()
                    .map(|w| w.class_name.as_str())
                    .unwrap_or("no window"),
                r.active_window
                    .as_ref()
                    .map(|w| w.title.as_str())
                    .unwrap_or("")
            ))
            .font(k.ty.small)
            .color(k.c.text_muted)
            .wrap()
            .grow(1.0),
        );

    // Phase 3: peek at what's happening around the prompt, live over iroh.
    let live_peek = Button::new("Live Peek")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Mini)
        .icon(&marks::EYES)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.open_live_peek();
            tx.instant();
        })
        .build(k).h(44.).radius(14.)
        .key("live-peek-button");

    // Tap-to-reveal screenshot. Revealing fetches the capture straight over the
    // direct iroh stream (Phase 2) unless offline archiving is on.
    let id = r.id.clone();
    let screenshot = if p.screenshot_revealed {
        screenshot_frame(true, &p.context, k)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.reveal_screenshot(&id, false);
            tx.instant();
        })
    } else {
        screenshot_frame(false, &p.context, k)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.reveal_screenshot(&id, true);
            tx.instant();
        })
    };

    request_details(p, k)
        .child(row().w_full().gap(8.0).center_y().child(window_badge).child(live_peek))
        .child(screenshot)
        .child(response_controls(state::RequestKey::Sudo(r.id.clone()), &p.draft, k))
}

/// The tap-to-reveal screenshot thumbnail (blurred placeholder / fake capture).
///
/// Phase 2: a single short caption names the data path — the live capture
/// rides the direct iroh stream. The right-hand status tracks the
/// `ContextBlob` chunks.
fn screenshot_frame(
    revealed: bool,
    context: &ContextFetch,
    k: &rune_kit::Kit,
) -> El {
    let inner = if let (true, Some(image)) = (revealed, context.capture.as_ref()) {
        el().w_full().h(188.0).pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
    } else if revealed && cfg!(all(target_arch = "wasm32", not(site_preview))) {
        text("Waiting for host capture…").font(k.ty.small).color(k.c.text_muted)
    } else if revealed {
        // A stand-in for the decrypted active-window capture: a tiny terminal.
        col()
            .w_full()
            .gap(3.0)
            .px(10.0)
            .py(8.0)
            .child(
                row().gap(4.0).child(
                    el().size(6.0, 6.0).radius(3.0).fill(k.c.danger.fg),
                ).child(el().size(6.0, 6.0).radius(3.0).fill(k.c.warning.fg))
                .child(el().size(6.0, 6.0).radius(3.0).fill(k.c.success.fg)),
            )
            .child(text("$ pacman -Syu --noconfirm").font(k.ty.mono).color(k.c.text_muted))
            .child(text(":: Synchronizing package databases...").font(k.ty.mono).color(k.c.text_faint))
            .child(text(" core          132.4 KiB   2.10 MiB/s").font(k.ty.mono).color(k.c.text_faint))
    } else {
        row()
            .w_full()
            .h(40.0)
            .center()
            .gap(8.0)
            .child(icon(&ic::EYE, 13.0).color(k.c.icon_faint))
            .child(
                text("Tap to reveal active-window screenshot")
                    .font(k.ty.small)
                    .color(k.c.text_faint),
            )
    };

    // Phase 2: the data path in one short caption. Live fetches ride the
    // direct iroh stream.
    let path = "Private preview";
    let status = if context.complete() {
        format!(
            "{} · {}",
            context.mime.as_deref().unwrap_or("capture"),
            kb(context.approx_bytes)
        )
    } else if context.total_chunks > 0 {
        format!(
            "fetching {}/{} chunks",
            context.seen_chunks.len(),
            context.total_chunks
        )
    } else {
        String::new()
    };

    // A column, not a row: the caption stacks under the capture, inside the press.
    col()
        .key("screenshot-reveal")
        .role("button")
        .label(if revealed { "Hide screenshot" } else { "Reveal screenshot" })
        .w_full()
        .radius(k.radius.md)
        .fill(if revealed { k.c.bg_deep } else { k.c.layer_01 })
        .border(1.0, theme::c(theme::palette().hairline))
        .clip_corners([k.radius.md; 4])
        .child(inner)
        .child(
            row()
                .w_full()
                .px(10.0)
                .pb(6.0)
                .gap(8.0)
                .center_y()
                .child(
                    text(path)
                        .font(k.ty.small)
                        .color(k.c.text_faint)
                        .wrap()
                        .grow(1.0),
                )
                .child(
                    text(status)
                        .font(k.ty.small)
                        .color(if context.complete() {
                            k.c.success.fg
                        } else {
                            k.c.warning.fg
                        })
                        .wrap(),
                ),
        )
}

/// Each request owns its draft. Stable keys keep focus on the same request
/// when a second request arrives or the host refreshes the pending list.
fn response_controls(key: state::RequestKey, draft: &state::DecisionDraft, k: &rune_kit::Kit) -> El {
    use state::{RequestKey, Response};
    let prefix = match &key {
        RequestKey::Sudo(id) => format!("sudo-{id}"),
        RequestKey::Gate(id) => format!("vm-{id}"),
    };
    let edit_key = key.clone();
    let input = TextInput::new(&draft.message)
        .placeholder(if cfg!(feature = "alpha") { "Optional message" } else { "Message to agent (optional)" })
        .on_edit_opt(move |s: &mut App| {
            let draft = s.draft_mut(&edit_key)?;
            draft.sending.is_none().then_some(&mut draft.message)
        })
        .width(None).build(k).w_full().h(44.)
        .key(format!("{prefix}-message"));
    let count = draft.message.text.chars().count();
    let limit = sudoloco_protocol::MAX_DENY_REASON_CHARS;
    let hint = match draft.sending {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        Some(_) if matches!(&key, RequestKey::Sudo(id) if id == "guest-setup") => "Checking Linux…".into(),
        Some(Response::Approve) if matches!(key, RequestKey::Sudo(_)) => "Waiting for passkey…".into(),
        Some(_) => "Waiting for host…".into(),
        None if count > limit => format!("Shorten your message · {count}/{limit}"),
        None if count > 0 => format!("Reply closes without approval · {count}/{limit}"),
        None => "Reply sends a message without approving.".into(),
    };
    let mut buttons = row().w_full().gap(6.);
    for (action, label, variant) in [
        (Response::Approve, "Approve", ButtonVariant::Submit),
        (Response::Reply, "Reply", ButtonVariant::Neutral),
        (Response::Decline, "Decline", ButtonVariant::Danger),
    ] {
        let target = key.clone();
        let disabled = draft.sending.is_some() || count > limit
            || (action == Response::Reply && sudoloco_protocol::sanitize_deny_reason(Some(&draft.message.text)).is_none());
        buttons = buttons.child(Button::new(label).variant(variant)
            .disabled(disabled)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                s.respond(&target, action);
                tx.instant();
            })
            .build(k).h(44.).radius(14.).grow(1.)
            .key(format!("{prefix}-{}", label.to_lowercase())));
    }
    col().w_full().gap(6.).child(input)
        .child(text(hint).font(k.ty.small).color(k.c.text_muted).wrap())
        .child(buttons)
}

fn vm_gate_card(g: &VmGate, k: &rune_kit::Kit) -> El {
    let head = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(
            el()
                .size(26.0, 26.0)
                .radius(8.0)
                .fill(k.c.warning.bg)
                .center()
                .child(icon(&ic::BRAIN, 14.0).color(k.c.warning.fg)),
        )
        .child(
            col()
                .gap(2.0)
                .grow(1.0)
                .child(
                    text(g.title.clone())
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .wrap(),
                )
                .child(
                    text("Paused · psychoscript")
                        .font(k.ty.small)
                        .color(k.c.warning.fg),
                ),
        );

    let reason = col()
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(k.radius.md)
        .fill(k.c.bg_deep)
        .border(1.0, theme::c(theme::palette().hairline))
        .child(
            text(g.reason.clone())
                .font(k.ty.ui)
                .color(k.c.text_base)
                .wrap(),
        )
        .child(vm_metadata_rows(g, k));

    col()
        .key(format!("vm-gate-{}", g.vm_id))
        .role("alertdialog")
        .label("paused VM gate")
        .w_full()
        .gap(10.0)
        .px(14.0)
        .py(14.0)
        .radius(k.radius.lg)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::palette().hairline))
        .child(head)
        .child(reason)
        .child(response_controls(state::RequestKey::Gate(g.vm_id.clone()), &g.draft, k))
}

/// The gate's host-packed metadata as crisp `key  value` rows.
fn vm_metadata_rows(g: &VmGate, k: &rune_kit::Kit) -> El {
    let mut rows = col().w_full().gap(3.0);
    match serde_json::from_str::<serde_json::Value>(&g.metadata_json) {
        Ok(serde_json::Value::Object(map)) => {
            for (key, value) in map.iter().take(4) {
                let rendered = value
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| value.to_string());
                rows = rows.child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .child(text(key.clone()).font(k.ty.mono).color(k.c.text_faint))
                        .child(text(rendered).font(k.ty.mono).color(k.c.text_muted).wrap().grow(1.0)),
                );
            }
        }
        _ => {
            rows = rows.child(
                text(g.metadata_json.clone())
                    .font(k.ty.mono)
                    .color(k.c.text_faint)
                    .wrap(),
            );
        }
    }
    rows
}

// # Phase 3: the Live Peek sheet

/// The decoded picture occupies the viewport. The only persistent control is
/// the grabber, positioned above the home indicator even in landscape.
fn peek_source_button(s: &App, k: &rune_kit::Kit) -> El {
    if s.hosts.len() < 2 { return el().size(0.,0.); }
    Button::new("Source").variant(ButtonVariant::GhostMuted)
        .on_press(|s:&mut App, tx:&mut Tx| { s.choose_peek_source(); tx.instant(); })
        .build(k).h(44.).radius(14.).key("peek-source")
}

fn peek_sources(s: &App, k: &rune_kit::Kit, [top,right,bottom,left]: [f32;4]) -> El {
    let mut body = col().w_full().gap(10.)
        .child(text("Choose a computer to view. Other computers share their active window in view-only mode. Your terminal and requests stay on the current computer.")
            .font(k.ty.ui).color(k.c.text_muted).wrap());
    for (i,h) in s.hosts.iter().enumerate() {
        let current = h.node_id == s.host.node_id;
        let mode = if !current || s.view_only { "Active window · View only" }
            else if s.rules.screenshot_mode == sudoloco_protocol::ScreenshotMode::FullDisplay { "Full display" }
            else { "Active window" };
        let id: String = h.node_id.chars().take(10).collect();
        let link = if current {s.link} else {h.link};
        body = body.child(col().w_full().gap(4.).px(14.).py(14.).radius(16.).fill(k.c.layer_01)
            .role("button").key(format!("peek-host-{i}")).label(format!("View {} {id}",h.hostname))
            .on_press(move |s: &mut App, tx:&mut Tx| {s.select_peek_source(i);tx.instant();})
            .child(text(h.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base).truncate_middle())
            .child(text(format!("{mode} · {}",link.label())).font(k.ty.small).color(k.c.text_muted).wrap())
            .child(text(id).font(k.ty.mono).color(k.c.text_muted)));
    }
    col().w_full().h_full().fill(theme::c("#050608"))
        .pt(top+10.).pb(bottom+12.).pl(left+12.).pr(right+12.).gap(12.)
        .child(row().w_full().center_y().gap(12.)
            .child(back_button("peek-close","Close Live Peek",k,App::stop_live_peek))
            .child(text("Live Peek sources").font(k.ty.body_medium).color(k.c.text_base)))
        .child(scroll_panel(body))
}

fn peek_viewer(s: &App, k: &rune_kit::Kit, [w,h]: [f32;2], [_,right,bottom,left]: [f32;4]) -> El {
    let expanded = s.peek_controls;
    let upright = s.peek_upright;
    let panel_h = if expanded { 118. } else { 0. };
    let y = h - bottom - 44. - panel_h;
    let frame = el().key("voxl-frame").role("img").label("Live Peek")
        .size(w,h).fill(theme::c("#000000"));
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    let frame = frame.center().child(live_frame_art(k));

    let handle = el().key("peek-handle").role("button")
        .label(if expanded {"Hide viewing controls"} else {"Show viewing controls"})
        .absolute(w/2.-40.,y).size(80.,44.).center()
        .child(el().size(64.,22.).radius(11.).center()
            .fill(theme::tint("#151418",0.94))
            .border(1.,theme::tint("#F1C876",0.36))
            .child(el().size(36.,4.).radius(2.).fill(theme::c("#F1C876"))))
        .on_press(|s:&mut App,tx:&mut Tx| {s.peek_controls = !s.peek_controls; tx.instant();})
        .claims_drag_axis(false).touch_drag_axis(false)
        .on_drag(|s:&mut App,d:&mut rune::Drag,tx:&mut Tx| {
            if d.phase == rune::Phase::Up && !d.cancelled() && d.dy.abs()>10. {
                s.peek_controls = d.dy < 0.;
                tx.instant();
            }
        });
    let mut screen = el().size(w,h).child(frame).child(handle);
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    {
        // A new layout callback only on panel/orientation or viewport changes.
        screen = screen.child(el().key(format!("peek-layout-{expanded}-{upright}-{bottom}"))
            .absolute(0.,0.).size(w,h).inert().a11y_hidden()
            .on_layout_tx(move |_:&mut App,_,tx| {
                crate::bridge::stream_viewer(w,h,y,expanded,upright);
                tx.live_only();
            }));
    }
    if expanded {
        let mode = Button::new(if upright {"Auto rotate"} else {"Keep upright"})
            .on_press(|s:&mut App,tx:&mut Tx| {s.peek_upright = !s.peek_upright; tx.instant();})
            .build(k).h(44.).radius(15.).key("peek-orientation");
        let info = format!("{} · {} fps",s.peek_name(),s.stream.fps);
        let panel = col().key("peek-controls").absolute(0.,y+44.)
            .size(w,panel_h+bottom).pl(left+12.).pr(right+12.).gap(10.)
            .fill(theme::c("#151418"))
            .child(row().w_full().center_y().gap(8.)
                .child(text(info).font(k.ty.small_medium).color(k.c.text_muted).grow(1.).shrink().truncate())
                .child(peek_source_button(s,k))
                .child(mode))
            .child(live_peek_footer(s,k));
        screen = screen.child(panel);
    }
    screen
}

fn live_peek_body(s: &App, k: &rune_kit::Kit, reduced: bool, space: [f32;2]) -> El {
    let frame = col().key("voxl-frame").role("group").label("Live Peek")
        .w_full().grow(1.0).shrink().radius(18.0).center().gap(12.0);
    let frame = peek::stage(frame,s,k,reduced,space);
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    let frame = frame.on_layout_tx(|_s: &mut App, rect, tx| {
        crate::bridge::stream_layout(rect);
        tx.live_only();
    });
    let mut body = col().w_full().grow(1.0).shrink().gap(14.0).child(frame);
    let peek_off = s.peek_secondary.is_none() && s.rules.screenshot_mode == ScreenshotMode::Off;
    if peek_off {
        body = body.child(
            text(format!(
                "Live Peek is off on {}. Click the SudoLoco icon in your Mac menu bar and enable Live Peek.",
                s.host.hostname
            ))
            .key("live-peek-blocked")
            .font(k.ty.ui)
            .color(k.c.text_base)
            .wrap(),
        );
    } else if let Some(reason) = &s.stream.blocked_reason {
        body = body.child(text(reason.clone()).key("live-peek-blocked").font(k.ty.ui).color(k.c.text_base).wrap());
    }
    if s.view_only || s.peek_secondary.is_some() {
        body = body.child(text("View only. The picture follows the focused window until you stop or close Live Peek.")
            .font(k.ty.ui).color(k.c.text_muted).wrap());
    }
    body
}

/// The stand-in frame art. On the browser build the real video canvas covers
/// this exact area once frames flow; native previews photograph this instead.
#[cfg(any(not(target_arch = "wasm32"), site_preview))]
fn live_frame_art(k: &rune_kit::Kit) -> El {
    #[cfg(all(target_arch = "wasm32", site_preview))]
    if crate::showcase::guest_viewing() {
        return col().w_full().grow(1.0);
    }
    col()
        .w_full()
        .grow(1.0)
        .gap(6.0)
        .px(14.0)
        .py(12.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(el().size(7.0, 7.0).radius(4.0).fill(k.c.danger.fg))
                .child(text("LIVE").font(k.ty.small_medium).color(k.c.danger.fg))
                .child(el().grow(1.0))
                .child(text("voxl over iroh").font(k.ty.small).color(k.c.text_faint)),
        )
        .child(
            col()
                .gap(4.0)
                .child(
                    text("$ pacman -Syu --noconfirm")
                        .font(k.ty.mono)
                        .color(k.c.text_base),
                )
                .child(
                    text(":: Synchronizing package databases...")
                        .font(k.ty.mono)
                        .color(k.c.text_muted),
                )
                .child(
                    text(" core          132.4 KiB   2.10 MiB/s")
                        .font(k.ty.mono)
                        .color(k.c.text_faint),
                )
                .child(
                    text(" extra        1849.1 KiB   8.35 MiB/s")
                        .font(k.ty.mono)
                        .color(k.c.text_faint),
                ),
        )
        .child(
            text("the live frame renders on the canvas above this art")
                .font(k.ty.small)
                .color(k.c.text_faint)
                .wrap(),
        )
}

/// The sheet's footer: Stop, and the Remote Input opt-in (off by default).
fn live_peek_footer(s: &App, k: &rune_kit::Kit) -> El {
    if !s.stream.active {
        let peek_off = s.peek_secondary.is_none() && s.rules.screenshot_mode == ScreenshotMode::Off;
        if peek_off {
            return Button::new("Close")
                .variant(ButtonVariant::Neutral)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.stop_live_peek();
                    tx.instant();
                })
                .build(k)
                .h(48.)
                .radius(15.)
                .w_full()
                .max_w(288.)
                .self_center()
                .key("peek-close-btn");
        }
        let label = if s.stream.blocked_reason.is_some() { "Retry" } else { "Start Live Peek" };
        return Button::new(label).variant(ButtonVariant::Submit).expanded(true)
            .on_press(|s: &mut App, tx: &mut Tx| { s.start_live_peek(); tx.instant(); })
            .build(k).h(48.).radius(15.).w_full().max_w(288.).self_center().key("peek-retry");
    }
    let stop = Button::new("Stop")
        .variant(ButtonVariant::Danger)
        .control_size(ControlSize::Large)
        .icon(&ic::STOP)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.stop_live_peek();
            tx.instant();
        })
        .build(k)
        .grow(1.0).h(46.).radius(15.)
        .key("live-peek-stop");

    if s.view_only || s.peek_secondary.is_some() {
        return row().w_full().center_y().gap(12.).child(stop)
            .child(text("View only").font(k.ty.small_medium).color(k.c.text_muted));
    }
    let checked = s.stream.allow_remote_input;
    let remote = Switch::new(checked)
        .label("Remote Input (opt-in)")
        .hide_label()
        .on_toggle_tx(move |s: &mut App, _tx: &mut Tx| {
            if cfg!(all(target_arch = "wasm32", not(site_preview))) && !s.rules.allow_remote_input {
                s.show_toast("Enable remote input on the host first");
                return;
            }
            let next = !s.stream.allow_remote_input;
            s.stream.allow_remote_input = next;
            #[cfg(any(not(target_arch = "wasm32"), site_preview))]
            { s.rules.allow_remote_input = next; }
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            crate::bridge::stream_set_input(next);
        })
        .build(k)
        .key("live-peek-remote-input");

    row()
        .w_full()
        .gap(12.0)
        .center_y()
        .child(stop)
        .child(text("Remote input").font(k.ty.small_medium).color(k.c.text_base))
        .child(remote)
}

fn stream_mode_label(mode: StreamMode) -> &'static str {
    match mode {
        StreamMode::ActiveWindow => "active window",
        StreamMode::FullDisplay => "full display",
    }
}

/// All / Priority / Approvals pills + numeric app-badge & Mark Read button.
fn filter_pills(s: &App, k: &rune_kit::Kit) -> El {
    let filters = [FeedFilter::All,FeedFilter::Approvals,FeedFilter::Priority,FeedFilter::Archive];
    let current = filters.iter().position(|f| *f == s.feed_filter).unwrap_or(0);
    let control = sliding_bar(s,k,"filter-bar","Feed filters",current,&[
        ("filter-all","All",None),("filter-approvals","Requests",None),
        ("filter-priority","Priority",None),("filter-archive","Archive",None)
    ], move |s,i,_| {
        s.inbox.open = None;
        s.inbox.swipe = rune_kit::SwipeState::new();
        s.review_id = None;
        s.feed_filter = filters[i];
    });
    let bar = theme::glass(s,col().w_full().px(3.).py(3.).child(control),22.);
    let mut actions=row().center_y().w_full().px(6.).gap(8.)
        .child(row().role("button").key("open-devices").label("Devices").center_y().gap(5.).h(44.)
            .child(icon(&marks::COMPUTERS,16.).color(k.c.text_accent))
            .child(text("Devices").font(k.ty.small_medium).color(k.c.text_accent))
            .on_press(|s:&mut App,tx:&mut Tx| {s.devices_open=true;tx.animated();}))
        .child(el().grow(1.));
    if s.tasks.available {
        actions=actions.child(row().role("button").key("open-machine").label("Open machine").center_y().gap(5.).h(44.)
            .child(icon(&TERMINAL_ICON,16.).color(k.c.text_accent))
            .child(text("Machine").font(k.ty.small_medium).color(k.c.text_accent))
            .on_press(|_s:&mut App,tx:&mut Tx| {
                #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                _s.open_machine();
                tx.animated();
            }));
    }
    if s.unread_count()>0 {
        actions=actions.child(text(format!("{} unread",s.unread_count())).font(k.ty.small).color(k.c.text_muted).shrink().truncate())
            .child(el().role("button").key("feed-badge-clear").label("Mark all read").h(44.).center()
                .child(text("Mark all read").font(k.ty.small_medium).color(k.c.text_accent))
                .on_press(|s:&mut App,tx:&mut Tx|{s.mark_all_read();tx.instant();}));
    }
    col().w_full().child(bar).child(actions)

}

static MAIL: Icon = Icon { name:"inbox-mail", view:24.0, body:r#"<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="m3 7 9 6 9-6"/></g>"# };
static CAL: Icon = Icon { name:"inbox-calendar", view:24.0, body:r#"<g stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M8 15h1m4 0h2"/></g>"# };
static CHANNEL: Icon = Icon { name:"inbox-channel", view:24.0, body:r#"<path stroke="currentColor" fill="none" stroke-width="2.6" stroke-linecap="round" d="M10 3 6 21M18 3l-4 18M4 9h17M3 15h17"/>"# };
static SEND: Icon = Icon { name:"inbox-send", view:24.0, body:r#"<path fill="currentColor" d="M2 11 22 3l-4 18-7-6 7-8-10 7Z"/>"# };
static CHAT: Icon = Icon { name:"inbox-chat", view:24.0, body:r#"<path fill="currentColor" d="M12 3C6 3 2 6.8 2 11.6c0 2.8 1.5 5.2 4 6.7L4 22l6-2c7 1 12-3.3 12-8.4C22 6.8 18 3 12 3Z"/>"# };

fn app_icon(s: &App, app: &str, host: &str, request: bool) -> El {
    let tile = el().size(32.0,32.0).radius(8.5).clip_rounded(8.5).center();
    if request || app.eq_ignore_ascii_case("sudoloco") {
        return tile.pixels_fit(brand_icon().pixels(), rune::SurfaceFit::Fill);
    }
    if let Some(img) = s.inbox.icons.get(&(host.to_owned(), app.to_owned())) {
        return tile.pixels_fit(img.pixels(), rune::SurfaceFit::Fit);
    }
    let name = app.to_ascii_lowercase();
    let id = match name.as_str() {
        "code" | "visual studio code" => "vscode",
        "files" | "nautilus" => "file-explorer",
        other => other,
    };
    if matches!(id, "opencode" | "chatgpt" | "openai") {
        let provider = if id == "chatgpt" { "openai" } else { id };
        if let Some(mark) = rune_theme_opencode::provider_icons::named(provider) {
            return tile.fill(theme::c("#FFFFFF")).child(icon(mark, 24.0).color(theme::c("#151619")));
        }
    }
    if let Some(mark) = rune_theme_opencode::app_icons::named(id, false) {
        return tile.fill(theme::c("#FFFFFF")).child(icon(mark, 32.0));
    }
    let (glyph, top, bottom) = match id {
        "mail" | "gmail" | "thunderbird" | "outlook" => (&MAIL,"#51C5FF","#0873E9"),
        "calendar" | "gnome calendar" => (&CAL,"#FF8676","#E6334C"),
        "git" | "gitlab" => (&ic::BRANCH,"#FF9960","#E34726"),
        "github" => (&ic::GITHUB,"#586176","#141623"),
        "deploy" | "docker" => (&ic::CLOUD_UPLOAD,"#48D5AD","#008572"),
        "terminal" | "kitty" | "alacritty" => (&APP_TERMINAL,"#424D62","#101727"),
        "slack" => (&CHANNEL,"#AF55AE","#581856"),
        "telegram" | "telegram desktop" => (&SEND,"#4CC4FF","#0087CB"),
        "discord" | "signal" => (&CHAT,"#7789FF","#5044D2"),
        "messages" | "whatsapp" => (&CHAT,"#63E678","#15AA4B"),
        "chrome" | "chromium" | "firefox" | "brave" => (&ic::GLOBE,"#56C5F6","#135CCB"),
        _ => (&ic::NOTIFICATIONS,"#9AACC1","#55677D"),
    };
    tile.gradient(theme::c(top),theme::c(bottom)).child(icon(glyph,21.0).color(theme::c("#FFFFFF")))
}

fn rule_picker(s: &App, app: &str, k: &rune_kit::Kit) -> El {
    let index = match s.rules.classify_app(app) {
        AppRule::Priority => 0, AppRule::Normal => 1, AppRule::Muted => 2,
    };
    let name = app.to_owned();
    let id = format!("rule-{}",app_name_key(app));
    sliding_bar(s,k,&id,&format!("{app} notification level"),index,&[
        (&format!("{id}-priority"),"Priority",None),(&format!("{id}-normal"),"Normal",None),
        (&format!("{id}-muted"),"Muted",None)
    ],move |s,i,_| s.set_app_rule(&name,[AppRule::Priority,AppRule::Normal,AppRule::Muted][i]))

}

fn feed_row(s: &App, r: &state::FeedRow, k: &rune_kit::Kit) -> El {
    use rune_kit::{SwipeAction, SwipeActionTone, SwipeRow};
    use state::RowAction;
    let n = &r.notification;
    let key = r.key();
    let open = s.inbox.open.as_ref() == Some(&key);
    let request = r.kind == FeedKind::ApprovalWake;
    let outcome = s.inbox.outcomes.get(&key).copied();
    let archived = s.inbox.archived(&key);
    let status = match outcome {
        Some(true) => "Approved",
        Some(false) => "Not approved",
        None if !n.read => "Unread",
        None if request => "Reviewed",
        None => "Read",
    };
    let color = theme::c(theme::palette().success);
    let marker = match outcome {
        Some(false) => icon(&ic::SHIELD, 14.0).color(k.c.text_muted),
        Some(true) => row().child(icon(&ic::CHECK, 13.0).color(color))
            .child(icon(&ic::CHECK, 13.0).color(color)),
        None if n.read => icon(&ic::CHECK, 15.0).color(color),
        None => el(),
    };
    let leading = app_icon(s, &n.app_name, &n.host_id, request);
    let welcome = n.id.starts_with("welcome-");
    let title = if request || welcome { n.summary.clone() } else { n.app_name.clone() };
    let preview = if request || welcome || n.summary.is_empty() { n.body.clone() }
        else if n.body.is_empty() { n.summary.clone() }
        else { format!("{} · {}", n.summary, n.body) };
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    let now = crate::bridge::now_secs();
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    let now = state::SAMPLE_NOW;
    let mut content = col().grow(1.0).shrink().gap(2.0)
        .child(row().center_y().gap(5.0)
            .child(text(title.clone()).font(k.ty.ui_medium).color(k.c.text_base).grow(1.0).shrink().truncate())
            .child(if n.read { el() } else { el().size(7.0,7.0).radius(4.0).fill(theme::c(theme::palette().accent)) })
            .child(marker)
            .child(text(state::ago(n.timestamp,now)).font(k.ty.small).color(k.c.text_muted)));
    if open {
        if !request && !welcome { content = content.child(text(n.summary.clone()).font(k.ty.ui_medium).color(k.c.text_base).wrap()); }
        if !n.body.is_empty() { content = content.child(text(n.body.clone()).font(k.ty.ui).color(k.c.text_base).wrap()); }
        content = content.child(text(format!("{status} · {} UTC", state::hhmm(n.timestamp)))
            .font(k.ty.small).color(k.c.text_muted));
    } else if welcome {
        if !n.body.is_empty() {
            content = content.child(text(n.body.clone()).font(k.ty.ui).color(k.c.text_muted).wrap());
        }
    } else {
        content = content.child(text(preview.replace(['\r','\n'], " ")).font(k.ty.ui).color(k.c.text_muted).truncate());
    }
    if open && !request && !welcome && s.selected_source(&n.host_id) {
        content = content.child(col().pt(8.0).child(rule_picker(s, &n.app_name, k)));
    }
    if welcome {
        if n.id.starts_with("welcome-next-") {
            let quick_shell = Button::new("Quick Shell")
                .variant(ButtonVariant::Neutral)
                .control_size(ControlSize::Small)
                .icon(&TERMINAL_ICON)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.open_quick_shell(ShellTarget::HostIroh);
                    tx.instant();
                })
                .build(k)
                .h(36.)
                .radius(10.)
                .key("welcome-quick-shell");
            let live_peek = Button::new("Live Peek")
                .variant(ButtonVariant::Neutral)
                .control_size(ControlSize::Small)
                .icon(&marks::EYES)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.open_live_peek();
                    tx.instant();
                })
                .build(k)
                .h(36.)
                .radius(10.)
                .key("welcome-live-peek");
            content = content.child(
                row().w_full().pt(6.0).gap(8.0).wrap().child(quick_shell).child(live_peek),
            );
        } else if n.id.starts_with("welcome-intro-") && !s.push_subscribed {
            let enable_alerts = Button::new(if s.push_busy { "Enabling…" } else { "Enable Alerts" })
                .variant(ButtonVariant::Contrast)
                .control_size(ControlSize::Small)
                .disabled(s.push_busy)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    if s.push_busy { return; }
                    s.enable_push_notifications();
                    tx.instant();
                })
                .build(k)
                .h(36.)
                .radius(10.)
                .key("welcome-enable-alerts");
            content = content.child(row().w_full().pt(6.0).child(enable_alerts));
        }
    }
    let action = |id: &str, label: &str, op| {
        let target = key.clone();
        SwipeAction::new(id, label).on_trigger_tx(move |s: &mut App, tx: &mut Tx| {
            s.act_on_row(&target, op);
            tx.instant();
        })
    };
    let tap = key.clone();
    let inner = row().key(format!("notif-{}", n.id)).role("button")
        .label(format!("{title}, {status}, {}", if open { "collapse" } else { "expand" }))
        .w_full().gap(10.0).px(12.0).py(9.0).center_y()
        .child(leading).child(content)
        .on_press(move |s: &mut App, tx: &mut Tx| { s.toggle_row(&tap); tx.instant(); });
    SwipeRow::new(format!("activity-{key}"), key.clone(), &s.inbox.swipe, inner)
        .surface_fill(theme::c(theme::palette().card))
        .leading(action("read", if n.read { "Unread" } else { "Read" }, RowAction::Read(!n.read)).tone(SwipeActionTone::Accent))
        .trailing(action("archive", if archived { "Restore" } else { "Archive" }, RowAction::Archive(!archived)).tone(SwipeActionTone::Warning))
        .trailing(action("delete", "Delete", RowAction::Delete).danger())
        .leading_full_swipe(true).trailing_full_swipe(false)
        .bind(|s: &mut App| &mut s.inbox.swipe).build(k)
}

// # Audit

fn audit_view(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(12.0).py(14.0);

    let search = TextInput::new(&s.audit_query)
        .placeholder("Search command, chain, method…")
        .leading_icon(&ic::MAGNIFYING_GLASS)
        .on_edit(|s: &mut App| &mut s.audit_query)
        .width(None)
        .build(k)
        .key("audit-search")
        .w_full();
    body = body.child(search);

    // Chain verification badge
    let chain = if s.audit.is_empty() {
        text("No signed history loaded").font(k.ty.small).color(k.c.text_muted)
    } else if s.chain.verified {
        Callout::success()
            .title(if cfg!(feature = "alpha") { "Displayed records verified" } else { "Chain Verified" })
            .description(s.chain.detail.clone())
            .build(k)
            .key("chain-verified")
    } else {
        Callout::danger()
            .title(if cfg!(feature = "alpha") { "History could not be verified" } else { "Tamper Detected" })
            .description(s.chain.detail.clone())
            .build(k)
            .key("chain-tampered")
    };
    body = body.child(chain);
    body = body.child(section_title(
        &format!("History · {} records · host-signed", s.audit.len()),
        k,
    ));

    let rows = s.filtered_audit();
    if rows.is_empty() {
        body = body.child(
            el()
                .w_full()
                .py(18.0)
                .center()
                .child(text("No records match.").font(k.ty.small).color(k.c.text_faint)),
        );
    }
    for row in rows {
        body = body.child(audit_row(row.record.clone(), row.expanded, k));
    }

    scroll_panel(body)
}

fn audit_row(rec: sudoloco_protocol::AuditRecord, expanded: bool, k: &rune_kit::Kit) -> El {
    let (badge, variant) = match rec.decision.method {
        DecisionMethod::LocalFingerprint => ("Approved · Local fingerprint", BadgeVariant::Success),
        DecisionMethod::FaceIdIroh => ("Approved · Phone passkey", BadgeVariant::Success),
        DecisionMethod::Replied => ("Replied", BadgeVariant::Neutral),
        DecisionMethod::DeniedByUser => ("Declined", BadgeVariant::Danger),
        DecisionMethod::Timeout => ("Timeout", BadgeVariant::Warning),
        DecisionMethod::OfflineFailFast => ("Offline fail-fast", BadgeVariant::Neutral),
        DecisionMethod::Disarmed => ("Disarmed", BadgeVariant::Neutral),
        DecisionMethod::NoPasskey => ("No passkey", BadgeVariant::Warning),
        DecisionMethod::LocalFallback => ("Local fallback", BadgeVariant::Neutral),
    };
    let approved = rec.decision.approved;

    let head = row()
        .w_full()
        .center_y()
        .gap(8.0)
        .child(
            text(format!("#{:03}", rec.seq))
                .font(k.ty.mono)
                .color(k.c.text_faint),
        )
        .child(text(state::hhmm(rec.request.created_at)).font(k.ty.small).color(k.c.text_faint))
        .child(el().grow(1.0))
        .child(Badge::new(badge).variant(variant).build(k));

    let command = row().w_full().gap(8.0).center_y().child(
        text(rec.request.command.clone())
            .font(k.ty.mono)
            .color(if approved { k.c.text_base } else { k.c.text_muted })
            .wrap()
            .grow(1.0),
    );

    let shot = if cfg!(feature = "alpha") {
        row().child(text(rec.request.hostname.clone()).font(k.ty.small).color(k.c.text_muted).truncate())
    } else if rec.request.screenshot_id.is_some() {
        row()
            .gap(4.0)
            .center_y()
            .child(icon(&ic::PHOTO, 11.0).color(k.c.icon_muted))
            .child(text("screenshot").font(k.ty.small).color(k.c.text_faint))
    } else {
        row().gap(4.0).center_y().child(
            text("no capture").font(k.ty.small).color(k.c.text_faint),
        )
    };

    let expand_hint = row()
        .gap(4.0)
        .center_y()
        .child(
            text(if expanded { "less" } else { "details" })
                .font(k.ty.small)
                .color(k.c.text_muted),
        )
        .child(
            icon(&ic::CHEVRON_DOWN, 10.0)
                .color(k.c.icon_muted)
                .rotate(if expanded { 180.0 } else { 0.0 }),
        );

    let seq = rec.seq;
    let mut card = col()
        .key(format!("audit-{}", rec.seq))
        .role("button")
        .label(format!("Audit record {}", rec.seq))
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(k.radius.md)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::palette().hairline))
        .on_press(move |s: &mut App, tx: &mut Tx| {
            if let Some(row) = s.audit.iter_mut().find(|r| r.record.seq == seq) {
                row.expanded = !row.expanded;
            }
            tx.instant();
        })
        .child(head)
        .child(command)
        .child(
            row()
                .w_full()
                .child(shot)
                .child(el().grow(1.0))
                .child(expand_hint),
        );

    if expanded {
        card = card.child(hairline(theme::c(theme::palette().hairline)));
        if cfg!(feature = "alpha") {
            card = card
                .child(pam_identities(&rec.request, k))
                .child(text(rec.decision.reason.clone()).font(k.ty.small).color(k.c.text_base)
                    .wrap().key(format!("alpha-reason-{seq}")))
                .child(text("Records authentication only. The command may never have run.")
                    .font(k.ty.small).color(k.c.text_muted).wrap());
        } else {
            card = card.child(detail_kv("method", &format!("{:?}", rec.decision.method), k))
                .child(detail_kv(
                    "exit code",
                    &rec.exit_code.map(|c| c.to_string()).unwrap_or_else(|| "—".into()),
                    k,
                ));
        }
        card = card
            .child(detail_kv(
                "decided in",
                &format!("{} ms", rec.duration_ms.unwrap_or(0)),
                k,
            ))

            .child(
                col()
                    .w_full()
                    .gap(5.0)
                    .child(text("process chain").font(k.ty.small).color(k.c.text_faint))
                    .child(process_chain(&rec.request.process_chain, k)),
            )
            .child(
                col()
                    .w_full()
                    .gap(2.0)
                    .child(text("audit hash").font(k.ty.small).color(k.c.text_faint))
                    .child(
                        text(rec.hash.clone())
                            .font(k.ty.mono)
                            .color(k.c.text_muted)
                            .truncate_middle(),
                    ),
            );
    }

    card
}

fn process_chain(chain: &[String], k: &rune_kit::Kit) -> El {
    let mut row = row().w_full().gap(5.0).center_y();
    let last = chain.len().saturating_sub(1);
    for (i, proc) in chain.iter().enumerate() {
        row = row.child(
            el()
                .px(8.0)
                .py(3.0)
                .radius(9.0)
                .fill(k.c.layer_02)
                .child(text(proc.clone()).font(k.ty.small).color(k.c.text_muted)),
        );
        if i != last {
            row = row.child(icon(&ic::CHEVRON_RIGHT, 9.0).color(k.c.icon_faint));
        }
    }
    row
}

fn detail_kv(label: &str, value: &str, k: &rune_kit::Kit) -> El {
    row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(text(label).font(k.ty.small).color(k.c.text_faint))
        .child(el().grow(1.0))
        .child(text(value).font(k.ty.mono).color(k.c.text_muted))
}

// # Deadbolt

fn deadbolt_view(s: &App, k: &rune_kit::Kit, reduced: bool) -> El {
    let safe = safe::safe(if reduced { if s.vault_unlocked {1.} else {0.} } else { s.safe_progress });
    let mut body = col().w_full().gap(14.0).py(14.0);

    if !s.link.is_direct() {
        body = body.child(
            Callout::warning()
                .title("Direct P2P required")
                .description(format!(
                    "Deadbolt RPCs transit only the iroh stream between paired NodeIDs. \
                     Reconnect to {} over direct P2P to unlock the vault.",
                    s.host.hostname
                ))
                .build(k)
                .key("vault-locked-callout"),
        );
        body = body.child(
            col()
                .key("vault-sealed")
                .w_full()
                .py(30.0)
                .gap(10.0)
                .center()
                .child(icon(&marks::SAFE, 52.).color(k.c.text_accent))
                .child(text("Vault sealed").font(k.ty.ui_medium).color(k.c.text_muted))
                .child(
                    text("Direct iroh only — relays can't open it.")
                        .font(k.ty.small)
                        .color(k.c.text_faint),
                ),
        );
        return scroll_panel(body);
    }

    if !s.vault_unlocked {
        body = body.child(
            status::sealed(k,safe).key("vault-locked-callout"),
        );
        body = body.child(
            Button::new("Unlock · Face ID")
                .variant(ButtonVariant::Submit)
                .control_size(ControlSize::Large)
                .icon(&FACE_ID)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.unlock_vault();
                    tx.instant();
                })
                .build(k)
                .h(50.).radius(16.).w_full().max_w(256.).self_center().key("vault-unlock"),
        );
        if !s.secret_leases.is_empty() {
            body = body.child(section_title("Active secret leases", k));
            body = body.child(secret::lease_list(s, k));
        }
        return scroll_panel(body);
    }

    // Unlocked
    let lock = Button::new("Lock")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Small)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.lock_vault();
            tx.instant();
        })
        .build(k).h(44.).radius(14.);

    let remaining = s.vault_ttl_secs;
    let head = row()
        .w_full()
        .gap(10.0)
        .center_y()
        .child(
            safe,
        )
        .child(
            col().grow(1.).shrink()
                .gap(2.0)
                .child(text(s.browser.catalog.vaults.iter().find(|v|v.id==s.browser.catalog.vault).map(|v|v.name.clone()).unwrap_or_else(||"Deadbolt".into())).font(k.ty.ui_medium).color(k.c.text_base))
                .child(
                    row()
                        .gap(6.0)
                        .center_y().w_full()
                        .child(el().size(6.0, 6.0).radius(3.0).fill(k.c.success.fg))
                        .child(
                            text(format!(
                                "{} · {}:{:02} left",
                                s.host.hostname, remaining / 60, remaining % 60
                            ))
                            .font(k.ty.small)
                            .color(k.c.text_muted).shrink().truncate(),
                        ),
                ),
        )

        .child(lock);
    body = body.child(card(head, k));

    body = body.child(vault::controls(s,k));
    let mut list = col().key("vault-list").w_full().gap(8.0);
    for item in s.filtered_vault() {
        let id = item.id.clone();
        let revealed = item.revealed;

        let eye = rune_kit::IconButton::new(&ic::EYE)
            .label(if revealed { "Hide secret" } else { "Reveal secret" })
            .variant(rune_kit::IconButtonVariant::Neutral)
            .control_size(ControlSize::Small)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if let Some(v) = s.vault.iter_mut().find(|v| v.id == id) {
                    v.revealed = !v.revealed;
                    s.browser.reveal_secs=if v.revealed{10}else{0};
                }
                tx.instant();
            })
            .build(k).size(44.,44.).radius(14.).key(format!("reveal-{}",item.id));

        let copy_id = item.id.clone();
        let copy = rune_kit::IconButton::new(&ic::COPY)
            .label("Copy secret")
            .variant(rune_kit::IconButtonVariant::Neutral)
            .control_size(ControlSize::Small)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if let Some(v)=s.vault.iter().find(|v|v.id==copy_id && s.vault_unlocked){
                    #[cfg(all(target_arch="wasm32",not(site_preview)))]
                    {
                        let secret=v.secret.clone();
                        let app=s.app_handle.clone();
                        wasm_bindgen_futures::spawn_local(async move{
                            let ok=crate::bridge::copy_vault_field(&secret).await.as_bool()==Some(true);
                            if let Some(app)=app{app.update(move|s,tx|{
                                s.show_toast(if ok{"Copied · clipboard may keep this value"}else{"Clipboard unavailable"});
                                tx.instant();
                            });}
                        });
                        tx.instant();
                    }
                    #[cfg(any(not(target_arch="wasm32"),site_preview))]
                    tx.copy(v.secret.clone());
                }
            })
            .build(k).size(44.,44.).radius(14.);

        if item.id == "field" {
            let countdown = if revealed { s.browser.reveal_secs.min(s.browser.field_secs) } else { s.browser.field_secs };
            let mut field = col().w_full().gap(8.).px(12.).py(10.).radius(k.radius.md)
                .fill(k.c.layer_01).key("vault-field")
                .child(row().center_y().w_full().gap(6.)
                    .child(col().grow(1.).shrink().gap(3.)
                        .child(text(item.name.clone()).font(k.ty.ui_medium).color(k.c.text_base).truncate_middle())
                        .child(text(format!("{} in {countdown}s", if revealed {"Hides"} else {"Clears"}))
                            .font(k.ty.small).color(k.c.text_muted)))
                    .child(eye).child(copy));
            if revealed {
                field = field.child(text(item.secret.clone()).font(k.ty.mono).color(k.c.text_base).wrap());
            }
            list = list.child(field);
            continue;
        }
        let mask = if revealed {
            item.secret.clone()
        } else {
            "\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}".to_string()
        };

        list = list.child(
            row()
                .key(format!("vault-{}", item.id))
                .w_full()
                .gap(10.0)
                .center_y()
                .px(12.0)
                .py(10.0)
                .radius(k.radius.md)
                .fill(k.c.layer_01)
                .border(1.0, theme::c(theme::palette().hairline))
                .child(
                    col()
                        .gap(2.0)
                        .grow(1.0)
                        .child(text(item.name.clone()).font(k.ty.ui).color(k.c.text_base))
                        .child(
                            text(item.username.clone())
                                .font(k.ty.mono)
                                .color(k.c.text_faint)
                                .truncate_middle(),
                        ),
                )
                .child(
                    text(mask)
                        .font(k.ty.mono)
                        .color(if revealed { k.c.text_base } else { k.c.text_faint })
                        .truncate_middle(),
                )
                .child(eye)
                .child(copy),
        );
    }
    body = body.child(list);

    body = body.child(section_title("Active secret leases", k));
    body = body.child(secret::lease_list(s, k));

    scroll_panel(body)
}

// # Settings (Prefs)

/// The Prefs tab: a short grouped list of rows — General, Hosts, Notifications,
/// Face ID, Privacy, About — each row opening its own sub-screen with a back
/// button that returns here. Nothing else lives on the list.
fn settings_view(s: &App, k: &rune_kit::Kit) -> El {
    match s.prefs_pane {
        PrefsPane::List => prefs_list(s, k),
        PrefsPane::General => prefs_general(s, k),
        PrefsPane::Hosts => prefs_hosts(s, k),
        PrefsPane::Notifications => prefs_notifications(s, k),
        PrefsPane::FaceId => prefs_face_id(s, k),
        PrefsPane::Privacy => prefs_privacy(s, k),
        PrefsPane::About => prefs_about(s, k),
    }
}

/// One Preferences list row: a small leading icon tile, the title, a short
/// value line, and a chevron — the iOS inset-grouped row shape.
fn prefs_row(
    key: &str,
    glyph: &'static Icon,
    title: &str,
    value: &str,
    pane: PrefsPane,
    k: &rune_kit::Kit,
) -> El {
    row()
        .key(key)
        .role("button")
        .label(format!("Open {title}"))
        .w_full()
        .gap(10.0)
        .px(14.0)
        .py(11.0)
        .center_y()
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.prefs_pane = pane;
            tx.instant();
        })
        .child(
            el()
                .size(28.0, 28.0)
                .radius(8.0)
                .fill(theme::c("#201E1B"))
                .border(1.,theme::tint("#F1C876",0.36))
                .center()
                .child(icon(glyph, 16.0).color(theme::c("#F1C876"))),
        )
        .child(
            text(title.to_string())
                .font(k.ty.ui_medium)
                .color(k.c.text_base),
        )
        .child(el().grow(1.0))
        .child(
            text(value.to_string())
                .font(k.ty.small)
                .color(k.c.text_faint)
                .truncate(),
        )
        .child(icon(&ic::CHEVRON_RIGHT, 12.0).color(k.c.icon_muted))
}

fn back_button(key:&str, label:&str, _k:&rune_kit::Kit, action:impl Fn(&mut App)+'static)->El {
    let p = theme::palette();
    el().key(key).role("button").label(label).size(44.,44.).radius(22.).center()
        .gradient(theme::c("#28262a"),theme::c("#0c0b10"))
        .border_gradient(1.,theme::c(p.rim),theme::tint(p.rim,0.6))
        .press_scale(0.92).press_fill(theme::tint(p.accent,0.24))
        .child(icon(&arrival::BACK,36.).color(rune::Color::WHITE))
        .on_press(move |s:&mut App,tx:&mut Tx| {action(s);tx.animated();})
}

/// The six-row Preferences list.
fn prefs_list(s: &App, k: &rune_kit::Kit) -> El {
    let armed = if s.remote_armed { "Armed" } else { "Disarmed" };
    let fail_fast = if s.rules.fail_fast_offline { "on" } else { "off" };
    let general_value = format!("{armed} · fail-fast {fail_fast}");
    let hosts_value = format!("{} paired", s.hosts.len());
    let notif_value = if s.rules.forward_enabled {
        format!("Forwarding · {} apps", s.discovered_apps.len())
    } else {
        "Forwarding off".to_string()
    };
    let faceid_value: &str = if s.passkey_enrolled { "Enrolled" } else { "Set up" };
    let privacy_value = match s.rules.screenshot_mode {
        ScreenshotMode::Off => "No capture",
        ScreenshotMode::ActiveWindow => "Window capture",
        ScreenshotMode::FullDisplay => "Full display",
    };

    let mut body = col().key("prefs-list").w_full().gap(22.0).py(18.0);
    let mode = theme::appearance();
    let values = ["system","light","dark"];
    let selected = values.iter().position(|v| *v == mode).unwrap_or(0);
    let modes = col().w_full().px(5.).py(5.).child(sliding_bar(s,k,"appearance","Appearance",selected,&[
        ("theme-system","System",None),("theme-light","Light",None),("theme-dark","Dark",None)
    ],move |_,_i,_| {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        crate::bridge::set_appearance(values[_i]);
        #[cfg(all(target_arch = "wasm32", site_preview))]
        crate::showcase::APPEARANCE.set(values[_i]);
    }));
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    let locked = crate::bridge::lock_enabled();
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    let locked = false;
    let lock = row().key("app-lock").role("button").label("App Lock").center_y().w_full().h(52.0).px(16.0).gap(10.0)
        .child(icon(&FACE_ID,22.0).color(k.c.text_accent))
        .child(text("App Lock").font(k.ty.ui_medium).color(k.c.text_base))
        .child(el().grow(1.0))
        .child(text(if locked { "On" } else { "Off" }).font(k.ty.ui).color(k.c.text_muted))
        .child(icon(&ic::CHEVRON_RIGHT,15.0).color(k.c.text_faint))
        .on_press(|_app: &mut App, _: &mut Tx| {
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            crate::bridge::lock_settings();
            #[cfg(all(target_arch = "wasm32", site_preview))]
            _app.show_toast("App Lock requires an installed app");
        });
    body = body.child(theme::group(col().w_full().child(modes).child(hairline(k.c.border_muted)).child(lock)));
    let mut rows = col().w_full();
    let mut first = true;
    for (key, glyph, title, value, pane) in [
        (
            "prefs-general",
            &ic::SLIDERS,
            "General",
            general_value.as_str(),
            PrefsPane::General,
        ),
        (
            "prefs-hosts",
            &marks::COMPUTERS,
            "Hosts",
            hosts_value.as_str(),
            PrefsPane::Hosts,
        ),
        (
            "prefs-notifications",
            &ic::NOTIFICATIONS,
            "Notifications",
            notif_value.as_str(),
            PrefsPane::Notifications,
        ),
        (
            "prefs-faceid",
            &FACE_ID,
            "Face ID",
            faceid_value,
            PrefsPane::FaceId,
        ),
        (
            "prefs-privacy",
            &ic::EYE,
            "Privacy",
            privacy_value,
            PrefsPane::Privacy,
        ),
        (
            "prefs-about",
            &ic::INFO,
            "About",
            "v0.2",
            PrefsPane::About,
        ),
    ] {
        if matches!(pane, PrefsPane::Notifications | PrefsPane::About) {
            body = body.child(theme::group(rows));
            rows = col().w_full();
            first = true;
        }
        if !first {
            rows = rows.child(hairline(theme::c(theme::palette().hairline)));
        }
        first = false;
        rows = rows.child(prefs_row(key, glyph, title, value, pane, k));
    }

    body = body.child(theme::group(rows));
    #[cfg(feature="design-lab")]
    {body=body.child(devices::lab(s,k));}
    scroll_panel(body)
}

/// General: the two master switches that decide how the host answers.
fn prefs_general(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    let mut master = col().w_full().gap(12.0);
    master = master.child(switch_row(
        "remote-armed",
        "Remote sudo armed",
        "Challenges require this device; disarmed answers locally.",
        s.remote_armed,
        |s: &mut App, on: bool| s.remote_armed = on,
        k,
    ));
    master = master.child(switch_row(
        "fail-fast",
        "Fail-fast offline",
        "With no peer and a dead push wake the host answers at once.",
        s.rules.fail_fast_offline,
        |s: &mut App, on: bool| s.rules.fail_fast_offline = on,
        k,
    ));
    body = body.child(card(master, k));
    scroll_panel(body)
}

/// Hosts: the paired host card, pairing, and the host switcher.
fn prefs_hosts(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);
    body = body.child(paired_host_card(s, k));
    body = body.child(
        col()
            .w_full()
            .gap(8.0)
            .child(
                Button::new("Add device")
                    .variant(ButtonVariant::Submit)
                    .control_size(ControlSize::Large).expanded(true)
                    .icon(&QR_ICON)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.adding_host = true;
                        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
                        tx.animated();
                    })
                    .build(k)
                    .h(48.).radius(15.).w_full().max_w(294.).self_center().key("settings-pair-btn"),
            )
            .child(
                Button::new("Switch Host")
                    .variant(ButtonVariant::GhostMuted)
                    .control_size(ControlSize::Large).expanded(true)
                    .icon(&marks::COMPUTERS)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        drop(s.host_switcher_sheet.open_at(rune_kit::SheetDetent::Medium));
                        tx.animated();
                    })
                    .build(k)
                    .h(48.).radius(15.).w_full().max_w(294.).self_center().key("settings-switch-host-btn"),
            ),
    );
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    if s.app_handle.is_some() && !s.host.node_id.is_empty() && !s.hosts.is_empty() {
        let node = s.host.node_id.clone();
        let removal = col().w_full().gap(8.)
            .child(text("Remove access").font(k.ty.ui_medium).color(k.c.text_base))
            .child(text("Forgetting this computer only removes its profile from this phone. Your passkeys and notification subscriptions stay in place.").font(k.ty.small).color(k.c.text_muted).wrap())
            .child(Button::new("Forget this computer").variant(ButtonVariant::Danger)
                .control_size(ControlSize::Large).expanded(true)
                .on_press(move |_: &mut App, _: &mut Tx| crate::bridge::forget_host(&node))
                .build(k).h(46.).radius(15.).w_full().key("forget-host"))
            .child(text("To revoke this phone’s direct access, run these on the computer as the daemon owner. Use the phone’s full 64-character ID from the first command.").font(k.ty.small).color(k.c.text_muted).wrap())
            .child(text("loco status").font(k.ty.mono).color(k.c.text_base).wrap())
            .child(text("loco revoke <phone-id>").font(k.ty.mono).color(k.c.text_base).wrap());
        body = body.child(card(removal,k));
    }
    scroll_panel(body)
}

/// Notifications: delivery switches, push wakes, per-app rules, clear badges.
fn prefs_notifications(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    // Delivery switches.
    let quiet = s.rules.quiet_hours.clone().unwrap_or(sudoloco_protocol::QuietHours {
        enabled: false,
        start_hour: 23,
        end_hour: 7,
    });
    let mut delivery = col().w_full().gap(12.0);
    delivery = delivery.child(switch_row(
        "forward-notifications",
        "Forward desktop notifications",
        "Send app alerts from this computer. Approval requests stay on.",
        s.rules.forward_enabled,
        |s: &mut App, on: bool| s.delivery(sudoloco_protocol::DeliveryChange::Forward(on)),
        k,
    ));
    delivery = delivery.child(switch_row(
        "quiet-hours",
        &format!("Quiet hours ({}:00 – {}:00)", quiet.start_hour, quiet.end_hour),
        "Only Priority apps and sudo approvals break through.",
        quiet.enabled,
        |s: &mut App, on: bool| {
            let mut q = s.rules.quiet_hours.clone().unwrap_or(sudoloco_protocol::QuietHours {
                enabled: false, start_hour: 23, end_hour: 7,
            });
            q.enabled = on;
            s.delivery(sudoloco_protocol::DeliveryChange::Quiet(q));
        },
        k,
    ));
    if quiet.enabled {
        for (start, label, hour) in [(true,"From",quiet.start_hour),(false,"Until",quiet.end_hour)] {
            let mut line = row().w_full().center_y().gap(10.0)
                .child(text(label).font(k.ty.ui_medium).color(k.c.text_base)).child(el().grow(1.0));
            for (delta, symbol) in [(23,"−"), (1,"+")] {
                if delta == 1 { line = line.child(text(format!("{hour:02}:00")).font(k.ty.mono).color(k.c.text_base)); }
                line = line.child(el().role("button").label(format!("{label} {symbol} one hour"))
                    .size(44.,44.).radius(22.).fill(k.c.layer_02).center()
                    .child(text(symbol).font(k.ty.body_medium).color(k.c.text_accent))
                    .on_press(move |s: &mut App, tx: &mut Tx| {
                        if let Some(mut q) = s.rules.quiet_hours.clone() {
                            let h = if start { &mut q.start_hour } else { &mut q.end_hour };
                            *h = (*h + delta) % 24;
                            if q.start_hour == q.end_hour { s.show_toast("Choose different start and end times"); }
                            else { s.delivery(sudoloco_protocol::DeliveryChange::Quiet(q)); }
                            tx.instant();
                        }
                    }));
            }
            delivery = delivery.child(line);
        }
        delivery = delivery.child(text("Uses the computer’s local time").font(k.ty.small).color(k.c.text_muted));
    }
    body = body.child(section_title("Delivery", k));
    body = body.child(card(delivery, k));

    // Push wakes: subscription + test, device-level.
    body = body.child(section_title("Push", k));
    let subscribe_label = if s.push_busy {
        "Enabling…"
    } else if s.push_subscribed {
        "Subscribed ✓"
    } else {
        "Subscribe"
    };
    let subscribe = Button::new(subscribe_label)
        .variant(if s.push_subscribed {
            ButtonVariant::Neutral
        } else {
            ButtonVariant::Contrast
        })
        .control_size(ControlSize::Regular)
        .disabled(s.push_busy)
        .on_press(|s: &mut App, tx: &mut Tx| {
            if s.push_busy { return; }
            s.enable_push_notifications();
            tx.instant();
        })
        .build(k).h(44.).radius(14.)
        .grow(1.0)
        .key("settings-push-subscribe");
    let test = Button::new("Test push")
        .variant(ButtonVariant::Neutral)
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            if let Some(handle) = s.app_handle.clone() {
                wasm_bindgen_futures::spawn_local(async move {
                    let result = crate::bridge::send_test_wake().await;
                    handle.update(move |s, tx| {
                        s.show_toast(result.unwrap_or_else(|e| format!("Test push failed: {e}")));
                        tx.instant();
                    });
                });
            }
            #[cfg(any(not(target_arch = "wasm32"), site_preview))]
            s.show_toast("Test push preview");
            tx.instant();
        })
        .build(k).h(44.).radius(14.)
        .grow(1.0)
        .key("settings-push-test");
    let mut push = col()
        .w_full()
        .gap(10.0);
    if s.notification_status == "denied" {
        push = push
            .child(
                Callout::warning()
                    .title("Notifications blocked")
                    .description("Notifications are blocked. Open iOS Settings → Notifications → SudoLoco → Allow Notifications.")
                    .build(k)
                    .key("settings-push-denied-callout"),
            )
            .child(
                Button::new("Re-check")
                    .variant(ButtonVariant::Neutral)
                    .control_size(ControlSize::Regular)
                    .expanded(true)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.refresh_notification_status();
                        tx.instant();
                    })
                    .build(k)
                    .h(44.)
                    .radius(14.)
                    .w_full()
                    .key("settings-push-recheck"),
            );
    } else if s.notification_status == "needs-homescreen" {
        push = push.child(
            Callout::warning()
                .title("Add to Home Screen")
                .description("Add SudoLoco to your Home Screen (Share ↑ → Add to Home Screen) to receive push alerts.")
                .build(k)
                .key("settings-push-homescreen-callout"),
        );
    }
    let push = push
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(subscribe)
                .child(test),
        )
        .child(
            text("Push alerts wake sudoLoco without including command details.")
                .font(k.ty.small)
                .color(k.c.text_faint)
                .wrap(),
        );
    body = body.child(card(push, k));

    // Per-app rules: the synced rules blob's app_rules, one selector per app.
    body = body.child(section_title("Per-app rules", k))
        .child(text(format!("On {} · Priority bypasses quiet hours. Muted apps stay on the computer.", s.host.hostname))
            .font(k.ty.small).color(k.c.text_muted).wrap());
    let mut apps = col().w_full().gap(10.0);
    for app in &s.discovered_apps {
        let host = &s.host.node_id;
        apps = apps.child(col().w_full().gap(6.0).key(format!("app-{}", app_name_key(app)))
            .child(row().w_full().center_y().gap(10.0)
                .child(app_icon(s,app,host,false))
                .child(text(app.clone()).font(k.ty.ui_medium).color(k.c.text_base).truncate()))
            .child(rule_picker(s,app,k)));
    }
    if s.discovered_apps.is_empty() {
        apps = apps.child(text("Apps appear here after their first notification.").font(k.ty.ui).color(k.c.text_muted).wrap());
    }
    body = body.child(card(apps, k));

    body = body.child(
        Button::new("Clear Badges").icon(&ic::CHECKLIST)
            .variant(ButtonVariant::Neutral)
            .control_size(ControlSize::Regular)
            .expanded(true)
            .on_press(|s: &mut App, tx: &mut Tx| {
                s.mark_all_read();
                tx.instant();
            })
            .build(k).h(48.).radius(15.).w_full().max_w(276.).self_center()
            .key("settings-clear-badges"),
    );
    scroll_panel(body)
}

/// Face ID: passkey enrollment for approvals and vault unlock.
fn prefs_face_id(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    let enrolled = s.passkey_enrolled;
    let status = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .gap(10.0)
            .center_y()
            .child(
                el()
                    .size(34.0, 34.0)
                    .radius(10.0)
                    .fill(if enrolled { k.c.success.bg } else { k.c.layer_02 })
                    .center()
                    .child(
                        icon(&FACE_ID, 16.0)
                            .color(if enrolled { k.c.success.fg } else { k.c.icon_base }),
                    ),
            )
            .child(
                col()
                    .gap(2.0)
                    .child(
                        text("Face ID passkey")
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base),
                    )
                    .child(
                        text(if enrolled { "Enrolled" } else { "Not enrolled" })
                            .font(k.ty.small)
                            .color(if enrolled { k.c.success.fg } else { k.c.text_faint }),
                    ),
            ),
    );

    let enroll_label = if enrolled && !s.pairing_busy { "Re-enroll Face ID" } else { s.pairing_label() };
    let enroll = Button::new(enroll_label)
        .variant(if enrolled {
            ButtonVariant::GhostMuted
        } else {
            ButtonVariant::Submit
        })
        .control_size(ControlSize::Regular)
        .icon(&FACE_ID)
        .expanded(true)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.enroll_passkey();
            tx.instant();
        })
        .build(k).h(48.).radius(15.).w_full().max_w(276.).self_center()
        .key("prefs-enroll-passkey-btn");

    let card_body = status
        .child(enroll)
        .child(
            text("Approvals and vault unlock use a WebAuthn key in the Secure Enclave.")
                .font(k.ty.small)
                .color(k.c.text_faint)
                .wrap(),
        );
    body = body.child(card(card_body, k));
    scroll_panel(body)
}

/// Privacy: screenshot capture, remote input, and the policy script.
fn prefs_privacy(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    // Screenshot capture mode + blocklist + offline archive.
    body = body.child(section_title("Screenshot capture", k));
    let mode_idx = match s.rules.screenshot_mode {
        ScreenshotMode::Off => 0,
        ScreenshotMode::ActiveWindow => 1,
        ScreenshotMode::FullDisplay => 2,
    };
    let mode = if cfg!(all(target_arch = "wasm32", not(site_preview))) {
        let state = ["Off", "Active window", "Full display"][mode_idx];
        text(format!("{state} · Read only. Change capture settings on {}.", s.host.hostname))
            .font(k.ty.ui).color(k.c.text_muted).wrap()
    } else { sliding_bar(s,k,"screenshot-mode","Screenshot capture mode",mode_idx,&[
        ("capture-off","Off",None),("capture-window","Window",None),("capture-display","Display",None)
    ],|s,i,_| {
            s.rules.screenshot_mode = [ScreenshotMode::Off,ScreenshotMode::ActiveWindow,ScreenshotMode::FullDisplay][i];
        }) };

    let mut blocklist = row().w_full().gap(5.0).flex_wrap();
    for pattern in &s.rules.screenshot_blocklist {
        blocklist = blocklist.child(
            el()
                .px(8.0)
                .py(3.0)
                .radius(9.0)
                .fill(k.c.layer_02)
                .border(1.0, theme::c(theme::palette().hairline))
                .child(text(pattern.clone()).font(k.ty.small).color(k.c.text_muted)),
        );
    }

    // Phase 2: the data path in one short line. Live captures ride the direct
    // iroh stream; nothing is archived in cloud storage.
    let path_line = "Live captures ride the direct iroh stream.";

    let privacy = col()
        .w_full()
        .gap(10.0)
        .child(mode)
        .child(
            text("Never captured on the host:")
                .font(k.ty.small)
                .color(k.c.text_faint)
                .wrap(),
        )
        .child(blocklist)
        .child(hairline(theme::c(theme::palette().hairline)))
        .child(
            text(path_line)
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap(),
        );
    body = body.child(card(privacy, k));

    // Live Peek remote input (mirrors the sheet's opt-in switch).
    body = body.child(section_title("Live Peek", k));
    let remote = col().w_full().gap(12.0).child(switch_row(
        "allow-remote-input",
        "Remote input",
        "Forwards touches & keys over iroh — off by default.",
        s.rules.allow_remote_input,
        |s: &mut App, on: bool| {
            s.rules.allow_remote_input = on;
            s.stream.allow_remote_input = on;
        },
        k,
    ));
    body = body.child(card(remote, k));

    // Phase 4: the psychoscript policy editor — dry-run against sample contexts
    // right here on the device, with "allow" structurally impossible.
    body = body.child(section_title("Policy Script", k));
    let editor = TextArea::new(&s.policy_edit)
        .label("Policy script")
        .placeholder("function routeNotification(ctx) { … }")
        .rows(8)
        .auto_grow(4, 16)
        .return_inserts_newline(true)
        .on_edit(|s: &mut App| &mut s.policy_edit)
        .width(None)
        .build(k)
        .key("policy-editor")
        .w_full();

    let dry_run = Button::new("Dry-Run Policy")
        .variant(ButtonVariant::Contrast)
        .control_size(ControlSize::Regular)
        .icon(&ic::FLASK)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.dry_run_policy();
            tx.instant();
        })
        .build(k).h(48.).radius(15.).w_full().max_w(276.).self_center()
        .key("policy-dry-run");

    let mut policy = col()
        .key("policy-card")
        .w_full()
        .gap(10.0)
        .child(editor)
        .child(
            row()
                .w_full()
                .child(dry_run)
                .child(el().grow(1.0)),
        );
    if s.policy_saving {
        policy = policy.child(text("Awaiting host confirmation…").font(k.ty.small).color(k.c.text_muted));
    } else if s.policy_dirty() {
        let status = if s.policy_conflict {
            "The host policy changed. Your draft is still here."
        } else { "Local draft. Dry runs do not change the host policy." };
        policy = policy.child(text(status).font(k.ty.small).color(k.c.text_muted).wrap())
            .child(Button::new("Discard draft").on_press(|s: &mut App, tx: &mut Tx| {
                s.reset_policy_draft();
                tx.instant();
            }).build(k).key("policy-discard"));
        if s.policy_conflict {
            let active = s.rules.policy_script.as_deref().unwrap_or("No active script");
            policy = policy.child(text(format!("Current host policy\n{active}")).font(k.ty.mono).wrap())
                .child(Button::new("Keep draft against this version")
                    .on_press(|s:&mut App,tx:&mut Tx| {s.policy_conflict=false; tx.instant();})
                    .build(k).key("policy-rebase"));
        } else if !s.view_only && s.passkey_enrolled {
            let label = if s.policy_edit.text.is_empty() { "Remove host policy" } else { "Apply to host" };
            policy = policy.child(Button::new(label).variant(ButtonVariant::Submit)
                .on_press(|s:&mut App,tx:&mut Tx| {s.apply_policy(); tx.instant();})
                .build(k).key("policy-apply").h(48.));
        }
    } else {
        policy = policy.child(text(if s.rules.policy_script.is_some() {"Active on host"} else {"No host script"})
            .font(k.ty.small).color(k.c.text_muted));
    }
    body = body.child(card(policy, k));

    scroll_panel(body)
}

/// About: version, plane, and the setup status at a glance.
fn prefs_about(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    let face_id = if s.passkey_enrolled { "enrolled" } else { "not enrolled" };
    let push = if s.push_subscribed { "active" } else { "off" };
    let about = col()
        .w_full()
        .gap(10.0)
        .child(detail_kv("app", "sudoloco — zero-trust remote sudo", k))
        .child(detail_kv("version", "0.2 (sudoloco)", k))
        .child(detail_kv("plane", "iroh P2P · Cloudflare wakes", k))
        .child(detail_kv("hosts", &format!("{} paired", s.hosts.len()), k))
        .child(detail_kv("face id", face_id, k))
        .child(detail_kv("push", push, k));
    body = body.child(card(about, k));
    scroll_panel(body)
}

mod status;
mod devices;

fn paired_host_card(s: &App, k: &rune_kit::Kit) -> El {
    let status_dot = match s.link {
        Link::Direct { .. } => k.c.success.fg,
        Link::Relay => k.c.warning.fg,
        Link::Offline { .. } => k.c.danger.fg,
    };

    let head = row()
        .w_full()
        .gap(10.0)
        .center_y()
        .child(
            el()
                .size(34.0, 34.0)
                .radius(10.0)
                .fill(k.c.layer_02)
                .center()
                .child(icon(&marks::COMPUTERS, 16.0).color(k.c.icon_base)),
        )
        .child(
            col().w(1.0).grow(1.0).shrink()
                .gap(2.0)
                .child(text(s.host.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base).truncate_middle())
                .child(
                    row()
                        .gap(6.0)
                        .center_y()
                        .child(el().size(6.0, 6.0).radius(3.0).fill(status_dot))
                        .child(text(s.link.label()).font(k.ty.small).color(k.c.text_muted)),
                ),
        );

    let id = &s.host.node_id;
    let short = if id.chars().count() > 17 {
        let first: String = id.chars().take(8).collect();
        let last: String = id.chars().skip(id.chars().count() - 8).collect();
        format!("{first}…{last}")
    } else { id.clone() };
    let node_copy = id.clone();
    let copy = el().key("node-copy").role("button").label("Copy full node ID")
        .size(44.0,44.0).radius(22.0).center().fill(theme::tint(theme::palette().rim,0.85))
        .child(icon(&ic::COPY,18.0).color(k.c.text_accent))
        .on_press(move |_: &mut App, tx: &mut Tx| { tx.copy(node_copy.clone()); });
    let details = col().w(1.0).grow(1.0).shrink().gap(4.0)
        .child(text("Pinned node ID").font(k.ty.small).color(k.c.text_muted))
        .child(text(short).font(k.ty.mono).color(k.c.text_base).truncate_middle().key("node-id"));
    let node = row().w_full().center_y().gap(8.0).pl(12.0).pr(6.0).py(6.0).radius(16.0)
        .fill(theme::tint("#8893AD",0.09)).child(details).child(copy);
    theme::group(col().key("host-card").w_full().clip_rounded(22.0)
        .child(el().w_full().px(10.).pt(10.).child(status::scene(s, id, s.link, k).key("host-scene")))
        .child(col().w_full().px(16.0).py(8.0).gap(6.0).child(head).child(node)))
}

fn switch_row(
    key: &str,
    label: &str,
    description: &str,
    checked: bool,
    toggle: impl Fn(&mut App, bool) + Clone + 'static,
    k: &rune_kit::Kit,
) -> El {
    if cfg!(all(target_arch = "wasm32", not(site_preview))) && !matches!(key, "quiet-hours" | "forward-notifications") {
        let state = if checked { "On" } else { "Off" };
        return col().key(format!("managed-{key}")).w_full().gap(3.)
            .child(text(format!("{label} · {state}")).font(k.ty.ui_medium).color(k.c.text_base).wrap())
            .child(text(format!("{description} Read only. Change this in the computer’s desktop controls."))
                .font(k.ty.small).color(k.c.text_muted).wrap());
    }
    let key = key.to_string();
    let toggle_key = key.clone();
    // The title and description stack on the left at full width; the switch
    // itself sits on the right carrying only its accessible label — the
    // description never gets squeezed into a narrow middle column.
    let switch = Switch::new(checked)
        .label(label)
        .hide_label()
        .on_toggle_tx(move |s: &mut App, _tx: &mut Tx| {
            let next = !checked_of(s, &toggle_key);
            toggle(s, next);
        })
        .build(k)
        .key(format!("switch-{key}"));

    row()
        .key(format!("switch-row-{key}"))
        .w_full()
        .gap(10.0)
        .center_y()
        .child(
            col()
                .grow(1.0)
                .gap(2.0)
                .child(
                    text(label.to_string())
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .wrap(),
                )
                .child(
                    text(description.to_string())
                        .font(k.ty.small)
                        .color(k.c.text_muted)
                        .wrap(),
                ),
        )
        .child(switch)
}

/// Reads a switch row's current value back out of state by its stable key, so the
/// toggle handler always flips the live value rather than a captured copy.
fn checked_of(s: &App, key: &str) -> bool {
    match key {
        "remote-armed" => s.remote_armed,
        "fail-fast" => s.rules.fail_fast_offline,
        "forward-notifications" => s.rules.forward_enabled,
        "quiet-hours" => s.rules.quiet_hours.as_ref().map(|q| q.enabled).unwrap_or(false),
        "allow-remote-input" => s.rules.allow_remote_input,
        _ => false,
    }
}

// # Shared helpers

/// The scrollable tab panel every tab renders into (`aria-controls` target of the tab bar).
///
/// Opens at the top: the pinned `sudo` approval card is the first thing on the
/// feed, not the last. `stick_bottom` stays off for every tab. The trailing
/// spacer keeps the last row clear of the floating glass pill.
fn scroll_panel(body: El) -> El {
    col()
        .key("tabpanel")
        .role("tabpanel")
        .w_full()
        .grow(1.0)
        .shrink()
        .scroll(ScrollSpec { stick_bottom: false })
        .scroll_edge_fade(12.0)
        .child(body)
        .child(el().h(84.0))
}

/// A pure white native iOS rounded card (`#FFFFFF`, 18px radius, soft hairline).
fn card(inner: El, _k: &rune_kit::Kit) -> El {
    theme::group(col().w_full().px(16.0).py(14.0).child(inner))
}

/// A small uppercase-ish section label.
fn section_title(label: &str, k: &rune_kit::Kit) -> El {
    row()
        .w_full()
        .gap(6.0)
        .center_y()
        .child(
            text(label.to_ascii_uppercase())
                .font(k.ty.small_medium)
                .color(k.c.text_faint),
        )
        .child(el().grow(1.0).h(1.0).fill(theme::c(theme::palette().hairline)))
}

fn app_name_key(app: &str) -> String {
    app.to_ascii_lowercase().replace([' ', '.'], "-")
}

/// `84512` → `"82.5 KB"` for the context-fetch readouts.
fn kb(bytes: usize) -> String {
    let b = bytes as f64;
    if b >= 1024.0 * 1024.0 {
        format!("{:.1} MB", b / (1024.0 * 1024.0))
    } else {
        format!("{:.1} KB", b / 1024.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{SCENES, sample};
    use rune::{Env, Key, KeyEvent, Mods, Runtime};

    const W: f32 = VIEW_W;
    const H: f32 = VIEW_H;

    fn settled(scene: Option<&str>) -> Runtime<App> {
        let mut s = sample();
        if let Some(name) = scene {
            let (_, apply) = SCENES.iter().find(|(n, _)| n == &name).unwrap();
            apply(&mut s);
        }
        let mut rt = Runtime::new(s, view, (W, H), Env::new(true, 2.0));
        rt.frame(0.0);
        for _ in 0..90 {
            rt.frame(1.0 / 60.0);
        }
        rt
    }

    #[test]
    fn refresh_has_one_indicator_through_release() {
        use state::Pull;
        for (phase, count) in [(Pull::Idle,0), (Pull::Armed,1), (Pull::Loading,1)] {
            let s = sample();
            s.inbox.pull.set(phase);
            let mut rt = Runtime::new(s, view, (393.,852.), Env::new(true,2.));
            rt.frame(0.);
            assert_eq!(rt.elements().iter().filter(|e| e.key.as_deref()==Some("activity-refresh")).count(), count);
        }
    }

    #[test]
    fn pull_releases_once_below_fixed_filters() {
        use rune::TouchPhase::*;
        let mut rt = settled(Some("feed"));
        let (x, top) = rt.find("filter-all").unwrap();
        let y = top + 100.;
        rt.touch(1, Started, x, y, 0.);
        for i in 1..=18 {
            rt.touch(1, Moved, x, y + 10. * i as f32, i as f64 * 0.02);
            rt.frame(1. / 60.);
        }
        assert_eq!(rt.find("filter-all").unwrap().1, top);
        assert!(rt.state.inbox.pull.get() == state::Pull::Armed);
        rt.touch(1, Ended, x, y + 180., 0.38);
        for _ in 0..5 { rt.frame(1. / 60.); }
        assert!(rt.state.inbox.pull.get() == state::Pull::Released);
    }

    #[test]
    fn floating_notice_keeps_navigation_clear_and_can_be_dismissed() {
        for width in [320., 393., 430.] {
            let mut s = sample();
            s.vault_ttl_secs = 300;
            s.announce_unlock();
            s.toast.as_mut().unwrap().elapsed = std::time::Duration::from_secs(1);
            let mut rt = Runtime::new(s, view, (width, 568.), Env::new(true, 2.));
            rt.set_safe_area([0., 0., 34., 0.]);
            for _ in 0..10 { rt.frame(1. / 60.); }
            let rect = |key: &str| rt.elements().into_iter()
                .find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            let [x, y, w, h] = rect("toast");
            assert!(x >= 0. && x + w <= width && y + h < rect("tab-bar")[1]);
            let (x, y) = rt.find("notice-close").unwrap();
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(0.);
            assert!(rt.state.toast.is_none());
        }
    }

    #[test]
    fn inline_rule_changes_only_the_expanded_app() {
        let mut rt = settled(Some("message"));
        let (x, y) = rt.find("rule-mail").unwrap();
        rt.pointer_down(x - 61.0, y);
        rt.pointer_up(x - 61.0, y);
        rt.frame(0.0);
        assert_eq!(rt.state.rules.classify_app("Mail"), AppRule::Priority);
        assert_eq!(rt.state.rules.classify_app("Calendar"), AppRule::Normal);
    }

    #[test]
    fn activity_tap_and_swipe_are_independent() {
        use rune::TouchPhase::*;
        use rune_kit::swipe_row::swipe_action_key;
        let mut rt = settled(Some("activity"));
        let id = rt.state.feed[1].key();
        let row = "notif-sample-1";
        let swipe = |rt: &mut Runtime<App>, start, end, time: f64| {
            let (_, y) = rt.find(row).unwrap();
            rt.touch(1, Started, start, y, time);
            rt.touch(1, Moved, end, y, time + 0.2);
            rt.touch(1, Ended, end, y, time + 0.5);
            rt.frame(0.0);
            rt.settle_all();
            rt.frame(1.0 / 60.0);
        };
        rt.click(row);
        rt.frame(0.0);
        assert_eq!(rt.state.inbox.open.as_ref(), Some(&id));
        assert!(rt.state.feed[1].notification.read);
        rt.click(row);
        rt.frame(0.0);
        assert!(rt.state.inbox.open.is_none());
        let action = |name| swipe_action_key(&format!("activity-{id}"), name);
        swipe(&mut rt, 80.0, 143.0, 1.0);
        rt.click(&action("read"));
        rt.frame(0.0);
        assert!(!rt.state.feed[1].notification.read);
        swipe(&mut rt, 310.0, 150.0, 2.0);
        rt.click(&action("archive"));
        rt.frame(0.0);
        assert!(rt.state.inbox.archived(&id));
        assert_eq!(rt.state.unread_count(), 0);
        rt.click("filter-archive");
        rt.frame(0.0);
        assert_eq!(rt.state.filtered_feed().len(), 1);
        swipe(&mut rt, 310.0, 150.0, 3.0);
        rt.click(&action("delete"));
        rt.frame(0.0);
        assert!(rt.state.filtered_feed().is_empty());
    }

    #[test]
    fn row_marks_survive_replay_and_cannot_change_a_signed_decision() {
        use state::RowAction;
        let mut app = sample();
        let record = app.audit[0].record.clone();
        let size = app.audit.len();
        app.feed.clear();
        app.record_outcome(&record, "first".into());
        app.record_outcome(&record, "second".into());
        let key = app.feed[0].key();
        app.act_on_row(&key, RowAction::Archive(true));
        app.record_outcome(&record, "first".into());
        app.feed_filter = FeedFilter::Approvals;
        assert_eq!(app.filtered_feed().len(), 1);
        app.act_on_row(&key, RowAction::Archive(false));
        app.act_on_row(&key, RowAction::Read(false));
        app.record_outcome(&record, "first".into());
        assert_eq!(app.unread_count(), 1);
        assert_eq!(app.inbox.outcomes[&key], record.decision.approved);
        app.act_on_row(&key, RowAction::Delete);
        app.record_outcome(&record, "first".into());
        assert_eq!(app.filtered_feed().len(), 1);
        assert_eq!(app.audit.len(), size);
    }

    #[test]
    fn sheets_fit_short_content_and_cap_long_lists() {
        for count in [1, 8] {
            let mut s = sample();
            s.hosts.resize(count, s.hosts[0].clone());
            for (i,h) in s.hosts.iter_mut().enumerate() { h.node_id=format!("host-{i}"); }
            drop(s.host_switcher_sheet.open());
            let mut rt = Runtime::new(s,view,(393.,852.),Env::new(true,2.));
            rt.set_safe_area([59.,0.,34.,0.]);
            for _ in 0..90 { rt.frame(1./60.); }
            let rect = |key: &str| rt.elements().into_iter()
                .find(|e| e.key.as_deref()==Some(key)).unwrap().rect;
            let [_,y,_,h]=rect("host-switcher-sheet");
            assert!((y+h-852.).abs()<1. && h<=640.);
            if count==1 { assert!(h<340. && rect("pair-qr-cta")[3]>=44.); }
            else { assert!((h-639.).abs()<1.); }
        }
    }

    #[test]
    fn pairing_link_fits_when_the_keyboard_resizes_the_window() {
        for (w, h) in [(402., 464.), (874., 157.)] {
            let mut s = sample();
            SCENES.iter().find(|(name, _)| *name == "setup").unwrap().1(&mut s);
            let mut rt = Runtime::new(s, view, (w, h), Env::new(false, 2.));
            for _ in 0..90 { rt.frame(1. / 60.); }
            let rect = |key: &str| rt.elements().into_iter()
                .find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            let [x, y, width, height] = rect("pair-url-input");
            let [bx, by, bw, bh] = rect("pair-submit-btn");
            assert!(width >= 120. && height >= 44. && bw >= 120. && bh >= 44.);
            assert!(x >= 0. && y >= 0. && bx + bw <= w && by + bh <= h, "{w}: {}", by + bh);
            assert!(x + width <= bx || y + height <= by);
        }
    }

    #[test]
    fn landscape_pairing_actions_fit_inside_dialog() {
        let mut s = sample();
        SCENES.iter().find(|(name, _)| *name == "setup").unwrap().1(&mut s);
        let mut rt = Runtime::new(s, view, (852., 393.), Env::new(false, 2.));
        rt.set_safe_area([0., 59., 21., 59.]);
        for _ in 0..90 { rt.frame(1. / 60.); }
        let rect = |key: &str| rt.elements().into_iter()
            .find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
        let [_, top, _, height] = rect("pair-sheet-dialog");
        for key in ["pair-scan-btn", "pair-url-input", "pair-submit-btn"] {
            let [_, y, _, h] = rect(key);
            assert!(h >= 44. && y >= top && y + h <= top + height, "{key}: {}", y + h);
        }
    }

    #[test]
    fn pairing_table_fits_above_scan_button() {
        for (width, height) in [(320., 568.), (393., 852.), (430., 932.)] {
            let mut s = sample();
            SCENES.iter().find(|(name, _)| *name == "setup").unwrap().1(&mut s);
            let mut rt = Runtime::new(s, view, (width, height), Env::new(true, 2.0));
            for _ in 0..90 { rt.frame(1.0 / 60.0); }
            let rect = |key: &str| rt.elements().into_iter()
                .find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            assert!(rect("pair-sheet-sheet")[3] <= height*0.75 + 1.);
            let [edge, top, span, _] = rect("pair-felt");
            let [_, grip, _, grip_h] = rect("pair-sheet-grabber");
            assert!(edge.abs() <= 1. && (width - span).abs() <= 1.);
            assert!((top - grip - grip_h).abs() <= 5.);
            let [x, y, w, h] = rect("pair-hand");
            let [_, button, _, bh] = rect("pair-scan-btn");
            assert!(x >= 0. && x + w <= width && y + h <= button);
            assert!(button + bh <= height, "{width}: scan ends at {}", button + bh);
        }
    }

    #[test]
    fn hosts_card_reserves_copy_and_toolbar_space() {
        for width in [320.0, 390.0, 430.0] {
            let mut s = sample();
            s.tab = Tab::Settings;
            s.prefs_pane = PrefsPane::Hosts;
            s.host.hostname = "a-very-long-computer-name-for-testing".into();
            s.host.node_id = "0123456789abcdef".repeat(4);
            let mut rt = Runtime::new(s, view, (width, H), Env::new(true, 2.0));
            for _ in 0..10 { rt.frame(1.0 / 60.0); }
            let rect = |key: &str| rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            let [x, _, w, _] = rect("node-copy");
            let [left, _, card_width, _] = rect("host-card");
            assert!(w >= 43.0 && x+w <= left+card_width+1.0, "{width}: {x} + {w} > {}",left+card_width);
            let [hx,_,hw,hh] = rect("host-scene");
            assert!(hx >= left && hx+hw <= left+card_width+1.0 && (68.0..=76.0).contains(&hh) && hw >= card_width-24.0);
            let [id_x,_,id_w,_] = rect("node-id");
            assert!(id_x+id_w <= x);
            for key in ["shell-header","live-peek-header","settings-pair-btn","settings-switch-host-btn"] {
                let [x,_,w,_] = rect(key);
                assert!(x >= 0.0 && x+w <= width, "{key} at {width}: {x} + {w}");
            }
        }
    }

    #[test]
    fn every_scene_presents_its_tab() {
        for (name, _) in SCENES {
            let rt = settled(Some(name));
            let key = match *name {
                "devices" => "device-overview",
                "device_detail" => "device-0",
                "activity" => "notif-sample-0",
                "feed" => "sudo-card-req-9f3a",
                "audit" => "chain-verified",
                "deadbolt" => "vault-list",
                "settings" => "prefs-list",
                "hosts" => "node-copy",
                "targets" => "host-row-workstation",
                "sealed" => "vault-unlock",
                "delivery" => "settings-push-test",
                "message" => "rule-mail",
                "live_peek" | "live_peek_start" => "voxl-frame",
                "shell" => "shell-terminal",
                "shell_grid" => "console-0",
                "setup" => "pair-sheet-body",
                "install_pwa" => "install-pwa-guide",
                other => panic!("unknown scene {other}"),
            };
            assert!(
                rt.presented(key).is_some(),
                "{name} scene should present {key}"
            );
            assert!(
                rt.presented("tab-bar").is_some() == (!name.starts_with("shell") && !name.starts_with("live_peek")),
                "{name} tab bar visibility"
            );
            assert_eq!(rt.presented("header").is_some(), *name != "live_peek");
        }
    }

    #[test]
    fn the_pending_card_sits_at_the_top_of_the_feed() {
        let rt = settled(Some("feed"));
        let ([_x, y, _w, _h], _) = rt.presented("sudo-card-req-9f3a").expect("the card is on screen");
        assert!(y >= 0.0, "the pinned approval card must open in view, not scrolled away (y={y})");
        assert!(rt.find(&format!("sudo-{}-approve", rt.state.pending[0].request.id)).is_some());
        assert!(rt.find(&format!("sudo-{}-decline", rt.state.pending[0].request.id)).is_some());
    }

    #[test]
    fn secret_release_card_shows_requester_reference_and_face_id_actions() {
        let mut s = sample();
        s.tab = Tab::Feed;
        s.link = Link::Direct { rtt_ms: 23 };
        s.pending.clear();
        s.receive_secret_requests(vec![sudoloco_protocol::secret::SecretReleasePayload {
            id: "sec-1".into(),
            host_id: "h-1".into(),
            hostname: "workstation".into(),
            reference: "deadbolt://GitHub/token".into(),
            requester: "uid=1000 pid=42 exe=/usr/bin/python3".into(),
            claimed_requester: Some("deploy-agent".into()),
            peer_uid: 1000,
            peer_pid: 42,
            peer_exe: "/usr/bin/python3".into(),
            exec_env: Some("DEADBOLT_SECRET".into()),
            exec_command: Some(vec!["/usr/bin/deploy".into(), "--prod".into()]),
            purpose: "release train".into(),
            ttl_secs: 60,
            created_at: 1,
            expires_at: 61,
            webauthn_challenge_b64: "abc".into(),
        }]);
        let mut rt = Runtime::new(s, view, (W, H), Env::new(true, 2.0));
        rt.frame(0.0);
        for _ in 0..30 { rt.frame(1.0 / 60.0); }
        assert!(rt.find("secret-sec-1-approve").is_some());
        assert!(rt.find("secret-sec-1-deny").is_some());
        assert!(rt.find("secret-sec-1-exec").is_some());
        let (x, y) = rt.find("secret-sec-1-approve").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.pending_secrets.is_empty());
    }

    #[test]
    fn vault_view_lists_redacted_leases_with_revoke() {
        let mut s = sample();
        s.tab = Tab::Deadbolt;
        s.link = Link::Direct { rtt_ms: 23 };
        s.vault_unlocked = true;
        s.safe_progress = 1.;
        s.vault_ttl_secs = 300;
        s.receive_secret_leases(vec![sudoloco_protocol::secret::SecretLeaseMeta {
            lease_id: "lease-1".into(),
            request_id: "sec-1".into(),
            reference: "deadbolt://GitHub/token".into(),
            requester: "deploy-agent".into(),
            purpose: "release train".into(),
            created_at: 1,
            expires_at: 61,
        }]);
        let mut rt = Runtime::new(s, view, (W, H), Env::new(true, 2.0));
        rt.frame(0.0);
        for _ in 0..30 { rt.frame(1.0 / 60.0); }
        assert!(rt.presented("lease-lease-1-revoke").is_some() || rt.find("lease-lease-1-revoke").is_some());
        if let Some((x, y)) = rt.find("lease-lease-1-revoke") {
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(1.0 / 60.0);
            assert!(rt.state.secret_leases.is_empty());
        } else {
            rt.state.revoke_secret_lease("lease-1");
            assert!(rt.state.secret_leases.is_empty());
        }
        assert!(rt.state.vault_unlocked, "phone-side vault reads stay available");
    }

    #[test]
    fn tapping_reveal_shows_the_screenshot() {
        let mut rt = settled(Some("feed"));
        assert!(!rt.state.pending[0].screenshot_revealed);
        let (x, y) = rt.find("screenshot-reveal").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.pending[0].screenshot_revealed);
    }

    #[test]
    fn reply_button_sends_only_a_nonempty_message() {
        let mut rt = settled(Some("feed"));
        assert!(rt.find("sudo-req-9f3a-message").is_some());
        let (x, y) = rt.find("sudo-req-9f3a-reply").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.pending.len(), 1);
        let (x, y) = rt.find("sudo-req-9f3a-message").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        rt.paste("Show me the diff");
        for _ in 0..6 { rt.frame(1.0 / 60.0); }
        assert_eq!(rt.state.pending[0].draft.message.text, "Show me the diff");
        let (x, y) = rt.find("sudo-req-9f3a-reply").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 { rt.frame(1.0 / 60.0); }
        assert!(rt.state.pending.is_empty());
        assert!(rt.state.toast.unwrap().text.contains("Show me the diff"));
    }

    #[test]
    fn deny_clears_the_pending_card_and_toasts() {
        let mut rt = settled(Some("feed"));
        assert_eq!(rt.state.pending.len(), 1);
        let (x, y) = rt.find(&format!("sudo-{}-decline", rt.state.pending[0].request.id)).unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.pending.is_empty(), "the challenge is decided");
        assert!(rt.state.toast.is_some());
    }

    #[test]
    fn approve_clears_the_pending_card() {
        let mut rt = settled(Some("feed"));
        let (x, y) = rt.find(&format!("sudo-{}-approve", rt.state.pending[0].request.id)).unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.pending.is_empty(), "native preview simulates the decision");
        let toast = rt.state.toast.clone().unwrap();
        assert!(toast.text.contains("Approved"));
    }

    #[test]
    fn audit_rows_expand_with_the_full_record() {
        let mut rt = settled(Some("audit"));
        assert!(!rt.state.audit[0].expanded);
        // Tap the first record row.
        let (x, y) = rt.find("audit-1").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.audit[0].expanded);
    }

    #[test]
    fn notification_controls_fit_phone_widths() {
        for width in [320.,393.,430.] {
            let mut s = sample();
            SCENES.iter().find(|(id,_)| *id=="delivery").unwrap().1(&mut s);
            let mut rt = Runtime::new(s,view,(width,844.),Env::new(true,2.));
            for _ in 0..12 { rt.frame(1./60.); }
            for key in ["prefs-back","settings-clear-badges","settings-push-subscribe","settings-push-test","link-pill","live-peek-header"] {
                let [x,_,w,h] = rt.elements().into_iter().find(|e| e.key.as_deref()==Some(key)).unwrap().rect;
                assert!(h>=44. && w>=44. && x>=0. && x+w<=width+0.5,"{key} at {width}: {x} {w} {h}");
            }
        }
    }

    #[test]
    fn labels_crossfade_at_segment_boundary() {
        for i in 0..100 {
            let p=i as f32/100.;
            assert!((segment_weight(p,0)+segment_weight(p,1)-1.).abs()<0.001);
            assert!(segment_weight(p,0)>=segment_weight(p+0.01,0));
        }
        assert_eq!(segment_weight(0.5,1),0.5);
    }

    #[test]
    fn drag_preview_and_release() {
        let mut rt = settled(Some("activity"));
        rt.set_safe_area([59.,0.,34.,0.]);
        for _ in 0..20 {rt.frame(1./60.);}
        let ([_,y,_,h],_) = rt.presented("tab-bar").unwrap();
        assert!((H-y-h-25.).abs()<2.);
        let ([_,py,_,ph],_) = rt.presented("tabpanel").unwrap();
        assert!((py+ph-H).abs()<2.);
        for (from,to) in [("filter-all","filter-priority"),("nav-0","nav-3")] {
            let (x,y) = rt.find(from).unwrap();
            let (end,_) = rt.find(to).unwrap();
            rt.pointer_down(x,y);
            rt.pointer_move(x+20.,y);
            rt.take_haptics();
            rt.pointer_move(end,y);
            rt.pointer_move(end-1.,y);
            rt.frame(1./60.);
            assert_eq!(rt.take_haptics(), vec![rune::Haptic::Selection]);
            assert!(rt.state.scrub.is_some());
            assert_eq!(rt.state.tab, Tab::Feed);
            rt.pointer_up(end,y);
            for _ in 0..30 {rt.frame(1./60.);}
            assert!(rt.state.scrub.is_none());
            assert_eq!(rt.state.feed_filter, FeedFilter::Priority);
        }
        assert_eq!(rt.state.tab,Tab::Settings);
    }

    #[cfg(feature = "design-lab")]
    #[test]
    fn design_lab_drag_then_reset() {
        let mut rt = settled(Some("devices"));
        let ([x,y,w,h],_) = rt.presented("lab-Tile spacing").unwrap();
        let y = y + h/2.;
        rt.pointer_down(x+w/3.,y);
        rt.pointer_move(x+w*0.75,y);
        rt.pointer_up(x+w*0.75,y);
        for _ in 0..40 {rt.frame(1./60.);}
        assert!(rt.state.knobs.get(&theme::TILE_GAP)>10.);
        rt.click("lab-reset");
        assert_eq!(rt.state.knobs.get(&theme::TILE_GAP),10.);
    }

    #[test]
    fn devices_available_with_no_history() {
        let mut s=sample();
        s.pending.clear();
        s.feed.clear();
        s.vm_gates.clear();
        let mut rt=Runtime::new(s,view,(320.,568.),Env::new(true,2.));
        for _ in 0..10 {rt.frame(1./60.);}
        rt.click("open-devices");
        for _ in 0..40 {rt.frame(1./60.);}
        assert!(rt.presented("device-0").is_some());
        assert!(rt.elements().iter().any(|e| e.text.as_deref()==Some("2 of 2 online")));
        rt.state.hosts[1].link=Link::Offline {fail_fast:false};
        rt.click("device-0");
        for _ in 0..40 {rt.frame(1./60.);}
        assert!(rt.elements().iter().any(|e| e.text.as_deref()==Some("1 of 2 online")));
    }

    #[test]
    fn devices_expand_without_switching_and_return_to_requests() {
        let mut rt=settled(Some("activity"));
        for key in ["open-devices","device-0","metric-0"] {
            rt.click(key);
            for _ in 0..50 {rt.frame(1./60.);}
            if key=="device-0" {assert_eq!(rt.state.focus_device.as_ref(),Some(&rt.state.hosts[0].node_id));}
        }
        assert!(!rt.state.devices_open);
        assert_eq!(rt.state.feed_filter, FeedFilter::Approvals);
    }

    #[test]
    fn tab_bar_switches_tabs() {
        let mut rt = settled(Some("feed"));
        let ([x, y, w, _], _) = rt.presented("tab-bar").unwrap();
        let initial = rt.presented("tab-bar-thumb").unwrap().0[0];
        // The Audit segment is the second of four equal segments.
        let (tap_x, tap_y) = (x + w * 0.375, y + 8.0);
        rt.pointer_down(tap_x, tap_y);
        rt.pointer_up(tap_x, tap_y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        let midway = rt.presented("tab-bar-thumb").unwrap().0[0];
        for _ in 0..45 {rt.frame(1./60.);}
        let end = rt.presented("tab-bar-thumb").unwrap().0[0];
        assert!(initial < midway && midway < end, "{initial} {midway} {end}");
        assert_eq!(rt.state.tab, Tab::Audit);
        assert!(rt.presented("chain-verified").is_some());
    }

    #[test]
    fn filter_pills_narrow_the_feed() {
        let mut rt = settled(Some("feed"));
        assert!(rt.presented("notif-wake-38").is_some());
        let (x,y) = rt.find("host-section-workstation").unwrap();
        rt.pointer_down(x,y);
        rt.pointer_up(x,y);
        rt.frame(1.0 / 60.0);
        assert!(!rt.state.notif_host_expanded("workstation"));
        let (x, y) = rt.find("host-section-workstation").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.notif_host_expanded("workstation"));
        let (x, y) = rt.find("filter-approvals").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.feed_filter, FeedFilter::Approvals);
        // Removed rows stay in the presentation tree through their exit animation.
        for _ in 0..45 { rt.frame(1.0 / 60.0); }
        // Only the approval wake remains.
        assert!(rt.presented("notif-wake-38").is_some());
        assert!(rt.presented("notif-n-39").is_none());
    }

    #[test]
    fn per_app_selectors_update_the_rules_blob() {
        let mut rt = settled(Some("settings"));
        // Open the Notifications pane from the Preferences list.
        let (x, y) = rt.find("prefs-notifications").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.prefs_pane, crate::state::PrefsPane::Notifications);
        assert_eq!(rt.state.rules.classify_app("discord"), AppRule::Muted);
        // Tapping the control's middle segment (Normal) rewrites the rules blob.
        let (x, y) = rt.find("rule-discord").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.rules.classify_app("discord"), AppRule::Normal);
        // Antigravity stays Priority: the blob is per-app.
        assert_eq!(rt.state.rules.classify_app("antigravity"), AppRule::Priority);
    }

    #[test]
    fn screenshot_mode_selector_rewrites_the_rules() {
        let mut rt = settled(Some("settings"));
        // Open the Privacy pane from the Preferences list.
        let (x, y) = rt.find("prefs-privacy").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.prefs_pane, crate::state::PrefsPane::Privacy);
        let ([x, y, w, h], _) = rt.presented("screenshot-mode").unwrap();
        let _ = h;
        // Tap the "Off" segment (first of three).
        let (tap_x, tap_y) = (x + w / 6.0, y + 8.0);
        rt.pointer_down(tap_x, tap_y);
        rt.pointer_up(tap_x, tap_y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.rules.screenshot_mode, ScreenshotMode::Off);
    }

    #[test]
    fn master_switches_flip_the_rules_blob() {
        let mut rt = settled(Some("settings"));
        // Open the Notifications pane from the Preferences list.
        let (px, py) = rt.find("prefs-notifications").unwrap();
        rt.pointer_down(px, py);
        rt.pointer_up(px, py);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.rules.forward_enabled);
        let (x, y) = rt.find("switch-forward-notifications").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(!rt.state.rules.forward_enabled);
    }

    #[test]
    fn vault_requires_direct_p2p() {
        let mut s = sample();
        s.tab = Tab::Deadbolt;
        s.link = Link::Relay;
        let mut rt = Runtime::new(s, view, (W, H), Env::new(true, 2.0));
        rt.frame(0.0);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.presented("vault-locked-callout").is_some());
        assert!(rt.presented("vault-list").is_none());
        assert!(rt.presented("vault-sealed").is_some());
    }

    #[test]
    fn paired_vault_browser_obeys_write_access_and_masks_the_editor() {
        let mut rt=settled(Some("deadbolt"));
        rt.state.vault.clear();
        let id="b".repeat(32);
        let catalog=&mut rt.state.browser.catalog;
        catalog.vault="a".repeat(64);
        catalog.items.push(sudoloco_protocol::vault::Entry{
            id:id.clone(),title:"Fixture".into(),kind:"login".into(),detail:None,
            favorite:true,tags:vec![],
        });
        rt.frame(0.);
        assert!(rt.presented("add-login").is_none());
        rt.state.browser.catalog.writable=true;
        rt.frame(0.);
        rt.click("add-login");
        rt.frame(0.);
        assert!(rt.state.browser.editor.as_ref().unwrap().password.is_secure());
        assert!(rt.presented("save-login").is_some());
        rt.state.browser.editor=None;
        rt.frame(0.);
        rt.click(&format!("entry-{id}"));
        rt.frame(0.);
        assert!(rt.presented("fetch-password").is_some());
        assert!(rt.presented("fetch-code").is_some());
    }

    #[test]
    fn vault_reveal_toggles_the_masked_secret() {
        let mut rt = settled(Some("deadbolt"));
        assert!(!rt.state.vault[0].revealed);
        let (eye_x,eye_y) = rt.find("reveal-v-1").unwrap();
        rt.pointer_down(eye_x, eye_y);
        rt.pointer_up(eye_x, eye_y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.vault[0].revealed);
    }

    #[test]
    fn private_preview_waits_for_start_and_never_offers_input() {
        let mut rt = settled(Some("live_peek_start"));
        assert!(!rt.state.stream.active);
        rt.click("peek-retry");
        rt.frame(0.0);
        assert!(rt.state.stream.active);
        assert_eq!(rt.state.stream.mode, StreamMode::ActiveWindow);
        assert!(rt.presented("live-peek-remote-input").is_none());
        rt.click("peek-close");
        rt.frame(0.0);
        assert!(!rt.state.stream.active);
    }

    #[test]
    fn live_peek_button_opens_the_sheet_and_stop_closes_it() {
        let mut rt = settled(Some("feed"));
        assert!(!rt.state.stream.active);
        let (x, y) = rt.find("live-peek-button").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.stream.active, "the stream should be live");
        assert!(rt.state.live_peek_sheet.is_open());
        assert!(rt.presented("voxl-frame").is_some(), "the frame area mounts");
        assert!(rt.presented("live-peek-stop").is_some());
        // Remote input is opt-in and off by default.
        assert!(!rt.state.stream.allow_remote_input);

        let (x, y) = rt.find("live-peek-stop").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(!rt.state.stream.active, "Stop tears the stream down");
        assert!(rt.presented("voxl-frame").is_none(), "the sheet unmounts");
    }

    #[test]
    fn viewer_swipes_show_and_hide_controls() {
        let mut rt = settled(Some("live_peek"));
        for dy in [-60.,60.] {
            let (x,y) = rt.find("peek-handle").unwrap();
            rt.pointer_down(x,y);
            rt.pointer_move(x,y+dy);
            rt.pointer_up(x,y+dy);
            rt.frame(0.);
            assert_eq!(rt.state.peek_controls,dy<0.);
        }
        rt.click("peek-handle");
        rt.frame(0.);
        rt.click("live-peek-stop");
        rt.frame(0.);
        assert!(!rt.state.stream.active);
    }

    #[test]
    fn live_peek_remote_input_is_opt_in_and_persists_into_rules() {
        let mut rt = settled(Some("live_peek"));
        assert!(rt.state.stream.active);
        assert!(!rt.state.stream.allow_remote_input);
        assert!(rt.presented("live-peek-stop").is_none());
        let ([x,y,w,h],_) = rt.presented("voxl-frame").unwrap();
        assert_eq!([x,y,w,h],[0.,0.,VIEW_W,H]);
        rt.click("peek-handle");
        rt.frame(0.);
        let (x, y) = rt.find("live-peek-remote-input").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.stream.allow_remote_input);
        assert!(rt.state.rules.allow_remote_input, "the opt-in reaches the rules blob");
    }

    #[test]
    fn vm_gate_resume_and_abort_clear_the_card() {
        let mut rt = settled(Some("feed"));
        assert_eq!(rt.state.vm_gates.len(), 1);
        // The gates start collapsed behind their disclosure row; open it first.
        assert!(rt.presented("vm-gate-vm-nginx-rollout").is_none());
        let (x, y) = rt.find("vm-gates-disclosure").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.vm_gates_expanded);
        assert!(rt.presented("vm-gate-vm-nginx-rollout").is_some());
        let (x, y) = rt.find("vm-vm-nginx-rollout-approve").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.vm_gates.is_empty(), "the gate resumes off-device");
        assert!(rt.state.toast.as_ref().unwrap().text.contains("resumed"));

        let mut rt = settled(Some("feed"));
        // Re-open the disclosure for the abort pass.
        let (x, y) = rt.find("vm-gates-disclosure").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        let (x, y) = rt.find("vm-vm-nginx-rollout-decline").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.vm_gates.is_empty());
        assert!(rt.state.toast.as_ref().unwrap().text.contains("aborted"));
    }

    #[test]
    fn dry_run_reports_both_policy_paths() {
        let mut rt = settled(Some("settings"));
        // Open the Privacy pane from the Preferences list, then wheel the
        // policy card into view (the panel is keyed "tabpanel").
        let (x, y) = rt.find("prefs-privacy").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        let ([_, py, _, _], _) = rt.presented("tabpanel").unwrap();
        // Wheel until the button sits fully clear of the floating glass pill
        // (taps into the pill's area would hit the tab strip instead).
        for _ in 0..10 {
            if let Some(([_, by, _, bh], _)) = rt.presented("policy-dry-run")
                && by >= py + 8.0
                && by + bh <= 770.0
            {
                break;
            }
            rt.wheel(195.0, py + 300.0, -140.0);
            for _ in 0..10 {
                rt.frame(1.0 / 60.0);
            }
        }
        // Let the scroll settle before tapping, so the press lands cleanly.
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        let (x, y) = rt
            .find("policy-dry-run")
            .expect("the dry-run button scrolled into view");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        let toast = rt.state.toast.clone().unwrap();
        assert!(
            toast.text.contains("notifications: normal"),
            "notification path evaluated: {toast:?}"
        );
        assert!(
            toast.text.contains("sudo: require_faceid_and_screenshot"),
            "sudo path evaluated: {toast:?}"
        );
    }

    #[test]
    fn revealing_the_screenshot_marks_the_direct_fetch_complete() {
        let mut rt = settled(Some("feed"));
        assert!(!rt.state.pending[0].context.complete());
        let (x, y) = rt.find("screenshot-reveal").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.pending[0].screenshot_revealed);
        // Native previews simulate the instant direct-iroh fetch.
        assert!(rt.state.pending[0].context.complete());
        assert!(rt.state.pending[0].context.approx_bytes > 0);
    }

    #[test]
    fn install_pwa_step_one_transitions_to_stage_two_via_browser_override() {
        let mut rt = settled(Some("install_pwa"));
        assert!(rt.presented("install-pwa-guide").is_some());
        assert!(rt.presented("pwa-recheck-btn").is_some());
        assert!(rt.presented("pair-url-input").is_none());

        let (x, y) = rt.find("browser-continue-btn").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.browser_override);
        assert!(rt.state.in_pwa_pair_stage());
        assert!(rt.presented("install-pwa-guide").is_none());
        // One step at a time: with no host paired yet, only the pairing step shows.
        assert!(rt.presented("pair-url-input").is_some());
        assert!(rt.presented("pair-scan-btn").is_some());
        assert!(rt.presented("enroll-passkey-btn").is_none());
        assert!(rt.presented("enable-push-btn").is_none());
    }

    #[test]
    fn pairing_wait_renders_the_pouring_indicator_with_and_without_reduced_motion() {
        fn waiting() -> App {
            let mut s = App::unpaired();
            s.pwa_installed = true;
            s.tab = Tab::Settings;
            s.pairing = Some(state::ParsedPairing {
                node_id: "ab".repeat(32),
                host_pubkey_b64: "cHVibGlj".into(),
                pairing_token: "token".into(),
                rp_id: "localhost".into(),
                hostname: Some("workstation".into()),
                worker_url: None,
            });
            s.pairing_busy = true;
            s.deal_time = App::DEAL_END;
            drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
            s
        }
        let has_text = |rt: &Runtime<App>, expected: &str| {
            rt.elements().iter().any(|e| e.text.as_deref() == Some(expected))
        };

        let mut animated = Runtime::new(waiting(), view, (393., 852.), Env::new(true, 2.0));
        animated.frame(0.0);
        for _ in 0..8 {
            animated.frame(1.0 / 60.0);
        }
        assert!(animated.presented("pair-pour").is_some());
        assert!(has_text(&animated, "Pouring a connection…"));
        assert!(has_text(&animated, "Confirm on your computer"));

        let mut reduced = Runtime::new(waiting(), view, (393., 852.), Env::new(true, 2.0));
        reduced.set_system_reduced_motion(true);
        reduced.frame(0.0);
        assert!(reduced.reduced_motion());
        assert!(reduced.presented("pair-pour").is_some());
        assert!(has_text(&reduced, "Pouring a connection…"));

        let mut s = waiting();
        s.pairing_busy = false;
        let mut idle = Runtime::new(s, view, (393., 852.), Env::new(true, 2.0));
        idle.frame(0.0);
        assert!(
            idle.elements().iter().all(|e| e.key.as_deref() != Some("pair-pour")),
            "the indicator only appears while pairing is in flight"
        );
        assert!(idle.presented("enroll-passkey-btn").is_some());
    }

    #[test]
    fn feed_opens_device_activity_below_pending_requests() {
        let rt = settled(Some("feed"));
        // The hero approval card is the only content out in the open.
        assert!(rt.presented("sudo-card-req-9f3a").is_some());
        assert!(rt.presented("all-quiet").is_none());
        // VM gates and forwarded notifications hide behind their disclosure rows.
        assert!(!rt.state.vm_gates_expanded);
        assert!(rt.presented("vm-gates-disclosure").is_some());
        assert!(rt.presented("vm-gate-vm-nginx-rollout").is_none());
        assert!(rt.presented("host-section-workstation").is_some());
        assert!(rt.presented("notif-n-41").is_some());
        assert!(rt.presented("filter-all").is_some(), "filters stay visible across host sections");
    }

    #[test]
    fn feed_activity_stays_visible_without_an_empty_banner() {
        let mut s = sample();
        s.pending.clear();
        let mut rt = Runtime::new(s, view, (W, H), Env::new(true, 2.0));
        rt.frame(0.0);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.presented("all-quiet").is_none());
        assert!(rt.presented("sudo-card-req-9f3a").is_none());
        // The disclosure rows still list what sits behind them.
        assert!(rt.presented("vm-gates-disclosure").is_some());
        assert!(rt.presented("host-section-workstation").is_some());
    }

    #[test]
    fn prefs_list_opens_each_pane_and_back_returns() {
        let panes = [
            ("prefs-general", "switch-remote-armed", crate::state::PrefsPane::General),
            ("prefs-hosts", "host-card", crate::state::PrefsPane::Hosts),
            (
                "prefs-notifications",
                "switch-forward-notifications",
                crate::state::PrefsPane::Notifications,
            ),
            (
                "prefs-faceid",
                "prefs-enroll-passkey-btn",
                crate::state::PrefsPane::FaceId,
            ),
            ("prefs-privacy", "screenshot-mode", crate::state::PrefsPane::Privacy),
            ("prefs-about", "prefs-header", crate::state::PrefsPane::About),
        ];
        for (row_key, pane_key, pane) in panes {
            let mut rt = settled(Some("settings"));
            assert_eq!(rt.state.prefs_pane, crate::state::PrefsPane::List);
            let (x, y) = rt.find(row_key).expect(row_key);
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            for _ in 0..6 {
                rt.frame(1.0 / 60.0);
            }
            assert_eq!(rt.state.prefs_pane, pane, "{row_key} opens its pane");
            assert!(rt.presented(pane_key).is_some(), "{pane_key} mounts in {row_key}");
            // The back button returns to the list.
            let (x, y) = rt.find("prefs-back").expect("every pane has a back button");
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            for _ in 0..6 {
                rt.frame(1.0 / 60.0);
            }
            assert_eq!(rt.state.prefs_pane, crate::state::PrefsPane::List);
            assert!(rt.presented("prefs-list").is_some());
        }
    }

    #[test]
    fn reduced_motion_renders_the_settled_notice_without_animation_frames() {
        fn with_notice(elapsed_ms: u64) -> App {
            let mut s = sample();
            s.show_toast("Reduced motion check");
            s.toast.as_mut().unwrap().elapsed = std::time::Duration::from_millis(elapsed_ms);
            s
        }
        let toast = |rt: &Runtime<App>| {
            rt.elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some("toast"))
                .expect("the floating notice is mounted")
        };

        let mut animated = Runtime::new(with_notice(0), view, (393., 852.), Env::new(true, 2.0));
        animated.frame(0.0);
        assert!(!animated.reduced_motion());
        assert!(toast(&animated).opacity < 0.01, "the notice starts faded out");

        let mut settled = Runtime::new(with_notice(1000), view, (393., 852.), Env::new(true, 2.0));
        settled.frame(0.0);
        let settled_toast = toast(&settled);
        assert!(settled_toast.opacity > 0.99, "the animated notice settles");

        let mut reduced = Runtime::new(with_notice(0), view, (393., 852.), Env::new(true, 2.0));
        reduced.set_system_reduced_motion(true);
        reduced.frame(0.0);
        assert!(reduced.reduced_motion());
        let immediate = toast(&reduced);
        assert!(
            (immediate.opacity - 1.0).abs() < 0.001,
            "reduced motion skips the entrance fade: {}",
            immediate.opacity
        );
        assert!(
            (immediate.rect[1] - settled_toast.rect[1]).abs() < 0.5,
            "reduced motion lands on the settled notice position"
        );
    }

    #[test]
    fn shell_command_input_is_reachable_by_tab_and_submits_on_return() {
        let mut rt = settled(Some("shell"));
        let focused_input = |rt: &Runtime<App>| {
            rt.elements().iter().any(|e| {
                e.focused
                    && e.key.as_deref() == Some("input")
                    && e.path.contains("/shell-cmd-input/")
            })
        };
        for _ in 0..40 {
            if focused_input(&rt) {
                break;
            }
            rt.key(KeyEvent { key: Key::Tab, mods: Mods::default() });
            rt.frame(0.0);
        }
        assert!(focused_input(&rt), "Tab reaches the command input");
        for ch in "uname -a".chars() {
            rt.key(KeyEvent { key: Key::Text(ch.to_string()), mods: Mods::default() });
            rt.frame(0.0);
        }
        assert_eq!(rt.state.shell.input.text, "uname -a");
        rt.key(KeyEvent { key: Key::Enter, mods: Mods::default() });
        rt.frame(0.0);
        assert!(rt.state.shell.input.text.is_empty(), "Return submits and clears the field");
        assert!(rt.state.shell.lines.iter().any(|l| l.text == "$ uname -a"));
        assert!(!rt.state.shell.running);
    }

    #[test]
    fn prefs_remote_input_switch_reaches_rules_and_stream() {
        let mut rt = settled(Some("settings"));
        let (x, y) = rt.find("prefs-privacy").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(!rt.state.rules.allow_remote_input);
        let (x, y) = rt.find("switch-allow-remote-input").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.rules.allow_remote_input, "the opt-in reaches the rules blob");
        assert!(rt.state.stream.allow_remote_input, "and mirrors into the live stream state");
    }
}

//! The mobile-first view: four tabs over the obsidian token set, built from
//! `rune-kit` components skinned by [`crate::theme`].
//!
//! 390x844 (iPhone-shaped) with `cx.safe_area()` insets: a status header, a
//! scrolling tab panel, and a bottom `SegmentedControl` tab bar. The Phase 3
//! Live Peek sheet mounts as a `rune-kit` overlay while its stream is live.

use rune::{Cx, El, Icon, ScrollSpec, Tx, col, el, hairline, icon, row, text};
use rune_kit::{
    Badge, BadgeVariant, Button, ButtonVariant, Callout, ControlSize, ProgressCircle,
    SegmentedControl, Sheet, Switch, TextArea, TextInput,
};
use rune_theme_opencode::icons as ic;
use sudo_touch_protocol::{AppRule, DecisionMethod, ScreenshotMode, StreamMode};

use crate::state::{
    self, App, ContextFetch, FeedFilter, FeedKind, HostKind, Link, ShellLineKind, ShellTarget, Tab,
    VmGate,
};
use crate::theme;

/// Minimal terminal prompt mark (`>_`) for the Ghostty-style Quick Shell button.
static TERMINAL_ICON: Icon = Icon {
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

/// A minimal Face ID mark (scan brackets, eyes, smile) for the approve button.
static FACE_ID: Icon = Icon {
    name: "face-id",
    view: 16.0,
    body: r#"<path d="M2 5V3.5C2 2.67 2.67 2 3.5 2H5M11 2H12.5C13.33 2 14 2.67 14 3.5V5M14 11V12.5C14 13.33 13.33 14 12.5 14H11M5 14H3.5C2.67 14 2 13.33 2 12.5V11M5.5 6.4V7.6M10.5 6.4V7.6M5.6 10.2C6.3 11 7.1 11.4 8 11.4C8.9 11.4 9.7 11 10.4 10.2" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// The design viewport (iPhone 12/13/14 point size); the window scales around it.
#[cfg(test)]
const VIEW_W: f32 = 390.0;
#[cfg(test)]
const VIEW_H: f32 = 844.0;

pub fn view(s: &App, cx: &mut Cx<App>) -> El {
    let k = theme::kit();
    let [top, _right, bottom, left] = cx.safe_area();
    let _ = cx.system_dark(); // sudo-touch is obsidian-dark by design.

    let body = match s.tab {
        Tab::Feed => feed_view(s, k),
        Tab::Audit => audit_view(s, k),
        Tab::Deadbolt => deadbolt_view(s, k),
        Tab::Settings => settings_view(s, k),
    };

    let header = header(s, k);
    let toast = s
        .toast
        .as_ref()
        .map(|t| toast_row(t.text.clone(), k))
        .unwrap_or_else(el);
    let tab_bar = tab_bar(s, k, bottom);

    let frame = col()
        .key("app")
        .w_full()
        .h_full()
        .pt(10.0 + top)
        .pl(16.0 + left)
        .pr(16.0)
        .fill(k.c.page)
        .child(header)
        .child(toast)
        .child(body)
        .child(tab_bar);

    // Phase 3: the voxl Live Peek sheet, mounted while open above everything.
    // Dismissing it (drag, scrim, host stop) tears the stream down.
    let mut overlays = Vec::<El>::new();
    Sheet::new("live-peek", &s.live_peek_sheet)
        .title("Live Peek")
        .description("voxl stream over the direct iroh plane — never Cloudflare")
        .grabber(true)
        .child(live_peek_body(s, k))
        .footer(live_peek_footer(s, k))
        .bind(|s: &mut App| &mut s.live_peek_sheet)
        .on_close_tx(|s: &mut App, tx: &mut Tx| {
            s.end_stream(true);
            tx.instant();
        })
        .build(k, cx, &mut overlays);

    // Rex-style Host Switcher bottom sheet listing paired hosts & unkernel sandboxes.
    Sheet::new("host-switcher", &s.host_switcher_sheet)
        .title("Hosts & Sandboxes")
        .description("Switch active target — lanes remain isolated per NodeID")
        .grabber(true)
        .child(host_switcher_body(s, k))
        .bind(|s: &mut App| &mut s.host_switcher_sheet)
        .build(k, cx, &mut overlays);

    // Ghostty-style Quick Shell / Command Runner sheet (Host PTY or Edge Sandbox).
    Sheet::new("quick-shell", &s.shell_sheet)
        .title("Quick Shell")
        .description("Ghostty-style runner · host PTY (/stream/1) or unkernel edge")
        .grabber(true)
        .child(quick_shell_body(s, k))
        .footer(quick_shell_footer(s, k))
        .bind(|s: &mut App| &mut s.shell_sheet)
        .on_close_tx(|s: &mut App, tx: &mut Tx| {
            s.close_quick_shell();
            tx.instant();
        })
        .build(k, cx, &mut overlays);

    // Guided 3-step QR Pairing, Passkey & Push Badges sheet.
    Sheet::new("pair-sheet", &s.pair_sheet)
        .title("Pair Host & Setup")
        .description("Link host via QR, enroll Face ID, and enable push icon badges")
        .grabber(true)
        .child(pair_sheet_body(s, k))
        .bind(|s: &mut App| &mut s.pair_sheet)
        .build(k, cx, &mut overlays);

    rune_kit::root(frame, overlays)
}

/// The status header: wordmark, link pill, vault state.
fn header(s: &App, k: &rune_kit::Kit) -> El {
    let mark = el()
        .key("brand-icon")
        .size(28.0, 28.0)
        .radius(7.0)
        .clip_rounded(7.0)
        .border(1.0, theme::c(theme::HAIRLINE))
        .pixels_fit(brand_icon().pixels(), rune::SurfaceFit::Fill);
    let wordmark = col().gap(1.0).child(
        text("sudoloco")
            .font(k.ty.ui_medium)
            .color(k.c.text_base),
    ).child(
        text("zero-trust")
            .font(k.ty.small)
            .color(k.c.text_faint),
    );

    let link = host_switcher_pill(s, k);

    let shell_btn = rune_kit::IconButton::new(&TERMINAL_ICON)
        .label("Quick Shell")
        .variant(rune_kit::IconButtonVariant::Neutral)
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            let target = match s.hosts.get(s.active_host_idx).map(|h| h.kind) {
                Some(HostKind::Sandbox) => ShellTarget::EdgeSandbox,
                _ => ShellTarget::HostIroh,
            };
            s.open_quick_shell(target);
            tx.instant();
        })
        .build(k)
        .key("shell-header");

    // Phase 3: peek at the host's screen from anywhere — the stream rides the
    // same direct iroh connection as approvals.
    let live_peek = rune_kit::IconButton::new(&ic::OUTLINE_VIDEO)
        .label("Live Peek")
        .variant(rune_kit::IconButtonVariant::Neutral)
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.start_live_peek();
            tx.instant();
        })
        .build(k)
        .key("live-peek-header");

    let vault = el()
        .key("vault-state")
        .role("button")
        .label("Vault state")
        .size(28.0, 28.0)
        .radius(8.0)
        .fill(if s.vault_unlocked { k.c.success.bg } else { k.c.layer_02 })
        .center()
        .child(
            icon(&ic::LOCK, 13.0)
                .color(if s.vault_unlocked { k.c.success.fg } else { k.c.icon_muted }),
        )
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.tab = Tab::Deadbolt;
            tx.instant();
        });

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
        .child(shell_btn)
        .child(live_peek)
        .child(vault)
}

/// Clickable Rex-inspired Host Switcher + Direct P2P latency pill.
fn host_switcher_pill(s: &App, k: &rune_kit::Kit) -> El {
    let dot = match s.link {
        Link::Direct { .. } => k.c.success.fg,
        Link::Relay => k.c.warning.fg,
        Link::Offline { .. } => k.c.danger.fg,
    };
    let rtt = match s.link {
        Link::Direct { rtt_ms } => format!("{} · {}ms", s.host.hostname, rtt_ms),
        Link::Relay => format!("{} · Relay", s.host.hostname),
        Link::Offline { .. } => format!("{} · Offline", s.host.hostname),
    };
    el()
        .key("link-pill")
        .role("button")
        .label(format!("Switch host ({rtt})"))
        .h(28.0)
        .px(8.0)
        .radius(14.0)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::HAIRLINE))
        .center()
        .gap(5.0)
        .on_press(|s: &mut App, tx: &mut Tx| {
            drop(s.host_switcher_sheet.open_at(rune_kit::SheetDetent::Medium));
            tx.instant();
        })
        .child(el().size(6.0, 6.0).radius(3.0).fill(dot))
        .child(text(rtt).font(k.ty.small).color(k.c.text_muted).truncate_middle())
}

fn host_switcher_body(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(10.0);
    for (idx, h) in s.hosts.iter().enumerate() {
        let active = idx == s.active_host_idx;
        let kind_label = match h.kind {
            HostKind::Physical => "Physical",
            HostKind::Sandbox => "Unkernel Sandbox",
        };
        let dot = match h.link {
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
            .gap(6.0)
            .px(12.0)
            .py(10.0)
            .radius(k.radius.md)
            .fill(if active { k.c.layer_02 } else { k.c.layer_01 })
            .border(1.0, if active { k.c.border_active } else { theme::c(theme::HAIRLINE) })
            .on_press(move |s: &mut App, tx: &mut Tx| {
                s.select_host(idx);
                tx.instant();
            })
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(el().size(7.0, 7.0).radius(4.0).fill(dot))
                    .child(text(h.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base))
                    .child(
                        Badge::new(kind_label)
                            .variant(if h.kind == HostKind::Sandbox {
                                BadgeVariant::Warning
                            } else {
                                BadgeVariant::Neutral
                            })
                            .build(k),
                    )
                    .child(el().grow(1.0))
                    .child(text(h.link.label()).font(k.ty.small).color(k.c.text_faint)),
            )
            .child(
                text(format!("NodeID {node_short}… · lanes: auth / stream / vault"))
                    .font(k.ty.mono)
                    .color(k.c.text_faint),
            );
        body = body.child(entry);
    }
    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .child(
                Button::new("Pair via QR Code")
                    .variant(ButtonVariant::Submit)
                    .control_size(ControlSize::Regular)
                    .icon(&QR_ICON)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        drop(s.host_switcher_sheet.close());
                        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
                        tx.instant();
                    })
                    .build(k)
                    .grow(1.0)
                    .key("pair-qr-cta"),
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
                    .key("switcher-shell-cta"),
            ),
    );

    body.child(
        Callout::info()
            .title("Zero cross-lane leakage")
            .description("Auth, Live Peek/Shell streaming, and Deadbolt Vault run on isolated iroh ALPNs.")
            .build(k),
    )
}

/// Ghostty-style Quick Shell viewport (`#050608` surface, semantic diff & prompt ink).
fn quick_shell_body(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(10.0);

    let target_switch = row()
        .w_full()
        .gap(8.0)
        .child(
            el()
                .key("shell-target-host")
                .role("radio")
                .label("Workstation PTY")
                .checked(s.shell.target == ShellTarget::HostIroh)
                .px(10.0)
                .py(6.0)
                .radius(8.0)
                .fill(if s.shell.target == ShellTarget::HostIroh {
                    k.c.layer_03
                } else {
                    k.c.layer_01
                })
                .border(
                    1.0,
                    if s.shell.target == ShellTarget::HostIroh {
                        k.c.border_active
                    } else {
                        theme::c(theme::HAIRLINE)
                    },
                )
                .grow(1.0)
                .center()
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.set_shell_target(ShellTarget::HostIroh);
                    tx.instant();
                })
                .child(
                    text(format!("{} · /stream/1", s.host.hostname))
                        .font(k.ty.small_medium)
                        .color(k.c.text_base)
                        .truncate_middle(),
                ),
        )
        .child(
            el()
                .key("shell-target-sandbox")
                .role("radio")
                .label("Unkernel Edge Check")
                .checked(s.shell.target == ShellTarget::EdgeSandbox)
                .px(10.0)
                .py(6.0)
                .radius(8.0)
                .fill(if s.shell.target == ShellTarget::EdgeSandbox {
                    k.c.layer_03
                } else {
                    k.c.layer_01
                })
                .border(
                    1.0,
                    if s.shell.target == ShellTarget::EdgeSandbox {
                        k.c.border_active
                    } else {
                        theme::c(theme::HAIRLINE)
                    },
                )
                .grow(1.0)
                .center()
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.set_shell_target(ShellTarget::EdgeSandbox);
                    tx.instant();
                })
                .child(
                    text("edge-check · unkernel")
                        .font(k.ty.small_medium)
                        .color(k.c.warning.fg)
                        .truncate_middle(),
                ),
        );
    body = body.child(target_switch);

    let mut term_lines = col()
        .key("shell-terminal")
        .w_full()
        .gap(5.0)
        .px(12.0)
        .py(12.0)
        .radius(k.radius.lg)
        .fill(theme::c("#050608"))
        .border(1.0, theme::c(theme::HAIRLINE));

    let status_chip = if s.shell.running {
        Badge::new("RUNNING").variant(BadgeVariant::Warning).build(k)
    } else if let Some(code) = s.shell.last_exit {
        Badge::new(format!("EXIT {code}"))
            .variant(if code == 0 { BadgeVariant::Success } else { BadgeVariant::Warning })
            .build(k)
    } else {
        Badge::new("IDLE").variant(BadgeVariant::Neutral).build(k)
    };
    term_lines = term_lines.child(
        row()
            .w_full()
            .gap(8.0)
            .center_y()
            .pb(4.0)
            .child(el().size(7.0, 7.0).radius(4.0).fill(k.c.success.fg))
            .child(
                text(format!("ghostty · {}", s.host.hostname))
                    .font(k.ty.mono)
                    .color(k.c.text_muted),
            )
            .child(el().grow(1.0))
            .child(status_chip),
    );

    for line in &s.shell.lines {
        let color = match line.kind {
            ShellLineKind::Prompt => theme::c("#93c5fd"),
            ShellLineKind::DiffAdd => k.c.success.fg,
            ShellLineKind::DiffDel => k.c.danger.fg,
            ShellLineKind::Stderr => k.c.warning.fg,
            ShellLineKind::Meta => k.c.text_faint,
            ShellLineKind::Stdout => k.c.text_base,
        };
        term_lines = term_lines.child(text(line.text.clone()).font(k.ty.mono).color(color).wrap());
    }
    body = body.child(term_lines);

    let mut chips = row().w_full().gap(6.0).wrap();
    for preset in ["git status -sb", "df -h", "uptime"] {
        let cmd = preset.to_string();
        chips = chips.child(
            el()
                .key(format!("shell-chip-{}", app_name_key(preset)))
                .role("button")
                .label(cmd.clone())
                .px(8.0)
                .py(5.0)
                .radius(6.0)
                .fill(k.c.layer_01)
                .border(1.0, theme::c(theme::HAIRLINE))
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    s.shell.input.text = cmd.clone();
                    tx.instant();
                })
                .child(text(preset).font(k.ty.mono).color(k.c.text_muted)),
        );
    }
    chips = chips.child(
        el()
            .key("shell-chip-clear")
            .role("button")
            .label("Clear terminal")
            .px(8.0)
            .py(5.0)
            .radius(6.0)
            .fill(k.c.layer_01)
            .border(1.0, theme::c(theme::HAIRLINE))
            .on_press(|s: &mut App, tx: &mut Tx| {
                s.shell.lines.clear();
                tx.instant();
            })
            .child(text("Clear").font(k.ty.small).color(k.c.text_faint)),
    );
    body.child(chips)
}

fn quick_shell_footer(s: &App, k: &rune_kit::Kit) -> El {
    let input = TextInput::new(&s.shell.input)
        .placeholder("$ command (runs in user session or unkernel)…")
        .on_edit(|s: &mut App| &mut s.shell.input)
        .width(None)
        .build(k)
        .key("shell-cmd-input")
        .grow(1.0);

    let run_btn = Button::new("Run")
        .variant(ButtonVariant::Submit)
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.run_shell_command();
            tx.instant();
        })
        .build(k)
        .key("shell-run-btn");

    row().w_full().gap(8.0).center_y().child(input).child(run_btn)
}

/// Guided two-step phone onboarding sheet:
/// - Step 1 (`!s.in_pwa_pair_stage()`): Browser Tab → Install PWA.
/// - Step 2 (`s.in_pwa_pair_stage()`): Installed PWA → Scan QR Again for Direct iroh Auth + Face ID + Push.
fn pair_sheet_body(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().key("pair-sheet-body").w_full().gap(12.0);

    body = body.child(
        row()
            .w_full()
            .gap(10.0)
            .center_y()
            .px(10.0)
            .py(8.0)
            .radius(k.radius.md)
            .fill(k.c.layer_01)
            .border(1.0, theme::c(theme::HAIRLINE))
            .child(
                el()
                    .size(40.0, 40.0)
                    .radius(9.0)
                    .clip_rounded(9.0)
                    .border(1.0, theme::c(theme::HAIRLINE))
                    .pixels_fit(brand_icon().pixels(), rune::SurfaceFit::Fill),
            )
            .child(
                col()
                    .gap(2.0)
                    .grow(1.0)
                    .child(
                        text("sudoloco · zero-trust host link")
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base),
                    )
                    .child(
                        text("Pair direct iroh P2P hosts, Face ID passkeys, and home-screen badges.")
                            .font(k.ty.small)
                            .color(k.c.text_muted)
                            .wrap(),
                    ),
            ),
    );

    if !s.in_pwa_pair_stage() {
        let guide = col()
            .key("install-pwa-guide")
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        text("Step 1 of 2 · Install PWA")
                            .font(k.ty.ui_medium)
                            .color(k.c.text_base)
                            .wrap()
                            .grow(1.0),
                    )
                    .child(Badge::new("BROWSER TAB").variant(BadgeVariant::Warning).build(k)),
            )
            .child(
                text("Open in iOS Safari: tap Share (↑) → Add to Home Screen (required by iOS for push wakes, persistent auth keys, and app icon badges), or Android/Desktop Chrome: Install App.")
                    .font(k.ty.small)
                    .color(k.c.text_muted)
                    .wrap(),
            )
            .child(
                text("Next: Launch sudoloco from your Home Screen and scan the terminal QR one more time to bind direct iroh + Face ID auth.")
                    .font(k.ty.small)
                    .color(k.c.text_base)
                    .wrap(),
            )
            .child(
                Button::new("Check Install Status / Refresh")
                    .variant(ButtonVariant::Submit)
                    .control_size(ControlSize::Regular)
                    .expanded(true)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.refresh_pwa_status();
                        tx.instant();
                    })
                    .build(k)
                    .key("pwa-recheck-btn"),
            )
            .child(
                Button::new("Continue in browser (no push badges)")
                    .variant(ButtonVariant::Ghost)
                    .control_size(ControlSize::Small)
                    .expanded(true)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        s.continue_in_browser();
                        tx.instant();
                    })
                    .build(k)
                    .key("browser-continue-btn"),
            );
        return body.child(card(guide, k));
    }

    // Step 1 (of Stage 2): Scan QR Again for Direct iroh Auth
    let s1_badge = Badge::new(format!("{} HOST(S)", s.hosts.len()))
        .variant(BadgeVariant::Success)
        .build(k);
    let paste = TextInput::new(&s.pair_input)
        .placeholder("Paste #/pair?node=… URL or JSON from terminal…")
        .on_edit(|s: &mut App| &mut s.pair_input)
        .width(None)
        .build(k)
        .key("pair-url-input")
        .w_full();
    let step1 = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text("1 · Scan QR Again for Direct iroh Auth")
                        .font(k.ty.ui_medium)
                        .color(k.c.text_base)
                        .wrap(),
                )
                .child(el().grow(1.0))
                .child(s1_badge),
        )
        .child(
            text("Run `sudo sudo-touchd pair` on your machine, then scan with iPhone Camera or tap Scan QR below.")
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap(),
        )
        .child(paste)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    Button::new("Scan QR Code")
                        .variant(ButtonVariant::Contrast)
                        .control_size(ControlSize::Regular)
                        .icon(&QR_ICON)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.scan_qr();
                            tx.instant();
                        })
                        .build(k)
                        .grow(1.0)
                        .key("pair-scan-btn"),
                )
                .child(
                    Button::new("Link Host")
                        .variant(ButtonVariant::Submit)
                        .control_size(ControlSize::Regular)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.pair_from_input();
                            tx.instant();
                        })
                        .build(k)
                        .key("pair-submit-btn"),
                ),
        );
    body = body.child(card(step1, k));

    // Step 2: Enroll Face ID Passkey
    let step2 = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(text("2 · Enroll Face ID Passkey").font(k.ty.ui_medium).color(k.c.text_base))
                .child(el().grow(1.0))
                .child(
                    Badge::new(if s.passkey_enrolled { "ENROLLED" } else { "NEEDED" })
                        .variant(if s.passkey_enrolled {
                            BadgeVariant::Success
                        } else {
                            BadgeVariant::Warning
                        })
                        .build(k),
                ),
        )
        .child(
            text("Approvals & Deadbolt Vault unlock use WebAuthn ES256 keys locked in your phone's Secure Enclave.")
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap(),
        )
        .child(
            Button::new(if s.passkey_enrolled { "Re-enroll Face ID Passkey" } else { "Enroll Face ID Passkey" })
                .variant(ButtonVariant::Contrast)
                .control_size(ControlSize::Regular)
                .icon(&FACE_ID)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.enroll_passkey();
                    tx.instant();
                })
                .build(k)
                .key("enroll-passkey-btn"),
        );
    body = body.child(card(step2, k));

    // Step 3: Enable Push & App Icon Badges
    let step3 = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(text("3 · Enable Push & App Icon Badges").font(k.ty.ui_medium).color(k.c.text_base))
                .child(el().grow(1.0))
                .child(
                    Badge::new(if s.push_subscribed {
                        format!("ON · BADGE {}", s.badge_count())
                    } else {
                        "OFF".into()
                    })
                    .variant(if s.push_subscribed {
                        BadgeVariant::Success
                    } else {
                        BadgeVariant::Warning
                    })
                    .build(k),
                ),
        )
        .child(
            text("iPhone: Safari Share → Add to Home Screen first, then open the installed icon and tap Enable.")
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap(),
        )
        .child(
            Button::new(if s.push_subscribed { "Refresh Push & Badge Sync" } else { "Enable Push & Badges" })
                .variant(ButtonVariant::Submit)
                .control_size(ControlSize::Regular)
                .expanded(true)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.enable_push_notifications();
                    tx.instant();
                })
                .build(k)
                .key("enable-push-btn"),
        );
    body.child(card(step3, k))
}

fn toast_row(message: String, k: &rune_kit::Kit) -> El {
    row()
        .key("toast")
        .role("status")
        .w_full()
        .py(6.0)
        .px(10.0)
        .radius(8.0)
        .fill(k.c.success.bg)
        .gap(6.0)
        .center_y()
        .child(icon(&ic::CHECK, 12.0).color(k.c.success.fg))
        .child(text(message).font(k.ty.small).color(k.c.success.fg).wrap())
}

/// The bottom tab strip: a `SegmentedControl` in `tablist` mode. Four short
/// labels ("Feed", "Audit", "Vault", "Prefs") keep nothing truncated at 390 points.
fn tab_bar(s: &App, k: &rune_kit::Kit, safe_bottom: f32) -> El {
    let tabs = SegmentedControl::new(
        &["Feed", "Audit", "Vault", "Prefs"],
        Some(s.tab.index()),
    )
    .label("Primary")
    .icons(&[
        Some(&ic::SHIELD),
        Some(&ic::CHECKLIST),
        Some(&ic::LOCK),
        Some(&ic::SETTINGS_GEAR),
    ])
    .controls(0, "tabpanel")
    .controls(1, "tabpanel")
    .controls(2, "tabpanel")
    .controls(3, "tabpanel")
    .as_tabs()
    .width(None)
    .on_pick(|s: &mut App, i: usize, tx: &mut Tx| {
        s.tab = Tab::from_index(i);
        tx.instant();
    })
    .build(k)
    .key("tab-bar");

    col().w_full().py(8.0).pb(safe_bottom).child(tabs)
}

// # Feed

fn feed_view(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    if !s.remote_armed {
        body = body.child(
            Callout::warning()
                .title("Remote sudo disarmed")
                .description("The host answers every challenge locally until you re-arm it.")
                .build(k)
                .key("disarmed-callout"),
        );
    }

    for p in &s.pending {
        body = body.child(approval_card(s, p, k));
    }

    // Phase 4: paused psychoscript VM gates teleported from the host.
    for g in &s.vm_gates {
        body = body.child(vm_gate_card(g, k));
    }

    if s.pending.is_empty() && s.vm_gates.is_empty() {
        body = body.child(
            col()
                .key("all-quiet")
                .w_full()
                .py(26.0)
                .gap(8.0)
                .center()
                .child(icon(&ic::SHIELD, 22.0).color(k.c.icon_faint))
                .child(text("All quiet").font(k.ty.ui_medium).color(k.c.text_muted))
                .child(
                    text("No sudo challenges pending. Forwarded desktop notifications arrive below.")
                        .font(k.ty.small)
                        .color(k.c.text_faint)
                        .wrap(),
                ),
        );
    }

    body = body.child(filter_pills(s, k));
    body = body.child(section_title("Forwarded notifications", k));

    let rows = s.filtered_feed();
    if rows.is_empty() {
        body = body.child(
            el()
                .w_full()
                .py(18.0)
                .center()
                .child(text("Nothing matches this filter.").font(k.ty.small).color(k.c.text_faint)),
        );
    }
    for r in rows {
        body = body.child(feed_row(r, k));
    }

    scroll_panel(body)
}

/// The pinned pending-`sudo` approval card.
fn approval_card(s: &App, p: &state::PendingSudo, k: &rune_kit::Kit) -> El {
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
        .child(Badge::new("SUDO APPROVAL").variant(BadgeVariant::Warning).build(k))
        .child(el().grow(1.0))
        .child(countdown);

    // jon -> root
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
        .border(1.0, theme::c(theme::HAIRLINE))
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
                .child(text(r.cwd.clone()).font(k.ty.small).color(k.c.text_faint)),
        );

    // Process ancestry chips
    let mut chain = row().key("process-chain").w_full().gap(5.0).center_y();
    let last = r.process_chain.len().saturating_sub(1);
    for (i, proc) in r.process_chain.iter().enumerate() {
        chain = chain.child(
            el()
                .px(8.0)
                .py(3.0)
                .radius(9.0)
                .fill(k.c.layer_02)
                .border(1.0, theme::c(theme::HAIRLINE))
                .child(text(proc.clone()).font(k.ty.small).color(k.c.text_muted)),
        );
        if i != last {
            chain = chain.child(icon(&ic::CHEVRON_RIGHT, 9.0).color(k.c.icon_faint));
        }
    }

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
        .icon(&ic::OUTLINE_VIDEO)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.start_live_peek();
            tx.instant();
        })
        .build(k)
        .key("live-peek-button");

    // Tap-to-reveal screenshot. Revealing fetches the capture straight over the
    // direct iroh stream (Phase 2) unless offline archiving is on.
    let id = r.id.clone();
    let screenshot = if p.screenshot_revealed {
        screenshot_frame(
            r.screenshot_id.as_deref(),
            true,
            &p.context,
            s.rules.archive_screenshots_offline,
            s.rules.screenshot_ttl_hours,
            k,
        )
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.reveal_screenshot(&id, false);
            tx.instant();
        })
    } else {
        screenshot_frame(
            r.screenshot_id.as_deref(),
            false,
            &p.context,
            s.rules.archive_screenshots_offline,
            s.rules.screenshot_ttl_hours,
            k,
        )
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.reveal_screenshot(&id, true);
            tx.instant();
        })
    };

    // Decision buttons
    let id = r.id.clone();
    let approve_label = if p.approving {
        "Waiting for Face ID…".to_string()
    } else {
        "Approve · Face ID".to_string()
    };
    let approve = Button::new(approve_label)
        .variant(ButtonVariant::Submit)
        .control_size(ControlSize::Large)
        .icon(&FACE_ID)
        .disabled(p.approving)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.approve_pending(&id);
            tx.instant();
        })
        .build(k)
        .grow(1.0)
        .key("approve-button");

    let id = r.id.clone();
    let deny = Button::new("Deny")
        .variant(ButtonVariant::Danger)
        .control_size(ControlSize::Large)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.deny_pending(&id);
            tx.instant();
        })
        .build(k)
        .grow(1.0)
        .key("deny-button");

    let note_input = TextInput::new(&s.deny_note)
        .placeholder("Optional deny note (sent to terminal)…")
        .on_edit(|s: &mut App| &mut s.deny_note)
        .width(None)
        .build(k)
        .key("deny-note-input")
        .w_full();

    let mut quick_chips = row().w_full().gap(6.0).wrap();
    for chip in ["Use sandbox", "Not now", "Check diff"] {
        let chip_label = chip.to_string();
        quick_chips = quick_chips.child(
            el()
                .key(format!("deny-chip-{}", app_name_key(chip)))
                .role("button")
                .label(chip_label.clone())
                .px(8.0)
                .py(4.0)
                .radius(6.0)
                .fill(k.c.bg_deep)
                .border(1.0, theme::c(theme::HAIRLINE))
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    s.set_deny_quick_note(&chip_label);
                    tx.instant();
                })
                .child(text(chip).font(k.ty.small).color(k.c.text_muted)),
        );
    }

    col()
        .key("sudo-card")
        .role("alertdialog")
        .label("sudo approval request")
        .w_full()
        .gap(10.0)
        .px(14.0)
        .py(14.0)
        .radius(k.radius.lg)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(head)
        .child(as_row)
        .child(command)
        .child(chain)
        .child(row().w_full().gap(8.0).center_y().child(window_badge).child(live_peek))
        .child(screenshot)
        .child(row().w_full().gap(10.0).child(approve).child(deny))
        .child(note_input)
        .child(quick_chips)
}

/// The tap-to-reveal screenshot thumbnail (blurred placeholder / fake capture).
///
/// Phase 2: the caption names the data path — the live capture rides the direct
/// iroh stream and skips R2 entirely, unless offline archiving is on. The
/// right-hand status tracks the `ContextBlob` chunk reassembly.
fn screenshot_frame(
    shot_id: Option<&str>,
    revealed: bool,
    context: &ContextFetch,
    archive: bool,
    ttl_hours: u32,
    k: &rune_kit::Kit,
) -> El {
    let inner = if revealed {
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
            .h(64.0)
            .center()
            .gap(8.0)
            .child(icon(&ic::EYE, 13.0).color(k.c.icon_faint))
            .child(
                text("Tap to reveal active-window screenshot")
                    .font(k.ty.small)
                    .color(k.c.text_faint),
            )
    };

    // Phase 2: the data path in the caption. Live fetches ride the direct
    // iroh stream and never touch R2; only offline archiving uploads blobs.
    let path = if archive {
        format!("R2 archive · purged after {ttl_hours}h")
    } else {
        "Direct P2P over iroh · skips R2".to_string()
    };
    let status = if context.complete() {
        format!(
            "{} · {} reassembled",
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
        .border(1.0, theme::c(theme::HAIRLINE))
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
                    text(format!("{} · {}", shot_id.unwrap_or("no capture"), path))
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

// # Phase 4: paused VM gates

/// One paused `psychoscript` VM gate (`IrohMessage::VmTeleport`): the program
/// suspended at `requestApproval(reason)` and teleported its snapshot here.
/// Face ID resumes it; Abort answers `false` and the program returns "aborted".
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
                    text("Paused VM Gate · psychoscript")
                        .font(k.ty.small)
                        .color(k.c.warning.fg),
                ),
        )
        .child(Badge::new("SUSPENDED").variant(BadgeVariant::Warning).build(k));

    let reason = col()
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(k.radius.md)
        .fill(k.c.bg_deep)
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(
            text(g.reason.clone())
                .font(k.ty.ui)
                .color(k.c.text_base)
                .wrap(),
        )
        .child(vm_metadata_rows(g, k));

    let vm_id = g.vm_id.clone();
    let resume = Button::new("Resume · Face ID")
        .variant(ButtonVariant::Submit)
        .control_size(ControlSize::Large)
        .icon(&FACE_ID)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.resume_vm_gate(&vm_id, true);
            tx.instant();
        })
        .build(k)
        .grow(1.0)
        .key(format!("vm-resume-{}", g.vm_id));

    let vm_id = g.vm_id.clone();
    let abort = Button::new("Abort")
        .variant(ButtonVariant::Danger)
        .control_size(ControlSize::Large)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.resume_vm_gate(&vm_id, false);
            tx.instant();
        })
        .build(k)
        .grow(1.0)
        .key(format!("vm-abort-{}", g.vm_id));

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
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(head)
        .child(reason)
        .child(row().w_full().gap(10.0).child(resume).child(abort))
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

/// The sheet's body: the stream frame area (covered by the real
/// `<canvas id="voxl-canvas">` on the browser build) plus the live badge.
fn live_peek_body(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(10.0);

    if let Some(reason) = &s.stream.blocked_reason {
        body = body.child(
            Callout::warning()
                .title("Stream blocked")
                .description(reason.clone())
                .build(k)
                .key("live-peek-blocked"),
        );
    }

    let frame_area = col()
        .key("voxl-frame")
        .role("img")
        .label("Live stream frame")
        .w_full()
        .h(300.0)
        .radius(k.radius.md)
        .fill(k.c.bg_deep)
        .border(1.0, theme::c(theme::HAIRLINE))
        .clip_corners([k.radius.md; 4])
        .child(live_frame_art(k));

    // The browser build reports this rect to the JS canvas (`streamLayout`),
    // so the HTML canvas sits exactly over the frame area. View points are CSS
    // pixels on the web host, and the handler only fires when the rect moves.
    #[cfg(target_arch = "wasm32")]
    let frame_area = frame_area.on_layout_tx(|_s: &mut App, rect, tx| {
        crate::bridge::stream_layout(rect);
        tx.live_only();
    });
    body = body.child(frame_area);

    // The live badge: codec, decoder, measured fps — plus the frame counter.
    let codec_badge = if s.stream.codec.eq_ignore_ascii_case("JPEG") {
        "JPEG".to_string()
    } else {
        format!("{} · WebCodecs · {}fps", s.stream.codec, s.stream.fps)
    };
    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .center_y()
            .child(
                Badge::new(codec_badge)
                    .variant(if s.stream.active {
                        BadgeVariant::Success
                    } else {
                        BadgeVariant::Neutral
                    })
                    .build(k)
                    .key("live-peek-badge"),
            )
            .child(el().grow(1.0))
            .child(
                text(format!("frame {}", s.stream.frame_seq))
                    .font(k.ty.mono)
                    .color(k.c.text_faint)
                    .truncate_middle(),
            ),
    );
    body = body.child(
        text(format!(
            "{} · {} · direct iroh, never Cloudflare",
            s.host.hostname,
            stream_mode_label(s.stream.mode)
        ))
        .font(k.ty.small)
        .color(k.c.text_faint)
        .wrap(),
    );
    body
}

/// The stand-in frame art. On the browser build the real video canvas covers
/// this exact area once frames flow; native previews photograph this instead.
fn live_frame_art(k: &rune_kit::Kit) -> El {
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
    let stop = Button::new("Stop")
        .variant(ButtonVariant::Danger)
        .control_size(ControlSize::Large)
        .icon(&ic::STOP)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.stop_live_peek();
            tx.instant();
        })
        .build(k)
        .grow(1.0)
        .key("live-peek-stop");

    let checked = s.stream.allow_remote_input;
    let remote = Switch::new(checked)
        .label("Remote Input (opt-in)")
        .hide_label()
        .on_toggle_tx(move |s: &mut App, _tx: &mut Tx| {
            let next = !s.stream.allow_remote_input;
            s.stream.allow_remote_input = next;
            s.rules.allow_remote_input = next;
            #[cfg(target_arch = "wasm32")]
            crate::bridge::stream_set_input(next);
        })
        .build(k)
        .key("live-peek-remote-input");

    row()
        .w_full()
        .gap(12.0)
        .center_y()
        .child(stop)
        .child(
            col()
                .gap(2.0)
                .grow(1.0)
                .child(
                    text("Remote Input (opt-in)")
                        .font(k.ty.ui)
                        .color(k.c.text_base),
                )
                .child(
                    text("Forwards touches & keys over iroh — off by default.")
                        .font(k.ty.small)
                        .color(k.c.text_faint)
                        .wrap(),
                ),
        )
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
    let mut bar = row()
        .key("filter-bar")
        .role("group")
        .label("Feed filters")
        .w_full()
        .gap(6.0)
        .center_y();
    for (filter, key, label) in [
        (FeedFilter::All, "filter-all", "All"),
        (FeedFilter::Priority, "filter-priority", "Priority"),
        (FeedFilter::Approvals, "filter-approvals", "Approvals"),
    ] {
        let selected = s.feed_filter == filter;
        bar = bar.child(
            el()
                .key(key)
                .role("radio")
                .label(label)
                .checked(selected)
                .px(12.0)
                .py(6.0)
                .radius(14.0)
                .fill(if selected { k.c.layer_03 } else { k.c.layer_01 })
                .border(1.0, if selected { k.c.border_strong } else { theme::c(theme::HAIRLINE) })
                .center()
                .child(
                    text(label)
                        .font(if selected { k.ty.small_medium } else { k.ty.small })
                        .color(if selected { k.c.text_base } else { k.c.text_muted }),
                )
                .on_press(move |s: &mut App, tx: &mut Tx| {
                    s.feed_filter = filter;
                    tx.instant();
                }),
        );
    }
    let badge = s.badge_count();
    bar = bar.child(el().grow(1.0));
    if badge > 0 {
        bar = bar.child(
            el()
                .key("feed-badge-clear")
                .role("button")
                .label(format!("Mark read ({badge})"))
                .px(10.0)
                .py(5.0)
                .radius(12.0)
                .fill(k.c.danger.bg)
                .center()
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.mark_all_read();
                    tx.instant();
                })
                .child(
                    text(format!("{badge} · Clear"))
                        .font(k.ty.small_medium)
                        .color(k.c.danger.fg),
                ),
        );
    }
    bar
}

fn feed_row(r: &state::FeedRow, k: &rune_kit::Kit) -> El {
    let n = &r.notification;
    let is_wake = r.kind == FeedKind::ApprovalWake;

    let leading = if is_wake {
        icon(&ic::LOCK, 12.0).color(k.c.icon_accent)
    } else {
        el()
            .size(7.0, 7.0)
            .radius(4.0)
            .fill(theme::app_dot_color(&n.app_name))
    };

    let stamp = row()
        .gap(6.0)
        .center_y()
        .child(leading)
        .child(text(n.app_name.clone()).font(k.ty.small_medium).color(k.c.text_muted))
        .child(el().grow(1.0))
        .child(text(state::hhmm(n.timestamp)).font(k.ty.small).color(k.c.text_faint));

    let body = col().gap(4.0).child(
        text(n.summary.clone())
            .font(k.ty.ui)
            .color(k.c.text_base)
            .wrap(),
    ).child(
        text(n.body.clone())
            .font(k.ty.small)
            .color(k.c.text_muted)
            .wrap(),
    );

    // Inline per-app actions
    let app = n.app_name.clone();
    let mute = Button::new("Mute")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Mini)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.set_app_rule(&app, AppRule::Muted);
            s.show_toast(format!("{} muted on the host", app));
            tx.instant();
        })
        .build(k);
    let app = n.app_name.clone();
    let prioritize = Button::new("Prioritize")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Mini)
        .on_press(move |s: &mut App, tx: &mut Tx| {
            s.set_app_rule(&app, AppRule::Priority);
            s.show_toast(format!("{} prioritized on the host", app));
            tx.instant();
        })
        .build(k);

    col()
        .key(format!("notif-{}", n.id))
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(k.radius.md)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(stamp)
        .child(body)
        .child(
            row()
                .w_full()
                .gap(6.0)
                .child(mute)
                .child(prioritize)
                .child(el().grow(1.0))
                .child(if is_wake {
                    Badge::new("E2EE").variant(BadgeVariant::Success).build(k)
                } else {
                    el()
                }),
        )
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
    let chain = if s.chain.verified {
        Callout::success()
            .title("Chain Verified")
            .description(s.chain.detail.clone())
            .build(k)
            .key("chain-verified")
    } else {
        Callout::danger()
            .title("Tamper Detected")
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

fn audit_row(rec: sudo_touch_protocol::AuditRecord, expanded: bool, k: &rune_kit::Kit) -> El {
    let (badge, variant) = match rec.decision.method {
        DecisionMethod::FaceIdIroh => ("Approved · Face ID", BadgeVariant::Success),
        DecisionMethod::DeniedByUser => ("Denied", BadgeVariant::Danger),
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

    let shot = if rec.request.screenshot_id.is_some() {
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
        .border(1.0, theme::c(theme::HAIRLINE))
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
        card = card
            .child(hairline(theme::c(theme::HAIRLINE)))
            .child(detail_kv("method", &format!("{:?}", rec.decision.method), k))
            .child(detail_kv(
                "decided in",
                &format!(
                    "{} ms",
                    rec.duration_ms.unwrap_or(0)
                ),
                k,
            ))
            .child(detail_kv(
                "exit code",
                &rec.exit_code.map(|c| c.to_string()).unwrap_or_else(|| "—".into()),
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

fn deadbolt_view(s: &App, k: &rune_kit::Kit) -> El {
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
                .child(icon(&ic::LOCK, 26.0).color(k.c.icon_faint))
                .child(text("Vault sealed").font(k.ty.ui_medium).color(k.c.text_muted))
                .child(
                    text("Never reachable through Cloudflare, relays aside.")
                        .font(k.ty.small)
                        .color(k.c.text_faint),
                ),
        );
        return scroll_panel(body);
    }

    if !s.vault_unlocked {
        body = body.child(
            Callout::info()
                .title("Vault sealed over direct P2P")
                .description("Unlock mirrors the vault over the pinned iroh stream; the host bridges to the deadbolt CLI with secrets passed over stdin.")
                .build(k)
                .key("vault-locked-callout"),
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
                .key("vault-unlock"),
        );
        return scroll_panel(body);
    }

    // Unlocked
    let lock = Button::new("Lock vault")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Small)
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.lock_vault();
            tx.instant();
        })
        .build(k);

    let ttl_min = (s.vault_ttl_secs / 60).max(1);
    let head = row()
        .w_full()
        .gap(10.0)
        .center_y()
        .child(
            el()
                .size(34.0, 34.0)
                .radius(10.0)
                .fill(k.c.success.bg)
                .center()
                .child(icon(&ic::LOCK, 16.0).color(k.c.success.fg)),
        )
        .child(
            col()
                .gap(2.0)
                .child(text("Deadbolt — personal vault").font(k.ty.ui_medium).color(k.c.text_base))
                .child(
                    row()
                        .gap(6.0)
                        .center_y()
                        .child(el().size(6.0, 6.0).radius(3.0).fill(k.c.success.fg))
                        .child(
                            text(format!(
                                "{} · /vault/1 · {}m TTL",
                                s.host.hostname, ttl_min
                            ))
                            .font(k.ty.small)
                            .color(k.c.text_muted),
                        ),
                ),
        )
        .child(el().grow(1.0))
        .child(lock);
    body = body.child(card(head, k));

    let search = TextInput::new(&s.vault_query)
        .placeholder("Search vault…")
        .leading_icon(&ic::MAGNIFYING_GLASS)
        .on_edit(|s: &mut App| &mut s.vault_query)
        .width(None)
        .build(k)
        .key("vault-search")
        .w_full();
    body = body.child(search);

    body = body.child(section_title(
        &format!("{} items · end-to-end over iroh", s.filtered_vault().len()),
        k,
    ));

    let mut list = col().key("vault-list").w_full().gap(8.0);
    for item in s.filtered_vault() {
        let id = item.id.clone();
        let secret = item.secret.clone();
        let revealed = item.revealed;

        let eye = rune_kit::IconButton::new(&ic::EYE)
            .label(if revealed { "Hide secret" } else { "Reveal secret" })
            .variant(rune_kit::IconButtonVariant::Neutral)
            .control_size(ControlSize::Small)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if let Some(v) = s.vault.iter_mut().find(|v| v.id == id) {
                    v.revealed = !v.revealed;
                }
                tx.instant();
            })
            .build(k);

        let secret_copy = secret.clone();
        let copy = rune_kit::IconButton::new(&ic::COPY)
            .label("Copy secret")
            .variant(rune_kit::IconButtonVariant::Neutral)
            .control_size(ControlSize::Small)
            .on_press(move |_: &mut App, tx: &mut Tx| {
                tx.copy(secret_copy.clone());
            })
            .build(k);

        let mask = if revealed {
            secret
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
                .border(1.0, theme::c(theme::HAIRLINE))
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

    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .child(
                Button::new("New login")
                    .variant(ButtonVariant::Contrast)
                    .control_size(ControlSize::Regular)
                    .on_press(|s: &mut App, tx: &mut Tx| {
                        #[cfg(target_arch = "wasm32")]
                        if let Some(net) = s.net.clone() {
                            crate::net_wasm::vault_rpc(net, "new", r#"{"kind":"login"}"#);
                        }
                        s.show_toast("New login drafted on the host vault");
                        tx.instant();
                    })
                    .build(k),
            )
            .child(el().grow(1.0))
            .child(
                text("secrets never touch Cloudflare")
                    .font(k.ty.small)
                    .color(k.c.text_faint),
            ),
    );

    scroll_panel(body)
}

// # Settings

fn settings_view(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(14.0).py(14.0);

    // Quick Setup & Pairing card (QR hosts, Face ID Passkey, Push Badges)
    let setup = col()
        .key("setup-card")
        .w_full()
        .gap(10.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(text("Setup & Pairing").font(k.ty.ui_medium).color(k.c.text_base))
                .child(el().grow(1.0))
                .child(
                    Badge::new(if s.passkey_enrolled && s.push_subscribed {
                        "READY"
                    } else {
                        "INCOMPLETE"
                    })
                    .variant(if s.passkey_enrolled && s.push_subscribed {
                        BadgeVariant::Success
                    } else {
                        BadgeVariant::Warning
                    })
                    .build(k),
                ),
        )
        .child(
            text(format!(
                "{} paired host(s) · Passkey {} · Push Badges {} ({})",
                s.hosts.len(),
                if s.passkey_enrolled { "on" } else { "off" },
                if s.push_subscribed { "on" } else { "off" },
                s.badge_count()
            ))
            .font(k.ty.small)
            .color(k.c.text_muted)
            .wrap(),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    Button::new("Pair / Setup (QR)")
                        .variant(ButtonVariant::Submit)
                        .control_size(ControlSize::Regular)
                        .icon(&QR_ICON)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
                            tx.instant();
                        })
                        .build(k)
                        .grow(1.0)
                        .key("settings-pair-btn"),
                )
                .child(
                    Button::new("Clear Badges")
                        .variant(ButtonVariant::GhostMuted)
                        .control_size(ControlSize::Regular)
                        .on_press(|s: &mut App, tx: &mut Tx| {
                            s.mark_all_read();
                            tx.instant();
                        })
                        .build(k)
                        .key("settings-clear-badges"),
                ),
        );
    body = body.child(card(setup, k));

    // Master switches
    let mut master = col().w_full().gap(12.0);
    master = master.child(switch_row(
        "remote-armed",
        "Remote sudo armed",
        "sudo challenges require this device over direct iroh; disarmed answers locally.",
        s.remote_armed,
        |s: &mut App, on: bool| s.remote_armed = on,
        k,
    ));
    master = master.child(switch_row(
        "fail-fast",
        "Fail-fast offline",
        "With no peer and a dead push wake the host answers offline_fail_fast immediately.",
        s.rules.fail_fast_offline,
        |s: &mut App, on: bool| s.rules.fail_fast_offline = on,
        k,
    ));
    master = master.child(switch_row(
        "forward-notifications",
        "Forward desktop notifications",
        "The host agent applies mute rules locally, then encrypts and uploads.",
        s.rules.forward_enabled,
        |s: &mut App, on: bool| s.rules.forward_enabled = on,
        k,
    ));
    let quiet = s.rules.quiet_hours.clone().unwrap_or(sudo_touch_protocol::QuietHours {
        enabled: false,
        start_hour: 23,
        end_hour: 7,
    });
    master = master.child(switch_row(
        "quiet-hours",
        &format!("Quiet hours ({}:{:02} – {}:{:02})", quiet.start_hour, 0, quiet.end_hour, 0),
        "Only Priority apps and sudo approvals break through.",
        quiet.enabled,
        |s: &mut App, on: bool| {
            if let Some(q) = s.rules.quiet_hours.as_mut() {
                q.enabled = on;
            }
        },
        k,
    ));
    body = body.child(section_title("Master switches", k));
    body = body.child(card(master, k));

    // Per-app notification controls
    body = body.child(section_title("Per-app notification controls", k));
    let mut apps = col().w_full().gap(10.0);
    for app in &s.discovered_apps {
        let rule = s.rules.classify_app(app);
        let idx = match rule {
            AppRule::Priority => 0,
            AppRule::Normal => 1,
            AppRule::Muted => 2,
        };
        let app_name = app.clone();
        let selector = SegmentedControl::new(&["Priority", "Normal", "Muted"], Some(idx))
            .fit()
            .label(format!("{app} notification level"))
            .on_pick(move |s: &mut App, i: usize, tx: &mut Tx| {
                let rule = [AppRule::Priority, AppRule::Normal, AppRule::Muted][i.min(2)];
                s.set_app_rule(&app_name, rule);
                tx.instant();
            })
            .build(k)
            .key(format!("rule-{}", app_name_key(app)));
        apps = apps.child(
            row()
                .key(format!("app-{}", app_name_key(app)))
                .w_full()
                .gap(10.0)
                .center_y()
                .child(
                    el()
                        .size(7.0, 7.0)
                        .radius(4.0)
                        .fill(theme::app_dot_color(app)),
                )
                .child(text(app.clone()).font(k.ty.ui).color(k.c.text_base))
                .child(el().grow(1.0))
                .child(selector),
        );
    }
    body = body.child(card(apps, k));

    // Screenshot privacy
    body = body.child(section_title("Screenshot privacy", k));
    let mode_idx = match s.rules.screenshot_mode {
        ScreenshotMode::Off => 0,
        ScreenshotMode::ActiveWindow => 1,
        ScreenshotMode::FullDisplay => 2,
    };
    let mode = SegmentedControl::new(&["Off", "Window", "Display"], Some(mode_idx))
        .label("Screenshot capture mode")
        .width(None)
        .on_pick(|s: &mut App, i: usize, tx: &mut Tx| {
            s.rules.screenshot_mode = [
                ScreenshotMode::Off,
                ScreenshotMode::ActiveWindow,
                ScreenshotMode::FullDisplay,
            ][i.min(2)];
            tx.instant();
        })
        .build(k)
        .key("screenshot-mode")
        .w_full();

    let mut blocklist = row().w_full().gap(5.0).flex_wrap();
    for pattern in &s.rules.screenshot_blocklist {
        blocklist = blocklist.child(
            el()
                .px(8.0)
                .py(3.0)
                .radius(9.0)
                .fill(k.c.layer_02)
                .border(1.0, theme::c(theme::HAIRLINE))
                .child(
                    text(pattern.clone())
                        .font(k.ty.small)
                        .color(k.c.text_muted),
                ),
        );
    }

    // Phase 2: the data path. Live captures ride the direct iroh stream and
    // skip R2 entirely; only the offline archive uploads encrypted blobs (with
    // the DO alarm() purging them).
    let path_row = if s.rules.archive_screenshots_offline {
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(icon(&ic::INFO, 12.0).color(k.c.icon_faint))
            .child(
                text(format!(
                    "R2 archive: encrypted blobs auto-delete after {} h",
                    s.rules.screenshot_ttl_hours
                ))
                .font(k.ty.small)
                .color(k.c.text_muted)
                .wrap()
                .grow(1.0),
            )
            .child(Badge::new("DO alarm()").variant(BadgeVariant::Subtle).build(k))
    } else {
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(icon(&ic::INFO, 12.0).color(k.c.icon_faint))
            .child(
                text("Live captures ride the direct iroh stream — R2 is skipped entirely.")
                    .font(k.ty.small)
                    .color(k.c.text_muted)
                    .wrap()
                    .grow(1.0),
            )
            .child(Badge::new("skips R2").variant(BadgeVariant::Success).build(k))
    };

    let privacy = col()
        .w_full()
        .gap(10.0)
        .child(mode)
        .child(
            text("Never captured — matching windows are skipped on the host:")
                .font(k.ty.small)
                .color(k.c.text_faint)
                .wrap(),
        )
        .child(blocklist)
        .child(hairline(theme::c(theme::HAIRLINE)))
        .child(path_row)
        .child(hairline(theme::c(theme::HAIRLINE)))
        .child(switch_row(
            "archive-screenshots",
            "Archive screenshots offline (R2)",
            "When both peers are unreachable, encrypted captures upload to R2 instead of the direct stream.",
            s.rules.archive_screenshots_offline,
            |s: &mut App, on: bool| s.rules.archive_screenshots_offline = on,
            k,
        ));
    body = body.child(card(privacy, k));

    // Phase 4: the psychoscript policy editor — dry-run against sample contexts
    // right here on the device, with "allow" structurally impossible.
    body = body.child(section_title("Policy Script (psychoscript)", k));
    let editor = TextArea::new(&s.policy_edit)
        .label("Policy script")
        .placeholder("function routeNotification(ctx) { … }")
        .rows(8)
        .auto_grow(4, 16)
        .return_inserts_newline(true)
        .on_edit(|s: &mut App| {
            // Keep the synced rules blob identical to the editor.
            let text = s.policy_edit.text.clone();
            s.rules.policy_script = Some(text);
            &mut s.policy_edit
        })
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
        .build(k)
        .key("policy-dry-run");

    let policy = col()
        .key("policy-card")
        .w_full()
        .gap(10.0)
        .child(editor)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(dry_run)
                .child(el().grow(1.0))
                .child(
                    text("150 ms CPU · 4 MB heap sandbox")
                        .font(k.ty.small)
                        .color(k.c.text_faint),
                ),
        )
        .child(
            text(
                "routeNotification(ctx) → priority | normal | mute · evaluateSudo(ctx) → \
                 require_faceid | require_faceid_and_screenshot | deny. A policy can never \
                 return \"allow\" — the attempt fails with ForbiddenAutoAllow."
            )
            .font(k.ty.small)
            .color(k.c.text_faint)
            .wrap(),
        );
    body = body.child(card(policy, k));

    // Paired host
    body = body.child(section_title("Paired host", k));
    let host = paired_host_card(s, k);
    body = body.child(host);

    body = body.child(
        el()
            .w_full()
            .py(10.0)
            .center()
            .child(
                text("sudoloco · sudo-touch v0.2 · iroh + Cloudflare DO")
                    .font(k.ty.small)
                    .color(k.c.text_faint),
            ),
    );

    scroll_panel(body)
}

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
                .child(icon(&ic::SERVER, 16.0).color(k.c.icon_base)),
        )
        .child(
            col()
                .gap(2.0)
                .child(text(s.host.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base))
                .child(
                    row()
                        .gap(6.0)
                        .center_y()
                        .child(el().size(6.0, 6.0).radius(3.0).fill(status_dot))
                        .child(text(s.link.label()).font(k.ty.small).color(k.c.text_muted)),
                ),
        )
        .child(el().grow(1.0))
        .child(
            Badge::new(if s.link.is_direct() { "DIRECT" } else { "RELAYED" })
                .variant(if s.link.is_direct() { BadgeVariant::Success } else { BadgeVariant::Neutral })
                .build(k),
        );

    let node = col()
        .w_full()
        .gap(4.0)
        .px(10.0)
        .py(8.0)
        .radius(k.radius.md)
        .fill(k.c.bg_deep)
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(text("pinned iroh NodeID").font(k.ty.small).color(k.c.text_faint))
        .child(
            text(s.host.node_id.clone())
                .font(k.ty.mono)
                .color(k.c.text_muted)
                .wrap()
                .key("node-id"),
        );

    let node_copy = s.host.node_id.clone();
    let copy = rune_kit::IconButton::new(&ic::COPY)
        .label("Copy NodeID")
        .variant(rune_kit::IconButtonVariant::Neutral)
        .control_size(ControlSize::Small)
        .on_press(move |_: &mut App, tx: &mut Tx| {
            tx.copy(node_copy.clone());
        })
        .build(k);

    let subscribe_label = if s.push_subscribed { "Push subscribed ✓" } else { "Subscribe to push" };
    let subscribe = Button::new(subscribe_label)
        .variant(if s.push_subscribed { ButtonVariant::GhostMuted } else { ButtonVariant::Contrast })
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            #[cfg(target_arch = "wasm32")]
            crate::bridge::subscribe_push();
            s.push_subscribed = true;
            s.show_toast("Push subscription stored — blind wakes only");
            tx.instant();
        })
        .build(k);

    let test = Button::new("Send test push")
        .variant(ButtonVariant::GhostMuted)
        .control_size(ControlSize::Regular)
        .on_press(|s: &mut App, tx: &mut Tx| {
            #[cfg(target_arch = "wasm32")]
            crate::bridge::push_wake();
            s.show_toast("Test wake queued — payload: { type: \"wake\", kind: \"notification\" }");
            tx.instant();
        })
        .build(k);

    card(
        col()
            .key("host-card")
            .w_full()
            .gap(10.0)
            .child(head)
            .child(row().w_full().gap(8.0).center_y().child(node.grow(1.0)).child(copy))
            .child(row().w_full().gap(8.0).child(subscribe.grow(1.0)).child(test.grow(1.0)))
            .child(
                text("Blind wakes only — no commands or secrets ever transit the push plane.")
                    .font(k.ty.small)
                    .color(k.c.text_faint)
                    .wrap(),
            ),
        k,
    )
}

fn switch_row(
    key: &str,
    label: &str,
    description: &str,
    checked: bool,
    toggle: impl Fn(&mut App, bool) + Clone + 'static,
    k: &rune_kit::Kit,
) -> El {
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
        "archive-screenshots" => s.rules.archive_screenshots_offline,
        _ => false,
    }
}

// # Shared helpers

/// The scrollable tab panel every tab renders into (`aria-controls` target of the tab bar).
///
/// Opens at the top: the pinned `sudo` approval card is the first thing on the
/// feed, not the last. `stick_bottom` stays off for every tab.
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
}

/// A `#161616` card.
fn card(inner: El, k: &rune_kit::Kit) -> El {
    col()
        .w_full()
        .px(14.0)
        .py(12.0)
        .radius(k.radius.lg)
        .fill(k.c.layer_01)
        .border(1.0, theme::c(theme::HAIRLINE))
        .child(inner)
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
        .child(el().grow(1.0).h(1.0).fill(theme::c(theme::HAIRLINE)))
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
    use rune::{Env, Runtime};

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
    fn every_scene_presents_its_tab() {
        for (name, _) in SCENES {
            let rt = settled(Some(name));
            let key = match *name {
                "feed" => "sudo-card",
                "audit" => "chain-verified",
                "deadbolt" => "vault-list",
                "settings" => "host-card",
                "live_peek" => "voxl-frame",
                "shell" => "shell-terminal",
                "setup" => "pair-sheet-body",
                "install_pwa" => "install-pwa-guide",
                other => panic!("unknown scene {other}"),
            };
            assert!(
                rt.presented(key).is_some(),
                "{name} scene should present {key}"
            );
            assert!(
                rt.presented("tab-bar").is_some(),
                "{name} scene should present the tab bar"
            );
            assert!(rt.presented("header").is_some());
        }
    }

    #[test]
    fn the_pending_card_sits_at_the_top_of_the_feed() {
        let rt = settled(Some("feed"));
        let ([_x, y, _w, _h], _) = rt.presented("sudo-card").expect("the card is on screen");
        assert!(y >= 0.0, "the pinned approval card must open in view, not scrolled away (y={y})");
        assert!(rt.find("approve-button").is_some());
        assert!(rt.find("deny-button").is_some());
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
    fn deny_clears_the_pending_card_and_toasts() {
        let mut rt = settled(Some("feed"));
        assert_eq!(rt.state.pending.len(), 1);
        let (x, y) = rt.find("deny-button").unwrap();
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
        let (x, y) = rt.find("approve-button").unwrap();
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
    fn tab_bar_switches_tabs() {
        let mut rt = settled(Some("feed"));
        let ([x, y, w, h], _) = rt.presented("tab-bar").unwrap();
        let _ = h;
        // The Audit segment is the second of four equal segments.
        let (tap_x, tap_y) = (x + w * 0.375, y + 8.0);
        rt.pointer_down(tap_x, tap_y);
        rt.pointer_up(tap_x, tap_y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert_eq!(rt.state.tab, Tab::Audit);
        assert!(rt.presented("chain-verified").is_some());
    }

    #[test]
    fn filter_pills_narrow_the_feed() {
        let mut rt = settled(Some("feed"));
        let (x, y) = rt.find("filter-approvals").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.feed_filter, FeedFilter::Approvals);
        // Only the approval wake remains.
        assert!(rt.presented("notif-wake-38").is_some());
        assert!(rt.presented("notif-n-39").is_none());
    }

    #[test]
    fn per_app_selectors_update_the_rules_blob() {
        let mut rt = settled(Some("settings"));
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
    fn vault_reveal_toggles_the_masked_secret() {
        let mut rt = settled(Some("deadbolt"));
        assert!(!rt.state.vault[0].revealed);
        let (x, y) = rt.find("vault-v-1").unwrap();
        // The eye button sits at the row's trailing edge.
        let ([vx, _vy, vw, _vh], _) = rt.presented("vault-v-1").unwrap();
        let (eye_x, eye_y) = (vx + vw - 44.0, y);
        rt.pointer_down(eye_x, eye_y);
        rt.pointer_up(eye_x, eye_y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.vault[0].revealed);
        let _ = x;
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
    fn live_peek_remote_input_is_opt_in_and_persists_into_rules() {
        let mut rt = settled(Some("live_peek"));
        assert!(rt.state.stream.active);
        assert!(!rt.state.stream.allow_remote_input);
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
        assert!(rt.presented("vm-gate-vm-nginx-rollout").is_some());
        let (x, y) = rt.find("vm-resume-vm-nginx-rollout").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.vm_gates.is_empty(), "the gate resumes off-device");
        assert!(rt.state.toast.as_ref().unwrap().text.contains("resumed"));

        let mut rt = settled(Some("feed"));
        let (x, y) = rt.find("vm-abort-vm-nginx-rollout").unwrap();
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
        // The policy card sits below the fold of the scroll panel — wheel it
        // into view first (the panel is keyed "tabpanel").
        let ([_, py, _, ph], _) = rt.presented("tabpanel").unwrap();
        let _ = ph;
        for _ in 0..3 {
            rt.wheel(195.0, py + 300.0, -300.0);
            rt.frame(1.0 / 60.0);
        }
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
    fn archive_switch_flips_the_rules_blob() {
        let mut rt = settled(Some("settings"));
        assert!(!rt.state.rules.archive_screenshots_offline);
        let ([_, py, _, ph], _) = rt.presented("tabpanel").unwrap();
        for _ in 0..10 {
            if let Some(([_, sy, _, sh], _)) = rt.presented("switch-archive-screenshots")
                && sy >= py + 8.0
                && sy + sh <= py + ph - 8.0
            {
                break;
            }
            rt.wheel(195.0, py + 300.0, -140.0);
            for _ in 0..10 {
                rt.frame(1.0 / 60.0);
            }
        }
        let (x, y) = rt.find("switch-archive-screenshots").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..6 {
            rt.frame(1.0 / 60.0);
        }
        assert!(rt.state.rules.archive_screenshots_offline);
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
        assert!(rt.presented("pair-url-input").is_some());
        assert!(rt.presented("enroll-passkey-btn").is_some());
        assert!(rt.presented("enable-push-btn").is_some());
    }
}
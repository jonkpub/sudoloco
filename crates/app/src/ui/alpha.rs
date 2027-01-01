//! Single-host foreground review. Pairing and decisions use the same forms
//! and WebAuthn callbacks as the full app; only these three pages can open.
use super::*;

pub fn view(s: &App, cx: &mut Cx<App>) -> El {
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    theme::SYSTEM_DARK.set(cx.system_dark());
    let k = theme::kit();
    let [top, right, bottom, left] = cx.safe_area();
    let (width, height) = cx.window_size();
    let installed = s.pwa_installed;
    let paired = installed && !s.hosts.is_empty();
    let label = if !installed {
        "Add to Home Screen"
    } else if !paired {
        "Pair a Linux host"
    } else if s.tab == Tab::Audit {
        "Decision history"
    } else if s.tab == Tab::Settings {
        "Paired host"
    } else {
        "Sudo requests"
    };
    let brand = el().size(28., 28.).clip_rounded(7.)
        .pixels_fit(brand_icon().pixels(), rune::SurfaceFit::Fill);
    let mut header = row().key("header").role("banner").w_full().center_y().gap(9.)
        .child(brand)
        .child(text("SudoLoco").font(k.ty.body_medium).color(k.c.text_base))
        .child(Badge::new("Alpha").variant(BadgeVariant::Neutral).build(k))
        .child(el().grow(1.));
    if paired {
        let (status, variant) = if !s.link.is_direct() {
            ("Offline", BadgeVariant::Neutral)
        } else if !s.remote_armed || s.view_only {
            ("Paused", BadgeVariant::Warning)
        } else {
            ("Connected", BadgeVariant::Success)
        };
        header = header.child(Badge::new(status).variant(variant).build(k).key("alpha-link"));
    }
    let sky = theme::palette().sky;
    let mut frame = col().key("app").w_full().h_full()
        .pt(top + 12.).pl(left + 16.).pr(right + 16.).gap(14.)
        .linear_gradient(149., [
            (0., theme::c(sky[0])), (0.4, theme::c(sky[1])), (1., theme::c(sky[4])),
        ])
        .child(header)
        .child(text(label).font(k.ty.body_medium).color(k.c.text_base).key("alpha-title"));
    if !paired {
        let setup = if !installed {
            card(col().w_full().gap(10.).key("install-pwa-guide")
                .child(text("Open this page in Safari, tap Share, then choose Add to Home Screen.")
                    .font(k.ty.ui_medium).color(k.c.text_base).wrap())
                .child(text("Launch SudoLoco from the new icon. Keep the app open while reviewing requests.")
                    .font(k.ty.small).color(k.c.text_muted).wrap()), k)
        } else {
            let reduced = cx.is_reduced_motion();
            let deal = if reduced { App::DEAL_END } else { s.deal_time };
            pair_sheet_body(s, k, deal, 0., height - top - cx.keyboard_inset(), width, reduced)
        };
        frame = frame.child(scroll_panel(setup));
    } else {
        let (selected, body) = match s.tab {
            Tab::Audit => (1, history(s, k)),
            Tab::Settings => (2, host(s, k)),
            _ => (0, requests(s, k)),
        };
        let tabs = sliding_bar(s, k, "tab-bar", "Primary", selected, &[
            ("alpha-requests", "Requests", Some(&marks::SAUCE)),
            ("alpha-history", "History", Some(&marks::RECEIPT)),
            ("alpha-host", "Host", Some(&ic::MONITOR)),
        ], |s, i, tx| {
            s.tab = match i { 1 => Tab::Audit, 2 => Tab::Settings, _ => Tab::Feed };
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            if s.tab == Tab::Audit { s.refresh_alpha_history(); }
            tx.blur();
        });
        let bar = col().pin(Some(left + 12.), None, Some(right + 12.), Some(nav_lift(s, bottom)))
            .child(theme::glass(s, col().w_full().px(5.).py(5.), 32.).child(tabs));
        frame = frame.child(body).child(bar);
        if let Some(t) = &s.toast {
            frame = frame.child(notice::floating(s, t, k, bottom, cx.is_reduced_motion()));
        }
    }
    rune_kit::root(frame, vec![])
}

fn requests(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().key("alpha-inbox").w_full().gap(12.)
        .child(text(s.host.hostname.clone()).font(k.ty.mono).color(k.c.text_muted).wrap());
    let idle = if !s.link.is_direct() {
        Some(("Waiting for the host", "Keep this app open. Use local authentication on Linux if the connection is unavailable."))
    } else if !s.remote_armed || s.view_only {
        Some(("Remote approval paused", "Use local authentication on the host."))
    } else if s.pending.is_empty() {
        Some(("No pending requests", "Leave SudoLoco open. A new sudo prompt on this host will appear here."))
    } else {
        None
    };
    if let Some((title, detail)) = idle {
        body = body.child(card(col().key("alpha-idle").w_full().gap(8.)
            .child(text(title).font(k.ty.ui_medium).color(k.c.text_base))
            .child(text(detail).font(k.ty.small).color(k.c.text_muted).wrap()), k));
    } else {
        for pending in &s.pending {
            body = body.child(request_details(pending, k).child(response_controls(
                state::RequestKey::Sudo(pending.request.id.clone()), &pending.draft, k,
            )));
        }
    }
    scroll_panel(body)
}

fn history(s: &App, k: &rune_kit::Kit) -> El {
    if !s.audit.is_empty() { return audit_view(s, k); }
    let detail = if s.chain.detail.starts_with("verification failed") {
        "Could not verify this history against the paired host key."
    } else {
        "Recent signed decisions appear here. The host keeps them in memory until restart or revocation."
    };
    scroll_panel(card(text(detail).font(k.ty.small).color(k.c.text_muted).wrap(), k))
}

fn host(s: &App, k: &rune_kit::Kit) -> El {
    let mut body = col().w_full().gap(10.)
        .child(text(s.host.hostname.clone()).font(k.ty.ui_medium).color(k.c.text_base).wrap())
        .child(text("Host NodeID · compare with loco status").font(k.ty.small).color(k.c.text_muted));
    for line in s.host.node_id.as_bytes().chunks(16) {
        body = body.child(text(String::from_utf8_lossy(line).into_owned()).font(k.ty.mono).color(k.c.text_base));
    }
    body = body
        .child(text("Run loco toggle --armed false on Linux to pause approval. Use loco revoke with the phone’s full NodeID to revoke access.")
            .font(k.ty.small).color(k.c.text_muted).wrap())
        .child(text("Forgetting the host removes the pairing from this app. It does not revoke access on Linux.")
            .font(k.ty.small).color(k.c.text_muted).wrap())
        .child(Button::new("Forget this host").variant(ButtonVariant::Danger)
            .expanded(true).on_press(|_s: &mut App, _tx: &mut Tx| {
                #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                crate::bridge::forget_host(&_s.host.node_id);
            }).build(k).h(46.).key("alpha-forget"));
    scroll_panel(card(body, k))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    fn render(s: App) -> Runtime<App> {
        let mut rt = Runtime::new(s, view, (393., 852.), Env::new(true, 2.));
        rt.set_safe_area([59., 0., 34., 0.]);
        for _ in 0..60 { rt.frame(1. / 60.); }
        rt
    }

    fn only_alpha(rt: &Runtime<App>) {
        let items = rt.elements();
        for key in [
            "shell-header", "live-peek-header", "live-peek-button", "window-context",
            "host-switcher", "enable-alerts-step", "pair-network-btn", "browser-continue-btn",
            "nav-2", "nav-3", "prefs-header",
        ] {
            assert!(items.iter().all(|item| item.key.as_deref() != Some(key)), "{key}");
        }
        assert!(items.iter().filter_map(|item| item.key.as_deref())
            .all(|key| !key.starts_with("vm-") && !key.starts_with("vault-")));
    }

    #[test]
    fn alpha_setup_requires_installation_then_only_pairs_the_host() {
        let mut phone = App::unpaired();
        let mut tab = render(App::unpaired());
        tab.frame(0.);
        assert!(tab.find("install-pwa-guide").is_some());
        assert!(tab.find("pair-scan-btn").is_none());
        only_alpha(&tab);
        phone.pwa_installed = true;
        phone.deal_time = App::DEAL_END;
        let mut setup = render(phone);
        for key in ["pair-scan-btn", "pair-url-input", "pair-submit-btn"] {
            assert!(setup.find(key).is_some(), "{key}");
        }
        only_alpha(&setup);
        setup.update(|s, tx| {
            s.pairing = Some(state::ParsedPairing {
                node_id: "ab".repeat(32),
                host_pubkey_b64: String::new(),
                pairing_token: String::new(),
                rp_id: "phone.example.org".into(),
                hostname: None,
                worker_url: None,
            });
            tx.instant();
        });
        for _ in 0..30 { setup.frame(1. / 60.); }
        for key in ["enroll-passkey-btn", "pair-different-qr-btn"] {
            assert!(setup.find(key).is_some(), "{key}");
        }
        setup.click("pair-different-qr-btn");
        assert!(setup.state.pairing.is_none());
        only_alpha(&setup);
    }

    #[test]
    fn alpha_separates_the_requester_and_pam_account() {
        let mut phone = state::sample();
        phone.pwa_installed = true;
        phone.prepare_alpha_preview();
        assert_eq!(phone.hosts.len(), 1);
        assert_eq!(phone.host.node_id.len(), 64);
        assert!(phone.chain.verified && phone.audit.len() == 4);
        for item in &phone.audit {
            let r = &item.record;
            assert!(r.request.screenshot_id.is_none() && r.request.active_window.is_none());
            assert_eq!(r.request.command, "sudo -k /usr/bin/id -u");
            assert!(r.exit_code.is_none());
            assert_eq!(r.decision.approved, r.decision.method == DecisionMethod::FaceIdIroh);
        }
        phone.pending[0].request.user = "auth-user".into();
        let mut rt = render(phone);
        let has = |rt: &Runtime<App>, label: &str| {
            rt.elements().iter().any(|e| e.text.as_deref() == Some(label))
        };
        assert!(has(&rt, "Requester: alice"));
        assert!(has(&rt, "PAM account: auth-user"));
        assert!(rt.find("ruser-row").is_none());
        rt.click("alpha-history");
        for _ in 0..30 { rt.frame(1. / 60.); }
        rt.click("audit-4");
        for _ in 0..30 { rt.frame(1. / 60.); }
        assert!(has(&rt, "Requester: alice"));
        assert!(has(&rt, "PAM account: alice"));
        assert!(rt.find("alpha-reason-4").is_some());
    }

    #[test]
    fn alpha_shows_only_sudo_history_and_host_even_with_full_sample_data() {
        let mut phone = state::sample();
        phone.pwa_installed = true;
        let id = phone.pending[0].request.id.clone();
        let mut rt = render(phone);
        only_alpha(&rt);
        for action in ["approve", "reply", "decline", "message"] {
            assert!(rt.find(&format!("sudo-{id}-{action}")).is_some(), "{action}");
        }
        for (tab, target) in [("alpha-history", "audit-search"), ("alpha-host", "alpha-forget"), ("alpha-requests", "command")] {
            rt.click(tab);
            for _ in 0..30 { rt.frame(1. / 60.); }
            assert!(rt.find(target).is_some(), "{target}");
            only_alpha(&rt);
        }
        let seq = rt.state.audit[0].record.seq;
        rt.click("alpha-history");
        for _ in 0..30 { rt.frame(1. / 60.); }
        rt.click(&format!("audit-{seq}"));
        for _ in 0..30 { rt.frame(1. / 60.); }
        assert!(rt.find(&format!("alpha-reason-{seq}")).is_some());
        rt.click("alpha-requests");
        for _ in 0..30 { rt.frame(1. / 60.); }
        for (view_only, armed, link) in [
            (true, true, Link::Direct { rtt_ms: 25 }),
            (false, false, Link::Direct { rtt_ms: 25 }),
            (false, true, Link::Offline { fail_fast: true }),
        ] {
            rt.update(|s, tx| {
                s.view_only = view_only;
                s.remote_armed = armed;
                s.link = link;
                tx.instant();
            });
            rt.frame(1. / 60.);
            assert!(rt.find("alpha-idle").is_some());
            assert!(rt.find(&format!("sudo-{id}-approve")).is_none());
            only_alpha(&rt);
        }
    }
}

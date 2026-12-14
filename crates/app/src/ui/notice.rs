use super::*;

pub(super) fn floating(
    s: &App,
    t: &state::Toast,
    k: &rune_kit::Kit,
    bottom: f32,
    reduced: bool,
) -> El {
    let (mark, accent) = if t.detail.is_some() {
        (&marks::SAFE_OPEN, "#ffce72")
    } else if t.text.starts_with("Live Peek") {
        (&marks::EYES, "#ff95bc")
    } else if t.text.starts_with("Vault") {
        (&marks::SAFE, "#ffce72")
    } else {
        (&marks::SAUCE, "#ffb676")
    };
    let age = t.elapsed.as_millis() as u64;
    let progress = if reduced {
        1.
    } else {
        (age as f32 / 240.)
            .min(t.duration_ms.saturating_sub(age) as f32 / 180.)
            .min(1.)
    };
    let ease = 1. - (1. - progress).powi(3);
    let mut copy = col().grow(1.).shrink().gap(2.).child(
        text(t.text.clone())
            .font(k.ty.ui_medium)
            .color(theme::c("#fff5e2"))
            .wrap(),
    );
    if let Some(detail) = &t.detail {
        copy = copy.child(
            text(detail.clone())
                .font(k.ty.small)
                .color(theme::c("#decfba"))
                .wrap(),
        );
    }
    let close = el()
        .key("notice-close")
        .role("button")
        .label("Dismiss notification")
        .size(44., 44.)
        .center()
        .child(icon(&ic::CLOSE, 16.).color(theme::c("#d3c6b7")))
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.toast = None;
            tx.instant();
        });
    let card = row()
        .key("toast")
        .role("status")
        .w_full()
        .center_y()
        .gap(10.)
        .pl(14.)
        .pr(2.)
        .py(9.)
        .radius(22.)
        .border(1., theme::tint(accent, 0.48))
        .linear_gradient(
            108.,
            [
                (0., theme::c("#39291f")),
                (0.42, theme::c("#211e20")),
                (1., theme::c("#18171c")),
            ],
        )
        .box_shadow(rune::Shadow {
            x: 0.,
            y: 5.,
            blur: 14.,
            spread: 0.,
            inset: false,
            color: theme::tint("#000000", 0.32),
        })
        .child(icon(mark, 34.).color(theme::c(accent)).a11y_hidden())
        .child(copy)
        .child(close);
    col()
        .pin(Some(16.), None, Some(16.), Some(nav_lift(s, bottom) + 72.))
        .child(card.opacity(ease).offset(0., 10. * (1. - ease)))
}

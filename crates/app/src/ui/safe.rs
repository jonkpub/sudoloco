use super::*;

static CASE: Icon = Icon {
    name: "vault-case",
    view: 64.,
    body: r##"<g stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="#13151b">
    <rect x="3" y="9" width="45" height="44" rx="6"/>
    <path d="M9 56h6m21 0h6M9 43h33M12 40l2-6h10l2 6Zm15 0 2-6h9l2 6Zm-8-9 2-6h10l2 6Z"/>
    <path stroke="#fff1ce" d="M15 17v8m-4-4h8m14-4v4m-2-2h4"/></g>"##,
};
static DOOR: Icon = Icon {
    name: "vault-door",
    view: 44.,
    body: r##"<g fill="#242127" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
    <rect x="2" y="2" width="40" height="40" rx="5"/><path d="M34 16v12m-3-12h6m-6 12h6"/></g>"##,
};
static DIAL: Icon = Icon {
    name: "vault-wheel",
    view: 26.,
    body: r##"<g fill="#161519" stroke="#fff0d4" stroke-width="2" stroke-linecap="round">
    <circle cx="13" cy="13" r="10"/><path d="M13 13V4m0 9 8 5m-8-5-8 5"/>
    <circle cx="13" cy="13" r="3" fill="currentColor"/><path stroke="currentColor" d="M13 1v5"/></g>"##,
};

// Project the door around its right hinge. The back becomes visible past 90 degrees.
pub(super) fn safe(progress: f32) -> El {
    let ease = |t: f32| {
        let u = t.clamp(0., 1.);
        u * u * (3. - 2. * u)
    };
    let turn = ease(progress / 0.43);
    let angle = ease((progress - 0.43) / 0.57) * 2.02;
    let x = angle.cos();
    let gold = theme::c("#f5c66b");
    let mut door = el()
        .size(44., 44.)
        .absolute(3.5 + 22. * (1. - x), 9.)
        .scale_xy(
            if x.abs() < 0.025 { 0.025 } else { x },
            1. + 0.15 * angle.sin(),
        )
        .child(icon(&DOOR, 44.).color(gold).absolute(0., 0.));
    if x > 0. {
        door = door.child(
            icon(&DIAL, 26.)
                .absolute(4., 9.)
                .color(gold)
                .rotate(turn * std::f32::consts::TAU),
        );
    }
    el().key("safe-motion")
        .size(66., 64.)
        .a11y_hidden()
        .child(icon(&CASE, 64.).color(gold).absolute(0., 0.))
        .child(door)
}

//! Small monochrome marks inherit the control's contrast color.
use super::*;

macro_rules! mark {
    ($id:ident, $body:literal) => {
        pub(super) static $id: Icon = Icon {
            name: stringify!($id),
            view: 24.,
            body: concat!(r#"<g fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">"#, $body, "</g>"),
        };
    };
}

mark!(
    FACE_ID,
    r#"<path d="M2 6V4q0-2 2-2h2M18 2h2q2 0 2 2v2M2 18v2q0 2 2 2h2M18 22h2q2 0 2-2v-2M7 8l1.6-4q.4-1 1.5-1h3.8q1.1 0 1.5 1L17 8M8 6h8M1.5 8h21q-.6 2.5-3 2.5h-15Q2 10.5 1.5 8ZM6.5 11Q7 19 12 19T17.5 11M10 13v.7M14 13v.7M11 16h2M7 16q.5 4 5 5t5-5"/><rect x="11" y="20" width="2" height="2" rx=".5"/>"#
);
mark!(
    TERMINAL_ICON,
    r#"<path d="M5 20C0 20 1 14 3 12Q2 9 6 8Q7 4 11 5Q14 2 17 6Q21 6 21 12M5 20C5 3 23 3 23 20ZM10 12l3 2.5-3 2.5M15 17h3"/>"#
);
mark!(
    EYES,
    r#"<ellipse cx="6.5" cy="12" rx="5" ry="8"/><ellipse cx="17.5" cy="12" rx="5" ry="8"/><path stroke-width="3.4" d="M8 11v3M19 11v3"/>"#
);
mark!(
    KINGS,
    r#"<path d="M8 19l-3 1L1 5l10-3 .5 2M5 8l1 5m-1-2 2-4m-2 4 4 1"/><g transform="rotate(10 16 14)"><rect x="10" y="5" width="12" height="17" rx="2"/><path d="M14 10v7m4-7-4 4 4 3"/></g>"#
);
mark!(
    SAUCE,
    r#"<g transform="rotate(12 12 12)"><path d="M5 2h14v20H5zM5 5h14M5 19h14M12 16c-5 0-4-5-2-6l1 2q2-2 1-5c6 5 4 9 0 9Z"/></g>"#
);

pub(super) fn pop(mark: &'static Icon, size: f32, ink: rune::Color) -> El {
    icon(mark, size)
        .color(ink)
        .transition(rune::Transition::scale(0.68).combined(rune::Transition::offset(0., 5.)))
        .enter_in_instant()
}

// Static props on the felt. Cards, loose chip and liquid move separately.
static TABLE: Icon = Icon {
    name: "pairing-table",
    view: 280.,
    body: r##"<g stroke-linejoin="round" stroke-linecap="round" transform="translate(0 86)">
  <g fill="#082622"><ellipse cx="56" cy="64" rx="23" ry="6"/><ellipse cx="224" cy="61" rx="21" ry="6"/></g>
  <g stroke-width="1.2" stroke="#f5edda">
    <path fill="#aa453a" d="M39 39H69V59C69 68 39 68 39 59Z"/>
    <path fill="#20292c" d="M39 45Q54 55 69 45V54Q54 65 39 54Z"/>
    <path fill="none" d="M39 50Q54 61 69 50M39 55Q54 66 69 55M39 60Q54 71 69 60"/>
    <path stroke-width="2.7" d="M44 44v3m11-1v3m9-5v3M48 51v3m13-3v3M44 54v3m11-1v3m9-5v3M48 61v3m13-3v3"/>
    <ellipse fill="#ad493d" cx="54" cy="39" rx="15" ry="6.5"/>
    <ellipse fill="#722d2a" cx="54" cy="39" rx="10.5" ry="4.1"/>
    <path stroke-width="2.5" d="M40 39h3m22 0h3M47 34l2 1M60 43l2 1m-2-9 2-1M47 44l2-1"/>
    <path stroke="#e8b649" fill="none" d="M50 39l4-2 4 2-4 2Z"/>
  </g>
  <g stroke-width="1.65" stroke="#f5edda">
    <path fill="#162827" d="M206 26Q220 31 234 26L230 58C230 64 210 64 210 58Z"/>
    <path fill="#b66a1a" stroke="#e8ae43" d="M209 40H231L229 55Q220 60 211 55Z"/>
    <ellipse fill="#1b3230" cx="220" cy="26" rx="14" ry="4.3"/>
    <path fill="none" d="M211 33l2 15M211 57Q220 62 229 57"/>
    <path fill="#3a6d44" stroke="#c5d889" d="M224 22A12 12 0 0 1 246 31Z"/>
    <path stroke="#c5d889" stroke-width="1" d="M235 26l-6-8m6 8 3-9m-3 9 9-3"/>
  </g>
</g>
"##,
};
static CHIP: Icon = Icon {
    name: "loose-chip",
    view: 30.,
    body: r##"<g transform="translate(-57.5 -50)" stroke-width="1.2" stroke="#f5edda">
    <path fill="#25353c" d="M60 63H85V67C85 74 60 74 60 67Z"/>
    <ellipse fill="#152128" stroke="#e6b558" cx="72.5" cy="63" rx="12.5" ry="5"/>
    <ellipse fill="none" stroke="#e6b558" cx="72.5" cy="63" rx="8" ry="3"/>
    <path d="M61 63h3m17 0h3M71 59h3m-3 8h3"/>
</g>"##,
};
static SURFACE: Icon = Icon {
    name: "shot-surface",
    view: 24.,
    body: r##"<ellipse fill="#f2c05c" stroke="#ffe3a0" stroke-width="1.5" cx="12" cy="12" rx="10.5" ry="3.2"/>"##,
};
static BACK: Icon = Icon {
    name: "pocket-back",
    view: 210.,
    body: r##"<g transform="translate(30 0)" fill="none" stroke="currentColor" stroke-width="2.5">
<rect x="9" y="9" width="132" height="192" rx="10"/>
<g stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
<path d="M75 17L132 105L75 193L18 105ZM75 30L123 105L75 180L27 105Z"/>
<path d="M18 58V35Q35 35 35 18H56M94 18H115Q115 35 132 35V58M18 152V175Q35 175 35 192H56M94 192H115Q115 175 132 175V152"/>
<path d="M29 68Q20 46 46 41Q56 41 51 50Q45 57 40 51M121 68Q130 46 104 41Q94 41 99 50Q105 57 110 51M29 142Q20 164 46 169Q56 169 51 160Q45 153 40 159M121 142Q130 164 104 169Q94 169 99 160Q105 153 110 159"/>
<path d="M75 48L80 61L75 72L70 61ZM75 162L80 149L75 138L70 149Z"/>
<circle cx="75" cy="105" r="35"/>
<path stroke="#f5edda" stroke-width="4" d="M47 106H103Q99 117 91 117H59Q51 117 47 106ZM62 106L69 87H81L88 106M66 98H84"/>
<path d="M62 124Q75 130 88 124"/>
</g>
</g>"##,
};

pub(super) const FELT: &str = "#123E30";

pub(super) fn pocket(t: f32) -> El {
    let ink = theme::c("#F5EDDA");

    // The second card lands against the chip, which slides to a stop.
    let impact = (t - 0.40).max(0.);
    let slide = 1. - (1. - impact / 0.14).max(0.).powi(2);
    let ripple = if impact > 0. && t < App::DEAL_END {
        0.22 * (-9. * impact).exp() * (impact * 48.).sin()
    } else {
        0.
    };
    let mut hand = el()
        .key("pair-hand")
        .size(280., 80.)
        .a11y_hidden()
        .on_layout_tx(|s: &mut App, [x, y, w, h], tx| {
            s.pair_origin = [x + w / 2., y + h / 2.];
            tx.live_only();
        })
        .child(icon(&TABLE, 280.).absolute(0., -100.).color(ink))
        .child(icon(&SURFACE, 24.).absolute(208., 14.).rotate(ripple))
        .child(icon(&CHIP, 30.).absolute(60. - 8. * slide, 30. + 6. * slide));
    for right in [false, true] {
        let card = el()
            .size(60., 84.)
            .radius(6.)
            .fill(theme::c("#101113"))
            .border(1.5, ink)
            .child(
                icon(&BACK, 84.)
                    .absolute(-12., 0.)
                    .color(theme::c("#E8B649")),
            )
            .rotate(if right { 0.23 } else { -0.23 });
        let start = if right { 0.02 } else { 0.17 };
        let remaining = (1. - (t - start) / 0.30).clamp(0., 1.);
        let travel = remaining * remaining;
        let slot = el()
            .absolute(if right { 138. } else { 82. }, -2.)
            .size(60., 84.)
            .scale_xy(1., 0.62)
            .child(card)
            .offset(
                if right { -44. * travel } else { 36. * travel },
                -86. * travel,
            );
        hand = hand.child(slot);
    }
    // Overlapping round-ended sections give the padded rail two seams.
    let rim = rune::canvas_with(move |[w, h], _| {
        let arc = |left: f32, right: f32, offset: f32| {
            let steps = ((right - left) * 40.).ceil() as usize;
            (0..=steps)
                .map(|i| {
                    let u = left + (right - left) * i as f32 / steps as f32;
                    [u * w, h - 12. + offset - 21. * (2. * u - 1.).powi(2)]
                })
                .collect::<Vec<_>>()
        };
        let mut felt = arc(0., 1., 0.);
        felt.extend([[w, 0.], [0., 0.]]);
        let edge = theme::c("#0C0D0E");
        let gold = theme::c("#E0A637");
        let shade = theme::c("#C18429");
        let shine = theme::c("#F5C766");
        let mut shape = rune::Shape::new().fill(felt, theme::c(FELT));
        for (left, right) in [(-0.04, 1.04), (0.172, 0.828)] {
            shape = shape
                .stroke(arc(left, right, 0.), 22., edge)
                .stroke(arc(left, right, 0.), 18., shade)
                .stroke(arc(left, right, -2.4), 13.2, gold);
        }
        shape
            .stroke(arc(0.169, 0.367, -5.), 1.7, shine)
            .stroke(arc(0.394, 0.437, -5.), 1.4, shine)
            .stroke(arc(0.873, 0.96, -5.), 1.6, shine)
    });
    el().key("pair-felt")
        .w_full()
        .h(101.)
        .clip_rounded(0.)
        .child(rim.absolute(0., 0.).w_full().h_full())
        .child(el().absolute(0., 0.).w_full().center().child(hand))
}

mark!(
    SAFE,
    r#"<rect x="2" y="2.5" width="20" height="18" rx="3"/><path d="M5 22h2m10 0h2M2 8h2m-2 7h2M18.5 10v4M10.5 5.5V8M7 13.5l-2 1.3M14 13.5l2 1.3"/><circle cx="10.5" cy="11.5" r="4"/><circle cx="10.5" cy="11.5" r="1" fill="currentColor"/>"#
);
mark!(
    SAFE_OPEN,
    r#"<path d="M14 20H4Q2 20 2 18V5Q2 3 4 3H16Q18 3 18 5M4 22H6M14 7L22 2V22L14 19ZM19 11V15M3 16H14M4 16L5 13H11L12 16M7 9V5M5 7H9"/><ellipse cx="16.6" cy="13" rx="1" ry="2.3"/>"#
);
mark!(
    RECEIPT,
    r#"<path d="M5 2L8 4L12 2L16 4L19 2V22L16 20L12 22L8 20L5 22ZM8 8H16M8 11H13M9 15L11 17L15 13"/>"#
);
mark!(
    MIXER,
    r#"<path d="M3 6H6M10 6H21M3 12H14M18 12H21M3 18H8M12 18H21"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>"#
);
mark!(
    COMPUTERS,
    r#"<path d="M12 16H4Q2 16 2 14V5Q2 3 4 3H17Q19 3 19 5V7M9 16V20M5 20H12M17 18H19"/><rect x="14" y="9" width="8" height="12" rx="1.8"/>"#
);

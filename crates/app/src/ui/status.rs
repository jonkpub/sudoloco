//! Rune caches each vector mark. Only the packet position and expression change.
use super::*;

static TRUCK: Icon = Icon {
    name: "serving-truck",
    view: 100.,
    body: r#"
<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
<path d="M5 73V36Q5 32 9 32H74Q78 32 79 36L86 56L95 62V73M12 78H17M33 78H70M86 78H90M20 32V27M65 32V27"/>
<rect x="2" y="73" width="10" height="6" rx="1"/><rect x="90" y="73" width="8" height="6" rx="1"/>
<circle cx="25" cy="78" r="8"/><circle cx="78" cy="78" r="8"/><circle cx="25" cy="78" r="3.5"/><circle cx="78" cy="78" r="3.5"/>
<path d="M55 38H72V66L66 74H55ZM76 40H79L83 55H76Z"/>
<rect x="58" y="42" width="10" height="14" rx="1"/>
<path d="M10 45L13 38H46L49 45Z M10 45q3.25 7 6.5 0q3.25 7 6.5 0q3.25 7 6.5 0q3.25 7 6.5 0q3.25 7 6.5 0q3.25 7 6.5 0M16.5 45L19 38M23 45L24 38M29.5 45V38M36 45L35 38M42.5 45L40 38M13 49V61M46 49V61M11 61H48V65H11Z"/>
</g>"#,
};

pub(super) static PAPI: Icon = Icon {
    name: "sombrero",
    view: 100.,
    body: r#"
<g stroke="currentColor" fill="none" stroke-linejoin="round" stroke-width="2.4">
<path d="M4 28H96Q94 38 85 38H15Q6 38 4 28ZM31 28L39 9Q40 5 46 5H54Q60 5 61 9L69 28M34 21H66"/>
<path stroke-width="1.2" d="M33 27L37 22L41 27L45 22L49 27L53 22L57 27L61 22L65 27"/>
<path d="M29 38C25 88 75 88 71 38M28 44C19 44 22 56 30 56M72 44C81 44 78 56 70 56"/>
</g>"#,
};

pub(super) static GOLD: Icon = Icon {
    name: "papi-lock",
    view: 100.,
    body: r#"
<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
<path d="M25 54V59M25 64V70M25 67H23M25 69H23M75 54V59M75 64V70M75 67H77M75 69H77M32 66Q50 104 68 66M45 87V84A5 5 0 0 1 55 84V87"/>
<circle cx="25" cy="61.5" r="2.5"/><circle cx="75" cy="61.5" r="2.5"/>
<ellipse cx="34" cy="70" rx="2" ry="3"/><ellipse cx="66" cy="70" rx="2" ry="3"/>
<path d="M37 76c-5-6 7-1 3 2q-1 1-3-2M63 76c5-6-7-1-3 2q1 1 3-2"/>
</g><path fill="currentColor" fill-rule="evenodd" d="M44 86H56V96H44ZM49 94H51V92A1.7 1.7 0 1 0 49 92Z"/>"#,
};

static PACKET: Icon = Icon {
    name: "hot-packet-flight",
    view: 40.,
    body: r##"
<path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M4 15h6M1 20h7M6 25h3"/>
<g transform="rotate(13 24 20)" stroke="#FF6652" stroke-width="1.6" stroke-linejoin="round">
<path fill="#190F12" d="M15 5h18v30H15z"/><path d="M15 9h18M15 31h18"/>
<path fill="#FF4933" d="M24 27q-8-1-4-10l2 3q4-4 2-8c9 9 5 15 0 15Z"/>
</g>"##,
};

macro_rules! expression {
    ($name:ident,$path:literal) => {
        static $name:Icon=Icon{name:stringify!($name),view:100.,body:concat!(r#"<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d=""#,$path,r#""/>"#)};
    }
}
expression!(READY, "M41 48v3M59 48v3M44 62H56");
expression!(OPEN, "M41 46v3M59 46v3M44 61a6 6 0 1 0 12 0a6 6 0 1 0-12 0");
expression!(
    BITE,
    "M38 49l5-2M62 49l-5-2M42 59H58Q51 73 42 59M13 57l4 2M12 64h4"
);
expression!(
    HAPPY,
    "M38 50q3-5 6 0M56 50q3-5 6 0M42 61q8 6 16 0M42 60l-1 3M58 60l1 3M77 12v6M74 15h6M18 19l2 2"
);

expression!(
    WORRIED,
    "M36 46l7-4M57 42l7 4M41 50v2M59 50v2M43 65q7-9 14 0"
);

pub(super) fn scene(s: &App, node: &str, link: Link, k: &rune_kit::Kit) -> El {
    let offline = matches!(link, Link::Offline { .. });
    let age = if offline { None } else { s.packet_age(node) };
    let face = match age {
        Some(t) if t < 1. => &OPEN,
        Some(t) if t < 1.25 => &BITE,
        Some(_) => &HAPPY,
        None if offline => &WORRIED,
        None => &READY,
    };
    let ink = theme::c("#F5EDDA");
    let neon = if offline { "#FF7474" } else { "#79FFB2" };
    let sign = el()
        .absolute(0., 1.)
        .w(96.)
        .h(18.)
        .center()
        .radius(5.)
        .fill(theme::tint(neon, 0.10))
        .border(1., theme::c(neon))
        .box_shadow(rune::Shadow {
            x: 0.,
            y: 0.,
            blur: 9.,
            spread: 0.,
            inset: false,
            color: theme::tint(neon, 0.30),
        })
        .child(
            text(if offline { "NO LINK" } else { "NOW SERVING" })
                .font(k.ty.small_medium)
                .color(theme::c(neon)),
        );
    let truck = el()
        .size(96., 68.)
        .child(icon(&TRUCK, 68.).absolute(16., 0.).color(if offline {
            theme::c("#777779")
        } else {
            ink
        }))
        .child(sign);
    let papi = el()
        .size(68., 68.)
        .child(icon(&PAPI, 68.).color(ink))
        .child(icon(&GOLD, 68.).absolute(0., 0.).color(theme::c("#E8B649")))
        .child(icon(face, 68.).absolute(0., 0.).color(ink));
    let mut lane = row().w(0.).grow(1.).center_y();
    if let Some(t) = age.filter(|t| *t < 1.25) {
        let p = t.min(1.) as f32;
        lane = lane
            .child(el().w(0.).grow(p))
            .child(
                el().size(0., 0.).child(
                    icon(&PACKET, 30.)
                        .color(ink)
                        .absolute(-25. + 43. * p, -10. - 6. * (4. * p * (1. - p))),
                ),
            )
            .child(el().w(0.).grow(1. - p));
    }
    row()
        .w_full()
        .h(72.)
        .px(12.)
        .center_y()
        .radius(10.)
        .clip_rounded(10.)
        .fill(theme::c("#101113"))
        .border(1., theme::c("#34363A"))
        .child(truck)
        .child(lane)
        .child(papi)
}

static BOTTLE: Icon = Icon {
    name: "auth-bottle",
    view: 128.,
    body: r#"
<g fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
<rect x="49" y="15" width="30" height="7" rx="3"/>
<path d="M53 22V39Q53 45 42 49Q31 54 31 66V114Q31 122 39 122H89Q97 122 97 114V66Q97 54 86 49Q75 45 75 39V22M38 63Q39 57 49 53M39 114Q49 116 64 113T89 114"/>
</g>"#,
};
static SEAL: Icon = Icon {
    name: "auth-seal",
    view: 128.,
    body: r#"
<g stroke="currentColor" fill="none" stroke-width="2.2" stroke-linejoin="round">
<path d="M55 14L53 5H75L73 14M54 29H74M54 36H74M38 70H49Q64 46 79 70H90V107H38Z"/>
<path d="M61 69V66a3 3 0 0 1 6 0V69"/></g><rect x="59" y="68" width="10" height="7" rx="1" fill="currentColor"/>"#,
};

pub(super) fn sealed(k: &rune_kit::Kit, safe: El) -> El {
    let cream = theme::c("#F5EDDA");
    let gold = theme::c("#E8B649");
    let bottle = el()
        .size(128., 128.)
        .child(icon(&BOTTLE, 128.).color(cream))
        .child(icon(&SEAL, 128.).absolute(0., 0.).color(gold))
        .child(
            col()
                .absolute(38., 76.)
                .size(52., 30.)
                .center()
                .child(text("100").font(k.ty.ui_medium).color(cream))
                .child(text("PROOF").font(k.ty.small_medium).color(gold)),
        );
    row()
        .w_full()
        .center_y()
        .radius(18.)
        .fill(theme::c("#101113"))
        .border(1., theme::c("#34363A"))
        .py(10.)
        .pr(16.)
        .pl(16.).gap(10.).child(safe)
        .child(
            col()
                .w(1.)
                .grow(1.)
                .shrink()
                .gap(6.)
                .child(text("SUDOLOCO AUTH").font(k.ty.small_medium).color(gold))
                .child(text("Vault sealed").font(k.ty.ui_medium).color(cream))
                .child(
                    text("Direct P2P")
                        .font(k.ty.ui)
                        .color(theme::c("#BDB9B2")),
                ),
        )
    .child(el().size(63.,72.).child(bottle.absolute(-32.,-28.).scale_xy(0.59,0.59)))
}

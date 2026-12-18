use super::*;

// The canvas fallback ignores element rotation. Bake angles into reusable
// vector icons so both renderers draw the same spout position.
macro_rules! bottle {
    ($angle:literal) => {
        Icon {
            name: concat!("pour-bottle-",stringify!($angle)),
            view: 52.,
            body: concat!(r#"<g transform="translate(2 2) rotate("#,stringify!($angle),r#" 24 24)">"#,
r##"<g stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="#16151a">
    <path d="M20 6H28V15C28 19 36 17 36 25V41Q36 45 32 45H16Q12 45 12 41V25C12 17 20 19 20 15Z"/>
    <rect x="18.5" y="2" width="11" height="4" rx="1.5"/>
    <path stroke="#efb94d" d="M20 11H28M15.5 27H19Q24 20 29 27H32.5V39H15.5Z"/>
    <path stroke="#efb94d" d="M22 32V30a2 2 0 0 1 4 0v2"/>
    <rect x="21" y="32" width="6" height="4" rx="1" fill="#efb94d" stroke="none"/>
    </g>"##,"</g>"),
        }
    }
}
static TILTED: Icon = bottle!(116);
static SPIN: [Icon; 24] = [
    bottle!(0),
    bottle!(15),
    bottle!(30),
    bottle!(45),
    bottle!(60),
    bottle!(75),
    bottle!(90),
    bottle!(105),
    bottle!(120),
    bottle!(135),
    bottle!(150),
    bottle!(165),
    bottle!(180),
    bottle!(195),
    bottle!(210),
    bottle!(225),
    bottle!(240),
    bottle!(255),
    bottle!(270),
    bottle!(285),
    bottle!(300),
    bottle!(315),
    bottle!(330),
    bottle!(345),
];
static GLASS: Icon = Icon {
    name: "pour-shot",
    view: 24.,
    body: r##"<g stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round">
    <path d="M3 4L5 20Q12 23 19 20L21 4M5 17Q12 20 19 17"/>
    <ellipse cx="12" cy="4" rx="9" ry="2"/>
    <path d="M15 4A5 5 0 0 1 24 5Z" stroke="#bfdb73" fill="#526939"/>
    </g>"##,
};

// Compact pairing indicator. Both variants share the same bottle and shot-glass
// geometry from the artwork above, while the animated variant relies on Rune's
// monochrome SVG tracks (which also hold at t=0 for reduced motion).
macro_rules! connecting_art {
    ($name:literal, $water:literal) => {
        Icon {
            name: $name,
            view: 64.,
            body: concat!(
                r##"<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">"##,
                r##"<g transform="translate(4 8) scale(0.62) rotate(102 24 24)" stroke-width="2.6">"##,
                r##"<path d="M20 6H28V15C28 19 36 17 36 25V41Q36 45 32 45H16Q12 45 12 41V25C12 17 20 19 20 15Z" fill="currentColor" fill-opacity="0.08"/>"##,
                r##"<rect x="18.5" y="2" width="11" height="4" rx="1.5"/>"##,
                r##"<path d="M15.5 27H19Q24 20 29 27H32.5V39H15.5Z"/>"##,
                r##"<path d="M22 32V30a2 2 0 0 1 4 0v2"/>"##,
                r##"<rect x="21" y="32" width="6" height="4" rx="1" fill="currentColor" stroke="none"/>"##,
                r##"</g>"##,
                r##"<g transform="translate(40 26) scale(1.05)">"##,
                r##"<path d="M3 4L5 20Q12 23 19 20L21 4M5 17Q12 20 19 17"/>"##,
                r##"<ellipse cx="12" cy="4" rx="9" ry="2"/>"##,
                r##"<path d="M6 18.2Q12 21 18 18.2" stroke-opacity="0.55"/>"##,
                r##"</g>"##,
                $water,
                r##"</g>"##,
            ),
        }
    };
}

static CONNECTING_ANIMATED: Icon = connecting_art!(
    "pair-connecting-pour",
    r##"<path d="M32.5 25.8Q43 23.8 52.4 30.2" stroke-width="2.1" pathLength="1" stroke-dasharray="0.10 0.14">
        <animate attributeName="stroke-dashoffset" values="0;-0.24" dur="0.6s" repeatCount="indefinite"/>
    </path>
    <ellipse cx="52.6" cy="30.2" rx="7.2" ry="1.5">
        <animate attributeName="rx" values="6.6;7.8;6.6" dur="1.4s" repeatCount="indefinite"/>
        <animate attributeName="ry" values="1.2;1.8;1.2" dur="1.4s" repeatCount="indefinite"/>
    </ellipse>
    <circle cx="46.4" cy="29.8" r="1.05" fill="currentColor" stroke="none">
        <animateTransform attributeName="transform" type="translate" values="0 0;0.8 8;1.4 12" dur="1.2s" repeatCount="indefinite"/>
        <animate attributeName="opacity" values="0;1;1;0" dur="1.2s" repeatCount="indefinite"/>
    </circle>
    <circle cx="49.2" cy="30" r="0.9" fill="currentColor" stroke="none">
        <animateTransform attributeName="transform" type="translate" values="0 0;-0.4 7;-0.8 11" begin="0.55s" dur="1.2s" repeatCount="indefinite"/>
        <animate attributeName="opacity" values="0;1;1;0" begin="0.55s" dur="1.2s" repeatCount="indefinite"/>
    </circle>"##
);
static CONNECTING_STILL: Icon = connecting_art!(
    "pair-connecting-pour-still",
    r##"<path d="M32.5 25.8Q43 23.8 52.4 30.2" stroke-width="2.1" stroke-dasharray="0.10 0.14"/>
    <ellipse cx="52.6" cy="30.2" rx="7.2" ry="1.5" stroke-opacity="0.55"/>
    <circle cx="47" cy="36" r="1.05" fill="currentColor" stroke="none"/>
    <circle cx="49.4" cy="34.2" r="0.9" fill="currentColor" stroke="none"/>"##
);

/// Compact tequila pour used while the pairing sheet waits on the handshake.
/// The still variant is an explicit reduced-motion fallback with no animation
/// tags, so no frames are scheduled when motion is reduced.
pub(super) fn connecting(
    k: &rune_kit::Kit,
    reduced: bool,
    label: &str,
    detail: &str,
) -> El {
    let gold_hex = if theme::dark() { "#ffc354" } else { "#ad5700" };
    let gold = theme::c(gold_hex);
    let art = if reduced {
        icon(&CONNECTING_STILL, 52.)
    } else {
        icon(&CONNECTING_ANIMATED, 52.)
    }
    .color(gold)
    .inert()
    .a11y_hidden();
    row()
        .key("pair-pour")
        .role("status")
        .label(format!("{label}. {detail}"))
        .w_full()
        .max_w(294.)
        .center_y()
        .gap(10.)
        .px(12.)
        .py(9.)
        .radius(16.)
        .fill(theme::tint(theme::palette().card, 0.62))
        .border(1., theme::tint(gold_hex, 0.24))
        .child(art)
        .child(
            col()
                .grow(1.)
                .shrink()
                .gap(2.)
                .child(text(label).key("pair-pour-label").font(k.ty.small_medium).color(k.c.text_base))
                .child(text(detail).key("pair-pour-detail").font(k.ty.small).color(k.c.text_muted)),
        )
}

pub(super) fn indicator(loading: bool, elapsed: f32, reduced: bool, gap: f32) -> El {
    let cream = theme::c(if theme::dark() { "#fff0d5" } else { "#64421d" });
    let gold = theme::c(if theme::dark() { "#ffc354" } else { "#ad5700" });
    let t = if reduced { 0.7 } else { elapsed };

    let slot = row()
        .key("activity-refresh")
        .w_full()
        .h(gap)
        .center()
        .inert()
        .role("status")
        .label(if loading {
            "Refreshing activity"
        } else {
            "Release to refresh"
        });
    if loading {
        let frame = if reduced {
            0
        } else {
            (8 + (t * 30.) as usize) % SPIN.len()
        };
        return slot.child(icon(&SPIN[frame], 48.).color(cream));
    }
    // The bottle's mouth is 22 points from its pivot, tilted 116 degrees.
    // The rim travels with the first row while the spout stays below the filters.
    let spout = [53.8, 33.65];
    let rim = gap - 20.;
    let impact = 66.;
    let flight = ((rim + 16. - spout[1]) / 1100.).sqrt();
    let wet = (t - flight).max(0.);
    let fill = (wet / 1.05).min(1.);
    let surface = rim + 16. * (1. - fill);
    let flow = rune::canvas_with(move |_, _| {
        let mut shape = rune::Shape::new();
        let point = |u: f32| {
            [
                spout[0] + (impact - spout[0]) * u,
                spout[1] + (surface - spout[1]) * (0.16 * u + 0.84 * u * u),
            ]
        };
        let head = (t / flight).min(1.);
        let path = |a: f32, b: f32| {
            (0..=12)
                .map(|i| point(a + (b - a) * i as f32 / 12.))
                .collect::<Vec<_>>()
        };
        if head > 0. {
            shape = shape.stroke(path(0., head), 2.7, gold);
            let light = (t * 3.2).fract();
            if light < head {
                shape = shape.stroke(path(light, (light + 0.13).min(head)), 1.2, cream);
            }
        }
        if wet <= 0. {
            return shape;
        }
        let half = 7. + 3. * fill;
        shape = shape
            .fill(
                vec![
                    [impact - half, surface],
                    [impact + half, surface],
                    [impact + 7., rim + 16.],
                    [impact - 7., rim + 16.],
                ],
                gold,
            )
            .stroke(
                vec![
                    [impact - half, surface],
                    [impact, surface + 1.],
                    [impact + half, surface],
                ],
                1.3,
                cream,
            );
        if reduced {
            return shape;
        }
        for side in [-1., 1.] {
            let phase = if side < 0. { 0. } else { 0.46 };
            let splash = (wet * 3.3 + phase).fract();
            let x = impact + side * (2. + splash * (half - 1.));
            let y = surface - 22. * splash * (1. - splash);
            shape = shape.stroke(vec![[x, y], [x + side * 0.8, y + 0.9]], 1.9, gold);
            if wet <= 1.05 {
                continue;
            }
            let spill = wet - 1.05;
            let wave = (spill * 9. + phase * 6.).sin();
            let edge = impact + side * 11.;
            let length = 8. + 3. * wave;
            let bend = |u: f32| {
                [
                    edge + side * (5. * u - 2. * u * u),
                    rim - 6. * u + (length + 6.) * u * u,
                ]
            };
            let end = (spill * 7.).min(1.);
            let mut lip = vec![[impact + side * 7., rim + 0.5]];
            lip.extend((0..=7).map(|i| bend(end * i as f32 / 7.)));
            shape = shape.stroke(lip, 2.5, gold);
            if spill < 0.14 {
                continue;
            }
            let u = ((spill - 0.14) * 2.6 + phase).fract();
            let dx = edge + side * (3. + u * 4.);
            let dy = rim + length + u * u * (25. - length);
            shape = shape.stroke(vec![[dx, dy], [dx, dy + 2. + u * 2.]], 2.3, gold);
            // Drops break into smaller arcs where the glass meets the feed.
            let v = (u + 0.1).fract();
            for speed in [9., 17.] {
                let x = edge + side * (7. + speed * v);
                let y = rim + 25. - speed * 1.7 * v * (1. - v);
                shape = shape.stroke(vec![[x, y], [x + side, y + 0.6]], 1.7, gold);
            }
        }
        shape
    });
    let art = el()
        .size(132., gap)
        .child(icon(&TILTED, 52.).absolute(8., -2.).color(cream))
        .child(icon(&GLASS, 30.).absolute(51., rim - 5.).color(cream))
        .child(flow.absolute(0., 0.).size(132., gap + 12.));
    slot.child(art)
}


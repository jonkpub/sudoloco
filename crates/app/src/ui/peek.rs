//! Cached line art for the lobby. The camera surface never contains the set.
use super::*;

static STREET: Icon = Icon {
    name: "peek-street",
    view: 360.,
    body: r##"<g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
    <g stroke="#89857e" stroke-width="1.4">
      <path d="M33 61h17m-17 7h25m-25 7h21m-21 7h10v-7m-1-14v7m9 0v7M112 51h25m-25 7h35m-26 7h27m-31-14v7m18-7v7m-9 0v7m15-7v7m-8 0v6M327 65h-14m14 7h-20m10-7v7M327 154h-29m29 7h-34m34 7h-24m15-14v7m-16-7v7m8 0v7m7 0v6M327 212h-10v7m10 0h-23m23 7h-24m23 7h-16m0-14v7m8 0v7M222 231h16m-16 7h20m-20 7h14m-7-14v7m6 0v7M196 274h25m-32 7h32m-16 7h16m-8-14v7m-12 0v7M33 245h12m-12 7h14m-8-7v7M49 271h11m-11 7h23m-23 7h18v6m-8-13v7m6-7v-6"/>
      <path d="M328 143q5 0 5 6v48m-5 0h9v29h-9m9-23h6v12h-6"/>
    </g>
    <path d="M33 31V291M327 31V291M32 272h17m172 0h26m50 0h21M5 291H355M5 311H355M5 319H355M52 291L22 311v8M117 291l-18 20v8M180 291v20M235 291l17 20v8M297 291l34 20v8"/>
    <g stroke="#b9b3a7">
      <path d="M68 31V77H110V31M73 31V72H105V31M73 43H105M73 48H105M160 31V77H202V31M165 31V72H197V31M165 43H197M165 48H197M248 31V77H290V31M253 31V72H285V31M253 43H285M253 48H285M205 76L236 31M214 76l31-45M219 56l6 4M226 46l6 4M232 37l7 5"/>
      <rect x="64" y="77" width="50" height="6" rx="1"/>
    </g>
    <path d="M152 48H270m26 0h10M154 48v28m8-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m9-28v28m8-28v28m28-28v28m7-28v28M157 83l4 12m-9-12h154v-7H152ZM269 48q0-9 5-3v49m18 0V45q5-6 5 3m-23 4h18m-18 12h18m-18 23h18M301 83l-5 12"/>
    <path d="M49 109H29v6h20m0 7H29v6h20m262-19h20v6h-20m0 7h20v6h-20"/>
    <path d="M49 190V291M54 190V259H83M49 264H83M83 192V291M88 192V291M154 192V291M159 192V291M221 190V291M216 190V259H159M159 264H221"/>
    <path stroke="#85827a" d="M92 283L117 272V207H149M117 272H152M172 193v17m32-17v17M165 279h7m0 4h-7m10 0h7v-5m-7 0h3"/>
    <path d="M246 291V197H298V291M251 291V202H293V291M256 244h5v14h-5zM258 250h9q2 0 0 2h-9Z"/>
    <path stroke="#aea99e" d="M222 159H261Q266 159 268 154Q273 145 273 161M269 165q4-10 8 0M261 174Q273 156 285 174Q274 170 261 174Z"/>
    <circle cx="261" cy="159" r="3" stroke="#aea99e"/>
    <g fill="#080808">
      <path d="M318 260L321 292Q334 298 345 292L348 260Z"/>
      <ellipse cx="333" cy="259" rx="16" ry="3.6"/>
      <path d="M317 259v5q16 6 32 0v-5M328 257q0-6 5-4q5-2 5 4M323 269l2 20m3-20 1 21m4-21v21m5-21-1 21m6-21-2 20"/>
    </g>
    <g fill="#080808">
      <rect x="32" y="149" width="192" height="7" rx="1"/>
      <path d="M35 156L21 183V188q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0q8 12 16 0V183L221 156Z"/>
      <path d="M21 183H229M37 188v-5l13-27M53 188v-5l11-27M69 188v-5l10-27M85 188v-5l8-27M101 188v-5l6-27M117 188v-5l5-27M133 188v-5l1-27M149 188v-5l-3-27M165 188v-5l-6-27M181 188v-5l-7-27M197 188v-5l-8-27M213 188v-5l-10-27"/>
    </g>
    </g>"##,
};

// Bend each letter once and reuse the same path for the glow and the tube.
macro_rules! neon {
    ($d:literal) => {
        concat!(r##"<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path stroke="#fc184f" opacity=".16" stroke-width="6.8" d=""##,$d,
            r##""/><path stroke="#ff425e" stroke-width="3.4" d=""##,$d,
            r##""/><path stroke="#ffda9c" stroke-width="1.4" d=""##,$d,r#""/></g>"#)
    }
}
static SIGN: Icon = Icon {
    name: "peek-shows",
    view: 280.,
    body: concat!(
        r##"
<g transform="translate(0 140)">
<rect fill="#300d19" stroke="#fc3293" stroke-width="4" x="8" y="-24" width="264" height="48" rx="10"/>
<rect fill="none" stroke="#ffbdeb" stroke-width="1.6" x="8" y="-24" width="264" height="48" rx="10"/>
<rect fill="none" stroke="#ff665b" stroke-width="3" x="14" y="-18" width="252" height="36" rx="6"/>
<rect fill="none" stroke="#ffd49c" stroke-width="1.2" x="14" y="-18" width="252" height="36" rx="6"/>
"##,
        neon!(
            "M24-9V9H34 M40-9V9 M47-9L53 9L59-9 M76-9H66V9H76M66 0H75 M89 9V-9H95A5 5 0 0 1 95 1H89 M133-9H123V9H133M123 0H132 M140-9V9 M151-9L140 2M145-3L152 9 M176-6C174-12 164-10 165-4C166 1 177-1 176 5C175 11 165 10 164 5 M183-9V9M183 0H195M195-9V9 M202 0C202-13 216-13 216 0S202 13 202 0 M222-9L226 9L232-8L237 9L241-9 M258-6C256-12 246-10 247-4C248 1 259-1 258 5C257 11 247 10 246 5"
        ),
        "</g>"
    ),
};

static OPEN: Icon = Icon {
    name: "peek-open",
    view: 48.,
    body: r##"
<rect x="4" y="15" width="40" height="18" rx="3" stroke="#ff43a3" stroke-width="2.8" fill="#46122f"/>
<rect x="4" y="15" width="40" height="18" rx="3" stroke="#ffb3d6" fill="none"/>
<path stroke="#ffbd80" stroke-width="1.3" stroke-linecap="round" fill="none" d="M8 24C8 18 14 18 14 24S8 30 8 24M17 28V20H20A2 2 0 0 1 20 24H17M30 20H25V28H30M25 24H29M33 28V20L39 28V20"/>
"##,
};
static LOUNGE: Icon = Icon {
    name: "peek-cocktail",
    view: 48.,
    body: r##"
<g stroke-linecap="round" stroke-linejoin="round" fill="none">
<path stroke="#ffcf75" stroke-width="1.3" d="M14 27H30L22 36ZM22 36V43L17 44H27L22 43M26 27L32 17"/>
<path stroke="#ff6056" stroke-width="2.7" d="M12 19Q15 17 14 13Q12 7 17 5Q24 3 21 10Q21 12 25 10L33 4L35 4L26 14L23 15Q22 19 20 22Q23 24 28 22Q34 21 32 25L25 34L24 37M20 22Q15 24 17 18L18 14Q15 20 12 19"/>
<path stroke="#ffd597" stroke-width="1.1" d="M12 19Q15 17 14 13Q12 7 17 5Q24 3 21 10Q21 12 25 10L33 4L35 4L26 14L23 15Q22 19 20 22Q23 24 28 22Q34 21 32 25L25 34L24 37M20 22Q15 24 17 18L18 14Q15 20 12 19"/>
</g>"##,
};
static DRAPE: Icon = Icon {
    name: "peek-door-curtain",
    view: 100.,
    body: r##"
<g fill="#160d14" stroke="#e9dfca" stroke-linejoin="round" stroke-width="2">
<path d="M1 1H33Q30 31 13 50Q19 78 19 95Q11 93 8 99H1Z"/>
<path stroke="#9b8a86" stroke-width="1.4" fill="none" d="M22 4Q18 33 9 48M11 9Q9 33 5 48M9 54Q14 74 13 87M5 55Q8 69 7 82"/>
<path fill="#47102a" d="M1 47Q6 51 14 50L15 55Q8 56 1 52Z"/>
</g>"##,
};

static TUBE: Icon = Icon {
    name: "peek-first-e",
    view: 280.,
    body: concat!(
        r#"<g transform="translate(0 140)">"#,
        neon!(" M116-9H106V9H116M106 0H115"),
        "</g>"
    ),
};

static EYES: Icon = Icon {
    name: "peek-outline-eyes",
    view: 28.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round">
    <path d="M2 8Q5 5 9 5M18 5Q22 5 25 8"/>
    <ellipse cx="8" cy="15" rx="5" ry="7"/><ellipse cx="20" cy="15" rx="5" ry="7"/>
    </g>"#,
};
static PUPILS: Icon = Icon {
    name: "peek-pupils",
    view: 28.,
    body: r#"<path stroke="currentColor" stroke-width="2.3" stroke-linecap="round" d="M8 14v3M20 14v3"/>"#,
};

static LIGHT: Icon = Icon {
    name: "peek-porch",
    view: 360.,
    body: r##"
    <defs>
      <linearGradient id="cone" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop stop-color="#ffdb86" stop-opacity=".48"/><stop offset="1" stop-color="#ffb43c" stop-opacity=".06"/>
      </linearGradient>
      <radialGradient id="pool"><stop stop-color="#ffcf72" stop-opacity=".55"/><stop offset="1" stop-color="#ffaf36" stop-opacity="0"/></radialGradient>
    </defs>
    <path fill="url(#cone)" d="M263 174Q273 171 283 174L347 296Q273 310 208 296Z"/>
    <ellipse cx="276" cy="298" rx="83" ry="17" fill="url(#pool)"/>
    <ellipse cx="273" cy="175" rx="26" ry="21" fill="url(#pool)"/>
    <g fill="none" stroke-linecap="round">
    <path stroke="#f6d689" stroke-width="1.6" d="M269 174q4 7 8 0"/>

    <path stroke="#ffda8d" stroke-width="2" d="M317 259Q318 255 349 259M318 260V264L321 292M323 269l2 20M328 257q0-6 5-4q5-2 5 4M246 240V197H298V240M235 291H318M235 291L252 311M297 291L331 311"/>
    </g><ellipse cx="273" cy="175" rx="4" ry="2.5" fill="#fff4c1"/>"##,
};

static FLOOR: Icon = Icon {
    name: "peek-tenement",
    view: 360.,
    body: r##"<g stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round">
    <path d="M33 0V110M327 0V110M33 83H327V88H33ZM68 0V54H110V0M73 0V49H105V0M73 20H105M73 25H105M64 54H114V60H64Z
    M160 0V54H202V0M165 0V49H197V0M165 20H197M165 25H197M248 0V54H290V0M253 0V49H285V0M253 20H285M253 25H285
    M152 25H306V54H152ZM152 54V60H306V54M161 25V54M171 25V54M181 25V54M191 25V54M201 25V54M211 25V54M221 25V54M231 25V54M241 25V54M251 25V54M261 25V54M271 25V54M281 25V54M291 25V54M301 25V54
    M205 54L236 0M214 54L245 0M236 110L271 60M245 110L280 60M245 97L251 101M251 88L257 92M266 67L272 71M274 60V110M292 60V110M274 72H292M274 97H292
    M68 110V96H110V110M73 110V101H105V110M160 110V96H202V110M165 110V101H197V110M248 110V96H290V110M253 110V101H285V110"/>
    <path stroke-width="1.3" d="M33 32H56M33 39H60M33 46H50M42 32V39M51 39V46M111 12H138M111 19H150M122 26H148M128 12V19M140 19V26M327 65H302M327 72H311M317 65V72M83 68H119M94 75H132M104 68V75"/>
    </g>"##,
};

fn glow(w: f32, h: f32, x: f32, y: f32, blur: f32) -> El {
    el().size(w, h)
        .absolute(x, y)
        .radius(h / 3.)
        .fill(theme::c("#400f26"))
        .box_shadow(rune::Shadow {
            x: 0.,
            y: 0.,
            blur,
            spread: 2.,
            inset: false,
            color: theme::tint("#ff2168", 0.65),
        })
}

pub(super) fn stage(frame: El, s: &App, k: &rune_kit::Kit, reduced: bool, space: [f32; 2]) -> El {
    let closing = s.peek_close > 0.;
    let waiting = s.stream.active;
    let blocked = s.stream.blocked_reason.is_some();
    let t = if reduced { 1. } else { s.peek_time };
    let [lamp, tube, window, cocktail] = if reduced || closing {
        [true; 4]
    } else {
        state::peek_lights(t)
    };
    let progress = if closing {
        s.peek_close / 0.42
    } else if waiting {
        ((t - 0.28) / 0.55).clamp(0., 1.)
    } else {
        0.
    };
    let open = progress * progress * (3. - 2. * progress);
    let gaze = if reduced {
        0.
    } else {
        state::window_gaze(t)
    };
    let ink = theme::c("#e7e1d3");
    let mut art = el().size(360., 360.).a11y_hidden();
    for n in 1..=4 {
        art = art.child(
            icon(&FLOOR, 360.)
                .absolute(0., 31. - 110. * n as f32)
                .color(ink)
                .opacity(if n == 1 { 0.48 } else { 0.10 }),
        );
    }
    art = art.child(icon(&STREET, 360.).absolute(0., 0.).color(ink));
    if lamp {
        art = art.child(icon(&LIGHT, 360.).absolute(0., 0.).color(ink));
    }
    // The connection state belongs to the status and Retry button, not the neon.
    let brightness = if closing { 0.55 } else { 1. };
    let marquee = el()
        .absolute(40., 89.)
        .size(280., 56.)
        .child(glow(256., 43., 12., 6., 18.))
        .child(icon(&SIGN, 280.).absolute(0., -112.).color(ink))
        .child(
            icon(&TUBE, 280.)
                .absolute(0., -112.)
                .color(ink)
                .opacity(if tube { 1. } else { 0.12 }),
        )
        .opacity(brightness);
    let brightness = if cocktail { brightness } else { 0.12 };
    art = art
        .child(marquee)
        .child(glow(13., 29., 62., 211., 10.).opacity(brightness))
        .child(
            icon(&LOUNGE, 48.)
                .absolute(45., 205.)
                .color(ink)
                .opacity(brightness),
        );
    if !closing && !matches!(s.link, Link::Offline { .. }) {
        let lit = if window { 1. } else { 0.10 };
        art = art
            .child(glow(36., 15., 170., 212., 9.).opacity(lit))
            .child(icon(&OPEN, 48.).absolute(164., 195.).color(ink).opacity(lit));
    }
    // The entrance lids already blink. Keep the window gaze uninterrupted.
    let eyes = el()
        .absolute(75., 46.)
        .size(28., 28.)
        .child(icon(&EYES, 28.).absolute(0., 0.).color(ink))
        .child(icon(&PUPILS, 28.).absolute(gaze, 0.).color(ink));
    art = art.child(eyes);
    let mut door = el()
        .absolute(89., 195.)
        .size(64., 95.)
        .clip_rounded(0.)
        .fill(theme::c("#090709"));
    for right in [false, true] {
        let shift = if right { open * 25. } else { -open * 25. };
        door = door.child(
            icon(&DRAPE, 100.)
                .color(ink)
                .scale_xy(if right { -1. } else { 1. }, 0.95)
                .absolute(if right { -36. } else { 0. }, -2.)
                .offset(shift, 0.),
        );
    }
    art = art.child(door);
    let lobby = !waiting && !closing;
    let time = if reduced || !lobby {state::PEEK_ARRIVAL} else {t};
    let (dx,dy) = arrival::drift(time);
    if time < 1.55 {
        let haze = 1. - time / 1.55;
        art = art.child(icon(&STREET,360.).absolute(8.*haze,3.*haze).color(ink).opacity(0.32*haze));
    }
    let compact = space[1] < 460.;
    let height = if lobby {416.} else {310.};
    let scale = ((space[0] - 24.) / 360.)
        .min((space[1] - if compact { 240. } else { 315. }) / height)
        .clamp(0.18, 1.18);
    let mut holder = el()
        .key("peek-storefront")
        .size(360. * scale, height * scale)
        .child(
            art.absolute(180. * scale - 180. + dx, 160. * scale - 180. + dy)
                .scale_xy(scale, scale),
        );
    if lobby {
        holder = holder.child(el().absolute(0.,0.).size(360.*scale,height*scale)
            .clip_rounded(0.).child(arrival::grip(time,scale, if reduced {0.} else {s.sip_age().unwrap_or(0.)})).inert().a11y_hidden());
        if !reduced {
            let width = (84. * scale).max(44.);
            let height = (132. * scale).max(44.);
            holder = holder.child(el().key("peek-bottle").role("button").label("Take a sip")
                .absolute(198. * scale - width / 2., 330. * scale - height / 2.)
                .size(width, height)
                .on_press(|s: &mut App, tx: &mut Tx| {
                    s.tap_bottle();
                    tx.instant();
                }));
        }
    }
    let title = if closing {
        "Live Peek stopped"
    } else if waiting {
        "Waiting for a picture…"
    } else if blocked {
        "View unavailable"
    } else {
        "View the active window"
    };
    frame
        .fill(theme::c("#060607"))
        .child(holder)
        .child(text(title).font(k.ty.ui_medium).color(theme::c("#e9dfca")))
}

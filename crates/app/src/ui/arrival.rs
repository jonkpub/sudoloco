use super::*;
pub(super) static BACK: Icon = Icon {
    name: "papi-back",
    view: 40.,
    body: r##"<g fill="none" stroke="#fff2db" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
<path d="M6 12H38Q37 16 34 16H10Q7 16 6 12ZM15 12L18 5Q19 4 20 4H24Q26 4 27 6L29 12M17 9H27M15 16Q15 28 22 28Q29 28 29 16M29 18Q33 18 29 22M19 20v.7M24 20v.7M20 24h3M28 27Q36 29 37 36M16 28l-2 1"/>
<path stroke="#ffc750" d="M16 26Q21 36 28 26M21 33v-1a1 1 0 0 1 2 0v1M30 22v3m0-1h1"/>
<rect x="20" y="33" width="4" height="4" rx="1" stroke="none" fill="#ffc750"/>
<path d="M18 37L15 31Q14 28 12 28L8 26Q6 26 7 28L11 30Q9 30 10 32Q8 34 12 35L14 37"/>
<path stroke="#ff5189" stroke-width="2" d="M5 22L1 27L5 32M9 22L6 25M6 29L9 32"/>
</g>"##,
};

fn ease(t: f32, a: f32, b: f32) -> f32 {
    let u = ((t - a) / (b - a)).clamp(0., 1.);
    u * u * (3. - 2. * u)
}
// Opposing motion in the foreground and street suggests a gentle weight shift.
fn sway(t: f32) -> f32 {
    let u = (t - state::PEEK_ARRIVAL).max(0.);
    ease(u, 0., 1.2) * ((1.42 * u).sin() + 0.23 * (2.3 * u).sin())
}

pub(super) fn drift(t: f32) -> (f32, f32) {
    let decay = 1. - ease(t, 0., 2.2);
    let lean = sway(t);
    (
        (t * 7.).sin() * 7. * decay - 2.4 * lean,
        (t * 5.).cos() * 10. * decay + lean * lean,
    )
}
fn sip_atlas() -> &'static rune::Image {
    static ATLAS: std::sync::OnceLock<(rune::ImageCache, rune::Image)> = std::sync::OnceLock::new();
    &ATLAS
        .get_or_init(|| {
            let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
            let image = cache.load(include_bytes!(concat!(env!("OUT_DIR"), "/sip-atlas.png")).as_slice());
            #[cfg(not(target_arch = "wasm32"))]
            let _ = image.wait();
            (cache, image)
        })
        .1
}

// The strip is ordered from arm extended to mouth. Move the complete
// illustration continuously while changing to the next drawn grip.
fn pose_at(t: f32, age: f32) -> (usize, f32) {
    let approach =
        1. - ease(t, 0.62, state::PEEK_ARRIVAL) + ease(age, 0., 1.14) - ease(age, 1.5, 2.8);
    let turn = 1. - ((t - 0.90) / 1.02).clamp(0., 1.) + ((age - 0.19) / 0.88).clamp(0., 1.)
        - ((age - 1.55) / 1.02).clamp(0., 1.);
    (
        (turn.clamp(0., 1.) * 7.).round() as usize,
        approach.clamp(0., 1.),
    )
}

pub(super) fn grip(t: f32, scale: f32, age: f32) -> El {
    let (frame, near) = pose_at(t, age);
    let lean = sway(t);
    let unit = (0.68 + 0.35 * near) * scale;
    let (w, h) = (196. * unit, 277. * unit);
    let x = (198. + 5. * lean) * scale - 119. * unit;
    let y = 416. * scale - h + unit * (1. + near * (age * 6.).sin().abs() * 2.);
    el().absolute(x, y)
        .size(w - 5. * unit, h) // Keep filtering clear of the next panel at fractional scales.
        .clip_rounded(0.)
        .child(
            el().absolute(-(frame as f32) * w, 0.)
                .size(w * 8., h)
                .pixels_fit(sip_atlas().pixels(), rune::SurfaceFit::Fill),
        )
        .opacity(ease(t, 0.58, 1.04))
        .a11y_hidden()
        .inert()
}

#[test]
fn sip_uses_all_source_poses_in_both_directions() {
    let mut frames = Vec::new();
    for i in 0..=168 {
        frames.push(pose_at(state::PEEK_ARRIVAL, i as f32 / 60.).0);
    }
    frames.dedup();
    assert_eq!(frames, vec![0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0]);
    assert_eq!(pose_at(0., 0.).0, 7);
    assert_eq!(pose_at(state::PEEK_ARRIVAL, 0.).0, 0);
}
// Feathered lids and a transient haze without a fullscreen blur pass.
pub(super) fn lids(t: f32, w: f32, h: f32) -> El {
    let aperture = ease(t, 0.09, 0.76) - 0.94 * (ease(t, 0.72, 0.86) - ease(t, 0.88, 1.38));
    let black = theme::c("#000000");
    let clear = theme::tint("#000000", 0.);
    let edge = h * 0.52 * (1. - aperture) - 65. * aperture;
    let mut mask = el()
        .absolute(0., 0.)
        .size(w, h)
        .inert()
        .a11y_hidden()
        .fill(theme::tint("#fff2d2", 0.14 * (1. - ease(t, 0.35, 1.78))));
    if edge > -65. {
        mask = mask
            .child(el().absolute(0., edge - h).size(w, h).fill(black))
            .child(el().absolute(0., edge).size(w, 65.).gradient(black, clear))
            .child(
                el().absolute(0., h - edge - 65.)
                    .size(w, 65.)
                    .gradient(clear, black),
            )
            .child(el().absolute(0., h - edge).size(w, h).fill(black));
    }
    mask
}

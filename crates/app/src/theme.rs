//! Shared sudoLoco day, night and terminal themes.
use std::sync::OnceLock;

use rune::Color;
use rune_kit::Kit;

/// A hairline border one step above the white card surface.
pub const HAIRLINE: &str = "#E4E1DA";

/// Native iOS Royal Blue primary action fill (darkened slightly to `#0066CC`
/// so white ink clears WCAG AA/AAA cleanly even under hover overlays).
pub const IOS_BG: &str = "#F7F5EF";
pub const IOS_CARD: &str = "#FFFFFF";
pub const IOS_INK: &str = "#1C1C1E";
pub const IOS_MUTED: &str = "#6E6E73";
pub const IOS_GREEN: &str = "#28A745";
pub const IOS_RED: &str = "#D93025";
pub const IOS_AMBER: &str = "#D97706";

/// Deep obsidian terminal surface tokens (used only in Quick Shell & Live Peek).
pub const TERM_BG: &str = "#0D0F14";

/// The soft diffuse shadow under floating glass (the tab pill, the hero card):
/// a low ink-alpha umbra with a wide blur, never a hard edge.
pub fn float_shadow() -> rune::Shadow {
    rune::Shadow {
        x: 0.0,
        y: 8.0,
        blur: 28.0,
        spread: 0.0,
        color: Color { a: 0.10, ..c(IOS_INK) },
        inset: false,
    }
}
pub const TERM_SURFACE: &str = "#161922";
pub const TERM_BORDER: &str = "#262B36";
pub const TERM_INK: &str = "#E6EDF3";
pub const TERM_MUTED: &str = "#8B949E";

/// Parses a constant hex colour (see `rune::theme::hex`).
pub fn c(s: &str) -> Color {
    rune::theme::hex(s).unwrap_or_else(|| panic!("invalid hex colour: {s:?}"))
}

/// Shared appearance tokens for the page, glass, grouped cards and controls.
pub struct Palette {
    pub sky: [&'static str; 5],
    pub glass: [&'static str; 2],
    pub rim: &'static str,
    pub card: &'static str,
    pub hairline: &'static str,
    pub accent: &'static str,
    pub success: &'static str,
}
const DAY: Palette = Palette {
    sky: ["#F1E9D9","#FAF9F6","#FFFFFF","#F6F5F2","#ECE5D7"],
    glass: ["#FFFFFF","#FBF9F4"], rim:"#FFFFFF", card:"#FFFFFF",
    hairline: HAIRLINE, accent:"#80500B", success:"#128447",
};
const NIGHT: Palette = Palette {
    sky: ["#201E1C","#101115","#0B0C10","#111217","#191821"],
    glass: ["#292A30","#191A20"], rim:"#393A41", card:"#202126",
    hairline:"#36373E", accent:"#F1C876", success:"#55DB98",
};
pub fn appearance() -> String {
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    return crate::bridge::appearance();
    #[cfg(all(target_arch = "wasm32", site_preview))]
    return crate::showcase::APPEARANCE.get().into();
    #[cfg(not(target_arch = "wasm32"))]
    std::env::var("SUDOLOCO_THEME").unwrap_or_else(|_| "system".into())
}
// Rune reports UIKit trait changes per view. Refresh before resolving any tokens.
#[cfg(any(not(target_arch = "wasm32"), site_preview))]
thread_local! {
    pub(crate) static SYSTEM_DARK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub fn dark() -> bool {
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    return crate::bridge::dark_mode();
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    match appearance().as_str() {
        "dark" => true,
        "light" => false,
        _ => SYSTEM_DARK.get(),
    }
}
pub fn palette() -> &'static Palette { if dark() { &NIGHT } else { &DAY } }

fn night_kit() -> &'static Kit {
    static NIGHT_KIT: OnceLock<Kit> = OnceLock::new();
    NIGHT_KIT.get_or_init(|| {
        let mut k = rune_theme_opencode::kit(true).clone();
        let p = &mut k.c;
        p.page = c(NIGHT.sky[2]);
        p.bg_base = p.page;
        p.layer_01 = c(NIGHT.card);
        p.layer_02 = c("#2B2C33");
        p.layer_03 = c(NIGHT.hairline);
        p.surface_base = p.page;
        p.text_base = c("#F6F5F2");
        p.text_muted = c("#C1C1C9");
        p.text_faint = c("#AAAAB5");
        p.text_accent = c(NIGHT.accent);
        p.icon_base = p.text_base;
        p.border_active = p.text_accent;
        p.bg_accent = c("#AC741D");
        p.border_base = p.layer_03;
        p.border_muted = p.layer_03;
        p.bg_contrast = c("#F1C876");
        p.bg_icon_button_contrast = p.bg_contrast;
        p.text_contrast = c("#201709");
        p.icon_contrast = p.text_contrast;
        p.submit_fg = p.text_contrast;
        k
    })
}


pub fn kit() -> &'static Kit {
    if dark() { return night_kit(); }
    static KIT: OnceLock<Kit> = OnceLock::new();
    KIT.get_or_init(|| {
        let mut k = rune_theme_opencode::kit(false).clone();
        let p = &mut k.c;

        // Native iOS grouped light canvas + pure white rounded cards.
        p.page = c(IOS_BG);
        p.bg_base = c(IOS_BG);
        p.bg_deep = c("#E8E8ED");
        p.layer_01 = c(IOS_CARD); // cards
        p.layer_02 = c("#F7F5EF"); // nested pills, inputs
        p.layer_03 = c("#E4E1DA");
        p.layer_04 = c("#D1D1D6");
        p.bg_inverse = c(IOS_INK);
        // Primary Contrast CTA ("Approve · Face ID", "Pair via QR Code", etc.)
        // uses crisp iOS Royal Blue with pure white ink.
        p.bg_contrast = c("#191815");
        p.contrast_hover = Color { a: 0.12, ..c("#000000") };
        p.text_contrast = c("#FFFFFF");
        p.icon_contrast = c("#FFFFFF");
        // `ButtonVariant::Submit` (Approve, Resume, ...) fills from the icon-button
        // contrast token; keep it the same iOS blue as Contrast.
        p.bg_icon_button_contrast = c("#191815");
        p.submit_fg = c("#FFFFFF");

        // Soft iOS hairline borders.
        p.border_muted = c(HAIRLINE);
        p.border_base = c("#D8D8DF");
        p.border_strong = c("#C7C7CC");

        // Surfaces the components read.
        p.surface_base = c(IOS_BG);
        p.surface_weak = c("#F7F7FA");
        p.surface_hover = c("#ECECF2");
        p.surface_raised = c(IOS_CARD);
        p.surface_raised_base = c(IOS_CARD);
        p.surface_raised_hover = c("#F8F8FC");
        p.surface_float = c(IOS_CARD);
        p.surface_disabled = c("#EBEBF0");
        p.border_weak = c(HAIRLINE);
        p.border_hover = c("#C7C7CC");
        p.text_accent = c(DAY.accent);
        p.border_active = p.text_accent;
        p.bg_accent = c("#946011");

        k
    })
}

/// Dark obsidian kit reserved exclusively for Quick Shell & Live Peek.
pub fn terminal_kit() -> &'static Kit {
    static TERM_KIT: OnceLock<Kit> = OnceLock::new();
    TERM_KIT.get_or_init(|| {
        let mut k = rune_theme_opencode::kit(true).clone();
        let p = &mut k.c;
        p.page = c(TERM_BG);
        p.bg_base = c(TERM_BG);
        p.bg_deep = c("#080A0E");
        p.layer_01 = c(TERM_SURFACE);
        p.layer_02 = c("#1E2330");
        p.border_muted = c(TERM_BORDER);
        p.border_base = c("#30363D");
        p.bg_contrast = c(DAY.accent);
        p.text_contrast = c("#FFFFFF");
        p.icon_contrast = c("#FFFFFF");
        k
    })
}

pub fn tint(hex: &str, a: f32) -> Color { Color { a, ..c(hex) } }

use rune_knobs::Knob;
pub const BLUR: Knob = Knob::new("Glass blur", 0., 36., 24.).step(1.);
pub const NAV_LIFT: Knob = Knob::new("Bar lift", 0., 26., 0.).step(1.);
pub const TILE_GAP: Knob = Knob::new("Tile spacing", 6., 18., 10.).step(1.);
pub const SLIDE_MS: Knob = Knob::new("Slide time (ms)", 120., 550., 300.).step(10.);

/// Thin specular rim and a warm underside over the scrolling backdrop.
pub fn glass(s: &crate::App, surface: rune::El, radius: f32) -> rune::El {
    surface.radius(radius).backdrop_blur(s.knobs.get(&BLUR))
        .gradient(tint(palette().glass[0], 0.91), tint(palette().glass[1], 0.78))
        .border_gradient(1.2, c(palette().rim), tint(palette().rim, 0.56))
        .box_shadow(rune::Shadow { y: 4.0, blur: 14.0, color: tint("#291E0A",0.12), ..float_shadow() })
}

pub fn group(surface: rune::El) -> rune::El {
    surface.radius(22.0).gradient(tint(palette().card,0.95),tint(palette().card,0.84))
        .border_gradient(1.0,c(palette().rim), tint(palette().rim,0.48))
        .box_shadow(rune::Shadow { y: 3.0, blur: 12.0, color: tint("#352714",0.055), ..float_shadow() })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// WCAG 2.x relative luminance. `Color` channels are already linear-light
    /// (`rune::theme::hex` decodes sRGB), which is exactly what the WCAG
    /// luminance weights are defined over.
    fn luminance(c: Color) -> f32 {
        0.2126 * c.r.clamp(0.0, 1.0) + 0.7152 * c.g.clamp(0.0, 1.0) + 0.0722 * c.b.clamp(0.0, 1.0)
    }

    /// WCAG contrast ratio of `fg` drawn on `bg` (alpha composited).
    fn contrast_ratio(fg: Color, bg: Color) -> f32 {
        let over = |c: Color| Color {
            r: c.r * c.a + bg.r * (1.0 - c.a),
            g: c.g * c.a + bg.g * (1.0 - c.a),
            b: c.b * c.a + bg.b * (1.0 - c.a),
            a: 1.0,
        };
        let (l1, l2) = (luminance(over(fg)), luminance(bg));
        if l1 >= l2 {
            (l1 + 0.05) / (l2 + 0.05)
        } else {
            (l2 + 0.05) / (l1 + 0.05)
        }
    }

    /// `ButtonVariant::Contrast` ("New login", "Subscribe to push") inks with
    /// `text_contrast` on `bg_contrast` — the pair must stay readable (WCAG AA
    /// at minimum; this kit clears AAA).
    #[test]
    fn contrast_button_ink_clears_wcag_over_its_fill() {
        let k = kit();
        let ratio = contrast_ratio(k.c.text_contrast, k.c.bg_contrast);
        assert!(
            ratio >= 7.0,
            "text_contrast on bg_contrast must clear WCAG AAA, got {ratio:.2}:1"
        );
        // The hover/press overlays only dim the light fill further toward black,
        // so the ink keeps reading through them too.
        let hovered = Color {
            a: k.c.contrast_hover.a,
            ..k.c.bg_contrast
        };
        let over_hover = Color {
            r: hovered.r * hovered.a + k.c.bg_contrast.r * (1.0 - hovered.a),
            g: hovered.g * hovered.a + k.c.bg_contrast.g * (1.0 - hovered.a),
            b: hovered.b * hovered.a + k.c.bg_contrast.b * (1.0 - hovered.a),
            a: 1.0,
        };
        let hover_ratio = contrast_ratio(k.c.text_contrast, over_hover);
        assert!(
            hover_ratio >= 7.0,
            "contrast ink must survive the hover overlay, got {hover_ratio:.2}:1"
        );
    }
}

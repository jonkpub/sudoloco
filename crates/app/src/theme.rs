//! The sudo-touch look: the Rex/Rune dark-obsidian aesthetic on top of OpenCode's
//! resolved token system.
//!
//! `rune-theme-opencode` supplies the component kit (type scale, elevation, motion, state
//! colours). We keep all of that and re-skin the surfaces: a deeper obsidian page
//! (`#080808`), `#161616` cards, hairline `#262626`-family borders, and Inter + IBM Plex
//! Mono throughout (`rune_theme_opencode::FONTS`/`FAMILIES` feed `AppSpec`).

use std::sync::OnceLock;

use rune::Color;
use rune_kit::Kit;

/// A hairline border one step above the card surface.
pub const HAIRLINE: &str = "#262626";

/// Parses a constant hex colour (see `rune::theme::hex`).
pub fn c(s: &str) -> Color {
    rune::theme::hex(s).unwrap_or_else(|| panic!("invalid hex colour: {s:?}"))
}

/// The one kit this app draws with: OpenCode's dark kit with obsidian surfaces.
///
/// Derived once and leaked: every view call shares it, and nothing in it is
/// appearance-dependent (sudo-touch is a dark-only app by design).
pub fn kit() -> &'static Kit {
    static KIT: OnceLock<Kit> = OnceLock::new();
    KIT.get_or_init(|| {
        let mut k = rune_theme_opencode::kit(true).clone();
        let p = &mut k.c;

        // Deep obsidian page and card stack.
        p.page = c("#080808");
        p.bg_base = c("#080808");
        p.bg_deep = c("#050505");
        p.layer_01 = c("#161616"); // cards
        p.layer_02 = c("#1c1c1c"); // nested chips, inputs
        p.layer_03 = c("#232323");
        p.layer_04 = c("#2b2b2b");
        p.bg_inverse = c("#f2f2f2");
        p.bg_contrast = c("#e8e8e8");
        // `ButtonVariant::Contrast` ("New login", "Subscribe to push") fills with
        // `bg_contrast` and inks with `text_contrast`/`icon_contrast`. The OpenCode
        // dark kit ships a *white* `text_contrast` for its own dark `bg_contrast`
        // (#5c5c5c); our re-skinned light `#e8e8e8` fill would leave white-on-light
        // buttons unreadable. Keep the ink near-black so contrast buttons pop.
        p.text_contrast = c("#0a0a0a");
        p.icon_contrast = c("#0a0a0a");

        // Hairline borders, slightly stronger when interactive.
        p.border_muted = c(HAIRLINE);
        p.border_base = c("#2e2e2e");
        p.border_strong = c("#3d3d3d");

        // Surfaces the older components read.
        p.surface_base = c("#0d0d0d");
        p.surface_weak = c("#111111");
        p.surface_hover = c("#1a1a1a");
        p.surface_raised = c("#161616");
        p.surface_raised_base = c("#161616");
        p.surface_raised_hover = c("#1d1d1d");
        p.surface_float = c("#1c1c1c");
        p.surface_disabled = c("#121212");
        p.border_weak = c(HAIRLINE);
        p.border_hover = c("#333333");
        p.border_active = c("#3f3f3f");

        // Keep every state colour, elevation shadow, glyph, and the Inter/IBM Plex Mono
        // type scale from the OpenCode kit.
        k
    })
}

/// A dot colour for a forwarded app, from the theme's brand scales.
pub fn app_dot_color(app: &str) -> Color {
    let step = 8;
    match app.to_ascii_lowercase().as_str() {
        "antigravity" => rune_theme_opencode::scale("ember", true, step),
        "slack" => rune_theme_opencode::scale("lilac", true, step),
        "discord" => rune_theme_opencode::scale("cobalt", true, step),
        "firefox" => rune_theme_opencode::scale("apple", true, step),
        "telegram" => rune_theme_opencode::scale("blue", true, step),
        _ => rune_theme_opencode::scale("smoke", true, step),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One channel of linear-light `Color` as gamma-encoded sRGB, the space
    /// WCAG relative luminance is defined over.
    fn srgb_encode(x: f32) -> f32 {
        if x <= 0.003_130_8 {
            x * 12.92
        } else {
            1.055 * x.powf(1.0 / 2.4) - 0.055
        }
    }

    /// WCAG 2.x relative luminance of a color (already composited).
    fn luminance(c: Color) -> f32 {
        0.2126 * srgb_encode(c.r.clamp(0.0, 1.0))
            + 0.7152 * srgb_encode(c.g.clamp(0.0, 1.0))
            + 0.0722 * srgb_encode(c.b.clamp(0.0, 1.0))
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

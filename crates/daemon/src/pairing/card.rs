//! Only the fixed, bundled ornament is parsed as SVG. Payloads stay in the QR encoder.
use base64::{Engine, engine::general_purpose::STANDARD};
use qrcode::{Color::Dark, EcLevel, QrCode};
use resvg::{tiny_skia, usvg};

pub fn png(payload: &str) -> anyhow::Result<Vec<u8>> {
    render(payload, false)
}

fn render(payload: &str, ticket: bool) -> anyhow::Result<Vec<u8>> {
    let code = QrCode::with_error_correction_level(payload.as_bytes(), EcLevel::H)?;
    let n = code.width();
    // Four modules of quiet space, inside a separate decorative rail.
    let unit = 8;
    let paper = (n + 8) * unit;
    let side = (paper * 8).div_ceil(7);
    let offset = (side - n * unit) / 2;
    let tree = usvg::Tree::from_data(include_bytes!("card.svg"), &usvg::Options::default())?;
    let header = if ticket { side * 190 / 800 } else { 0 };
    let mut image = tiny_skia::Pixmap::new(side as u32, (side + header) as u32).unwrap();
    let scale = side as f32 / 800.;
    if ticket {
        let top = usvg::Tree::from_data(include_bytes!("ticket.svg"), &usvg::Options::default())?;
        resvg::render(
            &top,
            tiny_skia::Transform::from_scale(scale, scale),
            &mut image.as_mut(),
        );
    }
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale).post_translate(0., header as f32),
        &mut image.as_mut(),
    );
    let pixels = image.data_mut();
    for y in 0..n {
        for x in 0..n {
            if code[(x, y)] != Dark {
                continue;
            }
            let fixed = code.is_functional(x, y);
            let dark = |a, b| a < n && b < n && code[(a, b)] == Dark;
            let free_x = [!dark(x.wrapping_sub(1), y), !dark(x + 1, y)];
            let free_y = [!dark(x, y.wrapping_sub(1)), !dark(x, y + 1)];
            for j in 0..unit {
                for i in 0..unit {
                    // Clip only exposed corners. Preserve all timing and location patterns.
                    if !fixed && free_x[i / 4] && free_y[j / 4] && i.min(7 - i) + j.min(7 - j) < 2 {
                        continue;
                    }
                    let p = 4 * ((header + offset + y * unit + j) * side + offset + x * unit + i);
                    pixels[p..p + 4].copy_from_slice(if fixed {
                        &[16, 17, 19, 255]
                    } else {
                        &[12, 49, 40, 255]
                    });
                }
            }
        }
    }
    Ok(image.encode_png()?)
}

fn inline(bytes: &[u8], iterm: bool) -> String {
    let data = STANDARD.encode(bytes);
    if iterm {
        return format!(
            "\x1b]1337;File=inline=1;width=38;height=auto;preserveAspectRatio=1:{data}\x07"
        );
    }
    let mut output = String::new();
    let mut chunks = data.as_bytes().chunks(4096).peekable();
    let mut params = "a=T,f=100,c=38,q=2,";
    while let Some(chunk) = chunks.next() {
        let more = u8::from(chunks.peek().is_some());
        output.push_str(&format!(
            "\x1b_G{params}m={more};{}\x1b\\",
            std::str::from_utf8(chunk).unwrap()
        ));
        params = "";
    }
    output
}

pub fn terminal(payload: &str) -> anyhow::Result<String> {
    use std::io::IsTerminal;
    let env = |key| std::env::var(key).unwrap_or_default();
    if !std::io::stdout().is_terminal()
        || !env("TMUX").is_empty()
        || !env("STY").is_empty()
        || env("TERM") == "dumb"
        || std::env::var_os("NO_COLOR").is_some()
    {
        return super::render_qr(payload);
    }
    let program = env("TERM_PROGRAM");
    let iterm = program == "iTerm.app";
    if iterm
        || matches!(program.as_str(), "ghostty" | "WezTerm" | "kitty")
        || matches!(env("TERM").as_str(), "xterm-kitty" | "xterm-ghostty")
    {
        return Ok(inline(&render(payload, true)?, iterm));
    }
    // Two rows of modules per terminal line keeps a typical URL within 80 columns.
    let qr = QrCode::new(payload.as_bytes())?;
    let edge = qr.width() + 8;
    let dark = |x: usize, y: usize| {
        (4..edge - 4).contains(&x) && (4..edge - 4).contains(&y) && qr[(x - 4, y - 4)] == Dark
    };
    let mut out = String::from("\x1b[38;2;232;182;73m  ♠ K  ───  sudoLoco  ───  K ♥\x1b[0m");
    for y in (0..edge).step_by(2) {
        out.push_str("\n\x1b[38;2;16;17;19;48;2;255;246;223m");
        for x in 0..edge {
            out.push(match (dark(x, y), dark(x, y + 1)) {
                (false, false) => ' ',
                (true, false) => '▀',
                (false, true) => '▄',
                (true, true) => '█',
            });
        }
        out.push_str("\x1b[0m");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inline_ticket_round_trips_without_printing_payload() {
        let png = render("sample-only", true).unwrap();
        let kitty = inline(&png, false);
        assert!(!kitty.contains("sample-only"));
        assert!(kitty.contains("m=1;") && kitty.contains("m=0;"));
        let chunks = kitty
            .split_terminator("\x1b\\")
            .map(|part| {
                let data = part.split_once(';').unwrap().1;
                assert!(data.len() <= 4096);
                data
            })
            .collect::<String>();
        assert_eq!(STANDARD.decode(chunks).unwrap(), png);
        assert!(inline(&png, true).ends_with(&format!(":{}\x07", STANDARD.encode(png))));
    }
}

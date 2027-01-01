//! `headless_preview` — native only.
//!
//! Render each registered scene and its element tree. Use --iphone to include
//! 59 pt top and 34 pt bottom safe areas at 393 × 852 pt. Add --landscape for 852 × 393 pt. Optional scene names
//! restrict the render to those screens.
//!
//! ```sh
//! cargo run -p sudoloco-app --bin headless_preview
//! SUDOLOCO_THEME=dark cargo run -p sudoloco-app --bin headless_preview -- --iphone activity settings
//! ```

#![forbid(unsafe_code)]

#[cfg(not(target_arch = "wasm32"))]
use sudoloco_app::state::{App, SCENES};
#[cfg(not(target_arch = "wasm32"))]
use sudoloco_app::profile_view;

#[cfg(not(target_arch = "wasm32"))]
const W: f32 = 390.0;
#[cfg(not(target_arch = "wasm32"))]
const H: f32 = 844.0;
#[cfg(not(target_arch = "wasm32"))]
const SCALE: u32 = 2;

fn main() {
    native::run();
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::*;
    use rune::render::{Gpu, OFFSCREEN_FORMAT, Offscreen, Renderer, write_png};
    use rune::{Env, Runtime};

    /// Frames of virtual time to run before capturing, so entrance motion lands.
    const SETTLE_FRAMES: usize = 120;

    pub fn run() {
        let mut args: Vec<_> = std::env::args().skip(1).collect();
        let phone = args.iter().any(|a| a == "--iphone");
        let landscape = args.iter().any(|a| a == "--landscape");
        assert!(!landscape || phone, "--landscape requires --iphone");
        args.retain(|a| a != "--iphone" && a != "--landscape");
        for name in &args {
            assert!(SCENES.iter().any(|(n, _)| name == n), "Unknown scene {name}");
        }
        let (w, h) = if landscape {
            (852., 393.)
        } else if phone {
            (393., 852.)
        } else {
            (W, H)
        };
        let dark = sudoloco_app::theme::dark();
        let mut out = std::path::PathBuf::from("target/preview");
        if phone {
            let theme = if dark { "dark" } else { "light" };
            let suffix = if landscape { "-landscape" } else { "" };
            out.push(format!("iphone-{theme}{suffix}"));
        }
        std::fs::create_dir_all(&out).expect("create target/preview");

        let gpu = Gpu::headless();
        let mut renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
        let target = Offscreen::new(&gpu.device, w as u32 * SCALE, h as u32 * SCALE);

        for (name, scene) in SCENES {
            if !args.is_empty() && !args.iter().any(|a| a == name) {
                continue;
            }
            let mut s = App::default();
            scene(&mut s);

            #[cfg(feature = "alpha")]
            {
                s.pwa_installed = *name != "install_pwa";
                s.prepare_alpha_preview();
            }
            let mut rt = Runtime::new(s, profile_view, (w, h), Env::new(dark, SCALE as f32));
            if phone {
                rt.set_safe_area(if landscape {
                    [0., 59., 21., 59.]
                } else {
                    [59., 0., 34., 0.]
                });
            }
            rt.frame(0.0);
            for _ in 0..SETTLE_FRAMES {
                rt.frame(1.0 / 60.0);
            }

            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            let rgba = target.read(&gpu.device);

            let png = out.join(format!("{name}.png"));
            write_png(&png, target.width, target.height, &rgba).expect("write png");

            let tree = out.join(format!("{name}.tree.txt"));
            std::fs::write(&tree, element_dump(&rt)).expect("write element tree");

            println!(
                "rendered {} ({}x{} @{}x, {} elements) -> {}",
                name,
                target.width,
                target.height,
                SCALE,
                rt.elements().len(),
                png.display()
            );
        }
        println!("previews written to {}", out.display());
    }

    /// A compact, greppable dump of the presented element tree.
    fn element_dump(rt: &Runtime<App>) -> String {
        let mut out = String::from("# sudoloco headless element tree\n");
        for e in rt.elements() {
            let [x, y, w, h] = e.rect;
            out.push_str(&format!(
                "{: <26} role={: <12} key={: <22} label={: <30} rect=({:.0},{:.0} {:.0}x{:.0}) text={:?}\n",
                e.path,
                e.role,
                e.key.clone().unwrap_or_default(),
                e.label.clone().unwrap_or_default(),
                x,
                y,
                w,
                h,
                e.text.clone().unwrap_or_default(),
            ));
        }
        out
    }
}

#[cfg(target_arch = "wasm32")]
mod native {
    pub fn run() {
        // The wasm build never runs this bin; `main` is kept for cargo only.
    }
}
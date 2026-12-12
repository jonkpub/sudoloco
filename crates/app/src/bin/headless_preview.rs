//! `headless_preview` — native only.
//!
//! Renders PNG screenshots of all five scenes — `feed`, `audit`, `deadbolt`,
//! `settings`, and the Phase 3 `live_peek` stream sheet — at 390x844 (2x) into
//! `target/preview/`, and dumps each scene's element tree alongside, using
//! Rune's headless `Runtime` + `Offscreen` + `write_png`.
//!
//! ```sh
//! cargo run -p sudo-touch-app --bin headless_preview
//! ```

#![forbid(unsafe_code)]

#[cfg(not(target_arch = "wasm32"))]
use sudo_touch_app::state::{App, SCENES};
#[cfg(not(target_arch = "wasm32"))]
use sudo_touch_app::ui;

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
        let out = std::path::PathBuf::from("target/preview");
        std::fs::create_dir_all(&out).expect("create target/preview");

        let gpu = Gpu::headless();
        let mut renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
        let target = Offscreen::new(&gpu.device, W as u32 * SCALE, H as u32 * SCALE);

        for (name, scene) in SCENES {
            let mut s = App::default();
            scene(&mut s);

            let mut rt = Runtime::new(s, ui::view, (W, H), Env::new(true, SCALE as f32));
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
        let mut out = String::from("# sudo-touch headless element tree\n");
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
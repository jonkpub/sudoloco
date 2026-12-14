// Adapted from anomalyco/rune examples/hello. Mirror Rune controls into the
// document so the reader can use native links, video, touch and focus order.
#![forbid(unsafe_code)]
use anomaly_rune_ui::{Button, DensityProfile, Paint};
use rune::{Cx, El, Env, Runtime, col};
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct State {
    page: usize,
}
const NAMES: [&str; 10] = [
    "Cover",
    "Access denied",
    "Doctor’s orders",
    "Deadbolt",
    "The alley",
    "The setup",
    "Local hero",
    "The bill",
    "Collections",
    "Last call",
];

fn view(s: &State, cx: &mut Cx<State>) -> El {
    let paint = Paint::from_cx(cx, Some(true), DensityProfile::Utility);
    let mut menu = col().w_full().h_full().center().gap(8.);
    for (i, name) in NAMES.iter().enumerate() {
        let label = if i == s.page {
            format!("• {name}")
        } else {
            name.to_string()
        };
        menu = menu.child(
            Button::new(label)
                .key(format!("chapter{i}"))
                .on_press(move |s: &mut State| s.page = i)
                .build(paint),
        );
    }
    menu
}

#[wasm_bindgen]
pub struct Reader {
    rt: Runtime<State>,
}

#[wasm_bindgen]
impl Reader {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Reader {
        let mut rt = Runtime::new(
            State::default(),
            view,
            (320., 600.),
            Env {
                system_dark: true,
                scale: 1.,
            },
        );
        rt.frame(0.);
        Reader { rt }
    }
    pub fn names(&self) -> String {
        NAMES.join("|")
    }
    pub fn select(&mut self, i: usize) -> usize {
        if let Some((x, y)) = self.rt.find(&format!("chapter{i}")) {
            self.rt.pointer_down(x, y);
            self.rt.pointer_up(x, y);
            self.rt.frame(1. / 60.);
        }
        self.rt.state.page
    }
}
#[test]
fn chapter_taps() {
    let mut reader = Reader::new();
    for i in (0..NAMES.len()).rev() {
        assert_eq!(reader.select(i), i);
    }
}

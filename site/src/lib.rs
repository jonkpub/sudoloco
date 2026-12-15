// Adapted from anomalyco/rune examples/hello. Mirror Rune's semantic controls
// into the document to retain native links, video, touch and focus order.
#![forbid(unsafe_code)]
mod dispatch;
mod manual;
mod studio;
use anomaly_rune_ui::{Button, DensityProfile, Paint, Segmented};
use rune::{Current, Cx, El, Env, Runtime, col, row};
use wasm_bindgen::prelude::*;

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

#[derive(Default)]
struct State {
    page: usize,
    visited: [bool; NAMES.len()],
    unread: bool,
}

impl State {
    fn visit(&mut self, i: usize) {
        self.page = i;
        self.visited[i] = true;
        self.unread = false;
    }
}

// Both the persistent scrubber and the filtered chapter chooser live here.
// A chapter remains reachable via the scrubber even when filtered out.
fn navigator(s: &State, paint: Paint) -> El {
    let numbers = std::array::from_fn::<_, { NAMES.len() }, _>(|i| format!("{i:02}"));
    let scrubber = Segmented::new("track", &numbers, Some(s.page))
        .compact(true)
        .width(None)
        .label("Chapter")
        .on_pick(|s: &mut State, i, _| s.visit(i))
        .build(paint);
    let controls = row()
        .gap(8.)
        .child(
            Button::new("Previous chapter")
                .key("prev")
                .disabled(s.page == 0)
                .on_press(|s: &mut State| s.visit(s.page.saturating_sub(1)))
                .build(paint),
        )
        .child(
            Button::new(if s.page + 1 == NAMES.len() {
                "Restart"
            } else {
                "Next chapter"
            })
            .key("next")
            .on_press(|s: &mut State| s.visit((s.page + 1) % NAMES.len()))
            .build(paint),
        );
    let filter = Segmented::new(
        "filter",
        &["All chapters", "Unread"],
        Some(s.unread as usize),
    )
    .label("Show chapters")
    .width(None)
    .on_pick(|s: &mut State, i, _| s.unread = i == 1)
    .build(paint);
    let mut menu = col()
        .key("navigator")
        .w_full()
        .gap(6.)
        .child(scrubber)
        .child(controls)
        .child(filter);
    for (i, name) in NAMES.iter().enumerate() {
        if s.unread && s.visited[i] {
            continue;
        }
        let chapter = Button::new(*name)
            .key(format!("chapter-{i}"))
            .on_press(move |s: &mut State| s.visit(i))
            .build(paint)
            .help(if s.visited[i] { "Read" } else { "Unread" });
        menu = menu.child(if i == s.page {
            chapter.current(Current::Page)
        } else {
            chapter
        });
    }
    menu
}

fn view(s: &State, cx: &mut Cx<State>) -> El {
    navigator(s, Paint::from_cx(cx, Some(true), DensityProfile::Utility))
}

#[wasm_bindgen]
pub struct Reader {
    rt: Runtime<State>,
}

#[wasm_bindgen]
impl Reader {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Reader {
        let mut state = State::default();
        state.visit(0);
        let mut rt = Runtime::new(
            state,
            view,
            (410., 680.),
            Env {
                system_dark: true,
                scale: 1.,
            },
        );
        rt.frame(0.);
        Reader { rt }
    }
    pub fn controls(&self) -> String {
        self.rt.a11y_json()
    }
    pub fn press(&mut self, key: &str) -> usize {
        let _ = self.rt.try_click(key);
        self.rt.state.page
    }
    pub fn select(&mut self, i: usize) -> usize {
        self.press(&format!("track-{i}"))
    }
}

#[test]
fn chapter_taps() {
    let mut reader = Reader::new();
    assert!(reader.controls().contains("navigator/track/track-9"));
    for i in (0..NAMES.len()).rev() {
        assert_eq!(reader.select(i), i);
    }
}

#[test]
fn unread_and_history() {
    let mut reader = Reader::new();
    assert_eq!(reader.press("chapter-3"), 3);
    assert_eq!(reader.press("filter-1"), 3);
    assert!(reader.rt.find("chapter-3").is_none());
    assert!(reader.rt.find("chapter-4").is_some());
    assert_eq!(reader.press("chapter-9"), 9);
    assert!(reader.rt.find("chapter-3").is_some());
    assert_eq!(reader.press("next"), 0);
    assert_eq!(reader.press("prev"), 0);
    assert_eq!(reader.press("next"), 1);
    assert_eq!(reader.press("prev"), 0);
    assert_eq!(reader.select(99), 0);
}

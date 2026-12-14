// The native browser buttons mirror the Rune tree for screen readers and
// keyboard focus. Rune owns action availability, collapse and single delivery.
use anomaly_rune_ui::{Button, DensityProfile, Paint};
use rune::{Cx, El, Env, Runtime, col};
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct State {
    heading: String,
    actions: Vec<String>,
    folded: bool,
    decision: Option<usize>,
}

fn view(s: &State, cx: &mut Cx<State>) -> El {
    let paint = Paint::from_cx(cx, Some(true), DensityProfile::Utility);
    let mut panel = col().w_full().h_full().gap(8.).child(
        Button::new(s.heading.clone())
            .key("dispatch")
            .on_press(|s: &mut State| s.folded = !s.folded)
            .build(paint),
    );
    if !s.folded && s.decision.is_none() {
        for (i, label) in s.actions.iter().enumerate() {
            panel = panel.child(
                Button::new(label.clone())
                    .key(format!("choice{i}"))
                    .on_press(move |s: &mut State| s.decision = Some(i))
                    .build(paint),
            );
        }
    }
    panel
}

#[wasm_bindgen]
pub struct Dispatch {
    rt: Runtime<State>,
}
impl Dispatch {
    fn tap(&mut self, key: &str) {
        let _ = self.rt.try_click(key);
    }
}

#[wasm_bindgen]
impl Dispatch {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Dispatch {
        let mut rt = Runtime::new(
            State::default(),
            view,
            (320., 240.),
            Env {
                system_dark: true,
                scale: 1.,
            },
        );
        rt.frame(0.);
        Self { rt }
    }
    pub fn present(&mut self, heading: String, labels: Vec<String>) {
        self.rt.state.heading = heading;
        self.rt.state.actions = labels;
        self.rt.state.decision = None;
        self.rt.invalidate();
        self.rt.frame(1. / 60.);
    }
    pub fn toggle(&mut self) -> bool {
        self.tap("dispatch");
        self.rt.state.folded
    }
    pub fn choose(&mut self, i: usize) -> bool {
        if self.rt.state.folded || self.rt.state.decision.is_some() {
            return false;
        }
        self.tap(&format!("choice{i}"));
        self.rt.state.decision == Some(i)
    }
}

#[test]
fn only_visible_actions_fire_once() {
    let mut panel = Dispatch::new();
    panel.present("Request".into(), vec!["Approve".into(), "Deny".into()]);
    assert!(panel.toggle());
    assert!(!panel.choose(0));
    assert!(!panel.toggle());
    assert!(panel.choose(1));
    assert!(!panel.choose(1));
    panel.present("Retry".into(), vec!["Retry".into()]);
    assert!(!panel.choose(1));
    assert!(panel.choose(0));
}

// Persistent feature and route selectors. The browser mirrors these controls
// with native buttons. Dispatch handles the transient actions within a scene.
use anomaly_rune_ui::{Button, DensityProfile, Paint};
use rune::{Current, Cx, El, Env, Runtime, col};
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct Panel {
    labels: Vec<String>,
    active: usize,
}

fn view(panel: &Panel, cx: &mut Cx<Panel>) -> El {
    let paint = Paint::from_cx(cx, Some(false), DensityProfile::Utility);
    let mut list = col().gap(6.).w_full().h_full();
    for (i, label) in panel.labels.iter().enumerate() {
        let item = Button::new(label.clone())
            .key(format!("option-{i}"))
            .on_press(move |panel: &mut Panel| panel.active = i)
            .build(paint);
        list = list.child(if i == panel.active {
            item.current(Current::Page)
        } else {
            item
        });
    }
    list
}

#[wasm_bindgen]
pub struct Selector(Runtime<Panel>);

#[wasm_bindgen]
impl Selector {
    #[wasm_bindgen(constructor)]
    pub fn new(labels: Vec<String>) -> Self {
        let height = 64. * labels.len() as f32;
        let mut runtime = Runtime::new(
            Panel { labels, active: 0 },
            view,
            (380., height),
            Env {
                system_dark: false,
                scale: 1.,
            },
        );
        runtime.frame(0.);
        Self(runtime)
    }

    pub fn select(&mut self, i: usize) -> usize {
        let _ = self.0.try_click(&format!("option-{i}"));
        self.0.state.active
    }
}

#[test]
fn selector_switches_and_ignores_unknown_options() {
    let mut selector = Selector::new(vec!["Activity".into(), "Live Peek".into()]);
    assert_eq!(selector.select(1), 1);
    assert_eq!(selector.select(9), 1);
    assert_eq!(selector.select(0), 0);
}

use anomaly_rune_ui::{KeySize, PaletteItem, Segmented, keycap, palette};
use rune::row;

#[derive(Default)]
struct ConsoleState {
    tab: usize,
    effect: Option<usize>,
}

fn console_view(state: &ConsoleState, cx: &mut Cx<ConsoleState>) -> El {
    let p = Paint::from_cx(cx, Some(true), DensityProfile::Utility);
    let tabs = Segmented::new(
        "apps",
        &["Activity", "Audit", "Vault", "Settings"],
        Some(state.tab),
    )
    .compact(true)
    .width(Some(360.))
    .label("Sudoloco tabs")
    .on_pick(|s: &mut ConsoleState, i, _| s.tab = i)
    .build(p);
    let mut tray = row().gap(8.);
    for (i, label) in ["Pour", "Sip", "Serve", "Vault"].into_iter().enumerate() {
        let cap = keycap(
            p,
            format!("fx-{i}"),
            label,
            KeySize::Large,
            state.effect == Some(i),
        )
        .on_press(move |s: &mut ConsoleState| s.effect = Some(i));
        tray = tray.child(cap);
    }
    col().gap(10.).child(tabs).child(tray)
}

#[wasm_bindgen]
pub struct StudioConsole(Runtime<ConsoleState>);

#[wasm_bindgen]
impl StudioConsole {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        let mut rt = Runtime::new(
            ConsoleState::default(),
            console_view,
            (380., 130.),
            Env {
                system_dark: true,
                scale: 1.,
            },
        );
        rt.frame(0.);
        Self(rt)
    }
    pub fn tab(&mut self, i: usize) -> usize {
        let _ = self.0.try_click(&format!("apps-{i}"));
        self.0.state.tab
    }
    pub fn play(&mut self, i: usize) -> Option<usize> {
        self.0.state.effect = None;
        let _ = self.0.try_click(&format!("fx-{i}"));
        self.0.state.effect
    }
}

#[wasm_bindgen]
pub fn destinations(query: &str, titles: Vec<String>) -> Vec<u32> {
    let items: Vec<_> = titles
        .into_iter()
        .enumerate()
        .map(|(i, title)| PaletteItem::new(i.to_string(), title, "Studio"))
        .collect();
    palette::search(&items, query, &[])
        .into_iter()
        .map(|hit| hit.item as u32)
        .collect()
}

#[test]
fn console_routes_and_palette() {
    let mut console = StudioConsole::new();
    for i in [1, 2, 3, 0] {
        assert_eq!(console.tab(i), i);
        assert_eq!(console.play(i), Some(i));
    }
    assert_eq!(console.play(4), None);
    assert_eq!(
        destinations("lvpk", vec!["Live Peek".into(), "Shell".into()]),
        vec![0]
    );
}

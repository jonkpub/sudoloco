use anomaly_rune_ui::{Button, DensityProfile, Paint};
use rune::{Current, Cx, El, Env, Runtime, col};
use wasm_bindgen::prelude::*;

struct Guides {
    titles: Vec<String>,
    text: Vec<String>,
    results: Vec<usize>,
    selected: usize,
}

fn view(s: &Guides, cx: &mut Cx<Guides>) -> El {
    let paint = Paint::from_cx(cx, Some(false), DensityProfile::Utility);
    let mut list = col().w_full().h_full().gap(6.);
    for &i in &s.results {
        let item = Button::new(s.titles[i].clone())
            .key(format!("guide-{i}"))
            .on_press(move |state: &mut Guides| state.selected = i)
            .build(paint);
        list = list.child(if i == s.selected {
            item.current(Current::Page)
        } else {
            item
        });
    }
    list
}

#[wasm_bindgen]
pub struct Manual {
    rt: Runtime<Guides>,
}
#[wasm_bindgen]
impl Manual {
    #[wasm_bindgen(constructor)]
    pub fn new(titles: Vec<String>, pages: Vec<String>) -> Manual {
        let n = titles.len().min(pages.len());
        let text = pages
            .into_iter()
            .take(n)
            .enumerate()
            .map(|(i, p)| format!("{} {p}", titles[i]).to_lowercase())
            .collect();
        let mut rt = Runtime::new(
            Guides {
                titles,
                text,
                results: (0..n).collect(),
                selected: 0,
            },
            view,
            (384., 64. * n as f32),
            Env {
                system_dark: false,
                scale: 1.,
            },
        );
        rt.frame(0.);
        Self { rt }
    }
    pub fn search(&mut self, query: &str) -> Vec<u32> {
        let query = query.to_lowercase();
        self.rt.state.results = self
            .rt
            .state
            .text
            .iter()
            .enumerate()
            .filter(|(_, page)| query.split_whitespace().all(|term| page.contains(term)))
            .map(|(i, _)| i)
            .collect();
        self.rt.invalidate();
        self.rt.frame(1. / 60.);
        self.rt.state.results.iter().map(|&i| i as u32).collect()
    }
    pub fn select(&mut self, i: usize) -> usize {
        let _ = self.rt.try_click(&format!("guide-{i}"));
        self.rt.state.selected
    }
}
#[test]
fn guide_filter_and_navigation() {
    let mut manual = Manual::new(
        vec!["Linux".into(), "Live Peek".into()],
        vec!["git status".into(), "screen".into()],
    );
    assert_eq!(manual.search("SCREEN peek"), vec![1]);
    assert_eq!(manual.select(1), 1);
    assert_eq!(manual.select(0), 1);
    assert!(manual.search("empty").is_empty());
    manual.search("");
    assert_eq!(manual.select(0), 0);
}

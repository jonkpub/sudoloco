//! sudoloco-app — the phone-side Rune UI for the two-plane zero-trust system.
//!
//! One crate, two targets:
//!
//! - **`wasm32-unknown-unknown`** — the installable PWA. Rune renders to
//!   WebGPU/WebGL2 on a `390x844` mobile canvas with `cx.safe_area()` insets;
//!   the direct device-auth plane is a browser `iroh` endpoint
//!   ([`net_wasm`]) that dials the paired host's pinned `NodeID`; WebAuthn,
//!   Web Push and WebCrypto live behind [`bridge`].
//! - **native** — the `headless_preview` binary renders PNG screenshots of the
//!   five scenes (`feed`, `audit`, `deadbolt`, `settings`, `live_peek`) plus
//!   element-tree dumps, and `cargo test` drives the same view through Rune's
//!   [`Runtime`](rune::Runtime).
//!
//! The paired-host path uses E2EE history and blind push wakes. The optional
//! coordinator sees workflow content and comments. Host pairing grants no review rights.

#![forbid(unsafe_code)]

#[cfg(all(target_arch = "wasm32", site_preview))]
mod showcase;
#[cfg(all(feature = "alpha", any(site_preview, feature = "design-lab")))]
compile_error!("the alpha app must be built separately from previews and design-lab");
pub mod state;
pub mod theme;
mod tasks;
pub mod ui;

/// Browser JS bridge (WebAuthn / Web Push / WebCrypto) and the iroh wasm client.
#[cfg(all(target_arch = "wasm32", not(site_preview)))]
pub mod bridge;
#[cfg(all(target_arch = "wasm32", not(site_preview)))]
pub mod net_wasm;

pub use state::{App, SCENES};

#[cfg(feature = "alpha")]
pub use ui::alpha::view as profile_view;
#[cfg(not(feature = "alpha"))]
pub use ui::view as profile_view;

pub fn spec() -> rune::AppSpec<App> {
    rune::AppSpec {
        #[cfg(not(target_arch = "wasm32"))]
        scenes: SCENES,
        fonts: rune_theme_opencode::FONTS,
        families: rune_theme_opencode::FAMILIES,
        poll: Some(state::App::poll),
        ..rune::AppSpec::new("sudoloco", (390.0, 844.0), App::default, profile_view)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(start))]
pub fn start() {
    #[cfg(all(target_arch = "wasm32", site_preview))]
    {
        rune::App::new(spec()).init(showcase::initial).run();
    }
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    {
        let app = rune::App::new(spec());
        // The state constructor captures the app handle so the spawned iroh
        // client can feed events back onto the UI thread (WEB.md's
        // `spawn_local` + `AppHandle::update` pattern).
        let handle = app.handle();
        let app = app.init(move || App::with_handle(handle.clone()));
        bridge::register_service_worker();
        app.run();
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        rune::run(spec());
    }
}
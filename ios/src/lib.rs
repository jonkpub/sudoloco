//! Simulator UI only. This preview never reads browser identities or connects to a host.
#[cfg(any(target_os = "ios", test))]
fn preview() -> sudo_touch_app::App {
    let mut model = sudo_touch_app::App::default();
    let (_, init) = sudo_touch_app::SCENES
        .iter()
        .find(|(name, _)| *name == "devices")
        .expect("devices scene");
    init(&mut model);
    model
}

#[cfg(any(target_os = "ios", test))]
fn spec() -> rune::AppSpec<sudo_touch_app::App> {
    let mut spec = sudo_touch_app::spec();
    spec.init = preview;
    spec
}

#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub extern "C" fn sudoloco_preview_create_view() -> *mut std::ffi::c_void {
    rune::ios::view_app(rune::App::new(spec()))
}

#[test]
fn shared_preview_starts_in_devices() {
    let app = spec();
    assert!((app.init)().devices_open);
}

//! Simulator UI only. This preview never reads browser identities or connects to a host.
#[cfg(any(target_os = "ios", test))]
fn preview() -> sudo_touch_app::App {
    let mut model = sudo_touch_app::App::default();
    let (_, init) = sudo_touch_app::SCENES
        .iter()
        .find(|(name, _)| *name == "devices")
        .expect("devices scene");
    init(&mut model);
    // The installed sample already has its own app window. Skip Safari setup.
    model.pwa_installed = true;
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
    let sample = (app.init)();
    assert!(sample.devices_open);
    assert!(sample.in_pwa_pair_stage());
}

#[test]
fn device_card_toggles_and_tracks_system_appearance() {
    // Follow Rune examples/hello's headless pointer sequence on the sample UI.
    let mut rt = rune::Runtime::new(
        preview(),
        sudo_touch_app::ui::view,
        (393., 852.),
        rune::Env::new(false, 2.),
    );
    rt.set_safe_area([59., 0., 34., 0.]);
    for dark in [false, true, false] {
        rt.set_system_dark(dark);
        for _ in 0..60 {
            rt.frame(1. / 60.);
        }
        let theme = &sudo_touch_app::theme::appearance();
        if theme == "system" {
            assert_eq!(sudo_touch_app::theme::dark(), dark);
        }
        let ([x, y, w, h], _) = rt.presented("device-0").unwrap();
        assert!(w >= 44. && h >= 44. && y >= 59. && y + h <= 818.);
        let was_open = rt.state.focus_device.is_some();
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
        assert_ne!(rt.state.focus_device.is_some(), was_open);
    }
}

#[test]
fn landscape_tabs_clear_both_side_insets() {
    let mut rt = rune::Runtime::new(
        preview(),
        sudo_touch_app::ui::view,
        (852., 393.),
        rune::Env::new(true, 2.),
    );
    rt.set_safe_area([0., 59., 21., 59.]);
    for _ in 0..60 {
        rt.frame(1. / 60.);
    }
    let ([x, _, w, h], _) = rt.presented("tab-bar").unwrap();
    assert!(x >= 59. && x + w <= 852. - 59. && h >= 44.);
}

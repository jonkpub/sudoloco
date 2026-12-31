//! The browser JS bridge: WebAuthn (Face ID) assertions, Web Push (blind wakes),
//! WebCrypto AES-256-GCM envelope decryption, and the service worker.
//!
//! The JavaScript implementations live in `web/bridge.js`, loaded by `index.html`
//! before `app.js`; this module only declares the surface Rust calls.

use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = locoBridge, js_name = reviewEntry)]
    pub fn review_entry() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = openMachine)]
    pub fn open_machine();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = machineEntry)]
    pub fn machine_entry() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = ownerAvailable)]
    pub fn owner_available() -> bool;
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = ownerInvite)]
    pub async fn owner_invite() -> Result<JsValue, JsValue>;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = reviewActive)]
    pub fn review_active() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = reviewPaired)]
    pub fn review_paired() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = forgetReview)]
    pub fn forget_review();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = reviewVisible)]
    pub fn review_visible() -> bool;
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = reviewTasks)]
    pub async fn review_tasks(request: &str) -> Result<JsValue, JsValue>;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = selectionTick)]
    pub fn selection_tick();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = darkMode)]
    pub fn dark_mode() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge)]
    pub fn appearance() -> String;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = setAppearance)]
    pub fn set_appearance(mode: &str);
    #[wasm_bindgen(js_namespace = locoBridge, js_name = lockEnabled)]
    pub fn lock_enabled() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = lockSettings)]
    pub fn lock_settings();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = setVaultOpen)]
    pub fn set_vault_open(open: bool);
    #[wasm_bindgen(js_namespace = locoBridge, js_name = copyVaultField)]
    pub async fn copy_vault_field(value:&str)->JsValue;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = newId)]
    pub fn new_id() -> String;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = finishSetup)]
    pub fn finish_setup();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = resumeSetup)]
    pub fn resume_setup() -> bool;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = setPhoneToken)]
    pub fn set_phone_token(token: &str, node: &str);
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = pairedHosts)]
    pub fn paired_hosts() -> Result<String, JsValue>;
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = activateHost)]
    pub fn activate_host(node: &str) -> Result<(), JsValue>;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = forgetHost)]
    pub fn forget_host(node: &str);
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = deviceSeed)]
    pub fn device_seed(node: &str) -> Result<String, JsValue>;
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = rememberHost)]
    pub async fn remember_host(node: &str, name: &str, seed: &str, credential: &str, rp: &str, audit: &str) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = auditKey)]
    pub fn audit_key(node: &str) -> Result<String, JsValue>;

    /// `locoBridge.webauthnAssert(challengeB64, rpId) -> Promise<json>`.
    ///
    /// Produces a platform-authenticator assertion for the paired host's
    /// WebAuthn challenge. Resolves with a JSON object of base64 fields:
    /// `credentialId`, `authenticatorData`, `clientDataJSON`, `signature`.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "webauthnAssert")]
    fn webauthn_assert_js(challenge_b64: &str, rp_id: &str) -> js_sys::Promise;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = approveRelease)]
    fn approve_release_js(challenge:&str,node:&str,id:&str)->js_sys::Promise;
    #[wasm_bindgen(js_namespace = locoBridge, js_name = cancelRelease)]
    pub fn cancel_release(id:&str);

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "enrollPasskey")]
    fn enroll_passkey_js(rp_id: &str) -> js_sys::Promise;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = watchPush)]
    pub fn watch_push(callback: &js_sys::Function);
    #[wasm_bindgen(js_namespace = locoBridge, js_name = watchWake)]
    pub fn watch_wake(callback: &js_sys::Function);

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "pushSubscribe")]
    fn push_subscribe_js() -> js_sys::Promise;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "pushWake")]
    fn push_wake_js() -> js_sys::Promise;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "notificationStatus")]
    fn notification_status_js() -> String;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "isStandalonePwa")]
    fn is_standalone_pwa_js() -> bool;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "setAppBadge")]
    fn set_app_badge_js(count: f64);

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "readPairingHash")]
    fn read_pairing_hash_js() -> String;

    #[wasm_bindgen(catch, js_namespace = locoBridge, js_name = readPairClipboard)]
    pub fn read_pair_clipboard() -> Result<js_sys::Promise, JsValue>;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "scanQrCode")]
    fn scan_qr_code_js(x: f32, y: f32) -> js_sys::Promise;

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "sandboxCheck")]
    fn sandbox_check_js(command: &str, box_id: &str) -> js_sys::Promise;

    /// `locoBridge.decryptEnvelope(rawKeyB64, nonceB64, ctB64) -> Promise<plaintext>`:
    /// AES-256-GCM decryption of an `EncryptedEnvelope` with the browser's
    /// `crypto.subtle`, for data fanned out through the Cloudflare DO.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "decryptEnvelope")]
    fn decrypt_envelope_js(raw_key_b64: &str, nonce_b64: &str, ct_b64: &str) -> js_sys::Promise;

    /// `locoBridge.sleep(ms) -> Promise`: a `setTimeout` promise for keepalive loops.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "sleep")]
    fn sleep_js(ms: f64) -> js_sys::Promise;

    /// `locoBridge.nowSecs() -> number`: `Date.now() / 1000`, for expiry math.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "nowSecs")]
    fn now_secs_js() -> f64;

    // # voxl Live Peek (Phase 3)

    /// `locoBridge.streamLayout(x, y, w, h)`: positions — and shows, on first call —
    /// the overlay `<canvas id="voxl-canvas">` exactly over the Live Peek sheet's
    /// frame area. The rect comes from `El::on_layout_tx` in view points, which on
    /// the web host are CSS pixels, so no further mapping is needed.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "streamLayout")]
    fn stream_layout_js(x: f32, y: f32, w: f32, h: f32);

    #[wasm_bindgen(js_namespace = locoBridge, js_name = "streamViewer")]
    pub fn stream_viewer(w: f32, h: f32, handle_y: f32, expanded: bool, upright: bool);

    /// `locoBridge.streamFrame(seq, tsUs, width, height, keyframe, codec, dataB64)`:
    /// decodes one `IrohMessage::StreamFrame` onto the overlay canvas — H.264 via a
    /// WebCodecs `VideoDecoder` (`avc1.42001f`), JPEG via `createImageBitmap`.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "streamFrame")]
    fn stream_frame_js(
        seq: f64,
        ts_us: f64,
        width: f32,
        height: f32,
        keyframe: bool,
        codec: &str,
        data_b64: &str,
    );

    /// `locoBridge.streamHide()`: hides the overlay canvas and closes the decoder.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "streamHide")]
    fn stream_hide_js();
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "paintCount")]
    pub fn paint_count() -> f64;

    /// `locoBridge.streamSetInput(enabled)`: gates remote-input capture on the canvas.
    /// Also mirrored into the net task so `StreamInput` commands are dropped there
    /// even if a JS hook ever slips past this gate.
    #[wasm_bindgen(js_namespace = locoBridge, js_name = "streamSetInput")]
    fn stream_set_input_js(enabled: bool);
}

/// A readable message from a rejected `JsValue`.
fn js_err(e: JsValue) -> String {
    let raw = e
        .as_string()
        .or_else(|| {
            let err = js_sys::Error::from(e);
            err.to_string().as_string()
        })
        .unwrap_or_else(|| "unknown browser error".into());
    raw.strip_prefix("Error: ").unwrap_or(&raw).to_string()
}

async fn await_promise(p: js_sys::Promise) -> Result<String, String> {
    let value = JsFuture::from(p).await.map_err(js_err)?;
    Ok(value.as_string().unwrap_or_default())
}

/// Runs the platform authenticator (Face ID) for a pending challenge.
pub async fn webauthn_assert(challenge_b64: &str, rp_id: &str) -> Result<String, String> {
    await_promise(webauthn_assert_js(challenge_b64, rp_id)).await
}

/// Enrolls a platform Face ID / Touch ID resident passkey.
pub async fn enroll_passkey(rp_id: &str) -> Result<String, String> {
    await_promise(enroll_passkey_js(rp_id)).await
}

/// Returns browser notification readiness (`granted` / `needs-homescreen` / etc.).
pub fn notification_status() -> String {
    notification_status_js()
}

/// Returns `true` when running inside an installed standalone PWA window.
pub fn is_standalone_pwa() -> bool {
    is_standalone_pwa_js()
}

/// Syncs the numeric home-screen app icon badge (0 clears it).
pub fn set_app_badge(count: u32) {
    set_app_badge_js(count as f64);
}

/// Reads and scrubs any `#/pair?...` hash from `window.location`.
pub fn read_pairing_hash() -> String {
    read_pairing_hash_js()
}

/// Opens the camera QR scanner if supported by the browser.
pub async fn scan_qr_code([x, y]: [f32; 2]) -> Result<String, String> {
    await_promise(scan_qr_code_js(x, y)).await
}

/// Runs an isolated check command against `POST /api/sandbox/check`.
pub async fn sandbox_check(command: &str, box_id: &str) -> Result<String, String> {
    await_promise(sandbox_check_js(command, box_id)).await
}

/// Subscribes this browser to blind Web Push wakes.
pub async fn push_subscribe() -> Result<String, String> {
    await_promise(push_subscribe_js()).await
}

/// Sends a blind test wake through the Worker's push plane.
pub async fn send_test_wake() -> Result<String, String> {
    await_promise(push_wake_js()).await
}

/// Decrypts an `EncryptedEnvelope` with WebCrypto AES-256-GCM.
pub async fn decrypt_envelope(
    raw_key_b64: &str,
    nonce_b64: &str,
    ct_b64: &str,
) -> Result<String, String> {
    await_promise(decrypt_envelope_js(raw_key_b64, nonce_b64, ct_b64)).await
}

/// `Date.now()/1000` — the browser's clock, for challenge expiry math.
pub fn now_secs() -> u64 {
    now_secs_js().max(0.0) as u64
}

/// Waits `ms` milliseconds on the browser event loop.
pub async fn sleep(ms: f64) {
    let _ = await_promise(sleep_js(ms)).await;
}

// # voxl Live Peek — the JS half lives in `web/bridge.js`.

/// Positions (and shows) the Live Peek overlay canvas over the sheet's frame
/// area. Called from the frame area's `on_layout_tx`, so the canvas follows the
/// sheet across detents and reopens.
pub fn stream_layout(rect: [f32; 4]) {
    stream_layout_js(rect[0], rect[1], rect[2], rect[3]);
}

/// Decodes one `StreamFrame` onto the overlay canvas.
#[allow(clippy::too_many_arguments)]
pub fn stream_frame(
    seq: u64,
    ts_us: u64,
    width: u16,
    height: u16,
    keyframe: bool,
    codec: &str,
    data_b64: &str,
) {
    stream_frame_js(
        seq as f64,
        ts_us as f64,
        f32::from(width),
        f32::from(height),
        keyframe,
        codec,
        data_b64,
    );
}

/// Hides the overlay canvas and closes the decoder (stream stopped).
pub fn stream_hide() {
    stream_hide_js();
}

/// Mirrors the Remote Input opt-in into the browser canvas *and* the net task's
/// `StreamInput` gate — defense in depth on both sides of the JS boundary.
pub fn stream_set_input(enabled: bool) {
    crate::net_wasm::set_remote_input(enabled);
    stream_set_input_js(enabled);
}

/// Fire-and-forget helpers the UI calls from press handlers; outcomes go to the
/// browser console (the UI already toasts optimistically at the press).
fn console_log(message: &str) {
    web_sys::console::log_1(&JsValue::from_str(message));
}

/// Subscribe to push wakes.
pub fn subscribe_push() {
    wasm_bindgen_futures::spawn_local(async move {
        match push_subscribe().await {
            Ok(summary) => console_log(&format!("push subscribed: {summary}")),
            Err(e) => console_log(&format!("push subscribe failed: {e}")),
        }
    });
}

/// Queue a blind test wake.
pub fn push_wake() {
    wasm_bindgen_futures::spawn_local(async move {
        match send_test_wake().await {
            Ok(summary) => console_log(&format!("wake queued: {summary}")),
            Err(e) => console_log(&format!("wake failed: {e}")),
        }
    });
}

/// Registers the PWA service worker (`sw.js`) from Rust via web-sys.
pub fn register_service_worker() {
    use wasm_bindgen::JsCast;

    let Some(window) = web_sys::window() else {
        console_log("no window: service worker skipped");
        return;
    };
    let sw = window.navigator().service_worker();
    let promise = sw.register("sw.js");
    wasm_bindgen_futures::spawn_local(async move {
        match JsFuture::from(promise).await {
            Ok(reg) => {
                let scope = reg
                    .dyn_ref::<web_sys::ServiceWorkerRegistration>()
                    .map(|r| r.scope())
                    .unwrap_or_default();
                console_log(&format!("service worker ready: {scope}"));
            }
            Err(e) => console_log(&format!("service worker failed: {}", js_err(e))),
        }
    });
}
pub fn now_fractional() -> f64 { now_secs_js() }

pub async fn approve_release(challenge:&str,node:&str,id:&str)->Result<String,String>{
    await_promise(approve_release_js(challenge,node,id)).await
}

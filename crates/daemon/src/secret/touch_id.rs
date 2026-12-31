//! One local prompt per pending release. Cancelling it leaves the phone option
//! available. There is no protocol operation for claiming Touch ID success.
use super::*;

#[cfg(any(target_os = "macos", test))]
pub(super) fn reason(p: &SecretReleasePayload) -> Option<String> {
    let caller = if p.peer_exe.is_empty() {
        format!("uid {} · pid {}", p.peer_uid, p.peer_pid)
    } else {
        format!("{} · uid {} · pid {}", p.peer_exe, p.peer_uid, p.peer_pid)
    };
    let delivery = match (&p.exec_env, &p.exec_command) {
        (Some(env), Some(args)) => format!("Run with {env}: {}", serde_json::to_string(args).ok()?),
        (None, None) => "Return directly to caller".into(),
        _ => return None,
    };
    let label = p.claimed_requester.as_deref().unwrap_or("unspecified");
    // Reject spoofed line breaks, direction overrides and oversized commands.
    // Never shorten the target or hide arguments in a local approval prompt.
    let safe = |s: &str| {
        !s.chars().any(|c| {
            c.is_control()
                || matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200e}'|'\u{200f}')
        })
    };
    if ![&caller, &delivery, label, &p.purpose]
        .into_iter()
        .all(|s| safe(s))
    {
        return None;
    }
    let text = format!(
        "Release {} for {}s?\nCaller: {caller}\nAgent (reported): {label}\nReason: {}\n{delivery}",
        p.reference, p.ttl_secs, p.purpose
    );
    (text.chars().count() <= 500).then_some(text)
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::ffi::{c_char, c_void};

    unsafe extern "C" {
        fn sl_touch_begin(
            reason: *const c_char,
            state: *mut c_void,
            reply: extern "C" fn(*mut c_void, bool),
        ) -> *mut c_void;
        fn sl_touch_cancel(handle: *mut c_void);
    }

    pub(super) struct Prompt(usize);
    impl Drop for Prompt {
        fn drop(&mut self) {
            // SAFETY: the unique retained LAContext is consumed exactly once.
            unsafe { sl_touch_cancel(self.0 as *mut c_void) }
        }
    }
    extern "C" fn reply(state: *mut c_void, success: bool) {
        // SAFETY: evaluatePolicy invokes its reply exactly once, including
        // invalidation. The box is independent of the Prompt lifetime.
        let sender = unsafe { Box::from_raw(state.cast::<oneshot::Sender<bool>>()) };
        let _ = sender.send(success);
    }
    pub(super) fn begin(text: String) -> Option<(Prompt, oneshot::Receiver<bool>)> {
        let text = CString::new(text).ok()?;
        let (tx, rx) = oneshot::channel::<bool>();
        let state = Box::into_raw(Box::new(tx));
        // SAFETY: native code copies the UTF-8 reason before returning and
        // takes ownership of the callback state only for a non-null handle.
        let context = unsafe { sl_touch_begin(text.as_ptr(), state.cast(), reply) };
        if context.is_null() {
            unsafe { drop(Box::from_raw(state)) };
            return None;
        }
        Some((Prompt(context as usize), rx))
    }
}

pub(super) fn enabled(ctx: &Ctx) -> bool {
    cfg!(target_os = "macos")
        && !cfg!(test)
        && crate::current_uid() != 0
        && std::env::var("SUDOLOCO_TOUCH_ID").as_deref() == Ok("1")
        && ctx
            .rules()
            .policy_script
            .is_none_or(|script| script.trim().is_empty())
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn approve(ctx: &Ctx, request: &SecretReleasePayload) -> bool {
    if ctx.disarmed() {
        return false;
    }
    let pending = ctx.secrets.pending.lock().unwrap();
    let Some(entry) = pending.get(&request.id) else {
        return false;
    };
    if entry.payload != *request || request.expires_at <= unix_now() {
        return false;
    }
    entry
        .tx
        .lock()
        .unwrap()
        .take()
        .is_some_and(|tx| tx.send(SecretVerdict::Approve).is_ok())
}

pub(super) async fn present(ctx: &Ctx, p: &SecretReleasePayload) -> bool {
    #[cfg(target_os = "macos")]
    if enabled(ctx)
        && let Some(text) = reason(p)
    {
        static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = SERIAL.lock().await;
        if ctx.disarmed() || p.expires_at <= unix_now() {
            return false;
        }
        if let Some((_prompt, rx)) = native::begin(text) {
            return rx.await == Ok(true) && enabled(ctx) && approve(ctx, p);
        }
    }
    let _ = (ctx, p);
    false
}

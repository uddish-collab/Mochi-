// Global show/hide for Momo's island. Author: Uddish.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Runtime};

/// True while the user has hidden Momo with the hotkey. The start-up routine in
/// lib.rs checks it, so it never shows Momo again against the user's wish.
static USER_HID: AtomicBool = AtomicBool::new(false);

pub fn user_hid() -> bool {
    USER_HID.load(Ordering::Relaxed)
}

pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let Some(win) = app.get_webview_window(crate::island::WINDOW_LABEL) else { return };
    let hide = win.is_visible().unwrap_or(true);
    USER_HID.store(hide, Ordering::Relaxed);
    if hide {
        let _ = win.hide();
    } else {
        let _ = win.show();
    }
}
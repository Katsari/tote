use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
#[cfg(not(target_os = "linux"))]
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
#[cfg(not(target_os = "linux"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(not(target_os = "linux"))]
use tauri::Wry;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tracing::{info, warn};

pub use crate::config::DEFAULT_SHORTCUT;
use crate::db::now_ms;
use crate::error::{ToteError, ToteResult};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const WINDOW_SHOWN_EVENT: &str = "tote://window-shown";
pub const WINDOW_MODE_EVENT: &str = "tote://window-mode-changed";
pub const SHORTCUT_ENV_VAR: &str = "TOTE_SHORTCUT";

/// Grace period after launching or showing the window during which spurious
/// X11 `Focused(false)` events do not auto-hide Tote.
pub const FOCUS_GRACE_MS: u64 = 400;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowModePayload {
    pub mode: &'static str,
}

pub struct WindowState {
    docked: AtomicBool,
    last_shown_ms: AtomicU64,
    #[cfg(not(target_os = "linux"))]
    dock_menu_item: Mutex<Option<CheckMenuItem<Wry>>>,
    #[cfg(target_os = "linux")]
    linux_tray_handle: Mutex<Option<crate::tray_linux::LinuxTrayHandle>>,
    active_shortcut: Mutex<Option<String>>,
    shortcut_registered: AtomicBool,
    shortcut_error: Mutex<Option<String>>,
}

impl std::fmt::Debug for WindowState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut s = f.debug_struct("WindowState");
        s.field("docked", &self.docked.load(Ordering::SeqCst))
            .field("last_shown_ms", &self.last_shown_ms.load(Ordering::SeqCst));
        #[cfg(not(target_os = "linux"))]
        s.field(
            "has_dock_menu_item",
            &self.dock_menu_item.lock().ok().is_some_and(|g| g.is_some()),
        );
        #[cfg(target_os = "linux")]
        s.field(
            "has_linux_tray_handle",
            &self.linux_tray_handle.lock().ok().is_some_and(|g| g.is_some()),
        );
        s.field("active_shortcut", &self.active_shortcut.lock().ok())
            .field("shortcut_registered", &self.shortcut_registered.load(Ordering::SeqCst))
            .field("shortcut_error", &self.shortcut_error.lock().ok())
            .finish()
    }
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            docked: AtomicBool::new(false),
            last_shown_ms: AtomicU64::new(current_ms()),
            #[cfg(not(target_os = "linux"))]
            dock_menu_item: Mutex::new(None),
            #[cfg(target_os = "linux")]
            linux_tray_handle: Mutex::new(None),
            active_shortcut: Mutex::new(None),
            shortcut_registered: AtomicBool::new(false),
            shortcut_error: Mutex::new(None),
        }
    }
}

fn current_ms() -> u64 {
    now_ms().max(0) as u64
}

impl WindowState {
    pub fn is_docked(&self) -> bool {
        self.docked.load(Ordering::SeqCst)
    }

    pub fn set_docked(&self, docked: bool) {
        self.docked.store(docked, Ordering::SeqCst);
    }

    pub fn mark_shown(&self) {
        self.last_shown_ms.store(current_ms(), Ordering::SeqCst);
    }

    pub fn within_focus_grace(&self) -> bool {
        let last = self.last_shown_ms.load(Ordering::SeqCst);
        current_ms().saturating_sub(last) < FOCUS_GRACE_MS
    }

    #[cfg(not(target_os = "linux"))]
    fn set_dock_menu_item(&self, item: CheckMenuItem<Wry>) {
        if let Ok(mut guard) = self.dock_menu_item.lock() {
            *guard = Some(item);
        }
    }

    #[cfg(target_os = "linux")]
    fn set_linux_tray_handle(&self, handle: crate::tray_linux::LinuxTrayHandle) {
        if let Ok(mut guard) = self.linux_tray_handle.lock() {
            *guard = Some(handle);
        }
    }

    fn sync_dock_menu_item(&self, _docked: bool) {
        #[cfg(not(target_os = "linux"))]
        if let Ok(guard) = self.dock_menu_item.lock() {
            if let Some(ref item) = *guard {
                let _ = item.set_checked(_docked);
            }
        }
        #[cfg(target_os = "linux")]
        {
            let handle = self
                .linux_tray_handle
                .lock()
                .ok()
                .and_then(|guard| guard.clone());
            if let Some(handle) = handle {
                let _ = handle.update(|_| {});
            }
        }
    }

    pub fn active_shortcut(&self) -> String {
        self.active_shortcut
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| DEFAULT_SHORTCUT.to_string())
    }

    pub fn is_shortcut_registered(&self) -> bool {
        self.shortcut_registered.load(Ordering::SeqCst)
    }

    pub fn shortcut_error(&self) -> Option<String> {
        self.shortcut_error.lock().ok().and_then(|g| g.clone())
    }

    fn set_shortcut_status(&self, shortcut: Option<String>, registered: bool, error: Option<String>) {
        if let Ok(mut guard) = self.active_shortcut.lock() {
            *guard = shortcut;
        }
        self.shortcut_registered.store(registered, Ordering::SeqCst);
        if let Ok(mut guard) = self.shortcut_error.lock() {
            *guard = error;
        }
    }
}

pub fn shortcut_from_env() -> Option<String> {
    std::env::var(SHORTCUT_ENV_VAR)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn resolve_initial_shortcut(saved: Option<&str>) -> String {
    if let Some(env_val) = shortcut_from_env() {
        return env_val;
    }
    if let Some(val) = saved.map(str::trim).filter(|s| !s.is_empty()) {
        return val.to_string();
    }
    DEFAULT_SHORTCUT.to_string()
}

pub fn show_main_window(app: &AppHandle, state: &WindowState) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    state.mark_shown();
    let _ = window.unminimize();
    window
        .show()
        .map_err(|e| ToteError::Window(e.to_string()))?;
    let _ = window.set_focus();
    let _ = app.emit(WINDOW_SHOWN_EVENT, ());
    Ok(())
}

pub fn hide_main_window(app: &AppHandle) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    window
        .hide()
        .map_err(|e| ToteError::Window(e.to_string()))?;
    Ok(())
}

pub fn toggle_main_window(app: &AppHandle, state: &WindowState) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    let visible = window.is_visible().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    if visible && focused {
        hide_main_window(app)
    } else {
        show_main_window(app, state)
    }
}

pub fn set_docked(app: &AppHandle, state: &WindowState, docked: bool) -> ToteResult<bool> {
    set_docked_with_tray_sync(app, state, docked, true)
}

pub(crate) fn set_docked_with_tray_sync(
    app: &AppHandle,
    state: &WindowState,
    docked: bool,
    sync_tray: bool,
) -> ToteResult<bool> {
    state.set_docked(docked);
    if sync_tray {
        state.sync_dock_menu_item(docked);
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.set_always_on_top(!docked);
    }
    let payload = WindowModePayload {
        mode: if docked { "docked" } else { "floating" },
    };
    let _ = app.emit(WINDOW_MODE_EVENT, payload);
    info!(mode = if docked { "docked" } else { "floating" }, "window mode updated");
    Ok(docked)
}

pub fn setup_window_events(app: &AppHandle, state: Arc<WindowState>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        warn!("main window missing during event setup");
        return;
    };
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            if !state.is_docked() && !state.within_focus_grace() {
                let _ = hide_main_window(&handle);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            // Keep the webview resident for instant reveal.
            api.prevent_close();
            let _ = hide_main_window(&handle);
        }
        _ => {}
    });
}

fn bind_shortcut_handler(
    app: &AppHandle,
    state: &Arc<WindowState>,
    shortcut: &str,
) -> Result<(), String> {
    let state_clone = Arc::clone(state);
    app.global_shortcut()
        .on_shortcut(shortcut, move |app_handle, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                let _ = toggle_main_window(app_handle, &state_clone);
            }
        })
        .map_err(|err| err.to_string())
}

pub fn register_global_shortcut(
    app: &AppHandle,
    state: &Arc<WindowState>,
    shortcut: &str,
) -> bool {
    let trimmed = shortcut.trim();
    match bind_shortcut_handler(app, state, trimmed) {
        Ok(()) => {
            state.set_shortcut_status(Some(trimmed.to_string()), true, None);
            info!(shortcut = trimmed, "registered global shortcut");
            true
        }
        Err(err) => {
            let msg = format!(
                "Could not register shortcut '{trimmed}': {err} (it may already be in use by another app)"
            );
            state.set_shortcut_status(Some(trimmed.to_string()), false, Some(msg));
            warn!(shortcut = trimmed, error = %err, "could not register global shortcut; continuing without it");
            false
        }
    }
}

pub fn rebind_global_shortcut(
    app: &AppHandle,
    state: &Arc<WindowState>,
    next_shortcut: &str,
) -> ToteResult<String> {
    let trimmed = next_shortcut.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "global shortcut cannot be empty".to_string(),
        ));
    }

    let previous = state.active_shortcut.lock().ok().and_then(|g| g.clone());
    let was_registered = state.is_shortcut_registered();

    if was_registered && previous.as_deref() == Some(trimmed) {
        return Ok(trimmed.to_string());
    }

    if was_registered {
        if let Some(ref prev) = previous {
            let _ = app.global_shortcut().unregister(prev.as_str());
        }
    }

    match bind_shortcut_handler(app, state, trimmed) {
        Ok(()) => {
            state.set_shortcut_status(Some(trimmed.to_string()), true, None);
            info!(shortcut = trimmed, "rebound global shortcut");
            Ok(trimmed.to_string())
        }
        Err(err) => {
            let msg = format!(
                "Could not register shortcut '{trimmed}': {err} (it may already be in use by another app)"
            );
            warn!(shortcut = trimmed, error = %err, "failed to rebind global shortcut");
            // Restore the previous shortcut when possible so Tote stays reachable.
            if was_registered {
                if let Some(ref prev) = previous {
                    if bind_shortcut_handler(app, state, prev).is_ok() {
                        state.set_shortcut_status(Some(prev.clone()), true, None);
                        return Err(ToteError::Window(msg));
                    }
                }
            }
            state.set_shortcut_status(previous, false, Some(msg.clone()));
            Err(ToteError::Window(msg))
        }
    }
}

#[cfg(target_os = "linux")]
pub fn setup_tray(app: &AppHandle, state: Arc<WindowState>) {
    if let Some(handle) = crate::tray_linux::spawn_linux_tray(app, Arc::clone(&state)) {
        state.set_linux_tray_handle(handle);
    }
}

#[cfg(not(target_os = "linux"))]
pub fn setup_tray(app: &AppHandle, state: Arc<WindowState>) {
    let Ok(show_item) = MenuItem::with_id(app, "show", "Show Tote", true, None::<&str>) else {
        return;
    };
    let Ok(dock_item) = CheckMenuItem::with_id(
        app,
        "toggle_dock",
        "Keep Window Open (Docked)",
        true,
        state.is_docked(),
        None::<&str>,
    ) else {
        return;
    };
    state.set_dock_menu_item(dock_item.clone());

    let Ok(sep) = PredefinedMenuItem::separator(app) else {
        return;
    };
    let Ok(quit_item) = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>) else {
        return;
    };
    let Ok(menu) = Menu::with_items(app, &[&show_item, &dock_item, &sep, &quit_item]) else {
        return;
    };

    let menu_state = Arc::clone(&state);
    let tray_state = Arc::clone(&state);
    let mut builder = TrayIconBuilder::with_id("tote-tray")
        .menu(&menu)
        .tooltip("Tote")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "show" => {
                let _ = show_main_window(app_handle, &menu_state);
            }
            "toggle_dock" => {
                let next = !menu_state.is_docked();
                let _ = set_docked(app_handle, &menu_state, next);
                if next {
                    let _ = show_main_window(app_handle, &menu_state);
                }
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = toggle_main_window(tray.app_handle(), &tray_state);
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(tauri::include_image!("icons/tray-icon.png"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(tauri::include_image!("icons/tray-icon.png"));
    }

    if let Err(err) = builder.build(app) {
        warn!(%err, "failed to build system tray icon");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_grace_window_is_active_right_after_mark_shown() {
        let state = WindowState::default();
        assert!(state.within_focus_grace());
        state.last_shown_ms.store(0, Ordering::SeqCst);
        assert!(!state.within_focus_grace());
        state.mark_shown();
        assert!(state.within_focus_grace());
    }

    #[test]
    fn resolves_saved_or_default_shortcut_when_env_unset() {
        if shortcut_from_env().is_some() {
            return;
        }
        assert_eq!(resolve_initial_shortcut(None), DEFAULT_SHORTCUT);
        assert_eq!(resolve_initial_shortcut(Some("   ")), DEFAULT_SHORTCUT);
        assert_eq!(resolve_initial_shortcut(Some("Ctrl+Alt+V")), "Ctrl+Alt+V");
    }
}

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
    open_at_cursor: AtomicBool,
    dragging: AtomicBool,
    last_shown_ms: AtomicU64,
    previous_x11_window: Mutex<Option<String>>,
    saved_editor_bounds: Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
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
            open_at_cursor: AtomicBool::new(true),
            dragging: AtomicBool::new(false),
            last_shown_ms: AtomicU64::new(current_ms()),
            previous_x11_window: Mutex::new(None),
            saved_editor_bounds: Mutex::new(None),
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

    pub fn is_open_at_cursor(&self) -> bool {
        self.open_at_cursor.load(Ordering::SeqCst)
    }

    pub fn set_open_at_cursor(&self, enabled: bool) {
        self.open_at_cursor.store(enabled, Ordering::SeqCst);
    }

    pub fn is_dragging(&self) -> bool {
        self.dragging.load(Ordering::SeqCst)
    }

    pub fn set_dragging(&self, dragging: bool) {
        self.dragging.store(dragging, Ordering::SeqCst);
    }

    pub fn set_previous_x11_window(&self, win_id: Option<String>) {
        if let Ok(mut guard) = self.previous_x11_window.lock() {
            *guard = win_id;
        }
    }

    pub fn previous_x11_window(&self) -> Option<String> {
        self.previous_x11_window.lock().ok().and_then(|g| g.clone())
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

/// Logical pixel offsets placing the center of the first clip row
/// (below the 44px header + ~80px search/filter strip) directly under the cursor.
const CURSOR_OFFSET_X_LOGICAL: f64 = 120.0;
const CURSOR_OFFSET_Y_LOGICAL: f64 = 142.0;
const WORK_AREA_MARGIN_LOGICAL: f64 = 8.0;

pub fn compute_cursor_window_position(
    cursor_x: f64,
    cursor_y: f64,
    win_w: i32,
    win_h: i32,
    work_x: i32,
    work_y: i32,
    work_w: i32,
    work_h: i32,
    scale_factor: f64,
) -> (i32, i32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let offset_x = (CURSOR_OFFSET_X_LOGICAL * scale).round() as i32;
    let offset_y = (CURSOR_OFFSET_Y_LOGICAL * scale).round() as i32;
    let margin = (WORK_AREA_MARGIN_LOGICAL * scale).round() as i32;

    let desired_x = cursor_x.round() as i32 - offset_x;
    let desired_y = cursor_y.round() as i32 - offset_y;

    let min_x = work_x + margin;
    let max_x = (work_x + work_w - win_w - margin).max(min_x);
    let min_y = work_y + margin;
    let max_y = (work_y + work_h - win_h - margin).max(min_y);

    (desired_x.clamp(min_x, max_x), desired_y.clamp(min_y, max_y))
}

fn capture_active_x11_window_id() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        if crate::paste::current_session_type() != "x11" {
            return None;
        }
        let output = std::process::Command::new("xdotool")
            .arg("getactivewindow")
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let id = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) {
            return Some(id);
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

fn position_window_at_cursor(app: &AppHandle, window: &tauri::WebviewWindow) {
    let Ok(cursor) = app.cursor_position() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let monitors = app.available_monitors().unwrap_or_default();
    let target_monitor = monitors
        .into_iter()
        .find(|m| {
            let pos = m.position();
            let msize = m.size();
            let x = cursor.x;
            let y = cursor.y;
            x >= pos.x as f64
                && x < (pos.x + msize.width as i32) as f64
                && y >= pos.y as f64
                && y < (pos.y + msize.height as i32) as f64
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    let Some(monitor) = target_monitor else {
        return;
    };
    let work = monitor.work_area();
    let (x, y) = compute_cursor_window_position(
        cursor.x,
        cursor.y,
        size.width as i32,
        size.height as i32,
        work.position.x,
        work.position.y,
        work.size.width as i32,
        work.size.height as i32,
        monitor.scale_factor(),
    );
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

pub fn show_main_window(app: &AppHandle, state: &WindowState) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    let already_focused = window.is_focused().unwrap_or(false);
    if !already_focused {
        if let Some(prev_win) = capture_active_x11_window_id() {
            state.set_previous_x11_window(Some(prev_win));
        }
        if state.is_open_at_cursor() && !state.is_docked() {
            position_window_at_cursor(app, &window);
        }
    }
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

const EDITOR_TARGET_W_LOGICAL: f64 = 1240.0;
const EDITOR_TARGET_H_LOGICAL: f64 = 820.0;
const EDITOR_MARGIN_LOGICAL: f64 = 32.0;

/// Computes expanded Image Editor window bounds anchored to the window's
/// current center (clamped to the active monitor's work area) so opening
/// Annotate never jumps the window to the monitor center.
pub fn compute_expanded_editor_bounds(
    cur_x: i32,
    cur_y: i32,
    cur_w: u32,
    cur_h: u32,
    work_x: i32,
    work_y: i32,
    work_w: i32,
    work_h: i32,
    scale_factor: f64,
) -> (i32, i32, u32, u32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let margin = (EDITOR_MARGIN_LOGICAL * scale).round() as i32;
    let max_w = (work_w - margin * 2).max(860);
    let max_h = (work_h - margin * 2).max(540);
    let target_w = ((EDITOR_TARGET_W_LOGICAL * scale).round() as i32)
        .max(cur_w as i32)
        .min(max_w) as u32;
    let target_h = ((EDITOR_TARGET_H_LOGICAL * scale).round() as i32)
        .max(cur_h as i32)
        .min(max_h) as u32;

    let center_x = cur_x + cur_w as i32 / 2;
    let center_y = cur_y + cur_h as i32 / 2;
    let desired_x = center_x - target_w as i32 / 2;
    let desired_y = center_y - target_h as i32 / 2;

    let min_x = work_x + margin;
    let max_x = (work_x + work_w - target_w as i32 - margin).max(min_x);
    let min_y = work_y + margin;
    let max_y = (work_y + work_h - target_h as i32 - margin).max(min_y);

    (
        desired_x.clamp(min_x, max_x),
        desired_y.clamp(min_y, max_y),
        target_w,
        target_h,
    )
}

/// Expands Tote's main window in place to a comfortable workspace while the
/// Image Editor is open (clamped to the active monitor's work area), and
/// restores the previous compact bounds when closed.
pub fn set_editor_window_expanded(
    app: &AppHandle,
    state: &WindowState,
    expanded: bool,
) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;

    if expanded {
        let Ok(cur_pos) = window.outer_position() else {
            return Ok(());
        };
        let Ok(cur_size) = window.outer_size() else {
            return Ok(());
        };

        if let Ok(mut guard) = state.saved_editor_bounds.lock() {
            if guard.is_none() {
                *guard = Some((cur_pos, cur_size));
            }
        }

        let monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| app.primary_monitor().ok().flatten());
        if let Some(monitor) = monitor {
            let work = monitor.work_area();
            let (target_x, target_y, target_w, target_h) = compute_expanded_editor_bounds(
                cur_pos.x,
                cur_pos.y,
                cur_size.width,
                cur_size.height,
                work.position.x,
                work.position.y,
                work.size.width as i32,
                work.size.height as i32,
                monitor.scale_factor(),
            );

            state.mark_shown();
            // Position before expanding so X11/Mutter doesn't clamp or shove
            // the larger window at the old edge before moving it.
            if target_x != cur_pos.x || target_y != cur_pos.y {
                let _ = window.set_position(tauri::PhysicalPosition::new(target_x, target_y));
            }
            if target_w != cur_size.width || target_h != cur_size.height {
                let _ = window.set_size(tauri::PhysicalSize::new(target_w, target_h));
            }
        }
    } else if let Some((pos, size)) = state
        .saved_editor_bounds
        .lock()
        .ok()
        .and_then(|mut g| g.take())
    {
        state.mark_shown();
        let cur_pos = window.outer_position().ok();
        let cur_size = window.outer_size().ok();
        // Shrink before restoring position so the smaller window never flashes outside bounds.
        if cur_size != Some(size) {
            let _ = window.set_size(size);
        }
        if cur_pos != Some(pos) {
            let _ = window.set_position(pos);
        }
    }

    Ok(())
}

pub fn toggle_main_window(app: &AppHandle, state: &WindowState) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    // On X11, XGrabKey briefly unfocuses the active window when a global shortcut fires,
    // so check visibility rather than focus to ensure pressing the shortcut closes Tote.
    if visible && !minimized {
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
            if !state.is_docked() && !state.within_focus_grace() && !state.is_dragging() {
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

    #[test]
    fn positions_first_clip_under_cursor_and_clamps_to_work_area() {
        // Middle of a 1920x1080 work area at 1x scale.
        assert_eq!(
            compute_cursor_window_position(900.0, 500.0, 860, 540, 0, 28, 1920, 1052, 1.0),
            (780, 358)
        );
        // Near top-left corner clamps to work-area origin + 8px margin.
        assert_eq!(
            compute_cursor_window_position(20.0, 30.0, 860, 540, 0, 28, 1920, 1052, 1.0),
            (8, 36)
        );
        // Near bottom-right corner clamps inside right/bottom edges.
        assert_eq!(
            compute_cursor_window_position(1910.0, 1070.0, 860, 540, 0, 28, 1920, 1052, 1.0),
            (1052, 532)
        );
        // HiDPI 2x scale doubles offsets and margins cleanly.
        assert_eq!(
            compute_cursor_window_position(1800.0, 1000.0, 1720, 1080, 0, 56, 3840, 2104, 2.0),
            (1560, 716)
        );
    }

    #[test]
    fn expands_editor_anchored_to_current_window_center() {
        // Off-center window near the left stays anchored around its center (530, 420),
        // clamped only by the 32px work-area margin rather than jumping to screen center.
        assert_eq!(
            compute_expanded_editor_bounds(100, 150, 860, 540, 0, 28, 1920, 1052, 1.0),
            (32, 60, 1240, 820)
        );

        // Window already slightly right of center stays centered on itself (1130, 570),
        // nudged inward just enough to keep the 32px right margin.
        assert_eq!(
            compute_expanded_editor_bounds(700, 300, 860, 540, 0, 28, 1920, 1052, 1.0),
            (510, 160, 1240, 820)
        );

        // Window already larger than default target is never shrunk.
        assert_eq!(
            compute_expanded_editor_bounds(100, 60, 1400, 900, 0, 28, 1920, 1052, 1.0),
            (100, 60, 1400, 900)
        );

        // HiDPI 2x scales target and margin proportionally.
        assert_eq!(
            compute_expanded_editor_bounds(800, 400, 1720, 1080, 0, 56, 3840, 2104, 2.0),
            (420, 120, 2480, 1640)
        );
    }
}

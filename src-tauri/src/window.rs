use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
#[cfg(not(target_os = "linux"))]
use tauri::Wry;
#[cfg(not(target_os = "linux"))]
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
#[cfg(not(target_os = "linux"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tracing::{info, warn};

pub use crate::config::DEFAULT_SHORTCUT;
use crate::config::setting_keys;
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowShownPayload {
    pub target_app: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PreviousWindow {
    pub x11_window_id: Option<String>,
    pub windows_hwnd: Option<isize>,
    pub app_name: Option<String>,
}

pub struct WindowState {
    docked: AtomicBool,
    open_at_cursor: AtomicBool,
    pinned_first: AtomicBool,
    dragging: AtomicBool,
    modal_dialog_open: AtomicBool,
    modal_dialog_lock: Mutex<usize>,
    hover_focus_active: AtomicBool,
    pending_size_restore: AtomicBool,
    last_shown_ms: AtomicU64,
    previous_window: Mutex<PreviousWindow>,
    saved_window_size: Mutex<Option<(u32, u32)>>,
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
            .field(
                "hover_focus_active",
                &self.hover_focus_active.load(Ordering::SeqCst),
            )
            .field("last_shown_ms", &self.last_shown_ms.load(Ordering::SeqCst));
        #[cfg(not(target_os = "linux"))]
        s.field(
            "has_dock_menu_item",
            &self.dock_menu_item.lock().ok().is_some_and(|g| g.is_some()),
        );
        #[cfg(target_os = "linux")]
        s.field(
            "has_linux_tray_handle",
            &self
                .linux_tray_handle
                .lock()
                .ok()
                .is_some_and(|g| g.is_some()),
        );
        s.field("active_shortcut", &self.active_shortcut.lock().ok())
            .field(
                "shortcut_registered",
                &self.shortcut_registered.load(Ordering::SeqCst),
            )
            .field("shortcut_error", &self.shortcut_error.lock().ok())
            .finish()
    }
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            docked: AtomicBool::new(false),
            open_at_cursor: AtomicBool::new(true),
            pinned_first: AtomicBool::new(true),
            dragging: AtomicBool::new(false),
            modal_dialog_open: AtomicBool::new(false),
            modal_dialog_lock: Mutex::new(0),
            hover_focus_active: AtomicBool::new(false),
            pending_size_restore: AtomicBool::new(false),
            last_shown_ms: AtomicU64::new(current_ms()),
            previous_window: Mutex::new(PreviousWindow::default()),
            saved_window_size: Mutex::new(None),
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

    pub fn is_pinned_first(&self) -> bool {
        self.pinned_first.load(Ordering::SeqCst)
    }

    pub fn set_pinned_first(&self, pinned_first: bool) {
        self.pinned_first.store(pinned_first, Ordering::SeqCst);
    }

    pub fn is_dragging(&self) -> bool {
        self.dragging.load(Ordering::SeqCst)
    }

    pub fn set_dragging(&self, dragging: bool) {
        self.dragging.store(dragging, Ordering::SeqCst);
    }

    pub fn is_hover_focus_active(&self) -> bool {
        self.hover_focus_active.load(Ordering::SeqCst)
    }

    pub fn set_hover_focus_active(&self, active: bool) {
        self.hover_focus_active.store(active, Ordering::SeqCst);
    }

    pub fn saved_window_size(&self) -> Option<(u32, u32)> {
        self.saved_window_size.lock().ok().and_then(|g| *g)
    }

    pub fn set_saved_window_size(&self, size: Option<(u32, u32)>) {
        if let Ok(mut guard) = self.saved_window_size.lock() {
            *guard = size;
        }
    }

    pub fn is_editor_expanded(&self) -> bool {
        self.saved_editor_bounds
            .lock()
            .ok()
            .is_some_and(|g| g.is_some())
    }

    pub fn is_modal_dialog_open(&self) -> bool {
        self.modal_dialog_open.load(Ordering::SeqCst)
    }

    /// Returns true when the main window should sit in the OS always-on-top layer.
    /// Floating mode stays above other windows only while acting as a quick-paste
    /// shelf; docking, expanding the screenshot editor, or opening a native modal
    /// dialog temporarily yields always-on-top so dialogs and other apps stay usable.
    pub fn should_be_always_on_top(&self) -> bool {
        !self.is_docked() && !self.is_editor_expanded() && !self.is_modal_dialog_open()
    }

    pub fn acquire_modal_dialog_lock(self: &Arc<Self>) -> ModalDialogLock {
        let mut count = self
            .modal_dialog_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let outermost = *count == 0;
        *count += 1;
        self.modal_dialog_open.store(true, Ordering::SeqCst);
        ModalDialogLock {
            state: Arc::clone(self),
            outermost,
            released: false,
        }
    }

    fn release_modal_dialog_with(&self, on_last_closed: impl FnOnce()) {
        let mut count = self
            .modal_dialog_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *count == 0 {
            return;
        }
        self.mark_shown();
        *count -= 1;
        if *count == 0 {
            self.modal_dialog_open.store(false, Ordering::SeqCst);
            on_last_closed();
        }
    }

    /// Returns true when losing window focus should auto-hide Tote.
    /// Skipped while docked, dragging out, showing a native modal dialog,
    /// inside the post-show focus grace window, or under Hyprland
    /// `input:follow_mouse = 1` where cursor exit immediately transfers focus
    /// to another window.
    pub fn should_hide_on_focus_loss(&self) -> bool {
        !self.is_docked()
            && !self.is_editor_expanded()
            && !self.is_hover_focus_active()
            && !self.within_focus_grace()
            && !self.is_dragging()
            && !self.is_modal_dialog_open()
    }

    pub fn refresh_hover_focus_sync(&self) -> bool {
        let active = detect_hover_focus_active();
        self.set_hover_focus_active(active);
        active
    }

    pub fn set_previous_window(&self, prev: PreviousWindow) {
        if let Ok(mut guard) = self.previous_window.lock() {
            *guard = prev;
        }
    }

    pub fn previous_window(&self) -> PreviousWindow {
        self.previous_window
            .lock()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn previous_x11_window(&self) -> Option<String> {
        self.previous_window().x11_window_id
    }

    pub fn previous_windows_hwnd(&self) -> Option<isize> {
        self.previous_window().windows_hwnd
    }

    pub fn target_app_name(&self) -> Option<String> {
        self.previous_window().app_name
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

    fn set_shortcut_status(
        &self,
        shortcut: Option<String>,
        registered: bool,
        error: Option<String>,
    ) {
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

/// Logical pixel offsets placing the center of the first clip row directly under the cursor.
/// Root `html` font-size is 14px (`main.css`), so:
/// 42px ToteHeader (`h-12`) + 38.5px search bar (`h-11`) + 6px list padding + 15.75px half-row (`h-9` = 31.5px) = 102.25px,
/// plus 26px (= 128.25px) when the "Pinned" section header is shown above the first row.
const CURSOR_OFFSET_X_LOGICAL: f64 = 120.0;
const CURSOR_OFFSET_Y_PLAIN_LOGICAL: f64 = 102.0;
const CURSOR_OFFSET_Y_PINNED_HEADER_LOGICAL: f64 = 128.0;
const WORK_AREA_MARGIN_LOGICAL: f64 = 8.0;

#[allow(clippy::too_many_arguments)]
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
    has_pinned_header: bool,
) -> (i32, i32) {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let offset_y_logical = if has_pinned_header {
        CURSOR_OFFSET_Y_PINNED_HEADER_LOGICAL
    } else {
        CURSOR_OFFSET_Y_PLAIN_LOGICAL
    };
    let offset_x = (CURSOR_OFFSET_X_LOGICAL * scale).round() as i32;
    let offset_y = (offset_y_logical * scale).round() as i32;
    let margin = (WORK_AREA_MARGIN_LOGICAL * scale).round() as i32;

    let desired_x = cursor_x.round() as i32 - offset_x;
    let desired_y = cursor_y.round() as i32 - offset_y;

    let min_x = work_x + margin;
    let max_x = (work_x + work_w - win_w - margin).max(min_x);
    let min_y = work_y + margin;
    let max_y = (work_y + work_h - win_h - margin).max(min_y);

    (desired_x.clamp(min_x, max_x), desired_y.clamp(min_y, max_y))
}

pub fn is_ignorable_windows_class(class_name: &str) -> bool {
    matches!(
        class_name.trim(),
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "NotifyIconOverflowWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "TaskListThumbnailWnd"
            | "XamlExplorerHostIslandWindow"
            | "Progman"
            | "WorkerW"
    )
}

const MIN_WINDOW_W: u32 = 360;
const MIN_WINDOW_H: u32 = 420;
const MAX_WINDOW_W: u32 = 3840;
const MAX_WINDOW_H: u32 = 2160;

pub fn parse_window_size(raw: Option<&str>) -> Option<(u32, u32)> {
    let trimmed = raw?.trim();
    let (w_str, h_str) = trimmed.split_once(['x', 'X'])?;
    let w = w_str.trim().parse::<u32>().ok()?;
    let h = h_str.trim().parse::<u32>().ok()?;
    if w < MIN_WINDOW_W || h < MIN_WINDOW_H {
        return None;
    }
    Some((w.min(MAX_WINDOW_W), h.min(MAX_WINDOW_H)))
}

pub fn format_window_size(w: u32, h: u32) -> String {
    format!("{w}x{h}")
}

fn physical_to_logical_size(
    size: tauri::PhysicalSize<u32>,
    scale_factor: f64,
) -> Option<(u32, u32)> {
    if size.width == 0 || size.height == 0 {
        return None;
    }
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let lw = ((size.width as f64) / scale).round() as u32;
    let lh = ((size.height as f64) / scale).round() as u32;
    if lw < MIN_WINDOW_W || lh < MIN_WINDOW_H {
        return None;
    }
    Some((lw.min(MAX_WINDOW_W), lh.min(MAX_WINDOW_H)))
}

fn persist_window_size(app: &AppHandle, size: (u32, u32)) {
    if let Some(app_state) = app.try_state::<crate::commands::AppState>()
        && let Ok(db) = app_state.db.lock()
    {
        let encoded = format_window_size(size.0, size.1);
        let existing = db.get_setting(setting_keys::WINDOW_SIZE).ok().flatten();
        if existing.as_deref() != Some(encoded.as_str()) {
            let _ = db.set_setting(setting_keys::WINDOW_SIZE, &encoded);
        }
    }
}

/// Parses Chromium/Vivaldi/Brave/Edge web-app (PWA) window classes such as
/// `chrome-discord.com__channels_@me-Default` or `vivaldi-chatgpt.com__-Default`
/// into clean app names like `Discord` or `ChatGPT`.
fn humanize_chromium_pwa_class(raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    let rest = [
        "chrome-",
        "chromium-",
        "vivaldi-",
        "brave-",
        "msedge-",
        "edge-",
    ]
    .into_iter()
    .find_map(|prefix| lower.strip_prefix(prefix))?;

    // Chromium PWAs encode the host before `__` or before `-Default` / `-Profile_N`.
    let host_part = rest.split("__").next().unwrap_or(rest);
    let host = host_part
        .split('-')
        .next()
        .unwrap_or(host_part)
        .trim_end_matches('.');
    if !host.contains('.') {
        return None;
    }

    let known = match host {
        "discord.com" | "ptb.discord.com" | "canary.discord.com" => Some("Discord"),
        "web.whatsapp.com" | "whatsapp.com" => Some("WhatsApp"),
        "chatgpt.com" | "chat.openai.com" => Some("ChatGPT"),
        "claude.ai" => Some("Claude"),
        "gemini.google.com" => Some("Gemini"),
        "mail.google.com" => Some("Gmail"),
        "calendar.google.com" => Some("Google Calendar"),
        "docs.google.com" => Some("Google Docs"),
        "sheets.google.com" => Some("Google Sheets"),
        "drive.google.com" => Some("Google Drive"),
        "meet.google.com" => Some("Google Meet"),
        "github.com" => Some("GitHub"),
        "app.slack.com" | "slack.com" => Some("Slack"),
        "linear.app" => Some("Linear"),
        "www.notion.so" | "notion.so" => Some("Notion"),
        "www.figma.com" | "figma.com" => Some("Figma"),
        "x.com" | "twitter.com" => Some("X"),
        "www.youtube.com" | "youtube.com" | "music.youtube.com" => Some("YouTube"),
        "web.telegram.org" => Some("Telegram"),
        "open.spotify.com" => Some("Spotify"),
        _ => None,
    };
    if let Some(name) = known {
        return Some(name.to_string());
    }

    let stripped_sub = host
        .strip_prefix("www.")
        .or_else(|| host.strip_prefix("app."))
        .or_else(|| host.strip_prefix("web."))
        .unwrap_or(host);
    let label = stripped_sub.split('.').next().unwrap_or(stripped_sub);
    let mut chars = label.chars();
    let first = chars.next()?;
    let mut titled = first.to_uppercase().to_string();
    titled.push_str(chars.as_str());
    Some(titled)
}

/// Converts raw executable or WM_CLASS identifiers into clean, human-readable
/// app names for paste target hints. Returns `None` for Tote itself or blank values.
pub fn humanize_app_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let stripped = trimmed
        .strip_suffix(".exe")
        .or_else(|| trimmed.strip_suffix(".EXE"))
        .unwrap_or(trimmed)
        .trim();
    if stripped.is_empty() {
        return None;
    }

    let lower = stripped.to_ascii_lowercase();
    if matches!(lower.as_str(), "tote" | "dev.tote.desktop" | "tote.desktop") {
        return None;
    }

    if let Some(pwa_name) = humanize_chromium_pwa_class(stripped) {
        return Some(pwa_name);
    }

    let known = match lower.as_str() {
        "chrome"
        | "google-chrome"
        | "google-chrome-stable"
        | "google-chrome-beta"
        | "google-chrome-unstable"
        | "chromium"
        | "chromium-browser" => Some("Chrome"),
        "msedge" | "microsoft-edge" | "microsoft-edge-stable" => Some("Edge"),
        "firefox" | "firefox-esr" | "navigator" => Some("Firefox"),
        "brave" | "brave-browser" | "brave-browser-beta" => Some("Brave"),
        "vivaldi" | "vivaldi-bin" | "vivaldi-stable" | "vivaldi-snapshot" => Some("Vivaldi"),
        "arc" => Some("Arc"),
        "code" | "code-oss" | "codium" | "vscodium" => Some("VS Code"),
        "cursor" => Some("Cursor"),
        "zed" => Some("Zed"),
        "winword" => Some("Word"),
        "excel" => Some("Excel"),
        "powerpnt" => Some("PowerPoint"),
        "outlook" | "olk" => Some("Outlook"),
        "onenote" => Some("OneNote"),
        "notepad" => Some("Notepad"),
        "notepad++" => Some("Notepad++"),
        "windowsterminal" | "wt" | "org.gnome.terminal" | "gnome-terminal-server" => {
            Some("Terminal")
        }
        "powershell" | "pwsh" => Some("PowerShell"),
        "cmd" => Some("Command Prompt"),
        "wezterm-gui" | "org.wezfurlong.wezterm" => Some("WezTerm"),
        "com.mitchellh.ghostty" | "ghostty" => Some("Ghostty"),
        "alacritty" => Some("Alacritty"),
        "kitty" => Some("Kitty"),
        "slack" => Some("Slack"),
        "discord" => Some("Discord"),
        "whatsapp" | "whatsapp.root" => Some("WhatsApp"),
        "telegram" | "telegram-desktop" | "org.telegram.desktop" => Some("Telegram"),
        "ms-teams" | "teams" => Some("Teams"),
        "notion" => Some("Notion"),
        "obsidian" => Some("Obsidian"),
        "figma" => Some("Figma"),
        "explorer" => Some("File Explorer"),
        "nautilus" | "org.gnome.nautilus" => Some("Files"),
        _ => None,
    };
    if let Some(name) = known {
        return Some(name.to_string());
    }

    // Strip reverse-DNS prefixes like `org.gnome.TextEditor` or `com.slack.Slack`.
    let base = if stripped.contains('.') && !stripped.contains(' ') {
        stripped.rsplit('.').next().unwrap_or(stripped)
    } else {
        stripped
    };

    let cleaned = base.replace(['-', '_'], " ");
    let mut words = Vec::new();
    for word in cleaned.split_whitespace() {
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            if word.chars().any(|c| c.is_uppercase()) && word.chars().any(|c| c.is_lowercase()) {
                words.push(word.to_string());
            } else {
                let mut titled = first.to_uppercase().to_string();
                titled.push_str(&chars.as_str().to_ascii_lowercase());
                words.push(titled);
            }
        }
    }
    let result = words.join(" ");
    if result.is_empty() {
        None
    } else {
        Some(result)
    }
}

#[cfg(target_os = "windows")]
fn windows_hwnd_class_name(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;

    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..len as usize]))
}

#[cfg(target_os = "windows")]
fn windows_hwnd_title(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowTextW;

    let mut buf = [0u16; 256];
    let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return None;
    }
    let title = String::from_utf16_lossy(&buf[..len as usize])
        .trim()
        .to_string();
    if title.is_empty() { None } else { Some(title) }
}

#[cfg(target_os = "windows")]
fn windows_hwnd_app_name(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let exe = crate::clipboard::parse_windows_exe_name(&path)?;
        if exe.eq_ignore_ascii_case("ApplicationFrameHost") {
            return windows_hwnd_title(hwnd).and_then(|title| {
                let segment = title.rsplit(" - ").next().unwrap_or(&title).trim();
                if segment.is_empty() {
                    None
                } else {
                    Some(segment.to_string())
                }
            });
        }
        humanize_app_name(&exe)
    }
}

#[cfg(target_os = "windows")]
fn is_valid_windows_paste_target(
    hwnd: windows_sys::Win32::Foundation::HWND,
    own_pid: u32,
) -> Option<windows_sys::Win32::Foundation::HWND> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GA_ROOT, GetAncestor, GetWindowThreadProcessId, IsWindow,
    };

    unsafe {
        if hwnd.is_null() || IsWindow(hwnd) == 0 {
            return None;
        }
        let root = GetAncestor(hwnd, GA_ROOT);
        let candidate = if !root.is_null() { root } else { hwnd };
        if IsWindow(candidate) == 0 {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(candidate, &mut pid);
        if pid == 0 || pid == own_pid {
            return None;
        }
        if let Some(class_name) = windows_hwnd_class_name(candidate) {
            if is_ignorable_windows_class(&class_name) {
                return None;
            }
        }
        Some(candidate)
    }
}

#[cfg(target_os = "windows")]
fn capture_windows_previous_window() -> Option<PreviousWindow> {
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    unsafe {
        let own_pid = GetCurrentProcessId();
        let target = is_valid_windows_paste_target(GetForegroundWindow(), own_pid)?;
        Some(PreviousWindow {
            x11_window_id: None,
            windows_hwnd: Some(target as isize),
            app_name: windows_hwnd_app_name(target),
        })
    }
}

/// Grants foreground permission to the target window's process while Tote still
/// owns the foreground lock, before hiding Tote or running `SendInput`.
pub fn prepare_windows_focus_handoff(_target_hwnd: Option<isize>) {
    #[cfg(target_os = "windows")]
    if let Some(raw_hwnd) = _target_hwnd {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            ASFW_ANY, AllowSetForegroundWindow, GetWindowThreadProcessId, IsWindow,
        };

        let hwnd = raw_hwnd as HWND;
        unsafe {
            if !hwnd.is_null() && IsWindow(hwnd) != 0 {
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid != 0 {
                    AllowSetForegroundWindow(pid);
                } else {
                    AllowSetForegroundWindow(ASFW_ANY);
                }
            }
        }
    }
}

/// Parses the 1- or 2-line stdout of `xdotool getactivewindow getwindowclassname`.
pub fn parse_xdotool_active_window_output(stdout: &str) -> Option<(String, Option<String>)> {
    let mut lines = stdout.lines().map(str::trim).filter(|l| !l.is_empty());
    let id = lines.next()?.to_string();
    if !id.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let class = lines.next().map(ToString::to_string);
    Some((id, class))
}

fn capture_previous_window() -> Option<PreviousWindow> {
    #[cfg(target_os = "windows")]
    {
        capture_windows_previous_window()
    }

    #[cfg(target_os = "linux")]
    {
        if crate::paste::current_session_type() == "x11" {
            // Try chaining both subcommands into one spawn first; if xdotool is older
            // (Ubuntu / Pop!_OS 22.04 ships 3.20160805 without `getwindowclassname`),
            // fall back to `xdotool getactivewindow` + `xprop` via `x11_window_class`.
            let (id, chained_class) = match std::process::Command::new("xdotool")
                .args(["getactivewindow", "getwindowclassname"])
                .output()
            {
                Ok(output) if output.status.success() => {
                    parse_xdotool_active_window_output(&String::from_utf8_lossy(&output.stdout))?
                }
                _ => {
                    let fallback = std::process::Command::new("xdotool")
                        .arg("getactivewindow")
                        .output()
                        .ok()?;
                    if !fallback.status.success() {
                        return None;
                    }
                    parse_xdotool_active_window_output(&String::from_utf8_lossy(&fallback.stdout))?
                }
            };
            let raw_class = chained_class.or_else(|| crate::clipboard::x11_window_class(&id));
            if let Some(ref cls) = raw_class
                && (cls.eq_ignore_ascii_case("tote")
                    || cls.eq_ignore_ascii_case("dev.tote.desktop"))
            {
                return None;
            }
            let app_name = raw_class.as_deref().and_then(humanize_app_name);
            return Some(PreviousWindow {
                x11_window_id: Some(id),
                windows_hwnd: None,
                app_name,
            });
        }

        let app_name = crate::clipboard::detect_active_app()
            .as_deref()
            .and_then(humanize_app_name);
        app_name.map(|name| PreviousWindow {
            x11_window_id: None,
            windows_hwnd: None,
            app_name: Some(name),
        })
    }

    #[cfg(target_os = "macos")]
    {
        let app_name = crate::clipboard::detect_active_app()
            .as_deref()
            .and_then(humanize_app_name);
        app_name.map(|name| PreviousWindow {
            x11_window_id: None,
            windows_hwnd: None,
            app_name: Some(name),
        })
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

fn position_window_at_cursor(app: &AppHandle, window: &tauri::WebviewWindow, state: &WindowState) {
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
    let has_pinned_header = state.is_pinned_first()
        && app
            .try_state::<crate::commands::AppState>()
            .and_then(|s| s.db.lock().ok()?.has_pinned_and_unpinned_clips().ok())
            .unwrap_or(false);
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
        has_pinned_header,
    );
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

/// Parses the integer value from `hyprctl -j getoption input:follow_mouse`
/// (e.g. `{"option":"input:follow_mouse","int":1,"set":true}`).
pub fn parse_hyprland_follow_mouse(raw: &str) -> Option<i64> {
    let json: serde_json::Value = serde_json::from_str(raw).ok()?;
    json.get("int").and_then(|v| v.as_i64())
}

/// Returns true when Hyprland's `input:follow_mouse` mode transfers keyboard
/// focus on cursor movement (`1`). Modes `0`, `2`, and `3` do not blur on hover.
/// Falls back to `true` if `hyprctl` output is unavailable inside a Hyprland
/// session because Hyprland's built-in default is `1`.
pub fn is_hyprland_hover_focus_value(value: Option<i64>) -> bool {
    value.map(|v| v == 1).unwrap_or(true)
}

#[cfg(target_os = "linux")]
fn is_hyprland_session() -> bool {
    std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some_and(|v| !v.is_empty())
}

fn detect_hover_focus_active() -> bool {
    #[cfg(target_os = "linux")]
    {
        if !is_hyprland_session() {
            return false;
        }
        let parsed = std::process::Command::new("hyprctl")
            .args(["-j", "getoption", "input:follow_mouse"])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| parse_hyprland_follow_mouse(&String::from_utf8_lossy(&out.stdout)));
        is_hyprland_hover_focus_value(parsed)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

pub fn show_main_window(app: &AppHandle, state: &WindowState) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    let already_focused = window.is_focused().unwrap_or(false);
    let saved_size = if !state.is_editor_expanded() {
        state.saved_window_size()
    } else {
        None
    };
    if !already_focused {
        // Replace (or clear) previous_window on every show so opening Tote on an
        // empty desktop never keeps a stale paste target from an earlier workspace.
        state.set_previous_window(capture_previous_window().unwrap_or_default());
        if let Some((lw, lh)) = saved_size {
            let _ = window.set_size(tauri::LogicalSize::new(lw as f64, lh as f64));
        }
        if state.is_open_at_cursor() && !state.is_docked() {
            position_window_at_cursor(app, &window, state);
        }
    }
    state
        .pending_size_restore
        .store(saved_size.is_some(), Ordering::SeqCst);
    state.mark_shown();
    let _ = window.unminimize();
    window
        .show()
        .map_err(|e| ToteError::Window(e.to_string()))?;
    if let Some((lw, lh)) = saved_size
        && let (Ok(inner), Ok(scale)) = (window.inner_size(), window.scale_factor())
        && let Some((cur_w, cur_h)) = physical_to_logical_size(inner, scale)
        && (cur_w.abs_diff(lw) > 2 || cur_h.abs_diff(lh) > 2)
    {
        let _ = window.set_size(tauri::LogicalSize::new(lw as f64, lh as f64));
    }
    let _ = window.set_focus();
    let _ = app.emit(
        WINDOW_SHOWN_EVENT,
        WindowShownPayload {
            target_app: state.target_app_name(),
        },
    );
    Ok(())
}

pub fn hide_main_window(app: &AppHandle) -> ToteResult<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| ToteError::Window("main window not found".to_string()))?;
    if let Some(app_state) = app.try_state::<crate::commands::AppState>() {
        let ws = &app_state.window_state;
        if !ws.is_editor_expanded() {
            if !ws.within_focus_grace()
                && window.is_visible().unwrap_or(false)
                && let (Ok(inner), Ok(scale)) = (window.inner_size(), window.scale_factor())
                && let Some(logical) = physical_to_logical_size(inner, scale)
            {
                ws.set_saved_window_size(Some(logical));
            }
            if let Some(saved) = ws.saved_window_size() {
                persist_window_size(app, saved);
            }
        }
    }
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
#[allow(clippy::too_many_arguments)]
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

        if let Ok(mut guard) = state.saved_editor_bounds.lock()
            && guard.is_none()
        {
            *guard = Some((cur_pos, cur_size));
        }

        // Drop always-on-top while the large screenshot editor is open so native Save As
        // dialogs and other windows are never trapped behind Tote on X11, Wayland, or Windows.
        let _ = window.set_always_on_top(false);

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
            apply_window_bounds_atomically(
                &window, cur_pos, cur_size, target_x, target_y, target_w, target_h,
            );
        }
    } else if let Some((pos, size)) = state
        .saved_editor_bounds
        .lock()
        .ok()
        .and_then(|mut g| g.take())
    {
        state.mark_shown();
        let cur_pos = window.outer_position().unwrap_or(pos);
        let cur_size = window.outer_size().unwrap_or(size);
        apply_window_bounds_atomically(
            &window,
            cur_pos,
            cur_size,
            pos.x,
            pos.y,
            size.width,
            size.height,
        );
        let _ = window.set_always_on_top(state.should_be_always_on_top());
    } else if !expanded {
        let _ = window.set_always_on_top(state.should_be_always_on_top());
    }

    Ok(())
}

/// Applies position + size together on the UI main thread (or via a single `SetWindowPos`
/// call on Windows) so X11/Mutter and Windows do not paint an intermediate moved-before-resized frame.
fn apply_window_bounds_atomically(
    window: &tauri::WebviewWindow,
    cur_pos: tauri::PhysicalPosition<i32>,
    cur_size: tauri::PhysicalSize<u32>,
    target_x: i32,
    target_y: i32,
    target_w: u32,
    target_h: u32,
) {
    let pos_changed = target_x != cur_pos.x || target_y != cur_pos.y;
    let size_changed = target_w != cur_size.width || target_h != cur_size.height;
    if !pos_changed && !size_changed {
        return;
    }

    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
        };
        // SAFETY: `hwnd.0` is a valid HWND owned by Tauri for the main window.
        let ok = unsafe {
            SetWindowPos(
                hwnd.0 as _,
                std::ptr::null_mut(),
                target_x,
                target_y,
                target_w as i32,
                target_h as i32,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
        if ok != 0 {
            return;
        }
    }

    let win = window.clone();
    let growing = target_w > cur_size.width || target_h > cur_size.height;
    let _ = window.run_on_main_thread(move || {
        if growing {
            if pos_changed {
                let _ = win.set_position(tauri::PhysicalPosition::new(target_x, target_y));
            }
            if size_changed {
                let _ = win.set_size(tauri::PhysicalSize::new(target_w, target_h));
            }
        } else {
            if size_changed {
                let _ = win.set_size(tauri::PhysicalSize::new(target_w, target_h));
            }
            if pos_changed {
                let _ = win.set_position(tauri::PhysicalPosition::new(target_x, target_y));
            }
        }
    });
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

pub fn parse_window_mode_docked(raw: Option<&str>) -> bool {
    raw.map(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "docked" | "true" | "1"
        )
    })
    .unwrap_or(false)
}

pub fn format_window_mode(docked: bool) -> &'static str {
    if docked { "docked" } else { "floating" }
}

/// RAII counter guard keeping `WindowState::is_modal_dialog_open()` true while
/// a native file picker is open, and refreshing focus grace before releasing.
pub struct ModalDialogLock {
    state: Arc<WindowState>,
    outermost: bool,
    released: bool,
}

impl ModalDialogLock {
    pub fn is_outermost(&self) -> bool {
        self.outermost
    }

    fn release_with(&mut self, on_last_closed: impl FnOnce()) {
        if self.released {
            return;
        }
        self.released = true;
        self.state.release_modal_dialog_with(on_last_closed);
    }
}

impl Drop for ModalDialogLock {
    fn drop(&mut self) {
        self.release_with(|| {});
    }
}

/// RAII guard for native OS modal dialogs launched from Tote: suppresses
/// blur-to-hide and temporarily suspends floating `always_on_top` so the OS
/// dialog opens in front of Tote, restoring both and refocusing Tote on drop.
pub struct ModalDialogGuard {
    app: AppHandle,
    state: Arc<WindowState>,
    lock: ModalDialogLock,
}

impl Drop for ModalDialogGuard {
    fn drop(&mut self) {
        let app = &self.app;
        let state = &self.state;
        self.lock.release_with(|| {
            if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = win.set_always_on_top(state.should_be_always_on_top());
                let _ = win.set_focus();
            }
        });
    }
}

pub fn begin_modal_dialog(app: &AppHandle, state: &Arc<WindowState>) -> ModalDialogGuard {
    let lock = state.acquire_modal_dialog_lock();
    if lock.is_outermost()
        && let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL)
    {
        let _ = win.set_always_on_top(false);
    }
    ModalDialogGuard {
        app: app.clone(),
        state: Arc::clone(state),
        lock,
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
    let mode = format_window_mode(docked);
    state.set_docked(docked);
    if sync_tray {
        state.sync_dock_menu_item(docked);
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.set_always_on_top(state.should_be_always_on_top());
    }
    if let Some(app_state) = app.try_state::<crate::commands::AppState>() {
        match app_state.db.lock() {
            Ok(db) => {
                if let Err(err) = db.set_setting(setting_keys::WINDOW_MODE, mode) {
                    warn!(%err, mode, "failed to persist window mode");
                }
            }
            Err(err) => {
                warn!(%err, mode, "failed to lock database to persist window mode");
            }
        }
    }
    let payload = WindowModePayload { mode };
    let _ = app.emit(WINDOW_MODE_EVENT, payload);
    info!(mode, "window mode updated");
    Ok(docked)
}

#[cfg(target_os = "linux")]
const WEB_PROCESS_RELOAD_COOLDOWN_MS: u64 = 5_000;

#[cfg(target_os = "linux")]
fn install_linux_webkit_recovery(window: &tauri::WebviewWindow) {
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

    let last_reload_ms = Arc::new(AtomicU64::new(0));
    let _ = window.with_webview(move |platform_webview| {
        let webview = platform_webview.inner();
        let last_reload = Arc::clone(&last_reload_ms);
        webview.connect_web_process_terminated(move |wv, reason| {
            if reason == WebProcessTerminationReason::TerminatedByApi {
                return;
            }
            let now = current_ms();
            let prev = last_reload.load(Ordering::SeqCst);
            if now.saturating_sub(prev) < WEB_PROCESS_RELOAD_COOLDOWN_MS {
                warn!(
                    ?reason,
                    "WebKitWebProcess terminated repeatedly; skipping auto-reload"
                );
                return;
            }
            last_reload.store(now, Ordering::SeqCst);
            warn!(
                ?reason,
                "WebKitWebProcess terminated unexpectedly; reloading webview"
            );
            wv.reload();
        });
    });
}

pub fn setup_window_events(app: &AppHandle, state: Arc<WindowState>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        warn!("main window missing during event setup");
        return;
    };
    #[cfg(target_os = "linux")]
    install_linux_webkit_recovery(&window);
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(phys_size) => {
            if state.is_editor_expanded() {
                return;
            }
            let Some(win) = handle.get_webview_window(MAIN_WINDOW_LABEL) else {
                return;
            };
            if !win.is_visible().unwrap_or(false) {
                return;
            }
            let scale = win.scale_factor().unwrap_or(1.0);
            let Some((lw, lh)) = physical_to_logical_size(*phys_size, scale) else {
                return;
            };
            if state.within_focus_grace() {
                // On Hyprland/GTK3 Wayland, remapping a hidden window can emit a
                // configure event with the initial 860x540 size. Re-apply the user's
                // saved size once instead of overwriting it.
                if let Some((sw, sh)) = state.saved_window_size()
                    && (lw.abs_diff(sw) > 2 || lh.abs_diff(sh) > 2)
                    && state.pending_size_restore.swap(false, Ordering::SeqCst)
                {
                    let _ = win.set_size(tauri::LogicalSize::new(sw as f64, sh as f64));
                }
                return;
            }
            state.pending_size_restore.store(false, Ordering::SeqCst);
            state.set_saved_window_size(Some((lw, lh)));
        }
        WindowEvent::Focused(false) if state.should_hide_on_focus_loss() => {
            let _ = hide_main_window(&handle);
        }
        WindowEvent::CloseRequested { api, .. } => {
            // Keep the webview alive so reopen is fast.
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

pub fn register_global_shortcut(app: &AppHandle, state: &Arc<WindowState>, shortcut: &str) -> bool {
    let trimmed = shortcut.trim();
    #[cfg(target_os = "linux")]
    if crate::clipboard::is_wayland_session() {
        // Wayland compositors (Hyprland, Sway, GNOME, KDE) own global shortcuts;
        // X11 XGrabKey only fires inside XWayland windows and misleads users.
        state.set_shortcut_status(Some(trimmed.to_string()), false, None);
        info!(
            shortcut = trimmed,
            "skipping X11 global shortcut registration on Wayland (managed by compositor)"
        );
        return false;
    }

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

    #[cfg(target_os = "linux")]
    if crate::clipboard::is_wayland_session() {
        state.set_shortcut_status(Some(trimmed.to_string()), false, None);
        return Ok(trimmed.to_string());
    }

    let previous = state.active_shortcut.lock().ok().and_then(|g| g.clone());
    let was_registered = state.is_shortcut_registered();

    if was_registered && previous.as_deref() == Some(trimmed) {
        return Ok(trimmed.to_string());
    }

    if was_registered && let Some(ref prev) = previous {
        let _ = app.global_shortcut().unregister(prev.as_str());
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
            if was_registered
                && let Some(ref prev) = previous
                && bind_shortcut_handler(app, state, prev).is_ok()
            {
                state.set_shortcut_status(Some(prev.clone()), true, None);
                return Err(ToteError::Window(msg));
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
        "Keep Window Open",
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
    #[cfg(target_os = "windows")]
    {
        // Windows does not auto-invert monochrome tray icons on Light Mode taskbars,
        // so use a dedicated full-bleed color badge (zero outer margin) that matches
        // neighboring tray icons in size and stays legible on both dark and light taskbars.
        builder = builder.icon(tauri::include_image!("icons/tray-icon-win.png"));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
        assert_eq!(
            compute_cursor_window_position(900.0, 500.0, 860, 540, 0, 28, 1920, 1052, 1.0, true),
            (780, 372)
        );
        assert_eq!(
            compute_cursor_window_position(900.0, 500.0, 860, 540, 0, 28, 1920, 1052, 1.0, false),
            (780, 398)
        );
        assert_eq!(
            compute_cursor_window_position(20.0, 30.0, 860, 540, 0, 28, 1920, 1052, 1.0, false),
            (8, 36)
        );
        assert_eq!(
            compute_cursor_window_position(1910.0, 1070.0, 860, 540, 0, 28, 1920, 1052, 1.0, true),
            (1052, 532)
        );
        assert_eq!(
            compute_cursor_window_position(
                1800.0, 1000.0, 1720, 1080, 0, 56, 3840, 2104, 2.0, true
            ),
            (1560, 744)
        );
        assert_eq!(
            compute_cursor_window_position(
                1800.0, 1000.0, 1720, 1080, 0, 56, 3840, 2104, 2.0, false
            ),
            (1560, 796)
        );
    }

    #[test]
    fn expands_editor_anchored_to_current_window_center() {
        assert_eq!(
            compute_expanded_editor_bounds(100, 150, 860, 540, 0, 28, 1920, 1052, 1.0),
            (32, 60, 1240, 820)
        );

        assert_eq!(
            compute_expanded_editor_bounds(700, 300, 860, 540, 0, 28, 1920, 1052, 1.0),
            (510, 160, 1240, 820)
        );

        assert_eq!(
            compute_expanded_editor_bounds(100, 60, 1400, 900, 0, 28, 1920, 1052, 1.0),
            (100, 60, 1400, 900)
        );

        assert_eq!(
            compute_expanded_editor_bounds(800, 400, 1720, 1080, 0, 56, 3840, 2104, 2.0),
            (420, 120, 2480, 1640)
        );
    }

    #[test]
    fn humanizes_app_names_and_ignores_tote_and_shell_classes() {
        assert_eq!(humanize_app_name("chrome.exe"), Some("Chrome".to_string()));
        assert_eq!(
            humanize_app_name("Google-chrome"),
            Some("Chrome".to_string())
        );
        assert_eq!(humanize_app_name("msedge"), Some("Edge".to_string()));
        assert_eq!(humanize_app_name("Code"), Some("VS Code".to_string()));
        assert_eq!(humanize_app_name("WINWORD.EXE"), Some("Word".to_string()));
        assert_eq!(
            humanize_app_name("WindowsTerminal"),
            Some("Terminal".to_string())
        );
        assert_eq!(
            humanize_app_name("org.gnome.TextEditor"),
            Some("TextEditor".to_string())
        );
        assert_eq!(
            humanize_app_name("my-custom-app"),
            Some("My Custom App".to_string())
        );
        assert_eq!(humanize_app_name("tote"), None);
        assert_eq!(humanize_app_name("dev.tote.desktop"), None);
        assert_eq!(humanize_app_name("   "), None);

        assert!(is_ignorable_windows_class("Shell_TrayWnd"));
        assert!(is_ignorable_windows_class("NotifyIconOverflowWindow"));
        assert!(is_ignorable_windows_class("Progman"));
        assert!(!is_ignorable_windows_class("Chrome_WidgetWin_1"));
        assert!(!is_ignorable_windows_class("Notepad"));
    }

    #[test]
    fn stores_and_reads_previous_window_target() {
        let state = WindowState::default();
        assert_eq!(state.previous_x11_window(), None);
        assert_eq!(state.previous_windows_hwnd(), None);
        assert_eq!(state.target_app_name(), None);

        state.set_previous_window(PreviousWindow {
            x11_window_id: Some("12345".to_string()),
            windows_hwnd: Some(0x1020),
            app_name: Some("Chrome".to_string()),
        });
        assert_eq!(state.previous_x11_window(), Some("12345".to_string()));
        assert_eq!(state.previous_windows_hwnd(), Some(0x1020));
        assert_eq!(state.target_app_name(), Some("Chrome".to_string()));
    }

    #[test]
    fn parses_and_formats_persisted_window_mode() {
        assert!(!parse_window_mode_docked(None));
        assert!(!parse_window_mode_docked(Some("")));
        assert!(!parse_window_mode_docked(Some("floating")));
        assert!(!parse_window_mode_docked(Some("false")));
        assert!(parse_window_mode_docked(Some("docked")));
        assert!(parse_window_mode_docked(Some(" DOCKED ")));
        assert!(parse_window_mode_docked(Some("true")));
        assert!(parse_window_mode_docked(Some("1")));
        assert_eq!(format_window_mode(true), "docked");
        assert_eq!(format_window_mode(false), "floating");
    }

    #[test]
    fn parses_hyprland_follow_mouse_and_applies_blur_hide_policy() {
        assert_eq!(
            parse_hyprland_follow_mouse(
                r#"{"option": "input:follow_mouse", "int": 1, "set": true}"#
            ),
            Some(1)
        );
        assert_eq!(
            parse_hyprland_follow_mouse(
                r#"{"option": "input:follow_mouse", "int": 2, "set": true}"#
            ),
            Some(2)
        );
        assert_eq!(parse_hyprland_follow_mouse("{}"), None);
        assert_eq!(parse_hyprland_follow_mouse("not json"), None);

        assert!(is_hyprland_hover_focus_value(Some(1)));
        assert!(is_hyprland_hover_focus_value(None));
        assert!(!is_hyprland_hover_focus_value(Some(0)));
        assert!(!is_hyprland_hover_focus_value(Some(2)));
        assert!(!is_hyprland_hover_focus_value(Some(3)));

        let state = WindowState::default();
        state.last_shown_ms.store(0, Ordering::SeqCst);
        assert!(state.should_hide_on_focus_loss());

        state.set_hover_focus_active(true);
        assert!(!state.should_hide_on_focus_loss());

        state.set_hover_focus_active(false);
        assert!(state.should_hide_on_focus_loss());

        state.set_docked(true);
        assert!(!state.should_hide_on_focus_loss());

        state.set_docked(false);
        state.set_dragging(true);
        assert!(!state.should_hide_on_focus_loss());

        state.set_dragging(false);
        assert!(state.should_hide_on_focus_loss());

        let arc_state = Arc::new(WindowState::default());
        arc_state.last_shown_ms.store(0, Ordering::SeqCst);
        assert!(arc_state.should_hide_on_focus_loss());

        let outer = arc_state.acquire_modal_dialog_lock();
        assert!(outer.is_outermost());
        assert!(arc_state.is_modal_dialog_open());
        assert!(!arc_state.should_hide_on_focus_loss());

        let inner = arc_state.acquire_modal_dialog_lock();
        assert!(!inner.is_outermost());
        drop(inner);
        assert!(arc_state.is_modal_dialog_open());
        assert!(!arc_state.should_hide_on_focus_loss());

        drop(outer);
        assert!(!arc_state.is_modal_dialog_open());
        // Fresh focus grace right after dialog close still prevents spurious blur hide.
        assert!(!arc_state.should_hide_on_focus_loss());
        // Once focus grace expires, normal blur-to-hide resumes.
        arc_state.last_shown_ms.store(0, Ordering::SeqCst);
        assert!(arc_state.should_hide_on_focus_loss());
    }

    #[test]
    fn always_on_top_yields_for_docked_editor_and_modal_dialogs() {
        let state = Arc::new(WindowState::default());
        assert!(state.should_be_always_on_top());

        // Docked mode never uses always-on-top.
        state.set_docked(true);
        assert!(!state.should_be_always_on_top());
        state.set_docked(false);
        assert!(state.should_be_always_on_top());

        // Expanding the screenshot editor yields always-on-top so OS dialogs and other apps stay reachable.
        *state.saved_editor_bounds.lock().unwrap() = Some((
            tauri::PhysicalPosition::new(100, 100),
            tauri::PhysicalSize::new(860, 540),
        ));
        assert!(state.is_editor_expanded());
        assert!(!state.should_be_always_on_top());

        // Opening and closing a modal dialog while the editor is expanded must keep always-on-top false.
        let guard = state.acquire_modal_dialog_lock();
        assert!(!state.should_be_always_on_top());
        drop(guard);
        assert!(!state.should_be_always_on_top());

        // Closing the editor restores floating always-on-top.
        *state.saved_editor_bounds.lock().unwrap() = None;
        assert!(state.should_be_always_on_top());

        // Opening a modal dialog in floating mode (outside editor) suspends and restores always-on-top.
        let guard = state.acquire_modal_dialog_lock();
        assert!(!state.should_be_always_on_top());
        drop(guard);
        assert!(state.should_be_always_on_top());
    }

    #[test]
    fn parses_xdotool_active_window_and_class() {
        assert_eq!(
            parse_xdotool_active_window_output("41943050\nVivaldi-stable\n"),
            Some(("41943050".to_string(), Some("Vivaldi-stable".to_string())))
        );
        assert_eq!(
            parse_xdotool_active_window_output("41943050\n"),
            Some(("41943050".to_string(), None))
        );
        assert_eq!(parse_xdotool_active_window_output(""), None);
        assert_eq!(
            parse_xdotool_active_window_output("not-a-number\nChrome\n"),
            None
        );
    }

    #[test]
    fn parses_window_size_and_humanizes_chromium_pwas() {
        assert_eq!(parse_window_size(Some("1040x680")), Some((1040, 680)));
        assert_eq!(parse_window_size(Some(" 900X600 ")), Some((900, 600)));
        assert_eq!(parse_window_size(Some("100x100")), None);
        assert_eq!(parse_window_size(Some("bad")), None);
        assert_eq!(format_window_size(1040, 680), "1040x680");

        assert_eq!(
            humanize_app_name("chrome-discord.com__channels_@me-Default").as_deref(),
            Some("Discord")
        );
        assert_eq!(
            humanize_app_name("vivaldi-chatgpt.com__-Default").as_deref(),
            Some("ChatGPT")
        );
        assert_eq!(
            humanize_app_name("brave-web.whatsapp.com__-Default").as_deref(),
            Some("WhatsApp")
        );
        assert_eq!(
            humanize_app_name("chrome-example.org__dashboard-Default").as_deref(),
            Some("Example")
        );
        assert_eq!(
            humanize_app_name("vivaldi-stable").as_deref(),
            Some("Vivaldi")
        );
    }

    #[test]
    fn windows_tray_icon_is_full_bleed_64px_rgba() {
        let img = image::load_from_memory(include_bytes!("../icons/tray-icon-win.png"))
            .expect("Windows tray icon PNG should decode")
            .into_rgba8();
        assert_eq!(img.dimensions(), (64, 64));

        // Non-transparent pixels should reach all four outer edges (no macOS-style margin).
        let mid = 32;
        assert!(img.get_pixel(mid, 0)[3] > 0, "top edge should be opaque");
        assert!(
            img.get_pixel(mid, 63)[3] > 0,
            "bottom edge should be opaque"
        );
        assert!(img.get_pixel(0, mid)[3] > 0, "left edge should be opaque");
        assert!(img.get_pixel(63, mid)[3] > 0, "right edge should be opaque");
    }
}

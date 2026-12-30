use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use clipboard_rs::common::RustImage;
use clipboard_rs::{Clipboard, ClipboardContext, RustImageData};
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::clipboard::ClipboardSuppressor;
use crate::error::{ToteError, ToteResult};

const SUPPRESS_PASTE_MS: u64 = 900;
const FOCUS_SETTLE_MS: u64 = 110;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOptions {
    #[serde(default)]
    pub plain_text: bool,
    #[serde(default)]
    pub shift_paste: bool,
    /// When true, copy to clipboard without issuing a synthetic paste shortcut.
    #[serde(default)]
    pub copy_only: bool,
    /// Optional X11 window ID captured before Tote revealed, used to restore
    /// focus to the target app before issuing `ctrl+v`.
    #[serde(default)]
    pub target_x11_window: Option<String>,
    /// Optional Win32 HWND captured before Tote revealed, used to restore
    /// focus to the target app on Windows before issuing `SendInput`.
    #[serde(default)]
    pub target_windows_hwnd: Option<isize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteResult {
    pub pasted: bool,
    pub copied: bool,
    pub reason: Option<String>,
}

pub trait PasteBackend: Send + Sync {
    fn copy_text(&self, text: &str) -> ToteResult<()>;
    fn copy_image(&self, image_path: &Path) -> ToteResult<()>;
    fn copy_image_bytes(&self, png_bytes: &[u8]) -> ToteResult<()>;
    fn copy_files(&self, paths: &[String]) -> ToteResult<()>;
    fn trigger_paste(&self, opts: &PasteOptions) -> PasteResult;
}

pub struct SystemPasteBackend {
    suppressor: Arc<ClipboardSuppressor>,
    /// Reuse a single clipboard context across writes so Linux X11 does not leak
    /// X11 connections and detached owner threads on every copy/paste.
    clipboard_ctx: Mutex<Option<ClipboardContext>>,
}

impl SystemPasteBackend {
    pub fn new(suppressor: Arc<ClipboardSuppressor>) -> Self {
        Self {
            suppressor,
            clipboard_ctx: Mutex::new(None),
        }
    }

    fn with_clipboard_context<F>(&self, op: F) -> ToteResult<()>
    where
        F: Fn(&ClipboardContext) -> Result<(), Box<dyn std::error::Error + Send + Sync>>,
    {
        let mut guard = self
            .clipboard_ctx
            .lock()
            .map_err(|_| ToteError::LockPoisoned)?;
        if guard.is_none() {
            *guard =
                Some(ClipboardContext::new().map_err(|e| ToteError::Clipboard(e.to_string()))?);
        }
        let first_err = match op(guard.as_ref().expect("clipboard context initialized")) {
            Ok(()) => return Ok(()),
            Err(err) => err,
        };
        // Recreate the context once in case the display server closed the previous connection.
        *guard = None;
        if let Ok(fresh) = ClipboardContext::new() {
            let retry = op(&fresh);
            *guard = Some(fresh);
            if retry.is_ok() {
                return Ok(());
            }
        }
        Err(ToteError::Clipboard(first_err.to_string()))
    }
}

#[cfg(target_os = "linux")]
fn encode_file_uri_list(paths: &[String]) -> String {
    let mut out = String::new();
    for path in paths {
        out.push_str("file://");
        for &byte in path.as_bytes() {
            let keep =
                byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~');
            if keep {
                out.push(byte as char);
            } else {
                use std::fmt::Write;
                let _ = write!(out, "%{byte:02X}");
            }
        }
        out.push_str("\r\n");
    }
    out
}

#[cfg(target_os = "linux")]
fn try_wayland_copy(
    bytes: Vec<u8>,
    mime: wl_clipboard_rs::copy::MimeType,
) -> Option<ToteResult<()>> {
    use wl_clipboard_rs::copy::{Error as WlCopyError, Options, Source};

    if !crate::clipboard::is_wayland_session() {
        return None;
    }

    match Options::new().copy(Source::Bytes(bytes.into()), mime) {
        Ok(()) => Some(Ok(())),
        Err(WlCopyError::MissingProtocol { .. }) => None,
        Err(err) => Some(Err(ToteError::Clipboard(err.to_string()))),
    }
}

impl PasteBackend for SystemPasteBackend {
    fn copy_text(&self, text: &str) -> ToteResult<()> {
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);
        #[cfg(target_os = "linux")]
        if let Some(res) = try_wayland_copy(
            text.as_bytes().to_vec(),
            wl_clipboard_rs::copy::MimeType::Text,
        ) {
            return res;
        }

        self.with_clipboard_context(|ctx| ctx.set_text(text.to_string()))
    }

    fn copy_image(&self, image_path: &Path) -> ToteResult<()> {
        let path_str = image_path
            .to_str()
            .ok_or_else(|| ToteError::InvalidInput("invalid image path".to_string()))?;
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);

        #[cfg(target_os = "linux")]
        {
            let is_png = image_path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("png"));

            if crate::clipboard::is_wayland_session() {
                let png_bytes = if is_png {
                    std::fs::read(image_path).map_err(|e| ToteError::Clipboard(e.to_string()))?
                } else {
                    let image = RustImageData::from_path(path_str)
                        .map_err(|e| ToteError::Clipboard(e.to_string()))?;
                    image
                        .to_png()
                        .map_err(|e| ToteError::Clipboard(e.to_string()))?
                        .get_bytes()
                        .to_vec()
                };
                if let Some(res) = try_wayland_copy(
                    png_bytes,
                    wl_clipboard_rs::copy::MimeType::Specific("image/png".to_string()),
                ) {
                    return res;
                }
            } else if is_png
                && let Ok(png_bytes) = std::fs::read(image_path)
                && self
                    .with_clipboard_context(|ctx| ctx.set_buffer("image/png", png_bytes.clone()))
                    .is_ok()
            {
                return Ok(());
            }
        }

        self.with_clipboard_context(|ctx| {
            let image = RustImageData::from_path(path_str)?;
            ctx.set_image(image)
        })
    }

    fn copy_image_bytes(&self, png_bytes: &[u8]) -> ToteResult<()> {
        if png_bytes.is_empty() {
            return Err(ToteError::InvalidInput("Image bytes are empty".to_string()));
        }
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);

        #[cfg(target_os = "linux")]
        {
            if let Some(res) = try_wayland_copy(
                png_bytes.to_vec(),
                wl_clipboard_rs::copy::MimeType::Specific("image/png".to_string()),
            ) {
                return res;
            }
            // Write PNG directly to the X11 image/png atom without decoding to RGBA and re-encoding.
            if self
                .with_clipboard_context(|ctx| ctx.set_buffer("image/png", png_bytes.to_vec()))
                .is_ok()
            {
                return Ok(());
            }
        }

        self.with_clipboard_context(|ctx| {
            let image = RustImageData::from_bytes(png_bytes)?;
            ctx.set_image(image)
        })
    }

    fn copy_files(&self, paths: &[String]) -> ToteResult<()> {
        if paths.is_empty() {
            return Err(ToteError::InvalidInput(
                "file clip has no file paths".to_string(),
            ));
        }
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);

        #[cfg(target_os = "linux")]
        if let Some(res) = try_wayland_copy(
            encode_file_uri_list(paths).into_bytes(),
            wl_clipboard_rs::copy::MimeType::Specific("text/uri-list".to_string()),
        ) {
            return res;
        }

        self.with_clipboard_context(|ctx| ctx.set_files(paths.to_vec()))
    }

    fn trigger_paste(&self, opts: &PasteOptions) -> PasteResult {
        if opts.copy_only {
            return PasteResult {
                pasted: false,
                copied: true,
                reason: Some("copy-only".to_string()),
            };
        }

        let session = current_session_type();
        match resolve_paste_strategy(&session) {
            PasteStrategy::X11 => {
                // Explicitly reactivate the previous window if known (also handles docked mode),
                // then allow the window manager and target input to reclaim focus.
                if let Some(ref win_id) = opts.target_x11_window {
                    let _ = Command::new("xdotool")
                        .args(["windowactivate", win_id])
                        .status();
                }
                std::thread::sleep(Duration::from_millis(FOCUS_SETTLE_MS));
                let shortcut = if opts.shift_paste {
                    "ctrl+shift+v"
                } else {
                    "ctrl+v"
                };
                match Command::new("xdotool")
                    .args(["key", "--clearmodifiers", shortcut])
                    .status()
                {
                    Ok(status) if status.success() => PasteResult {
                        pasted: true,
                        copied: true,
                        reason: None,
                    },
                    Ok(status) => {
                        warn!(?status, shortcut, "xdotool exited with non-zero status");
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("xdotool-failed".to_string()),
                        }
                    }
                    Err(err) => {
                        warn!(%err, "xdotool unavailable");
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("xdotool-unavailable".to_string()),
                        }
                    }
                }
            }
            PasteStrategy::Wayland => {
                // Allow the compositor to return focus to the previous app.
                std::thread::sleep(Duration::from_millis(FOCUS_SETTLE_MS));
                match Command::new("wtype")
                    .args(wtype_args(opts.shift_paste))
                    .status()
                {
                    Ok(status) if status.success() => PasteResult {
                        pasted: true,
                        copied: true,
                        reason: None,
                    },
                    Ok(status) => {
                        warn!(?status, "wtype exited with non-zero status");
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("wayland-clipboard-only".to_string()),
                        }
                    }
                    Err(err) => {
                        warn!(%err, "wtype unavailable; falling back to clipboard-only");
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("wayland-clipboard-only".to_string()),
                        }
                    }
                }
            }
            PasteStrategy::MacOS => {
                std::thread::sleep(Duration::from_millis(FOCUS_SETTLE_MS));
                let script = macos_paste_script(opts.shift_paste);
                match Command::new("osascript").args(["-e", script]).status() {
                    Ok(status) if status.success() => PasteResult {
                        pasted: true,
                        copied: true,
                        reason: None,
                    },
                    Ok(status) => {
                        warn!(
                            ?status,
                            "osascript paste failed (check macOS Accessibility permission)"
                        );
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("macos-accessibility-required".to_string()),
                        }
                    }
                    Err(err) => {
                        warn!(%err, "osascript unavailable");
                        PasteResult {
                            pasted: false,
                            copied: true,
                            reason: Some("clipboard-only".to_string()),
                        }
                    }
                }
            }
            PasteStrategy::Windows => send_windows_paste(opts),
            PasteStrategy::ClipboardOnly => PasteResult {
                pasted: false,
                copied: true,
                reason: Some("clipboard-only".to_string()),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteStrategy {
    X11,
    Wayland,
    MacOS,
    Windows,
    ClipboardOnly,
}

#[cfg(target_os = "windows")]
fn is_own_process_foreground(own_pid: u32) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };

    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(fg, &mut pid);
        pid == own_pid
    }
}

#[cfg(target_os = "windows")]
fn restore_windows_foreground(target_hwnd: windows_sys::Win32::Foundation::HWND) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, GetForegroundWindow, GetWindowThreadProcessId,
        IsIconic, IsWindow, SW_RESTORE, SetForegroundWindow, ShowWindow,
    };

    unsafe {
        if target_hwnd.is_null() || IsWindow(target_hwnd) == 0 {
            return false;
        }
        if IsIconic(target_hwnd) != 0 {
            let _ = ShowWindow(target_hwnd, SW_RESTORE);
        }
        if GetForegroundWindow() == target_hwnd {
            return true;
        }
        let mut target_pid: u32 = 0;
        GetWindowThreadProcessId(target_hwnd, &mut target_pid);
        if target_pid != 0 {
            let _ = AllowSetForegroundWindow(target_pid);
        } else {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        SetForegroundWindow(target_hwnd) != 0 && GetForegroundWindow() == target_hwnd
    }
}

#[cfg(target_os = "windows")]
fn wait_for_conflicting_windows_modifiers_released() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LMENU, VK_LWIN, VK_MENU, VK_RMENU, VK_RWIN,
    };

    // Wait briefly so Alt (from Alt+1..9) or Win (from global shortcut) is released
    // physically rather than injecting a bare Alt keyup that activates app menu bars.
    for _ in 0..12 {
        let held = unsafe {
            GetAsyncKeyState(VK_MENU as i32) < 0
                || GetAsyncKeyState(VK_LMENU as i32) < 0
                || GetAsyncKeyState(VK_RMENU as i32) < 0
                || GetAsyncKeyState(VK_LWIN as i32) < 0
                || GetAsyncKeyState(VK_RWIN as i32) < 0
        };
        if !held {
            break;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(target_os = "windows")]
fn send_windows_paste(opts: &PasteOptions) -> PasteResult {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput,
        VK_CONTROL, VK_LSHIFT, VK_RSHIFT, VK_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsWindow};

    const VK_V: u16 = 0x56;
    const POLL_INTERVAL_MS: u64 = 15;
    const POST_FOCUS_SETTLE_MS: u64 = 45;

    let own_pid = unsafe { GetCurrentProcessId() };
    let target_hwnd = opts
        .target_windows_hwnd
        .map(|raw| raw as HWND)
        .filter(|hwnd| !hwnd.is_null() && unsafe { IsWindow(*hwnd) != 0 });

    // Give the main UI thread time to finish hiding Tote (in auto-hide mode).
    // When Tote is docked (stays visible), restore target_hwnd directly after one brief tick.
    for _ in 0..12 {
        if !is_own_process_foreground(own_pid) {
            break;
        }
        if let Some(target) = target_hwnd {
            if restore_windows_foreground(target) {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
    }

    // Even if Tote already left foreground, ensure our captured target window is active
    // rather than the taskbar or desktop.
    if let Some(target) = target_hwnd {
        if unsafe { GetForegroundWindow() != target } {
            let _ = restore_windows_foreground(target);
            for _ in 0..10 {
                if unsafe { GetForegroundWindow() == target } {
                    break;
                }
                std::thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
            }
        }
    }

    // Never fire Ctrl+V while Tote still owns foreground focus (prevents pasting
    // into Tote's own search bar if no previous window could be activated).
    if is_own_process_foreground(own_pid) {
        warn!("Skipping Win32 SendInput paste because Tote still holds foreground focus");
        return PasteResult {
            pasted: false,
            copied: true,
            reason: Some("windows-focus-not-restored".to_string()),
        };
    }

    wait_for_conflicting_windows_modifiers_released();
    std::thread::sleep(Duration::from_millis(POST_FOCUS_SETTLE_MS));

    // Re-check right before injecting keystrokes.
    if is_own_process_foreground(own_pid) {
        warn!("Skipping Win32 SendInput paste because Tote regained foreground focus");
        return PasteResult {
            pasted: false,
            copied: true,
            reason: Some("windows-focus-not-restored".to_string()),
        };
    }

    fn key_input(vk: u16, flags: u32) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    let mut inputs = Vec::with_capacity(8);
    if !opts.shift_paste {
        unsafe {
            if GetAsyncKeyState(VK_LSHIFT as i32) < 0 {
                inputs.push(key_input(VK_LSHIFT, KEYEVENTF_KEYUP));
            }
            if GetAsyncKeyState(VK_RSHIFT as i32) < 0 {
                inputs.push(key_input(VK_RSHIFT, KEYEVENTF_KEYUP));
            }
        }
    }
    inputs.push(key_input(VK_CONTROL, 0));
    if opts.shift_paste {
        inputs.push(key_input(VK_SHIFT, 0));
    }
    inputs.push(key_input(VK_V, 0));
    inputs.push(key_input(VK_V, KEYEVENTF_KEYUP));
    if opts.shift_paste {
        inputs.push(key_input(VK_SHIFT, KEYEVENTF_KEYUP));
    }
    inputs.push(key_input(VK_CONTROL, KEYEVENTF_KEYUP));

    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };

    if sent == inputs.len() as u32 {
        PasteResult {
            pasted: true,
            copied: true,
            reason: None,
        }
    } else {
        warn!(
            sent,
            expected = inputs.len(),
            "Win32 SendInput paste was blocked or incomplete"
        );
        PasteResult {
            pasted: false,
            copied: true,
            reason: Some("windows-clipboard-only".to_string()),
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn send_windows_paste(_opts: &PasteOptions) -> PasteResult {
    PasteResult {
        pasted: false,
        copied: true,
        reason: Some("clipboard-only".to_string()),
    }
}

pub fn current_session_type() -> String {
    #[cfg(target_os = "macos")]
    {
        "macos".to_string()
    }

    #[cfg(target_os = "windows")]
    {
        "windows".to_string()
    }

    #[cfg(target_os = "linux")]
    {
        if crate::clipboard::is_wayland_session() {
            return "wayland".to_string();
        }
        std::env::var("XDG_SESSION_TYPE")
            .unwrap_or_else(|_| "unknown".to_string())
            .to_ascii_lowercase()
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        std::env::var("XDG_SESSION_TYPE")
            .unwrap_or_else(|_| "unknown".to_string())
            .to_ascii_lowercase()
    }
}

pub fn wtype_args(shift_paste: bool) -> &'static [&'static str] {
    if shift_paste {
        &[
            "-M", "ctrl", "-M", "shift", "v", "-m", "shift", "-m", "ctrl",
        ]
    } else {
        &["-M", "ctrl", "v", "-m", "ctrl"]
    }
}

pub fn macos_paste_script(shift_paste: bool) -> &'static str {
    if shift_paste {
        "tell application \"System Events\" to keystroke \"v\" using {command down, shift down}"
    } else {
        "tell application \"System Events\" to keystroke \"v\" using {command down}"
    }
}

pub fn resolve_paste_strategy(session_type: &str) -> PasteStrategy {
    match session_type.trim().to_ascii_lowercase().as_str() {
        "x11" => PasteStrategy::X11,
        "wayland" => PasteStrategy::Wayland,
        "macos" => PasteStrategy::MacOS,
        "windows" => PasteStrategy::Windows,
        _ => PasteStrategy::ClipboardOnly,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_session_paste_strategy() {
        assert_eq!(resolve_paste_strategy("x11"), PasteStrategy::X11);
        assert_eq!(resolve_paste_strategy("X11"), PasteStrategy::X11);
        assert_eq!(resolve_paste_strategy("wayland"), PasteStrategy::Wayland);
        assert_eq!(resolve_paste_strategy("macos"), PasteStrategy::MacOS);
        assert_eq!(resolve_paste_strategy("windows"), PasteStrategy::Windows);
        assert_eq!(
            resolve_paste_strategy("unknown"),
            PasteStrategy::ClipboardOnly
        );
        assert!(macos_paste_script(false).contains("{command down}"));
        assert!(macos_paste_script(true).contains("{command down, shift down}"));
    }

    #[test]
    fn builds_wtype_args() {
        assert_eq!(wtype_args(false), &["-M", "ctrl", "v", "-m", "ctrl"]);
        assert_eq!(
            wtype_args(true),
            &[
                "-M", "ctrl", "-M", "shift", "v", "-m", "shift", "-m", "ctrl"
            ]
        );
    }
}

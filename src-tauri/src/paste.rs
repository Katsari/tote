use std::path::Path;
use std::process::Command;
use std::sync::Arc;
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
    fn copy_files(&self, paths: &[String]) -> ToteResult<()>;
    fn trigger_paste(&self, opts: &PasteOptions) -> PasteResult;
}

pub struct SystemPasteBackend {
    suppressor: Arc<ClipboardSuppressor>,
}

impl SystemPasteBackend {
    pub fn new(suppressor: Arc<ClipboardSuppressor>) -> Self {
        Self { suppressor }
    }
}

impl PasteBackend for SystemPasteBackend {
    fn copy_text(&self, text: &str) -> ToteResult<()> {
        let ctx = ClipboardContext::new().map_err(|e| ToteError::Clipboard(e.to_string()))?;
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);
        ctx.set_text(text.to_string())
            .map_err(|e| ToteError::Clipboard(e.to_string()))?;
        Ok(())
    }

    fn copy_image(&self, image_path: &Path) -> ToteResult<()> {
        let path_str = image_path
            .to_str()
            .ok_or_else(|| ToteError::InvalidInput("invalid image path".to_string()))?;
        let image =
            RustImageData::from_path(path_str).map_err(|e| ToteError::Clipboard(e.to_string()))?;
        let ctx = ClipboardContext::new().map_err(|e| ToteError::Clipboard(e.to_string()))?;
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);
        ctx.set_image(image)
            .map_err(|e| ToteError::Clipboard(e.to_string()))?;
        Ok(())
    }

    fn copy_files(&self, paths: &[String]) -> ToteResult<()> {
        if paths.is_empty() {
            return Err(ToteError::InvalidInput(
                "file clip has no file paths".to_string(),
            ));
        }
        let ctx = ClipboardContext::new().map_err(|e| ToteError::Clipboard(e.to_string()))?;
        self.suppressor.suppress_for_ms(SUPPRESS_PASTE_MS);
        ctx.set_files(paths.to_vec())
            .map_err(|e| ToteError::Clipboard(e.to_string()))?;
        Ok(())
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
                match Command::new("wtype").args(wtype_args(opts.shift_paste)).status() {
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
                        warn!(?status, "osascript paste failed (check macOS Accessibility permission)");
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
    ClipboardOnly,
}

pub fn current_session_type() -> String {
    #[cfg(target_os = "macos")]
    {
        "macos".to_string()
    }

    #[cfg(not(target_os = "macos"))]
    {
        std::env::var("XDG_SESSION_TYPE")
            .unwrap_or_else(|_| "unknown".to_string())
            .to_ascii_lowercase()
    }
}

pub fn wtype_args(shift_paste: bool) -> &'static [&'static str] {
    if shift_paste {
        &["-M", "ctrl", "-M", "shift", "v", "-m", "shift", "-m", "ctrl"]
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
        assert_eq!(resolve_paste_strategy("unknown"), PasteStrategy::ClipboardOnly);
        assert!(macos_paste_script(false).contains("{command down}"));
        assert!(macos_paste_script(true).contains("{command down, shift down}"));
    }

    #[test]
    fn builds_wtype_args() {
        assert_eq!(wtype_args(false), &["-M", "ctrl", "v", "-m", "ctrl"]);
        assert_eq!(
            wtype_args(true),
            &["-M", "ctrl", "-M", "shift", "v", "-m", "shift", "-m", "ctrl"]
        );
    }
}

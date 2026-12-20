use std::path::{Path, PathBuf};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use clipboard_rs::common::RustImage;
use clipboard_rs::{
    Clipboard, ClipboardContext, ClipboardHandler, ClipboardWatcher, ClipboardWatcherContext,
    ContentFormat, WatcherShutdown,
};
use tauri::{AppHandle, Emitter};
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::classifier::{ClipKind, hash_bytes};
pub use crate::config::DEFAULT_IGNORED_APPS;
use crate::config::setting_keys;
use crate::db::{Db, NewClip, now_ms};

pub const CLIP_ADDED_EVENT: &str = "tote://clip-added";

/// Time-window suppression flag so Tote's own clipboard writes during paste
/// do not get re-captured when the platform watcher notifies asynchronously.
#[derive(Debug, Default)]
pub struct ClipboardSuppressor {
    until_ms: AtomicU64,
}

impl ClipboardSuppressor {
    pub fn suppress_for_ms(&self, duration_ms: u64) {
        let now = now_ms().max(0) as u64;
        self.until_ms
            .store(now.saturating_add(duration_ms), Ordering::SeqCst);
    }

    pub fn is_suppressed(&self) -> bool {
        let now = now_ms().max(0) as u64;
        self.until_ms.load(Ordering::SeqCst) > now
    }
}

pub fn is_ignored_app(source_app: Option<&str>, extra_ignored: &[String]) -> bool {
    let Some(app) = source_app else {
        return false;
    };
    let normalized = app.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }

    DEFAULT_IGNORED_APPS
        .iter()
        .any(|blocked| normalized.contains(blocked))
        || extra_ignored.iter().any(|blocked| {
            let b = blocked.trim().to_ascii_lowercase();
            !b.is_empty() && normalized.contains(&b)
        })
}

pub fn parse_ignored_apps(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('[') {
        if let Ok(list) = serde_json::from_str::<Vec<String>>(trimmed) {
            return list;
        }
    }
    trimmed
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn non_empty_trimmed(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn parse_hyprland_active_app(raw: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(raw).ok()?;
    non_empty_trimmed(json.get("class").and_then(|v| v.as_str()))
        .or_else(|| non_empty_trimmed(json.get("initialClass").and_then(|v| v.as_str())))
}

fn find_sway_focused_app(node: &serde_json::Value) -> Option<String> {
    if node.get("focused").and_then(|v| v.as_bool()) == Some(true) {
        if let Some(app_id) = non_empty_trimmed(node.get("app_id").and_then(|v| v.as_str())) {
            return Some(app_id);
        }
        if let Some(class) = non_empty_trimmed(
            node.get("window_properties")
                .and_then(|wp| wp.get("class"))
                .and_then(|v| v.as_str()),
        ) {
            return Some(class);
        }
    }

    for key in ["nodes", "floating_nodes"] {
        if let Some(children) = node.get(key).and_then(|v| v.as_array()) {
            for child in children {
                if let Some(found) = find_sway_focused_app(child) {
                    return Some(found);
                }
            }
        }
    }

    None
}

pub fn parse_sway_active_app(raw: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(raw).ok()?;
    find_sway_focused_app(&json)
}

#[cfg(target_os = "linux")]
fn env_var_non_empty(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|v| !v.is_empty())
}

#[cfg(target_os = "linux")]
pub fn is_wayland_session() -> bool {
    if env_var_non_empty("WAYLAND_DISPLAY") {
        return true;
    }
    std::env::var("XDG_SESSION_TYPE")
        .map(|v| v.trim().eq_ignore_ascii_case("wayland"))
        .unwrap_or(false)
}

/// Parses `xprop -id <id> WM_CLASS` output such as
/// `WM_CLASS(STRING) = "antigravity", "Antigravity"` and returns the class name.
pub fn parse_xprop_wm_class(raw: &str) -> Option<String> {
    let (_, rhs) = raw.split_once('=')?;
    let mut values = Vec::new();
    let mut rest = rhs;
    while let Some(start) = rest.find('"') {
        let after_start = &rest[start + 1..];
        let Some(end) = after_start.find('"') else {
            break;
        };
        let token = after_start[..end].trim();
        if !token.is_empty() {
            values.push(token.to_string());
        }
        rest = &after_start[end + 1..];
    }
    // Prefer WM_CLASS res_class (second value) over res_name (first value).
    values.pop()
}

/// Reads the X11 WM_CLASS for a given window ID via `xprop` (compatible with
/// Ubuntu/Pop!_OS 22.04's older `xdotool` which lacks `getwindowclassname`),
/// falling back to `xdotool getwindowclassname`.
#[cfg(target_os = "linux")]
pub fn x11_window_class(win_id: &str) -> Option<String> {
    if let Ok(output) = Command::new("xprop")
        .args(["-id", win_id, "WM_CLASS"])
        .output()
    {
        if output.status.success() {
            if let Some(cls) = parse_xprop_wm_class(&String::from_utf8_lossy(&output.stdout)) {
                return Some(cls);
            }
        }
    }
    let output = Command::new("xdotool")
        .args(["getwindowclassname", win_id])
        .output()
        .ok()?;
    if output.status.success() {
        return non_empty_trimmed(Some(&String::from_utf8_lossy(&output.stdout)));
    }
    None
}

pub fn detect_active_app() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        if env_var_non_empty("HYPRLAND_INSTANCE_SIGNATURE") {
            let output = Command::new("hyprctl")
                .args(["activewindow", "-j"])
                .output()
                .ok()?;
            if output.status.success() {
                let raw = String::from_utf8_lossy(&output.stdout);
                return parse_hyprland_active_app(&raw);
            }
            return None;
        }

        if env_var_non_empty("SWAYSOCK") {
            let output = Command::new("swaymsg")
                .args(["-t", "get_tree"])
                .output()
                .ok()?;
            if output.status.success() {
                let raw = String::from_utf8_lossy(&output.stdout);
                return parse_sway_active_app(&raw);
            }
            return None;
        }

        let session = std::env::var("XDG_SESSION_TYPE")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if session == "x11" || env_var_non_empty("DISPLAY") {
            let output = Command::new("xdotool")
                .arg("getactivewindow")
                .output()
                .ok()?;
            if output.status.success() {
                let win_id = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !win_id.is_empty() && win_id.chars().all(|c| c.is_ascii_digit()) {
                    return x11_window_class(&win_id);
                }
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        let front = Command::new("lsappinfo").arg("front").output().ok()?;
        if !front.status.success() {
            return None;
        }
        let asn = String::from_utf8_lossy(&front.stdout).trim().to_string();
        if asn.is_empty() {
            return None;
        }
        let info = Command::new("lsappinfo")
            .args(["info", "-only", "name", &asn])
            .output()
            .ok()?;
        if info.status.success() {
            return parse_macos_lsappinfo_name(&String::from_utf8_lossy(&info.stdout));
        }
        None
    }

    #[cfg(target_os = "windows")]
    {
        detect_windows_active_app()
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

pub fn parse_windows_exe_name(raw_path: &str) -> Option<String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let file_name = trimmed.rsplit(['\\', '/']).next()?.trim();
    if file_name.is_empty() {
        return None;
    }
    let stem = file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".EXE"))
        .unwrap_or(file_name)
        .trim();
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_string())
    }
}

#[cfg(target_os = "windows")]
fn detect_windows_active_app() -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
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
        parse_windows_exe_name(&path)
    }
}

/// Parses `lsappinfo info -only name <ASN>` output such as
/// `"LSDisplayName"="1Password"` or `"CFBundleName"="Terminal"`.
pub fn parse_macos_lsappinfo_name(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let trimmed = line.trim();
        let Some((_, rhs)) = trimmed.split_once('=') else {
            continue;
        };
        let value = rhs.trim().trim_matches('"').trim();
        if !value.is_empty() && !value.eq_ignore_ascii_case("[ NULL ]") {
            return Some(value.to_string());
        }
    }
    None
}

pub fn remove_orphaned_images(paths: &[String]) {
    for path in paths {
        if let Err(err) = std::fs::remove_file(path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                warn!(%err, %path, "failed to remove orphaned clipboard image");
            }
        }
    }
}

/// Removes unreferenced image files in `images_dir` that are older than 60 seconds.
pub fn sweep_orphaned_images(
    images_dir: &std::path::Path,
    referenced_paths: &std::collections::HashSet<String>,
) -> usize {
    let Ok(entries) = std::fs::read_dir(images_dir) else {
        return 0;
    };
    let referenced_names: std::collections::HashSet<std::ffi::OsString> = referenced_paths
        .iter()
        .filter_map(|p| std::path::Path::new(p).file_name().map(|n| n.to_os_string()))
        .collect();

    let now = std::time::SystemTime::now();
    let min_age = std::time::Duration::from_secs(60);
    let mut removed = 0usize;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        if !matches!(
            ext.as_deref(),
            Some("png" | "jpg" | "jpeg" | "webp" | "gif")
        ) {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        if referenced_names.contains(name) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if now.duration_since(modified).unwrap_or_default() < min_age {
                    continue;
                }
            }
        }
        if std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn normalize_clipboard_file_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_scheme = if let Some(rest) = trimmed.strip_prefix("file://localhost") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        rest
    } else {
        trimmed
    };
    let decoded = percent_decode_path(without_scheme);
    let clean = decoded.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

pub const MAX_WAYLAND_CLIP_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WaylandMimeChoice<'a> {
    Sensitive,
    Files(&'a str),
    ImagePng(&'a str),
    ImageOther(&'a str),
    Text(&'a str),
    Unsupported,
}

const WAYLAND_TEXT_MIMES: &[&str] = &[
    "text/plain;charset=utf-8",
    "UTF8_STRING",
    "text/plain",
    "STRING",
    "TEXT",
];

const WAYLAND_OTHER_IMAGE_MIMES: &[&str] = &[
    "image/jpeg",
    "image/webp",
    "image/bmp",
    "image/gif",
];

pub fn select_wayland_mime(mime_types: &[String]) -> WaylandMimeChoice<'_> {
    if mime_types
        .iter()
        .any(|m| m.eq_ignore_ascii_case("x-kde-passwordManagerHint"))
    {
        return WaylandMimeChoice::Sensitive;
    }

    if let Some(m) = mime_types.iter().find(|m| m.as_str() == "text/uri-list") {
        return WaylandMimeChoice::Files(m.as_str());
    }

    if let Some(m) = mime_types.iter().find(|m| m.as_str() == "image/png") {
        return WaylandMimeChoice::ImagePng(m.as_str());
    }

    for preferred in WAYLAND_OTHER_IMAGE_MIMES {
        if let Some(m) = mime_types.iter().find(|m| m.as_str() == *preferred) {
            return WaylandMimeChoice::ImageOther(m.as_str());
        }
    }

    for preferred in WAYLAND_TEXT_MIMES {
        if let Some(m) = mime_types.iter().find(|m| m.as_str() == *preferred) {
            return WaylandMimeChoice::Text(m.as_str());
        }
    }

    WaylandMimeChoice::Unsupported
}

pub fn parse_uri_list(raw: &str) -> Vec<String> {
    raw.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_string)
        .collect()
}

pub enum ClipboardWatcherHandle {
    Standard(Option<WatcherShutdown>),
    #[cfg(target_os = "linux")]
    Wayland(wl_clipboard_rs::watch::CancelHandle),
}

impl Drop for ClipboardWatcherHandle {
    fn drop(&mut self) {
        match self {
            Self::Standard(shutdown) => {
                if let Some(s) = shutdown.take() {
                    s.stop();
                }
            }
            #[cfg(target_os = "linux")]
            Self::Wayland(cancel) => cancel.cancel(),
        }
    }
}

fn check_allowed_source_app(
    db: &Arc<Mutex<Db>>,
    suppressor: &ClipboardSuppressor,
) -> Option<Option<String>> {
    if suppressor.is_suppressed() {
        debug!("clipboard change ignored (self-write suppression)");
        return None;
    }

    let source_app = detect_active_app();
    let extra_ignored = db
        .lock()
        .ok()
        .and_then(|db| db.get_setting(setting_keys::IGNORED_APPS).ok().flatten());
    if is_ignored_app(
        source_app.as_deref(),
        &parse_ignored_apps(extra_ignored.as_deref()),
    ) {
        debug!(?source_app, "clipboard change ignored (excluded app)");
        return None;
    }

    Some(source_app)
}

fn build_file_clip(raw_files: Vec<String>, source_app: Option<String>) -> Option<NewClip> {
    let mut paths = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in raw_files {
        if let Some(clean) = normalize_clipboard_file_uri(&raw) {
            if seen.insert(clean.clone()) {
                paths.push(clean);
            }
        }
    }
    if paths.is_empty() {
        return None;
    }

    let first = Path::new(&paths[0]);
    let first_name = first
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or(&paths[0]);
    let preview = if paths.len() == 1 {
        first_name.to_string()
    } else {
        format!("{first_name} (+{} more)", paths.len() - 1)
    };

    let language = if paths.len() > 1 {
        Some("FILES".to_string())
    } else if first.is_dir() {
        Some("DIR".to_string())
    } else {
        first
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.trim().to_ascii_uppercase())
            .filter(|e| !e.is_empty() && e.len() <= 8)
            .or_else(|| Some("FILE".to_string()))
    };

    let mut total_bytes: u64 = 0;
    for p in &paths {
        if let Ok(meta) = std::fs::metadata(p) {
            if meta.is_file() {
                total_bytes = total_bytes.saturating_add(meta.len());
            }
        }
    }

    let content = paths.join("\n");
    let content_hash = hash_bytes(format!("file:{content}").as_bytes());
    Some(NewClip {
        id: None,
        kind: ClipKind::File,
        content,
        preview,
        language,
        image_path: None,
        width: None,
        height: None,
        byte_size: total_bytes as i64,
        ocr_text: None,
        source_app,
        content_hash,
        pinned: false,
        collection: None,
        mcp_shared: false,
        expires_at: None,
    })
}

fn save_png_image_clip(
    bytes: &[u8],
    width: u32,
    height: u32,
    images_dir: &Path,
    source_app: Option<String>,
) -> Option<NewClip> {
    if width == 0 || height == 0 || bytes.is_empty() {
        return None;
    }

    let content_hash = hash_bytes(bytes);
    let id = Uuid::new_v4().to_string();
    if let Err(err) = std::fs::create_dir_all(images_dir) {
        warn!(%err, "failed to create images directory");
        return None;
    }
    let file_path = images_dir.join(format!("{id}.png"));
    if let Err(err) = std::fs::write(&file_path, bytes) {
        warn!(%err, "failed to write clipboard image");
        return None;
    }

    let label = format!("Image {width}x{height}");
    Some(NewClip {
        id: Some(id),
        kind: ClipKind::Image,
        content: label.clone(),
        preview: label,
        language: Some("IMG".to_string()),
        image_path: Some(file_path.to_string_lossy().to_string()),
        width: Some(width as i64),
        height: Some(height as i64),
        byte_size: bytes.len() as i64,
        ocr_text: None,
        source_app,
        content_hash,
        pinned: false,
        collection: None,
        mcp_shared: false,
        expires_at: None,
    })
}

fn persist_and_emit_clip(app: &AppHandle, db: &Arc<Mutex<Db>>, new_clip: NewClip, ts: i64) {
    let (saved, orphaned_images) = {
        let Ok(db) = db.lock() else {
            warn!("clipboard watcher could not lock db");
            return;
        };
        let _ = db.prune_expired(ts);
        let res = db.upsert_clip_at(new_clip, ts);
        let orphaned = if res.is_ok() {
            let limit = db.get_history_limit();
            match db.prune_excess_clips(limit) {
                Ok(paths) => paths,
                Err(err) => {
                    warn!(%err, "failed to prune excess clips");
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };
        (res, orphaned)
    };

    if !orphaned_images.is_empty() {
        remove_orphaned_images(&orphaned_images);
    }

    match saved {
        Ok(clip) => {
            if let Err(err) = app.emit(CLIP_ADDED_EVENT, &clip) {
                warn!(%err, "failed to emit clip-added event");
            }
        }
        Err(err) => {
            warn!(%err, "failed to persist clipboard clip");
        }
    }
}

struct ToteClipboardHandler {
    app: AppHandle,
    db: Arc<Mutex<Db>>,
    suppressor: Arc<ClipboardSuppressor>,
    images_dir: PathBuf,
    ctx: ClipboardContext,
}

impl ToteClipboardHandler {
    fn handle_change(&self) {
        let Some(source_app) = check_allowed_source_app(&self.db, &self.suppressor) else {
            return;
        };

        let ts = now_ms();
        let maybe_clip = if self.ctx.has(ContentFormat::Files) {
            self.capture_files(source_app.clone())
                .or_else(|| {
                    if self.ctx.has(ContentFormat::Image) {
                        self.capture_image(source_app.clone())
                    } else if self.ctx.has(ContentFormat::Text) {
                        self.capture_text(source_app.clone(), ts)
                    } else {
                        None
                    }
                })
        } else if self.ctx.has(ContentFormat::Image) {
            self.capture_image(source_app.clone())
        } else if self.ctx.has(ContentFormat::Text) {
            self.capture_text(source_app, ts)
        } else {
            None
        };

        let Some(new_clip) = maybe_clip else {
            return;
        };

        persist_and_emit_clip(&self.app, &self.db, new_clip, ts);
    }

    fn capture_text(&self, source_app: Option<String>, ts: i64) -> Option<NewClip> {
        let text = self.ctx.get_text().ok()?;
        if text.trim().is_empty() {
            return None;
        }
        Some(NewClip::from_text(text, source_app, ts))
    }

    fn capture_files(&self, source_app: Option<String>) -> Option<NewClip> {
        let raw_files = self.ctx.get_files().ok()?;
        build_file_clip(raw_files, source_app)
    }

    fn capture_image(&self, source_app: Option<String>) -> Option<NewClip> {
        let img = self.ctx.get_image().ok()?;
        let (width, height) = img.get_size();
        let png = img.to_png().ok()?;
        save_png_image_clip(png.get_bytes(), width, height, &self.images_dir, source_app)
    }
}

impl ClipboardHandler for ToteClipboardHandler {
    fn on_clipboard_change(&mut self) {
        self.handle_change();
    }
}

#[cfg(target_os = "linux")]
fn read_wayland_offer(
    offer: &mut wl_clipboard_rs::watch::Offer<'_>,
    mime: &str,
) -> Option<Vec<u8>> {
    use std::io::Read;

    let pipe = offer.receive(mime).ok()?;
    let mut buf = Vec::new();
    pipe.take(MAX_WAYLAND_CLIP_BYTES).read_to_end(&mut buf).ok()?;
    if buf.is_empty() {
        return None;
    }
    Some(buf)
}

#[cfg(target_os = "linux")]
fn spawn_wayland_watcher(
    app: AppHandle,
    db: Arc<Mutex<Db>>,
    suppressor: Arc<ClipboardSuppressor>,
    images_dir: PathBuf,
) -> Option<ClipboardWatcherHandle> {
    use wl_clipboard_rs::paste::Seat;
    use wl_clipboard_rs::watch::{ClipboardEvent, ClipboardType, Watcher};

    let mut watcher = match Watcher::new(ClipboardType::Regular, Seat::Unspecified) {
        Ok(w) => w,
        Err(err) => {
            info!(%err, "native Wayland data-control watcher unavailable; falling back to X11/XWayland");
            return None;
        }
    };

    let cancel = watcher.cancel_handle();
    let spawn_res = std::thread::Builder::new()
        .name("tote-wayland-clipboard-watcher".to_string())
        .spawn(move || {
            let mut initial_event = true;
            loop {
                match watcher.next_event() {
                    Ok(Some(ClipboardEvent::Changed {
                        mime_types,
                        mut offer,
                        ..
                    })) => {
                        // The first event reports whatever was already in the clipboard before
                        // Tote launched; skip it to match X11/macOS behavior and avoid capturing
                        // pre-launch secrets when the source app is no longer focused.
                        if initial_event {
                            initial_event = false;
                            continue;
                        }

                        let choice = select_wayland_mime(&mime_types);
                        if matches!(
                            choice,
                            WaylandMimeChoice::Sensitive | WaylandMimeChoice::Unsupported
                        ) {
                            if matches!(choice, WaylandMimeChoice::Sensitive) {
                                debug!("Wayland clipboard change ignored (password manager hint)");
                            }
                            continue;
                        }

                        let Some(source_app) = check_allowed_source_app(&db, &suppressor) else {
                            continue;
                        };

                        let ts = now_ms();
                        let maybe_clip = match choice {
                            WaylandMimeChoice::Files(mime) => {
                                read_wayland_offer(&mut offer, mime).and_then(|bytes| {
                                    let raw = String::from_utf8_lossy(&bytes);
                                    build_file_clip(parse_uri_list(&raw), source_app)
                                })
                            }
                            WaylandMimeChoice::ImagePng(mime) => {
                                read_wayland_offer(&mut offer, mime).and_then(|bytes| {
                                    let decoded = tauri::image::Image::from_bytes(&bytes).ok()?;
                                    save_png_image_clip(
                                        &bytes,
                                        decoded.width(),
                                        decoded.height(),
                                        &images_dir,
                                        source_app,
                                    )
                                })
                            }
                            WaylandMimeChoice::ImageOther(mime) => {
                                read_wayland_offer(&mut offer, mime).and_then(|bytes| {
                                    let img = clipboard_rs::RustImageData::from_bytes(&bytes).ok()?;
                                    let (w, h) = img.get_size();
                                    let png = img.to_png().ok()?;
                                    save_png_image_clip(
                                        png.get_bytes(),
                                        w,
                                        h,
                                        &images_dir,
                                        source_app,
                                    )
                                })
                            }
                            WaylandMimeChoice::Text(mime) => {
                                read_wayland_offer(&mut offer, mime).and_then(|bytes| {
                                    let text = String::from_utf8_lossy(&bytes).into_owned();
                                    if text.trim().is_empty() {
                                        None
                                    } else {
                                        Some(NewClip::from_text(text, source_app, ts))
                                    }
                                })
                            }
                            WaylandMimeChoice::Sensitive | WaylandMimeChoice::Unsupported => None,
                        };

                        if let Some(new_clip) = maybe_clip {
                            persist_and_emit_clip(&app, &db, new_clip, ts);
                        }
                    }
                    Ok(Some(ClipboardEvent::Cleared { .. })) => {
                        initial_event = false;
                    }
                    Ok(None) => break,
                    Err(err) => {
                        warn!(%err, "Wayland clipboard watcher exited with error");
                        break;
                    }
                }
            }
        });

    if let Err(err) = spawn_res {
        warn!(%err, "failed to spawn Wayland clipboard watcher thread");
        return None;
    }

    info!("started native Wayland clipboard watcher");
    Some(ClipboardWatcherHandle::Wayland(cancel))
}

pub fn spawn_watcher(
    app: AppHandle,
    db: Arc<Mutex<Db>>,
    suppressor: Arc<ClipboardSuppressor>,
    images_dir: PathBuf,
) -> Option<ClipboardWatcherHandle> {
    #[cfg(target_os = "linux")]
    if is_wayland_session() {
        if let Some(handle) = spawn_wayland_watcher(
            app.clone(),
            db.clone(),
            suppressor.clone(),
            images_dir.clone(),
        ) {
            return Some(handle);
        }
    }

    let ctx = match ClipboardContext::new() {
        Ok(c) => c,
        Err(err) => {
            warn!(%err, "clipboard context unavailable; watcher disabled");
            return None;
        }
    };

    let mut watcher = match ClipboardWatcherContext::new() {
        Ok(w) => w,
        Err(err) => {
            warn!(%err, "clipboard watcher unavailable; watcher disabled");
            return None;
        }
    };

    let shutdown = watcher.get_shutdown_channel();
    let handler = ToteClipboardHandler {
        app,
        db,
        suppressor,
        images_dir,
        ctx,
    };
    watcher.add_handler(handler);

    let spawn_res = std::thread::Builder::new()
        .name("tote-clipboard-watcher".to_string())
        .spawn(move || {
            watcher.start_watch();
        });

    if let Err(err) = spawn_res {
        warn!(%err, "failed to spawn clipboard watcher thread");
        return None;
    }

    Some(ClipboardWatcherHandle::Standard(Some(shutdown)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suppresses_within_window() {
        let sup = ClipboardSuppressor::default();
        assert!(!sup.is_suppressed());
        sup.suppress_for_ms(500);
        assert!(sup.is_suppressed());
    }

    #[test]
    fn filters_default_and_custom_ignored_apps() {
        assert!(is_ignored_app(Some("1Password"), &[]));
        assert!(is_ignored_app(Some("bitwarden"), &[]));
        assert!(is_ignored_app(Some("KeePassXC"), &[]));
        assert!(is_ignored_app(Some("secrets"), &[]));
        assert!(is_ignored_app(Some("org.gnome.World.Secrets"), &[]));
        assert!(is_ignored_app(Some("seahorse"), &[]));
        assert!(is_ignored_app(Some("Proton Pass"), &[]));
        assert!(is_ignored_app(Some("pinentry-gnome3"), &[]));
        assert!(!is_ignored_app(Some("Ghostty"), &[]));
        assert!(!is_ignored_app(Some("Firefox"), &[]));

        let custom = parse_ignored_apps(Some("[\"Signal\", \"Telegram\"]"));
        assert!(is_ignored_app(Some("Signal"), &custom));
        let csv = parse_ignored_apps(Some("authy, secret-tool"));
        assert!(is_ignored_app(Some("Authy Desktop"), &csv));
    }

    #[test]
    fn parses_hyprland_active_window_json() {
        let normal = r#"{"class": "com.mitchellh.ghostty", "initialClass": "ghostty"}"#;
        assert_eq!(
            parse_hyprland_active_app(normal),
            Some("com.mitchellh.ghostty".to_string())
        );

        let fallback = r#"{"class": "", "initialClass": "Bitwarden"}"#;
        assert_eq!(
            parse_hyprland_active_app(fallback),
            Some("Bitwarden".to_string())
        );

        let whitespace = r#"{"class": "   ", "initialClass": " 1Password "}"#;
        assert_eq!(
            parse_hyprland_active_app(whitespace),
            Some("1Password".to_string())
        );

        assert_eq!(parse_hyprland_active_app("{}"), None);
        assert_eq!(parse_hyprland_active_app("not json"), None);
    }

    #[test]
    fn parses_sway_tree_json() {
        let wayland_tree = r#"{
            "name": "root",
            "focused": false,
            "nodes": [
                {
                    "name": "DP-1",
                    "focused": false,
                    "nodes": [
                        {"name": "ghostty", "focused": true, "app_id": "com.mitchellh.ghostty"}
                    ],
                    "floating_nodes": []
                }
            ]
        }"#;
        assert_eq!(
            parse_sway_active_app(wayland_tree),
            Some("com.mitchellh.ghostty".to_string())
        );

        let xwayland_floating = r#"{
            "name": "root",
            "nodes": [
                {
                    "name": "1",
                    "floating_nodes": [
                        {
                            "name": "1Password",
                            "focused": true,
                            "app_id": null,
                            "window_properties": {"class": "1Password"}
                        }
                    ]
                }
            ]
        }"#;
        assert_eq!(
            parse_sway_active_app(xwayland_floating),
            Some("1Password".to_string())
        );

        let unfocused = r#"{"name": "root", "nodes": [{"name": "a", "focused": false, "app_id": "firefox"}]}"#;
        assert_eq!(parse_sway_active_app(unfocused), None);
        assert_eq!(parse_sway_active_app("invalid"), None);
    }

    #[test]
    fn parses_macos_lsappinfo_name_and_file_uris() {
        assert_eq!(
            parse_macos_lsappinfo_name("\"LSDisplayName\"=\"1Password\"\n"),
            Some("1Password".to_string())
        );
        assert_eq!(
            parse_macos_lsappinfo_name("\"LSDisplayName\"=[ NULL ]\n"),
            None
        );
        assert_eq!(
            normalize_clipboard_file_uri("file:///home/user/My%20Docs/report.pdf"),
            Some("/home/user/My Docs/report.pdf".to_string())
        );
        assert_eq!(
            normalize_clipboard_file_uri("file://localhost/tmp/main.ts"),
            Some("/tmp/main.ts".to_string())
        );
    }

    #[test]
    fn selects_wayland_mime_with_privacy_and_priority() {
        let sensitive = vec![
            "text/plain;charset=utf-8".to_string(),
            "x-kde-passwordManagerHint".to_string(),
        ];
        assert_eq!(select_wayland_mime(&sensitive), WaylandMimeChoice::Sensitive);

        let files = vec![
            "text/plain".to_string(),
            "text/uri-list".to_string(),
        ];
        assert_eq!(
            select_wayland_mime(&files),
            WaylandMimeChoice::Files("text/uri-list")
        );

        let image = vec![
            "image/jpeg".to_string(),
            "image/png".to_string(),
            "text/plain".to_string(),
        ];
        assert_eq!(
            select_wayland_mime(&image),
            WaylandMimeChoice::ImagePng("image/png")
        );

        let text = vec![
            "STRING".to_string(),
            "text/plain;charset=utf-8".to_string(),
        ];
        assert_eq!(
            select_wayland_mime(&text),
            WaylandMimeChoice::Text("text/plain;charset=utf-8")
        );

        assert_eq!(
            select_wayland_mime(&["application/octet-stream".to_string()]),
            WaylandMimeChoice::Unsupported
        );
    }

    #[test]
    fn parses_wayland_uri_list_skipping_comments() {
        let raw = "# comment\r\nfile:///home/daniela/a.png\r\n\nfile:///home/daniela/b%20c.txt\n";
        assert_eq!(
            parse_uri_list(raw),
            vec![
                "file:///home/daniela/a.png".to_string(),
                "file:///home/daniela/b%20c.txt".to_string(),
            ]
        );
    }

    #[test]
    fn parses_windows_executable_names() {
        assert_eq!(
            parse_windows_exe_name(r"C:\Program Files\1Password\1Password.exe"),
            Some("1Password".to_string())
        );
        assert_eq!(
            parse_windows_exe_name(r"C:\Users\Sister\AppData\Local\Bitwarden\Bitwarden.EXE"),
            Some("Bitwarden".to_string())
        );
        assert_eq!(parse_windows_exe_name("   "), None);
    }

    #[test]
    fn parses_xprop_wm_class_output() {
        assert_eq!(
            parse_xprop_wm_class(r#"WM_CLASS(STRING) = "antigravity", "Antigravity""#),
            Some("Antigravity".to_string())
        );
        assert_eq!(
            parse_xprop_wm_class(r#"WM_CLASS(STRING) = "google-chrome", "Google-chrome""#),
            Some("Google-chrome".to_string())
        );
        assert_eq!(
            parse_xprop_wm_class(r#"WM_CLASS(STRING) = "Navigator", "firefox""#),
            Some("firefox".to_string())
        );
        assert_eq!(parse_xprop_wm_class("WM_CLASS:  not found."), None);
    }
}

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;

use crate::backup::{
    BackupSummary, apply_staged_backup, read_and_stage_encrypted_backup, snapshot_backup_data,
    write_encrypted_backup,
};
use crate::classifier::{ClipKind, hash_bytes};
use crate::clipboard::{ClipboardSuppressor, ClipboardWatcherHandle, remove_orphaned_images};
use crate::config::{
    DEFAULT_AI_EFFORT_COMPLEX, DEFAULT_AI_EFFORT_QUICK, DEFAULT_AI_TRANSLATE_TARGET,
    DEFAULT_HISTORY_LIMIT, DEFAULT_SHORTCUT, setting_keys,
};
use crate::db::{
    Clip, ClipFilter, ClipListItem, CollectionRule, CollectionRuleInput, Db, McpAuditEntry,
    McpClient, McpClientPermissions, Scratchpad, now_ms,
};
use crate::error::{ToteError, ToteResult};
use crate::mcp::default_db_path;
use crate::ocr::{OcrStatus, get_ocr_status as probe_ocr_status, run_ocr};
use crate::paste::{PasteBackend, PasteOptions, PasteResult, current_session_type};
use crate::updater::{InstallUpdateResult, is_updater_available};
use crate::url_preview::{UrlPreview, fetch_url_preview as load_url_preview};
use crate::window::{
    MAIN_WINDOW_LABEL, WindowState, begin_modal_dialog, hide_main_window,
    prepare_windows_focus_handoff, rebind_global_shortcut, set_docked, set_editor_window_expanded,
    shortcut_from_env,
};

pub struct AppState {
    pub db: Arc<Mutex<Db>>,
    pub suppressor: Arc<ClipboardSuppressor>,
    pub window_state: Arc<WindowState>,
    pub paste_backend: Arc<dyn PasteBackend>,
    pub images_dir: PathBuf,
    pub watcher_active: bool,
    pub _watcher_shutdown: Mutex<Option<ClipboardWatcherHandle>>,
}

impl AppState {
    fn lock_db(&self) -> ToteResult<std::sync::MutexGuard<'_, Db>> {
        self.db.lock().map_err(|_| ToteError::LockPoisoned)
    }
}

/// Ensures an image path stays strictly inside Tote's managed `images_dir`
/// after canonicalization, preventing path traversal or arbitrary local file reads.
pub(crate) fn resolve_safe_image_path(
    images_dir: &std::path::Path,
    raw_path: &str,
) -> ToteResult<PathBuf> {
    std::fs::create_dir_all(images_dir)?;
    let canonical_dir = std::fs::canonicalize(images_dir)?;
    let canonical_file = std::fs::canonicalize(raw_path)
        .map_err(|_| ToteError::NotFound(format!("image file not found: {raw_path}")))?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err(ToteError::InvalidInput(
            "Image path is outside Tote's images directory".to_string(),
        ));
    }
    Ok(canonical_file)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthStatus {
    pub app: &'static str,
    pub version: &'static str,
    pub display_server: String,
    pub docked: bool,
    pub global_shortcut: String,
    pub shortcut_registered: bool,
    pub shortcut_error: Option<String>,
    pub shortcut_overridden_by_env: bool,
    pub watcher_active: bool,
    pub clip_count: i64,
    pub target_app: Option<String>,
    pub updater_available: bool,
}

#[tauri::command]
pub fn get_health(app: AppHandle, state: State<'_, AppState>) -> ToteResult<HealthStatus> {
    let clip_count = state.lock_db()?.clip_count()?;
    Ok(HealthStatus {
        app: "tote",
        version: env!("CARGO_PKG_VERSION"),
        display_server: current_session_type(),
        docked: state.window_state.is_docked(),
        global_shortcut: state.window_state.active_shortcut(),
        shortcut_registered: state.window_state.is_shortcut_registered(),
        shortcut_error: state.window_state.shortcut_error(),
        shortcut_overridden_by_env: shortcut_from_env().is_some(),
        watcher_active: state.watcher_active,
        clip_count,
        target_app: state.window_state.target_app_name(),
        updater_available: is_updater_available(app.config()),
    })
}

#[tauri::command]
pub fn list_clips(state: State<'_, AppState>, filter: Option<ClipFilter>) -> ToteResult<Vec<Clip>> {
    let db = state.lock_db()?;
    let _ = db.prune_expired(now_ms());
    db.list_clips(&filter.unwrap_or_default())
}

#[tauri::command]
pub fn search_clips(
    state: State<'_, AppState>,
    query: String,
    filter: Option<ClipFilter>,
) -> ToteResult<Vec<Clip>> {
    let db = state.lock_db()?;
    let _ = db.prune_expired(now_ms());
    db.search_clips(&query, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn list_clip_summaries(
    state: State<'_, AppState>,
    filter: Option<ClipFilter>,
) -> ToteResult<Vec<ClipListItem>> {
    let db = state.lock_db()?;
    let _ = db.prune_expired(now_ms());
    db.list_clip_summaries(&filter.unwrap_or_default())
}

#[tauri::command]
pub fn search_clip_summaries(
    state: State<'_, AppState>,
    query: String,
    filter: Option<ClipFilter>,
) -> ToteResult<Vec<ClipListItem>> {
    let db = state.lock_db()?;
    let _ = db.prune_expired(now_ms());
    db.search_clip_summaries(&query, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn get_clip(state: State<'_, AppState>, id: String) -> ToteResult<Option<Clip>> {
    state.lock_db()?.get_clip(&id)
}

#[tauri::command]
pub async fn paste_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    options: Option<PasteOptions>,
) -> ToteResult<PasteResult> {
    let mut opts = options.unwrap_or_default();
    let clip = {
        state
            .lock_db()?
            .get_clip(&id)?
            .ok_or_else(|| ToteError::NotFound(format!("clip {id}")))?
    };

    if clip.kind == ClipKind::Image && !opts.plain_text {
        let Some(ref img_path) = clip.image_path else {
            return Err(ToteError::NotFound(format!("image path for clip {id}")));
        };
        let safe_path = resolve_safe_image_path(&state.images_dir, img_path)?;
        state.paste_backend.copy_image(&safe_path)?;
    } else if clip.kind == ClipKind::File && !opts.plain_text {
        let paths: Vec<String> = clip
            .content
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        state.paste_backend.copy_files(&paths)?;
    } else {
        let text = plain_text_payload(&clip, &state.images_dir)?;
        state.paste_backend.copy_text(&text)?;
    }

    if opts.copy_only {
        return Ok(PasteResult {
            pasted: false,
            copied: true,
            reason: Some("copy-only".to_string()),
        });
    }

    let prev_window = state.window_state.previous_window();
    if opts.target_x11_window.is_none() {
        opts.target_x11_window = prev_window.x11_window_id;
    }
    if opts.target_windows_hwnd.is_none() {
        opts.target_windows_hwnd = prev_window.windows_hwnd;
    }

    // Grant foreground handoff while Tote still owns focus, then hide on the UI
    // thread and run the focus wait + synthetic paste off the main thread so
    // Win32 / WebView2 finishes hiding and releasing focus before SendInput fires.
    prepare_windows_focus_handoff(opts.target_windows_hwnd);
    if !state.window_state.is_docked() {
        let _ = hide_main_window(&app);
    }

    let paste_backend = Arc::clone(&state.paste_backend);
    let result = tokio::task::spawn_blocking(move || paste_backend.trigger_paste(&opts))
        .await
        .map_err(|err| ToteError::Clipboard(format!("paste task failed: {err}")))?;

    Ok(result)
}

fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let display = path.to_string_lossy();
    if let Some(unc) = display.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    display
        .strip_prefix(r"\\?\")
        .unwrap_or(&display)
        .to_string()
}

fn plain_text_payload(clip: &Clip, images_dir: &Path) -> ToteResult<String> {
    if clip.kind == ClipKind::Image {
        let Some(ref img_path) = clip.image_path else {
            return Err(ToteError::NotFound(format!(
                "image path for clip {}",
                clip.id
            )));
        };
        let safe_path = resolve_safe_image_path(images_dir, img_path)?;
        return Ok(strip_windows_verbatim_prefix(&safe_path));
    }
    Ok(clip.content.clone())
}

#[tauri::command]
pub fn copy_text(state: State<'_, AppState>, text: String) -> ToteResult<()> {
    state.paste_backend.copy_text(&text)
}

#[tauri::command]
pub fn delete_clip(state: State<'_, AppState>, id: String) -> ToteResult<bool> {
    // Keep image files briefly on disk so Undo can restore deleted image clips;
    // the frontend triggers `cleanup_orphaned_image` once the Undo window ends
    // and startup runs `sweep_orphaned_images` for any remaining orphans.
    state.lock_db()?.delete_clip(&id)
}

#[tauri::command]
pub fn cleanup_orphaned_image(state: State<'_, AppState>, image_path: String) -> ToteResult<bool> {
    let safe_path = resolve_safe_image_path(&state.images_dir, &image_path)?;
    let safe_str = strip_windows_verbatim_prefix(&safe_path);
    let referenced = {
        let db = state.lock_db()?;
        db.is_image_path_referenced(&safe_str)? || db.is_image_path_referenced(&image_path)?
    };
    if referenced {
        return Ok(false);
    }
    match std::fs::remove_file(&safe_path) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.into()),
    }
}

#[tauri::command]
pub fn restore_clip(state: State<'_, AppState>, mut clip: Clip) -> ToteResult<Clip> {
    if clip.kind != ClipKind::Image && clip.content.is_empty() && clip.byte_size > 0 {
        return Err(ToteError::InvalidInput(
            "Cannot restore an unhydrated clip summary.".to_string(),
        ));
    }
    if let Some(ref img_path) = clip.image_path
        && !img_path.trim().is_empty()
    {
        let safe = resolve_safe_image_path(&state.images_dir, img_path)?;
        clip.image_path = Some(strip_windows_verbatim_prefix(&safe));
    }
    if let Some(ref orig_path) = clip.original_image_path
        && !orig_path.trim().is_empty()
    {
        let safe = resolve_safe_image_path(&state.images_dir, orig_path)?;
        clip.original_image_path = Some(strip_windows_verbatim_prefix(&safe));
    }
    state.lock_db()?.restore_clip(&clip)
}

#[tauri::command]
pub fn toggle_pin(state: State<'_, AppState>, id: String) -> ToteResult<Clip> {
    state.lock_db()?.toggle_pin(&id)
}

#[tauri::command]
pub fn set_collection(
    state: State<'_, AppState>,
    id: String,
    collection: Option<String>,
) -> ToteResult<Clip> {
    state.lock_db()?.set_collection(&id, collection.as_deref())
}

#[tauri::command]
pub fn toggle_mcp_shared(state: State<'_, AppState>, id: String) -> ToteResult<Clip> {
    state.lock_db()?.toggle_mcp_shared(&id)
}

#[tauri::command]
pub fn update_clip_content(
    state: State<'_, AppState>,
    id: String,
    content: String,
) -> ToteResult<Clip> {
    state.lock_db()?.update_clip_content(&id, &content)
}

#[tauri::command]
pub fn list_collections(state: State<'_, AppState>) -> ToteResult<Vec<String>> {
    state.lock_db()?.list_collections()
}

#[tauri::command]
pub fn get_collection_order(state: State<'_, AppState>) -> ToteResult<Vec<String>> {
    state.lock_db()?.get_collection_order()
}

#[tauri::command]
pub fn set_collection_order(
    state: State<'_, AppState>,
    order: Vec<String>,
) -> ToteResult<Vec<String>> {
    state.lock_db()?.set_collection_order(&order)
}

#[tauri::command]
pub fn rename_collection(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> ToteResult<usize> {
    state.lock_db()?.rename_collection(&from, &to)
}

#[tauri::command]
pub fn delete_collection(state: State<'_, AppState>, path: String) -> ToteResult<usize> {
    state.lock_db()?.delete_collection(&path)
}

#[tauri::command]
pub fn list_scratchpads(state: State<'_, AppState>) -> ToteResult<Vec<Scratchpad>> {
    state.lock_db()?.list_scratchpads()
}

#[tauri::command]
pub fn save_scratchpad(
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    content: String,
    pinned: Option<bool>,
) -> ToteResult<Scratchpad> {
    state
        .lock_db()?
        .save_scratchpad(&id, title.as_deref(), &content, pinned)
}

#[tauri::command]
pub fn create_scratchpad(state: State<'_, AppState>, title: String) -> ToteResult<Scratchpad> {
    state.lock_db()?.create_scratchpad(&title)
}

#[tauri::command]
pub fn delete_scratchpad(state: State<'_, AppState>, id: String) -> ToteResult<bool> {
    state.lock_db()?.delete_scratchpad(&id)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    pub allow_read_latest: bool,
    pub db_path: String,
    pub binary_path: String,
}

fn default_global_shortcut() -> String {
    DEFAULT_SHORTCUT.to_string()
}

fn default_history_limit() -> usize {
    DEFAULT_HISTORY_LIMIT
}

fn default_ai_effort_quick() -> String {
    DEFAULT_AI_EFFORT_QUICK.to_string()
}

fn default_ai_effort_complex() -> String {
    DEFAULT_AI_EFFORT_COMPLEX.to_string()
}

fn normalize_effort(value: &str, fallback: &str) -> String {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn default_open_at_cursor() -> bool {
    true
}

fn default_ai_translate_target() -> String {
    DEFAULT_AI_TRANSLATE_TARGET.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCustomAction {
    pub id: String,
    pub label: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub ai_provider: String,
    pub ai_api_key: String,
    pub ai_base_url: String,
    pub ai_model: String,
    #[serde(default)]
    pub ai_model_quick: String,
    #[serde(default)]
    pub ai_model_complex: String,
    #[serde(default = "default_ai_effort_quick")]
    pub ai_effort_quick: String,
    #[serde(default = "default_ai_effort_complex")]
    pub ai_effort_complex: String,
    #[serde(default = "default_ai_translate_target")]
    pub ai_translate_target: String,
    #[serde(default)]
    pub ai_vision_enabled: bool,
    #[serde(default)]
    pub ai_custom_actions: Vec<AiCustomAction>,
    pub ignored_apps: String,
    pub mcp_allow_read_latest: bool,
    #[serde(default = "default_global_shortcut")]
    pub global_shortcut: String,
    #[serde(default = "default_history_limit")]
    pub history_limit: usize,
    #[serde(default)]
    pub click_to_copy: bool,
    #[serde(default = "default_clip_sort_order")]
    pub clip_sort_order: String,
    #[serde(default = "default_show_shortcut_bar")]
    pub show_shortcut_bar: bool,
    #[serde(default = "default_autostart")]
    pub autostart: bool,
    #[serde(default = "default_open_at_cursor")]
    pub open_at_cursor: bool,
}

fn default_autostart() -> bool {
    true
}

fn default_show_shortcut_bar() -> bool {
    true
}

fn default_clip_sort_order() -> String {
    "pinned-first".to_string()
}

fn normalize_clip_sort_order(raw: &str) -> String {
    if raw.trim().eq_ignore_ascii_case("recent") {
        "recent".to_string()
    } else {
        "pinned-first".to_string()
    }
}

fn resolve_mcp_binary_path() -> String {
    let bin_name = format!("tote-mcp{}", std::env::consts::EXE_SUFFIX);
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let candidate = dir.join(&bin_name);
        if candidate.exists() {
            return strip_windows_verbatim_prefix(&candidate);
        }
    }
    bin_name
}

fn read_allow_read_latest(db: &Db) -> bool {
    db.get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST)
}

#[tauri::command]
pub fn list_mcp_clients(state: State<'_, AppState>) -> ToteResult<Vec<McpClient>> {
    state.lock_db()?.list_mcp_clients()
}

#[tauri::command]
pub fn set_mcp_client_approved(
    state: State<'_, AppState>,
    id: String,
    approved: bool,
) -> ToteResult<McpClient> {
    let db = state.lock_db()?;
    let client = db.set_mcp_client_approved(&id, approved)?;
    let _ = db.append_mcp_audit(
        &client.name,
        if approved {
            "mcp.client.consent"
        } else {
            "mcp.client.revoke"
        },
        "success",
        0,
        None,
    );
    Ok(client)
}

#[tauri::command]
pub fn set_mcp_client_permissions(
    state: State<'_, AppState>,
    id: String,
    permissions: McpClientPermissions,
) -> ToteResult<McpClient> {
    let db = state.lock_db()?;
    let client = db.set_mcp_client_permissions(&id, &permissions)?;
    let _ = db.append_mcp_audit(&client.name, "mcp.client.permissions", "success", 0, None);
    Ok(client)
}

#[tauri::command]
pub fn list_collection_rules(state: State<'_, AppState>) -> ToteResult<Vec<CollectionRule>> {
    state.lock_db()?.list_collection_rules()
}

#[tauri::command]
pub fn upsert_collection_rule(
    state: State<'_, AppState>,
    rule: CollectionRuleInput,
) -> ToteResult<CollectionRule> {
    state.lock_db()?.upsert_collection_rule(&rule)
}

#[tauri::command]
pub fn delete_collection_rule(state: State<'_, AppState>, id: String) -> ToteResult<bool> {
    state.lock_db()?.delete_collection_rule(&id)
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn expand_home_path(raw: &str) -> PathBuf {
    if raw == "~"
        && let Some(home) = user_home_dir()
    {
        return home;
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\"))
        && let Some(home) = user_home_dir()
    {
        return home.join(rest);
    }
    PathBuf::from(raw)
}

fn default_backup_filename() -> String {
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    format!("tote-backup-{stamp}.tote-backup")
}

fn ensure_backup_extension(mut path: PathBuf) -> PathBuf {
    if path.extension().is_none() {
        path.set_extension("tote-backup");
    }
    path
}

fn resolve_export_destination(path: Option<&str>) -> PathBuf {
    let mut dest = match path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => {
            let expanded = expand_home_path(custom);
            if expanded.is_dir() || custom.ends_with('/') || custom.ends_with('\\') {
                expanded.join(default_backup_filename())
            } else {
                expanded
            }
        }
        None => {
            let base_dir = user_home_dir().unwrap_or_else(std::env::temp_dir);
            base_dir.join(default_backup_filename())
        }
    };
    if dest.is_relative()
        && let Ok(cwd) = std::env::current_dir()
    {
        dest = cwd.join(dest);
    }
    dest
}

fn resolve_folder_to_open(raw_path: &str) -> ToteResult<PathBuf> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "Enter a backup file or folder path.".to_string(),
        ));
    }
    let expanded = expand_home_path(trimmed);
    let candidate = if expanded.is_dir() {
        expanded
    } else if let Some(parent) = expanded.parent() {
        if parent.as_os_str().is_empty() {
            std::env::current_dir()?
        } else {
            parent.to_path_buf()
        }
    } else {
        std::env::current_dir()?
    };
    if !candidate.is_dir() {
        return Err(ToteError::NotFound(format!(
            "Folder not found: {}",
            candidate.display()
        )));
    }
    let canonical = std::fs::canonicalize(&candidate)?;
    Ok(PathBuf::from(strip_windows_verbatim_prefix(&canonical)))
}

#[cfg(any(target_os = "windows", test))]
fn windows_explorer_select_raw_arg(file: &Path) -> std::ffi::OsString {
    let mut arg = std::ffi::OsString::from("/select,\"");
    arg.push(file.as_os_str());
    arg.push("\"");
    arg
}

#[cfg(target_os = "windows")]
mod windows_shell {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{
        ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    pub(super) struct ComGuard(bool);

    impl ComGuard {
        pub(super) fn init_sta() -> Self {
            // SAFETY: Initializes COM STA on the current blocking worker thread.
            let hr = unsafe {
                CoInitializeEx(
                    std::ptr::null(),
                    (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
                )
            };
            // Only pair with CoUninitialize when CoInitializeEx succeeded (S_OK or S_FALSE).
            Self(hr >= 0)
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: Balanced with a successful CoInitializeEx on the same thread.
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    pub(super) fn wide_null(os: &OsStr) -> Vec<u16> {
        os.encode_wide().chain(std::iter::once(0)).collect()
    }

    pub(super) fn open_folder(folder: &Path) -> Result<(), String> {
        let _com = ComGuard::init_sta();
        // Use the "explore" verb and a trailing backslash so Windows Shell strictly
        // browses the directory instead of resolving a sibling `<name>.exe/.bat/.cmd` (CWE-427).
        let verb = wide_null(OsStr::new("explore"));
        let mut folder_os = folder.as_os_str().to_os_string();
        if !folder.to_string_lossy().ends_with('\\') {
            folder_os.push("\\");
        }
        let target = wide_null(&folder_os);
        // SAFETY: Null-terminated UTF-16 strings stay alive across the synchronous ShellExecuteW call.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.addr() > 32 {
            Ok(())
        } else {
            Err(format!("ShellExecuteW failed with code {}", result.addr()))
        }
    }

    pub(super) fn reveal_file(file: &Path) -> Result<(), String> {
        let _com = ComGuard::init_sta();
        let wide_path = wide_null(file.as_os_str());
        // SAFETY: `wide_path` is null-terminated UTF-16; `pidl` is checked for null and freed with `ILFree`.
        unsafe {
            let pidl = ILCreateFromPathW(wide_path.as_ptr());
            if pidl.is_null() {
                return Err("ILCreateFromPathW returned null".to_string());
            }
            // With cidl = 0, pidlFolder points to the single item to open and highlight in its parent folder.
            let hr = SHOpenFolderAndSelectItems(pidl.cast_const(), 0, std::ptr::null(), 0);
            ILFree(pidl.cast_const());
            if hr >= 0 {
                Ok(())
            } else {
                Err(format!(
                    "SHOpenFolderAndSelectItems failed with HRESULT 0x{:08X}",
                    hr as u32
                ))
            }
        }
    }
}

fn open_folder_in_file_manager(folder: &Path) -> ToteResult<String> {
    #[cfg(target_os = "windows")]
    {
        if let Err(err) = windows_shell::open_folder(folder) {
            tracing::warn!(%err, path = %folder.display(), "ShellExecuteW folder open failed; falling back to explorer");
            std::process::Command::new("explorer")
                .arg(folder)
                .spawn()
                .map_err(|err| ToteError::InvalidInput(format!("Could not open folder: {err}")))?;
        }
        Ok(folder.to_string_lossy().into_owned())
    }

    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "linux")]
        let mut cmd = {
            let mut c = std::process::Command::new("xdg-open");
            c.arg(folder);
            c
        };
        #[cfg(target_os = "macos")]
        let mut cmd = {
            let mut c = std::process::Command::new("open");
            c.args(["-a", "Finder"]);
            c.arg(folder);
            c
        };

        cmd.spawn()
            .map_err(|err| ToteError::InvalidInput(format!("Could not open folder: {err}")))?;
        Ok(folder.to_string_lossy().into_owned())
    }
}

#[derive(Debug, PartialEq, Eq)]
enum RevealTarget {
    File(PathBuf),
    Folder(PathBuf),
}

fn resolve_reveal_target(raw_path: &str) -> ToteResult<RevealTarget> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "Enter a file or folder path.".to_string(),
        ));
    }
    let expanded = expand_home_path(trimmed);
    if expanded.is_file() {
        let canonical = std::fs::canonicalize(&expanded)?;
        return Ok(RevealTarget::File(PathBuf::from(
            strip_windows_verbatim_prefix(&canonical),
        )));
    }
    if expanded.is_dir() {
        let canonical = std::fs::canonicalize(&expanded)?;
        return Ok(RevealTarget::Folder(PathBuf::from(
            strip_windows_verbatim_prefix(&canonical),
        )));
    }
    let folder = resolve_folder_to_open(trimmed)?;
    Ok(RevealTarget::Folder(folder))
}

#[cfg(any(target_os = "linux", test))]
fn path_to_file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut encoded = String::with_capacity(raw.len() + 7);
    encoded.push_str("file://");
    for byte in raw.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                encoded.push(*byte as char);
            }
            other => {
                encoded.push_str(&format!("%{other:02X}"));
            }
        }
    }
    encoded
}

fn reveal_target_in_file_manager(target: &RevealTarget) -> ToteResult<String> {
    match target {
        RevealTarget::Folder(folder) => open_folder_in_file_manager(folder),
        RevealTarget::File(file) => {
            #[cfg(target_os = "linux")]
            {
                let uri = path_to_file_uri(file);
                let dbus_ok = std::process::Command::new("dbus-send")
                    .args([
                        "--session",
                        "--print-reply",
                        "--dest=org.freedesktop.FileManager1",
                        "--type=method_call",
                        "/org/freedesktop/FileManager1",
                        "org.freedesktop.FileManager1.ShowItems",
                        &format!("array:string:{uri}"),
                        "string:",
                    ])
                    .output()
                    .is_ok_and(|out| out.status.success());
                if !dbus_ok {
                    let parent = file.parent().unwrap_or_else(|| Path::new("/"));
                    open_folder_in_file_manager(parent)?;
                }
                Ok(file.to_string_lossy().into_owned())
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("open")
                    .arg("-R")
                    .arg(file)
                    .spawn()
                    .map_err(|err| {
                        ToteError::InvalidInput(format!("Could not show file in Finder: {err}"))
                    })?;
                Ok(file.to_string_lossy().into_owned())
            }
            #[cfg(target_os = "windows")]
            {
                if let Err(err) = windows_shell::reveal_file(file) {
                    use std::os::windows::process::CommandExt;
                    tracing::warn!(%err, path = %file.display(), "SHOpenFolderAndSelectItems failed; falling back to explorer /select");
                    // explorer.exe rejects `"/select,path"` when Rust quotes the whole arg around
                    // spaces, falling back to Documents; `raw_arg` quotes only the path itself.
                    std::process::Command::new("explorer")
                        .raw_arg(windows_explorer_select_raw_arg(file))
                        .spawn()
                        .map_err(|err| {
                            ToteError::InvalidInput(format!(
                                "Could not show file in File Explorer: {err}"
                            ))
                        })?;
                }
                Ok(file.to_string_lossy().into_owned())
            }
        }
    }
}

#[tauri::command]
pub async fn export_encrypted_backup(
    state: State<'_, AppState>,
    path: Option<String>,
    passphrase: String,
    include_unpinned_images: Option<bool>,
) -> ToteResult<BackupSummary> {
    if passphrase.len() < 6 {
        return Err(ToteError::InvalidInput(
            "Passphrase must be at least 6 characters.".to_string(),
        ));
    }
    let include_unpinned = include_unpinned_images.unwrap_or(true);
    let dest = resolve_export_destination(path.as_deref());
    let snapshot = {
        let db = state.lock_db()?;
        snapshot_backup_data(&db, &state.images_dir, include_unpinned)?
    };
    let images_dir = state.images_dir.clone();
    tokio::task::spawn_blocking(move || {
        write_encrypted_backup(snapshot, &images_dir, &dest, &passphrase)
    })
    .await
    .map_err(|err| ToteError::InvalidInput(format!("Backup export task failed: {err}")))?
}

#[tauri::command]
pub async fn import_encrypted_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    passphrase: String,
) -> ToteResult<BackupSummary> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "Enter the path to a .tote-backup file.".to_string(),
        ));
    }
    let resolved = expand_home_path(trimmed);
    let images_dir = state.images_dir.clone();
    let staged = tokio::task::spawn_blocking(move || {
        read_and_stage_encrypted_backup(&images_dir, &resolved, &passphrase)
    })
    .await
    .map_err(|err| ToteError::InvalidInput(format!("Backup restore task failed: {err}")))??;

    let (summary, open_at_cursor, pinned_first, imported_docked, imported_shortcut) = {
        let db = state.lock_db()?;
        let summary = apply_staged_backup(&db, &state.images_dir, staged)?;
        let open_at_cursor = db
            .get_setting(setting_keys::OPEN_AT_CURSOR)?
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
            .unwrap_or(true);
        let pinned_first = db
            .get_setting(setting_keys::CLIP_SORT_ORDER)?
            .map(|v| !v.trim().eq_ignore_ascii_case("recent"))
            .unwrap_or(true);
        let imported_docked = crate::window::parse_window_mode_docked(
            db.get_setting(setting_keys::WINDOW_MODE)?.as_deref(),
        );
        let imported_shortcut = db
            .get_setting(setting_keys::GLOBAL_SHORTCUT)?
            .filter(|v| !v.trim().is_empty());
        (
            summary,
            open_at_cursor,
            pinned_first,
            imported_docked,
            imported_shortcut,
        )
    };

    state.window_state.set_open_at_cursor(open_at_cursor);
    state.window_state.set_pinned_first(pinned_first);
    if imported_docked != state.window_state.is_docked() {
        let _ = set_docked(&app, &state.window_state, imported_docked);
    }
    if let Some(shortcut) = imported_shortcut
        && shortcut != state.window_state.active_shortcut()
        && shortcut_from_env().is_none()
    {
        let _ = rebind_global_shortcut(&app, &state.window_state, &shortcut);
    }

    Ok(summary)
}

#[tauri::command]
pub async fn pick_backup_save_path(
    app: AppHandle,
    state: State<'_, AppState>,
    current_path: Option<String>,
) -> ToteResult<Option<String>> {
    let _dialog_guard = begin_modal_dialog(&app, &state.window_state);
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save Tote backup")
        .add_filter("Tote backup", &["tote-backup"]);

    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        builder = builder.set_parent(&win);
    }

    let mut initial_dir = user_home_dir().unwrap_or_else(std::env::temp_dir);
    let mut initial_name = default_backup_filename();
    if let Some(raw) = current_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let expanded = expand_home_path(raw);
        if expanded.is_dir() {
            initial_dir = expanded;
        } else {
            if let Some(parent) = expanded.parent().filter(|p| p.is_dir()) {
                initial_dir = parent.to_path_buf();
            }
            if let Some(name) = expanded.file_name().and_then(|n| n.to_str())
                && !name.is_empty()
            {
                initial_name = name.to_string();
            }
        }
    }
    if initial_dir.is_dir() {
        builder = builder.set_directory(initial_dir);
    }
    builder = builder.set_file_name(initial_name);

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.save_file(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| ToteError::InvalidInput("Save dialog did not return a result.".to_string()))?;

    Ok(picked
        .and_then(|fp| fp.into_path().ok())
        .map(ensure_backup_extension)
        .map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn pick_backup_open_path(
    app: AppHandle,
    state: State<'_, AppState>,
    current_path: Option<String>,
) -> ToteResult<Option<String>> {
    let _dialog_guard = begin_modal_dialog(&app, &state.window_state);
    let mut builder = app
        .dialog()
        .file()
        .set_title("Choose Tote backup")
        .add_filter("Tote backup", &["tote-backup"]);

    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        builder = builder.set_parent(&win);
    }

    let mut initial_dir = user_home_dir().unwrap_or_else(std::env::temp_dir);
    if let Some(raw) = current_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let expanded = expand_home_path(raw);
        if expanded.is_dir() {
            initial_dir = expanded;
        } else if let Some(parent) = expanded.parent().filter(|p| p.is_dir()) {
            initial_dir = parent.to_path_buf();
        }
    }
    if initial_dir.is_dir() {
        builder = builder.set_directory(initial_dir);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_file(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| ToteError::InvalidInput("Open dialog did not return a result.".to_string()))?;

    Ok(picked
        .and_then(|fp| fp.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned()))
}

pub(crate) fn reveal_path_blocking(raw_path: &str) -> ToteResult<String> {
    let target = resolve_reveal_target(raw_path)?;
    reveal_target_in_file_manager(&target)
}

#[tauri::command]
pub async fn open_backup_folder(path: String) -> ToteResult<String> {
    tokio::task::spawn_blocking(move || reveal_path_blocking(&path))
        .await
        .map_err(|err| ToteError::InvalidInput(format!("Could not open folder: {err}")))?
}

#[tauri::command]
pub async fn reveal_in_file_manager(path: String) -> ToteResult<String> {
    tokio::task::spawn_blocking(move || reveal_path_blocking(&path))
        .await
        .map_err(|err| ToteError::InvalidInput(format!("Could not open file manager: {err}")))?
}

#[tauri::command]
pub fn list_mcp_audit_log(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> ToteResult<Vec<McpAuditEntry>> {
    state.lock_db()?.list_mcp_audit_log(limit.unwrap_or(50))
}

#[tauri::command]
pub fn verify_mcp_audit_chain(state: State<'_, AppState>) -> ToteResult<bool> {
    state.lock_db()?.verify_mcp_audit_chain()
}

#[tauri::command]
pub fn get_mcp_settings(state: State<'_, AppState>) -> ToteResult<McpSettings> {
    let db = state.lock_db()?;
    Ok(McpSettings {
        allow_read_latest: read_allow_read_latest(&db),
        db_path: default_db_path().display().to_string(),
        binary_path: resolve_mcp_binary_path(),
    })
}

#[tauri::command]
pub fn set_mcp_settings(
    state: State<'_, AppState>,
    allow_read_latest: bool,
) -> ToteResult<McpSettings> {
    let db = state.lock_db()?;
    db.set_setting(
        setting_keys::MCP_ALLOW_READ_LATEST,
        if allow_read_latest { "true" } else { "false" },
    )?;
    Ok(McpSettings {
        allow_read_latest,
        db_path: default_db_path().display().to_string(),
        binary_path: resolve_mcp_binary_path(),
    })
}

fn load_app_settings_from_db(db: &Db, os_autostart: Option<bool>) -> ToteResult<AppSettings> {
    let autostart = os_autostart.unwrap_or_else(|| db.get_bool_setting(setting_keys::AUTOSTART));
    let open_at_cursor = db
        .get_setting(setting_keys::OPEN_AT_CURSOR)?
        .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
        .unwrap_or(true);
    let show_shortcut_bar = db
        .get_setting(setting_keys::SHOW_SHORTCUT_BAR)?
        .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
        .unwrap_or(true);
    let ai_custom_actions: Vec<AiCustomAction> = db
        .get_setting(setting_keys::AI_CUSTOM_ACTIONS)?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    Ok(AppSettings {
        ai_provider: db
            .get_setting(setting_keys::AI_PROVIDER)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "disabled".to_string()),
        ai_api_key: db
            .get_setting(setting_keys::AI_API_KEY)?
            .unwrap_or_default(),
        ai_base_url: db
            .get_setting(setting_keys::AI_BASE_URL)?
            .unwrap_or_default(),
        ai_model: db.get_setting(setting_keys::AI_MODEL)?.unwrap_or_default(),
        ai_model_quick: db
            .get_setting(setting_keys::AI_MODEL_QUICK)?
            .unwrap_or_default(),
        ai_model_complex: db
            .get_setting(setting_keys::AI_MODEL_COMPLEX)?
            .unwrap_or_default(),
        ai_effort_quick: db
            .get_setting(setting_keys::AI_EFFORT_QUICK)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_ai_effort_quick),
        ai_effort_complex: db
            .get_setting(setting_keys::AI_EFFORT_COMPLEX)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_ai_effort_complex),
        ai_translate_target: db
            .get_setting(setting_keys::AI_TRANSLATE_TARGET)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_ai_translate_target),
        ai_vision_enabled: db.get_bool_setting(setting_keys::AI_VISION_ENABLED),
        ai_custom_actions,
        ignored_apps: db
            .get_setting(setting_keys::IGNORED_APPS)?
            .unwrap_or_default(),
        mcp_allow_read_latest: read_allow_read_latest(db),
        global_shortcut: db
            .get_setting(setting_keys::GLOBAL_SHORTCUT)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_global_shortcut),
        history_limit: db.get_history_limit(),
        click_to_copy: db.get_bool_setting(setting_keys::CLICK_TO_COPY),
        clip_sort_order: db
            .get_setting(setting_keys::CLIP_SORT_ORDER)?
            .map(|v| normalize_clip_sort_order(&v))
            .unwrap_or_else(default_clip_sort_order),
        show_shortcut_bar,
        autostart,
        open_at_cursor,
    })
}

fn save_app_settings_to_db(
    db: &Db,
    settings: AppSettings,
) -> ToteResult<(AppSettings, Vec<String>)> {
    let normalized_shortcut = {
        let trimmed = settings.global_shortcut.trim();
        if trimmed.is_empty() {
            default_global_shortcut()
        } else {
            trimmed.to_string()
        }
    };
    let normalized_effort_quick =
        normalize_effort(&settings.ai_effort_quick, DEFAULT_AI_EFFORT_QUICK);
    let normalized_effort_complex =
        normalize_effort(&settings.ai_effort_complex, DEFAULT_AI_EFFORT_COMPLEX);
    let normalized_translate_target = {
        let trimmed = settings.ai_translate_target.trim();
        if trimmed.is_empty() {
            default_ai_translate_target()
        } else {
            trimmed.to_string()
        }
    };
    let clean_custom_actions: Vec<AiCustomAction> = settings
        .ai_custom_actions
        .into_iter()
        .filter_map(|action| {
            let label = action.label.trim().to_string();
            let prompt = action.prompt.trim().to_string();
            if label.is_empty() || prompt.is_empty() {
                return None;
            }
            let id = if action.id.trim().is_empty() {
                uuid::Uuid::new_v4().to_string()
            } else {
                action.id.trim().to_string()
            };
            Some(AiCustomAction { id, label, prompt })
        })
        .collect();

    let prev_history_limit = db.get_history_limit();
    let provider = settings.ai_provider.trim().to_ascii_lowercase();
    let normalized_provider = match provider.as_str() {
        "openai" | "anthropic" | "google" | "openrouter" | "ollama" | "disabled" => provider,
        _ => "disabled".to_string(),
    };
    let normalized_clip_sort_order = normalize_clip_sort_order(&settings.clip_sort_order);

    db.set_setting(setting_keys::AI_PROVIDER, &normalized_provider)?;
    db.set_setting(setting_keys::AI_API_KEY, settings.ai_api_key.trim())?;
    db.set_setting(setting_keys::AI_BASE_URL, settings.ai_base_url.trim())?;
    db.set_setting(setting_keys::AI_MODEL, settings.ai_model.trim())?;
    db.set_setting(setting_keys::AI_MODEL_QUICK, settings.ai_model_quick.trim())?;
    db.set_setting(
        setting_keys::AI_MODEL_COMPLEX,
        settings.ai_model_complex.trim(),
    )?;
    db.set_setting(setting_keys::AI_EFFORT_QUICK, &normalized_effort_quick)?;
    db.set_setting(setting_keys::AI_EFFORT_COMPLEX, &normalized_effort_complex)?;
    db.set_setting(
        setting_keys::AI_TRANSLATE_TARGET,
        &normalized_translate_target,
    )?;
    db.set_setting(
        setting_keys::AI_VISION_ENABLED,
        if settings.ai_vision_enabled {
            "true"
        } else {
            "false"
        },
    )?;
    let encoded_actions =
        serde_json::to_string(&clean_custom_actions).unwrap_or_else(|_| "[]".into());
    db.set_setting(setting_keys::AI_CUSTOM_ACTIONS, &encoded_actions)?;
    db.set_setting(setting_keys::IGNORED_APPS, settings.ignored_apps.trim())?;
    db.set_setting(setting_keys::GLOBAL_SHORTCUT, &normalized_shortcut)?;
    db.set_setting(
        setting_keys::HISTORY_LIMIT,
        &settings.history_limit.to_string(),
    )?;
    db.set_setting(
        setting_keys::CLICK_TO_COPY,
        if settings.click_to_copy {
            "true"
        } else {
            "false"
        },
    )?;
    db.set_setting(setting_keys::CLIP_SORT_ORDER, &normalized_clip_sort_order)?;
    db.set_setting(
        setting_keys::SHOW_SHORTCUT_BAR,
        if settings.show_shortcut_bar {
            "true"
        } else {
            "false"
        },
    )?;
    db.set_setting(
        setting_keys::AUTOSTART,
        if settings.autostart { "true" } else { "false" },
    )?;
    db.set_setting(
        setting_keys::OPEN_AT_CURSOR,
        if settings.open_at_cursor {
            "true"
        } else {
            "false"
        },
    )?;
    db.set_setting(
        setting_keys::MCP_ALLOW_READ_LATEST,
        if settings.mcp_allow_read_latest {
            "true"
        } else {
            "false"
        },
    )?;

    let lowered = settings.history_limit > 0
        && (prev_history_limit == 0 || settings.history_limit < prev_history_limit);
    let orphaned = if lowered {
        db.prune_excess_clips(settings.history_limit)?
    } else {
        Vec::new()
    };

    let saved = AppSettings {
        ai_provider: normalized_provider,
        ai_api_key: settings.ai_api_key.trim().to_string(),
        ai_base_url: settings.ai_base_url.trim().to_string(),
        ai_model: settings.ai_model.trim().to_string(),
        ai_model_quick: settings.ai_model_quick.trim().to_string(),
        ai_model_complex: settings.ai_model_complex.trim().to_string(),
        ai_effort_quick: normalized_effort_quick,
        ai_effort_complex: normalized_effort_complex,
        ai_translate_target: normalized_translate_target,
        ai_vision_enabled: settings.ai_vision_enabled,
        ai_custom_actions: clean_custom_actions,
        ignored_apps: settings.ignored_apps.trim().to_string(),
        mcp_allow_read_latest: settings.mcp_allow_read_latest,
        global_shortcut: normalized_shortcut,
        history_limit: settings.history_limit,
        click_to_copy: settings.click_to_copy,
        clip_sort_order: normalized_clip_sort_order,
        show_shortcut_bar: settings.show_shortcut_bar,
        autostart: settings.autostart,
        open_at_cursor: settings.open_at_cursor,
    };

    Ok((saved, orphaned))
}

#[tauri::command]
pub fn get_app_settings(app: AppHandle, state: State<'_, AppState>) -> ToteResult<AppSettings> {
    let db = state.lock_db()?;
    load_app_settings_from_db(&db, app.autolaunch().is_enabled().ok())
}

#[tauri::command]
pub fn set_app_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> ToteResult<AppSettings> {
    let normalized_shortcut = {
        let trimmed = settings.global_shortcut.trim();
        if trimmed.is_empty() {
            default_global_shortcut()
        } else {
            trimmed.to_string()
        }
    };

    let (prev_saved_shortcut, prev_saved_autostart) = {
        let db = state.lock_db()?;
        let shortcut = db
            .get_setting(setting_keys::GLOBAL_SHORTCUT)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_global_shortcut);
        let autostart = db.get_bool_setting(setting_keys::AUTOSTART);
        (shortcut, autostart)
    };

    let shortcut_changed = normalized_shortcut != prev_saved_shortcut;
    if shortcut_changed {
        rebind_global_shortcut(&app, &state.window_state, &normalized_shortcut)?;
    } else if !state.window_state.is_shortcut_registered() && shortcut_from_env().is_none() {
        // Best-effort retry when an unchanged shortcut failed at startup so unrelated
        // settings (like AI keys or sort order) are never blocked from saving.
        let _ = rebind_global_shortcut(&app, &state.window_state, &normalized_shortcut);
    }

    let autolaunch = app.autolaunch();
    let current_autostart = autolaunch.is_enabled().unwrap_or(prev_saved_autostart);
    if current_autostart != settings.autostart {
        let result = if settings.autostart {
            autolaunch.enable()
        } else {
            autolaunch.disable()
        };
        result.map_err(|err| {
            ToteError::InvalidInput(format!("Could not update launch on login: {err}"))
        })?;
    }

    let (saved, orphaned_images) = {
        let db = state.lock_db()?;
        save_app_settings_to_db(&db, settings)?
    };

    if !orphaned_images.is_empty() {
        remove_orphaned_images(&orphaned_images);
    }

    state.window_state.set_open_at_cursor(saved.open_at_cursor);
    state
        .window_state
        .set_pinned_first(saved.clip_sort_order != "recent");

    Ok(saved)
}

#[tauri::command]
pub fn save_active_bundle(state: State<'_, AppState>, bundle: String) -> ToteResult<()> {
    let db = state.lock_db()?;
    if bundle.trim().is_empty() {
        db.delete_setting(setting_keys::ACTIVE_BUNDLE)?;
    } else {
        db.set_setting(setting_keys::ACTIVE_BUNDLE, &bundle)?;
    }
    Ok(())
}

#[tauri::command]
pub fn create_bundle_clip(state: State<'_, AppState>, markdown: String) -> ToteResult<Clip> {
    let trimmed = markdown.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "bundle cannot be empty".to_string(),
        ));
    }
    let content = format!("{trimmed}\n");
    let db = state.lock_db()?;
    insert_markdown_clip(&db, content, crate::config::CONTEXT_BUNDLE_SOURCE_APP)
}

#[tauri::command]
pub fn create_generated_clip(
    state: State<'_, AppState>,
    markdown: String,
    source_app: String,
) -> ToteResult<Clip> {
    let trimmed = markdown.trim();
    if trimmed.is_empty() {
        return Err(ToteError::InvalidInput(
            "content cannot be empty".to_string(),
        ));
    }
    let label = source_app.trim();
    let source = if label.is_empty() { "AI" } else { label };
    let content = format!("{trimmed}\n");
    let db = state.lock_db()?;
    insert_markdown_clip(&db, content, source)
}

fn insert_markdown_clip(db: &crate::db::Db, content: String, source_app: &str) -> ToteResult<Clip> {
    let preview = crate::classifier::make_preview(&content, 160);
    let content_hash = crate::classifier::hash_bytes(content.as_bytes());
    let byte_size = content.len() as i64;
    let new_clip = crate::db::NewClip {
        id: None,
        kind: ClipKind::Code,
        content,
        preview,
        language: Some("MD".to_string()),
        image_path: None,
        width: None,
        height: None,
        byte_size,
        ocr_text: None,
        html_content: None,
        source_app: Some(source_app.to_string()),
        content_hash,
        pinned: false,
        collection: None,
        mcp_shared: false,
        expires_at: None,
    };
    db.upsert_clip(new_clip)
}

#[tauri::command]
pub fn get_active_bundle(state: State<'_, AppState>) -> ToteResult<Option<String>> {
    state.lock_db()?.get_shared_bundle()
}

#[tauri::command]
pub async fn run_clip_ocr(state: State<'_, AppState>, clip_id: String) -> ToteResult<Clip> {
    let image_path = {
        let db = state.lock_db()?;
        let clip = db
            .get_clip(&clip_id)?
            .ok_or_else(|| ToteError::NotFound(format!("clip {clip_id}")))?;
        if clip.kind != ClipKind::Image {
            return Err(ToteError::InvalidInput(
                "OCR is only supported for image clips".to_string(),
            ));
        }
        let raw_path = clip
            .image_path
            .ok_or_else(|| ToteError::NotFound(format!("image path for clip {clip_id}")))?;
        resolve_safe_image_path(&state.images_dir, &raw_path)?
    };

    let result = tokio::task::spawn_blocking(move || run_ocr(&image_path))
        .await
        .map_err(|err| ToteError::InvalidInput(format!("OCR task failed: {err}")))??;
    state.lock_db()?.update_clip_ocr(&clip_id, &result.text)
}

fn parse_png_dimensions(bytes: &[u8]) -> Option<(i64, i64)> {
    const PNG_SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[0..8] != PNG_SIG || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?) as i64;
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?) as i64;
    (w > 0 && h > 0).then_some((w, h))
}

fn cleanup_unreferenced_image_files(
    images_dir: &std::path::Path,
    db: &crate::db::Db,
    candidates: &[String],
) {
    for raw in candidates {
        let Ok(safe_path) = resolve_safe_image_path(images_dir, raw) else {
            continue;
        };
        let safe_str = strip_windows_verbatim_prefix(&safe_path);
        let referenced = db.is_image_path_referenced(&safe_str).unwrap_or(true)
            || db.is_image_path_referenced(raw).unwrap_or(true);
        if !referenced {
            let _ = std::fs::remove_file(&safe_path);
        }
    }
}

#[tauri::command]
pub fn read_clip_image_bytes(
    state: State<'_, AppState>,
    clip_id: String,
    original: Option<bool>,
) -> ToteResult<tauri::ipc::Response> {
    let image_path = {
        let db = state.lock_db()?;
        let clip = db
            .get_clip(&clip_id)?
            .ok_or_else(|| ToteError::NotFound(format!("clip {clip_id}")))?;
        if clip.kind != ClipKind::Image {
            return Err(ToteError::InvalidInput("Clip is not an image".to_string()));
        }
        let raw_path = if original.unwrap_or(false) {
            clip.original_image_path
                .or(clip.image_path)
                .ok_or_else(|| ToteError::NotFound(format!("image path for clip {clip_id}")))?
        } else {
            clip.image_path
                .ok_or_else(|| ToteError::NotFound(format!("image path for clip {clip_id}")))?
        };
        resolve_safe_image_path(&state.images_dir, &raw_path)?
    };
    let bytes = std::fs::read(&image_path).map_err(ToteError::Io)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_annotated_image(
    app: AppHandle,
    state: State<'_, AppState>,
    clip_id: String,
    png_bytes: Vec<u8>,
    width: i32,
    height: i32,
    copy_to_clipboard: bool,
    paste_after: bool,
    annotations_json: Option<String>,
    save_as_new_clip: Option<bool>,
    flatten_permanently: Option<bool>,
) -> ToteResult<Clip> {
    if png_bytes.is_empty() {
        return Err(ToteError::InvalidInput(
            "Annotated PNG is empty".to_string(),
        ));
    }
    if width <= 0 || height <= 0 {
        return Err(ToteError::InvalidInput(
            "Invalid annotated image dimensions".to_string(),
        ));
    }

    std::fs::create_dir_all(&state.images_dir)?;
    let new_filename = format!("{}.png", uuid::Uuid::new_v4());
    let new_path = state.images_dir.join(new_filename);
    std::fs::write(&new_path, &png_bytes)?;

    let new_path_str = new_path.to_string_lossy().to_string();
    let content_hash = hash_bytes(&png_bytes);
    let byte_size = png_bytes.len() as i64;

    let updated_res: ToteResult<Clip> = if save_as_new_clip.unwrap_or(false) {
        let preview = format!("Image {width}×{height}");
        let db = state.lock_db()?;
        let source_clip = db.get_clip(&clip_id)?;
        let new_clip = crate::db::NewClip {
            id: None,
            kind: ClipKind::Image,
            content: preview.clone(),
            preview,
            language: Some("IMG".to_string()),
            image_path: Some(new_path_str.clone()),
            width: Some(width as i64),
            height: Some(height as i64),
            byte_size,
            ocr_text: None,
            html_content: None,
            source_app: source_clip
                .as_ref()
                .and_then(|c| c.source_app.clone())
                .or_else(|| Some("Tote Editor".to_string())),
            content_hash,
            pinned: false,
            collection: source_clip.and_then(|c| c.collection),
            mcp_shared: false,
            expires_at: None,
        };
        let inserted = db.upsert_clip(new_clip);
        if let Ok(ref clip) = inserted
            && clip.image_path.as_deref() != Some(new_path_str.as_str())
        {
            // Deduplicated onto an existing clip; clean up the unused file we wrote.
            let _ = std::fs::remove_file(&new_path);
        }
        inserted
    } else {
        let flatten = flatten_permanently.unwrap_or(false);
        let db = state.lock_db()?;
        db.update_clip_annotated_image(
            &clip_id,
            &new_path_str,
            width,
            height,
            byte_size,
            &content_hash,
            annotations_json.as_deref(),
            flatten,
        )
        .map(|(clip, cleanup_candidates)| {
            cleanup_unreferenced_image_files(&state.images_dir, &db, &cleanup_candidates);
            clip
        })
    };

    let updated = match updated_res {
        Ok(clip) => clip,
        Err(err) => {
            let _ = std::fs::remove_file(&new_path);
            return Err(err);
        }
    };

    if copy_to_clipboard || paste_after {
        let paste_backend = Arc::clone(&state.paste_backend);
        let bytes_for_clip = png_bytes;
        tokio::task::spawn_blocking(move || paste_backend.copy_image_bytes(&bytes_for_clip))
            .await
            .map_err(|err| ToteError::Clipboard(format!("Clipboard copy task failed: {err}")))??;
    }

    if paste_after {
        let prev_window = state.window_state.previous_window();
        let opts = PasteOptions {
            plain_text: false,
            shift_paste: false,
            copy_only: false,
            target_x11_window: prev_window.x11_window_id,
            target_windows_hwnd: prev_window.windows_hwnd,
        };
        prepare_windows_focus_handoff(opts.target_windows_hwnd);
        if !state.window_state.is_docked() {
            let _ = hide_main_window(&app);
        }
        let paste_backend = Arc::clone(&state.paste_backend);
        let _ = tokio::task::spawn_blocking(move || paste_backend.trigger_paste(&opts)).await;
    }

    Ok(updated)
}

#[tauri::command]
pub fn revert_clip_image(state: State<'_, AppState>, clip_id: String) -> ToteResult<Clip> {
    let db = state.lock_db()?;
    let existing = db
        .get_clip(&clip_id)?
        .ok_or_else(|| ToteError::NotFound(format!("clip {clip_id}")))?;
    let Some(raw_orig) = existing.original_image_path.as_deref() else {
        return Err(ToteError::InvalidInput(
            "Clip has no saved original image to revert to".to_string(),
        ));
    };
    let safe_orig = resolve_safe_image_path(&state.images_dir, raw_orig)?;
    let bytes = std::fs::read(&safe_orig)?;
    let dims = parse_png_dimensions(&bytes).or_else(|| {
        use clipboard_rs::common::RustImage;
        clipboard_rs::RustImageData::from_bytes(&bytes)
            .ok()
            .map(|img| {
                let (w, h) = img.get_size();
                (w as i64, h as i64)
            })
            .filter(|(w, h)| *w > 0 && *h > 0)
    });
    let content_hash = hash_bytes(&bytes);
    let byte_size = bytes.len() as i64;
    let (updated, cleanup_candidates) = db.revert_clip_to_original(
        &clip_id,
        dims.map(|d| d.0),
        dims.map(|d| d.1),
        byte_size,
        &content_hash,
    )?;
    cleanup_unreferenced_image_files(&state.images_dir, &db, &cleanup_candidates);
    Ok(updated)
}

fn extract_image_request_bytes(body: &tauri::ipc::InvokeBody) -> ToteResult<Vec<u8>> {
    let bytes = match body {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(val) => {
            let arr = val
                .as_array()
                .ok_or_else(|| ToteError::InvalidInput("Missing image bytes".to_string()))?;
            arr.iter()
                .map(|v| {
                    v.as_u64()
                        .and_then(|n| u8::try_from(n).ok())
                        .ok_or_else(|| ToteError::InvalidInput("Invalid image byte".to_string()))
                })
                .collect::<ToteResult<Vec<u8>>>()?
        }
    };
    if bytes.is_empty() {
        return Err(ToteError::InvalidInput("Image bytes are empty".to_string()));
    }
    Ok(bytes)
}

fn extract_export_image_request(
    body: &tauri::ipc::InvokeBody,
    headers: &tauri::http::HeaderMap,
) -> ToteResult<(Vec<u8>, String, Option<String>)> {
    let bytes = extract_image_request_bytes(body)?;
    let extension = headers
        .get("x-tote-ext")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("png")
        .to_string();
    let suggested_name = headers
        .get("x-tote-name")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .filter(|s| !s.is_empty());
    Ok((bytes, extension, suggested_name))
}

#[tauri::command]
pub async fn copy_image_bytes(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> ToteResult<()> {
    let png_bytes = extract_image_request_bytes(request.body())?;
    let paste_backend = Arc::clone(&state.paste_backend);
    tokio::task::spawn_blocking(move || paste_backend.copy_image_bytes(&png_bytes))
        .await
        .map_err(|err| ToteError::Clipboard(format!("Clipboard copy task failed: {err}")))?
}

#[tauri::command]
pub async fn save_exported_image_file(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> ToteResult<Option<String>> {
    let (bytes, extension, suggested_name) =
        extract_export_image_request(request.body(), request.headers())?;
    let (ext, filter_label, filter_exts): (&str, &str, &[&str]) =
        match extension.to_ascii_lowercase().as_str() {
            "png" => ("png", "PNG image", &["png"]),
            "webp" => ("webp", "WebP image", &["webp"]),
            "jpg" | "jpeg" => ("jpg", "JPEG image", &["jpg", "jpeg"]),
            other => {
                return Err(ToteError::InvalidInput(format!(
                    "Unsupported image format: {other}"
                )));
            }
        };
    let stem: String = suggested_name
        .unwrap_or_else(|| {
            format!(
                "tote-screenshot-{}",
                chrono::Utc::now().format("%Y%m%d-%H%M%S")
            )
        })
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    let base_stem = if stem.is_empty() {
        "tote-screenshot"
    } else {
        &stem
    };
    let file_name = format!("{base_stem}.{ext}");

    let default_dir = app
        .path()
        .picture_dir()
        .or_else(|_| app.path().download_dir())
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("Tote");
    std::fs::create_dir_all(&default_dir)?;

    let _dialog_guard = begin_modal_dialog(&app, &state.window_state);
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save screenshot")
        .add_filter(filter_label, filter_exts)
        .set_file_name(&file_name);
    if default_dir.is_dir() {
        builder = builder.set_directory(&default_dir);
    }
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        builder = builder.set_parent(&win);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.save_file(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| ToteError::InvalidInput("Save dialog did not return a result.".to_string()))?;

    let Some(mut target) = picked.and_then(|fp| fp.into_path().ok()) else {
        return Ok(None);
    };
    let appended_ext = target.extension().is_none();
    if appended_ext {
        target.set_extension(ext);
    }
    // Avoid silently overwriting an existing file when appending an extension onto a stem
    // that collides with a file the native dialog did not warn about.
    if appended_ext && target.exists() {
        let parent = target.parent().unwrap_or(&default_dir).to_path_buf();
        let orig_stem = target
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(base_stem)
            .to_string();
        for idx in 2..=999 {
            let candidate = parent.join(format!("{orig_stem}-{idx}.{ext}"));
            if !candidate.exists() {
                target = candidate;
                break;
            }
        }
    }
    if let Some(parent) = target.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    let output_bytes =
        tokio::task::spawn_blocking(move || ensure_exported_image_format(bytes, ext))
            .await
            .map_err(|err| {
                ToteError::InvalidInput(format!("Image encoding task failed: {err}"))
            })??;
    std::fs::write(&target, &output_bytes)?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

/// Ensures exported bytes match the requested file extension.
///
/// Linux WebKitGTK builds compiled without WebP canvas encoding silently return PNG
/// bytes from `canvas.toBlob('image/webp')`. When the header does not match `ext`,
/// transcode on the Rust side so `.webp` and `.jpg` files are always genuine.
fn ensure_exported_image_format(bytes: Vec<u8>, ext: &str) -> ToteResult<Vec<u8>> {
    match ext {
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok(bytes),
        "webp" if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" => {
            Ok(bytes)
        }
        "jpg" if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) => Ok(bytes),
        "png" | "webp" | "jpg" => {
            let decoded = image::load_from_memory(&bytes)
                .map_err(|err| ToteError::InvalidInput(format!("Could not decode image: {err}")))?;
            let mut out = Vec::new();
            let mut cursor = std::io::Cursor::new(&mut out);
            match ext {
                "png" => {
                    decoded
                        .write_to(&mut cursor, image::ImageFormat::Png)
                        .map_err(|err| {
                            ToteError::InvalidInput(format!("Could not encode PNG: {err}"))
                        })?;
                }
                "webp" => {
                    decoded
                        .write_to(&mut cursor, image::ImageFormat::WebP)
                        .map_err(|err| {
                            ToteError::InvalidInput(format!("Could not encode WebP: {err}"))
                        })?;
                }
                "jpg" => {
                    let rgb = decoded.to_rgb8();
                    let mut encoder =
                        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
                    encoder
                        .encode(
                            rgb.as_raw(),
                            rgb.width(),
                            rgb.height(),
                            image::ExtendedColorType::Rgb8,
                        )
                        .map_err(|err| {
                            ToteError::InvalidInput(format!("Could not encode JPEG: {err}"))
                        })?;
                }
                _ => unreachable!(),
            }
            Ok(out)
        }
        other => Err(ToteError::InvalidInput(format!(
            "Unsupported image format: {other}"
        ))),
    }
}

#[tauri::command]
pub fn get_ocr_status() -> ToteResult<OcrStatus> {
    Ok(probe_ocr_status())
}

#[tauri::command]
pub async fn fetch_url_preview(url: String) -> ToteResult<UrlPreview> {
    tokio::task::spawn_blocking(move || load_url_preview(&url))
        .await
        .map_err(|err| ToteError::InvalidInput(format!("URL preview task failed: {err}")))?
}

fn validate_external_url(url: &str) -> ToteResult<&str> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(ToteError::InvalidInput(
            "Only http:// and https:// URLs can be opened".to_string(),
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ToteError::InvalidInput(
            "URL contains invalid whitespace or control characters".to_string(),
        ));
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn open_external_url(url: String) -> ToteResult<()> {
    let trimmed = validate_external_url(&url)?;
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(trimmed);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(trimmed);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // Invoke url.dll directly instead of `cmd /C start`, which interprets `&`, `|`, `^`,
        // and `%` as shell metacharacters (truncating query strings and enabling injection).
        let mut c = std::process::Command::new("rundll32.exe");
        c.args(["url.dll,FileProtocolHandler", trimmed]);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    cmd.spawn()
        .map_err(|err| ToteError::InvalidInput(format!("Could not open URL: {err}")))?;
    Ok(())
}

#[tauri::command]
pub fn set_window_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    docked: bool,
) -> ToteResult<bool> {
    set_docked(&app, &state.window_state, docked)
}

#[tauri::command]
pub fn hide_window(app: AppHandle) -> ToteResult<()> {
    hide_main_window(&app)
}

#[tauri::command]
pub fn set_drag_active(state: State<'_, AppState>, active: bool) {
    state.window_state.set_dragging(active);
}

#[tauri::command]
pub fn set_editor_expanded(
    app: AppHandle,
    state: State<'_, AppState>,
    expanded: bool,
) -> ToteResult<()> {
    set_editor_window_expanded(&app, &state.window_state, expanded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_safe_image_path_blocks_traversal_and_allows_managed_files() {
        let base = std::env::temp_dir().join(format!("tote-safe-img-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();
        let inside = images_dir.join("ok.png");
        let outside = base.join("secret.txt");
        std::fs::write(&inside, b"png").unwrap();
        std::fs::write(&outside, b"secret").unwrap();

        assert!(resolve_safe_image_path(&images_dir, inside.to_str().unwrap()).is_ok());
        assert!(resolve_safe_image_path(&images_dir, outside.to_str().unwrap()).is_err());

        let traversal = images_dir.join("../secret.txt");
        assert!(resolve_safe_image_path(&images_dir, traversal.to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn plain_text_payload_returns_image_path_for_images_and_content_for_text() {
        let base = std::env::temp_dir().join(format!("tote-plain-img-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();
        let img = images_dir.join("shot.png");
        std::fs::write(&img, b"png").unwrap();

        let img_clip = Clip {
            id: "img-1".into(),
            kind: ClipKind::Image,
            content: "Image 640×360".into(),
            preview: "Image 640×360".into(),
            language: Some("IMG".into()),
            image_path: Some(img.to_string_lossy().into_owned()),
            original_image_path: None,
            annotations_json: None,
            width: Some(640),
            height: Some(360),
            byte_size: 3,
            ocr_text: None,
            html_content: None,
            source_app: None,
            content_hash: "h1".into(),
            pinned: false,
            collection: None,
            mcp_shared: false,
            expires_at: None,
            created_at: 0,
            updated_at: 0,
        };
        let resolved = plain_text_payload(&img_clip, &images_dir).unwrap();
        assert_eq!(
            resolved,
            strip_windows_verbatim_prefix(&img.canonicalize().unwrap())
        );
        assert!(!resolved.starts_with(r"\\?\"));

        let text_clip = Clip {
            id: "txt-1".into(),
            kind: ClipKind::Text,
            content: "hello plain text".into(),
            image_path: None,
            ..img_clip
        };
        assert_eq!(
            plain_text_payload(&text_clip, &images_dir).unwrap(),
            "hello plain text"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn backup_path_helpers_resolve_parent_folder_and_append_extension() {
        let base =
            std::env::temp_dir().join(format!("tote-backup-folder-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let file_path = base.join("archive.tote-backup");
        std::fs::write(&file_path, b"test").unwrap();

        let canonical_base = PathBuf::from(strip_windows_verbatim_prefix(
            &std::fs::canonicalize(&base).unwrap(),
        ));
        assert_eq!(
            resolve_folder_to_open(&file_path.to_string_lossy()).unwrap(),
            canonical_base
        );
        assert_eq!(
            resolve_folder_to_open(&base.to_string_lossy()).unwrap(),
            canonical_base
        );
        // Bare relative filename resolves to current working directory cleanly.
        let expected_cwd = PathBuf::from(strip_windows_verbatim_prefix(
            &std::fs::canonicalize(std::env::current_dir().unwrap()).unwrap(),
        ));
        assert_eq!(
            resolve_folder_to_open("my-backup.tote-backup").unwrap(),
            expected_cwd
        );
        // Existing directory destination gets the default dated backup filename appended.
        let dir_dest = resolve_export_destination(Some(&base.to_string_lossy()));
        assert_eq!(dir_dest.parent(), Some(base.as_path()));
        assert_eq!(
            dir_dest.extension().and_then(|e| e.to_str()),
            Some("tote-backup")
        );
        // Relative custom destination resolves to an absolute path.
        assert!(resolve_export_destination(Some("plain-backup.tote-backup")).is_absolute());
        assert!(resolve_folder_to_open("   ").is_err());
        assert!(
            resolve_folder_to_open(&base.join("missing/archive.tote-backup").to_string_lossy())
                .is_err()
        );

        assert_eq!(
            ensure_backup_extension(PathBuf::from("/tmp/my-backup")),
            PathBuf::from("/tmp/my-backup.tote-backup")
        );
        assert_eq!(
            ensure_backup_extension(PathBuf::from("/tmp/my-backup.tote-backup")),
            PathBuf::from("/tmp/my-backup.tote-backup")
        );

        let canonical_file = PathBuf::from(strip_windows_verbatim_prefix(
            &std::fs::canonicalize(&file_path).unwrap(),
        ));
        assert_eq!(
            resolve_reveal_target(&file_path.to_string_lossy()).unwrap(),
            RevealTarget::File(canonical_file)
        );
        assert_eq!(
            resolve_reveal_target(&base.to_string_lossy()).unwrap(),
            RevealTarget::Folder(canonical_base.clone())
        );
        assert_eq!(
            resolve_reveal_target(&base.join("deleted.pdf").to_string_lossy()).unwrap(),
            RevealTarget::Folder(canonical_base)
        );
        assert_eq!(
            path_to_file_uri(Path::new("/home/user/My Docs/file 1#a.pdf")),
            "file:///home/user/My%20Docs/file%201%23a.pdf"
        );
        assert_eq!(
            windows_explorer_select_raw_arg(Path::new(
                r"C:\Users\Jane Doe\AppData\Roaming\dev.tote.desktop\images\shot.png"
            )),
            std::ffi::OsString::from(
                r#"/select,"C:\Users\Jane Doe\AppData\Roaming\dev.tote.desktop\images\shot.png""#
            )
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_il_create_from_path_resolves_spaces_commas_and_unicode() {
        use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree};

        let base = std::env::temp_dir().join(format!(
            "tote win shell test, café {}",
            uuid::Uuid::new_v4()
        ));
        let nested = base.join("My Folder, Screenshots");
        std::fs::create_dir_all(&nested).expect("create nested temp folder");
        let file = nested.join("capture, 01 café.png");
        std::fs::write(&file, b"png").expect("write temp fixture file");

        let RevealTarget::File(resolved) =
            resolve_reveal_target(&file.to_string_lossy()).expect("resolve target file")
        else {
            panic!("expected RevealTarget::File");
        };
        assert!(
            !resolved.to_string_lossy().starts_with(r"\\?\"),
            "verbatim prefix should be stripped before passing to Shell APIs"
        );

        let _com = windows_shell::ComGuard::init_sta();
        let wide = windows_shell::wide_null(resolved.as_os_str());
        // SAFETY: `wide` is null-terminated UTF-16; returned PIDL is freed with `ILFree`.
        unsafe {
            let pidl = ILCreateFromPathW(wide.as_ptr());
            assert!(
                !pidl.is_null(),
                "ILCreateFromPathW should resolve path with spaces, commas, and Unicode: {}",
                resolved.display()
            );
            ILFree(pidl.cast_const());
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn extract_image_request_handles_raw_and_postmessage_json_array() {
        let sample = vec![137u8, 80, 78, 71];
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("x-tote-ext", tauri::http::HeaderValue::from_static("webp"));
        headers.insert(
            "x-tote-name",
            tauri::http::HeaderValue::from_static("shot-1"),
        );

        let raw_body = tauri::ipc::InvokeBody::Raw(sample.clone());
        let (raw_bytes, raw_ext, raw_name) =
            extract_export_image_request(&raw_body, &headers).expect("raw export request");
        assert_eq!(raw_bytes, sample);
        assert_eq!(raw_ext, "webp");
        assert_eq!(raw_name.as_deref(), Some("shot-1"));

        let json_arr_body = tauri::ipc::InvokeBody::Json(serde_json::json!([137, 80, 78, 71]));
        let (json_bytes, json_ext, json_name) =
            extract_export_image_request(&json_arr_body, &headers).expect("json array fallback");
        assert_eq!(json_bytes, sample);
        assert_eq!(json_ext, "webp");
        assert_eq!(json_name.as_deref(), Some("shot-1"));

        assert!(extract_image_request_bytes(&tauri::ipc::InvokeBody::Raw(Vec::new())).is_err());
        assert!(
            extract_image_request_bytes(&tauri::ipc::InvokeBody::Json(serde_json::json!([])))
                .is_err()
        );
        assert!(
            extract_image_request_bytes(&tauri::ipc::InvokeBody::Json(serde_json::json!([256])))
                .is_err()
        );
        assert!(
            extract_image_request_bytes(&tauri::ipc::InvokeBody::Json(
                serde_json::json!({"not": "array"})
            ))
            .is_err()
        );
    }

    #[test]
    fn ensure_exported_image_format_transcodes_png_fallback_to_webp_and_jpeg() {
        let mut png_bytes = Vec::new();
        let img = image::RgbaImage::from_pixel(16, 12, image::Rgba([169, 133, 230, 255]));
        image::DynamicImage::ImageRgba8(img)
            .write_to(
                &mut std::io::Cursor::new(&mut png_bytes),
                image::ImageFormat::Png,
            )
            .expect("encode fixture png");

        let png_out = ensure_exported_image_format(png_bytes.clone(), "png").expect("png");
        assert_eq!(png_out, png_bytes);

        let webp_out = ensure_exported_image_format(png_bytes.clone(), "webp").expect("webp");
        assert!(webp_out.len() >= 12);
        assert_eq!(&webp_out[0..4], b"RIFF");
        assert_eq!(&webp_out[8..12], b"WEBP");
        let decoded_webp = image::load_from_memory(&webp_out).expect("decode webp");
        assert_eq!((decoded_webp.width(), decoded_webp.height()), (16, 12));

        let jpg_out = ensure_exported_image_format(png_bytes, "jpg").expect("jpg");
        assert!(jpg_out.starts_with(&[0xFF, 0xD8, 0xFF]));
        let decoded_jpg = image::load_from_memory(&jpg_out).expect("decode jpg");
        assert_eq!((decoded_jpg.width(), decoded_jpg.height()), (16, 12));
    }

    #[test]
    fn expand_home_path_resolves_tilde_prefix_and_keeps_regular_paths() {
        if let Some(home) = user_home_dir() {
            assert_eq!(expand_home_path("~"), home);
            assert_eq!(
                expand_home_path("~/tote-backup.tote-backup"),
                home.join("tote-backup.tote-backup")
            );
            assert_eq!(
                expand_home_path(r"~\tote-backup.tote-backup"),
                home.join("tote-backup.tote-backup")
            );
        }
        assert_eq!(
            expand_home_path("/tmp/tote-backup.tote-backup"),
            PathBuf::from("/tmp/tote-backup.tote-backup")
        );
    }

    #[test]
    fn app_settings_db_round_trip_defaults_normalization_and_pruning() {
        let db = Db::open_in_memory().unwrap();

        // Mirrors camelCase JSON sent from frontend DEFAULT_APP_SETTINGS (omitting autostart to test default true).
        let incoming: AppSettings = serde_json::from_str(
            r#"{
                "aiProvider": "OpenAI",
                "aiApiKey": "  sk-roundtrip-key  ",
                "aiBaseUrl": "",
                "aiModel": "gpt-5-mini",
                "aiModelQuick": "",
                "aiModelComplex": "",
                "aiEffortQuick": "low",
                "aiEffortComplex": "high",
                "aiTranslateTarget": "Spanish",
                "aiVisionEnabled": false,
                "aiCustomActions": [],
                "ignoredApps": "keepassxc",
                "mcpAllowReadLatest": true,
                "globalShortcut": "CmdOrCtrl+Shift+V",
                "historyLimit": 2,
                "clickToCopy": true,
                "clipSortOrder": "recent",
                "showShortcutBar": true,
                "openAtCursor": false
            }"#,
        )
        .unwrap();
        assert!(incoming.autostart);

        // Seed 3 unpinned clips so lowering historyLimit to 2 prunes the oldest.
        for i in 0..3 {
            db.upsert_clip_at(
                crate::db::NewClip::from_text(format!("clip-{i}"), None, 1000 + i),
                1000 + i,
            )
            .unwrap();
        }

        let (saved, _orphaned) = save_app_settings_to_db(&db, incoming).unwrap();
        assert_eq!(saved.ai_provider, "openai");
        assert_eq!(saved.ai_api_key, "sk-roundtrip-key");
        assert_eq!(saved.history_limit, 2);
        assert!(saved.mcp_allow_read_latest);

        let reloaded = load_app_settings_from_db(&db, None).unwrap();
        assert_eq!(reloaded.ai_provider, "openai");
        assert_eq!(reloaded.ai_api_key, "sk-roundtrip-key");
        assert_eq!(reloaded.clip_sort_order, "recent");
        assert!(!reloaded.open_at_cursor);
        assert!(reloaded.autostart);
        assert_eq!(db.list_all_clips_for_backup().unwrap().len(), 2);

        // Unknown provider normalizes to "disabled".
        let mut bad_provider = reloaded;
        bad_provider.ai_provider = "invalid-provider".into();
        let (normalized, _) = save_app_settings_to_db(&db, bad_provider).unwrap();
        assert_eq!(normalized.ai_provider, "disabled");
    }

    #[test]
    fn insert_markdown_clip_keeps_context_bundles_unshared_and_preserves_source_app_on_recopy() {
        let db = Db::open_in_memory().unwrap();
        let md = "First note\n\nSecond note\n".to_string();
        let bundle =
            insert_markdown_clip(&db, md.clone(), crate::config::CONTEXT_BUNDLE_SOURCE_APP)
                .unwrap();
        assert!(!bundle.mcp_shared);
        assert_eq!(db.get_shared_bundle().unwrap(), None);

        // Re-copying the exact bundle text from another app must keep source_app = "Context Bundle".
        let recopied = db
            .upsert_clip_at(
                crate::db::NewClip::from_text(md, Some("Vivaldi".into()), bundle.updated_at + 5),
                bundle.updated_at + 5,
            )
            .unwrap();
        assert_eq!(recopied.id, bundle.id);
        assert_eq!(
            recopied.source_app.as_deref(),
            Some(crate::config::CONTEXT_BUNDLE_SOURCE_APP)
        );

        db.toggle_mcp_shared(&bundle.id).unwrap();
        assert!(db.get_shared_bundle().unwrap().is_some());
    }

    #[test]
    fn validate_external_url_and_strip_windows_verbatim_prefix() {
        assert_eq!(
            validate_external_url(" https://youtube.com/watch?v=abc&t=30s ").unwrap(),
            "https://youtube.com/watch?v=abc&t=30s"
        );
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://example.com/\ncalc").is_err());

        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\alice\shot.png")),
            r"C:\Users\alice\shot.png"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\shot.png")),
            r"\\server\share\shot.png"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new("/home/alice/shot.png")),
            "/home/alice/shot.png"
        );
    }
}

#[tauri::command]
pub fn detect_language(content: String) -> Option<String> {
    crate::classifier::detect_code_language(&content).map(str::to_string)
}

#[tauri::command]
pub fn log_client_event(level: String, operation: String, fields: Option<serde_json::Value>) {
    let encoded = fields
        .filter(|v| v.is_object())
        .and_then(|v| serde_json::to_string(&v).ok())
        .unwrap_or_default();
    match level.trim().to_ascii_lowercase().as_str() {
        "error" => {
            if encoded.is_empty() {
                tracing::error!(target: "tote::ui", "{operation}");
            } else {
                tracing::error!(target: "tote::ui", evlog_fields = %encoded, "{operation}");
            }
        }
        "warn" => {
            if encoded.is_empty() {
                tracing::warn!(target: "tote::ui", "{operation}");
            } else {
                tracing::warn!(target: "tote::ui", evlog_fields = %encoded, "{operation}");
            }
        }
        "debug" => {
            if encoded.is_empty() {
                tracing::debug!(target: "tote::ui", "{operation}");
            } else {
                tracing::debug!(target: "tote::ui", evlog_fields = %encoded, "{operation}");
            }
        }
        _ => {
            if encoded.is_empty() {
                tracing::info!(target: "tote::ui", "{operation}");
            } else {
                tracing::info!(target: "tote::ui", evlog_fields = %encoded, "{operation}");
            }
        }
    }
}

fn read_os_label() -> String {
    #[cfg(target_os = "linux")]
    {
        if let Ok(content) = std::fs::read_to_string("/etc/os-release") {
            for line in content.lines() {
                if let Some(val) = line.strip_prefix("PRETTY_NAME=") {
                    let clean = val.trim().trim_matches('"');
                    if !clean.is_empty() {
                        return format!("{clean} ({})", std::env::consts::ARCH);
                    }
                }
            }
        }
    }
    format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH)
}

#[tauri::command]
pub fn get_diagnostic_log(
    state: State<'_, AppState>,
    max_lines: Option<usize>,
) -> ToteResult<String> {
    let limit = max_lines.unwrap_or(200).clamp(1, 1000);
    let logs_dir = crate::log_fmt::active_logs_dir()
        .ok_or_else(|| ToteError::InvalidInput("Could not resolve logs directory".to_string()))?;
    let recent = crate::log_fmt::read_recent_logs(&logs_dir, limit);

    let mut report = String::new();
    report.push_str(&format!(
        "Tote Diagnostics\nVersion: {}\nOS: {}\nDisplay server: {}\nWatcher active: {}\nShortcut: {} (registered: {})\nLogs folder: {}\n",
        env!("CARGO_PKG_VERSION"),
        read_os_label(),
        current_session_type(),
        state.watcher_active,
        state.window_state.active_shortcut(),
        state.window_state.is_shortcut_registered(),
        crate::log_fmt::display_sanitized_path(&logs_dir),
    ));
    if let Some(err) = state.window_state.shortcut_error() {
        report.push_str(&format!("Shortcut error: {err}\n"));
    }
    report.push_str(&format!("\n--- Recent logs (last {limit} lines) ---\n"));
    if recent.is_empty() {
        report.push_str("(no log entries yet)\n");
    } else {
        report.push_str(&recent);
        report.push('\n');
    }
    Ok(report)
}

#[tauri::command]
pub async fn open_logs_folder() -> ToteResult<String> {
    let logs_dir = crate::log_fmt::active_logs_dir()
        .ok_or_else(|| ToteError::InvalidInput("Could not resolve logs directory".to_string()))?;
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&logs_dir)?;
        open_folder_in_file_manager(&logs_dir)
    })
    .await
    .map_err(|err| ToteError::InvalidInput(format!("Could not open logs folder: {err}")))?
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle) -> ToteResult<InstallUpdateResult> {
    crate::updater::install_app_update(app).await
}

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use clipboard_rs::WatcherShutdown;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::classifier::ClipKind;
use crate::clipboard::{ClipboardSuppressor, remove_orphaned_images};
use crate::config::{
    DEFAULT_AI_EFFORT_COMPLEX, DEFAULT_AI_EFFORT_QUICK, DEFAULT_HISTORY_LIMIT, DEFAULT_SHORTCUT,
    setting_keys,
};
use crate::db::{Clip, ClipFilter, Db, McpAuditEntry, McpClient, Scratchpad, now_ms};
use crate::error::{ToteError, ToteResult};
use crate::mcp::default_db_path;
use crate::ocr::{OcrStatus, get_ocr_status as probe_ocr_status, run_ocr};
use crate::paste::{PasteBackend, PasteOptions, PasteResult, current_session_type};
use crate::window::{
    WindowState, hide_main_window, rebind_global_shortcut, set_docked, shortcut_from_env,
};

pub struct AppState {
    pub db: Arc<Mutex<Db>>,
    pub suppressor: Arc<ClipboardSuppressor>,
    pub window_state: Arc<WindowState>,
    pub paste_backend: Arc<dyn PasteBackend>,
    pub images_dir: PathBuf,
    pub watcher_active: bool,
    pub _watcher_shutdown: Mutex<Option<WatcherShutdown>>,
}

impl AppState {
    fn lock_db(&self) -> ToteResult<std::sync::MutexGuard<'_, Db>> {
        self.db.lock().map_err(|_| ToteError::LockPoisoned)
    }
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
}

#[tauri::command]
pub fn get_health(state: State<'_, AppState>) -> ToteResult<HealthStatus> {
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
    })
}

#[tauri::command]
pub fn list_clips(
    state: State<'_, AppState>,
    filter: Option<ClipFilter>,
) -> ToteResult<Vec<Clip>> {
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
pub fn get_clip(state: State<'_, AppState>, id: String) -> ToteResult<Option<Clip>> {
    state.lock_db()?.get_clip(&id)
}

#[tauri::command]
pub fn paste_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    options: Option<PasteOptions>,
) -> ToteResult<PasteResult> {
    let opts = options.unwrap_or_default();
    let clip = state
        .lock_db()?
        .get_clip(&id)?
        .ok_or_else(|| ToteError::NotFound(format!("clip {id}")))?;

    if clip.kind == ClipKind::Image && !opts.plain_text {
        let Some(ref img_path) = clip.image_path else {
            return Err(ToteError::NotFound(format!("image path for clip {id}")));
        };
        state.paste_backend.copy_image(std::path::Path::new(img_path))?;
    } else {
        state.paste_backend.copy_text(&clip.content)?;
    }

    if !opts.copy_only && !state.window_state.is_docked() {
        let _ = hide_main_window(&app);
    }

    Ok(state.paste_backend.trigger_paste(&opts))
}

#[tauri::command]
pub fn delete_clip(state: State<'_, AppState>, id: String) -> ToteResult<bool> {
    // Keep image files on disk so Undo can restore image clips cleanly.
    state.lock_db()?.delete_clip(&id)
}

#[tauri::command]
pub fn restore_clip(state: State<'_, AppState>, clip: Clip) -> ToteResult<Clip> {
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub ai_provider: String,
    pub ai_api_key: String,
    pub ai_base_url: String,
    pub ai_model: String,
    #[serde(default = "default_ai_effort_quick")]
    pub ai_effort_quick: String,
    #[serde(default = "default_ai_effort_complex")]
    pub ai_effort_complex: String,
    pub ignored_apps: String,
    pub mcp_allow_read_latest: bool,
    #[serde(default = "default_global_shortcut")]
    pub global_shortcut: String,
    #[serde(default = "default_history_limit")]
    pub history_limit: usize,
    #[serde(default)]
    pub click_to_copy: bool,
}

fn resolve_mcp_binary_path() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("tote-mcp");
            if candidate.exists() {
                return candidate.display().to_string();
            }
        }
    }
    "tote-mcp".to_string()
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
        if approved { "mcp.client.consent" } else { "mcp.client.revoke" },
        "success",
        0,
        None,
    );
    Ok(client)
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

#[tauri::command]
pub fn get_app_settings(state: State<'_, AppState>) -> ToteResult<AppSettings> {
    let db = state.lock_db()?;
    Ok(AppSettings {
        ai_provider: db
            .get_setting(setting_keys::AI_PROVIDER)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "disabled".to_string()),
        ai_api_key: db.get_setting(setting_keys::AI_API_KEY)?.unwrap_or_default(),
        ai_base_url: db.get_setting(setting_keys::AI_BASE_URL)?.unwrap_or_default(),
        ai_model: db.get_setting(setting_keys::AI_MODEL)?.unwrap_or_default(),
        ai_effort_quick: db
            .get_setting(setting_keys::AI_EFFORT_QUICK)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_ai_effort_quick),
        ai_effort_complex: db
            .get_setting(setting_keys::AI_EFFORT_COMPLEX)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_ai_effort_complex),
        ignored_apps: db.get_setting(setting_keys::IGNORED_APPS)?.unwrap_or_default(),
        mcp_allow_read_latest: read_allow_read_latest(&db),
        global_shortcut: db
            .get_setting(setting_keys::GLOBAL_SHORTCUT)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_global_shortcut),
        history_limit: db.get_history_limit(),
        click_to_copy: db.get_bool_setting(setting_keys::CLICK_TO_COPY),
    })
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

    let prev_saved_shortcut = {
        let db = state.lock_db()?;
        db.get_setting(setting_keys::GLOBAL_SHORTCUT)?
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(default_global_shortcut)
    };

    let should_rebind = normalized_shortcut != prev_saved_shortcut
        || (!state.window_state.is_shortcut_registered() && shortcut_from_env().is_none());
    if should_rebind {
        rebind_global_shortcut(&app, &state.window_state, &normalized_shortcut)?;
    }

    let normalized_effort_quick =
        normalize_effort(&settings.ai_effort_quick, DEFAULT_AI_EFFORT_QUICK);
    let normalized_effort_complex =
        normalize_effort(&settings.ai_effort_complex, DEFAULT_AI_EFFORT_COMPLEX);

    let (normalized_provider, orphaned_images) = {
        let db = state.lock_db()?;
        let prev_history_limit = db.get_history_limit();
        let provider = settings.ai_provider.trim().to_ascii_lowercase();
        let normalized_provider = match provider.as_str() {
            "openai" | "anthropic" | "google" | "openrouter" | "ollama" | "disabled" => provider,
            _ => "disabled".to_string(),
        };
        db.set_setting(setting_keys::AI_PROVIDER, &normalized_provider)?;
        db.set_setting(setting_keys::AI_API_KEY, settings.ai_api_key.trim())?;
        db.set_setting(setting_keys::AI_BASE_URL, settings.ai_base_url.trim())?;
        db.set_setting(setting_keys::AI_MODEL, settings.ai_model.trim())?;
        db.set_setting(setting_keys::AI_EFFORT_QUICK, &normalized_effort_quick)?;
        db.set_setting(setting_keys::AI_EFFORT_COMPLEX, &normalized_effort_complex)?;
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
        (normalized_provider, orphaned)
    };

    if !orphaned_images.is_empty() {
        remove_orphaned_images(&orphaned_images);
    }

    Ok(AppSettings {
        ai_provider: normalized_provider,
        ai_api_key: settings.ai_api_key.trim().to_string(),
        ai_base_url: settings.ai_base_url.trim().to_string(),
        ai_model: settings.ai_model.trim().to_string(),
        ai_effort_quick: normalized_effort_quick,
        ai_effort_complex: normalized_effort_complex,
        ignored_apps: settings.ignored_apps.trim().to_string(),
        mcp_allow_read_latest: settings.mcp_allow_read_latest,
        global_shortcut: normalized_shortcut,
        history_limit: settings.history_limit,
        click_to_copy: settings.click_to_copy,
    })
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
pub fn get_active_bundle(state: State<'_, AppState>) -> ToteResult<Option<String>> {
    let db = state.lock_db()?;
    Ok(db
        .get_setting(setting_keys::ACTIVE_BUNDLE)?
        .filter(|v| !v.trim().is_empty()))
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
        clip.image_path
            .ok_or_else(|| ToteError::NotFound(format!("image path for clip {clip_id}")))?
    };

    let result = tokio::task::spawn_blocking(move || run_ocr(std::path::Path::new(&image_path)))
        .await
        .map_err(|err| ToteError::InvalidInput(format!("OCR task failed: {err}")))??;
    state.lock_db()?.update_clip_ocr(&clip_id, &result.text)
}

#[tauri::command]
pub fn get_ocr_status() -> ToteResult<OcrStatus> {
    Ok(probe_ocr_status())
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

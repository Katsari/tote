pub use tote_core::{backup, classifier, config, db, error, mcp, redact};

pub mod clipboard;
pub mod commands;
pub mod ipc;
pub mod log_fmt;
pub mod ocr;
pub mod paste;
#[cfg(target_os = "linux")]
pub mod tray_linux;
pub mod updater;
pub mod url_preview;
pub mod window;

use std::sync::{Arc, Mutex};

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;
#[cfg(not(debug_assertions))]
use tauri_plugin_autostart::ManagerExt;

use crate::clipboard::{ClipboardSuppressor, spawn_watcher, sweep_orphaned_images};
use crate::commands::AppState;
use crate::config::{DB_FILENAME, IMAGES_DIRNAME, setting_keys};
use crate::db::Db;
use crate::paste::SystemPasteBackend;
use crate::window::{
    WindowState, register_global_shortcut, resolve_initial_shortcut, setup_tray,
    setup_window_events, show_main_window,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    log_fmt::init_logging();

    let builder = tauri::Builder::default();

    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        if let Some(state) = app.try_state::<AppState>() {
            let args: Vec<&str> = argv.iter().skip(1).map(String::as_str).collect();
            match ipc::IpcCommand::from_cli_args(args.iter().copied()) {
                Some(ipc::IpcCommand::Toggle) => {
                    let _ = crate::window::toggle_main_window(app, &state.window_state);
                }
                Some(ipc::IpcCommand::Hide) => {
                    let _ = crate::window::hide_main_window(app);
                }
                Some(ipc::IpcCommand::Show) => {
                    let _ = show_main_window(app, &state.window_state);
                }
                Some(ipc::IpcCommand::CopyClip(_) | ipc::IpcCommand::NotifyMcp) => {}
                None if ipc::is_hidden_launch_from_args(args.iter().copied()) => {}
                None => {
                    let _ = show_main_window(app, &state.window_state);
                }
            }
        }
    }));

    builder
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![ipc::HIDDEN_LAUNCH_FLAG]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if updater::is_updater_configured(app.config()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }

            let data_dir = app.path().app_data_dir()?;
            let db_path = data_dir.join(DB_FILENAME);
            let images_dir = data_dir.join(IMAGES_DIRNAME);

            let db_inner = Db::open(&db_path)?;
            let saved_shortcut = db_inner
                .get_setting(setting_keys::GLOBAL_SHORTCUT)
                .ok()
                .flatten();
            let initial_shortcut = resolve_initial_shortcut(saved_shortcut.as_deref());

            // Enable autostart by default on first run of a release install.
            // Skip debug builds so `tauri dev` / `cargo run` never overwrite an
            // installed autostart entry with a debug binary path.
            #[cfg(not(debug_assertions))]
            if db_inner
                .get_setting(setting_keys::AUTOSTART)
                .ok()
                .flatten()
                .is_none()
            {
                match app.autolaunch().enable() {
                    Ok(()) => {
                        let _ = db_inner.set_setting(setting_keys::AUTOSTART, "true");
                        tracing::info!("Enabled launch on login by default");
                    }
                    Err(err) => {
                        tracing::warn!(%err, "Could not enable launch on login by default");
                    }
                }
            }

            let open_at_cursor = db_inner
                .get_setting(setting_keys::OPEN_AT_CURSOR)
                .ok()
                .flatten()
                .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
                .unwrap_or(true);
            let pinned_first = db_inner
                .get_setting(setting_keys::CLIP_SORT_ORDER)
                .ok()
                .flatten()
                .map(|v| !v.trim().eq_ignore_ascii_case("recent"))
                .unwrap_or(true);
            let saved_window_mode = db_inner
                .get_setting(setting_keys::WINDOW_MODE)
                .ok()
                .flatten();
            let initial_docked = window::parse_window_mode_docked(saved_window_mode.as_deref());
            let saved_window_size = window::parse_window_size(
                db_inner
                    .get_setting(setting_keys::WINDOW_SIZE)
                    .ok()
                    .flatten()
                    .as_deref(),
            );

            let db = Arc::new(Mutex::new(db_inner));
            let suppressor = Arc::new(ClipboardSuppressor::default());
            let window_state = Arc::new(WindowState::default());
            window_state.set_docked(initial_docked);
            window_state.set_saved_window_size(saved_window_size);
            window_state.set_open_at_cursor(open_at_cursor);
            window_state.set_pinned_first(pinned_first);
            if window_state.refresh_hover_focus_sync() {
                tracing::info!(
                    "Hyprland input:follow_mouse = 1 detected; skipping auto-hide on focus loss"
                );
            }
            if let Some(main_window) = app.get_webview_window(window::MAIN_WINDOW_LABEL) {
                if initial_docked {
                    let _ = main_window.set_always_on_top(false);
                }
                if let Some((w, h)) = saved_window_size {
                    let _ = main_window.set_size(tauri::LogicalSize::new(w as f64, h as f64));
                }
            }
            let paste_backend = Arc::new(SystemPasteBackend::new(suppressor.clone()));

            setup_window_events(app.handle(), window_state.clone());
            setup_tray(app.handle(), window_state.clone());
            ipc::spawn_ipc_listener(app.handle().clone(), window_state.clone());
            let shortcut_ok =
                register_global_shortcut(app.handle(), &window_state, &initial_shortcut);
            let watcher_shutdown = spawn_watcher(
                app.handle().clone(),
                db.clone(),
                suppressor.clone(),
                images_dir.clone(),
            );
            let watcher_active = watcher_shutdown.is_some();

            let maintenance_db = Arc::clone(&db);
            let maintenance_images_dir = images_dir.clone();
            let show_window_state = Arc::clone(&window_state);

            app.manage(AppState {
                db,
                suppressor,
                window_state,
                paste_backend,
                images_dir,
                watcher_active,
                _watcher_shutdown: Mutex::new(watcher_shutdown),
            });

            let hidden_launch = ipc::is_hidden_launch();
            if !hidden_launch {
                let _ = show_main_window(app.handle(), &show_window_state);
            }

            // Defer filesystem scans and expiration sweeps off the main thread so the
            // first paint is never delayed by large image folders.
            let _ = std::thread::Builder::new()
                .name("tote-startup-maintenance".to_string())
                .spawn(move || {
                    if let Ok(guard) = maintenance_db.lock() {
                        if let Ok(repaired) = guard.repair_image_paths(&maintenance_images_dir)
                            && repaired > 0
                        {
                            tracing::info!(
                                repaired,
                                "Re-rooted legacy image paths to current images dir"
                            );
                        }
                        let _ = guard.prune_expired(crate::db::now_ms());
                        let _ = guard.optimize();
                        if let Ok(referenced) = guard.list_referenced_image_paths() {
                            drop(guard);
                            let removed =
                                sweep_orphaned_images(&maintenance_images_dir, &referenced);
                            if removed > 0 {
                                tracing::info!(removed, "Cleaned up orphaned clipboard images");
                            }
                        }
                    }
                });

            tracing::info!(
                version = env!("CARGO_PKG_VERSION"),
                shortcut = %initial_shortcut,
                shortcut_registered = shortcut_ok,
                watcher_active,
                hidden_launch,
                "Tote ready"
            );

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_health,
            commands::list_clips,
            commands::search_clips,
            commands::list_clip_summaries,
            commands::search_clip_summaries,
            commands::get_clip,
            commands::paste_clip,
            commands::copy_text,
            commands::delete_clip,
            commands::cleanup_orphaned_image,
            commands::restore_clip,
            commands::toggle_pin,
            commands::set_collection,
            commands::toggle_mcp_shared,
            commands::update_clip_content,
            commands::list_collections,
            commands::get_collection_order,
            commands::set_collection_order,
            commands::rename_collection,
            commands::delete_collection,
            commands::list_scratchpads,
            commands::save_scratchpad,
            commands::create_scratchpad,
            commands::delete_scratchpad,
            commands::list_mcp_clients,
            commands::set_mcp_client_approved,
            commands::set_mcp_client_permissions,
            commands::list_mcp_audit_log,
            commands::verify_mcp_audit_chain,
            commands::get_mcp_settings,
            commands::set_mcp_settings,
            commands::list_collection_rules,
            commands::upsert_collection_rule,
            commands::delete_collection_rule,
            commands::export_encrypted_backup,
            commands::import_encrypted_backup,
            commands::pick_backup_save_path,
            commands::pick_backup_open_path,
            commands::open_backup_folder,
            commands::reveal_in_file_manager,
            commands::get_app_settings,
            commands::set_app_settings,
            commands::save_active_bundle,
            commands::create_bundle_clip,
            commands::create_generated_clip,
            commands::get_active_bundle,
            commands::run_clip_ocr,
            commands::read_clip_image_bytes,
            commands::save_annotated_image,
            commands::revert_clip_image,
            commands::copy_image_bytes,
            commands::save_exported_image_file,
            commands::get_ocr_status,
            commands::fetch_url_preview,
            commands::open_external_url,
            commands::set_window_mode,
            commands::hide_window,
            commands::set_drag_active,
            commands::set_editor_expanded,
            commands::detect_language,
            commands::log_client_event,
            commands::get_diagnostic_log,
            commands::open_logs_folder,
            commands::install_app_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tote");
}

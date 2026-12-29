//! Windows-only in-app updater powered by `tauri-plugin-updater` v2.
//!
//! Linux builds never depend on `tauri-plugin-updater` (system package managers
//! own Linux updates). Opt-in update checks still run through `app/utils/updates.ts`;
//! this module only handles signed download-and-install when the user explicitly
//! clicks update on Windows.

use serde::Serialize;
use tauri::{AppHandle, Config};

use crate::error::ToteResult;

/// Tauri event emitted while downloading and installing a Windows update.
pub const UPDATE_PROGRESS_EVENT: &str = "tote://update-progress";

/// Minimum byte delta between progress events when `Content-Length` is absent.
const UNKNOWN_TOTAL_EMIT_STEP_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: &'static str,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallUpdateResult {
    pub status: &'static str,
    pub version: Option<String>,
}

/// Extracts the configured `plugins.updater.pubkey` value from `tauri.conf.json`.
pub fn updater_pubkey(config: &Config) -> Option<&str> {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
}

/// Extracts configured `plugins.updater.endpoints` entries from `tauri.conf.json`.
pub fn updater_endpoints(config: &Config) -> Vec<&str> {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("endpoints"))
        .and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default()
}

/// Returns true when `raw` looks like a real Tauri minisign public key
/// (either the base64 single-line form printed by `tauri signer generate`
/// or the raw two-line `.pub` format) rather than empty or placeholder text.
pub fn is_valid_pubkey(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    for placeholder in [
        "placeholder",
        "your_",
        "replace",
        "todo",
        "changeme",
        "<",
        ">",
    ] {
        if lower.contains(placeholder) {
            return false;
        }
    }

    let is_base64_key = |s: &str| {
        s.len() >= 40
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    };

    if is_base64_key(trimmed) {
        return true;
    }

    let lines: Vec<&str> = trimmed.lines().map(str::trim).collect();
    if lines.len() == 2
        && lines[0]
            .to_ascii_lowercase()
            .starts_with("untrusted comment:")
        && is_base64_key(lines[1])
    {
        return true;
    }

    false
}

/// Validates that an updater endpoint uses HTTPS with a non-empty host.
pub fn is_valid_endpoint(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("");
    !host.is_empty() && host.contains('.')
}

/// Returns true when `tauri.conf.json` has a valid updater public key and at
/// least one valid HTTPS endpoint.
pub fn is_updater_configured(config: &Config) -> bool {
    let has_pubkey = updater_pubkey(config).is_some_and(is_valid_pubkey);
    let has_endpoint = updater_endpoints(config).into_iter().any(is_valid_endpoint);
    has_pubkey && has_endpoint
}

/// Returns true when in-app updates can run on this build (Windows + configured
/// updater public key and endpoint).
pub fn is_updater_available(config: &Config) -> bool {
    cfg!(target_os = "windows") && is_updater_configured(config)
}

/// Computes a clamped `0..=100` download percentage when `total` is known and non-zero.
pub fn compute_progress_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&t| t > 0)?;
    let clamped = downloaded.min(total);
    let pct = ((u128::from(clamped) * 100) / u128::from(total)) as u8;
    Some(pct.min(100))
}

/// Decides whether a download progress event should be emitted to keep IPC traffic light.
pub fn should_emit_progress(
    downloaded: u64,
    percent: Option<u8>,
    last_emitted_percent: Option<u8>,
    last_emitted_bytes: u64,
) -> bool {
    match percent {
        Some(p) => last_emitted_percent != Some(p),
        None => {
            last_emitted_bytes == 0
                || downloaded.saturating_sub(last_emitted_bytes) >= UNKNOWN_TOTAL_EMIT_STEP_BYTES
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    use tauri::{AppHandle, Emitter};
    use tauri_plugin_updater::UpdaterExt;

    use super::{
        InstallUpdateResult, UPDATE_PROGRESS_EVENT, UpdateProgressEvent, compute_progress_percent,
        is_updater_configured, should_emit_progress,
    };
    use crate::error::{ToteError, ToteResult};

    static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

    struct UpdateInProgressGuard;

    impl UpdateInProgressGuard {
        fn acquire() -> ToteResult<Self> {
            UPDATE_IN_PROGRESS
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .map(|_| Self)
                .map_err(|_| ToteError::Updater("An update is already in progress.".to_string()))
        }
    }

    impl Drop for UpdateInProgressGuard {
        fn drop(&mut self) {
            UPDATE_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }

    pub async fn install_app_update(app: AppHandle) -> ToteResult<InstallUpdateResult> {
        if !is_updater_configured(app.config()) {
            return Err(ToteError::Unsupported(
                "In-app updates are not configured in this build.".to_string(),
            ));
        }

        let _guard = UpdateInProgressGuard::acquire()?;

        let _ = app.emit(
            UPDATE_PROGRESS_EVENT,
            UpdateProgressEvent {
                stage: "checking",
                downloaded: 0,
                total: None,
                percent: None,
                version: None,
            },
        );

        let updater = app
            .updater()
            .map_err(|err| ToteError::Updater(format!("Could not initialize updater: {err}")))?;

        let Some(update) = updater
            .check()
            .await
            .map_err(|err| ToteError::Updater(format!("Could not check for updates: {err}")))?
        else {
            let _ = app.emit(
                UPDATE_PROGRESS_EVENT,
                UpdateProgressEvent {
                    stage: "up-to-date",
                    downloaded: 0,
                    total: None,
                    percent: Some(100),
                    version: None,
                },
            );
            return Ok(InstallUpdateResult {
                status: "up-to-date",
                version: None,
            });
        };

        let target_version = update.version.clone();
        tracing::info!(version = %target_version, "Downloading Windows update");

        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let mut last_emitted_percent: Option<u8> = None;
        let mut last_emitted_bytes: u64 = 0;

        let progress_downloaded = Arc::clone(&downloaded_bytes);
        let progress_app = app.clone();
        let progress_version = target_version.clone();

        let finish_downloaded = Arc::clone(&downloaded_bytes);
        let finish_app = app.clone();
        let finish_version = target_version.clone();

        update
            .download_and_install(
                move |chunk_length, content_length| {
                    let downloaded = progress_downloaded
                        .fetch_add(chunk_length as u64, Ordering::Relaxed)
                        .saturating_add(chunk_length as u64);
                    let percent = compute_progress_percent(downloaded, content_length);
                    if should_emit_progress(
                        downloaded,
                        percent,
                        last_emitted_percent,
                        last_emitted_bytes,
                    ) {
                        last_emitted_percent = percent;
                        last_emitted_bytes = downloaded;
                        let _ = progress_app.emit(
                            UPDATE_PROGRESS_EVENT,
                            UpdateProgressEvent {
                                stage: "downloading",
                                downloaded,
                                total: content_length,
                                percent,
                                version: Some(progress_version.clone()),
                            },
                        );
                    }
                },
                move || {
                    let total = finish_downloaded.load(Ordering::Relaxed);
                    let _ = finish_app.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateProgressEvent {
                            stage: "installing",
                            downloaded: total,
                            total: (total > 0).then_some(total),
                            percent: Some(100),
                            version: Some(finish_version.clone()),
                        },
                    );
                },
            )
            .await
            .map_err(|err| ToteError::Updater(format!("Could not install update: {err}")))?;

        Ok(InstallUpdateResult {
            status: "installed",
            version: Some(target_version),
        })
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use tauri::AppHandle;

    use super::InstallUpdateResult;
    use crate::error::{ToteError, ToteResult};

    pub async fn install_app_update(_app: AppHandle) -> ToteResult<InstallUpdateResult> {
        Err(ToteError::Unsupported(
            "In-app updates are only available on Windows. Use your package manager or GitHub Releases to update."
                .to_string(),
        ))
    }
}

/// Downloads and installs the latest signed Windows update via `tauri-plugin-updater`.
pub async fn install_app_update(app: AppHandle) -> ToteResult<InstallUpdateResult> {
    platform::install_app_update(app).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde::Deserialize;
    use serde_json::json;

    use super::*;

    const SAMPLE_BASE64_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDAxMjM0NTY3ODlBQkNERUYKUldSZXhhbXBsZVB1YmxpY0tleUJ5dGVzRm9yVGVzdGluZ09ubHkxMjM0NTYK";
    const SAMPLE_RAW_MINISIGN_PUBKEY: &str = "untrusted comment: minisign public key: 0123456789ABCDEF\nRWRexamplePublicKeyBytesForTestingOnly123456";

    fn config_with_updater(updater_value: Option<serde_json::Value>) -> Config {
        let mut cfg = Config::default();
        if let Some(val) = updater_value {
            cfg.plugins.0.insert("updater".to_string(), val);
        }
        cfg
    }

    #[test]
    fn pubkey_validation_accepts_minisign_formats_and_rejects_placeholders() {
        assert!(is_valid_pubkey(SAMPLE_BASE64_PUBKEY));
        assert!(is_valid_pubkey(SAMPLE_RAW_MINISIGN_PUBKEY));

        assert!(!is_valid_pubkey(""));
        assert!(!is_valid_pubkey("   \n  "));
        assert!(!is_valid_pubkey("YOUR_PUBLIC_KEY_HERE"));
        assert!(!is_valid_pubkey("REPLACE_WITH_TAURI_SIGNING_PUBKEY"));
        assert!(!is_valid_pubkey("<paste-pubkey>"));
        assert!(!is_valid_pubkey("too-short"));
        assert!(!is_valid_pubkey(
            "invalid spaces in a long string that is over forty characters"
        ));
    }

    #[test]
    fn endpoint_validation_requires_https_host() {
        assert!(is_valid_endpoint(
            "https://github.com/Katsari/tote/releases/latest/download/latest.json"
        ));
        assert!(!is_valid_endpoint(
            "http://github.com/Katsari/tote/releases/latest/download/latest.json"
        ));
        assert!(!is_valid_endpoint(""));
        assert!(!is_valid_endpoint("https://"));
        assert!(!is_valid_endpoint("https://localhost/latest.json"));
        assert!(!is_valid_endpoint(
            "https://github.com/has space/latest.json"
        ));
    }

    #[test]
    fn updater_configuration_requires_both_valid_pubkey_and_endpoint() {
        let empty = config_with_updater(None);
        assert!(!is_updater_configured(&empty));

        let blank_pubkey = config_with_updater(Some(json!({
            "pubkey": "",
            "endpoints": ["https://github.com/Katsari/tote/releases/latest/download/latest.json"],
            "windows": { "installMode": "passive" }
        })));
        assert!(!is_updater_configured(&blank_pubkey));

        let missing_endpoint = config_with_updater(Some(json!({
            "pubkey": SAMPLE_BASE64_PUBKEY,
            "endpoints": []
        })));
        assert!(!is_updater_configured(&missing_endpoint));

        let configured = config_with_updater(Some(json!({
            "pubkey": SAMPLE_BASE64_PUBKEY,
            "endpoints": ["https://github.com/Katsari/tote/releases/latest/download/latest.json"],
            "windows": { "installMode": "passive" }
        })));
        assert!(is_updater_configured(&configured));
        assert_eq!(
            is_updater_available(&configured),
            cfg!(target_os = "windows")
        );
    }

    #[test]
    fn checked_in_tauri_conf_parses_and_has_expected_updater_endpoint() {
        let raw = include_str!("../tauri.conf.json");
        let cfg: Config = serde_json::from_str(raw).expect("tauri.conf.json must be valid Config");
        let endpoints = updater_endpoints(&cfg);
        assert_eq!(
            endpoints,
            vec!["https://github.com/Katsari/tote/releases/latest/download/latest.json"]
        );
        // Until a signing keypair is generated and added, empty pubkey stays safely disabled.
        if updater_pubkey(&cfg).unwrap_or("").is_empty() {
            assert!(!is_updater_configured(&cfg));
            assert!(!is_updater_available(&cfg));
        }
    }

    #[test]
    fn progress_percent_and_throttling_behave_safely() {
        assert_eq!(compute_progress_percent(0, None), None);
        assert_eq!(compute_progress_percent(100, Some(0)), None);
        assert_eq!(compute_progress_percent(0, Some(1000)), Some(0));
        assert_eq!(compute_progress_percent(420, Some(1000)), Some(42));
        assert_eq!(compute_progress_percent(1500, Some(1000)), Some(100));

        assert!(should_emit_progress(10, Some(1), None, 0));
        assert!(!should_emit_progress(12, Some(1), Some(1), 10));
        assert!(should_emit_progress(20, Some(2), Some(1), 10));

        assert!(should_emit_progress(1024, None, None, 0));
        assert!(!should_emit_progress(2048, None, None, 1024));
        assert!(should_emit_progress(
            1024 + UNKNOWN_TOTAL_EMIT_STEP_BYTES,
            None,
            None,
            1024
        ));
    }

    #[derive(Debug, Deserialize)]
    struct StaticUpdateManifest {
        version: String,
        notes: String,
        pub_date: String,
        platforms: HashMap<String, StaticUpdatePlatform>,
    }

    #[derive(Debug, Deserialize)]
    struct StaticUpdatePlatform {
        signature: String,
        url: String,
    }

    #[test]
    fn static_latest_json_schema_matches_tauri_v2_windows_msi_contract() {
        let sample = json!({
            "version": "0.2.0",
            "notes": "See https://github.com/Katsari/tote/releases/tag/v0.2.0",
            "pub_date": "2026-12-29T16:33:57Z",
            "platforms": {
                "windows-x86_64": {
                    "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXk=",
                    "url": "https://github.com/Katsari/tote/releases/download/v0.2.0/Tote_0.2.0_x64.msi"
                }
            }
        });
        let manifest: StaticUpdateManifest =
            serde_json::from_value(sample).expect("manifest must deserialize");
        assert_eq!(manifest.version, "0.2.0");
        assert!(manifest.notes.contains("v0.2.0"));
        assert!(manifest.pub_date.ends_with('Z'));

        let win = manifest
            .platforms
            .get("windows-x86_64")
            .expect("windows-x86_64 platform required");
        assert!(!win.signature.is_empty());
        assert!(is_valid_endpoint(&win.url));
        assert!(win.url.ends_with("/Tote_0.2.0_x64.msi"));
    }
}

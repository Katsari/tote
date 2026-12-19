use std::path::{Path, PathBuf};

use crate::config::{BUNDLE_ID, DB_FILENAME};

fn resolve_db_in_base(base: &Path) -> PathBuf {
    base.join(BUNDLE_ID).join(DB_FILENAME)
}

/// Resolves Tauri v2's default `app_data_dir` path for `dev.tote.desktop/tote.db`.
pub fn default_db_path() -> PathBuf {
    if let Ok(explicit) = std::env::var("TOTE_DB_PATH") {
        if !explicit.trim().is_empty() {
            return PathBuf::from(explicit);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let base = PathBuf::from(home).join("Library").join("Application Support");
            return resolve_db_in_base(&base);
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return resolve_db_in_base(&PathBuf::from(appdata));
            }
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return resolve_db_in_base(&PathBuf::from(xdg));
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                let base = PathBuf::from(home).join(".local").join("share");
                return resolve_db_in_base(&base);
            }
        }
    }

    PathBuf::from(DB_FILENAME)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_db_returns_desktop_bundle_path() {
        let base = PathBuf::from("/tmp/tote-mcp-path-test");
        let expected = base.join(BUNDLE_ID).join(DB_FILENAME);
        assert_eq!(resolve_db_in_base(&base), expected);
    }
}

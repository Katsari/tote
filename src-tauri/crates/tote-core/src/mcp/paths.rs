use std::path::{Path, PathBuf};

#[cfg(not(unix))]
use crate::config::setting_keys;
use crate::config::{BUNDLE_ID, DB_FILENAME};
use crate::db::Db;

fn resolve_db_in_base(base: &Path) -> PathBuf {
    base.join(BUNDLE_ID).join(DB_FILENAME)
}

/// Resolves Tauri v2's default `app_data_dir` path for `dev.tote.desktop/tote.db`.
pub fn default_db_path() -> PathBuf {
    if let Ok(explicit) = std::env::var("TOTE_DB_PATH")
        && !explicit.trim().is_empty()
    {
        return PathBuf::from(explicit);
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let base = PathBuf::from(home)
                .join("Library")
                .join("Application Support");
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
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
            && !xdg.trim().is_empty()
        {
            return resolve_db_in_base(&PathBuf::from(xdg));
        }
        if let Ok(home) = std::env::var("HOME")
            && !home.trim().is_empty()
        {
            let base = PathBuf::from(home).join(".local").join("share");
            return resolve_db_in_base(&base);
        }
    }

    PathBuf::from(DB_FILENAME)
}

#[cfg(unix)]
fn current_uid() -> u32 {
    use std::os::unix::fs::MetadataExt;
    if let Ok(meta) = std::fs::metadata("/proc/self") {
        return meta.uid();
    }
    if let Ok(output) = std::process::Command::new("id").arg("-u").output()
        && output.status.success()
        && let Ok(uid) = String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse::<u32>()
    {
        return uid;
    }
    0
}

#[cfg(unix)]
pub fn ipc_socket_path() -> PathBuf {
    if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR")
        && !runtime_dir.is_empty()
    {
        return PathBuf::from(runtime_dir).join("tote.sock");
    }
    PathBuf::from(format!("/tmp/tote-{}.sock", current_uid()))
}

#[cfg(unix)]
fn send_ipc_line(line: &str) -> bool {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    let timeout = Duration::from_millis(250);
    let Ok(mut stream) = UnixStream::connect(ipc_socket_path()) else {
        return false;
    };
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_read_timeout(Some(timeout));
    if stream.write_all(format!("{line}\n").as_bytes()).is_err() || stream.flush().is_err() {
        return false;
    }
    let mut reader = BufReader::new(stream);
    let mut reply = String::new();
    reader.read_line(&mut reply).is_ok() && reply.trim() == "ok"
}

/// Asks the running Tote desktop instance to copy `clip_id` to the OS clipboard
/// (with watcher suppression) and refresh the UI. Returns `true` if handed off.
pub(super) fn notify_desktop_copy_clip(db: &Db, clip_id: &str) -> bool {
    #[cfg(unix)]
    {
        let _ = db;
        send_ipc_line(&format!("copy-clip {clip_id}"))
    }
    #[cfg(not(unix))]
    {
        let now_ms = crate::db::now_ms();
        let payload = format!("{clip_id}|{now_ms}");
        let ok = db
            .set_setting(setting_keys::MCP_PENDING_COPY, &payload)
            .is_ok();
        let _ = db.set_setting(setting_keys::MCP_LAST_UPDATED_MS, &now_ms.to_string());
        ok
    }
}

/// Best-effort signal to refresh a running Tote desktop instance after MCP activity.
pub(super) fn notify_desktop_mcp_updated(db: &Db) {
    #[cfg(unix)]
    {
        let _ = db;
        let _ = send_ipc_line("notify-mcp");
    }
    #[cfg(not(unix))]
    {
        let _ = db.set_setting(
            setting_keys::MCP_LAST_UPDATED_MS,
            &crate::db::now_ms().to_string(),
        );
    }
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

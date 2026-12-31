#[cfg(unix)]
use crate::window::{WindowState, hide_main_window, show_main_window, toggle_main_window};
use tauri::{AppHandle, Manager};

pub const HIDDEN_LAUNCH_FLAG: &str = "--hidden";
pub const MCP_UPDATED_EVENT: &str = "tote://mcp-updated";

pub fn is_hidden_launch_from_args<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| arg.as_ref() == HIDDEN_LAUNCH_FLAG)
}

pub fn is_hidden_launch() -> bool {
    is_hidden_launch_from_args(std::env::args().skip(1))
}

pub fn reveal_path_from_cli_args<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let candidate = match arg.as_ref() {
            "--reveal" => iter.next().map(|next| next.as_ref().to_string()),
            other => other.strip_prefix("--reveal=").map(str::to_string),
        };
        if let Some(trimmed) = candidate
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(trimmed.to_string());
        }
    }
    None
}

pub fn handle_cli_ipc() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(path) = reveal_path_from_cli_args(&args) {
        if let Err(err) = crate::commands::reveal_path_blocking(&path) {
            eprintln!("tote --reveal failed: {err}");
            std::process::exit(1);
        }
        return true;
    }

    #[cfg(unix)]
    {
        unix::handle_unix_cli_ipc(&args)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IpcCommand {
    Toggle,
    Show,
    Hide,
    CopyClip(String),
    NotifyMcp,
}

impl IpcCommand {
    pub fn wire_line(&self) -> String {
        match self {
            Self::Toggle => "toggle".to_string(),
            Self::Show => "show".to_string(),
            Self::Hide => "hide".to_string(),
            Self::CopyClip(id) => format!("copy-clip {id}"),
            Self::NotifyMcp => "notify-mcp".to_string(),
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if let Some(id) = trimmed.strip_prefix("copy-clip ") {
            let clean = id.trim();
            return (!clean.is_empty()).then(|| Self::CopyClip(clean.to_string()));
        }
        match trimmed {
            "toggle" => Some(Self::Toggle),
            "show" => Some(Self::Show),
            "hide" => Some(Self::Hide),
            "notify-mcp" => Some(Self::NotifyMcp),
            _ => None,
        }
    }

    pub fn from_cli_args<I, S>(args: I) -> Option<Self>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        for arg in args {
            match arg.as_ref() {
                "--toggle" => return Some(Self::Toggle),
                "--show" => return Some(Self::Show),
                "--hide" => return Some(Self::Hide),
                _ => {}
            }
        }
        None
    }
}

#[cfg(unix)]
mod unix {
    use std::io::{self, BufRead, BufReader, ErrorKind, Write};
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::Arc;
    use std::time::Duration;

    use tauri::{AppHandle, Emitter};
    use tracing::{info, warn};

    use super::{IpcCommand, dispatch_window_command};
    use crate::window::WindowState;

    const IO_TIMEOUT: Duration = Duration::from_secs(1);

    fn current_uid() -> u32 {
        if let Ok(meta) = std::fs::metadata("/proc/self") {
            return meta.uid();
        }
        if let Ok(output) = Command::new("id").arg("-u").output()
            && output.status.success()
            && let Ok(uid) = String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse::<u32>()
        {
            return uid;
        }
        0
    }

    pub fn socket_path() -> PathBuf {
        if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR")
            && !runtime_dir.is_empty()
        {
            return PathBuf::from(runtime_dir).join("tote.sock");
        }
        PathBuf::from(format!("/tmp/tote-{}.sock", current_uid()))
    }

    pub fn send_command_to(path: &Path, cmd: &IpcCommand) -> io::Result<()> {
        let mut stream = UnixStream::connect(path)?;
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));

        stream.write_all(format!("{}\n", cmd.wire_line()).as_bytes())?;
        stream.flush()?;

        let mut reader = BufReader::new(stream);
        let mut response = String::new();
        reader.read_line(&mut response)?;
        if response.trim() == "ok" {
            Ok(())
        } else {
            Err(io::Error::new(
                ErrorKind::InvalidData,
                format!("unexpected IPC reply: {}", response.trim()),
            ))
        }
    }

    pub fn send_command(cmd: &IpcCommand) -> io::Result<()> {
        send_command_to(&socket_path(), cmd)
    }

    /// Handles `--toggle`, `--show`, `--hide`, `--hidden`, and plain single-instance launch.
    /// Returns `true` when the command was handled and the caller should exit `0`.
    pub(super) fn handle_unix_cli_ipc(args: &[String]) -> bool {
        let explicit = IpcCommand::from_cli_args(args);
        match explicit {
            Some(cmd) => {
                if send_command(&cmd).is_ok() {
                    return true;
                }
                // Nothing is running to hide, so exit cleanly instead of launching.
                cmd == IpcCommand::Hide
            }
            None if super::is_hidden_launch_from_args(args) => {
                // Already running: stay quiet in the tray instead of popping open.
                UnixStream::connect(socket_path()).is_ok()
            }
            None => send_command(&IpcCommand::Show).is_ok(),
        }
    }

    pub fn start_listener_at<F>(path: &Path, handler: F) -> io::Result<()>
    where
        F: Fn(IpcCommand) -> bool + Send + Sync + 'static,
    {
        if std::fs::symlink_metadata(path).is_ok() {
            match UnixStream::connect(path) {
                Ok(_) => {
                    return Err(io::Error::new(
                        ErrorKind::AddrInUse,
                        "another Tote instance is already listening",
                    ));
                }
                Err(err)
                    if matches!(
                        err.kind(),
                        ErrorKind::ConnectionRefused | ErrorKind::NotFound
                    ) =>
                {
                    let _ = std::fs::remove_file(path);
                }
                Err(err) => return Err(err),
            }
        }

        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let listener = UnixListener::bind(path)?;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        let handler = Arc::new(handler);

        std::thread::Builder::new()
            .name("tote-ipc-listener".to_string())
            .spawn(move || {
                for incoming in listener.incoming() {
                    let Ok(stream) = incoming else {
                        continue;
                    };
                    handle_client(stream, &*handler);
                }
            })?;

        Ok(())
    }

    fn handle_client<F>(stream: UnixStream, handler: &F)
    where
        F: Fn(IpcCommand) -> bool,
    {
        use std::io::Read;

        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        let Ok(bytes) = reader.by_ref().take(1024).read_line(&mut line) else {
            return;
        };
        // Ignore empty liveness probes sent before rebinding a stale socket.
        if bytes == 0 {
            return;
        }

        let mut stream = reader.into_inner();
        match IpcCommand::parse(&line) {
            Some(cmd) => {
                let ok = handler(cmd);
                let _ = stream.write_all(if ok { b"ok\n" } else { b"err\n" });
                let _ = stream.flush();
            }
            None => {
                let _ = stream.write_all(b"err\n");
                let _ = stream.flush();
            }
        }
    }

    pub fn spawn_ipc_listener(app: AppHandle, window_state: Arc<WindowState>) {
        let path = socket_path();
        let result = start_listener_at(&path, move |cmd| match cmd {
            IpcCommand::CopyClip(clip_id) => {
                let copied = super::copy_clip_to_clipboard(&app, &clip_id);
                let _ = app.emit(super::MCP_UPDATED_EVENT, ());
                copied
            }
            IpcCommand::NotifyMcp => {
                let _ = app.emit(super::MCP_UPDATED_EVENT, ());
                true
            }
            window_cmd => {
                let app_handle = app.clone();
                let state = Arc::clone(&window_state);
                let _ = app.run_on_main_thread(move || {
                    dispatch_window_command(&app_handle, &state, window_cmd);
                });
                true
            }
        });

        match result {
            Ok(()) => info!(socket = %path.display(), "IPC socket ready"),
            Err(err) => warn!(socket = %path.display(), %err, "failed to start IPC socket"),
        }
    }
}

fn copy_clip_to_clipboard(app: &AppHandle, clip_id: &str) -> bool {
    let Some(state) = app.try_state::<crate::commands::AppState>() else {
        return false;
    };
    let clip = state
        .db
        .lock()
        .ok()
        .and_then(|db| db.get_clip(clip_id).ok().flatten());
    let Some(clip) = clip else {
        return false;
    };
    if clip.source_app.as_deref() != Some(tote_core::config::MCP_AGENT_SOURCE_APP) {
        return false;
    }
    let res = match clip.kind {
        crate::classifier::ClipKind::Image => clip.image_path.as_deref().map(|raw_path| {
            let safe = crate::commands::resolve_safe_image_path(&state.images_dir, raw_path)?;
            state.paste_backend.copy_image(&safe)
        }),
        crate::classifier::ClipKind::File => {
            let paths: Vec<String> = clip
                .content
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(ToString::to_string)
                .collect();
            Some(state.paste_backend.copy_files(&paths))
        }
        _ => Some(state.paste_backend.copy_text(&clip.content)),
    };
    match res {
        Some(Ok(())) => true,
        Some(Err(err)) => {
            tracing::warn!(%err, clip_id, "failed to copy MCP-pushed clip to clipboard");
            false
        }
        None => false,
    }
}

#[cfg(not(unix))]
mod fallback {
    use std::sync::Arc;
    use std::time::Duration;

    use tauri::{AppHandle, Emitter, Manager};

    use crate::config::setting_keys;
    use crate::window::WindowState;

    const PENDING_COPY_TTL_MS: i64 = 10_000;

    fn parse_pending_copy(raw: &str, now_ms: i64) -> Option<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (clip_id, ts_str) = trimmed.split_once('|')?;
        let clip_id = clip_id.trim();
        let ts_ms = ts_str.trim().parse::<i64>().ok()?;
        if clip_id.is_empty() || now_ms.saturating_sub(ts_ms) > PENDING_COPY_TTL_MS {
            return None;
        }
        Some(clip_id.to_string())
    }

    /// Polls SQLite for MCP-pushed clipboard copy requests and UI refresh signals
    /// on platforms without a Unix IPC socket (Windows).
    pub fn spawn_ipc_listener(app: AppHandle, _window_state: Arc<WindowState>) {
        let _ = std::thread::Builder::new()
            .name("tote-mcp-copy-poller".to_string())
            .spawn(move || {
                let mut initialized = false;
                let mut last_seen_mcp_update: Option<String> = None;
                loop {
                    std::thread::sleep(Duration::from_millis(350));
                    let Some(state) = app.try_state::<crate::commands::AppState>() else {
                        continue;
                    };
                    let mut should_emit = false;
                    let pending_id = state.db.lock().ok().and_then(|db| {
                        let updated_marker = db
                            .get_setting(setting_keys::MCP_LAST_UPDATED_MS)
                            .ok()
                            .flatten();
                        if !initialized {
                            last_seen_mcp_update = updated_marker;
                            initialized = true;
                        } else if updated_marker != last_seen_mcp_update {
                            should_emit = true;
                            last_seen_mcp_update = updated_marker;
                        }

                        let raw = db
                            .get_setting(setting_keys::MCP_PENDING_COPY)
                            .ok()
                            .flatten()?;
                        // Atomically claim the exact value read so a concurrent push isn't lost.
                        if !db
                            .take_setting_if_eq(setting_keys::MCP_PENDING_COPY, &raw)
                            .unwrap_or(false)
                        {
                            return None;
                        }
                        parse_pending_copy(&raw, tote_core::db::now_ms())
                    });
                    if let Some(clip_id) = pending_id {
                        super::copy_clip_to_clipboard(&app, &clip_id);
                        should_emit = true;
                    }
                    if should_emit {
                        let _ = app.emit(super::MCP_UPDATED_EVENT, ());
                    }
                }
            });
    }
}

#[cfg(unix)]
fn dispatch_window_command(app: &AppHandle, state: &WindowState, cmd: IpcCommand) {
    let _ = match cmd {
        IpcCommand::Toggle => toggle_main_window(app, state),
        IpcCommand::Show => show_main_window(app, state),
        IpcCommand::Hide => hide_main_window(app),
        IpcCommand::CopyClip(_) | IpcCommand::NotifyMcp => Ok(()),
    };
}

#[cfg(unix)]
pub use unix::{send_command, send_command_to, socket_path, spawn_ipc_listener, start_listener_at};

#[cfg(not(unix))]
pub use fallback::spawn_ipc_listener;

#[cfg(test)]
mod cli_tests {
    use super::*;

    #[test]
    fn parses_protocol_and_cli_args() {
        assert_eq!(IpcCommand::parse("toggle\n"), Some(IpcCommand::Toggle));
        assert_eq!(IpcCommand::parse("show"), Some(IpcCommand::Show));
        assert_eq!(IpcCommand::parse(" hide \r\n"), Some(IpcCommand::Hide));
        assert_eq!(
            IpcCommand::parse("notify-mcp\n"),
            Some(IpcCommand::NotifyMcp)
        );
        assert_eq!(
            IpcCommand::parse("copy-clip clip-123\n"),
            Some(IpcCommand::CopyClip("clip-123".to_string()))
        );
        assert_eq!(IpcCommand::parse("copy-clip   "), None);
        assert_eq!(IpcCommand::parse("unknown"), None);
        assert_eq!(IpcCommand::parse(""), None);

        assert_eq!(
            IpcCommand::from_cli_args(["--toggle"]),
            Some(IpcCommand::Toggle)
        );
        assert_eq!(
            IpcCommand::from_cli_args(["--show"]),
            Some(IpcCommand::Show)
        );
        assert_eq!(
            IpcCommand::from_cli_args(["--hide"]),
            Some(IpcCommand::Hide)
        );
        assert_eq!(IpcCommand::from_cli_args(["--other"]), None);
        assert_eq!(IpcCommand::from_cli_args(Vec::<&str>::new()), None);

        assert!(is_hidden_launch_from_args(["--hidden"]));
        assert!(is_hidden_launch_from_args(["--other", "--hidden"]));
        assert!(!is_hidden_launch_from_args(["--toggle"]));
        assert!(!is_hidden_launch_from_args(Vec::<&str>::new()));

        assert_eq!(
            reveal_path_from_cli_args(["--reveal", "/tmp/My Folder/shot.png"]),
            Some("/tmp/My Folder/shot.png".to_string())
        );
        assert_eq!(
            reveal_path_from_cli_args(["--reveal=/tmp/report, 1.pdf"]),
            Some("/tmp/report, 1.pdf".to_string())
        );
        assert_eq!(
            reveal_path_from_cli_args([r"--reveal=C:\Users\Jane Doe\My Folder, Shots\shot.png"]),
            Some(r"C:\Users\Jane Doe\My Folder, Shots\shot.png".to_string())
        );
        assert_eq!(
            reveal_path_from_cli_args(["--reveal=", "--reveal", "/tmp/a"]),
            Some("/tmp/a".to_string())
        );
        assert_eq!(reveal_path_from_cli_args(["--reveal", "   "]), None);
        assert_eq!(reveal_path_from_cli_args(["--reveal"]), None);
        assert_eq!(reveal_path_from_cli_args(["--show"]), None);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::sync::{Mutex, mpsc};
    use std::time::Duration;

    use uuid::Uuid;

    use super::*;

    fn temp_socket_path() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("tote-ipc-test-{}.sock", Uuid::new_v4()))
    }

    #[test]
    fn exchanges_toggle_show_hide_over_unix_socket() {
        let path = temp_socket_path();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);

        start_listener_at(&path, move |cmd| {
            let _ = tx.lock().unwrap().send(cmd);
            true
        })
        .expect("listener should start");

        for cmd in [
            IpcCommand::Toggle,
            IpcCommand::Show,
            IpcCommand::Hide,
            IpcCommand::NotifyMcp,
            IpcCommand::CopyClip("abc-1".to_string()),
        ] {
            send_command_to(&path, &cmd).expect("command should succeed");
            let received = rx
                .recv_timeout(Duration::from_secs(1))
                .expect("handler should receive command");
            assert_eq!(received, cmd);
        }

        let mut stream = UnixStream::connect(&path).unwrap();
        stream.write_all(b"bogus\n").unwrap();
        stream.flush().unwrap();
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply).unwrap();
        assert_eq!(reply.trim(), "err");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn removes_stale_socket_on_start() {
        let path = temp_socket_path();
        {
            let _stale = UnixListener::bind(&path).expect("bind stale socket");
        }
        assert!(path.exists());
        // In parallel `cargo test`, another test's `Command::new` fork() can briefly
        // hold the O_CLOEXEC fd open until exec() completes.
        for _ in 0..20 {
            if UnixStream::connect(&path).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }

        start_listener_at(&path, |_| true).expect("listener should replace stale socket");
        send_command_to(&path, &IpcCommand::Toggle).expect("toggle should succeed");

        let _ = std::fs::remove_file(&path);
    }
}

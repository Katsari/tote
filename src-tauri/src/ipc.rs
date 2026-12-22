#[cfg(unix)]
use crate::window::{WindowState, hide_main_window, show_main_window, toggle_main_window};
#[cfg(unix)]
use tauri::AppHandle;

pub const HIDDEN_LAUNCH_FLAG: &str = "--hidden";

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpcCommand {
    Toggle,
    Show,
    Hide,
}

impl IpcCommand {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Toggle => "toggle",
            Self::Show => "show",
            Self::Hide => "hide",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "toggle" => Some(Self::Toggle),
            "show" => Some(Self::Show),
            "hide" => Some(Self::Hide),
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

    use tauri::AppHandle;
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

    pub fn send_command_to(path: &Path, cmd: IpcCommand) -> io::Result<()> {
        let mut stream = UnixStream::connect(path)?;
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));

        stream.write_all(format!("{}\n", cmd.as_str()).as_bytes())?;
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

    pub fn send_command(cmd: IpcCommand) -> io::Result<()> {
        send_command_to(&socket_path(), cmd)
    }

    /// Handles `--toggle`, `--show`, `--hide`, `--hidden`, and plain single-instance launch.
    /// Returns `true` when the command was handled and the caller should exit `0`.
    pub fn handle_cli_ipc() -> bool {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let explicit = IpcCommand::from_cli_args(&args);
        match explicit {
            Some(cmd) => {
                if send_command(cmd).is_ok() {
                    return true;
                }
                // Nothing is running to hide, so exit cleanly instead of launching.
                cmd == IpcCommand::Hide
            }
            None if super::is_hidden_launch_from_args(&args) => {
                // Already running: stay quiet in the tray instead of popping open.
                UnixStream::connect(socket_path()).is_ok()
            }
            None => send_command(IpcCommand::Show).is_ok(),
        }
    }

    pub fn start_listener_at<F>(path: &Path, handler: F) -> io::Result<()>
    where
        F: Fn(IpcCommand) + Send + Sync + 'static,
    {
        if path.exists() {
            match UnixStream::connect(path) {
                Ok(_) => {
                    return Err(io::Error::new(
                        ErrorKind::AddrInUse,
                        "another Tote instance is already listening",
                    ));
                }
                Err(err) if err.kind() == ErrorKind::ConnectionRefused => {
                    let _ = std::fs::remove_file(path);
                }
                Err(err) if err.kind() == ErrorKind::NotFound => {}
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
        F: Fn(IpcCommand),
    {
        let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
        let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        let Ok(bytes) = reader.read_line(&mut line) else {
            return;
        };
        // Ignore empty liveness probes sent before rebinding a stale socket.
        if bytes == 0 {
            return;
        }

        let mut stream = reader.into_inner();
        match IpcCommand::parse(&line) {
            Some(cmd) => {
                handler(cmd);
                let _ = stream.write_all(b"ok\n");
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
        let result = start_listener_at(&path, move |cmd| {
            let app_handle = app.clone();
            let state = Arc::clone(&window_state);
            let _ = app.run_on_main_thread(move || {
                dispatch_window_command(&app_handle, &state, cmd);
            });
        });

        match result {
            Ok(()) => info!(socket = %path.display(), "IPC socket ready"),
            Err(err) => warn!(socket = %path.display(), %err, "failed to start IPC socket"),
        }
    }
}

#[cfg(not(unix))]
mod fallback {
    use crate::window::WindowState;
    use std::sync::Arc;
    use tauri::AppHandle;

    pub fn handle_cli_ipc() -> bool {
        false
    }

    pub fn spawn_ipc_listener(_app: AppHandle, _window_state: Arc<WindowState>) {}
}

#[cfg(unix)]
fn dispatch_window_command(app: &AppHandle, state: &WindowState, cmd: IpcCommand) {
    let _ = match cmd {
        IpcCommand::Toggle => toggle_main_window(app, state),
        IpcCommand::Show => show_main_window(app, state),
        IpcCommand::Hide => hide_main_window(app),
    };
}

#[cfg(unix)]
pub use unix::{
    handle_cli_ipc, send_command, send_command_to, socket_path, spawn_ipc_listener,
    start_listener_at,
};

#[cfg(not(unix))]
pub use fallback::{handle_cli_ipc, spawn_ipc_listener};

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
    fn parses_protocol_and_cli_args() {
        assert_eq!(IpcCommand::parse("toggle\n"), Some(IpcCommand::Toggle));
        assert_eq!(IpcCommand::parse("show"), Some(IpcCommand::Show));
        assert_eq!(IpcCommand::parse(" hide \r\n"), Some(IpcCommand::Hide));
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
    }

    #[test]
    fn exchanges_toggle_show_hide_over_unix_socket() {
        let path = temp_socket_path();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);

        start_listener_at(&path, move |cmd| {
            let _ = tx.lock().unwrap().send(cmd);
        })
        .expect("listener should start");

        for cmd in [IpcCommand::Toggle, IpcCommand::Show, IpcCommand::Hide] {
            send_command_to(&path, cmd).expect("command should succeed");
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

        start_listener_at(&path, |_| {}).expect("listener should replace stale socket");
        send_command_to(&path, IpcCommand::Toggle).expect("toggle should succeed");

        let _ = std::fs::remove_file(&path);
    }
}

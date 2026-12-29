use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::Value;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::{FmtContext, FormatEvent, FormatFields};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::util::SubscriberInitExt;

use crate::config::{BUNDLE_ID, LOGS_DIRNAME};
use crate::redact::redact_secrets;

/// Reserved tracing field name used by `commands::log_client_event` so dynamic
/// frontend JSON payloads expand into indented tree lines alongside Rust fields.
pub const EVLOG_FIELDS_KEY: &str = "evlog_fields";

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LOG_FILES: usize = 7;

static ACTIVE_LOGS_DIR: OnceLock<PathBuf> = OnceLock::new();

const RESET: &str = "\x1b[0m";
const DIM: &str = "\x1b[2m";
const BOLD: &str = "\x1b[1m";
const CYAN: &str = "\x1b[36m";
const AMBER: &str = "\x1b[33m";
const RED_BOLD: &str = "\x1b[31;1m";

#[derive(Default)]
pub struct EvlogFormatter;

impl EvlogFormatter {
    pub fn terminal() -> Self {
        Self
    }
}

/// Formats tracing events as evlog-compatible NDJSON (one JSON object per line)
/// with all string values redacted before serialization.
#[derive(Default)]
pub struct EvlogJsonFormatter;

#[derive(Default)]
struct JsonFieldCollector {
    message: Option<String>,
    fields: serde_json::Map<String, Value>,
}

fn redact_json_value(value: Value) -> Value {
    match value {
        Value::String(s) => Value::String(redact_secrets(&s).output),
        Value::Array(items) => Value::Array(items.into_iter().map(redact_json_value).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, redact_json_value(v)))
                .collect(),
        ),
        other => other,
    }
}

impl JsonFieldCollector {
    fn push_str_value(&mut self, name: &str, value: &str) {
        if name == "message" {
            self.message = Some(redact_secrets(value).output);
            return;
        }
        if name == EVLOG_FIELDS_KEY
            && let Ok(Value::Object(map)) = serde_json::from_str::<Value>(value)
        {
            for (k, v) in map {
                self.fields.insert(k, redact_json_value(v));
            }
            return;
        }
        self.fields.insert(
            name.to_string(),
            Value::String(redact_secrets(value).output),
        );
    }
}

impl Visit for JsonFieldCollector {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.push_str_value(field.name(), value);
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.fields
            .insert(field.name().to_string(), Value::Bool(value));
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.fields
            .insert(field.name().to_string(), Value::from(value));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.fields
            .insert(field.name().to_string(), Value::from(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(num) = serde_json::Number::from_f64(value) {
            self.fields
                .insert(field.name().to_string(), Value::Number(num));
        }
    }

    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.push_str_value(field.name(), &value.to_string());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let rendered = format!("{value:?}");
        let trimmed = rendered
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(&rendered);
        self.push_str_value(field.name(), trimmed);
    }
}

impl<S, N> FormatEvent<S, N> for EvlogJsonFormatter
where
    S: Subscriber + for<'a> LookupSpan<'a>,
    N: for<'a> FormatFields<'a> + 'static,
{
    fn format_event(
        &self,
        _ctx: &FmtContext<'_, S, N>,
        mut writer: Writer<'_>,
        event: &Event<'_>,
    ) -> fmt::Result {
        let meta = event.metadata();
        let ts = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let level = match *meta.level() {
            Level::ERROR => "error",
            Level::WARN => "warn",
            Level::INFO => "info",
            Level::DEBUG => "debug",
            Level::TRACE => "trace",
        };
        let module = short_target(meta.target());
        let service = if module == "tote:ui" {
            "tote-ui"
        } else {
            "tote"
        };

        let mut collector = JsonFieldCollector::default();
        event.record(&mut collector);

        let mut obj = serde_json::Map::new();
        obj.insert("timestamp".to_string(), Value::String(ts));
        obj.insert("level".to_string(), Value::String(level.to_string()));
        obj.insert("service".to_string(), Value::String(service.to_string()));
        obj.insert("module".to_string(), Value::String(module));
        if let Some(msg) = collector.message {
            obj.insert("message".to_string(), Value::String(msg));
        }
        for (k, v) in collector.fields {
            obj.entry(k).or_insert(v);
        }

        let line = serde_json::to_string(&Value::Object(obj)).unwrap_or_default();
        writeln!(writer, "{line}")
    }
}

#[derive(Default)]
struct FieldCollector {
    message: Option<String>,
    fields: Vec<(String, String)>,
}

fn flatten_json(prefix: &str, value: &Value, out: &mut Vec<(String, String)>) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for key in keys {
                let next_key = if prefix.is_empty() {
                    key.clone()
                } else {
                    format!("{prefix}.{key}")
                };
                if let Some(v) = map.get(key) {
                    flatten_json(&next_key, v, out);
                }
            }
        }
        Value::Array(items) => {
            let rendered = serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string());
            out.push((prefix.to_string(), rendered));
        }
        Value::String(s) => out.push((prefix.to_string(), s.clone())),
        Value::Null => {}
        other => out.push((prefix.to_string(), other.to_string())),
    }
}

impl FieldCollector {
    fn push_value(&mut self, name: &str, value: String) {
        if name == "message" {
            self.message = Some(value);
            return;
        }
        if name == EVLOG_FIELDS_KEY
            && let Ok(parsed) = serde_json::from_str::<Value>(&value)
            && parsed.is_object()
        {
            flatten_json("", &parsed, &mut self.fields);
            return;
        }
        self.fields.push((name.to_string(), value));
    }
}

impl Visit for FieldCollector {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.push_value(field.name(), value.to_string());
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.push_value(field.name(), value.to_string());
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.push_value(field.name(), value.to_string());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.push_value(field.name(), value.to_string());
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        self.push_value(field.name(), format!("{value}"));
    }

    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.push_value(field.name(), value.to_string());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let rendered = format!("{value:?}");
        let trimmed = rendered
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(&rendered)
            .to_string();
        self.push_value(field.name(), trimmed);
    }
}

pub fn short_target(target: &str) -> String {
    if let Some(rest) = target.strip_prefix("tote_lib::") {
        format!("tote:{rest}")
    } else if let Some(rest) = target.strip_prefix("tote::") {
        format!("tote:{rest}")
    } else if target == "tote_lib" || target == "tote" {
        "tote".to_string()
    } else {
        target.to_string()
    }
}

fn level_style(level: &Level) -> (&'static str, &'static str) {
    match *level {
        Level::ERROR => ("ERROR", RED_BOLD),
        Level::WARN => ("WARN ", AMBER),
        Level::INFO => ("INFO ", CYAN),
        Level::DEBUG => ("DEBUG", DIM),
        Level::TRACE => ("TRACE", DIM),
    }
}

impl<S, N> FormatEvent<S, N> for EvlogFormatter
where
    S: Subscriber + for<'a> LookupSpan<'a>,
    N: for<'a> FormatFields<'a> + 'static,
{
    fn format_event(
        &self,
        _ctx: &FmtContext<'_, S, N>,
        mut writer: Writer<'_>,
        event: &Event<'_>,
    ) -> fmt::Result {
        let meta = event.metadata();
        let ansi = writer.has_ansi_escapes();
        let ts = chrono::Local::now().format("%H:%M:%S%.3f");
        let (lvl_text, lvl_color) = level_style(meta.level());
        let module = short_target(meta.target());

        let mut collector = FieldCollector::default();
        event.record(&mut collector);
        let message = collector.message.unwrap_or_default();

        if ansi {
            writeln!(
                writer,
                "{DIM}{ts}{RESET} {lvl_color}{lvl_text}{RESET} {DIM}[{module}]{RESET} {BOLD}{message}{RESET}"
            )?;
        } else {
            writeln!(writer, "{ts} {lvl_text} [{module}] {message}")?;
        }

        let count = collector.fields.len();
        for (idx, (key, val)) in collector.fields.into_iter().enumerate() {
            let branch = if idx + 1 == count { "└─" } else { "├─" };
            if ansi {
                writeln!(writer, "  {DIM}{branch} {key}:{RESET} {val}")?;
            } else {
                writeln!(writer, "  {branch} {key}: {val}")?;
            }
        }

        Ok(())
    }
}

pub fn should_use_ansi() -> bool {
    std::env::var_os("NO_COLOR").is_none() && std::io::stdout().is_terminal()
}

/// Resolves the OS-native logs directory matching Tauri's `app_data_dir()/logs`.
pub fn default_logs_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA").map(PathBuf::from)?;
        return Some(base.join(BUNDLE_ID).join(LOGS_DIRNAME));
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        return Some(
            home.join("Library")
                .join("Application Support")
                .join(BUNDLE_ID)
                .join(LOGS_DIRNAME),
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|v| !v.is_empty())
                    .map(|h| PathBuf::from(h).join(".local").join("share"))
            })?;
        Some(base.join(BUNDLE_ID).join(LOGS_DIRNAME))
    }
}

pub fn active_logs_dir() -> Option<PathBuf> {
    ACTIVE_LOGS_DIR.get().cloned().or_else(default_logs_dir)
}

fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn open_private_append(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

fn parse_evlog_filename(name: &str) -> Option<(&str, u32)> {
    let stem = name.strip_suffix(".jsonl")?;
    let (date, index) = match stem.split_once('.') {
        Some((d, idx_str)) => (d, idx_str.parse::<u32>().ok()?),
        None => (stem, 0),
    };
    let bytes = date.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    Some((date, index))
}

fn evlog_file_path(dir: &Path, date: &str, index: u32) -> PathBuf {
    if index == 0 {
        dir.join(format!("{date}.jsonl"))
    } else {
        dir.join(format!("{date}.{index}.jsonl"))
    }
}

fn list_evlog_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut matched: Vec<(String, u32, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let (date, index) = parse_evlog_filename(&name)?;
            Some((date.to_string(), index, entry.path()))
        })
        .collect();
    matched.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    matched.into_iter().map(|(_, _, p)| p).collect()
}

fn prune_old_evlog_files(dir: &Path, max_files: usize) {
    let files = list_evlog_files(dir);
    if files.len() <= max_files {
        return;
    }
    for path in &files[..files.len() - max_files] {
        let _ = fs::remove_file(path);
    }
}

struct RotatingFileInner {
    dir: PathBuf,
    max_bytes: u64,
    max_files: usize,
    active_date: String,
    active_index: u32,
    current_bytes: u64,
    file: Option<File>,
}

impl RotatingFileInner {
    fn new(dir: PathBuf, max_bytes: u64, max_files: usize) -> io::Result<Self> {
        ensure_private_dir(&dir)?;
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let active_index = Self::latest_index_for_date(&dir, &today);
        let path = evlog_file_path(&dir, &today, active_index);
        let current_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let file = open_private_append(&path)?;
        prune_old_evlog_files(&dir, max_files);
        Ok(Self {
            dir,
            max_bytes,
            max_files,
            active_date: today,
            active_index,
            current_bytes,
            file: Some(file),
        })
    }

    fn latest_index_for_date(dir: &Path, date: &str) -> u32 {
        list_evlog_files(dir)
            .into_iter()
            .filter_map(|p| {
                let name = p.file_name()?.to_string_lossy().into_owned();
                let (d, idx) = parse_evlog_filename(&name)?;
                (d == date).then_some(idx)
            })
            .max()
            .unwrap_or(0)
    }

    fn open_target(&mut self, date: String, index: u32) -> io::Result<()> {
        self.file = None;
        let path = evlog_file_path(&self.dir, &date, index);
        let current_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        self.file = Some(open_private_append(&path)?);
        self.active_date = date;
        self.active_index = index;
        self.current_bytes = current_bytes;
        prune_old_evlog_files(&self.dir, self.max_files);
        Ok(())
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> io::Result<()> {
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        if today != self.active_date {
            let next_idx = Self::latest_index_for_date(&self.dir, &today);
            let _ = self.open_target(today, next_idx);
        } else if self.current_bytes > 0 && self.current_bytes + bytes.len() as u64 > self.max_bytes
        {
            let date = self.active_date.clone();
            let next_idx = self.active_index.saturating_add(1);
            let _ = self.open_target(date, next_idx);
        }
        if self.file.is_none() {
            let path = evlog_file_path(&self.dir, &self.active_date, self.active_index);
            self.file = open_private_append(&path).ok();
        }
        if let Some(ref mut file) = self.file {
            file.write_all(bytes)?;
            self.current_bytes += bytes.len() as u64;
        }
        Ok(())
    }
}

#[derive(Clone)]
struct RotatingFileWriter {
    inner: Arc<Mutex<RotatingFileInner>>,
}

impl RotatingFileWriter {
    fn new(dir: PathBuf, max_bytes: u64, max_files: usize) -> io::Result<Self> {
        Ok(Self {
            inner: Arc::new(Mutex::new(RotatingFileInner::new(
                dir, max_bytes, max_files,
            )?)),
        })
    }
}

impl io::Write for RotatingFileWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Ok(mut guard) = self.inner.lock() {
            let _ = guard.write_bytes(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if let Ok(mut guard) = self.inner.lock()
            && let Some(ref mut file) = guard.file
        {
            let _ = file.flush();
        }
        Ok(())
    }
}

pub fn read_recent_logs(logs_dir: &Path, max_lines: usize) -> String {
    if max_lines == 0 {
        return String::new();
    }
    let files = list_evlog_files(logs_dir);
    let mut collected: Vec<String> = Vec::new();
    for path in files.into_iter().rev() {
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        let file_lines: Vec<String> = text.lines().map(str::to_string).collect();
        let remaining = max_lines.saturating_sub(collected.len());
        if remaining == 0 {
            break;
        }
        let start = file_lines.len().saturating_sub(remaining);
        let mut chunk = file_lines[start..].to_vec();
        chunk.extend(collected);
        collected = chunk;
        if collected.len() >= max_lines {
            break;
        }
    }
    collected.join("\n")
}

pub fn display_sanitized_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home_str = home.to_string_lossy();
        if !home_str.is_empty() && raw.starts_with(home_str.as_ref()) {
            return format!("~{}", &raw[home_str.len()..]);
        }
    }
    raw.into_owned()
}

pub fn init_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let stdout_layer = tracing_subscriber::fmt::layer()
        .with_ansi(should_use_ansi())
        .event_format(EvlogFormatter::terminal());

    let file_writer = default_logs_dir().and_then(|dir| {
        let writer = RotatingFileWriter::new(dir.clone(), MAX_LOG_BYTES, MAX_LOG_FILES).ok()?;
        let _ = ACTIVE_LOGS_DIR.set(dir);
        Some(writer)
    });

    if let Some(writer) = file_writer {
        let file_layer = tracing_subscriber::fmt::layer()
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .event_format(EvlogJsonFormatter);
        let _ = tracing_subscriber::registry()
            .with(filter)
            .with(stdout_layer)
            .with(file_layer)
            .try_init();
    } else {
        let _ = tracing_subscriber::registry()
            .with(filter)
            .with(stdout_layer)
            .try_init();
    }

    install_panic_hook();
}

/// Logs panics to the rotating NDJSON diagnostic log before `panic = "abort"`
/// terminates the process without stdout/stderr attached.
fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("non-string panic payload");
        let thread = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();
        tracing::error!(
            target: "tote_lib::panic",
            thread = %thread,
            location = %location,
            panic = %payload,
            "process panicked"
        );
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl SharedBuf {
        fn to_utf8_string(&self) -> String {
            String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
        }
    }

    impl io::Write for SharedBuf {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn shortens_crate_targets() {
        assert_eq!(short_target("tote_lib"), "tote");
        assert_eq!(short_target("tote"), "tote");
        assert_eq!(short_target("tote_lib::window"), "tote:window");
        assert_eq!(short_target("tote::ui"), "tote:ui");
        assert_eq!(short_target("oar_ocr::core"), "oar_ocr::core");
    }

    #[test]
    fn formats_plain_tree_without_ansi_and_expands_json_fields() {
        let buf = SharedBuf::default();
        let make = {
            let buf = buf.clone();
            move || buf.clone()
        };
        let subscriber = tracing_subscriber::fmt()
            .with_writer(make)
            .with_ansi(false)
            .event_format(EvlogFormatter::terminal())
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(target: "tote_lib", "plain message");
            tracing::info!(
                target: "tote::ui",
                evlog_fields = %r#"{"durationMs":42,"clip":{"id":"c1","kind":"image"}}"#,
                "clip.ocr"
            );
        });

        let out = buf.to_utf8_string();
        assert!(!out.contains("\x1b["), "unexpected ANSI escape in: {out}");
        assert!(out.contains("INFO  [tote] plain message\n"));
        assert!(out.contains("INFO  [tote:ui] clip.ocr\n"));
        assert!(out.contains("  ├─ clip.id: c1\n"));
        assert!(out.contains("  ├─ clip.kind: image\n"));
        assert!(out.contains("  └─ durationMs: 42\n"));
    }

    #[test]
    fn formats_ansi_when_enabled() {
        let buf = SharedBuf::default();
        let make = {
            let buf = buf.clone();
            move || buf.clone()
        };
        let subscriber = tracing_subscriber::fmt()
            .with_writer(make)
            .with_ansi(true)
            .event_format(EvlogFormatter::terminal())
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!(target: "tote_lib::window", shortcut = "Super+Alt+V", "shortcut busy");
        });

        let out = buf.to_utf8_string();
        assert!(out.contains("\x1b["), "expected ANSI escapes in: {out}");
        assert!(out.contains("WARN "));
        assert!(out.contains("[tote:window]"));
        assert!(out.contains("└─ shortcut:"));
    }

    #[test]
    fn rotates_and_redacts_evlog_jsonl_and_reads_tail() {
        let tmp = std::env::temp_dir().join(format!("tote-log-test-{}", uuid::Uuid::new_v4()));
        let writer = RotatingFileWriter::new(tmp.clone(), 220, 4).unwrap();
        let make = {
            let writer = writer.clone();
            move || writer.clone()
        };
        let subscriber = tracing_subscriber::fmt()
            .with_writer(make)
            .with_ansi(false)
            .event_format(EvlogJsonFormatter)
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::error!(
                target: "tote::ui",
                evlog_fields = %r#"{"why":"token expired","fix":"Re-enter key in Settings","raw":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.abc1234567890"}"#,
                "ai.action"
            );
            tracing::warn!(
                target: "tote_lib::paste",
                token = "sk-proj-secret1234567890abcdef",
                why = "wtype binary not found",
                fix = "Install wtype or paste with Ctrl+V",
                "paste fallback"
            );
        });

        let files = list_evlog_files(&tmp);
        assert!(
            files.len() >= 2,
            "expected rotated .jsonl files, got: {files:?}"
        );

        let tail = read_recent_logs(&tmp, 10);
        let lines: Vec<&str> = tail.lines().collect();
        assert_eq!(lines.len(), 2, "expected 2 NDJSON lines: {tail}");

        let first: Value = serde_json::from_str(lines[0]).expect("valid json line 1");
        assert_eq!(first["level"], "error");
        assert_eq!(first["service"], "tote-ui");
        assert_eq!(first["why"], "token expired");
        assert_eq!(first["fix"], "Re-enter key in Settings");
        assert!(
            !lines[0].contains("abc1234567890"),
            "token leaked: {}",
            lines[0]
        );

        let second: Value = serde_json::from_str(lines[1]).expect("valid json line 2");
        assert_eq!(second["level"], "warn");
        assert_eq!(second["service"], "tote");
        assert_eq!(second["why"], "wtype binary not found");
        assert!(
            !lines[1].contains("sk-proj-secret1234567890abcdef"),
            "api key leaked: {}",
            lines[1]
        );

        let _ = fs::remove_dir_all(&tmp);
    }
}

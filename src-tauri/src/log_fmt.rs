use std::fmt;
use std::io::IsTerminal;

use serde_json::Value;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::{FmtContext, FormatEvent, FormatFields};
use tracing_subscriber::registry::LookupSpan;

/// Reserved tracing field name used by `commands::log_client_event` so dynamic
/// frontend JSON payloads expand into indented tree lines alongside Rust fields.
pub const EVLOG_FIELDS_KEY: &str = "evlog_fields";

const RESET: &str = "\x1b[0m";
const DIM: &str = "\x1b[2m";
const BOLD: &str = "\x1b[1m";
const CYAN: &str = "\x1b[36m";
const AMBER: &str = "\x1b[33m";
const RED_BOLD: &str = "\x1b[31;1m";

#[derive(Default)]
pub struct EvlogFormatter;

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
        if name == EVLOG_FIELDS_KEY {
            if let Ok(parsed) = serde_json::from_str::<Value>(&value) {
                if parsed.is_object() {
                    flatten_json("", &parsed, &mut self.fields);
                    return;
                }
            }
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

pub fn init_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(should_use_ansi())
        .event_format(EvlogFormatter)
        .try_init();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl SharedBuf {
        fn into_string(&self) -> String {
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
            .event_format(EvlogFormatter)
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(target: "tote_lib", "plain message");
            tracing::info!(
                target: "tote::ui",
                evlog_fields = %r#"{"durationMs":42,"clip":{"id":"c1","kind":"image"}}"#,
                "clip.ocr"
            );
        });

        let out = buf.into_string();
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
            .event_format(EvlogFormatter)
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!(target: "tote_lib::window", shortcut = "Super+Alt+V", "shortcut busy");
        });

        let out = buf.into_string();
        assert!(out.contains("\x1b["), "expected ANSI escapes in: {out}");
        assert!(out.contains("WARN "));
        assert!(out.contains("[tote:window]"));
        assert!(out.contains("└─ shortcut:"));
    }
}

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const OTP_TTL_MS: i64 = 120_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipKind {
    Text,
    Code,
    Image,
    Link,
    Color,
}

impl ClipKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Code => "code",
            Self::Image => "image",
            Self::Link => "link",
            Self::Color => "color",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.to_ascii_lowercase().as_str() {
            "code" => Self::Code,
            "image" => Self::Image,
            "link" => Self::Link,
            "color" => Self::Color,
            _ => Self::Text,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Classification {
    pub kind: ClipKind,
    pub language: Option<String>,
    pub is_otp: bool,
}

pub fn classify_text(input: &str) -> Classification {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Classification {
            kind: ClipKind::Text,
            language: None,
            is_otp: false,
        };
    }

    if is_color(trimmed) {
        return Classification {
            kind: ClipKind::Color,
            language: Some(detect_color_tag(trimmed).to_string()),
            is_otp: false,
        };
    }

    if is_url(trimmed) {
        return Classification {
            kind: ClipKind::Link,
            language: None,
            is_otp: false,
        };
    }

    if is_otp_code(trimmed) {
        return Classification {
            kind: ClipKind::Text,
            language: None,
            is_otp: true,
        };
    }

    if let Some(lang) = detect_code_language(trimmed) {
        return Classification {
            kind: ClipKind::Code,
            language: Some(lang.to_string()),
            is_otp: false,
        };
    }

    Classification {
        kind: ClipKind::Text,
        language: None,
        is_otp: false,
    }
}

pub fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn make_preview(content: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(max_chars.min(content.len()) + 4);
    let mut prev_space = true;
    let mut count = 0usize;

    for ch in content.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                if count >= max_chars {
                    out.push('…');
                    return out.trim_end().to_string();
                }
                out.push(' ');
                count += 1;
                prev_space = true;
            }
            continue;
        }
        if count >= max_chars {
            out.push('…');
            return out;
        }
        out.push(ch);
        count += 1;
        prev_space = false;
    }

    out.trim_end().to_string()
}

fn is_color(s: &str) -> bool {
    if s.contains('\n') || s.len() > 64 {
        return false;
    }

    if let Some(rest) = s.strip_prefix('#') {
        return matches!(rest.len(), 3 | 4 | 6 | 8) && rest.bytes().all(|b| b.is_ascii_hexdigit());
    }

    let lower = s.to_ascii_lowercase();
    let is_func = ["rgb(", "rgba(", "hsl(", "hsla(", "oklch("]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
        && lower.ends_with(')');
    if !is_func {
        return false;
    }

    let inner = match (lower.find('('), lower.rfind(')')) {
        (Some(start), Some(end)) if end > start + 1 => &lower[start + 1..end],
        _ => return false,
    };

    !inner.trim().is_empty()
        && inner.bytes().all(|b| {
            b.is_ascii_digit()
                || matches!(
                    b,
                    b' ' | b',' | b'.' | b'%' | b'/' | b'-' | b'+' | b'd' | b'e' | b'g' | b'r'
                        | b'a' | b't' | b'u' | b'n'
                )
        })
}

fn detect_color_tag(s: &str) -> &'static str {
    let lower = s.to_ascii_lowercase();
    if lower.starts_with('#') {
        "HEX"
    } else if lower.starts_with("rgb") {
        "RGB"
    } else if lower.starts_with("hsl") {
        "HSL"
    } else {
        "CLR"
    }
}

fn is_url(s: &str) -> bool {
    if s.contains(char::is_whitespace) || s.len() > 2048 {
        return false;
    }
    let rest = if let Some(r) = s.strip_prefix("https://") {
        r
    } else if let Some(r) = s.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_no_port = host.split(':').next().unwrap_or("");
    !host_no_port.is_empty()
        && (host_no_port.contains('.') || host_no_port.eq_ignore_ascii_case("localhost"))
}

fn is_otp_code(s: &str) -> bool {
    if s.contains('\n') || s.len() < 6 || s.len() > 10 {
        return false;
    }

    // Pure 6- or 8-digit TOTP/SMS codes (e.g. 482910, 48291024).
    if matches!(s.len(), 6 | 8) && s.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }

    // Grouped 3-3 or 3 3 codes (e.g. 482-910, 482 910).
    let bytes = s.as_bytes();
    if bytes.len() == 7
        && (bytes[3] == b'-' || bytes[3] == b' ')
        && bytes[..3].iter().all(|b| b.is_ascii_digit())
        && bytes[4..].iter().all(|b| b.is_ascii_digit())
    {
        return true;
    }

    // Prefixed Google-style verification code (e.g. G-482910).
    if bytes.len() == 8
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b'-'
        && bytes[2..].iter().all(|b| b.is_ascii_digit())
    {
        return true;
    }

    false
}

fn detect_code_language(s: &str) -> Option<&'static str> {
    // 1. JSON (exact structural check)
    if ((s.starts_with('{') && s.ends_with('}')) || (s.starts_with('[') && s.ends_with(']')))
        && (s.contains(':') || s.contains('"') || s.contains('\n'))
        && serde_json::from_str::<serde_json::Value>(s).is_ok()
    {
        return Some("JSON");
    }

    let lower = s.to_ascii_lowercase();
    let lines: Vec<&str> = s.lines().collect();
    let first_line = lines.first().copied().unwrap_or("").trim();

    // 2. Shell
    if first_line.starts_with("#!/bin/") || first_line.starts_with("#!/usr/bin/env") {
        if first_line.contains("python") {
            return Some("PY");
        }
        return Some("SH");
    }

    // 3. HTML / Vue template
    if lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || (lower.contains('<')
            && ["</div>", "</span>", "</p>", "</template>", "</script>", "</section>", "</a>"]
                .iter()
                .any(|tag| lower.contains(tag)))
    {
        if lower.contains("<script setup") && lower.contains("lang=\"ts\"") {
            return Some("TS");
        }
        return Some("HTML");
    }

    // 4. SQL
    let upper = s.to_ascii_uppercase();
    let sql_starts = [
        "SELECT ",
        "INSERT INTO ",
        "UPDATE ",
        "DELETE FROM ",
        "CREATE TABLE",
        "ALTER TABLE",
        "DROP TABLE",
        "WITH ",
    ];
    if sql_starts.iter().any(|kw| upper.starts_with(kw))
        && [" FROM ", " VALUES", " SET ", " TABLE ", " AS (", " WHERE ", " JOIN ", ";"]
            .iter()
            .any(|kw| upper.contains(kw))
    {
        return Some("SQL");
    }

    // 5. Rust
    let rust_signals = [
        "pub fn ",
        "fn ",
        "let mut ",
        "pub struct ",
        "pub enum ",
        "impl ",
        "use std::",
        "#[derive(",
        "-> Result<",
        "println!(",
        "match ",
        "::new(",
    ];
    if count_hits(s, &rust_signals) >= 2
        || (s.contains("fn ") && s.contains("->") && s.contains('{'))
    {
        return Some("RS");
    }

    // 6. TypeScript / JavaScript
    let ts_signals = [
        "interface ",
        "import { ",
        "import {",
        "export const ",
        "export function ",
        "export default ",
        "export type ",
        "export interface ",
        "const ",
        "=> {",
        ": string",
        ": number",
        ": boolean",
        "async function ",
        "console.log(",
        "defineProps",
        "computed(",
    ];
    if count_hits(s, &ts_signals) >= 2
        || (s.contains("=>") && (s.contains("const ") || s.contains("let ")))
    {
        return Some("TS");
    }

    // 7. Python
    let py_signals = [
        "def ",
        "async def ",
        "elif ",
        "if __name__ ==",
        "from ",
        "import ",
        "print(",
        "self.",
        "None",
        "return ",
    ];
    if (s.contains("def ") && s.contains(':'))
        || (s.contains("from ") && s.contains(" import "))
        || count_hits(s, &py_signals) >= 3
    {
        return Some("PY");
    }

    // 8. CSS
    if s.contains('{') && s.contains('}') && s.contains(':') && s.contains(';') {
        let css_signals = [
            "display:",
            "color:",
            "background",
            "padding:",
            "margin:",
            "border",
            "font-size:",
            "grid-template",
            "flex-direction:",
            "@media",
            ":root",
            "--",
        ];
        if count_hits(&lower, &css_signals) >= 2 {
            return Some("CSS");
        }
    }

    // 9. Single/multi-line shell command
    let shell_cmds = [
        "export ",
        "curl ",
        "sudo ",
        "docker ",
        "git ",
        "pnpm ",
        "npm ",
        "cargo ",
        "kubectl ",
        "ssh ",
        "rsync ",
        "systemctl ",
        "chmod ",
    ];
    if shell_cmds.iter().any(|cmd| first_line.starts_with(cmd))
        && (first_line.contains('-')
            || first_line.contains('|')
            || first_line.contains('=')
            || first_line.contains('/')
            || first_line.split_whitespace().count() >= 3)
    {
        return Some("SH");
    }

    // 10. Markdown (only multiline to avoid flagging prose)
    if lines.len() >= 2 {
        let has_heading = lines.iter().any(|l| {
            let t = l.trim_start();
            t.starts_with("# ") || t.starts_with("## ") || t.starts_with("### ")
        });
        let has_md_extra = s.contains("```")
            || (s.contains("](") && s.contains('['))
            || s.contains("**")
            || lines
                .iter()
                .filter(|l| {
                    let t = l.trim_start();
                    t.starts_with("- ") || t.starts_with("* ")
                })
                .count()
                >= 2;
        if (has_heading && has_md_extra) || s.contains("```") {
            return Some("MD");
        }
    }

    None
}

fn count_hits(haystack: &str, needles: &[&str]) -> usize {
    needles.iter().filter(|n| haystack.contains(**n)).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_colors() {
        for sample in ["#fff", "#141413", "#d97706cc", "rgb(20, 20, 19)", "hsl(32 95% 44%)"] {
            let res = classify_text(sample);
            assert_eq!(res.kind, ClipKind::Color, "failed for {sample}");
            assert!(!res.is_otp);
        }
    }

    #[test]
    fn detects_links() {
        let res = classify_text("https://ui.nuxt.com/components/command-palette?utm_source=x");
        assert_eq!(res.kind, ClipKind::Link);
        assert_eq!(classify_text("http://localhost:1420").kind, ClipKind::Link);
        assert_eq!(classify_text("https://example.com is a site").kind, ClipKind::Text);
    }

    #[test]
    fn detects_otp_codes() {
        for sample in ["482910", "482-910", "482 910", "G-482910", "12345678"] {
            let res = classify_text(sample);
            assert!(res.is_otp, "expected OTP for {sample}");
            assert_eq!(res.kind, ClipKind::Text);
        }
        for sample in ["2026", "hello123", "123456789012", "482910\nextra"] {
            assert!(!classify_text(sample).is_otp, "unexpected OTP for {sample}");
        }
    }

    #[test]
    fn detects_code_languages() {
        assert_eq!(
            classify_text(r#"{"name": "tote", "port": 1420}"#),
            Classification {
                kind: ClipKind::Code,
                language: Some("JSON".into()),
                is_otp: false
            }
        );
        assert_eq!(
            classify_text("SELECT id, preview FROM clips WHERE pinned = 1;").language.as_deref(),
            Some("SQL")
        );
        assert_eq!(
            classify_text("pub fn greet(name: &str) -> Result<String, ()> { Ok(name.into()) }")
                .language
                .as_deref(),
            Some("RS")
        );
        assert_eq!(
            classify_text("export const sum = (a: number, b: number) => {\n  return a + b\n}")
                .language
                .as_deref(),
            Some("TS")
        );
        assert_eq!(
            classify_text("def greet(name):\n    print(name)").language.as_deref(),
            Some("PY")
        );
        assert_eq!(
            classify_text("docker compose up -d --build").language.as_deref(),
            Some("SH")
        );
        assert_eq!(
            classify_text(":root { --tote-bg: #141413; display: flex; }")
                .language
                .as_deref(),
            Some("CSS")
        );
        assert_eq!(
            classify_text("<div class=\"row\"><span>Hello</span></div>")
                .language
                .as_deref(),
            Some("HTML")
        );
        assert_eq!(
            classify_text("# Notes\n- Item one\n- Item two").language.as_deref(),
            Some("MD")
        );
    }

    #[test]
    fn defaults_plain_prose_to_text() {
        let res = classify_text("Remember to send the updated release notes after lunch.");
        assert_eq!(res.kind, ClipKind::Text);
        assert_eq!(res.language, None);
        assert!(!res.is_otp);
    }

    #[test]
    fn preview_collapses_whitespace_and_truncates() {
        assert_eq!(make_preview("  hello\n\t  world  ", 40), "hello world");
        assert_eq!(make_preview("abcdefghij", 5), "abcde…");
    }
}

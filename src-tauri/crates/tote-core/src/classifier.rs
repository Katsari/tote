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
    File,
}

impl ClipKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Code => "code",
            Self::Image => "image",
            Self::Link => "link",
            Self::Color => "color",
            Self::File => "file",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.to_ascii_lowercase().as_str() {
            "code" => Self::Code,
            "image" => Self::Image,
            "link" => Self::Link,
            "color" => Self::Color,
            "file" => Self::File,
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
                    b' ' | b','
                        | b'.'
                        | b'%'
                        | b'/'
                        | b'-'
                        | b'+'
                        | b'd'
                        | b'e'
                        | b'g'
                        | b'r'
                        | b'a'
                        | b't'
                        | b'u'
                        | b'n'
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

    if matches!(s.len(), 6 | 8) && s.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }

    let bytes = s.as_bytes();
    if bytes.len() == 7
        && (bytes[3] == b'-' || bytes[3] == b' ')
        && bytes[..3].iter().all(|b| b.is_ascii_digit())
        && bytes[4..].iter().all(|b| b.is_ascii_digit())
    {
        return true;
    }

    if bytes.len() == 8
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b'-'
        && bytes[2..].iter().all(|b| b.is_ascii_digit())
    {
        return true;
    }

    false
}

pub fn detect_code_language(input: &str) -> Option<&'static str> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }

    if ((s.starts_with('{') && s.ends_with('}')) || (s.starts_with('[') && s.ends_with(']')))
        && (s.contains(':') || s.contains('"') || s.contains('\n'))
        && serde_json::from_str::<serde_json::Value>(s).is_ok()
    {
        return Some("JSON");
    }
    if looks_like_partial_json(s) {
        return Some("JSON");
    }

    let lower = s.to_ascii_lowercase();
    let lines: Vec<&str> = s.lines().collect();
    let first_line = lines.first().copied().unwrap_or("").trim();

    if first_line.starts_with("#!/bin/") || first_line.starts_with("#!/usr/bin/env") {
        if first_line.contains("python") {
            return Some("PY");
        }
        if first_line.contains("ruby") {
            return Some("RB");
        }
        return Some("SH");
    }

    if lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || (lower.contains('<')
            && [
                "</div>",
                "</span>",
                "</p>",
                "</template>",
                "</script>",
                "</section>",
                "</a>",
            ]
            .iter()
            .any(|tag| lower.contains(tag)))
    {
        if lower.contains("<script setup") && lower.contains("lang=\"ts\"") {
            return Some("TS");
        }
        return Some("HTML");
    }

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
        && [
            " FROM ", " VALUES", " SET ", " TABLE ", " AS (", " WHERE ", " JOIN ", ";",
        ]
        .iter()
        .any(|kw| upper.contains(kw))
    {
        return Some("SQL");
    }

    // Keep headings and fenced code blocks as Markdown before language checks run.
    if is_markdown_heading(first_line) || first_line.starts_with("```") {
        return Some("MD");
    }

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

    let ts_only_signals = [
        "interface ",
        "export interface ",
        "export type ",
        ": string",
        ": number",
        ": boolean",
        ": unknown",
        ": any",
        "Record<",
        "Array<",
    ];
    let has_type_alias = lines.iter().any(|l| {
        let t = l.trim_start();
        (t.starts_with("type ") || t.starts_with("export type ")) && t.contains('=')
    });
    if count_hits(s, &ts_only_signals) >= 1 || has_type_alias {
        return Some("TS");
    }

    let js_signals = [
        "import { ",
        "import {",
        "export const ",
        "export function ",
        "export default ",
        "const ",
        "=> {",
        "async function ",
        "console.log(",
        "defineProps",
        "computed(",
    ];
    if count_hits(s, &js_signals) >= 2
        || (s.contains("=>") && (s.contains("const ") || s.contains("let ")))
        || lines.iter().any(|l| {
            let t = l.trim_start();
            t.starts_with("export function ") || t.starts_with("export default function ")
        })
    {
        return Some("JS");
    }

    if looks_like_ruby(s, &lines) {
        return Some("RB");
    }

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

    if looks_like_toml(&lines) {
        return Some("TOML");
    }

    if !s.contains("://") && looks_like_yaml(&lines) {
        return Some("YAML");
    }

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

    // Multiline only so single-line prose is not treated as Markdown.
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

fn is_markdown_heading(line: &str) -> bool {
    let hashes = line.bytes().take_while(|&b| b == b'#').count();
    (1..=6).contains(&hashes)
        && line.as_bytes().get(hashes) == Some(&b' ')
        && !line[hashes + 1..].trim().is_empty()
}

fn looks_like_partial_json(s: &str) -> bool {
    let rest = if let Some(after_brace) = s.strip_prefix('{') {
        after_brace.trim_start()
    } else if let Some(after_bracket) = s.strip_prefix('[') {
        let inner = after_bracket.trim_start();
        let Some(after_brace) = inner.strip_prefix('{') else {
            return false;
        };
        after_brace.trim_start()
    } else {
        return false;
    };

    let Some(after_quote) = rest.strip_prefix('"') else {
        return false;
    };
    let Some(close_quote) = after_quote.find(['"', '\n']) else {
        return false;
    };
    if after_quote.as_bytes()[close_quote] == b'\n' || close_quote == 0 {
        return false;
    }
    after_quote[close_quote + 1..].trim_start().starts_with(':')
}

fn looks_like_ruby(s: &str, lines: &[&str]) -> bool {
    let has_def_end = lines.iter().any(|l| l.trim_start().starts_with("def "))
        && !lines
            .iter()
            .any(|l| l.trim_start().starts_with("def ") && l.trim_end().ends_with(':'))
        && lines.iter().any(|l| l.trim() == "end");
    let has_require = lines.iter().any(|l| {
        let t = l.trim_start();
        t.starts_with("require ") || t.starts_with("require_relative ")
    });
    let has_puts = lines.iter().any(|l| l.trim_start().starts_with("puts "));
    let has_block = s.contains(" do |") && s.contains('|');
    has_def_end || has_require || has_puts || has_block
}

fn looks_like_toml(lines: &[&str]) -> bool {
    let has_section = lines.iter().any(|l| {
        let t = l.trim();
        t.len() >= 3
            && t.starts_with('[')
            && t.ends_with(']')
            && t[1..t.len() - 1]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    });
    let has_kv = lines.iter().any(|l| {
        let t = l.trim();
        let Some((key, _val)) = t.split_once('=') else {
            return false;
        };
        let key = key.trim();
        !key.is_empty()
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    });
    has_section && has_kv
}

fn looks_like_yaml(lines: &[&str]) -> bool {
    let yaml_count = lines
        .iter()
        .filter(|l| {
            let t = l.trim_start();
            let Some((key, rest)) = t.split_once(':') else {
                return false;
            };
            let first_ok = key
                .bytes()
                .next()
                .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_');
            let key_ok = first_ok
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'));
            key_ok && (rest.is_empty() || rest.starts_with(' '))
        })
        .count();
    yaml_count >= 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_colors() {
        for sample in [
            "#fff",
            "#141413",
            "#d97706cc",
            "rgb(20, 20, 19)",
            "hsl(32 95% 44%)",
        ] {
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
        assert_eq!(
            classify_text("https://example.com is a site").kind,
            ClipKind::Text
        );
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
            classify_text("SELECT id, preview FROM clips WHERE pinned = 1;")
                .language
                .as_deref(),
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
            classify_text("def greet(name):\n    print(name)")
                .language
                .as_deref(),
            Some("PY")
        );
        assert_eq!(
            classify_text("def greet(name)\n  puts \"hi #{name}\"\nend")
                .language
                .as_deref(),
            Some("RB")
        );
        assert_eq!(
            classify_text("require \"json\"\nitems.each do |item|\n  puts item\nend")
                .language
                .as_deref(),
            Some("RB")
        );
        assert_eq!(
            classify_text("const add = (a, b) => a + b")
                .language
                .as_deref(),
            Some("JS")
        );
        assert_eq!(
            classify_text("export function run() {\n  return 1\n}")
                .language
                .as_deref(),
            Some("JS")
        );
        assert_eq!(
            classify_text("export interface Clip {\n  id: string\n}")
                .language
                .as_deref(),
            Some("TS")
        );
        assert_eq!(
            classify_text("type Mode = \"auto\" | \"json\"")
                .language
                .as_deref(),
            Some("TS")
        );
        assert_eq!(
            classify_text("name: tote\nversion: 0.1.0\nprivate: true")
                .language
                .as_deref(),
            Some("YAML")
        );
        assert_eq!(
            classify_text("[package]\nname = \"tote\"\nversion = \"0.1.0\"")
                .language
                .as_deref(),
            Some("TOML")
        );
        assert_eq!(
            classify_text("{\n  \"name\": \"tote\",\n  \"items\": [")
                .language
                .as_deref(),
            Some("JSON")
        );
        assert_eq!(
            classify_text("```json\n{\"a\": 1}\n```")
                .language
                .as_deref(),
            Some("MD")
        );
        assert_eq!(
            classify_text("# Notes\n\n- Check the build\n\n```python\ndef x(): pass\n```")
                .language
                .as_deref(),
            Some("MD")
        );
        assert_eq!(
            classify_text("docker compose up -d --build")
                .language
                .as_deref(),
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
            classify_text("# Notes\n- Item one\n- Item two")
                .language
                .as_deref(),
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

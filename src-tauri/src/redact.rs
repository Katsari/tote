use std::sync::LazyLock;

use regex::{Captures, Regex, RegexBuilder};
use serde::Deserialize;

const REDACTION_RULES_JSON: &str = include_str!("../../shared/redaction-rules.json");

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedactionResult {
    pub output: String,
    pub count: usize,
    pub categories: Vec<&'static str>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkipCondition {
    group: usize,
    prefix: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRedactionRule {
    category: String,
    pattern: String,
    flags: String,
    replacement: String,
    #[serde(default)]
    skip_if_group_starts_with: Option<SkipCondition>,
}

struct CompiledRule {
    category: String,
    regex: Regex,
    replacement: String,
    skip_if_group_starts_with: Option<SkipCondition>,
}

static REDACTION_RULES: LazyLock<Vec<CompiledRule>> = LazyLock::new(|| {
    let raw_rules: Vec<RawRedactionRule> =
        serde_json::from_str(REDACTION_RULES_JSON).expect("valid shared redaction-rules.json");

    raw_rules
        .into_iter()
        .map(|raw| {
            let regex = RegexBuilder::new(&raw.pattern)
                .case_insensitive(raw.flags.contains('i'))
                .dot_matches_new_line(raw.flags.contains('s'))
                .multi_line(raw.flags.contains('m'))
                .build()
                .unwrap_or_else(|err| {
                    panic!("invalid redaction regex for {}: {err}", raw.category)
                });
            CompiledRule {
                category: raw.category,
                regex,
                replacement: raw.replacement,
                skip_if_group_starts_with: raw.skip_if_group_starts_with,
            }
        })
        .collect()
});

fn add_category(categories: &mut Vec<&'static str>, cat: &'static str) {
    if !categories.contains(&cat) {
        categories.push(cat);
    }
}

/// Deterministic secret and PII redaction driven by `shared/redaction-rules.json`.
/// Used on all text returned across the local MCP boundary.
pub fn redact_secrets(input: &str) -> RedactionResult {
    let mut output = input.to_string();
    let mut count = 0usize;
    let mut categories = Vec::new();

    for rule in REDACTION_RULES.iter() {
        if !rule.regex.is_match(&output) {
            continue;
        }
        let mut matched_rule = false;
        output = rule
            .regex
            .replace_all(&output, |caps: &Captures<'_>| {
                if let Some(ref skip) = rule.skip_if_group_starts_with {
                    if let Some(val) = caps.get(skip.group) {
                        if val.as_str().starts_with(&skip.prefix) {
                            return caps[0].to_string();
                        }
                    }
                }
                count += 1;
                matched_rule = true;
                let mut expanded = String::new();
                caps.expand(&rule.replacement, &mut expanded);
                expanded
            })
            .into_owned();
        if matched_rule {
            add_category(&mut categories, rule.category.as_str());
        }
    }

    RedactionResult {
        output,
        count,
        categories,
    }
}

pub fn redact_text(input: &str) -> String {
    redact_secrets(input).output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_all_shared_rule_categories_with_expected_parity_output() {
        // Mirrors the parity fixture in `tests/transforms.test.ts`.
        let sample = concat!(
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAK\n-----END RSA PRIVATE KEY-----\n",
            "Authorization: Bearer abcdef1234567890xyz\n",
            "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345\n",
            "openai_key=sk-proj-demo1234567890abcdef123456\n",
            "db=postgres://admin:supersecret99@10.0.4.18:5432/tote\n",
            "app_password=\"hunter222\"\n",
            "contact=ops@example.com\n",
            "existing api_key=[API_KEY redacted]",
        );
        let expected = concat!(
            "[PRIVATE_KEY redacted]\n",
            "Authorization: Bearer [BEARER_TOKEN redacted]\n",
            "jwt=[JWT redacted]\n",
            "openai_key=[API_KEY redacted]\n",
            "db=postgres://admin:[URL_PASSWORD redacted]@[IP redacted]:5432/tote\n",
            "app_password=\"[SECRET redacted]\"\n",
            "contact=[EMAIL redacted]\n",
            "existing api_key=[API_KEY redacted]",
        );

        let res = redact_secrets(sample);
        assert_eq!(res.output, expected);
        assert_eq!(res.count, 8);
        assert_eq!(
            res.categories,
            vec![
                "PRIVATE_KEY",
                "BEARER_TOKEN",
                "JWT",
                "API_KEY",
                "URL_PASSWORD",
                "SECRET",
                "EMAIL",
                "IP",
            ]
        );
    }

    #[test]
    fn preserves_plain_text_and_already_redacted_placeholders() {
        let clean = "api_key=[API_KEY redacted] and hello world";
        let res = redact_secrets(clean);
        assert_eq!(res.output, clean);
        assert_eq!(res.count, 0);
        assert!(res.categories.is_empty());
    }
}

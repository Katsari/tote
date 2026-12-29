use std::sync::LazyLock;

use regex::{Captures, Regex, RegexBuilder};
use serde::Deserialize;

const REDACTION_RULES_JSON: &str = include_str!("../../../../shared/redaction-rules.json");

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
    #[serde(default)]
    prefixes: Vec<String>,
}

impl SkipCondition {
    fn should_skip(&self, val: &str) -> bool {
        self.prefixes.iter().any(|p| val.starts_with(p.as_str()))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRedactionRule {
    category: String,
    pattern: String,
    flags: String,
    replacement: String,
    #[serde(default)]
    skip_if_group: Option<SkipCondition>,
}

struct CompiledRule {
    category: String,
    regex: Regex,
    replacement: String,
    skip_if_group: Option<SkipCondition>,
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
                skip_if_group: raw.skip_if_group,
            }
        })
        .collect()
});

fn add_category(categories: &mut Vec<&'static str>, cat: &'static str) {
    if !categories.contains(&cat) {
        categories.push(cat);
    }
}

/// Deterministic credential redaction driven by `shared/redaction-rules.json`.
/// Used on all text returned across the local MCP boundary and diagnostic logs.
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
                if let Some(ref skip) = rule.skip_if_group
                    && let Some(val) = caps.get(skip.group)
                    && skip.should_skip(val.as_str())
                {
                    return caps[0].to_string();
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
            "Authorization: Basic dXNlcjpzdXBlcnNlY3JldA==\n",
            "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345\n",
            "openai_key=sk-proj-demo1234567890abcdef123456\n",
            "db=postgres://admin:supersecret99@10.0.4.18:5432/tote\n",
            "APP_PASSWORD=\"hunter222\"\n",
            "contact=ops@example.com\n",
            "repo=git@github.com:Katsari/tote.git\n",
            "local=http://127.0.0.1:5432 v19.0.1.0\n",
            "API_KEY=[API_KEY redacted]",
        );
        let expected = concat!(
            "[PRIVATE_KEY redacted]\n",
            "Authorization: Bearer [BEARER_TOKEN redacted]\n",
            "Authorization: Basic [BASIC_AUTH redacted]\n",
            "jwt=[JWT redacted]\n",
            "openai_key=[API_KEY redacted]\n",
            "db=postgres://admin:[URL_PASSWORD redacted]@10.0.4.18:5432/tote\n",
            "APP_PASSWORD=\"[SECRET redacted]\"\n",
            "contact=ops@example.com\n",
            "repo=git@github.com:Katsari/tote.git\n",
            "local=http://127.0.0.1:5432 v19.0.1.0\n",
            "API_KEY=[API_KEY redacted]",
        );

        let res = redact_secrets(sample);
        assert_eq!(res.output, expected);
        assert_eq!(res.count, 7);
        assert_eq!(
            res.categories,
            vec![
                "PRIVATE_KEY",
                "BEARER_TOKEN",
                "BASIC_AUTH",
                "JWT",
                "API_KEY",
                "URL_PASSWORD",
                "SECRET",
            ]
        );
    }

    #[test]
    fn covers_common_developer_secrets_without_redacting_code_or_urls() {
        let secrets = [
            "hf_AbCdEfGhIjKlMnOpQrStUvWxYz",
            "gsk_AbCdEfGhIjKlMnOpQrStUvWxYz",
            "r8_AbCdEfGhIjKlMnOpQrStUvWxYz",
            "rpa_AbCdEfGhIjKlMnOpQrStUvWxYz",
            "pplx-AbCdEfGhIjKlMnOpQrStUvWxYz",
            "xai-AbCdEfGhIjKlMnOpQrStUvWxYz",
            "ASIA1234567890ABCDEF",
            "whsec_1234567890abcdef123456",
            "tskey-auth-k1234567890abcdef1234",
            "pypi-AgEI1234567890abcdefghijklm",
            "dckr_pat_1234567890abcdefghijklm",
            "cfut_1234567890abcdefghijklm",
            "sbp_0123456789abcdef0123456789abcdef",
            "SG.abcdefghijklmnop.qrstuvwxyz123456",
            "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
            "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "export CLOUDFLARE_API_TOKEN=\"cf-real-token-value-99\"",
            "  DB_PASSWORD=supersecret99",
            "\texport API_KEY=\"sk-real-indented-key-99\"",
            "DB_PASSWORD=supersecret99",
        ];
        for s in secrets {
            let res = redact_secrets(s);
            assert!(
                res.count >= 1,
                "expected secret to be redacted: {s} -> {}",
                res.output
            );
            // Idempotent on second pass.
            let second = redact_secrets(&res.output);
            assert_eq!(second.output, res.output);
            assert_eq!(second.count, 0);
        }

        let safe = [
            "password: string",
            "const password = req.body.password",
            "api_key = get_api_key()",
            "secret: z.string()",
            "api_key: Option<String>",
            "api_key = os.getenv(\"OPENAI_API_KEY\")",
            "jwt_secret = process.env.JWT_SECRET",
            "GITHUB_TOKEN=$GITHUB_TOKEN",
            "OPENAI_API_KEY=<your-key-here>",
            "TOKEN_URL=https://oauth2.googleapis.com/token",
            "pwd=C:\\Users\\dany\\tote",
            "private_key = ~/.ssh/id_ed25519",
            "http://localhost:3000/users/alice@example.com",
            "https://registry.npmjs.org:443/@nuxt/ui",
            "Basic authentication configuration for 127.0.0.1:5432",
            "const token = \"hello_world\"",
            "pk_live_51PublicFrontendStripeKey123456",
        ];
        for text in safe {
            let res = redact_secrets(text);
            assert_eq!(
                res.output, text,
                "false positive redaction on safe text: {text} -> {}",
                res.output
            );
            assert_eq!(res.count, 0);
        }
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

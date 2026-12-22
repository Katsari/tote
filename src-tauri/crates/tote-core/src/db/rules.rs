use regex::Regex;
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{NewClip, normalize_collection_path};
use crate::error::{ToteError, ToteResult};

use super::{Db, bool_to_int, now_ms};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub match_source_app: Option<String>,
    pub match_url_domain: Option<String>,
    pub match_regex: Option<String>,
    pub target_collection: Option<String>,
    pub expire_after_minutes: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRuleInput {
    pub id: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub match_source_app: Option<String>,
    pub match_url_domain: Option<String>,
    pub match_regex: Option<String>,
    pub target_collection: Option<String>,
    pub expire_after_minutes: Option<i64>,
}

fn clean_opt(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn extract_url_host(content: &str) -> Option<String> {
    let trimmed = content.trim();
    let after_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))?;
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host = authority
        .rsplit_once('@')
        .map(|(_, h)| h)
        .unwrap_or(authority);
    let host_no_port = host.split(':').next().unwrap_or(host);
    let lower = host_no_port.trim().to_ascii_lowercase();
    if lower.is_empty() { None } else { Some(lower) }
}

impl CollectionRule {
    pub fn matches(&self, clip: &NewClip) -> bool {
        if !self.enabled {
            return false;
        }
        let has_criterion = self.match_source_app.is_some()
            || self.match_url_domain.is_some()
            || self.match_regex.is_some();
        if !has_criterion {
            return false;
        }

        if let Some(ref app_pattern) = self.match_source_app {
            let Some(ref source_app) = clip.source_app else {
                return false;
            };
            if !source_app
                .to_ascii_lowercase()
                .contains(&app_pattern.to_ascii_lowercase())
            {
                return false;
            }
        }

        if let Some(ref domain_pattern) = self.match_url_domain {
            let Some(host) = extract_url_host(&clip.content) else {
                return false;
            };
            let needle = domain_pattern.trim().to_ascii_lowercase();
            let suffix = format!(".{needle}");
            if host != needle && !host.ends_with(&suffix) {
                return false;
            }
        }

        if let Some(ref regex_pattern) = self.match_regex {
            let Ok(re) = Regex::new(regex_pattern) else {
                return false;
            };
            if !re.is_match(&clip.content) {
                return false;
            }
        }

        true
    }
}

impl Db {
    pub fn list_collection_rules(&self) -> ToteResult<Vec<CollectionRule>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, enabled, match_source_app, match_url_domain, match_regex,
                    target_collection, expire_after_minutes, created_at
             FROM collection_rules
             ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], row_to_rule)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn upsert_collection_rule(
        &self,
        input: &CollectionRuleInput,
    ) -> ToteResult<CollectionRule> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(ToteError::InvalidInput(
                "Rule name cannot be empty.".to_string(),
            ));
        }

        let match_source_app = clean_opt(input.match_source_app.as_deref());
        let match_url_domain = clean_opt(input.match_url_domain.as_deref())
            .map(|d| d.trim_start_matches('.').to_ascii_lowercase());
        let match_regex = clean_opt(input.match_regex.as_deref());
        if let Some(ref pat) = match_regex {
            Regex::new(pat).map_err(|err| {
                ToteError::InvalidInput(format!("Invalid rule regex pattern: {err}"))
            })?;
        }

        let target_collection = input
            .target_collection
            .as_deref()
            .and_then(normalize_collection_path);
        let expire_after_minutes = input.expire_after_minutes.filter(|&m| m > 0);

        if match_source_app.is_none() && match_url_domain.is_none() && match_regex.is_none() {
            return Err(ToteError::InvalidInput(
                "Add at least one match condition (app, domain, or regex).".to_string(),
            ));
        }
        if target_collection.is_none() && expire_after_minutes.is_none() {
            return Err(ToteError::InvalidInput(
                "Set a target collection or expiry time for the rule.".to_string(),
            ));
        }

        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let ts = now_ms();

        self.conn.execute(
            "INSERT INTO collection_rules (
                id, name, enabled, match_source_app, match_url_domain, match_regex,
                target_collection, expire_after_minutes, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                enabled = excluded.enabled,
                match_source_app = excluded.match_source_app,
                match_url_domain = excluded.match_url_domain,
                match_regex = excluded.match_regex,
                target_collection = excluded.target_collection,
                expire_after_minutes = excluded.expire_after_minutes",
            params![
                id,
                name,
                bool_to_int(input.enabled),
                match_source_app,
                match_url_domain,
                match_regex,
                target_collection,
                expire_after_minutes,
                ts,
            ],
        )?;

        self.conn
            .query_row(
                "SELECT id, name, enabled, match_source_app, match_url_domain, match_regex,
                        target_collection, expire_after_minutes, created_at
                 FROM collection_rules WHERE id = ?1",
                params![id],
                row_to_rule,
            )
            .optional()?
            .ok_or_else(|| ToteError::NotFound(format!("collection rule {id}")))
    }

    pub fn delete_collection_rule(&self, id: &str) -> ToteResult<bool> {
        let affected = self
            .conn
            .execute("DELETE FROM collection_rules WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    /// Evaluates enabled auto-rules in creation order and applies the first
    /// matching collection and shortest matching expiry to `clip`.
    pub fn apply_collection_rules(&self, clip: &mut NewClip, now: i64) -> ToteResult<()> {
        let rules = self.list_collection_rules()?;
        for rule in rules {
            if !rule.matches(clip) {
                continue;
            }
            if clip.collection.is_none()
                && let Some(col) = rule.target_collection
            {
                clip.collection = Some(col);
            }
            if let Some(mins) = rule.expire_after_minutes {
                let candidate = now.saturating_add(mins.saturating_mul(60_000));
                clip.expires_at = Some(match clip.expires_at {
                    Some(existing) => existing.min(candidate),
                    None => candidate,
                });
            }
        }
        Ok(())
    }
}

fn row_to_rule(row: &Row<'_>) -> rusqlite::Result<CollectionRule> {
    Ok(CollectionRule {
        id: row.get(0)?,
        name: row.get(1)?,
        enabled: row.get::<_, i64>(2)? != 0,
        match_source_app: row.get(3)?,
        match_url_domain: row.get(4)?,
        match_regex: row.get(5)?,
        target_collection: row.get(6)?,
        expire_after_minutes: row.get(7)?,
        created_at: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_rules_match_source_app_domain_and_regex_and_apply_expiry() {
        let db = Db::open_in_memory().unwrap();
        let pr_rule = db
            .upsert_collection_rule(&CollectionRuleInput {
                id: None,
                name: "GitHub PRs".to_string(),
                enabled: true,
                match_source_app: None,
                match_url_domain: Some("github.com".to_string()),
                match_regex: Some(r"/pull/\d+".to_string()),
                target_collection: Some("Work/PRs".to_string()),
                expire_after_minutes: None,
            })
            .unwrap();
        assert_eq!(pr_rule.target_collection.as_deref(), Some("Work/PRs"));

        db.upsert_collection_rule(&CollectionRuleInput {
            id: None,
            name: "Short terminal clips".to_string(),
            enabled: true,
            match_source_app: Some("Ghostty".to_string()),
            match_url_domain: None,
            match_regex: None,
            target_collection: None,
            expire_after_minutes: Some(30),
        })
        .unwrap();

        let now = 1_700_000_000_000i64;
        let mut pr_clip = NewClip::from_text(
            "https://github.com/Katsari/tote/pull/42".to_string(),
            Some("Firefox".to_string()),
            now,
        );
        db.apply_collection_rules(&mut pr_clip, now).unwrap();
        assert_eq!(pr_clip.collection.as_deref(), Some("Work/PRs"));
        assert_eq!(pr_clip.expires_at, None);

        let mut term_clip = NewClip::from_text(
            "kubectl get pods".to_string(),
            Some("Ghostty".to_string()),
            now,
        );
        db.apply_collection_rules(&mut term_clip, now).unwrap();
        assert_eq!(term_clip.expires_at, Some(now + 30 * 60_000));
    }
}

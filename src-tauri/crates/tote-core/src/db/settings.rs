use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension, params};

use crate::config::{DEFAULT_HISTORY_LIMIT, setting_keys};
use crate::error::ToteResult;

use super::Db;
use super::clips::normalize_collection_path;

impl Db {
    pub fn list_all_settings(&self) -> ToteResult<HashMap<String, String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM settings ORDER BY key ASC")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut map = HashMap::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(k, v);
        }
        Ok(map)
    }

    pub fn get_setting(&self, key: &str) -> ToteResult<Option<String>> {
        let val = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(val)
    }

    pub fn get_bool_setting(&self, key: &str) -> bool {
        self.get_setting(key)
            .ok()
            .flatten()
            .is_some_and(|v| v.eq_ignore_ascii_case("true"))
    }

    pub fn get_history_limit(&self) -> usize {
        self.get_setting(setting_keys::HISTORY_LIMIT)
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_HISTORY_LIMIT)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> ToteResult<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> ToteResult<bool> {
        let affected = self
            .conn
            .execute("DELETE FROM settings WHERE key = ?1", params![key])?;
        Ok(affected > 0)
    }

    pub fn take_setting_if_eq(&self, key: &str, expected: &str) -> ToteResult<bool> {
        let affected = self.conn.execute(
            "DELETE FROM settings WHERE key = ?1 AND value = ?2",
            params![key, expected],
        )?;
        Ok(affected > 0)
    }

    pub fn get_collection_order(&self) -> ToteResult<Vec<String>> {
        let Some(raw) = self.get_setting(setting_keys::COLLECTION_ORDER)? else {
            return Ok(Vec::new());
        };
        let parsed: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
        Ok(normalize_collection_order(&parsed))
    }

    pub fn set_collection_order(&self, order: &[String]) -> ToteResult<Vec<String>> {
        let normalized = normalize_collection_order(order);
        if normalized.is_empty() {
            self.delete_setting(setting_keys::COLLECTION_ORDER)?;
            return Ok(normalized);
        }
        let encoded = serde_json::to_string(&normalized)
            .map_err(|err| crate::error::ToteError::InvalidInput(err.to_string()))?;
        self.set_setting(setting_keys::COLLECTION_ORDER, &encoded)?;
        Ok(normalized)
    }
}

fn normalize_collection_order(order: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in order {
        let Some(clean) = normalize_collection_path(raw) else {
            continue;
        };
        let key = clean.to_lowercase();
        if seen.insert(key) {
            out.push(clean);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::setting_keys;

    #[test]
    fn settings_crud_and_bool_helper() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.get_setting(setting_keys::IGNORED_APPS).unwrap(), None);
        db.set_setting(setting_keys::IGNORED_APPS, "keepass,1password")
            .unwrap();
        assert_eq!(
            db.get_setting(setting_keys::IGNORED_APPS)
                .unwrap()
                .as_deref(),
            Some("keepass,1password")
        );

        assert!(!db.get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST));
        db.set_setting(setting_keys::MCP_ALLOW_READ_LATEST, "TRUE")
            .unwrap();
        assert!(db.get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST));
        db.delete_setting(setting_keys::MCP_ALLOW_READ_LATEST)
            .unwrap();
        assert!(!db.get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST));

        assert!(!db.get_bool_setting(setting_keys::CLICK_TO_COPY));
        db.set_setting(setting_keys::CLICK_TO_COPY, "true").unwrap();
        assert!(db.get_bool_setting(setting_keys::CLICK_TO_COPY));
    }

    #[test]
    fn collection_order_normalizes_dedupes_and_resets() {
        let db = Db::open_in_memory().unwrap();
        assert!(db.get_collection_order().unwrap().is_empty());

        let saved = db
            .set_collection_order(&[
                " Work / Client B ".into(),
                "work/client b".into(),
                "   /  ".into(),
                "SQL".into(),
                "Work/Client A".into(),
            ])
            .unwrap();
        assert_eq!(saved, vec!["Work/Client B", "SQL", "Work/Client A"]);
        assert_eq!(db.get_collection_order().unwrap(), saved);

        let cleared = db.set_collection_order(&[]).unwrap();
        assert!(cleared.is_empty());
        assert!(db.get_collection_order().unwrap().is_empty());
    }
}

use rusqlite::{OptionalExtension, params};

use crate::config::{DEFAULT_HISTORY_LIMIT, setting_keys};
use crate::error::ToteResult;

use super::Db;

impl Db {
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
}

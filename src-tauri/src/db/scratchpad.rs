use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{ToteError, ToteResult};

use super::{Db, bool_to_int, now_ms};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scratchpad {
    pub id: String,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

pub(super) fn seed_scratchpads(conn: &Connection) -> ToteResult<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM scratchpads", [], |r| r.get(0))?;
    if count > 0 {
        return Ok(());
    }

    let now = now_ms();
    let defaults = [("Notes", 1i64), ("Draft", 0i64), ("Scratch", 0i64)];
    for (idx, (title, pinned)) in defaults.iter().enumerate() {
        let ts = now + idx as i64;
        conn.execute(
            "INSERT INTO scratchpads (id, title, content, pinned, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![Uuid::new_v4().to_string(), title, "", pinned, ts, ts],
        )?;
    }
    Ok(())
}

impl Db {
    pub fn list_scratchpads(&self) -> ToteResult<Vec<Scratchpad>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, content, pinned, created_at, updated_at
             FROM scratchpads
             WHERE archived = 0
             ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], row_to_scratchpad)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn get_scratchpad_by_title(&self, title: &str) -> ToteResult<Option<Scratchpad>> {
        let clean = title.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        let pad = self
            .conn
            .query_row(
                "SELECT id, title, content, pinned, created_at, updated_at
                 FROM scratchpads
                 WHERE archived = 0 AND LOWER(title) = LOWER(?1)
                 ORDER BY updated_at DESC
                 LIMIT 1",
                params![clean],
                row_to_scratchpad,
            )
            .optional()?;
        Ok(pad)
    }

    pub fn create_scratchpad(&self, title: &str) -> ToteResult<Scratchpad> {
        let clean = title.trim();
        let final_title = if clean.is_empty() { "Untitled" } else { clean };
        let id = Uuid::new_v4().to_string();
        let ts = now_ms();
        self.conn.execute(
            "INSERT INTO scratchpads (id, title, content, pinned, created_at, updated_at)
             VALUES (?1, ?2, '', 0, ?3, ?4)",
            params![id, final_title, ts, ts],
        )?;
        self.get_scratchpad(&id)?
            .ok_or_else(|| ToteError::NotFound(format!("scratchpad {id}")))
    }

    pub fn save_scratchpad(
        &self,
        id: &str,
        title: Option<&str>,
        content: &str,
        pinned: Option<bool>,
    ) -> ToteResult<Scratchpad> {
        let clean_title = title.map(str::trim).filter(|s| !s.is_empty());
        let affected = self.conn.execute(
            "UPDATE scratchpads
             SET title = COALESCE(?1, title),
                 content = ?2,
                 pinned = COALESCE(?3, pinned),
                 updated_at = ?4
             WHERE id = ?5",
            params![
                clean_title,
                content,
                pinned.map(bool_to_int),
                now_ms(),
                id
            ],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("scratchpad {id}")));
        }
        self.get_scratchpad(id)?
            .ok_or_else(|| ToteError::NotFound(format!("scratchpad {id}")))
    }

    pub fn delete_scratchpad(&self, id: &str) -> ToteResult<bool> {
        let affected = self
            .conn
            .execute("DELETE FROM scratchpads WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    fn get_scratchpad(&self, id: &str) -> ToteResult<Option<Scratchpad>> {
        let pad = self
            .conn
            .query_row(
                "SELECT id, title, content, pinned, created_at, updated_at
                 FROM scratchpads WHERE id = ?1",
                params![id],
                row_to_scratchpad,
            )
            .optional()?;
        Ok(pad)
    }
}

fn row_to_scratchpad(row: &Row<'_>) -> rusqlite::Result<Scratchpad> {
    Ok(Scratchpad {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        pinned: row.get::<_, i64>(3)? != 0,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_three_scratchpads_on_first_run() {
        let db = Db::open_in_memory().unwrap();
        let pads = db.list_scratchpads().unwrap();
        assert_eq!(pads.len(), 3);
        assert_eq!(pads[0].title, "Notes");
        assert!(pads[0].pinned);
        assert_eq!(pads[1].title, "Draft");
        assert_eq!(pads[2].title, "Scratch");
    }

    #[test]
    fn scratchpad_crud() {
        let db = Db::open_in_memory().unwrap();
        let created = db.create_scratchpad("Bug #412").unwrap();
        let saved = db
            .save_scratchpad(
                &created.id,
                Some("Bug #412 (fixed)"),
                "details here",
                Some(true),
            )
            .unwrap();
        assert_eq!(saved.title, "Bug #412 (fixed)");
        assert_eq!(saved.content, "details here");
        assert!(saved.pinned);
        assert!(db.delete_scratchpad(&created.id).unwrap());
    }
}

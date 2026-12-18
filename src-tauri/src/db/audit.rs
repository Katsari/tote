use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::classifier::hash_bytes;
use crate::error::{ToteError, ToteResult};

use super::{Db, bool_to_int, now_ms};

const AUDIT_GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClient {
    pub id: String,
    pub name: String,
    pub approved: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditEntry {
    pub id: String,
    pub timestamp: i64,
    pub client_name: String,
    pub tool_name: String,
    pub outcome: String,
    pub clip_count: i64,
    pub reason: Option<String>,
    pub prev_hash: String,
    pub entry_hash: String,
}

impl Db {
    pub fn list_mcp_clients(&self) -> ToteResult<Vec<McpClient>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, approved, created_at
             FROM mcp_clients
             ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_mcp_client)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn get_mcp_client_by_name(&self, name: &str) -> ToteResult<Option<McpClient>> {
        let clean = name.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        let client = self
            .conn
            .query_row(
                "SELECT id, name, approved, created_at
                 FROM mcp_clients
                 WHERE LOWER(name) = LOWER(?1)
                 LIMIT 1",
                params![clean],
                row_to_mcp_client,
            )
            .optional()?;
        Ok(client)
    }

    pub fn upsert_mcp_client(&self, name: &str) -> ToteResult<McpClient> {
        let clean = name.trim();
        let final_name = if clean.is_empty() { "unknown" } else { clean };
        if let Some(existing) = self.get_mcp_client_by_name(final_name)? {
            return Ok(existing);
        }
        let id = Uuid::new_v4().to_string();
        let ts = now_ms();
        self.conn.execute(
            "INSERT INTO mcp_clients (id, name, approved, created_at)
             VALUES (?1, ?2, 0, ?3)",
            params![id, final_name, ts],
        )?;
        Ok(McpClient {
            id,
            name: final_name.to_string(),
            approved: false,
            created_at: ts,
        })
    }

    pub fn set_mcp_client_approved(&self, id: &str, approved: bool) -> ToteResult<McpClient> {
        let affected = self.conn.execute(
            "UPDATE mcp_clients SET approved = ?1 WHERE id = ?2",
            params![bool_to_int(approved), id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("mcp client {id}")));
        }
        self.conn
            .query_row(
                "SELECT id, name, approved, created_at FROM mcp_clients WHERE id = ?1",
                params![id],
                row_to_mcp_client,
            )
            .optional()?
            .ok_or_else(|| ToteError::NotFound(format!("mcp client {id}")))
    }

    pub fn append_mcp_audit(
        &self,
        client_name: &str,
        tool_name: &str,
        outcome: &str,
        clip_count: i64,
        reason: Option<&str>,
    ) -> ToteResult<McpAuditEntry> {
        let prev_hash: String = self
            .conn
            .query_row(
                "SELECT entry_hash FROM mcp_audit_log ORDER BY rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| AUDIT_GENESIS_HASH.to_string());

        let id = Uuid::new_v4().to_string();
        let timestamp = now_ms();
        let reason_owned = reason.map(ToString::to_string);
        let entry_hash = compute_audit_hash(
            &id,
            timestamp,
            client_name,
            tool_name,
            outcome,
            clip_count,
            reason,
            &prev_hash,
        );

        self.conn.execute(
            "INSERT INTO mcp_audit_log (
                id, timestamp, client_name, tool_name, outcome, clip_count, reason, prev_hash, entry_hash
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                timestamp,
                client_name,
                tool_name,
                outcome,
                clip_count,
                reason_owned,
                prev_hash,
                entry_hash,
            ],
        )?;

        Ok(McpAuditEntry {
            id,
            timestamp,
            client_name: client_name.to_string(),
            tool_name: tool_name.to_string(),
            outcome: outcome.to_string(),
            clip_count,
            reason: reason_owned,
            prev_hash,
            entry_hash,
        })
    }

    pub fn list_mcp_audit_log(&self, limit: i64) -> ToteResult<Vec<McpAuditEntry>> {
        let clamped = limit.clamp(1, 500);
        let mut stmt = self.conn.prepare(
            "SELECT id, timestamp, client_name, tool_name, outcome, clip_count, reason, prev_hash, entry_hash
             FROM mcp_audit_log
             ORDER BY rowid DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![clamped], row_to_audit_entry)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn verify_mcp_audit_chain(&self) -> ToteResult<bool> {
        let mut stmt = self.conn.prepare(
            "SELECT id, timestamp, client_name, tool_name, outcome, clip_count, reason, prev_hash, entry_hash
             FROM mcp_audit_log
             ORDER BY rowid ASC",
        )?;
        let rows = stmt.query_map([], row_to_audit_entry)?;
        let mut expected_prev = AUDIT_GENESIS_HASH.to_string();
        for row in rows {
            let entry = row?;
            if entry.prev_hash != expected_prev {
                return Ok(false);
            }
            let recomputed = compute_audit_hash(
                &entry.id,
                entry.timestamp,
                &entry.client_name,
                &entry.tool_name,
                &entry.outcome,
                entry.clip_count,
                entry.reason.as_deref(),
                &entry.prev_hash,
            );
            if recomputed != entry.entry_hash {
                return Ok(false);
            }
            expected_prev = entry.entry_hash;
        }
        Ok(true)
    }
}

fn row_to_mcp_client(row: &Row<'_>) -> rusqlite::Result<McpClient> {
    Ok(McpClient {
        id: row.get(0)?,
        name: row.get(1)?,
        approved: row.get::<_, i64>(2)? != 0,
        created_at: row.get(3)?,
    })
}

fn row_to_audit_entry(row: &Row<'_>) -> rusqlite::Result<McpAuditEntry> {
    Ok(McpAuditEntry {
        id: row.get(0)?,
        timestamp: row.get(1)?,
        client_name: row.get(2)?,
        tool_name: row.get(3)?,
        outcome: row.get(4)?,
        clip_count: row.get(5)?,
        reason: row.get(6)?,
        prev_hash: row.get(7)?,
        entry_hash: row.get(8)?,
    })
}

#[allow(clippy::too_many_arguments)]
fn compute_audit_hash(
    id: &str,
    timestamp: i64,
    client_name: &str,
    tool_name: &str,
    outcome: &str,
    clip_count: i64,
    reason: Option<&str>,
    prev_hash: &str,
) -> String {
    let payload = format!(
        "{id}|{timestamp}|{client_name}|{tool_name}|{outcome}|{clip_count}|{}|{prev_hash}",
        reason.unwrap_or("")
    );
    hash_bytes(payload.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_chained_audit_log_detects_tampering() {
        let db = Db::open_in_memory().unwrap();
        assert!(db.verify_mcp_audit_chain().unwrap());

        let e1 = db
            .append_mcp_audit("Claude Code", "tote_get_pinned", "success", 2, None)
            .unwrap();
        let e2 = db
            .append_mcp_audit(
                "Claude Code",
                "tote_read_latest",
                "denied",
                0,
                Some("disabled"),
            )
            .unwrap();
        assert_eq!(e1.prev_hash, AUDIT_GENESIS_HASH);
        assert_eq!(e2.prev_hash, e1.entry_hash);
        assert!(db.verify_mcp_audit_chain().unwrap());

        db.conn
            .execute(
                "UPDATE mcp_audit_log SET outcome = 'denied' WHERE id = ?1",
                params![e1.id],
            )
            .unwrap();
        assert!(!db.verify_mcp_audit_chain().unwrap());
    }
}

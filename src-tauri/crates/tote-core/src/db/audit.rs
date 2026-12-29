use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::classifier::hash_bytes;
use crate::db::{collection_matches_prefix, normalize_collection_path};
use crate::error::{ToteError, ToteResult};

use super::{Db, bool_to_int, now_ms};

const AUDIT_GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

const MCP_CLIENT_COLUMNS: &str =
    "id, name, approved, can_read, can_push, can_write_scratchpad, allowed_collections, created_at";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientPermissions {
    pub can_read: bool,
    pub can_push: bool,
    pub can_write_scratchpad: bool,
    pub allowed_collections: Option<Vec<String>>,
}

impl Default for McpClientPermissions {
    fn default() -> Self {
        Self {
            can_read: true,
            can_push: true,
            can_write_scratchpad: true,
            allowed_collections: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClient {
    pub id: String,
    pub name: String,
    pub approved: bool,
    pub can_read: bool,
    pub can_push: bool,
    pub can_write_scratchpad: bool,
    pub allowed_collections: Option<Vec<String>>,
    pub created_at: i64,
}

impl McpClient {
    pub fn allows_collection(&self, collection: Option<&str>) -> bool {
        let Some(ref allowed) = self.allowed_collections else {
            return true;
        };
        allowed
            .iter()
            .any(|entry| collection_matches_prefix(collection, entry))
    }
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

fn normalize_allowed_collections(raw: Option<&[String]>) -> Option<Vec<String>> {
    let list = raw?;
    let mut out = Vec::new();
    for item in list {
        if let Some(norm) = normalize_collection_path(item)
            && !out
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(&norm))
        {
            out.push(norm);
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

impl Db {
    pub fn list_mcp_clients(&self) -> ToteResult<Vec<McpClient>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {MCP_CLIENT_COLUMNS}
             FROM mcp_clients
             ORDER BY created_at DESC"
        ))?;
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
                &format!(
                    "SELECT {MCP_CLIENT_COLUMNS}
                     FROM mcp_clients
                     WHERE LOWER(name) = LOWER(?1)
                     LIMIT 1"
                ),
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
            "INSERT OR IGNORE INTO mcp_clients (
                id, name, approved, can_read, can_push, can_write_scratchpad, allowed_collections, created_at
             ) VALUES (?1, ?2, 0, 1, 1, 1, NULL, ?3)",
            params![id, final_name, ts],
        )?;
        self.get_mcp_client_by_name(final_name)?
            .ok_or_else(|| ToteError::NotFound(format!("mcp client {final_name}")))
    }

    pub fn set_mcp_client_approved(&self, id: &str, approved: bool) -> ToteResult<McpClient> {
        let affected = self.conn.execute(
            "UPDATE mcp_clients SET approved = ?1 WHERE id = ?2",
            params![bool_to_int(approved), id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("mcp client {id}")));
        }
        self.get_mcp_client_by_id(id)?
            .ok_or_else(|| ToteError::NotFound(format!("mcp client {id}")))
    }

    pub fn set_mcp_client_permissions(
        &self,
        id: &str,
        perms: &McpClientPermissions,
    ) -> ToteResult<McpClient> {
        let normalized = normalize_allowed_collections(perms.allowed_collections.as_deref());
        let encoded = normalized
            .as_ref()
            .and_then(|list| serde_json::to_string(list).ok());
        let affected = self.conn.execute(
            "UPDATE mcp_clients
             SET can_read = ?1,
                 can_push = ?2,
                 can_write_scratchpad = ?3,
                 allowed_collections = ?4
             WHERE id = ?5",
            params![
                bool_to_int(perms.can_read),
                bool_to_int(perms.can_push),
                bool_to_int(perms.can_write_scratchpad),
                encoded,
                id,
            ],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("mcp client {id}")));
        }
        self.get_mcp_client_by_id(id)?
            .ok_or_else(|| ToteError::NotFound(format!("mcp client {id}")))
    }

    fn get_mcp_client_by_id(&self, id: &str) -> ToteResult<Option<McpClient>> {
        let client = self
            .conn
            .query_row(
                &format!("SELECT {MCP_CLIENT_COLUMNS} FROM mcp_clients WHERE id = ?1"),
                params![id],
                row_to_mcp_client,
            )
            .optional()?;
        Ok(client)
    }

    pub fn append_mcp_audit(
        &self,
        client_name: &str,
        tool_name: &str,
        outcome: &str,
        clip_count: i64,
        reason: Option<&str>,
    ) -> ToteResult<McpAuditEntry> {
        // Acquire a SQLite write lock before reading prev_hash so concurrent MCP
        // clients and the desktop app cannot fork the SHA-256 audit chain.
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        let prev_hash: String = tx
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

        tx.execute(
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
        tx.commit()?;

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
    let raw_collections: Option<String> = row.get(6)?;
    let allowed_collections = match raw_collections.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(raw) => match serde_json::from_str::<Vec<String>>(raw) {
            Ok(list) if list.is_empty() => None,
            Ok(list) => Some(list),
            // Fail closed if persisted JSON is corrupted rather than granting full access.
            Err(_) => Some(Vec::new()),
        },
    };

    Ok(McpClient {
        id: row.get(0)?,
        name: row.get(1)?,
        approved: row.get::<_, i64>(2)? != 0,
        can_read: row.get::<_, i64>(3)? != 0,
        can_push: row.get::<_, i64>(4)? != 0,
        can_write_scratchpad: row.get::<_, i64>(5)? != 0,
        allowed_collections,
        created_at: row.get(7)?,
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

    #[test]
    fn client_permissions_update_and_filter_collections_hierarchically() {
        let db = Db::open_in_memory().unwrap();
        let client = db.upsert_mcp_client("Cursor").unwrap();
        assert!(client.can_read && client.can_push && client.can_write_scratchpad);
        assert!(client.allows_collection(None));

        let updated = db
            .set_mcp_client_permissions(
                &client.id,
                &McpClientPermissions {
                    can_read: true,
                    can_push: false,
                    can_write_scratchpad: false,
                    allowed_collections: Some(vec!["Work".to_string(), "SQL".to_string()]),
                },
            )
            .unwrap();
        assert!(!updated.can_push);
        assert!(!updated.can_write_scratchpad);
        assert!(updated.allows_collection(Some("Work")));
        assert!(updated.allows_collection(Some("Work/Deploy")));
        assert!(updated.allows_collection(Some("sql")));
        assert!(!updated.allows_collection(Some("Personal")));
        assert!(!updated.allows_collection(None));
    }

    #[test]
    fn upsert_mcp_client_is_case_insensitively_idempotent() {
        let db = Db::open_in_memory().unwrap();
        let first = db.upsert_mcp_client("Claude Code").unwrap();
        let second = db.upsert_mcp_client("claude code").unwrap();
        let third = db.upsert_mcp_client("  CLAUDE CODE  ").unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(first.id, third.id);
        assert_eq!(db.list_mcp_clients().unwrap().len(), 1);
    }
}

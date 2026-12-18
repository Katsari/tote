mod audit;
mod clips;
mod scratchpad;
mod settings;

use std::path::Path;

use chrono::Utc;
use rusqlite::Connection;

use crate::error::ToteResult;

pub use audit::{McpAuditEntry, McpClient};
pub use clips::{Clip, ClipFilter, ClipListItem, NewClip, normalize_collection_path};
pub use scratchpad::Scratchpad;

pub(super) const PREVIEW_MAX_CHARS: usize = 160;
pub(super) const DEFAULT_LIMIT: i64 = 200;

pub struct Db {
    pub(super) conn: Connection,
}

impl Db {
    pub fn open(path: &Path) -> ToteResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
            restrict_unix_permissions(parent, 0o700);
        }
        let conn = Connection::open(path)?;
        let db = Self { conn };
        db.configure()?;
        db.migrate()?;
        restrict_db_file_permissions(path);
        Ok(db)
    }

    pub fn open_in_memory() -> ToteResult<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self { conn };
        db.configure()?;
        db.migrate()?;
        Ok(db)
    }

    fn configure(&self) -> ToteResult<()> {
        self.conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;
        Ok(())
    }

    fn migrate(&self) -> ToteResult<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS clips (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                content TEXT NOT NULL,
                preview TEXT NOT NULL,
                language TEXT,
                image_path TEXT,
                width INTEGER,
                height INTEGER,
                byte_size INTEGER NOT NULL DEFAULT 0,
                ocr_text TEXT,
                source_app TEXT,
                content_hash TEXT NOT NULL UNIQUE,
                pinned INTEGER NOT NULL DEFAULT 0,
                collection TEXT,
                mcp_shared INTEGER NOT NULL DEFAULT 0,
                expires_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_clips_updated_at ON clips(updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_kind ON clips(kind);
            CREATE INDEX IF NOT EXISTS idx_clips_pinned ON clips(pinned);
            CREATE INDEX IF NOT EXISTS idx_clips_mcp_shared ON clips(mcp_shared);
            CREATE INDEX IF NOT EXISTS idx_clips_expires_at ON clips(expires_at);
            CREATE INDEX IF NOT EXISTS idx_clips_collection ON clips(collection);
            CREATE INDEX IF NOT EXISTS idx_clips_source_app ON clips(source_app);

            CREATE VIRTUAL TABLE IF NOT EXISTS clips_fts USING fts5(
                content,
                ocr_text,
                source_app,
                collection,
                content='clips',
                content_rowid='rowid',
                tokenize='unicode61'
            );

            CREATE TRIGGER IF NOT EXISTS clips_ai AFTER INSERT ON clips BEGIN
                INSERT INTO clips_fts(rowid, content, ocr_text, source_app, collection)
                VALUES (new.rowid, new.content, new.ocr_text, new.source_app, new.collection);
            END;

            CREATE TRIGGER IF NOT EXISTS clips_ad AFTER DELETE ON clips BEGIN
                INSERT INTO clips_fts(clips_fts, rowid, content, ocr_text, source_app, collection)
                VALUES ('delete', old.rowid, old.content, old.ocr_text, old.source_app, old.collection);
            END;

            CREATE TRIGGER IF NOT EXISTS clips_au AFTER UPDATE OF content, ocr_text, source_app, collection ON clips BEGIN
                INSERT INTO clips_fts(clips_fts, rowid, content, ocr_text, source_app, collection)
                VALUES ('delete', old.rowid, old.content, old.ocr_text, old.source_app, old.collection);
                INSERT INTO clips_fts(rowid, content, ocr_text, source_app, collection)
                VALUES (new.rowid, new.content, new.ocr_text, new.source_app, new.collection);
            END;

            CREATE TABLE IF NOT EXISTS scratchpads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mcp_clients (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                approved INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mcp_audit_log (
                id TEXT PRIMARY KEY,
                timestamp INTEGER NOT NULL,
                client_name TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                outcome TEXT NOT NULL,
                clip_count INTEGER NOT NULL DEFAULT 0,
                reason TEXT,
                prev_hash TEXT NOT NULL,
                entry_hash TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_mcp_audit_timestamp ON mcp_audit_log(timestamp DESC);

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )?;

        // Add `archived` column for existing Phase 1 databases that predate it.
        let has_archived: bool = self
            .conn
            .prepare("PRAGMA table_info(scratchpads)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .flatten()
            .any(|col| col == "archived");
        if !has_archived {
            self.conn.execute(
                "ALTER TABLE scratchpads ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        scratchpad::seed_scratchpads(&self.conn)?;
        Ok(())
    }
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub(super) fn bool_to_int(v: bool) -> i64 {
    if v { 1 } else { 0 }
}

#[cfg(unix)]
fn restrict_unix_permissions(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
fn restrict_unix_permissions(_path: &Path, _mode: u32) {}

fn restrict_db_file_permissions(db_path: &Path) {
    restrict_unix_permissions(db_path, 0o600);
    if let Some(name) = db_path.file_name().and_then(|n| n.to_str()) {
        for suffix in ["-wal", "-shm"] {
            let sidecar = db_path.with_file_name(format!("{name}{suffix}"));
            if sidecar.exists() {
                restrict_unix_permissions(&sidecar, 0o600);
            }
        }
    }
}

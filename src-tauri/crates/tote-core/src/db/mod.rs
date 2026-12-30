mod audit;
mod clips;
mod rules;
mod scratchpad;
mod settings;

use std::path::Path;

use chrono::Utc;
use rusqlite::{Connection, Transaction, TransactionBehavior};

use crate::error::ToteResult;

pub use audit::{McpAuditEntry, McpClient, McpClientPermissions};
pub use clips::{
    Clip, ClipFilter, ClipListItem, McpClipQuery, NewClip, collection_matches_prefix,
    normalize_collection_path,
};
pub use rules::{CollectionRule, CollectionRuleInput};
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
             PRAGMA busy_timeout = 5000;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -8000;
             PRAGMA mmap_size = 67108864;",
        )?;
        Ok(())
    }

    pub fn optimize(&self) -> ToteResult<()> {
        self.conn.execute_batch("PRAGMA optimize;")?;
        Ok(())
    }

    pub fn with_transaction<T>(&self, f: impl FnOnce(&Self) -> ToteResult<T>) -> ToteResult<T> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let out = f(self)?;
        tx.commit()?;
        Ok(out)
    }

    fn ensure_column(&self, table: &str, column: &str, definition: &str) -> ToteResult<()> {
        let pragma = format!("PRAGMA table_info({table})");
        let exists = self
            .conn
            .prepare(&pragma)?
            .query_map([], |r| r.get::<_, String>(1))?
            .flatten()
            .any(|col| col == column);
        if !exists {
            self.conn.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )?;
        }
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
                original_image_path TEXT,
                annotations_json TEXT,
                width INTEGER,
                height INTEGER,
                byte_size INTEGER NOT NULL DEFAULT 0,
                ocr_text TEXT,
                html_content TEXT,
                source_app TEXT,
                content_hash TEXT NOT NULL UNIQUE,
                pinned INTEGER NOT NULL DEFAULT 0,
                collection TEXT,
                mcp_shared INTEGER NOT NULL DEFAULT 0,
                expires_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            DROP INDEX IF EXISTS idx_clips_kind;
            DROP INDEX IF EXISTS idx_clips_pinned;
            DROP INDEX IF EXISTS idx_clips_mcp_shared;
            DROP INDEX IF EXISTS idx_clips_expires_at;
            DROP INDEX IF EXISTS idx_clips_source_app;
            DROP INDEX IF EXISTS idx_mcp_audit_timestamp;
            DROP INDEX IF EXISTS idx_clips_mcp_allowed;

            CREATE INDEX IF NOT EXISTS idx_clips_updated_at ON clips(updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_kind_updated ON clips(kind, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_collection ON clips(collection);
            CREATE INDEX IF NOT EXISTS idx_clips_mcp_shared_updated ON clips(mcp_shared, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_pinned_updated ON clips(pinned, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_source_app_updated ON clips(source_app, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clips_expiring
                ON clips(expires_at)
                WHERE expires_at IS NOT NULL AND pinned = 0;
            CREATE INDEX IF NOT EXISTS idx_clips_image_path
                ON clips(image_path, updated_at DESC)
                WHERE image_path IS NOT NULL AND image_path != '';
            CREATE INDEX IF NOT EXISTS idx_clips_prunable
                ON clips(pinned, mcp_shared, updated_at DESC, id DESC, image_path)
                WHERE pinned = 0 AND mcp_shared = 0 AND (collection IS NULL OR collection = '');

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
                can_read INTEGER NOT NULL DEFAULT 1,
                can_push INTEGER NOT NULL DEFAULT 1,
                can_write_scratchpad INTEGER NOT NULL DEFAULT 1,
                allowed_collections TEXT,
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

            CREATE TABLE IF NOT EXISTS collection_rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                match_source_app TEXT,
                match_url_domain TEXT,
                match_regex TEXT,
                target_collection TEXT,
                expire_after_minutes INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS collections (
                path TEXT PRIMARY KEY COLLATE NOCASE,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )?;

        self.ensure_column("clips", "html_content", "TEXT")?;
        self.ensure_column("clips", "original_image_path", "TEXT")?;
        self.ensure_column("clips", "annotations_json", "TEXT")?;
        self.ensure_column("scratchpads", "archived", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("mcp_clients", "can_read", "INTEGER NOT NULL DEFAULT 1")?;
        self.ensure_column("mcp_clients", "can_push", "INTEGER NOT NULL DEFAULT 1")?;
        self.ensure_column(
            "mcp_clients",
            "can_write_scratchpad",
            "INTEGER NOT NULL DEFAULT 1",
        )?;
        self.ensure_column("mcp_clients", "allowed_collections", "TEXT")?;

        // Deduplicate any historical case-insensitive duplicate client names (keeping the
        // earliest approved row, or earliest row overall) before enforcing uniqueness.
        self.conn.execute_batch(
            "DELETE FROM mcp_clients
             WHERE id NOT IN (
                 SELECT id FROM (
                     SELECT id,
                            ROW_NUMBER() OVER (
                                PARTITION BY LOWER(name)
                                ORDER BY approved DESC, created_at ASC, rowid ASC
                            ) AS rn
                     FROM mcp_clients
                 )
                 WHERE rn = 1
             );
             CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_clients_name_nocase
                 ON mcp_clients(LOWER(name));",
        )?;

        scratchpad::seed_scratchpads(&self.conn)?;
        clips::seed_collections(&self.conn)?;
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

pub(crate) fn restrict_private_dir(path: &Path) {
    restrict_unix_permissions(path, 0o700);
}

pub fn restrict_private_file(path: &Path) {
    restrict_unix_permissions(path, 0o600);
}

fn restrict_db_file_permissions(db_path: &Path) {
    restrict_private_file(db_path);
    if let Some(name) = db_path.file_name().and_then(|n| n.to_str()) {
        for suffix in ["-wal", "-shm"] {
            let sidecar = db_path.with_file_name(format!("{name}{suffix}"));
            if sidecar.exists() {
                restrict_private_file(&sidecar);
            }
        }
    }
}

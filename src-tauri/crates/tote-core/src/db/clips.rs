use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, params, types::Value};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::classifier::{ClipKind, OTP_TTL_MS, classify_text, hash_bytes, make_preview};
use crate::config::{DEFAULT_COLLECTIONS, setting_keys};
use crate::error::{ToteError, ToteResult};

use super::{DEFAULT_LIMIT, Db, PREVIEW_MAX_CHARS, bool_to_int, now_ms};

const CLIP_COLUMNS: &str = "id, kind, content, preview, language, image_path, width, height,
    byte_size, ocr_text, html_content, source_app, content_hash, pinned, collection,
    mcp_shared, expires_at, created_at, updated_at, original_image_path, annotations_json";

const CLIP_COLUMNS_PREFIXED: &str = "c.id, c.kind, c.content, c.preview, c.language, c.image_path,
    c.width, c.height, c.byte_size, c.ocr_text, c.html_content, c.source_app, c.content_hash, c.pinned,
    c.collection, c.mcp_shared, c.expires_at, c.created_at, c.updated_at, c.original_image_path, c.annotations_json";

/// Projection for MCP queries: omits `html_content`, `original_image_path`, and `annotations_json`
/// so MCP never exposes unredacted originals or raw editor layers.
const CLIP_MCP_COLUMNS_PREFIXED: &str =
    "c.id, c.kind, c.content, c.preview, c.language, c.image_path,
    c.width, c.height, c.byte_size, c.ocr_text, NULL, c.source_app, c.content_hash, c.pinned,
    c.collection, c.mcp_shared, c.expires_at, c.created_at, c.updated_at, NULL, NULL";

const CLIP_SUMMARY_COLUMNS_PREFIXED: &str = "c.id, c.kind,
    CASE WHEN c.kind = 'color' THEN c.content ELSE '' END,
    c.preview, c.language, c.image_path, c.width, c.height, c.byte_size,
    CASE WHEN c.kind = 'image' THEN NULLIF(substr(COALESCE(c.ocr_text, ''), 1, 120), '') ELSE NULL END,
    NULL,
    c.source_app, c.content_hash, c.pinned, c.collection, c.mcp_shared, c.expires_at,
    c.created_at, c.updated_at, c.original_image_path, NULL";

/// Row projection without `content` or `ocr_text` to keep list responses small.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipListItem {
    #[serde(flatten)]
    pub clip: Clip,
    pub summary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub kind: ClipKind,
    pub content: String,
    pub preview: String,
    pub language: Option<String>,
    pub image_path: Option<String>,
    #[serde(default)]
    pub original_image_path: Option<String>,
    #[serde(default)]
    pub annotations_json: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub byte_size: i64,
    pub ocr_text: Option<String>,
    #[serde(default)]
    pub html_content: Option<String>,
    pub source_app: Option<String>,
    pub content_hash: String,
    pub pinned: bool,
    pub collection: Option<String>,
    pub mcp_shared: bool,
    pub expires_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct NewClip {
    pub id: Option<String>,
    pub kind: ClipKind,
    pub content: String,
    pub preview: String,
    pub language: Option<String>,
    pub image_path: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub byte_size: i64,
    pub ocr_text: Option<String>,
    pub html_content: Option<String>,
    pub source_app: Option<String>,
    pub content_hash: String,
    pub pinned: bool,
    pub collection: Option<String>,
    pub mcp_shared: bool,
    pub expires_at: Option<i64>,
}

impl NewClip {
    pub fn from_text(content: String, source_app: Option<String>, now_ms: i64) -> Self {
        let class = classify_text(&content);
        let content_hash = hash_bytes(content.as_bytes());
        let byte_size = content.len() as i64;
        let preview = make_preview(&content, PREVIEW_MAX_CHARS);
        let expires_at = if class.is_otp {
            Some(now_ms + OTP_TTL_MS)
        } else {
            None
        };

        Self {
            id: None,
            kind: class.kind,
            content,
            preview,
            language: class.language,
            image_path: None,
            width: None,
            height: None,
            byte_size,
            ocr_text: None,
            html_content: None,
            source_app,
            content_hash,
            pinned: false,
            collection: None,
            mcp_shared: false,
            expires_at,
        }
    }

    pub fn with_html(mut self, html_content: Option<String>) -> Self {
        self.html_content = html_content;
        self
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipFilter {
    pub kind: Option<ClipKind>,
    pub pinned: Option<bool>,
    pub collection: Option<String>,
    pub mcp_shared: Option<bool>,
    pub source_app: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub(super) fn seed_collections(conn: &Connection) -> ToteResult<()> {
    let already_seeded: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![setting_keys::COLLECTIONS_SEEDED],
            |r| r.get(0),
        )
        .optional()?;
    if already_seeded.is_some() {
        return Ok(());
    }

    let now = now_ms();
    // Backfill collections already used on existing clips before inserting defaults.
    conn.execute(
        "INSERT OR IGNORE INTO collections (path, created_at)
         SELECT DISTINCT collection, ?1
         FROM clips
         WHERE collection IS NOT NULL AND TRIM(collection) != ''",
        params![now],
    )?;

    let existing_count: i64 =
        conn.query_row("SELECT COUNT(*) FROM collections", [], |r| r.get(0))?;
    if existing_count == 0 {
        for (idx, name) in DEFAULT_COLLECTIONS.iter().enumerate() {
            conn.execute(
                "INSERT OR IGNORE INTO collections (path, created_at) VALUES (?1, ?2)",
                params![name, now + idx as i64],
            )?;
        }
    }

    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'",
        params![setting_keys::COLLECTIONS_SEEDED],
    )?;
    Ok(())
}

#[derive(Debug, Clone, Default)]
pub struct McpClipQuery<'a> {
    pub allowed_collections: Option<&'a [String]>,
    pub collection: Option<&'a str>,
    pub kind: Option<ClipKind>,
    pub limit: i64,
}

fn append_mcp_scope_clauses(sql: &mut String, values: &mut Vec<Value>, query: &McpClipQuery<'_>) {
    if let Some(kind) = query.kind {
        values.push(Value::Text(kind.as_str().to_string()));
        sql.push_str(&format!(" AND c.kind = ?{}", values.len()));
    }
    if let Some(collection) = query.collection
        && let Some(normalized) = normalize_collection_path(collection)
    {
        let prefix = format!("{}/%", escape_like_prefix(&normalized));
        values.push(Value::Text(normalized));
        let exact_idx = values.len();
        values.push(Value::Text(prefix));
        let prefix_idx = values.len();
        sql.push_str(&format!(
            " AND (c.collection = ?{exact_idx} COLLATE NOCASE OR c.collection LIKE ?{prefix_idx} ESCAPE '\\' COLLATE NOCASE)"
        ));
    }
    if let Some(allowed) = query.allowed_collections {
        let normalized_list: Vec<String> = allowed
            .iter()
            .filter_map(|c| normalize_collection_path(c))
            .collect();
        if normalized_list.is_empty() {
            sql.push_str(" AND 0 = 1");
        } else {
            let mut branches = Vec::with_capacity(normalized_list.len());
            for col in normalized_list {
                let prefix = format!("{}/%", escape_like_prefix(&col));
                values.push(Value::Text(col));
                let exact_idx = values.len();
                values.push(Value::Text(prefix));
                let prefix_idx = values.len();
                branches.push(format!(
                    "(c.collection = ?{exact_idx} COLLATE NOCASE OR c.collection LIKE ?{prefix_idx} ESCAPE '\\' COLLATE NOCASE)"
                ));
            }
            sql.push_str(&format!(" AND ({})", branches.join(" OR ")));
        }
    }
}

fn extract_cross_platform_basename(path: &str) -> Option<&str> {
    path.rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
}

impl Db {
    fn ensure_collection_row(&self, path: &str, ts: i64) -> ToteResult<()> {
        if let Some(clean) = normalize_collection_path(path) {
            self.conn.execute(
                "INSERT OR IGNORE INTO collections (path, created_at) VALUES (?1, ?2)",
                params![clean, ts],
            )?;
        }
        Ok(())
    }

    fn fetch_clip_or_not_found(&self, id: &str) -> ToteResult<Clip> {
        self.get_clip(id)?
            .ok_or_else(|| ToteError::NotFound(format!("clip {id}")))
    }

    pub fn upsert_clip(&self, input: NewClip) -> ToteResult<Clip> {
        self.upsert_clip_at(input, now_ms())
    }

    pub fn upsert_clip_at(&self, input: NewClip, ts: i64) -> ToteResult<Clip> {
        let normalized_collection = input
            .collection
            .as_deref()
            .and_then(normalize_collection_path);
        if let Some(ref col) = normalized_collection {
            self.ensure_collection_row(col, ts)?;
        }

        let existing_id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM clips WHERE content_hash = ?1",
                params![input.content_hash],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(id) = existing_id {
            self.conn.execute(
                "UPDATE clips
                 SET updated_at = ?1,
                     expires_at = CASE WHEN expires_at IS NOT NULL THEN ?2 ELSE expires_at END,
                     source_app = CASE
                         WHEN source_app = ?9 THEN source_app
                         ELSE COALESCE(?3, source_app)
                     END,
                     mcp_shared = CASE WHEN ?4 = 1 THEN 1 ELSE mcp_shared END,
                     pinned = CASE WHEN ?5 = 1 THEN 1 ELSE pinned END,
                     collection = COALESCE(?6, collection),
                     html_content = COALESCE(?7, html_content),
                     ocr_text = COALESCE(?8, ocr_text)
                 WHERE id = ?10",
                params![
                    ts,
                    input.expires_at,
                    input.source_app,
                    bool_to_int(input.mcp_shared),
                    bool_to_int(input.pinned),
                    normalized_collection,
                    input.html_content,
                    input.ocr_text,
                    crate::config::CONTEXT_BUNDLE_SOURCE_APP,
                    id
                ],
            )?;
            return self.fetch_clip_or_not_found(&id);
        }

        let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        self.conn.execute(
            &format!(
                "INSERT INTO clips ({CLIP_COLUMNS}) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                    ?9, ?10, ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18, ?19, ?20, ?21
                 )"
            ),
            params![
                id,
                input.kind.as_str(),
                input.content,
                input.preview,
                input.language,
                input.image_path,
                input.width,
                input.height,
                input.byte_size,
                input.ocr_text,
                input.html_content,
                input.source_app,
                input.content_hash,
                bool_to_int(input.pinned),
                normalized_collection,
                bool_to_int(input.mcp_shared),
                input.expires_at,
                ts,
                ts,
                Option::<String>::None,
                Option::<String>::None,
            ],
        )?;

        self.fetch_clip_or_not_found(&id)
    }

    pub fn prune_expired(&self, now: i64) -> ToteResult<usize> {
        let deleted = self.conn.execute(
            "DELETE FROM clips WHERE expires_at IS NOT NULL AND expires_at <= ?1 AND pinned = 0",
            params![now],
        )?;
        Ok(deleted)
    }

    /// Deletes the oldest unprotected clips beyond `limit`, keeping all pinned,
    /// collected, and MCP-shared clips intact. Returns image paths of deleted
    /// image clips so the caller can remove orphaned files from disk.
    pub fn prune_excess_clips(&self, limit: usize) -> ToteResult<Vec<String>> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let offset = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, image_path, original_image_path
             FROM clips
             WHERE pinned = 0
               AND mcp_shared = 0
               AND (collection IS NULL OR collection = '')
             ORDER BY updated_at DESC, id DESC
             LIMIT -1 OFFSET ?1",
        )?;

        let rows = stmt.query_map(params![offset], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;

        let mut ids_to_delete = Vec::new();
        let mut orphaned_images = Vec::new();
        for row in rows {
            let (id, image_path, original_image_path) = row?;
            ids_to_delete.push(id);
            if let Some(path) = image_path
                && !path.trim().is_empty()
            {
                orphaned_images.push(path);
            }
            if let Some(orig) = original_image_path
                && !orig.trim().is_empty()
            {
                orphaned_images.push(orig);
            }
        }
        drop(stmt);

        if ids_to_delete.is_empty() {
            return Ok(Vec::new());
        }

        for chunk in ids_to_delete.chunks(500) {
            let placeholders = (1..=chunk.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!("DELETE FROM clips WHERE id IN ({placeholders})");
            let values: Vec<Value> = chunk.iter().cloned().map(Value::Text).collect();
            self.conn
                .execute(&sql, rusqlite::params_from_iter(values))?;
        }

        // Only return paths no longer referenced by any surviving clip (e.g., pinned/shared).
        let unreferenced = orphaned_images
            .into_iter()
            .filter(|p| !self.is_image_path_referenced(p).unwrap_or(true))
            .collect();

        Ok(unreferenced)
    }

    pub fn get_clip(&self, id: &str) -> ToteResult<Option<Clip>> {
        let clip = self
            .conn
            .query_row(
                &format!("SELECT {CLIP_COLUMNS} FROM clips WHERE id = ?1"),
                params![id],
                row_to_clip,
            )
            .optional()?;
        Ok(clip)
    }

    pub fn list_clips(&self, filter: &ClipFilter) -> ToteResult<Vec<Clip>> {
        self.list_clips_at(filter, now_ms())
    }

    pub fn list_clips_at(&self, filter: &ClipFilter, now: i64) -> ToteResult<Vec<Clip>> {
        let mut sql = format!(
            "SELECT {CLIP_COLUMNS_PREFIXED}
             FROM clips c
             WHERE (c.expires_at IS NULL OR c.expires_at > ?1 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Integer(now)];
        append_filter_clauses(&mut sql, &mut values, filter);
        append_pagination(&mut sql, &mut values, filter, "c.updated_at DESC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn search_clips(&self, query: &str, filter: &ClipFilter) -> ToteResult<Vec<Clip>> {
        self.search_clips_at(query, filter, now_ms())
    }

    pub fn search_clips_at(
        &self,
        query: &str,
        filter: &ClipFilter,
        now: i64,
    ) -> ToteResult<Vec<Clip>> {
        let fts_query = build_fts_query(query);
        if fts_query.is_empty() {
            return self.list_clips_at(filter, now);
        }

        let mut sql = format!(
            "SELECT {CLIP_COLUMNS_PREFIXED}
             FROM clips_fts f
             JOIN clips c ON c.rowid = f.rowid
             WHERE clips_fts MATCH ?1
               AND (c.expires_at IS NULL OR c.expires_at > ?2 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Text(fts_query), Value::Integer(now)];
        append_filter_clauses(&mut sql, &mut values, filter);
        append_pagination(
            &mut sql,
            &mut values,
            filter,
            "bm25(clips_fts), c.updated_at DESC",
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn list_clip_summaries(&self, filter: &ClipFilter) -> ToteResult<Vec<ClipListItem>> {
        self.list_clip_summaries_at(filter, now_ms())
    }

    pub fn list_clip_summaries_at(
        &self,
        filter: &ClipFilter,
        now: i64,
    ) -> ToteResult<Vec<ClipListItem>> {
        let mut sql = format!(
            "SELECT {CLIP_SUMMARY_COLUMNS_PREFIXED}
             FROM clips c
             WHERE (c.expires_at IS NULL OR c.expires_at > ?1 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Integer(now)];
        append_filter_clauses(&mut sql, &mut values, filter);
        append_pagination(&mut sql, &mut values, filter, "c.updated_at DESC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |row| {
            Ok(ClipListItem {
                clip: row_to_clip(row)?,
                summary: true,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn search_clip_summaries(
        &self,
        query: &str,
        filter: &ClipFilter,
    ) -> ToteResult<Vec<ClipListItem>> {
        self.search_clip_summaries_at(query, filter, now_ms())
    }

    pub fn search_clip_summaries_at(
        &self,
        query: &str,
        filter: &ClipFilter,
        now: i64,
    ) -> ToteResult<Vec<ClipListItem>> {
        let fts_query = build_fts_query(query);
        if fts_query.is_empty() {
            return self.list_clip_summaries_at(filter, now);
        }

        let mut sql = format!(
            "SELECT {CLIP_SUMMARY_COLUMNS_PREFIXED}
             FROM clips_fts f
             JOIN clips c ON c.rowid = f.rowid
             WHERE clips_fts MATCH ?1
               AND (c.expires_at IS NULL OR c.expires_at > ?2 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Text(fts_query), Value::Integer(now)];
        append_filter_clauses(&mut sql, &mut values, filter);
        append_pagination(
            &mut sql,
            &mut values,
            filter,
            "bm25(clips_fts), c.updated_at DESC",
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |row| {
            Ok(ClipListItem {
                clip: row_to_clip(row)?,
                summary: true,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn delete_clip(&self, id: &str) -> ToteResult<bool> {
        let affected = self
            .conn
            .execute("DELETE FROM clips WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn restore_clip(&self, clip: &Clip) -> ToteResult<Clip> {
        if let Some(existing) = self.get_clip(&clip.id)? {
            return Ok(existing);
        }

        // Remove any clip with the same content_hash via DELETE so FTS5 triggers stay in sync.
        self.conn.execute(
            "DELETE FROM clips WHERE content_hash = ?1",
            params![clip.content_hash],
        )?;

        self.conn.execute(
            &format!(
                "INSERT INTO clips ({CLIP_COLUMNS}) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                    ?9, ?10, ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18, ?19, ?20, ?21
                 )"
            ),
            params![
                clip.id,
                clip.kind.as_str(),
                clip.content,
                clip.preview,
                clip.language,
                clip.image_path,
                clip.width,
                clip.height,
                clip.byte_size,
                clip.ocr_text,
                clip.html_content,
                clip.source_app,
                clip.content_hash,
                bool_to_int(clip.pinned),
                clip.collection,
                bool_to_int(clip.mcp_shared),
                clip.expires_at,
                clip.created_at,
                clip.updated_at,
                clip.original_image_path,
                clip.annotations_json,
            ],
        )?;

        self.fetch_clip_or_not_found(&clip.id)
    }

    pub fn toggle_pin(&self, id: &str) -> ToteResult<Clip> {
        let affected = self.conn.execute(
            "UPDATE clips
             SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END,
                 updated_at = ?1
             WHERE id = ?2",
            params![now_ms(), id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("clip {id}")));
        }
        self.fetch_clip_or_not_found(id)
    }

    pub fn set_collection(&self, id: &str, collection: Option<&str>) -> ToteResult<Clip> {
        let normalized = collection.and_then(normalize_collection_path);
        let ts = now_ms();
        let affected = self.conn.execute(
            "UPDATE clips SET collection = ?1, updated_at = ?2 WHERE id = ?3",
            params![normalized, ts, id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("clip {id}")));
        }
        if let Some(ref col) = normalized {
            self.ensure_collection_row(col, ts)?;
        }
        self.fetch_clip_or_not_found(id)
    }

    /// Returns all non-empty image paths (rendered and unflattened originals) referenced in SQLite.
    pub fn list_referenced_image_paths(&self) -> ToteResult<std::collections::HashSet<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT image_path FROM clips WHERE image_path IS NOT NULL AND image_path != ''
             UNION
             SELECT original_image_path FROM clips WHERE original_image_path IS NOT NULL AND original_image_path != ''",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut set = std::collections::HashSet::new();
        for row in rows {
            set.insert(row?);
        }
        Ok(set)
    }

    /// Checks whether any clip row currently references `path` as either its rendered
    /// image or its preserved unflattened original (matching full path or basename).
    pub fn is_image_path_referenced(&self, path: &str) -> ToteResult<bool> {
        let filename = extract_cross_platform_basename(path).unwrap_or(path);
        let slash_suffix = format!("%/{filename}");
        let backslash_suffix = format!("%\\{filename}");
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM clips
             WHERE image_path = ?1
                OR image_path = ?2
                OR image_path LIKE ?3
                OR image_path LIKE ?4
                OR original_image_path = ?1
                OR original_image_path = ?2
                OR original_image_path LIKE ?3
                OR original_image_path LIKE ?4",
            params![path, filename, slash_suffix, backslash_suffix],
            |r| r.get(0),
        )?;
        Ok(count > 0)
    }

    /// Re-roots any image_path or original_image_path pointing outside `images_dir`
    /// when the matching filename exists inside `images_dir`.
    pub fn repair_image_paths(&self, images_dir: &Path) -> ToteResult<usize> {
        let mut updated = 0usize;
        for col in ["image_path", "original_image_path"] {
            let mut stmt = self.conn.prepare(&format!(
                "SELECT id, {col} FROM clips WHERE {col} IS NOT NULL AND {col} != ''"
            ))?;
            let rows: Vec<(String, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);

            for (id, old_path) in rows {
                let p = Path::new(&old_path);
                let has_foreign_sep = cfg!(unix) && old_path.contains('\\');
                if !has_foreign_sep && p.starts_with(images_dir) && p.is_file() {
                    continue;
                }
                let Some(file_name) = extract_cross_platform_basename(&old_path) else {
                    continue;
                };
                let candidate = images_dir.join(file_name);
                if candidate.is_file() {
                    let next_path = candidate.to_string_lossy().into_owned();
                    if next_path != old_path {
                        self.conn.execute(
                            &format!("UPDATE clips SET {col} = ?1 WHERE id = ?2"),
                            params![next_path, id],
                        )?;
                        updated += 1;
                    }
                }
            }
        }
        Ok(updated)
    }

    pub fn toggle_mcp_shared(&self, id: &str) -> ToteResult<Clip> {
        let affected = self.conn.execute(
            "UPDATE clips
             SET mcp_shared = CASE WHEN mcp_shared = 0 THEN 1 ELSE 0 END,
                 updated_at = ?1
             WHERE id = ?2",
            params![now_ms(), id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("clip {id}")));
        }
        self.fetch_clip_or_not_found(id)
    }

    pub fn update_clip_content(&self, id: &str, content: &str) -> ToteResult<Clip> {
        let existing = self.fetch_clip_or_not_found(id)?;

        let new_hash = hash_bytes(content.as_bytes());
        let collision: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM clips WHERE content_hash = ?1 AND id != ?2",
                params![new_hash, id],
                |r| r.get(0),
            )
            .optional()?;
        if collision.is_some() {
            return Err(ToteError::InvalidInput(
                "an identical clip already exists".to_string(),
            ));
        }

        let (kind, language) =
            if existing.kind == ClipKind::Image || existing.kind == ClipKind::File {
                (existing.kind, existing.language)
            } else {
                let class = classify_text(content);
                (class.kind, class.language)
            };
        let preview = make_preview(content, PREVIEW_MAX_CHARS);
        let byte_size = content.len() as i64;

        self.conn.execute(
            "UPDATE clips
             SET kind = ?1, content = ?2, preview = ?3, language = ?4,
                 byte_size = ?5, html_content = NULL, content_hash = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                kind.as_str(),
                content,
                preview,
                language,
                byte_size,
                new_hash,
                now_ms(),
                id
            ],
        )?;

        self.fetch_clip_or_not_found(id)
    }

    pub fn update_clip_ocr(&self, id: &str, ocr_text: &str) -> ToteResult<Clip> {
        let normalized = ocr_text.trim();
        let value = (!normalized.is_empty()).then_some(normalized);
        let affected = self.conn.execute(
            "UPDATE clips SET ocr_text = ?1, updated_at = ?2 WHERE id = ?3",
            params![value, now_ms(), id],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("clip {id}")));
        }
        self.fetch_clip_or_not_found(id)
    }

    pub fn update_clip_image(
        &self,
        id: &str,
        image_path: &str,
        width: i32,
        height: i32,
        byte_size: i64,
        content_hash: &str,
    ) -> ToteResult<Clip> {
        let (clip, _) = self.update_clip_annotated_image(
            id,
            image_path,
            width,
            height,
            byte_size,
            content_hash,
            None,
            true,
        )?;
        Ok(clip)
    }

    /// Updates an image clip after editing. When `flatten_permanently` is false, preserves the
    /// initial `image_path` as `original_image_path` and stores `annotations_json` for non-destructive
    /// re-editing; when true, clears `original_image_path` and `annotations_json` and returns any
    /// superseded image paths so the caller can remove unreferenced files from disk.
    #[allow(clippy::too_many_arguments)]
    pub fn update_clip_annotated_image(
        &self,
        id: &str,
        image_path: &str,
        width: i32,
        height: i32,
        byte_size: i64,
        content_hash: &str,
        annotations_json: Option<&str>,
        flatten_permanently: bool,
    ) -> ToteResult<(Clip, Vec<String>)> {
        let existing = self.fetch_clip_or_not_found(id)?;
        let preview = format!("Image {width}×{height}");
        let mut cleanup_candidates = Vec::new();

        let (next_original, next_annotations) = if flatten_permanently {
            if let Some(prev) = existing.image_path.as_deref()
                && prev != image_path
            {
                cleanup_candidates.push(prev.to_string());
            }
            if let Some(orig) = existing.original_image_path.as_deref()
                && orig != image_path
            {
                cleanup_candidates.push(orig.to_string());
            }
            (None, None)
        } else {
            let preserved_original = existing
                .original_image_path
                .clone()
                .or_else(|| existing.image_path.clone());
            // Remove any prior intermediate rendered PNG, but keep the preserved original intact.
            if let Some(prev) = existing.image_path.as_deref()
                && prev != image_path
                && preserved_original.as_deref() != Some(prev)
            {
                cleanup_candidates.push(prev.to_string());
            }
            (preserved_original, annotations_json.map(str::to_string))
        };

        let tx = self.conn.unchecked_transaction()?;
        // Remove any other clip holding the same content_hash so the UNIQUE index never fails
        // on Save, Flatten, or Revert after Save-as-new or re-copying the original screenshot.
        let mut dup_stmt = tx.prepare(
            "SELECT id, image_path, original_image_path FROM clips WHERE content_hash = ?1 AND id != ?2",
        )?;
        let dup_rows: Vec<(String, Option<String>, Option<String>)> = dup_stmt
            .query_map(params![content_hash, id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(dup_stmt);
        for (dup_id, dup_img, dup_orig) in dup_rows {
            tx.execute("DELETE FROM clips WHERE id = ?1", params![dup_id])?;
            if let Some(p) = dup_img
                && p != image_path
            {
                cleanup_candidates.push(p);
            }
            if let Some(p) = dup_orig
                && p != image_path
            {
                cleanup_candidates.push(p);
            }
        }

        // Clear ocr_text so pre-redaction or pre-crop text never leaks into FTS5 search or MCP.
        let affected = tx.execute(
            "UPDATE clips
             SET image_path = ?1, original_image_path = ?2, annotations_json = ?3,
                 ocr_text = NULL,
                 width = ?4, height = ?5, byte_size = ?6,
                 content_hash = ?7, preview = ?8, updated_at = ?9
             WHERE id = ?10",
            params![
                image_path,
                next_original,
                next_annotations,
                width,
                height,
                byte_size,
                content_hash,
                preview,
                now_ms(),
                id
            ],
        )?;
        if affected == 0 {
            return Err(ToteError::NotFound(format!("clip {id}")));
        }
        tx.commit()?;
        Ok((self.fetch_clip_or_not_found(id)?, cleanup_candidates))
    }

    /// Reverts an annotated clip back to its preserved `original_image_path`, returning the updated
    /// clip plus the superseded annotated image path for orphan cleanup.
    pub fn revert_clip_to_original(
        &self,
        id: &str,
        width: Option<i64>,
        height: Option<i64>,
        byte_size: i64,
        content_hash: &str,
    ) -> ToteResult<(Clip, Vec<String>)> {
        let existing = self.fetch_clip_or_not_found(id)?;
        let Some(original_path) = existing.original_image_path.clone() else {
            return Err(ToteError::InvalidInput(
                "Clip has no saved original image to revert to".to_string(),
            ));
        };
        let mut cleanup_candidates = Vec::new();
        if let Some(prev) = existing.image_path.as_deref()
            && prev != original_path
        {
            cleanup_candidates.push(prev.to_string());
        }
        let preview = match (width, height) {
            (Some(w), Some(h)) => format!("Image {w}×{h}"),
            _ => existing.preview.clone(),
        };

        let tx = self.conn.unchecked_transaction()?;
        let mut dup_stmt = tx.prepare(
            "SELECT id, image_path, original_image_path FROM clips WHERE content_hash = ?1 AND id != ?2",
        )?;
        let dup_rows: Vec<(String, Option<String>, Option<String>)> = dup_stmt
            .query_map(params![content_hash, id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(dup_stmt);
        for (dup_id, dup_img, dup_orig) in dup_rows {
            tx.execute("DELETE FROM clips WHERE id = ?1", params![dup_id])?;
            if let Some(p) = dup_img
                && p != original_path
            {
                cleanup_candidates.push(p);
            }
            if let Some(p) = dup_orig
                && p != original_path
            {
                cleanup_candidates.push(p);
            }
        }

        tx.execute(
            "UPDATE clips
             SET image_path = ?1, original_image_path = NULL, annotations_json = NULL,
                 ocr_text = NULL,
                 width = COALESCE(?2, width), height = COALESCE(?3, height),
                 byte_size = ?4, content_hash = ?5, preview = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                original_path,
                width,
                height,
                byte_size,
                content_hash,
                preview,
                now_ms(),
                id
            ],
        )?;
        tx.commit()?;
        Ok((self.fetch_clip_or_not_found(id)?, cleanup_candidates))
    }

    /// Persists non-destructive annotation metadata on a clip (used by encrypted backup import).
    pub fn set_clip_annotation_state(
        &self,
        id: &str,
        original_image_path: Option<&str>,
        annotations_json: Option<&str>,
    ) -> ToteResult<()> {
        self.conn.execute(
            "UPDATE clips
             SET original_image_path = COALESCE(?1, original_image_path),
                 annotations_json = COALESCE(?2, annotations_json)
             WHERE id = ?3",
            params![original_image_path, annotations_json, id],
        )?;
        Ok(())
    }

    pub fn get_latest_clip(&self) -> ToteResult<Option<Clip>> {
        Ok(self.list_recent_clips(1)?.into_iter().next())
    }

    pub fn list_recent_clips(&self, limit: i64) -> ToteResult<Vec<Clip>> {
        self.list_recent_clips_at(limit, now_ms())
    }

    pub fn list_recent_clips_at(&self, limit: i64, now: i64) -> ToteResult<Vec<Clip>> {
        let clamped = limit.clamp(1, 100);
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {CLIP_MCP_COLUMNS_PREFIXED}
             FROM clips c
             WHERE (c.expires_at IS NULL OR c.expires_at > ?1 OR c.pinned = 1)
             ORDER BY c.updated_at DESC, c.rowid DESC
             LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![now, clamped], row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn list_mcp_allowed_collections(&self) -> ToteResult<Vec<String>> {
        let now = now_ms();
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT collection
             FROM clips
             WHERE mcp_shared = 1
               AND (expires_at IS NULL OR expires_at > ?1 OR pinned = 1)
               AND collection IS NOT NULL
               AND TRIM(collection) != ''
             ORDER BY collection COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map(params![now], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn list_mcp_allowed_clips(&self, limit: i64) -> ToteResult<Vec<Clip>> {
        self.list_mcp_allowed_clips_at(limit, now_ms())
    }

    pub fn list_mcp_allowed_clips_at(&self, limit: i64, now: i64) -> ToteResult<Vec<Clip>> {
        self.list_mcp_allowed_clips_filtered_at(
            &McpClipQuery {
                limit,
                ..Default::default()
            },
            now,
        )
    }

    pub fn list_mcp_allowed_clips_filtered(&self, q: &McpClipQuery<'_>) -> ToteResult<Vec<Clip>> {
        self.list_mcp_allowed_clips_filtered_at(q, now_ms())
    }

    pub fn list_mcp_allowed_clips_filtered_at(
        &self,
        q: &McpClipQuery<'_>,
        now: i64,
    ) -> ToteResult<Vec<Clip>> {
        let clamped = q.limit.clamp(1, 200);
        let mut sql = format!(
            "SELECT {CLIP_MCP_COLUMNS_PREFIXED}
             FROM clips c
             WHERE c.mcp_shared = 1
               AND (c.expires_at IS NULL OR c.expires_at > ?1 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Integer(now)];
        append_mcp_scope_clauses(&mut sql, &mut values, q);
        values.push(Value::Integer(clamped));
        sql.push_str(&format!(
            " ORDER BY c.updated_at DESC LIMIT ?{}",
            values.len()
        ));

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn search_mcp_allowed_clips(&self, query: &str, limit: i64) -> ToteResult<Vec<Clip>> {
        self.search_mcp_allowed_clips_at(query, limit, now_ms())
    }

    pub fn search_mcp_allowed_clips_at(
        &self,
        query: &str,
        limit: i64,
        now: i64,
    ) -> ToteResult<Vec<Clip>> {
        self.search_mcp_allowed_clips_filtered_at(
            query,
            false,
            &McpClipQuery {
                limit,
                ..Default::default()
            },
            now,
        )
    }

    pub fn search_mcp_allowed_clips_filtered(
        &self,
        query: &str,
        match_any: bool,
        q: &McpClipQuery<'_>,
    ) -> ToteResult<Vec<Clip>> {
        self.search_mcp_allowed_clips_filtered_at(query, match_any, q, now_ms())
    }

    pub fn search_mcp_allowed_clips_filtered_at(
        &self,
        query: &str,
        match_any: bool,
        q: &McpClipQuery<'_>,
        now: i64,
    ) -> ToteResult<Vec<Clip>> {
        let fts_query = build_fts_query_with_op(query, if match_any { " OR " } else { " AND " });
        if fts_query.is_empty() {
            return self.list_mcp_allowed_clips_filtered_at(q, now);
        }
        let clamped = q.limit.clamp(1, 200);
        let mut sql = format!(
            "SELECT {CLIP_MCP_COLUMNS_PREFIXED}
             FROM clips_fts f
             JOIN clips c ON c.rowid = f.rowid
             WHERE clips_fts MATCH ?1
               AND c.mcp_shared = 1
               AND (c.expires_at IS NULL OR c.expires_at > ?2 OR c.pinned = 1)"
        );
        let mut values: Vec<Value> = vec![Value::Text(fts_query), Value::Integer(now)];
        append_mcp_scope_clauses(&mut sql, &mut values, q);
        values.push(Value::Integer(clamped));
        sql.push_str(&format!(
            " ORDER BY bm25(clips_fts), c.updated_at DESC LIMIT ?{}",
            values.len()
        ));

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn get_mcp_allowed_clip(&self, id: &str) -> ToteResult<Option<Clip>> {
        let now = now_ms();
        let clip = self
            .conn
            .query_row(
                &format!(
                    "SELECT {CLIP_MCP_COLUMNS_PREFIXED}
                     FROM clips c
                     WHERE c.id = ?1
                       AND c.mcp_shared = 1
                       AND (c.expires_at IS NULL OR c.expires_at > ?2 OR c.pinned = 1)"
                ),
                params![id, now],
                row_to_clip,
            )
            .optional()?;
        Ok(clip)
    }

    pub fn list_shared_bundles(&self, limit: i64) -> ToteResult<Vec<String>> {
        let now = now_ms();
        let clamped = limit.clamp(1, 100);
        let mut stmt = self.conn.prepare(
            "SELECT content
             FROM clips
             WHERE mcp_shared = 1
               AND source_app = ?1
               AND (expires_at IS NULL OR expires_at > ?2 OR pinned = 1)
             ORDER BY updated_at DESC
             LIMIT ?3",
        )?;
        let rows = stmt.query_map(
            params![crate::config::CONTEXT_BUNDLE_SOURCE_APP, now, clamped],
            |r| r.get::<_, String>(0),
        )?;
        let mut out = Vec::new();
        for row in rows {
            let content = row?;
            if !content.trim().is_empty() {
                out.push(content);
            }
        }
        Ok(out)
    }

    pub fn get_shared_bundle(&self) -> ToteResult<Option<String>> {
        Ok(self.list_shared_bundles(1)?.into_iter().next())
    }

    pub fn get_image_clip_by_path(&self, image_path: &str) -> ToteResult<Option<Clip>> {
        let now = now_ms();
        let clip = self
            .conn
            .query_row(
                &format!(
                    "SELECT {CLIP_MCP_COLUMNS_PREFIXED}
                     FROM clips c
                     WHERE c.kind = 'image'
                       AND c.image_path = ?1
                       AND c.image_path != ''
                       AND (c.expires_at IS NULL OR c.expires_at > ?2 OR c.pinned = 1)
                     ORDER BY c.updated_at DESC
                     LIMIT 1"
                ),
                params![image_path, now],
                row_to_clip,
            )
            .optional()?;
        Ok(clip)
    }

    pub fn get_clip_source_by_hash(
        &self,
        content_hash: &str,
    ) -> ToteResult<Option<Option<String>>> {
        let row = self
            .conn
            .query_row(
                "SELECT source_app FROM clips WHERE content_hash = ?1",
                params![content_hash],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?;
        Ok(row)
    }

    pub fn list_all_clips_for_backup(&self) -> ToteResult<Vec<Clip>> {
        let now = now_ms();
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {CLIP_COLUMNS_PREFIXED}
             FROM clips c
             WHERE c.expires_at IS NULL OR c.expires_at > ?1 OR c.pinned = 1
             ORDER BY c.updated_at DESC"
        ))?;
        let rows = stmt.query_map(params![now], row_to_clip)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn list_clip_ids(&self) -> ToteResult<std::collections::HashSet<String>> {
        let mut stmt = self.conn.prepare("SELECT id FROM clips")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut ids = std::collections::HashSet::new();
        for row in rows {
            ids.insert(row?);
        }
        Ok(ids)
    }

    pub fn list_collections(&self) -> ToteResult<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT path FROM collections
             ORDER BY path COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// Renames or merges a collection and all of its descendants (`from/*` -> `to/*`).
    /// Blocks moving a collection inside one of its own descendants.
    pub fn rename_collection(&self, from: &str, to: &str) -> ToteResult<usize> {
        let Some(clean_from) = normalize_collection_path(from) else {
            return Err(ToteError::InvalidInput("source collection is empty".into()));
        };
        let Some(clean_to) = normalize_collection_path(to) else {
            return Err(ToteError::InvalidInput("target collection is empty".into()));
        };
        if clean_from == clean_to {
            return Ok(0);
        }
        let from_lower = clean_from.to_lowercase();
        let to_lower = clean_to.to_lowercase();
        if to_lower.starts_with(&format!("{from_lower}/")) {
            return Err(ToteError::InvalidInput(
                "cannot move a collection inside its own sub-collection".into(),
            ));
        }

        let prefix = format!("{}/%", escape_like_prefix(&clean_from));
        let prefix_chars = clean_from.chars().count() as i64;
        let ts = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        let exact_updated = tx.execute(
            "UPDATE clips SET collection = ?1 WHERE collection = ?2",
            params![clean_to, clean_from],
        )?;
        let sub_updated = tx.execute(
            "UPDATE clips
             SET collection = ?1 || substr(collection, ?2 + 1)
             WHERE collection LIKE ?3 ESCAPE '\\'",
            params![clean_to, prefix_chars, prefix],
        )?;

        let existing_paths: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT path FROM collections
                 WHERE path = ?1 COLLATE NOCASE OR path LIKE ?2 ESCAPE '\\'",
            )?;
            let rows = stmt.query_map(params![clean_from, prefix], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        tx.execute(
            "DELETE FROM collections
             WHERE path = ?1 COLLATE NOCASE OR path LIKE ?2 ESCAPE '\\'",
            params![clean_from, prefix],
        )?;
        for old_path in existing_paths {
            let rewritten = rewrite_collection_prefix(&old_path, &clean_from, &clean_to);
            tx.execute(
                "INSERT OR IGNORE INTO collections (path, created_at) VALUES (?1, ?2)",
                params![rewritten, ts],
            )?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO collections (path, created_at) VALUES (?1, ?2)",
            params![clean_to, ts],
        )?;
        tx.commit()?;

        let order = self.get_collection_order()?;
        if !order.is_empty() {
            let rewritten: Vec<String> = order
                .into_iter()
                .map(|entry| rewrite_collection_prefix(&entry, &clean_from, &clean_to))
                .collect();
            let _ = self.set_collection_order(&rewritten)?;
        }

        Ok(exact_updated + sub_updated)
    }

    /// Removes a collection (and its descendants) and clears its tag from clips without deleting clips.
    pub fn delete_collection(&self, path: &str) -> ToteResult<usize> {
        let Some(clean) = normalize_collection_path(path) else {
            return Ok(0);
        };
        let prefix = format!("{}/%", escape_like_prefix(&clean));
        let tx = self.conn.unchecked_transaction()?;
        let updated = tx.execute(
            "UPDATE clips
             SET collection = NULL
             WHERE collection = ?1 OR collection LIKE ?2 ESCAPE '\\'",
            params![clean, prefix],
        )?;
        tx.execute(
            "DELETE FROM collections
             WHERE path = ?1 COLLATE NOCASE OR path LIKE ?2 ESCAPE '\\'",
            params![clean, prefix],
        )?;
        tx.commit()?;

        let order = self.get_collection_order()?;
        if !order.is_empty() {
            let lower = clean.to_lowercase();
            let sub_prefix = format!("{lower}/");
            let remaining: Vec<String> = order
                .into_iter()
                .filter(|entry| {
                    let el = entry.to_lowercase();
                    el != lower && !el.starts_with(&sub_prefix)
                })
                .collect();
            let _ = self.set_collection_order(&remaining)?;
        }

        Ok(updated)
    }

    pub fn clip_count(&self) -> ToteResult<i64> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM clips", [], |r| r.get(0))?;
        Ok(count)
    }

    /// Returns true when both pinned and unexpired unpinned clips exist,
    /// matching ClipsView's condition for rendering the 26px "Pinned" section header.
    pub fn has_pinned_and_unpinned_clips(&self) -> ToteResult<bool> {
        let now = now_ms();
        let has_both: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM clips WHERE pinned = 1)
                AND EXISTS(
                    SELECT 1 FROM clips
                    WHERE pinned = 0 AND (expires_at IS NULL OR expires_at > ?1)
                )",
            params![now],
            |r| r.get(0),
        )?;
        Ok(has_both)
    }
}

fn append_filter_clauses(sql: &mut String, values: &mut Vec<Value>, filter: &ClipFilter) {
    if let Some(kind) = filter.kind {
        values.push(Value::Text(kind.as_str().to_string()));
        sql.push_str(&format!(" AND c.kind = ?{}", values.len()));
    }
    if let Some(pinned) = filter.pinned {
        values.push(Value::Integer(bool_to_int(pinned)));
        sql.push_str(&format!(" AND c.pinned = ?{}", values.len()));
    }
    if let Some(ref collection) = filter.collection
        && let Some(normalized) = normalize_collection_path(collection)
    {
        let prefix = format!("{}/%", escape_like_prefix(&normalized));
        values.push(Value::Text(normalized));
        let exact_idx = values.len();
        values.push(Value::Text(prefix));
        let prefix_idx = values.len();
        sql.push_str(&format!(
            " AND (c.collection = ?{exact_idx} OR c.collection LIKE ?{prefix_idx} ESCAPE '\\')"
        ));
    }
    if let Some(mcp_shared) = filter.mcp_shared {
        values.push(Value::Integer(bool_to_int(mcp_shared)));
        sql.push_str(&format!(" AND c.mcp_shared = ?{}", values.len()));
    }
    if let Some(ref source_app) = filter.source_app
        && !source_app.trim().is_empty()
    {
        values.push(Value::Text(source_app.trim().to_string()));
        sql.push_str(&format!(" AND c.source_app = ?{}", values.len()));
    }
}

pub fn normalize_collection_path(raw: &str) -> Option<String> {
    let parts: Vec<&str> = raw
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

pub fn collection_matches_prefix(collection: Option<&str>, prefix: &str) -> bool {
    let (Some(col), Some(norm_prefix)) = (
        collection.and_then(normalize_collection_path),
        normalize_collection_path(prefix),
    ) else {
        return false;
    };
    let col_lower = col.to_ascii_lowercase();
    let prefix_lower = norm_prefix.to_ascii_lowercase();
    col_lower == prefix_lower || col_lower.starts_with(&format!("{prefix_lower}/"))
}

fn escape_like_prefix(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn rewrite_collection_prefix(path: &str, from: &str, to: &str) -> String {
    let p_lower = path.to_lowercase();
    let f_lower = from.to_lowercase();
    if p_lower == f_lower {
        return to.to_string();
    }
    if p_lower.starts_with(&format!("{f_lower}/")) {
        let suffix: String = path.chars().skip(from.chars().count()).collect();
        return format!("{to}{suffix}");
    }
    path.to_string()
}

fn append_pagination(
    sql: &mut String,
    values: &mut Vec<Value>,
    filter: &ClipFilter,
    order_by: &str,
) {
    let limit = filter.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 2000);
    let offset = filter.offset.unwrap_or(0).max(0);
    values.push(Value::Integer(limit));
    let limit_idx = values.len();
    values.push(Value::Integer(offset));
    let offset_idx = values.len();
    sql.push_str(&format!(
        " ORDER BY {order_by} LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    ));
}

/// Converts arbitrary user input into a safe FTS5 prefix-match query so
/// punctuation (URLs, hyphens, underscores, quotes, SQL operators) matches
/// SQLite's `unicode61` tokenizer without syntax errors.
fn build_fts_query(raw: &str) -> String {
    build_fts_query_with_op(raw, " AND ")
}

fn build_fts_query_with_op(raw: &str, op: &str) -> String {
    let mut terms = Vec::new();
    let mut current = String::new();

    for ch in raw.chars() {
        if ch.is_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            terms.push(format!("\"{}\"*", current.replace('"', "\"\"")));
            current.clear();
        }
    }
    if !current.is_empty() {
        terms.push(format!("\"{}\"*", current.replace('"', "\"\"")));
    }

    terms.join(op)
}

fn row_to_clip(row: &Row<'_>) -> rusqlite::Result<Clip> {
    let kind_str: String = row.get(1)?;
    Ok(Clip {
        id: row.get(0)?,
        kind: ClipKind::from_str_lossy(&kind_str),
        content: row.get(2)?,
        preview: row.get(3)?,
        language: row.get(4)?,
        image_path: row.get(5)?,
        width: row.get(6)?,
        height: row.get(7)?,
        byte_size: row.get(8)?,
        ocr_text: row.get(9)?,
        html_content: row.get(10)?,
        source_app: row.get(11)?,
        content_hash: row.get(12)?,
        pinned: row.get::<_, i64>(13)? != 0,
        collection: row.get(14)?,
        mcp_shared: row.get::<_, i64>(15)? != 0,
        expires_at: row.get(16)?,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
        original_image_path: row.get(19)?,
        annotations_json: row.get(20)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_by_content_hash_and_bumps_timestamp() {
        let db = Db::open_in_memory().unwrap();
        let first = db
            .upsert_clip_at(
                NewClip::from_text("hello world".into(), Some("Ghostty".into()), 1000),
                1000,
            )
            .unwrap();
        let second = db
            .upsert_clip_at(
                NewClip::from_text("hello world".into(), Some("Firefox".into()), 2500),
                2500,
            )
            .unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.created_at, 1000);
        assert_eq!(second.updated_at, 2500);
        assert_eq!(second.source_app.as_deref(), Some("Firefox"));
        assert_eq!(db.clip_count().unwrap(), 1);
    }

    #[test]
    fn expires_and_prunes_otp_clips() {
        let db = Db::open_in_memory().unwrap();
        let t0 = 10_000;
        let otp = db
            .upsert_clip_at(NewClip::from_text("482910".into(), None, t0), t0)
            .unwrap();
        assert_eq!(otp.expires_at, Some(t0 + OTP_TTL_MS));

        let pinned_otp = db
            .upsert_clip_at(NewClip::from_text("991122".into(), None, t0), t0)
            .unwrap();
        db.toggle_pin(&pinned_otp.id).unwrap();

        let before = db.list_clips_at(&ClipFilter::default(), t0 + 1000).unwrap();
        assert_eq!(before.len(), 2);

        let after = db
            .list_clips_at(&ClipFilter::default(), t0 + OTP_TTL_MS + 1)
            .unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].id, pinned_otp.id);

        let pruned = db.prune_expired(t0 + OTP_TTL_MS + 1).unwrap();
        assert_eq!(pruned, 1);
        assert_eq!(db.clip_count().unwrap(), 1);
    }

    #[test]
    fn filters_clips_across_all_dimensions() {
        let db = Db::open_in_memory().unwrap();
        let t = 50_000;
        let c1 = db
            .upsert_clip_at(
                NewClip::from_text("SELECT * FROM users;".into(), Some("DataGrip".into()), t),
                t,
            )
            .unwrap();
        db.toggle_pin(&c1.id).unwrap();
        db.set_collection(&c1.id, Some("SQL")).unwrap();
        db.toggle_mcp_shared(&c1.id).unwrap();

        db.upsert_clip_at(
            NewClip::from_text("https://nuxt.com".into(), Some("Firefox".into()), t + 1),
            t + 1,
        )
        .unwrap();

        let sql_only = db
            .list_clips_at(
                &ClipFilter {
                    kind: Some(ClipKind::Code),
                    pinned: Some(true),
                    collection: Some("SQL".into()),
                    mcp_shared: Some(true),
                    source_app: Some("DataGrip".into()),
                    ..Default::default()
                },
                t + 10,
            )
            .unwrap();
        assert_eq!(sql_only.len(), 1);
        assert_eq!(sql_only[0].id, c1.id);

        let collections = db.list_collections().unwrap();
        assert_eq!(
            collections,
            vec![
                "Commands".to_string(),
                "Notes".to_string(),
                "Prompts".to_string(),
                "Read later".to_string(),
                "SQL".to_string(),
                "Work".to_string(),
            ]
        );
    }

    #[test]
    fn fts5_searches_content_ocr_source_and_handles_punctuation() {
        let db = Db::open_in_memory().unwrap();
        let t = 100_000;
        let mut img = NewClip::from_text("screenshot.png".into(), Some("Firefox".into()), t);
        img.kind = ClipKind::Image;
        img.ocr_text = Some("Postgres migration failed on table invoices".into());
        let img_clip = db.upsert_clip_at(img, t).unwrap();

        let url_clip = db
            .upsert_clip_at(
                NewClip::from_text(
                    "https://api.example.com/v2/foo-bar".into(),
                    Some("Ghostty".into()),
                    t + 1,
                ),
                t + 1,
            )
            .unwrap();

        let ocr_hits = db
            .search_clips_at("migration invoices", &ClipFilter::default(), t + 5)
            .unwrap();
        assert_eq!(ocr_hits.len(), 1);
        assert_eq!(ocr_hits[0].id, img_clip.id);

        let url_hits = db
            .search_clips_at(
                "https://api.example.com/foo-bar",
                &ClipFilter::default(),
                t + 5,
            )
            .unwrap();
        assert_eq!(url_hits.len(), 1);
        assert_eq!(url_hits[0].id, url_clip.id);

        db.update_clip_content(&url_clip.id, "updated needle alpha")
            .unwrap();
        assert_eq!(
            db.search_clips_at("alpha", &ClipFilter::default(), t + 10)
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            db.search_clips_at("example", &ClipFilter::default(), t + 10)
                .unwrap()
                .len(),
            0
        );

        db.delete_clip(&url_clip.id).unwrap();
        assert_eq!(
            db.search_clips_at("alpha", &ClipFilter::default(), t + 15)
                .unwrap()
                .len(),
            0
        );
    }

    #[test]
    fn restore_clip_preserves_fields_and_fts5_index() {
        let db = Db::open_in_memory().unwrap();
        let t = 200_000;
        let mut input = NewClip::from_text(
            "SELECT * FROM deploy_audit WHERE status = 'ok';".into(),
            Some("Ghostty".into()),
            t,
        );
        input.image_path = Some("/tmp/tote-test-image.png".into());
        input.width = Some(640);
        input.height = Some(480);
        input.ocr_text = Some("canary rollback checklist".into());
        input.collection = Some("Ops".into());
        input.pinned = true;
        input.mcp_shared = true;
        input.expires_at = Some(t + 60_000);

        let original = db.upsert_clip_at(input, t).unwrap();

        assert!(db.delete_clip(&original.id).unwrap());
        assert!(db.get_clip(&original.id).unwrap().is_none());
        assert_eq!(
            db.search_clips_at("deploy_audit", &ClipFilter::default(), t + 10)
                .unwrap()
                .len(),
            0
        );

        let restored = db.restore_clip(&original).unwrap();
        assert_eq!(restored.id, original.id);
        assert_eq!(restored.kind, original.kind);
        assert_eq!(restored.content, original.content);
        assert_eq!(restored.preview, original.preview);
        assert_eq!(restored.language, original.language);
        assert_eq!(restored.image_path, original.image_path);
        assert_eq!(restored.width, original.width);
        assert_eq!(restored.height, original.height);
        assert_eq!(restored.byte_size, original.byte_size);
        assert_eq!(restored.ocr_text, original.ocr_text);
        assert_eq!(restored.source_app, original.source_app);
        assert_eq!(restored.content_hash, original.content_hash);
        assert_eq!(restored.pinned, original.pinned);
        assert_eq!(restored.collection, original.collection);
        assert_eq!(restored.mcp_shared, original.mcp_shared);
        assert_eq!(restored.expires_at, original.expires_at);
        assert_eq!(restored.created_at, original.created_at);
        assert_eq!(restored.updated_at, original.updated_at);

        let content_hits = db
            .search_clips_at("deploy_audit", &ClipFilter::default(), t + 20)
            .unwrap();
        assert_eq!(content_hits.len(), 1);
        assert_eq!(content_hits[0].id, original.id);

        let ocr_hits = db
            .search_clips_at("canary rollback", &ClipFilter::default(), t + 20)
            .unwrap();
        assert_eq!(ocr_hits.len(), 1);
        assert_eq!(ocr_hits[0].id, original.id);
    }

    #[test]
    fn prune_excess_clips_deletes_oldest_unprotected_and_keeps_fts_synced() {
        let db = Db::open_in_memory().unwrap();
        let mut ids = Vec::new();
        for i in 0..5 {
            let ts = 1_000 + i * 100;
            let clip = db
                .upsert_clip_at(
                    NewClip::from_text(format!("unprotected_clip_{i}"), None, ts),
                    ts,
                )
                .unwrap();
            ids.push(clip.id);
        }

        let orphaned = db.prune_excess_clips(2).unwrap();
        assert!(orphaned.is_empty());
        assert_eq!(db.clip_count().unwrap(), 2);

        assert!(db.get_clip(&ids[0]).unwrap().is_none());
        assert!(db.get_clip(&ids[1]).unwrap().is_none());
        assert!(db.get_clip(&ids[2]).unwrap().is_none());
        assert!(db.get_clip(&ids[3]).unwrap().is_some());
        assert!(db.get_clip(&ids[4]).unwrap().is_some());

        assert!(
            db.search_clips_at("unprotected_clip_0", &ClipFilter::default(), 5_000)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            db.search_clips_at("unprotected_clip_4", &ClipFilter::default(), 5_000)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn prune_excess_clips_protects_pinned_collected_and_mcp_shared() {
        let db = Db::open_in_memory().unwrap();

        let mut pinned_in = NewClip::from_text("old pinned".into(), None, 100);
        pinned_in.pinned = true;
        let pinned = db.upsert_clip_at(pinned_in, 100).unwrap();

        let mut collected_in = NewClip::from_text("old collected".into(), None, 200);
        collected_in.collection = Some("Work".into());
        let collected = db.upsert_clip_at(collected_in, 200).unwrap();

        let mut shared_in = NewClip::from_text("old shared".into(), None, 300);
        shared_in.mcp_shared = true;
        let shared = db.upsert_clip_at(shared_in, 300).unwrap();

        let mut blank_col_in = NewClip::from_text("blank collection".into(), None, 350);
        blank_col_in.collection = Some("   ".into());
        let blank_col = db.upsert_clip_at(blank_col_in, 350).unwrap();

        let newest = db
            .upsert_clip_at(NewClip::from_text("newest plain".into(), None, 400), 400)
            .unwrap();

        let orphaned = db.prune_excess_clips(1).unwrap();
        assert!(orphaned.is_empty());

        assert!(db.get_clip(&pinned.id).unwrap().is_some());
        assert!(db.get_clip(&collected.id).unwrap().is_some());
        assert!(db.get_clip(&shared.id).unwrap().is_some());
        assert!(db.get_clip(&newest.id).unwrap().is_some());
        assert!(db.get_clip(&blank_col.id).unwrap().is_none());
    }

    #[test]
    fn prune_excess_clips_zero_limit_prunes_nothing() {
        let db = Db::open_in_memory().unwrap();
        for i in 0..4 {
            db.upsert_clip_at(
                NewClip::from_text(format!("keep_all_{i}"), None, 100 + i),
                100 + i,
            )
            .unwrap();
        }

        let orphaned = db.prune_excess_clips(0).unwrap();
        assert!(orphaned.is_empty());
        assert_eq!(db.clip_count().unwrap(), 4);
    }

    #[test]
    fn prune_excess_clips_returns_deleted_image_paths() {
        let db = Db::open_in_memory().unwrap();

        let mut old_img = NewClip::from_text("Image 100x100".into(), None, 100);
        old_img.kind = ClipKind::Image;
        old_img.image_path = Some("/tmp/tote-old-1.png".into());
        let old_img_clip = db.upsert_clip_at(old_img, 100).unwrap();

        let mut pinned_img = NewClip::from_text("Image 200x200".into(), None, 150);
        pinned_img.kind = ClipKind::Image;
        pinned_img.image_path = Some("/tmp/tote-pinned.png".into());
        pinned_img.pinned = true;
        let pinned_img_clip = db.upsert_clip_at(pinned_img, 150).unwrap();

        let mut new_img = NewClip::from_text("Image 300x300".into(), None, 200);
        new_img.kind = ClipKind::Image;
        new_img.image_path = Some("/tmp/tote-new.png".into());
        let new_img_clip = db.upsert_clip_at(new_img, 200).unwrap();

        let orphaned = db.prune_excess_clips(1).unwrap();
        assert_eq!(orphaned, vec!["/tmp/tote-old-1.png".to_string()]);
        assert!(db.get_clip(&old_img_clip.id).unwrap().is_none());
        assert!(db.get_clip(&pinned_img_clip.id).unwrap().is_some());
        assert!(db.get_clip(&new_img_clip.id).unwrap().is_some());
    }

    #[test]
    fn normalizes_and_filters_sub_collections_hierarchically() {
        let db = Db::open_in_memory().unwrap();
        let t = 50_000;
        let root_clip = db
            .upsert_clip_at(NewClip::from_text("root work".into(), None, t), t)
            .unwrap();
        let sub_clip = db
            .upsert_clip_at(
                NewClip::from_text("client query".into(), None, t + 1),
                t + 1,
            )
            .unwrap();
        let deep_clip = db
            .upsert_clip_at(NewClip::from_text("deep sql".into(), None, t + 2), t + 2)
            .unwrap();
        let sibling_prefix = db
            .upsert_clip_at(
                NewClip::from_text("unrelated workflow".into(), None, t + 3),
                t + 3,
            )
            .unwrap();

        let root_clip = db.set_collection(&root_clip.id, Some("  Work  ")).unwrap();
        let sub_clip = db
            .set_collection(&sub_clip.id, Some(" Work / Client A / "))
            .unwrap();
        let deep_clip = db
            .set_collection(&deep_clip.id, Some("Work//Client A/SQL"))
            .unwrap();
        db.set_collection(&sibling_prefix.id, Some("Workflow"))
            .unwrap();

        assert_eq!(root_clip.collection.as_deref(), Some("Work"));
        assert_eq!(sub_clip.collection.as_deref(), Some("Work/Client A"));
        assert_eq!(deep_clip.collection.as_deref(), Some("Work/Client A/SQL"));

        let in_work = db
            .list_clips_at(
                &ClipFilter {
                    collection: Some("Work".into()),
                    ..Default::default()
                },
                t + 10,
            )
            .unwrap();
        assert_eq!(in_work.len(), 3);
        assert!(!in_work.iter().any(|c| c.id == sibling_prefix.id));

        let in_client = db
            .list_clips_at(
                &ClipFilter {
                    collection: Some("Work/Client A".into()),
                    ..Default::default()
                },
                t + 10,
            )
            .unwrap();
        assert_eq!(in_client.len(), 2);

        let in_sql = db
            .list_clips_at(
                &ClipFilter {
                    collection: Some("Work/Client A/SQL".into()),
                    ..Default::default()
                },
                t + 10,
            )
            .unwrap();
        assert_eq!(in_sql.len(), 1);
        assert_eq!(in_sql[0].id, deep_clip.id);
    }

    #[test]
    fn repairs_image_paths_outside_current_images_dir() {
        let db = Db::open_in_memory().unwrap();
        let tmp_dir = std::env::temp_dir().join(format!("tote-img-repair-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let file_path = tmp_dir.join("sample.png");
        std::fs::write(&file_path, b"png").unwrap();

        let mut clip = NewClip::from_text("Image 10x10".into(), None, 100);
        clip.kind = ClipKind::Image;
        clip.image_path = Some("/old/location/images/sample.png".into());
        let saved = db.upsert_clip_at(clip, 100).unwrap();

        let mut missing = NewClip::from_text("Image 20x20".into(), None, 101);
        missing.kind = ClipKind::Image;
        missing.image_path = Some("/old/location/images/missing.png".into());
        let saved_missing = db.upsert_clip_at(missing, 101).unwrap();

        let repaired = db.repair_image_paths(&tmp_dir).unwrap();
        assert_eq!(repaired, 1);
        assert_eq!(
            db.get_clip(&saved.id)
                .unwrap()
                .unwrap()
                .image_path
                .as_deref(),
            Some(file_path.to_string_lossy().as_ref())
        );
        assert_eq!(
            db.get_clip(&saved_missing.id)
                .unwrap()
                .unwrap()
                .image_path
                .as_deref(),
            Some("/old/location/images/missing.png")
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn clip_summaries_omit_large_text_but_keep_color_and_image_ocr_hint() {
        let db = Db::open_in_memory().unwrap();
        let big = "SELECT id FROM clips; ".repeat(200);
        db.upsert_clip_at(NewClip::from_text(big, Some("DataGrip".into()), 1000), 1000)
            .unwrap();
        db.upsert_clip_at(
            NewClip::from_text("#295244".into(), Some("Figma".into()), 2000),
            2000,
        )
        .unwrap();

        let summaries = db
            .list_clip_summaries_at(&ClipFilter::default(), 3000)
            .unwrap();
        assert_eq!(summaries.len(), 2);
        let color = summaries
            .iter()
            .find(|s| s.clip.kind == ClipKind::Color)
            .unwrap();
        let code = summaries
            .iter()
            .find(|s| s.clip.kind == ClipKind::Code)
            .unwrap();
        assert!(color.summary);
        assert_eq!(color.clip.content, "#295244");
        assert!(code.summary);
        assert_eq!(code.clip.content, "");
        assert!(!code.clip.preview.is_empty());

        let search_res = db
            .search_clip_summaries_at("clips", &ClipFilter::default(), 3000)
            .unwrap();
        assert_eq!(search_res.len(), 1);
        assert_eq!(search_res[0].clip.content, "");
    }

    #[test]
    fn rename_merge_and_delete_collection_updates_descendants_and_order() {
        let db = Db::open_in_memory().unwrap();
        let c1 = db
            .upsert_clip_at(NewClip::from_text("one".into(), None, 100), 100)
            .unwrap();
        let c2 = db
            .upsert_clip_at(NewClip::from_text("two".into(), None, 200), 200)
            .unwrap();
        let c3 = db
            .upsert_clip_at(NewClip::from_text("three".into(), None, 300), 300)
            .unwrap();
        db.set_collection(&c1.id, Some("Work")).unwrap();
        db.set_collection(&c2.id, Some("Work/Client A")).unwrap();
        db.set_collection(&c3.id, Some("Archive")).unwrap();
        db.set_collection_order(&["Work".into(), "Work/Client A".into(), "Archive".into()])
            .unwrap();

        assert!(db.rename_collection("Work", "Work/Client A/Sub").is_err());

        let moved = db.rename_collection("Work", "Projects").unwrap();
        assert_eq!(moved, 2);
        assert_eq!(
            db.get_clip(&c1.id).unwrap().unwrap().collection.as_deref(),
            Some("Projects")
        );
        assert_eq!(
            db.get_clip(&c2.id).unwrap().unwrap().collection.as_deref(),
            Some("Projects/Client A")
        );
        assert_eq!(
            db.get_collection_order().unwrap(),
            vec!["Projects", "Projects/Client A", "Archive"]
        );

        let merged = db.rename_collection("Projects", "Archive").unwrap();
        assert_eq!(merged, 2);
        assert_eq!(
            db.get_clip(&c1.id).unwrap().unwrap().collection.as_deref(),
            Some("Archive")
        );
        assert_eq!(
            db.get_clip(&c2.id).unwrap().unwrap().collection.as_deref(),
            Some("Archive/Client A")
        );

        let cleared = db.delete_collection("Archive").unwrap();
        assert_eq!(cleared, 3);
        assert!(db.get_clip(&c1.id).unwrap().unwrap().collection.is_none());
        assert!(db.get_clip(&c2.id).unwrap().unwrap().collection.is_none());
        assert!(db.get_clip(&c3.id).unwrap().unwrap().collection.is_none());
        assert!(db.get_collection_order().unwrap().is_empty());
        assert_eq!(db.clip_count().unwrap(), 3);
    }

    #[test]
    fn seeds_default_collections_once_and_persists_empty_rename_or_delete() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(
            db.list_collections().unwrap(),
            vec!["Commands", "Notes", "Prompts", "Read later", "Work"]
        );

        // Renaming an empty default collection updates the collections table directly.
        assert_eq!(db.rename_collection("Read later", "Reading").unwrap(), 0);
        assert!(
            db.list_collections()
                .unwrap()
                .contains(&"Reading".to_string())
        );
        assert!(
            !db.list_collections()
                .unwrap()
                .contains(&"Read later".to_string())
        );

        // Deleting all starter collections leaves the list empty even after re-running seed.
        for col in db.list_collections().unwrap() {
            db.delete_collection(&col).unwrap();
        }
        assert!(db.list_collections().unwrap().is_empty());
        seed_collections(&db.conn).unwrap();
        assert!(db.list_collections().unwrap().is_empty());
    }

    #[test]
    fn hot_queries_use_indexes_without_temp_btrees() {
        let db = Db::open_in_memory().unwrap();
        for i in 0..200 {
            let mut clip = NewClip::from_text(format!("clip body {i}"), Some("Ghostty".into()), i);
            clip.pinned = i % 50 == 0;
            clip.mcp_shared = i % 80 == 0;
            db.upsert_clip_at(clip, i).unwrap();
        }
        db.conn.execute_batch("ANALYZE;").unwrap();

        let explain = |sql: &str| -> Vec<String> {
            let mut stmt = db
                .conn
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .unwrap();
            stmt.query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };

        let kind_plan = explain(
            "SELECT id FROM clips WHERE (expires_at IS NULL OR expires_at > 1 OR pinned = 1) AND kind = 'image' ORDER BY updated_at DESC LIMIT 50",
        );
        assert!(
            kind_plan
                .iter()
                .any(|p| p.contains("idx_clips_kind_updated")),
            "expected idx_clips_kind_updated: {kind_plan:?}"
        );
        assert!(!kind_plan.iter().any(|p| p.contains("TEMP B-TREE")));

        let mcp_allowed_plan = explain(
            "SELECT id FROM clips WHERE mcp_shared = 1 AND (expires_at IS NULL OR expires_at > 1 OR pinned = 1) ORDER BY updated_at DESC LIMIT 25",
        );
        assert!(
            mcp_allowed_plan
                .iter()
                .any(|p| p.contains("idx_clips_mcp_shared_updated")),
            "expected idx_clips_mcp_shared_updated: {mcp_allowed_plan:?}"
        );
        assert!(!mcp_allowed_plan.iter().any(|p| p.contains("TEMP B-TREE")));

        let image_path_plan = explain(
            "SELECT id FROM clips WHERE kind = 'image' AND image_path = '/tmp/a.png' AND image_path != '' ORDER BY updated_at DESC LIMIT 1",
        );
        assert!(
            image_path_plan
                .iter()
                .any(|p| p.contains("idx_clips_image_path")),
            "expected idx_clips_image_path: {image_path_plan:?}"
        );
        assert!(!image_path_plan.iter().any(|p| p.contains("TEMP B-TREE")));

        let ref_images_plan = explain(
            "SELECT image_path FROM clips WHERE image_path IS NOT NULL AND image_path != ''",
        );
        assert!(
            ref_images_plan
                .iter()
                .any(|p| p.contains("COVERING INDEX idx_clips_image_path")),
            "expected covering index scan: {ref_images_plan:?}"
        );

        let prunable_plan = explain(
            "SELECT id, image_path FROM clips WHERE pinned = 0 AND mcp_shared = 0 AND (collection IS NULL OR collection = '') ORDER BY updated_at DESC, id DESC LIMIT -1 OFFSET 500",
        );
        assert!(
            prunable_plan
                .iter()
                .any(|p| p.contains("idx_clips_prunable")),
            "expected idx_clips_prunable: {prunable_plan:?}"
        );
        assert!(!prunable_plan.iter().any(|p| p.contains("TEMP B-TREE")));
    }

    #[test]
    fn persists_html_content_omits_it_in_summaries_and_clears_on_content_edit() {
        let db = Db::open_in_memory().unwrap();
        let saved = db
            .upsert_clip_at(
                NewClip::from_text("Hello world".into(), Some("Firefox".into()), 1000)
                    .with_html(Some("<p>Hello <strong>world</strong></p>".into())),
                1000,
            )
            .unwrap();
        assert_eq!(
            saved.html_content.as_deref(),
            Some("<p>Hello <strong>world</strong></p>")
        );

        let summaries = db
            .list_clip_summaries_at(&ClipFilter::default(), 1000)
            .unwrap();
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].clip.html_content, None);

        let hydrated = db.get_clip(&saved.id).unwrap().unwrap();
        assert_eq!(
            hydrated.html_content.as_deref(),
            Some("<p>Hello <strong>world</strong></p>")
        );

        let updated = db
            .update_clip_content(&saved.id, "Hello **world**")
            .unwrap();
        assert_eq!(updated.html_content, None);
    }

    #[test]
    fn non_destructive_annotation_save_revert_and_permanent_flatten() {
        let db = Db::open_in_memory().unwrap();
        let saved = db
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: ClipKind::Image,
                    content: "Image 100×100".into(),
                    preview: "Image 100×100".into(),
                    language: Some("IMG".into()),
                    image_path: Some("/images/orig.png".into()),
                    width: Some(100),
                    height: Some(100),
                    byte_size: 100,
                    ocr_text: None,
                    html_content: None,
                    source_app: None,
                    content_hash: "orig-hash".into(),
                    pinned: false,
                    collection: None,
                    mcp_shared: true,
                    expires_at: None,
                },
                1000,
            )
            .unwrap();

        // First non-destructive save preserves orig.png and stores annotations_json.
        let (v1, cleanup1) = db
            .update_clip_annotated_image(
                &saved.id,
                "/images/annot-1.png",
                120,
                120,
                140,
                "hash-v1",
                Some(r#"{"version":1,"annotations":[]}"#),
                false,
            )
            .unwrap();
        assert!(cleanup1.is_empty());
        assert_eq!(v1.image_path.as_deref(), Some("/images/annot-1.png"));
        assert_eq!(v1.original_image_path.as_deref(), Some("/images/orig.png"));
        assert_eq!(
            v1.annotations_json.as_deref(),
            Some(r#"{"version":1,"annotations":[]}"#)
        );
        assert!(db.is_image_path_referenced("/images/orig.png").unwrap());
        assert!(db.is_image_path_referenced("/images/annot-1.png").unwrap());

        // MCP projection never exposes original_image_path or annotations_json.
        let mcp_clips = db.list_mcp_allowed_clips_at(10, 1000).unwrap();
        assert_eq!(mcp_clips.len(), 1);
        assert_eq!(mcp_clips[0].original_image_path, None);
        assert_eq!(mcp_clips[0].annotations_json, None);

        // Second non-destructive save keeps orig.png and returns annot-1.png for cleanup.
        let (v2, cleanup2) = db
            .update_clip_annotated_image(
                &saved.id,
                "/images/annot-2.png",
                120,
                120,
                150,
                "hash-v2",
                Some(r#"{"version":1,"annotations":[{"id":"a1"}]}"#),
                false,
            )
            .unwrap();
        assert_eq!(cleanup2, vec!["/images/annot-1.png".to_string()]);
        assert_eq!(v2.original_image_path.as_deref(), Some("/images/orig.png"));

        // Permanent flatten clears original_image_path & annotations_json and returns both old paths.
        let (flat, cleanup3) = db
            .update_clip_annotated_image(
                &saved.id,
                "/images/flat.png",
                120,
                120,
                160,
                "hash-flat",
                None,
                true,
            )
            .unwrap();
        assert_eq!(flat.original_image_path, None);
        assert_eq!(flat.annotations_json, None);
        assert!(cleanup3.contains(&"/images/annot-2.png".to_string()));
        assert!(cleanup3.contains(&"/images/orig.png".to_string()));
        assert!(!db.is_image_path_referenced("/images/orig.png").unwrap());

        // Save again non-destructively then revert back to flat.png.
        let _ = db
            .update_clip_annotated_image(
                &saved.id,
                "/images/annot-3.png",
                120,
                120,
                170,
                "hash-v3",
                Some(r#"{"version":1}"#),
                false,
            )
            .unwrap();
        let (reverted, cleanup4) = db
            .revert_clip_to_original(&saved.id, Some(120), Some(120), 160, "hash-flat")
            .unwrap();
        assert_eq!(reverted.image_path.as_deref(), Some("/images/flat.png"));
        assert_eq!(reverted.original_image_path, None);
        assert_eq!(reverted.annotations_json, None);
        assert_eq!(reverted.ocr_text, None);
        assert_eq!(cleanup4, vec!["/images/annot-3.png".to_string()]);

        // Content-hash collision on revert & save resolves cleanly without UNIQUE error,
        // and stale ocr_text is cleared on edit.
        db.update_clip_ocr(&saved.id, "Sensitive secret OCR text")
            .unwrap();
        let (edited, _) = db
            .update_clip_annotated_image(
                &saved.id,
                "/images/annot-4.png",
                120,
                120,
                180,
                "hash-annot-4",
                Some(r#"{"version":2}"#),
                false,
            )
            .unwrap();
        assert_eq!(edited.ocr_text, None);
        // Re-copying the original creates another clip with "hash-flat".
        let _dup = db
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: ClipKind::Image,
                    content: "Image 120×120".into(),
                    preview: "Image 120×120".into(),
                    language: Some("IMG".into()),
                    image_path: Some("/images/dup-flat.png".into()),
                    width: Some(120),
                    height: Some(120),
                    byte_size: 160,
                    ocr_text: None,
                    html_content: None,
                    source_app: None,
                    content_hash: "hash-flat".into(),
                    pinned: false,
                    collection: None,
                    mcp_shared: false,
                    expires_at: None,
                },
                2000,
            )
            .unwrap();
        let (rev2, cleanup5) = db
            .revert_clip_to_original(&saved.id, Some(120), Some(120), 160, "hash-flat")
            .unwrap();
        assert_eq!(rev2.content_hash, "hash-flat");
        assert!(cleanup5.contains(&"/images/dup-flat.png".to_string()));
    }
}

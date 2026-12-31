use std::collections::BTreeSet;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::{DateTime, SecondsFormat};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::classifier::{ClipKind, hash_bytes};
use crate::config::{MCP_AGENT_SOURCE_APP, setting_keys};
use crate::db::{
    Clip, McpClient, McpClipQuery, NewClip, normalize_collection_path, now_ms,
    restrict_private_file,
};
use crate::redact::redact_text;

use super::{McpServer, paths};

const MAX_PUSH_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_READ_IMAGE_BYTES: u64 = 12 * 1024 * 1024;
const MAX_RECENT_LATEST_LIMIT: i64 = 10;
const DEFAULT_SEARCH_LIMIT: i64 = 10;
const DEFAULT_SEARCH_MAX_CHARS: usize = 4_000;
const MIN_SEARCH_MAX_CHARS: usize = 200;
const MAX_SEARCH_MAX_CHARS: usize = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ToolScope {
    Read,
    Push,
    WriteScratchpad,
}

#[derive(Debug, Clone, Copy)]
struct ToolAnnotations {
    read_only: bool,
    destructive: bool,
    idempotent: bool,
}

struct ToolSpec {
    name: &'static str,
    description: &'static str,
    scope: ToolScope,
    annotations: ToolAnnotations,
    input_schema: fn() -> Value,
    handler: fn(&McpServer, &McpClient, &Value) -> Value,
}

const READ_ONLY: ToolAnnotations = ToolAnnotations {
    read_only: true,
    destructive: false,
    idempotent: true,
};

const WRITE_TOOL: ToolAnnotations = ToolAnnotations {
    read_only: false,
    destructive: false,
    idempotent: false,
};

const DESTRUCTIVE_WRITE_TOOL: ToolAnnotations = ToolAnnotations {
    read_only: false,
    destructive: true,
    idempotent: false,
};

fn empty_schema() -> Value {
    json!({ "type": "object", "properties": {}, "additionalProperties": false })
}

fn collection_kind_props() -> Value {
    json!({
        "collection": {
            "type": "string",
            "description": "Optional collection path filter (exact path or nested sub-collections)."
        },
        "kind": {
            "type": "string",
            "enum": ["text", "code", "image", "link", "color", "file"],
            "description": "Optional clip kind filter."
        }
    })
}

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "tote_get_pinned",
        description: "Return clips marked Share with agents in Tote. Supports optional collection and kind filters. All text is deterministically redacted.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            let mut props = collection_kind_props();
            props["limit"] = json!({
                "type": "integer", "minimum": 1, "maximum": 100, "default": 25,
                "description": "Maximum number of clips to return."
            });
            json!({ "type": "object", "properties": props, "additionalProperties": false })
        },
        handler: tool_get_pinned,
    },
    ToolSpec {
        name: "tote_read_latest",
        description: "Return the user's latest clipboard clip(s) (redacted). When limit is 1 (default) and the latest clip is an image/screenshot, returns a native MCP image block plus OCR metadata. Disabled unless 'Allow latest clips' is enabled in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_RECENT_LATEST_LIMIT,
                        "default": 1,
                        "description": "Number of recent clips to return (1 returns a single clip including native image data for screenshots; 2–10 returns a list)."
                    }
                },
                "additionalProperties": false
            })
        },
        handler: tool_read_latest,
    },
    ToolSpec {
        name: "tote_search",
        description: "Full-text search (FTS5) over clips marked Share with agents only. Runs strict AND first and falls back to BM25-ranked OR on multi-word queries with zero exact matches. Long clip bodies are truncated to max_chars (call tote_get_clip for full text).",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            let mut props = collection_kind_props();
            props["query"] = json!({
                "type": "string",
                "description": "Search terms matching clip content, OCR text, source app, or collection."
            });
            props["limit"] = json!({
                "type": "integer",
                "minimum": 1,
                "maximum": 100,
                "default": DEFAULT_SEARCH_LIMIT
            });
            props["max_chars"] = json!({
                "type": "integer",
                "minimum": MIN_SEARCH_MAX_CHARS,
                "maximum": MAX_SEARCH_MAX_CHARS,
                "default": DEFAULT_SEARCH_MAX_CHARS,
                "description": "Max characters of content returned per clip before truncating (use tote_get_clip for full text)."
            });
            json!({ "type": "object", "properties": props, "required": ["query"], "additionalProperties": false })
        },
        handler: tool_search,
    },
    ToolSpec {
        name: "tote_get_clip",
        description: "Return the full redacted content of a single allowed clip by ID (marked Share with agents, or recent when 'Allow latest clips' is enabled). Useful after a truncated tote_search result.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Clip ID returned by tote_search, tote_get_pinned, or tote_read_latest." }
                },
                "required": ["id"],
                "additionalProperties": false
            })
        },
        handler: tool_get_clip,
    },
    ToolSpec {
        name: "tote_get_image",
        description: "Return an image clip as a native MCP image content block plus redacted OCR metadata. Works for clips marked Share with agents, referenced in a shared Context Bundle, or recent when 'Allow latest clips' is enabled.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            json!({
                "type": "object",
                "properties": { "id": { "type": "string", "description": "Clip ID (or image filename stem from a shared Context Bundle) of an allowed image." } },
                "required": ["id"],
                "additionalProperties": false
            })
        },
        handler: tool_get_image,
    },
    ToolSpec {
        name: "tote_list_collections",
        description: "List collection names visible to this MCP client.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: empty_schema,
        handler: tool_list_collections,
    },
    ToolSpec {
        name: "tote_list_scratchpads",
        description: "List active scratchpad tab titles, pinned status, and last-updated timestamps in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: empty_schema,
        handler: tool_list_scratchpads,
    },
    ToolSpec {
        name: "tote_read_scratchpad",
        description: "Read a named scratchpad tab from Tote (case-insensitive match, redacted).",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: || {
            json!({
                "type": "object",
                "properties": { "title": { "type": "string", "description": "Title of the scratchpad tab." } },
                "required": ["title"],
                "additionalProperties": false
            })
        },
        handler: tool_read_scratchpad,
    },
    ToolSpec {
        name: "tote_write_scratchpad",
        description: "Create, replace, or append to a named scratchpad tab in Tote.",
        scope: ToolScope::WriteScratchpad,
        annotations: DESTRUCTIVE_WRITE_TOOL,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "Title of the scratchpad tab." },
                    "content": { "type": "string", "description": "Markdown or plain text content." },
                    "mode": { "type": "string", "enum": ["replace", "append"], "default": "replace" }
                },
                "required": ["title", "content"],
                "additionalProperties": false
            })
        },
        handler: tool_write_scratchpad,
    },
    ToolSpec {
        name: "tote_push",
        description: "Push a clean snippet, shell command, SQL query, or draft to Tote's From agent shelf and (by default) straight to the user's system clipboard so they can press Ctrl+V immediately.",
        scope: ToolScope::Push,
        annotations: WRITE_TOOL,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "content": { "type": "string", "description": "Text or code snippet to push." },
                    "collection": { "type": "string", "description": "Optional collection name." },
                    "pinned": { "type": "boolean", "default": false },
                    "copy": {
                        "type": "boolean",
                        "default": true,
                        "description": "Copy to the system clipboard immediately so the user can press Ctrl+V (default: true)."
                    }
                },
                "required": ["content"],
                "additionalProperties": false
            })
        },
        handler: tool_push,
    },
    ToolSpec {
        name: "tote_push_image",
        description: "Push a local PNG, JPEG, WebP, or GIF image (up to 20 MB) into Tote's From agent shelf.",
        scope: ToolScope::Push,
        annotations: WRITE_TOOL,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute local path to a PNG, JPEG, WebP, or GIF image." },
                    "collection": { "type": "string" },
                    "pinned": { "type": "boolean", "default": false },
                    "ocr_text": { "type": "string", "description": "Optional caption or extracted text for search." },
                    "copy": {
                        "type": "boolean",
                        "default": false,
                        "description": "Also copy the image to the system clipboard (default: false)."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            })
        },
        handler: tool_push_image,
    },
    ToolSpec {
        name: "tote_bundle",
        description: "Return the latest redacted Context Bundle marked Share with agents in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY,
        input_schema: empty_schema,
        handler: tool_bundle,
    },
];

pub(super) fn tool_definitions() -> Value {
    Value::Array(
        TOOLS
            .iter()
            .map(|spec| {
                json!({
                    "name": spec.name,
                    "description": spec.description,
                    "inputSchema": (spec.input_schema)(),
                    "annotations": {
                        "readOnlyHint": spec.annotations.read_only,
                        "destructiveHint": spec.annotations.destructive,
                        "idempotentHint": spec.annotations.idempotent,
                    },
                })
            })
            .collect(),
    )
}

pub(super) fn tool_scope(name: &str) -> Option<ToolScope> {
    TOOLS.iter().find(|spec| spec.name == name).map(|s| s.scope)
}

pub(super) fn dispatch_tool(
    server: &McpServer,
    client: &McpClient,
    name: &str,
    args: &Value,
) -> Value {
    match TOOLS.iter().find(|spec| spec.name == name) {
        Some(spec) => (spec.handler)(server, client, args),
        None => fail_tool(
            server,
            name,
            "failure",
            "unknown tool",
            &format!("Unknown tool: {name}"),
        ),
    }
}

pub(super) fn tool_error(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

fn fail_tool(server: &McpServer, tool: &str, outcome: &str, reason: &str, message: &str) -> Value {
    server.audit(tool, outcome, 0, Some(reason));
    tool_error(message)
}

fn tool_text(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": false })
}

fn tool_json(value: &Value) -> Value {
    tool_text(&serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string()))
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn format_iso_utc(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Secs, true))
        .unwrap_or_else(|| ms.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RedactedClipDto {
    id: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ocr_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    collection: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    #[serde(rename = "shared", skip_serializing_if = "is_false")]
    mcp_shared: bool,
    #[serde(skip_serializing_if = "is_false")]
    truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_chars: Option<usize>,
    updated: String,
}

impl RedactedClipDto {
    fn truncate_content(&mut self, max_chars: usize) {
        let Some(ref text) = self.content else {
            return;
        };
        let total = text.chars().count();
        if total <= max_chars {
            return;
        }
        let clipped: String = text.chars().take(max_chars).collect();
        self.content = Some(clipped);
        self.truncated = true;
        self.total_chars = Some(total);
    }
}

impl From<&Clip> for RedactedClipDto {
    fn from(clip: &Clip) -> Self {
        let content = redact_text(&clip.content);
        let content = (!content.trim().is_empty()).then_some(content);
        let ocr_text = clip
            .ocr_text
            .as_deref()
            .map(redact_text)
            .filter(|s| !s.trim().is_empty());

        Self {
            id: clip.id.clone(),
            kind: clip.kind.as_str().to_string(),
            content,
            language: clip.language.clone(),
            image_path: clip.image_path.clone(),
            width: clip.width,
            height: clip.height,
            ocr_text,
            source_app: clip.source_app.clone(),
            collection: clip.collection.clone(),
            pinned: clip.pinned,
            mcp_shared: clip.mcp_shared,
            truncated: false,
            total_chars: None,
            updated: format_iso_utc(clip.updated_at),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RedactedScratchpadDto {
    title: String,
    content: String,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    updated: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScratchpadSummaryDto {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    updated: String,
}

fn parse_requested_kind(args: &Value) -> Option<ClipKind> {
    let raw = args.get("kind").and_then(Value::as_str)?.trim();
    match raw.to_ascii_lowercase().as_str() {
        "text" => Some(ClipKind::Text),
        "code" => Some(ClipKind::Code),
        "image" => Some(ClipKind::Image),
        "link" => Some(ClipKind::Link),
        "color" => Some(ClipKind::Color),
        "file" => Some(ClipKind::File),
        _ => None,
    }
}

fn tool_get_pinned(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(25)
        .clamp(1, 100);
    let requested_col = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    let requested_kind = parse_requested_kind(args);
    let query = McpClipQuery {
        allowed_collections: client.allowed_collections.as_deref(),
        collection: requested_col.as_deref(),
        kind: requested_kind,
        limit,
    };
    match server.db().list_mcp_allowed_clips_filtered(&query) {
        Ok(clips) => {
            let dtos: Vec<RedactedClipDto> = clips.iter().map(RedactedClipDto::from).collect();
            server.audit("tote_get_pinned", "success", dtos.len() as i64, None);
            tool_json(&json!({ "clips": dtos }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_get_pinned", "failure", &msg, &msg)
        }
    }
}

fn tool_read_latest(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    if !server
        .db()
        .get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST)
    {
        return fail_tool(
            server,
            "tote_read_latest",
            "denied",
            "read_latest disabled",
            "tote_read_latest is disabled by default. Enable 'Allow latest clips' in Tote -> Settings -> Clipboard.",
        );
    }

    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(1)
        .clamp(1, MAX_RECENT_LATEST_LIMIT);
    let fetch_limit = (limit * 4).clamp(20, 100);

    match server.db().list_recent_clips(fetch_limit) {
        Ok(clips) => {
            let allowed: Vec<Clip> = clips
                .into_iter()
                .filter(|clip| client.allows_collection(clip.collection.as_deref()))
                .take(limit as usize)
                .collect();

            if limit == 1 {
                let Some(clip) = allowed.into_iter().next() else {
                    server.audit("tote_read_latest", "success", 0, None);
                    return tool_json(&json!(null));
                };
                if clip.kind == ClipKind::Image {
                    match build_image_tool_result(&clip, server.images_dir()) {
                        Ok(result) => {
                            server.audit("tote_read_latest", "success", 1, None);
                            return result;
                        }
                        Err((_reason, note)) => {
                            server.audit(
                                "tote_read_latest",
                                "success",
                                1,
                                Some("image metadata fallback"),
                            );
                            let mut payload = serde_json::to_value(RedactedClipDto::from(&clip))
                                .unwrap_or_else(|_| json!({}));
                            if let Some(obj) = payload.as_object_mut() {
                                obj.insert("imageNote".to_string(), json!(note));
                            }
                            return tool_json(&payload);
                        }
                    }
                }
                server.audit("tote_read_latest", "success", 1, None);
                return tool_json(&json!(RedactedClipDto::from(&clip)));
            }

            let dtos: Vec<RedactedClipDto> = allowed.iter().map(RedactedClipDto::from).collect();
            server.audit("tote_read_latest", "success", dtos.len() as i64, None);
            tool_json(&json!({ "clips": dtos }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_read_latest", "failure", &msg, &msg)
        }
    }
}

/// Tokenizes text identically to SQLite FTS5's `unicode61` tokenizer (splitting on
/// punctuation and underscores) so post-redaction filtering never drops snake_case hits.
fn tokenize_search_terms(raw: &str) -> Vec<String> {
    let mut terms = Vec::new();
    let mut current = String::new();
    for ch in raw.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                current.push(lc);
            }
        } else if !current.is_empty() {
            terms.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        terms.push(current);
    }
    terms
}

fn strip_redaction_placeholders(text: &str) -> std::borrow::Cow<'_, str> {
    static PLACEHOLDER_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\[[A-Z_]+ redacted\]").expect("valid placeholder regex")
    });
    PLACEHOLDER_RE.replace_all(text, " ")
}

fn redacted_dto_match_count(dto: &RedactedClipDto, terms: &[String]) -> usize {
    if terms.is_empty() {
        return 0;
    }
    let haystacks = [
        dto.content.as_deref().unwrap_or(""),
        dto.ocr_text.as_deref().unwrap_or(""),
        dto.source_app.as_deref().unwrap_or(""),
        dto.collection.as_deref().unwrap_or(""),
    ];
    let mut tokens = Vec::new();
    for field in haystacks {
        let stripped = strip_redaction_placeholders(field);
        tokens.extend(tokenize_search_terms(&stripped));
    }
    terms
        .iter()
        .filter(|term| tokens.iter().any(|tok| tok.starts_with(term.as_str())))
        .count()
}

fn tool_search(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(query) = args.get("query").and_then(Value::as_str) else {
        return fail_tool(
            server,
            "tote_search",
            "failure",
            "missing query",
            "Missing required argument: query",
        );
    };
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(DEFAULT_SEARCH_LIMIT)
        .clamp(1, 100);
    let max_chars = args
        .get("max_chars")
        .and_then(Value::as_u64)
        .map(|v| (v as usize).clamp(MIN_SEARCH_MAX_CHARS, MAX_SEARCH_MAX_CHARS))
        .unwrap_or(DEFAULT_SEARCH_MAX_CHARS);
    let requested_col = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    let requested_kind = parse_requested_kind(args);
    let fetch_limit = (limit * 2).clamp(20, 200);
    let sql_query = McpClipQuery {
        allowed_collections: client.allowed_collections.as_deref(),
        collection: requested_col.as_deref(),
        kind: requested_kind,
        limit: fetch_limit,
    };
    let query_terms = tokenize_search_terms(query);

    let run_pass = |match_any: bool| -> crate::error::ToteResult<Vec<RedactedClipDto>> {
        let clips = server
            .db()
            .search_mcp_allowed_clips_filtered(query, match_any, &sql_query)?;
        // Post-filter on full redacted text before truncating so FTS5 cannot act as a secret oracle.
        let mut matched: Vec<(usize, i64, RedactedClipDto)> = clips
            .iter()
            .filter_map(|clip| {
                let dto = RedactedClipDto::from(clip);
                let hits = redacted_dto_match_count(&dto, &query_terms);
                let ok = if query_terms.is_empty() {
                    true
                } else if match_any {
                    hits > 0
                } else {
                    hits == query_terms.len()
                };
                ok.then_some((hits, clip.updated_at, dto))
            })
            .collect();
        // Re-rank matches strictly by redacted term hits + recency on both passes so
        // unredacted secret tokens in FTS5 cannot skew BM25 ordering.
        matched.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let dtos: Vec<RedactedClipDto> = matched
            .into_iter()
            .take(limit as usize)
            .map(|(_, _, mut dto)| {
                dto.truncate_content(max_chars);
                dto
            })
            .collect();
        Ok(dtos)
    };

    match run_pass(false) {
        Ok(mut dtos) => {
            let mut match_mode = "all";
            if dtos.is_empty()
                && query_terms.len() >= 2
                && let Ok(relaxed) = run_pass(true)
                && !relaxed.is_empty()
            {
                dtos = relaxed;
                match_mode = "any";
            }
            server.audit("tote_search", "success", dtos.len() as i64, None);
            tool_json(&json!({ "clips": dtos, "matchMode": match_mode }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_search", "failure", &msg, &msg)
        }
    }
}

fn tool_get_clip(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(id) = args
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return fail_tool(
            server,
            "tote_get_clip",
            "failure",
            "missing id",
            "Missing required argument: id",
        );
    };

    let clip = match server.db().get_mcp_allowed_clip(id) {
        Ok(Some(c)) => Some(c),
        Ok(None) => {
            if server
                .db()
                .get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST)
            {
                server.db().list_recent_clips(40).ok().and_then(|recent| {
                    recent
                        .into_iter()
                        .filter(|c| client.allows_collection(c.collection.as_deref()))
                        .take(MAX_RECENT_LATEST_LIMIT as usize)
                        .find(|c| c.id == id)
                })
            } else {
                None
            }
        }
        Err(err) => {
            let msg = err.to_string();
            return fail_tool(server, "tote_get_clip", "failure", &msg, &msg);
        }
    };

    let Some(clip) = clip else {
        return fail_tool(
            server,
            "tote_get_clip",
            "denied",
            "clip not shared or missing",
            "Clip not found or not shared with MCP clients.",
        );
    };
    if !client.allows_collection(clip.collection.as_deref()) {
        return fail_tool(
            server,
            "tote_get_clip",
            "denied",
            "collection restricted",
            "This client is not allowed to read clips from that collection.",
        );
    }

    server.audit("tote_get_clip", "success", 1, None);
    tool_json(&json!(RedactedClipDto::from(&clip)))
}

fn mime_type_for_image_bytes(bytes: &[u8]) -> Option<&'static str> {
    match detect_image_extension(bytes)? {
        "png" => Some("image/png"),
        "jpg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn fence_opener(trimmed: &str) -> Option<(char, usize)> {
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == first).count();
    (count >= 3).then_some((first, count))
}

fn is_fence_closer(trimmed: &str, ch: char, min_len: usize) -> bool {
    let count = trimmed.chars().take_while(|&c| c == ch).count();
    count >= min_len && trimmed[count..].trim().is_empty()
}

fn is_screenshot_metadata_line(trimmed: &str) -> bool {
    trimmed.starts_with("- Image ID:")
        || trimmed.starts_with("- Clip ID:")
        || trimmed.starts_with("- Image path:")
        || trimmed.starts_with("- Image:")
        || trimmed.starts_with("- Dimensions:")
        || trimmed.starts_with("- OCR text:")
}

fn parse_bundle_image_refs(bundle: &str) -> (BTreeSet<String>, Vec<String>) {
    #[derive(Copy, Clone, PartialEq, Eq)]
    enum Section {
        None,
        /// Current `compileContextBundle` format: `**Screenshot**` followed only by contiguous metadata bullets.
        InlineScreenshot,
        /// Legacy format: `## Screenshot ...` or `## Clip ...` until the next `## ` heading or `---`.
        LegacyHeading,
    }

    let mut ids = BTreeSet::new();
    let mut paths = Vec::new();
    let mut active_fence: Option<(char, usize)> = None;
    let mut section = Section::None;

    for line in bundle.lines() {
        let trimmed = line.trim();
        if let Some((ch, min_len)) = active_fence {
            if is_fence_closer(trimmed, ch, min_len) {
                active_fence = None;
            }
            continue;
        }
        if let Some(opener) = fence_opener(trimmed) {
            active_fence = Some(opener);
            if section == Section::InlineScreenshot {
                section = Section::None;
            }
            continue;
        }
        if let Some(heading) = trimmed.strip_prefix("## ") {
            let h = heading.trim();
            section = if h.starts_with("Screenshot") || h.starts_with("Clip ") {
                Section::LegacyHeading
            } else {
                Section::None
            };
            continue;
        }
        if trimmed == "**Screenshot**" {
            section = Section::InlineScreenshot;
            continue;
        }
        if trimmed == "---" {
            section = Section::None;
            continue;
        }

        match section {
            Section::None => continue,
            Section::InlineScreenshot => {
                if !is_screenshot_metadata_line(trimmed) {
                    section = Section::None;
                    continue;
                }
            }
            Section::LegacyHeading => {}
        }

        if let Some(rest) = trimmed
            .strip_prefix("- Image ID:")
            .or_else(|| trimmed.strip_prefix("- Clip ID:"))
        {
            let val = rest.trim().trim_matches('`').trim();
            if !val.is_empty() {
                ids.insert(val.to_string());
            }
        } else if let Some(rest) = trimmed.strip_prefix("- Image path:") {
            let val = rest.trim().trim_matches('`').trim();
            if !val.is_empty() {
                paths.push(val.to_string());
            }
        }
    }
    (ids, paths)
}

fn is_clip_unexpired(clip: &Clip, now: i64) -> bool {
    clip.pinned || clip.expires_at.is_none_or(|exp| exp > now)
}

fn is_safe_local_absolute_path(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        )
    }
    #[cfg(not(windows))]
    {
        true
    }
}

fn read_bounded_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, &'static str> {
    use std::io::Read;

    // Stat before open so FIFOs / named pipes fail fast without blocking File::open.
    let pre_meta = std::fs::metadata(path).map_err(|_| "image file missing")?;
    if !pre_meta.is_file() {
        return Err("not a regular file");
    }
    let file = std::fs::File::open(path).map_err(|_| "image file missing")?;
    let meta = file.metadata().map_err(|_| "image file missing")?;
    if !meta.is_file() {
        return Err("not a regular file");
    }
    let mut buf = Vec::new();
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "read error")?;
    if buf.is_empty() || (buf.len() as u64) > max_bytes {
        return Err("image exceeds size limit");
    }
    Ok(buf)
}

fn build_image_tool_result(
    clip: &Clip,
    images_dir: Option<&Path>,
) -> Result<Value, (&'static str, String)> {
    let Some(raw_path) = clip.image_path.as_deref() else {
        return Err((
            "missing image path",
            "Image clip has no stored file path.".to_string(),
        ));
    };
    let Some(dir) = images_dir else {
        return Err((
            "images dir unavailable",
            "Tote images directory is not configured for this MCP instance.".to_string(),
        ));
    };

    let canonical_file = std::fs::canonicalize(raw_path).map_err(|_| {
        (
            "image file missing",
            "Stored image file is missing on disk.".to_string(),
        )
    })?;
    let canonical_dir = std::fs::canonicalize(dir).map_err(|_| {
        (
            "images dir missing",
            "Tote images directory is unavailable.".to_string(),
        )
    })?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err((
            "image path outside images_dir",
            "Image path is outside Tote's images directory.".to_string(),
        ));
    }

    let bytes = read_bounded_file(&canonical_file, MAX_READ_IMAGE_BYTES).map_err(|reason| {
        let msg = match reason {
            "image exceeds size limit" => {
                "Image file is empty or exceeds the 12 MB MCP transfer limit.".to_string()
            }
            _ => "Stored image file could not be read.".to_string(),
        };
        (reason, msg)
    })?;
    let Some(mime) = mime_type_for_image_bytes(&bytes) else {
        return Err((
            "unsupported image format",
            "Stored image has an unsupported format.".to_string(),
        ));
    };

    let metadata = json!({
        "id": clip.id,
        "kind": clip.kind.as_str(),
        "width": clip.width,
        "height": clip.height,
        "sourceApp": clip.source_app,
        "collection": clip.collection,
        "ocrText": clip.ocr_text.as_deref().map(redact_text),
        "updated": format_iso_utc(clip.updated_at),
    });

    Ok(json!({
        "content": [
            { "type": "image", "data": B64.encode(bytes), "mimeType": mime },
            { "type": "text", "text": serde_json::to_string(&metadata).unwrap_or_else(|_| "{}".to_string()) }
        ],
        "isError": false,
    }))
}

fn resolve_mcp_allowed_image_clip(
    server: &McpServer,
    client: &McpClient,
    id: &str,
) -> crate::error::ToteResult<Option<Clip>> {
    if let Some(clip) = server.db().get_mcp_allowed_clip(id)? {
        return Ok(Some(clip));
    }

    if server
        .db()
        .get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST)
    {
        let recent = server.db().list_recent_clips(40)?;
        if let Some(clip) = recent
            .into_iter()
            .filter(|c| client.allows_collection(c.collection.as_deref()))
            .take(MAX_RECENT_LATEST_LIMIT as usize)
            .find(|c| c.id == id && c.kind == ClipKind::Image)
        {
            return Ok(Some(clip));
        }
    }

    if client.allowed_collections.is_some() {
        return Ok(None);
    }

    let bundles = server.db().list_shared_bundles(50)?;
    if bundles.is_empty() {
        return Ok(None);
    }

    let mut bundle_ids = BTreeSet::new();
    let mut bundle_paths = Vec::new();
    for bundle in &bundles {
        let (ids, paths) = parse_bundle_image_refs(bundle);
        bundle_ids.extend(ids);
        bundle_paths.extend(paths);
    }
    if bundle_ids.is_empty() && bundle_paths.is_empty() {
        return Ok(None);
    }

    let now = now_ms();
    if let Some(clip) = server.db().get_clip(id)?
        && clip.kind == ClipKind::Image
        && is_clip_unexpired(&clip, now)
    {
        let matched_by_id = bundle_ids.contains(&clip.id);
        let matched_by_path = clip.image_path.as_deref().is_some_and(|clip_path| {
            bundle_paths.iter().any(|bp| {
                bp == clip_path
                    || Path::new(bp)
                        .file_name()
                        .zip(Path::new(clip_path).file_name())
                        .is_some_and(|(a, b)| a == b)
            })
        });
        if matched_by_id || matched_by_path {
            return Ok(Some(clip));
        }
    }

    // Annotated images keep their original clip ID while gaining a new UUID filename,
    // so bundles compiled before Clip ID lines were emitted can still be resolved by stem.
    for path in &bundle_paths {
        let Some(file_name) = path.rsplit(['/', '\\']).next() else {
            continue;
        };
        let stem_matches = Path::new(file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|stem| stem == id);
        if !stem_matches {
            continue;
        }
        let found = match server.db().get_image_clip_by_path(path)? {
            Some(clip) => Some(clip),
            None => match server.images_dir() {
                Some(dir) => server
                    .db()
                    .get_image_clip_by_path(&dir.join(file_name).to_string_lossy())?,
                None => None,
            },
        };
        if let Some(clip) = found
            && is_clip_unexpired(&clip, now)
        {
            return Ok(Some(clip));
        }
    }

    Ok(None)
}

fn tool_get_image(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(id) = args
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return fail_tool(
            server,
            "tote_get_image",
            "failure",
            "missing id",
            "Missing required argument: id",
        );
    };

    let clip = match resolve_mcp_allowed_image_clip(server, client, id) {
        Ok(Some(clip)) => clip,
        Ok(None) => {
            return fail_tool(
                server,
                "tote_get_image",
                "denied",
                "clip not shared or missing",
                "Image clip not found or not shared with MCP clients.",
            );
        }
        Err(err) => {
            let msg = err.to_string();
            return fail_tool(server, "tote_get_image", "failure", &msg, &msg);
        }
    };

    if !client.allows_collection(clip.collection.as_deref()) {
        return fail_tool(
            server,
            "tote_get_image",
            "denied",
            "collection restricted",
            "This client is not allowed to read clips from that collection.",
        );
    }
    if clip.kind != ClipKind::Image {
        return fail_tool(
            server,
            "tote_get_image",
            "failure",
            "clip is not an image",
            "Requested clip is not an image.",
        );
    }

    match build_image_tool_result(&clip, server.images_dir()) {
        Ok(result) => {
            server.audit("tote_get_image", "success", 1, None);
            result
        }
        Err((reason, msg)) => fail_tool(server, "tote_get_image", "failure", reason, &msg),
    }
}

fn tool_list_collections(server: &McpServer, client: &McpClient, _args: &Value) -> Value {
    match server.db().list_mcp_allowed_collections() {
        Ok(cols) => {
            let collections: Vec<String> = cols
                .into_iter()
                .filter(|col| client.allows_collection(Some(col)))
                .collect();
            server.audit(
                "tote_list_collections",
                "success",
                collections.len() as i64,
                None,
            );
            tool_json(&json!({ "collections": collections }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_list_collections", "failure", &msg, &msg)
        }
    }
}

fn tool_list_scratchpads(server: &McpServer, _client: &McpClient, _args: &Value) -> Value {
    match server.db().list_scratchpads() {
        Ok(pads) => {
            let dtos: Vec<ScratchpadSummaryDto> = pads
                .into_iter()
                .map(|pad| ScratchpadSummaryDto {
                    id: pad.id,
                    title: pad.title,
                    pinned: pad.pinned,
                    updated: format_iso_utc(pad.updated_at),
                })
                .collect();
            server.audit("tote_list_scratchpads", "success", dtos.len() as i64, None);
            tool_json(&json!({ "scratchpads": dtos }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_list_scratchpads", "failure", &msg, &msg)
        }
    }
}

fn tool_read_scratchpad(server: &McpServer, _client: &McpClient, args: &Value) -> Value {
    let Some(title) = args.get("title").and_then(Value::as_str) else {
        return fail_tool(
            server,
            "tote_read_scratchpad",
            "failure",
            "missing title",
            "Missing required argument: title",
        );
    };

    match server.db().get_scratchpad_by_title(title) {
        Ok(Some(pad)) => {
            server.audit("tote_read_scratchpad", "success", 1, None);
            tool_json(&json!(RedactedScratchpadDto {
                title: pad.title,
                content: redact_text(&pad.content),
                pinned: pad.pinned,
                updated: format_iso_utc(pad.updated_at),
            }))
        }
        Ok(None) => fail_tool(
            server,
            "tote_read_scratchpad",
            "failure",
            "not found",
            &format!("Scratchpad tab '{title}' not found"),
        ),
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_read_scratchpad", "failure", &msg, &msg)
        }
    }
}

fn tool_write_scratchpad(server: &McpServer, _client: &McpClient, args: &Value) -> Value {
    let Some(title) = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return fail_tool(
            server,
            "tote_write_scratchpad",
            "failure",
            "missing title",
            "Missing required argument: title",
        );
    };
    let Some(content) = args.get("content").and_then(Value::as_str) else {
        return fail_tool(
            server,
            "tote_write_scratchpad",
            "failure",
            "missing content",
            "Missing required argument: content",
        );
    };
    let mode = args
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("replace");
    if mode != "replace" && mode != "append" {
        return fail_tool(
            server,
            "tote_write_scratchpad",
            "failure",
            "invalid mode",
            "mode must be 'replace' or 'append'",
        );
    }

    let result = match server.db().get_scratchpad_by_title(title) {
        Ok(Some(existing)) => {
            let next_content = if mode == "append" && !existing.content.trim().is_empty() {
                format!("{}\n\n{content}", existing.content.trim_end())
            } else {
                content.to_string()
            };
            server
                .db()
                .save_scratchpad(&existing.id, None, &next_content, None)
        }
        Ok(None) => server.db().create_scratchpad(title).and_then(|created| {
            server
                .db()
                .save_scratchpad(&created.id, None, content, None)
        }),
        Err(err) => Err(err),
    };

    match result {
        Ok(pad) => {
            if server.ipc_enabled() {
                paths::notify_desktop_mcp_updated(server.db());
            }
            server.audit("tote_write_scratchpad", "success", 1, Some(mode));
            tool_json(
                &json!({ "id": pad.id, "title": pad.title, "updated": format_iso_utc(pad.updated_at) }),
            )
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_write_scratchpad", "failure", &msg, &msg)
        }
    }
}

fn tool_push(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(content) = args.get("content").and_then(Value::as_str) else {
        return fail_tool(
            server,
            "tote_push",
            "failure",
            "missing content",
            "Missing required argument: content",
        );
    };
    if content.trim().is_empty() {
        return fail_tool(
            server,
            "tote_push",
            "failure",
            "empty content",
            "content must not be empty",
        );
    }
    let collection = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    if !client.allows_collection(collection.as_deref()) {
        return fail_tool(
            server,
            "tote_push",
            "denied",
            "collection restricted",
            "This client is not allowed to push clips to that collection.",
        );
    }
    let requested_pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
    let copy = args.get("copy").and_then(Value::as_bool).unwrap_or(true);

    let ts = now_ms();
    let mut new_clip = NewClip::from_text(
        content.to_string(),
        Some(MCP_AGENT_SOURCE_APP.to_string()),
        ts,
    );
    let existing_is_non_agent = server
        .db()
        .get_clip_source_by_hash(&new_clip.content_hash)
        .ok()
        .flatten()
        .is_some_and(|src| src.as_deref() != Some(MCP_AGENT_SOURCE_APP));
    // Agent-pushed clips belong in "From agent" (inbox), not automatically
    // re-exposed under "Shared with agents" (user opt-in outbox).
    new_clip.mcp_shared = false;
    new_clip.pinned = requested_pinned && !existing_is_non_agent;
    if existing_is_non_agent {
        // Preserve existing user clip ownership and collection on hash collision so
        // repeated pushes cannot hijack the clip or bypass the pin-escalation guard.
        new_clip.source_app = None;
        new_clip.collection = None;
    } else {
        new_clip.collection = collection;
    }

    match server.db().upsert_clip_at(new_clip, ts) {
        Ok(clip) => {
            let copied = if server.ipc_enabled() {
                if copy {
                    paths::notify_desktop_copy_clip(server.db(), &clip.id)
                } else {
                    paths::notify_desktop_mcp_updated(server.db());
                    false
                }
            } else {
                false
            };
            server.audit("tote_push", "success", 1, None);
            tool_json(&json!({ "id": clip.id, "kind": clip.kind.as_str(), "copied": copied }))
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_push", "failure", &msg, &msg)
        }
    }
}

fn detect_image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    None
}

fn parse_png_dimensions(bytes: &[u8]) -> Option<(i64, i64)> {
    if bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as i64;
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]) as i64;
    if w > 0 && h > 0 { Some((w, h)) } else { None }
}

fn tool_push_image(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(raw_path) = args.get("path").and_then(Value::as_str).map(str::trim) else {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "missing path",
            "Missing required argument: path",
        );
    };
    if raw_path.is_empty() {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "empty path",
            "path must not be empty",
        );
    }
    let collection = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    if !client.allows_collection(collection.as_deref()) {
        return fail_tool(
            server,
            "tote_push_image",
            "denied",
            "collection restricted",
            "This client is not allowed to push images to that collection.",
        );
    }
    let Some(images_dir) = server.images_dir() else {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "images dir unavailable",
            "Tote images directory is not configured for this MCP instance.",
        );
    };

    let src = Path::new(raw_path);
    if !is_safe_local_absolute_path(src) {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "invalid image path",
            "path must be an absolute local filesystem path to an image file",
        );
    }
    let Ok(canonical_src) = std::fs::canonicalize(src) else {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "image unreadable",
            "Image file could not be read.",
        );
    };
    if !is_safe_local_absolute_path(&canonical_src) {
        return fail_tool(
            server,
            "tote_push_image",
            "denied",
            "non-local image path",
            "Image path must resolve to a local filesystem path.",
        );
    }
    if let Ok(canonical_images_dir) = std::fs::canonicalize(images_dir)
        && canonical_src.starts_with(&canonical_images_dir)
    {
        return fail_tool(
            server,
            "tote_push_image",
            "denied",
            "path inside images_dir",
            "Cannot re-import files directly from Tote's private images directory.",
        );
    }

    let bytes = match read_bounded_file(&canonical_src, MAX_PUSH_IMAGE_BYTES) {
        Ok(b) => b,
        Err("image exceeds size limit") => {
            return fail_tool(
                server,
                "tote_push_image",
                "failure",
                "invalid image size",
                "Image file must be non-empty and at most 20 MB.",
            );
        }
        Err(_) => {
            return fail_tool(
                server,
                "tote_push_image",
                "failure",
                "image unreadable",
                "Image file could not be read.",
            );
        }
    };
    let Some(ext) = detect_image_extension(&bytes) else {
        return fail_tool(
            server,
            "tote_push_image",
            "failure",
            "unsupported image format",
            "Unsupported image format. Use PNG, JPEG, WebP, or GIF.",
        );
    };

    if let Err(err) = std::fs::create_dir_all(images_dir) {
        let msg = format!("Could not create images directory: {err}");
        return fail_tool(server, "tote_push_image", "failure", &msg, &msg);
    }

    let content_hash = hash_bytes(&bytes);
    let file_id = Uuid::new_v4().to_string();
    let dest = images_dir.join(format!("{file_id}.{ext}"));
    if let Err(err) = std::fs::write(&dest, &bytes) {
        let msg = format!("Could not store image copy: {err}");
        return fail_tool(server, "tote_push_image", "failure", &msg, &msg);
    }
    restrict_private_file(&dest);

    let (width, height) = if ext == "png" {
        parse_png_dimensions(&bytes)
            .map(|(w, h)| (Some(w), Some(h)))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };
    let file_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Screenshot");
    let preview = match (width, height) {
        (Some(w), Some(h)) => format!("Image {w}×{h}"),
        _ => file_name.to_string(),
    };
    let ocr_text = args
        .get("ocr_text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let requested_pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
    let existing_is_non_agent = server
        .db()
        .get_clip_source_by_hash(&content_hash)
        .ok()
        .flatten()
        .is_some_and(|s| s.as_deref() != Some(MCP_AGENT_SOURCE_APP));
    let pinned = requested_pinned && !existing_is_non_agent;
    let copy = args.get("copy").and_then(Value::as_bool).unwrap_or(false);
    let dest_str = dest.to_string_lossy().into_owned();
    let ts = now_ms();

    let new_clip = NewClip {
        id: Some(file_id),
        kind: ClipKind::Image,
        content: preview.clone(),
        preview,
        language: Some("IMG".to_string()),
        image_path: Some(dest_str.clone()),
        width,
        height,
        byte_size: bytes.len() as i64,
        ocr_text,
        html_content: None,
        source_app: if existing_is_non_agent {
            None
        } else {
            Some(MCP_AGENT_SOURCE_APP.to_string())
        },
        content_hash,
        pinned,
        collection: if existing_is_non_agent {
            None
        } else {
            collection
        },
        mcp_shared: false,
        expires_at: None,
    };

    match server.db().upsert_clip_at(new_clip, ts) {
        Ok(clip) => {
            if clip.image_path.as_deref() != Some(dest_str.as_str()) {
                let _ = std::fs::remove_file(&dest);
            }
            let copied = if server.ipc_enabled() {
                if copy {
                    paths::notify_desktop_copy_clip(server.db(), &clip.id)
                } else {
                    paths::notify_desktop_mcp_updated(server.db());
                    false
                }
            } else {
                false
            };
            server.audit("tote_push_image", "success", 1, None);
            tool_json(&json!({
                "id": clip.id,
                "kind": clip.kind.as_str(),
                "path": clip.image_path,
                "width": clip.width,
                "height": clip.height,
                "byteSize": clip.byte_size,
                "copied": copied,
            }))
        }
        Err(err) => {
            let _ = std::fs::remove_file(&dest);
            let msg = err.to_string();
            fail_tool(server, "tote_push_image", "failure", &msg, &msg)
        }
    }
}

fn tool_bundle(server: &McpServer, client: &McpClient, _args: &Value) -> Value {
    if client.allowed_collections.is_some() {
        return fail_tool(
            server,
            "tote_bundle",
            "denied",
            "collection restricted",
            "Shared Context Bundles cannot be read by collection-restricted clients.",
        );
    }
    match server.db().get_shared_bundle() {
        Ok(Some(raw)) => {
            server.audit("tote_bundle", "success", 1, None);
            tool_text(&redact_text(&raw))
        }
        Ok(None) => {
            server.audit("tote_bundle", "success", 0, None);
            tool_text(
                "No shared Context Bundle. Create a bundle in Tote (Ctrl+B) and mark it Share with agents.",
            )
        }
        Err(err) => {
            let msg = err.to_string();
            fail_tool(server, "tote_bundle", "failure", &msg, &msg)
        }
    }
}

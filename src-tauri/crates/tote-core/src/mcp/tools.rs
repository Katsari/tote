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
use crate::db::{Clip, McpClient, NewClip, normalize_collection_path, now_ms};
use crate::redact::redact_text;

use super::McpServer;

const MAX_PUSH_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_READ_IMAGE_BYTES: u64 = 12 * 1024 * 1024;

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

const READ_ONLY_ANNOTATIONS: ToolAnnotations = ToolAnnotations {
    read_only: true,
    destructive: false,
    idempotent: true,
};

const WRITE_ANNOTATIONS: ToolAnnotations = ToolAnnotations {
    read_only: false,
    destructive: false,
    idempotent: false,
};

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "tote_get_pinned",
        description: "Return pinned or explicitly MCP-shared clips from Tote (text, code, or image metadata plus OCR text). Supports optional collection and kind filters. All text is deterministically redacted.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 100,
                        "default": 25,
                        "description": "Maximum number of clips to return."
                    },
                    "collection": {
                        "type": "string",
                        "description": "Optional collection path filter (matches exact path or nested sub-collections)."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["text", "code", "image", "link", "color", "file"],
                        "description": "Optional clip kind filter."
                    }
                },
                "additionalProperties": false
            })
        },
        handler: tool_get_pinned,
    },
    ToolSpec {
        name: "tote_read_latest",
        description: "Return the latest clipboard clip with metadata (redacted). Disabled by default unless the user enables 'Allow latest clip' in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            })
        },
        handler: tool_read_latest,
    },
    ToolSpec {
        name: "tote_search",
        description: "Full-text search (FTS5) over pinned or explicitly MCP-shared clips only. Supports optional collection and kind filters. Never returns private/unshared clips.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search terms matching clip content, OCR text, source app, or collection."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 100,
                        "default": 20
                    },
                    "collection": {
                        "type": "string",
                        "description": "Optional collection path filter (matches exact path or nested sub-collections)."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["text", "code", "image", "link", "color", "file"],
                        "description": "Optional clip kind filter."
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            })
        },
        handler: tool_search,
    },
    ToolSpec {
        name: "tote_get_image",
        description: "Return a pinned or MCP-shared image clip as a native MCP image content block plus redacted OCR metadata.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Clip ID of a pinned or MCP-shared image returned by tote_get_pinned or tote_search."
                    }
                },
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
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            })
        },
        handler: tool_list_collections,
    },
    ToolSpec {
        name: "tote_list_scratchpads",
        description: "List active scratchpad tab titles, pinned status, and last-updated timestamps in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            })
        },
        handler: tool_list_scratchpads,
    },
    ToolSpec {
        name: "tote_read_scratchpad",
        description: "Read a named scratchpad tab from Tote (case-insensitive match, redacted).",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Title of the scratchpad tab (for example, 'Notes' or 'Bug #412')."
                    }
                },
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
        annotations: WRITE_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Title of the scratchpad tab to update or create."
                    },
                    "content": {
                        "type": "string",
                        "description": "Markdown or plain text content to write."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["replace", "append"],
                        "default": "replace",
                        "description": "Whether to replace existing tab content or append to it."
                    }
                },
                "required": ["title", "content"],
                "additionalProperties": false
            })
        },
        handler: tool_write_scratchpad,
    },
    ToolSpec {
        name: "tote_push",
        description: "Insert a clean snippet, command, SQL query, or draft at the top of Tote so it is one click from pasting.",
        scope: ToolScope::Push,
        annotations: WRITE_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "content": {
                        "type": "string",
                        "description": "Text or code snippet to push onto the clipboard shelf."
                    },
                    "collection": {
                        "type": "string",
                        "description": "Optional collection name (for example, 'SQL' or 'Commands')."
                    },
                    "pinned": {
                        "type": "boolean",
                        "default": false,
                        "description": "Whether to pin the pushed clip."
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
        description: "Push a local image file (PNG, JPEG, WebP, or GIF, up to 20 MB) into Tote's image shelf under From agent so it renders as a thumbnail with optional OCR text.",
        scope: ToolScope::Push,
        annotations: WRITE_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute local filesystem path to a PNG, JPEG, WebP, or GIF image."
                    },
                    "collection": {
                        "type": "string",
                        "description": "Optional collection name (for example, 'Work/UI')."
                    },
                    "pinned": {
                        "type": "boolean",
                        "default": false,
                        "description": "Whether to pin the pushed image clip."
                    },
                    "ocr_text": {
                        "type": "string",
                        "description": "Optional caption or extracted text stored with the image for search."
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
        description: "Return the active redacted multi-item Context Bundle compiled in Tote.",
        scope: ToolScope::Read,
        annotations: READ_ONLY_ANNOTATIONS,
        input_schema: || {
            json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            })
        },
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
        None => {
            server.audit(name, "failure", 0, Some("unknown tool"));
            tool_error(&format!("Unknown tool: {name}"))
        }
    }
}

pub(super) fn tool_error(message: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": message }],
        "isError": true,
    })
}

fn tool_text(text: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": false,
    })
}

fn tool_json(value: &Value) -> Value {
    let text = serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    tool_text(&text)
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
    ocr_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    collection: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    #[serde(rename = "shared", skip_serializing_if = "is_false")]
    mcp_shared: bool,
    updated: String,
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
            ocr_text,
            source_app: clip.source_app.clone(),
            collection: clip.collection.clone(),
            pinned: clip.pinned,
            mcp_shared: clip.mcp_shared,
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

fn collection_matches_prefix(clip_collection: Option<&str>, requested: &str) -> bool {
    let Some(col) = clip_collection.and_then(normalize_collection_path) else {
        return false;
    };
    let req_lower = requested.to_ascii_lowercase();
    let col_lower = col.to_ascii_lowercase();
    col_lower == req_lower || col_lower.starts_with(&format!("{req_lower}/"))
}

fn filter_clips_for_query(
    clips: Vec<Clip>,
    client: &McpClient,
    args: &Value,
    limit: usize,
) -> Vec<RedactedClipDto> {
    let requested_col = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    let requested_kind = args
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    clips
        .iter()
        .filter(|clip| client.allows_collection(clip.collection.as_deref()))
        .filter(|clip| match requested_col.as_deref() {
            Some(req) => collection_matches_prefix(clip.collection.as_deref(), req),
            None => true,
        })
        .filter(|clip| match requested_kind.as_deref() {
            Some(kind) => clip.kind.as_str() == kind,
            None => true,
        })
        .take(limit)
        .map(RedactedClipDto::from)
        .collect()
}

fn tool_get_pinned(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(25)
        .clamp(1, 100);
    // Fetch a wider window before post-filtering by collection/kind so small limits stay full.
    let fetch_limit = (limit * 4).clamp(50, 200);
    match server.db().list_mcp_allowed_clips(fetch_limit) {
        Ok(clips) => {
            let dtos = filter_clips_for_query(clips, client, args, limit as usize);
            server.audit("tote_get_pinned", "success", dtos.len() as i64, None);
            tool_json(&json!({ "clips": dtos }))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_get_pinned", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

fn tool_read_latest(server: &McpServer, _client: &McpClient, _args: &Value) -> Value {
    if !server
        .db()
        .get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST)
    {
        let msg = "tote_read_latest is disabled by default. Enable 'Allow latest clip' in Tote -> MCP or Settings.";
        server.audit(
            "tote_read_latest",
            "denied",
            0,
            Some("read_latest disabled"),
        );
        return tool_error(msg);
    }

    match server.db().get_latest_clip() {
        Ok(Some(clip)) => {
            let dto = RedactedClipDto::from(&clip);
            server.audit("tote_read_latest", "success", 1, None);
            tool_json(&json!(dto))
        }
        Ok(None) => {
            server.audit("tote_read_latest", "success", 0, None);
            tool_json(&json!(null))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_read_latest", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

fn tool_search(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(query) = args.get("query").and_then(Value::as_str) else {
        server.audit("tote_search", "failure", 0, Some("missing query"));
        return tool_error("Missing required argument: query");
    };
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 100);
    let fetch_limit = (limit * 4).clamp(50, 200);

    match server.db().search_mcp_allowed_clips(query, fetch_limit) {
        Ok(clips) => {
            let dtos = filter_clips_for_query(clips, client, args, limit as usize);
            server.audit("tote_search", "success", dtos.len() as i64, None);
            tool_json(&json!({ "clips": dtos }))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_search", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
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

fn tool_get_image(server: &McpServer, client: &McpClient, args: &Value) -> Value {
    let Some(id) = args
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        server.audit("tote_get_image", "failure", 0, Some("missing id"));
        return tool_error("Missing required argument: id");
    };

    let clip = match server.db().get_mcp_allowed_clip(id) {
        Ok(Some(clip)) => clip,
        Ok(None) => {
            server.audit(
                "tote_get_image",
                "denied",
                0,
                Some("clip not shared or missing"),
            );
            return tool_error("Image clip not found or not shared with MCP clients.");
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_get_image", "failure", 0, Some(&msg));
            return tool_error(&msg);
        }
    };

    if !client.allows_collection(clip.collection.as_deref()) {
        server.audit("tote_get_image", "denied", 0, Some("collection restricted"));
        return tool_error("This client is not allowed to read clips from that collection.");
    }

    if clip.kind != ClipKind::Image {
        server.audit("tote_get_image", "failure", 0, Some("clip is not an image"));
        return tool_error("Requested clip is not an image.");
    }

    let Some(ref raw_path) = clip.image_path else {
        server.audit("tote_get_image", "failure", 0, Some("missing image path"));
        return tool_error("Image clip has no stored file path.");
    };

    let path = Path::new(raw_path);
    let meta = match std::fs::metadata(path) {
        Ok(m) if m.is_file() => m,
        _ => {
            server.audit("tote_get_image", "failure", 0, Some("image file missing"));
            return tool_error("Stored image file is missing on disk.");
        }
    };
    if meta.len() == 0 || meta.len() > MAX_READ_IMAGE_BYTES {
        server.audit(
            "tote_get_image",
            "failure",
            0,
            Some("image exceeds size limit"),
        );
        return tool_error("Image file is empty or exceeds the 12 MB MCP transfer limit.");
    }

    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(err) => {
            let msg = format!("Could not read image file: {err}");
            server.audit("tote_get_image", "failure", 0, Some(&msg));
            return tool_error(&msg);
        }
    };
    let Some(mime) = mime_type_for_image_bytes(&bytes) else {
        server.audit(
            "tote_get_image",
            "failure",
            0,
            Some("unsupported image format"),
        );
        return tool_error("Stored image has an unsupported format.");
    };

    let metadata = json!({
        "id": clip.id,
        "width": clip.width,
        "height": clip.height,
        "collection": clip.collection,
        "ocrText": clip.ocr_text.as_deref().map(redact_text),
        "updated": format_iso_utc(clip.updated_at),
    });

    server.audit("tote_get_image", "success", 1, None);
    json!({
        "content": [
            {
                "type": "image",
                "data": B64.encode(bytes),
                "mimeType": mime,
            },
            {
                "type": "text",
                "text": serde_json::to_string(&metadata).unwrap_or_else(|_| "{}".to_string()),
            }
        ],
        "isError": false,
    })
}

fn tool_list_collections(server: &McpServer, client: &McpClient, _args: &Value) -> Value {
    match server.db().list_mcp_allowed_clips(200) {
        Ok(clips) => {
            let mut set = BTreeSet::new();
            for clip in clips {
                if let Some(ref col) = clip.collection
                    && client.allows_collection(Some(col))
                {
                    set.insert(col.clone());
                }
            }
            let collections: Vec<String> = set.into_iter().collect();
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
            server.audit("tote_list_collections", "failure", 0, Some(&msg));
            tool_error(&msg)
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
            server.audit("tote_list_scratchpads", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

fn tool_read_scratchpad(server: &McpServer, _client: &McpClient, args: &Value) -> Value {
    let Some(title) = args.get("title").and_then(Value::as_str) else {
        server.audit("tote_read_scratchpad", "failure", 0, Some("missing title"));
        return tool_error("Missing required argument: title");
    };

    match server.db().get_scratchpad_by_title(title) {
        Ok(Some(pad)) => {
            server.audit("tote_read_scratchpad", "success", 1, None);
            let dto = RedactedScratchpadDto {
                title: pad.title,
                content: redact_text(&pad.content),
                pinned: pad.pinned,
                updated: format_iso_utc(pad.updated_at),
            };
            tool_json(&json!(dto))
        }
        Ok(None) => {
            server.audit("tote_read_scratchpad", "failure", 0, Some("not found"));
            tool_error(&format!("Scratchpad tab '{title}' not found"))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_read_scratchpad", "failure", 0, Some(&msg));
            tool_error(&msg)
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
        server.audit("tote_write_scratchpad", "failure", 0, Some("missing title"));
        return tool_error("Missing required argument: title");
    };
    let Some(content) = args.get("content").and_then(Value::as_str) else {
        server.audit(
            "tote_write_scratchpad",
            "failure",
            0,
            Some("missing content"),
        );
        return tool_error("Missing required argument: content");
    };
    let mode = args
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("replace");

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
            server.audit("tote_write_scratchpad", "success", 1, Some(mode));
            tool_json(&json!({
                "id": pad.id,
                "title": pad.title,
                "updated": format_iso_utc(pad.updated_at),
            }))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_write_scratchpad", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

fn tool_push(server: &McpServer, _client: &McpClient, args: &Value) -> Value {
    let Some(content) = args.get("content").and_then(Value::as_str) else {
        server.audit("tote_push", "failure", 0, Some("missing content"));
        return tool_error("Missing required argument: content");
    };
    if content.trim().is_empty() {
        server.audit("tote_push", "failure", 0, Some("empty content"));
        return tool_error("content must not be empty");
    }
    let collection = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);

    let ts = now_ms();
    let mut new_clip = NewClip::from_text(
        content.to_string(),
        Some(MCP_AGENT_SOURCE_APP.to_string()),
        ts,
    );
    // Agent-pushed clips belong in "From agent" (inbox), not automatically
    // re-exposed under "Shared with agents" (user opt-in outbox).
    new_clip.mcp_shared = false;
    new_clip.pinned = pinned;
    new_clip.collection = collection;

    match server.db().upsert_clip_at(new_clip, ts) {
        Ok(clip) => {
            server.audit("tote_push", "success", 1, None);
            tool_json(&json!({
                "id": clip.id,
                "kind": clip.kind.as_str(),
            }))
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_push", "failure", 0, Some(&msg));
            tool_error(&msg)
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

fn tool_push_image(server: &McpServer, _client: &McpClient, args: &Value) -> Value {
    let Some(raw_path) = args.get("path").and_then(Value::as_str).map(str::trim) else {
        server.audit("tote_push_image", "failure", 0, Some("missing path"));
        return tool_error("Missing required argument: path");
    };
    if raw_path.is_empty() {
        server.audit("tote_push_image", "failure", 0, Some("empty path"));
        return tool_error("path must not be empty");
    }
    let Some(images_dir) = server.images_dir() else {
        server.audit(
            "tote_push_image",
            "failure",
            0,
            Some("images dir unavailable"),
        );
        return tool_error("Tote images directory is not configured for this MCP instance.");
    };

    let src = Path::new(raw_path);
    let meta = match std::fs::metadata(src) {
        Ok(m) if m.is_file() => m,
        Ok(_) => {
            server.audit("tote_push_image", "failure", 0, Some("not a regular file"));
            return tool_error("path must point to a regular image file");
        }
        Err(err) => {
            let msg = format!("Could not read image file: {err}");
            server.audit("tote_push_image", "failure", 0, Some(&msg));
            return tool_error(&msg);
        }
    };
    if meta.len() == 0 || meta.len() > MAX_PUSH_IMAGE_BYTES {
        server.audit("tote_push_image", "failure", 0, Some("invalid image size"));
        return tool_error("Image file must be non-empty and at most 20 MB.");
    }

    let bytes = match std::fs::read(src) {
        Ok(b) => b,
        Err(err) => {
            let msg = format!("Could not read image bytes: {err}");
            server.audit("tote_push_image", "failure", 0, Some(&msg));
            return tool_error(&msg);
        }
    };
    let Some(ext) = detect_image_extension(&bytes) else {
        server.audit(
            "tote_push_image",
            "failure",
            0,
            Some("unsupported image format"),
        );
        return tool_error("Unsupported image format. Use PNG, JPEG, WebP, or GIF.");
    };

    if let Err(err) = std::fs::create_dir_all(images_dir) {
        let msg = format!("Could not create images directory: {err}");
        server.audit("tote_push_image", "failure", 0, Some(&msg));
        return tool_error(&msg);
    }

    let content_hash = hash_bytes(&bytes);
    let file_id = Uuid::new_v4().to_string();
    let dest = images_dir.join(format!("{file_id}.{ext}"));
    if let Err(err) = std::fs::write(&dest, &bytes) {
        let msg = format!("Could not store image copy: {err}");
        server.audit("tote_push_image", "failure", 0, Some(&msg));
        return tool_error(&msg);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600));
    }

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
    let collection = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(normalize_collection_path);
    let ocr_text = args
        .get("ocr_text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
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
        source_app: Some(MCP_AGENT_SOURCE_APP.to_string()),
        content_hash,
        pinned,
        collection,
        mcp_shared: false,
        expires_at: None,
    };

    match server.db().upsert_clip_at(new_clip, ts) {
        Ok(clip) => {
            if clip.image_path.as_deref() != Some(dest_str.as_str()) {
                // Duplicate image matched an existing row; drop the unused copy.
                let _ = std::fs::remove_file(&dest);
            }
            server.audit("tote_push_image", "success", 1, None);
            tool_json(&json!({
                "id": clip.id,
                "kind": clip.kind.as_str(),
                "path": clip.image_path,
                "width": clip.width,
                "height": clip.height,
                "byteSize": clip.byte_size,
            }))
        }
        Err(err) => {
            let _ = std::fs::remove_file(&dest);
            let msg = err.to_string();
            server.audit("tote_push_image", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

fn tool_bundle(server: &McpServer, _client: &McpClient, _args: &Value) -> Value {
    match server.db().get_setting(setting_keys::ACTIVE_BUNDLE) {
        Ok(Some(raw)) if !raw.trim().is_empty() => {
            let redacted = redact_text(&raw);
            server.audit("tote_bundle", "success", 1, None);
            tool_text(&redacted)
        }
        Ok(_) => {
            server.audit("tote_bundle", "success", 0, None);
            tool_text(
                "No active Context Bundle. Select 2 or more clips in Tote and press Ctrl+B to compile one.",
            )
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_bundle", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

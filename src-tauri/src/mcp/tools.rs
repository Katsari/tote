use std::path::Path;

use chrono::{DateTime, SecondsFormat};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::classifier::{ClipKind, hash_bytes};
use crate::config::{MCP_AGENT_SOURCE_APP, setting_keys};
use crate::db::{Clip, NewClip, now_ms};
use crate::redact::redact_text;

use super::McpServer;

const MAX_PUSH_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

struct ToolSpec {
    name: &'static str,
    description: &'static str,
    input_schema: fn() -> Value,
    handler: fn(&McpServer, &Value) -> Value,
}

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "tote_get_pinned",
        description: "Return pinned or explicitly MCP-shared clips from Tote (text, code, or image path plus OCR text). All text is deterministically redacted.",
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
                    }
                },
                "additionalProperties": false
            })
        },
        handler: tool_get_pinned,
    },
    ToolSpec {
        name: "tote_read_latest",
        description: "Return the latest clipboard clip with metadata (redacted). Disabled by default unless the user enables 'Allow read latest' in Tote.",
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
        description: "Full-text search (FTS5) over pinned or explicitly MCP-shared clips only. Never returns private/unshared clips.",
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
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            })
        },
        handler: tool_search,
    },
    ToolSpec {
        name: "tote_read_scratchpad",
        description: "Read a named scratchpad tab from Tote (case-insensitive match, redacted).",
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
        name: "tote_push",
        description: "Insert a clean snippet, command, SQL query, or draft at the top of Tote so it is one click from pasting.",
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
                })
            })
            .collect(),
    )
}

pub(super) fn dispatch_tool(server: &McpServer, name: &str, args: &Value) -> Value {
    match TOOLS.iter().find(|spec| spec.name == name) {
        Some(spec) => (spec.handler)(server, args),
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
struct RedactedClipDto {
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

fn tool_get_pinned(server: &McpServer, args: &Value) -> Value {
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(25)
        .clamp(1, 100);
    match server.db().list_mcp_allowed_clips(limit) {
        Ok(clips) => {
            let dtos: Vec<RedactedClipDto> = clips.iter().map(RedactedClipDto::from).collect();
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

fn tool_read_latest(server: &McpServer, _args: &Value) -> Value {
    if !server.db().get_bool_setting(setting_keys::MCP_ALLOW_READ_LATEST) {
        let msg = "tote_read_latest is disabled by default. Enable 'Allow read latest' in Tote -> MCP or Settings.";
        server.audit("tote_read_latest", "denied", 0, Some("read_latest disabled"));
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

fn tool_search(server: &McpServer, args: &Value) -> Value {
    let Some(query) = args.get("query").and_then(Value::as_str) else {
        server.audit("tote_search", "failure", 0, Some("missing query"));
        return tool_error("Missing required argument: query");
    };
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 100);

    match server.db().search_mcp_allowed_clips(query, limit) {
        Ok(clips) => {
            let dtos: Vec<RedactedClipDto> = clips.iter().map(RedactedClipDto::from).collect();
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

fn tool_read_scratchpad(server: &McpServer, args: &Value) -> Value {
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

fn tool_push(server: &McpServer, args: &Value) -> Value {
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
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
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

fn tool_push_image(server: &McpServer, args: &Value) -> Value {
    let Some(raw_path) = args.get("path").and_then(Value::as_str).map(str::trim) else {
        server.audit("tote_push_image", "failure", 0, Some("missing path"));
        return tool_error("Missing required argument: path");
    };
    if raw_path.is_empty() {
        server.audit("tote_push_image", "failure", 0, Some("empty path"));
        return tool_error("path must not be empty");
    }
    let Some(images_dir) = server.images_dir() else {
        server.audit("tote_push_image", "failure", 0, Some("images dir unavailable"));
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
        server.audit("tote_push_image", "failure", 0, Some("unsupported image format"));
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
        parse_png_dimensions(&bytes).map(|(w, h)| (Some(w), Some(h))).unwrap_or((None, None))
    } else {
        (None, None)
    };
    let file_name = src.file_name().and_then(|n| n.to_str()).unwrap_or("Screenshot");
    let preview = match (width, height) {
        (Some(w), Some(h)) => format!("Image {w}×{h}"),
        _ => file_name.to_string(),
    };
    let collection = args
        .get("collection")
        .and_then(Value::as_str)
        .and_then(crate::db::normalize_collection_path);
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

fn tool_bundle(server: &McpServer, _args: &Value) -> Value {
    match server.db().get_setting(setting_keys::ACTIVE_BUNDLE) {
        Ok(Some(raw)) if !raw.trim().is_empty() => {
            let redacted = redact_text(&raw);
            server.audit("tote_bundle", "success", 1, None);
            tool_text(&redacted)
        }
        Ok(_) => {
            server.audit("tote_bundle", "success", 0, None);
            tool_text("No active Context Bundle. Select 2 or more clips in Tote and press Ctrl+B to compile one.")
        }
        Err(err) => {
            let msg = err.to_string();
            server.audit("tote_bundle", "failure", 0, Some(&msg));
            tool_error(&msg)
        }
    }
}

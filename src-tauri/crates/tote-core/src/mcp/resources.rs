use serde_json::{Value, json};

use crate::config::setting_keys;
use crate::db::{McpClient, normalize_collection_path};
use crate::redact::redact_text;

use super::McpServer;
use super::tools::RedactedClipDto;

const URI_ACTIVE_BUNDLE: &str = "tote://bundle/active";
const URI_PINNED_CLIPS: &str = "tote://clips/pinned";
const URI_SCRATCHPAD_PREFIX: &str = "tote://scratchpad/";

pub(super) fn list_resources(server: &McpServer) -> Value {
    let mut resources = vec![
        json!({
            "uri": URI_ACTIVE_BUNDLE,
            "name": "Active Context Bundle",
            "description": "Redacted multi-clip Markdown Context Bundle compiled in Tote.",
            "mimeType": "text/markdown",
        }),
        json!({
            "uri": URI_PINNED_CLIPS,
            "name": "Pinned and shared clips",
            "description": "Redacted JSON list of pinned or MCP-shared clips.",
            "mimeType": "application/json",
        }),
    ];

    if server
        .current_client()
        .is_some_and(|c| c.approved && c.can_read)
        && let Ok(pads) = server.db().list_scratchpads()
    {
        for pad in pads {
            resources.push(json!({
                "uri": format!("{URI_SCRATCHPAD_PREFIX}{}", encode_uri_segment(&pad.title)),
                "name": format!("Scratchpad: {}", pad.title),
                "description": format!("Redacted content of the '{}' scratchpad tab.", pad.title),
                "mimeType": "text/markdown",
            }));
        }
    }

    json!({ "resources": resources })
}

pub(super) fn read_resource(
    server: &McpServer,
    client: &McpClient,
    uri: &str,
) -> Result<Value, String> {
    if uri == URI_ACTIVE_BUNDLE {
        if client.allowed_collections.is_some() {
            server.audit("resources/read", "denied", 0, Some("collection restricted"));
            return Err(
                "Active Context Bundles cannot be read by collection-restricted clients."
                    .to_string(),
            );
        }
        let text = match server.db().get_setting(setting_keys::ACTIVE_BUNDLE) {
            Ok(Some(raw)) if !raw.trim().is_empty() => redact_text(&raw),
            Ok(_) => "No active Context Bundle.".to_string(),
            Err(err) => {
                let msg = err.to_string();
                server.audit("resources/read", "failure", 0, Some(&msg));
                return Err(msg);
            }
        };
        server.audit("resources/read", "success", 1, Some(uri));
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "text/markdown",
                "text": text,
            }]
        }));
    }

    if uri == URI_PINNED_CLIPS {
        let query = crate::db::McpClipQuery {
            allowed_collections: client.allowed_collections.as_deref(),
            collection: None,
            kind: None,
            limit: 50,
        };
        let clips = server
            .db()
            .list_mcp_allowed_clips_filtered(&query)
            .map_err(|err| err.to_string())?;
        let dtos: Vec<RedactedClipDto> = clips.iter().map(RedactedClipDto::from).collect();
        let text = serde_json::to_string_pretty(&json!({ "clips": dtos }))
            .unwrap_or_else(|_| "{\"clips\":[]}".to_string());
        server.audit("resources/read", "success", dtos.len() as i64, Some(uri));
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": text,
            }]
        }));
    }

    if let Some(raw_title) = uri.strip_prefix(URI_SCRATCHPAD_PREFIX) {
        let title = decode_uri_segment(raw_title);
        let pad = server
            .db()
            .get_scratchpad_by_title(&title)
            .map_err(|err| err.to_string())?
            .ok_or_else(|| format!("Scratchpad tab '{title}' not found"))?;
        server.audit("resources/read", "success", 1, Some(uri));
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "text/markdown",
                "text": redact_text(&pad.content),
            }]
        }));
    }

    server.audit("resources/read", "failure", 0, Some("unknown resource uri"));
    Err(format!("Unknown resource URI: {uri}"))
}

pub(super) fn list_prompts() -> Value {
    json!({
        "prompts": [
            {
                "name": "tote-debug-bundle",
                "description": "Load the active redacted Context Bundle from Tote into a debugging prompt.",
                "arguments": []
            },
            {
                "name": "tote-review-pinned",
                "description": "Load pinned or shared clips from Tote (optionally filtered by collection) for review.",
                "arguments": [
                    {
                        "name": "collection",
                        "description": "Optional collection path filter (for example, 'Work/Deploy').",
                        "required": false
                    }
                ]
            }
        ]
    })
}

pub(super) fn get_prompt(
    server: &McpServer,
    client: &McpClient,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    match name {
        "tote-debug-bundle" => {
            if client.allowed_collections.is_some() {
                server.audit("prompts/get", "denied", 0, Some("collection restricted"));
                return Err(
                    "Active Context Bundles cannot be read by collection-restricted clients."
                        .to_string(),
                );
            }
            let bundle = server
                .db()
                .get_setting(setting_keys::ACTIVE_BUNDLE)
                .map_err(|err| err.to_string())?
                .filter(|raw| !raw.trim().is_empty())
                .map(|raw| redact_text(&raw))
                .unwrap_or_else(|| "No active Context Bundle is compiled in Tote yet.".to_string());
            server.audit("prompts/get", "success", 1, Some(name));
            Ok(json!({
                "description": "Debug using Tote's active Context Bundle",
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!("Review this Context Bundle from Tote, identify the root cause, and propose the next concrete step:\n\n{bundle}")
                    }
                }]
            }))
        }
        "tote-review-pinned" => {
            let requested_col = args
                .get("collection")
                .and_then(Value::as_str)
                .and_then(normalize_collection_path);
            let query = crate::db::McpClipQuery {
                allowed_collections: client.allowed_collections.as_deref(),
                collection: requested_col.as_deref(),
                kind: None,
                limit: 25,
            };
            let clips = server
                .db()
                .list_mcp_allowed_clips_filtered(&query)
                .map_err(|err| err.to_string())?;
            let filtered: Vec<RedactedClipDto> = clips.iter().map(RedactedClipDto::from).collect();
            let serialized =
                serde_json::to_string_pretty(&filtered).unwrap_or_else(|_| "[]".into());
            server.audit("prompts/get", "success", filtered.len() as i64, Some(name));
            Ok(json!({
                "description": "Review pinned and shared clips from Tote",
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!("Review these clips from Tote and summarize key takeaways or action items:\n\n```json\n{serialized}\n```")
                    }
                }]
            }))
        }
        other => {
            server.audit("prompts/get", "failure", 0, Some("unknown prompt"));
            Err(format!("Unknown prompt: {other}"))
        }
    }
}

fn encode_uri_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn decode_uri_segment(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3])
            && let Ok(val) = u8::from_str_radix(hex_str, 16)
        {
            out.push(val);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

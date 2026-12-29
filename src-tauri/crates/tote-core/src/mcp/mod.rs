mod paths;
mod resources;
mod tools;

use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::db::{Db, McpClient};
use crate::error::ToteResult;

pub use crate::config::MCP_AGENT_SOURCE_APP;
pub use crate::config::setting_keys::{
    ACTIVE_BUNDLE as ACTIVE_BUNDLE_KEY, MCP_ALLOW_READ_LATEST as MCP_ALLOW_READ_LATEST_KEY,
};
pub use paths::default_db_path;

pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

/// Local JSON-RPC 2.0 MCP stdio server sharing Tote's SQLite WAL database.
pub struct McpServer {
    db: Db,
    images_dir: Option<PathBuf>,
    client_name: String,
    initialized: bool,
    ipc_enabled: bool,
}

impl McpServer {
    pub fn new(db: Db) -> Self {
        Self {
            db,
            images_dir: None,
            client_name: "unknown".to_string(),
            initialized: false,
            ipc_enabled: false,
        }
    }

    pub fn with_images_dir(db: Db, images_dir: PathBuf) -> Self {
        Self {
            db,
            images_dir: Some(images_dir),
            client_name: "unknown".to_string(),
            initialized: false,
            ipc_enabled: false,
        }
    }

    pub fn with_ipc_enabled(mut self, enabled: bool) -> Self {
        self.ipc_enabled = enabled;
        self
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub fn images_dir(&self) -> Option<&std::path::Path> {
        self.images_dir.as_deref()
    }

    pub(super) fn ipc_enabled(&self) -> bool {
        self.ipc_enabled
    }

    pub fn handle_line(&mut self, line: &str) -> Option<String> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }

        let req: JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(err) => {
                return Some(error_response(
                    Value::Null,
                    -32700,
                    &format!("Parse error: {err}"),
                ));
            }
        };

        let id = req.id.clone();
        match req.method.as_str() {
            "initialize" => {
                if self.initialized {
                    return id.map(|req_id| {
                        error_response(req_id, -32600, "Session is already initialized")
                    });
                }
                let raw_name = req
                    .params
                    .get("clientInfo")
                    .and_then(|c| c.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let clean_name: String = raw_name
                    .chars()
                    .filter(|c| !c.is_control() && *c != '|')
                    .collect::<String>()
                    .trim()
                    .chars()
                    .take(120)
                    .collect();
                self.client_name = if clean_name.is_empty() {
                    "unknown".to_string()
                } else {
                    clean_name
                };
                self.initialized = true;
                if let Ok(client) = self.db.upsert_mcp_client(&self.client_name)
                    && !client.approved
                    && self.ipc_enabled
                {
                    paths::notify_desktop_mcp_updated(&self.db);
                }

                let protocol = req
                    .params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or(MCP_PROTOCOL_VERSION);

                id.map(|req_id| {
                    ok_response(
                        req_id,
                        json!({
                            "protocolVersion": protocol,
                            "capabilities": {
                                "tools": {
                                    "listChanged": false
                                },
                                "resources": {
                                    "subscribe": false,
                                    "listChanged": false
                                },
                                "prompts": {
                                    "listChanged": false
                                }
                            },
                            "serverInfo": {
                                "name": "tote-mcp",
                                "version": env!("CARGO_PKG_VERSION")
                            },
                            "instructions": "Tote local clipboard shelf and scratchpad MCP server. Use tote_read_latest to inspect the user's latest copied text, error, or screenshot (when enabled); tote_get_pinned, tote_search, tote_get_clip, tote_get_image, and tote_bundle to read clips and Context Bundles marked Share with agents; and tote_push to copy clean commands, SQL, code, or text straight to the user's system clipboard and Tote shelf. Credentials and API keys are automatically redacted."
                        }),
                    )
                })
            }
            "notifications/initialized" | "initialized" => None,
            "ping" => id.map(|req_id| ok_response(req_id, json!({}))),
            "tools/list" => {
                id.map(|req_id| ok_response(req_id, json!({ "tools": tools::tool_definitions() })))
            }
            "tools/call" => id.map(|req_id| {
                let result = self.handle_tool_call(&req.params);
                ok_response(req_id, result)
            }),
            "resources/list" => {
                id.map(|req_id| ok_response(req_id, resources::list_resources(self)))
            }
            "resources/read" => id.map(|req_id| self.handle_resource_read(req_id, &req.params)),
            "prompts/list" => id.map(|req_id| ok_response(req_id, resources::list_prompts())),
            "prompts/get" => id.map(|req_id| self.handle_prompt_get(req_id, &req.params)),
            other => id.map(|req_id| {
                error_response(req_id, -32601, &format!("Method not found: {other}"))
            }),
        }
    }

    pub(super) fn current_client(&self) -> Option<McpClient> {
        self.db.upsert_mcp_client(&self.client_name).ok()
    }

    fn require_approved_client(&self, action: &str) -> Result<McpClient, String> {
        let Some(client) = self.current_client() else {
            self.audit(action, "failure", 0, Some("client lookup failed"));
            return Err("Could not verify MCP client permissions.".to_string());
        };
        if !client.approved {
            let msg = format!(
                "Client '{}' is awaiting consent. Approve it in Tote -> MCP before calling tools.",
                self.client_name
            );
            self.audit(action, "denied", 0, Some("client not approved"));
            return Err(msg);
        }
        Ok(client)
    }

    pub(super) fn audit(&self, tool: &str, outcome: &str, clip_count: i64, reason: Option<&str>) {
        let _ = self
            .db
            .append_mcp_audit(&self.client_name, tool, outcome, clip_count, reason);
    }

    fn handle_tool_call(&self, params: &Value) -> Value {
        let Some(tool_name) = params.get("name").and_then(Value::as_str) else {
            self.audit("unknown", "failure", 0, Some("missing tool name"));
            return tools::tool_error("Missing required field: name");
        };
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));

        let client = match self.require_approved_client(tool_name) {
            Ok(c) => c,
            Err(msg) => return tools::tool_error(&msg),
        };

        if let Some(scope) = tools::tool_scope(tool_name) {
            let permitted = match scope {
                tools::ToolScope::Read => client.can_read,
                tools::ToolScope::Push => client.can_push,
                tools::ToolScope::WriteScratchpad => client.can_write_scratchpad,
            };
            if !permitted {
                let reason = match scope {
                    tools::ToolScope::Read => "read permission disabled",
                    tools::ToolScope::Push => "push permission disabled",
                    tools::ToolScope::WriteScratchpad => "scratchpad write permission disabled",
                };
                self.audit(tool_name, "denied", 0, Some(reason));
                return tools::tool_error(&format!(
                    "Client '{}' does not have permission for {tool_name} ({reason}). Update permissions in Tote -> MCP.",
                    self.client_name
                ));
            }
        }

        tools::dispatch_tool(self, &client, tool_name, &args)
    }

    fn handle_resource_read(&self, req_id: Value, params: &Value) -> String {
        let Some(uri) = params.get("uri").and_then(Value::as_str) else {
            return error_response(req_id, -32602, "Missing required field: uri");
        };
        let client = match self.require_approved_client("resources/read") {
            Ok(c) => c,
            Err(msg) => return error_response(req_id, -32001, &msg),
        };
        if !client.can_read {
            self.audit(
                "resources/read",
                "denied",
                0,
                Some("read permission disabled"),
            );
            return error_response(
                req_id,
                -32001,
                "Read permission is disabled for this client in Tote -> MCP.",
            );
        }
        match resources::read_resource(self, &client, uri) {
            Ok(result) => ok_response(req_id, result),
            Err(msg) => error_response(req_id, -32602, &msg),
        }
    }

    fn handle_prompt_get(&self, req_id: Value, params: &Value) -> String {
        let Some(name) = params.get("name").and_then(Value::as_str) else {
            return error_response(req_id, -32602, "Missing required field: name");
        };
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let client = match self.require_approved_client("prompts/get") {
            Ok(c) => c,
            Err(msg) => return error_response(req_id, -32001, &msg),
        };
        if !client.can_read {
            self.audit("prompts/get", "denied", 0, Some("read permission disabled"));
            return error_response(
                req_id,
                -32001,
                "Read permission is disabled for this client in Tote -> MCP.",
            );
        }
        match resources::get_prompt(self, &client, name, &args) {
            Ok(result) => ok_response(req_id, result),
            Err(msg) => error_response(req_id, -32602, &msg),
        }
    }
}

fn ok_response(id: Value, result: Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
    .to_string()
}

fn error_response(id: Value, code: i32, message: &str) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message,
        }
    })
    .to_string()
}

pub fn run_stdio_with_db(db: Db) -> io::Result<()> {
    run_stdio_with_server(McpServer::new(db))
}

fn run_stdio_with_server(mut server: McpServer) -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line_res in stdin.lock().lines() {
        let line = line_res?;
        if let Some(reply) = server.handle_line(&line) {
            writeln!(out, "{reply}")?;
            out.flush()?;
        }
    }
    Ok(())
}

pub fn run_stdio_from_args() -> ToteResult<()> {
    let mut args = std::env::args().skip(1);
    let mut db_path: Option<PathBuf> = None;
    while let Some(arg) = args.next() {
        if arg == "--db"
            && let Some(val) = args.next()
        {
            db_path = Some(PathBuf::from(val));
        }
    }
    let path = db_path.unwrap_or_else(default_db_path);
    let db = Db::open(&path)?;
    let server = match path.parent() {
        Some(parent) => McpServer::with_images_dir(db, parent.join(crate::config::IMAGES_DIRNAME)),
        None => McpServer::new(db),
    }
    .with_ipc_enabled(true);
    run_stdio_with_server(server)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{McpClientPermissions, NewClip, now_ms};

    fn call(server: &mut McpServer, req: Value) -> Value {
        let raw = server
            .handle_line(&req.to_string())
            .expect("expected reply");
        serde_json::from_str(&raw).expect("valid json reply")
    }

    fn setup_approved_server() -> McpServer {
        let db = Db::open_in_memory().unwrap();
        let mut server = McpServer::new(db);
        let init = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "clientInfo": { "name": "Claude Code", "version": "1.0" }
                }
            }),
        );
        assert_eq!(init["result"]["serverInfo"]["name"], "tote-mcp");
        assert!(init["result"]["capabilities"]["resources"].is_object());
        assert!(init["result"]["capabilities"]["prompts"].is_object());
        let client = server
            .db()
            .get_mcp_client_by_name("Claude Code")
            .unwrap()
            .unwrap();
        assert!(!client.approved);
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();
        server
    }

    #[test]
    fn lists_all_tools_with_annotations_and_blocks_unapproved_clients() {
        let mut server = McpServer::new(Db::open_in_memory().unwrap());
        let list = call(
            &mut server,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
        );
        let tools_arr = list["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools_arr
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                "tote_get_pinned",
                "tote_read_latest",
                "tote_search",
                "tote_get_clip",
                "tote_get_image",
                "tote_list_collections",
                "tote_list_scratchpads",
                "tote_read_scratchpad",
                "tote_write_scratchpad",
                "tote_push",
                "tote_push_image",
                "tote_bundle",
            ]
        );
        assert_eq!(tools_arr[0]["annotations"]["readOnlyHint"], true);
        assert_eq!(tools_arr[8]["annotations"]["readOnlyHint"], false);

        let denied = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_get_pinned", "arguments": {} }
            }),
        );
        assert_eq!(denied["result"]["isError"], true);
        let log = server.db().list_mcp_audit_log(10).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].outcome, "denied");
    }

    #[test]
    fn get_pinned_search_and_collections_respect_filters_privacy_and_redaction() {
        let mut server = setup_approved_server();
        let t = now_ms();

        let mut shared = NewClip::from_text(
            "shared needle sk-proj-demo1234567890abcdef123456 ops@example.com".into(),
            Some("Ghostty".into()),
            t,
        );
        shared.collection = Some("Work/Deploy".into());
        let shared = server.db().upsert_clip_at(shared, t).unwrap();
        server.db().toggle_mcp_shared(&shared.id).unwrap();

        let mut other = NewClip::from_text("other pinned clip".into(), None, t + 1);
        other.pinned = true;
        other.collection = Some("Personal".into());
        let other = server.db().upsert_clip_at(other, t + 1).unwrap();

        let private_clip = NewClip::from_text(
            "private needle secret-private-value".into(),
            Some("Firefox".into()),
            t + 2,
        );
        server.db().upsert_clip_at(private_clip, t + 2).unwrap();

        // Pinned-only clips must stay invisible across tote_get_pinned, tote_search, tote_get_clip, and tote_list_collections.
        let all_shared = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": { "name": "tote_get_pinned", "arguments": {} }
            }),
        );
        let all_shared_text = all_shared["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!all_shared_text.contains("other pinned clip"));

        let pinned_search = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "other pinned" } }
            }),
        );
        let pinned_search_payload: Value = serde_json::from_str(
            pinned_search["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert!(
            pinned_search_payload["clips"]
                .as_array()
                .unwrap()
                .is_empty()
        );

        let pinned_get = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": { "name": "tote_get_clip", "arguments": { "id": other.id } }
            }),
        );
        assert_eq!(pinned_get["result"]["isError"], true);

        let filtered = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_get_pinned", "arguments": { "collection": "Work" } }
            }),
        );
        let text = filtered["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("[API_KEY redacted]"));
        assert!(text.contains("ops@example.com"));
        assert!(!text.contains("sk-proj-demo1234567890abcdef123456"));
        assert!(!text.contains("other pinned clip"));
        assert!(!text.contains("private needle"));

        let cols = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_list_collections", "arguments": {} }
            }),
        );
        let cols_text = cols["result"]["content"][0]["text"].as_str().unwrap();
        assert!(cols_text.contains("Work/Deploy"));
        assert!(!cols_text.contains("Personal"));
    }

    #[test]
    fn scratchpad_list_write_and_resources_and_prompts_work() {
        let mut server = setup_approved_server();

        let written = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "tote_write_scratchpad",
                    "arguments": { "title": "Investigation", "content": "Line 1" }
                }
            }),
        );
        assert_eq!(written["result"]["isError"], false);

        let appended = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "tote_write_scratchpad",
                    "arguments": { "title": "Investigation", "content": "Line 2", "mode": "append" }
                }
            }),
        );
        assert_eq!(appended["result"]["isError"], false);

        let listed = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_list_scratchpads", "arguments": {} }
            }),
        );
        assert!(
            listed["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Investigation")
        );

        let res_read = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "resources/read",
                "params": { "uri": "tote://scratchpad/Investigation" }
            }),
        );
        let pad_body = res_read["result"]["contents"][0]["text"].as_str().unwrap();
        assert!(pad_body.contains("Line 1"));
        assert!(pad_body.contains("Line 2"));

        let prompt_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "prompts/get",
                "params": { "name": "tote-debug-bundle", "arguments": {} }
            }),
        );
        assert!(
            prompt_res["result"]["messages"][0]["content"]["text"]
                .as_str()
                .unwrap()
                .contains("Context Bundle")
        );
        assert!(server.db().verify_mcp_audit_chain().unwrap());
    }

    #[test]
    fn enforces_per_client_scopes_and_returns_native_image_block() {
        let base = std::env::temp_dir().join(format!("tote-mcp-img-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();
        let src_png = base.join("sample.png");
        let mut png_bytes = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x03, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        png_bytes.extend_from_slice(&[0u8; 8]);
        std::fs::write(&src_png, &png_bytes).unwrap();

        let db = Db::open_in_memory().unwrap();
        let mut server = McpServer::with_images_dir(db, images_dir);
        call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "Vision Client" } }
            }),
        );
        let client = server
            .db()
            .get_mcp_client_by_name("Vision Client")
            .unwrap()
            .unwrap();
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();

        let pushed = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "tote_push_image",
                    "arguments": {
                        "path": src_png.to_str().unwrap(),
                        "pinned": true,
                        "ocr_text": "Status OK"
                    }
                }
            }),
        );
        let payload: Value =
            serde_json::from_str(pushed["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        let clip_id = payload["id"].as_str().unwrap();

        // Pinned-only image is denied until explicitly marked Share with agents.
        let denied_before_share = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": clip_id } }
            }),
        );
        assert_eq!(denied_before_share["result"]["isError"], true);

        server.db().toggle_mcp_shared(clip_id).unwrap();

        let img_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": clip_id } }
            }),
        );
        assert_eq!(img_res["result"]["isError"], false);
        assert_eq!(img_res["result"]["content"][0]["type"], "image");
        assert_eq!(img_res["result"]["content"][0]["mimeType"], "image/png");
        assert!(
            !img_res["result"]["content"][0]["data"]
                .as_str()
                .unwrap()
                .is_empty()
        );

        server
            .db()
            .set_mcp_client_permissions(
                &client.id,
                &McpClientPermissions {
                    can_read: true,
                    can_push: false,
                    can_write_scratchpad: false,
                    allowed_collections: None,
                },
            )
            .unwrap();
        let denied_push = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_push", "arguments": { "content": "blocked" } }
            }),
        );
        assert_eq!(denied_push["result"]["isError"], true);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn get_image_allows_active_bundle_images_and_respects_collection_scopes() {
        let base =
            std::env::temp_dir().join(format!("tote-mcp-bundle-img-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();

        let png_bytes = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x03, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        let bundled_path = images_dir.join("annotated-file.png");
        let private_path = images_dir.join("private-file.png");
        std::fs::write(&bundled_path, &png_bytes).unwrap();
        std::fs::write(&private_path, &png_bytes).unwrap();

        let db = Db::open_in_memory().unwrap();
        let mut server = McpServer::with_images_dir(db, images_dir);
        call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "Bundle Client" } }
            }),
        );
        let client = server
            .db()
            .get_mcp_client_by_name("Bundle Client")
            .unwrap()
            .unwrap();
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();

        let t = now_ms();
        let bundled_clip = server
            .db()
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 2×3".into(),
                    preview: "Image 2×3".into(),
                    language: Some("IMG".into()),
                    image_path: Some(bundled_path.to_string_lossy().into_owned()),
                    width: Some(2),
                    height: Some(3),
                    byte_size: png_bytes.len() as i64,
                    ocr_text: None,
                    html_content: None,
                    source_app: Some("Vivaldi".into()),
                    content_hash: "hash-bundled".into(),
                    pinned: false,
                    collection: Some("Work".into()),
                    mcp_shared: false,
                    expires_at: None,
                },
                t,
            )
            .unwrap();

        let private_clip = server
            .db()
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 2×3".into(),
                    preview: "Image 2×3".into(),
                    language: Some("IMG".into()),
                    image_path: Some(private_path.to_string_lossy().into_owned()),
                    width: Some(2),
                    height: Some(3),
                    byte_size: png_bytes.len() as i64,
                    ocr_text: None,
                    html_content: None,
                    source_app: Some("Vivaldi".into()),
                    content_hash: "hash-private".into(),
                    pinned: false,
                    collection: None,
                    mcp_shared: false,
                    expires_at: None,
                },
                t + 1,
            )
            .unwrap();

        // Unshared Context Bundle (current **Screenshot** format) must NOT be readable by
        // tote_bundle or grant tote_get_image access.
        let bundle_md = format!(
            "**Screenshot**\n- Image ID: `{}`\n- Image path: `{}`\n- Dimensions: 2x3\n",
            bundled_clip.id,
            bundled_path.display()
        );
        let bundle_clip = server
            .db()
            .upsert_clip_at(
                NewClip::from_text(
                    bundle_md.clone(),
                    Some(crate::config::CONTEXT_BUNDLE_SOURCE_APP.into()),
                    t + 2,
                ),
                t + 2,
            )
            .unwrap();

        let unshared_bundle = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": { "name": "tote_bundle", "arguments": {} }
            }),
        );
        assert!(
            unshared_bundle["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("No shared Context Bundle")
        );

        let denied_before_share = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": bundled_clip.id } }
            }),
        );
        assert_eq!(denied_before_share["result"]["isError"], true);

        // Explicitly share the Context Bundle clip.
        server.db().toggle_mcp_shared(&bundle_clip.id).unwrap();

        let shared_bundle = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": { "name": "tote_bundle", "arguments": {} }
            }),
        );
        assert!(
            shared_bundle["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains(&bundled_clip.id)
        );

        // Allowed by clip ID once bundle is shared.
        let by_id = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": bundled_clip.id } }
            }),
        );
        assert_eq!(by_id["result"]["isError"], false);
        assert_eq!(by_id["result"]["content"][0]["type"], "image");

        // Allowed by image filename stem (when annotated file stem differs from clip ID).
        let by_stem = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": "annotated-file" } }
            }),
        );
        assert_eq!(by_stem["result"]["isError"], false);

        // Stopping sharing on the bundle revokes both tote_bundle and image access immediately.
        server.db().toggle_mcp_shared(&bundle_clip.id).unwrap();
        let after_unshare = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 23,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": bundled_clip.id } }
            }),
        );
        assert_eq!(after_unshare["result"]["isError"], true);

        // Re-share to verify collection-scope enforcement below.
        server.db().toggle_mcp_shared(&bundle_clip.id).unwrap();

        // Unbundled, unpinned, unshared image remains denied.
        let denied_private = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": private_clip.id } }
            }),
        );
        assert_eq!(denied_private["result"]["isError"], true);

        // Client restricted to a different collection cannot read the bundled image.
        server
            .db()
            .set_mcp_client_permissions(
                &client.id,
                &McpClientPermissions {
                    can_read: true,
                    can_push: true,
                    can_write_scratchpad: true,
                    allowed_collections: Some(vec!["Personal".into()]),
                },
            )
            .unwrap();
        let denied_scope = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": bundled_clip.id } }
            }),
        );
        assert_eq!(denied_scope["result"]["isError"], true);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_latest_supports_native_images_multi_limit_and_collection_scopes() {
        let base =
            std::env::temp_dir().join(format!("tote-mcp-latest-img-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();

        let png_bytes = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        let shot_path = images_dir.join("latest-shot.png");
        std::fs::write(&shot_path, &png_bytes).unwrap();

        let db = Db::open_in_memory().unwrap();
        let mut server = McpServer::with_images_dir(db, images_dir);
        call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "Latest Client" } }
            }),
        );
        let client = server
            .db()
            .get_mcp_client_by_name("Latest Client")
            .unwrap()
            .unwrap();
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();

        let t = now_ms();
        let mut older_text = NewClip::from_text(
            "ECONNREFUSED 127.0.0.1:5432 token=sk-proj-secret1234567890abcdef".into(),
            Some("Ghostty".into()),
            t,
        );
        older_text.collection = Some("Work".into());
        server.db().upsert_clip_at(older_text, t).unwrap();

        let shot_clip = server
            .db()
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 4×2".into(),
                    preview: "Image 4×2".into(),
                    language: Some("IMG".into()),
                    image_path: Some(shot_path.to_string_lossy().into_owned()),
                    width: Some(4),
                    height: Some(2),
                    byte_size: png_bytes.len() as i64,
                    ocr_text: Some("Login failed for ops@example.com".into()),
                    html_content: None,
                    source_app: Some("Vivaldi".into()),
                    content_hash: "hash-latest-shot".into(),
                    pinned: false,
                    collection: Some("Work".into()),
                    mcp_shared: false,
                    expires_at: None,
                },
                t + 10,
            )
            .unwrap();

        // Disabled by default.
        let denied = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_read_latest", "arguments": {} }
            }),
        );
        assert_eq!(denied["result"]["isError"], true);

        // Enable Allow latest clip.
        server
            .db()
            .set_setting(MCP_ALLOW_READ_LATEST_KEY, "true")
            .unwrap();

        // Default limit=1 returns native MCP image block directly for screenshots.
        let latest_img = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_read_latest", "arguments": {} }
            }),
        );
        assert_eq!(latest_img["result"]["isError"], false);
        assert_eq!(latest_img["result"]["content"][0]["type"], "image");
        assert_eq!(latest_img["result"]["content"][0]["mimeType"], "image/png");
        let meta_text = latest_img["result"]["content"][1]["text"].as_str().unwrap();
        assert!(meta_text.contains("ops@example.com"));

        // limit > 1 returns recent clips list, and tote_get_image allows reading unpinned recent images.
        let recent_list = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_read_latest", "arguments": { "limit": 5 } }
            }),
        );
        assert_eq!(recent_list["result"]["isError"], false);
        let list_text = recent_list["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(list_text.contains("127.0.0.1:5432"));
        assert!(list_text.contains("[API_KEY redacted]"));
        assert!(list_text.contains(&shot_clip.id));

        let fetched_img = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": shot_clip.id } }
            }),
        );
        assert_eq!(fetched_img["result"]["isError"], false);
        assert_eq!(fetched_img["result"]["content"][0]["type"], "image");

        // Enforce allowed_collections on tote_read_latest too.
        server
            .db()
            .set_mcp_client_permissions(
                &client.id,
                &McpClientPermissions {
                    can_read: true,
                    can_push: true,
                    can_write_scratchpad: true,
                    allowed_collections: Some(vec!["Personal".into()]),
                },
            )
            .unwrap();
        let scoped_latest = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "tote_read_latest", "arguments": {} }
            }),
        );
        assert_eq!(scoped_latest["result"]["isError"], false);
        assert_eq!(scoped_latest["result"]["content"][0]["text"], "null");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn search_supports_snake_case_or_fallback_truncation_pushdown_and_get_clip() {
        let mut server = setup_approved_server();
        let t = now_ms();

        // 1. Snake_case clip + secret to verify underscore tokenization and secret-oracle protection.
        let mut snake = NewClip::from_text(
            "SELECT user_id, deploy_status FROM accounts -- sk-proj-supersecret1234567890abcdef"
                .into(),
            Some("Ghostty".into()),
            t,
        );
        snake.mcp_shared = true;
        snake.collection = Some("Work/SQL".into());
        let snake = server.db().upsert_clip_at(snake, t).unwrap();

        // 2. Large shared clip to verify truncation + tote_get_clip full fetch.
        let long_body = format!("migration_report {}", "alpha ".repeat(120));
        let mut long_clip = NewClip::from_text(long_body.clone(), Some("Editor".into()), t + 1);
        long_clip.collection = Some("Work/Docs".into());
        let long_clip = server.db().upsert_clip_at(long_clip, t + 1).unwrap();
        server.db().toggle_mcp_shared(&long_clip.id).unwrap();

        // 3. Private (unpinned, unshared) clip that must stay invisible to tote_search and tote_get_clip.
        let private_clip = server
            .db()
            .upsert_clip_at(
                NewClip::from_text("private migration_report secret".into(), None, t + 2),
                t + 2,
            )
            .unwrap();

        // 4. Fill 15 newer pinned clips in another collection to prove SQL filter pushdown works
        //    even when requesting a small limit for an older collection.
        for i in 0..15 {
            let mut filler = NewClip::from_text(
                format!("deploy_status note #{i} unrelated"),
                Some("Notes".into()),
                t + 10 + i,
            );
            filler.mcp_shared = true;
            filler.collection = Some("Other".into());
            server.db().upsert_clip_at(filler, t + 10 + i).unwrap();
        }

        // Underscore tokenization: searching "id" or "user_id" finds `user_id`.
        let snake_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "id" } }
            }),
        );
        let snake_payload: Value =
            serde_json::from_str(snake_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(snake_payload["matchMode"], "all");
        assert!(
            snake_payload["clips"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == snake.id)
        );

        // Multi-word AND -> OR fallback when one term does not exist anywhere.
        let fallback_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "user_id nonexistentterm" } }
            }),
        );
        let fallback_payload: Value = serde_json::from_str(
            fallback_res["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(fallback_payload["matchMode"], "any");
        assert_eq!(fallback_payload["clips"][0]["id"], snake.id);

        // Searching solely for a redacted secret token must still return 0 hits.
        let secret_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "supersecret1234567890abcdef" } }
            }),
        );
        let secret_payload: Value =
            serde_json::from_str(secret_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert!(secret_payload["clips"].as_array().unwrap().is_empty());

        // SQL filter pushdown: older Work/SQL clip is still returned with limit=1 despite 15 newer Other clips.
        let pushed_search = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {
                    "name": "tote_search",
                    "arguments": { "query": "deploy_status", "collection": "Work", "limit": 1 }
                }
            }),
        );
        let pushed_payload: Value = serde_json::from_str(
            pushed_search["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(pushed_payload["clips"].as_array().unwrap().len(), 1);
        assert_eq!(pushed_payload["clips"][0]["id"], snake.id);

        let pushed_pinned = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 14,
                "method": "tools/call",
                "params": {
                    "name": "tote_get_pinned",
                    "arguments": { "collection": "Work", "limit": 2 }
                }
            }),
        );
        let pinned_payload: Value = serde_json::from_str(
            pushed_pinned["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(pinned_payload["clips"].as_array().unwrap().len(), 2);

        // Body truncation in tote_search + full fetch via tote_get_clip.
        let trunc_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": {
                    "name": "tote_search",
                    "arguments": { "query": "migration_report", "max_chars": 200 }
                }
            }),
        );
        let trunc_payload: Value =
            serde_json::from_str(trunc_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(trunc_payload["clips"].as_array().unwrap().len(), 1);
        assert_eq!(trunc_payload["clips"][0]["id"], long_clip.id);
        assert_eq!(trunc_payload["clips"][0]["truncated"], true);
        assert_eq!(
            trunc_payload["clips"][0]["totalChars"].as_u64().unwrap() as usize,
            long_body.chars().count()
        );
        assert_eq!(
            trunc_payload["clips"][0]["content"]
                .as_str()
                .unwrap()
                .chars()
                .count(),
            200
        );

        let full_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 16,
                "method": "tools/call",
                "params": { "name": "tote_get_clip", "arguments": { "id": long_clip.id } }
            }),
        );
        assert_eq!(full_res["result"]["isError"], false);
        let full_payload: Value =
            serde_json::from_str(full_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(full_payload["content"].as_str().unwrap(), long_body);
        assert!(full_payload.get("truncated").is_none());

        // tote_get_clip denies private clips.
        let denied_private = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 17,
                "method": "tools/call",
                "params": { "name": "tote_get_clip", "arguments": { "id": private_clip.id } }
            }),
        );
        assert_eq!(denied_private["result"]["isError"], true);
    }

    #[test]
    fn enforces_corrupt_collection_fail_closed_two_call_push_guard_placeholder_oracle_and_scratchpad_mode()
     {
        let mut server = McpServer::new(Db::open_in_memory().unwrap());
        call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "security-test" } }
            }),
        );
        let client = server
            .db()
            .get_mcp_client_by_name("security-test")
            .unwrap()
            .unwrap();
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();

        // 1. Two-call tote_push on a user's private clip must not overwrite source_app/collection or pin it.
        let mut user_clip = NewClip::from_text(
            "private user note".to_string(),
            Some("Obsidian".to_string()),
            1000,
        );
        user_clip.collection = Some("Personal".to_string());
        let saved_user = server.db().upsert_clip_at(user_clip, 1000).unwrap();

        for call_id in [2, 3] {
            let res = call(
                &mut server,
                json!({
                    "jsonrpc": "2.0",
                    "id": call_id,
                    "method": "tools/call",
                    "params": {
                        "name": "tote_push",
                        "arguments": {
                            "content": "private user note",
                            "collection": "Work",
                            "pinned": true,
                            "copy": false
                        }
                    }
                }),
            );
            assert_eq!(res["result"]["isError"], false);
        }
        let reloaded = server.db().get_clip(&saved_user.id).unwrap().unwrap();
        assert_eq!(reloaded.source_app.as_deref(), Some("Obsidian"));
        assert_eq!(reloaded.collection.as_deref(), Some("Personal"));
        assert!(!reloaded.pinned);

        // 2. tote_search must not use [SECRET redacted] placeholder tokens as a prefix oracle.
        let mut secret_clip = NewClip::from_text(
            "DB_PASSWORD=redfox999\nconfig=ok".to_string(),
            Some("Terminal".to_string()),
            2000,
        );
        secret_clip.mcp_shared = true;
        server.db().upsert_clip_at(secret_clip, 2000).unwrap();

        let oracle_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "red" } }
            }),
        );
        let oracle_payload: Value =
            serde_json::from_str(oracle_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(oracle_payload["clips"].as_array().unwrap().len(), 0);

        // 3. tote_write_scratchpad rejects invalid modes instead of wiping existing content.
        let bad_mode = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "tote_write_scratchpad",
                    "arguments": { "title": "Tab 1", "content": "hi", "mode": "prepend" }
                }
            }),
        );
        assert_eq!(bad_mode["result"]["isError"], true);

        // 4. Corrupted allowed_collections JSON fails closed in allows_collection too.
        let mut corrupted = client.clone();
        corrupted.allowed_collections = Some(Vec::new());
        assert!(!corrupted.allows_collection(Some("Work")));
        assert!(!corrupted.allows_collection(None));
    }

    #[test]
    fn bundle_contract_fixture_allows_bundled_images_blocks_spoofs_and_handles_multiple_shared_bundles()
     {
        let base =
            std::env::temp_dir().join(format!("tote-mcp-bundle-contract-{}", uuid::Uuid::new_v4()));
        let images_dir = base.join("images");
        std::fs::create_dir_all(&images_dir).unwrap();

        let png_bytes = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];

        let make_img = |id: &str, filename: &str, collection: Option<&str>| {
            let p = images_dir.join(filename);
            std::fs::write(&p, &png_bytes).unwrap();
            NewClip {
                id: Some(id.to_string()),
                kind: crate::classifier::ClipKind::Image,
                content: "Image 2×2".into(),
                preview: "Image 2×2".into(),
                language: Some("IMG".into()),
                image_path: Some(p.to_string_lossy().into_owned()),
                width: Some(2),
                height: Some(2),
                byte_size: png_bytes.len() as i64,
                ocr_text: None,
                html_content: None,
                source_app: Some("Vivaldi".into()),
                content_hash: format!("hash-{id}"),
                pinned: false,
                collection: collection.map(ToString::to_string),
                mcp_shared: false,
                expires_at: None,
            }
        };

        let db = Db::open_in_memory().unwrap();
        let mut server = McpServer::with_images_dir(db, images_dir.clone());
        call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "Contract Client" } }
            }),
        );
        let client = server
            .db()
            .get_mcp_client_by_name("Contract Client")
            .unwrap()
            .unwrap();
        server
            .db()
            .set_mcp_client_approved(&client.id, true)
            .unwrap();

        let t = now_ms();
        server
            .db()
            .upsert_clip_at(
                make_img("img-bundled-1", "annotated-shot.png", Some("Work")),
                t,
            )
            .unwrap();
        server
            .db()
            .upsert_clip_at(
                make_img("img-bundled-2", "second-shot.png", Some("Work")),
                t + 1,
            )
            .unwrap();
        server
            .db()
            .upsert_clip_at(
                make_img("img-spoofed-fence", "spoof-fence.png", None),
                t + 2,
            )
            .unwrap();
        server
            .db()
            .upsert_clip_at(make_img("img-spoofed-text", "private.png", None), t + 3)
            .unwrap();
        server
            .db()
            .upsert_clip_at(make_img("img-earlier-bundle", "earlier.png", None), t + 4)
            .unwrap();

        // Share an older Context Bundle referencing img-earlier-bundle.
        let mut older_bundle = NewClip::from_text(
            "**Screenshot**\n- Image ID: `img-earlier-bundle`\n- Image path: `/tmp/tote-images/earlier.png`\n".into(),
            Some(crate::config::CONTEXT_BUNDLE_SOURCE_APP.into()),
            t + 5,
        );
        older_bundle.mcp_shared = true;
        server.db().upsert_clip_at(older_bundle, t + 5).unwrap();

        // Share the exact TS-compiled contract fixture as a newer Context Bundle.
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../shared/fixtures/context-bundle-contract.json"
        ))
        .unwrap();
        let fixture_md = fixture["expectedMarkdown"].as_str().unwrap().to_string();
        let mut contract_bundle = NewClip::from_text(
            fixture_md,
            Some(crate::config::CONTEXT_BUNDLE_SOURCE_APP.into()),
            t + 10,
        );
        contract_bundle.mcp_shared = true;
        server.db().upsert_clip_at(contract_bundle, t + 10).unwrap();

        // Allowed: both real screenshots (by ID and stem) AND screenshot from the older shared bundle.
        for (req_id, img_id) in [
            (10, "img-bundled-1"),
            (11, "annotated-shot"),
            (12, "img-bundled-2"),
            (13, "img-earlier-bundle"),
        ] {
            let res = call(
                &mut server,
                json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "tools/call",
                    "params": { "name": "tote_get_image", "arguments": { "id": img_id } }
                }),
            );
            assert_eq!(
                res["result"]["isError"], false,
                "expected {img_id} to be allowed"
            );
            assert_eq!(res["result"]["content"][0]["type"], "image");
        }

        // Denied: spoofed IDs inside tilde-fenced code and plain text, plus spoofed path stem.
        for (req_id, img_id) in [
            (20, "img-spoofed-fence"),
            (21, "img-spoofed-text"),
            (22, "private"),
        ] {
            let res = call(
                &mut server,
                json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "tools/call",
                    "params": { "name": "tote_get_image", "arguments": { "id": img_id } }
                }),
            );
            assert_eq!(
                res["result"]["isError"], true,
                "expected spoofed image {img_id} to be denied"
            );
        }

        // Denied: collection-restricted client cannot use bundle-based image grants even if
        // the underlying screenshot happens to belong to its allowed collection.
        server
            .db()
            .set_mcp_client_permissions(
                &client.id,
                &McpClientPermissions {
                    can_read: true,
                    can_push: true,
                    can_write_scratchpad: true,
                    allowed_collections: Some(vec!["Work".into()]),
                },
            )
            .unwrap();
        let scoped_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": { "name": "tote_get_image", "arguments": { "id": "img-bundled-1" } }
            }),
        );
        assert_eq!(scoped_res["result"]["isError"], true);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn resources_and_prompts_enforce_opt_in_sharing_for_pinned_clips_and_bundles() {
        let mut server = setup_approved_server();
        let t = now_ms();

        let mut pinned_only = NewClip::from_text(
            "pinned-only-secret-token-body".into(),
            Some("Notes".into()),
            t,
        );
        pinned_only.pinned = true;
        let pinned_only = server.db().upsert_clip_at(pinned_only, t).unwrap();

        let unshared_bundle = server
            .db()
            .upsert_clip_at(
                NewClip::from_text(
                    "private-bundle-diagnostic-line".into(),
                    Some(crate::config::CONTEXT_BUNDLE_SOURCE_APP.into()),
                    t + 1,
                ),
                t + 1,
            )
            .unwrap();

        // Before sharing: resources and prompts must NOT leak pinned-only clips or unshared bundles.
        let pinned_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "resources/read",
                "params": { "uri": "tote://clips/pinned" }
            }),
        );
        assert!(
            !pinned_res["result"]["contents"][0]["text"]
                .as_str()
                .unwrap()
                .contains("pinned-only-secret-token-body")
        );

        let bundle_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "resources/read",
                "params": { "uri": "tote://bundle/active" }
            }),
        );
        let bundle_text = bundle_res["result"]["contents"][0]["text"]
            .as_str()
            .unwrap();
        assert!(bundle_text.contains("No shared Context Bundle"));
        assert!(!bundle_text.contains("private-bundle-diagnostic-line"));

        let debug_prompt = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "prompts/get",
                "params": { "name": "tote-debug-bundle", "arguments": {} }
            }),
        );
        assert!(
            !debug_prompt["result"]["messages"][0]["content"]["text"]
                .as_str()
                .unwrap()
                .contains("private-bundle-diagnostic-line")
        );

        let review_prompt = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "prompts/get",
                "params": { "name": "tote-review-pinned", "arguments": {} }
            }),
        );
        assert!(
            !review_prompt["result"]["messages"][0]["content"]["text"]
                .as_str()
                .unwrap()
                .contains("pinned-only-secret-token-body")
        );

        // After explicit Share with agents: all four return the shared content.
        server.db().toggle_mcp_shared(&pinned_only.id).unwrap();
        server.db().toggle_mcp_shared(&unshared_bundle.id).unwrap();

        let pinned_res_after = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "resources/read",
                "params": { "uri": "tote://clips/pinned" }
            }),
        );
        assert!(
            pinned_res_after["result"]["contents"][0]["text"]
                .as_str()
                .unwrap()
                .contains("pinned-only-secret-token-body")
        );

        let bundle_res_after = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "resources/read",
                "params": { "uri": "tote://bundle/active" }
            }),
        );
        assert!(
            bundle_res_after["result"]["contents"][0]["text"]
                .as_str()
                .unwrap()
                .contains("private-bundle-diagnostic-line")
        );

        let debug_prompt_after = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "prompts/get",
                "params": { "name": "tote-debug-bundle", "arguments": {} }
            }),
        );
        assert!(
            debug_prompt_after["result"]["messages"][0]["content"]["text"]
                .as_str()
                .unwrap()
                .contains("private-bundle-diagnostic-line")
        );

        let review_prompt_after = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 23,
                "method": "prompts/get",
                "params": { "name": "tote-review-pinned", "arguments": {} }
            }),
        );
        assert!(
            review_prompt_after["result"]["messages"][0]["content"]["text"]
                .as_str()
                .unwrap()
                .contains("pinned-only-secret-token-body")
        );
    }
}

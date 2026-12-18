mod paths;
mod tools;

use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::db::Db;
use crate::error::ToteResult;

pub use crate::config::MCP_AGENT_SOURCE_APP;
pub use crate::config::setting_keys::{
    ACTIVE_BUNDLE as ACTIVE_BUNDLE_KEY, MCP_ALLOW_READ_LATEST as MCP_ALLOW_READ_LATEST_KEY,
};
pub use paths::default_db_path;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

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
    client_name: String,
}

impl McpServer {
    pub fn new(db: Db) -> Self {
        Self {
            db,
            client_name: "unknown".to_string(),
        }
    }

    pub fn db(&self) -> &Db {
        &self.db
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
                let name = req
                    .params
                    .get("clientInfo")
                    .and_then(|c| c.get("name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("unknown");
                self.client_name = name.to_string();
                let _ = self.db.upsert_mcp_client(&self.client_name);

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
                                }
                            },
                            "serverInfo": {
                                "name": "tote-mcp",
                                "version": env!("CARGO_PKG_VERSION")
                            },
                            "instructions": "Tote local clipboard shelf MCP server. Only explicitly shared or pinned clips are exposed. All returned text is deterministically redacted."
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
            other => id.map(|req_id| {
                error_response(req_id, -32601, &format!("Method not found: {other}"))
            }),
        }
    }

    fn is_client_approved(&self) -> bool {
        match self.db.upsert_mcp_client(&self.client_name) {
            Ok(client) => client.approved,
            Err(_) => false,
        }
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
        let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

        if !self.is_client_approved() {
            let msg = format!(
                "Client '{}' is awaiting consent. Approve it in Tote -> MCP before calling tools.",
                self.client_name
            );
            self.audit(tool_name, "denied", 0, Some("client not approved"));
            return tools::tool_error(&msg);
        }

        tools::dispatch_tool(self, tool_name, &args)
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
    let mut server = McpServer::new(db);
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
        if arg == "--db" {
            if let Some(val) = args.next() {
                db_path = Some(PathBuf::from(val));
            }
        }
    }
    let path = db_path.unwrap_or_else(default_db_path);
    let db = Db::open(&path)?;
    run_stdio_with_db(db)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewClip, now_ms};

    fn call(server: &mut McpServer, req: Value) -> Value {
        let raw = server.handle_line(&req.to_string()).expect("expected reply");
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
                    "protocolVersion": "2024-11-05",
                    "clientInfo": { "name": "Claude Code", "version": "1.0" }
                }
            }),
        );
        assert_eq!(init["result"]["serverInfo"]["name"], "tote-mcp");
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
    fn lists_all_six_tools_and_blocks_unapproved_clients() {
        let mut server = McpServer::new(Db::open_in_memory().unwrap());
        let list = call(
            &mut server,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
        );
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                "tote_get_pinned",
                "tote_read_latest",
                "tote_search",
                "tote_read_scratchpad",
                "tote_push",
                "tote_bundle",
            ]
        );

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
    fn get_pinned_and_search_respect_privacy_and_redact_secrets() {
        let mut server = setup_approved_server();
        let t = now_ms();

        let shared = server
            .db()
            .upsert_clip_at(
                NewClip::from_text(
                    "shared needle sk-proj-demo1234567890abcdef123456 ops@example.com".into(),
                    Some("Ghostty".into()),
                    t,
                ),
                t,
            )
            .unwrap();
        server.db().toggle_mcp_shared(&shared.id).unwrap();

        let private_clip = NewClip::from_text(
            "private needle secret-private-value".into(),
            Some("Firefox".into()),
            t + 1,
        );
        server.db().upsert_clip_at(private_clip, t + 1).unwrap();

        let pinned_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_get_pinned", "arguments": {} }
            }),
        );
        let text = pinned_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("[API_KEY redacted]"));
        assert!(text.contains("[EMAIL redacted]"));
        assert!(!text.contains("sk-proj-demo1234567890abcdef123456"));
        assert!(!text.contains("ops@example.com"));
        assert!(!text.contains("private needle"));
        assert!(!text.contains("\"preview\""));
        assert!(!text.contains(":null"));
        assert!(!text.contains("\"pinned\":false"));
        let parsed: Value = serde_json::from_str(text).unwrap();
        let updated = parsed["clips"][0]["updated"].as_str().unwrap();
        assert!(updated.ends_with('Z') && updated.contains('T'));

        let search_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_search", "arguments": { "query": "needle" } }
            }),
        );
        let search_text = search_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(search_text.contains("shared needle"));
        assert!(!search_text.contains("private needle"));
    }

    #[test]
    fn read_latest_is_disabled_by_default_and_works_when_enabled() {
        let mut server = setup_approved_server();
        let t = now_ms();
        server
            .db()
            .upsert_clip_at(
                NewClip::from_text("latest token Bearer abcdef1234567890xyz".into(), None, t),
                t,
            )
            .unwrap();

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

        server
            .db()
            .set_setting(MCP_ALLOW_READ_LATEST_KEY, "true")
            .unwrap();

        let allowed = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "tote_read_latest", "arguments": {} }
            }),
        );
        assert_eq!(allowed["result"]["isError"], false);
        let text = allowed["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("Bearer [BEARER_TOKEN redacted]"));
        assert!(!text.contains("abcdef1234567890xyz"));
    }

    #[test]
    fn read_scratchpad_push_and_bundle_work_and_audit_chain_stays_valid() {
        let mut server = setup_approved_server();
        let pads = server.db().list_scratchpads().unwrap();
        server
            .db()
            .save_scratchpad(&pads[0].id, Some("Bug #412"), "host 10.0.4.18", None)
            .unwrap();

        let pad_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "tote_read_scratchpad", "arguments": { "title": "bug #412" } }
            }),
        );
        assert_eq!(pad_res["result"]["isError"], false);
        let pad_text = pad_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(pad_text.contains("[IP redacted]"));
        assert!(!pad_text.contains("10.0.4.18"));

        let push_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "tote_push",
                    "arguments": { "content": "SELECT 1;", "collection": "SQL", "pinned": true }
                }
            }),
        );
        assert_eq!(push_res["result"]["isError"], false);
        let pushed_id = serde_json::from_str::<Value>(
            push_res["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let clip = server.db().get_clip(&pushed_id).unwrap().unwrap();
        assert_eq!(clip.source_app.as_deref(), Some(MCP_AGENT_SOURCE_APP));
        assert!(clip.mcp_shared);
        assert!(clip.pinned);

        server
            .db()
            .set_setting(ACTIVE_BUNDLE_KEY, "## Bundle\ncontact admin@example.com")
            .unwrap();
        let bundle_res = call(
            &mut server,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "tote_bundle", "arguments": {} }
            }),
        );
        let bundle_text = bundle_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(bundle_text.contains("[EMAIL redacted]"));
        assert!(!bundle_text.contains("admin@example.com"));

        assert!(server.db().verify_mcp_audit_chain().unwrap());
        assert_eq!(server.db().list_mcp_audit_log(10).unwrap().len(), 3);
    }
}

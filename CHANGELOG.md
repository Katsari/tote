# Changelog

All notable changes to Tote are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Tote follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-18

### Features

- Initial release of Tote: local-first clipboard shelf, scratchpad, and MCP desk for Linux (X11 and Wayland) and macOS.
- **collections:** Hierarchical sub-collections with slash-path filtering, hover Collections menu, and collection picker modal.
- **ai:** Optional BYOK AI transforms powered by official Vercel AI SDK providers (Google, OpenAI, Anthropic, OpenRouter, Ollama) with configurable reasoning effort and secret redaction before sending.
- **ocr:** Local PP-OCRv5 Mobile ONNX text extraction for screenshot clips.
- **mcp:** Local stdio MCP server (`tote-mcp`) with opt-in sharing, secret redaction, and hash-chained audit log.

### Bug Fixes

- **collections:** Repair legacy image paths on startup so older screenshot clips load cleanly.
- **ui:** Fix modal sizing, hover states, and custom clip row context menu on Linux WebKitGTK.
- **release:** Fix macOS universal `tote-mcp` bundling and Linux RPM duplicate binary packaging.

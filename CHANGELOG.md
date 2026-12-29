# Changelog

All notable changes to Tote are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Tote follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-29

### Added

- **Rich HTML and table conversion (`Ctrl+M`):** Capture OS clipboard HTML on Linux (Wayland/X11) and Windows so **To Markdown** converts copied webpages, rich text, and spreadsheet tables into clean GitHub-Flavored Markdown.
- **New `Rewrite clearly` AI action and upgraded preview modal:** Polish prose in place or review streamed AI output with rendered Markdown preview, one-click refine presets, **Open in Scratchpad**, and `Ctrl+Enter` apply.
- **Full-clip MCP reads and guided setup:** Add the `tote_get_clip` tool for reading full clips after search, plus one-click client config copy in the MCP tab.

### Changed

- **Focused transforms and AI actions:** Streamline offline transforms to the 10 most useful tools ordered by daily use, remove the `Ctrl+R` shortcut, and keep 4 curated AI actions alongside **Polish bundle** and custom prompts.
- **Smarter MCP search and clipboard handoff:** Improve `tote_search` with `snake_case` tokenization, relaxed matching, body truncation, and SQL filter pushdown; `tote_push` now copies agent snippets straight to your system clipboard by default.

### Fixed

- **Keep-open persistence and Hyprland focus:** Remember Keep-Open mode (`Ctrl+D`) across restarts and stop blur-to-hide from dismissing Tote under Hyprland `follow_mouse = 1`.
- **MCP security and secret redaction:** Expand secret detection (including indented `.env` values), close collection-scope and hash-collision bypasses, block non-local image paths, and prevent search placeholder oracles.
- **Scratchpad and shortcut reliability:** Prevent concurrent edits and MCP scratchpad updates from being overwritten, keep global shortcuts from firing behind open dialogs, and fix Linux Wayland HTML reads and Windows clipboard handoff polling.

## [0.1.1] - 2026-12-24

### Added

- **Smart Markdown Context Bundles:** Group adjacent links, colors, and files in user order under a `# Context` heading instead of numbered `Clip N` headers.
- **Active Context Bundle controls in MCP:** Expand, copy, or clear the active Context Bundle from the MCP tab with a 5-second Undo toast.
- **MCP list pagination and clip previews:** Cap **From agent**, **Shared with agents**, and **Audit log** at 5 rows with one-click **Show all** and **Show less**, show image thumbnails and color swatches, and list pinned clips alongside explicitly shared clips.

### Fixed

- **Linux WebKitGTK gray screens:** Disable WebKitGTK DMA-BUF rendering by default on Linux and automatically reload the webview if the WebKit web process terminates.
- **Linux installer reliability:** Pin the GPG fingerprint check, wait on apt locks, and declare `amd64` architecture in `tote.sources`.
- **Cursor reveal offset:** Align Tote under the cursor so the pointer lands in the center of the first clip row, with or without the **Pinned** section header.
- **Drag crash guard and panic logs:** Limit the native file-drag plugin to local image and file clips with a single-flight guard, and log Rust panics to Tote's JSONL log files.
- **Active bundle images over MCP:** Allow `tote_get_image` to resolve screenshots referenced in the active Context Bundle while respecting client collection scopes.

### Performance

- **Faster cold and warm startup:** Move startup database cleanup and image path repair off the main thread, combine `xdotool` window queries into one spawn, lazy-load secondary views and modals, and pause hidden UI timers.
- **SQLite query optimization:** Tune SQLite pragmas and replace unused indexes with composite and covering partial indexes verified with `EXPLAIN QUERY PLAN`.

## [0.1.0] - 2026-12-23

First public beta release of Tote — a fast, local-first clipboard manager, screenshot annotator, scratchpad, and local MCP bridge for Linux and Windows.

### Highlights

- **Search & paste under your cursor:** Instant clipboard history for text, code, files, links, images, and colors with quick paste (`1`–`9`), drag-and-drop, and pinning.
- **Offline OCR & screenshot annotation:** Extract text from screenshots locally and annotate images with arrows, boxes, step numbers, labels, redactions, and crop.
- **Transforms, collections & rules:** 18 offline text/code transforms, code editing in 12+ languages, nested collections, and auto-sort/expiry rules.
- **Scratchpad & Context Bundles:** Draft snippets in up to 5 scratchpad tabs or combine clips into a single Markdown bundle (`Ctrl+B`).
- **Local MCP server (`tote-mcp`) & optional AI actions:** Connect coding agents with per-client permissions, local audit logging, and automatic secret redaction.
- **Privacy-first storage:** Local SQLite database, automatic password-manager exclusion, 2FA auto-expiry, and passphrase-encrypted backups.

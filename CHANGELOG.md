# Changelog

All notable changes to Tote are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Tote follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.1] - 2026-12-18

### Fixed

- **ai:** Removed `"Flag missing essentials as open questions"` from `format-agent-prompt` and `"; note missing context"` from `explain-error` so responses stop asking follow-up questions to the user, and added `"Output only the prompt, ready to paste."` to `format-agent-prompt`.
- **preview:** Normalized GFM task-list items (`- [x]`, `- [ ]`) in `ToteMarkdownPreview.vue` via `normalizeTaskListMarkdown` so checked and unchecked items render cleanly without empty bullet lines while leaving fenced code blocks untouched.

### Changed

- **refactor:** Used the Rust classifier as the single language detector.
- **chore:** Pinned Node 26 in `.nvmrc`.

## [0.3.0] - 2026-12-18

### Added

- **preview:** Read-only rendered Markdown preview (`ToteMarkdownPreview.vue` powered by Nuxt UI `UEditor`) for Markdown clips (open rendered by default with `Raw`/`Preview` flip) and Scratchpad tabs with detected Markdown (`Preview`/`Edit` flip).
- **clips:** Merged single `h-10` search and filter bar with hover `All types` and `Collections` popovers, inline **Pinned** and **Most recent** section headers when unsearched, and hairline-tick metadata in `PreviewToolbar`.
- **ui:** Optically matched `20×20` row icons (`clipTypeIcon`), thumbnails, and color swatches with borderless rounded pill rows across **Clips**, **Images**, **Scratchpad**, **MCP**, **Collections**, **Settings**, and **Help**.
- **ai:** Shortened, destination-aware prompts across all 7 AI actions that adapt output structure to any input type without rigid templates.

### Changed

- **transforms:** Renamed `Fix wrapped lines` to `Unwrap lines` and placed `Format` first so `Unwrap lines` leads the `Ctrl+K` palette.
- **ux:** Renamed `Docked`/`Float` to `Keep open`/`Auto-hide` in the header and `Keep Window Open` in the system tray, removed header keycaps from `Transform`, simplified the footer shortcuts with clickable `? Shortcuts` and context-aware `Edit`/`Annotate`, removed relative ages from clip rows, and hid redundant pin icons inside the **Pinned** section.
- **copy:** Removed `"MCP desk"` jargon across config, packaging, UI, and docs; refined Help modal shortcuts and workflow wording.

### Fixed

- **ui:** Eliminated the white-to-green focus flash on inputs in WebKitGTK by moving `:focus-visible` into `@layer base` and using a smooth `focus-within` bottom hairline on the merged search bar.
- **editor:** Made `ImageAnnotationModal` solid edge-to-edge (`:fullscreen="true"`, opaque `--tote-surface` overlay) so the background behind Tote no longer shows through modal margins.
- **preview:** Fixed oversized inline `<code>` inside Markdown headings, hid `To Markdown` on Markdown clips containing `<placeholder>` text, removed false `User note:` headers when running `Summarize for AI` on images, disabled `Summarize for AI` until OCR exists, fixed `CODE - MD` headings in Context Bundles, and hardened `wrapInCodeFence` for nested ```` ``` ```` + `~~~~` blocks.

## [0.2.2] - 2026-12-18

### Added

- **collections:** Inline sibling reordering (`Edit order` inside the Collections popover with pointer drag-and-drop and `Alt+Arrow` keys), persisted `collection_order` setting, and **Manage collections** modal for renaming, merging, removing tags (keeping clips), and drag-to-reparenting across folders.
- **mcp:** `tote_push_image` tool to push local PNG, JPEG, WebP, or GIF images (up to 20 MB) directly into Tote's gallery under **From agent** with deduplication and safe containment.
- **mcp:** Inline click-to-expand preview drawers and **Open in Clips** jump buttons in both **From agent** and **Shared with agents** lists.
- **perf:** Slim `ClipListItem` summary projection (`list_clip_summaries` / `search_clip_summaries`) with lazy full-clip hydration, `shallowRef` state, O(1) index maps, `v-memo` row recycling, `contain: strict` rows, virtualized `ClipImageGrid`, reused CodeMirror preview instance, and cached `Intl.DateTimeFormat`.
- **icons:** Regenerated crisp even-integer `128×128` SVG logo and bundled `32×32`, `64×64`, `128×128`, `256×256`, `1024×1024` PNGs, scalable SVG, Windows `icon.ico`, and macOS `icon.icns`.

### Fixed

- **editor:** Expand Image Annotation window in place around its current center (positioning before resizing, shrinking before restoring) to eliminate the center-jump glitch on Linux X11/Mutter.
- **editor:** Tighten CodeMirror line-number and fold gutters with flush edge-to-edge active-line highlights in preview edit and Scratchpad.
- **collections:** Center icon hover boxes with `square` buttons and replace HTML5 drag with pointer-event dragging to eliminate WebKitGTK drag-ghost glitches.
- **paste:** `Shift+Enter` / **Paste file path** on image clips now pastes the validated local file path instead of `"Image W×H"`.
- **mcp:** `tote_push` no longer sets `mcp_shared = true`, so agent-sent clips stay cleanly in **From agent** instead of duplicating into **Shared with agents**.

## [0.1.0] - 2026-12-18

### Features

- Initial release of Tote: local-first clipboard shelf, scratchpad, and local MCP bridge for Linux (X11 and Wayland) and macOS.
- **collections:** Hierarchical sub-collections with slash-path filtering, hover Collections menu, and collection picker modal.
- **ai:** Optional BYOK AI transforms powered by official Vercel AI SDK providers (Google, OpenAI, Anthropic, OpenRouter, Ollama) with configurable reasoning effort and secret redaction before sending.
- **ocr:** Local PP-OCRv5 Mobile ONNX text extraction for screenshot clips.
- **mcp:** Local stdio MCP server (`tote-mcp`) with opt-in sharing, secret redaction, and hash-chained audit log.

### Bug Fixes

- **collections:** Repair legacy image paths on startup so older screenshot clips load cleanly.
- **ui:** Fix modal sizing, hover states, and custom clip row context menu on Linux WebKitGTK.
- **release:** Fix macOS universal `tote-mcp` bundling and Linux RPM duplicate binary packaging.

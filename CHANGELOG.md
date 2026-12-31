# Changelog

All notable changes to Tote are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Tote follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.2] - 2026-12-31

### Changed

- **Desktop:** Replaced the padded Windows tray icon with a full-bleed badge matching neighboring taskbar icons.
- **Desktop:** Tightened button labels, tooltips, modal descriptions, and MCP instructions across the app for clearer reading.

### Fixed

- **Desktop:** Fixed **Show in file manager** on Windows so paths with spaces highlight the file instead of Documents.
- **Desktop:** Switched HTTP TLS from system OpenSSL to `rustls` so Linux binaries run cleanly on Fedora and Arch.
- **Desktop:** Stripped leading slashes from Windows `file://` clipboard URIs and moved folder opening off the UI thread.

### Security

- **Desktop:** Hardened Windows folder opening with the `explore` verb so sibling executables cannot launch instead.

## [0.3.1] - 2026-12-30

### Breaking

- **Backup:** Replaced v1 JSON backups with a compact encrypted binary format (v1 archives are no longer supported).

### Added

- **Clips:** Added **Show in file manager** to previews and the right-click menu for local files and images.
- **Backup:** Added native location and file pickers, an **Open folder** button, and a size and duration summary.
- **Backup:** Added an **Include unpinned images** toggle (off by default; pinned, in-collection, and shared images stay included).

### Changed

- **Backup:** Export and restore now run in the background, compress metadata, store raw images without Base64 overhead, and restore atomically.
- **AI:** Routed custom prompts to the **Complex** model and reasoning effort.
- **Settings:** Rewrote Help modal workflows to cover editing, bundles, and MCP without split shortcut keycaps.

### Removed

- **Clips:** Removed the duplicate **Copy file** button from file previews.
- **Clips:** Removed the **Redact** button from the preview toolbar (`Redact secrets` stays in `Ctrl+K` and the right-click menu).

### Fixed

- **Editor:** Fixed `"Missing image bytes. Try again."` errors when copying or saving screenshots as PNG, WebP, or JPEG.
- **Transforms:** Stopped **To Markdown** from escaping underscores inside words like `API_KEY=abc` or `snake_case`.

## [0.3.0] - 2026-12-30

Rebuilt the screenshot editor with editable layers and backdrops, brought transforms and AI actions to Scratchpad, and redesigned color previews.

### Added

- **Editor:** Non-destructive editable layers so reopened screenshots keep their original image and shapes.
- **Editor:** Select tool (`V`) with multi-select, duplicate (`Ctrl+D`), and arrow-key nudging.
- **Editor:** Circle (`O`), curved arrows (`A`), Spotlight (`S`), Magnifier (`M`), dashed strokes, fill tint, and rounded corners.
- **Editor:** Three auto-numbered step badge styles, four multi-line text styles, and Blur, Pixelate, and Solid redaction bars (`X`).
- **Editor:** Interactive Crop (`C`) with 8 resize handles and aspect ratio presets.
- **Editor:** Zoomed live Eyedropper (`I`), opacity slider, editable hex input, and recent custom colors.
- **Editor:** Eight gradient backdrops plus Blur, Auto, and Solid modes, frame width, aspect ratios, radius, shadow, and grain.
- **Editor:** Export menu with **Save as PNG/WebP/JPEG**, **Save as new clip**, **Flatten permanently**, and **Revert to original**.
- **Scratchpad:** Offline transforms (in place with Undo) and AI actions with live preview via `Ctrl+K` or the header button.

### Changed

- **Editor:** Set Signal Red as the default color, made the header draggable, and added loading and **Copied** states on Copy and Save.
- **Editor:** Sped up opening, copying, and exporting screenshots across Linux and Windows with pixel-identical preview and export.
- **Clips:** Redesigned color previews with an opacity bar, dark and light contrast checks, and one row of `HEX`, `RGB`, and `HSL` copy cards.
- **Clips:** Named screenshots by filename, OCR text, or capture time instead of repeating the source app name.
- **AI:** Arranged AI Preview actions into one row with a split primary menu.
- **MCP:** Replaced the allowed-collections text input with a multi-select dropdown including **All**, and simplified empty-state copy.
- **Transforms:** Updated **Unwrap lines** to preserve numbered lists, nested bullets, headings, dividers, and code blocks.

### Fixed

- **Editor:** Fixed window jump on open and auto-hide conflicts during save dialogs.
- **MCP:** Removed false hover backgrounds on client rows.

## [0.2.2] - 2026-12-29

### Changed

- **MCP:** Made sharing strictly opt-in for pinned clips and new Context Bundles, with a **Share with agents** action in the bundle toast.
- **MCP:** Sharing a Context Bundle now grants access to its referenced screenshots and files across multiple shared bundles.
- **Clips:** Rapid deletes now update one toast (`N clips deleted`) with batch Undo instead of stacking duplicates.
- **MCP:** Serialized per-client permission updates and synced settings across tabs.

### Removed

- **MCP:** Removed the duplicate **Allow latest clips** toggle and redundant audit status badges from the MCP tab.

### Fixed

- **Settings:** Fixed a startup crash that hid saved Auto-rules and reset AI keys after updates, and flushed unsaved fields on close.
- **Clips:** Hydrated clip content before deleting or editing so Undo and inline editing never lose text.
- **Desktop:** Fixed `Esc` dismissing popups and modals, blocked global shortcuts behind dialogs, and synced the Shortcuts modal and README.
- **Desktop:** Reused one X11 clipboard context to stop connection leaks and added an `xdotool` active-window fallback on Pop!_OS and Ubuntu.
- **Desktop:** Replaced `cmd /C` URL launching on Windows with `rundll32.exe` and stripped `\\?\` prefixes when pasting paths.
- **Backup:** Remapped image paths across Windows and Linux, prevented ID collisions on edited clips, preserved duplicate-titled scratchpads, and synced window settings on restore.

### Security

- **MCP:** Blocked spoofed image IDs inside code blocks or plain text, enforced collection scopes on bundle image grants, and prevented case-variant duplicate clients.

## [0.2.1] - 2026-12-29

### Added

- **Settings:** Signed one-click `.msi` updates on Windows with live download progress in **Settings > About**.
- **Settings:** Daily GitHub Releases check with a dismissible update toast and opt-out toggle in **Settings > About**.
- **Settings:** Platform-specific update instructions and a **Release notes** button.

### Changed

- **Clips:** Removed generic headings from Context Bundles and grouped links, colors, and files into lists only when two or more appear together.
- **AI:** Updated **Polish bundle** to match the cleaner Context Bundle format.
- **MCP:** Collapsed setup instructions once a client is connected and renamed **Allow latest clip** to **Allow latest clips**.
- **Settings:** Tightened helper copy across Settings, Transforms, and dialogs.

### Fixed

- **Desktop:** Saved resized window dimensions across restarts on Omarchy and Hyprland, fixed tray icon autostart, cleared stale paste targets, and improved Chromium/Vivaldi web app names.
- **Desktop:** Switched to the full-color tray icon on Windows for visibility on light and dark taskbars.

## [0.2.0] - 2026-12-29

Added HTML and table conversion in To Markdown, streamlined offline transforms and AI actions, and improved MCP search and Hyprland stability.

### Added

- **Transforms:** Converted copied rich text, HTML, and spreadsheet tables to Markdown (`Ctrl+M`) on Linux and Windows.
- **AI:** Added **Rewrite clearly** to turn rough text into plain prose while keeping code, links, and names intact.
- **AI:** Added rendered Markdown view with Raw toggle, quick **Refine** actions, **Open in Scratchpad**, `Ctrl+Enter` apply/copy, and mid-stream cancel in AI Preview.
- **MCP:** Added `tote_get_clip` and one-click client config copy in the MCP tab.

### Changed

- **Transforms:** Trimmed offline transforms from 18 to the 10 most useful tools ordered by daily use.
- **MCP:** Improved `tote_search` with `snake_case` matching, partial fallbacks, and shorter default previews.
- **MCP:** `tote_push` now copies agent snippets to your clipboard by default for instant pasting.

### Removed

- **Transforms:** Removed the `Ctrl+R` shortcut (`Redact secrets` stays in `Ctrl+K` and the context menu).

### Fixed

- **Desktop:** Persisted **Keep-Open** (`Ctrl+D`) across restarts and stopped Hyprland hover-focus from closing Tote on pointer leave.
- **Scratchpad:** Fixed race conditions where editing during AI cleanup, closing a tab, or receiving an MCP write could overwrite notes.
- **Desktop:** Blocked clip shortcuts behind open dialogs, disabled text transforms on file clips, and fixed Wayland HTML stalls and Windows clipboard locks.

### Security

- **Transforms:** Expanded secret redaction to catch more cloud and AI API keys and indented `.env` secrets.
- **MCP:** Tightened access checks on shared collections, pushed clips, and local image paths.

## [0.1.1] - 2026-12-24

### Added

- **Clips:** Grouped adjacent links, colors, and files in Context Bundles under a `# Context` heading instead of numbered clip headers.
- **MCP:** Added expand, copy, and clear controls (with 5-second Undo) for the active Context Bundle.
- **MCP:** Paginated **From agent**, **Shared with agents**, and **Audit log** to 5 rows with **Show all**, image thumbnails, and color swatches.

### Changed

- **Desktop:** Moved startup DB cleanup and image path repair off the main thread, batched `xdotool` calls, lazy-loaded secondary views, and paused hidden timers.
- **Desktop:** Tuned SQLite pragmas and replaced unused indexes with composite and covering partial indexes.

### Fixed

- **Desktop:** Disabled WebKitGTK DMA-BUF by default on Linux to prevent gray screens and auto-reloaded crashed webview processes.
- **Desktop:** Pinned the GPG fingerprint check, added apt lock waiting, and declared `amd64` architecture in the Linux installer.
- **Desktop:** Aligned cursor reveal so the pointer lands on the center of the first clip row.
- **Desktop:** Guarded native file dragging to local files and images and logged Rust panics to Tote's JSONL logs.
- **MCP:** Allowed `tote_get_image` to resolve active Context Bundle screenshots within client collection scopes.

## [0.1.0] - 2026-12-23

First public beta of Tote, a local-first clipboard manager, screenshot annotator, scratchpad, and local MCP bridge for Linux and Windows.

### Added

- **Clips:** Instant clipboard history for text, code, files, links, images, and colors with quick paste (`1` to `9`), drag-and-drop, pinning, nested collections, and offline OCR.
- **Editor:** Screenshot annotation with arrows, boxes, step numbers, labels, redactions, and crop.
- **Transforms:** Offline text and code transforms, syntax-highlighted editing in 12+ languages, and automatic secret redaction.
- **Scratchpad:** Up to 5 scratchpad tabs and Markdown Context Bundles (`Ctrl+B`).
- **MCP:** Local `tote-mcp` server with per-client permissions and hash-chained audit logging.
- **AI:** Optional AI actions using your own provider key.
- **Backup:** Passphrase-encrypted backup export and restore.
- **Settings:** Local SQLite storage, automatic password-manager exclusion, 2FA auto-expiry, and auto-sort rules.

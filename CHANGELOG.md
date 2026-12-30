# Changelog

All notable changes to Tote are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Tote follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Screenshot editor

- **Unified high-DPI Canvas 2D engine:** Replaced the split SVG overlay and Canvas export path with a single high-DPI Canvas 2D renderer so the editor preview matches copied and exported files pixel for pixel. Added zoom-to-cursor (`Ctrl+Scroll`, `Ctrl+`/`-`/`0`), `Fit` and `100%` zoom controls, `Space` plus drag panning, and true snapshot Undo and Redo across moves, resizes, deletes, crops, and backdrop changes.
- **Non-destructive re-editing:** Saving an annotated clip now keeps the original image and annotation layers in local SQLite (`original_image_path` and `annotations_json`) so you can reopen any edited screenshot later and move, restyle, or delete shapes. Copying, pasting, dragging, exporting, and MCP image reads always emit flattened pixels, and the **Save** split menu adds **Save as PNG/WebP/JPEG**, **Save as new clip**, **Flatten permanently**, and **Revert to original**.
- **Expanded toolset:** Added a **Pointer/Select** tool (`V`) with multi-select marquee, `Ctrl+D` duplicate, arrow-key nudge, and freehand stroke selection; **Circle/Ellipse** (`O`); curved **Arrows** (`A`) via a draggable midpoint handle; fill tint, dashed stroke, and corner radius controls; 3 **Step badge** styles (**Tinted**, **Solid**, **Halo**) with auto-renumbering and custom start numbers; multi-line **Text** (`Shift+Enter`) in 4 styles (**Clean**, **Badge**, **Mono**, **Serif**); unified **Redact** (`X`) with **Blur**, **Pixelate**, and **Solid** bars; **Focus** tools (**Spotlight** `S` and offset **Magnifier** `M` at 2x to 3x); an **Eyedropper** (`I`) inside the color picker; and interactive **Crop** (`C`) with 8 resize handles, drag-to-move, thirds guides, and `Free`, `16:9`, `4:3`, and `1:1` presets.
- **Multi-layer gradient backdrops:** Added 8 layered gradient backdrops (**Mauve Mist**, **Obsidian Studio**, **Archival Linen**, **Twilight Aurora**, **Amber Horizon**, **Botanical Sage**, **Rose Velvet**, and **Nordic Ice**) alongside **Blur**, **Auto**, and **Solid** modes, an adjustable **Frame width** slider (16 to 180px), corner radius, shadow depth, `Auto`, `16:9`, and `4:3` ratios, an optional 1px inner border, and a subtle anti-banding grain toggle.
- **Window and backend reliability:** Synchronized the editor reveal with window resize settlement to remove X11 open jump, switched image copy to an in-memory clipboard path, added Rust-side WebP and JPEG fallback encoding so Linux WebKitGTK exports always write valid files, kept floating mode from auto-hiding during file save dialogs, cleared stale OCR text after redactions or reverts, preserved originals in encrypted backups, and resolved content-hash collisions when reverting or re-saving clips.

## [0.2.2] - 2026-12-29

Tote `v0.2.2` fixes Settings persistence after upgrades, makes MCP sharing strictly opt-in for pinned clips and Context Bundles, prevents duplicate delete toasts, and fixes image, shortcut, backup, and cross-platform bugs.

### MCP and Privacy

- **Strict opt-in sharing:** Pinned clips and new Context Bundles stay private until you turn on **Share with agents** (bundles offer a one-click **Share with agents** action in the creation toast). Sharing a Context Bundle shares all screenshots and files referenced inside it with approved, unrestricted agents, across multiple shared bundles.
- **Stronger bundle image checks:** Hardened Context Bundle image parsing against spoofed image IDs inside fenced code blocks or plain text, enforced collection scopes on bundle image grants, and prevented duplicate case-variant MCP client entries.
- **Cleaner MCP tab:** Removed the duplicate **Allow latest clips** toggle and redundant audit status badges from the MCP tab, serialized per-client permission updates, and synced settings across tabs.

### Settings and UI

- **Reliable Settings persistence:** Fixed a startup crash in the Settings modal that hid saved Auto-rules and reset AI keys after updates, flushed unsaved fields when closing Settings, and prevented stale refreshes from overwriting newer edits.
- **Deduplicated toasts with batch Undo:** Deleting multiple clips quickly now updates a single toast (`N clips deleted`) instead of stacking duplicates, and clicking **Undo** restores the whole batch.
- **Shortcuts, editing, and Undo fixes:** Hydrated clip content before deleting or editing so Undo and inline editing never lose text, fixed `Esc` dismissing popups and self-managed modals, stopped global shortcuts from firing behind dialogs, and synced the Shortcuts modal and README.

### Cross-Platform and Backups

- **Linux X11 and Windows fixes:** Reused a single X11 clipboard context to stop connection leaks, added an `xdotool` fallback for active-window detection on Pop!_OS and Ubuntu, replaced `cmd /C` URL launching on Windows with `rundll32.exe url.dll,FileProtocolHandler`, and stripped Windows `\\?\` path prefixes when pasting paths.
- **Safer encrypted backups:** Remapped Windows and Linux image paths cleanly across platforms, avoided ID collisions on locally edited clips, preserved duplicate-titled scratchpads, and synced live window settings after restore.

## [0.2.1] - 2026-12-29

Tote `v0.2.1` adds signed one-click updates on Windows, daily update notifications on Windows and Linux, cleaner Context Bundles, and fixes for Omarchy/Hyprland window sizing, tray icons, and UI copy.

### Updates

- **Windows in-app updater:** Signed `.msi` updates can now be downloaded and installed directly from **Settings → About** with live download progress (for updates after `v0.2.1`).
- **Daily update notification:** Tote checks GitHub Releases once a day and shows a dismissible toast (`Tote vX.Y.Z is available`) with an **Update** button that jumps straight to **Settings → About**. Can be turned off anytime in **Settings → About**.
- **Clearer update instructions:** Added platform-specific update hints for Windows and Linux, with a unified **Release notes** button.

### Context Bundles & UI

- **Cleaner Context Bundles:** Removed generic `# Context` and `## Text N (app)` headings, grouped adjacent links, colors, and files into bullet lists only when two or more appear together, and updated the **Polish bundle** AI action to match.
- **UI copy and MCP polish:** Collapsed MCP setup instructions once at least one client is connected, renamed **Allow latest clip** to **Allow latest clips**, and tightened descriptions across Settings, Transforms, and dialogs.

### Fixes

- **Omarchy & Hyprland window size and tray:** Remember your resized window dimensions across close/reopen, show the Tote tray icon reliably on autostart, clear stale paste targets on an empty desktop, and show readable app names for Chromium/Vivaldi web apps.
- **Windows tray icon:** Switched to the full-color icon so Tote stays clearly visible on both light and dark Windows taskbars.

## [0.2.0] - 2026-12-29

Tote `v0.2.0` adds clipboard HTML and table conversion for **To Markdown**, trims offline transforms and AI actions down to the most useful set, improves MCP search and clipboard handoff, and fixes Hyprland focus and Scratchpad save bugs.

### Transforms & AI

- **HTML and tables to Markdown (`Ctrl+M`):** Copy rich text, HTML, or spreadsheet cells and convert headings, links, and tables into clean Markdown (reads clipboard HTML on Linux and Windows).
- **10 core offline transforms:** Cut the transform list from 18 to the 10 most useful tools, ordered by daily use. Removed the `Ctrl+R` shortcut (`Redact secrets` stays in the preview toolbar, right-click menu, and `Ctrl+K`).
- **New `Rewrite clearly` AI action:** Rewrites text into plain, direct prose while keeping code, links, and names intact. Built-in AI actions are now **Clean up text**, **Rewrite clearly**, **Summarize**, **Translate**, **Polish bundle**, and custom prompts.
- **Better AI Preview window:** Added a rendered Markdown view (with a Raw toggle), quick **Refine** buttons, **Open in Scratchpad**, `Ctrl+Enter` to apply or copy, and clean cancellation mid-stream.

### MCP & Privacy

- **New `tote_get_clip` tool and smarter `tote_search`:** Agents can now search `snake_case` names, fall back to partial matches when needed, read short previews by default, and fetch full clips by ID.
- **Instant clipboard handoff and 1-click setup:** `tote_push` copies agent snippets straight to your clipboard by default so you can press `Ctrl+V` right away, and the MCP tab now copies client configs in one click.
- **Stronger secret redaction and access checks:** Catch more cloud/AI API keys and indented `.env` secrets, and tighten MCP checks on shared collections, pushed clips, and local image paths.

### Fixes

- **Keep-Open mode and Hyprland focus:** Remember **Keep-Open** (`Ctrl+D`) across restarts, and stop hover-focus (`follow_mouse = 1` on Hyprland and Omarchy) from closing Tote when your cursor leaves the window.
- **Scratchpad saves:** Fixed edge cases where editing during AI cleanup, closing a tab, or receiving an MCP scratchpad write could overwrite your notes.
- **Shortcuts and clipboard stability:** Stopped clip shortcuts from firing behind open dialogs, disabled text transforms on file clips, and fixed stalled HTML reads on Wayland and extra clipboard locks on Windows.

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

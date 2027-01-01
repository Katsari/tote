# Tote architecture

Tote runs as two local Rust processes on your device: the desktop app (`tote`) and a standalone MCP server (`tote-mcp`). Both share one local SQLite database and one data folder, with no cloud backend.

## System overview

![Tote system architecture showing the desktop app, standalone MCP server, shared Rust core, and local SQLite and disk storage](docs/assets/tote-system-architecture.png)

### Components

- **Desktop app (`tote`):** A Tauri v2 app that watches the clipboard, handles global shortcuts, runs local OCR, and manages the window and tray. Its interface is built with Nuxt 4 and Nuxt UI inside a WebView and talks to Rust over Tauri IPC.
- **Standalone MCP server (`tote-mcp`):** A lightweight Rust binary compiled without desktop GUI libraries. Coding agents launch it over JSON-RPC stdio to read only the clips, screenshots, Context Bundles, and scratchpads you choose to share.
- **Shared core (`tote-core`):** A Rust library shared by both binaries. It handles SQLite queries, clip classification, secret redaction, encrypted `.tote` backups, and the MCP audit log.
- **Local storage (`tote.db` and disk files):** SQLite runs in WAL mode so both processes can read and write at the same time, with FTS5 full-text search across clips and OCR text. Images, backups, redacted daily logs, and downloaded OCR models stay in your local app data folder.

### Key design choices

- **Separate MCP binary:** Compiling `tote-mcp` without Tauri or GTK keeps startup fast for coding agents and avoids display errors in terminal environments. When an agent sends a clip or edits a scratchpad, `tote-mcp` notifies the desktop app to copy it and refresh the UI. Linux uses a Unix socket for this; Windows uses a pending flag in SQLite.
- **Shared secret redaction:** Both Rust and TypeScript load rules from [`shared/redaction-rules.json`](./shared/redaction-rules.json). Tote removes secrets before text leaves over MCP, goes to an optional AI provider, or gets written to log files.
- **Re-editable screenshots:** Tote keeps the original screenshot and stores annotations as JSON in SQLite so you can edit or revert them later. Copying, pasting, exporting, or sharing over MCP always produces a flattened image.
- **No OpenSSL dependency on Linux:** Optional network calls (URL previews and update checks) use `rustls` with the system certificate store. One Ubuntu 22.04 build runs on Ubuntu, Debian, Fedora, openSUSE, and Arch Linux without missing OpenSSL libraries.

## CI/CD and release pipeline

Tote runs three GitHub Actions workflows on Linux and Windows hosted runners to test pull requests, verify installers across distros before release, and capture real desktop UI screenshots on demand.

![Tote CI/CD architecture showing pull request CI, the multi-distro release pipeline, and on-demand visual UI verification](docs/assets/tote-cicd-architecture.png)

### Workflows

- **Pull request and push CI (`ci.yml`):** Runs in 1 to 3 minutes on every pull request and push to `main`, and skips runs when only Markdown or docs change. A `changes` job runs only the affected frontend, Linux Rust, or Windows Rust checks, including X11, Wayland, and Windows clipboard tests.
- **Automated release pipeline (`release.yml`):** Runs on `v*` tags or manual test runs. It builds Linux packages on `ubuntu-22.04` and Windows `.msi` and `.zip` builds on `windows-latest`, then tests clean installs across six Linux distro containers and Windows before publishing the GitHub Release, checksums, provenance attestations, and signed Linux package repos on GitHub Pages.
- **On-demand visual UI verification (`visual-verify.yml`):** A manual workflow (~1 minute) that installs real packages on virtual Linux and Windows desktops, exercises core UI flows (clipboard capture, transforms, screenshot editor, tray icon, and file reveal), and saves screenshots with a JSON summary for review.

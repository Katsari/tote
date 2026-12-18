# Tote

Fast, local-first clipboard shelf, scratchpad, and MCP desk for Linux and macOS.

## Features

- **Clipboard shelf:** Stores history in a local SQLite database (WAL + FTS5) with instant prefix search, pins, collections, and Context Bundles for 2 to 4 clips. Classifies text, code, links, colors, and images locally. One-time codes (OTPs) expire after 2 minutes, and password managers (1Password, Bitwarden, KeePassXC, GNOME Secrets, Seahorse, KWallet, Proton Pass, and others) are ignored by default.
- **Inline editing and scratchpad:** Powered by CodeMirror 6 with syntax highlighting across Markdown, JSON, JS/TS, Python, Ruby, Shell, SQL, HTML, CSS, YAML, Rust, and TOML. Keep up to 5 multi-language scratchpad tabs open until you close them.
- **Offline transforms:** 18 deterministic transforms with zero network calls, including Fix wrapped lines (for terminal output), secret and PII redaction (with inline receipt and Undo), JSON formatting/minifying, and HTML to Markdown.
- **Local OCR:** Runs PP-OCRv5 Mobile locally via `oar-ocr` and ONNX Runtime, downloaded automatically into `~/.local/share/tote/models/pp-ocrv5/` on first run. Falls back to `tesseract` when offline (`TOTE_OCR_OFFLINE=1`).
- **Opt-in local MCP server (`tote-mcp`):** Standalone stdio server so coding agents can read pinned or shared clips, search history, read scratchpads, pull active Context Bundles, or push commands back to your From agent list. Requires per-client approval, keeps `tote_read_latest` off by default, redacts secrets before returning content, and writes a SHA-256 hash-chained audit log.
- **Optional BYOK AI actions:** Disabled by default. Configure OpenAI, Anthropic, Google Gemini, OpenRouter, or local Ollama in Settings for screenshot summaries, bundle polishing, and text cleanup. Secrets are redacted before anything leaves your machine.

## Supported platforms

- **Linux (X11):** Global shortcut registration, active window detection, and auto-paste via `xdotool`.
- **Linux (Wayland / Hyprland / Sway):** Uses `wtype` for auto-paste when available, or copies to the clipboard as a fallback. Bind `tote --toggle` in your compositor to open and hide the window. On Hyprland:

```ini
# ~/.config/hypr/bindings.conf (or hyprland.conf)
bindd = SUPER ALT, V, Tote, exec, tote --toggle
windowrule = float on, center on, size 860 540, match:class ^(tote|Tote)$
```

- **macOS:** Universal (`arm64` + `x86_64`) app bundle with `tote-mcp` included.

## Install

### Prebuilt packages

Download the latest release from [GitHub Releases](https://github.com/Katsari/tote/releases).

- **Debian / Ubuntu (`.deb`):**

```bash
sudo apt install ./Tote_0.1.0_amd64.deb
```

- **Fedora / RHEL (`.rpm`):**

```bash
sudo dnf install ./Tote-0.1.0-1.x86_64.rpm
```

- **Arch Linux (AUR):** Use [`packaging/aur/PKGBUILD`](packaging/aur/PKGBUILD).
- **macOS (Homebrew Cask):** Use [`packaging/homebrew/Casks/tote.rb`](packaging/homebrew/Casks/tote.rb).

### Build from source

Requires Node.js 22+, pnpm 12, and Rust 1.95+.

On Debian or Ubuntu, install the Tauri system dependencies first:

```bash
sudo apt-get update && sudo apt-get install -y \
  build-essential curl file libayatana-appindicator3-dev libgtk-3-dev \
  librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev libxdo-dev patchelf pkg-config wget
```

Build `tote-mcp` first (so the desktop package bundles it), then build the app:

```bash
pnpm install
cargo build --manifest-path src-tauri/Cargo.toml --release --bin tote-mcp
pnpm tauri build --bundles deb
```

To install the compiled binaries, desktop entry, and icons locally on Linux (pass `--autostart` to launch on login):

```bash
./scripts/install-local.sh [--autostart]
```

On macOS or when building all default bundles, run `pnpm tauri build`.

## MCP setup

Add `tote-mcp` to your MCP client configuration (it communicates over stdio and reads Tote's local database):

```json
{
  "mcpServers": {
    "tote": {
      "command": "tote-mcp",
      "args": []
    }
  }
}
```

Pass `--db /path/to/tote.db` (or set `TOTE_DB_PATH`) to point `tote-mcp` at a custom database path. On first connection, approve the client in Tote's MCP tab.

Exposed tools:

- `tote_get_pinned`: Return pinned clips.
- `tote_read_latest`: Return the most recent clip (off by default; enable in Settings or MCP tab).
- `tote_search`: Search shared and pinned clips.
- `tote_read_scratchpad`: Read active scratchpad tabs.
- `tote_push`: Push text or a command into your clipboard shelf (tagged as `MCP Agent`).
- `tote_bundle`: Return the compiled Context Bundle Markdown.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Open or hide Tote | `Super+Alt+V` (or `tote --toggle`) |
| Paste selected clip | `Enter` |
| Paste plain text | `Shift+Enter` |
| Quick paste top 9 | `1` to `9` (or `Alt+1` to `9` while searching) |
| Toggle preview | `Ctrl+Space` (or `ArrowRight` when search is empty, double-click) |
| Edit clip inline | `Ctrl+E` or `E` |
| Transform menu | `Ctrl+K` |
| Redact and copy | `Ctrl+R` |
| HTML to Markdown (copy) | `Ctrl+M` |
| Pin or unpin clip | `Ctrl+P` |
| Add/remove clip in Context Bundle | `Ctrl+B` |
| Delete clip (with Undo) | `Del` or `Ctrl+Backspace` |
| Switch tabs (Clips / Scratchpad / MCP) | `Ctrl+1` / `Ctrl+2` / `Ctrl+3` |
| Keep window open (docked) | `Ctrl+D` |
| Toggle theme | `Ctrl+Shift+T` |
| Settings | `Ctrl+,` |
| Help and shortcuts | `?` or `Ctrl+/` |
| Close overlay, clear search, or hide | `Esc` |

Use `Cmd` in place of `Ctrl` on macOS.

## License

MIT. See [LICENSE](LICENSE) for details.

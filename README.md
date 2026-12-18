# Tote

A fast, private clipboard manager, screenshot annotator, and scratchpad for Linux and macOS — with an optional local MCP bridge for coding agents.

Everything stays on your device. No account, no cloud sync, no subscription.

## What you can do with Tote

- **Find and paste anything in a second:** Opens right under your cursor so you never lose your place. Search text, code, links, colors, and text inside screenshots, paste with `Enter` or `1`–`9`, or drag and drop clips straight into browsers, editors, and chat apps.
- **Browse and annotate screenshots on the spot:** Switch to the **Images** tab for a virtualized thumbnail gallery. Press `E` (or click **Annotate**) to draw arrows, rectangles, lines, freehand notes, highlights, circled step numbers (`1, 2, 3…`) for user guides, text labels, pixelate redactions, or crop — then copy and paste straight back into your app. Use `Shift+Enter` (or **Paste file path**) on any image to paste its local file path into terminals or prompts.
- **Organize with nested collections:** Group clips with slash paths (`Work/Client A`), reorder siblings inline inside the **Collections** popover (`Edit order`), or open **Manage** to drag-to-reparent across folders, rename, merge, or remove collection tags without deleting clips.
- **Read text inside images offline:** Run local OCR on any screenshot to copy text or make it searchable, with zero cloud uploads.
- **Rich previews for links, colors, and code:**
  - **Colors:** Tweak copied colors with the built-in color picker, check light/dark WCAG contrast, and copy as `HEX`, `RGB`, or `HSL`.
  - **Links:** Preview page titles and descriptions safely (local/private URLs and auth links are skipped), strip tracking parameters, or open in your browser.
  - **Code & text:** Syntax-highlighted inline editing across 12+ languages, plus 18 instant offline transforms (fix wrapped terminal lines, redact secrets/PII with Undo, format JSON, HTML to Markdown, and more).
- **Quick scratchpad & Context Bundles:** Keep up to 5 multi-language scratchpad tabs for drafts and snippets, or bundle 2–4 clips into clean, secret-redacted Markdown.
- **Private by default:** Automatically ignores 22 password managers and system keyrings (1Password, Bitwarden, KeePassXC, GNOME Secrets, Proton Pass, and more), expires 2FA/OTP codes after 2 minutes, and starts quietly in your tray on login.
- **Optional MCP & BYOK AI:** Connect coding agents over local stdio (`tote-mcp`) with per-app approval, automatic secret redaction, and an audit log — or add your own API key (OpenAI, Anthropic, Gemini, OpenRouter, or local Ollama) in Settings for optional AI actions.

## Install

Download the latest package from [GitHub Releases](https://github.com/Katsari/tote/releases):

- **Ubuntu / Pop!_OS / Debian (`.deb`):**
  ```bash
  sudo apt install ./Tote_0.2.2_amd64.deb
  ```
- **Fedora / RHEL (`.rpm`):**
  ```bash
  sudo dnf install ./Tote-0.2.2-1.x86_64.rpm
  ```
- **Arch Linux (AUR):** [`packaging/aur/PKGBUILD`](packaging/aur/PKGBUILD)
- **macOS (Homebrew Cask):** [`packaging/homebrew/Casks/tote.rb`](packaging/homebrew/Casks/tote.rb)

### Linux Wayland / Hyprland setup

On X11 (Pop!_OS, Ubuntu, GNOME, KDE), global shortcuts and cursor-anchored paste work out of the box.

On Wayland (Hyprland, Sway, Omarchy), install `wtype` for auto-paste (otherwise Tote copies to your clipboard) and bind `tote --toggle` in your compositor config:

```ini
# ~/.config/hypr/bindings.conf (or hyprland.conf)
exec-once = tote --hidden
bindd = SUPER ALT, V, Tote, exec, tote --toggle
windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)$
```

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Open or hide Tote | `Super+Alt+V` (customizable in Settings) |
| Paste selected clip | `Enter` |
| Paste as plain text / image file path | `Shift+Enter` |
| Quick paste top 9 | `1`–`9` (or `Alt+1`–`9` while searching) |
| Preview selected clip | `Ctrl+Space` or double-click |
| Edit text or annotate image | `Ctrl+E` or `E` |
| Transform menu | `Ctrl+K` |
| Redact secrets and copy | `Ctrl+R` |
| Pin or unpin clip | `Ctrl+P` |
| Add/remove clip in Context Bundle | `Ctrl+B` |
| Delete clip (with Undo) | `Del` or `Ctrl+Backspace` |
| Switch tabs (Clips / Scratchpad / MCP) | `Ctrl+1` / `Ctrl+2` / `Ctrl+3` |
| Keep window open (docked) | `Ctrl+D` |
| Switch light / dark theme | `Ctrl+Shift+T` |
| Settings | `Ctrl+,` |
| Help and shortcuts | `?` or `Ctrl+/` |
| Close overlay, clear search, or hide | `Esc` |

Use `Cmd` instead of `Ctrl` on macOS.

## Connecting a coding agent (MCP)

Tote includes a local stdio MCP server (`tote-mcp`). Add it to your agent's MCP config, then approve the client in Tote's **MCP** tab:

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

Available tools: `tote_get_pinned`, `tote_search`, `tote_read_scratchpad`, `tote_bundle`, `tote_push`, `tote_push_image`, and `tote_read_latest` (off by default). Every text response is redacted for secrets and logged locally. Agent-pushed items land under **From agent** (not duplicated into **Shared with agents**) and expand inline with an **Open in Clips** shortcut.

## Build from source

Requires Node.js 22+, pnpm, and Rust 1.95+.

On Ubuntu / Pop!_OS / Debian:

```bash
sudo apt-get update && sudo apt-get install -y \
  build-essential clang mold curl file libayatana-appindicator3-dev libgtk-3-dev \
  librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev libxdo-dev patchelf pkg-config wget
```

Build the app and `.deb` package:

```bash
pnpm install
cargo build --manifest-path src-tauri/Cargo.toml --release --bin tote-mcp
pnpm tauri build --bundles deb
```

To install locally without a `.deb` (pass `--autostart` to launch hidden on login):

```bash
./scripts/install-local.sh [--autostart]
```

## License

MIT. See [LICENSE](LICENSE) for details.

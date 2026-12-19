<p align="center">
  <img src="docs/assets/tote-readme-hero.png" alt="Tote: Carry everything you copy. Local-first clipboard, screenshot annotator, and MCP bridge in Carbon Graphite dark mode" width="100%" />
</p>

<p align="center">
  <strong>A fast, local-first clipboard manager, screenshot annotator, and scratchpad for Linux and macOS.</strong><br />
  Everything stays on your device. No account, no cloud sync, no subscription.
</p>

<p align="center">
  <a href="#install">Install</a> &nbsp;|&nbsp;
  <a href="#watch-it-in-action">Launch film</a> &nbsp;|&nbsp;
  <a href="#keyboard-shortcuts">Shortcuts</a> &nbsp;|&nbsp;
  <a href="#connect-a-coding-agent-mcp">MCP for agents</a> &nbsp;|&nbsp;
  <a href="https://github.com/Katsari/tote/releases">Releases</a>
</p>

## Watch it in action

<p align="center">
  <a href="launch-film/tote-launch-film.mp4">
    <img src="docs/assets/tote-launch-poster.png" alt="Watch the 40-second Tote launch film" width="88%" />
  </a>
</p>

## What Tote does

- **Search and paste fast:** Opens under your cursor. Search text, code, files, links, colors, and text inside screenshots. Press `Enter` to paste, `Ctrl+Enter` to copy, `1` to `9` for quick paste, or drag and drop clips straight into other apps.
- **Copy files, not just text and images:** Copy any file or folder in your file manager and paste it back later, or press `Shift+Enter` to paste its path.
- **Annotate screenshots:** Switch to **Images** for a thumbnail gallery. Press `E` (or click **Annotate**) to draw arrows, boxes, lines, freehand notes, highlights, step numbers, text labels, pixelate redactions, or crop.
- **Read text inside images offline:** Run local OCR on any screenshot to copy text or make it searchable, with no cloud uploads.
- **Organize with nested collections:** Group clips with slash paths (`Work/Deploy`), reorder collections inline, or use **Manage** to rename, merge, or delete tags without deleting clips.
- **Previews and instant transforms:** Edit code across 12+ languages, tweak copied colors with contrast checks, preview links safely, and run 18 offline transforms in place with multi-step Undo (unwrap lines, redact secrets, format JSON, HTML to Markdown, and more).
- **Scratchpad and Context Bundles:** Keep up to 5 multi-language scratchpad tabs, or mark 2 to 4 clips with `Ctrl+B` to build one redacted Markdown bundle.
- **Private by default:** Ignores password managers and system keyrings automatically (1Password, Bitwarden, KeePassXC, GNOME Secrets, Keychain Access, Proton Pass, and more), expires 2FA codes after 2 minutes, and cleans up deleted screenshot files from disk.
- **Optional MCP and AI:** Connect coding agents over local stdio (`tote-mcp`) with per-client approval and an audit log, or add your own API key (OpenAI, Anthropic, Gemini, OpenRouter, or local Ollama) in Settings.

## Install

Download the latest release from [GitHub Releases](https://github.com/Katsari/tote/releases).

### Ubuntu, Pop!_OS, and Debian

Download `Tote_0.4.0_amd64.deb`, then run:

```bash
sudo apt install ./Tote_0.4.0_amd64.deb
```

### Omarchy and Arch Linux (Hyprland)

Extract `tote-0.4.0-linux-x86_64.tar.gz` wherever you saved it, then run `install-omarchy.sh` inside the extracted folder (if the script was shared separately, place it in that same folder first). It installs Tote and `wtype`, adds the Hyprland shortcut (`Super+Alt+V`), and starts Tote in the tray:

```bash
tar -xzf tote-0.4.0-linux-x86_64.tar.gz
cd tote-0.4.0-linux-x86_64
chmod +x install-omarchy.sh
./install-omarchy.sh
```

To uninstall later, run `./install-omarchy.sh --uninstall`.

### Fedora and RHEL

Download `Tote-0.4.0-1.x86_64.rpm`, then run:

```bash
sudo dnf install ./Tote-0.4.0-1.x86_64.rpm
```

### macOS (Apple Silicon and Intel)

1. Download `Tote_0.4.0_universal.dmg`, open it, and drag **Tote** into **Applications**.
2. Since the app is not Apple-notarized yet, allow it once in Terminal:
   ```bash
   xattr -cr /Applications/Tote.app
   ```
3. Open **Tote** and press `Cmd+Option+V` to show or hide it.
4. *(Optional, for auto-paste on `Enter`)* Allow Tote in **System Settings > Privacy & Security > Accessibility**. Without it, `Enter` copies the clip so you can press `Cmd+V`.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Open or hide Tote | `Super+Alt+V` (change in Settings) |
| Paste selected clip | `Enter` |
| Copy selected clip | `Ctrl+Enter` |
| Paste as plain text or file path | `Shift+Enter` |
| Quick paste top 9 | `1` to `9` (or `Alt+1` to `9` while searching) |
| Preview selected clip | `Ctrl+Space` or double-click |
| Edit clip or annotate image | `Ctrl+E` or `E` |
| Transform menu | `Ctrl+K` |
| Redact secrets and copy | `Ctrl+R` |
| Pin or unpin clip | `Ctrl+P` |
| Add or remove clip in Context Bundle | `Ctrl+B` |
| Delete clip (with Undo) | `Del` or `Ctrl+Backspace` |
| Switch views (Clips, Scratchpad, MCP) | `Ctrl+1`, `Ctrl+2`, `Ctrl+3` |
| Keep window open | `Ctrl+D` |
| Switch light or dark theme | `Ctrl+Shift+T` |
| Settings | `Ctrl+,` |
| Help and shortcuts | `?` or `Ctrl+/` |
| Clear search or hide window | `Esc` |

Use `Cmd` instead of `Ctrl` on macOS.

## Connect a coding agent (MCP)

Add `tote-mcp` to your agent's MCP config, then approve the client in Tote's **MCP** tab:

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

Available tools: `tote_get_pinned`, `tote_search`, `tote_read_scratchpad`, `tote_bundle`, `tote_push`, `tote_push_image`, and `tote_read_latest` (off by default). Secrets are redacted before text is returned, and every call is recorded in the local audit log.

## Build from source

Requires Node.js 26+, pnpm, and Rust 1.95+.

On Ubuntu, Pop!_OS, or Debian, install the system packages first:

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

To install locally without a `.deb` (add `--autostart` to launch hidden on login):

```bash
./scripts/install-local.sh [--autostart]
```

## License

MIT. See [LICENSE](LICENSE) for details.

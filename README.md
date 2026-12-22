<p align="center">
  <img src="docs/assets/tote-readme-hero.png" alt="Tote: local-first clipboard manager, screenshot annotator, and MCP bridge in Carbon Graphite dark mode" width="100%" />
</p>

# Tote

[![CI](https://img.shields.io/github/actions/workflow/status/Katsari/tote/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/Katsari/tote/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Katsari/tote?style=flat-square&label=release)](https://github.com/Katsari/tote/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Katsari/tote/total?style=flat-square)](https://github.com/Katsari/tote/releases)
[![License](https://img.shields.io/github/license/Katsari/tote?style=flat-square)](./LICENSE)

> Local-first clipboard manager, screenshot annotator, and scratchpad for Linux and Windows.

Everything stays on your device. No account, no cloud sync, and no subscription.

## Watch it in action

https://github.com/user-attachments/assets/74152790-2987-4118-a267-f7d57feb7813

## Features

- **Search and paste under your cursor:** Search text, code, files, links, colors, and text inside screenshots. Press `Enter` to paste, `Ctrl+Enter` to copy, `1` to `9` for quick paste, or drag clips into other apps.
- **Files and folders:** Copy files or folders in your file manager and paste them back later, or press `Shift+Enter` to paste the path.
- **Screenshot annotation and offline OCR:** Browse images in a gallery, press `E` to draw arrows, boxes, step numbers, labels, redactions, or crop, and run local OCR with no cloud uploads.
- **Nested collections and transforms:** Group clips with slash paths (`Work/Deploy`), edit code in 12+ languages, check color contrast, and run 18 offline transforms in place with multi-step Undo.
- **Scratchpad and Context Bundles:** Keep up to 5 multi-language scratchpad tabs, or mark clips with `Ctrl+B` to assemble one secret-redacted Markdown bundle.
- **Private by default:** Ignores password managers and system keyrings automatically (1Password, Bitwarden, KeePassXC, GNOME Secrets, Proton Pass, and others), expires 2FA codes after 2 minutes, and deletes removed screenshot files from disk.
- **Optional local MCP and BYOK AI:** Connect coding agents over local stdio (`tote-mcp`) with per-client approval and an audit log, or add your own API key (OpenAI, Anthropic, Gemini, OpenRouter, or local Ollama) in Settings.

## Install

Download the latest release from [GitHub Releases](https://github.com/Katsari/tote/releases/latest) or read the [changelog](./CHANGELOG.md). Replace `<version>` in the commands below with the release version you downloaded.

### Ubuntu, Pop!_OS, and Debian

```bash
sudo apt install ./Tote_<version>_amd64.deb
```

### Omarchy and Arch Linux (Hyprland)

Extract `tote-<version>-linux-x86_64.tar.gz` and run `install-omarchy.sh` to install Tote and `wtype`, configure Hyprland (`Super+Alt+V`), and start Tote in the tray:

```bash
mkdir -p tote-<version>-linux-x86_64
tar -xzf tote-<version>-linux-x86_64.tar.gz -C tote-<version>-linux-x86_64
cd tote-<version>-linux-x86_64
./install-omarchy.sh
```

Run `./install-omarchy.sh --uninstall` to remove it.

### Fedora and RHEL

```bash
sudo dnf install ./Tote-<version>-1.x86_64.rpm
```

### Windows 10 and 11

1. Download and run `Tote_<version>_x64-setup.exe`.
2. Because the installer is not code-signed yet, select **More info** then **Run anyway** if Windows SmartScreen prompts you.
3. Open **Tote** and press `Win+Alt+V` to show or hide it (change the shortcut anytime in Settings).
4. For coding agents over MCP, extract `tote-mcp.exe` from `tote-<version>-windows-x86_64.zip` and point your MCP client to it.

## Connect a coding agent (MCP)

Add `tote-mcp` to your agent's MCP config, then approve the client in Tote's **MCP** tab. You can also copy the resolved binary path directly from the **MCP** tab.

Claude Code:

```bash
claude mcp add tote -- tote-mcp
```

Cursor, Claude Desktop, and other JSON-configured MCP clients:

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

Available tools: `tote_get_pinned`, `tote_search`, `tote_get_image`, `tote_list_collections`, `tote_list_scratchpads`, `tote_read_scratchpad`, `tote_write_scratchpad`, `tote_bundle`, `tote_push`, `tote_push_image`, and `tote_read_latest` (off by default). Tote also exposes MCP resources (`tote://bundle/active`, `tote://clips/pinned`, and `tote://scratchpad/<title>`) and prompts (`tote-debug-bundle`, `tote-review-pinned`). Secrets are redacted before text is returned, each client can be scoped by permission and collection, and every call is logged locally.

## Privacy and storage

- **Local storage only:** Clips, scratchpads, and audit records stay in a local SQLite WAL database on your machine. Captured screenshots are stored on disk with `0600` permissions on Linux and deleted when you remove the clip.
- **Deterministic secret redaction:** Rules in [`shared/redaction-rules.json`](./shared/redaction-rules.json) scrub API keys, bearer tokens, emails, and private IPs before text leaves Tote over MCP or goes to an AI provider.
- **No telemetry:** Tote makes no background network requests. Network access happens only when you fetch a link preview or run an opt-in BYOK AI action.
- **Verified releases:** Release binaries include combined `SHA256SUMS.txt` checksums and GitHub build provenance attestations (`gh attestation verify <file> --repo Katsari/tote`).

---

<details>
<summary><strong>Keyboard shortcuts</strong></summary>

| Action | Shortcut |
| --- | --- |
| Open or hide Tote | `Super+Alt+V` (`Win+Alt+V` on Windows) |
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

</details>

<details>
<summary><strong>Build from source</strong></summary>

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
cargo build --manifest-path src-tauri/Cargo.toml -p tote-core --release --bin tote-mcp
pnpm tauri build --bundles deb
```

To install locally without a `.deb` (add `--autostart` to launch hidden on login):

```bash
./scripts/install-local.sh [--autostart]
```

</details>

## License

[MIT](./LICENSE)

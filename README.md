<p align="center">
  <img src="docs/assets/tote-readme-hero.png" alt="Tote: a private clipboard manager, screenshot annotator and scratchpad in Carbon Graphite dark mode" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Katsari/tote/actions/workflows/ci.yml">
    <img src="https://github.com/Katsari/tote/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/Katsari/tote/releases/latest">
    <img src="https://img.shields.io/github/v/release/Katsari/tote?style=flat-square&label=release&color=8839ef" alt="Latest release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-GPLv3-8839ef?style=flat-square" alt="GPLv3 license" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/Katsari/tote/releases/latest">Releases</a> ·
  <a href="#install">Install</a> ·
  <a href="#connect-a-coding-agent-mcp">MCP</a> ·
  <a href="#privacy-and-storage">Privacy</a> ·
  <a href="#architecture">Architecture</a>
</p>

# Tote

**A local-first clipboard manager, screenshot annotator, and scratchpad for Linux and Windows.** Everything stays on your device, with encrypted backups when you switch machines.

https://github.com/user-attachments/assets/0963d157-8c16-46ae-9fa4-b8d10d49cb60

## Features

- 🔍 **Search and paste under your cursor:** Opens right at your cursor so you stay where you are working. Search text, code, files, links, and colors (`Enter` to paste, `Ctrl+Enter` to copy, `1` to `9` to quick paste, or drag and drop).
- 🔤 **Offline OCR:** Reads text from screenshots on your device so you can search and copy text inside images.
- ✏️ **Screenshot annotation:** Edit any screenshot in your history (`Ctrl+E`) with curved arrows, boxes, ellipses, freehand ink, step badges, multi-line labels, blur/pixelate/solid redactions, spotlight, magnifier, interactive crop, and gradient backdrops with adjustable frame width. Edits stay re-editable in Tote history until you flatten or revert, and every copy, paste, or PNG/WebP/JPEG export outputs flattened pixels.
- 🛠️ **Transforms and editing:** Run 10 offline text and code transforms with Undo, and edit code in 12+ languages.
- ✨ **Optional AI actions:** Run built-in or custom AI prompts on any clip without switching apps, using your own API key (OpenAI, Anthropic, Gemini, OpenRouter, or local Ollama). Tote removes secrets before sending.
- 📁 **Collections and rules:** Group clips into nested collections (`Work/Notes`) and set rules to sort or expire new clips by app, domain, or regex.
- 📝 **Scratchpad and Context Bundles:** Keep up to 5 scratchpad tabs to draft snippets before pasting, or mark clips with `Ctrl+B` to combine them into one Markdown bundle.
- 🔌 **Local MCP server:** Connects coding agents (`tote-mcp`) to the clips, screenshots, and Context Bundles you explicitly share. Agents can also send text or images back to your shelf, and Tote removes secrets before anything is shared.

## Install

### Linux

Run:

```sh
curl -fsSL https://katsari.github.io/tote/install | sh
```

Works on Debian, Ubuntu, Fedora, openSUSE, Arch, and Omarchy. Installs `tote` and `tote-mcp` from a signed package repository so Tote updates with your system.

### Windows

Download and run `Tote_<version>_x64.msi` from [GitHub Releases](https://github.com/Katsari/tote/releases/latest). The `.msi` installs `tote` and `tote-mcp`. After installing, Tote checks for updates daily and lets you install signed updates from **Settings** (under **About**).

> [!NOTE]
> The Windows installer is not code-signed yet. If Windows SmartScreen warns you, select **More info** and then **Run anyway**.

<details>
<summary><strong>Installer options and manual downloads</strong></summary>

On Hyprland and Omarchy, the Linux installer also configures keybindings and window rules. Pass flags to customize or undo the install:

```sh
curl -fsSL https://katsari.github.io/tote/install | sh -s -- --dry-run    # preview changes
curl -fsSL https://katsari.github.io/tote/install | sh -s -- --no-hypr    # skip Hyprland config
curl -fsSL https://katsari.github.io/tote/install | sh -s -- --uninstall  # remove Tote and its repo
```

Or download individual packages from [GitHub Releases](https://github.com/Katsari/tote/releases/latest):

| Platform | Package | Install |
| --- | --- | --- |
| Debian, Ubuntu | `Tote_<version>_amd64.deb` | `sudo apt install ./Tote_<version>_amd64.deb` |
| Fedora, openSUSE, RHEL | `Tote-<version>-1.x86_64.rpm` | `sudo dnf install ./Tote-<version>-1.x86_64.rpm` |
| Arch Linux, Omarchy | `tote-<version>-1-x86_64.pkg.tar.zst` | `sudo pacman -U ./tote-<version>-1-x86_64.pkg.tar.zst` |
| Windows 10 and 11 (portable) | `tote-<version>-windows-x86_64.zip` | Extract and run `tote.exe` |

</details>

After installing, press `Super+Alt+V` on Linux or `Win+Alt+V` on Windows to open or hide Tote (you can change the shortcut in Settings).

## Connect a coding agent (MCP)

Add `tote-mcp` to your agent's MCP config, then approve the client in Tote's **MCP** tab. You can copy the resolved binary path from that tab (both Linux packages and the Windows `.msi` install `tote-mcp` automatically).

Claude Code and Codex CLI:

```bash
claude mcp add tote -- tote-mcp
codex mcp add tote -- tote-mcp
```

JSON-configured MCP clients:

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

Tote removes secrets before text leaves over MCP. Each client has its own permission and collection scope, and every call is logged locally.

<details>
<summary><strong>Available MCP tools, resources, and prompts</strong></summary>

- **Tools:** `tote_get_pinned`, `tote_search`, `tote_get_clip`, `tote_get_image`, `tote_list_collections`, `tote_list_scratchpads`, `tote_read_scratchpad`, `tote_write_scratchpad`, `tote_bundle`, `tote_push`, `tote_push_image`, and `tote_read_latest` (off by default).
- **Resources:** `tote://bundle/active`, `tote://clips/pinned`, and `tote://scratchpad/<title>`.
- **Prompts:** `tote-debug-bundle` and `tote-review-pinned`.

</details>

## Privacy and storage

- **Password manager exclusion:** Ignores 1Password, Bitwarden, KeePassXC, GNOME Secrets, Proton Pass, and system keyrings automatically, and expires 2FA codes after 2 minutes.
- **Local storage:** Clips, scratchpads, and MCP logs stay in a local SQLite database on your device. Screenshots are saved with owner-only permissions (`0600`) on Linux and deleted from disk when you remove the clip.
- **Encrypted backups:** Export and restore your history, images, scratchpads, and rules with a local passphrase. API keys are never included in backups.
- **Secret redaction:** Rules in [`shared/redaction-rules.json`](./shared/redaction-rules.json) remove API keys, bearer tokens, JWTs, private keys, and URL passwords before text leaves Tote over MCP or goes to an AI provider, while preserving normal emails, git URLs, and IP addresses.
- **Verified releases:** Releases include `SHA256SUMS.txt` checksums and GitHub build provenance attestations (`gh attestation verify <file> --repo Katsari/tote`) on public releases.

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
| Preview selected clip | `Ctrl+Space`, `Right arrow`, or double-click |
| Edit clip or annotate image | `Ctrl+E` or `E` |
| Transform menu | `Ctrl+K` |
| Convert clip to Markdown | `Ctrl+M` |
| Pin or unpin clip | `Ctrl+P` |
| Add or remove clip in Context Bundle | `Ctrl+B` |
| Delete clip | `Del` or `Ctrl+Backspace` |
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

> [!TIP]
> Questions, bug reports, and feature ideas are welcome in [GitHub Issues](https://github.com/Katsari/tote/issues).

## Architecture

Tote runs as two local Rust processes sharing one SQLite database in WAL mode: the Tauri v2 desktop app (`tote`) and a standalone MCP server (`tote-mcp`) with no desktop UI dependencies.

![Tote system architecture](docs/assets/tote-system-architecture.png)

Read [ARCHITECTURE.md](./ARCHITECTURE.md) for component boundaries, key design decisions, and the cross-platform CI/CD pipeline.

## Built with

Tote uses [Rust](https://rust-lang.org/) and [Tauri](https://tauri.app/) for a fast, local-first native desktop core, and [Nuxt](https://nuxt.com/) and [Nuxt UI](https://ui.nuxt.com/) for the interface.

## License

[GNU GPLv3](./LICENSE) (`GPL-3.0-or-later`)

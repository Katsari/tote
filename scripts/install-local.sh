#!/usr/bin/env bash
set -euo pipefail

# Installs Tote and tote-mcp into the current user's ~/.local directory without sudo.
# Usage: ./scripts/install-local.sh [--autostart]

AUTOSTART=0
for arg in "$@"; do
  case "$arg" in
    --autostart)
      AUTOSTART=1
      ;;
    -h|--help)
      echo "Usage: $0 [--autostart]"
      echo "Installs Tote and tote-mcp into ~/.local/bin and writes a desktop launcher."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--autostart]" >&2
      exit 1
      ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOTE_BIN="${REPO_ROOT}/src-tauri/target/release/tote"
MCP_BIN="${REPO_ROOT}/src-tauri/target/release/tote-mcp"
ICON_DIR="${REPO_ROOT}/src-tauri/icons"
ICON_32="${ICON_DIR}/32x32.png"
ICON_64="${ICON_DIR}/64x64.png"
ICON_128="${ICON_DIR}/128x128.png"
ICON_256="${ICON_DIR}/128x128@2x.png"
ICON_SVG="${ICON_DIR}/icon.svg"

if [ ! -x "$TOTE_BIN" ]; then
  echo "Missing release binary: ${TOTE_BIN}" >&2
  echo "Build it first with: pnpm tauri build --bundles deb" >&2
  exit 1
fi

if [ ! -x "$MCP_BIN" ]; then
  echo "Missing release binary: ${MCP_BIN}" >&2
  echo "Build it first with: cargo build --manifest-path src-tauri/Cargo.toml -p tote-core --release --bin tote-mcp" >&2
  exit 1
fi

if [ ! -f "$ICON_128" ]; then
  echo "Missing icon file: ${ICON_128}" >&2
  exit 1
fi

BIN_DIR="${HOME}/.local/bin"
HICOLOR_DIR="${HOME}/.local/share/icons/hicolor"
ICON_DEST="${HICOLOR_DIR}/256x256/apps/tote.png"
APPS_DIR="${HOME}/.local/share/applications"
DESKTOP_DEST="${APPS_DIR}/tote.desktop"

install -Dm755 "$TOTE_BIN" "${BIN_DIR}/tote"
install -Dm755 "$MCP_BIN" "${BIN_DIR}/tote-mcp"
[ -f "$ICON_32" ] && install -Dm644 "$ICON_32" "${HICOLOR_DIR}/32x32/apps/tote.png"
[ -f "$ICON_64" ] && install -Dm644 "$ICON_64" "${HICOLOR_DIR}/64x64/apps/tote.png"
install -Dm644 "$ICON_128" "${HICOLOR_DIR}/128x128/apps/tote.png"
[ -f "$ICON_256" ] && install -Dm644 "$ICON_256" "${HICOLOR_DIR}/256x256/apps/tote.png"
[ -f "$ICON_SVG" ] && install -Dm644 "$ICON_SVG" "${HICOLOR_DIR}/scalable/apps/tote.svg"

DESKTOP_CONTENT="[Desktop Entry]
Type=Application
Name=Tote
Comment=Fast, local-first clipboard shelf, scratchpad, and local MCP bridge.
Exec=${BIN_DIR}/tote
Icon=tote
Terminal=false
Categories=Utility;
StartupWMClass=tote"

mkdir -p "$APPS_DIR"
printf '%s\n' "$DESKTOP_CONTENT" > "$DESKTOP_DEST"

AUTOSTART_DEST=""
if [ "$AUTOSTART" -eq 1 ]; then
  AUTOSTART_DIR="${HOME}/.config/autostart"
  AUTOSTART_DEST="${AUTOSTART_DIR}/tote.desktop"
  mkdir -p "$AUTOSTART_DIR"
  printf '%s\n' "${DESKTOP_CONTENT/Exec=${BIN_DIR}\/tote/Exec=${BIN_DIR}\/tote --hidden}" > "$AUTOSTART_DEST"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "Installed Tote locally:"
echo "  App:      ${BIN_DIR}/tote"
echo "  MCP:      ${BIN_DIR}/tote-mcp"
echo "  Icon:     ${ICON_DEST}"
echo "  Launcher: ${DESKTOP_DEST}"
if [ -n "$AUTOSTART_DEST" ]; then
  echo "  Autostart: ${AUTOSTART_DEST}"
fi
echo ""
echo "Add Tote to your MCP client config:"
cat <<EOF
{
  "mcpServers": {
    "tote": {
      "command": "${BIN_DIR}/tote-mcp",
      "args": []
    }
  }
}
EOF

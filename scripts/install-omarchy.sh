#!/usr/bin/env bash
set -euo pipefail

# Secure, idempotent installer for Tote on Omarchy / Arch Linux (Hyprland).
#
# Usage:
#   ./install-omarchy.sh              # Install from current extracted tarball, or fetch latest release
#   ./install-omarchy.sh --version v0.5.3
#   ./install-omarchy.sh --no-hypr    # Skip Hyprland bindings.conf update
#   ./install-omarchy.sh --uninstall  # Remove binaries, desktop entry, and Hyprland block

REPO="Katsari/tote"
VERSION=""
CONFIGURE_HYPR=1
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --no-hypr)
      CONFIGURE_HYPR=0
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      sed -n '3,10p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

MARKER_START="# >>> Tote >>>"
MARKER_END="# <<< Tote <<<"
LUA_MARKER_START="-- >>> Tote >>>"
LUA_MARKER_END="-- <<< Tote <<<"

detect_hypr_conf() {
  if [[ -f "${HOME}/.config/hypr/bindings.conf" ]]; then
    echo "${HOME}/.config/hypr/bindings.conf"
  elif [[ -f "${HOME}/.config/hypr/hyprland.conf" ]]; then
    echo "${HOME}/.config/hypr/hyprland.conf"
  else
    echo ""
  fi
}

is_omarchy_lua_hypr() {
  [[ -f "${HOME}/.config/hypr/hyprland.lua" || -f "${HOME}/.config/hypr/bindings.lua" ]]
}

remove_marked_block() {
  local cfg="$1"
  local start="$2"
  local end="$3"
  [[ -f "${cfg}" ]] || return 0
  if ! grep -qF "${start}" "${cfg}"; then
    return 0
  fi
  local tmp
  tmp="$(mktemp)"
  awk -v s="${start}" -v e="${end}" '
    $0 == s { skip = 1; next }
    $0 == e { skip = 0; next }
    !skip { print }
  ' "${cfg}" > "${tmp}"
  mv "${tmp}" "${cfg}"
}

append_lua_block() {
  local cfg="$1"
  local body="$2"
  cp "${cfg}" "${cfg}.tote.bak"
  remove_marked_block "${cfg}" "${LUA_MARKER_START}" "${LUA_MARKER_END}"
  cat >> "${cfg}" <<EOF

${LUA_MARKER_START}
${body}
${LUA_MARKER_END}
EOF
  echo "Updated ${cfg} (backup at ${cfg}.tote.bak)."
}

if [[ "${UNINSTALL}" -eq 1 ]]; then
  echo "Removing Tote..."
  pkill -x tote >/dev/null 2>&1 || true
  sudo rm -f /usr/local/bin/tote /usr/local/bin/tote-mcp \
    /usr/share/applications/Tote.desktop \
    /usr/share/icons/hicolor/256x256/apps/tote.png \
    /usr/share/icons/hicolor/128x128/apps/tote.png \
    /usr/share/icons/hicolor/32x32/apps/tote.png
  for lua_cfg in \
    "${HOME}/.config/hypr/autostart.lua" \
    "${HOME}/.config/hypr/bindings.lua" \
    "${HOME}/.config/hypr/hyprland.lua"; do
    remove_marked_block "${lua_cfg}" "${LUA_MARKER_START}" "${LUA_MARKER_END}"
  done
  hypr_cfg="$(detect_hypr_conf)"
  if [[ -n "${hypr_cfg}" ]]; then
    remove_marked_block "${hypr_cfg}" "${MARKER_START}" "${MARKER_END}"
  fi
  if command -v hyprctl >/dev/null 2>&1; then
    hyprctl reload >/dev/null 2>&1 || true
  fi
  echo "Tote uninstalled."
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP_DIR=""
cleanup() {
  if [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]]; then
    rm -rf "${TMP_DIR}"
  fi
}
trap cleanup EXIT

STAGE_DIR=""
if [[ -x "${SCRIPT_DIR}/tote" && -x "${SCRIPT_DIR}/tote-mcp" ]]; then
  STAGE_DIR="${SCRIPT_DIR}"
else
  for cmd in curl tar sha256sum; do
    if ! command -v "${cmd}" >/dev/null 2>&1; then
      echo "Missing required command: ${cmd}" >&2
      exit 1
    fi
  done

  if [[ -z "${VERSION}" ]]; then
    VERSION="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
      | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)"
  fi
  if [[ -z "${VERSION}" ]]; then
    echo "Could not determine latest Tote release tag. Pass --version v0.5.0 explicitly." >&2
    exit 1
  fi

  VER_NUM="${VERSION#v}"
  TARBALL="tote-${VER_NUM}-linux-x86_64.tar.gz"
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"

  TMP_DIR="$(mktemp -d)"
  echo "Downloading Tote ${VERSION}..."
  curl -fsSL "${BASE_URL}/${TARBALL}" -o "${TMP_DIR}/${TARBALL}"
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"

  echo "Verifying SHA-256 checksum..."
  (
    cd "${TMP_DIR}"
    grep " ${TARBALL}\$" SHA256SUMS.txt | sha256sum -c -
  )

  mkdir -p "${TMP_DIR}/stage"
  tar -xzf "${TMP_DIR}/${TARBALL}" -C "${TMP_DIR}/stage"
  STAGE_DIR="${TMP_DIR}/stage"
fi

echo "Installing Tote binaries and desktop entry..."
sudo install -Dm755 "${STAGE_DIR}/tote" /usr/local/bin/tote
sudo install -Dm755 "${STAGE_DIR}/tote-mcp" /usr/local/bin/tote-mcp

if [[ -f "${STAGE_DIR}/Tote.desktop" ]]; then
  sed 's|^Exec=.*|Exec=/usr/local/bin/tote|' "${STAGE_DIR}/Tote.desktop" \
    | sudo tee /usr/share/applications/Tote.desktop >/dev/null
  sudo chmod 644 /usr/share/applications/Tote.desktop
fi

if [[ -f "${STAGE_DIR}/icons/icon.png" ]]; then
  sudo install -Dm644 "${STAGE_DIR}/icons/icon.png" /usr/share/icons/hicolor/256x256/apps/tote.png
fi
if [[ -f "${STAGE_DIR}/icons/128x128.png" ]]; then
  sudo install -Dm644 "${STAGE_DIR}/icons/128x128.png" /usr/share/icons/hicolor/128x128/apps/tote.png
fi
if [[ -f "${STAGE_DIR}/icons/32x32.png" ]]; then
  sudo install -Dm644 "${STAGE_DIR}/icons/32x32.png" /usr/share/icons/hicolor/32x32/apps/tote.png
fi

if command -v pacman >/dev/null 2>&1 && ! command -v wtype >/dev/null 2>&1; then
  echo "Installing wtype for Wayland auto-paste..."
  sudo pacman -S --needed --noconfirm wtype
fi

HYPR_CONFIGURED=0
if [[ "${CONFIGURE_HYPR}" -eq 1 ]]; then
  if is_omarchy_lua_hypr; then
    AUTOSTART_LUA="${HOME}/.config/hypr/autostart.lua"
    BINDINGS_LUA="${HOME}/.config/hypr/bindings.lua"
    HYPRLAND_LUA="${HOME}/.config/hypr/hyprland.lua"

    if [[ -f "${AUTOSTART_LUA}" ]]; then
      append_lua_block "${AUTOSTART_LUA}" 'o.launch_on_start("tote --hidden")'
    fi
    if [[ -f "${BINDINGS_LUA}" ]]; then
      append_lua_block "${BINDINGS_LUA}" 'o.bind("SUPER + ALT + V", "Tote", "tote --toggle")'
    fi
    if [[ -f "${HYPRLAND_LUA}" ]]; then
      LUA_EXTRA=""
      if [[ ! -f "${AUTOSTART_LUA}" ]]; then
        LUA_EXTRA+='o.launch_on_start("tote --hidden")'$'\n'
      fi
      if [[ ! -f "${BINDINGS_LUA}" ]]; then
        LUA_EXTRA+='o.bind("SUPER + ALT + V", "Tote", "tote --toggle")'$'\n'
      fi
      LUA_EXTRA+='o.window("tote", { float = true, center = true, size = { 860, 540 } })'
      append_lua_block "${HYPRLAND_LUA}" "${LUA_EXTRA}"
    fi
    HYPR_CONFIGURED=1
    if command -v hyprctl >/dev/null 2>&1; then
      hyprctl reload >/dev/null 2>&1 || true
    fi
  else
    HYPR_CFG="$(detect_hypr_conf)"
    if [[ -n "${HYPR_CFG}" ]]; then
      cp "${HYPR_CFG}" "${HYPR_CFG}.tote.bak"
      remove_marked_block "${HYPR_CFG}" "${MARKER_START}" "${MARKER_END}"
      cat >> "${HYPR_CFG}" <<EOF

${MARKER_START}
exec-once = tote --hidden
bindd = SUPER ALT, V, Tote, exec, tote --toggle
windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)\$
${MARKER_END}
EOF
      echo "Updated ${HYPR_CFG} (backup at ${HYPR_CFG}.tote.bak)."
      HYPR_CONFIGURED=1
      if command -v hyprctl >/dev/null 2>&1; then
        hyprctl reload >/dev/null 2>&1 || true
      fi
    else
      echo "No Hyprland config found at ~/.config/hypr/{bindings,hyprland}.{lua,conf}; skipping keybind setup."
    fi
  fi
fi

echo "Starting Tote quietly in the tray..."
pkill -x tote >/dev/null 2>&1 || true
sleep 0.2
nohup /usr/local/bin/tote --hidden >/dev/null 2>&1 &
if [[ "${HYPR_CONFIGURED}" -eq 1 ]]; then
  echo "Done! Press Super+Alt+V to open Tote."
else
  echo "Done! Bind a shortcut to 'tote --toggle' in your desktop settings to open Tote."
fi

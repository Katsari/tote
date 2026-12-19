#!/usr/bin/env bash
set -euo pipefail

# Secure, idempotent installer for Tote on Omarchy / Arch Linux (Hyprland).
#
# Usage:
#   ./install-omarchy.sh              # Install from current extracted tarball, or fetch latest release
#   ./install-omarchy.sh --version v0.4.0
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

detect_hypr_config() {
  if [[ -f "${HOME}/.config/hypr/bindings.conf" ]]; then
    echo "${HOME}/.config/hypr/bindings.conf"
  elif [[ -f "${HOME}/.config/hypr/hyprland.conf" ]]; then
    echo "${HOME}/.config/hypr/hyprland.conf"
  else
    echo ""
  fi
}

remove_hypr_block() {
  local cfg="$1"
  [[ -f "${cfg}" ]] || return 0
  if ! grep -qF "${MARKER_START}" "${cfg}"; then
    return 0
  fi
  local tmp
  tmp="$(mktemp)"
  awk -v s="${MARKER_START}" -v e="${MARKER_END}" '
    $0 == s { skip = 1; next }
    $0 == e { skip = 0; next }
    !skip { print }
  ' "${cfg}" > "${tmp}"
  mv "${tmp}" "${cfg}"
}

if [[ "${UNINSTALL}" -eq 1 ]]; then
  echo "Removing Tote..."
  sudo rm -f /usr/local/bin/tote /usr/local/bin/tote-mcp \
    /usr/share/applications/Tote.desktop \
    /usr/share/icons/hicolor/256x256/apps/tote.png \
    /usr/share/icons/hicolor/128x128/apps/tote.png \
    /usr/share/icons/hicolor/32x32/apps/tote.png
  hypr_cfg="$(detect_hypr_config)"
  if [[ -n "${hypr_cfg}" ]]; then
    remove_hypr_block "${hypr_cfg}"
    if command -v hyprctl >/dev/null 2>&1; then
      hyprctl reload >/dev/null 2>&1 || true
    fi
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
    echo "Could not determine latest Tote release tag. Pass --version v0.4.0 explicitly." >&2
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

if [[ "${CONFIGURE_HYPR}" -eq 1 ]]; then
  HYPR_CFG="$(detect_hypr_config)"
  if [[ -n "${HYPR_CFG}" ]]; then
    cp "${HYPR_CFG}" "${HYPR_CFG}.tote.bak"
    remove_hypr_block "${HYPR_CFG}"
    cat >> "${HYPR_CFG}" <<EOF

${MARKER_START}
exec-once = tote --hidden
bindd = SUPER ALT, V, Tote, exec, tote --toggle
windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)\$
${MARKER_END}
EOF
    echo "Updated ${HYPR_CFG} (backup at ${HYPR_CFG}.tote.bak)."
    if command -v hyprctl >/dev/null 2>&1; then
      hyprctl reload >/dev/null 2>&1 || true
    fi
  else
    echo "No Hyprland config found at ~/.config/hypr/{bindings,hyprland}.conf; skipping keybind setup."
  fi
fi

echo "Starting Tote quietly in the tray..."
nohup /usr/local/bin/tote --hidden >/dev/null 2>&1 &
echo "Done! Press Super+Alt+V to open Tote."

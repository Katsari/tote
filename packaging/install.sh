#!/bin/sh
# Universal Linux installer for Tote.
# Adds Tote's GPG-signed package repository (apt, dnf, zypper, or pacman),
# installs Tote + tote-mcp so updates follow your system, and optionally
# configures Hyprland / Omarchy keybindings.
#
# Usage:
#   curl -fsSL https://katsari.github.io/tote/install | sh
#   curl -fsSL https://katsari.github.io/tote/install | sh -s -- --dry-run
#   curl -fsSL https://katsari.github.io/tote/install | sh -s -- --no-hypr
#   curl -fsSL https://katsari.github.io/tote/install | sh -s -- --uninstall

set -eu

REPO_URL="https://katsari.github.io/tote"
RELEASES_URL="https://github.com/Katsari/tote/releases/latest"
REPO_NAME="tote"
PACKAGE="tote"
# Stamped automatically by the publish-pages release workflow.
KEY_FINGERPRINT="@TOTE_GPG_FINGERPRINT@"

MARKER_START="# >>> Tote >>>"
MARKER_END="# <<< Tote <<<"
LUA_MARKER_START="-- >>> Tote >>>"
LUA_MARKER_END="-- <<< Tote <<<"

DRY_RUN=""
CONFIGURE_HYPR=1
UNINSTALL=0
SUDO=""
WORK=""

say() {
  printf '%s\n' "$*"
}

warn() {
  printf 'tote install: warning: %s\n' "$*" >&2
}

die() {
  for line in "$@"; do
    printf '%s\n' "$line" >&2
  done
  exit 1
}

show() {
  printf '  + %s\n' "$*"
}

run() {
  show "$*"
  if [ -z "$DRY_RUN" ]; then
    "$@"
  fi
}

fetch() {
  curl -fsSL "$1" -o "$2"
}

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  --dry-run     Show commands without making any changes
  --no-hypr     Skip Hyprland / Omarchy keybinding and window-rule setup
  --uninstall   Remove Tote, its repository config, and Hyprland bindings
  -h, --help    Show this help message
EOF
}

os_release() {
  file=/etc/os-release
  [ -f "$file" ] || file=/usr/lib/os-release
  ID=""
  ID_LIKE=""
  PRETTY_NAME=""
  [ -f "$file" ] || return 0
  ID=$(sed -n 's/^ID=//p' "$file" | tr -d '"' | head -n 1)
  ID_LIKE=$(sed -n 's/^ID_LIKE=//p' "$file" | tr -d '"' | head -n 1)
  PRETTY_NAME=$(sed -n 's/^PRETTY_NAME=//p' "$file" | tr -d '"' | head -n 1)
}

package_manager() {
  ids=" $ID $ID_LIKE "
  case "$ids" in
    *" steamos "*) return 0 ;;
  esac
  case "$ids" in
    *" debian "* | *" ubuntu "*) echo apt ;;
    *" fedora "* | *" rhel "* | *" centos "* | *" rocky "* | *" almalinux "* | *" ol "* | *" amzn "*) echo dnf ;;
    *" arch "*) echo pacman ;;
    *" suse "* | *" opensuse "* | *" opensuse-"*) echo zypper ;;
  esac
  return 0
}

need_root() {
  if [ "$(id -u)" != 0 ] && [ -z "$SUDO" ] && [ -z "$DRY_RUN" ]; then
    die "Installing Tote requires root privileges. Run as root or install sudo."
  fi
}

verify_key() {
  key_path="$1"
  case "$KEY_FINGERPRINT" in
    "" | @*)
      warn "GPG fingerprint is not pinned in this copy of install.sh; skipping fingerprint check."
      return 0
      ;;
  esac
  if ! command -v gpg >/dev/null 2>&1; then
    return 0
  fi
  got=$(gpg --show-keys --with-colons "$key_path" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }')
  if [ -z "$got" ]; then
    die "Could not read a valid GPG key from $key_path." \
      "Aborting without installing."
  fi
  if [ "$got" != "$KEY_FINGERPRINT" ]; then
    die "Downloaded GPG key fingerprint ($got) does not match expected fingerprint ($KEY_FINGERPRINT)." \
      "Aborting without installing."
  fi
}

get_key() {
  url="$1"
  dest="$2"
  show "curl -fsSL $url -o $dest"
  if [ -z "$DRY_RUN" ]; then
    fetch "$url" "$dest" || die "Could not download signing key from $url."
    verify_key "$dest"
  fi
}

put_file() {
  target="$1"
  show "write $target"
  if [ -z "$DRY_RUN" ]; then
    $SUDO tee "$target" >/dev/null
    $SUDO chmod 644 "$target"
  else
    cat >/dev/null
  fi
}

apt_run_update() {
  log="$WORK/apt-update.log"
  attempt=1
  while [ "$attempt" -le 5 ]; do
    show "$SUDO apt-get $*"
    if $SUDO apt-get "$@" >"$log" 2>&1; then
      cat "$log"
      return 0
    fi
    if grep -qE 'Could not get lock|Unable to lock directory' "$log" && [ "$attempt" -lt 5 ]; then
      say "Waiting for another package manager to release the apt lock (attempt $attempt/5)..."
      sleep 4
      attempt=$((attempt + 1))
      continue
    fi
    cat "$log" >&2
    return 1
  done
  return 1
}

apt_update() {
  allow_repo_fallback="${1:-0}"
  if [ -n "$DRY_RUN" ]; then
    show "$SUDO apt-get update"
    return 0
  fi
  if apt_run_update update; then
    return 0
  fi
  if [ "$allow_repo_fallback" -eq 1 ]; then
    warn "Global apt-get update failed (likely an unrelated broken repository); refreshing only the Tote repository."
    apt_run_update update \
      -o "Dir::Etc::sourcelist=sources.list.d/$REPO_NAME.sources" \
      -o 'Dir::Etc::sourceparts=-' \
      -o 'APT::Get::List-Cleanup=0'
    return $?
  fi
  return 1
}

install_apt() {
  if ! command -v gpg >/dev/null 2>&1; then
    apt_update 0
    run $SUDO env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=60 install -y gpg
  fi
  keyring="/etc/apt/keyrings/$REPO_NAME.gpg"
  get_key "$REPO_URL/gpg.gpg" "$WORK/key.gpg"
  run $SUDO install -d -m 0755 /etc/apt/keyrings
  run $SUDO install -m 0644 "$WORK/key.gpg" "$keyring"
  put_file "/etc/apt/sources.list.d/$REPO_NAME.sources" <<EOF
Types: deb
URIs: $REPO_URL/apt
Suites: stable
Components: main
Architectures: amd64
Signed-By: $keyring
EOF
  apt_update 1
  run $SUDO env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=60 install -y "$PACKAGE"
}

install_dnf() {
  key_file="/etc/pki/rpm-gpg/RPM-GPG-KEY-$REPO_NAME"
  get_key "$REPO_URL/gpg.asc" "$WORK/key.asc"
  run $SUDO install -d -m 0755 /etc/pki/rpm-gpg
  run $SUDO install -m 0644 "$WORK/key.asc" "$key_file"
  put_file "/etc/yum.repos.d/$REPO_NAME.repo" <<EOF
[$REPO_NAME]
name=Tote
baseurl=$REPO_URL/rpm
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=file://$key_file
EOF
  run $SUDO dnf install -y --refresh "$PACKAGE"
  run $SUDO dnf upgrade -y "$PACKAGE"
}

install_zypper() {
  get_key "$REPO_URL/gpg.asc" "$WORK/key.asc"
  run $SUDO rpm --import "$WORK/key.asc"
  if [ -n "$DRY_RUN" ] || ! zypper --non-interactive repos "$REPO_NAME" >/dev/null 2>&1; then
    run $SUDO zypper --non-interactive addrepo --refresh --gpgcheck-allow-unsigned-package "$REPO_URL/rpm" "$REPO_NAME"
  fi
  run $SUDO zypper --non-interactive refresh "$REPO_NAME"
  run $SUDO zypper --non-interactive install -y "$PACKAGE"
}

install_pacman() {
  get_key "$REPO_URL/gpg.asc" "$WORK/key.asc"
  run $SUDO pacman-key --init
  run $SUDO pacman-key --add "$WORK/key.asc"
  if [ -z "$DRY_RUN" ]; then
    fpr=$(gpg --show-keys --with-colons "$WORK/key.asc" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }')
    if [ -z "$fpr" ]; then
      case "$KEY_FINGERPRINT" in
        "" | @*) ;;
        *) fpr="$KEY_FINGERPRINT" ;;
      esac
    fi
    if [ -n "$fpr" ]; then
      run $SUDO pacman-key --lsign-key "$fpr"
    fi
  else
    show "$SUDO pacman-key --lsign-key <FINGERPRINT>"
  fi

  if ! grep -qxF "[$REPO_NAME]" /etc/pacman.conf 2>/dev/null; then
    show "append [$REPO_NAME] repository to /etc/pacman.conf"
    if [ -z "$DRY_RUN" ]; then
      printf '\n[%s]\nSigLevel = Required DatabaseOptional\nServer = %s/arch/$arch\n' \
        "$REPO_NAME" "$REPO_URL" | $SUDO tee -a /etc/pacman.conf >/dev/null
    fi
  fi

  # Refresh only the Tote repo DB so we never force a partial system upgrade
  # and remain compatible with Omarchy's pacman update guard.
  only="$WORK/pacman-$REPO_NAME.conf"
  show "refresh [$REPO_NAME] database and install $PACKAGE"
  if [ -z "$DRY_RUN" ]; then
    pacman-conf | awk '/^\[/ { keep = ($0 == "[options]") } keep' >"$only"
    printf '\n[%s]\nSigLevel = Required DatabaseOptional\nServer = %s/arch/$arch\n' \
      "$REPO_NAME" "$REPO_URL" >>"$only"
    $SUDO pacman -Sy --config "$only"
    $SUDO pacman -S --needed --noconfirm "$PACKAGE"
  fi

  if [ -z "$DRY_RUN" ] && ! command -v wtype >/dev/null 2>&1; then
    say "Installing wtype for Wayland auto-paste..."
    $SUDO pacman -S --needed --noconfirm wtype || warn "Could not install optional wtype package; install it manually with: sudo pacman -S wtype"
  fi
}

# --- Hyprland / Omarchy user config helpers ---

detect_hypr_conf() {
  if [ -f "$HOME/.config/hypr/bindings.conf" ]; then
    printf '%s\n' "$HOME/.config/hypr/bindings.conf"
  elif [ -f "$HOME/.config/hypr/hyprland.conf" ]; then
    printf '%s\n' "$HOME/.config/hypr/hyprland.conf"
  else
    printf '\n'
  fi
}

is_omarchy_lua_hypr() {
  [ -f "$HOME/.config/hypr/hyprland.lua" ] || [ -f "$HOME/.config/hypr/bindings.lua" ]
}

remove_marked_block() {
  cfg="$1"
  start="$2"
  end="$3"
  [ -f "$cfg" ] || return 0
  if ! grep -qF "$start" "$cfg"; then
    return 0
  fi
  if [ -n "$DRY_RUN" ]; then
    show "remove Tote block from $cfg"
    return 0
  fi
  tmp=$(mktemp)
  awk -v s="$start" -v e="$end" '
    $0 == s { skip = 1; next }
    $0 == e { skip = 0; next }
    !skip { print }
  ' "$cfg" >"$tmp"
  mv "$tmp" "$cfg"
}

append_block() {
  cfg="$1"
  start="$2"
  end="$3"
  body="$4"
  if [ -n "$DRY_RUN" ]; then
    show "update $cfg with Tote bindings"
    return 0
  fi
  cp "$cfg" "$cfg.tote.bak"
  remove_marked_block "$cfg" "$start" "$end"
  printf '\n%s\n%s\n%s\n' "$start" "$body" "$end" >>"$cfg"
  say "Updated $cfg (backup at $cfg.tote.bak)."
}

configure_hyprland() {
  [ "$CONFIGURE_HYPR" -eq 1 ] || return 0
  [ "$(id -u)" != 0 ] || return 0

  hypr_configured=0
  if is_omarchy_lua_hypr; then
    autostart_lua="$HOME/.config/hypr/autostart.lua"
    bindings_lua="$HOME/.config/hypr/bindings.lua"
    hyprland_lua="$HOME/.config/hypr/hyprland.lua"

    if [ -f "$autostart_lua" ]; then
      append_block "$autostart_lua" "$LUA_MARKER_START" "$LUA_MARKER_END" \
        'o.launch_on_start("tote --hidden")'
    fi
    if [ -f "$bindings_lua" ]; then
      append_block "$bindings_lua" "$LUA_MARKER_START" "$LUA_MARKER_END" \
        'o.bind("SUPER + ALT + V", "Tote", "tote --toggle")'
    fi
    if [ -f "$hyprland_lua" ]; then
      lua_extra=""
      if [ ! -f "$autostart_lua" ]; then
        lua_extra='o.launch_on_start("tote --hidden")
'
      fi
      if [ ! -f "$bindings_lua" ]; then
        lua_extra="${lua_extra}o.bind(\"SUPER + ALT + V\", \"Tote\", \"tote --toggle\")
"
      fi
      lua_extra="${lua_extra}o.window(\"tote\", { float = true, center = true, size = { 860, 540 } })"
      append_block "$hyprland_lua" "$LUA_MARKER_START" "$LUA_MARKER_END" "$lua_extra"
    fi
    hypr_configured=1
  else
    hypr_cfg=$(detect_hypr_conf)
    if [ -n "$hypr_cfg" ]; then
      hypr_body='exec-once = tote --hidden
bindd = SUPER ALT, V, Tote, exec, tote --toggle
windowrule = float on, move onscreen cursor -120 -142, size 860 540, match:class ^(tote|Tote)$'
      append_block "$hypr_cfg" "$MARKER_START" "$MARKER_END" "$hypr_body"
      hypr_configured=1
    fi
  fi

  if [ "$hypr_configured" -eq 1 ] && [ -z "$DRY_RUN" ] && command -v hyprctl >/dev/null 2>&1; then
    hyprctl reload >/dev/null 2>&1 || true
  fi
}

remove_hyprland() {
  for lua_cfg in \
    "$HOME/.config/hypr/autostart.lua" \
    "$HOME/.config/hypr/bindings.lua" \
    "$HOME/.config/hypr/hyprland.lua"; do
    remove_marked_block "$lua_cfg" "$LUA_MARKER_START" "$LUA_MARKER_END"
  done
  hypr_cfg=$(detect_hypr_conf)
  if [ -n "$hypr_cfg" ]; then
    remove_marked_block "$hypr_cfg" "$MARKER_START" "$MARKER_END"
  fi
  if [ -z "$DRY_RUN" ] && command -v hyprctl >/dev/null 2>&1; then
    hyprctl reload >/dev/null 2>&1 || true
  fi
}

uninstall_tote() {
  os_release
  pm=$(package_manager)
  need_root
  say "Uninstalling Tote..."
  if [ -z "$DRY_RUN" ]; then
    pkill -x tote >/dev/null 2>&1 || true
  fi
  case "$pm" in
    apt)
      run $SUDO apt-get -o DPkg::Lock::Timeout=60 remove -y "$PACKAGE" || true
      run $SUDO rm -f "/etc/apt/sources.list.d/$REPO_NAME.sources" "/etc/apt/keyrings/$REPO_NAME.gpg"
      ;;
    dnf)
      run $SUDO dnf remove -y "$PACKAGE" || true
      run $SUDO rm -f "/etc/yum.repos.d/$REPO_NAME.repo" "/etc/pki/rpm-gpg/RPM-GPG-KEY-$REPO_NAME"
      ;;
    zypper)
      run $SUDO zypper --non-interactive remove -y "$PACKAGE" || true
      run $SUDO zypper --non-interactive removerepo "$REPO_NAME" || true
      ;;
    pacman)
      run $SUDO pacman -R --noconfirm "$PACKAGE" || true
      if grep -qxF "[$REPO_NAME]" /etc/pacman.conf 2>/dev/null; then
        show "remove [$REPO_NAME] section from /etc/pacman.conf"
        if [ -z "$DRY_RUN" ]; then
          tmp=$(mktemp)
          awk -v sec="[$REPO_NAME]" '
            $0 == sec { skip = 1; next }
            /^\[/ { skip = 0 }
            !skip { print }
          ' /etc/pacman.conf >"$tmp"
          $SUDO install -m 0644 "$tmp" /etc/pacman.conf
          rm -f "$tmp"
        fi
      fi
      ;;
    *)
      warn "Unknown package manager; skipping package removal."
      ;;
  esac
  remove_hyprland
  say "Tote uninstalled."
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) DRY_RUN=1; shift ;;
      --no-hypr) CONFIGURE_HYPR=0; shift ;;
      --uninstall) UNINSTALL=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown option: $1" "Run with --help for usage." ;;
    esac
  done

  case "$(uname -s)" in
    Linux) ;;
    MINGW*|MSYS*|CYGWIN*)
      die "On Windows, download and double-click the .msi installer from $RELEASES_URL" ;;
    *)
      die "This installer supports Linux only ($(uname -s) detected). Releases: $RELEASES_URL" ;;
  esac

  case "$(uname -m)" in
    x86_64|amd64) ;;
    *) die "Tote currently provides x86_64 Linux packages ($(uname -m) detected)." \
         "Build from source instructions: https://github.com/Katsari/tote#build-from-source" ;;
  esac

  if [ "$(id -u)" != 0 ] && { command -v sudo >/dev/null 2>&1 || [ -n "$DRY_RUN" ]; }; then
    SUDO="sudo"
  fi

  if [ "$UNINSTALL" -eq 1 ]; then
    uninstall_tote
    exit 0
  fi

  command -v curl >/dev/null 2>&1 || die "The installer requires curl."

  os_release
  if [ -e /run/ostree-booted ]; then
    die "${PRETTY_NAME:-This system} is image-based (read-only /usr), so native packages cannot be layered by this script." \
      "Download the release archive instead from $RELEASES_URL"
  fi

  pm=$(package_manager)
  if [ -z "$pm" ]; then
    die "No supported package manager detected for ${PRETTY_NAME:-${ID:-this Linux}}." \
      "Supported: Debian/Ubuntu (apt), Fedora/RHEL (dnf), openSUSE (zypper), Arch/Omarchy (pacman)." \
      "Manual packages and tarballs are available at $RELEASES_URL"
  fi

  tool="$pm"
  [ "$pm" = apt ] && tool=apt-get
  if [ -z "$DRY_RUN" ] && ! command -v "$tool" >/dev/null 2>&1; then
    die "Expected $tool on ${PRETTY_NAME:-$ID}, but it was not found." \
      "Manual packages are available at $RELEASES_URL"
  fi

  need_root
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/tote-install.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT

  say "Installing Tote on ${PRETTY_NAME:-$ID} using $pm..."
  case "$pm" in
    apt) install_apt ;;
    dnf) install_dnf ;;
    zypper) install_zypper ;;
    pacman) install_pacman ;;
  esac

  configure_hyprland

  if [ -n "$DRY_RUN" ]; then
    say ""
    say "Dry run complete: no changes were made."
    exit 0
  fi

  if [ "$(id -u)" != 0 ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
    pkill -x tote >/dev/null 2>&1 || true
    sleep 0.2
    nohup /usr/bin/tote --hidden </dev/null >/dev/null 2>&1 &
  fi

  say ""
  say "Tote installed! It will update automatically with your system."
  say "Press Super+Alt+V to open Tote (or run 'tote' from your launcher)."
}

main "$@"

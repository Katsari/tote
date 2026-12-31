#!/usr/bin/env bash
set -euo pipefail

# Visual & interactive verification for Tote on Linux (X11 / XFCE inside Xvfb).
# Usage:
#   bash scripts/visual-verify-linux.sh --artifact dist/Tote_0.3.1_amd64.deb --output tmp/visual-verify/linux

ARTIFACT=""
OUT_DIR="tmp/visual-verify/linux"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --artifact) ARTIFACT="$2"; shift 2 ;;
    --output)   OUT_DIR="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 [--artifact <path.deb>] [--output <dir>]"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "${OUT_DIR}"
OUT_DIR="$(cd "${OUT_DIR}" && pwd)"

if [[ -n "${ARTIFACT}" ]]; then
  ARTIFACT="$(cd "$(dirname "${ARTIFACT}")" && pwd)/$(basename "${ARTIFACT}")"
  if [[ ! -f "${ARTIFACT}" ]]; then
    echo "Artifact not found: ${ARTIFACT}" >&2
    exit 1
  fi
  echo "Installing ${ARTIFACT}..."
  DEBIAN_FRONTEND=noninteractive sudo apt-get update
  DEBIAN_FRONTEND=noninteractive sudo apt-get install -y "${ARTIFACT}"
fi

# Verify tote-mcp JSON-RPC handshake before launching the GUI.
MCP_OUT="$(printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"visual-verify","version":"1.0"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  | /usr/bin/tote-mcp)"
if ! grep -E -q '"id":2.*"tools":\[.*"tote_read_latest"' <<< "${MCP_OUT}"; then
  echo "tote-mcp handshake failed: ${MCP_OUT}" >&2
  exit 1
fi
echo "tote-mcp handshake passed."

WORK_DIR="/tmp/tote-visual-verify"
FIXTURE_DIR="${WORK_DIR}/My Folder, Shots"
FIXTURE_FILE="${FIXTURE_DIR}/sample, shot.txt"
SAMPLE_PNG="${WORK_DIR}/sample-shot.png"
rm -rf "${WORK_DIR}"
mkdir -p "${FIXTURE_DIR}"
printf 'Tote Linux visual verification fixture\n' > "${FIXTURE_FILE}"

# Generate a crisp 640x400 sample screenshot PNG using Python stdlib only.
python3 - "${SAMPLE_PNG}" <<'PY'
import struct, sys, zlib
w, h = 640, 400
rows = []
for y in range(h):
    row = bytearray([0])
    for x in range(w):
        if y < 44:
            r, g, b = 203, 166, 247  # Catppuccin Mauve header
        elif 40 <= x <= 600 and 72 <= y <= 356:
            if 72 <= y <= 116:
                r, g, b = 45, 45, 58
            elif (x - 40) % 80 < 2 or (y - 72) % 48 < 2:
                r, g, b = 58, 58, 72
            else:
                r, g, b = 30, 30, 42
        else:
            r, g, b = 18, 18, 24
        row.extend((r, g, b))
    rows.append(bytes(row))
raw = b''.join(rows)
def chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b'')
with open(sys.argv[1], 'wb') as f:
    f.write(png)
PY

# Run the entire desktop session inside isolated D-Bus + 1280x720 Xvfb.
env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE \
  LIBGL_ALWAYS_SOFTWARE=1 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  OUT_DIR="${OUT_DIR}" \
  FIXTURE_FILE="${FIXTURE_FILE}" \
  SAMPLE_PNG="${SAMPLE_PNG}" \
  dbus-run-session -- xvfb-run --auto-servernum -s "-screen 0 1280x720x24" bash -euo pipefail -c '
    PIDS=()
    cleanup() {
      pkill -x xclip 2>/dev/null || true
      for pid in "${PIDS[@]}"; do
        kill "${pid}" 2>/dev/null || true
      done
    }
    trap cleanup EXIT

    xsetroot -solid "#181822" || true
    xfwm4 --compositor=off >/tmp/xfwm4.log 2>&1 &
    PIDS+=($!)
    xfce4-panel >/tmp/xfce4-panel.log 2>&1 &
    PIDS+=($!)
    if command -v xdg-mime >/dev/null 2>&1 && [[ -f /usr/share/applications/thunar.desktop ]]; then
      xdg-mime default thunar.desktop inode/directory || true
    fi
    sleep 2

    take_shot() {
      local name="$1"
      scrot -o "${OUT_DIR}/${name}.png"
      echo "Saved screenshot: ${OUT_DIR}/${name}.png"
    }

    find_tote_window() {
      xdotool search --onlyvisible --name "Tote" 2>/dev/null | tail -n 1 || true
    }

    focus_tote_center() {
      local wid="$1"
      xdotool windowactivate --sync "${wid}" 2>/dev/null || true
      eval "$(xdotool getwindowgeometry --shell "${wid}")"
      CX=$((X + WIDTH / 2))
      CY=$((Y + HEIGHT / 2))
      xdotool mousemove --sync "${CX}" "${CY}"
    }

    FAILURES=()

    # 1. Launch Tote hidden and capture desktop + tray closeup.
    /usr/bin/tote --hidden >/tmp/tote.log 2>&1 &
    TOTE_PID=$!
    PIDS+=("${TOTE_PID}")
    sleep 4
    if ! kill -0 "${TOTE_PID}" 2>/dev/null; then
      echo "Tote exited unexpectedly after --hidden:" >&2
      cat /tmp/tote.log >&2 || true
      exit 1
    fi

    take_shot "01-linux-desktop"
    if command -v convert >/dev/null 2>&1; then
      convert "${OUT_DIR}/01-linux-desktop.png" -crop 360x48+920+0 +repage "${OUT_DIR}/01b-linux-tray-closeup.png"
      echo "Saved screenshot: ${OUT_DIR}/01b-linux-tray-closeup.png"
    fi

    # 2. Copy minified JSON -> show Tote -> run Format JSON via Ctrl+K.
    printf "%s" "{\"tote\":\"ok\",\"n\":1}" | xclip -selection clipboard -i >/dev/null 2>&1
    sleep 1.5
    timeout 15 /usr/bin/tote --show
    sleep 2.5
    take_shot "02-linux-tote-window"

    TOTE_WID="$(find_tote_window)"
    FORMAT_JSON_OK="false"
    if [[ -n "${TOTE_WID}" ]]; then
      focus_tote_center "${TOTE_WID}"
      xdotool key --clearmodifiers ctrl+k
      sleep 1
      xdotool type --delay 40 "Format JSON"
      sleep 0.5
      xdotool key --clearmodifiers Return
      sleep 1.5
      CLIP_AFTER="$(xclip -selection clipboard -o 2>/dev/null || true)"
      if grep -q "\"tote\": \"ok\"" <<< "${CLIP_AFTER}" && [[ "$(printf "%s\n" "${CLIP_AFTER}" | wc -l)" -ge 3 ]]; then
        FORMAT_JSON_OK="true"
        echo "Format JSON transform verified on clipboard."
      else
        echo "Format JSON clipboard mismatch: ${CLIP_AFTER}" >&2
        FAILURES+=("format-json-transform")
      fi
    else
      echo "Could not locate visible Tote window." >&2
      FAILURES+=("tote-window-missing")
    fi

    # 3. Copy sample PNG -> open editor with Ctrl+E -> arrow, blur, text, backdrop -> copy & save.
    xclip -selection clipboard -t image/png -i < "${SAMPLE_PNG}" >/dev/null 2>&1
    sleep 2
    timeout 15 /usr/bin/tote --show
    sleep 1.5
    TOTE_WID="$(find_tote_window)"
    EDITOR_COPY_OK="false"
    if [[ -n "${TOTE_WID}" ]]; then
      focus_tote_center "${TOTE_WID}"
      xdotool key --clearmodifiers ctrl+e
      sleep 2

      eval "$(xdotool getwindowgeometry --shell "${TOTE_WID}")"
      CX=$((X + WIDTH / 2))
      CY=$((Y + HEIGHT / 2))

      # Arrow (A)
      xdotool key --clearmodifiers a
      sleep 0.3
      xdotool mousemove --sync $((CX - 130)) $((CY - 50)) mousedown 1 mousemove --sync $((CX + 20)) $((CY + 10)) mouseup 1
      sleep 0.4

      # Blur / Redact (X)
      xdotool key --clearmodifiers x
      sleep 0.3
      xdotool mousemove --sync $((CX - 110)) $((CY + 30)) mousedown 1 mousemove --sync $((CX + 60)) $((CY + 85)) mouseup 1
      sleep 0.4

      # Text (T)
      xdotool key --clearmodifiers t
      sleep 0.3
      xdotool mousemove --sync $((CX + 30)) $((CY - 70)) click 1
      sleep 0.4
      xdotool type --delay 35 "Tote OK"
      sleep 0.3
      xdotool key --clearmodifiers ctrl+Return
      sleep 0.4

      # Backdrop popover (B) -> pick a preset -> close popover
      xdotool key --clearmodifiers b
      sleep 0.5
      xdotool key --clearmodifiers Tab Tab Tab Tab Return
      sleep 0.5
      xdotool key --clearmodifiers Escape
      sleep 0.5

      take_shot "03-linux-editor"

      # Copy flattened PNG (Ctrl+C) and verify clipboard PNG > 1KB
      printf "reset" | xclip -selection clipboard -i >/dev/null 2>&1
      sleep 0.2
      xdotool key --clearmodifiers ctrl+c
      sleep 1.5
      COPIED_PNG="${OUT_DIR}/copied-from-editor.png"
      if xclip -selection clipboard -t image/png -o > "${COPIED_PNG}" 2>/dev/null && [[ -s "${COPIED_PNG}" ]] && [[ "$(wc -c < "${COPIED_PNG}")" -gt 1024 ]]; then
        EDITOR_COPY_OK="true"
        echo "Editor Ctrl+C copied flattened PNG ($(wc -c < "${COPIED_PNG}") bytes)."
      else
        rm -f "${COPIED_PNG}"
        echo "Editor Ctrl+C did not place a valid PNG on clipboard." >&2
        FAILURES+=("editor-copy-png")
      fi

      # Save to clip (Ctrl+S)
      xdotool key --clearmodifiers ctrl+s
      sleep 2
      take_shot "04-linux-after-save"
    fi

    # 4. Verify tote --reveal on path with spaces and commas.
    timeout 15 /usr/bin/tote --reveal "${FIXTURE_FILE}"
    sleep 3
    take_shot "05-linux-file-reveal"

    WINDOWS_JSON="$(python3 -c "
import json, subprocess
ids = subprocess.run([\"xdotool\", \"search\", \"--onlyvisible\", \"--name\", \".\"], capture_output=True, text=True).stdout.split()
titles = []
for wid in ids:
    t = subprocess.run([\"xdotool\", \"getwindowname\", wid], capture_output=True, text=True).stdout.strip()
    if t:
        titles.append(t)
print(json.dumps(titles))
")"

    python3 - "${OUT_DIR}/summary.json" "${FORMAT_JSON_OK}" "${EDITOR_COPY_OK}" "${WINDOWS_JSON}" "${FAILURES[*]:-}" <<'PY'
import json, sys
out_path, fmt_ok, ed_ok, wins_raw, fails_raw = sys.argv[1:6]
summary = {
    "os": "linux",
    "formatJsonPassed": fmt_ok == "true",
    "editorCopyPngPassed": ed_ok == "true",
    "windows": json.loads(wins_raw),
    "failures": [f for f in fails_raw.split() if f],
}
with open(out_path, "w") as f:
    json.dump(summary, f, indent=2)
print(json.dumps(summary, indent=2))
PY

    cp /tmp/tote.log "${OUT_DIR}/tote.log" 2>/dev/null || true

    if [[ "${#FAILURES[@]}" -gt 0 ]]; then
      echo "Linux visual verification reported failures: ${FAILURES[*]}" >&2
      exit 1
    fi
  '

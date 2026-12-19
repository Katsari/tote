"""Compose and encode Tote v0.4.0's 28s 1080p60 launch film using real Tote UI captures and cinetic-studio fx.py."""
from __future__ import annotations

import math
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SKILL_SCRIPTS = str(Path.home() / '.gemini/config/skills/cinetic-studio/scripts')
if SKILL_SCRIPTS not in sys.path:
    sys.path.insert(0, SKILL_SCRIPTS)

import fx  # noqa: E402

ROOT = Path(__file__).resolve().parent
CAP_DIR = ROOT / 'captures'
AUDIO_PATH = ROOT / 'audio' / 'master.wav'
OUT_MP4 = ROOT / 'tote-launch-film.mp4'

FONT_REG = Path.home() / '.local/share/fonts/inter/Inter_28pt-Regular.ttf'
FONT_MED = Path.home() / '.local/share/fonts/inter/Inter_28pt-Medium.ttf'
FONT_SEMI = Path.home() / '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf'
FONT_MONO = Path.home() / '.local/share/fonts/JetBrainsMono-Regular.ttf'

W, H = 1920, 1080
FPS = 60
SECONDS = 40.0
TOTAL_FRAMES = int(FPS * SECONDS)  # 2400

# Tote v0.4.0 exact palette: Carbon Graphite & Archival Paper + Catppuccin Mauve
DARK_BG = np.array([14, 15, 18], dtype=np.uint8)        # #0e0f12
DARK_LINE = (44, 49, 56)                                 # #2c3138
DARK_TEXT = (240, 241, 242)                              # #f0f1f2
DARK_MUTED = (147, 153, 162)                             # #9399a2
MAUVE_DARK = (169, 133, 230)                             # #a985e6
MAUVE_BRIGHT = (203, 176, 247)                           # #cbb0f7
MAUVE_SOFT = (38, 29, 54)                                # #261d36

LIGHT_BG = np.array([239, 240, 238], dtype=np.uint8)     # #eff0ee
LIGHT_LINE = (200, 204, 208)                             # #c8ccd0
LIGHT_TEXT = (24, 25, 27)                                # #18191b
LIGHT_MUTED = (90, 95, 102)                              # #5a5f66
MAUVE_LIGHT = (109, 71, 184)                             # #6d47b8

WIN_W, WIN_H = 1480, 918  # exact 1000:620 aspect ratio
WIN_X = (W - WIN_W) // 2  # 220
WIN_Y = 122               # centered top copy sits in 0..122px band


def ease_out_expo(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1.0 if t >= 1.0 else 1.0 - 2.0 ** (-9.0 * t)


def ease_in_out_cubic(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 4 * t * t * t if t < 0.5 else 1 - ((-2 * t + 2) ** 3) / 2


def ease_out_cubic(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - t) ** 3


def phase(frame: int, start: int, end: int) -> float:
    if frame <= start:
        return 0.0
    if frame >= end:
        return 1.0
    return (frame - start) / float(end - start)


def load_window_plate(name: str, border_rgb: tuple[int, int, int]) -> tuple[np.ndarray, np.ndarray]:
    img = Image.open(CAP_DIR / name).convert('RGB')
    arr = np.array(img, dtype=np.uint8)
    resized = cv2.resize(arr, (WIN_W, WIN_H), interpolation=cv2.INTER_AREA)
    scale = 2
    mask_hi = Image.new('L', (WIN_W * scale, WIN_H * scale), 0)
    ImageDraw.Draw(mask_hi).rounded_rectangle([0, 0, WIN_W * scale - 1, WIN_H * scale - 1], radius=12 * scale, fill=255)
    mask = np.array(mask_hi.resize((WIN_W, WIN_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    b_hi = Image.new('L', (WIN_W * scale, WIN_H * scale), 0)
    ImageDraw.Draw(b_hi).rounded_rectangle([0, 0, WIN_W * scale - 1, WIN_H * scale - 1], radius=12 * scale, outline=255, width=scale)
    bmask = np.array(b_hi.resize((WIN_W, WIN_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    out = resized.astype(np.float32)
    border_arr = np.array(border_rgb, dtype=np.float32)
    out = out * (1.0 - bmask[..., None]) + border_arr * bmask[..., None]
    return np.clip(out, 0, 255).astype(np.uint8), mask


def render_text_patch(text: str, font_path: Path, size: int, color_rgb: tuple[int, int, int]) -> np.ndarray:
    ss = 2
    f = ImageFont.truetype(str(font_path), size * ss)
    tmp = ImageDraw.Draw(Image.new('RGBA', (16, 16)))
    bbox = tmp.textbbox((0, 0), text, font=f)
    pad = 14 * ss
    pw = bbox[2] - bbox[0] + pad * 2
    ph = bbox[3] - bbox[1] + pad * 2
    img = Image.new('RGBA', (pw, ph), (0, 0, 0, 0))
    ImageDraw.Draw(img).text((pad - bbox[0], pad - bbox[1]), text, font=f, fill=(*color_rgb, 255))
    return np.array(img.resize((max(1, pw // ss), max(1, ph // ss)), Image.Resampling.LANCZOS), dtype=np.uint8)


def render_clip_pill(badge: str, label: str, badge_bg: tuple[int, int, int], badge_fg: tuple[int, int, int]) -> np.ndarray:
    """Render a crisp Tote-style artifact pill for the opening 0.0-0.65s hook."""
    ss = 2
    pw, ph = 390 * ss, 62 * ss
    img = Image.new('RGBA', (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2, 2, pw - 3, ph - 3], radius=12 * ss, fill=(23, 25, 28, 255), outline=(55, 61, 69, 255), width=2)
    d.rounded_rectangle([14 * ss, 13 * ss, 64 * ss, 49 * ss], radius=7 * ss, fill=(*badge_bg, 255))
    f_badge = ImageFont.truetype(str(FONT_MONO), 15 * ss)
    f_lbl = ImageFont.truetype(str(FONT_MED), 18 * ss)
    bb = d.textbbox((0, 0), badge, font=f_badge)
    d.text((14 * ss + (50 * ss - (bb[2] - bb[0])) // 2 - bb[0], 13 * ss + (36 * ss - (bb[3] - bb[1])) // 2 - bb[1]), badge, font=f_badge, fill=(*badge_fg, 255))
    lb = d.textbbox((0, 0), label, font=f_lbl)
    d.text((80 * ss - lb[0], (ph - (lb[3] - lb[1])) // 2 - lb[1]), label, font=f_lbl, fill=(*DARK_TEXT, 255))
    return np.array(img.resize((pw // ss, ph // ss), Image.Resampling.LANCZOS), dtype=np.uint8)


def render_tote_mark_rgba(size: int, mauve_dx: float = 0.0, mauve_dy: float = 0.0) -> np.ndarray:
    """Render Tote's exact 128x128 4-pill geometric T mark with animatable Mauve 4th pill."""
    ss = 4
    pad = 40
    s = size * ss
    full = (size + pad * 2) * ss
    scale = s / 128.0
    ox = pad * ss
    img = Image.new('RGBA', (full, full), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def rr(x: float, y: float, w: float, h: float, r: float, fill=None, outline=None, width: int = 0) -> None:
        box = [ox + x * scale, ox + y * scale, ox + (x + w) * scale, ox + (y + h) * scale]
        d.rounded_rectangle(box, radius=r * scale, fill=fill, outline=outline, width=int(round(width * scale)))

    rr(6, 6, 116, 116, 28, fill=(17, 18, 20, 255), outline=(49, 54, 63, 255), width=4)
    rr(28, 28, 72, 20, 10, fill=(240, 241, 242, 255))
    rr(28, 56, 20, 20, 10, fill=(240, 241, 242, int(255 * 0.34)))
    rr(54, 56, 20, 44, 10, fill=(240, 241, 242, 255))
    rr(80 + mauve_dx, 56 + mauve_dy, 20, 20, 10, fill=(180, 145, 240, 255))

    return np.array(img.resize((size + pad * 2, size + pad * 2), Image.Resampling.LANCZOS), dtype=np.uint8)


def blit_rgba_center(canvas: np.ndarray, rgba: np.ndarray, cx: float, cy: float, alpha: float = 1.0, dy: float = 0.0) -> None:
    if alpha <= 0.002:
        return
    ph, pw = rgba.shape[:2]
    x0 = int(round(cx - pw / 2.0))
    y0 = int(round(cy + dy - ph / 2.0))
    x1, y1 = x0 + pw, y0 + ph
    cx0, cy0 = max(0, x0), max(0, y0)
    cx1, cy1 = min(canvas.shape[1], x1), min(canvas.shape[0], y1)
    if cx0 >= cx1 or cy0 >= cy1:
        return
    sx0, sy0 = cx0 - x0, cy0 - y0
    sx1, sy1 = sx0 + (cx1 - cx0), sy0 + (cy1 - cy0)
    patch = rgba[sy0:sy1, sx0:sx1]
    a = (patch[..., 3:4].astype(np.float32) / 255.0) * alpha
    dst = canvas[cy0:cy1, cx0:cx1].astype(np.float32)
    src = patch[..., :3].astype(np.float32)
    canvas[cy0:cy1, cx0:cx1] = np.clip(dst * (1.0 - a) + src * a, 0, 255).astype(np.uint8)


def place_window(canvas: np.ndarray, plate: np.ndarray, mask: np.ndarray, alpha: float = 1.0, dy: int = 0) -> None:
    if alpha <= 0.002:
        return
    y0 = WIN_Y + dy
    x0 = WIN_X
    cy0, cy1 = max(0, y0), min(H, y0 + WIN_H)
    cx0, cx1 = max(0, x0), min(W, x0 + WIN_W)
    if cy0 >= cy1 or cx0 >= cx1:
        return
    sy0, sy1 = cy0 - y0, cy1 - y0
    sx0, sx1 = cx0 - x0, cx1 - x0
    a = (mask[sy0:sy1, sx0:sx1, None] * alpha)
    dst = canvas[cy0:cy1, cx0:cx1].astype(np.float32)
    src = plate[sy0:sy1, sx0:sx1].astype(np.float32)
    canvas[cy0:cy1, cx0:cx1] = np.clip(dst * (1.0 - a) + src * a, 0, 255).astype(np.uint8)


def main() -> None:
    print('Loading Tote v0.4.0 plates...')
    plates: dict[str, np.ndarray] = {}
    win_mask = None
    dark_files = [
        '01_clips_dark_compact.png',
        '03_preview_ts_dark.png',
        '04_preview_file_dark.png',
        '05_preview_md_dark.png',
        '06_preview_color_terracotta.png',
        '07_preview_color_mauve.png',
        '08_preview_raw_json.png',
        '09_preview_redacted.png',
        '10_transform_palette.png',
        '11_images_gallery.png',
        '12_annotate_empty.png',
        '13_annotate_step1.png',
        '14_annotate_step2.png',
        '15_annotate_step3.png',
        '16_preview_ocr_dark.png',
        '17a_bundle_select.png',
        '17b_bundle_created_preview.png',
        '17c_bundle_created_lower.png',
        '18_mcp_dark.png',
        '18b_mcp_dark_lower.png',
        '19_clips_dark_twin.png',
    ]
    for f in dark_files:
        p, m = load_window_plate(f, DARK_LINE)
        plates[f] = p
        win_mask = m
    plates['20_clips_light_twin.png'], _ = load_window_plate('20_clips_light_twin.png', LIGHT_LINE)

    # Precompute reusable dark & light full-frame backgrounds (subtle radial draftsman vignette)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    rad = np.sqrt(((xx - W * 0.5) / (W * 0.65)) ** 2 + ((yy - H * 0.08) / (H * 0.65)) ** 2)
    glow = np.clip(1.0 - rad, 0.0, 1.0) ** 2.2
    bg_dark = np.zeros((H, W, 3), dtype=np.uint8)
    bg_dark[..., 0] = np.clip(14 + glow * 16, 0, 255).astype(np.uint8)
    bg_dark[..., 1] = np.clip(15 + glow * 10, 0, 255).astype(np.uint8)
    bg_dark[..., 2] = np.clip(18 + glow * 26, 0, 255).astype(np.uint8)
    bg_light = np.full((H, W, 3), LIGHT_BG, dtype=np.uint8)

    # Opening 3 artifact pills
    pill_ts = render_clip_pill('TS', 'calculateShipping(input)', MAUVE_SOFT, MAUVE_BRIGHT)
    pill_col = render_clip_pill('HEX', '#1B4332  Forest Canvas', (27, 67, 50), (240, 241, 242))
    pill_pdf = render_clip_pill('PDF', 'canvas-tote-spec.pdf', (35, 39, 44), DARK_TEXT)

    # Precompute Catppuccin Mauve advancing matte for Beat 3 secret redaction (right half of window)
    redact_sel = np.zeros((WIN_H, WIN_W), dtype=np.float32)
    redact_sel[130:WIN_H - 40, WIN_W // 2:WIN_W - 16] = 1.0
    # Order field sweeps left-to-right across the preview pane
    ox = np.linspace(0.0, 1.0, WIN_W, dtype=np.float32)[None, :]
    oy = np.linspace(0.0, 0.14, WIN_H, dtype=np.float32)[:, None]
    rng = np.random.default_rng(19)
    jitter = cv2.resize(rng.uniform(-0.04, 0.04, (WIN_H // 16, WIN_W // 16)).astype(np.float32), (WIN_W, WIN_H))
    order_field = np.clip((ox - 0.48) / 0.52 + oy * 0.35 + jitter, 0.0, 1.0)
    redact_front = fx.Front(order_field)
    mauve_plate = np.full((WIN_H, WIN_W, 3), MAUVE_DARK, dtype=np.uint8)

    # Editorial lines (centered in top 0..122px band, Inter Medium 44px, zero em dashes, zero dots)
    line_specs = [
        (0, 204, 'Carry everything you copy.', DARK_TEXT),
        (204, 612, 'Files, code, colors, notes.', DARK_TEXT),
        (612, 984, 'Clean and redact before you paste.', DARK_TEXT),
        (984, 1428, 'Mark up screenshots. Search inside them.', DARK_TEXT),
        (1428, 1812, 'Bundle clips into one prompt.', DARK_TEXT),
        (1812, 2064, 'Share only what you pick.', DARK_TEXT),
        (2064, 2244, 'Dark graphite. Archival paper.', DARK_TEXT),
    ]
    text_patches = {txt: render_text_patch(txt, FONT_MED, 44, col) for _, _, txt, col in line_specs}
    text_light_theme = render_text_patch('Dark graphite. Archival paper.', FONT_MED, 44, LIGHT_TEXT)

    # Closing signature lockup patches
    brand_title = render_text_patch('Tote', FONT_SEMI, 86, DARK_TEXT)
    brand_sub = render_text_patch('Local-first clipboard, annotator, and MCP bridge', FONT_REG, 30, DARK_MUTED)
    brand_meta = render_text_patch('Linux & Windows, zero cloud', FONT_MONO, 22, MAUVE_BRIGHT)
    mark_static = render_tote_mark_rgba(128, 0.0, 0.0)

    # Keycap indicator badges (subtle, crisp, appear right at shortcut moment)
    kbd_ctrl_r = render_text_patch('Ctrl+R  Redact secrets', FONT_MONO, 20, MAUVE_BRIGHT)
    kbd_ctrl_b = render_text_patch('Ctrl+B  Add to bundle', FONT_MONO, 20, MAUVE_BRIGHT)

    # Start FFmpeg pipe for Rec.709 H.264 60fps + 48kHz AAC audio
    cmd = [
        'ffmpeg', '-y', '-loglevel', 'error',
        '-f', 'rawvideo', '-vcodec', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
        '-i', str(AUDIO_PATH),
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
        '-pix_fmt', 'yuv420p',
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
        '-movflags', '+faststart',
        '-shortest',
        str(OUT_MP4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None

    band_cuts = [180, 390, 620, 790]
    band_order = [0.35, 0.0, 0.25, 0.55, 0.85]

    for f in range(TOTAL_FRAMES):
        canvas = bg_dark.copy()

        # ── BEAT 1 (0..204, 0.0-3.4s): 3 pills snap into Mauve seam -> splits into Compact View ──
        if f < 204:
            if f < 48:
                p1 = ease_out_expo(phase(f, 0, 20))
                p2 = ease_out_expo(phase(f, 10, 30))
                p3 = ease_out_expo(phase(f, 20, 40))
                compress = ease_in_out_cubic(phase(f, 34, 48))
                cx = W / 2.0
                cy = WIN_Y + WIN_H / 2.0
                blit_rgba_center(canvas, pill_ts, cx - (1.0 - p1) * 420 - (1.0 - compress) * 20, cy - 92 * (1.0 - compress * 0.75), alpha=1.0 - compress * 0.7)
                blit_rgba_center(canvas, pill_col, cx + (1.0 - p2) * 420, cy, alpha=1.0 - compress * 0.6)
                blit_rgba_center(canvas, pill_pdf, cx - (1.0 - p3) * 420 + (1.0 - compress) * 20, cy + 92 * (1.0 - compress * 0.75), alpha=1.0 - compress * 0.7)
                seam_p = ease_out_cubic(phase(f, 28, 48))
                if seam_p > 0.01:
                    sh = int(WIN_H * seam_p)
                    sy0 = WIN_Y + (WIN_H - sh) // 2
                    sx = W // 2
                    canvas[sy0:sy0 + sh, sx - 2:sx + 2] = MAUVE_DARK
                    rim = np.zeros((H, W), dtype=np.float32)
                    rim[sy0:sy0 + sh, sx - 3:sx + 3] = 1.0
                    canvas = fx.spill(canvas, rim, MAUVE_DARK, radius=28, gain=0.65 * seam_p)
            else:
                t_open = ease_out_expo(phase(f, 48, 80))
                empty_win = np.full((WIN_H, WIN_W, 3), DARK_BG, dtype=np.uint8)
                opened = fx.split(empty_win, plates['01_clips_dark_compact.png'], t_open, pivot=0.5, axis='x', bend=0.14, roll=0.10)
                place_window(canvas, opened, win_mask)
                if f < 90:
                    fade_glow = 1.0 - phase(f, 54, 90)
                    gap_half = int(WIN_W * 0.5 * t_open)
                    rim = np.zeros((H, W), dtype=np.float32)
                    for ex in [W // 2 - gap_half, W // 2 + gap_half]:
                        if 4 <= ex < W - 4:
                            rim[WIN_Y:WIN_Y + WIN_H, ex - 2:ex + 2] = 1.0
                    canvas = fx.spill(canvas, rim, MAUVE_DARK, radius=26, gain=0.55 * fade_glow)

        # ── BEAT 2 (204..612, 3.4-10.2s): Calm readable previews (TS -> PDF File -> Markdown -> Color) ──
        elif f < 612:
            if f < 312:
                t = ease_in_out_cubic(phase(f, 204, 230))
                win = fx.bands(plates['01_clips_dark_compact.png'], plates['03_preview_ts_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.35, blur=20, direction=-1)
            elif f < 420:
                t = ease_in_out_cubic(phase(f, 312, 338))
                win = fx.bands(plates['03_preview_ts_dark.png'], plates['04_preview_file_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.35, blur=20, direction=1)
            elif f < 522:
                t = ease_in_out_cubic(phase(f, 420, 444))
                win = fx.bands(plates['04_preview_file_dark.png'], plates['05_preview_md_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=-1)
            else:
                if f < 562:
                    t = ease_in_out_cubic(phase(f, 522, 544))
                    win = fx.bands(plates['05_preview_md_dark.png'], plates['06_preview_color_terracotta.png'], t, cuts=band_cuts, order=band_order, lag=0.28, blur=16, direction=1)
                else:
                    win = plates['07_preview_color_mauve.png']
            place_window(canvas, win, win_mask)

        # ── BEAT 3 (612..984, 10.2-16.4s): Transform Palette -> Raw JSON -> Mauve Advancing Matte Redaction ──
        elif f < 984:
            if f < 720:
                t = ease_out_expo(phase(f, 612, 634))
                win = fx.matte(plates['07_preview_color_mauve.png'], plates['10_transform_palette.png'], np.full((WIN_H, WIN_W), t, dtype=np.float32))
                place_window(canvas, win, win_mask)
            elif f < 804:
                t = ease_in_out_cubic(phase(f, 720, 742))
                win = fx.bands(plates['10_transform_palette.png'], plates['08_preview_raw_json.png'], t, cuts=band_cuts, order=band_order, lag=0.3, blur=18, direction=-1)
                place_window(canvas, win, win_mask)
            else:
                t_m = ease_in_out_cubic(phase(f, 806, 876))
                cov, rim = redact_front.at(t_m, width=0.055)
                win = fx.matte(plates['08_preview_raw_json.png'], plates['09_preview_redacted.png'], cov)
                if 0.01 < t_m < 0.99:
                    win = fx.spill(win, rim * redact_sel, MAUVE_DARK, radius=34, gain=0.85)
                place_window(canvas, win, win_mask)
                if 800 <= f < 878:
                    ka = min(1.0, phase(f, 800, 812)) * (1.0 - phase(f, 860, 878))
                    blit_rgba_center(canvas, kbd_ctrl_r, W - 260, H - 30, alpha=ka)

        # ── BEAT 4 (984..1428, 16.4-23.8s): Images Gallery -> Resolution Cut -> 3-Step Annotator -> Offline OCR ──
        elif f < 1428:
            if f < 1104:
                t = ease_in_out_cubic(phase(f, 984, 1008))
                win = fx.bands(plates['09_preview_redacted.png'], plates['11_images_gallery.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=1)
                place_window(canvas, win, win_mask)
            elif f < 1128:
                u = phase(f, 1104, 1128)
                win = fx.coarse_cut(plates['11_images_gallery.png'], plates['12_annotate_empty.png'], u, origin=(WIN_W // 2, WIN_H // 2), cell=42, peak=0.45)
                place_window(canvas, win, win_mask)
            elif f < 1160:
                place_window(canvas, plates['12_annotate_empty.png'], win_mask)
            elif f < 1212:
                place_window(canvas, plates['13_annotate_step1.png'], win_mask)
            elif f < 1262:
                place_window(canvas, plates['14_annotate_step2.png'], win_mask)
            elif f < 1314:
                place_window(canvas, plates['15_annotate_step3.png'], win_mask)
            else:
                t = ease_in_out_cubic(phase(f, 1314, 1336))
                win = fx.bands(plates['15_annotate_step3.png'], plates['16_preview_ocr_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.3, blur=18, direction=-1)
                place_window(canvas, win, win_mask)

        # ── BEAT 5 (1428..1812, 23.8-30.2s): Ctrl+B Multi-Select -> REAL Compiled Context Bundle (with Image Path & OCR!) ──
        elif f < 1812:
            if f < 1560:
                t = ease_in_out_cubic(phase(f, 1428, 1450))
                win = fx.bands(plates['16_preview_ocr_dark.png'], plates['17a_bundle_select.png'], t, cuts=band_cuts, order=band_order, lag=0.28, blur=16, direction=1)
                place_window(canvas, win, win_mask)
                if 1444 <= f < 1534:
                    ka = min(1.0, phase(f, 1444, 1456)) * (1.0 - phase(f, 1516, 1534))
                    blit_rgba_center(canvas, kbd_ctrl_b, W - 255, H - 30, alpha=ka)
            elif f < 1692:
                t = ease_out_expo(phase(f, 1560, 1582))
                win = fx.matte(plates['17a_bundle_select.png'], plates['17b_bundle_created_preview.png'], np.full((WIN_H, WIN_W), t, dtype=np.float32))
                place_window(canvas, win, win_mask)
            else:
                # Smoothly reveal lower half of Tote's REAL Context Bundle (redacted JSON + Image path + OCR text!)
                t = ease_in_out_cubic(phase(f, 1692, 1736))
                cut_y = int(WIN_H * (1.0 - t))
                win = np.empty_like(plates['17b_bundle_created_preview.png'])
                if cut_y > 0:
                    win[:cut_y] = plates['17b_bundle_created_preview.png'][WIN_H - cut_y:]
                if cut_y < WIN_H:
                    win[cut_y:] = plates['17c_bundle_created_lower.png'][:WIN_H - cut_y]
                place_window(canvas, win, win_mask)

        # ── BEAT 6 (1812..2064, 30.2-34.4s): Local MCP Tab + smooth scroll to Verified Audit Log ──
        elif f < 2064:
            if f < 1932:
                t = ease_in_out_cubic(phase(f, 1812, 1836))
                win = fx.bands(plates['17c_bundle_created_lower.png'], plates['18_mcp_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=1)
                place_window(canvas, win, win_mask)
            else:
                t = ease_in_out_cubic(phase(f, 1932, 1978))
                cut_y = int(WIN_H * (1.0 - t))
                win = np.empty_like(plates['18_mcp_dark.png'])
                if cut_y > 0:
                    win[:cut_y] = plates['18_mcp_dark.png'][WIN_H - cut_y:]
                if cut_y < WIN_H:
                    win[cut_y:] = plates['18b_mcp_dark_lower.png'][:WIN_H - cut_y]
                place_window(canvas, win, win_mask)

        # ── BEAT 7 (2064..2244, 34.4-37.4s): Carbon Graphite <-> Archival Paper Diagonal Wipe ──
        elif f < 2244:
            if f < 2096:
                t = ease_in_out_cubic(phase(f, 2064, 2086))
                win = fx.bands(plates['18b_mcp_dark_lower.png'], plates['19_clips_dark_twin.png'], t, cuts=band_cuts, order=band_order, lag=0.30, blur=18, direction=-1)
                place_window(canvas, win, win_mask)
            else:
                if f < 2184:
                    w_p = ease_in_out_cubic(phase(f, 2096, 2140))
                else:
                    w_p = 1.0 - ease_in_out_cubic(phase(f, 2184, 2226))

                diag = (xx / W * 0.78 + yy / H * 0.22)
                edge = w_p * 1.12 - 0.06
                light_mask = np.clip((edge - diag) / 0.012 + 0.5, 0.0, 1.0)

                dark_frame = bg_dark.copy()
                place_window(dark_frame, plates['19_clips_dark_twin.png'], win_mask)
                light_frame = bg_light.copy()
                place_window(light_frame, plates['20_clips_light_twin.png'], win_mask)

                canvas = fx.matte(dark_frame, light_frame, light_mask)
                if 0.02 < w_p < 0.98:
                    line_m = np.exp(-((diag - edge) / 0.0022) ** 2).astype(np.float32)
                    canvas = fx.matte(canvas, np.full((H, W, 3), MAUVE_DARK, dtype=np.uint8), line_m * 0.9)

        # ── BEAT 8 (2244..2400, 37.4-40.0s): Signature Lockup (Mauve pill returns home + 1.6s stationary hold) ──
        else:
            if f < 2266:
                t_out = ease_in_out_cubic(phase(f, 2244, 2266))
                place_window(canvas, plates['19_clips_dark_twin.png'], win_mask, alpha=1.0 - t_out)

            t_in = ease_out_expo(phase(f, 2258, 2296))
            t_pill = ease_out_expo(phase(f, 2266, 2304))
            if t_in > 0.001:
                if f < 2304:
                    mark_rgba = render_tote_mark_rgba(128, mauve_dx=(1.0 - t_pill) * 38.0, mauve_dy=(1.0 - t_pill) * -18.0)
                else:
                    mark_rgba = mark_static

                blit_rgba_center(canvas, mark_rgba, W / 2.0, H * 0.37, alpha=t_in, dy=(1.0 - t_in) * 14.0)
                t_txt = ease_out_cubic(phase(f, 2268, 2300))
                blit_rgba_center(canvas, brand_title, W / 2.0, H * 0.525, alpha=t_txt, dy=(1.0 - t_txt) * 10.0)
                t_sub = ease_out_cubic(phase(f, 2276, 2304))
                blit_rgba_center(canvas, brand_sub, W / 2.0, H * 0.605, alpha=t_sub, dy=(1.0 - t_sub) * 8.0)
                blit_rgba_center(canvas, brand_meta, W / 2.0, H * 0.665, alpha=t_sub * 0.92, dy=(1.0 - t_sub) * 6.0)

        # ── Top Centered Editorial Copy (Beats 1..7, protected reading window) ──
        for s_f, e_f, txt, _ in line_specs:
            if s_f <= f < e_f:
                a_in = ease_out_cubic(phase(f, s_f + 4, s_f + 18))
                a_out = 1.0 - ease_in_out_cubic(phase(f, e_f - 12, e_f))
                a = a_in * a_out
                dy = (1.0 - a_in) * 8.0
                use_light = (s_f == 2064 and 2116 <= f < 2206)
                patch = text_light_theme if use_light else text_patches[txt]
                blit_rgba_center(canvas, patch, W / 2.0, 62.0, alpha=a, dy=dy)
                break

        proc.stdin.write(canvas.tobytes())
        if f % 240 == 0:
            print(f'  frame {f}/{TOTAL_FRAMES} ({f / FPS:.1f}s)')

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f'ffmpeg failed with {ret}')
    print('Rendered 16:9 master ->', OUT_MP4)


if __name__ == '__main__':
    main()

"""Compose and encode Tote's 30s 1080p60 launch film using real Tote UI captures and cinetic-studio fx.py."""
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
ICON_PATH = ROOT.parent / 'src-tauri' / 'icons' / 'icon.png'
AUDIO_PATH = ROOT / 'audio' / 'master.wav'
OUT_MP4 = ROOT / 'tote-launch-film.mp4'

FONT_REG = Path.home() / '.local/share/fonts/inter/Inter_28pt-Regular.ttf'
FONT_MED = Path.home() / '.local/share/fonts/inter/Inter_28pt-Medium.ttf'
FONT_SEMI = Path.home() / '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf'
FONT_MONO = Path.home() / '.local/share/fonts/JetBrainsMono-Regular.ttf'

W, H = 1920, 1080
FPS = 60
SECONDS = 33.0
TOTAL_FRAMES = int(FPS * SECONDS)  # 1980

# Tote exact palette (Deep Pine Slate & Crisp Paper)
DARK_BG = np.array([14, 17, 16], dtype=np.uint8)      # #0e1110 subtle canvas around #121514 window
DARK_LINE = (44, 54, 49)                               # #2c3631 hairline border
DARK_TEXT = (238, 241, 239)                            # #eef1ef
DARK_MUTED = (152, 164, 158)                           # #98a49e
PINE_DARK = (76, 154, 124)                             # #4c9a7c
PINE_BRIGHT = (124, 201, 171)                          # #7cc9ab

LIGHT_BG = np.array([241, 243, 240], dtype=np.uint8)   # #f1f3f0 subtle canvas around #f7f8f6 window
LIGHT_LINE = (202, 210, 205)                           # #cad2cd hairline border
LIGHT_TEXT = (27, 33, 31)                              # #1b211f
LIGHT_MUTED = (85, 97, 92)                             # #55615c
PINE_LIGHT = (41, 82, 68)                              # #295244

# Window placement inside 1920x1080 (leaves crisp breathing room for centered top editorial line)
WIN_W, WIN_H = 1480, 918  # matches 1000:620 aspect ratio!
WIN_X = (W - WIN_W) // 2  # 220
WIN_Y = 122               # top line sits centered in 0..122px band (around y=62)!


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


def load_window_plate(name: str, border_rgb: tuple[int, int, int]) -> np.ndarray:
    """Load 2x capture, area-downsample cleanly to WIN_W x WIN_H, round corners, add 1px hairline border."""
    img = Image.open(CAP_DIR / name).convert('RGB')
    arr = np.array(img, dtype=np.uint8)
    resized = cv2.resize(arr, (WIN_W, WIN_H), interpolation=cv2.INTER_AREA)
    # Supersampled rounded mask (radius 10px)
    scale = 2
    mask_hi = Image.new('L', (WIN_W * scale, WIN_H * scale), 0)
    d = ImageDraw.Draw(mask_hi)
    d.rounded_rectangle([0, 0, WIN_W * scale - 1, WIN_H * scale - 1], radius=12 * scale, fill=255)
    mask = np.array(mask_hi.resize((WIN_W, WIN_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    # Crisp 1px border ring
    b_hi = Image.new('L', (WIN_W * scale, WIN_H * scale), 0)
    bd = ImageDraw.Draw(b_hi)
    bd.rounded_rectangle([0, 0, WIN_W * scale - 1, WIN_H * scale - 1], radius=12 * scale, outline=255, width=scale)
    bmask = np.array(b_hi.resize((WIN_W, WIN_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    out = resized.astype(np.float32)
    border_arr = np.array(border_rgb, dtype=np.float32)
    out = out * (1.0 - bmask[..., None]) + border_arr * bmask[..., None]
    return np.clip(out, 0, 255).astype(np.uint8), mask


def render_text_patch(text: str, font_path: Path, size: int, color_rgb: tuple[int, int, int]) -> np.ndarray:
    """Render crisp 2x-supersampled straight RGBA text patch."""
    ss = 2
    f = ImageFont.truetype(str(font_path), size * ss)
    tmp = ImageDraw.Draw(Image.new('RGBA', (16, 16)))
    bbox = tmp.textbbox((0, 0), text, font=f)
    pad = 14 * ss
    pw = bbox[2] - bbox[0] + pad * 2
    ph = bbox[3] - bbox[1] + pad * 2
    img = Image.new('RGBA', (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.text((pad - bbox[0], pad - bbox[1]), text, font=f, fill=(*color_rgb, 255))
    small = img.resize((max(1, pw // ss), max(1, ph // ss)), Image.Resampling.LANCZOS)
    return np.array(small, dtype=np.uint8)


def blit_rgba_center(canvas: np.ndarray, rgba: np.ndarray, cx: float, cy: float, alpha: float = 1.0, dy: float = 0.0) -> None:
    if alpha <= 0.002:
        return
    h, w = rgba.shape[:2]
    x0 = int(round(cx - w / 2))
    y0 = int(round(cy - h / 2 + dy))
    sx0 = max(0, -x0)
    sy0 = max(0, -y0)
    dx0 = max(0, x0)
    dy0 = max(0, y0)
    cw = min(w - sx0, W - dx0)
    ch = min(h - sy0, H - dy0)
    if cw <= 0 or ch <= 0:
        return
    src = rgba[sy0:sy0 + ch, sx0:sx0 + cw]
    a = (src[..., 3:4].astype(np.float32) / 255.0) * alpha
    dst = canvas[dy0:dy0 + ch, dx0:dx0 + cw].astype(np.float32)
    blended = dst * (1.0 - a) + src[..., :3].astype(np.float32) * a
    canvas[dy0:dy0 + ch, dx0:dx0 + cw] = np.clip(blended, 0, 255).astype(np.uint8)


def place_window(canvas: np.ndarray, win_rgb: np.ndarray, mask: np.ndarray,
                 scale: float = 1.0, dy: float = 0.0, crop_focus: tuple[float, float, float] | None = None,
                 win_y: int = WIN_Y) -> np.ndarray:
    """Composite the Tote window onto canvas with subtle hairline framing and optional zoom crop."""
    if crop_focus is not None:
        fx_c, fy_c, zoom = crop_focus
        cw = int(round(WIN_W / zoom))
        ch = int(round(WIN_H / zoom))
        x0 = max(0, min(WIN_W - cw, int(round(fx_c * WIN_W - cw / 2))))
        y0 = max(0, min(WIN_H - ch, int(round(fy_c * WIN_H - ch / 2))))
        sub = cv2.resize(win_rgb[y0:y0 + ch, x0:x0 + cw], (WIN_W, WIN_H), interpolation=cv2.INTER_CUBIC)
        win_rgb = sub

    if abs(scale - 1.0) < 0.0008 and abs(dy) < 0.4:
        roi = canvas[win_y:win_y + WIN_H, WIN_X:WIN_X + WIN_W].astype(np.float32)
        m = mask[..., None]
        canvas[win_y:win_y + WIN_H, WIN_X:WIN_X + WIN_W] = np.clip(
            roi * (1.0 - m) + win_rgb.astype(np.float32) * m, 0, 255
        ).astype(np.uint8)
        return canvas

    nw = max(2, int(round(WIN_W * scale)))
    nh = max(2, int(round(WIN_H * scale)))
    sr = cv2.resize(win_rgb, (nw, nh), interpolation=cv2.INTER_LINEAR)
    sm = cv2.resize(mask, (nw, nh), interpolation=cv2.INTER_LINEAR)
    cx = W // 2
    cy = win_y + WIN_H // 2 + dy
    x0 = int(round(cx - nw / 2))
    y0 = int(round(cy - nh / 2))
    sx0 = max(0, -x0); sy0 = max(0, -y0)
    dx0 = max(0, x0); dy0 = max(0, y0)
    cw = min(nw - sx0, W - dx0); ch = min(nh - sy0, H - dy0)
    if cw > 0 and ch > 0:
        roi = canvas[dy0:dy0 + ch, dx0:dx0 + cw].astype(np.float32)
        m = sm[sy0:sy0 + ch, sx0:sx0 + cw, None]
        canvas[dy0:dy0 + ch, dx0:dx0 + cw] = np.clip(
            roi * (1.0 - m) + sr[sy0:sy0 + ch, sx0:sx0 + cw].astype(np.float32) * m, 0, 255
        ).astype(np.uint8)
    return canvas


def draw_keycap_pill(canvas: np.ndarray, keys: list[str], cx: int, cy: int, alpha: float = 1.0, dark: bool = True) -> None:
    if alpha <= 0.01:
        return
    f = ImageFont.truetype(str(FONT_MONO), 20)
    pad_x, gap, h = 14, 10, 38
    widths = []
    tmp = ImageDraw.Draw(Image.new('RGBA', (10, 10)))
    for k in keys:
        bb = tmp.textbbox((0, 0), k, font=f)
        widths.append((bb[2] - bb[0]) + pad_x * 2)
    total_w = sum(widths) + gap * (len(keys) - 1)
    img = Image.new('RGBA', (total_w + 24, h + 16), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    bg = (25, 30, 28, 240) if dark else (255, 255, 255, 245)
    bd = (76, 154, 124, 210) if dark else (41, 82, 68, 210)
    fg = (238, 241, 239, 255) if dark else (27, 33, 31, 255)
    x = 12
    for k, kw in zip(keys, widths):
        d.rounded_rectangle([x, 8, x + kw, 8 + h], radius=7, fill=bg, outline=bd, width=2)
        bb = d.textbbox((0, 0), k, font=f)
        tx = x + (kw - (bb[2] - bb[0])) // 2 - bb[0]
        ty = 8 + (h - (bb[3] - bb[1])) // 2 - bb[1]
        d.text((tx, ty), k, font=f, fill=fg)
        x += kw + gap
    blit_rgba_center(canvas, np.array(img, dtype=np.uint8), cx, cy, alpha=alpha)


def make_lifted_card(img_path: Path, box: tuple[int, int, int, int], target_w: int, border_rgba: tuple[int, int, int, int], radius: int = 16) -> np.ndarray:
    """Crop a real 2x HiDPI Tote pane into a lifted rounded card with crisp hairline border and soft drop shadow."""
    x0, y0, x1, y1 = box
    crop = Image.open(img_path).convert('RGB').crop((x0, y0, x1, y1))
    tw = target_w
    th = int(round(crop.height * (tw / crop.width)))
    crop = crop.resize((tw, th), Image.Resampling.LANCZOS)
    pad = 28
    canvas = Image.new('RGBA', (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    # Soft ambient drop shadow
    shadow = Image.new('RGBA', (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle([pad, pad + 8, pad + tw, pad + th + 8], radius=radius, fill=(0, 0, 0, 125))
    shadow_arr = np.array(shadow, dtype=np.uint8)
    shadow_arr = cv2.GaussianBlur(shadow_arr, (0, 0), 12)
    canvas = Image.alpha_composite(canvas, Image.fromarray(shadow_arr))
    # Rounded card mask
    mask = Image.new('L', (tw, th), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, tw - 1, th - 1], radius=radius, fill=255)
    canvas.paste(crop.convert('RGBA'), (pad, pad), mask)
    ImageDraw.Draw(canvas).rounded_rectangle([pad, pad, pad + tw - 1, pad + th - 1], radius=radius, outline=border_rgba, width=2)
    return np.array(canvas, dtype=np.uint8)


def draw_dashed_curve(canvas: np.ndarray, p0: tuple[float, float], pc: tuple[float, float], p1: tuple[float, float],
                      progress: float, color_rgb: tuple[int, int, int] = (76, 154, 124), alpha: float = 1.0) -> None:
    """Draw an animated dashed quadratic bezier drafting curve with triangular arrowhead."""
    if progress <= 0.02 or alpha <= 0.01:
        return
    overlay = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    steps = 72
    pts = []
    for s in range(steps + 1):
        t = (s / steps) * progress
        x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * pc[0] + t ** 2 * p1[0]
        y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * pc[1] + t ** 2 * p1[1]
        pts.append((x, y))
    rgba = (*color_rgb, int(255 * alpha))
    for k in range(0, len(pts) - 2, 4):
        d.line(pts[k:min(len(pts), k + 3)], fill=rgba, width=3)
    if progress > 0.12 and len(pts) >= 3:
        ex, ey = pts[-1]
        px, py = pts[-3]
        ang = math.atan2(ey - py, ex - px)
        ah = 11.0
        left = (ex - ah * math.cos(ang - 0.52), ey - ah * math.sin(ang - 0.52))
        right = (ex - ah * math.cos(ang + 0.52), ey - ah * math.sin(ang + 0.52))
        d.polygon([(ex + 2 * math.cos(ang), ey + 2 * math.sin(ang)), left, right], fill=rgba)
    arr = np.array(overlay, dtype=np.uint8)
    a = arr[..., 3:4].astype(np.float32) / 255.0
    mask = a[..., 0] > 0.002
    canvas[mask] = np.clip(canvas[mask].astype(np.float32) * (1.0 - a[mask]) + arr[mask, :3].astype(np.float32) * a[mask], 0, 255).astype(np.uint8)


def draw_bundle_flow_pill(canvas: np.ndarray, cx: int, cy: int, progress: float, alpha: float = 1.0) -> None:
    """Draw a minimal 1 -> 2 -> 3 -> MCP drafting pill echoing Tote's real ClipListRow bundle badges."""
    if alpha <= 0.01:
        return
    tw, th = 304, 48
    img = Image.new('RGBA', (tw, th), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2, 2, tw - 3, th - 3], radius=10, fill=(25, 30, 28, 240), outline=(58, 71, 65, 220), width=2)
    f_num = ImageFont.truetype(str(FONT_MONO), 17)
    f_lbl = ImageFont.truetype(str(FONT_MED), 16)
    cx_pos = 24
    for idx, label in enumerate(['1', '2', '3']):
        active = progress >= idx * 0.22
        bg = (76, 154, 124, 255) if active else (38, 47, 43, 255)
        fg = (18, 21, 20, 255) if active else (152, 164, 158, 255)
        d.rounded_rectangle([cx_pos, 11, cx_pos + 26, 37], radius=5, fill=bg)
        bb = d.textbbox((0, 0), label, font=f_num)
        d.text((cx_pos + (26 - (bb[2] - bb[0])) // 2 - bb[0], 11 + (26 - (bb[3] - bb[1])) // 2 - bb[1]), label, font=f_num, fill=fg)
        cx_pos += 36
    # Subtle arrow
    d.line([(cx_pos + 4, 24), (cx_pos + 38, 24)], fill=(76, 154, 124, 230), width=2)
    d.polygon([(cx_pos + 44, 24), (cx_pos + 36, 19), (cx_pos + 36, 29)], fill=(76, 154, 124, 230))
    # MCP badge
    mcp_x = cx_pos + 56
    d.rounded_rectangle([mcp_x, 10, tw - 16, 38], radius=6, fill=(27, 47, 39, 255), outline=(76, 154, 124, 210), width=1)
    lbl = 'MCP Bundle'
    bb = d.textbbox((0, 0), lbl, font=f_lbl)
    d.text((mcp_x + ((tw - 16 - mcp_x) - (bb[2] - bb[0])) // 2 - bb[0], 10 + (28 - (bb[3] - bb[1])) // 2 - bb[1]),
           lbl, font=f_lbl, fill=(124, 201, 171, 255))
    blit_rgba_center(canvas, np.array(img, dtype=np.uint8), cx, cy, alpha=alpha)


def draw_caption(canvas: np.ndarray, patch: np.ndarray, frame: int, start: int, end: int, cy: float = 61.0) -> None:
    if frame < start or frame >= end:
        return
    p_in = ease_out_expo(phase(frame, start, start + 14))
    p_out = 1.0 - ease_in_out_cubic(phase(frame, end - 9, end))
    alpha = min(p_in, p_out)
    dy = (1.0 - p_in) * 10.0
    blit_rgba_center(canvas, patch, W / 2, cy, alpha=alpha, dy=dy)


def make_canvas(bg: np.ndarray) -> np.ndarray:
    c = np.empty((H, W, 3), dtype=np.uint8)
    c[:] = bg
    return c


def build_lockup_assets():
    icon = Image.open(ICON_PATH).convert('RGBA').resize((112, 112), Image.Resampling.LANCZOS)
    icon_rgba = np.array(icon, dtype=np.uint8)
    word = render_text_patch('Tote', FONT_SEMI, 72, DARK_TEXT)
    sub = render_text_patch('Clipboard manager, scratchpad, and MCP bridge', FONT_REG, 24, DARK_MUTED)
    meta = render_text_patch('Linux and macOS   Optional BYOK AI', FONT_MONO, 16, PINE_BRIGHT)
    return icon_rgba, word, sub, meta


def main() -> None:
    print('Loading real Tote captures...')
    p = {}
    dark_names = [
        '01_clips_dark_compact.png',
        '02a_search_s.png', '02b_search_sp.png', '02c_search_spr.png', '02d_search_spring.png',
        '03_preview_ts_dark.png', '04_preview_glsl_dark.png', '05_preview_link_dark.png',
        '06_preview_color_pine.png', '07_preview_color_coral.png',
        '08_preview_raw_json.png', '09_preview_redacted.png', '10_transform_palette.png',
        '11_images_gallery.png', '12_annotate_empty.png', '13_annotate_step1.png',
        '14_annotate_step2.png', '15_annotate_step3.png', '16_preview_ocr_dark.png',
        '17_scratchpad_dark.png', '18_mcp_dark.png', '18b_mcp_dark_lower.png', '20_clips_dark_color_twin.png',
    ]
    light_names = [
        '19_clips_light_color.png', '21_scratchpad_light.png', '22_preview_ts_light.png',
    ]
    win_mask = None
    for name in dark_names:
        rgb, win_mask = load_window_plate(name, DARK_LINE)
        p[name] = rgb
    for name in light_names:
        rgb, _ = load_window_plate(name, LIGHT_LINE)
        p[name] = rgb

    # Pre-build advancing matte for signature Ctrl+R secret redaction sweep (left-to-right + slight organic jitter)
    red_sel = np.zeros((WIN_H, WIN_W), dtype=np.float32)
    red_sel[138:WIN_H - 36, WIN_W // 2:WIN_W] = 1.0
    yy, xx = np.indices((WIN_H, WIN_W), dtype=np.float32)
    red_order = ((xx - WIN_W * 0.5) / (WIN_W * 0.5)) * 0.85 + (yy / WIN_H) * 0.15
    red_order = np.clip(red_order, 0.0, 1.0)
    red_front = fx.Front(red_order, cell=11, jitter=0.055, seed=11)
    pine_plate = np.full((WIN_H, WIN_W, 3), PINE_DARK, dtype=np.uint8)

    # Pre-build lifted 2x HiDPI JSON cards for Act 5's Paco-inspired drafting beat (no clutter, real pixels!)
    lifted_raw = make_lifted_card(CAP_DIR / '08_preview_raw_json.png', (1006, 346, 1978, 728), 708, (58, 71, 65, 235), radius=14)
    lifted_red = make_lifted_card(CAP_DIR / '09_preview_redacted.png', (1006, 346, 1978, 728), 708, (76, 154, 124, 230), radius=14)
    lifted_ctx_base = make_canvas(DARK_BG)
    # Build full 1920x1080 target plate of the completed lifted comparison for smooth fx.bands handoff
    lifted_full_end = make_canvas(DARK_BG)
    blit_rgba_center(lifted_full_end, lifted_raw, 492, 540)
    blit_rgba_center(lifted_full_end, lifted_red, 1428, 540)
    draw_dashed_curve(lifted_full_end, (868, 502), (960, 444), (1052, 502), 1.0, (76, 154, 124), 0.95)
    draw_keycap_pill(lifted_full_end, ['CTRL', 'R'], 960, 562, alpha=1.0, dark=True)

    # Pre-build captions (1 short line, optically centered, Inter Medium 48px, crisp benefit-led copy)
    caps = {
        'c1': render_text_patch('Everything you copy.', FONT_MED, 48, DARK_TEXT),
        'c2': render_text_patch('Find it right under your cursor.', FONT_MED, 48, DARK_TEXT),
        'c3': render_text_patch('Code, colors, and links.', FONT_MED, 48, DARK_TEXT),
        'c4': render_text_patch('Check contrast as you paste.', FONT_MED, 48, DARK_TEXT),
        'c5': render_text_patch('Mask secrets before you paste.', FONT_MED, 48, DARK_TEXT),
        'c6': render_text_patch('Mark it up. No extra app.', FONT_MED, 48, DARK_TEXT),
        'c7': render_text_patch('Search text inside images.', FONT_MED, 48, DARK_TEXT),
        'c8': render_text_patch('Share only what you pick.', FONT_MED, 48, DARK_TEXT),
        'c9_dark': render_text_patch('Dark slate or crisp paper.', FONT_MED, 48, DARK_TEXT),
        'c9_light': render_text_patch('Dark slate or crisp paper.', FONT_MED, 48, LIGHT_TEXT),
        'c10': render_text_patch('Local-first. Zero cloud.', FONT_MED, 48, DARK_TEXT),
    }

    icon_rgba, word_rgba, sub_rgba, meta_rgba = build_lockup_assets()

    # Precompute full dual-plate dark & light compositions for the diagonal theme switch!
    dual_dark_base = make_canvas(DARK_BG)
    place_window(dual_dark_base, p['20_clips_dark_color_twin.png'], win_mask)
    blit_rgba_center(dual_dark_base, caps['c9_dark'], W / 2, 61.0)

    dual_light_base = make_canvas(LIGHT_BG)
    place_window(dual_light_base, p['19_clips_light_color.png'], win_mask)
    blit_rgba_center(dual_light_base, caps['c9_light'], W / 2, 61.0)

    # Diagonal wipe coordinate field across full 1920x1080 frame
    fy, fx_grid = np.indices((H, W), dtype=np.float32)
    diag_field = (fx_grid / W) * 0.78 + (fy / H) * 0.22

    # Build FFmpeg pipe (exact Rec.709 H.264 limited range + mastered 48kHz stereo AAC!)
    cmd = [
        'ffmpeg', '-hide_banner', '-y',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
        '-i', str(AUDIO_PATH),
        '-vf', (
            'scale=in_range=full:out_color_matrix=bt709:out_range=tv,'
            'format=yuv420p,setsar=1,'
            'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
        ),
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
        '-pix_fmt', 'yuv420p',
        '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-shortest', '-movflags', '+faststart',
        str(OUT_MP4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None

    def render_frame(i: int) -> np.ndarray:
        # ── ACT 1: Opening Pine Seam -> Compact View (f 0..126) ──
        if i < 126:
            c = make_canvas(DARK_BG)
            if i < 16:
                # Action starts on frame 0: vertical pine seam opens into real Tote Compact View!
                t = ease_out_expo(i / 15.0)
                place_window(c, p['01_clips_dark_compact.png'], win_mask, scale=0.955 + 0.045 * t, dy=(1.0 - t) * 14.0)
                # Horizontal opening mask clip
                half_h = int((WIN_H * 0.5 + 30) * t)
                mid_y = WIN_Y + WIN_H // 2
                mask_y0 = max(0, mid_y - half_h)
                mask_y1 = min(H, mid_y + half_h)
                out = make_canvas(DARK_BG)
                out[mask_y0:mask_y1] = c[mask_y0:mask_y1]
                # Crisp 1px pine seam lines riding the opening edges
                seam_w = int(WIN_W * ease_out_cubic(min(1.0, (i + 2) / 10.0)))
                sx0 = (W - seam_w) // 2
                if 0 <= mask_y0 < H:
                    out[max(0, mask_y0 - 1):mask_y0 + 1, sx0:sx0 + seam_w] = PINE_DARK
                if 0 <= mask_y1 < H:
                    out[mask_y1 - 1:min(H, mask_y1 + 1), sx0:sx0 + seam_w] = PINE_DARK
                c = out
            else:
                place_window(c, p['01_clips_dark_compact.png'], win_mask)
            draw_caption(c, caps['c1'], i, 12, 126)
            return c

        # ── ACT 2: Live Search -> Split Preview TS (f 126..252) ──
        if i < 252:
            c = make_canvas(DARK_BG)
            if i < 138:
                plate = p['01_clips_dark_compact.png']
            elif i < 146:
                plate = p['02a_search_s.png']
            elif i < 154:
                plate = p['02b_search_sp.png']
            elif i < 163:
                plate = p['02c_search_spr.png']
            elif i < 184:
                plate = p['02d_search_spring.png']
            elif i < 194:
                # Crisp slide handoff opening the CodeMirror 6 split preview
                t = ease_out_expo((i - 184) / 10.0)
                plate = fx.bands(
                    p['02d_search_spring.png'], p['03_preview_ts_dark.png'], t,
                    cuts=[WIN_W // 2], order=[1.0, 0.0], axis='y', lag=0.15, blur=10, direction=-1,
                )
            else:
                plate = p['03_preview_ts_dark.png']
            place_window(c, plate, win_mask)
            draw_caption(c, caps['c2'], i, 128, 252)
            return c

        # ── ACT 3: Moving Bands cycling GLSL -> Link -> Color (f 252..372) ──
        if i < 372:
            c = make_canvas(DARK_BG)
            if i < 268:
                t = ease_out_cubic((i - 252) / 16.0)
                plate = fx.bands(
                    p['03_preview_ts_dark.png'], p['04_preview_glsl_dark.png'], t,
                    cuts=[WIN_H // 3, 2 * WIN_H // 3], order=[0.0, 0.45, 0.9], axis='x', lag=0.35, blur=16, direction=-1,
                )
            elif i < 296:
                plate = p['04_preview_glsl_dark.png']
            elif i < 312:
                t = ease_out_cubic((i - 296) / 16.0)
                plate = fx.bands(
                    p['04_preview_glsl_dark.png'], p['05_preview_link_dark.png'], t,
                    cuts=[WIN_H // 3, 2 * WIN_H // 3], order=[0.8, 0.35, 0.0], axis='x', lag=0.35, blur=16, direction=1,
                )
            elif i < 336:
                plate = p['05_preview_link_dark.png']
            elif i < 352:
                t = ease_out_cubic((i - 336) / 16.0)
                plate = fx.bands(
                    p['05_preview_link_dark.png'], p['06_preview_color_pine.png'], t,
                    cuts=[WIN_H // 2], order=[0.0, 0.5], axis='x', lag=0.3, blur=14, direction=-1,
                )
            else:
                plate = p['06_preview_color_pine.png']
            place_window(c, plate, win_mask)
            draw_caption(c, caps['c3'], i, 256, 372)
            return c

        # ── ACT 4: Closer Color Picker & Contrast Readout (f 372..486) ──
        if i < 486:
            c = make_canvas(DARK_BG)
            z_in = ease_in_out_cubic(phase(i, 372, 396))
            zoom = 1.0 + 0.24 * z_in
            if i < 412:
                plate = p['06_preview_color_pine.png']
            elif i < 424:
                t = ease_out_cubic((i - 412) / 12.0)
                ramp = np.clip((t - np.linspace(0, 1, WIN_W, dtype=np.float32)[None, :]) * 6.0 + 0.5, 0.0, 1.0)
                plate = fx.matte(p['06_preview_color_pine.png'], p['07_preview_color_coral.png'],
                                 np.broadcast_to(ramp, (WIN_H, WIN_W)))
            else:
                plate = p['07_preview_color_coral.png']
            place_window(c, plate, win_mask, crop_focus=(0.74, 0.44, zoom))
            draw_caption(c, caps['c4'], i, 376, 486)
            return c

        # ── ACT 5: SIGNATURE FX — Lifted JSON Card -> CTRL+R Curve -> Advancing Matte Redaction (f 486..756) ──
        if i < 756:
            c = make_canvas(DARK_BG)
            if i < 576:
                # Paco-inspired Draftsman's Desk lifted card beat (real 2x pixels, zero clutter!)
                p_l = ease_out_expo(phase(i, 486, 504))
                blit_rgba_center(c, lifted_raw, 492, 540, alpha=p_l, dy=(1.0 - p_l) * 26.0)
                curve_p = ease_in_out_cubic(phase(i, 504, 524))
                draw_dashed_curve(c, (868, 502), (960, 444), (1052, 502), curve_p, (76, 154, 124), alpha=min(1.0, p_l))
                if i >= 504:
                    ka = ease_out_expo(phase(i, 504, 514))
                    draw_keycap_pill(c, ['CTRL', 'R'], 960, 562, alpha=ka, dark=True)
                if i >= 520:
                    p_r = ease_out_expo(phase(i, 520, 538))
                    blit_rgba_center(c, lifted_red, 1428, 540, alpha=p_r, dy=(1.0 - p_r) * 22.0)
                draw_caption(c, caps['c5'], i, 492, 756)
                return c
            if i < 592:
                # Crisp handoff from lifted beat into full Tote window mid-redaction
                t = ease_out_cubic((i - 576) / 16.0)
                full_red = make_canvas(DARK_BG)
                place_window(full_red, p['08_preview_raw_json.png'], win_mask)
                c = fx.bands(lifted_full_end, full_red, t, cuts=[H // 2], order=[0.0, 0.35], axis='x', lag=0.2, blur=14, direction=-1)
                draw_caption(c, caps['c5'], i, 492, 756)
                return c
            if i < 632:
                t = ease_in_out_cubic((i - 592) / 39.0)
                raw = p['08_preview_raw_json.png']
                masked = p['09_preview_redacted.png']
                cov, rim = red_front.at(t, softness=0.03, width=0.04)
                cov = cov * red_sel
                rim = rim * red_sel
                swapped = fx.matte(raw, masked, cov)
                plate = fx.spill(swapped, rim, PINE_DARK, radius=20, gain=0.45)
            elif i < 686:
                plate = p['09_preview_redacted.png']
            elif i < 698:
                t = ease_out_expo((i - 686) / 12.0)
                plate = fx.matte(p['09_preview_redacted.png'], p['10_transform_palette.png'],
                                 np.full((WIN_H, WIN_W), t, dtype=np.float32))
            else:
                plate = p['10_transform_palette.png']
            place_window(c, plate, win_mask)
            draw_caption(c, caps['c5'], i, 492, 756)
            return c

        # ── ACT 6: Images Gallery -> Resolution Cut -> User-Guide Annotation (f 756..1056) ──
        if i < 1056:
            c = make_canvas(DARK_BG)
            if i < 844:
                plate = p['11_images_gallery.png']
            elif i < 862:
                # Resolution cut (coarse_cut) centered on the selected card!
                plate = fx.coarse_cut(
                    p['11_images_gallery.png'], p['12_annotate_empty.png'],
                    (i - 844) / 17.0, origin=(WIN_W // 2, WIN_H // 2), cell=42, peak=7 / 17.0,
                )
            elif i < 886:
                plate = p['12_annotate_empty.png']
            elif i < 928:
                plate = p['13_annotate_step1.png']
            elif i < 974:
                plate = p['14_annotate_step2.png']
            else:
                plate = p['15_annotate_step3.png']
            place_window(c, plate, win_mask)
            if 810 <= i < 874:
                ka = min(ease_out_expo(phase(i, 810, 822)), 1.0 - ease_in_out_cubic(phase(i, 858, 874)))
                draw_keycap_pill(c, ['CTRL', 'E'], W // 2, 1002, alpha=ka, dark=True)
            draw_caption(c, caps['c6'], i, 762, 1056)
            return c

        # ── ACT 7: Local Offline OCR Readout (f 1056..1212) ──
        if i < 1212:
            c = make_canvas(DARK_BG)
            if i < 1070:
                t = ease_out_cubic((i - 1056) / 14.0)
                plate = fx.bands(
                    p['15_annotate_step3.png'], p['16_preview_ocr_dark.png'], t,
                    cuts=[WIN_W // 2], order=[0.0, 0.35], axis='y', lag=0.25, blur=12, direction=-1,
                )
            else:
                plate = p['16_preview_ocr_dark.png']
            place_window(c, plate, win_mask)
            draw_caption(c, caps['c7'], i, 1062, 1212)
            return c

        # ── ACT 8: Scratchpad -> Extended MCP (Top + Scroll to Setup & Audit Log) (f 1212..1542) ──
        if i < 1542:
            c = make_canvas(DARK_BG)
            if i < 1226:
                t = ease_out_cubic((i - 1212) / 14.0)
                plate = fx.bands(
                    p['16_preview_ocr_dark.png'], p['17_scratchpad_dark.png'], t,
                    cuts=[WIN_H // 2], order=[0.0, 0.4], axis='x', lag=0.25, blur=14, direction=-1,
                )
            elif i < 1314:
                plate = p['17_scratchpad_dark.png']
            elif i < 1330:
                t = ease_out_cubic((i - 1314) / 16.0)
                plate = fx.bands(
                    p['17_scratchpad_dark.png'], p['18_mcp_dark.png'], t,
                    cuts=[WIN_H // 3, 2 * WIN_H // 3], order=[0.0, 0.4, 0.85], axis='x', lag=0.3, blur=16, direction=-1,
                )
            elif i < 1434:
                plate = p['18_mcp_dark.png']
            elif i < 1458:
                # Smooth vertical scroll transition down to Setup + Audit log (Log verified)!
                t = ease_in_out_cubic((i - 1434) / 24.0)
                plate = fx.bands(
                    p['18_mcp_dark.png'], p['18b_mcp_dark_lower.png'], t,
                    cuts=[WIN_W // 2], order=[0.0, 0.0], axis='y', lag=0.0, blur=10, direction=-1,
                )
            else:
                plate = p['18b_mcp_dark_lower.png']
            place_window(c, plate, win_mask)
            if 1326 <= i < 1434:
                ba = min(ease_out_expo(phase(i, 1326, 1340)), 1.0 - ease_in_out_cubic(phase(i, 1418, 1434)))
                bp = ease_out_cubic(phase(i, 1334, 1378))
                draw_bundle_flow_pill(c, W // 2, 1002, progress=bp, alpha=ba)
            draw_caption(c, caps['c8'], i, 1218, 1542)
            return c

        # ── ACT 9: Smooth animated exit from MCP -> DUAL-PLATE DIAGONAL THEME SWITCH (f 1542..1764) ──
        if i < 1764:
            if i < 1560:
                # Smooth bands handoff out of MCP Audit log into Dark Clips twin (NO hard jump cut!)
                c = make_canvas(DARK_BG)
                t = ease_out_cubic((i - 1542) / 18.0)
                plate = fx.bands(
                    p['18b_mcp_dark_lower.png'], p['20_clips_dark_color_twin.png'], t,
                    cuts=[WIN_H // 3, 2 * WIN_H // 3], order=[0.75, 0.35, 0.0], axis='x', lag=0.3, blur=16, direction=1,
                )
                place_window(c, plate, win_mask)
                p_out = 1.0 - ease_in_out_cubic(phase(i, 1542, 1551))
                p_in = ease_out_expo(phase(i, 1551, 1560))
                if i < 1551:
                    blit_rgba_center(c, caps['c8'], W / 2, 61.0, alpha=p_out)
                else:
                    blit_rgba_center(c, caps['c9_dark'], W / 2, 61.0, alpha=p_in, dy=(1.0 - p_in) * 8.0)
                return c
            if i < 1624:
                c = dual_dark_base.copy()
                if 1600 <= i:
                    ka = ease_out_expo(phase(i, 1600, 1612))
                    draw_keycap_pill(c, ['CTRL', 'SHIFT', 'T'], W // 2, 1002, alpha=ka, dark=True)
                return c
            if i < 1668:
                # Dual-plate matte: each full plate carries its OWN dark/light ink with zero fringe!
                t = ease_in_out_cubic((i - 1624) / 44.0)
                pos = -0.08 + 1.16 * t
                edge = np.clip((pos - diag_field) * 180.0 + 0.5, 0.0, 1.0).astype(np.float32)
                c = fx.matte(dual_dark_base, dual_light_base, edge)
                # Hairline pine leading edge riding the theme wipe
                seam = np.exp(-((diag_field - pos) * 320.0) ** 2)[..., None].astype(np.float32)
                c = np.clip(c.astype(np.float32) * (1.0 - seam * 0.75) + np.array(PINE_DARK, np.float32) * (seam * 0.75), 0, 255).astype(np.uint8)
                return c
            if i < 1708:
                return dual_light_base.copy()
            # Show Crisp Paper Scratchpad cleanly!
            c = make_canvas(LIGHT_BG)
            if i < 1722:
                t = ease_out_cubic((i - 1708) / 14.0)
                plate = fx.bands(
                    p['19_clips_light_color.png'], p['21_scratchpad_light.png'], t,
                    cuts=[WIN_H // 2], order=[0.0, 0.35], axis='x', lag=0.25, blur=12, direction=-1,
                )
            else:
                plate = p['21_scratchpad_light.png']
            place_window(c, plate, win_mask)
            blit_rgba_center(c, caps['c9_light'], W / 2, 61.0)
            return c

        # ── ACT 10: Calm Dark Return (f 1764..1872) ──
        if i < 1872:
            c = make_canvas(DARK_BG)
            t = ease_out_expo(phase(i, 1764, 1786))
            place_window(c, p['01_clips_dark_compact.png'], win_mask, scale=0.985 + 0.015 * t)
            draw_caption(c, caps['c10'], i, 1770, 1872)
            return c

        # ── ACT 11: Stationary Tote Signature Lockup (f 1872..1980, 1.47s clean hold!) ──
        c = make_canvas(DARK_BG)
        t = ease_out_expo(phase(i, 1872, 1892))
        blit_rgba_center(c, icon_rgba, W / 2, 430, alpha=t, dy=(1.0 - t) * 14.0)
        blit_rgba_center(c, word_rgba, W / 2, 536, alpha=t, dy=(1.0 - t) * 10.0)
        blit_rgba_center(c, sub_rgba, W / 2, 594, alpha=ease_out_expo(phase(i, 1878, 1896)))
        blit_rgba_center(c, meta_rgba, W / 2, 646, alpha=ease_out_expo(phase(i, 1882, 1898)))
        return c

    print(f'Rendering {TOTAL_FRAMES} frames at {W}x{H} {FPS}fps -> {OUT_MP4}...')
    for i in range(TOTAL_FRAMES):
        frame_rgb = render_frame(i)
        proc.stdin.write(frame_rgb.tobytes())
        if (i + 1) % 300 == 0 or i == TOTAL_FRAMES - 1:
            print(f'  frame {i + 1}/{TOTAL_FRAMES} ({(i + 1) / FPS:.1f}s)')

    proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f'ffmpeg failed with exit code {rc}')
    size_mb = OUT_MP4.stat().st_size / (1024 * 1024)
    print(f'Done! Wrote {OUT_MP4} ({size_mb:.2f} MB)')


if __name__ == '__main__':
    main()

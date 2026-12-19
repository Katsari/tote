"""Compose and encode Tote's dedicated 9:16 vertical social cut (1080x1920, 60fps, 30s)."""
from __future__ import annotations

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
OUT_MP4 = ROOT / 'tote-launch-film-vertical.mp4'

FONT_REG = Path.home() / '.local/share/fonts/inter/Inter_28pt-Regular.ttf'
FONT_MED = Path.home() / '.local/share/fonts/inter/Inter_28pt-Medium.ttf'
FONT_SEMI = Path.home() / '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf'
FONT_MONO = Path.home() / '.local/share/fonts/JetBrainsMono-Regular.ttf'

W, H = 1080, 1920
FPS = 60
SECONDS = 33.0
TOTAL_FRAMES = int(FPS * SECONDS)  # 1980

DARK_BG = np.array([14, 17, 16], dtype=np.uint8)
DARK_LINE = (44, 54, 49)
DARK_TEXT = (238, 241, 239)
DARK_MUTED = (152, 164, 158)
PINE_DARK = (76, 154, 124)
PINE_BRIGHT = (124, 201, 171)

LIGHT_BG = np.array([241, 243, 240], dtype=np.uint8)
LIGHT_LINE = (202, 210, 205)
LIGHT_TEXT = (27, 33, 31)

# Dedicated portrait stage well inside social safe margins (Reels / TikTok / Shorts / X)
VW, VH = 1000, 960
VX = (W - VW) // 2   # 40
VY = 470
CAP_Y = 365          # crisp single/wrapped headline above the product stage
KEY_Y = 1525         # keycap prompt comfortably above bottom UI chrome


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


def build_rounded_mask_and_border(w: int, h: int, radius: int, border_rgb: tuple[int, int, int]):
    ss = 2
    m = Image.new('L', (w * ss, h * ss), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w * ss - 1, h * ss - 1], radius=radius * ss, fill=255)
    mask = np.array(m.resize((w, h), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    b = Image.new('L', (w * ss, h * ss), 0)
    ImageDraw.Draw(b).rounded_rectangle([0, 0, w * ss - 1, h * ss - 1], radius=radius * ss, outline=255, width=ss * 2)
    bmask = np.array(b.resize((w, h), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0
    return mask, bmask, np.array(border_rgb, dtype=np.float32)


def load_raw(name: str) -> np.ndarray:
    return np.array(Image.open(CAP_DIR / name).convert('RGB'), dtype=np.uint8)


def crop_to_stage(src: np.ndarray, cx_frac: float, cy_frac: float, crop_h_frac: float,
                  bg_rgb: np.ndarray) -> np.ndarray:
    """Extract a crisp portrait viewport (VW x VH) centered on (cx_frac, cy_frac) with exact aspect ratio."""
    sh, sw = src.shape[:2]
    ch = max(120, int(round(sh * crop_h_frac)))
    cw = int(round(ch * (VW / VH)))
    if cw <= sw:
        x0 = max(0, min(sw - cw, int(round(cx_frac * sw - cw / 2))))
        y0 = max(0, min(sh - ch, int(round(cy_frac * sh - ch / 2))))
        sub = src[y0:y0 + ch, x0:x0 + cw]
        return cv2.resize(sub, (VW, VH), interpolation=cv2.INTER_AREA if ch > VH else cv2.INTER_CUBIC)
    # Full-width fit with matching surface background padding top/bottom
    out = np.empty((VH, VW, 3), dtype=np.uint8)
    out[:] = bg_rgb
    nh = int(round(sh * (VW / sw)))
    resized = cv2.resize(src, (VW, nh), interpolation=cv2.INTER_AREA)
    y_off = (VH - nh) // 2
    y_src0 = max(0, -y_off)
    y_dst0 = max(0, y_off)
    copy_h = min(nh - y_src0, VH - y_dst0)
    out[y_dst0:y_dst0 + copy_h] = resized[y_src0:y_src0 + copy_h]
    return out


def composite_stage(canvas: np.ndarray, stage_rgb: np.ndarray, mask: np.ndarray,
                    bmask: np.ndarray, border_arr: np.ndarray, scale: float = 1.0, dy: float = 0.0) -> None:
    bordered = np.clip(
        stage_rgb.astype(np.float32) * (1.0 - bmask[..., None]) + border_arr * bmask[..., None], 0, 255
    ).astype(np.uint8)
    if abs(scale - 1.0) < 0.001 and abs(dy) < 0.5:
        roi = canvas[VY:VY + VH, VX:VX + VW].astype(np.float32)
        m = mask[..., None]
        canvas[VY:VY + VH, VX:VX + VW] = np.clip(roi * (1.0 - m) + bordered.astype(np.float32) * m, 0, 255).astype(np.uint8)
        return
    nw, nh = max(2, int(round(VW * scale))), max(2, int(round(VH * scale)))
    sr = cv2.resize(bordered, (nw, nh), interpolation=cv2.INTER_LINEAR)
    sm = cv2.resize(mask, (nw, nh), interpolation=cv2.INTER_LINEAR)
    x0 = int(round(W / 2 - nw / 2))
    y0 = int(round(VY + VH / 2 + dy - nh / 2))
    sx0 = max(0, -x0); sy0 = max(0, -y0)
    dx0 = max(0, x0); dy0 = max(0, y0)
    cw = min(nw - sx0, W - dx0); ch = min(nh - sy0, H - dy0)
    if cw > 0 and ch > 0:
        roi = canvas[dy0:dy0 + ch, dx0:dx0 + cw].astype(np.float32)
        m = sm[sy0:sy0 + ch, sx0:sx0 + cw, None]
        canvas[dy0:dy0 + ch, dx0:dx0 + cw] = np.clip(roi * (1.0 - m) + sr[sy0:sy0 + ch, sx0:sx0 + cw].astype(np.float32) * m, 0, 255).astype(np.uint8)


def render_text_patch(text: str, font_path: Path, size: int, color_rgb: tuple[int, int, int], max_w: int = 940) -> np.ndarray:
    """Crisp 2x supersampled centered RGBA text patch (supports explicit newline)."""
    ss = 2
    f = ImageFont.truetype(str(font_path), size * ss)
    tmp = ImageDraw.Draw(Image.new('RGBA', (16, 16)))
    lines = text.split('\n')
    line_h = int(size * ss * 1.24)
    bbs = [tmp.textbbox((0, 0), ln, font=f) for ln in lines]
    pad = 16 * ss
    pw = max(b[2] - b[0] for b in bbs) + pad * 2
    ph = line_h * len(lines) + pad * 2
    img = Image.new('RGBA', (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for idx, (ln, bb) in enumerate(zip(lines, bbs)):
        lw = bb[2] - bb[0]
        tx = (pw - lw) // 2 - bb[0]
        ty = pad + idx * line_h - bb[1]
        d.text((tx, ty), ln, font=f, fill=(*color_rgb, 255))
    out_w = max(1, pw // ss)
    out_h = max(1, ph // ss)
    if out_w > max_w:
        r = max_w / out_w
        out_w, out_h = max_w, max(1, int(round(out_h * r)))
    return np.array(img.resize((out_w, out_h), Image.Resampling.LANCZOS), dtype=np.uint8)


def blit_rgba_center(canvas: np.ndarray, rgba: np.ndarray, cx: float, cy: float, alpha: float = 1.0, dy: float = 0.0) -> None:
    if alpha <= 0.002:
        return
    h, w = rgba.shape[:2]
    x0 = int(round(cx - w / 2))
    y0 = int(round(cy - h / 2 + dy))
    sx0 = max(0, -x0); sy0 = max(0, -y0)
    dx0 = max(0, x0); dy0 = max(0, y0)
    cw = min(w - sx0, W - dx0); ch = min(h - sy0, H - dy0)
    if cw <= 0 or ch <= 0:
        return
    src = rgba[sy0:sy0 + ch, sx0:sx0 + cw]
    a = (src[..., 3:4].astype(np.float32) / 255.0) * alpha
    dst = canvas[dy0:dy0 + ch, dx0:dx0 + cw].astype(np.float32)
    canvas[dy0:dy0 + ch, dx0:dx0 + cw] = np.clip(dst * (1.0 - a) + src[..., :3].astype(np.float32) * a, 0, 255).astype(np.uint8)


def draw_keycap_pill(canvas: np.ndarray, keys: list[str], cx: int, cy: int, alpha: float = 1.0, dark: bool = True) -> None:
    if alpha <= 0.01:
        return
    f = ImageFont.truetype(str(FONT_MONO), 28)
    pad_x, gap, h = 20, 14, 52
    tmp = ImageDraw.Draw(Image.new('RGBA', (10, 10)))
    widths = [tmp.textbbox((0, 0), k, font=f)[2] + pad_x * 2 for k in keys]
    total_w = sum(widths) + gap * (len(keys) - 1)
    img = Image.new('RGBA', (total_w + 32, h + 20), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    bg = (25, 30, 28, 245) if dark else (255, 255, 255, 248)
    bd = (76, 154, 124, 220) if dark else (41, 82, 68, 220)
    fg = (238, 241, 239, 255) if dark else (27, 33, 31, 255)
    x = 16
    for k, kw in zip(keys, widths):
        d.rounded_rectangle([x, 10, x + kw, 10 + h], radius=10, fill=bg, outline=bd, width=2)
        bb = d.textbbox((0, 0), k, font=f)
        tx = x + (kw - (bb[2] - bb[0])) // 2 - bb[0]
        ty = 10 + (h - (bb[3] - bb[1])) // 2 - bb[1]
        d.text((tx, ty), k, font=f, fill=fg)
        x += kw + gap
    blit_rgba_center(canvas, np.array(img, dtype=np.uint8), cx, cy, alpha=alpha)


def draw_caption(canvas: np.ndarray, patch: np.ndarray, frame: int, start: int, end: int) -> None:
    if frame < start or frame >= end:
        return
    p_in = ease_out_expo(phase(frame, start, start + 14))
    p_out = 1.0 - ease_in_out_cubic(phase(frame, end - 9, end))
    blit_rgba_center(canvas, patch, W / 2, CAP_Y, alpha=min(p_in, p_out), dy=(1.0 - p_in) * 14.0)


def make_canvas(bg: np.ndarray) -> np.ndarray:
    c = np.empty((H, W, 3), dtype=np.uint8)
    c[:] = bg
    return c


def main() -> None:
    print('Loading real Tote captures for 9:16 vertical cut...')
    raw = {n: load_raw(n) for n in [
        '01_clips_dark_compact.png',
        '02a_search_s.png', '02b_search_sp.png', '02c_search_spr.png', '02d_search_spring.png',
        '03_preview_ts_dark.png', '04_preview_glsl_dark.png', '05_preview_link_dark.png',
        '06_preview_color_pine.png', '07_preview_color_coral.png',
        '08_preview_raw_json.png', '09_preview_redacted.png', '10_transform_palette.png',
        '11_images_gallery.png', '12_annotate_empty.png', '13_annotate_step1.png',
        '14_annotate_step2.png', '15_annotate_step3.png', '16_preview_ocr_dark.png',
        '17_scratchpad_dark.png', '18_mcp_dark.png', '18b_mcp_dark_lower.png',
        '19_clips_light_color.png', '20_clips_dark_color_twin.png', '21_scratchpad_light.png',
    ]}

    win_bg_dark = np.array([18, 21, 20], dtype=np.uint8)
    win_bg_light = np.array([247, 248, 246], dtype=np.uint8)
    mask, bmask_d, bd_d = build_rounded_mask_and_border(VW, VH, 18, DARK_LINE)
    _, bmask_l, bd_l = build_rounded_mask_and_border(VW, VH, 18, LIGHT_LINE)

    # Precompute sharp portrait-cropped stages for every shot!
    st = {
        'compact': crop_to_stage(raw['01_clips_dark_compact.png'], 0.0, 0.44, 0.96, win_bg_dark),
        'compact_full': crop_to_stage(raw['01_clips_dark_compact.png'], 0.50, 0.50, 1.80, win_bg_dark),
        's1': crop_to_stage(raw['02a_search_s.png'], 0.0, 0.38, 0.94, win_bg_dark),
        's2': crop_to_stage(raw['02b_search_sp.png'], 0.0, 0.38, 0.94, win_bg_dark),
        's3': crop_to_stage(raw['02c_search_spr.png'], 0.0, 0.38, 0.94, win_bg_dark),
        's4': crop_to_stage(raw['02d_search_spring.png'], 0.0, 0.38, 0.94, win_bg_dark),
        'ts': crop_to_stage(raw['03_preview_ts_dark.png'], 0.72, 0.44, 0.88, win_bg_dark),
        'glsl': crop_to_stage(raw['04_preview_glsl_dark.png'], 0.73, 0.42, 0.88, win_bg_dark),
        'link': crop_to_stage(raw['05_preview_link_dark.png'], 0.73, 0.44, 0.88, win_bg_dark),
        'cpine': crop_to_stage(raw['06_preview_color_pine.png'], 0.74, 0.46, 0.86, win_bg_dark),
        'ccoral': crop_to_stage(raw['07_preview_color_coral.png'], 0.74, 0.46, 0.86, win_bg_dark),
        'jraw': crop_to_stage(raw['08_preview_raw_json.png'], 0.74, 0.44, 0.86, win_bg_dark),
        'jred': crop_to_stage(raw['09_preview_redacted.png'], 0.74, 0.44, 0.86, win_bg_dark),
        'pal': crop_to_stage(raw['10_transform_palette.png'], 0.50, 0.44, 0.94, win_bg_dark),
        'gal': crop_to_stage(raw['11_images_gallery.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'ann0': crop_to_stage(raw['12_annotate_empty.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'ann1': crop_to_stage(raw['13_annotate_step1.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'ann2': crop_to_stage(raw['14_annotate_step2.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'ann3': crop_to_stage(raw['15_annotate_step3.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'ocr': crop_to_stage(raw['16_preview_ocr_dark.png'], 0.74, 0.52, 0.92, win_bg_dark),
        'pad_d': crop_to_stage(raw['17_scratchpad_dark.png'], 0.0, 0.42, 0.94, win_bg_dark),
        'mcp': crop_to_stage(raw['18_mcp_dark.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'mcp_lo': crop_to_stage(raw['18b_mcp_dark_lower.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'tw_d': crop_to_stage(raw['20_clips_dark_color_twin.png'], 0.50, 0.50, 1.80, win_bg_dark),
        'tw_l': crop_to_stage(raw['19_clips_light_color.png'], 0.50, 0.50, 1.80, win_bg_light),
        'pad_l': crop_to_stage(raw['21_scratchpad_light.png'], 0.0, 0.42, 0.94, win_bg_light),
    }

    # Redaction advancing matte field on the portrait JSON stage
    yy, xx = np.indices((VH, VW), dtype=np.float32)
    red_order = np.clip((xx / VW) * 0.85 + (yy / VH) * 0.15, 0.0, 1.0)
    red_front = fx.Front(red_order, cell=11, jitter=0.055, seed=11)

    caps = {
        'c1': render_text_patch('Everything you copy.', FONT_MED, 56, DARK_TEXT),
        'c2': render_text_patch('Find it right under\nyour cursor.', FONT_MED, 52, DARK_TEXT),
        'c3': render_text_patch('Code, colors, and links.', FONT_MED, 54, DARK_TEXT),
        'c4': render_text_patch('Check contrast\nas you paste.', FONT_MED, 52, DARK_TEXT),
        'c5': render_text_patch('Mask secrets before\nyou paste.', FONT_MED, 52, DARK_TEXT),
        'c6': render_text_patch('Mark it up. No extra app.', FONT_MED, 52, DARK_TEXT),
        'c7': render_text_patch('Search text inside images.', FONT_MED, 52, DARK_TEXT),
        'c8': render_text_patch('Share only what\nyou pick.', FONT_MED, 52, DARK_TEXT),
        'c9_d': render_text_patch('Dark slate or crisp paper.', FONT_MED, 52, DARK_TEXT),
        'c9_l': render_text_patch('Dark slate or crisp paper.', FONT_MED, 52, LIGHT_TEXT),
        'c10': render_text_patch('Local-first. Zero cloud.', FONT_MED, 54, DARK_TEXT),
    }

    icon_rgba = np.array(Image.open(ICON_PATH).convert('RGBA').resize((136, 136), Image.Resampling.LANCZOS), dtype=np.uint8)
    word_rgba = render_text_patch('Tote', FONT_SEMI, 88, DARK_TEXT)
    sub_rgba = render_text_patch('Clipboard manager, scratchpad,\nand MCP bridge', FONT_REG, 30, DARK_MUTED)
    meta_rgba = render_text_patch('Linux and macOS   Optional BYOK AI', FONT_MONO, 20, PINE_BRIGHT)

    # Pre-build stacked vertical lifted cards for Act 5's portrait redaction beat
    def make_v_card(img_name: str, border_rgba: tuple[int, int, int, int]) -> np.ndarray:
        crop = Image.open(CAP_DIR / img_name).convert('RGB').crop((1004, 270, 1988, 660))
        tw = 880
        th = int(round(crop.height * (tw / crop.width)))
        crop = crop.resize((tw, th), Image.Resampling.LANCZOS)
        pad = 24
        cv_img = Image.new('RGBA', (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
        sh = Image.new('RGBA', (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle([pad, pad + 8, pad + tw, pad + th + 8], radius=16, fill=(0, 0, 0, 125))
        cv_img = Image.alpha_composite(cv_img, Image.fromarray(cv2.GaussianBlur(np.array(sh, dtype=np.uint8), (0, 0), 12)))
        mk = Image.new('L', (tw, th), 0)
        ImageDraw.Draw(mk).rounded_rectangle([0, 0, tw - 1, th - 1], radius=16, fill=255)
        cv_img.paste(crop.convert('RGBA'), (pad, pad), mk)
        ImageDraw.Draw(cv_img).rounded_rectangle([pad, pad, pad + tw - 1, pad + th - 1], radius=16, outline=border_rgba, width=2)
        return np.array(cv_img, dtype=np.uint8)

    def draw_v_arrow(canvas: np.ndarray, y0: float, y1: float, progress: float) -> None:
        if progress <= 0.04:
            return
        ov = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(ov)
        ye = y0 + (y1 - y0) * progress
        # Split cleanly around the CTRL + R keycap pill (y=932..988)
        y = y0
        while y < ye - 6:
            y_end = min(ye, y + 10)
            if not (y_end > 930 and y < 990):
                d.line([(W // 2, y), (W // 2, y_end)], fill=(76, 154, 124, 240), width=3)
            y += 18
        if progress > 0.72:
            d.polygon([(W // 2, ye + 6), (W // 2 - 8, ye - 6), (W // 2 + 8, ye - 6)], fill=(76, 154, 124, 240))
        arr = np.array(ov, dtype=np.uint8)
        a = arr[..., 3:4].astype(np.float32) / 255.0
        m = a[..., 0] > 0.002
        canvas[m] = np.clip(canvas[m].astype(np.float32) * (1.0 - a[m]) + arr[m, :3].astype(np.float32) * a[m], 0, 255).astype(np.uint8)

    def draw_v_bundle_pill(canvas: np.ndarray, cx: int, cy: int, progress: float, alpha: float = 1.0) -> None:
        if alpha <= 0.01:
            return
        tw, th = 340, 54
        img = Image.new('RGBA', (tw, th), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([2, 2, tw - 3, th - 3], radius=12, fill=(25, 30, 28, 240), outline=(58, 71, 65, 220), width=2)
        fn = ImageFont.truetype(str(FONT_MONO), 19)
        fl = ImageFont.truetype(str(FONT_MED), 18)
        xp = 24
        for idx, lbl in enumerate(['1', '2', '3']):
            act = progress >= idx * 0.22
            d.rounded_rectangle([xp, 12, xp + 30, 42], radius=6, fill=(76, 154, 124, 255) if act else (38, 47, 43, 255))
            bb = d.textbbox((0, 0), lbl, font=fn)
            d.text((xp + (30 - (bb[2] - bb[0])) // 2 - bb[0], 12 + (30 - (bb[3] - bb[1])) // 2 - bb[1]),
                   lbl, font=fn, fill=(18, 21, 20, 255) if act else (152, 164, 158, 255))
            xp += 40
        d.line([(xp + 4, 27), (xp + 38, 27)], fill=(76, 154, 124, 230), width=2)
        d.polygon([(xp + 46, 27), (xp + 36, 21), (xp + 36, 33)], fill=(76, 154, 124, 230))
        mx = xp + 58
        d.rounded_rectangle([mx, 11, tw - 18, 43], radius=7, fill=(27, 47, 39, 255), outline=(76, 154, 124, 210), width=1)
        t_lbl = 'MCP Bundle'
        bb = d.textbbox((0, 0), t_lbl, font=fl)
        d.text((mx + ((tw - 18 - mx) - (bb[2] - bb[0])) // 2 - bb[0], 11 + (32 - (bb[3] - bb[1])) // 2 - bb[1]),
               t_lbl, font=fl, fill=(124, 201, 171, 255))
        blit_rgba_center(canvas, np.array(img, dtype=np.uint8), cx, cy, alpha=alpha)

    v_raw_card = make_v_card('08_preview_raw_json.png', (58, 71, 65, 235))
    v_red_card = make_v_card('09_preview_redacted.png', (76, 154, 124, 230))
    v_lift_end = make_canvas(DARK_BG)
    blit_rgba_center(v_lift_end, v_raw_card, W // 2, 700)
    draw_v_arrow(v_lift_end, 895, 1025, 1.0)
    draw_keycap_pill(v_lift_end, ['CTRL', 'R'], W // 2, 960, alpha=1.0, dark=True)
    blit_rgba_center(v_lift_end, v_red_card, W // 2, 1230)

    # Full dual-plate portrait canvases for Dark -> Light switch
    dual_d = make_canvas(DARK_BG)
    composite_stage(dual_d, st['tw_d'], mask, bmask_d, bd_d)
    blit_rgba_center(dual_d, caps['c9_d'], W / 2, CAP_Y)

    dual_l = make_canvas(LIGHT_BG)
    composite_stage(dual_l, st['tw_l'], mask, bmask_l, bd_l)
    blit_rgba_center(dual_l, caps['c9_l'], W / 2, CAP_Y)

    fy, fx_g = np.indices((H, W), dtype=np.float32)
    diag_field = (fx_g / W) * 0.48 + (fy / H) * 0.52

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
        if i < 126:
            c = make_canvas(DARK_BG)
            if i < 16:
                t = ease_out_expo(i / 15.0)
                composite_stage(c, st['compact'], mask, bmask_d, bd_d, scale=0.94 + 0.06 * t, dy=(1.0 - t) * 20.0)
                half_h = int((VH * 0.5 + 24) * t)
                mid_y = VY + VH // 2
                out = make_canvas(DARK_BG)
                out[max(0, mid_y - half_h):min(H, mid_y + half_h)] = c[max(0, mid_y - half_h):min(H, mid_y + half_h)]
                sw = int(VW * ease_out_cubic(min(1.0, (i + 2) / 10.0)))
                sx0 = (W - sw) // 2
                for y_line in (max(0, mid_y - half_h), min(H - 1, mid_y + half_h)):
                    out[y_line:min(H, y_line + 2), sx0:sx0 + sw] = PINE_DARK
                c = out
            else:
                composite_stage(c, st['compact'], mask, bmask_d, bd_d)
            draw_caption(c, caps['c1'], i, 12, 126)
            return c

        if i < 252:
            c = make_canvas(DARK_BG)
            if i < 138:
                plate = st['compact']
            elif i < 146:
                plate = st['s1']
            elif i < 154:
                plate = st['s2']
            elif i < 163:
                plate = st['s3']
            elif i < 184:
                plate = st['s4']
            elif i < 196:
                plate = fx.bands(st['s4'], st['ts'], ease_out_expo((i - 184) / 12.0),
                                 cuts=[VW // 2], order=[1.0, 0.0], axis='y', lag=0.15, blur=12, direction=-1)
            else:
                plate = st['ts']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            draw_caption(c, caps['c2'], i, 128, 252)
            return c

        if i < 372:
            c = make_canvas(DARK_BG)
            if i < 268:
                plate = fx.bands(st['ts'], st['glsl'], ease_out_cubic((i - 252) / 16.0),
                                 cuts=[VH // 3, 2 * VH // 3], order=[0.0, 0.45, 0.9], axis='x', lag=0.35, blur=16, direction=-1)
            elif i < 296:
                plate = st['glsl']
            elif i < 312:
                plate = fx.bands(st['glsl'], st['link'], ease_out_cubic((i - 296) / 16.0),
                                 cuts=[VH // 3, 2 * VH // 3], order=[0.8, 0.35, 0.0], axis='x', lag=0.35, blur=16, direction=1)
            elif i < 336:
                plate = st['link']
            elif i < 352:
                plate = fx.bands(st['link'], st['cpine'], ease_out_cubic((i - 336) / 16.0),
                                 cuts=[VH // 2], order=[0.0, 0.5], axis='x', lag=0.3, blur=14, direction=-1)
            else:
                plate = st['cpine']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            draw_caption(c, caps['c3'], i, 256, 372)
            return c

        if i < 486:
            c = make_canvas(DARK_BG)
            if i < 412:
                plate = st['cpine']
            elif i < 424:
                t = ease_out_cubic((i - 412) / 12.0)
                ramp = np.clip((t - np.linspace(0, 1, VW, dtype=np.float32)[None, :]) * 6.0 + 0.5, 0.0, 1.0)
                plate = fx.matte(st['cpine'], st['ccoral'], np.broadcast_to(ramp, (VH, VW)))
            else:
                plate = st['ccoral']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            draw_caption(c, caps['c4'], i, 376, 486)
            return c

        if i < 756:
            c = make_canvas(DARK_BG)
            if i < 576:
                pl = ease_out_expo(phase(i, 486, 504))
                blit_rgba_center(c, v_raw_card, W // 2, 700, alpha=pl, dy=(1.0 - pl) * 28.0)
                if i >= 502:
                    ap = ease_in_out_cubic(phase(i, 502, 524))
                    draw_v_arrow(c, 895, 1025, ap)
                    draw_keycap_pill(c, ['CTRL', 'R'], W // 2, 960, alpha=ease_out_expo(phase(i, 504, 514)), dark=True)
                if i >= 520:
                    pr = ease_out_expo(phase(i, 520, 538))
                    blit_rgba_center(c, v_red_card, W // 2, 1230, alpha=pr, dy=(1.0 - pr) * 24.0)
                draw_caption(c, caps['c5'], i, 492, 756)
                return c
            if i < 592:
                full_j = make_canvas(DARK_BG)
                composite_stage(full_j, st['jraw'], mask, bmask_d, bd_d)
                c = fx.bands(v_lift_end, full_j, ease_out_cubic((i - 576) / 16.0),
                             cuts=[H // 2], order=[0.0, 0.35], axis='x', lag=0.2, blur=14, direction=-1)
                draw_caption(c, caps['c5'], i, 492, 756)
                return c
            if i < 632:
                t = ease_in_out_cubic((i - 592) / 40.0)
                cov, rim = red_front.at(t, softness=0.03, width=0.04)
                plate = fx.spill(fx.matte(st['jraw'], st['jred'], cov), rim, PINE_DARK, radius=20, gain=0.45)
            elif i < 686:
                plate = st['jred']
            elif i < 698:
                t = ease_out_expo((i - 686) / 12.0)
                plate = fx.matte(st['jred'], st['pal'], np.full((VH, VW), t, dtype=np.float32))
            else:
                plate = st['pal']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            draw_caption(c, caps['c5'], i, 492, 756)
            return c

        if i < 1056:
            c = make_canvas(DARK_BG)
            if i < 844:
                plate = st['gal']
            elif i < 862:
                plate = fx.coarse_cut(st['gal'], st['ann0'], (i - 844) / 17.0, origin=(VW // 2, VH // 2), cell=38, peak=7 / 17.0)
            elif i < 886:
                plate = st['ann0']
            elif i < 928:
                plate = st['ann1']
            elif i < 974:
                plate = st['ann2']
            else:
                plate = st['ann3']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            if 810 <= i < 874:
                ka = min(ease_out_expo(phase(i, 810, 822)), 1.0 - ease_in_out_cubic(phase(i, 858, 874)))
                draw_keycap_pill(c, ['CTRL', 'E'], W // 2, KEY_Y, alpha=ka, dark=True)
            draw_caption(c, caps['c6'], i, 762, 1056)
            return c

        if i < 1212:
            c = make_canvas(DARK_BG)
            if i < 1070:
                plate = fx.bands(st['ann3'], st['ocr'], ease_out_cubic((i - 1056) / 14.0),
                                 cuts=[VW // 2], order=[0.0, 0.35], axis='y', lag=0.25, blur=12, direction=-1)
            else:
                plate = st['ocr']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            draw_caption(c, caps['c7'], i, 1062, 1212)
            return c

        if i < 1542:
            c = make_canvas(DARK_BG)
            if i < 1226:
                plate = fx.bands(st['ocr'], st['pad_d'], ease_out_cubic((i - 1212) / 14.0),
                                 cuts=[VH // 2], order=[0.0, 0.4], axis='x', lag=0.25, blur=14, direction=-1)
            elif i < 1314:
                plate = st['pad_d']
            elif i < 1330:
                plate = fx.bands(st['pad_d'], st['mcp'], ease_out_cubic((i - 1314) / 16.0),
                                 cuts=[VH // 3, 2 * VH // 3], order=[0.0, 0.4, 0.85], axis='x', lag=0.3, blur=16, direction=-1)
            elif i < 1434:
                plate = st['mcp']
            elif i < 1458:
                plate = fx.bands(st['mcp'], st['mcp_lo'], ease_in_out_cubic((i - 1434) / 24.0),
                                 cuts=[VW // 2], order=[0.0, 0.0], axis='y', lag=0.0, blur=10, direction=-1)
            else:
                plate = st['mcp_lo']
            composite_stage(c, plate, mask, bmask_d, bd_d)
            if 1326 <= i < 1434:
                ba = min(ease_out_expo(phase(i, 1326, 1340)), 1.0 - ease_in_out_cubic(phase(i, 1418, 1434)))
                bp = ease_out_cubic(phase(i, 1334, 1378))
                draw_v_bundle_pill(c, W // 2, KEY_Y, progress=bp, alpha=ba)
            draw_caption(c, caps['c8'], i, 1218, 1542)
            return c

        if i < 1764:
            if i < 1560:
                c = make_canvas(DARK_BG)
                t = ease_out_cubic((i - 1542) / 18.0)
                plate = fx.bands(st['mcp_lo'], st['tw_d'], t,
                                 cuts=[VH // 3, 2 * VH // 3], order=[0.75, 0.35, 0.0], axis='x', lag=0.3, blur=16, direction=1)
                composite_stage(c, plate, mask, bmask_d, bd_d)
                if i < 1551:
                    blit_rgba_center(c, caps['c8'], W / 2, CAP_Y, alpha=1.0 - ease_in_out_cubic(phase(i, 1542, 1551)))
                else:
                    p_in = ease_out_expo(phase(i, 1551, 1560))
                    blit_rgba_center(c, caps['c9_d'], W / 2, CAP_Y, alpha=p_in, dy=(1.0 - p_in) * 10.0)
                return c
            if i < 1624:
                c = dual_d.copy()
                if 1600 <= i:
                    draw_keycap_pill(c, ['CTRL', 'SHIFT', 'T'], W // 2, KEY_Y, alpha=ease_out_expo(phase(i, 1600, 1612)), dark=True)
                return c
            if i < 1668:
                t = ease_in_out_cubic((i - 1624) / 44.0)
                pos = -0.06 + 1.12 * t
                edge = np.clip((pos - diag_field) * 180.0 + 0.5, 0.0, 1.0).astype(np.float32)
                c = fx.matte(dual_d, dual_l, edge)
                seam = np.exp(-((diag_field - pos) * 320.0) ** 2)[..., None].astype(np.float32)
                return np.clip(c.astype(np.float32) * (1.0 - seam * 0.72) + np.array(PINE_DARK, np.float32) * (seam * 0.72), 0, 255).astype(np.uint8)
            if i < 1708:
                return dual_l.copy()
            c = make_canvas(LIGHT_BG)
            if i < 1722:
                plate = fx.bands(st['tw_l'], st['pad_l'], ease_out_cubic((i - 1708) / 14.0),
                                 cuts=[VH // 2], order=[0.0, 0.35], axis='x', lag=0.25, blur=12, direction=-1)
            else:
                plate = st['pad_l']
            composite_stage(c, plate, mask, bmask_l, bd_l)
            blit_rgba_center(c, caps['c9_l'], W / 2, CAP_Y)
            return c

        if i < 1872:
            c = make_canvas(DARK_BG)
            t = ease_out_expo(phase(i, 1764, 1786))
            composite_stage(c, st['compact_full'], mask, bmask_d, bd_d, scale=0.98 + 0.02 * t)
            draw_caption(c, caps['c10'], i, 1770, 1872)
            return c

        c = make_canvas(DARK_BG)
        t = ease_out_expo(phase(i, 1872, 1892))
        blit_rgba_center(c, icon_rgba, W / 2, 790, alpha=t, dy=(1.0 - t) * 16.0)
        blit_rgba_center(c, word_rgba, W / 2, 920, alpha=t, dy=(1.0 - t) * 12.0)
        blit_rgba_center(c, sub_rgba, W / 2, 1020, alpha=ease_out_expo(phase(i, 1878, 1896)))
        blit_rgba_center(c, meta_rgba, W / 2, 1110, alpha=ease_out_expo(phase(i, 1882, 1898)))
        return c

    print(f'Rendering {TOTAL_FRAMES} vertical frames at {W}x{H} {FPS}fps -> {OUT_MP4}...')
    for i in range(TOTAL_FRAMES):
        proc.stdin.write(render_frame(i).tobytes())
        if (i + 1) % 300 == 0 or i == TOTAL_FRAMES - 1:
            print(f'  frame {i + 1}/{TOTAL_FRAMES} ({(i + 1) / FPS:.1f}s)')

    proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f'ffmpeg failed with exit code {rc}')
    print(f'Done! Wrote {OUT_MP4} ({OUT_MP4.stat().st_size / (1024 * 1024):.2f} MB)')


if __name__ == '__main__':
    main()

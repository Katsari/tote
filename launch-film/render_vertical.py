"""Compose and encode Tote v0.4.0's 28s 9:16 vertical social cut (1080x1920 @ 60fps)."""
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
AUDIO_PATH = ROOT / 'audio' / 'master.wav'
OUT_MP4 = ROOT / 'tote-launch-film-vertical.mp4'

FONT_REG = Path.home() / '.local/share/fonts/inter/Inter_28pt-Regular.ttf'
FONT_MED = Path.home() / '.local/share/fonts/inter/Inter_28pt-Medium.ttf'
FONT_SEMI = Path.home() / '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf'
FONT_MONO = Path.home() / '.local/share/fonts/JetBrainsMono-Regular.ttf'

W, H = 1080, 1920
FPS = 60
SECONDS = 40.0
TOTAL_FRAMES = int(FPS * SECONDS)  # 2400

DARK_BG = np.array([14, 15, 18], dtype=np.uint8)
DARK_LINE = (44, 49, 56)
DARK_TEXT = (240, 241, 242)
DARK_MUTED = (147, 153, 162)
MAUVE_DARK = (169, 133, 230)
MAUVE_BRIGHT = (203, 176, 247)
MAUVE_SOFT = (38, 29, 54)

LIGHT_BG = np.array([239, 240, 238], dtype=np.uint8)
LIGHT_LINE = (200, 204, 208)
LIGHT_TEXT = (24, 25, 27)

# Vertical stage card (980x1100 portrait viewport into the real 2000x1240 HiDPI capture!)
CARD_W, CARD_H = 980, 1100
CARD_X = (W - CARD_W) // 2  # 50
CARD_Y = 470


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


def load_portrait_plate(name: str, border_rgb: tuple[int, int, int], crop_x: float = 0.5, fit: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """Crop or fit the 2000x1240 2x HiDPI capture cleanly for 980x1100 portrait readability."""
    img = Image.open(CAP_DIR / name).convert('RGB')
    arr = np.array(img, dtype=np.uint8)
    ih, iw = arr.shape[:2]

    if fit:
        # Fit full width with matching dark/light top+bottom padding so full annotator/gallery is readable
        target_h = int(round(CARD_W * ih / iw))
        resized = cv2.resize(arr, (CARD_W, target_h), interpolation=cv2.INTER_AREA)
        bg_sample = arr[4, 4]
        out = np.full((CARD_H, CARD_W, 3), bg_sample, dtype=np.uint8)
        y0 = (CARD_H - target_h) // 2
        out[y0:y0 + target_h] = resized
    else:
        # High-resolution focal crop preserving 100% crisp text legibility on phone screens!
        src_w = int(round(ih * (CARD_W / CARD_H)))
        src_w = min(iw, src_w)
        x0 = int(round((iw - src_w) * crop_x))
        x0 = max(0, min(iw - src_w, x0))
        crop = arr[:, x0:x0 + src_w]
        out = cv2.resize(crop, (CARD_W, CARD_H), interpolation=cv2.INTER_AREA)

    scale = 2
    mask_hi = Image.new('L', (CARD_W * scale, CARD_H * scale), 0)
    ImageDraw.Draw(mask_hi).rounded_rectangle([0, 0, CARD_W * scale - 1, CARD_H * scale - 1], radius=16 * scale, fill=255)
    mask = np.array(mask_hi.resize((CARD_W, CARD_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    b_hi = Image.new('L', (CARD_W * scale, CARD_H * scale), 0)
    ImageDraw.Draw(b_hi).rounded_rectangle([0, 0, CARD_W * scale - 1, CARD_H * scale - 1], radius=16 * scale, outline=255, width=scale * 2)
    bmask = np.array(b_hi.resize((CARD_W, CARD_H), Image.Resampling.LANCZOS), dtype=np.float32) / 255.0

    f_out = out.astype(np.float32)
    border_arr = np.array(border_rgb, dtype=np.float32)
    f_out = f_out * (1.0 - bmask[..., None]) + border_arr * bmask[..., None]
    return np.clip(f_out, 0, 255).astype(np.uint8), mask


def render_multiline_patch(lines: list[str], font_path: Path, size: int, color_rgb: tuple[int, int, int], line_gap: int = 12) -> np.ndarray:
    ss = 2
    f = ImageFont.truetype(str(font_path), size * ss)
    tmp = ImageDraw.Draw(Image.new('RGBA', (16, 16)))
    boxes = [tmp.textbbox((0, 0), ln, font=f) for ln in lines]
    widths = [b[2] - b[0] for b in boxes]
    heights = [b[3] - b[1] for b in boxes]
    pad = 16 * ss
    pw = max(widths) + pad * 2
    ph = sum(heights) + line_gap * ss * max(0, len(lines) - 1) + pad * 2
    img = Image.new('RGBA', (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    y = pad
    for ln, b, w, h in zip(lines, boxes, widths, heights):
        x = (pw - w) // 2 - b[0]
        d.text((x, y - b[1]), ln, font=f, fill=(*color_rgb, 255))
        y += h + line_gap * ss
    return np.array(img.resize((max(1, pw // ss), max(1, ph // ss)), Image.Resampling.LANCZOS), dtype=np.uint8)


def render_tote_mark_rgba(size: int, mauve_dx: float = 0.0, mauve_dy: float = 0.0) -> np.ndarray:
    ss = 4
    pad = 36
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


def place_card(canvas: np.ndarray, plate: np.ndarray, mask: np.ndarray, alpha: float = 1.0) -> None:
    if alpha <= 0.002:
        return
    a = mask[..., None] * alpha
    dst = canvas[CARD_Y:CARD_Y + CARD_H, CARD_X:CARD_X + CARD_W].astype(np.float32)
    src = plate.astype(np.float32)
    canvas[CARD_Y:CARD_Y + CARD_H, CARD_X:CARD_X + CARD_W] = np.clip(dst * (1.0 - a) + src * a, 0, 255).astype(np.uint8)


def main() -> None:
    print('Loading portrait plates for 9:16 vertical cut...')
    specs = {
        '01_clips_dark_compact.png': (0.0, False, DARK_LINE),
        '03_preview_ts_dark.png': (1.0, False, DARK_LINE),
        '04_preview_file_dark.png': (1.0, False, DARK_LINE),
        '05_preview_md_dark.png': (1.0, False, DARK_LINE),
        '06_preview_color_terracotta.png': (1.0, False, DARK_LINE),
        '07_preview_color_mauve.png': (1.0, False, DARK_LINE),
        '08_preview_raw_json.png': (1.0, False, DARK_LINE),
        '09_preview_redacted.png': (1.0, False, DARK_LINE),
        '10_transform_palette.png': (0.5, False, DARK_LINE),
        '11_images_gallery.png': (0.5, True, DARK_LINE),
        '12_annotate_empty.png': (0.5, True, DARK_LINE),
        '13_annotate_step1.png': (0.5, True, DARK_LINE),
        '14_annotate_step2.png': (0.5, True, DARK_LINE),
        '15_annotate_step3.png': (0.5, True, DARK_LINE),
        '16_preview_ocr_dark.png': (1.0, False, DARK_LINE),
        '17a_bundle_select.png': (0.0, False, DARK_LINE),
        '17b_bundle_created_preview.png': (1.0, False, DARK_LINE),
        '17c_bundle_created_lower.png': (1.0, False, DARK_LINE),
        '18_mcp_dark.png': (0.0, False, DARK_LINE),
        '18b_mcp_dark_lower.png': (0.0, False, DARK_LINE),
        '19_clips_dark_twin.png': (0.0, False, DARK_LINE),
        '20_clips_light_twin.png': (0.0, False, LIGHT_LINE),
    }
    plates = {}
    card_mask = None
    for f, (cx, fit, border) in specs.items():
        p, m = load_portrait_plate(f, border, crop_x=cx, fit=fit)
        plates[f] = p
        card_mask = m

    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    rad = np.sqrt(((xx - W * 0.5) / (W * 0.85)) ** 2 + ((yy - H * 0.14) / (H * 0.5)) ** 2)
    glow = np.clip(1.0 - rad, 0.0, 1.0) ** 2.1
    bg_dark = np.zeros((H, W, 3), dtype=np.uint8)
    bg_dark[..., 0] = np.clip(14 + glow * 18, 0, 255).astype(np.uint8)
    bg_dark[..., 1] = np.clip(15 + glow * 11, 0, 255).astype(np.uint8)
    bg_dark[..., 2] = np.clip(18 + glow * 28, 0, 255).astype(np.uint8)
    bg_light = np.full((H, W, 3), LIGHT_BG, dtype=np.uint8)

    # Advancing matte for Beat 3 redaction
    ox = np.linspace(0.0, 1.0, CARD_W, dtype=np.float32)[None, :]
    oy = np.linspace(0.0, 0.14, CARD_H, dtype=np.float32)[:, None]
    order_field = np.clip(ox + oy * 0.3, 0.0, 1.0)
    redact_front = fx.Front(order_field)

    line_specs = [
        (0, 204, ['Carry everything', 'you copy.']),
        (204, 612, ['Files, code,', 'colors, notes.']),
        (612, 984, ['Clean and redact', 'before you paste.']),
        (984, 1428, ['Mark up screenshots.', 'Search inside them.']),
        (1428, 1812, ['Bundle clips', 'into one prompt.']),
        (1812, 2064, ['Share only', 'what you pick.']),
        (2064, 2244, ['Dark graphite.', 'Archival paper.']),
    ]
    text_dark = {tuple(lines): render_multiline_patch(lines, FONT_MED, 58, DARK_TEXT) for _, _, lines in line_specs}
    text_light = render_multiline_patch(['Dark graphite.', 'Archival paper.'], FONT_MED, 58, LIGHT_TEXT)

    brand_title = render_multiline_patch(['Tote'], FONT_SEMI, 94, DARK_TEXT)
    brand_sub = render_multiline_patch(['Local-first clipboard,', 'annotator, and MCP bridge'], FONT_REG, 34, DARK_MUTED)
    brand_meta = render_multiline_patch(['Linux and macOS, zero cloud'], FONT_MONO, 24, MAUVE_BRIGHT)
    mark_static = render_tote_mark_rgba(144, 0.0, 0.0)
    footer_tag = render_multiline_patch(['Tote'], FONT_SEMI, 28, DARK_MUTED)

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

    band_cuts = [220, 460, 720, 920]
    band_order = [0.35, 0.0, 0.25, 0.55, 0.85]

    for f in range(TOTAL_FRAMES):
        canvas = bg_dark.copy()

        if f < 204:
            if f < 48:
                seam_p = ease_out_cubic(phase(f, 8, 48))
                sh = int(CARD_H * seam_p)
                sy0 = CARD_Y + (CARD_H - sh) // 2
                sx = W // 2
                canvas[sy0:sy0 + sh, sx - 3:sx + 3] = MAUVE_DARK
                rim = np.zeros((H, W), dtype=np.float32)
                rim[sy0:sy0 + sh, sx - 3:sx + 3] = 1.0
                canvas = fx.spill(canvas, rim, MAUVE_DARK, radius=30, gain=0.7 * seam_p)
            else:
                t_open = ease_out_expo(phase(f, 48, 80))
                empty_c = np.full((CARD_H, CARD_W, 3), DARK_BG, dtype=np.uint8)
                opened = fx.split(empty_c, plates['01_clips_dark_compact.png'], t_open, pivot=0.5, axis='x', bend=0.14, roll=0.10)
                place_card(canvas, opened, card_mask)

        elif f < 612:
            if f < 312:
                t = ease_in_out_cubic(phase(f, 204, 230))
                c = fx.bands(plates['01_clips_dark_compact.png'], plates['03_preview_ts_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.35, blur=20, direction=-1)
            elif f < 420:
                t = ease_in_out_cubic(phase(f, 312, 338))
                c = fx.bands(plates['03_preview_ts_dark.png'], plates['04_preview_file_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.35, blur=20, direction=1)
            elif f < 522:
                t = ease_in_out_cubic(phase(f, 420, 444))
                c = fx.bands(plates['04_preview_file_dark.png'], plates['05_preview_md_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=-1)
            else:
                c = plates['06_preview_color_terracotta.png'] if f < 562 else plates['07_preview_color_mauve.png']
            place_card(canvas, c, card_mask)

        elif f < 984:
            if f < 720:
                t = ease_out_expo(phase(f, 612, 634))
                c = fx.matte(plates['07_preview_color_mauve.png'], plates['10_transform_palette.png'], np.full((CARD_H, CARD_W), t, dtype=np.float32))
            elif f < 804:
                t = ease_in_out_cubic(phase(f, 720, 742))
                c = fx.bands(plates['10_transform_palette.png'], plates['08_preview_raw_json.png'], t, cuts=band_cuts, order=band_order, lag=0.3, blur=18, direction=-1)
            else:
                t_m = ease_in_out_cubic(phase(f, 806, 876))
                cov, rim = redact_front.at(t_m, width=0.06)
                c = fx.matte(plates['08_preview_raw_json.png'], plates['09_preview_redacted.png'], cov)
                if 0.01 < t_m < 0.99:
                    c = fx.spill(c, rim, MAUVE_DARK, radius=32, gain=0.8)
            place_card(canvas, c, card_mask)

        elif f < 1428:
            if f < 1104:
                t = ease_in_out_cubic(phase(f, 984, 1008))
                c = fx.bands(plates['09_preview_redacted.png'], plates['11_images_gallery.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=1)
            elif f < 1128:
                u = phase(f, 1104, 1128)
                c = fx.coarse_cut(plates['11_images_gallery.png'], plates['12_annotate_empty.png'], u, origin=(CARD_W // 2, CARD_H // 2), cell=40, peak=0.45)
            elif f < 1160:
                c = plates['12_annotate_empty.png']
            elif f < 1212:
                c = plates['13_annotate_step1.png']
            elif f < 1262:
                c = plates['14_annotate_step2.png']
            elif f < 1314:
                c = plates['15_annotate_step3.png']
            else:
                t = ease_in_out_cubic(phase(f, 1314, 1336))
                c = fx.bands(plates['15_annotate_step3.png'], plates['16_preview_ocr_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.3, blur=18, direction=-1)
            place_card(canvas, c, card_mask)

        elif f < 1812:
            if f < 1560:
                t = ease_in_out_cubic(phase(f, 1428, 1450))
                c = fx.bands(plates['16_preview_ocr_dark.png'], plates['17a_bundle_select.png'], t, cuts=band_cuts, order=band_order, lag=0.28, blur=16, direction=1)
            elif f < 1692:
                t = ease_out_expo(phase(f, 1560, 1582))
                c = fx.matte(plates['17a_bundle_select.png'], plates['17b_bundle_created_preview.png'], np.full((CARD_H, CARD_W), t, dtype=np.float32))
            else:
                t = ease_in_out_cubic(phase(f, 1692, 1736))
                cut_y = int(CARD_H * (1.0 - t))
                c = np.empty_like(plates['17b_bundle_created_preview.png'])
                if cut_y > 0:
                    c[:cut_y] = plates['17b_bundle_created_preview.png'][CARD_H - cut_y:]
                if cut_y < CARD_H:
                    c[cut_y:] = plates['17c_bundle_created_lower.png'][:CARD_H - cut_y]
            place_card(canvas, c, card_mask)

        elif f < 2064:
            if f < 1932:
                t = ease_in_out_cubic(phase(f, 1812, 1836))
                c = fx.bands(plates['17c_bundle_created_lower.png'], plates['18_mcp_dark.png'], t, cuts=band_cuts, order=band_order, lag=0.32, blur=18, direction=1)
            else:
                t = ease_in_out_cubic(phase(f, 1932, 1978))
                cut_y = int(CARD_H * (1.0 - t))
                c = np.empty_like(plates['18_mcp_dark.png'])
                if cut_y > 0:
                    c[:cut_y] = plates['18_mcp_dark.png'][CARD_H - cut_y:]
                if cut_y < CARD_H:
                    c[cut_y:] = plates['18b_mcp_dark_lower.png'][:CARD_H - cut_y]
            place_card(canvas, c, card_mask)

        elif f < 2244:
            if f < 2096:
                t = ease_in_out_cubic(phase(f, 2064, 2086))
                c = fx.bands(plates['18b_mcp_dark_lower.png'], plates['19_clips_dark_twin.png'], t, cuts=band_cuts, order=band_order, lag=0.30, blur=18, direction=-1)
                place_card(canvas, c, card_mask)
            else:
                w_p = ease_in_out_cubic(phase(f, 2096, 2140)) if f < 2184 else 1.0 - ease_in_out_cubic(phase(f, 2184, 2226))
                diag = (xx / W * 0.65 + yy / H * 0.35)
                edge = w_p * 1.12 - 0.06
                light_mask = np.clip((edge - diag) / 0.012 + 0.5, 0.0, 1.0)
                dark_frame = bg_dark.copy()
                place_card(dark_frame, plates['19_clips_dark_twin.png'], card_mask)
                light_frame = bg_light.copy()
                place_card(light_frame, plates['20_clips_light_twin.png'], card_mask)
                canvas = fx.matte(dark_frame, light_frame, light_mask)
                if 0.02 < w_p < 0.98:
                    line_m = np.exp(-((diag - edge) / 0.0025) ** 2).astype(np.float32)
                    canvas = fx.matte(canvas, np.full((H, W, 3), MAUVE_DARK, dtype=np.uint8), line_m * 0.9)

        else:
            if f < 2266:
                t_out = ease_in_out_cubic(phase(f, 2244, 2266))
                place_card(canvas, plates['19_clips_dark_twin.png'], card_mask, alpha=1.0 - t_out)
            t_in = ease_out_expo(phase(f, 2258, 2296))
            t_pill = ease_out_expo(phase(f, 2266, 2304))
            if t_in > 0.001:
                mark_rgba = render_tote_mark_rgba(144, (1.0 - t_pill) * 38.0, (1.0 - t_pill) * -18.0) if f < 2304 else mark_static
                blit_rgba_center(canvas, mark_rgba, W / 2.0, H * 0.40, alpha=t_in, dy=(1.0 - t_in) * 16.0)
                t_txt = ease_out_cubic(phase(f, 2268, 2300))
                blit_rgba_center(canvas, brand_title, W / 2.0, H * 0.51, alpha=t_txt, dy=(1.0 - t_txt) * 12.0)
                t_sub = ease_out_cubic(phase(f, 2276, 2304))
                blit_rgba_center(canvas, brand_sub, W / 2.0, H * 0.585, alpha=t_sub, dy=(1.0 - t_sub) * 10.0)
                blit_rgba_center(canvas, brand_meta, W / 2.0, H * 0.65, alpha=t_sub * 0.92, dy=(1.0 - t_sub) * 8.0)

        # Centered editorial headline above the portrait card
        for s_f, e_f, lines in line_specs:
            if s_f <= f < e_f:
                a_in = ease_out_cubic(phase(f, s_f + 4, s_f + 18))
                a_out = 1.0 - ease_in_out_cubic(phase(f, e_f - 12, e_f))
                use_light = (s_f == 2064 and 2116 <= f < 2206)
                patch = text_light if use_light else text_dark[tuple(lines)]
                blit_rgba_center(canvas, patch, W / 2.0, 290.0, alpha=a_in * a_out, dy=(1.0 - a_in) * 10.0)
                if not use_light:
                    blit_rgba_center(canvas, footer_tag, W / 2.0, 1730.0, alpha=0.55)
                break

        proc.stdin.write(canvas.tobytes())
        if f % 240 == 0:
            print(f'  vertical frame {f}/{TOTAL_FRAMES} ({f / FPS:.1f}s)')

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f'ffmpeg failed with {ret}')
    print('Rendered 9:16 vertical cut ->', OUT_MP4)


if __name__ == '__main__':
    main()

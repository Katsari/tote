"""Generate Tote's diagonal Dark/Light README hero image (1600x900) and video poster thumbnail."""
from __future__ import annotations

from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
CAP_DARK = ROOT / 'captures' / '00_readme_hero_notes.png'
CAP_LIGHT = ROOT / 'captures' / '00_readme_hero_notes_light.png'
OUT_HERO = REPO / 'docs' / 'assets' / 'tote-readme-hero.png'
OUT_POSTER = REPO / 'docs' / 'assets' / 'tote-launch-poster.png'
OUT_HERO.parent.mkdir(parents=True, exist_ok=True)

FONT_REG = Path.home() / '.local/share/fonts/inter/Inter_28pt-Regular.ttf'
FONT_MED = Path.home() / '.local/share/fonts/inter/Inter_28pt-Medium.ttf'
FONT_SEMI = Path.home() / '.local/share/fonts/inter/Inter_28pt-SemiBold.ttf'

W, H = 1600, 900


def draw_tote_logo(size: int) -> Image.Image:
    ss = 4
    s = size * ss
    scale = s / 128.0
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def rr(x: float, y: float, w: float, h: float, r: float, fill=None, outline=None, width: int = 0) -> None:
        box = [x * scale, y * scale, (x + w) * scale, (y + h) * scale]
        d.rounded_rectangle(box, radius=r * scale, fill=fill, outline=outline, width=int(round(width * scale)))

    rr(6, 6, 116, 116, 28, fill=(17, 18, 20, 255), outline=(49, 54, 63, 255), width=4)
    rr(28, 28, 72, 20, 10, fill=(240, 241, 242, 255))
    rr(28, 56, 20, 20, 10, fill=(240, 241, 242, int(255 * 0.34)))
    rr(54, 56, 20, 44, 10, fill=(240, 241, 242, 255))
    rr(80, 56, 20, 20, 10, fill=(180, 145, 240, 255))
    return img.resize((size, size), Image.Resampling.LANCZOS)


def build_hero() -> None:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    # Pure Carbon Graphite dark canvas (#0d0e10 + subtle top Mauve radial wash + draftsman dot grid)
    gx = (xx - W * 0.5) / (W * 0.62)
    gy = (yy - H * 0.04) / (H * 0.58)
    glow = np.clip(1.0 - np.sqrt(gx * gx + gy * gy), 0.0, 1.0) ** 2.1
    bg_dark = np.zeros((H, W, 3), dtype=np.float32)
    bg_dark[..., 0] = 13.0 + glow * 26.0
    bg_dark[..., 1] = 14.0 + glow * 16.0
    bg_dark[..., 2] = 16.0 + glow * 42.0
    dots = (((np.arange(H) % 32 == 0)[:, None]) & ((np.arange(W) % 32 == 0)[None, :])).astype(np.float32)
    bg_dark = bg_dark * (1.0 - dots[..., None] * 0.045) + np.array([180.0, 145.0, 240.0]) * (dots[..., None] * 0.045)

    win_w, win_h = 1140, 707
    win_x = (W - win_w) // 2
    win_y = 160

    canvas = Image.fromarray(np.clip(bg_dark, 0, 255).astype(np.uint8), 'RGB').convert('RGBA')
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [win_x - 4, win_y + 10, win_x + win_w + 4, win_y + win_h + 18],
        radius=18, fill=(0, 0, 0, 155),
    )
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(radius=24)))

    raw = np.array(Image.open(CAP_DARK).convert('RGB'), dtype=np.uint8)
    resized = cv2.resize(raw, (win_w, win_h), interpolation=cv2.INTER_AREA)
    win_img = Image.fromarray(resized, 'RGB').convert('RGBA')

    ss = 2
    m_hi = Image.new('L', (win_w * ss, win_h * ss), 0)
    ImageDraw.Draw(m_hi).rounded_rectangle([0, 0, win_w * ss - 1, win_h * ss - 1], radius=12 * ss, fill=255)
    mask = m_hi.resize((win_w, win_h), Image.Resampling.LANCZOS)

    clipped = Image.new('RGBA', (win_w, win_h), (0, 0, 0, 0))
    clipped.paste(win_img, (0, 0), mask)
    canvas.alpha_composite(clipped, (win_x, win_y))

    border = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle(
        [win_x, win_y, win_x + win_w - 1, win_y + win_h - 1],
        radius=12, outline=(55, 61, 69, 255), width=1,
    )
    canvas.alpha_composite(border)

    # Centered top brand lockup
    logo = draw_tote_logo(48)
    font_title = ImageFont.truetype(str(FONT_SEMI), 42)
    font_tag = ImageFont.truetype(str(FONT_REG), 21)

    draw = ImageDraw.Draw(canvas)
    title_text = 'Tote'
    tb = draw.textbbox((0, 0), title_text, font=font_title)
    tw, th = tb[2] - tb[0], tb[3] - tb[1]
    gap = 14
    lockup_w = logo.width + gap + tw
    lockup_x = (W - lockup_w) // 2
    lockup_y = 40

    canvas.alpha_composite(logo, (lockup_x, lockup_y))
    draw.text(
        (lockup_x + logo.width + gap - tb[0], lockup_y + (logo.height - th) // 2 - tb[1] - 1),
        title_text, font=font_title, fill=(240, 241, 242, 255),
    )

    tagline = 'Carry everything you copy. Local-first clipboard, screenshot annotator, and MCP bridge.'
    gb = draw.textbbox((0, 0), tagline, font=font_tag)
    gw = gb[2] - gb[0]
    draw.text(
        ((W - gw) // 2 - gb[0], lockup_y + logo.height + 16 - gb[1]),
        tagline, font=font_tag, fill=(147, 153, 162, 255),
    )

    canvas.convert('RGB').save(OUT_HERO, format='PNG', optimize=True)
    print('Saved dark-mode README hero:', OUT_HERO, canvas.size)


def build_video_poster() -> None:
    """Create a clean, restrained 1280x720 clickable video poster card for README.md."""
    pw, ph = 1280, 720
    # Use the Tote split-preview plate with the screenshot + OCR open
    src_cap = ROOT / 'captures' / '16_preview_ocr_dark.png'
    if not src_cap.exists():
        src_cap = CAP_DARK

    bg = Image.new('RGBA', (pw, ph), (14, 15, 18, 255))
    raw = np.array(Image.open(src_cap).convert('RGB'), dtype=np.uint8)
    win_w, win_h = 1040, 645
    wx = (pw - win_w) // 2
    wy = (ph - win_h) // 2
    resized = cv2.resize(raw, (win_w, win_h), interpolation=cv2.INTER_AREA)
    win_img = Image.fromarray(resized, 'RGB').convert('RGBA')

    ss = 2
    m_hi = Image.new('L', (win_w * ss, win_h * ss), 0)
    ImageDraw.Draw(m_hi).rounded_rectangle([0, 0, win_w * ss - 1, win_h * ss - 1], radius=12 * ss, fill=255)
    mask = m_hi.resize((win_w, win_h), Image.Resampling.LANCZOS)
    clipped = Image.new('RGBA', (win_w, win_h), (0, 0, 0, 0))
    clipped.paste(win_img, (0, 0), mask)
    bg.alpha_composite(clipped, (wx, wy))

    # Subtle dark scrim so the play pill reads effortlessly
    scrim = Image.new('RGBA', (pw, ph), (14, 15, 18, 76))
    bg.alpha_composite(scrim)

    # Centered translucent play button + pill rendered at 4x supersampling for crisp edges
    ov_ss = 4
    ov = Image.new('RGBA', (pw * ov_ss, ph * ov_ss), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)

    btn_r = 46 * ov_ss
    cx, cy = (pw // 2) * ov_ss, (ph // 2 - 14) * ov_ss

    # Soft dark drop shadow behind play circle
    shadow = Image.new('RGBA', (pw * ov_ss, ph * ov_ss), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.ellipse(
        [cx - btn_r - 2 * ov_ss, cy - btn_r + 6 * ov_ss, cx + btn_r + 2 * ov_ss, cy + btn_r + 10 * ov_ss],
        fill=(0, 0, 0, 140),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=14 * ov_ss))
    ov.alpha_composite(shadow)

    # Crisp dark circle with clean Catppuccin Mauve ring
    od.ellipse(
        [cx - btn_r, cy - btn_r, cx + btn_r, cy + btn_r],
        fill=(17, 18, 20, 232),
        outline=(169, 133, 230, 245),
        width=int(round(2.5 * ov_ss)),
    )

    # Optically centered play triangle (shifted slightly right for visual balance)
    tri = [
        (cx - 10 * ov_ss, cy - 16 * ov_ss),
        (cx - 10 * ov_ss, cy + 16 * ov_ss),
        (cx + 18 * ov_ss, cy),
    ]
    od.polygon(tri, fill=(244, 245, 247, 255))

    # Crisp 4x-supersampled caption pill underneath play button
    f_lbl = ImageFont.truetype(str(FONT_MED), 18 * ov_ss)
    label = 'Watch the launch video'
    lb = od.textbbox((0, 0), label, font=f_lbl)
    lw, lh = lb[2] - lb[0], lb[3] - lb[1]
    pad_x, pad_y = 18 * ov_ss, 10 * ov_ss
    pill_w, pill_h = lw + pad_x * 2, lh + pad_y * 2
    px0 = cx - pill_w // 2
    py0 = cy + btn_r + 18 * ov_ss
    od.rounded_rectangle(
        [px0, py0, px0 + pill_w, py0 + pill_h],
        radius=10 * ov_ss,
        fill=(17, 18, 20, 234),
        outline=(62, 68, 78, 255),
        width=int(round(1.25 * ov_ss)),
    )
    od.text(
        (px0 + pad_x - lb[0], py0 + pad_y - lb[1]),
        label,
        font=f_lbl,
        fill=(240, 241, 242, 255),
    )

    ov_crisp = ov.resize((pw, ph), Image.Resampling.LANCZOS)
    bg.alpha_composite(ov_crisp)

    bg.convert('RGB').save(OUT_POSTER, format='PNG', optimize=True)
    print('Saved video poster:', OUT_POSTER, bg.size)


if __name__ == '__main__':
    build_hero()
    build_video_poster()

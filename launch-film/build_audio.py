"""Synthesize an original 48 kHz stereo score + frame-locked tactile foley for Tote's 30s launch film."""
from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path

import numpy as np
from scipy.signal import butter, sosfilt

SR = 48_000
DURATION = 33.0
FPS = 60
N = int(SR * DURATION)
OUT_DIR = Path(__file__).resolve().parent / 'audio'
OUT_DIR.mkdir(parents=True, exist_ok=True)

RNG = np.random.default_rng(42)


def midi_to_hz(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def bp_filter(sig: np.ndarray, lo: float, hi: float, order: int = 3) -> np.ndarray:
    sos = butter(order, [lo / (SR / 2), hi / (SR / 2)], btype='band', output='sos')
    return sosfilt(sos, sig, axis=0)


def lp_filter(sig: np.ndarray, cutoff: float, order: int = 3) -> np.ndarray:
    sos = butter(order, min(cutoff / (SR / 2), 0.99), btype='low', output='sos')
    return sosfilt(sos, sig, axis=0)


def hp_filter(sig: np.ndarray, cutoff: float, order: int = 2) -> np.ndarray:
    sos = butter(order, max(cutoff / (SR / 2), 0.0005), btype='high', output='sos')
    return sosfilt(sos, sig, axis=0)


def pan_stereo(mono: np.ndarray, pan: float = 0.0) -> np.ndarray:
    angle = (np.clip(pan, -1.0, 1.0) + 1.0) * (math.pi / 4.0)
    return np.stack([mono * math.cos(angle), mono * math.sin(angle)], axis=1).astype(np.float32)


def add_stereo(buf: np.ndarray, clip: np.ndarray, start_s: float) -> None:
    i0 = int(round(start_s * SR))
    if i0 >= len(buf) or i0 + len(clip) <= 0:
        return
    c0 = max(0, -i0)
    b0 = max(0, i0)
    count = min(len(clip) - c0, len(buf) - b0)
    buf[b0:b0 + count] += clip[c0:c0 + count]


def felt_note(midi: float, dur: float, vel: float = 0.5, bright: float = 1.0) -> np.ndarray:
    """Warm felt-piano / muted Rhodes harmonic voice with soft hammer noise."""
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    f = midi_to_hz(midi)
    # Slight warm harmonic rolloff
    body = (
        1.00 * np.sin(2 * math.pi * f * t) * np.exp(-t * 1.45)
        + 0.40 * bright * np.sin(2 * math.pi * f * 2.0 * t + 0.1) * np.exp(-t * 2.6)
        + 0.14 * bright * np.sin(2 * math.pi * f * 3.0 * t + 0.3) * np.exp(-t * 4.4)
        + 0.05 * bright * np.sin(2 * math.pi * f * 4.0 * t) * np.exp(-t * 6.2)
    )
    # Gentle detuned warmth pair
    det = 0.18 * np.sin(2 * math.pi * (f * 1.0018) * t) * np.exp(-t * 1.65)
    sig = body + det
    # Fast soft felt hammer attack
    atk = np.minimum(1.0, t / 0.008)
    rel = np.minimum(1.0, np.maximum(0.0, (dur - t) / 0.18))
    sig *= atk * rel
    hammer = RNG.standard_normal(min(n, int(0.025 * SR))).astype(np.float32)
    hammer = bp_filter(hammer, 420.0, 2100.0) * np.exp(-np.arange(len(hammer)) / (0.005 * SR))
    sig[:len(hammer)] += 0.12 * hammer
    sig = lp_filter(sig, 1800.0 + 1800.0 * bright)
    return (sig * vel).astype(np.float32)


def sub_pulse(midi: float, dur: float, vel: float = 0.35) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    f = midi_to_hz(midi)
    sig = np.sin(2 * math.pi * f * t) + 0.22 * np.sin(2 * math.pi * f * 2.0 * t)
    env = np.minimum(1.0, t / 0.02) * np.exp(-t * 2.4) * np.minimum(1.0, (dur - t) / 0.08)
    return (lp_filter(sig * env, 210.0) * vel).astype(np.float32)


def key_tick(vel: float = 0.28, pitch: float = 1.0) -> np.ndarray:
    """Crisp mechanical keycap transient."""
    n = int(0.055 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    noise = RNG.standard_normal(n).astype(np.float32)
    hi = bp_filter(noise, 1800 * pitch, 5200 * pitch) * np.exp(-t / 0.0045)
    lo = bp_filter(noise, 300 * pitch, 900 * pitch) * np.exp(-t / 0.011)
    tone = np.sin(2 * math.pi * 620 * pitch * t) * np.exp(-t / 0.007)
    return ((0.65 * hi + 0.45 * lo + 0.25 * tone) * vel).astype(np.float32)


def latch_thock(vel: float = 0.38, freq: float = 165.0) -> np.ndarray:
    """Warm muted desk-latch confirmation thock."""
    n = int(0.14 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    sweep = np.sin(2 * math.pi * (freq * (1.0 + 0.9 * np.exp(-t / 0.014))) * t) * np.exp(-t / 0.036)
    click = bp_filter(RNG.standard_normal(n).astype(np.float32), 1400, 4200) * np.exp(-t / 0.003)
    return ((0.85 * sweep + 0.28 * click) * vel).astype(np.float32)


def matte_sweep(dur: float = 0.58, vel: float = 0.22, pan_a: float = -0.5, pan_b: float = 0.5, bright: float = 1.0) -> np.ndarray:
    """Velvet paper/air sweep following a stereo trajectory."""
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    p = t / dur
    env = np.sin(math.pi * p) ** 1.4
    raw = RNG.standard_normal(n).astype(np.float32)
    # Blend lower & upper filtered noise bands for smooth spectral rise
    lo = bp_filter(raw, 280, 950)
    hi = bp_filter(raw, 950, 3600 * bright)
    mono = (lo * (1.0 - p) + hi * (0.35 + 0.85 * p)) * env * vel
    pan_curve = pan_a + (pan_b - pan_a) * p
    angle = (pan_curve + 1.0) * (math.pi / 4.0)
    return np.stack([mono * np.cos(angle), mono * np.sin(angle)], axis=1).astype(np.float32)


def marker_tick(vel: float = 0.22, freq: float = 980.0) -> np.ndarray:
    """Subtle clean pen/stamp contact for annotation steps 1, 2, 3."""
    n = int(0.09 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    ping = np.sin(2 * math.pi * freq * t) * np.exp(-t / 0.028)
    air = bp_filter(RNG.standard_normal(n).astype(np.float32), 2000, 6200) * np.exp(-t / 0.004)
    return ((0.62 * ping + 0.22 * air) * vel).astype(np.float32)


def soft_shimmer_reverb(stereo: np.ndarray) -> np.ndarray:
    """Clean sparse multi-tap stereo plate reverb."""
    out = np.zeros_like(stereo)
    taps = [
        (0.037, 0.21, 0), (0.053, 0.17, 1), (0.089, 0.14, 0),
        (0.117, 0.12, 1), (0.173, 0.095, 0), (0.229, 0.080, 1),
        (0.311, 0.062, 0), (0.419, 0.048, 1),
    ]
    for delay_s, gain, swap in taps:
        d = int(delay_s * SR)
        if swap:
            out[d:, 0] += stereo[:-d, 1] * gain
            out[d:, 1] += stereo[:-d, 0] * gain
        else:
            out[d:] += stereo[:-d] * gain
    return lp_filter(out, 4200.0)


def main() -> None:
    music = np.zeros((N, 2), dtype=np.float32)
    fx = np.zeros((N, 2), dtype=np.float32)

    # 116 BPM grid -> 1 beat = 0.5172s, 1 bar = 2.069s
    bpm = 116.0
    beat = 60.0 / bpm
    bar = beat * 4.0

    # Warm minimal progression (Dm9 -> Bbmaj7 -> Gm9 -> A7sus4, lifting to Dmaj9 at Light Mode switch!)
    # Format: (start_s, dur_s, chord_midis, vel, bright, add_sub)
    chords = [
        (0.00, 4.10, [50, 57, 60, 64, 69], 0.14, 0.85, True),     # Dm9  (Opening)
        (4.15, 3.85, [46, 53, 57, 62, 65], 0.15, 0.95, True),     # Bbmaj7 (Code, colors, links)
        # Brief musical breath 8.05 - 8.75s right before Ctrl+R secret redaction!
        (8.85, 3.65, [43, 50, 55, 58, 62], 0.14, 0.90, True),     # Gm9 (Redaction proof!)
        (12.60, 2.35, [45, 52, 55, 62, 64], 0.13, 1.00, True),    # A7sus4 (Images gallery)
        (14.95, 2.65, [50, 57, 60, 64, 67], 0.14, 1.00, True),    # Dm11 (User-guide Annotate)
        (17.60, 2.60, [46, 53, 57, 60, 62], 0.14, 0.95, True),    # Bbmaj9 (Local OCR)
        (20.20, 2.15, [43, 50, 55, 58, 65], 0.13, 0.95, True),    # Gm11 (Scratchpad)
        (22.35, 3.55, [45, 52, 57, 60, 64], 0.14, 1.02, True),    # Am9 (Extended MCP top + Audit log)
        # Quiet lift right into Light Mode switch at 27.07s!
        (27.07, 2.30, [50, 57, 62, 66, 69, 73], 0.16, 1.25, True),  # Dmaj9 (Crisp Paper!)
        (29.40, 1.80, [47, 54, 59, 62, 66, 69], 0.12, 0.95, False), # Bm7 (Calm return)
        (31.20, 1.80, [50, 57, 62, 66, 73], 0.15, 1.05, True),      # Dmaj9 final lockup decay
    ]

    for start_s, dur_s, midis, vel, bright, add_sub in chords:
        for idx, m in enumerate(midis):
            strum = idx * 0.018
            pan = -0.38 + (idx / max(1, len(midis) - 1)) * 0.76
            note = felt_note(m, dur_s, vel=vel * (0.92 if idx == 0 else 0.72), bright=bright)
            add_stereo(music, pan_stereo(note, pan), start_s + strum)
        if add_sub:
            sub = sub_pulse(midis[0] - 12 if midis[0] >= 50 else midis[0], min(dur_s, 1.9), vel=0.14)
            add_stereo(music, pan_stereo(sub, 0.0), start_s)

    # Gentle arpeggiated top notes driving momentum during active sections
    arp_events = [
        (2.10, 76, 0.08), (2.62, 74, 0.08), (3.14, 72, 0.09), (3.65, 69, 0.08),
        (4.20, 74, 0.10), (4.72, 77, 0.09), (5.23, 74, 0.09), (5.75, 72, 0.10),
        (6.27, 69, 0.10), (6.79, 72, 0.09), (7.30, 74, 0.10),
        (9.35, 74, 0.09), (9.86, 70, 0.09), (10.38, 72, 0.09), (10.90, 74, 0.09),
        (12.65, 76, 0.10), (13.17, 74, 0.09), (13.68, 72, 0.09), (14.20, 76, 0.10),
        (14.90, 74, 0.09), (15.42, 77, 0.09), (15.93, 79, 0.10), (16.45, 77, 0.09),
        (17.45, 74, 0.10), (17.97, 72, 0.09), (18.48, 74, 0.09), (19.00, 77, 0.10),
        (20.25, 74, 0.09), (20.77, 70, 0.08), (21.28, 72, 0.09), (21.80, 74, 0.09),
        (22.40, 76, 0.10), (22.92, 74, 0.09), (23.43, 72, 0.09), (23.95, 76, 0.10),
        (24.50, 74, 0.09), (25.02, 72, 0.09), (25.54, 74, 0.09),
        (27.10, 78, 0.12), (27.62, 81, 0.11), (28.13, 78, 0.10), (28.65, 76, 0.09),
    ]
    for t_s, m, v in arp_events:
        note = felt_note(m, 0.85, vel=v, bright=1.3)
        add_stereo(music, pan_stereo(note, math.sin(t_s * 0.9) * 0.45), t_s)

    # Crisp subtle micro-percussion pulse (absent during breath & ending decay)
    pulse_windows = [(0.5, 7.8), (9.0, 25.8), (27.1, 29.2)]
    step = beat / 2.0
    t_cur = 0.0
    idx = 0
    while t_cur < DURATION:
        if any(a <= t_cur <= b for a, b in pulse_windows):
            if idx % 2 == 0:
                n = int(0.032 * SR)
                tt = np.arange(n, dtype=np.float32) / SR
                rim = bp_filter(RNG.standard_normal(n).astype(np.float32), 2600, 6800) * np.exp(-tt / 0.0055)
                add_stereo(music, pan_stereo(rim * (0.042 if idx % 4 == 0 else 0.025), 0.15 if idx % 4 else -0.15), t_cur)
        t_cur += step
        idx += 1

    # Add plate reverb tail onto music bed
    music = music + 0.45 * soft_shimmer_reverb(music)

    # --- Frame-locked Tactile Foley Cues ---
    cues_meta = []

    def f_to_s(f: int) -> float:
        return f / FPS

    def add_fx(frame: int, sig_mono_or_stereo: np.ndarray, label: str, pan: float = 0.0):
        clip = pan_stereo(sig_mono_or_stereo, pan) if sig_mono_or_stereo.ndim == 1 else sig_mono_or_stereo
        add_stereo(fx, clip, f_to_s(frame))
        cues_meta.append({'frame': frame, 'action': label})

    # Opening seam + summon latch
    add_fx(0, matte_sweep(0.45, vel=0.19, pan_a=-0.65, pan_b=0.65, bright=1.1), 'Opening pine seam reveals Tote')
    add_fx(8, latch_thock(vel=0.34, freq=148), 'Tote Compact View lands', pan=0.0)

    # Search typing "spring"
    for i, f in enumerate([134, 141, 148, 155, 162, 169]):
        add_fx(f, key_tick(vel=0.22, pitch=0.92 + i * 0.035), f'Type search char {i+1}', pan=-0.22)
    add_fx(184, latch_thock(vel=0.28, freq=190), 'Open split preview', pan=0.18)

    # Moving bands cycling GLSL -> Link -> Color
    add_fx(252, matte_sweep(0.30, vel=0.16, pan_a=-0.5, pan_b=0.5, bright=1.2), 'Band cycle: GLSL', pan=0.0)
    add_fx(296, key_tick(vel=0.20, pitch=1.15), 'Band cycle: Link', pan=0.12)
    add_fx(336, key_tick(vel=0.20, pitch=1.22), 'Band cycle: Color', pan=0.20)
    add_fx(412, latch_thock(vel=0.26, freq=220), 'Swap color swatch #4C9A7C -> #D97757', pan=0.22)

    # Signature Secret Redaction (Ctrl+R) after quiet breath!
    add_fx(522, key_tick(vel=0.30, pitch=0.88), 'Ctrl+R key down', pan=-0.10)
    add_fx(527, key_tick(vel=0.34, pitch=1.12), 'Ctrl+R trigger', pan=-0.05)
    add_fx(528, matte_sweep(0.62, vel=0.28, pan_a=-0.35, pan_b=0.52, bright=1.35), 'Redaction advancing matte sweep')
    add_fx(572, marker_tick(vel=0.24, freq=880), 'Masked 3 items receipt banner', pan=0.22)
    add_fx(674, key_tick(vel=0.22, pitch=1.08), 'Transform palette peek', pan=0.0)

    # Images gallery -> Resolution cut into Annotation Modal
    add_fx(756, latch_thock(vel=0.26, freq=175), 'Switch to Images gallery', pan=-0.18)
    add_fx(852, matte_sweep(0.32, vel=0.21, pan_a=0.4, pan_b=-0.4, bright=1.25), 'Resolution cut into Annotate Modal')
    add_fx(884, marker_tick(vel=0.22, freq=740), 'Draw annotation arrow', pan=-0.20)
    add_fx(924, marker_tick(vel=0.23, freq=880), 'Draw rectangle & steps 1-2', pan=0.14)
    add_fx(970, marker_tick(vel=0.25, freq=1046), 'Pixelate staging token & step 3', pan=-0.10)

    # Local OCR readout
    add_fx(1056, latch_thock(vel=0.28, freq=195), 'Open local OCR readout', pan=0.18)
    add_fx(1108, marker_tick(vel=0.17, freq=1174), 'OCR match highlight', pan=0.24)

    # Scratchpad & extended MCP showcase (top + smooth scroll to Audit log + animated exit!)
    add_fx(1212, key_tick(vel=0.24, pitch=1.02), 'Switch to Scratchpad', pan=-0.15)
    add_fx(1314, key_tick(vel=0.24, pitch=1.18), 'Switch to MCP tab (Docked)', pan=0.02)
    add_fx(1434, matte_sweep(0.32, vel=0.15, pan_a=0.0, pan_b=0.0, bright=1.0), 'Scroll MCP to Setup & Audit log')
    add_fx(1542, matte_sweep(0.32, vel=0.18, pan_a=-0.45, pan_b=0.45, bright=1.1), 'Transition MCP to Clips theme switch')

    # Dark -> Light Mode Switch! (Diagonal Crisp Paper sweep)
    add_fx(1618, key_tick(vel=0.32, pitch=1.10), 'Ctrl+Shift+T theme toggle', pan=0.38)
    add_fx(1624, matte_sweep(0.76, vel=0.30, pan_a=-0.7, pan_b=0.7, bright=1.45), 'Dark slate to Crisp paper sweep')

    # Return to dark Tote + final signature lockup
    add_fx(1764, matte_sweep(0.38, vel=0.16, pan_a=0.5, pan_b=-0.5, bright=0.9), 'Return to Deep Pine Slate')
    add_fx(1872, latch_thock(vel=0.30, freq=147), 'Tote signature lockup lands', pan=0.0)

    # Combine & gentle tail fade (last 0.45s smooth fade to zero)
    mix = music + fx
    fade_n = int(0.45 * SR)
    fade = np.linspace(1.0, 0.0, fade_n, dtype=np.float32)[:, None]
    mix[-fade_n:] *= fade
    fx[-fade_n:] *= fade
    # Gentle tiny head fade (10 ms) to guarantee zero DC click
    head_n = int(0.01 * SR)
    head = np.linspace(0.0, 1.0, head_n, dtype=np.float32)[:, None]
    mix[:head_n] *= head

    # Save raw premix + effects stem via stdlib wave (float -> int24/16 PCM)
    import wave

    def write_wav(path: Path, arr: np.ndarray, gain: float = 1.0):
        pcm = np.clip(arr * gain, -0.999, 0.999)
        pcm16 = (pcm * 32767.0).astype('<i2')
        with wave.open(str(path), 'wb') as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(pcm16.tobytes())

    # Scale raw premix comfortably before ffmpeg loudnorm pass
    peak = float(np.max(np.abs(mix)))
    pre_gain = 0.85 / max(peak, 1e-6)
    raw_path = OUT_DIR / 'premix_raw.wav'
    fx_path = OUT_DIR / 'effects_stem.wav'
    write_wav(raw_path, mix, pre_gain)
    write_wav(fx_path, fx, pre_gain)

    # Two-pass loudness normalization to -14.5 LUFS, TP -1.2 dBTP via ffmpeg
    master_path = OUT_DIR / 'master.wav'
    p1 = subprocess.run([
        'ffmpeg', '-hide_banner', '-y', '-i', str(raw_path),
        '-af', 'loudnorm=I=-14.5:TP=-1.2:LRA=11:print_format=json',
        '-f', 'null', '-',
    ], capture_output=True, text=True, check=True)
    # Extract JSON block from stderr
    jtxt = p1.stderr[p1.stderr.rfind('{'):p1.stderr.rfind('}') + 1]
    stats = json.loads(jtxt)
    af2 = (
        f"loudnorm=I=-14.5:TP=-1.2:LRA=11:"
        f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}:linear=true"
    )
    subprocess.run([
        'ffmpeg', '-hide_banner', '-y', '-i', str(raw_path),
        '-af', af2, '-ar', str(SR), '-ac', '2', '-c:a', 'pcm_s16le', str(master_path),
    ], check=True, capture_output=True)

    (OUT_DIR / 'cues.json').write_text(json.dumps(cues_meta, indent=2), encoding='utf-8')
    print(f'Mastered {master_path} (pre_I={stats["input_i"]} LUFS -> target -14.5 LUFS, {len(cues_meta)} cues)')


if __name__ == '__main__':
    main()

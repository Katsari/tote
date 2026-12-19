"""Synthesize an original 40s 48 kHz stereo score + frame-locked tactile foley for Tote v0.4.0."""
from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path

import numpy as np
from scipy.signal import butter, sosfilt

SR = 48_000
DURATION = 40.0
FPS = 60
N = int(SR * DURATION)
OUT_DIR = Path(__file__).resolve().parent / 'audio'
OUT_DIR.mkdir(parents=True, exist_ok=True)

RNG = np.random.default_rng(2026)


def midi_to_hz(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def bp_filter(sig: np.ndarray, lo: float, hi: float, order: int = 3) -> np.ndarray:
    sos = butter(order, [lo / (SR / 2), hi / (SR / 2)], btype='band', output='sos')
    return sosfilt(sos, sig, axis=0)


def lp_filter(sig: np.ndarray, cutoff: float, order: int = 3) -> np.ndarray:
    sos = butter(order, min(cutoff / (SR / 2), 0.99), btype='low', output='sos')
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


def felt_note(midi: float, dur: float, vel: float = 0.48, bright: float = 1.0) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    f = midi_to_hz(midi)
    body = (
        1.00 * np.sin(2 * math.pi * f * t) * np.exp(-t * 1.25)
        + 0.36 * bright * np.sin(2 * math.pi * f * 2.0 * t + 0.12) * np.exp(-t * 2.4)
        + 0.13 * bright * np.sin(2 * math.pi * f * 3.0 * t + 0.25) * np.exp(-t * 4.2)
        + 0.04 * bright * np.sin(2 * math.pi * f * 4.0 * t) * np.exp(-t * 6.0)
    )
    det = 0.16 * np.sin(2 * math.pi * (f * 1.0017) * t) * np.exp(-t * 1.5)
    sig = body + det
    atk = np.minimum(1.0, t / 0.008)
    rel = np.minimum(1.0, np.maximum(0.0, (dur - t) / 0.22))
    sig *= atk * rel
    hammer = RNG.standard_normal(min(n, int(0.022 * SR))).astype(np.float32)
    hammer = bp_filter(hammer, 460.0, 2200.0) * np.exp(-np.arange(len(hammer)) / (0.0045 * SR))
    sig[:len(hammer)] += 0.10 * hammer
    sig = lp_filter(sig, 1850.0 + 1650.0 * bright)
    return (sig * vel).astype(np.float32)


def pluck_note(midi: float, dur: float = 0.45, vel: float = 0.32) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    f = midi_to_hz(midi)
    sig = (
        np.sin(2 * math.pi * f * t) * np.exp(-t * 4.8)
        + 0.42 * np.sin(2 * math.pi * f * 2.0 * t) * np.exp(-t * 9.0)
        + 0.16 * np.sin(2 * math.pi * f * 3.0 * t) * np.exp(-t * 13.5)
    )
    sig *= np.minimum(1.0, t / 0.003)
    return (lp_filter(sig, 3000.0) * vel).astype(np.float32)


def sub_pulse(midi: float, dur: float, vel: float = 0.32) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    f = midi_to_hz(midi)
    sig = np.sin(2 * math.pi * f * t) + 0.18 * np.sin(2 * math.pi * f * 2.0 * t)
    env = np.minimum(1.0, t / 0.020) * np.exp(-t * 1.9) * np.minimum(1.0, (dur - t) / 0.10)
    return (lp_filter(sig * env, 195.0) * vel).astype(np.float32)


def soft_kick(vel: float = 0.22) -> np.ndarray:
    n = int(0.14 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    f = 48.0 + 90.0 * np.exp(-t / 0.016)
    phase = 2 * math.pi * np.cumsum(f) / SR
    sig = np.sin(phase) * np.exp(-t / 0.048) * np.minimum(1.0, t / 0.002)
    return (lp_filter(sig, 230.0) * vel).astype(np.float32)


def brush_tick(vel: float = 0.075) -> np.ndarray:
    n = int(0.045 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    sig = bp_filter(RNG.standard_normal(n).astype(np.float32), 4200, 9600) * np.exp(-t / 0.008)
    return (sig * vel).astype(np.float32)


def key_tick(vel: float = 0.26, pitch: float = 1.0) -> np.ndarray:
    n = int(0.05 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    noise = RNG.standard_normal(n).astype(np.float32)
    hi = bp_filter(noise, 1900 * pitch, 5400 * pitch) * np.exp(-t / 0.004)
    lo = bp_filter(noise, 320 * pitch, 920 * pitch) * np.exp(-t / 0.010)
    tone = np.sin(2 * math.pi * 660 * pitch * t) * np.exp(-t / 0.006)
    return ((0.65 * hi + 0.45 * lo + 0.22 * tone) * vel).astype(np.float32)


def latch_thock(vel: float = 0.34, freq: float = 170.0) -> np.ndarray:
    n = int(0.13 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    sweep = np.sin(2 * math.pi * (freq * (1.0 + 0.85 * np.exp(-t / 0.013))) * t) * np.exp(-t / 0.034)
    click = bp_filter(RNG.standard_normal(n).astype(np.float32), 1500, 4400) * np.exp(-t / 0.003)
    return ((0.85 * sweep + 0.28 * click) * vel).astype(np.float32)


def matte_sweep(dur: float = 0.58, vel: float = 0.21, pan_a: float = -0.5, pan_b: float = 0.5, bright: float = 1.0) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    p = t / dur
    env = np.sin(math.pi * p) ** 1.35
    raw = RNG.standard_normal(n).astype(np.float32)
    lo = bp_filter(raw, 280, 950)
    hi = bp_filter(raw, 950, 3600 * bright)
    mono = (lo * (1.0 - p) + hi * (0.35 + 0.85 * p)) * env * vel
    pan_curve = pan_a + (pan_b - pan_a) * p
    angle = (pan_curve + 1.0) * (math.pi / 4.0)
    return np.stack([mono * np.cos(angle), mono * np.sin(angle)], axis=1).astype(np.float32)


def marker_tick(vel: float = 0.22, freq: float = 1040.0) -> np.ndarray:
    n = int(0.085 * SR)
    t = np.arange(n, dtype=np.float32) / SR
    ping = np.sin(2 * math.pi * freq * t) * np.exp(-t / 0.025)
    air = bp_filter(RNG.standard_normal(n).astype(np.float32), 2200, 6400) * np.exp(-t / 0.004)
    return ((0.62 * ping + 0.22 * air) * vel).astype(np.float32)


def soft_reverb(stereo: np.ndarray) -> np.ndarray:
    out = np.zeros_like(stereo)
    taps = [
        (0.037, 0.20, 0), (0.053, 0.16, 1), (0.089, 0.13, 0),
        (0.117, 0.11, 1), (0.173, 0.09, 0), (0.229, 0.075, 1),
        (0.311, 0.055, 0), (0.419, 0.042, 1),
    ]
    for delay_s, gain, swap in taps:
        d = int(delay_s * SR)
        if swap:
            out[d:, 0] += stereo[:-d, 1] * gain
            out[d:, 1] += stereo[:-d, 0] * gain
        else:
            out[d:] += stereo[:-d] * gain
    return lp_filter(out, 4100.0)


def main() -> None:
    music = np.zeros((N, 2), dtype=np.float32)
    fx = np.zeros((N, 2), dtype=np.float32)

    # Calm, spacious F#m9 / Aadd9 progression across 40.0s (matches the unhurried 8-beat edit!)
    chords = [
        (0.00, 3.4, 42, [57, 61, 64, 68], 0.30, 0.90),   # Beat 1: Compact View reveal
        (3.40, 3.4, 38, [57, 61, 64, 66], 0.34, 1.05),   # Beat 2a: TS + PDF File
        (6.80, 3.4, 35, [57, 61, 62, 66], 0.34, 1.05),   # Beat 2b: Markdown + Color
        (10.20, 3.1, 40, [56, 59, 64, 66], 0.30, 0.95),  # Beat 3a: Transform Palette + Raw JSON
        (13.35, 3.0, 42, [], 0.0, 0.7),                  # Beat 3b: Quiet dry pocket for Ctrl+R Redaction!
        (16.40, 2.4, 45, [57, 61, 64, 71], 0.36, 1.12),  # Beat 4a: Images Gallery bloom
        (18.80, 3.1, 38, [57, 61, 66, 69], 0.36, 1.12),  # Beat 4b: 3-step Annotator
        (21.90, 2.0, 42, [57, 61, 64, 68], 0.34, 1.05),  # Beat 4c: Offline OCR search
        (23.80, 2.3, 38, [57, 61, 64, 69], 0.36, 1.10),  # Beat 5a: Ctrl+B multi-select
        (26.00, 4.2, 40, [57, 59, 64, 66], 0.36, 1.08),  # Beat 5b: Real compiled Context Bundle
        (30.20, 4.2, 42, [57, 61, 64, 68], 0.33, 0.98),  # Beat 6: Local MCP + Audit verified
        (34.40, 3.0, 38, [57, 61, 66, 69], 0.35, 1.12),  # Beat 7: Dark <-> Light theme wipe
        (37.40, 2.55, 45, [57, 61, 64, 69, 73], 0.40, 0.92),  # Beat 8: Pure Aadd9 final lockup decay
    ]

    for start_s, dur_s, bass_m, notes, vel, bright in chords:
        add_stereo(music, pan_stereo(sub_pulse(bass_m, dur_s, vel=0.32 if vel > 0 else 0.24), 0.0), start_s)
        for i, m in enumerate(notes):
            pan = -0.35 + (i / max(1, len(notes) - 1)) * 0.70
            add_stereo(music, pan_stereo(felt_note(m, dur_s + 0.45, vel=vel * 0.44, bright=bright), pan), start_s + i * 0.020)

    # Gentle, unhurried 100 BPM pulse (step = 0.30s; skips redaction pocket & final hold)
    for step in range(int(37.2 / 0.30)):
        t = step * 0.30
        if 13.20 <= t < 16.35:
            continue
        if step % 4 == 0 and t >= 0.80:
            add_stereo(music, pan_stereo(soft_kick(0.20), 0.0), t)
        if step % 2 == 1 and t >= 3.4:
            add_stereo(music, pan_stereo(brush_tick(0.07), 0.16 if step % 4 == 1 else -0.16), t)

    # Sparse melodic plucks accenting key transitions
    plucks = [
        (0.85, 73, 0.20, -0.25), (3.45, 73, 0.22, -0.3), (5.25, 76, 0.22, 0.2),
        (7.05, 78, 0.22, -0.15), (8.75, 81, 0.24, 0.3), (16.45, 76, 0.24, -0.25),
        (23.85, 73, 0.22, -0.3), (24.55, 76, 0.24, 0.0), (25.25, 81, 0.26, 0.3),
        (26.05, 76, 0.24, 0.15), (30.25, 73, 0.20, -0.2), (35.00, 81, 0.24, 0.25),
        (37.40, 81, 0.22, 0.0),
    ]
    for t, m, v, pan in plucks:
        add_stereo(music, pan_stereo(pluck_note(m, 0.48, v), pan), t)

    cues = []
    def add_cue(t: float, name: str, clip: np.ndarray) -> None:
        add_stereo(fx, clip, t)
        cues.append({'t': round(t, 3), 'frame': int(round(t * FPS)), 'cue': name})

    # Beat 1
    add_cue(0.12, 'clip_snap_1', pan_stereo(key_tick(0.24, 0.92), -0.35))
    add_cue(0.32, 'clip_snap_2', pan_stereo(key_tick(0.26, 1.08), 0.0))
    add_cue(0.52, 'clip_snap_3', pan_stereo(key_tick(0.28, 1.22), 0.35))
    add_cue(0.80, 'seam_open', matte_sweep(0.50, 0.22, -0.5, 0.5, 1.15))
    add_cue(0.95, 'tote_land', pan_stereo(latch_thock(0.32, 168.0), 0.0))

    # Beat 2
    add_cue(3.40, 'bands_ts', matte_sweep(0.40, 0.17, -0.4, 0.4, 1.0))
    add_cue(5.20, 'bands_file', matte_sweep(0.40, 0.18, 0.4, -0.4, 1.1))
    add_cue(7.00, 'bands_md', matte_sweep(0.38, 0.17, -0.4, 0.4, 1.15))
    add_cue(9.35, 'color_swap', pan_stereo(latch_thock(0.30, 195.0), 0.2))

    # Beat 3
    add_cue(10.20, 'palette_open', pan_stereo(key_tick(0.28, 1.15), -0.1))
    add_cue(12.00, 'json_focus', pan_stereo(latch_thock(0.26, 160.0), 0.0))
    add_cue(13.38, 'ctrl_r_press', pan_stereo(key_tick(0.34, 1.25), -0.15))
    add_cue(13.48, 'redaction_matte', matte_sweep(1.10, 0.26, -0.65, 0.65, 1.25))
    add_cue(14.60, 'redacted_chime', pan_stereo(marker_tick(0.28, 1180.0), 0.15))

    # Beat 4
    add_cue(16.40, 'gallery_open', matte_sweep(0.42, 0.18, -0.4, 0.4, 1.0))
    add_cue(18.40, 'coarse_cut_annotator', pan_stereo(latch_thock(0.35, 150.0), 0.0))
    add_cue(19.30, 'annotate_step_1', pan_stereo(marker_tick(0.24, 940.0), -0.35))
    add_cue(20.15, 'annotate_step_2', pan_stereo(marker_tick(0.24, 1080.0), -0.15))
    add_cue(21.00, 'annotate_step_3', pan_stereo(marker_tick(0.26, 1260.0), 0.35))
    add_cue(21.90, 'ocr_match', pan_stereo(latch_thock(0.32, 185.0), 0.0))

    # Beat 5 (Honest Context Bundle!)
    add_cue(23.85, 'bundle_tick_1', pan_stereo(key_tick(0.26, 0.98), -0.3))
    add_cue(24.55, 'bundle_tick_2', pan_stereo(key_tick(0.28, 1.12), -0.1))
    add_cue(25.25, 'bundle_tick_3', pan_stereo(key_tick(0.30, 1.28), 0.15))
    add_cue(26.00, 'bundle_created', pan_stereo(latch_thock(0.34, 190.0), 0.0))
    add_cue(28.20, 'bundle_scroll', matte_sweep(0.55, 0.15, 0.2, -0.2, 0.95))

    # Beat 6
    add_cue(30.20, 'mcp_open', pan_stereo(latch_thock(0.30, 175.0), 0.0))
    add_cue(32.20, 'mcp_scroll', matte_sweep(0.55, 0.15, 0.2, -0.2, 0.95))

    # Beat 7
    add_cue(34.95, 'theme_wipe_light', matte_sweep(0.65, 0.22, -0.6, 0.6, 1.2))
    add_cue(36.35, 'theme_wipe_dark', matte_sweep(0.55, 0.18, 0.5, -0.5, 0.95))

    # Beat 8
    add_cue(37.40, 'logo_lock', pan_stereo(latch_thock(0.34, 158.0), 0.0))

    music_wet = music + soft_reverb(music) * 0.48
    mix = music_wet * 0.86 + fx * 0.92

    fade_n = int(0.65 * SR)
    fade = np.linspace(1.0, 0.0, fade_n, dtype=np.float32)[:, None]
    mix[-fade_n:] *= fade
    fx[-fade_n:] *= fade

    peak = max(float(np.max(np.abs(mix))), 1e-6)
    mix = mix / peak * 0.86
    fx_peak = max(float(np.max(np.abs(fx))), 1e-6)
    fx = fx / fx_peak * 0.78

    def write_wav(path: Path, arr: np.ndarray) -> None:
        pcm = np.clip(arr * 32767.0, -32768, 32767).astype('<i2')
        import wave
        with wave.open(str(path), 'wb') as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(pcm.tobytes())

    raw_wav = OUT_DIR / 'master_raw.wav'
    master_wav = OUT_DIR / 'master.wav'
    fx_wav = OUT_DIR / 'effects_stem.wav'
    write_wav(raw_wav, mix)
    write_wav(fx_wav, fx)

    subprocess.run([
        'ffmpeg', '-y', '-loglevel', 'error',
        '-i', str(raw_wav),
        '-af', 'loudnorm=I=-14.5:TP=-1.2:LRA=9',
        '-ar', str(SR), '-ac', '2', '-c:a', 'pcm_s16le',
        str(master_wav),
    ], check=True)
    raw_wav.unlink(missing_ok=True)

    (OUT_DIR / 'cues.json').write_text(json.dumps(cues, indent=2))
    print(f'Mastered {DURATION}s audio -> {master_wav} ({len(cues)} cues)')


if __name__ == '__main__':
    main()

"""Self-hosted procedural clipper SFX library synthesized cleanly at 48 kHz stereo PCM."""

from __future__ import annotations

import os
from pathlib import Path
import tempfile
import wave

import numpy as np

from .config import APP_DIR

SAMPLE_RATE = 48_000
PEAK_LINEAR = 0.84  # -1.5 dBFS headroom so main dialogue + SFX mix cleanly without clipping

SFX_CATALOG: list[dict] = [
    {"id": "whoosh_fast", "name": "Whoosh Cepat", "category": "transition", "category_label": "Transisi", "description": "Angin transisi cepat untuk teks atau ganti adegan", "duration": 0.32},
    {"id": "swoosh_soft", "name": "Swoosh Halus", "category": "transition", "category_label": "Transisi", "description": "Transisi udara lembut untuk podcast & edukasi", "duration": 0.42},
    {"id": "riser_whoosh", "name": "Riser Tension", "category": "transition", "category_label": "Transisi", "description": "Suara menanjak sebelum punchline atau reveal", "duration": 0.85},
    {"id": "rewind_zip", "name": "Rewind / Tape Zip", "category": "transition", "category_label": "Transisi", "description": "Efek mundur cepat ala kaset/timeline", "duration": 0.38},
    {"id": "boom_impact", "name": "Cinematic Boom", "category": "impact", "category_label": "Hentakan", "description": "Sub-bass dalam untuk judul hentak atau klimaks", "duration": 0.75},
    {"id": "vine_boom", "name": "Bass Hit Meme", "category": "impact", "category_label": "Hentakan", "description": "Hentakan bass ikonik untuk momen lucu/kaget", "duration": 0.65},
    {"id": "slam_hit", "name": "Slam Punch", "category": "impact", "category_label": "Hentakan", "description": "Pukulan rapat + sub cepat untuk animasi Hentak", "duration": 0.40},
    {"id": "glitch_cut", "name": "Digital Glitch", "category": "impact", "category_label": "Hentakan", "description": "Statik digital pendek untuk highlight gaming/edit", "duration": 0.24},
    {"id": "pop_bubble", "name": "Pop Gelembung", "category": "ui", "category_label": "Pop & UI", "description": "Pop renyah saat teks atau stiker muncul", "duration": 0.14},
    {"id": "click_tick", "name": "Klik CTA", "category": "ui", "category_label": "Pop & UI", "description": "Klik mekanis tajam untuk tombol & cursor outro", "duration": 0.08},
    {"id": "type_key", "name": "Ketik Mesin Tik", "category": "ui", "category_label": "Pop & UI", "description": "Ketukan tombol singkat untuk teks faktual", "duration": 0.07},
    {"id": "camera_shutter", "name": "Shutter Kamera", "category": "ui", "category_label": "Pop & UI", "description": "Jepretan kamera untuk freeze-frame atau foto", "duration": 0.18},
    {"id": "ding_chime", "name": "Ding / Chime", "category": "callout", "category_label": "Notifikasi", "description": "Lonceng bersih saat tips atau jawaban benar muncul", "duration": 0.55},
    {"id": "notify_ping", "name": "Notifikasi Ping", "category": "callout", "category_label": "Notifikasi", "description": "Ping dua nada modern untuk callout & pesan", "duration": 0.36},
    {"id": "news_alert", "name": "Breaking Alert", "category": "callout", "category_label": "Notifikasi", "description": "Nada perhatian cepat untuk hook berita & fakta", "duration": 0.52},
]

_SFX_BY_ID = {item["id"]: item for item in SFX_CATALOG}


def _fade(samples: np.ndarray, attack_s: float = 0.005, release_s: float = 0.015) -> np.ndarray:
    n = len(samples)
    a = min(n // 2, max(1, round(attack_s * SAMPLE_RATE)))
    r = min(n // 2, max(1, round(release_s * SAMPLE_RATE)))
    env = np.ones(n, dtype=np.float64)
    env[:a] = 0.5 - 0.5 * np.cos(np.pi * np.arange(a) / a)
    env[-r:] = 0.5 + 0.5 * np.cos(np.pi * np.arange(r) / r)
    return samples * env


def _swept_bandpass(noise: np.ndarray, t: np.ndarray, f_start: float, f_mid: float, f_end: float, bw: float = 0.55) -> np.ndarray:
    # Two-pole stateful resonator sweeping center frequency over time.
    dur = max(1e-4, t[-1])
    frac = t / dur
    fc = np.where(frac < 0.45, f_start + (f_mid - f_start) * (frac / 0.45), f_mid + (f_end - f_mid) * ((frac - 0.45) / 0.55))
    out = np.zeros_like(noise)
    y1 = y2 = 0.0
    r = max(0.75, min(0.97, 1.0 - bw * 0.12))
    two_pi_sr = 2.0 * np.pi / SAMPLE_RATE
    for i in range(len(noise)):
        c = 2.0 * r * np.cos(two_pi_sr * fc[i])
        y = (1.0 - r) * noise[i] + c * y1 - (r * r) * y2
        y2 = y1
        y1 = y
        out[i] = y
    return out


def _synth_stereo(sfx_id: str, duration: float) -> np.ndarray:
    n = max(1, round(duration * SAMPLE_RATE))
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    rng = np.random.default_rng(abs(hash(sfx_id)) & 0xFFFFFFFF)

    if sfx_id == "whoosh_fast":
        noise_l = rng.standard_normal(n)
        noise_r = 0.72 * noise_l + 0.28 * rng.standard_normal(n)
        env = np.sin(np.pi * (t / duration)) ** 1.35
        l = _swept_bandpass(noise_l, t, 240.0, 2600.0, 380.0, 0.7) * env
        r = _swept_bandpass(noise_r, t, 280.0, 2900.0, 420.0, 0.7) * env
    elif sfx_id == "swoosh_soft":
        noise_l = rng.standard_normal(n)
        noise_r = 0.78 * noise_l + 0.22 * rng.standard_normal(n)
        env = np.sin(np.pi * (t / duration)) ** 1.8
        l = _swept_bandpass(noise_l, t, 180.0, 1450.0, 260.0, 0.5) * env
        r = _swept_bandpass(noise_r, t, 200.0, 1550.0, 280.0, 0.5) * env
    elif sfx_id == "riser_whoosh":
        frac = t / duration
        noise = rng.standard_normal(n)
        env = (frac ** 2.2) * (1.0 - np.exp(-28.0 * (duration - t)))
        sweep = _swept_bandpass(noise, t, 150.0, 950.0, 3600.0, 0.65)
        tone = np.sin(2.0 * np.pi * np.cumsum(90.0 + 760.0 * (frac ** 2)) / SAMPLE_RATE) * 0.32
        sig = (sweep + tone) * env
        l, r = sig, sig * 0.96 + 0.04 * rng.standard_normal(n) * env
    elif sfx_id == "rewind_zip":
        frac = t / duration
        freq = 2400.0 * np.exp(-2.8 * frac) + 190.0
        flutter = 1.0 + 0.14 * np.sin(2.0 * np.pi * 28.0 * t)
        phase = 2.0 * np.pi * np.cumsum(freq * flutter) / SAMPLE_RATE
        env = np.sin(np.pi * frac) ** 0.9
        noise = _swept_bandpass(rng.standard_normal(n), t, 2800.0, 1100.0, 260.0, 0.6)
        sig = (0.65 * np.sin(phase) + 0.45 * noise) * env
        l, r = sig, np.roll(sig, 18)
    elif sfx_id == "boom_impact":
        freq = 36.0 + 105.0 * np.exp(-16.0 * t)
        sub = np.sin(2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE) * np.exp(-3.6 * t)
        hit = _swept_bandpass(rng.standard_normal(n), t, 900.0, 320.0, 90.0, 0.7) * np.exp(-14.0 * t)
        sig = np.tanh((sub * 1.3 + hit * 0.85) * 1.4)
        l, r = sig, sig * 0.98 + 0.02 * hit
    elif sfx_id == "vine_boom":
        freq = 44.0 + 125.0 * np.exp(-22.0 * t)
        sub = np.sin(2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE) * np.exp(-4.4 * t)
        thud = np.sin(2.0 * np.pi * np.cumsum(110.0 + 180.0 * np.exp(-40.0 * t)) / SAMPLE_RATE) * np.exp(-22.0 * t)
        sig = np.tanh((sub * 1.5 + thud * 0.6) * 1.8)
        l = r = sig
    elif sfx_id == "slam_hit":
        freq = 48.0 + 130.0 * np.exp(-26.0 * t)
        body = np.sin(2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE) * np.exp(-7.5 * t)
        crack = _swept_bandpass(rng.standard_normal(n), t, 2400.0, 1100.0, 280.0, 0.8) * np.exp(-34.0 * t)
        sig = np.tanh((body * 1.2 + crack * 1.4) * 1.5)
        l, r = sig, sig * 0.97 - 0.03 * crack
    elif sfx_id == "glitch_cut":
        steps = np.floor(t / 0.022).astype(int)
        freqs = 260.0 + ((steps * 173 + 41) % 13) * 195.0
        tone = np.sign(np.sin(2.0 * np.pi * np.cumsum(freqs) / SAMPLE_RATE)) * 0.45
        burst = rng.standard_normal(n) * np.where((steps % 2) == 0, 0.85, 0.25)
        env = np.exp(-9.0 * t) * (1.0 - 0.35 * ((steps % 3) == 1))
        l = (tone + burst) * env
        r = (np.roll(tone, 24) - burst * 0.8) * env
    elif sfx_id == "pop_bubble":
        freq = 320.0 + 720.0 * (1.0 - np.exp(-38.0 * t))
        sig = np.sin(2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE) * np.exp(-26.0 * t)
        l = r = sig
    elif sfx_id == "click_tick":
        sig = (
            np.sin(2.0 * np.pi * 1850.0 * t) * np.exp(-85.0 * t)
            + 0.65 * np.sin(2.0 * np.pi * 4100.0 * t) * np.exp(-120.0 * t)
            + 0.35 * rng.standard_normal(n) * np.exp(-140.0 * t)
        )
        l = r = sig
    elif sfx_id == "type_key":
        click = rng.standard_normal(n) * np.exp(-150.0 * t)
        body = np.sin(2.0 * np.pi * 1250.0 * t) * np.exp(-72.0 * t)
        sig = 0.8 * click + 0.6 * body
        l = r = sig
    elif sfx_id == "camera_shutter":
        t2 = np.maximum(0.0, t - 0.048)
        m2 = (t >= 0.048).astype(np.float64)
        s1 = (rng.standard_normal(n) * 0.9 + np.sin(2.0 * np.pi * 1400.0 * t) * 0.5) * np.exp(-95.0 * t)
        s2 = (rng.standard_normal(n) * 0.85 + np.sin(2.0 * np.pi * 2100.0 * t2) * 0.45) * np.exp(-110.0 * t2) * m2
        l, r = s1 + 0.9 * s2, 0.9 * s1 + s2
    elif sfx_id == "ding_chime":
        f0 = 1046.5  # C6
        sig = (
            np.sin(2.0 * np.pi * f0 * t) * np.exp(-6.5 * t)
            + 0.45 * np.sin(2.0 * np.pi * f0 * 2.0 * t) * np.exp(-9.5 * t)
            + 0.25 * np.sin(2.0 * np.pi * f0 * 3.01 * t) * np.exp(-14.0 * t)
        )
        l, r = sig, sig * 0.98
    elif sfx_id == "notify_ping":
        t2 = np.maximum(0.0, t - 0.09)
        m2 = (t >= 0.09).astype(np.float64)
        n1 = (np.sin(2.0 * np.pi * 880.0 * t) + 0.25 * np.sin(2.0 * np.pi * 1760.0 * t)) * np.exp(-14.0 * t)
        n2 = (np.sin(2.0 * np.pi * 1318.5 * t2) + 0.25 * np.sin(2.0 * np.pi * 2637.0 * t2)) * np.exp(-8.5 * t2) * m2
        sig = n1 + 0.9 * n2
        l, r = sig, sig * 0.96
    elif sfx_id == "news_alert":
        t2 = np.maximum(0.0, t - 0.14)
        m2 = (t >= 0.14).astype(np.float64)
        p1 = (np.sin(2.0 * np.pi * 740.0 * t) + 0.35 * np.sin(2.0 * np.pi * 1480.0 * t)) * np.exp(-12.0 * t)
        p2 = (np.sin(2.0 * np.pi * 987.77 * t2) + 0.35 * np.sin(2.0 * np.pi * 1975.5 * t2)) * np.exp(-7.5 * t2) * m2
        sig = np.tanh((p1 + p2) * 1.15)
        l, r = sig, sig * 0.97
    else:
        raise ValueError(f"unknown builtin sfx: {sfx_id}")

    l = _fade(l - float(np.mean(l)), 0.004, 0.015)
    r = _fade(r - float(np.mean(r)), 0.004, 0.015)
    stereo = np.column_stack((l, r))
    peak = float(np.max(np.abs(stereo)))
    if peak > 1e-6:
        stereo = stereo * (PEAK_LINEAR / peak)
    return stereo


def ensure_sfx(sfx_id: str) -> Path:
    """Return path to cached built-in WAV for sfx_id, synthesizing atomically on first use."""
    meta = _SFX_BY_ID.get(sfx_id)
    if meta is None:
        raise ValueError(f"unknown builtin sfx: {sfx_id}")
    sfx_dir = APP_DIR / "builtin-sfx"
    sfx_dir.mkdir(parents=True, exist_ok=True)
    target = (sfx_dir / f"{sfx_id}_v1.wav").resolve()
    if target.is_file() and target.stat().st_size > 44:
        return target
    audio = _synth_stereo(sfx_id, float(meta["duration"]))
    pcm = np.clip(np.round(audio * 32767.0), -32767, 32767).astype("<i2")
    fd, tmp_name = tempfile.mkstemp(prefix=f"{sfx_id}-", suffix=".wav", dir=sfx_dir)
    os.close(fd)
    try:
        with wave.open(tmp_name, "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(SAMPLE_RATE)
            wf.writeframes(pcm.tobytes())
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return target


def sfx_library() -> list[dict]:
    """Ensure all built-in SFX exist on disk and return catalog metadata + paths + URLs."""
    items = []
    for meta in SFX_CATALOG:
        path = ensure_sfx(meta["id"])
        items.append({**meta, "path": str(path), "url": f"/api/sfx/builtin/{meta['id']}"})
    return items

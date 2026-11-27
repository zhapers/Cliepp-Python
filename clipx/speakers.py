"""Manual labels first, bounded approximate voice grouping otherwise."""

import math
import subprocess

from .captions import chunk_words
from .config import ffmpeg
from .media import Cancelled, CREATE_NO_WINDOW, child_process

MAX_SECONDS = 1800
MAX_SPEAKERS = 6
SEPARATION = .48


def _cluster_voices(x, pitches, max_k=MAX_SPEAKERS):
    """Cluster voice blocks into 1..max_k distinct speakers using pitch and vocal timbre."""
    import numpy as np
    n = len(pitches)
    groups = np.zeros(n, dtype=int)
    if n < 4:
        return groups
    total = float((x ** 2).sum())
    if total <= 1e-8:
        return groups

    pitch_arr = np.array(pitches, dtype=float)
    voiced = pitch_arr > 0
    best_groups = groups
    prev_sse = total
    max_clusters = min(max_k, n // 2)

    for k in range(2, max_clusters + 1):
        # Deterministic farthest-point seeding anchored at extreme pitch/norm blocks.
        if np.any(voiced):
            v_idx = np.flatnonzero(voiced)
            seeds = [int(v_idx[np.argmin(pitch_arr[v_idx])])]
        else:
            seeds = [int(np.argmin((x ** 2).sum(axis=1)))]
        for _ in range(1, k):
            d2 = np.min([((x - x[s]) ** 2).sum(axis=1) for s in seeds], axis=0)
            seeds.append(int(np.argmax(d2)))
        centers = x[seeds].copy()
        cand = np.zeros(n, dtype=int)
        for _ in range(24):
            cand = np.argmin(((x[:, None] - centers) ** 2).sum(axis=2), axis=1)
            counts = [int(np.sum(cand == i)) for i in range(k)]
            if any(c == 0 for c in counts):
                break
            centers = np.array([x[cand == i].mean(axis=0) for i in range(k)])
        counts = [int(np.sum(cand == i)) for i in range(k)]
        if any(c < 2 for c in counts):
            continue

        sse = float(((x - centers[cand]) ** 2).sum())
        if 1.0 - sse / total < SEPARATION:
            continue

        # Ensure every cluster pair genuinely differs in pitch OR spectral vocal timbre.
        timbre = x[:, :-1]  # Exclude log-pitch feature when testing pure timbre distance.
        timbre_dim = max(1, timbre.shape[1])
        distinct = True
        for i in range(k):
            for j in range(i + 1, k):
                vi, vj = voiced & (cand == i), voiced & (cand == j)
                pitch_diff = False
                if np.any(vi) and np.any(vj):
                    pi, pj = float(np.median(pitch_arr[vi])), float(np.median(pitch_arr[vj]))
                    pitch_diff = min(pi, pj) > 0 and max(pi, pj) / min(pi, pj) >= 1.18
                ti, tj = timbre[cand == i].mean(axis=0), timbre[cand == j].mean(axis=0)
                timbre_dist = float(np.sum((ti - tj) ** 2)) / timbre_dim
                if not pitch_diff and timbre_dist < 1.35:
                    distinct = False
                    break
            if not distinct:
                break
        if not distinct:
            continue

        gain = (prev_sse - sse) / total
        min_gain = SEPARATION if k == 2 and best_groups is groups else max(0.06, 0.24 / k)
        if gain >= min_gain:
            best_groups = cand
            prev_sse = sse
    return best_groups


def detect(video, clip, words, style=None, cancel=None):
    import numpy as np
    start, end = clip["start"], clip["end"]
    words = [w for w in words if w["e"] > start and w["s"] < end]
    if len(words) > 5000 or end - start > MAX_SECONDS:
        raise ValueError("Speaker split needs at most 5000 words and a 30 minute clip")
    if cancel is not None and cancel.is_set():
        raise Cancelled("cancelled")
    labels = [w.get("speaker", w.get("sp")) for w in words]
    if any(label is not None for label in labels):
        reserved = {label for label in labels if type(label) is int and 1 <= label <= 6}
        names, spans, last = {}, [], 1
        for w, label in zip(words, labels):
            if label is not None:
                if isinstance(label, int) and not isinstance(label, bool) and 1 <= label <= 6:
                    last = label
                else:
                    name = str(label)
                    if name not in names:
                        free = sorted(set(range(1, 7)) - reserved - set(names.values()))
                        if not free:
                            raise ValueError("Speaker split supports at most 6 speaker labels")
                        names[name] = free[0]
                    last = names[name]
            spans.append([max(start, w["s"]), min(end, w["e"]), last])
        method = "labels"
    else:
        blocks = chunk_words(words, max_words=int((style or {}).get("max_words", 3)), overrides=(style or {}).get("words"))
        if not blocks:
            return {"speakers": [], "tracks_needed": [], "method": "voice"}
        # ponytail: one <=30-minute mono PCM buffer (~110 MiB); stream chunks if longer clips become necessary.
        with child_process([ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-t", str(end - start),
                            "-i", str(video), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"], cancel,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW) as process:
            raw, errors = process.communicate()
            if process.returncode:
                raise ValueError("Cannot decode speaker audio: " + errors.decode(errors="replace")[-500:])
        pcm = np.frombuffer(raw, dtype=np.float32)
        freqs = np.fft.rfftfreq(512, d=1.0 / 16000)
        features, pitches = [], []
        for block in blocks:
            if cancel is not None and cancel.is_set():
                raise Cancelled("cancelled")
            a, b = max(start, block[0]["s"]), min(end, block[-1]["e"])
            audio = pcm[max(0, int((a - start) * 16000)):max(0, int((b - start) * 16000))]
            # At most 96 frames per block; capture multi-band spectral shape, centroid, rolloff, and F0.
            offsets = np.linspace(0, max(0, len(audio) - 512), min(96, max(1, len(audio) // 160)), dtype=int)
            frames = np.array([np.pad(audio[o:o + 512], (0, max(0, 512 - len(audio[o:o + 512])))) for o in offsets])
            spectrum = np.abs(np.fft.rfft(frames * np.hanning(512))) ** 2
            bands = [np.log1p(spectrum[:, lo:hi].mean()) for lo, hi in zip((2, 5, 9, 16, 28, 48, 80, 128), (5, 9, 16, 28, 48, 80, 128, 257))]
            spec_mean = spectrum.mean(axis=0) + 1e-12
            centroid = float(np.sum(freqs * spec_mean) / np.sum(spec_mean))
            cum = np.cumsum(spec_mean)
            rolloff = float(freqs[min(len(freqs) - 1, int(np.searchsorted(cum, 0.85 * cum[-1])))])
            pitch = []
            for frame in frames:
                frame = frame - frame.mean()
                if np.mean(frame ** 2) < 1e-6:
                    continue
                corr = np.correlate(frame, frame, "full")[511:]
                lag = int(np.argmax(corr[30:229])) + 30
                if corr[lag] > .32 * corr[0]:
                    pitch.append(16000 / lag)
            hz = float(np.median(pitch)) if pitch else 0.0
            pitches.append(hz)
            features.append([*bands, math.log(max(50.0, centroid)), math.log(max(100.0, rolloff)), hz])
        feat = np.array(features, dtype=float)
        voiced_mask = feat[:, -1] > 0
        # Impute neutral median log-pitch on unvoiced blocks so spectral timbre continues working across pauses.
        neutral_log_hz = math.log(float(np.median(feat[voiced_mask, -1]))) if np.any(voiced_mask) else 0.0
        feat[:, -1] = np.where(voiced_mask, np.log(np.maximum(1.0, feat[:, -1])) * 3.5, neutral_log_hz * 3.5)
        feat -= feat.mean(axis=0)
        scale = np.maximum(feat.std(axis=0), .2)
        feat /= scale
        groups = _cluster_voices(feat, pitches)
        remap = {}
        spans = []
        for block, group in zip(blocks, groups):
            group = int(group)
            remap.setdefault(group, len(remap) + 1)
            spans.append([max(start, block[0]["s"]), min(end, block[-1]["e"]), remap[group]])
        method = "voice"
    merged = []
    for a, b, n in spans:
        if b <= a:
            continue
        if merged and merged[-1][2] == n:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            if merged:
                a = max(a, merged[-1][1])
            if b > a:
                merged.append([a, b, n])
    if len(merged) > 500:
        raise ValueError("Speaker split supports at most 500 speaker spans")
    return {"speakers": merged, "tracks_needed": sorted({s[2] for s in merged}), "method": method}

"""MediaPipe face tracking turned into an ffmpeg crop-x expression."""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import sys
import threading
import time
import atexit
from contextlib import contextmanager
from pathlib import Path

from . import storage
from .config import APP_DIR, ffmpeg
from .media import CREATE_NO_WINDOW, Cancelled, VideoInfo, child_process

SAMPLE_FPS = 6
SAMPLE_WIDTH = 480
KEYFRAME_STEP = 0.5
MAX_TERMS = 80
_detector_lock = threading.Lock()
_face_detector = None


def _close_detector():
    global _face_detector
    with _detector_lock:
        if _face_detector is not None:
            _face_detector.close()
            _face_detector = None


def release_detector():
    """Close cached MediaPipe detector so native TFLite memory returns to the OS."""
    _close_detector()


atexit.register(_close_detector)


@contextmanager
def _detector(cancel=None, deadline=None):
    global _face_detector
    while True:
        if cancel is not None and cancel.is_set():
            raise Cancelled("face sampling cancelled")
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError("face sampling timed out")
        if _detector_lock.acquire(timeout=.1):
            break
    try:
        if _face_detector is None:
            from mediapipe.tasks.python import BaseOptions, vision
            remaining = 30 if deadline is None else max(.01, deadline - time.monotonic())
            options = vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=str(_model(remaining))),
                                                 min_detection_confidence=.5)
            _face_detector = vision.FaceDetector.create_from_options(options)
        yield _face_detector
    finally:
        _detector_lock.release()


def _even(value: float) -> int:
    number = int(round(value))
    return max(2, number - number % 2)


MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/face_detector/"
    "blaze_face_short_range/float16/latest/blaze_face_short_range.tflite"
)
MODEL_PATH = APP_DIR / "models" / "blaze_face_short_range.tflite"
_DEFAULT_MODEL_PATH = MODEL_PATH


def _model(timeout=30) -> Path:
    model_path = MODEL_PATH if MODEL_PATH != _DEFAULT_MODEL_PATH else (
        storage.vision_models_dir() / "blaze_face_short_range.tflite"
    )
    bundled = Path(getattr(sys, "_MEIPASS", "")) / "models" / model_path.name
    if bundled.is_file():
        return bundled
    if not model_path.exists():
        import urllib.request

        model_path.parent.mkdir(parents=True, exist_ok=True)
        partial = model_path.with_suffix(".part")
        try:
            with urllib.request.urlopen(MODEL_URL, timeout=timeout) as response, partial.open("wb") as output:
                shutil.copyfileobj(response, output)
            os.replace(partial, model_path)
        finally:
            partial.unlink(missing_ok=True)
    return model_path


def _samples(video: Path, start: float, duration: float, height: int,
             cancel: threading.Event | None = None) -> list[float | None]:
    if cancel is not None and cancel.is_set():
        raise Cancelled("cancelled")
    try:
        import numpy as np
        import mediapipe as mp
    except ImportError as error:
        raise RuntimeError(
            "face tracking needs mediapipe and numpy: pip install mediapipe numpy"
        ) from error

    command = [
        ffmpeg(),
        "-v",
        "error",
        "-ss",
        f"{start:.3f}",
        "-i",
        str(video.resolve()),
        "-t",
        f"{duration:.3f}",
        "-an",
        "-vf",
        f"fps={SAMPLE_FPS},scale={SAMPLE_WIDTH}:{height}",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
    ]
    frame_bytes = SAMPLE_WIDTH * height * 3
    centres: list[float | None] = []
    with child_process(command, cancel, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       creationflags=CREATE_NO_WINDOW) as process:
        assert process.stdout is not None
        with _detector(cancel) as detector:
            while True:
                if cancel is not None and cancel.is_set():
                    raise Cancelled("cancelled")
                buffer = process.stdout.read(frame_bytes)
                if len(buffer) < frame_bytes:
                    break
                frame = np.frombuffer(buffer, dtype=np.uint8).reshape(height, SAMPLE_WIDTH, 3)
                # short-range BlazeFace expects ~square input: scan overlapping square tiles
                side = min(height, SAMPLE_WIDTH)
                steps = max(1, round(SAMPLE_WIDTH / side * 1.5))
                offsets = sorted({round(i * (SAMPLE_WIDTH - side) / max(1, steps - 1)) for i in range(steps)})
                boxes = []
                for offset in offsets:
                    if cancel is not None and cancel.is_set():
                        raise Cancelled("cancelled")
                    tile = np.ascontiguousarray(frame[:, offset : offset + side])
                    result = detector.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=tile))
                    boxes += [(offset, d.bounding_box) for d in result.detections]
                centre = None
                if boxes:
                    offset, best = max(boxes, key=lambda item: item[1].width * item[1].height)
                    centre = (offset + best.origin_x + best.width / 2) / SAMPLE_WIDTH
                centres.append(centre)
        code = process.wait()
        if cancel is not None and cancel.is_set():
            raise Cancelled("cancelled")
        if code:
            raise RuntimeError(f"face sampling ffmpeg exited with {code}")
    return centres


def _interpolate(samples: list[float | None], duration: float, step: float) -> list[tuple[float, float]]:
    known = [(index / SAMPLE_FPS, value) for index, value in enumerate(samples) if value is not None]
    if not known:
        return []
    points: list[tuple[float, float]] = []
    t = 0.0
    index = 0
    while t <= duration:
        while index + 1 < len(known) and known[index + 1][0] <= t:
            index += 1
        if index + 1 < len(known):
            t0, v0 = known[index]
            t1, v1 = known[index + 1]
            ratio = 0.0 if t1 <= t0 else max(0.0, min(1.0, (t - t0) / (t1 - t0)))
            points.append((t, v0 + (v1 - v0) * ratio))
        else:
            points.append((t, known[-1][1]))
        t += step
    return points


def _median(values: list[float], window: int = 5) -> list[float]:
    radius = window // 2
    output = []
    for index in range(len(values)):
        chunk = values[max(0, index - radius) : index + radius + 1]
        output.append(sorted(chunk)[len(chunk) // 2])
    return output


def _smooth(points: list[tuple[float, float]], alpha: float = 0.35) -> list[tuple[float, float]]:
    if not points:
        return points
    ys = _median([value for _, value in points])
    smoothed = []
    current = ys[0]
    for value in ys:
        current += alpha * (value - current)
        smoothed.append(current)
    return [(t, value) for (t, _), value in zip(points, smoothed)]


def _compress(keyframes: list[tuple[float, float]], threshold: float) -> list[tuple[float, float]]:
    kept = [keyframes[0]]
    for t, value in keyframes[1:]:
        if abs(value - kept[-1][1]) >= threshold:
            kept.append((t, value))
    if kept[-1][0] != keyframes[-1][0]:
        kept.append(keyframes[-1])
    return kept


def bounded_path_expression(points, max_x):
    threshold = 1.0
    kept = _compress(points, threshold)
    while len(kept) > MAX_TERMS:
        threshold *= 1.5
        kept = _compress(points, threshold)
    return path_expression(kept, max_x)


def path_expression(keyframes: list[tuple[float, float]], max_x: float) -> str:
    """Piecewise-linear crop x as a sum of clamped ramps (ffmpeg expression)."""
    if not keyframes:
        return f"{max_x / 2:.1f}"
    base = keyframes[0][1]
    terms = []
    for (t0, x0), (t1, x1) in zip(keyframes, keyframes[1:]):
        span = t1 - t0
        if span <= 0:
            continue
        slope = (x1 - x0) / span
        if abs(slope) < 0.001:
            continue
        terms.append(f"({slope:.3f})*clip(t-{t0:.2f},0,{span:.2f})")
    expression = f"{base:.1f}"
    if terms:
        expression += "+" + "+".join(terms)
    return f"clip({expression},0,{max_x:.0f})"


def track(video: Path, info: VideoInfo, start: float, duration: float,
          cancel: threading.Event | None = None) -> list[list[float]]:
    height = _even(SAMPLE_WIDTH * info.height / info.width)
    centres = _samples(video, start, duration, height, cancel)
    points = _interpolate(centres, duration, KEYFRAME_STEP)
    if not points:
        return []
    smoothed = _smooth(points)
    threshold = 6.0 / info.width
    keyframes = _compress(smoothed, threshold)
    while len(keyframes) > MAX_TERMS:
        threshold *= 1.5
        keyframes = _compress(smoothed, threshold)
    return [[t, max(0.0, min(1.0, value))] for t, value in keyframes]


def layout_faces(video: Path, width: int, height: int, start: float, end: float,
                 timeout: float = 20, cancel: threading.Event | None = None) -> list[dict]:
    import numpy as np
    import mediapipe as mp

    deadline = time.monotonic() + timeout
    scale = 480 / max(width, height)
    width, height = _even(width * scale), _even(height * scale)
    boxes = []
    with _detector(cancel, deadline) as detector:
        for index in range(5):
            if cancel is not None and cancel.is_set():
                raise Cancelled("face sampling cancelled")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("face sampling timed out")
            result = subprocess.run([ffmpeg(), "-v", "error", "-nostdin", "-ss",
                str(start + (end - start) * (index + .5) / 5), "-i", str(video.resolve()),
                "-frames:v", "1", "-vf", f"scale={width}:{height}", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=remaining, creationflags=CREATE_NO_WINDOW)
            if result.returncode:
                raise RuntimeError("face sampling ffmpeg failed")
            if len(result.stdout) != width * height * 3:
                continue
            frame = np.frombuffer(result.stdout, dtype=np.uint8).reshape(height, width, 3)
            side = min(width, height)
            steps = max(1, math.ceil(max(width, height) / side * 1.5))
            for step in range(steps):
                if cancel is not None and cancel.is_set():
                    raise Cancelled("face sampling cancelled")
                if time.monotonic() >= deadline:
                    raise TimeoutError("face sampling timed out")
                x = round(step * (width - side) / max(1, steps - 1))
                y = round(step * (height - side) / max(1, steps - 1))
                tile = np.ascontiguousarray(frame[y:y + side, x:x + side])
                detected = detector.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=tile))
                for detection in detected.detections:
                    box = detection.bounding_box
                    left, top = max(0, (x + box.origin_x) / width), max(0, (y + box.origin_y) / height)
                    right = min(1, (x + box.origin_x + box.width) / width)
                    bottom = min(1, (y + box.origin_y + box.height) / height)
                    if right <= left or bottom <= top:
                        continue
                    candidate = [left, top, right, bottom]
                    for old in boxes:
                        intersection = max(0, min(right, old[2]) - max(left, old[0])) * max(0, min(bottom, old[3]) - max(top, old[1]))
                        area = min((right - left) * (bottom - top), (old[2] - old[0]) * (old[3] - old[1]))
                        if intersection > .35 * area:
                            old[:] = [min(left, old[0]), min(top, old[1]), max(right, old[2]), max(bottom, old[3])]
                            break
                    else:
                        if len(boxes) < 20:
                            boxes.append(candidate)
    if time.monotonic() >= deadline:
        raise TimeoutError("face sampling timed out")
    boxes = sorted(boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True)[:4]
    faces = []
    for left, top, right, bottom in boxes:
        bw, bh = max(.05, right - left), max(.05, bottom - top)
        x, y = min(.95, max(0, left - bw * .6)), min(.95, max(0, top - bh * .35))
        right, bottom = min(1, max(x + .05, right + bw * .6)), min(1, max(y + .05, bottom + bh * 1.5))
        faces.append({"x": x, "y": y, "w": right - x, "h": bottom - y})
    return sorted(faces, key=lambda box: box["x"])


def _extract_patch(frame, cx: float, cy: float, pw: float, ph: float, side: int = 16):
    import numpy as np

    h, w = frame.shape[:2]
    pw = max(4.0, min(float(w), float(pw)))
    ph = max(4.0, min(float(h), float(ph)))
    sx = max(0.0, min(w - pw, cx - pw / 2.0))
    sy = max(0.0, min(h - ph, cy - ph / 2.0))
    xs = np.clip(np.round(sx + (np.arange(side) + 0.5) * (pw / side)).astype(np.intp), 0, w - 1)
    ys = np.clip(np.round(sy + (np.arange(side) + 0.5) * (ph / side)).astype(np.intp), 0, h - 1)
    patch = frame[ys[:, None], xs[None, :]].astype(np.float32)
    return patch, float(patch.std())


def _patch_zncc(a, b) -> float:
    import numpy as np

    da = a - float(a.mean())
    db = b - float(b.mean())
    denom = math.sqrt(float((da * da).sum()) * float((db * db).sum()))
    if denom < 1e-5:
        return 0.0
    return float((da * db).sum()) / denom


def _search_template_ncc(frame, tpl, cx: float, cy: float, pw: float, ph: float, radius: float) -> tuple[float, float, float]:
    import numpy as np

    h, w = frame.shape[:2]
    th, tw = tpl.shape[:2]
    pw = max(4.0, min(float(w), float(pw)))
    ph = max(4.0, min(float(h), float(ph)))
    dx_step, dy_step = pw / tw, ph / th
    sx0 = max(0.0, cx - radius - pw / 2.0)
    sy0 = max(0.0, cy - radius - ph / 2.0)
    sx1 = min(float(w), cx + radius + pw / 2.0)
    sy1 = min(float(h), cy + radius + ph / 2.0)
    rw = max(tw, int(math.ceil((sx1 - sx0) / dx_step)))
    rh = max(th, int(math.ceil((sy1 - sy0) / dy_step)))
    xs = np.clip(np.round(sx0 + (np.arange(rw) + 0.5) * dx_step).astype(np.intp), 0, w - 1)
    ys = np.clip(np.round(sy0 + (np.arange(rh) + 0.5) * dy_step).astype(np.intp), 0, h - 1)
    roi = frame[ys[:, None], xs[None, :]].astype(np.float32)
    if roi.shape[0] < th or roi.shape[1] < tw:
        return cx, cy, 0.0
    dt = tpl - float(tpl.mean())
    t_norm = math.sqrt(float((dt * dt).sum()))
    if t_norm < 1e-5:
        return cx, cy, 0.0

    windows = np.lib.stride_tricks.sliding_window_view(roi, (th, tw, 3))[:, :, 0, :, :, :]
    ny, nx = windows.shape[:2]
    n_pix = float(th * tw * 3)
    inv_r2 = 1.0 / max(radius * radius, 1.0)

    def eval_grid(gy0: int, gy1: int, gx0: int, gx1: int, stride: int):
        sub = windows[gy0:gy1:stride, gx0:gx1:stride]
        dot = np.einsum("ijhwc,hwc->ij", sub, dt)
        s1 = sub.sum(axis=(2, 3, 4))
        s2 = np.einsum("ijhwc,ijhwc->ij", sub, sub)
        var = np.maximum(1e-5, s2 - (s1 * s1) / n_pix)
        zncc = dot / (t_norm * np.sqrt(var))
        ys_idx = np.arange(gy0, gy1, stride, dtype=np.float32)
        xs_idx = np.arange(gx0, gx1, stride, dtype=np.float32)
        cy_grid = sy0 + ys_idx * dy_step + ph / 2.0
        cx_grid = sx0 + xs_idx * dx_step + pw / 2.0
        dist2 = (cy_grid[:, None] - cy) ** 2 + (cx_grid[None, :] - cx) ** 2
        score = zncc - 0.08 * (dist2 * inv_r2)
        iy, ix = np.unravel_index(int(np.argmax(score)), score.shape)
        by, bx = gy0 + iy * stride, gx0 + ix * stride
        return by, bx, float(zncc[iy, ix])

    cs = 3 if max(ny, nx) > 120 else (2 if max(ny, nx) > 20 else 1)
    by, bx, best_z = eval_grid(0, ny, 0, nx, cs)
    if cs > 1:
        by, bx, best_z = eval_grid(max(0, by - cs), min(ny, by + cs + 1), max(0, bx - cs), min(nx, bx + cs + 1), 1)
    best_cx = max(0.0, min(float(w), sx0 + bx * dx_step + pw / 2.0))
    best_cy = max(0.0, min(float(h), sy0 + by * dy_step + ph / 2.0))
    return best_cx, best_cy, best_z


def _detect_in_roi(detector, mp_mod, frame, cx: float, cy: float, win_side: int) -> list[tuple[float, float, float, float]]:
    import numpy as np

    h, w = frame.shape[:2]
    side = max(16, min(int(win_side), w, h))
    x0 = max(0, min(w - side, int(round(cx - side / 2.0))))
    y0 = max(0, min(h - side, int(round(cy - side / 2.0))))
    tile = np.ascontiguousarray(frame[y0:y0 + side, x0:x0 + side])
    result = detector.detect(mp_mod.Image(image_format=mp_mod.ImageFormat.SRGB, data=tile))
    detections = []
    for d in result.detections:
        b = d.bounding_box
        if b.width <= 0 or b.height <= 0:
            continue
        detections.append((x0 + b.origin_x + b.width / 2.0, y0 + b.origin_y + b.height / 2.0, float(b.width), float(b.height)))
    return detections


def track_box(video, width, height, start, end, box, cancel=None, timeout=20, ref_time=None, fallback_template=True):
    """Lock onto the marked target on the reference frame and follow it frame-by-frame across the full source frame."""
    import mediapipe as mp
    import numpy as np

    deadline = time.monotonic() + timeout
    fps = min(5.0, 599.0 / max(.001, end - start))
    scale = min(1.0, 480.0 / max(1, width, height))
    dw, dh = _even(width * scale), _even(height * scale)
    bx, by = box["x"] * dw, box["y"] * dh
    bw, bh = max(8.0, box["w"] * dw), max(8.0, box["h"] * dh)
    bcx, bcy = bx + bw / 2.0, by + bh / 2.0
    ref_idx = 0 if ref_time is None else max(0, min(599, int(round(max(0.0, float(ref_time)) * fps))))
    vf = f"fps={fps}" if (dw == width and dh == height) else f"fps={fps},scale={dw}:{dh}"
    frame_bytes = dw * dh * 3

    def check_limits():
        if cancel is not None and cancel.is_set():
            raise Cancelled("tracking cancelled")
        if time.monotonic() >= deadline:
            raise TimeoutError("tracking timed out")

    def init_lock(detector, frame):
        win_side = max(int(max(bw, bh) * 1.6), int(min(dw, dh) * 0.35))
        cands = _detect_in_roi(detector, mp, frame, bcx, bcy, win_side)
        inside = [c for c in cands if bx - 0.15 * bw <= c[0] <= bx + 1.15 * bw and by - 0.15 * bh <= c[1] <= by + 1.15 * bh]
        if inside:
            fx, fy, fw, fh = min(inside, key=lambda c: math.hypot((c[0] - bcx) / max(bw, 1.0), (c[1] - bcy) / max(bh, 1.0)))
            tfw, tfh = max(8.0, fw), max(8.0, fh)
            tpl, std = _extract_patch(frame, fx, fy, tfw, tfh, 16)
            return {
                "mode": "face", "cur_x": fx, "cur_y": fy, "vx": 0.0, "vy": 0.0,
                "tfw": tfw, "tfh": tfh, "off_x": bcx - fx, "off_y": bcy - fy,
                "anchor_tpl": tpl, "live_tpl": tpl.copy(), "blended_tpl": tpl.copy(), "anchor_std": std,
            }
        if fallback_template:
            tfw, tfh = max(12.0, bw * 0.65), max(12.0, bh * 0.65)
            tpl, std = _extract_patch(frame, bcx, bcy, tfw, tfh, 16)
            if std >= 3.5:
                return {
                    "mode": "template", "cur_x": bcx, "cur_y": bcy, "vx": 0.0, "vy": 0.0,
                    "tfw": tfw, "tfh": tfh, "off_x": 0.0, "off_y": 0.0,
                    "anchor_tpl": tpl, "live_tpl": tpl.copy(), "blended_tpl": tpl.copy(), "anchor_std": std,
                }
        return {"mode": "pending"}

    def step(detector, frame, state):
        if state["mode"] == "pending":
            fresh = init_lock(detector, frame)
            if fresh["mode"] == "pending":
                return state, None
            state.clear()
            state.update(fresh)
            return state, (state["cur_x"] + state["off_x"], state["cur_y"] + state["off_y"])

        px = max(0.0, min(dw - 1.0, state["cur_x"] + 0.3 * state["vx"]))
        py = max(0.0, min(dh - 1.0, state["cur_y"] + 0.3 * state["vy"]))
        ref_span = max(state["tfw"], state["tfh"], min(bw, bh) * 0.4, 16.0)
        matched = False

        if state["mode"] == "face":
            win_side = int(max(min(dw, dh) * 0.35, min(min(dw, dh), ref_span * 3.5)))
            cands = _detect_in_roi(detector, mp, frame, px, py, win_side)
            best = None
            for fx, fy, fw, fh in cands:
                dist = math.hypot(fx - px, fy - py) / max(ref_span, 1.0)
                if dist > 1.6:
                    continue
                size_ratio = max(fw / max(state["tfw"], 1.0), state["tfw"] / max(fw, 1.0))
                if size_ratio > 2.2:
                    continue
                if state["anchor_std"] >= 3.5:
                    cand_patch, _ = _extract_patch(frame, fx, fy, fw, fh, 16)
                    corr = _patch_zncc(cand_patch, state["blended_tpl"])
                    if corr < 0.20:
                        continue
                else:
                    cand_patch, corr = None, 0.5
                score = corr * 0.55 - dist * 0.35 - abs(math.log(max(fw, 1.0) / max(state["tfw"], 1.0))) * 0.15
                if best is None or score > best[0]:
                    best = (score, fx, fy, fw, fh, corr, cand_patch)
            if best is not None:
                _, fx, fy, fw, fh, corr, cand_patch = best
                state["vx"], state["vy"] = fx - state["cur_x"], fy - state["cur_y"]
                state["cur_x"], state["cur_y"] = fx, fy
                state["tfw"] = 0.85 * state["tfw"] + 0.15 * fw
                state["tfh"] = 0.85 * state["tfh"] + 0.15 * fh
                if cand_patch is not None and corr >= 0.65:
                    state["live_tpl"] = 0.92 * state["live_tpl"] + 0.08 * cand_patch
                    state["blended_tpl"] = 0.65 * state["anchor_tpl"] + 0.35 * state["live_tpl"]
                matched = True

        if not matched and fallback_template and state["anchor_std"] >= 3.5:
            radius = max(24.0, min(max(dw, dh) * 0.30, ref_span * 1.4))
            nx, ny, zncc = _search_template_ncc(frame, state["blended_tpl"], px, py, state["tfw"], state["tfh"], radius)
            if zncc >= 0.45:
                state["vx"], state["vy"] = nx - state["cur_x"], ny - state["cur_y"]
                state["cur_x"], state["cur_y"] = nx, ny
                if zncc >= 0.72:
                    mpatch, _ = _extract_patch(frame, nx, ny, state["tfw"], state["tfh"], 16)
                    state["live_tpl"] = 0.92 * state["live_tpl"] + 0.08 * mpatch
                    state["blended_tpl"] = 0.65 * state["anchor_tpl"] + 0.35 * state["live_tpl"]
                matched = True

        if not matched:
            state["vx"] *= 0.3
            state["vy"] *= 0.3
        return state, (state["cur_x"] + state["off_x"], state["cur_y"] + state["off_y"])

    def clone_state(s):
        out = dict(s)
        for k in ("anchor_tpl", "live_tpl", "blended_tpl"):
            if k in out:
                out[k] = out[k].copy()
        return out

    centers: list[tuple[float, float] | None] = []
    pre_frames = []
    anchor = None
    fwd_state = None
    stream_cmd = [ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-i", str(video), "-t", str(end - start),
                  "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]

    with _detector(cancel, deadline) as detector, child_process(
        stream_cmd, cancel, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=CREATE_NO_WINDOW
    ) as process:
        count = 0
        while count < 600:
            check_limits()
            data = process.stdout.read(frame_bytes)
            if not data:
                break
            if len(data) != frame_bytes:
                raise RuntimeError("incomplete tracking frame")
            frame = np.frombuffer(data, np.uint8).reshape(dh, dw, 3).copy()
            if count < ref_idx:
                pre_frames.append(frame)
            elif count == ref_idx:
                anchor = init_lock(detector, frame)
                centers = [None] * (len(pre_frames) + 1)
                if anchor["mode"] != "pending":
                    centers[ref_idx] = (anchor["cur_x"] + anchor["off_x"], anchor["cur_y"] + anchor["off_y"])
                if pre_frames:
                    bwd = clone_state(anchor)
                    for back_i in range(len(pre_frames) - 1, -1, -1):
                        check_limits()
                        bwd, pt = step(detector, pre_frames[back_i], bwd)
                        centers[back_i] = pt
                    pre_frames.clear()
                fwd_state = clone_state(anchor)
            else:
                fwd_state, pt = step(detector, frame, fwd_state)
                centers.append(pt)
            count += 1
        if process.wait():
            if cancel is not None and cancel.is_set():
                raise Cancelled("tracking cancelled")
            raise RuntimeError("tracking decode failed")

    check_limits()
    if not count:
        return []
    if anchor is None and pre_frames:
        anchor = init_lock(detector, pre_frames[-1])
        centers = [None] * len(pre_frames)
        if anchor["mode"] != "pending":
            centers[-1] = (anchor["cur_x"] + anchor["off_x"], anchor["cur_y"] + anchor["off_y"])
        bwd = clone_state(anchor)
        for back_i in range(len(pre_frames) - 2, -1, -1):
            bwd, pt = step(detector, pre_frames[back_i], bwd)
            centers[back_i] = pt
        pre_frames.clear()

    valid = [pt for pt in centers if pt is not None]
    if not valid:
        return []
    fill = valid[0]
    norm_x = [(pt[0] if pt is not None else fill[0]) / dw for pt in centers]
    norm_y = [(pt[1] if pt is not None else fill[1]) / dh for pt in centers]
    xs = _median(norm_x)
    ys = _median(norm_y)
    return [
        {
            "t": i / fps,
            "x": max(0.0, min(1.0 - box["w"], mx - box["w"] / 2.0)),
            "y": max(0.0, min(1.0 - box["h"], my - box["h"] / 2.0)),
            "w": box["w"],
            "h": box["h"],
        }
        for i, (mx, my) in enumerate(zip(xs, ys))
    ]


def crop_size(info: VideoInfo, out_w: int, out_h: int, zoom: float = 1.0) -> tuple[int, int]:
    if not math.isfinite(zoom) or not 1 <= zoom <= 4:
        raise ValueError("crop zoom needs 1..4")
    scale = max(out_w / info.width, out_h / info.height) * zoom
    return math.ceil(info.width * scale / 2) * 2, math.ceil(info.height * scale / 2) * 2


def keyframe_expression(keyframes: list, info: VideoInfo, out_w: int, out_h: int,
                        zoom: float = 1.0) -> str | None:
    keyframes = crop_keyframes(keyframes)
    if any(len(key) == 4 for key in keyframes):
        base = max(out_w / info.width, out_h / info.height)
        width = f"ceil({info.width * base!r}*({crop_value_expression(keyframes, 3, zoom=zoom)})/2)*2"
        x = crop_value_expression(keyframes, 1, zoom=zoom)
        return f"floor(clip(({x})*({width})-{out_w}/2,0,({width})-{out_w})/2)*2"
    output_width, _ = crop_size(info, out_w, out_h, zoom)
    max_x = output_width - out_w
    if max_x <= 0 or not keyframes:
        return None
    if len(keyframes) == 1:
        value = keyframes[0][1] * output_width - out_w / 2
        if value == round(value, 1):
            return path_expression([(keyframes[0][0], value)], max_x)
    return f"clip(({crop_value_expression(keyframes, 1)})*{output_width}-{out_w}/2,0,{max_x})"


def crop_keyframes(keyframes: list | None) -> list[list[float]]:
    """Validate at the render boundary; legacy pairs retain global zoom/y."""
    if not isinstance(keyframes, (list, tuple, type(None))) or len(keyframes or []) > MAX_TERMS:
        raise ValueError(f"crop allows at most {MAX_TERMS} keyframes")
    points = {}
    for key in keyframes or []:
        if not isinstance(key, (list, tuple)) or len(key) not in (2, 4):
            raise ValueError("crop keyframes need [t,x] or [t,x,y,scale]")
        if any(isinstance(v, bool) or not isinstance(v, (float, int)) or not math.isfinite(v) for v in key):
            raise ValueError("crop keyframes need finite numbers")
        t, x = key[:2]
        if t < 0 or not 0 <= x <= 1 or len(key) == 4 and (not 0 <= key[2] <= 1 or not 1 <= key[3] <= 4):
            raise ValueError("crop keyframes need t >= 0, x/y 0..1 and scale 1..4")
        points[t] = list(key)
    return [points[t] for t in sorted(points)]


def crop_at(keyframes, t, y=.5, zoom=1.):
    points = [key if len(key) == 4 else [*key, y, zoom] for key in crop_keyframes(keyframes)]
    if not points:
        return [.5, y, zoom]
    if t <= points[0][0]:
        return points[0][1:]
    for a, b in zip(points, points[1:]):
        if t <= b[0]:
            f = (t - a[0]) / (b[0] - a[0])
            return [a[i] + (b[i] - a[i]) * f for i in (1, 2, 3)]
    return points[-1][1:]


def crop_value_expression(keyframes, axis, y=.5, zoom=1.):
    points = [key if len(key) == 4 else [*key, y, zoom] for key in crop_keyframes(keyframes)]
    if not points:
        return repr(float((.5, y, zoom)[axis - 1]))
    terms = [repr(float(points[0][axis]))]
    for a, b in zip(points, points[1:]):
        if a[axis] != b[axis]:
            terms.append(f"({b[axis] - a[axis]!r})*clip((t-{a[0]!r})/{b[0] - a[0]!r},0,1)")
    return "+".join(terms)


def crop_expression(video: Path, info: VideoInfo, start: float, duration: float,
                    out_w: int = 1080, out_h: int = 1920) -> str | None:
    if info.width / info.height <= out_w / out_h:
        return None
    return keyframe_expression(track(video, info, start, duration), info, out_w, out_h)

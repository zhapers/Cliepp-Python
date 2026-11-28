"""Streaming person cutouts. Models download only on request."""
from __future__ import annotations

import atexit
import hashlib
import math
import os
from pathlib import Path
import subprocess
import threading
import urllib.request

from . import storage
from .config import APP_DIR, ffmpeg
from .media import Cancelled, CREATE_NO_WINDOW, child_process

_DEFAULT_APP_DIR = APP_DIR

MODELS = {
    "quality": {"file": "u2netp.onnx", "size": 4574861,
        "url": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
        "sha256": "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"},
    "fast": {"file": "selfie_segmenter.tflite", "size": 249537,
        "url": "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite",
        "sha256": "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b"},
}
_session_lock = threading.Lock()
_session = None
_session_model = None
_download_lock = threading.Lock()


def model_path(model):
    base = (APP_DIR / "models") if APP_DIR != _DEFAULT_APP_DIR else storage.vision_models_dir()
    return base / MODELS[model]["file"]


def models():
    return [{"id": key, "installed": model_path(key).is_file(), "size_mb": value["size"] / 1_000_000}
            for key, value in MODELS.items()]


def _cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise Cancelled("cutout cancelled")


def download(model, cancel=None, progress=None):
    if model not in MODELS:
        raise ValueError("unknown model")
    while not _download_lock.acquire(timeout=.1):
        _cancel(cancel)
    target = model_path(model)
    partial = target.with_suffix(target.suffix + ".part")
    try:
        _cancel(cancel)
        spec = MODELS[model]
        target.parent.mkdir(parents=True, exist_ok=True)
        digest, count = hashlib.sha256(), 0
        with urllib.request.urlopen(spec["url"], timeout=15) as response, partial.open("wb") as output:
            while chunk := response.read(64 * 1024):
                _cancel(cancel)
                count += len(chunk)
                if count > spec["size"]:
                    raise ValueError("model exceeds pinned size")
                digest.update(chunk)
                output.write(chunk)
                if progress:
                    progress(count / spec["size"])
            output.flush()
            os.fsync(output.fileno())
        _cancel(cancel)
        if count != spec["size"] or digest.hexdigest() != spec["sha256"]:
            raise ValueError("model sha256 or size mismatch")
        os.replace(partial, target)
        return {"model": model}
    finally:
        try:
            partial.unlink(missing_ok=True)
        finally:
            _download_lock.release()


def close_session():
    global _session, _session_model
    with _session_lock:
        if _session_model == "fast" and _session is not None:
            _session.close()
        _session = _session_model = None


atexit.register(close_session)


def _resize_rgb(rgb, size: tuple[int, int]):
    import numpy as np
    from PIL import Image
    return np.asarray(Image.fromarray(rgb).resize(size, Image.Resampling.BILINEAR), dtype=np.float32)


def _resize_mask(mask, size: tuple[int, int]):
    import numpy as np
    from PIL import Image
    img = Image.fromarray(np.asarray(mask, dtype=np.float32), mode="F").resize(size, Image.Resampling.BILINEAR)
    return np.asarray(img, dtype=np.float32).clip(0, 1)


def _segment(rgb, model, cancel):
    global _session, _session_model
    import numpy as np
    while not _session_lock.acquire(timeout=.1):
        _cancel(cancel)
    try:
        _cancel(cancel)
        if _session_model != model:
            path = model_path(model)
            if not path.is_file():
                raise ValueError(f"{model} person model not installed; download it first")
            if _session_model == "fast" and _session is not None:
                _session.close()
            _session = _session_model = None
            if model == "quality":
                import onnxruntime as ort
                options = ort.SessionOptions()
                options.intra_op_num_threads = 2
                _session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
            else:
                from mediapipe.tasks.python import BaseOptions, vision
                _session = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
                    base_options=BaseOptions(model_asset_path=str(path)), output_confidence_masks=True))
            _session_model = model
        if model == "quality":
            image = _resize_rgb(rgb, (320, 320)) / 255
            image = (image - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
            tensor = image.transpose(2, 0, 1)[None].copy()
            mask = _session.run(None, {_session.get_inputs()[0].name: tensor})[0][0, 0]
            # U2NetP already returns sigmoid probabilities; preserve empty-scene confidence.
        else:
            import mediapipe as mp
            result = _session.segment(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
            mask = result.confidence_masks[-1].numpy_view().copy()
        _cancel(cancel)
        return _resize_mask(mask, (rgb.shape[1], rgb.shape[0]))
    finally:
        _session_lock.release()


def crop_pixels(width, height, crop):
    from .reframe import crop_rect
    box = crop_rect(crop)
    x, y = int(width * box["x"]), int(height * box["y"])
    w, h = max(2, int(width * box["w"]) // 2 * 2), max(2, int(height * box["h"]) // 2 * 2)
    return min(x, width - w), min(y, height - h), w, h


def frames(video, start, duration, size, cancel=None, *, crop=None, cuts=None):
    """Decode one bounded crop at a time; cuts use absolute source seconds."""
    import numpy as np
    w, h = size
    filters = "fps=30,"
    if cuts:
        select = "not(" + "+".join(f"between(t,{a-start:.6f},{b-start:.6f})" for a, b in cuts) + ")"
        filters += f"select='{select}',setpts=N/FRAME_RATE/TB,"
    if crop is not None:
        x, y, cw, ch = crop
        filters += f"crop={cw}:{ch}:{x}:{y},"
    filters += f"scale={w}:{h},format=rgba"
    args = [ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-t", str(duration), "-i", str(video),
            "-vf", filters, "-an", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
    with child_process(args, cancel, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       creationflags=CREATE_NO_WINDOW) as process:
        while True:
            _cancel(cancel)
            data = process.stdout.read(w * h * 4)
            if not data:
                break
            if len(data) != w * h * 4:
                raise RuntimeError("incomplete cutout frame")
            yield np.frombuffer(data, np.uint8).reshape(h, w, 4).copy()
        _cancel(cancel)
        if process.wait():
            raise RuntimeError("cutout decoding failed")


def cutout(video, start, end, source_size, box, path, model="fast", cuts=None, cancel=None, progress=None):
    """Cropped transparent VP9 video, in output seconds after cuts."""
    if model not in MODELS or not all(math.isfinite(v) for v in (start, end)) or not 0 <= start < end:
        raise ValueError("invalid cutout model or range")
    from .captions import validate_cuts
    cuts = validate_cuts(cuts or None, start, end, minimum=.000001, kept_min=.001)
    crop = crop_pixels(*source_size, box)
    w, h = crop[2:]
    # ponytail: one fixed source box, max 720p at 30fps; add tracking/multiple boxes when needed.
    scale = min(1, 720 / h, 1280 / w)
    w, h = max(2, int(w * scale) // 2 * 2), max(2, int(h * scale) // 2 * 2)
    kept = end - start - sum(b - a for a, b in cuts)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".partial.webm")
    log = path.with_suffix(".log")
    try:
        count = 0
        with log.open("w+b") as errors, child_process([
            ffmpeg(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{w}x{h}",
            "-r", "30", "-i", "pipe:0", "-an", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p",
            "-b:v", "0", "-crf", "30", "-deadline", "realtime", "-cpu-used", "5", str(partial)], cancel,
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=errors, creationflags=CREATE_NO_WINDOW) as encoder:
            source = frames(video, start, end - start, (w, h), cancel, crop=crop, cuts=cuts)
            try:
                for count, rgba in enumerate(source, 1):
                    rgba[:, :, 3] = (_segment(rgba[:, :, :3], model, cancel) * 255).astype("uint8")
                    encoder.stdin.write(rgba.tobytes())
                    if progress:
                        progress(min(.99, count / max(1, kept * 30)))
            finally:
                source.close()
            encoder.stdin.close()
            _cancel(cancel)
            if encoder.wait() or not count:
                raise RuntimeError("cutout encoding failed")
        os.replace(partial, path)
        if progress:
            progress(1)
        return path
    finally:
        partial.unlink(missing_ok=True)
        log.unlink(missing_ok=True)

"""Bounded, streaming background mattes. Models download only on request."""
from __future__ import annotations

import atexit
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import threading
import urllib.request

from .config import APP_DIR, ffmpeg
from .media import Cancelled, CREATE_NO_WINDOW, child_process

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
_strokes_lock = threading.Lock()
_strokes_cache = None


def settings(value=None):
    defaults = {"enabled": False,
        "auto": {"enabled": False, "model": "fast", "feather": 0},
        "custom": {"enabled": False, "size": 30, "feather": 0, "strokes": []},
        "chroma": {"enabled": False, "color": "#00ff00", "strength": 50, "shadows": 0,
            "balance": 50, "clip_black": 0, "clip_white": 100, "shrink": 0, "softness": 0,
            "spill": 0, "keep_brightness": True},
        "fill": "transparent", "fill_color": "#000000"}
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise ValueError("bg_remove needs an object")
    result = {key: value.get(key, default) for key, default in defaults.items()}
    for section in ("auto", "custom", "chroma"):
        if not isinstance(result[section], dict):
            raise ValueError(f"bg_remove {section} needs an object")
        result[section] = {key: result[section].get(key, default) for key, default in defaults[section].items()}
    for section in (result, result["auto"], result["custom"], result["chroma"]):
        if type(section["enabled"]) is not bool:
            raise ValueError("bg_remove enabled needs boolean")
    if result["auto"]["model"] not in ("fast", "quality") or result["fill"] not in ("transparent", "color"):
        raise ValueError("invalid background model or fill")
    for color in (result["fill_color"], result["chroma"]["color"]):
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}|auto", color):
            raise ValueError("invalid background colour")
    if result["fill_color"] == "auto" or type(result["chroma"]["keep_brightness"]) is not bool:
        raise ValueError("invalid fill colour or keep_brightness")
    limits = {"auto": {"feather": (0, 100)}, "custom": {"size": (1, 100), "feather": (0, 100)},
        "chroma": {**{key: (0, 100) for key in ("strength", "shadows", "balance", "clip_black", "clip_white", "spill")},
                   "shrink": (-20, 20), "softness": (0, 50)}}
    for section, fields in limits.items():
        for key, (low, high) in fields.items():
            number = result[section][key]
            if type(number) not in (int, float) or not math.isfinite(number) or not low <= number <= high:
                raise ValueError(f"bg_remove {section}.{key} needs {low}..{high}")
    if result["chroma"]["clip_black"] >= result["chroma"]["clip_white"]:
        raise ValueError("clip_black must be below clip_white")
    strokes = result["custom"]["strokes"]
    if not isinstance(strokes, list) or len(strokes) > 200:
        raise ValueError("maximum 200 strokes")
    clean = []
    for stroke in strokes:
        if not isinstance(stroke, dict) or stroke.get("mode") not in ("keep", "erase"):
            raise ValueError("invalid stroke mode")
        size, pts = stroke.get("size"), stroke.get("pts")
        if type(size) not in (int, float) or not math.isfinite(size) or not .005 <= size <= .3:
            raise ValueError("stroke size needs .005..0.3")
        if (not isinstance(pts, list) or not 1 <= len(pts) <= 2000 or any(
            not isinstance(p, list) or len(p) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 1
            for v in p) for p in pts)):
            raise ValueError("stroke needs 1..2000 normalized points")
        clean.append({"mode": stroke["mode"], "size": size, "pts": pts})
    result["custom"]["strokes"] = clean
    return result


def model_path(model):
    return APP_DIR / "models" / MODELS[model]["file"]


def models():
    return [{"id": key, "installed": model_path(key).is_file(), "size_mb": value["size"] / 1_000_000}
            for key, value in MODELS.items()]


def _cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise Cancelled("background removal cancelled")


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


def _segment(rgb, model, cancel):
    global _session, _session_model
    import cv2
    import numpy as np
    while not _session_lock.acquire(timeout=.1):
        _cancel(cancel)
    try:
        _cancel(cancel)
        if _session_model != model:
            path = model_path(model)
            if not path.is_file():
                raise ValueError(f"{model} background model not installed; download it first")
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
            image = cv2.resize(rgb, (320, 320)).astype(np.float32) / 255
            image = (image - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
            tensor = image.transpose(2, 0, 1)[None].copy()
            mask = _session.run(None, {_session.get_inputs()[0].name: tensor})[0][0, 0]
            # U2NetP output already has sigmoid probabilities; preserve empty-scene confidence.
        else:
            import mediapipe as mp
            result = _session.segment(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
            mask = result.confidence_masks[-1].numpy_view().copy()
        _cancel(cancel)
        return cv2.resize(mask, (rgb.shape[1], rgb.shape[0])).clip(0, 1)
    finally:
        _session_lock.release()


def stroke_layers(size, custom, cancel=None):
    global _strokes_cache
    key = (size, json.dumps(custom, sort_keys=True))
    _cancel(cancel)
    with _strokes_lock:
        if _strokes_cache is not None and _strokes_cache[0] == key:
            return _strokes_cache[1]
    layers = _stroke_layers(size, custom, cancel)
    for layer in layers:
        layer.flags.writeable = False
    with _strokes_lock:
        _strokes_cache = (key, layers)
    return layers


def _stroke_layers(size, custom, cancel):
    from PIL import Image, ImageDraw, ImageFilter
    import numpy as np
    w, h = size
    keep, erase = np.zeros((h, w), np.float32), np.ones((h, w), np.float32)
    if custom["enabled"]:
        for stroke in custom["strokes"]:
            _cancel(cancel)
            width = max(1, round(stroke["size"] * min(size)))
            pts = [(round(x * (w - 1)), round(y * (h - 1))) for x, y in stroke["pts"]]
            blur = custom["feather"] / 100 * 5
            margin = math.ceil(width / 2 + blur * 3 + 2)
            left, top = max(0, min(x for x, y in pts) - margin), max(0, min(y for x, y in pts) - margin)
            right, bottom = min(w, max(x for x, y in pts) + margin + 1), min(h, max(y for x, y in pts) + margin + 1)
            with Image.new("L", (right - left, bottom - top), 0) as image:
                draw = ImageDraw.Draw(image)
                pts = [(x - left, y - top) for x, y in pts]
                draw.line(pts, fill=255, width=width, joint="curve")
                for x, y in (pts[0], pts[-1]):
                    draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=255)
                softened = image.filter(ImageFilter.GaussianBlur(blur))
                try:
                    coverage = np.asarray(softened, np.float32) / 255
                finally:
                    softened.close()
            keep[top:bottom, left:right] *= 1 - coverage
            erase[top:bottom, left:right] *= 1 - coverage
            if stroke["mode"] == "keep":
                keep[top:bottom, left:right] += coverage
    return keep, erase


def chroma_filter(chroma, color):
    similarity = .01 + chroma["strength"] / 100 * .5
    blend = .001 + chroma["softness"] / 50 * .3
    return f",colorkey={color}:{similarity:.6f}:{blend:.6f}"


def despill_filter(chroma):
    if not chroma["enabled"] or not chroma["spill"]:
        return ""
    color = chroma["color"]
    kind = "blue" if color != "auto" and int(color[5:7], 16) > int(color[3:5], 16) else "green"
    return (f",despill=type={kind}:mix={chroma['spill'] / 100}:expand={chroma['balance'] / 100}:"
            f"brightness={.2 if chroma['keep_brightness'] else 0}")


def matte_frame(rgba, value, layers, cancel=None):
    import cv2
    import numpy as np
    _cancel(cancel)
    auto, chroma = value["auto"], value["chroma"]
    mask = rgba[:, :, 3].astype(np.float32) / 255
    if auto["enabled"]:
        segment = _segment(rgba[:, :, :3], auto["model"], cancel)
        if auto["feather"]:
            segment = cv2.GaussianBlur(segment, (0, 0), max(.01, auto["feather"] / 100 * 5))
        mask *= segment
    if chroma["enabled"]:
        black, white = chroma["clip_black"] / 100, chroma["clip_white"] / 100
        mask = ((mask - black) / (white - black)).clip(0, 1)
        mask **= 1 + chroma["shadows"] / 50
        radius = round(abs(chroma["shrink"]))
        if radius:
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius * 2 + 1, radius * 2 + 1))
            mask = cv2.erode(mask, kernel) if chroma["shrink"] > 0 else cv2.dilate(mask, kernel)
        if chroma["softness"]:
            mask = cv2.GaussianBlur(mask, (0, 0), max(.01, chroma["softness"] / 4))
    keep, erase = layers
    return ((mask * erase + keep).clip(0, 1) * 255).astype(np.uint8)


def dimensions(width, height, max_height=720):
    scale = min(1, max_height / height, 1280 / width)
    return max(2, int(width * scale / 2) * 2), max(2, int(height * scale / 2) * 2)


def auto_color(video, start, cancel):
    import numpy as np
    with child_process([ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-i", str(video),
        "-frames:v", "1", "-vf", "scale=8:8", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        cancel, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=CREATE_NO_WINDOW) as process:
        data = process.stdout.read(192)
        if len(data) != 192:
            _cancel(cancel)
            raise RuntimeError("cannot sample chroma colour")
    pixels = np.frombuffer(data, np.uint8).reshape(8, 8, 3)
    color = np.median(np.concatenate([pixels[0], pixels[-1], pixels[:, 0], pixels[:, -1]]), axis=0)
    return "#" + "".join(f"{int(v):02x}" for v in color)


def frames(video, start, duration, size, value, cancel, single=False):
    import numpy as np
    w, h = size
    chroma = value["chroma"]
    color = auto_color(video, start, cancel) if chroma["enabled"] and chroma["color"] == "auto" else chroma["color"]
    filters = f"fps=30,scale={w}:{h},format=rgba"
    if chroma["enabled"]:
        filters += chroma_filter(chroma, color)
    args = [ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-i", str(video), "-t", str(duration)]
    if single:
        args += ["-frames:v", "1"]
    args += ["-vf", filters, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
    with child_process(args, cancel, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       creationflags=CREATE_NO_WINDOW) as process:
        while True:
            _cancel(cancel)
            data = process.stdout.read(w * h * 4)
            if not data:
                break
            if len(data) != w * h * 4:
                raise RuntimeError("incomplete background frame")
            yield np.frombuffer(data, np.uint8).reshape(h, w, 4)
        _cancel(cancel)
        if process.wait():
            raise RuntimeError("background decoding failed")


def generate(video, start, duration, size, value, path, cancel=None, progress=None):
    layers = stroke_layers(size, value["custom"], cancel)
    w, h = size
    try:
        with path.with_suffix(".log").open("w+b") as errors, child_process([
            ffmpeg(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{w}x{h}",
            "-r", "30", "-i", "pipe:0", "-an", "-c:v", "ffv1", str(path)], cancel,
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=errors, creationflags=CREATE_NO_WINDOW) as encoder:
            source = frames(video, start, duration, size, value, cancel)
            try:
                for index, rgba in enumerate(source):
                    encoder.stdin.write(matte_frame(rgba, value, layers, cancel).tobytes())
                    if progress:
                        progress(min(.99, (index + 1) / max(1, duration * 30)))
            finally:
                source.close()
            encoder.stdin.close()
            _cancel(cancel)
            if encoder.wait():
                raise RuntimeError("matte encoding failed")
        if progress:
            progress(1)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def preview(video, time, size, value, view, cancel):
    from PIL import Image
    import numpy as np
    source = frames(video, time, .1, size, value, cancel, single=True)
    try:
        frame = next(source, None)
        if frame is None:
            raise RuntimeError("no frame at t")
        rgba = frame.copy()
    finally:
        source.close()
    mask = matte_frame(rgba, value, stroke_layers(size, value["custom"], cancel), cancel) if value["enabled"] else np.full(rgba.shape[:2], 255, np.uint8)
    if view == "matte":
        return Image.fromarray(mask)
    rgba[:, :, 3] = mask
    image = Image.fromarray(rgba)
    if value["fill"] == "color":
        filled = Image.new("RGBA", size, value["fill_color"])
        filled.alpha_composite(image)
        image.close()
        return filled
    return image

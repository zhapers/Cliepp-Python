"""Probe hardware encoders before advertising them; CPU remains the fallback."""
import copy
import json
import os
import subprocess
import threading

from .config import ffmpeg, load_env, save_env
from .media import CREATE_NO_WINDOW

_lock = threading.Lock()
_cache = None
_ready = threading.Event()
_start_lock = threading.Lock()
_thread = None


def enabled():
    load_env()
    return os.environ.get("CLIPX_GPU_ENABLED", "false").lower() == "true"


def start_detection():
    global _thread
    with _start_lock:
        if _cache is not None or _thread is not None and _thread.is_alive():
            return
        _ready.clear()
        _thread = threading.Thread(target=detect, name="clipx-gpu-detect", daemon=True)
        _thread.start()


def detect(refresh=False):
    global _cache
    with _lock:
        if _cache is None or refresh:
            gpus, encoders = [], {"h264": [], "h265": []}
            try:
                result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                    "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress"],
                    capture_output=True, text=True, timeout=5, creationflags=CREATE_NO_WINDOW)
                names = json.loads(result.stdout) if result.returncode == 0 else []
                for name in ([names] if isinstance(names, str) else names or []):
                    if not isinstance(name, str):
                        continue
                    lower = name.lower()
                    vendor = "nvidia" if "nvidia" in lower else "amd" if "amd" in lower or "radeon" in lower else "intel" if "intel" in lower else None
                    if vendor:
                        gpus.append({"vendor": vendor, "name": name})
            except (OSError, ValueError, TypeError, subprocess.SubprocessError):
                pass
            for codec, prefix in (("h264", "h264"), ("h265", "hevc")):
                for suffix in ("nvenc", "qsv", "amf"):
                    encoder = f"{prefix}_{suffix}"
                    try:
                        result = subprocess.run([ffmpeg(), "-v", "error", "-nostdin", "-f", "lavfi", "-i",
                            "color=s=256x256:r=30:d=0.1", "-an", "-c:v", encoder, "-f", "null", "-"],
                            capture_output=True, timeout=5, creationflags=CREATE_NO_WINDOW)
                        if result.returncode == 0:
                            encoders[codec].append(encoder)
                    except (OSError, RuntimeError, subprocess.SubprocessError):
                        pass
            _cache = {"gpus": gpus, "encoders": encoders}
            load_env()
            if "CLIPX_GPU_ENABLED" not in os.environ:
                os.environ["CLIPX_GPU_ENABLED"] = str(bool(encoders["h264"] or encoders["h265"])).lower()
            _ready.set()
        load_env()
        enabled = os.environ.get("CLIPX_GPU_ENABLED")
        if enabled is None:
            enabled = bool(_cache["encoders"]["h264"] or _cache["encoders"]["h265"])
        else:
            enabled = enabled.lower() == "true"
        return {**copy.deepcopy(_cache), "enabled": enabled,
                "active": {codec: values[0] if enabled and values else None for codec, values in _cache["encoders"].items()}}


def save(enabled):
    if type(enabled) is not bool:
        raise ValueError("gpu.enabled needs boolean")
    save_env({"CLIPX_GPU_ENABLED": str(enabled).lower()})
    return {"enabled": enabled}


def encoder(codec):
    if codec not in {"h264", "h265"}:
        return None
    if _cache is None:
        start_detection()
        if not _ready.wait(.2):
            return None
    cached = _cache
    values = cached["encoders"].get(codec, []) if cached is not None else []
    return values[0] if enabled() and values else None


def options(encoder, bitrate, ten_bit=False):
    if encoder.endswith("_nvenc"):
        flags = ["-preset", "p4", "-rc", "vbr"]
    elif encoder.endswith("_qsv"):
        flags = ["-preset", "medium"]
    else:
        flags = ["-quality", "balanced"]
    return ["-c:v", encoder, *flags, "-b:v", f"{bitrate}M", "-pix_fmt", "p010le" if ten_bit else "yuv420p", "-c:a", "aac"]

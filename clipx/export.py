"""Validated export settings shared by API, renderer and estimates."""
import math
from pathlib import Path
import re
import subprocess
import json

from .config import ffprobe
from .media import CREATE_NO_WINDOW

PAIRS = {"mp4": ("h264", "h265"), "webm": ("vp9",), "mkv": ("h264", "h265", "vp9"),
         "mov": ("h264", "prores4444")}


def settings(value=None):
    defaults = {"container": "mp4", "codec": "h264", "fps": "source", "bitrate": 8,
                "ten_bit": False, "dest": "", "name": "", "resolution": "1080"}
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise ValueError("export needs an object")
    result = {key: value.get(key, default) for key, default in defaults.items()}
    container, codec = result["container"], result["codec"]
    if not isinstance(container, str) or container not in PAIRS or codec not in PAIRS[container]:
        raise ValueError("invalid export container/codec pair")
    fps = result["fps"]
    if fps != "source" and (type(fps) is not int or fps not in (24, 25, 30, 60)):
        raise ValueError("export fps needs source, 24, 25, 30 or 60")
    if result["resolution"] not in ("1080", "720"):
        raise ValueError("export resolution needs 1080 or 720")
    rate = result["bitrate"]
    if type(rate) not in (int, float) or not math.isfinite(rate) or not 1 <= rate <= 200:
        raise ValueError("export bitrate needs 1..200 Mbps")
    if type(result["ten_bit"]) is not bool or result["ten_bit"] and codec not in ("h265", "vp9", "prores4444"):
        raise ValueError("10-bit needs h265, vp9 or prores4444")
    dest, name = result["dest"], result["name"]
    if (not isinstance(dest, str) or any(c in dest for c in "\r\n\x00") or
            dest and (not Path(dest).is_absolute() or not Path(dest).is_dir() or ".." in Path(dest).parts)):
        raise ValueError("export dest needs an existing absolute directory")
    if (not isinstance(name, str) or len(name) > 80 or any(c in name for c in '/\\:\x00\r\n') or
            ".." in name):
        raise ValueError("export name needs a file stem without path separators")
    result["name"] = re.sub(r'[^\w .-]', "_", name).strip(" .")
    if name and not result["name"]:
        raise ValueError("empty sanitized export name")
    if re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", result["name"]):
        raise ValueError("reserved export name")
    return result


def legacy(container):
    return {"container": container, "codec": {"webm": "vp9", "mov": "prores4444"}.get(container, "h264")}


def source_fps(video):
    raw = subprocess.run([ffprobe(), "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=avg_frame_rate,r_frame_rate", "-of", "json", str(video)], capture_output=True, check=True,
        timeout=20, creationflags=CREATE_NO_WINDOW)
    stream = json.loads(raw.stdout)["streams"][0]
    for key in ("avg_frame_rate", "r_frame_rate"):
        try:
            top, bottom = map(float, stream[key].split("/"))
            rate = top / bottom
            if math.isfinite(rate) and 0 < rate <= 240:
                return rate
        except (KeyError, ValueError, ZeroDivisionError):
            pass
    return 30


def encoding(value, alpha, hardware=None):
    codec = value["codec"]
    ten = value["ten_bit"]
    if hardware and codec in {"h264", "h265"}:
        from .gpu import options
        return options(hardware, value["bitrate"], ten)
    pix = "yuva420p" if alpha and codec == "vp9" else "yuv420p10le" if ten else "yuv420p"
    if codec == "prores4444":
        return ["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", "-c:a", "pcm_s16le"]
    codecs = {"h264": ["-c:v", "libx264", "-preset", "veryfast"],
              "h265": ["-c:v", "libx265", "-preset", "veryfast", "-x265-params", "pools=2:log-level=error"],
              "vp9": ["-c:v", "libvpx-vp9", "-deadline", "good", "-cpu-used", "4", "-auto-alt-ref", "0"]}
    # ponytail: VP9 alpha is 8-bit in libvpx; alpha takes precedence over ten_bit.
    return [*codecs[codec], "-b:v", f"{value['bitrate']}M", "-pix_fmt", pix,
            "-c:a", "libopus" if value["container"] == "webm" else "aac"]

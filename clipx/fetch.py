"""Download one HTTP video into an import directory."""

from pathlib import Path
from urllib.parse import urlsplit

from .config import ffmpeg
from .media import Cancelled


def download(url, dest_dir, cookies=None, on_event=None, cancel=None) -> Path:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("only http/https video URLs are supported")
    if cancel is not None and cancel.is_set():
        raise Cancelled("download cancelled")
    from yt_dlp import YoutubeDL

    destination = Path(dest_dir)
    destination.mkdir(parents=True, exist_ok=True)
    final_paths = []

    def progress(data):
        if cancel is not None and cancel.is_set():
            raise Cancelled("download cancelled")
        if on_event:
            total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
            fraction = data.get("downloaded_bytes", 0) / total if total else 0
            on_event({"stage": "download", "message": data.get("status", "downloading"),
                      "progress": min(0.95, max(0, fraction) * 0.95)})

    def finished(data):
        if cancel is not None and cancel.is_set():
            raise Cancelled("download cancelled")
        if data.get("status") == "finished":
            path = (data.get("info_dict") or {}).get("filepath")
            if path:
                final_paths.append(Path(path))

    options = {
        "format": "bv*[height<=1080]+ba/b[height<=1080]", "merge_output_format": "mp4",
        "ffmpeg_location": ffmpeg(), "outtmpl": str(destination / "%(id)s.%(ext)s"),
        "noplaylist": True, "quiet": True, "no_warnings": True,
        "socket_timeout": 30,
        "progress_hooks": [progress], "postprocessor_hooks": [finished],
    }
    if cookies:
        options["cookiefile"] = str(cookies)
    try:
        with YoutubeDL(options) as client:
            info = client.extract_info(url, download=True)
            candidates = final_paths[::-1] + [Path(info.get("filepath") or client.prepare_filename(info))]
            candidates += [path.with_suffix(".mp4") for path in candidates]
    except Exception:
        if cancel is not None and cancel.is_set():
            raise Cancelled("download cancelled") from None
        raise
    if cancel is not None and cancel.is_set():
        raise Cancelled("download cancelled")
    for path in candidates:
        if path.is_file():
            if on_event:
                on_event({"stage": "download", "message": "download complete", "progress": 1.0})
            return path.resolve()
    raise RuntimeError("download finished without a merged video file")

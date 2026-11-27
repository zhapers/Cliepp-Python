"""Local project metadata; source files are referenced unless explicitly owned."""

from __future__ import annotations

import json
import copy
import os
import re
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .config import APP_DIR, ffmpeg
from .media import CREATE_NO_WINDOW, probe

PROJECTS_DIR = APP_DIR / "projects"
_lock = threading.Lock()
_listing_cache = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def project_dir(pid: str) -> Path:
    if not isinstance(pid, str) or not re.fullmatch(r"[a-z0-9]{6,16}", pid):
        raise ValueError("invalid project id")
    return PROJECTS_DIR / pid


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         suffix=".tmp", delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _load(pid: str) -> dict:
    data = json.loads((project_dir(pid) / "project.json").read_text(encoding="utf-8"))
    for style in [data.get("style"), *(clip.get("style") for clip in data.get("clips", []))]:
        if isinstance(style, dict) and "uppercase" in style:
            style.setdefault("case", "upper" if style.pop("uppercase") else "as")
    return data


def _save(project: dict) -> dict:
    project["updated"] = _now()
    _write_json(project_dir(project["id"]) / "project.json", project)
    return project


def create(source_path: Path, original: str, name: str | None = None, *, owned=False) -> dict:
    source_path = Path(source_path).resolve(strict=True)
    info = probe(source_path)
    now = _now()
    data = {
        "id": uuid4().hex[:12], "name": name or source_path.stem,
        "created": now, "updated": now, "status": "new", "error": "",
        "source": {"path": str(source_path), "original": original, "duration": info.duration,
                   "width": info.width, "height": info.height, "owned": bool(owned)},
        "language": "", "languages": [], "options": {}, "style": {"max_words": 1, "case": "as"}, "clips": [], "renders": [],
        "post_tags": [], "post_source": [],
    }
    with _lock:
        directory = project_dir(data["id"])
        directory.mkdir(parents=True, exist_ok=False)
        destination = directory / ("source" + source_path.suffix.lower())
        try:
            if owned:
                shutil.move(str(source_path), str(destination))
                data["source"]["path"] = str(destination.resolve())
            _save(data)
        except BaseException:
            if owned and destination.exists() and not source_path.exists():
                shutil.move(str(destination), str(source_path))
            shutil.rmtree(directory)
            raise
    try:
        subprocess.run(
            [ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-ss", str(info.duration * 0.1),
             "-i", data["source"]["path"], "-frames:v", "1", "-vf", "scale=480:-1",
             str(directory / "thumb.jpg")],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            check=True, timeout=30, creationflags=CREATE_NO_WINDOW,
        )
    except (OSError, RuntimeError, subprocess.SubprocessError):
        pass
    return data


def load(pid: str) -> dict:
    with _lock:
        return _load(pid)


def save(project: dict) -> dict:
    with _lock:
        return _save(project)


def update(pid: str, fn) -> dict:
    with _lock:
        data = _load(pid)
        fn(data)
        if data["id"] != pid:
            raise ValueError("project id cannot change")
        return _save(data)


def unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass  # Locked files are retried by the startup sweep.


def remove_clip_media(pid: str, clip_ids) -> None:
    for kind in ("thumbs", "strips", "waves"):
        for cid in clip_ids:
            for path in (project_dir(pid) / kind).glob(f"{cid}-*"):
                unlink(path)


def _retry_delete(directory: Path) -> None:
    with _lock:
        if not (directory / "project.json").exists():
            shutil.rmtree(directory, ignore_errors=True)


def delete(pid: str) -> None:
    with _lock:
        directory = project_dir(pid)
        (directory / "project.json").unlink()
        shutil.rmtree(directory, ignore_errors=True)
        if directory.exists():
            timer = threading.Timer(30, _retry_delete, args=(directory,))
            timer.daemon = True
            timer.start()


def sweep() -> None:
    with _lock:
        for directory in PROJECTS_DIR.glob("*"):
            if not directory.is_dir():
                continue
            if not (directory / "project.json").exists():
                shutil.rmtree(directory, ignore_errors=True)
                continue
            try:
                data = json.loads((directory / "project.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            renders = directory / "renders"
            for path in renders.glob("fonts-*"):
                if path.is_dir():
                    shutil.rmtree(path, ignore_errors=True)
            for path in renders.glob("*.partial.*"):
                unlink(path)
            for path in directory.rglob("*.tmp"):
                unlink(path)
            referenced = {(directory / item["file"]).resolve() for item in data.get("renders", [])}
            for path in renders.glob("*"):
                if path.suffix.lower() not in {".mp4", ".webm", ".mov"}:
                    continue
                if path.resolve() not in referenced:
                    unlink(path)
            cids = {clip["id"] for clip in data.get("clips", [])}
            for kind in ("thumbs", "strips", "waves"):
                for path in (directory / kind).glob("*"):
                    if kind == "thumbs" and path.name.startswith("render-"):
                        continue
                    if path.name.split("-", 1)[0] not in cids:
                        unlink(path)


def list_all() -> list[dict]:
    with _lock:
        paths = set(PROJECTS_DIR.glob("*/project.json"))
        for stale in _listing_cache.keys() - paths:
            del _listing_cache[stale]
        projects = []
        for path in paths:
            try:
                stat = path.stat()
                stamp = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
                if path not in _listing_cache or _listing_cache[path][0] != stamp:
                    _listing_cache[path] = (stamp, json.loads(path.read_text(encoding="utf-8")))
                projects.append(copy.deepcopy(_listing_cache[path][1]))
            except (OSError, ValueError):
                continue
    return sorted(projects, key=lambda item: item["updated"], reverse=True)


def list_renders() -> list[dict]:
    # ponytail: latest per clip/format/lang/variant only; retaining older renders needs
    # pipeline.py:319-325 to stop deleting them. Cache JSON by mtime, no DB/index.
    rows = []
    for p in list_all():
        directory = project_dir(p["id"]).resolve()
        clips = {clip["id"]: clip for clip in p.get("clips", [])}
        for render in p.get("renders", []):
            path = (directory / render["file"]).resolve()
            if not path.is_relative_to(directory / "renders"):
                continue
            clip = clips.get(render.get("clip_id"), {})
            rows.append({**render, "project_id": p["id"], "project_name": p["name"],
                         "title": clip.get("title") or "Deleted clip", "score": clip.get("score", 0),
                         "duration": render.get("duration", max(0, clip.get("end", 0) - clip.get("start", 0))),
                         "path": str(path), "exists": path.is_file(), "editable": bool(clip)})
    return rows

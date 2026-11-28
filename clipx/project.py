"""Local project metadata; source files are referenced unless explicitly owned."""

from __future__ import annotations

import hashlib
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

from . import storage
from .config import APP_DIR, ffmpeg
from .media import CREATE_NO_WINDOW, probe

PROJECTS_DIR = APP_DIR / "projects"
_DEFAULT_PROJECTS_DIR = PROJECTS_DIR
_lock = threading.Lock()
_listing_cache = {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _validate_pid(pid: str) -> str:
    if not isinstance(pid, str) or not re.fullmatch(r"[a-z0-9]{6,16}", pid):
        raise ValueError("invalid project id")
    return pid


def projects_dir() -> Path:
    if PROJECTS_DIR != _DEFAULT_PROJECTS_DIR:
        return Path(PROJECTS_DIR)
    return storage.projects_dir()


def project_dir(pid: str) -> Path:
    return projects_dir() / _validate_pid(pid)


def cache_dir(pid: str) -> Path:
    _validate_pid(pid)
    if PROJECTS_DIR != _DEFAULT_PROJECTS_DIR:
        return project_dir(pid)
    return storage.project_cache_dir(pid)


def clear_listing_cache() -> None:
    with _lock:
        _listing_cache.clear()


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
    targets = list(dict.fromkeys([cache_dir(pid), project_dir(pid)]))
    for base in targets:
        for kind in ("thumbs", "strips", "waves"):
            for cid in clip_ids:
                for path in (base / kind).glob(f"{cid}-*"):
                    unlink(path)


def _retry_delete(directory: Path) -> None:
    with _lock:
        if not (directory / "project.json").exists():
            shutil.rmtree(directory, ignore_errors=True)
            if PROJECTS_DIR == _DEFAULT_PROJECTS_DIR and re.fullmatch(r"[a-z0-9]{6,16}", directory.name):
                shutil.rmtree(storage.project_cache_dir(directory.name), ignore_errors=True)


def delete(pid: str) -> None:
    with _lock:
        directory = project_dir(pid)
        c_dir = cache_dir(pid)
        (directory / "project.json").unlink()
        shutil.rmtree(directory, ignore_errors=True)
        if c_dir != directory:
            shutil.rmtree(c_dir, ignore_errors=True)
        if directory.exists():
            timer = threading.Timer(30, _retry_delete, args=(directory,))
            timer.daemon = True
            timer.start()


def sweep(
    *,
    active_pids: set[str] | None = None,
    clean_temp: bool = True,
    clean_renders: bool = True,
    clean_cutouts: bool = True,
    clean_cache: bool = True,
) -> dict:
    p_root = projects_dir()
    busy = set(active_pids or ())
    removed_files = removed_dirs = freed_bytes = skipped = 0

    def add_file(path: Path) -> None:
        nonlocal removed_files, freed_bytes, skipped
        f, b, s = storage._unlink_counted(path)
        removed_files += f
        freed_bytes += b
        skipped += s

    def add_dir(path: Path) -> None:
        nonlocal removed_files, removed_dirs, freed_bytes, skipped
        f, d, b, s = storage._remove_dir_counted(path)
        removed_files += f
        removed_dirs += d
        freed_bytes += b
        skipped += s

    valid_pids: set[str] = set()
    with _lock:
        for directory in p_root.glob("*"):
            if not directory.is_dir():
                continue
            pid = directory.name
            if pid in busy:
                skipped += 1
                valid_pids.add(pid)
                continue
            if not (directory / "project.json").exists():
                if pid.startswith(".migrate-") and not clean_temp:
                    continue
                if clean_temp or clean_renders:
                    add_dir(directory)
                continue
            valid_pids.add(pid)
            try:
                data = json.loads((directory / "project.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue

            renders = directory / "renders"
            if clean_temp:
                for path in renders.glob("fonts-*"):
                    if path.is_dir():
                        add_dir(path)
                for path in renders.glob("*.partial.*"):
                    add_file(path)
                for path in renders.glob("graph-*.tmp"):
                    add_file(path)
                for pattern in ("*.tmp", "*.part"):
                    for path in directory.rglob(pattern):
                        if path.is_file():
                            add_file(path)

            referenced_renders = {(directory / item["file"]).resolve() for item in data.get("renders", []) if item.get("file")}
            if clean_renders:
                for path in renders.glob("*"):
                    if path.suffix.lower() not in {".mp4", ".webm", ".mov", ".mkv"}:
                        continue
                    if path.resolve() not in referenced_renders:
                        add_file(path)

            if clean_cutouts:
                cutouts_dir = directory / "cutouts"
                if cutouts_dir.is_dir():
                    referenced_cutouts: set[Path] = set()
                    for clip in data.get("clips", []):
                        for overlay in clip.get("overlays") or []:
                            if overlay.get("path"):
                                try:
                                    referenced_cutouts.add(Path(overlay["path"]).resolve())
                                except OSError:
                                    continue
                    for path in list(cutouts_dir.glob("*")):
                        if not path.is_file():
                            continue
                        if path.name.endswith(".partial.webm") or path.suffix.lower() == ".log":
                            add_file(path)
                        elif path.suffix.lower() == ".webm" and path.resolve() not in referenced_cutouts:
                            add_file(path)

            if clean_cache:
                cids = {clip["id"] for clip in data.get("clips", []) if clip.get("id")}
                valid_render_thumbs: set[str] = set()
                for r_path in referenced_renders:
                    try:
                        if r_path.is_file():
                            st = r_path.stat()
                            key = hashlib.sha256(f"{r_path}:{st.st_mtime_ns}:{st.st_size}".encode()).hexdigest()[:24]
                            valid_render_thumbs.add(f"render-{key}.jpg")
                    except OSError:
                        continue
                cache_bases = list(dict.fromkeys([cache_dir(pid), directory]))
                for base in cache_bases:
                    for kind in ("thumbs", "strips", "waves"):
                        for path in list((base / kind).glob("*")):
                            if not path.is_file():
                                continue
                            if kind == "thumbs" and path.name.startswith("render-"):
                                if path.name not in valid_render_thumbs:
                                    add_file(path)
                                continue
                            if path.name.split("-", 1)[0] not in cids:
                                add_file(path)

        if clean_cache and PROJECTS_DIR == _DEFAULT_PROJECTS_DIR:
            proj_cache_root = storage.cache_dir() / "projects"
            if proj_cache_root.is_dir():
                for c_dir in list(proj_cache_root.iterdir()):
                    if c_dir.name in busy:
                        continue
                    if c_dir.is_dir() and c_dir.name not in valid_pids:
                        add_dir(c_dir)

    return {
        "removed_files": removed_files,
        "removed_dirs": removed_dirs,
        "freed_bytes": freed_bytes,
        "skipped": skipped,
    }


def list_all() -> list[dict]:
    p_root = projects_dir()
    with _lock:
        paths = set(p_root.glob("*/project.json"))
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

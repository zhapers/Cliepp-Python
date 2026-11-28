"""Central storage layout, custom off-C: workspace routing, cleanup, and migration."""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import tempfile
import threading
from pathlib import Path

from . import config

STORAGE_FILE = "storage.json"
STORAGE_KEYS = ("data_dir", "projects_dir", "exports_dir", "models_dir", "cache_dir", "temp_dir")
_PERSISTENCE = {
    "config": "config",
    "projects": "permanent",
    "exports": "permanent",
    "models_whisper": "permanent",
    "models_vision": "permanent",
    "cache": "cache",
    "temp": "temp",
}
_SUBDIR_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_LOCK = threading.RLock()


def config_dir() -> Path:
    """Lightweight config directory (APP_DIR): .env, branding.json, storage.json, updater.json."""
    return Path(config.APP_DIR)


def _is_isolated_app_dir() -> bool:
    return config.APP_DIR != config._DEFAULT_APP_DIR or bool(os.environ.get("CLIPX_HOME"))


def is_portable_mode() -> bool:
    return bool(getattr(sys, "frozen", False)) and (
        Path(sys.executable).resolve().parent / "portable.txt"
    ).is_file()


def list_drives() -> list[dict]:
    """Enumerate fixed local drives with total/free bytes and non-system recommendation."""
    if os.name != "nt":
        root = Path("/")
        try:
            usage = shutil.disk_usage(root)
            return [{"letter": "/", "root": "/", "is_system": True,
                     "total_bytes": usage.total, "free_bytes": usage.free, "recommended": False}]
        except OSError:
            return []

    import ctypes
    k32 = ctypes.windll.kernel32
    buf_len = k32.GetLogicalDriveStringsW(0, None)
    if buf_len <= 0:
        return []
    buf = ctypes.create_unicode_buffer(buf_len + 1)
    written = k32.GetLogicalDriveStringsW(buf_len, buf)
    if not written:
        return []
    raw_roots = [part for part in buf[:written].split("\x00") if part]
    sys_drive = (os.environ.get("SystemDrive") or "C:").rstrip("\\/").upper()
    drives: list[dict] = []
    for root in raw_roots:
        if k32.GetDriveTypeW(root) != 3:  # DRIVE_FIXED
            continue
        letter = root.rstrip("\\/").upper()
        try:
            usage = shutil.disk_usage(root)
        except OSError:
            continue
        drives.append({
            "letter": letter,
            "root": root,
            "is_system": letter == sys_drive,
            "total_bytes": int(usage.total),
            "free_bytes": int(usage.free),
            "recommended": False,
        })
    candidates = [d for d in drives if not d["is_system"] and d["free_bytes"] > 0]
    if candidates:
        preferred = next((d for d in candidates if d["letter"] == "D:"), None)
        if preferred is None:
            preferred = max(candidates, key=lambda d: d["free_bytes"])
        preferred["recommended"] = True
    return drives


def recommended_non_system_drive() -> Path | None:
    """Return recommended non-system drive root (e.g. D:\\) if present, else None."""
    for item in list_drives():
        if item.get("recommended") and not item.get("is_system"):
            return Path(item["root"])
    return None


def load_storage_config() -> dict[str, str]:
    path = config_dir() / STORAGE_FILE
    base = {key: "" for key in STORAGE_KEYS}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            for key in STORAGE_KEYS:
                val = raw.get(key)
                if isinstance(val, str):
                    base[key] = val.strip()
    except (OSError, ValueError, UnicodeError):
        pass
    return base


def _write_json_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         suffix=".tmp", delete=False) as handle:
            tmp = Path(handle.name)
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def _system_protected_dirs() -> list[Path]:
    if os.name != "nt":
        return [Path("/usr"), Path("/bin"), Path("/sbin"), Path("/etc"), Path("/System")]
    windir = Path(os.environ.get("WINDIR") or r"C:\Windows")
    protected = [windir]
    for env_key in ("ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            protected.append(Path(val))
    out: list[Path] = []
    for p in protected:
        try:
            out.append(p.resolve())
        except OSError:
            out.append(p)
    return out


def validate_dir_path(raw: str, *, allow_empty: bool = True, create: bool = False) -> str:
    if not isinstance(raw, str):
        raise ValueError("Directory path must be a string")
    text = raw.strip()
    if any(ch in text for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid characters in directory path")
    if not text:
        if allow_empty:
            return ""
        raise ValueError("Directory path cannot be empty")
    path = Path(text)
    if not path.is_absolute():
        raise ValueError(f"Directory must be an absolute path: {text}")
    try:
        resolved = path.resolve()
    except OSError as err:
        raise ValueError(f"Invalid directory path '{text}': {err}") from err
    if resolved.parent == resolved:
        raise ValueError(f"Cannot use drive or filesystem root directly: {resolved}")
    for sys_path in _system_protected_dirs():
        if resolved == sys_path or sys_path in resolved.parents:
            raise ValueError(f"Cannot store Cliepp data inside system folder: {resolved}")
    if resolved.exists() and not resolved.is_dir():
        raise ValueError(f"Path exists and is not a directory: {resolved}")
    if create:
        resolved.mkdir(parents=True, exist_ok=True)
    return str(resolved)


def _storage_mode(cfg: dict[str, str]) -> str:
    if cfg.get("data_dir"):
        return "custom"
    if (os.environ.get("CLIPX_DATA_DIR") or "").strip():
        return "env"
    if _is_isolated_app_dir():
        return "isolated"
    if is_portable_mode():
        return "portable"
    if recommended_non_system_drive() is not None:
        return "auto_non_system"
    return "default"


def _resolve_layout(cfg: dict[str, str]) -> dict:
    cfg_dir = config_dir()
    if cfg.get("data_dir"):
        base_data = Path(cfg["data_dir"])
    elif (os.environ.get("CLIPX_DATA_DIR") or "").strip():
        base_data = Path(os.environ["CLIPX_DATA_DIR"].strip())
    elif _is_isolated_app_dir() or is_portable_mode():
        base_data = cfg_dir
    else:
        drive = recommended_non_system_drive()
        base_data = (drive / "ClieppData") if drive is not None else cfg_dir

    projects = Path(cfg["projects_dir"]) if cfg.get("projects_dir") else (base_data / "projects")
    exports_raw = cfg.get("exports_dir") or (os.environ.get("CLIPX_OUTPUT_DIR") or "").strip()
    exports = Path(exports_raw) if exports_raw else None
    models = Path(cfg["models_dir"]) if cfg.get("models_dir") else (base_data / "models")
    cache = Path(cfg["cache_dir"]) if cfg.get("cache_dir") else (base_data / "cache")
    temp = Path(cfg["temp_dir"]) if cfg.get("temp_dir") else (base_data / "temp")
    return {
        "config": cfg_dir,
        "data": base_data,
        "projects": projects,
        "exports": exports,
        "recommended_exports": base_data / "exports",
        "models": models,
        "cache": cache,
        "temp": temp,
    }


def _check_safe_layout(layout: dict) -> None:
    protected = [layout["config"], layout["projects"], layout["models"]]
    if layout["exports"] is not None:
        protected.append(layout["exports"])
    for wipe_key in ("cache", "temp"):
        wipe_path = layout[wipe_key].resolve()
        for perm in protected:
            perm_res = perm.resolve()
            if wipe_path == perm_res or wipe_path in perm_res.parents:
                raise ValueError(
                    f"{wipe_key}_dir ({wipe_path}) cannot equal or contain permanent folder ({perm_res})"
                )
    if layout["projects"].resolve() == layout["models"].resolve():
        raise ValueError("projects_dir and models_dir must be separate folders")


def save_storage_config(patch: dict) -> dict[str, str]:
    """Validate, create, and persist storage overrides cleanly."""
    with _LOCK:
        cur = load_storage_config()
        unknown = set(patch) - set(STORAGE_KEYS)
        if unknown:
            raise ValueError(f"Unknown storage keys: {', '.join(sorted(unknown))}")
        candidate = dict(cur)
        for key, value in patch.items():
            if value is None:
                continue
            candidate[key] = validate_dir_path(value, allow_empty=True, create=False)
        layout = _resolve_layout(candidate)
        _check_safe_layout(layout)
        # Create explicitly configured or resolved workspace folders up front.
        for key in ("projects", "models", "cache", "temp"):
            layout[key].mkdir(parents=True, exist_ok=True)
        if layout["exports"] is not None:
            layout["exports"].mkdir(parents=True, exist_ok=True)
        _write_json_atomic(config_dir() / STORAGE_FILE, candidate)
        if "exports_dir" in patch and patch["exports_dir"] is not None:
            config.save_env({"CLIPX_OUTPUT_DIR": candidate["exports_dir"]})
        return candidate


def data_dir() -> Path:
    return _resolve_layout(load_storage_config())["data"]


def projects_dir() -> Path:
    return _resolve_layout(load_storage_config())["projects"]


def exports_dir() -> Path | None:
    return _resolve_layout(load_storage_config())["exports"]


def recommended_exports_dir() -> Path:
    return _resolve_layout(load_storage_config())["recommended_exports"]


def models_dir() -> Path:
    return _resolve_layout(load_storage_config())["models"]


def whisper_models_dir() -> Path:
    return models_dir() / "whisper"


def vision_models_dir() -> Path:
    return models_dir() / "vision"


def cache_dir() -> Path:
    return _resolve_layout(load_storage_config())["cache"]


def project_cache_dir(pid: str) -> Path:
    return cache_dir() / "projects" / pid


def sfx_cache_dir() -> Path:
    return cache_dir() / "builtin-sfx"


def outro_cache_dir() -> Path:
    return cache_dir() / "generated-outros"


def temp_dir() -> Path:
    return _resolve_layout(load_storage_config())["temp"]


def temp_subdir(name: str) -> Path:
    if not _SUBDIR_RE.fullmatch(name):
        raise ValueError(f"Invalid temp subdirectory name: {name}")
    target = temp_dir() / name
    target.mkdir(parents=True, exist_ok=True)
    return target


def effective_whisper_dir() -> Path:
    env_whisper = (os.environ.get("WHISPER_DIR") or "").strip()
    if env_whisper:
        return Path(env_whisper)
    hf_hub = (os.environ.get("HF_HUB_CACHE") or "").strip()
    if hf_hub:
        return Path(hf_hub)
    hf_home = (os.environ.get("HF_HOME") or "").strip()
    if hf_home:
        return Path(hf_home) / "hub"
    return whisper_models_dir()


def _dir_stats(path: Path | None) -> tuple[int, int]:
    if path is None or not path.is_dir():
        return 0, 0
    total = 0
    count = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                            count += 1
                    except OSError:
                        continue
        except OSError:
            continue
    return total, count


def summary() -> dict[str, str]:
    cfg = load_storage_config()
    layout = _resolve_layout(cfg)
    return {
        "mode": _storage_mode(cfg),
        "config_dir": str(layout["config"]),
        "data_dir": str(layout["data"]),
        "projects_dir": str(layout["projects"]),
        "exports_dir": str(layout["exports"]) if layout["exports"] else "",
        "recommended_exports_dir": str(layout["recommended_exports"]),
        "models_dir": str(layout["models"]),
        "whisper_models_dir": str(effective_whisper_dir()),
        "vision_models_dir": str(vision_models_dir()),
        "cache_dir": str(layout["cache"]),
        "temp_dir": str(layout["temp"]),
    }


def _project_breakdown(proj_root: Path) -> dict:
    project_count = 0
    sources_bytes = 0
    renders_bytes = 0
    cutouts_bytes = 0
    metadata_bytes = 0
    legacy_cache_bytes = 0
    if not proj_root.is_dir():
        return {
            "project_count": 0, "sources_bytes": 0, "renders_bytes": 0,
            "cutouts_bytes": 0, "metadata_bytes": 0, "legacy_cache_bytes": 0,
        }
    try:
        entries = list(proj_root.iterdir())
    except OSError:
        entries = []
    for directory in entries:
        if not directory.is_dir() or directory.name.startswith("."):
            continue
        if (directory / "project.json").is_file():
            project_count += 1
        try:
            for item in directory.iterdir():
                if item.is_file():
                    size = item.stat().st_size
                    if item.name.startswith("source."):
                        sources_bytes += size
                    else:
                        metadata_bytes += size
                elif item.is_dir():
                    sz, _ = _dir_stats(item)
                    if item.name == "renders":
                        renders_bytes += sz
                    elif item.name == "cutouts":
                        cutouts_bytes += sz
                    elif item.name in {"thumbs", "strips", "waves"}:
                        legacy_cache_bytes += sz
        except OSError:
            continue
    return {
        "project_count": project_count,
        "sources_bytes": sources_bytes,
        "renders_bytes": renders_bytes,
        "cutouts_bytes": cutouts_bytes,
        "metadata_bytes": metadata_bytes,
        "legacy_cache_bytes": legacy_cache_bytes,
    }


def _legacy_status(cfg_dir: Path, data_root: Path) -> dict:
    try:
        same_root = cfg_dir.resolve() == data_root.resolve()
    except OSError:
        same_root = cfg_dir == data_root
    if same_root or not cfg_dir.is_dir():
        return {"exists": False, "path": str(cfg_dir), "bytes": 0, "project_count": 0, "items": []}
    items = []
    total = 0
    project_count = 0
    for name in ("projects", "models", "builtin-sfx", "generated-outros", "imports", "updates"):
        target = cfg_dir / name
        if not target.is_dir():
            continue
        sz, files = _dir_stats(target)
        if name == "projects":
            project_count = sum(1 for d in target.iterdir() if d.is_dir() and (d / "project.json").is_file())
        if sz > 0 or files > 0 or project_count > 0:
            total += sz
            items.append({"name": name, "bytes": sz, "file_count": files})
    return {
        "exists": bool(items),
        "path": str(cfg_dir),
        "bytes": total,
        "project_count": project_count,
        "items": items,
    }


def storage_status() -> dict:
    """Full inspection payload for backend storage roles, paths, drives, usage, and legacy AppData."""
    cfg = load_storage_config()
    layout = _resolve_layout(cfg)
    whisper_path = effective_whisper_dir()
    vision_path = vision_models_dir()

    folder_specs = [
        ("config", layout["config"], True, "Konfigurasi ringan (.env, branding, preset, updater)"),
        ("projects", layout["projects"], False, "Project permanen (metadata, transkrip, video sumber, hasil render)"),
        ("exports", layout["exports"], False, "Folder tujuan salinan ekspor akhir (opsional)"),
        ("models_whisper", whisper_path, False, "Model Whisper untuk transkrip AI"),
        ("models_vision", vision_path, False, "Model deteksi wajah & background cutout"),
        ("cache", layout["cache"], True, "Cache sementara yang aman dihapus (thumbnail, filmstrip, waveform, SFX cache)"),
        ("temp", layout["temp"], True, "File scratch sementara (unduhan yt-dlp, audio ekstraksi, staging update)"),
    ]
    folders = {}
    reclaimable_bytes = 0
    total_bytes = 0
    seen_dirs: set[Path] = set()
    for key, path, cleanable, desc in folder_specs:
        # Config folder size sums top-level config files only to avoid double-counting when data_dir == config_dir.
        if key == "config":
            sz, files = 0, 0
            if path.is_dir():
                try:
                    with os.scandir(path) as it:
                        for entry in it:
                            try:
                                if entry.is_file(follow_symlinks=False):
                                    sz += entry.stat(follow_symlinks=False).st_size
                                    files += 1
                            except OSError:
                                continue
                except OSError:
                    pass
        else:
            sz, files = _dir_stats(path)
        role = _PERSISTENCE[key]
        folders[key] = {
            "path": str(path) if path is not None else "",
            "persistence": role,
            "cleanable": cleanable,
            "bytes": sz,
            "file_count": files,
            "description": desc,
        }
        if path is not None:
            try:
                resolved = path.resolve()
            except OSError:
                resolved = path
            if resolved not in seen_dirs:
                seen_dirs.add(resolved)
                total_bytes += sz
                if role in {"cache", "temp"}:
                    reclaimable_bytes += sz

    breakdown = _project_breakdown(layout["projects"])
    legacy = _legacy_status(layout["config"], layout["data"])
    reclaimable_bytes += breakdown["legacy_cache_bytes"]
    return {
        "mode": _storage_mode(cfg),
        "summary": summary(),
        "config": cfg,
        "drives": list_drives(),
        "folders": folders,
        "project_breakdown": breakdown,
        "legacy": legacy,
        "total_bytes": total_bytes,
        "reclaimable_bytes": reclaimable_bytes,
    }


def _unlink_counted(path: Path) -> tuple[int, int, int]:
    """Delete one file safely. Returns (removed_files, freed_bytes, skipped)."""
    try:
        size = path.stat().st_size if path.is_file() else 0
    except OSError:
        size = 0
    try:
        path.unlink(missing_ok=True)
        return (0 if path.exists() else 1), (0 if path.exists() else size), (1 if path.exists() else 0)
    except OSError:
        return 0, 0, 1


def _remove_dir_counted(directory: Path) -> tuple[int, int, int, int]:
    """Recursively delete directory contents safely. Returns (files, dirs, bytes, skipped)."""
    if not directory.exists():
        return 0, 0, 0, 0
    files_rm = dirs_rm = freed = skipped = 0
    for item in list(directory.iterdir()):
        try:
            if item.is_dir() and not item.is_symlink():
                f, d, b, s = _remove_dir_counted(item)
                files_rm += f
                dirs_rm += d
                freed += b
                skipped += s
                try:
                    item.rmdir()
                    dirs_rm += 1
                except OSError:
                    if item.exists():
                        skipped += 1
            else:
                f, b, s = _unlink_counted(item)
                files_rm += f
                freed += b
                skipped += s
        except OSError:
            skipped += 1
    try:
        directory.rmdir()
        dirs_rm += 1
    except OSError:
        pass
    return files_rm, dirs_rm, freed, skipped


def cleanup(
    targets: list[str] | None = None,
    *,
    active_pids: set[str] | None = None,
    active_job_ids: set[str] | None = None,
) -> dict:
    """Sweep disposable temp/cache/orphan files without touching permanent data or active jobs."""
    from . import project

    allowed = {"temp", "cache", "orphan_cutouts", "orphan_renders", "updates", "legacy_cache"}
    selected = list(dict.fromkeys(targets or ["temp", "cache", "orphan_cutouts", "orphan_renders"]))
    bad = [t for t in selected if t not in allowed]
    if bad:
        raise ValueError(f"Unknown cleanup target: {', '.join(bad)}")

    busy_pids = set(active_pids or ())
    busy_jobs = set(active_job_ids or ())
    files_rm = dirs_rm = freed = skipped = 0

    def add(f=0, d=0, b=0, s=0):
        nonlocal files_rm, dirs_rm, freed, skipped
        files_rm += f
        dirs_rm += d
        freed += b
        skipped += s

    t_dir = temp_dir()
    if "temp" in selected and t_dir.is_dir():
        imports_dir = t_dir / "imports"
        if imports_dir.is_dir():
            for child in list(imports_dir.iterdir()):
                if child.name in busy_jobs:
                    skipped += 1
                    continue
                if child.is_dir():
                    add(*_remove_dir_counted(child))
                else:
                    f, b, s = _unlink_counted(child)
                    add(f=f, b=b, s=s)
        for sub in ("asr", "media"):
            sub_path = t_dir / sub
            if sub_path.is_dir():
                for child in list(sub_path.iterdir()):
                    if child.is_dir():
                        add(*_remove_dir_counted(child))
                    else:
                        f, b, s = _unlink_counted(child)
                        add(f=f, b=b, s=s)
        for pattern in ("*.tmp", "*.part"):
            for stray in t_dir.glob(pattern):
                if stray.is_file():
                    f, b, s = _unlink_counted(stray)
                    add(f=f, b=b, s=s)

    if "updates" in selected:
        update_roots = [t_dir / "updates", config_dir() / "updates"]
        seen_upd: set[Path] = set()
        for upd_root in update_roots:
            try:
                res = upd_root.resolve()
            except OSError:
                res = upd_root
            if res in seen_upd or not upd_root.is_dir():
                continue
            seen_upd.add(res)
            for child in list(upd_root.iterdir()):
                if child.name in {"apply.log", "apply-error.txt"}:
                    continue
                if child.is_dir():
                    add(*_remove_dir_counted(child))
                else:
                    f, b, s = _unlink_counted(child)
                    add(f=f, b=b, s=s)

    if "cache" in selected:
        c_dir = cache_dir()
        proj_caches = c_dir / "projects"
        if proj_caches.is_dir():
            for child in list(proj_caches.iterdir()):
                if child.name in busy_pids:
                    skipped += 1
                    continue
                if child.is_dir():
                    add(*_remove_dir_counted(child))
                else:
                    f, b, s = _unlink_counted(child)
                    add(f=f, b=b, s=s)
        for c_sub in ("builtin-sfx", "generated-outros"):
            target = c_dir / c_sub
            if target.is_dir():
                add(*_remove_dir_counted(target))
        # Also remove legacy thumb/strip/wave caches that still live inside permanent project dirs.
        p_root = project.projects_dir()
        if p_root.is_dir():
            for p_dir in list(p_root.iterdir()):
                if not p_dir.is_dir() or p_dir.name in busy_pids:
                    continue
                for kind in ("thumbs", "strips", "waves"):
                    kind_dir = p_dir / kind
                    if kind_dir.is_dir():
                        add(*_remove_dir_counted(kind_dir))

    if "legacy_cache" in selected:
        cfg_root = config_dir()
        d_root = data_dir()
        if cfg_root.resolve() != d_root.resolve():
            for name in ("imports", "builtin-sfx", "generated-outros", "updates"):
                legacy_sub = cfg_root / name
                if legacy_sub.is_dir():
                    add(*_remove_dir_counted(legacy_sub))

    sweep_stats = project.sweep(
        active_pids=busy_pids,
        clean_temp=("temp" in selected),
        clean_renders=("orphan_renders" in selected),
        clean_cutouts=("orphan_cutouts" in selected),
        clean_cache=("cache" in selected),
    )
    add(
        f=sweep_stats["removed_files"],
        d=sweep_stats["removed_dirs"],
        b=sweep_stats["freed_bytes"],
        s=sweep_stats["skipped"],
    )
    return {
        "targets": selected,
        "removed_files": files_rm,
        "removed_dirs": dirs_rm,
        "freed_bytes": freed,
        "skipped": skipped,
    }


def _rewrite_migrated_paths(data: dict, old_dir: Path, new_dir: Path) -> None:
    old_res = old_dir.resolve()
    src = data.get("source")
    if isinstance(src, dict) and src.get("path"):
        try:
            sp = Path(src["path"]).resolve()
            if src.get("owned") or sp.is_relative_to(old_res):
                if sp.is_relative_to(old_res):
                    src["path"] = str((new_dir / sp.relative_to(old_res)).resolve())
        except OSError:
            pass
    for clip in data.get("clips", []):
        for overlay in clip.get("overlays") or []:
            raw_path = overlay.get("path")
            if not raw_path:
                continue
            try:
                op = Path(raw_path).resolve()
                if op.is_relative_to(old_res):
                    overlay["path"] = str((new_dir / op.relative_to(old_res)).resolve())
            except OSError:
                continue


def migrate_legacy(
    *,
    source_dir: Path | None = None,
    include_projects: bool = True,
    include_models: bool = True,
    cleanup_legacy_cache: bool = True,
) -> dict:
    """Copy+verify projects & models from legacy AppData dir to current data_dir across drives safely."""
    from . import project

    src_root = (Path(source_dir) if source_dir is not None else config_dir()).resolve()
    dst_data = data_dir().resolve()
    dst_projects = projects_dir().resolve()
    dst_vision = vision_models_dir().resolve()
    if src_root == dst_data and (src_root / "projects").resolve() == dst_projects:
        raise ValueError("Source legacy directory matches current storage location")

    migrated_projects = 0
    skipped_projects = 0
    migrated_models = 0
    freed_bytes = 0
    errors: list[str] = []

    if include_projects and (src_root / "projects").is_dir() and (src_root / "projects").resolve() != dst_projects:
        dst_projects.mkdir(parents=True, exist_ok=True)
        for old_dir in sorted((src_root / "projects").iterdir()):
            if not old_dir.is_dir() or old_dir.name.startswith("."):
                continue
            meta_file = old_dir / "project.json"
            if not meta_file.is_file():
                continue
            pid = old_dir.name
            final_dir = dst_projects / pid
            if final_dir.exists():
                skipped_projects += 1
                continue
            stage_dir = dst_projects / f".migrate-{pid}"
            shutil.rmtree(stage_dir, ignore_errors=True)
            try:
                old_sz, _ = _dir_stats(old_dir)
                shutil.copytree(
                    old_dir,
                    stage_dir,
                    ignore=shutil.ignore_patterns("thumbs", "strips", "waves", "*.tmp", "*.part"),
                )
                meta = json.loads((stage_dir / "project.json").read_text(encoding="utf-8"))
                _rewrite_migrated_paths(meta, old_dir, final_dir)
                _write_json_atomic(stage_dir / "project.json", meta)
                os.replace(stage_dir, final_dir)
                if not (final_dir / "project.json").is_file():
                    raise RuntimeError("Migrated project verification failed")
                shutil.rmtree(old_dir, ignore_errors=True)
                if not old_dir.exists():
                    freed_bytes += old_sz
                migrated_projects += 1
            except Exception as err:
                shutil.rmtree(stage_dir, ignore_errors=True)
                errors.append(f"project {pid}: {err}")
        try:
            legacy_proj_root = src_root / "projects"
            if legacy_proj_root.is_dir() and not any(legacy_proj_root.iterdir()):
                legacy_proj_root.rmdir()
        except OSError:
            pass

    if include_models and (src_root / "models").is_dir() and (src_root / "models").resolve() != dst_vision:
        dst_vision.mkdir(parents=True, exist_ok=True)
        for model_file in list((src_root / "models").iterdir()):
            if not model_file.is_file() or model_file.suffix.lower() not in {".onnx", ".tflite"}:
                continue
            target = dst_vision / model_file.name
            try:
                sz = model_file.stat().st_size
                if target.is_file() and target.stat().st_size == sz:
                    model_file.unlink(missing_ok=True)
                else:
                    part = dst_vision / f".{model_file.name}.part"
                    shutil.copy2(model_file, part)
                    os.replace(part, target)
                    model_file.unlink(missing_ok=True)
                freed_bytes += sz
                migrated_models += 1
            except Exception as err:
                errors.append(f"model {model_file.name}: {err}")
        try:
            legacy_models = src_root / "models"
            if legacy_models.is_dir() and not any(legacy_models.iterdir()):
                legacy_models.rmdir()
        except OSError:
            pass

    if cleanup_legacy_cache and src_root != dst_data:
        for name in ("imports", "builtin-sfx", "generated-outros"):
            target = src_root / name
            if target.is_dir():
                _, _, b, _ = _remove_dir_counted(target)
                freed_bytes += b

    project.clear_listing_cache()
    return {
        "migrated_projects": migrated_projects,
        "skipped_projects": skipped_projects,
        "migrated_models": migrated_models,
        "freed_bytes": freed_bytes,
        "errors": errors,
    }

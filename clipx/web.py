"""Local project API. Bounded heavy-job and face-tracking workers."""
from __future__ import annotations

import json
import logging
import hashlib
import asyncio
import copy
import array
import sys
import tempfile
import weakref
import math
import queue
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit, quote
from datetime import datetime, timedelta
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable
from typing import Literal

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import __version__, ai_meta, background, captions, face, fetch, gpu, pipeline, project, reframe, storage, updater
from . import export as export_settings
from . import transcribe as transcribe_mod
from .config import (APP_DIR, EDITOR_DEFAULTS, PROVIDERS, SHORTCUTS, Settings, default_clip_crop, effective_branding, ffmpeg, load_branding,
                     load_editor_prefs, load_keybindings, load_settings, save_env, validate_branding, validate_editor_prefs, validate_keybindings, merge_branding)
from .llm import ai_feature, chat, on_model, typo_corrections, write_hook
from .media import CREATE_NO_WINDOW, Cancelled, VideoInfo, has_audio
from .posts import compose_description, parse_sources, parse_tags, strip_footer
from .transcribe import load_transcript, parse_srt

STATIC_DIR = Path(__file__).resolve().parent / "static"
open_dialog: Callable | None = None
_lock = threading.RLock()
_branding_lock = threading.Lock()
_hook_busy = threading.Semaphore(2)
_media_locks_guard = threading.Lock()
_media_locks = weakref.WeakValueDictionary()
_media_slots = threading.Semaphore(3)
_presets_lock = threading.Lock()


def _media_lock(path: Path):
    with _media_locks_guard:
        key = str(path.resolve())
        lock = _media_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _media_locks[key] = lock
        return lock
_queue: queue.Queue = queue.Queue(maxsize=100)
_track_queue: queue.Queue = queue.Queue(maxsize=100)
_worker: threading.Thread | None = None
_track_worker: threading.Thread | None = None
_stopping = False
JOBS: dict[str, Job] = {}


@dataclass
class Job:
    id: str
    kind: str
    project_id: str | None
    status: str = "queued"
    stage: str = "queued"
    message: str = "waiting for the worker"
    progress: float = 0.0
    error: str = ""
    result: object = None
    model: str = ""
    cancel: threading.Event = field(default_factory=threading.Event)
    source_url: str = ""

    def public(self):
        return {key: value for key, value in vars(self).items() if key != "cancel"}


def _prune():
    finished = [key for key, job in JOBS.items() if job.status in {"done", "error", "cancelled"}]
    for key in finished[:-50]:
        del JOBS[key]


def _consume(jobs):
    while True:
        item = jobs.get()
        try:
            if item is None:
                return
            job, work = item
            def answered(model):
                with _lock:
                    job.model = model
            token = on_model.set(answered)
            with _lock:
                if not job.cancel.is_set():
                    job.status = "running"
            try:
                if job.cancel.is_set():
                    raise Cancelled("cancelled")
                result = work(job)
                with _lock:
                    job.result = {"project_id": job.project_id}
                    if job.model:
                        job.result["model"] = job.model
                    if job.kind == "translate":
                        job.result["lang"] = result.get("language", "")
                    elif job.kind == "cutout":
                        job.result["overlay"] = result
                    elif job.kind == "fill-subtitles":
                        job.result["added"] = result["added"]
                    elif job.kind == "typos":
                        job.result["corrections"] = result
                    elif job.kind in {"template", "speakers", "update", "model"} and isinstance(result, dict):
                        job.result.update(result)
                    elif isinstance(result, list):
                        job.result["count"] = len(result)
                    elif job.kind == "analyze":
                        job.result["count"] = len(result.get("clips", []))
                    del result
                    job.status = "cancelled" if job.cancel.is_set() else "done"
                    job.stage = job.status
                    job.progress = 1.0 if job.status == "done" else job.progress
            except Exception as error:
                with _lock:
                    job.status = "cancelled" if isinstance(error, Cancelled) or job.cancel.is_set() else "error"
                    job.stage = job.status
                    job.error = str(error)
                    job.message = str(error)
            finally:
                on_model.reset(token)
                with _lock:
                    _prune()
        finally:
            jobs.task_done()
            item = work = None


def start_jobs():
    global _worker, _track_worker, _stopping
    with _lock:
        if _worker and _worker.is_alive():
            return
        project.sweep()
        shutil.rmtree(APP_DIR / "imports", ignore_errors=True)
        temp_root = storage.temp_dir()
        for temp_name in ("imports", "asr", "media"):
            sub = temp_root / temp_name
            if sub.is_dir():
                for child in list(sub.iterdir()):
                    if child.is_dir():
                        storage._remove_dir_counted(child)
                    else:
                        storage._unlink_counted(child)
        for p in project.list_all():
            if p["status"] in {"analyzing", "rendering"}:
                project.update(p["id"], lambda current: current.update(status="error", error="Interrupted"))
        _stopping = False
        _worker = threading.Thread(target=_consume, args=(_queue,), name="clipx-worker", daemon=True)
        _track_worker = threading.Thread(target=_consume, args=(_track_queue,), name="clipx-track", daemon=True)
        _worker.start()
        _track_worker.start()


def cancel_all_jobs():
    global _stopping
    with _lock:
        _stopping = True
        for job in JOBS.values():
            if job.status in {"queued", "running"}:
                job.cancel.set()


def stop_jobs():
    cancel_all_jobs()
    workers = ((_queue, _worker), (_track_queue, _track_worker))
    for jobs, worker in workers:
        while True:
            try:
                item = jobs.get_nowait()
            except queue.Empty:
                break
            if item is not None:
                with _lock:
                    item[0].status = item[0].stage = "cancelled"
            jobs.task_done()
        if worker and worker.is_alive():
            jobs.put_nowait(None)
    deadline = time.monotonic() + 5
    for jobs, worker in workers:
        if worker and worker.is_alive():
            worker.join(timeout=max(0, deadline - time.monotonic()))
    with _lock:
        _prune()


@asynccontextmanager
async def lifespan(app):
    gpu.start_detection()
    start_jobs()
    try:
        yield
    finally:
        from starlette.concurrency import run_in_threadpool
        await run_in_threadpool(stop_jobs)


async def _local_only(request: Request):
    if not request.url.path.startswith(("/api/", "/media/")):
        return
    host = (request.headers.get("host") or "").rsplit(":", 1)[0]
    origin = request.headers.get("origin")
    if host not in {"127.0.0.1", "localhost", "[::1]"} or (origin and origin != f"{request.url.scheme}://{request.headers.get('host')}"):
        raise HTTPException(403, "API is only available from localhost")


app = FastAPI(title="clipx", docs_url=None, redoc_url=None, lifespan=lifespan,
              dependencies=[Depends(_local_only)])
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.exception_handler(FileNotFoundError)
async def missing(request, error):
    return JSONResponse({"detail": "project or file not found"}, status_code=404)


@app.exception_handler(ValueError)
async def invalid(request, error):
    return JSONResponse({"detail": str(error)}, status_code=400)


def _id(value):
    if not re.fullmatch(r"[a-z0-9]{6,16}", value):
        raise HTTPException(400, "invalid id")
    return value


def _load(pid):
    data = project.load(_id(pid))
    for clip in data.get("clips", []):
        clip.setdefault("hook", "")
        clip.setdefault("description", "")
    return data


def _inside(pid, name):
    directory = project.project_dir(_id(pid)).resolve()
    path = (directory / name).resolve()
    if not path.is_relative_to(directory):
        raise HTTPException(400, "path escapes project directory")
    return path


def _find(items, key):
    _id(key)
    for item in items:
        if item["id"] == key:
            return item
    raise HTTPException(404, "item not found")


def _event(job, event):
    with _lock:
        job.stage = str(event.get("stage", job.stage))
        job.message = str(event.get("message", ""))[:2000]
        job.progress = max(0.0, min(1.0, float(event.get("progress") or 0)))


def _submit(kind, pid, work, prepare=None):
    with _lock:
        if _stopping:
            raise HTTPException(503, "worker is shutting down")
        if pid is not None:
            _idle(pid)
        jobs = _track_queue if kind == "track" else _queue
        if jobs.full():
            raise HTTPException(429, "job queue is full")
        if prepare:
            prepare()
        job = Job(uuid.uuid4().hex[:12], kind, pid)
        try:
            jobs.put_nowait((job, work))
        except queue.Full:
            raise HTTPException(429, "job queue is full")
        JOBS[job.id] = job
        return {"job": job.public()}


def _idle(pid):
    with _lock:
        if any(job.project_id == pid and job.status in {"queued", "running"} for job in JOBS.values()):
            raise HTTPException(409, "project has an active job")


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/config")
def config():
    s = load_settings()
    return {"version": __version__,
            "provider": s.provider, "base_url": s.base_url, "model": s.model,
            "gpu": {"enabled": gpu.enabled()},
            "fallback_models": s.fallback_models, "fallback_mode": s.fallback_mode,
            "output_dir": s.output_dir,
            "shortcuts": SHORTCUTS, "keybindings": load_keybindings(),
            "editor": load_editor_prefs(),
            "has_key": bool(s.api_key), "key_hint": s.api_key[-4:] if len(s.api_key) >= 12 else "",
            "providers": {name: {"base_url": p["base_url"], "model": p["model"]} for name, p in PROVIDERS.items()},
            "reframe": s.reframe, "min_seconds": s.min_seconds, "max_seconds": s.max_seconds,
            "clip_count": s.clip_count, "whisper_model": s.whisper_model, "whisper_dir": s.whisper_dir,
            "llm_ready": s.has_llm,
            "storage": storage.summary(),
            "fonts": captions.available_fonts(), "formats": list(reframe.FORMATS), "desktop": open_dialog is not None}


class LLMSettings(BaseModel):
    provider: str
    base_url: str = ""
    model: str = ""
    api_key: str = ""
    fallback_models: list[str] = Field(default_factory=list, max_length=10)
    fallback_mode: Literal["manual", "auto"] = "manual"


@app.get("/api/fonts")
def fonts():
    return {"fonts": captions.available_fonts()}


class OutputSettings(BaseModel):
    output_dir: str = ""


@app.put("/api/settings/keyboard")
def save_keyboard(body: dict):
    try:
        validate_keybindings(body)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    project._write_json(APP_DIR / "keyboard.json", body)
    return {"keybindings": body}


@app.put("/api/settings/editor")
def save_editor_settings(body: dict):
    if not isinstance(body, dict) or set(body) - EDITOR_DEFAULTS.keys():
        raise HTTPException(400, "unknown editor preference")
    try:
        merged = validate_editor_prefs({**load_editor_prefs(), **body})
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    project._write_json(APP_DIR / "editor.json", merged)
    return {"editor": merged}


def _output_dir(value: str) -> str:
    if "\n" in value or "\r" in value or value and (not Path(value).is_absolute() or not Path(value).is_dir()):
        raise HTTPException(400, "output directory must be an absolute existing directory")
    return value


@app.post("/api/settings/output")
def save_output(body: OutputSettings):
    value = _output_dir(body.output_dir)
    save_env({"CLIPX_OUTPUT_DIR": value})
    if storage.load_storage_config().get("exports_dir"):
        storage.save_storage_config({"exports_dir": value})
    return {"output_dir": value}


class StorageConfigInput(BaseModel):
    data_dir: str | None = Field(None, max_length=400)
    projects_dir: str | None = Field(None, max_length=400)
    exports_dir: str | None = Field(None, max_length=400)
    models_dir: str | None = Field(None, max_length=400)
    cache_dir: str | None = Field(None, max_length=400)
    temp_dir: str | None = Field(None, max_length=400)


class StorageCleanupInput(BaseModel):
    targets: list[Literal["temp", "cache", "orphan_cutouts", "orphan_renders", "updates", "legacy_cache"]] | None = None


class StorageMigrateInput(BaseModel):
    include_projects: bool = True
    include_models: bool = True
    cleanup_legacy_cache: bool = True


@app.get("/api/storage")
def storage_status():
    return storage.storage_status()


@app.put("/api/storage")
def update_storage_config(body: StorageConfigInput):
    patch = {k: v for k, v in body.model_dump().items() if v is not None}
    with _lock:
        if patch and any(k != "exports_dir" for k in patch):
            if any(job.status in {"queued", "running"} for job in JOBS.values()):
                raise HTTPException(409, "Cannot change storage folders while jobs are running")
    try:
        storage.save_storage_config(patch)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    project.clear_listing_cache()
    return storage.storage_status()


@app.post("/api/storage/cleanup")
def cleanup_storage(body: StorageCleanupInput | None = None):
    with _lock:
        active_pids = {job.project_id for job in JOBS.values() if job.project_id and job.status in {"queued", "running"}}
        active_job_ids = {job.id for job in JOBS.values() if job.status in {"queued", "running"}}
    try:
        res = storage.cleanup(body.targets if body else None, active_pids=active_pids, active_job_ids=active_job_ids)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return {**res, "storage": storage.storage_status()}


@app.post("/api/storage/migrate")
def migrate_storage(body: StorageMigrateInput | None = None):
    opts = body or StorageMigrateInput()
    with _lock:
        if any(job.status in {"queued", "running"} for job in JOBS.values()):
            raise HTTPException(409, "Cannot migrate storage while jobs are running")
    try:
        res = storage.migrate_legacy(
            include_projects=opts.include_projects,
            include_models=opts.include_models,
            cleanup_legacy_cache=opts.cleanup_legacy_cache,
        )
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return {**res, "storage": storage.storage_status()}


class UpdaterSettingsInput(BaseModel):
    auto_update: bool | None = None
    check_on_startup: bool | None = None
    repo: str | None = Field(None, max_length=120)
    token: str | None = Field(None, max_length=300)
    skipped_version: str | None = Field(None, max_length=40)


@app.get("/api/updater")
def updater_status():
    return updater.status()


@app.post("/api/updater/settings")
def updater_settings(body: UpdaterSettingsInput):
    try:
        updater.save_prefs(body.model_dump())
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return updater.status()


@app.post("/api/updater/check")
def updater_check():
    try:
        return updater.check_update()
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@app.post("/api/updater/install")
def updater_install():
    return _submit("update", None, lambda j: updater.download_update(on_event=lambda e: _event(j, e), cancel=j.cancel))


@app.post("/api/updater/apply")
def updater_apply():
    return updater.apply_staged_update()


def _draft(body) -> Settings:
    if body.provider not in PROVIDERS:
        raise HTTPException(400, "unknown provider")
    base_url = body.base_url.strip() or PROVIDERS[body.provider]["base_url"]
    if not base_url.startswith(("http://", "https://")):
        raise HTTPException(400, "base URL must start with http:// or https://")
    if any("\n" in value or "\r" in value for value in (base_url, body.model, body.api_key, *body.fallback_models)):
        raise HTTPException(400, "values must be a single line")
    model = body.model.strip() or PROVIDERS[body.provider]["model"]
    if not model:
        raise HTTPException(400, "model is required for a custom endpoint")
    draft = load_settings(provider=body.provider, base_url=base_url, model=model)
    saved = load_settings()
    same = urlsplit(base_url).hostname == urlsplit(saved.base_url).hostname
    draft.api_key = body.api_key.strip() or (saved.api_key if same else "")
    if any("," in value for value in body.fallback_models):
        raise HTTPException(400, "fallback model IDs cannot contain commas")
    draft.fallback_models = body.fallback_models
    draft.fallback_mode = body.fallback_mode
    draft.clamp()
    return draft


@app.post("/api/settings/models")
def list_models(body: LLMSettings):
    body.model = body.model or "-"
    draft = _draft(body)
    headers = {
        "Authorization": f"Bearer {draft.api_key or 'none'}",
        "Accept": "application/json",
        "User-Agent": f"Cliepp/{__version__}",
    }
    suffix = ""
    if draft.provider == "anthropic" or urlsplit(draft.base_url).hostname == "api.anthropic.com":
        headers.update({"x-api-key": draft.api_key, "anthropic-version": "2023-06-01"})
        suffix = "?limit=1000"
    request = urllib.request.Request(draft.base_url.rstrip("/") + "/models" + suffix,
                                     headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            data = json.loads(response.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:240].strip()
        if draft.api_key:
            detail = detail.replace(draft.api_key, "***")
        msg = f"HTTP {error.code}: {detail}" if detail else str(error)
        return {"ok": False, "models": [], "message": f"Could not list models ({msg})"[:240]}
    except (OSError, ValueError) as error:
        return {"ok": False, "models": [], "message": f"Could not list models: {str(error)[:200]}"}
    items = data.get("data", data) if isinstance(data, dict) else data
    ids = sorted({str(i.get("id", "")).removeprefix("models/") if isinstance(i, dict) else str(i) for i in items or []} - {""})
    return {"ok": True, "models": ids[:1000]}


@app.post("/api/settings/test")
def test_settings(body: LLMSettings, model: str | None = None):
    if model is not None:
        body = body.model_copy(update={"model": model})
    draft = _draft(body)
    draft.fallback_mode = "manual"
    draft.fallback_models = []
    try:
        with ai_feature("test"):
            answer = chat(draft, [{"role": "user", "content": "Reply with the word OK."}], timeout=60)
    except RuntimeError as error:
        return {"ok": False, "message": str(error)[:400]}
    return {"ok": True, "model": getattr(answer, "model", draft.model),
            "message": f"{draft.model} replied: {answer.strip()[:60]}"}


class AIPricingInput(BaseModel):
    usd_to_idr: float | None = Field(None, gt=0, le=1_000_000, allow_inf_nan=False)
    pricing: dict[str, dict[str, float]] | None = None


class AIPrefsInput(BaseModel):
    auto_polish_hook: bool | None = None
    hook_rounds: int | None = Field(None, ge=1, le=2)
    max_transcript_chars: int | None = Field(None, ge=10_000, le=400_000)
    slice_prompt_ranges: bool | None = None


class AISkillCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=50_000)
    enabled: bool = True
    scope: list[Literal["all", "analyze", "hook", "translate", "typos"]] = Field(default_factory=lambda: ["all"])


class AISkillPatchInput(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    content: str | None = Field(None, min_length=1, max_length=50_000)
    enabled: bool | None = None
    scope: list[Literal["all", "analyze", "hook", "translate", "typos"]] | None = None


@app.get("/api/ai/usage")
def get_ai_usage(period: Literal["today", "7d", "30d", "all"] = "all"):
    return ai_meta.usage_summary(period)


@app.post("/api/ai/usage/reset")
def reset_ai_usage():
    return ai_meta.reset_usage()


@app.put("/api/ai/pricing")
def update_ai_pricing(body: AIPricingInput):
    try:
        return ai_meta.save_pricing(usd_to_idr=body.usd_to_idr, pricing=body.pricing)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@app.get("/api/ai/prefs")
def get_ai_prefs():
    return ai_meta.load_ai_prefs()


@app.put("/api/ai/prefs")
def update_ai_prefs(body: AIPrefsInput):
    patch = {k: v for k, v in body.model_dump().items() if v is not None}
    try:
        return ai_meta.save_ai_prefs(patch)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@app.get("/api/ai/skills")
def get_ai_skills():
    return {"items": ai_meta.list_skills()}


@app.post("/api/ai/skills")
def create_ai_skill(body: AISkillCreateInput):
    try:
        item = ai_meta.create_skill(body.name, body.content, enabled=body.enabled, scope=body.scope)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return {"item": item, "items": ai_meta.list_skills()}


@app.patch("/api/ai/skills/{sid}")
def patch_ai_skill(sid: str, body: AISkillPatchInput):
    patch = {k: v for k, v in body.model_dump().items() if v is not None}
    try:
        item = ai_meta.update_skill(_id(sid), patch)
    except ValueError as error:
        raise HTTPException(404 if "tidak ditemukan" in str(error) else 400, str(error)) from error
    return {"item": item, "items": ai_meta.list_skills()}


@app.delete("/api/ai/skills/{sid}")
def delete_ai_skill(sid: str):
    try:
        ai_meta.delete_skill(_id(sid))
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    return {"ok": True, "items": ai_meta.list_skills()}


class GPUSettings(BaseModel):
    enabled: bool = Field(strict=True)


class SettingsInput(LLMSettings):
    provider: str = "openai"
    gpu: GPUSettings | None = None


@app.get("/api/gpu")
def gpu_status():
    return gpu.detect()


@app.post("/api/gpu/detect")
def gpu_detect():
    return gpu.detect(refresh=True)


@app.post("/api/settings")
def save_settings(body: SettingsInput):
    if body.gpu is not None:
        gpu.save(body.gpu.enabled)
        if body.model_fields_set <= {"gpu"}:
            return config()
    draft = _draft(body)
    updates = {"LLM_PROVIDER": draft.provider, "LLM_BASE_URL": draft.base_url, "LLM_MODEL": draft.model}
    updates.update(LLM_FALLBACK_MODELS=",".join(draft.fallback_models), LLM_FALLBACK_MODE=draft.fallback_mode)
    if body.api_key.strip():
        updates["LLM_API_KEY"] = body.api_key.strip()
    save_env(updates)
    return config()


@app.get("/api/projects")
def list_projects():
    return [{**{key: p[key] for key in ("id", "name", "created", "updated", "status")},
             "duration": p["source"].get("duration", 0), "clip_count": len(p["clips"]),
             "render_count": len(p["renders"]), "thumb": f"/media/{p['id']}/thumb.jpg"} for p in project.list_all()]


@app.get("/api/renders")
def list_renders(q: str = "", range: Literal["all", "today", "week"] = "all",
                 sort: Literal["newest", "score", "duration"] = "newest", offset: int = 0, limit: int = 48):
    if offset < 0 or not 1 <= limit <= 200 or len(q) > 500:
        raise HTTPException(400, "offset must be nonnegative, limit 1..200, search at most 500 characters")
    rows = project.list_renders()
    today = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff = today if range == "today" else today - timedelta(days=6) if range == "week" else None
    def created(row):
        try:
            return datetime.fromisoformat(row.get("created", "").replace("Z", "+00:00")).astimezone().timestamp()
        except (ValueError, TypeError):
            return 0
    query = q.strip().casefold()
    rows = [row for row in rows if (not query or query in (row["title"] + " " + row["project_name"]).casefold())
            and (cutoff is None or cutoff.timestamp() <= created(row))]
    rows.sort(key=lambda row: (created(row) if sort == "newest" else row.get(sort, 0), created(row), row["id"]), reverse=True)
    total = len(rows)
    for row in rows[offset:offset + limit]:
        row["url"] = f"/media/{row['project_id']}/" + quote(row["file"], safe="/")
        row["thumbnail"] = f"/media/{row['project_id']}/render-thumbs/{row['id']}.jpg"
    return {"items": rows[offset:offset + limit], "total": total, "offset": offset, "limit": limit}


class FileInput(BaseModel):
    path: str


@app.post("/api/projects/file")
def import_file(body: FileInput):
    path = Path(body.path)
    if not path.is_absolute() or not path.is_file():
        raise HTTPException(400, "path must be an existing absolute file")
    return project.create(path.resolve(), str(path))


@app.post("/api/projects/upload")
def upload(video: UploadFile = File(...)):
    directory = storage.temp_subdir("imports") / uuid.uuid4().hex
    directory.mkdir(parents=True)
    suffix = Path(video.filename or "source.mp4").suffix
    suffix = suffix if re.fullmatch(r"\.[a-zA-Z0-9]{1,10}", suffix) else ".mp4"
    path = directory / f"source{suffix}"
    try:
        with path.open("wb") as output:
            shutil.copyfileobj(video.file, output, length=1 << 20)
        if not path.stat().st_size:
            raise HTTPException(400, "empty upload")
        return project.create(path, video.filename or path.name, owned=True)
    finally:
        video.file.close()
        shutil.rmtree(directory, ignore_errors=True)


class URLInput(BaseModel):
    url: str
    cookies: str | None = None


@app.post("/api/projects/url")
def import_url(body: URLInput):
    with _lock:
        return _import_url(body)


def _import_url(body):
    from urllib.parse import urlparse
    if urlparse(body.url).scheme not in {"http", "https"} or not urlparse(body.url).hostname:
        raise HTTPException(400, "URL must use http or https")
    if body.cookies and not Path(body.cookies).is_file():
        raise HTTPException(400, "cookies file not found")
    for job in JOBS.values():
        if job.kind == "import" and job.source_url == body.url and job.status in {"queued", "running"} and not job.cancel.is_set():
            return {"job": job.public()}
    for data in project.list_all():
        if data["source"].get("original") == body.url and Path(data["source"]["path"]).is_file():
            return {"project_id": data["id"]}

    def work(job):
        directory = storage.temp_subdir("imports") / job.id
        try:
            path = fetch.download(body.url, directory, cookies=body.cookies, on_event=lambda e: _event(job, e), cancel=job.cancel)
            pipeline._check_cancel(job.cancel)
            result = project.create(path, body.url, owned=True)
            job.project_id = result["id"]
            return result
        finally:
            shutil.rmtree(directory, ignore_errors=True)
    result = _submit("import", None, work)
    job = JOBS[result["job"]["id"]]
    job.source_url = body.url
    return {"job": job.public()}


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    p = _load(pid)
    p.setdefault("branding", {})
    p["branding_effective"] = effective_branding(p["branding"])
    for clip in p["clips"]:
        clip["caption_anchor"] = captions.caption_anchor(clip, {**p.get("style", {}), **(clip.get("style") or {})}, p["branding_effective"])
    p["source_url"] = f"/media/{pid}/source"
    p["renders"] = [{**r, "url": f"/media/{pid}/{r['file']}", "download": f"/media/{pid}/{r['file']}?download=1"} for r in p["renders"]]
    return p


@app.get("/api/branding")
def get_branding():
    return load_branding()


@app.get("/api/sfx/library")
def get_sfx_library():
    from .sfx import sfx_library
    return {"sfx": sfx_library()}


@app.get("/api/sfx/builtin/{sfx_id}")
def get_builtin_sfx(sfx_id: str):
    from .sfx import ensure_sfx
    try:
        path = ensure_sfx(sfx_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    return FileResponse(path, media_type="audio/wav", filename=f"{sfx_id}.wav")


@app.put("/api/branding")
def put_branding(body: dict):
    with _branding_lock:
        current = load_branding()
        try:
            validate_branding(body, current)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        merged = merge_branding(current, body)
        project._write_json(APP_DIR / "branding.json", merged)
    return merged


@app.put("/api/projects/{pid}/branding")
def put_project_branding(pid: str, body: dict):
    _load(pid)
    try:
        validate_branding(body, load_branding())
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    project.update(pid, lambda p: p.update(branding=body))
    return {"override": body, "effective": effective_branding(body)}


@app.get("/media/branding/watermark")
def branding_watermark(pid: str | None = None):
    branding = effective_branding(_load(pid).get("branding")) if pid else load_branding()
    watermark = branding["watermark"]
    configured = watermark["path"]
    path = Path(configured)
    if (watermark["enabled"] is not True or not configured or
            path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or not path.is_file()):
        raise HTTPException(404, "watermark not found")
    return FileResponse(path, headers={"Cache-Control": "no-store"})


@app.get("/media/branding/bottom-banner")
def branding_bottom_banner(pid: str | None = None):
    branding = effective_branding(_load(pid).get("branding")) if pid else load_branding()
    banner = branding["bottom_banner"]
    path = Path(banner["path"])
    if not banner["enabled"] or not banner["path"] or path.suffix.lower() != ".png" or not path.is_file():
        raise HTTPException(404, "bottom_banner not found")
    return FileResponse(path, headers={"Cache-Control": "no-store"})


class ProjectPatch(BaseModel):
    post_tags: list[str] | str | None = None
    post_source: list[str] | str | None = None
    export: dict | None = None
    container: Literal["mp4", "webm", "mov"] | None = None
    name: str | None = Field(None, min_length=1, max_length=200)
    style: dict | None = None
    options: dict | None = None


@app.patch("/api/projects/{pid}")
def patch_project(pid: str, body: ProjectPatch):
    _load(pid)
    post = _post_settings(body)
    if body.export is not None:
        try:
            body.export = export_settings.settings(body.export)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
    def edit(p):
        try:
            compose_description("", post.get("post_tags", p.get("post_tags", [])), post.get("post_source", p.get("post_source", [])))
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        for key, value in {**body.model_dump(exclude_none=True), **post}.items():
            if key == "style":
                try:
                    captions._style({**p.get("style", {}), **value})
                except (ValueError, TypeError, OverflowError) as error:
                    raise HTTPException(400, str(error)) from error
            if key in {"style", "options"}:
                p.setdefault(key, {}).update(value)
            else:
                p[key] = value
    return project.update(pid, edit)


def _post_settings(body):
    values = body.model_dump(exclude_none=True, include={"post_tags", "post_source"})
    try:
        if "post_tags" in values:
            raw = values["post_tags"]
            values["post_tags"] = parse_tags(raw if isinstance(raw, str) else " ".join(raw))
        if "post_source" in values:
            values["post_source"] = parse_sources(values["post_source"])
        compose_description("", values.get("post_tags", []), values.get("post_source", ""))
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return values


@app.post("/api/projects/{pid}/posts/apply")
def apply_posts(pid: str):
    _load(pid)
    def edit(p):
        for clip in p["clips"]:
            clip["description"] = compose_description(strip_footer(clip.get("description", "")), p.get("post_tags", []), p.get("post_source", ""))
    return project.update(pid, edit)


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    _load(pid)
    _idle(pid)
    project.delete(pid)
    return {"ok": True}


class AnalyzeInput(BaseModel):
    post_tags: list[str] | str | None = None
    post_source: list[str] | str | None = None
    direction: str = Field("", max_length=12000)
    count: int = Field(3, ge=1, le=30)
    min_seconds: float = Field(20, gt=0, le=600, allow_inf_nan=False)
    max_seconds: float = Field(60, gt=0, le=600, allow_inf_nan=False)
    title_language: str = Field("", max_length=40)


class SRTInput(BaseModel):
    path: str | None = None
    content: str | None = Field(None, max_length=5 * 1024 * 1024)
    language: str | None = Field(None, pattern=r"^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$")


class AnalyzeURLInput(AnalyzeInput, URLInput):
    transcript: SRTInput | None = None


@app.post("/api/projects/url/analyze")
def analyze_url(body: AnalyzeURLInput):
    post = _post_settings(body)
    if body.max_seconds < body.min_seconds:
        raise HTTPException(400, "max_seconds must be at least min_seconds")
    with _lock:
        imported = _import_url(body)
        dependency = JOBS[imported["job"]["id"]] if "job" in imported else None
        if dependency:
            for job in JOBS.values():
                if job.kind == "analyze" and job.cancel is dependency.cancel and job.status in {"queued", "running"}:
                    return {"job": job.public()}
        pid = imported.get("project_id")
        def work(job):
            pipeline._check_cancel(job.cancel)
            if dependency and dependency.status != "done":
                raise RuntimeError(dependency.error or "Import did not finish")
            job.project_id = dependency.project_id if dependency else pid
            if body.transcript:
                _save_srt(_load(job.project_id), body.transcript)
            def prepare(p):
                p.update(post)
                p.setdefault("options", {}).update(body.model_dump(include=set(AnalyzeInput.model_fields) - {"post_tags", "post_source"}))
            project.update(job.project_id, prepare)
            return pipeline.analyze(job.project_id, load_settings(), on_event=lambda e: _event(job, e), cancel=job.cancel)
        result = _submit("analyze", pid, work)
        if dependency:
            job = JOBS[result["job"]["id"]]
            job.cancel = dependency.cancel
            job.message = "Downloading... waiting for import"
            result = {"job": job.public()}
        return result


@app.post("/api/projects/{pid}/analyze")
def analyze(pid: str, body: AnalyzeInput):
    _load(pid)
    post = _post_settings(body)
    if body.max_seconds < body.min_seconds:
        raise HTTPException(400, "max_seconds must be at least min_seconds")
    def prepare():
        def edit(p):
            p.update(post)
            p.setdefault("options", {}).update(body.model_dump(exclude={"post_tags", "post_source"}))
        return project.update(pid, edit)
    return _submit("analyze", pid,
                   lambda j: pipeline.analyze(pid, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel),
                   prepare=prepare)


class ClipInput(BaseModel):
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    title: str = Field("Untitled", max_length=200)


def _times(clip, p):
    if not all(isinstance(clip.get(k), (int, float)) and math.isfinite(clip[k]) for k in ("start", "end")) or not 0 <= clip["start"] < clip["end"]:
        raise HTTPException(400, "invalid clip times")
    duration = p["source"].get("duration", 0)
    if duration and clip["end"] > duration:
        raise HTTPException(400, "clip ends after source")


@app.post("/api/projects/{pid}/clips")
def add_clip(pid: str, body: ClipInput):
    _load(pid)
    clip = {**body.model_dump(), "id": uuid.uuid4().hex[:12], "reason": "Manual clip", "score": 0,
            "hook": "", "description": "",
            "selected": True, "crop": default_clip_crop(), "style": None}
    def edit(p):
        _times(clip, p)
        p["clips"].append(clip)
    project.update(pid, edit)
    return clip


class WordInput(BaseModel):
    w: str = Field(min_length=1, max_length=80)
    s: float = Field(ge=0, allow_inf_nan=False)
    e: float = Field(gt=0, allow_inf_nan=False)
    i: int = Field(ge=0, le=10**7)


class ClipPatch(BaseModel):
    timeline: dict | None = None
    hook: str | None = Field(None, max_length=120)
    description: str | None = Field(None, max_length=2200)
    title: str | None = Field(None, max_length=200)
    start: float | None = Field(None, ge=0, allow_inf_nan=False)
    end: float | None = Field(None, gt=0, allow_inf_nan=False)
    selected: bool | None = None
    crop: dict | None = None
    style: dict | None = None
    # Per-language manual word list (source seconds); replaces transcript words for this clip.
    words: dict[str, list[WordInput]] | None = None
    words_covered: dict[str, list[float]] | None = None
    words_deleted: dict[str, list[list[float]]] | None = None
    # Source-second ranges removed from the render; validated against start/end in patch_clip.
    cuts: list[list[float]] | None = Field(None, max_length=50)
    # Edit-only boundaries in absolute source seconds; cuts alone change rendered media.
    splits: list[float] | None = Field(None, max_length=500)
    volume_keys: list[dict] | None = Field(None, max_length=200)
    # Output-second layers (text/image/video); list order is z order. See reframe.overlay_settings.
    overlays: list[dict] | None = Field(None, max_length=30)

    @field_validator("splits")
    @classmethod
    def valid_splits(cls, value):
        if value is not None and (any(not math.isfinite(t) or t < 0 for t in value) or
                                  any(b - a < .1 - 1e-9 for a, b in zip(value, value[1:]))):
            raise ValueError("splits need sorted finite source seconds, at least 0.1s apart")
        return value

    @field_validator("volume_keys")
    @classmethod
    def valid_volume_keys(cls, value):
        return None if value is None else reframe.volume_keys_settings(value)


@app.patch("/api/projects/{pid}/clips/{cid}")
def patch_clip(pid: str, cid: str, body: ClipPatch):
    _load(pid)
    _id(cid)
    data = body.model_dump(exclude_none=True)
    delete_timeline = "timeline" in body.model_fields_set and body.timeline is None
    crop = data.get("crop")
    if crop is not None:
        if "template" in crop:
            from .config import resolve_layout_template
            if crop["template"] is not None:
                resolve_layout_template(crop["template"])
        if crop.get("mode") not in {"blur", "center", "face", "manual", "split", "free", "layout", "transform"}:
            raise HTTPException(400, "invalid crop mode")
        if "transform" in crop or crop.get("mode") == "transform":
            try:
                if "transform" in crop and crop["transform"] is None:
                    raise ValueError("transform needs an object")
                crop["transform"] = reframe.transform_settings(crop.get("transform"))
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
        if "layout" in crop or crop.get("mode") == "layout":
            try:
                if "layout" in crop and crop["layout"] is None:
                    raise ValueError("layout needs an object")
                crop["layout"] = reframe.layout_settings(crop.get("layout"))
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
        if "split" in crop or crop.get("mode") == "split":
            try:
                if "split" in crop and crop["split"] is None:
                    raise ValueError("split settings need an object")
                crop["split"] = reframe.split_settings(crop.get("split"))
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
        if "rect" in crop or crop.get("mode") == "free":
            try:
                if "rect" in crop and crop["rect"] is None:
                    raise ValueError("crop rectangle needs an object")
                crop["rect"] = reframe.crop_rect(crop.get("rect"))
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
        try:
            crop["keyframes"] = face.crop_keyframes(crop.get("keyframes", []))
            if "motion" in crop:
                if not isinstance(crop["motion"], dict) or set(crop["motion"]) - {"manual", "face", "center", "blur"}:
                    raise ValueError("unknown crop motion mode")
                crop["motion"] = {mode: face.crop_keyframes(keys) for mode, keys in crop["motion"].items()}
                if crop["mode"] in {"manual", "face", "center", "blur"}:
                    crop["motion"][crop["mode"]] = crop["keyframes"]
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        for key, low, high, default in (("zoom", 1, 4, 1), ("y", 0, 1, 0.5)):
            value = crop.get(key, default)
            if not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
                raise HTTPException(400, f"crop {key} needs {low}..{high}")
            crop[key] = value
        data["crop"] = {key: value for key, value in crop.items()
                        if key in {"mode", "keyframes", "motion", "zoom", "y", "split", "rect", "layout", "transform", "template"}}
    if "words" in data:
        for lang, items in data["words"].items():
            if not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]{2,8})?", lang) or len(items) > 5000:
                raise HTTPException(400, "invalid word list")
            if any(not item["w"].strip() or item["e"] <= item["s"] for item in items):
                raise HTTPException(400, "each word needs text and end after start")
            items.sort(key=lambda item: item["s"])
    for key in ("words_covered", "words_deleted"):
        for lang, value in data.get(key, {}).items():
            intervals = [value] if key == "words_covered" else value
            if not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]{2,8})?", lang) or len(intervals) > 5000 or any(
                    len(pair) != 2 or any(not math.isfinite(v) or v < 0 for v in pair) or pair[1] <= pair[0] for pair in intervals):
                raise HTTPException(400, "invalid word coverage or deletion intervals")
    def edit(p):
        clip = _find(p["clips"], cid)
        if any(j.project_id == pid and j.kind == "fill-subtitles" and j.status in {"queued", "running"} for j in JOBS.values()) and any(
                key in data for key in ("words", "words_covered", "words_deleted", "style")):
            raise HTTPException(409, "Wait for subtitle filling to finish.")
        if "words" in data and "words_covered" not in data:
            data["words_covered"] = {lang: (clip.get("words_covered") or {}).get(lang, [clip["start"], clip["end"]]) for lang in data["words"]}
        elif any(k in data for k in ("start", "end")):
            data.setdefault("words_covered", {lang: (clip.get("words_covered") or {}).get(lang, [clip["start"], clip["end"]]) for lang in clip.get("words") or {}})
        updated = {**clip, **data}
        if delete_timeline:
            updated.pop("timeline", None)
        if "style" in data:
            try:
                captions._style({**p.get("style", {}), **(updated.get("style") or {})})
            except (ValueError, TypeError, OverflowError) as error:
                raise HTTPException(400, str(error)) from error
        _times(updated, p)
        try:
            from . import timeline
            if updated.get("timeline") is not None:
                if updated.get("cuts") or updated.get("splits"):
                    raise ValueError("timeline replaces cuts and splits")
                data["timeline"] = timeline.settings(updated["timeline"], updated["start"], updated["end"])
                updated["timeline"] = data["timeline"]
            if updated.get("overlays"):
                kept = timeline.length(updated)
                data["overlays"] = reframe.overlay_settings(updated["overlays"], kept)
            if updated.get("timeline") is not None:
                timeline.layer_order(updated["timeline"], data.get("overlays", updated.get("overlays")) or [])
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        try:
            if updated.get("cuts"):
                data["cuts"] = captions.validate_cuts(updated["cuts"], updated["start"], updated["end"])
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        if "splits" in data or any(k in data for k in ("start", "end", "cuts")):
            points = updated.get("splits") or []
            valid = [t for t in points if updated["start"] + .1 - 1e-9 <= t <= updated["end"] - .1 + 1e-9 and
                     not any(a < t < b for a, b in updated.get("cuts") or [])]
            if "splits" in data and valid != points:
                raise HTTPException(400, "splits must stay inside kept clip ranges, 0.1s from clip edges")
            data["splits"] = valid
        clip.update(data)
        if delete_timeline:
            clip.pop("timeline", None)
        if "hook" in data:
            from .hook import score as score_hook
            if clip["hook"].strip():
                clip["hook_score"] = score_hook(clip["hook"])
            else:
                clip.pop("hook_score", None)
    p = project.update(pid, edit)
    return _find(p["clips"], cid)


class TemplateInput(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    detect_faces: bool = False
    clip_ids: list[str] | None = Field(None, max_length=1000)


@app.get("/api/layout-templates")
def layout_templates():
    from .config import LAYOUT_TEMPLATES, resolve_layout_template
    return {"templates": [resolve_layout_template(tid) for tid in LAYOUT_TEMPLATES]}


def _apply_templates(pid, ids, body, cancel=None, emit=None):
    from .config import resolve_layout_template
    p = _load(pid)
    source, patches, snapshots = p["source"], {}, {}
    for index, cid in enumerate(ids):
        if cancel is not None and cancel.is_set():
            raise Cancelled("template cancelled")
        clip = _find(p["clips"], cid)
        snapshots[cid] = (clip.get("crop"), clip["start"], clip["end"])
        crop = resolve_layout_template(body.id)["crop"]
        faces = []
        if body.detect_faces:
            try:
                faces = face.layout_faces(Path(source["path"]), source["width"], source["height"], clip["start"], clip["end"], cancel=cancel)
            except Cancelled:
                raise
            except (OSError, RuntimeError, TimeoutError, ValueError) as error:
                logging.warning("template face fallback: %s", error)
        if faces:
            if crop["mode"] == "layout":
                non_face = {"gameplay", "broll", "mv", "cinema", "stage1", "stage2", "stage3", "p1", "p2", "p3", "p4"}
                panes = [pane for pane in crop["layout"]["panes"] if pane["label"] not in non_face]
                for n, pane in enumerate(panes):
                    if n >= len(faces):
                        break
                    pane["src"] = faces[n]
                    try:
                        keys = face.track_box(Path(source["path"]), source["width"], source["height"], clip["start"], clip["end"], faces[n], cancel=cancel)
                        if keys:
                            pane["track"] = {"keys": keys}
                    except Cancelled:
                        raise
                    except (OSError, RuntimeError, TimeoutError, ValueError) as error:
                        logging.warning("template track fallback: %s", error)
            elif crop["mode"] == "split":
                crop["split"]["a"] = faces[0]
        if crop["mode"] == "face":
            if body.detect_faces and faces:
                try:
                    crop["keyframes"] = face.track(Path(source["path"]),
                        VideoInfo(path=Path(source["path"]), duration=source["duration"], width=source["width"], height=source["height"]),
                        clip["start"], clip["end"] - clip["start"], cancel) or [[0, .5]]
                except Cancelled:
                    raise
                except (OSError, RuntimeError, TimeoutError, ValueError) as error:
                    logging.warning("template follow fallback: %s", error)
                    crop["keyframes"] = [[0, .5]]
            elif body.detect_faces:
                crop["keyframes"] = [[0, .5]]
        if crop["mode"] == "layout":
            crop["layout"] = reframe.layout_settings(crop["layout"])
        patches[cid] = crop
        if emit:
            emit({"stage": "template", "progress": (index + 1) / max(1, len(ids)), "message": f"Template {index + 1}/{len(ids)}"})
    def edit(current):
        for cid in ids:
            clip = _find(current["clips"], cid)
            if (clip.get("crop"), clip["start"], clip["end"]) != snapshots[cid]:
                raise HTTPException(409, "clip changed while applying template")
        if cancel is not None and cancel.is_set():
            raise Cancelled("template cancelled")
        for cid in ids:
            _find(current["clips"], cid)["crop"] = patches[cid]
    result = project.update(pid, edit)
    branding = effective_branding(result.get("branding"))
    clips = [_find(result["clips"], cid) for cid in ids]
    for clip in clips:
        clip["caption_anchor"] = captions.caption_anchor(clip, {**result.get("style", {}), **(clip.get("style") or {})}, branding)
    return {"clips": clips, "clip_ids": ids, "template": body.id}


@app.post("/api/projects/{pid}/clips/{cid}/template")
def apply_clip_template(pid: str, cid: str, body: TemplateInput):
    from .config import resolve_layout_template
    resolve_layout_template(body.id)
    _idle(pid)
    result = _apply_templates(pid, [cid], body)
    return {"clip": result["clips"][0], "caption_anchor": result["clips"][0]["caption_anchor"]}


@app.post("/api/projects/{pid}/template")
def apply_project_template(pid: str, body: TemplateInput):
    from .config import resolve_layout_template
    resolve_layout_template(body.id)
    _idle(pid)
    p = _load(pid)
    ids = list(dict.fromkeys(body.clip_ids)) if body.clip_ids is not None else [c["id"] for c in p["clips"] if c.get("selected")]
    for cid in ids:
        _find(p["clips"], cid)
    if body.detect_faces:
        return _submit("template", pid, lambda job: _apply_templates(pid, ids, body, job.cancel, lambda event: _event(job, event)))
    return _apply_templates(pid, ids, body)


class FillSubtitlesInput(BaseModel):
    lang: str = Field(min_length=2, max_length=12)


@app.post("/api/projects/{pid}/clips/{cid}/fill-subtitles")
def fill_clip_subtitles(pid: str, cid: str, body: FillSubtitlesInput):
    p = _load(pid)
    _find(p["clips"], cid)
    if body.lang != p.get("language"):
        raise HTTPException(400, "Only the source language can be filled.")
    # ponytail: existing project-wide idle gate also blocks renders/fills; narrow to clip locks if needed.
    return _submit("fill-subtitles", pid, lambda j: pipeline.fill_subtitles(pid, cid, body.lang, load_settings(),
        on_event=lambda event: _event(j, event), cancel=j.cancel))


@app.post("/api/projects/{pid}/clips/{cid}/faces")
async def clip_faces(pid: str, cid: str, request: Request):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    if not _media_slots.acquire(blocking=False):
        raise HTTPException(429, "preview workers busy")
    cancel = threading.Event()
    task = None
    try:
        source = p["source"]
        task = asyncio.create_task(asyncio.to_thread(face.layout_faces, Path(source["path"]),
            source["width"], source["height"], clip["start"], clip["end"], cancel=cancel))
        while not task.done():
            if await request.is_disconnected():
                cancel.set()
            await asyncio.wait({task}, timeout=.1)
        return {"faces": await task}
    except Cancelled as error:
        raise HTTPException(499, "face sampling cancelled") from error
    except (TimeoutError, subprocess.TimeoutExpired) as error:
        raise HTTPException(504, "face sampling timed out") from error
    except (OSError, RuntimeError, ValueError) as error:
        raise HTTPException(400, str(error)) from error
    finally:
        cancel.set()
        if task is not None and not task.done():
            # Keep the slot until the worker stops, even if the request task is cancelled.
            task.add_done_callback(lambda done: (_media_slots.release(), done.exception() if not done.cancelled() else None))
        else:
            _media_slots.release()


class LayoutPresetInput(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    layout: dict


class SplitPresetInput(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    split: dict


def _read_presets(filename: str, field: str, validator):
    """Load, validate, and normalize named crop/layout presets from APP_DIR."""
    path = APP_DIR / filename
    if not path.exists():
        return []
    try:
        presets = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(presets, list) or len(presets) > 100:
            raise ValueError(f"invalid {field} presets")
        for preset in presets:
            if (not isinstance(preset, dict) or not isinstance(preset.get("id"), str) or
                    not re.fullmatch(r"[a-z0-9]{6,16}", preset["id"]) or
                    not isinstance(preset.get("name"), str) or not preset["name"].strip() or
                    len(preset["name"]) > 40 or not isinstance(preset.get(field), dict)):
                raise ValueError(f"invalid {field} preset")
            preset[field] = validator(preset[field])
        return presets
    except (ValueError, KeyError, TypeError):
        path.replace(path.with_suffix(".bad"))
        return []
    except OSError as error:
        raise HTTPException(500, f"cannot read {field} presets") from error


def _save_preset(filename: str, field: str, name: str, raw: dict, validator) -> dict:
    try:
        value = validator(raw)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if not name.strip():
        raise HTTPException(400, "preset name must not be blank")
    with _presets_lock:
        presets = _read_presets(filename, field, validator)
        if len(presets) >= 100:
            raise HTTPException(400, f"maximum 100 {field} presets")
        preset = {"id": uuid.uuid4().hex[:12], "name": name, field: value}
        project._write_json(APP_DIR / filename, [*presets, preset])
        return preset


def _delete_preset(filename: str, field: str, preset_id: str, validator) -> dict:
    _id(preset_id)
    with _presets_lock:
        presets = _read_presets(filename, field, validator)
        _find(presets, preset_id)
        project._write_json(APP_DIR / filename, [p for p in presets if p["id"] != preset_id])
    return {"ok": True}


@app.get("/api/layout-presets")
def layout_presets():
    with _presets_lock:
        return {"presets": _read_presets("layout-presets.json", "layout", reframe.layout_settings)}


@app.post("/api/layout-presets")
def save_layout_preset(body: LayoutPresetInput):
    return _save_preset("layout-presets.json", "layout", body.name, body.layout, reframe.layout_settings)


@app.delete("/api/layout-presets/{preset_id}")
def delete_layout_preset(preset_id: str):
    return _delete_preset("layout-presets.json", "layout", preset_id, reframe.layout_settings)


@app.get("/api/split-presets")
def split_presets():
    with _presets_lock:
        return {"presets": _read_presets("split-presets.json", "split", reframe.split_settings)}


@app.post("/api/split-presets")
def save_split_preset(body: SplitPresetInput):
    return _save_preset("split-presets.json", "split", body.name, body.split, reframe.split_settings)


@app.delete("/api/split-presets/{preset_id}")
def delete_split_preset(preset_id: str):
    return _delete_preset("split-presets.json", "split", preset_id, reframe.split_settings)


@app.delete("/api/projects/{pid}/clips/{cid}")
def delete_clip(pid: str, cid: str):
    _load(pid)
    _idle(pid)
    def edit(p):
        p["clips"].remove(_find(p["clips"], cid))
    project.update(pid, edit)
    project.remove_clip_media(pid, [cid])
    return {"ok": True}


@app.post("/api/projects/{pid}/clips/{cid}/duplicate")
def duplicate_clip(pid: str, cid: str):
    _load(pid)
    _id(cid)
    duplicated = {}
    def edit(p):
        original = _find(p["clips"], cid)
        duplicated.update(copy.deepcopy(original))
        duplicated.setdefault("hook", "")
        duplicated.setdefault("description", "")
        duplicated.update(id=uuid.uuid4().hex[:12], title=original.get("title", "")[:193] + " (copy)")
        p["clips"].insert(p["clips"].index(original) + 1, duplicated)
    project.update(pid, edit)
    return duplicated


class HookInput(BaseModel):
    fields: list[str] = Field(default_factory=lambda: ["hook", "description"], min_length=1, max_length=2)


@app.post("/api/projects/{pid}/clips/{cid}/hook")
def generate_hook(pid: str, cid: str, body: HookInput = HookInput()):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    if any(field not in {"hook", "description"} for field in body.fields):
        raise HTTPException(400, "unknown hook field")
    language = p.get("language") or "und"
    words = (clip.get("words") or {}).get(language)
    if words is None:
        path = _inside(pid, "transcript.json")
        words = captions.flatten_words(json.loads(path.read_text(encoding="utf-8"))) if path.is_file() else []
    text = " ".join(str(word["w"]) for word in words
                    if word["e"] > clip["start"] and word["s"] < clip["end"])
    settings = load_settings()
    settings.title_language = (p.get("options") or {}).get("title_language", settings.title_language)
    if not _hook_busy.acquire(blocking=False):
        raise HTTPException(429, "busy")
    try:
        generated = write_hook(text, clip.get("title", ""), settings, language=language, post_tags=p.get("post_tags"),
                               current_hook=clip.get("hook", ""), optimize="hook" in body.fields)
    except Exception as error:
        raise HTTPException(502, str(error)) from error
    finally:
        _hook_busy.release()
    from .hook import score as score_hook
    def edit(current):
        target = _find(current["clips"], cid)
        target.update({field: generated[field] for field in body.fields})
        if "description" in body.fields:
            target["description"] = compose_description(generated["description"], current.get("post_tags", []), current.get("post_source", ""))
        target["hook_score"] = score_hook(target.get("hook", ""))
    updated = project.update(pid, edit)
    result = _find(updated["clips"], cid)
    result.setdefault("hook", "")
    result.setdefault("description", "")
    return {**result, "hook_candidates": generated.get("hook_candidates", []),
            "hook_retained": generated.get("hook_retained", False)}


@app.post("/api/projects/{pid}/clips/{cid}/track")
def track(pid: str, cid: str):
    _find(_load(pid)["clips"], cid)
    return _submit("track", pid, lambda j: pipeline.track(pid, cid, on_event=lambda e: _event(j, e), cancel=j.cancel))


class LanguageInput(BaseModel):
    lang: str = Field(pattern=r"^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$")


class TypoInput(LanguageInput):
    ids: list[str] | None = Field(None, max_length=2000)


@app.post("/api/projects/{pid}/clips/{cid}/speakers")
def split_speakers(pid: str, cid: str, body: LanguageInput):
    from . import speakers
    p = _load(pid)
    clip = copy.deepcopy(_find(p["clips"], cid))
    transcript = captions.flatten_words(load_transcript(pipeline._transcript_path(p, body.lang)))
    words = captions.effective_words(transcript, (clip.get("words") or {}).get(body.lang),
        (clip.get("words_covered") or {}).get(body.lang, [clip["start"], clip["end"]]),
        (clip.get("words_deleted") or {}).get(body.lang))
    words = [w for w in words if w["e"] > clip["start"] and w["s"] < clip["end"]]
    if clip["end"] - clip["start"] > speakers.MAX_SECONDS or len(words) > 5000:
        raise HTTPException(400, "Speaker split needs at most 5000 words and a 30 minute clip")
    style = {**p.get("style", {}), **(clip.get("style") or {})}
    return _submit("speakers", pid, lambda j: speakers.detect(Path(p["source"]["path"]), clip, words, style, j.cancel))


@app.post("/api/projects/{pid}/translate")
def translate(pid: str, body: LanguageInput):
    _load(pid)
    return _submit("translate", pid, lambda j: pipeline.translate(pid, body.lang, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel))


@app.post("/api/projects/{pid}/clips/{cid}/typos")
def fix_typos(pid: str, cid: str, body: TypoInput):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    lang = pipeline._language(body.lang)
    transcript = captions.flatten_words(load_transcript(pipeline._transcript_path(p, lang)))
    manual = (clip.get("words") or {}).get(lang)
    if isinstance(manual, list):
        manual = [{**word, "i": word.get("i", index)} for index, word in enumerate(manual)]
    words = captions.effective_words(transcript, manual,
        (clip.get("words_covered") or {}).get(lang, [clip["start"], clip["end"]]),
        (clip.get("words_deleted") or {}).get(lang))
    words = [word for word in words if word["e"] > clip["start"] and word["s"] < clip["end"]]
    if body.ids is not None:
        ids = set(body.ids)
        if ids - {str(word["i"]) for word in words}:
            raise HTTPException(400, "unknown subtitle word id")
        words = [word for word in words if str(word["i"]) in ids]
    if any(word["e"] <= word["s"] for word in words):
        raise HTTPException(400, "Adjust zero-length word timing before checking typos. Typo fixes never change timing.")
    if len(words) > 5000 or any(len(word["w"]) > 80 for word in words):
        raise HTTPException(400, "Subtitle words exceed editor limits. Shorten the clip or edit long words first.")
    settings = load_settings()
    return _submit("typos", pid, lambda j: typo_corrections(words, lang, settings, cancel=j.cancel,
        on_progress=lambda progress: _event(j, {"stage": "typos", "message": "Checking subtitle typos", "progress": progress})))


class SubtitleInput(BaseModel):
    fmt: Literal["srt", "ass"]
    lang: str = Field("", pattern=r"^(?:[a-z]{2,3}(?:-[A-Za-z]{2,8})?)?$")
    format: Literal["9:16", "1:1", "16:9"] = "9:16"


@app.post("/api/projects/{pid}/clips/{cid}/subtitles")
def export_subtitles(pid: str, cid: str, body: SubtitleInput):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    lang = pipeline._language(body.lang or p["language"] or "und")
    words = (clip.get("words") or {}).get(lang)
    if words is None:
        words = captions.flatten_words(load_transcript(pipeline._transcript_path(p, lang)))
    from . import timeline
    tl = clip.get("timeline")
    start, end = clip["start"], clip["start"] + timeline.length(clip)
    folded = timeline.foldable(tl, clip["start"], clip["end"]) if tl else clip.get("cuts")
    if tl and folded is None:
        words = timeline.remap_words(words, timeline.plan(tl, timeline.PLAN_FPS), tl["speakers"], tl["breaks"],
                                     segments=tl["segments"], captions=tl.get("captions"))
        start, end = 0, timeline.length(clip)
        enabled = {t["speaker"] for t in tl["tracks"] if t["type"] == "text" and not t["muted"]}
        if not tl.get("captions"):
            words = [w for w in words if w["sp"] in enabled]
    else:
        words = captions.remap_cuts(words, folded if tl else captions.validate_cuts(folded, clip["start"], clip["end"]))
        tl = None
    style = {**p.get("style", {}), **(clip.get("style") or {})}
    name = f"{cid}-{lang}" + (f"-{body.format.replace(':', 'x')}" if body.fmt == "ass" else "")
    target = _inside(pid, f"renders/{name}-{uuid.uuid4().hex[:8]}.{body.fmt}")
    target.parent.mkdir(parents=True, exist_ok=True)
    if body.fmt == "srt":
        target.write_text(captions.build_srt(words, start, end, style, occurrences=tl.get("captions") if tl else None,
                                           tracks=tl["tracks"] if tl else None), encoding="utf-8")
    else:
        branding = effective_branding(p.get("branding"))
        anchor = captions.caption_anchor(clip, style, branding)
        if anchor["derived"]:
            style = {**style, "position": anchor["position"]}
        captions.build_ass(words, target, start, end, style=style, size=reframe.FORMATS[body.format],
                           seam_handle=captions.seam_handle_settings(clip, branding), tracks=tl["tracks"] if tl else None,
                           occurrences=tl.get("captions") if tl else None)
    return {"path": str(target)}


class RenderInput(BaseModel):
    plain: bool = False
    export: dict | None = None
    container: Literal["mp4", "webm", "mov"] | None = None
    output_dir: str | None = None
    lang: str = Field("", pattern=r"^(?:[a-z]{2,3}(?:-[A-Za-z]{2,8})?)?$")
    clip_ids: list[str] = Field(min_length=1, max_length=100)
    formats: list[str] = Field(min_length=1, max_length=3)


@app.post("/api/projects/{pid}/render")
def render(pid: str, body: RenderInput):
    p = _load(pid)
    for cid in body.clip_ids:
        _find(p["clips"], cid)
    if any(fmt not in reframe.FORMATS for fmt in body.formats):
        raise HTTPException(400, "invalid format")
    if body.output_dir is not None:
        _output_dir(body.output_dir)
    try:
        value = export_settings.settings(body.export if body.export is not None else p.get("export") or
                                         export_settings.legacy(body.container or p.get("container", "mp4")))
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return _submit("render", pid, lambda j: pipeline.render(pid, body.clip_ids, body.formats, body.lang, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel, output_dir=body.output_dir, export=value, plain=body.plain))


class EstimateInput(BaseModel):
    export: dict | None = None
    clips: list[str] = Field(min_length=1, max_length=100)
    formats: list[str] = Field(default_factory=lambda: ["9:16"], min_length=1, max_length=3)


@app.post("/api/projects/{pid}/estimate")
def estimate_export(pid: str, body: EstimateInput):
    p = _load(pid)
    try:
        value = export_settings.settings(body.export if body.export is not None else p.get("export"))
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if any(fmt not in reframe.FORMATS and fmt != "source" for fmt in body.formats):
        raise HTTPException(400, "invalid format")
    fps = export_settings.source_fps(p["source"]["path"]) if value["fps"] == "source" else value["fps"]
    clips = []
    for cid in dict.fromkeys(body.clips):
        clip = _find(p["clips"], cid)
        from .timeline import length
        seconds = length(clip, fps)
        for fmt in dict.fromkeys(body.formats):
            width, height = (p["source"]["width"], p["source"]["height"]) if fmt == "source" else reframe.FORMATS[fmt]
            if value["resolution"] == "720" and fmt != "source":
                width, height = width // 3 * 2, height // 3 * 2
            mbps = 330 * width * height / (1080 * 1920) * fps / 30 if value["codec"] == "prores4444" else value["bitrate"]
            clips.append({"id": cid, "format": fmt, "bytes": round((mbps + .192) * 1_000_000 * seconds / 8),
                          "seconds": seconds, "width": width, "height": height})
    return {"clips": clips, "total": {"bytes": sum(c["bytes"] for c in clips), "seconds": sum(c["seconds"] for c in clips)}}


@app.get("/api/models")
def background_models():
    return {"models": background.models()}


@app.post("/api/models/{model_id}/download")
def download_model(model_id: str):
    if model_id not in background.MODELS:
        raise HTTPException(404, "unknown model")
    return _submit("model", None, lambda j: background.download(model_id, j.cancel,
        lambda f: _event(j, {"stage": "download", "message": f"Downloading {model_id}", "progress": f})))


class WhisperSourceInput(BaseModel):
    source: str = Field(..., min_length=1, max_length=300)


class WhisperDownloadInput(WhisperSourceInput):
    activate: bool = True
    cache_dir: str | None = Field(None, max_length=400)


class WhisperDirInput(BaseModel):
    whisper_dir: str = Field("", max_length=400)


def _validate_whisper_dir(value: str) -> str:
    cleaned = (value or "").strip()
    if "\n" in cleaned or "\r" in cleaned:
        raise HTTPException(400, "lokasi folder model tidak valid")
    if not cleaned:
        return ""
    target = Path(cleaned)
    if not target.is_absolute():
        raise HTTPException(400, "folder model harus berupa path lengkap (mis. D:\\Models\\Whisper)")
    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise HTTPException(400, f"tidak bisa membuat folder model: {error}") from error
    if not target.is_dir():
        raise HTTPException(400, "path tujuan bukan folder")
    return str(target)


@app.get("/api/whisper/models")
def whisper_models():
    s = load_settings()
    return transcribe_mod.whisper_models_status(s.whisper_model, s.whisper_dir)


@app.post("/api/whisper/dir")
def whisper_dir(body: WhisperDirInput):
    value = _validate_whisper_dir(body.whisper_dir)
    save_env({"WHISPER_DIR": value})
    s = load_settings()
    return {"whisper_dir": value, "config": config(), "whisper": transcribe_mod.whisper_models_status(s.whisper_model, value)}


@app.post("/api/whisper/inspect")
def whisper_inspect(body: WhisperSourceInput):
    s = load_settings()
    try:
        return transcribe_mod.inspect_hf_whisper_repo(body.source, s.whisper_dir)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@app.post("/api/whisper/select")
def whisper_select(body: WhisperSourceInput):
    s = load_settings()
    try:
        model_arg = transcribe_mod.parse_whisper_source(body.source)
        repo_id = transcribe_mod.whisper_repo_id(model_arg)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    suggested = transcribe_mod._PYTORCH_TO_CT2_LOWER.get(repo_id.lower(), "")
    if suggested:
        raise HTTPException(
            400,
            f"Repo '{repo_id}' memakai format PyTorch (bukan CTranslate2 model.bin). Gunakan: {suggested}",
        )
    save_env({"WHISPER_MODEL": model_arg})
    return {"config": config(), "whisper": transcribe_mod.whisper_models_status(model_arg, s.whisper_dir)}


@app.post("/api/whisper/download")
def whisper_download(body: WhisperDownloadInput):
    try:
        model_arg = transcribe_mod.parse_whisper_source(body.source)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if body.cache_dir is not None:
        chosen_dir = _validate_whisper_dir(body.cache_dir)
        save_env({"WHISPER_DIR": chosen_dir})
    else:
        chosen_dir = load_settings().whisper_dir

    def work(job):
        result = transcribe_mod.download_whisper_model(
            model_arg,
            on_progress=lambda f, m: _event(job, {"stage": "download", "message": m, "progress": f}),
            cancel=job.cancel,
            cache_dir=chosen_dir,
        )
        if body.activate:
            save_env({"WHISPER_MODEL": result["model"]})
        return result

    return _submit("model", None, work)


@app.post("/api/whisper/delete")
def whisper_delete(body: WhisperSourceInput):
    s = load_settings()
    try:
        model_arg = transcribe_mod.parse_whisper_source(body.source)
        res = transcribe_mod.delete_whisper_cache(model_arg, s.whisper_dir)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    current = s.whisper_model
    if current == model_arg and current != "small":
        save_env({"WHISPER_MODEL": "small"})
        current = "small"
    return {**res, "config": config(), "whisper": transcribe_mod.whisper_models_status(current, s.whisper_dir)}


async def _preview_work(request, work):
    if not _media_slots.acquire(blocking=False):
        raise HTTPException(429, "preview workers busy")
    cancel = threading.Event()
    timer = threading.Timer(20, cancel.set)
    timer.daemon = True
    timer.start()
    task = asyncio.create_task(asyncio.to_thread(work, cancel))
    try:
        while not task.done():
            if await request.is_disconnected():
                cancel.set()
            await asyncio.wait({task}, timeout=.1)
        return await task
    except (Cancelled, TimeoutError, subprocess.TimeoutExpired) as error:
        raise HTTPException(504, "preview cancelled or timed out") from error
    except (ValueError, RuntimeError, OSError) as error:
        raise HTTPException(400, str(error)) from error
    finally:
        cancel.set()
        timer.cancel()
        if task.done():
            _media_slots.release()
        else:
            task.add_done_callback(lambda done: (_media_slots.release(), done.exception() if not done.cancelled() else None))


class TrackBoxInput(BaseModel):
    box: dict
    ref_time: float | None = Field(None, ge=0, allow_inf_nan=False)


class CutoutInput(BaseModel):
    box: dict
    model: Literal["fast", "quality"] = "fast"
    overlay_id: str | None = Field(None, pattern=r"^[a-z0-9]{6,16}$")
    x: float = Field(.5, ge=0, le=1, allow_inf_nan=False)
    y: float = Field(.5, ge=0, le=1, allow_inf_nan=False)
    w: float = Field(.4, ge=.02, le=1, allow_inf_nan=False)


@app.post("/api/projects/{pid}/clips/{cid}/cutout")
def build_cutout(pid: str, cid: str, body: CutoutInput):
    p = _load(pid)
    clip = copy.deepcopy(_find(p["clips"], cid))
    from . import timeline
    folded = timeline.foldable(clip["timeline"], clip["start"], clip["end"]) if clip.get("timeline") else clip.get("cuts")
    if clip.get("timeline") and folded is None:
        raise HTTPException(400, "Cutout needs a clip without timeline edits")
    try:
        box = reframe.crop_rect(body.box)
        cuts = folded if clip.get("timeline") else captions.validate_cuts(folded or None, clip["start"], clip["end"])
        kept = timeline.length(clip)
        meta = {"box": box, "model": body.model, "start": clip["start"], "end": clip["end"], "cuts": cuts}
        source = p["source"]
        video = Path(source["path"])
        stat = video.stat()
        key = hashlib.sha1(json.dumps([str(video.resolve()), stat.st_size, stat.st_mtime_ns,
            meta, background.MODELS[body.model]["sha256"]], sort_keys=True).encode()).hexdigest()
        target = project.project_dir(pid) / "cutouts" / (key + ".webm")
        old = _find(clip.get("overlays") or [], body.overlay_id) if body.overlay_id else None
        layer = {**(old or {"id": uuid.uuid4().hex[:12], "kind": "video", "x": body.x, "y": body.y, "w": body.w, "opacity": 1}),
                 "path": str(target.resolve()), "start": 0, "end": kept, "src_in": 0, "mute": True, "volume": 0, "cutout": meta}
        if old and not old.get("cutout"):
            raise ValueError("only cutout layers can be rebuilt")
        reframe.overlay_settings([o for o in clip.get("overlays") or [] if o["id"] != layer["id"]] + [layer], kept, files=False)
    except (ValueError, OSError) as error:
        raise HTTPException(400, str(error)) from error

    def work(job):
        if not target.is_file():
            if not background.model_path(body.model).is_file():
                _event(job, {"stage": "download", "message": "Downloading person model...", "progress": 0})
                try:
                    background.download(body.model, job.cancel, lambda f: _event(job,
                        {"stage": "download", "message": "Downloading person model...", "progress": f * .2}))
                except Cancelled:
                    raise
                except Exception as error:
                    raise ValueError(f"Person model download failed: {error}. Check your connection and retry Build cutout.") from error
            background.cutout(video, clip["start"], clip["end"], (source["width"], source["height"]), box,
                target, body.model, cuts, job.cancel,
                lambda f: _event(job, {"stage": "cutout", "message": "Building cutout", "progress": .2 + f * .8}))
        background._cancel(job.cancel)
        def edit(current):
            live = _find(current["clips"], cid)
            if any(live.get(k) != clip.get(k) for k in ("start", "end", "cuts", "timeline")):
                raise ValueError("Clip timing changed. Build the cutout again.")
            items = live.get("overlays") or []
            if old:
                if not any(o["id"] == old["id"] for o in items):
                    raise ValueError("Cutout layer was deleted")
                items = [{**o, **{k: layer[k] for k in ("path", "start", "end", "src_in", "cutout")}}
                         if o["id"] == old["id"] else o for o in items]
            else:
                items = [*items, layer]
            live["overlays"] = reframe.overlay_settings(items, kept)
        project.update(pid, edit)
        return layer
    return _submit("cutout", pid, work)


@app.post("/api/projects/{pid}/clips/{cid}/track-face")
async def track_marked_face(pid: str, cid: str, body: TrackBoxInput, request: Request):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    try:
        box = reframe.crop_rect(body.box)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    source = p["source"]
    keys = await _preview_work(request, lambda cancel: face.track_box(Path(source["path"]),
        source["width"], source["height"], clip["start"], clip["end"], box, cancel, ref_time=body.ref_time))
    return {"keys": keys}


@app.post("/api/projects/{pid}/transcript/srt")
def import_srt(pid: str, body: SRTInput):
    p = _load(pid)
    _idle(pid)
    return _save_srt(p, body)


def _save_srt(p, body):
    pid = p["id"]
    language = body.language or p.get("language") or "und"
    limit = 5 * 1024 * 1024
    try:
        if body.content is not None:
            raw = body.content.encode("utf-8")
        elif body.path:
            path = Path(body.path)
            if not path.is_absolute() or path.suffix.lower() != ".srt":
                raise ValueError("SRT path must be an absolute .srt file")
            with path.open("rb") as source:
                raw = source.read(limit + 1)
        else:
            raise ValueError("provide SRT path or content")
        if len(raw) > limit:
            raise ValueError("SRT exceeds 5 MB")
        transcript = parse_srt(raw.decode("utf-8-sig"), language)
    except (OSError, ValueError) as error:
        raise HTTPException(400, str(error)) from error
    directory = project.project_dir(pid)
    project._write_json(directory / "transcript.json", transcript)
    for path in directory.glob("transcript.*.json"):
        path.unlink(missing_ok=True)
    return project.update(pid, lambda p: p.update(language=language,
        languages=list(dict.fromkeys([*(p.get("languages") or []), language]))))


@app.delete("/api/projects/{pid}/renders/{rid}")
def delete_render(pid: str, rid: str, missing_only: int = 0):
    _load(pid)
    _idle(pid)
    def edit(p):
        item = _find(p["renders"], rid)
        path = _inside(pid, item["file"])
        if not path.is_relative_to(project.project_dir(pid).resolve() / "renders"):
            raise HTTPException(400, "path must be inside the project renders folder")
        if missing_only and path.exists():
            raise HTTPException(409, "render file exists; refresh the gallery before deleting")
        project.unlink(path)
        p["renders"].remove(item)
    project.update(pid, edit)
    return {"ok": True}


@app.get("/api/projects/{pid}/words")
def words(pid: str, lang: str = ""):
    p = _load(pid)
    if lang and not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]{2,8})?", lang):
        raise HTTPException(400, "invalid language")
    suffix = f".{lang}" if lang and lang != p.get("language") else ""
    path = _inside(pid, f"transcript{suffix}.json")
    if not path.is_file():
        return {"language": lang or p.get("language", ""), "words": []}
    transcript = json.loads(path.read_text(encoding="utf-8"))
    return {"language": transcript.get("language", lang), "words": captions.flatten_words(transcript)}


@app.get("/api/jobs")
def list_jobs(active: int = 0):
    with _lock:
        return [j.public() for j in JOBS.values() if not active or j.status in {"queued", "running"}]


def _job(jid):
    _id(jid)
    if jid not in JOBS:
        raise HTTPException(404, "job not found")
    return JOBS[jid]


@app.get("/api/jobs/{jid}")
def get_job(jid: str):
    with _lock:
        return _job(jid).public()


@app.post("/api/jobs/{jid}/cancel")
def cancel_job(jid: str):
    with _lock:
        job = _job(jid)
        job.cancel.set()
        if job.status == "queued":
            job.status = job.stage = "cancelled"
            _prune()
        return job.public()


@app.get("/media/{pid}/source")
def source(pid: str):
    # ponytail: referenced originals stay in place; only this exact stored path is allowed outside project dir.
    path = Path(_load(pid)["source"]["path"]).resolve()
    if not path.is_file():
        raise HTTPException(404, "source missing")
    return FileResponse(path)


@app.get("/media/{pid}/thumb.jpg")
def thumbnail(pid: str):
    _load(pid)
    path = _inside(pid, "thumb.jpg")
    if not path.is_file():
        raise HTTPException(404, "thumbnail unavailable")
    return FileResponse(path, media_type="image/jpeg")


def _media_run(args, **kwargs):
    try:
        with _media_slots:
            result = subprocess.run([ffmpeg(), "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *args],
                                    stderr=subprocess.PIPE, timeout=60, creationflags=CREATE_NO_WINDOW, **kwargs)
    except subprocess.TimeoutExpired as error:
        if args[-1].endswith(".jpg"):
            project.unlink(Path(args[-1]))
        raise HTTPException(504, "timeline media timed out after 60 seconds") from error
    if result.returncode:
        if args[-1].endswith(".jpg"):
            project.unlink(Path(args[-1]))
        raise HTTPException(400, "timeline media failed: " + result.stderr.decode("utf-8", "replace")[:400])


def _clip_media(pid, cid):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    duration = float(p["source"]["duration"])
    pad = min(10, duration)
    return p, clip, max(0, clip["start"] - pad), min(duration, clip["end"] + pad)


def _prune_media(path: Path, cid: str):
    for stale in path.parent.glob(f"{cid}-*"):
        if stale != path:
            project.unlink(stale)


@app.get("/media/{pid}/clips/{cid}/thumb.jpg")
def clip_thumbnail(pid: str, cid: str):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    path = project.cache_dir(pid) / "thumbs" / f"{cid}-{round(clip['start'] * 1000)}.jpg"
    with _media_lock(path):
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            _media_run(["-ss", str(min(clip["start"] + .05, max(0, p["source"]["duration"] - .04))),
                        "-i", p["source"]["path"], "-frames:v", "1", "-vf", "scale=480:-2", str(path)],
                       stdout=subprocess.DEVNULL)
            _prune_media(path, cid)
    return FileResponse(path, media_type="image/jpeg")


@app.get("/media/{pid}/render-thumbs/{rid}.jpg")
def render_thumbnail(pid: str, rid: str):
    item = _find(_load(pid)["renders"], rid)
    source = _inside(pid, item["file"])
    if not source.is_relative_to(project.project_dir(pid).resolve() / "renders") or not source.is_file():
        raise HTTPException(404, "render not found")
    stat = source.stat()
    key = hashlib.sha256(f"{source}:{stat.st_mtime_ns}:{stat.st_size}".encode()).hexdigest()[:24]
    cache_root = project.cache_dir(pid).resolve()
    path = (cache_root / f"thumbs/render-{key}.jpg").resolve()
    if not path.is_relative_to(cache_root):
        raise HTTPException(400, "path escapes project cache directory")
    with _media_lock(path):
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            # First frame also works for sub-second renders; shared media slots cap ffmpeg at 3.
            _media_run(["-i", str(source), "-frames:v", "1", "-vf", "scale=360:-2", str(path)],
                       stdout=subprocess.DEVNULL)
    return FileResponse(path, media_type="image/jpeg")


@app.get("/media/{pid}/clips/{cid}/strip.jpg")
def clip_strip(pid: str, cid: str, n: int = 12, h: int = 72):
    if not 1 <= n <= 40 or not 16 <= h <= 180:
        raise HTTPException(400, "strip needs n 1..40 and h 16..180")
    p, clip, start, end = _clip_media(pid, cid)
    path = project.cache_dir(pid) / "strips" / f"{cid}-{round(start * 1000)}-{round(end * 1000)}-{n}-{h}.jpg"
    with _media_lock(path):
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            step = (end - start) / n
            _media_run(["-ss", str(start), "-t", str(end - start), "-i", p["source"]["path"],
                        "-vf", f"fps={1 / step:.9f}:start_time=0,scale=-2:{h},tile={n}x1:nb_frames={n}",
                        "-frames:v", "1", str(path)], stdout=subprocess.DEVNULL)
            _prune_media(path, cid)
    return FileResponse(path, media_type="image/jpeg", headers={"X-Strip-Start": str(start), "X-Strip-End": str(end)})


@app.get("/api/projects/{pid}/clips/{cid}/wave")
def clip_wave(pid: str, cid: str, n: int = 600):
    if not 50 <= n <= 2000:
        raise HTTPException(400, "wave n needs 50..2000")
    p, clip, start, end = _clip_media(pid, cid)
    path = project.cache_dir(pid) / "waves" / f"{cid}-{round(start * 1000)}-{round(end * 1000)}-{n}.json"
    lock = _media_lock(path)
    with tempfile.TemporaryFile(dir=str(storage.temp_subdir("media"))) as pcm:
        with lock:
            if path.is_file():
                return json.loads(path.read_text(encoding="utf-8"))
            if has_audio(Path(p["source"]["path"])):
                _media_run(["-ss", str(start), "-t", str(end - start), "-i", p["source"]["path"],
                            "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1"], stdout=pcm)
        count = pcm.seek(0, 2) // 2
        pcm.seek(0)
        peaks = []
        for i in range(n):
            samples = array.array("h", pcm.read(((i + 1) * count // n - i * count // n) * 2))
            if sys.byteorder != "little":
                samples.byteswap()
            peaks.append(max(max(samples, default=0), -min(samples, default=0)) / 32768)
    result = {"start": start, "end": end, "peaks": peaks}
    with lock:
        project._write_json(path, result)
        _prune_media(path, cid)
    return result


@app.get("/media/{pid}/overlay/{cid}/{oid}")
def overlay_media(pid: str, cid: str, oid: str):
    clip = _find(_load(pid)["clips"], cid)
    item = next((o for o in clip.get("overlays") or [] if o.get("id") == _id(oid) and o.get("kind") != "text"), None)
    path = Path(item["path"]) if item else None
    if path is None or path.suffix.lower() not in reframe.OVERLAY_SUFFIXES[item["kind"]] or not path.is_file():
        raise HTTPException(404, "overlay media not found")
    return FileResponse(path)


@app.get("/media/{pid}/renders/{file:path}")
def rendered(pid: str, file: str, download: int = 0):
    if not file or file in {".", ".."} or Path(file).name != file or any(char in file for char in "\\/:"):
        raise HTTPException(400, "invalid render filename")
    p = _load(pid)
    path = _inside(pid, f"renders/{file}")
    if not any(_inside(pid, r["file"]) == path for r in p["renders"]) or not path.is_file():
        raise HTTPException(404, "render not found")
    return FileResponse(path, media_type="video/mp4", filename=path.name if download else None)


class DialogInput(BaseModel):
    kind: str = Field(pattern=r"^(video|cookies|image|folder|srt|sfx|outro)$")


@app.post("/api/dialog/open")
def dialog(body: DialogInput):
    if open_dialog is None:
        raise HTTPException(404, "desktop dialog unavailable")
    return {"path": open_dialog(body.kind)}


class RevealInput(BaseModel):
    pid: str
    rid: str | None = None
    path: str | None = None


@app.post("/api/reveal")
def reveal(body: RevealInput):
    p = _load(body.pid)
    if body.path is not None:
        renders = project.project_dir(body.pid).resolve() / "renders"
        target = _inside(body.pid, body.path) if not Path(body.path).is_absolute() else Path(body.path).resolve()
        if not target.is_relative_to(renders) or not target.is_file():
            raise HTTPException(400, "path must be a file inside the project renders folder")
        _reveal(target)
        return {"ok": True}
    item = _find(p["renders"], body.rid) if body.rid else None
    exported = Path(item["exported"]) if item and item.get("exported") else None
    if exported and (exported.suffix.lower() not in {".mp4", ".webm", ".mov", ".mkv"} or
                     exported.suffix.lower() != Path(item["file"]).suffix.lower() or
                     exported.name != item.get("exported_name", Path(item["file"]).name) or
                     not exported.is_absolute() or exported.resolve() == Path(p["source"]["path"]).resolve()):
        exported = None
    path = exported if exported and exported.is_file() else _inside(body.pid, item["file"]) if item else project.project_dir(body.pid).resolve()
    _reveal(path)
    return {"ok": True}


def _reveal(path):
    from .desktop import _job_handle
    flags = CREATE_NO_WINDOW | (getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0) if _job_handle else 0)
    subprocess.run(["explorer", "/select,", str(path)], creationflags=flags, timeout=10)

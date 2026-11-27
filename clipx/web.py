"""Local project API. Bounded heavy-job and face-tracking workers."""
from __future__ import annotations

import json
import asyncio
import io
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
import urllib.request
from urllib.parse import urlsplit
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable
from typing import Literal

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import background, captions, face, fetch, gpu, pipeline, project, reframe
from . import export as export_settings
from .config import (APP_DIR, PROVIDERS, Settings, effective_branding, ffmpeg, load_branding,
                     load_settings, save_env, validate_branding)
from .llm import chat, on_model, write_hook
from .media import CREATE_NO_WINDOW, Cancelled, has_audio
from .transcribe import parse_srt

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
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/config")
def config():
    s = load_settings()
    return {"provider": s.provider, "base_url": s.base_url, "model": s.model,
            "gpu": {"enabled": gpu.enabled()},
            "fallback_models": s.fallback_models, "fallback_mode": s.fallback_mode,
            "output_dir": s.output_dir,
            "has_key": bool(s.api_key), "key_hint": s.api_key[-4:] if len(s.api_key) >= 12 else "",
            "providers": {name: {"base_url": p["base_url"], "model": p["model"]} for name, p in PROVIDERS.items()},
            "reframe": s.reframe, "min_seconds": s.min_seconds, "max_seconds": s.max_seconds,
            "clip_count": s.clip_count, "whisper_model": s.whisper_model, "llm_ready": s.has_llm,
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


def _output_dir(value: str) -> str:
    if "\n" in value or "\r" in value or value and (not Path(value).is_absolute() or not Path(value).is_dir()):
        raise HTTPException(400, "output directory must be an absolute existing directory")
    return value


@app.post("/api/settings/output")
def save_output(body: OutputSettings):
    value = _output_dir(body.output_dir)
    save_env({"CLIPX_OUTPUT_DIR": value})
    return {"output_dir": value}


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
    headers = {"Authorization": f"Bearer {draft.api_key or 'none'}"}
    suffix = ""
    if draft.provider == "anthropic" or urlsplit(draft.base_url).hostname == "api.anthropic.com":
        headers.update({"x-api-key": draft.api_key, "anthropic-version": "2023-06-01"})
        suffix = "?limit=1000"
    request = urllib.request.Request(draft.base_url.rstrip("/") + "/models" + suffix,
                                     headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            data = json.loads(response.read().decode("utf-8", "replace"))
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
        answer = chat(draft, [{"role": "user", "content": "Reply with the word OK."}], timeout=60)
    except RuntimeError as error:
        return {"ok": False, "message": str(error)[:400]}
    return {"ok": True, "model": getattr(answer, "model", draft.model),
            "message": f"{draft.model} replied: {answer.strip()[:60]}"}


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
    directory = APP_DIR / "imports" / uuid.uuid4().hex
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
    from urllib.parse import urlparse
    if urlparse(body.url).scheme not in {"http", "https"} or not urlparse(body.url).hostname:
        raise HTTPException(400, "URL must use http or https")
    if body.cookies and not Path(body.cookies).is_file():
        raise HTTPException(400, "cookies file not found")

    def work(job):
        directory = APP_DIR / "imports" / job.id
        try:
            path = fetch.download(body.url, directory, cookies=body.cookies, on_event=lambda e: _event(job, e), cancel=job.cancel)
            result = project.create(path, body.url, owned=True)
            job.project_id = result["id"]
            return result
        finally:
            shutil.rmtree(directory, ignore_errors=True)
    return _submit("import", None, work)


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    p = _load(pid)
    p.setdefault("branding", {})
    p["branding_effective"] = effective_branding(p["branding"])
    p["source_url"] = f"/media/{pid}/source"
    p["renders"] = [{**r, "url": f"/media/{pid}/{r['file']}", "download": f"/media/{pid}/{r['file']}?download=1"} for r in p["renders"]]
    return p


@app.get("/api/branding")
def get_branding():
    return load_branding()


@app.put("/api/branding")
def put_branding(body: dict):
    with _branding_lock:
        current = load_branding()
        try:
            validate_branding(body, current)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        merged = {key: {**section, **body.get(key, {})} for key, section in current.items()}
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


class ProjectPatch(BaseModel):
    export: dict | None = None
    container: Literal["mp4", "webm", "mov"] | None = None
    name: str | None = Field(None, min_length=1, max_length=200)
    style: dict | None = None
    options: dict | None = None


@app.patch("/api/projects/{pid}")
def patch_project(pid: str, body: ProjectPatch):
    _load(pid)
    if body.export is not None:
        try:
            body.export = export_settings.settings(body.export)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
    def edit(p):
        for key, value in body.model_dump(exclude_none=True).items():
            if key in {"style", "options"}:
                p.setdefault(key, {}).update(value)
            else:
                p[key] = value
    return project.update(pid, edit)


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    _load(pid)
    _idle(pid)
    project.delete(pid)
    return {"ok": True}


class AnalyzeInput(BaseModel):
    direction: str = Field("", max_length=2000)
    count: int = Field(3, ge=1, le=12)
    min_seconds: float = Field(20, gt=0, le=600, allow_inf_nan=False)
    max_seconds: float = Field(60, gt=0, le=600, allow_inf_nan=False)
    title_language: str = Field("", max_length=40)


@app.post("/api/projects/{pid}/analyze")
def analyze(pid: str, body: AnalyzeInput):
    _load(pid)
    if body.max_seconds < body.min_seconds:
        raise HTTPException(400, "max_seconds must be at least min_seconds")
    return _submit("analyze", pid,
                   lambda j: pipeline.analyze(pid, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel),
                   prepare=lambda: project.update(pid, lambda p: p.setdefault("options", {}).update(body.model_dump())))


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
            "selected": True, "crop": {"mode": "blur", "keyframes": []}, "style": None}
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
    bg_remove: dict | None = None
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


@app.patch("/api/projects/{pid}/clips/{cid}")
def patch_clip(pid: str, cid: str, body: ClipPatch):
    _load(pid)
    _id(cid)
    data = body.model_dump(exclude_none=True)
    if "bg_remove" in data:
        try:
            data["bg_remove"] = background.settings(data["bg_remove"])
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
    crop = data.get("crop")
    if crop is not None:
        if crop.get("mode") not in {"blur", "center", "face", "manual", "split", "free", "layout"}:
            raise HTTPException(400, "invalid crop mode")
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
        frames = crop.get("keyframes", [])
        if not isinstance(frames, list) or len(frames) > 10000 or any(not isinstance(f, list) or len(f) != 2 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in f) or f[0] < 0 or not 0 <= f[1] <= 1 for f in frames):
            raise HTTPException(400, "invalid crop keyframes")
        crop["keyframes"] = sorted(frames)
        for key, low, high, default in (("zoom", 1, 4, 1), ("y", 0, 1, 0.5)):
            value = crop.get(key, default)
            if not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
                raise HTTPException(400, f"crop {key} needs {low}..{high}")
            crop[key] = value
        data["crop"] = {key: value for key, value in crop.items()
                        if key in {"mode", "keyframes", "zoom", "y", "split", "rect", "layout"}}
    if "words" in data:
        for lang, items in data["words"].items():
            if not re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]{2,8})?", lang) or len(items) > 5000:
                raise HTTPException(400, "invalid word list")
            if any(not item["w"].strip() or item["e"] <= item["s"] for item in items):
                raise HTTPException(400, "each word needs text and end after start")
            items.sort(key=lambda item: item["s"])
    def edit(p):
        clip = _find(p["clips"], cid)
        updated = {**clip, **data}
        _times(updated, p)
        clip.update(data)
    p = project.update(pid, edit)
    return _find(p["clips"], cid)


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


def _layout_presets():
    path = APP_DIR / "layout-presets.json"
    if not path.exists():
        return []
    try:
        presets = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(presets, list) or len(presets) > 100:
            raise ValueError("invalid layout presets")
        for preset in presets:
            if (not isinstance(preset, dict) or not isinstance(preset.get("id"), str) or
                    not re.fullmatch(r"[a-z0-9]{6,16}", preset["id"])):
                raise ValueError("invalid layout preset")
            parsed = LayoutPresetInput(name=preset["name"], layout=preset["layout"])
            if not parsed.name.strip():
                raise ValueError("invalid layout preset name")
            preset["layout"] = reframe.layout_settings(preset["layout"])
        return presets
    except (ValueError, KeyError, TypeError):
        path.replace(path.with_suffix(".bad"))
        return []
    except OSError as error:
        raise HTTPException(500, "cannot read layout presets") from error


@app.get("/api/layout-presets")
def layout_presets():
    with _presets_lock:
        return {"presets": _layout_presets()}


@app.post("/api/layout-presets")
def save_layout_preset(body: LayoutPresetInput):
    try:
        layout = reframe.layout_settings(body.layout)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if not body.name.strip():
        raise HTTPException(400, "preset name must not be blank")
    with _presets_lock:
        presets = _layout_presets()
        if len(presets) >= 100:
            raise HTTPException(400, "maximum 100 layout presets")
        preset = {"id": uuid.uuid4().hex[:12], "name": body.name, "layout": layout}
        project._write_json(APP_DIR / "layout-presets.json", [*presets, preset])
        return preset


@app.delete("/api/layout-presets/{preset_id}")
def delete_layout_preset(preset_id: str):
    _id(preset_id)
    with _presets_lock:
        presets = _layout_presets()
        _find(presets, preset_id)
        project._write_json(APP_DIR / "layout-presets.json", [p for p in presets if p["id"] != preset_id])
    return {"ok": True}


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
        generated = write_hook(text, clip.get("title", ""), settings, language=language)
    except Exception as error:
        raise HTTPException(502, str(error)) from error
    finally:
        _hook_busy.release()
    updated = project.update(pid, lambda current: _find(current["clips"], cid).update(
        {field: generated[field] for field in body.fields}))
    result = _find(updated["clips"], cid)
    result.setdefault("hook", "")
    result.setdefault("description", "")
    return result


@app.post("/api/projects/{pid}/clips/{cid}/track")
def track(pid: str, cid: str):
    _find(_load(pid)["clips"], cid)
    return _submit("track", pid, lambda j: pipeline.track(pid, cid, on_event=lambda e: _event(j, e), cancel=j.cancel))


class LanguageInput(BaseModel):
    lang: str = Field(pattern=r"^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$")


@app.post("/api/projects/{pid}/translate")
def translate(pid: str, body: LanguageInput):
    _load(pid)
    return _submit("translate", pid, lambda j: pipeline.translate(pid, body.lang, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel))


class RenderInput(BaseModel):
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
    return _submit("render", pid, lambda j: pipeline.render(pid, body.clip_ids, body.formats, body.lang, load_settings(), on_event=lambda e: _event(j, e), cancel=j.cancel, output_dir=body.output_dir, export=value))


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
    if any(fmt not in reframe.FORMATS for fmt in body.formats):
        raise HTTPException(400, "invalid format")
    fps = export_settings.source_fps(p["source"]["path"]) if value["fps"] == "source" else value["fps"]
    clips = []
    for cid in dict.fromkeys(body.clips):
        clip = _find(p["clips"], cid)
        seconds = clip["end"] - clip["start"]
        for fmt in dict.fromkeys(body.formats):
            width, height = reframe.FORMATS[fmt]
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


@app.get("/api/projects/{pid}/clips/{cid}/bgframe")
async def bgframe(pid: str, cid: str, request: Request, t: float = 0, view: Literal["result", "matte"] = "result"):
    p = _load(pid)
    clip = _find(p["clips"], cid)
    if not math.isfinite(t) or not clip["start"] <= t < clip["end"]:
        raise HTTPException(400, "preview t must be inside clip (source seconds)")
    value = background.settings(clip.get("bg_remove"))
    source = p["source"]
    def work(cancel):
        with background.preview(Path(source["path"]), t, background.dimensions(source["width"], source["height"]),
                                value, view, cancel) as image, io.BytesIO() as output:
            image.save(output, format="PNG")
            return output.getvalue()
    return Response(await _preview_work(request, work), media_type="image/png")


class TrackBoxInput(BaseModel):
    box: dict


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
        source["width"], source["height"], clip["start"], clip["end"], box, cancel))
    return {"keys": keys}


class SRTInput(BaseModel):
    path: str | None = None
    content: str | None = Field(None, max_length=5 * 1024 * 1024)
    language: str | None = Field(None, pattern=r"^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$")


@app.post("/api/projects/{pid}/transcript/srt")
def import_srt(pid: str, body: SRTInput):
    p = _load(pid)
    language = body.language or p.get("language") or "und"
    _idle(pid)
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
def delete_render(pid: str, rid: str):
    _load(pid)
    _idle(pid)
    def edit(p):
        item = _find(p["renders"], rid)
        project.unlink(_inside(pid, item["file"]))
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
    path = project.project_dir(pid) / "thumbs" / f"{cid}-{round(clip['start'] * 1000)}.jpg"
    with _media_lock(path):
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            _media_run(["-ss", str(min(clip["start"] + .05, max(0, p["source"]["duration"] - .04))),
                        "-i", p["source"]["path"], "-frames:v", "1", "-vf", "scale=480:-2", str(path)],
                       stdout=subprocess.DEVNULL)
            _prune_media(path, cid)
    return FileResponse(path, media_type="image/jpeg")


@app.get("/media/{pid}/clips/{cid}/strip.jpg")
def clip_strip(pid: str, cid: str, n: int = 12, h: int = 72):
    if not 1 <= n <= 40 or not 16 <= h <= 180:
        raise HTTPException(400, "strip needs n 1..40 and h 16..180")
    p, clip, start, end = _clip_media(pid, cid)
    path = project.project_dir(pid) / "strips" / f"{cid}-{round(start * 1000)}-{round(end * 1000)}-{n}-{h}.jpg"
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
    path = project.project_dir(pid) / "waves" / f"{cid}-{round(start * 1000)}-{round(end * 1000)}-{n}.json"
    lock = _media_lock(path)
    with tempfile.TemporaryFile() as pcm:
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


@app.get("/media/{pid}/renders/{file:path}")
def rendered(pid: str, file: str, download: int = 0):
    p = _load(pid)
    path = _inside(pid, f"renders/{file}")
    if not any(_inside(pid, r["file"]) == path for r in p["renders"]) or not path.is_file():
        raise HTTPException(404, "render not found")
    return FileResponse(path, media_type="video/mp4", filename=path.name if download else None)


class DialogInput(BaseModel):
    kind: str = Field(pattern=r"^(video|cookies|image|folder|srt)$")


@app.post("/api/dialog/open")
def dialog(body: DialogInput):
    if open_dialog is None:
        raise HTTPException(404, "desktop dialog unavailable")
    return {"path": open_dialog(body.kind)}


class RevealInput(BaseModel):
    pid: str
    rid: str | None = None


@app.post("/api/reveal")
def reveal(body: RevealInput):
    p = _load(body.pid)
    item = _find(p["renders"], body.rid) if body.rid else None
    exported = Path(item["exported"]) if item and item.get("exported") else None
    if exported and (exported.suffix.lower() not in {".mp4", ".webm", ".mov", ".mkv"} or exported.name != Path(item["file"]).name):
        exported = None
    path = exported if exported and exported.is_file() else _inside(body.pid, item["file"]) if item else project.project_dir(body.pid).resolve()
    from .desktop import _job_handle
    flags = CREATE_NO_WINDOW | (getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0) if _job_handle else 0)
    subprocess.run(["explorer", "/select,", str(path)], creationflags=flags, timeout=10)
    return {"ok": True}

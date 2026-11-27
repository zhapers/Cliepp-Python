"""End-to-end: probe -> transcript -> highlights -> render."""

from __future__ import annotations

import json
import os
import shutil
import re
import unicodedata
from dataclasses import replace
from pathlib import Path
from typing import Callable
from uuid import uuid4

from . import face, project
from . import export as export_settings
from .captions import flatten_words
from .config import Settings, effective_branding
from .llm import suggest_clips, translate_transcript
from .media import Cancelled, probe
from .reframe import FORMATS, render_clip
from .transcribe import load_transcript, transcribe

Event = dict
Emit = Callable[[Event], None]


def slugify(title: str, limit: int = 40) -> str:
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_title).strip("-").lower()
    return slug[:limit].strip("-")


def _check_cancel(cancel) -> None:
    if cancel is not None and cancel.is_set():
        raise Cancelled("operation cancelled")


def _language(lang: str) -> str:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", lang):
        raise ValueError("invalid transcript language")
    return lang


def _transcript_path(data: dict, lang: str = "") -> Path:
    name = "transcript.json"
    if lang and lang != data["language"]:
        name = f"transcript.{_language(lang)}.json"
    return project.project_dir(data["id"]) / name


def _clip(data: dict, clip_id: str) -> dict:
    for clip in data["clips"]:
        if clip["id"] == clip_id:
            return clip
    raise ValueError(f"unknown clip: {clip_id}")


def _status(pid: str, status: str, error: str = "") -> dict:
    return project.update(pid, lambda data: data.update(status=status, error=error))


def analyze(pid, settings, on_event=None, cancel=None, retranscribe=False) -> dict:
    emit = on_event or (lambda event: None)
    data = _status(pid, "analyzing")
    try:
        _check_cancel(cancel)
        options = data.get("options") or {}
        settings = replace(settings,
            min_seconds=float(options.get("min_seconds", settings.min_seconds)),
            max_seconds=float(options.get("max_seconds", settings.max_seconds)),
            title_language=options.get("title_language", settings.title_language))
        settings.clamp()
        count = int(options.get("count", settings.clip_count))
        if count < 1:
            raise ValueError("clip count must be positive")
        video = Path(data["source"]["path"])
        emit({"stage": "probe", "message": f"reading {video.name}", "progress": 0.01})
        info = probe(video)
        cache = _transcript_path(data)
        transcript = load_transcript(cache) if cache.exists() and not retranscribe else None
        if transcript is not None and transcript.get("model") not in {settings.whisper_model, "srt"}:
            transcript = None
        new_transcript = transcript is None
        if transcript is None:
            def progress(fraction, message):
                emit({"stage": "transcribe", "message": message, "progress": 0.03 + 0.67 * fraction})
            transcript = transcribe(video, cache, model_size=settings.whisper_model,
                device=settings.whisper_device, compute_type=settings.whisper_compute,
                on_progress=progress, cancel=cancel)
        _check_cancel(cancel)
        emit({"stage": "plan", "message": f"asking {settings.model}", "progress": 0.72})
        clips = suggest_clips(transcript, info.duration, settings,
                              direction=options.get("direction", ""), count=count, cancel=cancel)
        _check_cancel(cancel)
        clips = [{**clip, "id": uuid4().hex[:12], "selected": True,
                  "crop": {"mode": "blur", "keyframes": []}, "style": None} for clip in clips]
        language = transcript.get("language") or "und"
        removed_ids = set()
        def complete(current):
            removed_ids.update(clip["id"] for clip in current["clips"])
            current["source"].update(duration=info.duration, width=info.width, height=info.height)
            # ponytail: original changes invalidate translated caches; translate again on demand.
            if new_transcript or current["language"] != language:
                for path in project.project_dir(pid).glob("transcript.*.json"):
                    path.unlink(missing_ok=True)
                current["languages"] = []
            current.update(status="ready", error="", language=language, clips=clips)
            current["languages"] = list(dict.fromkeys([language, *current["languages"]]))
        result = project.update(pid, complete)
        project.remove_clip_media(pid, removed_ids - {clip["id"] for clip in clips})
        emit({"stage": "done", "message": f"{len(clips)} highlights ready", "progress": 1.0})
        return result
    except Exception as error:
        _status(pid, "error", str(error))
        raise


def track(pid, clip_id, on_event=None, cancel=None) -> list:
    emit = on_event or (lambda event: None)
    _check_cancel(cancel)
    data = project.load(pid)
    clip = _clip(data, clip_id)
    video = Path(data["source"]["path"])
    emit({"stage": "track", "message": "tracking faces", "progress": 0.01})
    keyframes = face.track(video, probe(video), clip["start"], clip["end"] - clip["start"], cancel=cancel)
    _check_cancel(cancel)
    project.update(pid, lambda current: _clip(current, clip_id).update(
        crop={**(_clip(current, clip_id).get("crop") or {}), "mode": "manual", "keyframes": keyframes}))
    emit({"stage": "done", "message": "face tracking complete", "progress": 1.0})
    return keyframes


def translate(pid, lang, settings, on_event=None, cancel=None) -> dict:
    emit = on_event or (lambda event: None)
    _language(lang)
    _check_cancel(cancel)
    data = project.load(pid)
    transcript = load_transcript(_transcript_path(data))
    if lang != data["language"]:
        def progress(fraction, message):
            emit({"stage": "translate", "message": message, "progress": fraction * 0.99})
        emit({"stage": "translate", "message": f"translating to {lang}", "progress": 0.0})
        transcript = translate_transcript(transcript, lang, settings, cancel=cancel, on_progress=progress)
        _check_cancel(cancel)
        project._write_json(_transcript_path(data, lang), transcript)
        project.update(pid, lambda current: current.update(
            languages=list(dict.fromkeys([*current["languages"], lang]))))
    emit({"stage": "done", "message": f"{lang} transcript ready", "progress": 1.0})
    return transcript


def render(pid, clip_ids, formats, lang, settings, on_event=None, cancel=None, output_dir=None, container=None, export=None) -> list[dict]:
    emit = on_event or (lambda event: None)
    data = project.load(pid)
    export = export_settings.settings(export if export is not None else data.get("export") or
                                     export_settings.legacy(container or data.get("container", "mp4")))
    container = export["container"]
    formats = list(dict.fromkeys(formats))
    if not formats or any(value not in FORMATS for value in formats):
        raise ValueError("choose supported render formats")
    clips = [_clip(data, cid) for cid in dict.fromkeys(clip_ids)]
    if not clips:
        raise ValueError("select at least one clip")
    lang = _language(lang or data["language"] or "und")
    words = flatten_words(load_transcript(_transcript_path(data, lang)))
    video = Path(data["source"]["path"])
    directory = project.project_dir(pid)
    output = directory / "renders"
    output.mkdir(parents=True, exist_ok=True)
    export_dir = settings.output_dir if output_dir is None else output_dir
    export_dir = export["dest"] or export_dir
    if export_dir and (not Path(export_dir).is_absolute() or not Path(export_dir).is_dir()):
        raise ValueError("output directory must be an absolute existing directory")
    branding = effective_branding(data.get("branding"))
    probe_cache = {}
    _status(pid, "rendering")
    results = []
    try:
        _check_cancel(cancel)
        info = probe(video)
        total = len(clips) * len(formats)
        for clip in clips:
            for format_name in formats:
                _check_cancel(cancel)
                index = len(results)
                message = f"clip {index + 1}/{total}: {clip['title']} ({format_name})"
                def progress(fraction, index=index, message=message):
                    emit({"stage": "render", "message": message,
                          "progress": (index + max(0, min(1, fraction))) / total})
                progress(0)
                name = export["name"] or slugify(clip["title"]) or "clip"
                filename = f"{clip['id']}-{name}-{format_name.replace(':', 'x')}-{lang}-{uuid4().hex[:8]}.{container}"
                target = output / filename
                temporary = target.with_name(target.stem + f".partial.{container}")
                crop = clip.get("crop") or {"mode": "blur", "keyframes": []}
                bg = clip.get("bg_remove") or {}
                if bg.get("enabled") and bg.get("fill", "transparent") == "transparent" and export["codec"] not in {"vp9", "prores4444"}:
                    emit({"stage": "warning", "message": "Selected codec has no alpha; using background fill colour",
                          "progress": index / total})
                style = {**data.get("style", {}), **(clip.get("style") or {})}
                manual = (clip.get("words") or {}).get(lang)
                try:
                    render_clip(video, info, clip, words if manual is None else manual, temporary, mode=crop.get("mode", "blur"),
                                size=FORMATS[format_name], style=style, keyframes=crop.get("keyframes"),
                                zoom=crop.get("zoom", 1.0), y=crop.get("y", 0.5), branding=branding,
                                probe_cache=probe_cache,
                                split=crop.get("split"),
                                rect=crop.get("rect"),
                                layout=crop.get("layout"),
                                bg_remove=clip.get("bg_remove"), container=container,
                                export=export,
                                cancel=cancel, on_progress=progress)
                    _check_cancel(cancel)
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)
                entry = {"id": uuid4().hex[:12], "clip_id": clip["id"], "format": format_name,
                         "lang": lang, "file": f"renders/{filename}", "created": project._now(),
                         "duration": round(probe(target).duration, 3), "container": container, "export": export}
                def record(current):
                    for item in current["renders"]:
                        if ((item["clip_id"], item["format"], item["lang"]) ==
                                (clip["id"], format_name, lang) and item["file"] != entry["file"]):
                            project.unlink(directory / item["file"])
                    current["renders"] = [item for item in current["renders"] if
                        (item["clip_id"], item["format"], item["lang"]) != (clip["id"], format_name, lang)]
                    current["renders"].append(entry)
                project.update(pid, record)
                if export_dir:
                    try:
                        if not Path(export_dir).is_dir():
                            raise OSError(f"output directory unavailable: {export_dir}")
                        exported = (Path(export_dir) if export["dest"] else Path(export_dir) / (slugify(data["name"]) or pid)) / filename
                        exported.parent.mkdir(parents=True, exist_ok=True)
                        if exported.resolve() != target.resolve():
                            shutil.copy2(target, exported)
                        entry["exported"] = str(exported.resolve())
                    except OSError as error:
                        entry["export_error"] = str(error)
                        emit({"stage": "warning", "message": f"Export failed: {error}",
                              "progress": (index + 1) / total})
                    project.update(pid, lambda current: next(item for item in current["renders"]
                        if item["id"] == entry["id"]).update(entry))
                results.append(entry)
                progress(1)
        _status(pid, "ready")
        emit({"stage": "done", "message": f"{total} renders ready", "progress": 1.0})
        return results
    except Exception as error:
        _status(pid, "error", str(error))
        raise


def run(
    video: Path,
    out_dir: Path,
    settings: Settings,
    *,
    direction: str = "",
    count: int | None = None,
    segments: list[tuple[float, float]] | None = None,
    reframe: str | None = None,
    captions: bool = True,
    transcript_path: Path | None = None,
    retranscribe: bool = False,
    on_event: Emit | None = None,
) -> list[dict]:
    emit = on_event or (lambda event: None)
    video = Path(video)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    emit({"stage": "probe", "message": f"reading {video.name}", "progress": 0.01})
    info = probe(video)
    emit({
        "stage": "probe",
        "message": f"{info.width}x{info.height}, {info.duration:.1f}s",
        "progress": 0.03,
    })

    cache = transcript_path or out_dir / f"{video.stem}.transcript.json"
    transcript = None
    if cache.exists() and not retranscribe:
        transcript = load_transcript(cache)
        if transcript_path is None and transcript.get("model") != settings.whisper_model:
            transcript = None
    if transcript is not None:
        emit({"stage": "transcribe", "message": f"reusing {cache.name}", "progress": 0.4})
    else:
        def on_transcribe(fraction: float, message: str) -> None:
            emit({
                "stage": "transcribe",
                "message": message,
                "progress": 0.05 + 0.35 * fraction,
            })

        emit({"stage": "transcribe", "message": f"whisper '{settings.whisper_model}'", "progress": 0.05})
        transcript = transcribe(
            video,
            cache,
            model_size=settings.whisper_model,
            device=settings.whisper_device,
            compute_type=settings.whisper_compute,
            on_progress=on_transcribe,
        )
    words = flatten_words(transcript)

    if segments:
        clips = [
            {"start": float(start), "end": float(end), "title": f"Clip {index + 1}", "reason": ""}
            for index, (start, end) in enumerate(segments)
        ]
        for clip in clips:
            clip["start"] = max(0.0, min(clip["start"], info.duration))
            clip["end"] = max(0.0, min(clip["end"], info.duration))
        clips = [clip for clip in clips if clip["end"] - clip["start"] >= 1]
        if not clips:
            raise RuntimeError("no valid --segment ranges")
        emit({"stage": "plan", "message": f"{len(clips)} manual segment(s)", "progress": 0.42})
    else:
        emit({"stage": "plan", "message": f"asking {settings.model}", "progress": 0.42})
        clips = suggest_clips(
            transcript,
            info.duration,
            settings,
            direction=direction,
            count=count or settings.clip_count,
        )
        emit({"stage": "plan", "message": f"{len(clips)} highlight(s)", "progress": 0.5})

    mode = reframe or settings.reframe
    results: list[dict] = []
    total = len(clips)
    for index, clip in enumerate(clips):
        name = slugify(clip.get("title", "")) or "clip"
        filename = f"{index + 1:02d}-{name}.mp4"
        emit({
            "stage": "render",
            "message": f"clip {index + 1}/{total}: {clip.get('title', '')}",
            "progress": 0.5 + 0.5 * index / total,
            "clip": index,
        })

        def on_render(fraction: float, index: int = index) -> None:
            emit({
                "stage": "render",
                "message": f"clip {index + 1}/{total}",
                "progress": 0.5 + 0.5 * (index + fraction) / total,
                "clip": index,
            })

        render_clip(
            video,
            info,
            clip,
            words,
            out_dir / filename,
            mode=mode,
            captions=captions,
            on_progress=on_render,
        )
        results.append(
            {
                "index": index,
                "title": clip.get("title", ""),
                "reason": clip.get("reason", ""),
                "start": clip["start"],
                "end": clip["end"],
                "duration": round(clip["end"] - clip["start"], 2),
                "file": filename,
            }
        )

    manifest = {
        "video": str(video.resolve()),
        "duration": round(info.duration, 2),
        "language": transcript.get("language", ""),
        "reframe": mode,
        "clips": results,
    }
    (out_dir / "clips.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    emit({"stage": "done", "message": f"{len(results)} clip(s) in {out_dir}", "progress": 1.0})
    return results

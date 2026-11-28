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

from . import ai_meta, face, project, timeline
from . import export as export_settings
from .captions import effective_words, flatten_words
from .config import Settings, default_clip_crop, effective_branding
from .hook import score as score_hook
from .llm import matches_range, requested_ranges, suggest_clips, translate_transcript, write_hook
from .media import Cancelled, probe
from .posts import compose_description
from .reframe import FORMATS, render_clip
from .transcribe import load_transcript, parse_whisper_source, transcribe, transcribe_range, trim_process_memory

Event = dict
Emit = Callable[[Event], None]


def slugify(title: str, limit: int = 40) -> str:
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_title).strip("-").lower()
    return slug[:limit].strip("-")


def export_name(title: str, format_name="9:16", lang="", source_lang="", plain=False, fallback="clip") -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f]', "", title).rstrip(". ")
    name = name[:120].rstrip(". ") or fallback
    if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])", name.split(".")[0].rstrip(" "), re.I):
        name = "_" + name
    suffix = (" " + format_name.replace(":", "x") if format_name not in {"9:16", "source"} else "")
    suffix += f" ({lang})" if lang and source_lang and lang != source_lang else ""
    suffix += " (plain)" if plain else ""
    return name[:120 - len(suffix)].rstrip(". ") + suffix


def export_path(directory: Path, name: str, container: str, previous: str = "") -> Path:
    target = directory / f"{name}.{container}"
    if previous:
        own = Path(previous)
        if (own.parent.resolve() == directory.resolve() and own.is_file() and own.suffix.lower() == "." + container.lower()
                and re.fullmatch(re.escape(name) + r"(?: \((?:[2-9]|[1-9]\d+)\))?", own.stem, re.I)):
            return own
    index = 2
    while target.exists() and (not previous or target.resolve() != Path(previous).resolve() or not target.is_file()):
        target = directory / f"{name} ({index}).{container}"
        index += 1
    return target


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


def snap_edges(clips: list[dict], words: list[dict], duration: float,
               min_seconds: float, max_seconds: float, ranges=None) -> list[dict]:
    """Nearest sentence/pause edges, with a breath; retain safe originals if none fit."""
    starts, ends = [], []
    for i, word in enumerate(words):
        if i == 0 or re.search(r"[.!?][\"')\]]*$", words[i - 1]["w"]) or word["s"] - words[i - 1]["e"] >= .6 - 1e-9:
            starts.append((word["s"], round(max(0, word["s"] - .15), 3)))
        if re.search(r"[.!?][\"')\]]*$", word["w"]) or (i + 1 < len(words) and words[i + 1]["s"] - word["e"] >= .6 - 1e-9):
            ends.append((word["e"], round(min(duration, word["e"] + .15), 3)))
    for i, clip in enumerate(clips):
        start, end = clip["start"], clip["end"]
        # ponytail: only explicit matching ranges bypass sentence snapping; free-form intent stays with the LLM.
        if matches_range(start, end, ranges or []):
            continue
        floor = clips[i - 1]["end"] if i else 0
        ceiling = clips[i + 1]["start"] if i + 1 < len(clips) else duration
        a = [(edge, abs(at - start), 1) for at, edge in starts if start - 3 <= at <= start + 2]
        b = [(edge, abs(at - end), 1) for at, edge in ends if end - 2 <= at <= end + 3]
        pairs = [(left, right, snapped_a + snapped_b, distance_a + distance_b)
                 for left, distance_a, snapped_a in [*a, (start, 0, 0)]
                 for right, distance_b, snapped_b in [*b, (end, 0, 0)]
                 if floor <= left < right <= ceiling
                 and min_seconds - 1e-9 <= right - left <= max_seconds + 1e-9]
        if pairs:
            left, right, _, _ = min(pairs, key=lambda pair: (-pair[2], pair[3]))
            clip.update(start=left, end=right)
    return clips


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
        wanted_model = parse_whisper_source(settings.whisper_model)
        if transcript is not None and transcript.get("model") not in {wanted_model, settings.whisper_model, "srt"}:
            transcript = None
        new_transcript = transcript is None
        if transcript is None:
            def progress(fraction, message):
                emit({"stage": "transcribe", "message": message, "progress": 0.03 + 0.67 * fraction})
            transcript = transcribe(video, cache, model_size=settings.whisper_model,
                device=settings.whisper_device, compute_type=settings.whisper_compute,
                on_progress=progress, cancel=cancel, cache_dir=settings.whisper_dir or None)
        _check_cancel(cancel)
        emit({"stage": "plan", "message": f"asking {settings.model}", "progress": 0.72})
        clips = suggest_clips(transcript, info.duration, settings,
                              direction=options.get("direction", ""), count=count, cancel=cancel, post_tags=data.get("post_tags"))
        if not clips and options.get("direction", "").strip():
            result = _status(pid, "ready")
            emit({"stage": "done", "message": "No part matches the prompt.", "progress": 1})
            return result
        words = flatten_words(transcript)
        snap_edges(clips, words, info.duration, settings.min_seconds, settings.max_seconds, requested_ranges(options.get("direction", "")))
        ai_prefs = ai_meta.load_ai_prefs()
        for index, clip in enumerate(clips):
            _check_cancel(cancel)
            clip["hook_score"] = score_hook(clip.get("hook", ""))
            if ai_prefs["auto_polish_hook"] and index < count and clip["hook_score"]["band"] == "WEAK" and settings.has_llm:
                text = " ".join(word["w"] for word in words
                                if word["e"] > clip["start"] and word["s"] < clip["end"])
                try:
                    generated = write_hook(text, clip.get("title", ""), settings,
                        language=transcript.get("language", ""), cancel=cancel, tip=clip["hook_score"]["tip"],
                        current_hook=clip.get("hook", ""))
                except Cancelled:
                    raise
                except RuntimeError:
                    # ponytail: optional polish never loses a valid analysis; editor can retry later.
                    continue
                improved = score_hook(generated["hook"])
                if improved["verdict"] > clip["hook_score"]["verdict"]:
                    clip.update(hook=generated["hook"], hook_score=improved)
        _check_cancel(cancel)
        clips = [{**clip, "id": uuid4().hex[:12], "selected": True,
                  "description": compose_description(clip.get("description", ""), data.get("post_tags", []), data.get("post_source", "")),
                  "crop": default_clip_crop(), "style": None} for clip in clips]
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
    finally:
        face.release_detector()
        trim_process_memory()


def fill_subtitles(pid, cid, lang, settings, on_event=None, cancel=None):
    emit = on_event or (lambda event: None)
    data = project.load(pid)
    if lang != data.get("language"):
        raise ValueError("Only the source language can be filled.")
    clip = _clip(data, cid)
    transcript = load_transcript(_transcript_path(data))
    found = transcribe_range(Path(data["source"]["path"]), clip["start"], clip["end"],
        model_size=settings.whisper_model, device=settings.whisper_device, compute_type=settings.whisper_compute,
        on_progress=lambda f, m: emit({"stage": "transcribe", "message": m, "progress": f * .95}), cancel=cancel,
        cache_dir=settings.whisper_dir or None)
    _check_cancel(cancel)
    added = 0
    def merge(current):
        nonlocal added
        _check_cancel(cancel)
        live = _clip(current, cid)
        original = flatten_words(transcript)
        manual = (live.get("words") or {}).get(lang)
        covered = (live.get("words_covered") or {}).get(lang, [live["start"], live["end"]])
        deleted = (live.get("words_deleted") or {}).get(lang, [])
        baseline = [w for w in effective_words(original, manual, covered, deleted)
                    if w["e"] > live["start"] and w["s"] < live["end"] or manual is not None and w in manual]
        next_id = max([999999, *[w["i"] for w in original + baseline],
            *[int(k) for st in (current.get("style") or {}, live.get("style") or {}) for k in (st.get("words") or {}) if str(k).isdigit()]]) + 1
        for word in flatten_words(found):
            if word["e"] <= live["start"] or word["s"] >= live["end"]:
                continue
            intervals = [*deleted, *[(w["s"], w["e"]) for w in baseline]]
            if word["e"] <= word["s"] or any(word["s"] < b + .08 and word["e"] > a - .08 for a, b in intervals):
                continue
            if len(baseline) >= 5000:
                raise ValueError("Clip has reached the 5000-word limit.")
            baseline.append({**word, "i": next_id})
            next_id += 1
            added += 1
        live.setdefault("words", {})[lang] = sorted(baseline, key=lambda w: (w["s"], w["i"]))
        live.setdefault("words_covered", {})[lang] = [min(covered[0], live["start"]), max(covered[1], live["end"])]
    project.update(pid, merge)
    message = f"Added {added} words." if added else "No missing subtitles found."
    emit({"stage": "done", "message": message, "progress": 1})
    return {"added": added}


def track(pid, clip_id, on_event=None, cancel=None) -> list:
    emit = on_event or (lambda event: None)
    _check_cancel(cancel)
    data = project.load(pid)
    clip = _clip(data, clip_id)
    video = Path(data["source"]["path"])
    emit({"stage": "track", "message": "tracking faces", "progress": 0.01})
    keyframes = face.track(video, probe(video), clip["start"], clip["end"] - clip["start"], cancel=cancel)
    _check_cancel(cancel)
    def apply(current):
        live = _clip(current, clip_id)
        # A manual edit or trim made during tracking always wins.
        if live.get("crop") == clip.get("crop") and (live["start"], live["end"]) == (clip["start"], clip["end"]):
            live["crop"] = {**(live.get("crop") or {}), "mode": "manual", "keyframes": keyframes}
    project.update(pid, apply)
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


def render(pid, clip_ids, formats, lang, settings, on_event=None, cancel=None, output_dir=None, container=None, export=None, plain: bool = False) -> list[dict]:
    emit = on_event or (lambda event: None)
    data = project.load(pid)
    export = export_settings.settings(export if export is not None else data.get("export") or
                                     export_settings.legacy(container or data.get("container", "mp4")))
    container = export["container"]
    formats = ["source"] if plain else list(dict.fromkeys(formats))
    if not formats or any(value not in FORMATS and not plain for value in formats):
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
    branding = {} if plain else effective_branding(data.get("branding"))
    variant = "plain" if plain else ""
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
                filename = f"{clip['id']}-{name}-{format_name.replace(':', 'x')}-{lang}{'-plain' if plain else ''}-{uuid4().hex[:8]}.{container}"
                target = output / filename
                temporary = target.with_name(target.stem + f".partial.{container}")
                crop = clip.get("crop") or {"mode": "blur", "keyframes": []}
                style = {**data.get("style", {}), **(clip.get("style") or {})}
                manual = (clip.get("words") or {}).get(lang)
                try:
                    merged = effective_words(words, manual, (clip.get("words_covered") or {}).get(lang, [clip["start"], clip["end"]]),
                                             (clip.get("words_deleted") or {}).get(lang))
                    render_clip(video, info, clip, merged, temporary, mode="source" if plain else crop.get("mode", "blur"),
                                size=FORMATS.get(format_name, (1080, 1920)), style=style, keyframes=crop.get("keyframes"),
                                zoom=crop.get("zoom", 1.0), y=crop.get("y", 0.5), branding=branding,
                                probe_cache=probe_cache,
                                split=crop.get("split"),
                                rect=crop.get("rect"),
                                transform=crop.get("transform"),
                                layout=crop.get("layout"),
                                container=container,
                                export=export,
                                cancel=cancel, on_progress=progress)
                    _check_cancel(cancel)
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)
                entry = {"id": uuid4().hex[:12], "clip_id": clip["id"], "format": format_name,
                         "lang": lang, "variant": variant, "file": f"renders/{filename}", "created": project._now(),
                          "duration": round(probe(target).duration, 3), "container": container, "export": export}
                previous_export = ""
                def record(current):
                    nonlocal previous_export
                    key = lambda item: (item["clip_id"], item["format"], item["lang"], item.get("variant", ""))
                    for item in current["renders"]:
                        if key(item) == key(entry) and item["file"] != entry["file"]:
                            previous_export = item.get("exported", "")
                            project.unlink(directory / item["file"])
                    current["renders"] = [item for item in current["renders"] if key(item) != key(entry)]
                    current["renders"].append(entry)
                project.update(pid, record)
                if export_dir:
                    try:
                        if not Path(export_dir).is_dir():
                            raise OSError(f"output directory unavailable: {export_dir}")
                        destination = Path(export_dir) if export["dest"] else Path(export_dir) / (slugify(data["name"]) or pid)
                        destination.mkdir(parents=True, exist_ok=True)
                        exported = export_path(destination, export_name(export["name"] or clip["title"], format_name,
                            lang, data["language"], plain, fallback=name), container, previous_export)
                        if exported.resolve() != target.resolve():
                            # Exclusive creation protects unrelated exports, including another project's concurrent export.
                            while True:
                                try:
                                    own = previous_export and exported.resolve() == Path(previous_export).resolve()
                                    temporary_export = exported.with_name(exported.name + "." + uuid4().hex + ".partial") if own else exported
                                    try:
                                        with temporary_export.open("xb") as dest:
                                            try:
                                                with target.open("rb") as src:
                                                    shutil.copyfileobj(src, dest)
                                            except OSError:
                                                dest.close()
                                                temporary_export.unlink(missing_ok=True)
                                                raise
                                        if own:
                                            os.replace(temporary_export, exported)
                                    finally:
                                        if own:
                                            temporary_export.unlink(missing_ok=True)
                                    break
                                except FileExistsError:
                                    exported = export_path(destination, exported.stem, container)
                        entry["exported"] = str(exported.resolve())
                        entry["exported_name"] = exported.name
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
    finally:
        face.release_detector()
        trim_process_memory()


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
        wanted_model = parse_whisper_source(settings.whisper_model)
        if transcript_path is None and transcript.get("model") not in {wanted_model, settings.whisper_model}:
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
            cache_dir=settings.whisper_dir or None,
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
        filename = export_path(out_dir, export_name(clip.get("title", ""), fallback=name), "mp4").name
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
                "duration": round(timeline.length(clip), 2),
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

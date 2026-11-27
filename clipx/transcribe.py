"""Local transcription with faster-whisper, cached as JSON."""

from __future__ import annotations

import json
import gc
import os
import re
from pathlib import Path
from typing import Callable

from .media import Cancelled

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

Progress = Callable[[float, str], None]


def transcribe(
    video: Path,
    out_path: Path,
    model_size: str = "small",
    device: str = "auto",
    compute_type: str = "int8",
    on_progress: Progress | None = None,
    cancel=None,
) -> dict:
    if cancel is not None and cancel.is_set():
        raise Cancelled("transcription cancelled")
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise RuntimeError(
            "faster-whisper is not installed. Run: pip install -r requirements.txt"
        ) from error

    if on_progress:
        on_progress(0.02, f"loading whisper model '{model_size}'")
    model = WhisperModel(model_size, device=device, compute_type=compute_type)
    segments = None
    try:
        if cancel is not None and cancel.is_set():
            raise Cancelled("transcription cancelled")
        segments, info = model.transcribe(
            str(video), word_timestamps=True, vad_filter=True, condition_on_previous_text=False,
        )
        total = float(info.duration or 0)
        data: dict = {"language": info.language, "duration": total,
                      "model": model_size, "segments": []}
        for segment in segments:
            if cancel is not None and cancel.is_set():
                raise Cancelled("transcription cancelled")
            words = [
                {"w": word.word.strip(), "s": round(float(word.start), 3),
                 "e": round(float(word.end), 3)}
                for word in (segment.words or []) if word.word.strip()
            ]
            data["segments"].append({
                "start": round(float(segment.start), 3), "end": round(float(segment.end), 3),
                "text": segment.text.strip(), "words": words,
            })
            if on_progress and total:
                on_progress(min(0.99, float(segment.end) / total), "transcribing")
        if cancel is not None and cancel.is_set():
            raise Cancelled("transcription cancelled")
    finally:
        if segments is not None:
            segments.close()
        del segments
        del model
        gc.collect()

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    if on_progress:
        on_progress(1.0, "transcript ready")
    return data


def load_transcript(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_srt(content: str, language: str = "und") -> dict:
    segments = []
    clock = r"(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})"
    for cue in re.split(r"\n\s*\n", content.lstrip("\ufeff").replace("\r\n", "\n").strip()):
        match = re.search(clock + r"\s*-->\s*" + clock + r"[^\n]*\n([\s\S]+)", cue)
        if not match:
            continue
        values = list(map(int, match.groups()[:8]))
        if any(values[i] >= 60 for i in (1, 2, 5, 6)):
            continue
        start, end = [(values[i] * 3600 + values[i + 1] * 60 + values[i + 2] + values[i + 3] / 1000)
                      for i in (0, 4)]
        text = re.sub(r"<[^>]+>", "", match.group(9)).strip()
        tokens = text.split()
        if end <= start or not tokens:
            continue
        length, elapsed, words = sum(map(len, tokens)), 0, []
        for token in tokens:
            s = start + (end - start) * elapsed / length
            elapsed += len(token)
            words.append({"w": token, "s": round(s, 3), "e": round(start + (end - start) * elapsed / length, 3)})
        segments.append({"start": start, "end": end, "text": text, "words": words})
    if not segments:
        raise ValueError("SRT has no valid cues")
    segments.sort(key=lambda s: s["start"])
    return {"model": "srt", "language": language, "duration": max(s["end"] for s in segments), "segments": segments}

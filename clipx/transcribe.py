"""Local transcription with faster-whisper, cached as JSON."""

from __future__ import annotations

import json
import gc
import os
import re
import subprocess
from pathlib import Path
import sys
import tempfile
from typing import Callable

from .media import Cancelled, CREATE_NO_WINDOW, child_process
from .config import ffmpeg

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("MKL_NUM_THREADS", "4")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")

Progress = Callable[[float, str], None]

_HALLUCINATION_RE = re.compile(
    r"^(?:terima kasih(?:\s+telah|\s+sudah)?\s+menonton|jangan lupa subscribe|like comment subscribe|"
    r"thank(?:s| you)(?: for)? watching|subtitles? by|transcribed by|amara\.org|copyright.*)$",
    re.I,
)


def trim_process_memory() -> None:
    """Release Python GC objects and trim native C/C++ heap pages back to the OS."""
    gc.collect()
    if sys.platform != "win32":
        return
    try:
        import ctypes
        try:
            ctypes.CDLL("msvcrt")._heapmin()
        except Exception:
            pass
        k32 = ctypes.windll.kernel32
        k32.SetProcessWorkingSetSize.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_size_t]
        k32.SetProcessWorkingSetSize.restype = ctypes.c_int
        k32.SetProcessWorkingSetSize(ctypes.c_void_p(-1), ctypes.c_size_t(-1), ctypes.c_size_t(-1))
    except Exception:
        pass


def _extract_speech_wav(video: Path, cancel=None) -> Path | None:
    """Extract clean normalized 16 kHz mono WAV in a subprocess so PyAV video frames never enter Python RAM."""
    if not video.is_file():
        return None
    fd, tmp = tempfile.mkstemp(prefix="clipx_asr_", suffix=".wav")
    os.close(fd)
    wav_path = Path(tmp)
    try:
        with child_process(
            [ffmpeg(), "-v", "error", "-nostdin", "-y", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000",
             "-af", "highpass=f=70,dynaudnorm=f=150:g=13:p=0.9", "-c:a", "pcm_s16le", str(wav_path)],
            cancel, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW,
        ) as process:
            _, _ = process.communicate()
            if process.returncode == 0 and wav_path.is_file() and wav_path.stat().st_size > 44:
                return wav_path
    except Cancelled:
        wav_path.unlink(missing_ok=True)
        raise
    except Exception:
        pass
    wav_path.unlink(missing_ok=True)
    return None


def _refine_segment_words(raw_words: list[dict], seg_start: float, seg_end: float,
                          start_offset: float, audio=None) -> list[dict]:
    """Normalize Whisper word timestamps, merge orphan punctuation, and trim dead-air tails."""
    words: list[dict] = []
    for raw in raw_words:
        tok = raw["w"].strip()
        if not tok:
            continue
        s = max(seg_start, min(seg_end, float(raw["s"])))
        e = max(s, min(seg_end, float(raw["e"])))
        # Merge standalone punctuation onto the preceding word to prevent orphan caption bubbles.
        if words and re.fullmatch(r"[,.;:!?…\"')\]}]+", tok):
            words[-1]["w"] += tok
            words[-1]["e"] = round(max(words[-1]["e"], e), 3)
            continue
        words.append({"w": tok, "s": round(s, 3), "e": round(e, 3)})

    # Collapse runaway Whisper stutter loops (>= 4 identical adjacent words).
    if len(words) >= 4:
        cleaned: list[dict] = []
        run = 0
        prev_norm = ""
        for w in words:
            norm = re.sub(r"[^\w]+", "", w["w"].lower())
            run = run + 1 if norm and norm == prev_norm else 1
            prev_norm = norm
            if run >= 4:
                cleaned[-1]["e"] = round(max(cleaned[-1]["e"], w["e"]), 3)
                continue
            cleaned.append(w)
        words = cleaned

    # When 16kHz PCM array has speech energy, trim silent tails from stretched words.
    if words and audio is not None and not isinstance(audio, str) and getattr(audio, "size", 0) > 1600:
        import numpy as np
        a0 = max(0, int((seg_start - start_offset) * 16000))
        b0 = min(len(audio), int((seg_end - start_offset) * 16000))
        seg_pcm = audio[a0:b0]
        if seg_pcm.size > 320:
            seg_rms = float(np.sqrt(np.mean(seg_pcm ** 2)))
            if seg_rms > 1e-4:
                hop = 160  # 10ms
                thresh = max(1e-4, seg_rms * 0.09)
                for w in words:
                    if w["e"] - w["s"] <= 0.42:
                        continue
                    ws = max(0, int((w["s"] - start_offset) * 16000))
                    we = min(len(audio), int((w["e"] - start_offset) * 16000))
                    if we - ws < hop * 4:
                        continue
                    n_frames = (we - ws) // hop
                    frames = audio[ws:ws + n_frames * hop].reshape(n_frames, hop)
                    rms = np.sqrt(np.mean(frames ** 2, axis=1))
                    active = np.flatnonzero(rms >= thresh)
                    if active.size:
                        new_s = max(w["s"], round(start_offset + (ws + int(active[0]) * hop) / 16000 - 0.04, 3))
                        new_e = min(w["e"], round(start_offset + (ws + int(active[-1] + 1) * hop) / 16000 + 0.05, 3))
                        if new_e - new_s >= 0.12:
                            w["s"], w["e"] = new_s, new_e

    # Enforce strict monotonic non-overlapping order within [seg_start, seg_end]
    # without squishing collapsed Whisper words into unreadable 20ms flashes.
    prev_e = seg_start
    for idx, w in enumerate(words):
        s = max(prev_e, w["s"])
        next_s = words[idx + 1]["s"] if idx + 1 < len(words) else seg_end
        cap = max(s, min(seg_end, next_s if next_s > s + 0.08 else seg_end))
        e = w["e"]
        if e - s < 0.08 and cap > s:
            e = min(cap, max(e, s + 0.14))
        elif e <= s:
            e = min(seg_end, round(s + 0.08, 3))
        w["s"] = round(min(s, seg_end), 3)
        w["e"] = round(min(max(e, w["s"]), seg_end), 3)
        prev_e = w["e"]
    return words


def transcribe(
    video: Path,
    out_path: Path | None,
    model_size: str = "small",
    device: str = "auto",
    compute_type: str = "int8",
    on_progress: Progress | None = None,
    cancel=None,
    *, start: float = 0, end: float | None = None,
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
    segments = None
    model = None
    temp_wav: Path | None = None
    try:
        if cancel is not None and cancel.is_set():
            raise Cancelled("transcription cancelled")
        pcm_audio = None
        if end is not None:
            import numpy as np
            # ponytail: one clip-range PCM buffer, bounded by source length; stream chunks if long clips need it.
            with child_process([ffmpeg(), "-v", "error", "-nostdin", "-ss", str(start), "-t", str(end - start), "-i", str(video),
                "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"], cancel,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW) as process:
                raw, errors = process.communicate()
                if process.returncode:
                    raise RuntimeError("Cannot decode clip audio: " + errors.decode(errors="replace")[-500:])
            pcm_audio = np.frombuffer(raw, dtype=np.float32).copy()
            audio_input = pcm_audio
        else:
            temp_wav = _extract_speech_wav(video, cancel)
            audio_input = str(temp_wav) if temp_wav is not None else str(video)
        model = WhisperModel(model_size, device=device, compute_type=compute_type)
        transcribe_kwargs: dict = {
            "word_timestamps": True,
            "vad_filter": True,
            "condition_on_previous_text": False,
        }
        if end is None and temp_wav is not None:
            transcribe_kwargs["beam_size"] = 5
            transcribe_kwargs["vad_parameters"] = {
                "threshold": 0.35,
                "min_speech_duration_ms": 120,
                "min_silence_duration_ms": 600,
                "speech_pad_ms": 250,
            }
        segments, info = model.transcribe(audio_input, **transcribe_kwargs)
        total = float(info.duration or 0)
        data: dict = {"language": info.language, "duration": total,
                      "model": model_size, "segments": []}
        for segment in segments:
            if cancel is not None and cancel.is_set():
                raise Cancelled("transcription cancelled")
            seg_start = round(float(segment.start) + start, 3)
            seg_end = round(float(segment.end) + start, 3)
            seg_text = segment.text.strip()
            no_speech = float(getattr(segment, "no_speech_prob", 0.0) or 0.0)
            avg_logp = float(getattr(segment, "avg_logprob", 0.0) or 0.0)
            if (no_speech > 0.85 and avg_logp < -1.1) or (_HALLUCINATION_RE.match(seg_text) and no_speech > 0.5):
                continue
            raw_words = [
                {"w": word.word.strip(), "s": round(float(word.start) + start, 3),
                 "e": round(float(word.end) + start, 3)}
                for word in (segment.words or []) if word.word.strip()
            ]
            words = _refine_segment_words(raw_words, seg_start, seg_end, start, pcm_audio)
            if words and len(words) < len(raw_words):
                seg_text = " ".join(w["w"] for w in words)
            data["segments"].append({
                "start": seg_start, "end": seg_end,
                "text": seg_text, "words": words,
            })
            if on_progress and total:
                on_progress(min(0.99, float(segment.end) / total), "transcribing")
        if cancel is not None and cancel.is_set():
            raise Cancelled("transcription cancelled")
    finally:
        if segments is not None:
            try:
                segments.close()
            except Exception:
                pass
        if temp_wav is not None:
            temp_wav.unlink(missing_ok=True)
        del segments
        del model
        trim_process_memory()

    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    if on_progress:
        on_progress(1.0, "transcript ready")
    return data


def transcribe_range(video, start, end, **kwargs):
    import math
    if not all(math.isfinite(v) for v in (start, end)) or not 0 <= start < end:
        raise ValueError("invalid transcription range")
    return transcribe(video, None, start=start, end=end, **kwargs)


def load_transcript(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_srt(content: str, language: str = "und") -> dict:
    segments = []
    dialog = 0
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
        token_labels = []
        current_label = None
        for line in text.splitlines():
            label = re.match(r"^\s*(?:\[([^\]]{1,40})\]|([A-Za-z][A-Za-z0-9 _-]{0,39}):)\s*", line)
            if label:
                name = label.group(1) or label.group(2)
                numbered = re.fullmatch(r"(?:speaker|pembicara)\s*([1-6])", name, re.I)
                current_label = int(numbered[1]) if numbered else name
            elif re.match(r"^\s*-\s+", line):
                dialog = dialog % 2 + 1
                current_label = dialog
            token_labels.extend([current_label] * len(line.split()))
        if end <= start or not tokens:
            continue
        length, elapsed, words = sum(map(len, tokens)), 0, []
        for index, token in enumerate(tokens):
            s = start + (end - start) * elapsed / length
            elapsed += len(token)
            words.append({"w": token, "s": round(s, 3), "e": round(start + (end - start) * elapsed / length, 3)})
            if token_labels[index] is not None:
                words[-1]["speaker"] = token_labels[index]
        segments.append({"start": start, "end": end, "text": text, "words": words})
    if not segments:
        raise ValueError("SRT has no valid cues")
    segments.sort(key=lambda s: s["start"])
    return {"model": "srt", "language": language, "duration": max(s["end"] for s in segments), "segments": segments}

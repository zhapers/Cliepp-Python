"""Local transcription with faster-whisper, cached as JSON."""

from __future__ import annotations

import json
import gc
import os
import re
import shutil
import subprocess
from pathlib import Path
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from typing import Callable
from urllib.parse import urlsplit

from . import storage
from .media import Cancelled, CREATE_NO_WINDOW, child_process
from .config import ffmpeg

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("MKL_NUM_THREADS", "4")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")

Progress = Callable[[float, str], None]

WHISPER_PRESETS: dict[str, dict] = {
    "low": {
        "id": "low",
        "title": "Low Quality",
        "subtitle": "Multibahasa Ringan · small",
        "model": "small",
        "repo_id": "Systran/faster-whisper-small",
        "url": "https://huggingface.co/Systran/faster-whisper-small",
        "size_mb": 486,
        "last_modified": "2023-11-23",
        "multilingual": True,
        "description": "Cepat & hemat RAM untuk spesifikasi standar (default saat ini).",
    },
    "medium": {
        "id": "medium",
        "title": "Medium Quality",
        "subtitle": "Multibahasa Terbaru · Turbo INT8",
        "model": "Zoont/faster-whisper-large-v3-turbo-int8-ct2",
        "repo_id": "Zoont/faster-whisper-large-v3-turbo-int8-ct2",
        "url": "https://huggingface.co/Zoont/faster-whisper-large-v3-turbo-int8-ct2",
        "size_mb": 818,
        "last_modified": "2025-01-31",
        "multilingual": True,
        "description": "Arsitektur large-v3-turbo INT8: 2x lebih ringan dari versi penuh, akurat untuk ID & multibahasa.",
    },
    "best": {
        "id": "best",
        "title": "Best Quality",
        "subtitle": "Multibahasa Maksimal · Large-v3 Turbo",
        "model": "deepdml/faster-whisper-large-v3-turbo-ct2",
        "repo_id": "deepdml/faster-whisper-large-v3-turbo-ct2",
        "url": "https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2",
        "size_mb": 1622,
        "last_modified": "2026-02-22",
        "multilingual": True,
        "description": "Konversi CTranslate2 terbaru (Feb 2026) dari openai/whisper-large-v3-turbo dengan akurasi maksimal.",
    },
}

_BUILTIN_MODELS = {
    "tiny.en": "Systran/faster-whisper-tiny.en",
    "tiny": "Systran/faster-whisper-tiny",
    "base.en": "Systran/faster-whisper-base.en",
    "base": "Systran/faster-whisper-base",
    "small.en": "Systran/faster-whisper-small.en",
    "small": "Systran/faster-whisper-small",
    "medium.en": "Systran/faster-whisper-medium.en",
    "medium": "Systran/faster-whisper-medium",
    "large-v1": "Systran/faster-whisper-large-v1",
    "large-v2": "Systran/faster-whisper-large-v2",
    "large-v3": "Systran/faster-whisper-large-v3",
    "large": "Systran/faster-whisper-large-v3",
    "distil-large-v2": "Systran/faster-distil-whisper-large-v2",
    "distil-medium.en": "Systran/faster-distil-whisper-medium.en",
    "distil-small.en": "Systran/faster-distil-whisper-small.en",
    "distil-large-v3": "Systran/faster-distil-whisper-large-v3",
    "distil-large-v3.5": "distil-whisper/distil-large-v3.5-ct2",
    "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    "turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
}

_PYTORCH_TO_CT2 = {
    "openai/whisper-large-v3-turbo": "deepdml/faster-whisper-large-v3-turbo-ct2",
    "openai/whisper-large-v3": "Systran/faster-whisper-large-v3",
    "openai/whisper-large-v2": "Systran/faster-whisper-large-v2",
    "openai/whisper-medium": "Systran/faster-whisper-medium",
    "openai/whisper-small": "Systran/faster-whisper-small",
    "openai/whisper-base": "Systran/faster-whisper-base",
    "openai/whisper-tiny": "Systran/faster-whisper-tiny",
    "distil-whisper/distil-large-v3.5": "distil-whisper/distil-large-v3.5-ct2",
}

_HF_REPO_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$")
_whisper_dl_lock = threading.Lock()

_HALLUCINATION_RE = re.compile(
    r"^(?:terima kasih(?:\s+telah|\s+sudah)?\s+menonton|jangan lupa subscribe|like comment subscribe|"
    r"thank(?:s| you)(?: for)? watching|subtitles? by|transcribed by|amara\.org|copyright.*)$",
    re.I,
)

_PYTORCH_TO_CT2_LOWER = {k.lower(): v for k, v in _PYTORCH_TO_CT2.items()}
_ALLOW_PATTERNS = [
    "config.json",
    "preprocessor_config.json",
    "model.bin",
    "tokenizer.json",
    "vocabulary.*",
]


def _hf_hub_cache_dir(cache_dir: str = "") -> Path:
    custom = (cache_dir or "").strip()
    if custom:
        return Path(custom)
    explicit = (os.environ.get("HF_HUB_CACHE") or "").strip()
    if explicit:
        return Path(explicit)
    hf_home = (os.environ.get("HF_HOME") or "").strip()
    if hf_home:
        return Path(hf_home) / "hub"
    return storage.whisper_models_dir()


def _builtin_models() -> dict[str, str]:
    try:
        import faster_whisper.utils as fw_utils
        if isinstance(getattr(fw_utils, "_MODELS", None), dict):
            return {**_BUILTIN_MODELS, **fw_utils._MODELS}
    except Exception:
        pass
    return dict(_BUILTIN_MODELS)


def parse_whisper_source(raw: str) -> str:
    """Normalize a preset id, shorthand, local folder, or HuggingFace URL to a Whisper model source."""
    value = (raw or "").strip()
    if not value or "\n" in value or "\r" in value:
        raise ValueError("Masukkan ID model atau URL HuggingFace yang valid.")
    lower = value.lower()
    if lower in WHISPER_PRESETS:
        return WHISPER_PRESETS[lower]["model"]
    if lower.startswith(("http://", "https://", "huggingface.co/", "www.huggingface.co/", "hf.co/")):
        url = value if "://" in value else f"https://{value}"
        parts = urlsplit(url)
        if parts.scheme not in {"http", "https"} or (parts.hostname or "").lower() not in {"huggingface.co", "www.huggingface.co", "hf.co"}:
            raise ValueError("URL kustom harus berasal dari domain huggingface.co.")
        segs = [seg for seg in parts.path.split("/") if seg]
        if len(segs) < 2:
            raise ValueError("URL HuggingFace harus mengarah ke repositori, contoh: https://huggingface.co/owner/repo")
        owner, repo = segs[0], segs[1].removesuffix(".git")
        if owner in {"models", "datasets", "spaces", "docs"}:
            raise ValueError("URL harus langsung mengarah ke repositori model (owner/repo).")
        candidate = f"{owner}/{repo}"
        if ".." in candidate or not _HF_REPO_RE.fullmatch(candidate):
            raise ValueError("Nama repositori HuggingFace tidak valid.")
        return candidate
    if value in _builtin_models():
        return value
    if _HF_REPO_RE.fullmatch(value) and ".." not in value:
        return value
    local = Path(value)
    if local.is_dir() and (local / "model.bin").is_file():
        return str(local)
    raise ValueError("Model Whisper tidak dikenali. Pilih preset, nama faster-whisper, atau URL HuggingFace (owner/repo).")


def whisper_repo_id(source: str) -> str:
    model_arg = parse_whisper_source(source)
    return _builtin_models().get(model_arg, model_arg)


def _dir_size_mb(path: Path) -> float:
    total = 0
    for item in path.rglob("*"):
        try:
            if item.is_file():
                total += item.stat().st_size
        except OSError:
            continue
    return round(total / 1_000_000, 1)


def whisper_cache_info(source: str, cache_dir: str = "") -> dict:
    try:
        model_arg = parse_whisper_source(source)
    except ValueError:
        return {"installed": False, "path": "", "disk_mb": 0.0}
    local = Path(model_arg)
    if local.is_dir() and (local / "model.bin").is_file():
        return {"installed": True, "path": str(local), "disk_mb": _dir_size_mb(local)}
    repo_id = whisper_repo_id(model_arg)
    if "/" not in repo_id:
        return {"installed": False, "path": "", "disk_mb": 0.0}
    hub_dir = _hf_hub_cache_dir(cache_dir)
    snap_path: Path | None = None
    try:
        import faster_whisper.utils as fw_utils
        resolved = Path(fw_utils.download_model(model_arg, local_files_only=True, cache_dir=str(hub_dir) if cache_dir.strip() else None))
        if (resolved / "model.bin").is_file():
            snap_path = resolved
    except Exception:
        pass
    if snap_path is None:
        snapshots = hub_dir / f"models--{repo_id.replace('/', '--')}" / "snapshots"
        if snapshots.is_dir():
            for cand in sorted(snapshots.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
                if (cand / "model.bin").is_file():
                    snap_path = cand
                    break
    if snap_path is not None:
        return {"installed": True, "path": str(snap_path), "disk_mb": _dir_size_mb(snap_path)}
    return {"installed": False, "path": "", "disk_mb": 0.0}


def _match_ct2_pattern(filename: str) -> bool:
    return filename in {"config.json", "preprocessor_config.json", "model.bin", "tokenizer.json"} or filename.startswith("vocabulary.")


def inspect_hf_whisper_repo(source: str, cache_dir: str = "") -> dict:
    """Validate a HuggingFace repo ID/URL for CTranslate2 faster-whisper compatibility."""
    model_arg = parse_whisper_source(source)
    repo_id = whisper_repo_id(model_arg)
    suggested = _PYTORCH_TO_CT2_LOWER.get(repo_id.lower(), "")
    cache = whisper_cache_info(model_arg, cache_dir)
    if Path(model_arg).is_dir():
        return {
            "source": model_arg, "repo_id": repo_id, "url": "", "compatible": True,
            "size_mb": cache["disk_mb"], "last_modified": "", "suggested_repo": "", "error": "",
            **cache,
        }
    api_url = f"https://huggingface.co/api/models/{repo_id}?blobs=true"
    req = urllib.request.Request(api_url, headers={"User-Agent": "Cliepp/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            meta = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as err:
        msg = f"Repositori HuggingFace '{repo_id}' tidak ditemukan (HTTP {err.code})." if err.code == 404 else f"Gagal memeriksa HuggingFace (HTTP {err.code})."
        return {
            "source": model_arg, "repo_id": repo_id, "url": f"https://huggingface.co/{repo_id}",
            "compatible": False, "size_mb": 0.0, "last_modified": "", "suggested_repo": suggested, "error": msg,
            **cache,
        }
    except (OSError, ValueError) as err:
        return {
            "source": model_arg, "repo_id": repo_id, "url": f"https://huggingface.co/{repo_id}",
            "compatible": False, "size_mb": 0.0, "last_modified": "", "suggested_repo": suggested,
            "error": f"Tidak bisa terhubung ke HuggingFace: {str(err)[:160]}",
            **cache,
        }
    siblings = meta.get("siblings") or []
    files = {s.get("rfilename", "") for s in siblings if isinstance(s, dict)}
    compatible = "model.bin" in files
    size_bytes = sum((s.get("size") or 0) for s in siblings if isinstance(s, dict) and _match_ct2_pattern(s.get("rfilename", "")))
    error = ""
    if not compatible:
        if suggested:
            error = f"Repo '{repo_id}' memakai format PyTorch (bukan CTranslate2 model.bin). Gunakan konversi CTranslate2: {suggested}"
        else:
            error = f"Repo '{repo_id}' tidak memiliki file model.bin (format CTranslate2 faster-whisper)."
    return {
        "source": model_arg,
        "repo_id": meta.get("id") or repo_id,
        "url": f"https://huggingface.co/{meta.get('id') or repo_id}",
        "compatible": compatible,
        "size_mb": round(size_bytes / 1_000_000, 1),
        "last_modified": (meta.get("lastModified") or "")[:10],
        "suggested_repo": suggested if not compatible else "",
        "error": error,
        **cache,
    }


def whisper_preset_for(source: str) -> str:
    raw = (source or "").strip()
    if raw.lower() in WHISPER_PRESETS:
        return raw.lower()
    repo = whisper_repo_id(raw) if raw else ""
    for key, item in WHISPER_PRESETS.items():
        if raw in {item["model"], item["repo_id"]} or repo == item["repo_id"]:
            return key
    return "custom"


def whisper_models_status(current_model: str, cache_dir: str = "") -> dict:
    try:
        active_source = parse_whisper_source(current_model or "small")
    except ValueError:
        active_source = (current_model or "small").strip() or "small"
    tier = whisper_preset_for(active_source)
    presets = []
    for key in ("low", "medium", "best"):
        item = WHISPER_PRESETS[key]
        cache = whisper_cache_info(item["model"], cache_dir)
        presets.append({**item, **cache, "active": tier == key})
    custom_source = active_source if tier == "custom" else ""
    custom_info = whisper_cache_info(custom_source, cache_dir) if custom_source else {"installed": False, "path": "", "disk_mb": 0.0}
    return {
        "current": active_source,
        "active_tier": tier,
        "cache_dir": (cache_dir or "").strip(),
        "effective_cache_dir": str(_hf_hub_cache_dir(cache_dir)),
        "custom_source": custom_source,
        "custom_info": custom_info,
        "presets": presets,
        "pytorch_aliases": dict(_PYTORCH_TO_CT2),
    }


def download_whisper_model(source: str, on_progress: Progress | None = None, cancel=None, *, cache_dir: str = "") -> dict:
    """Download a CTranslate2 Whisper model from HuggingFace Hub with cancellation and byte progress."""
    def check_cancel():
        if cancel is not None and cancel.is_set():
            raise Cancelled("unduhan model Whisper dibatalkan")

    check_cancel()
    model_arg = parse_whisper_source(source)
    repo_id = whisper_repo_id(model_arg)
    if Path(model_arg).is_dir():
        return {"model": model_arg, "repo_id": repo_id, **whisper_cache_info(model_arg, cache_dir)}

    while not _whisper_dl_lock.acquire(timeout=0.1):
        check_cancel()
    try:
        check_cancel()
        if on_progress:
            on_progress(0.02, f"Memeriksa {repo_id}...")
        info = inspect_hf_whisper_repo(model_arg, cache_dir)
        if info["error"] and not info["compatible"]:
            raise ValueError(info["error"])
        check_cancel()
        cache = whisper_cache_info(model_arg, cache_dir)
        if cache["installed"]:
            if on_progress:
                on_progress(1.0, f"{repo_id} sudah terpasang")
            return {"model": model_arg, "repo_id": repo_id, **cache}

        try:
            import huggingface_hub
            from faster_whisper.utils import disabled_tqdm
        except ImportError as error:
            raise RuntimeError("faster-whisper belum terpasang. Jalankan: pip install -r requirements.txt") from error

        effective_hub = _hf_hub_cache_dir(cache_dir)
        effective_hub.mkdir(parents=True, exist_ok=True)
        total_bytes = max(1, int((info.get("size_mb") or 500) * 1_000_000))
        state = {"done": 0}
        state_lock = threading.Lock()

        class _ProgressTqdm(disabled_tqdm):
            def __init__(self, *args, **kwargs):
                self._byte_bar = kwargs.get("unit") == "B"
                kwargs["disable"] = False
                super().__init__(*args, **kwargs)

            def display(self, *args, **kwargs):
                return

            def update(self, n=1):
                check_cancel()
                super().update(n)
                if not self._byte_bar or not n or not on_progress:
                    return
                with state_lock:
                    state["done"] += int(n)
                    done_mb = state["done"] / 1_000_000
                    tot_mb = total_bytes / 1_000_000
                    frac = min(0.98, 0.03 + 0.95 * (state["done"] / total_bytes))
                on_progress(frac, f"Mengunduh {repo_id} ({done_mb:.0f}/{tot_mb:.0f} MB)")

        if on_progress:
            on_progress(0.03, f"Mengunduh {repo_id}...")
        dl_kwargs: dict = {
            "allow_patterns": _ALLOW_PATTERNS,
            "tqdm_class": _ProgressTqdm,
            "cache_dir": str(effective_hub),
        }
        resolved = huggingface_hub.snapshot_download(repo_id, **dl_kwargs)
        check_cancel()
        if not (Path(resolved) / "model.bin").is_file():
            raise ValueError(f"Unduhan {repo_id} tidak lengkap: file model.bin tidak ditemukan.")
        final_cache = whisper_cache_info(model_arg, cache_dir)
        if on_progress:
            on_progress(1.0, f"{repo_id} siap digunakan")
        return {"model": model_arg, "repo_id": repo_id, **final_cache}
    finally:
        _whisper_dl_lock.release()


def delete_whisper_cache(source: str, cache_dir: str = "") -> dict:
    model_arg = parse_whisper_source(source)
    repo_id = whisper_repo_id(model_arg)
    if "/" not in repo_id:
        raise ValueError("Hanya cache model HuggingFace yang bisa dihapus.")
    cache_root = _hf_hub_cache_dir(cache_dir).resolve()
    target = (cache_root / f"models--{repo_id.replace('/', '--')}").resolve()
    if not target.is_relative_to(cache_root):
        raise ValueError("Lokasi cache tidak valid.")
    removed = False
    if target.is_dir():
        shutil.rmtree(target)
        removed = True
    return {"removed": removed, "repo_id": repo_id}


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
    asr_dir = storage.temp_subdir("asr")
    fd, tmp = tempfile.mkstemp(prefix="clipx_asr_", suffix=".wav", dir=str(asr_dir))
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
    *, start: float = 0, end: float | None = None, cache_dir: str | None = None,
) -> dict:
    if cancel is not None and cancel.is_set():
        raise Cancelled("transcription cancelled")
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise RuntimeError(
            "faster-whisper is not installed. Run: pip install -r requirements.txt"
        ) from error

    model_source = parse_whisper_source(model_size)
    if on_progress:
        on_progress(0.02, f"loading whisper model '{model_source}'")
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
        download_root = (cache_dir or "").strip() or (
            str(storage.whisper_models_dir())
            if not (os.environ.get("HF_HUB_CACHE") or "").strip() and not (os.environ.get("HF_HOME") or "").strip()
            else None
        )
        if download_root:
            Path(download_root).mkdir(parents=True, exist_ok=True)
        model = WhisperModel(model_source, device=device, compute_type=compute_type, download_root=download_root)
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
                      "model": model_source, "segments": []}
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

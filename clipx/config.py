"""Env/config loading and ffmpeg discovery."""

from __future__ import annotations

import os
import json
import math
import re
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = Path(os.environ.get("CLIPX_HOME") or Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "clipx")
ENV_FILE = (APP_DIR if getattr(sys, "frozen", False) else ROOT) / ".env"
BRANDING_DEFAULTS = {
    "watermark": {"enabled": False, "path": "", "x": 0.95, "y": 0.05, "scale": 0.18, "opacity": 0.85},
    "intro": {"enabled": False, "path": ""},
    "outro": {"enabled": False, "path": ""},
    "hook": {"enabled": False, "duration": 3.0, "font": "Arial", "size": 84,
             "color": "#FFFFFF", "box": "#000000", "box_opacity": 0.75, "shape": "box", "y": 0.22},
}


def _branding_field(field: str, value, default) -> bool:
    if field in {"enabled", "path"}:
        return isinstance(value, type(default))
    if field == "font":
        return isinstance(value, str) and 0 < len(value.strip()) <= 80 and not any(c in value for c in ",\r\n\\{}")
    if field in {"color", "box"}:
        return isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value) is not None
    if field == "shape":
        return isinstance(value, str) and value in {"box", "outline", "none"}
    low, high = {"scale": (.03, 1), "duration": (.5, 10), "size": (20, 200)}.get(field, (0, 1))
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def load_branding() -> dict:
    path = APP_DIR / "branding.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    result = {key: dict(defaults) for key, defaults in BRANDING_DEFAULTS.items()}
    for key, defaults in BRANDING_DEFAULTS.items():
        values = data.get(key)
        if not isinstance(values, dict):
            continue
        for field, default in defaults.items():
            value = values.get(field, default)
            if _branding_field(field, value, default):
                result[key][field] = value
    return result


def effective_branding(override: dict | None = None) -> dict:
    return {key: {**section, **(override or {}).get(key, {})}
            for key, section in load_branding().items()}


def validate_branding(data: dict, base: dict | None = None) -> None:
    if not isinstance(data, dict) or set(data) - BRANDING_DEFAULTS.keys():
        raise ValueError("unknown branding section")
    for key, values in data.items():
        if not isinstance(values, dict) or set(values) - BRANDING_DEFAULTS[key].keys():
            raise ValueError(f"invalid {key} settings")
        section = {**BRANDING_DEFAULTS[key], **(base or {}).get(key, {}), **values}
        if key == "hook":
            for field, default in BRANDING_DEFAULTS[key].items():
                if not _branding_field(field, section[field], default):
                    raise ValueError(f"invalid hook {field}")
            continue
        if not isinstance(section["enabled"], bool) or not isinstance(section["path"], str):
            raise ValueError(f"invalid {key} enabled/path")
        if key == "watermark":
            for field, low, high in (("x", 0, 1), ("y", 0, 1), ("scale", 0.03, 1), ("opacity", 0, 1)):
                value = section[field]
                if not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
                    raise ValueError(f"watermark {field} needs {low}..{high}")
        if section["path"]:
            path = Path(section["path"])
            suffixes = {".png", ".jpg", ".jpeg", ".webp"} if key == "watermark" else {
                ".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
            if not path.is_absolute() or path.suffix.lower() not in suffixes:
                raise ValueError(f"invalid {key} file path")
        if section["enabled"] and (not section["path"] or not Path(section["path"]).is_file()):
            raise ValueError(f"{key} file not found: {section['path']}")

PROVIDERS: dict[str, dict[str, str]] = {
    "anthropic": {
        "base_url": "https://api.anthropic.com/v1",
        "model": "claude-opus-5-5",
        "key_env": "ANTHROPIC_API_KEY",
    },
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "key_env": "OPENAI_API_KEY",
    },
    "gemini": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-2.5-flash",
        "key_env": "GEMINI_API_KEY",
    },
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "model": "llama-3.3-70b-versatile",
        "key_env": "GROQ_API_KEY",
    },
    "custom": {
        "base_url": "http://127.0.0.1:11434/v1",
        "model": "",
        "key_env": "LLM_API_KEY",
    },
}


def load_env(path: Path | None = None) -> None:
    """Load .env without overwriting variables already set in the environment."""
    path = ENV_FILE if path is None else Path(path)
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.startswith("export "):
            key = key[7:].strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def save_env(updates: dict[str, str], path: Path | None = None) -> None:
    """Update keys in .env in place (keep other lines) and in the live environment."""
    path = ENV_FILE if path is None else Path(path)
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    pending = dict(updates)
    for index, raw in enumerate(lines):
        key = raw.split("=", 1)[0].strip()
        if "=" in raw and not raw.lstrip().startswith("#") and key in pending:
            lines[index] = f"{key}={pending.pop(key)}"
    lines += [f"{key}={value}" for key, value in pending.items()]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.environ.update(updates)


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass
class Settings:
    provider: str = "openai"
    base_url: str = PROVIDERS["openai"]["base_url"]
    model: str = PROVIDERS["openai"]["model"]
    api_key: str = ""
    min_seconds: float = 30.0
    max_seconds: float = 90.0
    clip_count: int = 5
    whisper_model: str = "small"
    whisper_device: str = "cpu"
    whisper_compute: str = "int8"
    reframe: str = "blur"
    title_language: str = ""
    fallback_models: list[str] = field(default_factory=list)
    fallback_mode: str = "manual"
    output_dir: str = ""

    def clamp(self) -> None:
        self.fallback_models = list(dict.fromkeys(model.strip() for model in self.fallback_models
            if isinstance(model, str) and model.strip() and model.strip() != self.model))[:10]
        if self.fallback_mode not in {"manual", "auto"}:
            self.fallback_mode = "manual"
        self.min_seconds = max(5, min(self.min_seconds, 600))
        self.max_seconds = max(self.min_seconds, min(self.max_seconds, 600))

    @property
    def has_llm(self) -> bool:
        return bool(self.api_key) or "127.0.0.1" in self.base_url or "localhost" in self.base_url


def load_settings(
    provider: str | None = None,
    base_url: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
) -> Settings:
    load_env()
    name = (provider or os.environ.get("LLM_PROVIDER") or "openai").lower()
    preset = PROVIDERS.get(name, PROVIDERS["custom"])
    key = (
        api_key
        or os.environ.get("LLM_API_KEY")
        or os.environ.get(preset["key_env"], "")
        or (os.environ.get("OPENAI_API_KEY", "") if name == "custom" else "")
    )
    settings = Settings(
        provider=name,
        base_url=base_url or os.environ.get("LLM_BASE_URL") or preset["base_url"],
        model=model or os.environ.get("LLM_MODEL") or preset["model"],
        api_key=key,
        min_seconds=_env_float("CLIP_MIN_SECONDS", 30.0),
        max_seconds=_env_float("CLIP_MAX_SECONDS", 90.0),
        clip_count=_env_int("CLIP_COUNT", 5),
        whisper_model=os.environ.get("WHISPER_MODEL", "small"),
        whisper_device=os.environ.get("WHISPER_DEVICE", "cpu"),
        whisper_compute=os.environ.get("WHISPER_COMPUTE", "int8"),
        reframe=os.environ.get("REFRAME", "blur"),
        title_language=os.environ.get("TITLE_LANGUAGE", ""),
        fallback_models=os.environ.get("LLM_FALLBACK_MODELS", "").split(","),
        fallback_mode=os.environ.get("LLM_FALLBACK_MODE", "manual"),
        output_dir=os.environ.get("CLIPX_OUTPUT_DIR", ""),
    )
    settings.clamp()
    return settings


_FFMPEG: str | None = None


def _bundled(name: str) -> str | None:
    if getattr(sys, "frozen", False):
        roots = [Path(sys.executable).parent]
        if getattr(sys, "_MEIPASS", None):
            roots.append(Path(sys._MEIPASS))
        for root in roots:
            for filename in (name + ".exe", name):
                candidate = root / "ffmpeg" / filename
                if candidate.is_file():
                    return str(candidate)
    return None


def find_ffmpeg() -> str | None:
    """PATH first, then the usual winget install location."""
    global _FFMPEG
    if _FFMPEG:
        return _FFMPEG
    env = os.environ.get("FFMPEG")
    if env and Path(env).exists():
        _FFMPEG = env
        return env
    found = _bundled("ffmpeg") or shutil.which("ffmpeg")
    if found:
        _FFMPEG = found
        return found
    local = os.environ.get("LOCALAPPDATA")
    if local:
        packages = Path(local) / "Microsoft" / "WinGet" / "Packages"
        for exe in sorted(packages.glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe"), reverse=True):
            _FFMPEG = str(exe)
            return _FFMPEG
    return None


def ffmpeg() -> str:
    exe = find_ffmpeg()
    if not exe:
        raise RuntimeError(
            "ffmpeg not found. Install it with:\n"
            "  winget install Gyan.FFmpeg\n"
            "or set FFMPEG to the full path of ffmpeg.exe."
        )
    return exe


def ffprobe() -> str:
    exe = Path(ffmpeg())
    sibling = exe.with_name("ffprobe.exe" if exe.suffix.lower() == ".exe" else "ffprobe")
    if sibling.exists():
        return str(sibling)
    found = _bundled("ffprobe") or shutil.which("ffprobe")
    if found:
        return found
    raise RuntimeError(f"ffprobe not found next to {exe}")

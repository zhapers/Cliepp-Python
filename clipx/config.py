"""Env/config loading and ffmpeg discovery."""

from __future__ import annotations

import os
import json
import math
import re
import shutil
import sys
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _resolve_app_dir() -> Path:
    if os.environ.get("CLIPX_HOME"):
        return Path(os.environ["CLIPX_HOME"])
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        if (exe_dir / "portable.txt").is_file() or (exe_dir / "data").is_dir():
            return exe_dir / "data"
    return Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "clipx"


APP_DIR = _resolve_app_dir()
_DEFAULT_APP_DIR = APP_DIR
ENV_FILE = (APP_DIR if getattr(sys, "frozen", False) else ROOT) / ".env"
if getattr(sys, "frozen", False) and (Path(sys.executable).resolve().parent / "portable.txt").is_file():
    APP_DIR.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("HF_HOME", str(APP_DIR / "cache" / "hf"))
BRANDING_DEFAULTS = {
    "watermark": {"enabled": False, "path": "", "x": 0.95, "y": 0.05, "scale": 0.18, "opacity": 0.85},
    "intro": {"enabled": False, "path": ""},
    "outro": {"enabled": False, "path": "", "transition": "cut", "transition_duration": .75, "hex": False,
              "cta": {"enabled": False, "x": .5, "y": .7}, "click_at": None,
              "generate": {"enabled": False, "channel": "", "cta_text": "Ikuti channel"}},
    "seam_handle": {"enabled": False, "text": "", "y": None, "size": 56, "color": "#FFD166", "outline": "#100F0E"},
    "bottom_banner": {"enabled": False, "path": "", "y": .76, "width": .75},
    "sfx": {"hook": {"enabled": False, "path": ""}, "transition": {"enabled": False, "path": ""},
            "click": {"enabled": False, "path": ""}, "main_gain": 1.0, "sfx_gain": 1.0},
    "hook": {"enabled": False, "duration": 3.0, "font": "Arial", "size": 84,
             "color": "#FFFFFF", "box": "#000000", "box_opacity": 0.75, "shape": "box", "y": 0.22,
              "line_spacing": 0, "letter_spacing": 0, "padding": 0.08, "align": "center", "radius": 0, "tilt": 0,
              "animation": "none", "micro_zoom": False},
}

# Geometry uses the existing layout/split/face compositor. Rectangles are normalized.
_FULL = {"x": 0, "y": 0, "w": 1, "h": 1}
_FACECAM = {"x": .7, "y": 0, "w": .3, "h": .3}
DEFAULT_CLIP_CROP = {
    "mode": "split",
    "keyframes": [],
    "split": {
        "ratio": 0.35,
        "swap": False,
        "a": {"x": 0.72, "y": 0.69, "w": 0.28, "h": 0.31},
        "b": {"x": 0.28, "y": 0.0, "w": 0.44, "h": 1.0},
    },
}


def default_clip_crop() -> dict:
    """Return an isolated copy of the default split layout crop for new clips."""
    return deepcopy(DEFAULT_CLIP_CROP)
def _pane(role, src, x, y, w, h, *, shape="rect", **extra):
    return {"label": role, "src": dict(src), "dst": dict(x=x, y=y, w=w, h=h), "shape": shape, **extra}


def _template(tid, name, description, panes=None, *, mode="layout", seam=.5, anchor=.7, category="general",
              bg="blur", color="#101014", gap=0, radius=0, border=0, border_color="#ffffff", motion="none", **extra):
    crop = {"mode": mode, "keyframes": [], "zoom": 1, "y": .5, "template": tid, **extra}
    if panes:
        crop["layout"] = {"template": tid, "bg": bg, "color": color, "gap": gap,
                          "radius": radius, "border": border, "border_color": border_color,
                          "motion": motion, "panes": panes}
    zones = ([{"role": bg, **_FULL}] if panes else []) + [
        {"role": p["label"], "shape": p.get("shape", "rect"), **p["dst"]} for p in panes or []]
    if not panes:
        zones = ([{"role": "facecam", "shape": "rect", "x": 0, "y": 0, "w": 1, "h": .5},
                  {"role": "gameplay", "shape": "rect", "x": 0, "y": .5, "w": 1, "h": .5}] if mode == "split" else
                 [{"role": "facecam", "shape": "rect", **_FULL}])
    return dict(id=tid, name=name, description=description, category=category, kind=mode, crop=crop,
                preview={"zones": zones, "seam_y": seam, "caption_y": anchor})


LAYOUT_TEMPLATES = {item["id"]: item for item in (
    # Gaming & Streamer
    _template("streamer_stack", "Streamer Stack", "Facecam atas, gameplay utuh, latar blur.", [
        _pane("facecam", _FACECAM, 0, 0, 1, .35),
        _pane("gameplay", _FULL, 0, .35, 1, .31640625, fit="contain")], seam=.345, category="gaming"),
    _template("reverse_stack", "Tumpuk Balik", "Gameplay atas, facecam besar di bawah.", [
        _pane("gameplay", _FULL, 0, 0, 1, .31640625, fit="contain"),
        _pane("facecam", _FACECAM, 0, .33, 1, .67)], seam=.33, anchor=.6, category="gaming"),
    _template("cinema_pip", "Sinema + PiP", "Gameplay utuh dengan facecam mengambang.", [
        _pane("gameplay", _FULL, 0, .34, 1, .31640625, fit="contain"),
        _pane("facecam", _FACECAM, .62, .12, .32, .19, radius=48)], seam=.32, category="gaming"),
    _template("gamer_bubble", "Gamer Balon", "Gameplay penuh dengan kamera bulat di sudut.", [
        _pane("gameplay", _FULL, 0, 0, 1, 1),
        _pane("facecam", _FACECAM, .62, .06, .33, .19, shape="circle")],
        seam=None, anchor=.72, border=4, border_color="#F5C451", category="gaming"),
    _template("squad_grid4", "Kisi 4 Squad", "Empat kamera mabar / kolaborasi 2x2.", [
        _pane("p1", {"x": 0, "y": 0, "w": .5, "h": .5}, 0, 0, .5, .5),
        _pane("p2", {"x": .5, "y": 0, "w": .5, "h": .5}, .5, 0, .5, .5),
        _pane("p3", {"x": 0, "y": .5, "w": .5, "h": .5}, 0, .5, .5, .5),
        _pane("p4", {"x": .5, "y": .5, "w": .5, "h": .5}, .5, .5, .5, .5)],
        bg="black", gap=10, radius=18, seam=.5, anchor=.5, category="gaming"),
    # Podcast & Interview
    _template("podcast_grid", "Podcast 2 Orang", "Dua pembicara dalam panel atas dan bawah.", [
        _pane("speaker1", {"x": 0, "y": 0, "w": .5, "h": 1}, 0, 0, 1, .5),
        _pane("speaker2", {"x": .5, "y": 0, "w": .5, "h": 1}, 0, .5, 1, .5)], category="podcast"),
    _template("podcast_cards", "Kartu Podcast", "Dua kartu pembicara membulat dengan latar blur gelap.", [
        _pane("speaker1", {"x": 0, "y": 0, "w": .5, "h": 1}, .05, .06, .9, .4),
        _pane("speaker2", {"x": .5, "y": 0, "w": .5, "h": 1}, .05, .5, .9, .4)],
        bg="blur_dark", radius=32, seam=.48, anchor=.48, category="podcast"),
    _template("podcast_trio", "Podcast 3 Orang", "Dua host di atas, satu tamu lebar di bawah.", [
        _pane("speaker1", {"x": 0, "y": .05, "w": .36, "h": .9}, .03, .06, .455, .41),
        _pane("speaker2", {"x": .64, "y": .05, "w": .36, "h": .9}, .515, .06, .455, .41),
        _pane("speaker3", {"x": .25, "y": .05, "w": .5, "h": .9}, .03, .5, .94, .43)],
        bg="blur_dark", radius=24, seam=.485, anchor=.76, category="podcast"),
    _template("podcast_duo_broll", "Host + B-Roll", "Dua pembicara di atas dengan B-roll penuh di bawah.", [
        _pane("speaker1", {"x": 0, "y": 0, "w": .5, "h": 1}, 0, 0, .5, .42),
        _pane("speaker2", {"x": .5, "y": 0, "w": .5, "h": 1}, .5, 0, .5, .42),
        _pane("broll", _FULL, 0, .43, 1, .57)],
        bg="black", seam=.425, anchor=.72, category="podcast"),
    # K-Pop & Music Promotion
    _template("music_vinyl", "Promo Musik", "Kartu video musik di tengah dengan denyut halus & latar gelap.", [
        _pane("mv", {"x": .18, "y": 0, "w": .64, "h": 1}, .09, .11, .82, .46, radius=44)],
        bg="blur_dark", motion="pulse", seam=.58, anchor=.72, category="kpop_music"),
    _template("music_lyric_card", "Kartu Lirik 16:9", "Frame MV utuh di atas untuk promo lirik & terjemahan bawah.", [
        _pane("mv", _FULL, .05, .15, .9, .34, fit="contain", radius=28)],
        bg="blur_dark", motion="zoom_in", seam=.5, anchor=.68, category="kpop_music"),
    _template("kpop_triptych", "K-Pop 3 Panel", "Tiga panel panggung berjajar vertikal dengan gerak beat.", [
        _pane("stage1", {"x": 0, "y": 0, "w": .55, "h": 1}, .04, .04, .92, .29),
        _pane("stage2", {"x": .22, "y": 0, "w": .56, "h": 1}, .04, .355, .92, .29),
        _pane("stage3", {"x": .45, "y": 0, "w": .55, "h": 1}, .04, .67, .92, .29)],
        bg="black", radius=16, motion="pulse", seam=.66, anchor=.5, category="kpop_music"),
    _template("kpop_fancam_focus", "Fancam Fokus", "Potret vertikal penuh fokus panggung dengan denyut beat.", [
        _pane("facecam", {"x": .22, "y": 0, "w": .56, "h": 1}, 0, 0, 1, 1)],
        bg="black", motion="pulse", seam=None, anchor=.74, category="kpop_music"),
    # Motion & Cinematic
    _template("cinema_letterbox", "Sinema Letterbox", "Layar lebar sinematik di tengah dengan bar hitam atas bawah.", [
        _pane("cinema", _FULL, 0, .28, 1, .44, fit="contain")],
        bg="black", seam=.73, anchor=.78, category="motion"),
    _template("motion_kenburns", "Motion Zoom", "Zoom in halus bertenaga untuk klip motion & b-roll.", [
        _pane("cinema", _FULL, 0, 0, 1, 1)],
        bg="black", motion="zoom_in", seam=None, anchor=.72, category="motion"),
    _template("motion_pan_sweep", "Motion Geser", "Kamera menggeser mulus melintasi adegan lanskap.", [
        _pane("cinema", _FULL, 0, 0, 1, 1)],
        bg="black", motion="pan_right", seam=None, anchor=.72, category="motion"),
    # General / Reaction
    _template("reaction_split", "Reaksi / Tutorial", "Video utama di atas, kartu reaksi/komentator di bawah.", [
        _pane("gameplay", _FULL, 0, .04, 1, .45, fit="contain"),
        _pane("facecam", _FACECAM, .06, .52, .88, .42, radius=28)],
        bg="blur_dark", seam=.505, anchor=.5, category="general"),
    _template("dual_split", "Bagi Dua 50:50", "Dua panel sama tinggi.", mode="split",
              split={"ratio": .5, "swap": False, "a": _FACECAM.copy(), "b": _FULL.copy()}, category="general"),
    _template("full_vertical", "Vertikal Penuh", "Vertikal penuh mengikuti wajah.", mode="face", seam=None, category="general"),
)}

def resolve_layout_template(tid: str) -> dict:
    if not isinstance(tid, str) or tid not in LAYOUT_TEMPLATES:
        raise ValueError("unknown layout template")
    return deepcopy(LAYOUT_TEMPLATES[tid])

# One registry for the API, editor and Settings. Empty overrides disable an action.
SHORTCUTS = {
    "save": {"label": "Save project", "default": ["Ctrl+S"]},
    "undo": {"label": "Undo", "default": ["Ctrl+Z"]},
    "redo": {"label": "Redo", "default": ["Ctrl+Y", "Ctrl+Shift+Z"]},
    "split": {"label": "Split at playhead", "default": ["S"]},
    "delete": {"label": "Delete selection", "default": ["Delete", "Backspace"]},
    "select_all": {"label": "Select all captions", "default": ["Ctrl+A"]},
    "fullscreen": {"label": "Toggle fullscreen", "default": ["F"]},
    "frame_prev": {"label": "Previous frame", "default": ["Comma"]},
    "frame_next": {"label": "Next frame", "default": ["Period"]},
    "seek_start": {"label": "Go to start", "default": ["Home"]},
    "seek_end": {"label": "Go to end", "default": ["End"]},
    "play": {"label": "Play / pause", "default": ["Space"]},
}
KEY_COMBO = re.compile(r"(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Delete|Backspace|Home|End|PageUp|PageDown|Insert|Comma|Period|Slash|Backslash|Semicolon|Quote|BracketLeft|BracketRight|Minus|Equal|Backquote)")


def validate_keybindings(data) -> None:
    if not isinstance(data, dict) or set(data) - SHORTCUTS.keys():
        raise ValueError("unknown keyboard action")
    for combo in data.values():
        if not isinstance(combo, str) or len(combo) > 40 or combo and not KEY_COMBO.fullmatch(combo):
            raise ValueError("invalid keyboard combination")
    used = set()
    for action, info in SHORTCUTS.items():
        for combo in [data[action]] if action in data else info["default"]:
            if combo and combo in used:
                raise ValueError(f"keyboard combination already used: {combo}")
            if combo:
                used.add(combo)


def load_keybindings() -> dict:
    try:
        data = json.loads((APP_DIR / "keyboard.json").read_text(encoding="utf-8"))
        validate_keybindings(data)
        return data
    except (OSError, ValueError, UnicodeError):
        return {}


EDITOR_DEFAULTS = {
    "autosave_enabled": True,
    "autosave_mode": "changes",  # "changes" | "interval"
    "autosave_changes": 1,       # 1..100
    "autosave_minutes": 2,       # 1..60
    "undo_limit": 100,           # 10..2000
}


def validate_editor_prefs(data) -> dict:
    if not isinstance(data, dict) or set(data) - EDITOR_DEFAULTS.keys():
        raise ValueError("unknown editor preference")
    merged = {**EDITOR_DEFAULTS, **data}
    if not isinstance(merged["autosave_enabled"], bool):
        raise ValueError("autosave_enabled must be boolean")
    if merged["autosave_mode"] not in {"changes", "interval"}:
        raise ValueError("autosave_mode must be 'changes' or 'interval'")
    for key, low, high in (
        ("autosave_changes", 1, 100),
        ("autosave_minutes", 1, 60),
        ("undo_limit", 10, 2000),
    ):
        value = merged[key]
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise ValueError(f"{key} must be an integer between {low} and {high}")
    return merged


def load_editor_prefs() -> dict:
    try:
        data = json.loads((APP_DIR / "editor.json").read_text(encoding="utf-8"))
        return validate_editor_prefs(data)
    except (OSError, ValueError, UnicodeError):
        return dict(EDITOR_DEFAULTS)


def _branding_field(field: str, value, default) -> bool:
    if field in {"enabled", "path", "hex", "micro_zoom"}:
        return isinstance(value, type(default))
    if field in {"text", "channel", "cta_text"}:
        return isinstance(value, str) and len(value) <= 200
    if field == "y" and default is None and value is None:
        return True
    if field == "animation":
        return value in ("none", "slam", "bounce", "pop", "slide_up", "slide_down", "blur_in", "shake")
    if field == "transition":
        return value in ("cut", "dissolve")
    if field == "click_at":
        return value is None or type(value) in (int, float) and math.isfinite(value) and value >= 0
    if field == "font":
        return isinstance(value, str) and 0 < len(value.strip()) <= 80 and not any(c in value for c in ",\r\n\\{}")
    if field in {"color", "box", "outline"}:
        return isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value) is not None
    if field == "shape":
        return isinstance(value, str) and value in {"box", "block", "outline", "none", "sticker", "banner", "bubble", "marker", "pill"}
    if field == "align":
        return isinstance(value, str) and value in {"left", "center", "right"}
    low, high = {"scale": (.03, 1), "duration": (.5, 10), "size": (20, 200),
                 "line_spacing": (0, 100), "letter_spacing": (0, 30), "padding": (0, .5), "tilt": (-15, 15),
                  "transition_duration": (.05, 5), "main_gain": (0, 2), "sfx_gain": (0, 2), "width": (.03, .75)}.get(field, (0, 1))
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def load_branding() -> dict:
    path = APP_DIR / "branding.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    result = deepcopy(BRANDING_DEFAULTS)
    def clean(defaults, values):
        for field, default in defaults.items():
            value = values.get(field, default)
            if isinstance(default, dict):
                if isinstance(value, dict):
                    clean(default, value)
            elif _branding_field(field, value, default):
                defaults[field] = value
    for key, defaults in BRANDING_DEFAULTS.items():
        values = data.get(key)
        if not isinstance(values, dict):
            continue
        clean(result[key], values)
    return result


def effective_branding(override: dict | None = None) -> dict:
    return merge_branding(load_branding(), override or {})


def merge_branding(base: dict, patch: dict) -> dict:
    result = deepcopy(base)
    for key, value in patch.items():
        previous = result.get(key)
        result[key] = merge_branding(previous if isinstance(previous, dict) else {}, value) if isinstance(value, dict) else value
    return result


def validate_branding(data: dict, base: dict | None = None) -> None:
    if not isinstance(data, dict) or set(data) - BRANDING_DEFAULTS.keys():
        raise ValueError("unknown branding section")
    for key, values in data.items():
        if not isinstance(values, dict) or set(values) - BRANDING_DEFAULTS[key].keys():
            raise ValueError(f"invalid {key} settings")
        section = merge_branding(merge_branding(BRANDING_DEFAULTS[key], (base or {}).get(key, {})), values)
        if key == "sfx":
            from .media import has_audio
            for field in ("main_gain", "sfx_gain"):
                if not _branding_field(field, section[field], 1.0):
                    raise ValueError(f"{field} needs 0..2")
            for name in ("hook", "transition", "click"):
                item = section[name]
                if (not isinstance(item, dict) or set(item) != {"enabled", "path"} or
                        not isinstance(item["enabled"], bool) or not isinstance(item["path"], str)):
                    raise ValueError(f"invalid {name} sound settings")
                if item["path"] and not Path(item["path"]).is_absolute():
                    raise ValueError(f"invalid {name} sound file path")
                if item["enabled"]:
                    if not item["path"] or not Path(item["path"]).is_file():
                        raise ValueError(f"{name} sound file not found: {item['path']}")
                    try:
                        audio = has_audio(Path(item["path"]))
                    except RuntimeError:
                        audio = False
                    if not audio:
                        raise ValueError(f"{name} sound file has no audio: {item['path']}")
            continue
        if key == "outro":
            generated = section["generate"]
            if (not isinstance(generated, dict) or set(generated) != {"enabled", "channel", "cta_text"} or
                    any(not _branding_field(k, generated[k], v) for k, v in BRANDING_DEFAULTS[key]["generate"].items())):
                raise ValueError("invalid outro generate")
            for field in ("transition", "transition_duration", "hex", "click_at"):
                if not _branding_field(field, section[field], BRANDING_DEFAULTS[key][field]):
                    raise ValueError(f"invalid outro {field}")
            cta = section["cta"]
            if (not isinstance(cta, dict) or set(cta) != {"enabled", "x", "y"} or
                    any(not _branding_field(k, cta[k], v) for k, v in BRANDING_DEFAULTS[key]["cta"].items())):
                raise ValueError("invalid outro cta")
        if key in {"hook", "seam_handle", "bottom_banner"}:
            for field, default in BRANDING_DEFAULTS[key].items():
                if not _branding_field(field, section[field], default):
                    raise ValueError(f"invalid {key} {field}")
            if key != "bottom_banner":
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
            suffixes = {".png"} if key == "bottom_banner" else {".png", ".jpg", ".jpeg", ".webp"} if key == "watermark" else {
                ".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
            if key == "outro":
                suffixes |= {".png", ".jpg", ".jpeg", ".webp"}
            if not path.is_absolute() or path.suffix.lower() not in suffixes:
                raise ValueError(f"invalid {key} file path")
        if key == "outro" and section["generate"]["enabled"] and not section["path"]:
            continue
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
    whisper_dir: str = ""
    reframe: str = "blur"
    title_language: str = ""
    fallback_models: list[str] = field(default_factory=list)
    fallback_mode: str = "manual"
    output_dir: str = ""

    def clamp(self) -> None:
        self.whisper_model = (self.whisper_model or "").strip() or "small"
        self.whisper_dir = (self.whisper_dir or "").strip()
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
        whisper_dir=os.environ.get("WHISPER_DIR", ""),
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

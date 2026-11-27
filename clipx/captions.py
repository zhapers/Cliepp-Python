"""Word-by-word burned captions, written as an ASS subtitle file."""

from __future__ import annotations

from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import struct
from functools import lru_cache


DEFAULT_STYLE = {
    "font": "Arial Black", "size": 88, "color": "#FFFFFF", "active_color": "#FFD700",
    "outline_color": "#101418", "outline": 7, "shadow": 2, "bold": True,
    "uppercase": False, "x": 0.5, "position": 0.78, "max_words": 3, "animation": "pop", "words": {},
}
FONTS = {
    "Arial Black": "ariblk.ttf", "Impact": "impact.ttf", "Segoe UI Black": "seguibl.ttf",
    "Bahnschrift": "bahnschrift.ttf", "Verdana": "verdana.ttf", "Trebuchet MS": "trebuc.ttf",
    "Georgia": "georgia.ttf", "Comic Sans MS": "comic.ttf",
}


@lru_cache(maxsize=2048)
def _font_names(path: str, mtime: int) -> tuple[str, ...]:
    """Read family names from SFNT/TTC name tables, preferring typographic names."""
    names = set()
    try:
        with open(path, "rb") as font:
            head = font.read(12)
            offsets = [0]
            if head[:4] == b"ttcf":
                count = min(struct.unpack_from(">I", head, 8)[0], 256)
                offsets = struct.unpack(f">{count}I", font.read(count * 4))
            for offset in offsets:
                font.seek(offset)
                head = font.read(12)
                count = min(struct.unpack_from(">H", head, 4)[0], 256)
                records = font.read(count * 16)
                for i in range(count):
                    tag, _, table_offset, length = struct.unpack_from(">4sIII", records, i * 16)
                    if tag != b"name" or length > 4_000_000:
                        continue
                    font.seek(table_offset)
                    table = font.read(length)
                    _, total, strings = struct.unpack_from(">HHH", table)
                    choices = []
                    for j in range(min(total, 8192)):
                        platform, encoding, language, name_id, size, start = struct.unpack_from(">6H", table, 6 + j * 12)
                        if name_id not in {1, 16}:
                            continue
                        raw = table[strings + start:strings + start + size]
                        text = raw.decode("utf-16-be" if platform in {0, 3} else "mac_roman", "replace").strip("\x00 ")
                        if text:
                            choices.append((name_id == 16, language == 0x409, text))
                    if choices:
                        names.add(max(choices)[2])
                    break
    except (OSError, ValueError, struct.error):
        pass
    return tuple(sorted(names))


def _installed_fonts() -> dict[str, list[Path]]:
    import winreg
    roots = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts",
             Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Microsoft/Windows/Fonts"]
    paths = set()
    key_name = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts"
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, key_name) as key:
                for index in range(winreg.QueryInfoKey(key)[1]):
                    _, value, _ = winreg.EnumValue(key, index)
                    if not isinstance(value, str):
                        continue
                    path = Path(os.path.expandvars(value))
                    for candidate in [path] if path.is_absolute() else [root / path for root in roots]:
                        if candidate.suffix.lower() in {".ttf", ".otf", ".ttc"} and candidate.is_file():
                            paths.add(candidate)
        except OSError:
            continue
    families = {}
    for path in paths:
        try:
            names = _font_names(str(path), path.stat().st_mtime_ns)
        except OSError:
            continue
        for name in names:
            families.setdefault(name, []).append(path)
    return families


def available_fonts() -> list[str]:
    return sorted(_installed_fonts(), key=str.casefold)


def font_files(families: list[str]) -> list[Path]:
    installed = {name.casefold(): paths for name, paths in _installed_fonts().items()}
    return sorted({path for name in families for path in installed.get(name.casefold(), [])})


def _colour(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise ValueError("caption colours need #RRGGBB")
    return f"&H{value[5:7]}{value[3:5]}{value[1:3]}&".upper()


def _number(value, low: float, high: float) -> float:
    value = float(value)
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"caption value needs {low}..{high}")
    return value


def _style(style: dict | None) -> dict:
    result = {**DEFAULT_STYLE, **(style or {})}
    if not isinstance(result["font"], str) or any(c in result["font"] for c in ",\r\n\\{}"):
        raise ValueError("invalid caption font")
    for key in ("color", "active_color", "outline_color"):
        _colour(result[key])
    for key in ("x", "position"):
        value = float(result[key])
        if not math.isfinite(value):
            raise ValueError(f"caption {key} must be finite")
        result[key] = max(0, min(1, value))
    for key, lo, hi in (("size", 1, 500), ("outline", 0, 50), ("shadow", 0, 50),
                        ("position", 0, 1), ("max_words", 1, 6)):
        result[key] = _number(result[key], lo, hi)
    if result["animation"] not in {"none", "pop", "fade", "rise", "zoom", "type"}:
        raise ValueError("unknown caption animation")
    if not isinstance(result["words"], dict):
        raise ValueError("caption words overrides need a dict")
    return result

ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: {w}
PlayResY: {h}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,{font},{size},{color},{color},{outline_color},&HA0000000,{bold},0,0,0,100,100,0,0,1,{outline},{shadow},5,{margin},{margin},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def ass_time(seconds: float) -> str:
    seconds = max(0.0, seconds)
    hours = int(seconds // 3600)
    minutes = int(seconds % 3600 // 60)
    secs = seconds % 60
    return f"{hours}:{minutes:02d}:{secs:05.2f}"


def _escape(text: str) -> str:
    return text.replace("\\", "").replace("{", "(").replace("}", ")").replace("\n", " ").strip()


@dataclass
class CaptionEvent:
    start: float
    end: float
    text: str


def chunk_words(
    words: list[dict],
    max_words: int = 3,
    max_gap: float = 0.7,
    max_span: float = 2.6,
) -> list[list[dict]]:
    chunks: list[list[dict]] = []
    current: list[dict] = []
    for word in words:
        if current:
            gaps = word["s"] - current[-1]["e"]
            span = word["e"] - current[0]["s"]
            if len(current) >= max_words or gaps > max_gap or span > max_span:
                chunks.append(current)
                current = []
        current.append(word)
    if current:
        chunks.append(current)
    return chunks


def caption_events(
    words: list[dict],
    clip_start: float,
    clip_end: float,
    style: dict | None = None,
    size: tuple[int, int] = (1080, 1920),
) -> list[CaptionEvent]:
    """Timeline relative to the clip, one event per spoken word."""
    style = _style(style)
    w, h = size
    font_size = style["size"] * h / 1920
    x, y = w * style["x"], h * style["position"]
    animation = style["animation"]
    position = rf"\an5\pos({x:g},{y:g})"
    if animation == "rise":
        position = rf"\an5\move({x:g},{y + h * 0.02:g},{x:g},{y:g},0,160)"
    elif animation == "fade":
        position += r"\fad(80,80)"
    local: list[dict] = []
    for global_index, word in enumerate(words):
        if word["e"] <= clip_start or word["s"] >= clip_end:
            continue
        start = max(0.0, word["s"] - clip_start)
        end = min(clip_end - clip_start, word["e"] - clip_start)
        text = _escape(str(word.get("w", "")))
        if not text:
            continue
        local.append({"s": start, "e": max(start + 0.05, end), "w": text,
                      "i": word.get("i", global_index)})
    local.sort(key=lambda item: item["s"])

    events: list[CaptionEvent] = []
    previous_end = 0.0
    for chunk in chunk_words(local, max_words=int(style["max_words"])):
        for index, word in enumerate(chunk):
            start = max(word["s"], previous_end)
            if index + 1 < len(chunk):
                end = chunk[index + 1]["s"]
            else:
                end = word["e"] + 0.22
            end = min(end, clip_end - clip_start)
            if end <= start:
                continue
            parts = []
            for other_index, other in enumerate(chunk):
                if animation == "type" and other_index > index:
                    break
                override = style["words"].get(str(other["i"]), {})
                if not isinstance(override, dict):
                    raise ValueError("word override needs a dict")
                active = other_index == index
                color = _colour(override.get("color", style["active_color"] if active else style["color"]))
                bold = -1 if override.get("bold", style["bold"]) else 0
                word_size = font_size * _number(override.get("size", 1), 0.1, 5)
                tags = rf"\c{color}\b{bold}\fs{word_size:g}\fscx100\fscy100"
                if active and animation == "pop":
                    tags += r"\fscx115\fscy115\t(0,120,\fscx100\fscy100)"
                elif active and animation == "zoom":
                    tags += r"\fscx75\fscy75\t(0,180,\fscx100\fscy100)"
                text = other["w"].upper() if style["uppercase"] else other["w"]
                parts.append("{" + tags + "}" + text)
            events.append(CaptionEvent(start=start, end=end,
                                       text="{" + position + "}" + " ".join(parts)))
            previous_end = end
    return events


def build_ass(
    words: list[dict],
    out_path: Path,
    clip_start: float,
    clip_end: float,
    *,
    style: dict | None = None,
    size: tuple[int, int] = (1080, 1920),
    hook: str = "",
    hook_style: dict | None = None,
) -> int:
    style = _style(style)
    events = caption_events(words, clip_start, clip_end, style=style, size=size)
    w, h = size
    scale = h / 1920
    header = ASS_HEADER.format(w=w, h=h, font=style["font"], size=style["size"] * scale,
                               color=_colour(style["color"]), outline_color=_colour(style["outline_color"]),
                               bold=-1 if style["bold"] else 0, outline=style["outline"] * scale,
                               shadow=style["shadow"] * scale, margin=round(w * 0.04))
    lines = [header]
    hook_style = hook_style or {}
    show_hook = bool(hook_style.get("enabled") and hook.strip() and clip_end > clip_start)
    if show_hook:
        from .config import BRANDING_DEFAULTS, validate_branding
        hook_style = {**BRANDING_DEFAULTS["hook"], **hook_style}
        validate_branding({"hook": hook_style})
        font_size = hook_style["size"] * scale
        shape = hook_style["shape"]
        border = 3 if shape == "box" else 1
        outline = font_size * .08 if shape in {"box", "outline"} else 0
        shadow = 2 * scale if shape == "none" else 0
        box = f"&H{round((1 - hook_style['box_opacity']) * 255):02X}" + _colour(hook_style["box"])[2:]
        outline_color = box if shape == "box" else "&H000000&"
        hook_line = (f"Style: Hook,{hook_style['font']},{font_size:g},{_colour(hook_style['color'])},"
                     f"{_colour(hook_style['color'])},{outline_color},{box},-1,0,0,0,100,100,0,0,"
                     f"{border},{outline:g},{shadow:g},5,{round(w * .07)},{round(w * .07)},0,1\n")
        lines[0] = header.replace("[Events]", hook_line + "\n[Events]")
        text = _escape(hook).replace("\r", " ")
        end = min(float(hook_style["duration"]), clip_end - clip_start)
        tags = rf"{{\an5\pos({w / 2:g},{h * hook_style['y']:g})\fad(150,150)}}"
        lines.append(f"Dialogue: 1,0:00:00.00,{ass_time(end)},Hook,,0,0,0,,{tags}{text}\n")
    for event in events:
        lines.append(
            f"Dialogue: 0,{ass_time(event.start)},{ass_time(event.end)},Cap,,0,0,0,,{event.text}\n"
        )
    out_path.write_text("".join(lines), encoding="utf-8")
    return len(events) + int(show_hook)


def flatten_words(transcript: dict) -> list[dict]:
    words: list[dict] = []
    for segment in transcript.get("segments") or []:
        for word in segment.get("words") or []:
            try:
                text = str(word["w"]).strip()
                start = float(word["s"])
                end = float(word["e"])
            except (KeyError, TypeError, ValueError):
                continue
            if text:
                words.append({"w": text, "s": start, "e": end})
    words.sort(key=lambda item: item["s"])
    for index, word in enumerate(words):
        word["i"] = index
    return words

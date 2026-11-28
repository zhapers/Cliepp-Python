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
    "case": "as", "x": 0.5, "position": 0.78, "max_words": 1, "animation": "pop", "words": {},
    "active_mode": "color", "fill": True, "shadow_blur": 0, "font_fallbacks": [], "phrase_gap": 0.7,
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
    for name, filename in FONTS.items():
        path = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / filename
        if path.is_file():
            installed.setdefault(name.casefold(), [path])
    handwriting = ["Ink Free", "Segoe Script", "Segoe Print", "Bradley Hand ITC"]
    # reframe requests the stored primary family when staging libass fonts.
    for name in handwriting:
        if name.casefold() not in installed:
            installed[name.casefold()] = next((installed[f.casefold()] for f in handwriting if installed.get(f.casefold())), [])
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
    # Missing fields belong to legacy projects; new projects store their defaults explicitly.
    result["max_words"] = (style or {}).get("max_words", 3)
    result["case"] = (style or {}).get("case", "upper" if (style or {}).get("uppercase") else "as")
    if result["case"] not in {"as", "lower", "upper", "title"}:
        raise ValueError("unknown caption case")
    if not isinstance(result["font"], str) or any(c in result["font"] for c in ",\r\n\\{}"):
        raise ValueError("invalid caption font")
    if "font_fallbacks" in result:
        fonts = result["font_fallbacks"]
        if (not isinstance(fonts, list) or len(fonts) > 8 or
                any(not isinstance(f, str) or not f.strip() or len(f) > 80 or any(c in f for c in ",\r\n\\{}") for f in fonts)):
            raise ValueError("invalid caption font fallbacks")
        if fonts:
            installed = {name.casefold() for name in available_fonts()} | {
                name.casefold() for name, filename in FONTS.items()
                if (Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / filename).is_file()}
            result["font"] = next((f for f in [result["font"], *fonts] if f.casefold() in installed), result["font"])
    if result.get("active_mode", "color") not in {"none", "color", "box"}:
        raise ValueError("unknown caption active mode")
    if not isinstance(result.get("fill", True), bool):
        raise ValueError("caption fill needs a boolean")
    if "shadow_blur" in result:
        result["shadow_blur"] = _number(result["shadow_blur"], 0, 10)
    for key in ("color", "active_color", "outline_color"):
        _colour(result[key])
    for key in ("x", "position"):
        value = float(result[key])
        if not math.isfinite(value):
            raise ValueError(f"caption {key} must be finite")
        result[key] = max(0, min(1, value))
    for key, lo, hi in (("size", 1, 500), ("outline", 0, 50), ("shadow", 0, 50),
                        ("position", 0, 1), ("max_words", 1, 6), ("phrase_gap", 0.2, 2)):
        result[key] = _number(result[key], lo, hi)
    if result["animation"] not in {
        "none", "pop", "fade", "rise", "zoom", "type", "typewriter", "bounce",
        "slam", "slide_left", "slide_right", "blur_in", "shake", "glow_pulse",
    }:
        raise ValueError("unknown caption animation")
    if not isinstance(result["words"], dict):
        raise ValueError("caption words overrides need a dict")
    for override in result["words"].values():
        if not isinstance(override, dict):
            raise ValueError("word override needs a dict")
        if "max_words" in override:
            _number(override["max_words"], 1, 6)
        if "case" in override and override["case"] not in {"as", "lower", "upper", "title"}:
            raise ValueError("unknown caption case")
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
    layer: int = 50


def chunk_words(
    words: list[dict],
    max_words: int = 3,
    max_gap: float = 0.7,
    max_span: float = 2.6,
    overrides: dict | None = None,
) -> list[list[dict]]:
    chunks: list[list[dict]] = []
    current: list[dict] = []
    limit = max_words
    for word in words:
        word_limit = int((overrides or {}).get(str(word.get("i")), {}).get("max_words", max_words))
        if current:
            gaps = word["s"] - current[-1]["e"]
            span = word["e"] - current[0]["s"]
            if (word_limit != limit or len(current) >= limit or gaps > max_gap or span > max_span or
                    word.get("sp") != current[-1].get("sp") or word.get("br") or word.get("run") != current[-1].get("run")):
                chunks.append(current)
                current = []
        limit = word_limit
        current.append(word)
    if current:
        chunks.append(current)
    return chunks


def caption_case(text: str, mode: str) -> str:
    return {"lower": str.lower, "upper": str.upper, "title": str.capitalize}.get(mode, str)(text)


def effective_words(transcript, manual=None, covered=None, deleted=None):
    """Manual range owns omissions; outside it, transcript fills without touching edits."""
    def overlaps(word, interval):
        return word["s"] < interval[1] + .08 and word["e"] > interval[0] - .08
    manual = manual if isinstance(manual, list) else None
    base = manual or []
    labels = {w["i"]: w.get("speaker", w.get("sp")) for w in transcript}
    base = [{**w, "speaker": labels[w["i"]]} if w.get("speaker", w.get("sp")) is None and labels.get(w["i"]) is not None else w for w in base]
    extra = [w for w in transcript if
             (manual is None or covered is None or w["e"] <= covered[0] or w["s"] >= covered[1])
             and not any(w["i"] == m["i"] or overlaps(w, (m["s"], m["e"])) for m in base)
             and not any(overlaps(w, interval) for interval in deleted or [])]
    return sorted([*base, *extra], key=lambda w: (w["s"], w["i"]))


def _local_words(words: list[dict], clip_start: float, clip_end: float) -> list[dict]:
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
                      "i": word.get("i", global_index),
                      **{k: word[k] for k in ("sp", "br", "run", "occ") if k in word}})
    local.sort(key=lambda item: item["s"])
    return local


def validate_cuts(cuts, start: float, end: float, *, minimum=.1, kept_min=1) -> list[list[float]]:
    """Sorted, non-overlapping [a, b] source-second ranges inside [start, end]; keeps >= 1 s."""
    if cuts is None:
        return []
    if not isinstance(cuts, list) or len(cuts) > 50:
        raise ValueError("cuts need a list of at most 50 ranges")
    result: list[list[float]] = []
    for cut in cuts:
        if (not isinstance(cut, (list, tuple)) or len(cut) != 2 or
                any(type(v) not in (int, float) or not math.isfinite(v) for v in cut)):
            raise ValueError("each cut needs two finite numbers")
        a, b = float(cut[0]), float(cut[1])
        if a < start - 1e-9 or b > end + 1e-9:
            raise ValueError("cuts must lie inside the clip")
        if b <= a or b - a < minimum - 1e-9:
            raise ValueError("each cut needs at least 0.1 s")
        if result and a < result[-1][1] - 1e-9:
            raise ValueError("cuts must be sorted and not overlap")
        result.append([a, b])
    if end - start - sum(b - a for a, b in result) < kept_min - 1e-9:
        raise ValueError("cuts must leave at least 1 s")
    return result


def removed_before(t: float, cuts) -> float:
    """Seconds of cut material that lie before source time t."""
    return sum(max(0.0, min(t, b) - a) for a, b in cuts)


def remap_cuts(words: list[dict], cuts) -> list[dict]:
    """Drop words whose midpoint is inside a cut; shift s and e earlier by removed_before().

    Output stays on the source timeline minus removed time: call build_ass/build_srt
    with the unchanged clip start and clip_end - sum(b - a).
    """
    if not cuts:
        return words
    kept = []
    for word in words:
        mid = (word["s"] + word["e"]) / 2
        if any(a <= mid < b for a, b in cuts):
            continue
        kept.append({**word, "s": word["s"] - removed_before(word["s"], cuts),
                     "e": word["e"] - removed_before(word["e"], cuts)})
    return kept


def _srt_time(seconds: float) -> str:
    ms = round(max(0.0, seconds) * 1000)
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def build_srt(words: list[dict], clip_start: float, clip_end: float, style: dict | None = None, *, occurrences=None, tracks=None) -> str:
    """One cue per render caption chunk; times relative to the clip."""
    style = _style(style)
    duration = clip_end - clip_start
    cues = []
    for chunk in chunk_words(_local_words(words, clip_start, clip_end), max_words=int(style["max_words"]), max_gap=style["phrase_gap"], overrides=style["words"]):
        entry = (occurrences or {}).get(chunk[0].get("occ"), {})
        track = next((t for t in tracks or [] if t["type"] == "text" and
                      (t["id"] == entry["track_id"] if "track_id" in entry else t["speaker"] == chunk[0].get("sp", 1))), {})
        if track.get("muted"):
            continue
        current = {**style, **entry.get("style", {})}
        text = " ".join(caption_case(word["w"], current["words"].get(str(word["i"]), {}).get("case", current["case"])) for word in chunk)
        cues.append(f"{len(cues) + 1}\n{_srt_time(entry.get('start', chunk[0]['s']))} --> "
                    f"{_srt_time(entry.get('end', min(duration, chunk[-1]['e'])))}\n{text}\n")
    return "\n".join(cues)


def _bounce_tags(x: float, y: float, elapsed: float = 0) -> str:
    """ASS entry at chunk-relative milliseconds, including continuation between word events."""
    elapsed = max(0, elapsed)
    keys = [(0, 100), (120, 112), (220, 96), (300, 100)]
    scale = 100
    for (a, first), (b, last) in zip(keys, keys[1:]):
        if a <= elapsed < b:
            scale = first + (last - first) * (elapsed - a) / (b - a)
            break
    tags = rf"\fscx{scale:g}\fscy{scale:g}"
    if elapsed < 300:
        tags += rf"\move({x:g},{y + 40 * (1 - elapsed / 300):g},{x:g},{y:g},0,{300 - elapsed:g})"
        for (a, _), (b, target) in zip(keys, keys[1:]):
            if b > elapsed:
                tags += rf"\t({max(0, a - elapsed):g},{b - elapsed:g},\fscx{target}\fscy{target})"
    else:
        tags += rf"\pos({x:g},{y:g})"
    return tags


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
    elif animation == "slide_left":
        position = rf"\an5\move({x + w * 0.07:g},{y:g},{x:g},{y:g},0,170)\fad(70,0)"
    elif animation == "slide_right":
        position = rf"\an5\move({x - w * 0.07:g},{y:g},{x:g},{y:g},0,170)\fad(70,0)"
    elif animation == "blur_in":
        position = rf"\an5\pos({x:g},{y:g})\blur10\fad(120,60)\t(0,180,\blur0)"
    elif animation == "fade":
        position += r"\fad(80,80)"
    local = _local_words(words, clip_start, clip_end)

    events: list[CaptionEvent] = []
    previous_end = 0.0
    chunks = chunk_words(local, max_words=int(style["max_words"]), max_gap=style["phrase_gap"], overrides=style["words"])
    for chunk_index, chunk in enumerate(chunks):
        next_start = chunks[chunk_index + 1][0]["s"] if chunk_index + 1 < len(chunks) else float("inf")
        for index, word in enumerate(chunk):
            start = max(word["s"], previous_end)
            if index + 1 < len(chunk):
                end = chunk[index + 1]["s"]
            else:
                end = min(word["e"] + 0.22, max(word["e"], next_start))
            end = min(end, clip_end - clip_start)
            if end <= start:
                continue
            if animation == "bounce":
                motion = _bounce_tags(x, y, (start - chunk[0]["s"]) * 1000)
                position = r"\an5" + motion
            parts = []
            for other_index, other in enumerate(chunk):
                if animation in {"type", "typewriter"} and other_index > index:
                    break
                override = style["words"].get(str(other["i"]), {})
                if not isinstance(override, dict):
                    raise ValueError("word override needs a dict")
                active = other_index == index
                mode = style.get("active_mode", "color")
                color = _colour(override.get("color", style["active_color"] if active and mode == "color" else style["color"]))
                bold = -1 if override.get("bold", style["bold"]) else 0
                word_size = font_size * _number(override.get("size", 1), 0.1, 5)
                tags = rf"\c{color}\b{bold}\fs{word_size:g}"
                if animation != "bounce":
                    tags += r"\fscx100\fscy100"
                if mode == "box":
                    tags = (r"\rCapBox" if active else r"\rCap") + tags
                    if animation == "bounce":
                        tags += motion
                if not style.get("fill", True):
                    tags += r"\1a&HFF&"
                if style.get("shadow_blur"):
                    tags += rf"\blur{style['shadow_blur']:g}"
                if active and animation == "pop":
                    tags += r"\fscx115\fscy115\t(0,120,\fscx100\fscy100)"
                elif active and animation == "zoom":
                    tags += r"\fscx75\fscy75\t(0,180,\fscx100\fscy100)"
                elif active and animation == "slam":
                    tags += r"\fscx165\fscy165\blur6\t(0,160,\fscx100\fscy100\blur0)"
                elif active and animation == "shake":
                    tags += r"\fscx112\fscy112\frz-4\t(0,45,\frz4)\t(45,90,\frz-3)\t(90,135,\frz2)\t(135,180,\frz0\fscx100\fscy100)"
                elif active and animation == "glow_pulse":
                    tags += r"\fscx108\fscy108\blur4\t(0,220,\fscx100\fscy100\blur0)"
                text = caption_case(other["w"], override.get("case", style["case"]))
                parts.append("{" + tags + "}" + text)
            if animation == "typewriter":
                # ponytail: codepoint reveal; use grapheme segmentation if complex-script captions need it.
                prefix, text = parts[-1].rsplit("}", 1)
                count = max(1, len(text))
                for letter in range(count):
                    a = start + (min(word["e"], end) - start) * letter / count
                    b = start + (min(word["e"], end) - start) * (letter + 1) / count if letter + 1 < count else end
                    events.append(CaptionEvent(a, b, "{" + position + "}" + " ".join([*parts[:-1], prefix + "}" + text[:letter + 1]])))
            else:
                events.append(CaptionEvent(start=start, end=end,
                                           text="{" + position + "}" + " ".join(parts)))
            previous_end = end
    return events


@lru_cache(maxsize=64)
def _hook_font(family: str):
    from PIL import ImageFont

    if family in FONTS and "Black" in family:
        return ImageFont.truetype(FONTS[family], 1000)
    paths = font_files([family])
    fonts = [ImageFont.truetype(str(path), 1000) for path in paths]
    # Match the bold Hook style, including families whose regular face is already heavy.
    for font in fonts:
        if font.getname()[1].casefold() == "bold":
            return font
    for font in fonts:
        if re.search(r"bold|black|heavy", " ".join(font.getname()), re.I) and not re.search(r"italic|oblique", font.getname()[1], re.I):
            return font
    return fonts[0] if fonts else ImageFont.truetype("arialbd.ttf", 1000)


@lru_cache(maxsize=64)
def _hook_face(family: str) -> tuple[str, float, float, float]:
    """Legacy family and Windows metrics used by libass/DirectWrite, in Pillow's 1000px units."""
    font = _hook_font(family)
    name = font.getname()[0]
    ascent, descent = font.getmetrics()
    try:
        data = Path(font.path).read_bytes()
        offset = struct.unpack_from(">I", data, 12 + getattr(font, "index", 0) * 4)[0] if data[:4] == b"ttcf" else 0
        tables = {}
        for i in range(struct.unpack_from(">H", data, offset + 4)[0]):
            tag, _, start, length = struct.unpack_from(">4sIII", data, offset + 12 + i * 16)
            tables[tag] = data[start:start + length]
        units = struct.unpack_from(">H", tables[b"head"], 18)[0]
        ascent, descent = (v * 1000 / units for v in struct.unpack_from(">HH", tables[b"OS/2"], 74))
        table = tables[b"name"]
        _, count, strings = struct.unpack_from(">HHH", table)
        names = []
        for i in range(count):
            platform, _, language, name_id, length, start = struct.unpack_from(">6H", table, 6 + i * 12)
            if name_id == 1 and platform in {0, 3}:
                names.append((language == 0x409, table[strings + start:strings + start + length].decode("utf-16-be")))
        if names:
            name = max(names)[1]
    except (OSError, KeyError, ValueError, struct.error):
        pass
    # Missing bold faces may be synthesized by libass. Leave room for their stroke expansion.
    safety = 0 if re.search(r"bold|black|heavy", " ".join(font.getname()), re.I) else .04
    return name, ascent, descent, safety


def _hook_layout(text: str, style: dict, w: int, h: int) -> tuple[list, list]:
    """Measured lines and disjoint background rectangles in output pixels."""
    scale = h / 1920
    size = style["size"] * scale
    font = _hook_font(style["font"])
    _, ascent, descent, safety = _hook_face(style["font"])
    factor = size / (ascent + descent)
    spacing = style["letter_spacing"] * scale
    def bounds(value):
        advance = font.getlength(value) * factor + max(0, len(value) - 1) * spacing
        a, b, c, d = font.getbbox(value, anchor="ls")
        return advance, min(0, a * factor), max(advance, c * factor + max(0, len(value) - 1) * spacing), b * factor, d * factor

    measure = lambda value: bounds(value)[2] - bounds(value)[1]
    boxed = style["shape"] in {"box", "block", "sticker", "banner", "bubble", "marker", "pill"}
    pad = size * (style["padding"] + safety) if boxed else 0
    width = max(1, w * .86 - 2 * pad)
    wrapped = []
    for paragraph in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = ""
        for word in _escape(paragraph).split():
            candidate = (line + " " + word).strip()
            if line and measure(candidate) > width:
                wrapped.append(line)
                line = ""
            for char in ((" " if line else "") + word):
                if line and measure(line + char) > width:
                    wrapped.append(line.rstrip())
                    line = ""
                line += char
        wrapped.append(line.strip())
    widths = [measure(line) for line in wrapped]
    block_width = max(widths)
    pitch = size + 2 * pad + style["line_spacing"] * scale
    top = h * style["y"] - (size + (len(wrapped) - 1) * pitch) / 2
    left = (w - block_width) / 2
    align = style["align"]
    anchor = {"left": 4, "center": 5, "right": 6}[align]
    lines, boxes = [], []
    for index, (line, length) in enumerate(zip(wrapped, widths)):
        y = top + index * pitch
        advance, ink_left, _, ink_top, ink_bottom = bounds(line)
        line_left = left if align == "left" else left + block_width - length if align == "right" else (w - length) / 2
        x = line_left - ink_left + advance * {4: 0, 5: .5, 6: 1}[anchor]
        lines.append((line, anchor, x, y + size / 2))
        baseline = y + ascent * factor
        boxes.append((line_left - pad, min(y, baseline + ink_top) - pad,
                      line_left + length + pad, max(y + size, baseline + ink_bottom) + pad))
    if style["shape"] in {"block", "sticker", "banner", "bubble", "pill"}:
        boxes = [(min(b[0] for b in boxes), min(b[1] for b in boxes),
                  max(b[2] for b in boxes), max(b[3] for b in boxes))]
    if style["shape"] == "banner":
        boxes = [(0, boxes[0][1], w, boxes[0][3])]
    elif style["shape"] == "marker":
        boxes = [(a, d - size * .23, c, d) for a, b, c, d in boxes]
    return lines, boxes if boxed else []


def _hook_rectangle(box: tuple, radius: float) -> str:
    a, b, c, d = box
    r = min(c - a, d - b) / 2 * radius
    if not r:
        return f"m {a:g} {b:g} l {c:g} {b:g} {c:g} {d:g} {a:g} {d:g}"
    k = r * .55228475
    return (f"m {a + r:g} {b:g} l {c - r:g} {b:g} "
            f"b {c - r + k:g} {b:g} {c:g} {b + r - k:g} {c:g} {b + r:g} l {c:g} {d - r:g} "
            f"b {c:g} {d - r + k:g} {c - r + k:g} {d:g} {c - r:g} {d:g} l {a + r:g} {d:g} "
            f"b {a + r - k:g} {d:g} {a:g} {d - r + k:g} {a:g} {d - r:g} l {a:g} {b + r:g} "
            f"b {a:g} {b + r - k:g} {a + r - k:g} {b:g} {a + r:g} {b:g}")


def _hook_drawing(boxes: list, style: dict, scale: float) -> str:
    drawing = " ".join(_hook_rectangle(box, style["radius"]) for box in boxes)
    if style["shape"] == "bubble" and boxes:
        a, b, c, d = boxes[0]
        tail = min((c - a) * .15, style["size"] * scale * .35)
        x = a + (c - a) * .22
        drawing += f" m {x:g} {d - 1:g} l {x:g} {d + tail:g} {x + tail:g} {d - 1:g}"
    return drawing


def seam_handle_settings(clip: dict, branding: dict) -> dict:
    from .config import BRANDING_DEFAULTS, LAYOUT_TEMPLATES
    seam = {**BRANDING_DEFAULTS["seam_handle"], **(branding.get("seam_handle") or {})}
    template = LAYOUT_TEMPLATES.get((clip.get("crop") or {}).get("template"), {})
    if seam["y"] is None:
        seam["y"] = template.get("preview", {}).get("seam_y")
        if seam["y"] is None:
            seam["y"] = .345
    return seam


def caption_anchor(clip: dict, style: dict, branding: dict, *, size=(1080, 1920)) -> dict:
    from .config import BRANDING_DEFAULTS, LAYOUT_TEMPLATES
    explicit = "position" in style
    template = LAYOUT_TEMPLATES.get((clip.get("crop") or {}).get("template"))
    position = style.get("position", DEFAULT_STYLE["position"])
    if explicit or not template:
        return {"position": position, "derived": False, "explicit": explicit}
    position = template["preview"]["caption_y"]
    # Reserve full caption line plus outline; explicit positions are never moved.
    margin = (style.get("size", DEFAULT_STYLE["size"]) + 2 * style.get("outline", 7)) / 1920
    seam = seam_handle_settings(clip, branding)
    banner = {**BRANDING_DEFAULTS["bottom_banner"], **(branding.get("bottom_banner") or {})}
    blocked = []
    if seam["enabled"] and seam["text"].strip():
        half = seam["size"] / 1920
        blocked.append((seam["y"] - half, seam["y"] + half))
    if banner["enabled"]:
        blocked.append((min(.9, max(.68, banner["y"])), .9))
    for low, high in sorted(blocked, reverse=True):
        if position + margin > low and position - margin < high:
            position = low - margin - .015
    return {"position": max(margin, min(1 - margin, position)), "derived": True, "explicit": False}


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
    overlays: list[dict] | None = None,
    seam_handle: dict | None = None,
    tracks: list[dict] | None = None,
    occurrences: dict | None = None,
    hook_range: dict | None = None,
) -> int:
    style = _style(style)
    occurrence_boxes = []
    if occurrences:
        events = []
        text_tracks = [t for t in tracks or [] if t["type"] == "text"]
        chunks = chunk_words(_local_words(words, clip_start, clip_end), max_words=int(style["max_words"]),
                             max_gap=style["phrase_gap"], overrides=style["words"])
        for chunk_index, chunk in enumerate(chunks):
            entry = occurrences.get(chunk[0].get("occ"), {})
            match = next(((rank, t) for rank, t in enumerate(text_tracks) if
                          (t["id"] == entry["track_id"] if "track_id" in entry else t["speaker"] == chunk[0].get("sp", 1))), None)
            if text_tracks and (match is None or match[1]["muted"]):
                continue
            rank, track = match if match else (0, {})
            current = _style({**style, **({"color": track["color"]} if track.get("color") else {}), **entry.get("style", {})})
            if entry:
                delta = entry["start"] - chunk[0]["s"]
                chunk = [{**word, "s": word["s"] + delta, "e": word["e"] + delta} for word in chunk]
            generated = caption_events(chunk, 0, clip_end - clip_start, style=current, size=size)
            for event in generated:
                if entry:
                    event.start = max(entry["start"], event.start)
                    event.end = min(entry["end"], event.end)
                elif chunk_index + 1 < len(chunks):
                    event.end = min(event.end, max(event.start, chunks[chunk_index + 1][0]["s"]))
                event.layer = 50 - rank
            generated = [e for e in generated if e.end > e.start]
            if entry and generated:
                generated[-1].end = entry["end"]
            prefix = (rf"\fn{current['font']}\bord{current['outline'] * size[1] / 1920:g}"
                      rf"\shad{current['shadow'] * size[1] / 1920:g}\3c{_colour(current['outline_color'])}")
            if current.get("active_mode") == "box":
                name = f"OccBox{chunk_index}"
                occurrence_boxes.append((name, current))
                for event in generated:
                    event.text = event.text.replace(r"\rCapBox", "\\r" + name)
            for event in generated:
                event.text = "{" + prefix + "}" + re.sub(r"\\rCap(?!Box)", lambda m: m[0] + prefix, event.text)
            events.extend(generated)
    elif tracks is None:
        events = caption_events(words, clip_start, clip_end, style=style, size=size)
    else:
        events = []
        text_tracks = [t for t in tracks if t["type"] == "text"]
        chunks = chunk_words(words, max_words=int(style["max_words"]), max_gap=style["phrase_gap"], overrides=style["words"])
        for chunk_index, chunk in enumerate(chunks):
            speaker = chunk[0].get("sp", 1)
            match = next(((rank, t) for rank, t in enumerate(text_tracks) if t["speaker"] == speaker), None)
            if match is None or match[1]["muted"]:
                continue
            rank, track = match
            track_style = {**style, **({"color": track["color"]} if track.get("color") else {})}
            for event in caption_events(chunk, clip_start, clip_end, style=track_style, size=size):
                if chunk_index + 1 < len(chunks):
                    event.end = min(event.end, max(event.start, chunks[chunk_index + 1][0]["s"] - clip_start))
                event.layer = 50 - rank
                events.append(event)
    w, h = size
    scale = h / 1920
    header = ASS_HEADER.format(w=w, h=h, font=style["font"], size=style["size"] * scale,
                               color=_colour(style["color"]), outline_color=_colour(style["outline_color"]),
                               bold=-1 if style["bold"] else 0, outline=style["outline"] * scale,
                               shadow=style["shadow"] * scale, margin=round(w * 0.04))
    lines = [header]
    for name, current in occurrence_boxes:
        box = ASS_HEADER.format(w=w, h=h, font=current["font"], size=current["size"] * scale,
                                color=_colour(current["color"]), outline_color=_colour(current["active_color"]),
                                bold=-1 if current["bold"] else 0, outline=0, shadow=0, margin=round(w * .04))
        fields = next(line for line in box.splitlines() if line.startswith("Style: Cap,")).split(",")
        fields[0], fields[15], fields[16] = "Style: " + name, "3", f"{current['size'] * scale * .09:g}"
        lines[0] = lines[0].replace("[Events]", ",".join(fields) + "\n\n[Events]")
    show_seam = bool(seam_handle and seam_handle.get("enabled") and seam_handle.get("text", "").strip())
    if show_seam:
        from .config import validate_branding
        seam = seam_handle_settings({}, {"seam_handle": seam_handle})
        validate_branding({"seam_handle": seam})
        tags = (rf"{{\an5\pos({w / 2:g},{h * seam['y']:g})\fnArial\b1\fs{seam['size'] * scale:g}"
                rf"\1c{_colour(seam['color'])}\3c{_colour(seam['outline'])}\bord{5 * scale:g}\shad0}}")
        lines.append(f"Dialogue: 60,0:00:00.00,{ass_time(clip_end - clip_start)},Cap,,0,0,0,,{tags}{_escape(seam['text'])}\n")
    if style.get("active_mode") == "box":
        box_style = next(line for line in header.splitlines() if line.startswith("Style: Cap,")).split(",")
        box_style[0] = "Style: CapBox"
        box_style[5] = _colour(style["active_color"])
        box_style[15:18] = ["3", f"{style['size'] * scale * .09:g}", "0"]
        lines[0] = header.replace("[Events]", ",".join(box_style) + "\n\n[Events]")
    hook_style = hook_style or {}
    show_hook = bool(hook_style.get("enabled") and hook.strip() and clip_end > clip_start)
    if show_hook:
        from .config import BRANDING_DEFAULTS, validate_branding
        hook_style = {**BRANDING_DEFAULTS["hook"], **hook_style}
        validate_branding({"hook": hook_style})
        font_size = hook_style["size"] * scale
        shape = hook_style["shape"]
        outline = font_size * .08 if shape == "outline" else 0
        shadow = 2 * scale if shape == "none" else 0
        box = f"&H{round((1 - hook_style['box_opacity']) * 255):02X}" + _colour(hook_style["box"])[2:]
        outline_color = "&H000000&"
        hook_line = (f"Style: Hook,{_hook_face(hook_style['font'])[0]},{font_size:g},{_colour(hook_style['color'])},"
                     f"{_colour(hook_style['color'])},{outline_color},{box},-1,0,0,0,100,100,"
                     f"{hook_style['letter_spacing'] * scale:g},0,1,{outline:g},{shadow:g},5,"
                     f"{round(w * .07)},{round(w * .07)},0,1\n")
        lines[0] = lines[0].replace("[Events]", hook_line + "\n[Events]")
        end = hook_range["end"] - hook_range["start"] if hook_range else min(float(hook_style["duration"]), clip_end - clip_start)
        wrapped, boxes = _hook_layout(hook, hook_style, w, h)
        hook_anim = hook_style.get("animation") or "none"
        slam = hook_anim == "slam"
        if slam:
            from .vfx import hook_slam_tags
            motion = hook_slam_tags(end)
        rotation = (rf"\org({w / 2:g},{h * hook_style['y']:g})\frz{hook_style['tilt']:g}" if hook_style["tilt"] else "")
        def hook_motion_tags(px: float, py: float, tilt: float) -> str:
            if hook_anim == "bounce":
                return _bounce_tags(px, py)
            if hook_anim == "pop":
                return rf"\pos({px:g},{py:g})\fad(80,150)\fscx70\fscy70\t(0,180,\fscx108\fscy108)\t(180,260,\fscx100\fscy100)"
            if hook_anim == "slide_up":
                return rf"\move({px:g},{py + h * 0.04:g},{px:g},{py:g},0,240)\fad(120,150)"
            if hook_anim == "slide_down":
                return rf"\move({px:g},{py - h * 0.04:g},{px:g},{py:g},0,240)\fad(120,150)"
            if hook_anim == "blur_in":
                return rf"\pos({px:g},{py:g})\blur12\fad(180,150)\t(0,260,\blur0)"
            if hook_anim == "shake":
                return rf"\pos({px:g},{py:g})\fad(80,150)\fscx114\fscy114\frz{tilt - 4:g}\t(0,55,\frz{tilt + 4:g})\t(55,110,\frz{tilt - 3:g})\t(110,165,\frz{tilt + 2:g})\t(165,220,\frz{tilt:g}\fscx100\fscy100)"
            return rf"\pos({px:g},{py:g})\fad(150,150)"
        if boxes:
            drawing_position = r"\an7\pos(0,0)\fad(150,150)"
            if hook_anim in {"bounce", "pop", "slide_up", "slide_down", "blur_in", "shake"}:
                center_x, center_y = w / 2, h * hook_style["y"]
                boxes = [(a - center_x, b - center_y, c - center_x, d - center_y) for a, b, c, d in boxes]
                drawing_position = r"\an7" + hook_motion_tags(center_x, center_y, hook_style["tilt"])
            drawing = _hook_drawing(boxes, hook_style, scale)
            tags = (rf"{{{drawing_position}\bord0\shad0\1c{_colour(hook_style['box'])}"
                    rf"\1a&H{round((1 - hook_style['box_opacity']) * 255):02X}&{rotation}\p1}}")
            lines.append(f"Dialogue: 51,0:00:00.00,{ass_time(end)},Hook,,0,0,0,,{tags}{drawing}\n")
        for text, anchor, x, y in wrapped:
            # libass includes one trailing Spacing advance in centre/right anchoring.
            x += hook_style["letter_spacing"] * scale * {4: 0, 5: .5, 6: 1}[anchor]
            if slam:
                base = rf"\an{anchor}\org({w / 2:g},{h * hook_style['y']:g})\q2\bord{font_size * .09:g}\3c&H0E0F10&\4c&H3399FF&\shad{3 * scale:g}"
                for ghost, offset in ((1, -12), (2, 12)):
                    # Ghosts only exist while moving; they never soften the static hold.
                    for a, b in ((0, min(.35, end / 2)), (max(min(.35, end / 2), end - .5), end)):
                        tags = rf"{{{base}\pos({x:g},{y + offset * scale:g})\alpha&HD0&\blur5{motion}}}"
                        if a:
                            tags = rf"{{{base}\pos({x:g},{y + offset * scale:g})\alpha&HD0&\blur5\fad(0,{round((b-a)*1000)})}}"
                        lines.append(f"Dialogue: {48 + ghost},{ass_time(a)},{ass_time(b)},Hook,,0,0,0,,{tags}{text}\n")
                tags = rf"{{{base}\pos({x:g},{y:g}){rotation}{motion}}}"
            elif hook_anim in {"bounce", "pop", "slide_up", "slide_down", "blur_in", "shake"}:
                tags = rf"{{\an{anchor}{hook_motion_tags(x, y, hook_style['tilt'])}\q2{rotation}}}"
            else:
                tags = rf"{{\an{anchor}\pos({x:g},{y:g})\fad(150,150)\q2{rotation}}}"
            lines.append(f"Dialogue: {52 if boxes else 51},0:00:00.00,{ass_time(end)},Hook,,0,0,0,,{tags}{text}\n")
    if hook_range:
        for index, line in enumerate(lines):
            if line.startswith("Dialogue:") and ",Hook," in line:
                fields = line.split(",", 9)
                def shifted(value):
                    hours, minutes, seconds = map(float, value.split(":"))
                    return ass_time(hours * 3600 + minutes * 60 + seconds + hook_range["start"])
                fields[1], fields[2] = shifted(fields[1]), shifted(fields[2])
                lines[index] = ",".join(fields)
    texts = [o for o in overlays or [] if o["kind"] == "text"]
    for z, item in enumerate(overlays or []):
        if item["kind"] != "text":
            continue
        alpha = f"\\alpha&H{round((1 - item['opacity']) * 255):02X}&" if item["opacity"] < 1 else ""
        font = f"\\fn{item['font']}" if item.get("font") else ""
        tags = (rf"{{\an5\pos({w * item['x']:g},{h * item['y']:g})\fs{item['size'] * scale:g}"
                rf"\c{_colour(item['color'])}{font}{alpha}}}")
        lines.append(f"Dialogue: {10 + z},{ass_time(item['start'])},{ass_time(item['end'])},Cap,,0,0,0,,"
                     f"{tags}{_escape(item['text'])}\n")
    for event in events:
        # libass drops later events after a zero-length one (start == end after rounding), hiding the hook.
        if ass_time(event.end) == ass_time(event.start):
            continue
        lines.append(
            f"Dialogue: {event.layer},{ass_time(event.start)},{ass_time(event.end)},Cap,,0,0,0,,{event.text}\n"
        )
    out_path.write_text("".join(lines), encoding="utf-8")
    return len(events) + len(texts) + int(show_hook) + int(show_seam)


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
                label = next((word[k] for k in ("speaker", "sp") if word.get(k) is not None), segment.get("speaker"))
                words.append({"w": text, "s": start, "e": end, **({"speaker": label} if label is not None else {})})
    words.sort(key=lambda item: item["s"])
    for index, word in enumerate(words):
        word["i"] = index
    return words

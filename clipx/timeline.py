"""Validated, frame-quantized main timeline. No persistence or media dependencies."""

import math
import re

PLAN_FPS = 30


def _error(reason):
    raise ValueError("timeline: " + reason)


def _object(value, allowed):
    if not isinstance(value, dict) or set(value) - set(allowed.split()):
        _error("object has unknown keys or is not an object")
    return value


def _number(value, low, high, name):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        _error(name + " out of range")
    return float(value)


def _bool(value):
    if type(value) is not bool:
        _error("expected boolean")
    return value


def _array(value, low, high, name):
    if not isinstance(value, list) or not low <= len(value) <= high:
        _error(name + " has invalid count")
    return value


def settings(value, start, end):
    value = _object(value, "magnet tracks segments audio speakers breaks blocks z captions")
    start = _number(start, 0, math.inf, "start")
    end = _number(end, start, math.inf, "end")
    if end <= start:
        _error("end must follow start")
    ids, speaker_ids, tracks = set(), set(), []

    def identity(item):
        name = item.get("id")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9_]{1,32}", name) or name in ids:
            _error("invalid or duplicate id")
        ids.add(name)
        return name

    for item in _array(value.get("tracks"), 1, 12, "tracks"):
        item = _object(item, "id type name muted locked speaker color")
        kind, name = item.get("type"), item.get("name")
        if kind not in ("video", "text", "overlay", "audio") or not isinstance(name, str) or not 1 <= len(name) <= 40:
            _error("invalid track type or name")
        track = {"id": identity(item), "type": kind, "name": name,
                 "muted": _bool(item.get("muted", kind == "video" and item["id"] != "trk_main")), "locked": _bool(item.get("locked", False))}
        if kind == "text":
            speaker = item.get("speaker")
            color = item.get("color")
            if type(speaker) is not int or not 1 <= speaker <= 6 or speaker in speaker_ids:
                _error("invalid or duplicate text speaker")
            if color is not None and (not isinstance(color, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", color)):
                _error("invalid text color")
            speaker_ids.add(speaker)
            track.update(speaker=speaker, color=color)
        elif "speaker" in item or "color" in item:
            _error("speaker and color are text-only")
        tracks.append(track)
    videos = [t for t in tracks if t["type"] == "video"]
    if not any(t["id"] == "trk_main" for t in videos) or 1 not in speaker_ids:
        _error("needs trk_main video and speaker 1 text track")
    # Track ids have their own namespace; segments and audio share one.
    ids.clear()
    magnet = _bool(value.get("magnet", True))
    audio_tracks = {t["id"] for t in tracks if t["type"] == "audio"}

    def source(item):
        a = _number(item.get("src_start"), start, end, "src_start")
        b = _number(item.get("src_end"), start, end, "src_end")
        if b - a < .1 - 1e-9:
            _error("source range needs at least 0.1 s")
        return {"id": identity(item), "src_start": a, "src_end": b,
                "speed": _number(item.get("speed", 1), .5, 2, "speed"),
                "volume": _number(item.get("volume", 1), 0, 2, "volume")}

    segments = []
    for item in _array(value.get("segments"), 1, 30, "segments"):
        item = _object(item, "id src_start src_end speed volume mute effect transition_out gap track_id tl_start")
        segment = source(item)
        track_id = item.get("track_id", "trk_main")
        if not isinstance(track_id, str) or track_id not in {t["id"] for t in videos}:
            _error("segment needs a video track")
        if "track_id" in item:
            segment["track_id"] = track_id
        if track_id == "trk_main":
            if "tl_start" in item:
                _error("main segment cannot have tl_start")
        else:
            if "tl_start" not in item:
                _error("extra segment needs tl_start")
            segment["tl_start"] = _number(item["tl_start"], 0, math.inf, "tl_start")
        effect = item.get("effect", "none")
        if effect not in ("none", "slow_zoom", "shake", "flash", "vivid"):
            _error("invalid effect")
        transition = _object(item.get("transition_out", {}), "type duration")
        kind = transition.get("type", "none")
        if kind not in ("none", "fade", "fadewhite", "fadeblack", "slideleft"):
            _error("invalid transition")
        gap = _number(item.get("gap", 0), 0, 10, "gap")
        if track_id != "trk_main" and (gap or kind != "none"):
            _error("extra segments cannot have gaps or transitions")
        if magnet and gap:
            _error("magnet requires zero gaps")
        segment.update(mute=_bool(item.get("mute", False)), effect=effect, gap=gap,
                       transition_out={"type": kind, "duration": _number(transition.get("duration", .3), .1, 2, "transition duration")})
        segments.append(segment)
    audio = []
    for item in _array(value.get("audio", []), 0, 20, "audio"):
        item = _object(item, "id track_id src_start src_end tl_start speed volume")
        if not isinstance(item.get("track_id"), str) or item["track_id"] not in audio_tracks:
            _error("audio needs an audio track")
        audio.append({**source(item), "track_id": item["track_id"],
                      "tl_start": _number(item.get("tl_start"), 0, math.inf, "tl_start")})
    speakers = []
    for span in _array(value.get("speakers", []), 0, 500, "speakers"):
        if not isinstance(span, list) or len(span) != 3 or type(span[2]) is not int or not 1 <= span[2] <= 6:
            _error("invalid speaker span")
        a = _number(span[0], 0, math.inf, "speaker start")
        b = _number(span[1], 0, math.inf, "speaker end")
        if b <= a or speakers and a < speakers[-1][1]:
            _error("speaker spans must be sorted and non-overlapping")
        speakers.append([a, b, span[2]])
    breaks = [_number(t, 0, math.inf, "break") for t in _array(value.get("breaks", []), 0, 500, "breaks")]
    if any(b <= a for a, b in zip(breaks, breaks[1:])):
        _error("breaks must be sorted and unique")
    result = {"magnet": magnet, "tracks": tracks, "segments": segments, "audio": audio, "speakers": speakers, "breaks": breaks}
    main = [s for s in segments if s.get("track_id", "trk_main") == "trk_main"]
    if not main:
        _error("needs a main segment")
    total = plan(result, PLAN_FPS)["total"]
    for track in videos:
        if track["id"] == "trk_main":
            continue
        previous = 0
        for segment in sorted((s for s in segments if s.get("track_id") == track["id"]), key=lambda s: s["tl_start"]):
            stop = segment["tl_start"] + segment_frames(segment) / PLAN_FPS
            if stop > total + 1e-9:
                _error("extra segment outside main duration")
            if segment["tl_start"] < previous - 1e-9:
                _error("extra track segments overlap")
            previous = stop

    def interval(item, name):
        item = _object(item, "start end" if name == "block" else "start end track_id style")
        a, b = item.get("start"), item.get("end")
        if any(type(t) not in (int, float) or not math.isfinite(t) for t in (a, b)) or not 0 <= a < b <= total + 1e-9:
            _error(name + " range out of bounds")
        return {"start": float(a), "end": float(b)}

    if "blocks" in value:
        blocks = value["blocks"]
        if not isinstance(blocks, dict) or set(blocks) - {"hook", "logo", "banner"}:
            _error("invalid block")
        result["blocks"] = {key: interval(item, "block") for key, item in blocks.items()}
    if "z" in value:
        z = value["z"]
        if (not isinstance(z, list) or len(z) > 64 or any(not isinstance(k, str) or not re.fullmatch(r"[a-z0-9_]{1,32}", k) for k in z)
                or len(set(z)) != len(z)):
            _error("invalid z order")
        result["z"] = z.copy()
    if "captions" in value:
        from .captions import _style
        occurrences = value["captions"]
        if not isinstance(occurrences, dict) or len(occurrences) > 500:
            _error("invalid caption occurrence")
        result["captions"] = {}
        for key, item in occurrences.items():
            if (not isinstance(key, str) or not re.fullmatch(r"[a-z0-9_]{1,32}:(?:0|[1-9][0-9]*)", key)
                    or key.split(":")[0] not in {s["id"] for s in main}):
                _error("invalid caption occurrence")
            entry = interval(item, "caption")
            if "track_id" in item:
                if not isinstance(item["track_id"], str) or item["track_id"] not in {t["id"] for t in tracks if t["type"] == "text"}:
                    _error("caption needs a text track")
                entry["track_id"] = item["track_id"]
            if "style" in item:
                style = item["style"]
                allowed = {"font", "size", "color", "active_color", "outline_color", "outline", "shadow", "bold", "case", "x", "position",
                           "animation", "active_mode", "fill", "shadow_blur"}
                try:
                    if not isinstance(style, dict) or set(style) - allowed or "bold" in style and type(style["bold"]) is not bool:
                        raise ValueError()
                    _style(style)
                except (ValueError, TypeError, OverflowError):
                    _error("invalid caption style")
                entry["style"] = style.copy()
            result["captions"][key] = entry
    return result


def segment_frames(segment):
    return max(1, math.floor((segment["src_end"] - segment["src_start"]) / segment["speed"] * PLAN_FPS + .5))


def layer_order(tl, overlays):
    extra = [t["id"] for t in tl["tracks"] if t["type"] == "video" and t["id"] != "trk_main"]
    default = [*extra, *(o["id"] for o in overlays if o["kind"] != "text"),
               *(o["id"] for o in overlays if o["kind"] == "text"), "captions", "hook", "logo", "banner"]
    z = tl.get("z", [])
    if any(k not in default for k in z):
        _error("unknown z id")
    return [k for k in default if k not in z] + z


def plan(tl, fps):
    fps = _number(fps, 1e-9, math.inf, "fps")
    indexed = [(i, s) for i, s in enumerate(tl["segments"]) if s.get("track_id", "trk_main") == "trk_main"]
    segs = [s for _, s in indexed]
    lengths = [(s["src_end"] - s["src_start"]) / s["speed"] for s in segs]
    frames = [max(1, math.floor(t * fps + .5)) for t in lengths]
    gaps = [math.floor((0 if tl["magnet"] else s["gap"]) * fps + .5) for s in segs]
    fades = [0] * len(segs)
    for i in range(len(segs) - 1):
        if segs[i]["transition_out"]["type"] != "none" and (tl["magnet"] or segs[i + 1]["gap"] == 0):
            duration = min(segs[i]["transition_out"]["duration"], .4 * min(lengths[i:i + 2]))
            fades[i] = max(0, min(math.floor(duration * fps + .5), frames[i] - 1, frames[i + 1] - 1))
    runs, pos = [], 0
    for i, s in enumerate(segs):
        start = pos + gaps[i]
        pos = start + frames[i] - fades[i]
        runs.append({"i": indexed[i][0], "src_start": s["src_start"], "src_end": s["src_end"], "speed": s["speed"],
                     "out_start": start / fps, "frames": frames[i], "gap": gaps[i] / fps,
                     "fade": fades[i] / fps, "out_end": (start + frames[i]) / fps})
    return {"fps": fps, "runs": runs, "total": pos / fps}


def src_to_out(p, t):
    return sorted(o for r in p["runs"] if r["src_start"] <= t < r["src_end"]
                  if (o := r["out_start"] + (t - r["src_start"]) / r["speed"]) < r["out_end"])


def out_to_src(p, o):
    owner = next((r for r in reversed(p["runs"]) if r["out_start"] <= o), None)
    if owner is None or o >= owner["out_end"]:
        return None
    return min(owner["src_end"], owner["src_start"] + (o - owner["out_start"]) * owner["speed"])


def remap_words(words, p, speakers=(), breaks=(), *, segments=(), captions=None):
    result = []
    # Each run owns its break cursor, including duplicated source occurrences.
    for r in p["runs"]:
        previous = -math.inf
        for index, w in enumerate(words):
            mid = (w["s"] + w["e"]) / 2
            if not r["src_start"] <= mid < r["src_end"]:
                continue
            s = r["out_start"] + (max(w["s"], r["src_start"]) - r["src_start"]) / r["speed"]
            e = min(r["out_end"], r["out_start"] + (min(w["e"], r["src_end"]) - r["src_start"]) / r["speed"])
            br = any(max(previous, r["src_start"] - 1e-9) < t <= w["s"] for t in breaks)
            previous = w["s"]
            if e - s > 1e-6:
                speaker = next((n for a, b, n in speakers if a <= mid < b), 1)
                occurrence = f"{segments[r['i']]['id']}:{w.get('i', index)}" if captions else None
                result.append((s, index, {**w, "s": s, "e": e, "sp": speaker, "br": br or occurrence in (captions or {}), "run": r["i"],
                                          **({"occ": occurrence} if captions else {})}))
    return [w for _, _, w in sorted(result, key=lambda item: item[:2])]


def from_legacy(clip):
    pieces, pos = [], clip["start"]
    for a, b in [*(clip.get("cuts") or []), [clip["end"], clip["end"]]]:
        points = [pos, *(t for t in clip.get("splits") or [] if pos < t < a), a]
        pieces.extend((x, y) for x, y in zip(points, points[1:]) if y - x >= .1 - 1e-9)
        pos = b
    value = {"tracks": [
        {"id": "trk_text_1", "type": "text", "name": "Teks Speaker 1", "speaker": 1},
        {"id": "trk_media_1", "type": "overlay", "name": "Overlay"},
        {"id": "trk_main", "type": "video", "name": "Video Utama"},
        {"id": "trk_audio_1", "type": "audio", "name": "Audio & SFX"}],
        "segments": [{"id": f"s{i + 1}", "src_start": a, "src_end": b} for i, (a, b) in enumerate(pieces)]}
    return settings(value, clip["start"], clip["end"])


def foldable(tl, start=None, end=None):
    # ponytail: touching legacy cuts lose their boundary on migration; merged select keeps identical frames, not graph bytes.
    segs = tl["segments"]
    if (tl["audio"] or tl["breaks"] or any(k in tl for k in ("blocks", "z", "captions")) or
            any(s.get("track_id", "trk_main") != "trk_main" for s in segs) or any(n != 1 for _, _, n in tl["speakers"]) or
            any(t["muted"] or t.get("color") for t in tl["tracks"]) or
            any(s["speed"] != 1 or s["volume"] != 1 or s["mute"] or s["effect"] != "none" or
                s["transition_out"]["type"] != "none" or s["gap"] for s in segs) or
            any(b["src_start"] < a["src_end"] for a, b in zip(segs, segs[1:]))):
        return None
    start = segs[0]["src_start"] if start is None else start
    end = segs[-1]["src_end"] if end is None else end
    return [[a, b] for a, b in zip([start, *(s["src_end"] for s in segs)],
                                  [*(s["src_start"] for s in segs), end]) if b > a]


def length(clip, fps=PLAN_FPS):
    tl = clip.get("timeline")
    if tl is None:
        return clip["end"] - clip["start"] - sum(b - a for a, b in clip.get("cuts") or [])
    cuts = foldable(tl, clip["start"], clip["end"])
    return (clip["end"] - clip["start"] - sum(b - a for a, b in cuts)) if cuts is not None else plan(tl, PLAN_FPS)["total"]


def remap_keys(keys, p):
    """Absolute source keys (arrays or t-keyed objects) to output keys, with hard edge jumps."""
    if not keys:
        return []
    objects = isinstance(keys[0], dict)
    fields = [k for k in keys[0] if k != "t"] if objects else list(range(1, len(keys[0])))
    points = sorted(keys, key=lambda k: k["t"] if objects else k[0])

    def time(k):
        return k["t"] if objects else k[0]

    def at(t, out):
        a = next((k for k in reversed(points) if time(k) <= t), points[0])
        b = next((k for k in points if time(k) > t), a)
        ratio = 0 if time(b) == time(a) else max(0, min(1, (t - time(a)) / (time(b) - time(a))))
        values = [a[k] + (b[k] - a[k]) * ratio for k in fields]
        return {"t": out, **dict(zip(fields, values))} if objects else [out, *values]

    mapped, edges = {}, set()
    for index, r in enumerate(p["runs"]):
        # One microsecond before incoming boundary keeps interpolation from bridging cuts.
        end = r["out_end"]
        if index + 1 < len(p["runs"]):
            end = min(end, p["runs"][index + 1]["out_start"] - 1e-6)
        if end < r["out_start"]:
            continue
        for k in points:
            t = time(k)
            o = r["out_start"] + (t - r["src_start"]) / r["speed"]
            if r["src_start"] <= t < r["src_end"] and o <= end:
                mapped[o] = at(t, o)
        mapped[r["out_start"]] = at(r["src_start"], r["out_start"])
        mapped[end] = at(min(r["src_end"], r["src_start"] + (end - r["out_start"]) * r["speed"]), end)
        edges.update((r["out_start"], end))
    result = [mapped[t] for t in sorted(mapped)]
    if len(result) > 80:
        interior = [t for t in sorted(mapped) if t not in edges]
        budget = 80 - len(edges)
        kept = edges | {interior[math.floor(i * (len(interior) - 1) / max(1, budget - 1) + .5)] for i in range(budget)}
        result = [mapped[t] for t in sorted(kept)]
    return result

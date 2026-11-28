"""Cut, reframe and burn captions with one ffmpeg pass per clip."""

from __future__ import annotations

import re
import math
import subprocess
import sys
import threading
import shutil
import tempfile
import logging
from pathlib import Path
from typing import Callable
from uuid import uuid4

from .captions import DEFAULT_STYLE, build_ass, font_files, remap_cuts, removed_before, validate_cuts
from .config import ffmpeg
from .media import CREATE_NO_WINDOW, Cancelled, VideoInfo, child_process, has_audio, probe
from . import export as export_settings

OUT_W, OUT_H = 1080, 1920
FORMATS = {"9:16": (1080, 1920), "1:1": (1080, 1080), "16:9": (1920, 1080)}
Progress = Callable[[float], None]


def crop_rect(value: dict | None = None) -> dict:
    value = {"x": .25, "y": 0, "w": .5, "h": 1} if value is None else value
    if (not isinstance(value, dict) or not {"x", "y", "w", "h"} <= value.keys() or
            any(type(value[k]) not in (int, float) or not math.isfinite(value[k]) for k in ("x", "y", "w", "h")) or
            value["x"] < 0 or value["y"] < 0 or value["w"] < .05 or value["h"] < .05 or
            value["x"] + value["w"] > 1 or value["y"] + value["h"] > 1):
        raise ValueError("invalid crop rectangle")
    return {key: value[key] for key in ("x", "y", "w", "h")}


def split_settings(value: dict | None = None) -> dict:
    defaults = {"ratio": 0.35, "swap": False,
                "a": {"x": 0.70, "y": 0.0, "w": 0.30, "h": 0.30},
                "b": {"x": 0.25, "y": 0.0, "w": 0.50, "h": 1.0}}
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise ValueError("split settings need an object")
    result = {**defaults, **value}
    ratio = result["ratio"]
    if type(ratio) not in (int, float) or not math.isfinite(ratio) or not .2 <= ratio <= .8:
        raise ValueError("split ratio needs 0.2..0.8")
    if not isinstance(result["swap"], bool):
        raise ValueError("split swap needs a boolean")
    for key in ("a", "b"):
        rect = result[key]
        if (not isinstance(rect, dict) or not {"x", "y", "w", "h"} <= rect.keys() or
                any(type(rect[k]) not in (int, float) or not math.isfinite(rect[k]) for k in ("x", "y", "w", "h")) or
                rect["x"] < 0 or rect["y"] < 0 or rect["w"] < .05 or rect["h"] < .05 or
                rect["x"] + rect["w"] > 1 or rect["y"] + rect["h"] > 1):
            raise ValueError(f"invalid split {key} rectangle")
    return {"ratio": ratio, "swap": result["swap"],
            **{key: {k: result[key][k] for k in ("x", "y", "w", "h")} for key in ("a", "b")}}


def transform_settings(value: dict | None = None) -> dict:
    defaults = {"scale": 1.0, "x": 0.5, "y": 0.5, "bg": "blur"}
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise ValueError("transform needs an object")
    result = {**defaults, **value}
    for key, low, high in (("scale", .2, 4), ("x", 0, 1), ("y", 0, 1)):
        v = result[key]
        if type(v) not in (int, float) or not math.isfinite(v) or not low <= v <= high:
            raise ValueError(f"transform {key} needs {low:g}..{high:g}")
    if result["bg"] not in ("blur", "black"):
        raise ValueError("invalid transform bg")
    return {key: result[key] for key in defaults}


def transform_box(src_w: float, src_h: float, out_w: float, out_h: float, t: dict) -> tuple[int, int, int, int]:
    """Pixel box (x, y, w, h) of the scaled video in the output frame; x, y may be negative.

    cover = max(out_w / src_w, out_h / src_h)
    w = max(2, floor(src_w * cover * scale / 2 + .5) * 2)   (same for h with src_h)
    x = floor(t.x * out_w - w / 2 + .5)                      (same for y with t.y, out_h, h)
    JS mirror: Math.floor, never Math.round / Python round (half-way cases differ).
    """
    cover = max(out_w / src_w, out_h / src_h)
    w = max(2, math.floor(src_w * cover * t["scale"] / 2 + .5) * 2)
    h = max(2, math.floor(src_h * cover * t["scale"] / 2 + .5) * 2)
    return (math.floor(t["x"] * out_w - w / 2 + .5), math.floor(t["y"] * out_h - h / 2 + .5), w, h)


def layout_settings(value: dict | None = None) -> dict:
    full = {"x": 0, "y": 0, "w": 1, "h": 1}
    defaults = {"template": "custom", "bg": "blur", "color": "#101014", "gap": 0,
                "radius": 0, "border": 0, "border_color": "#ffffff", "motion": "none",
                "panes": [{"src": full.copy(), "dst": full.copy(), "shape": "rect", "label": "A"}]}
    if value is None:
        return defaults
    if not isinstance(value, dict):
        raise ValueError("layout needs an object")
    result = {key: value.get(key, default) for key, default in defaults.items()}
    if not isinstance(result["template"], str) or not 1 <= len(result["template"]) <= 80:
        raise ValueError("layout template needs 1..80 characters")
    for key, choices in (("bg", ("blur", "blur_dark", "black", "color")),
                         ("motion", ("none", "zoom_in", "zoom_out", "pan_left", "pan_right", "pulse"))):
        if result[key] not in choices:
            raise ValueError(f"invalid layout {key}")
    for key, limit in (("gap", 80), ("radius", 120), ("border", 20)):
        if type(result[key]) not in (int, float) or not math.isfinite(result[key]) or not 0 <= result[key] <= limit:
            raise ValueError(f"layout {key} needs 0..{limit}")
    for key in ("color", "border_color"):
        if not isinstance(result[key], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", result[key]):
            raise ValueError(f"invalid layout {key}")
    if not isinstance(result["panes"], list) or not 1 <= len(result["panes"]) <= 4:
        raise ValueError("layout needs 1..4 panes")
    panes = []
    for pane in result["panes"]:
        if not isinstance(pane, dict) or not {"src", "dst"} <= pane.keys():
            raise ValueError("layout pane needs src and dst rectangles")
        shape, label = pane.get("shape", "rect"), pane.get("label", "")
        if shape not in ("rect", "circle") or not isinstance(label, str) or len(label) > 20:
            raise ValueError("invalid layout pane shape or label")
        if pane["src"] is None or pane["dst"] is None:
            raise ValueError("layout pane needs rectangles")
        panes.append({"src": crop_rect(pane["src"]), "dst": crop_rect(pane["dst"]), "shape": shape, "label": label})
        if "fit" in pane:
            if pane["fit"] not in ("cover", "contain"):
                raise ValueError("invalid pane fit")
            panes[-1]["fit"] = pane["fit"]
        if "radius" in pane:
            if type(pane["radius"]) not in (int, float) or not math.isfinite(pane["radius"]) or not 0 <= pane["radius"] <= 120:
                raise ValueError("pane radius needs 0..120")
            panes[-1]["radius"] = pane["radius"]
        if "track" in pane:
            track = pane["track"]
            if not isinstance(track, dict) or not isinstance(track.get("keys"), list) or len(track["keys"]) > 600:
                raise ValueError("pane track needs at most 600 keys")
            keys = []
            for key in track["keys"]:
                if (not isinstance(key, dict) or type(key.get("t")) not in (int, float) or
                        not math.isfinite(key["t"]) or key["t"] < 0):
                    raise ValueError("track key needs finite t >= 0")
                keys.append({"t": key["t"], **crop_rect(key)})
            keys.sort(key=lambda key: key["t"])
            if any(a["t"] >= b["t"] for a, b in zip(keys, keys[1:])):
                raise ValueError("track times must be unique")
            panes[-1]["track"] = {"keys": keys}
    return {**result, "panes": panes}


OVERLAY_SUFFIXES = {"image": {".png", ".jpg", ".jpeg", ".webp"}, "video": {".mp4", ".mov", ".mkv", ".webm"}}


def overlay_settings(value, kept: float, files: bool = True) -> list[dict]:
    """Validate clip overlays; unknown keys dropped, ids generated, times in output seconds (0..kept)."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 30:
        raise ValueError("overlays need a list of at most 30 items")

    def num(item, key, low, high, default=None):
        v = item.get(key, default)
        if type(v) not in (int, float) or not math.isfinite(v) or not low <= v <= high:
            raise ValueError(f"overlay {key} needs {low:g}..{high:g}")
        return v

    result, ids = [], set()
    for item in value:
        if not isinstance(item, dict) or item.get("kind") not in ("text", "image", "video"):
            raise ValueError("overlay kind needs text, image or video")
        kind = item["kind"]
        oid = item.get("id") or uuid4().hex[:12]
        if not isinstance(oid, str) or not re.fullmatch(r"[a-z0-9]{6,16}", oid) or oid in ids:
            raise ValueError("overlay id invalid or duplicated")
        ids.add(oid)
        start = num(item, "start", 0, kept)
        end = num(item, "end", 0, kept + 1e-3)
        end = min(end, kept)
        if end <= start:
            raise ValueError("overlay end must be after start")
        entry = {"id": oid, "kind": kind, "start": start, "end": end,
                 "x": num(item, "x", 0, 1, .5), "y": num(item, "y", 0, 1, .5),
                 "w": num(item, "w", .02, 1, .5), "opacity": num(item, "opacity", 0, 1, 1)}
        if kind == "text":
            text = item.get("text")
            if not isinstance(text, str) or not text.strip() or len(text) > 200:
                raise ValueError("overlay text needs 1..200 characters")
            color, font = item.get("color", "#FFFFFF"), item.get("font") or ""
            if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                raise ValueError("overlay color needs #RRGGBB")
            if not isinstance(font, str) or len(font) > 80 or any(c in font for c in ",\r\n\\{}"):
                raise ValueError("invalid overlay font")
            entry.update(text=text, size=num(item, "size", 8, 500, 64), color=color)
            if font:
                entry["font"] = font
        else:
            path = item.get("path")
            if not isinstance(path, str) or not Path(path).is_absolute() or \
                    Path(path).suffix.lower() not in OVERLAY_SUFFIXES[kind]:
                raise ValueError(f"overlay {kind} needs an absolute path with a supported extension")
            if files and not Path(path).is_file():
                raise ValueError(f"overlay file not found: {path}")
            entry["path"] = path
            if kind == "video":
                mute = item.get("mute", False)
                if not isinstance(mute, bool):
                    raise ValueError("overlay mute needs a boolean")
                entry.update(src_in=num(item, "src_in", 0, 86400, 0), volume=num(item, "volume", 0, 2, 1), mute=mute)
                if "cutout" in item:
                    meta = item["cutout"]
                    if not isinstance(meta, dict) or meta.get("model") not in ("fast", "quality"):
                        raise ValueError("invalid cutout metadata")
                    a, b = meta.get("start"), meta.get("end")
                    if any(type(v) not in (int, float) or not math.isfinite(v) for v in (a, b)) or not 0 <= a < b:
                        raise ValueError("invalid cutout range")
                    entry["cutout"] = {"box": crop_rect(meta.get("box")), "model": meta["model"],
                                        "start": a, "end": b, "cuts": validate_cuts(meta.get("cuts") or None, a, b, minimum=.000001, kept_min=.001)}
        result.append(entry)
    media = [o for o in result if o["kind"] != "text"]
    if len(media) > 8 or sum(o["kind"] == "video" for o in result) > 3:
        raise ValueError("overlays allow at most 8 media items and 3 videos")
    return result


def _overlay_graph(items: list[dict], first: int, size: tuple[int, int], alpha: bool = False):
    """Filter fragment [ovin] -> [ovout] for image/video overlays; inputs start at index `first`."""
    w, h = size
    prep, chain, inputs, videos, last = [], [], [], [], "[ovin]"
    for n, item in enumerate(items):
        index = first + n
        source = f"[{index}:v]"
        if item["kind"] == "video":
            decoder = ["-c:v", "libvpx-vp9"] if Path(item["path"]).suffix.lower() == ".webm" else []
            inputs.append((Path(item["path"]), [*decoder, "-ss", f"{item['src_in']:.3f}", "-t", f"{item['end'] - item['start']:.3f}"]))
            videos.append((index, item))
            source += f"setpts=PTS-STARTPTS+{item['start']:.3f}/TB,"
        else:
            inputs.append(Path(item["path"]))
        step = f"{source}format=rgba,scale={max(2, round(w * item['w'] / 2) * 2)}:-2"
        if item["opacity"] < 1:
            step += f",colorchannelmixer=aa={item['opacity']:g}"
        prep.append(f"{step}[ov{n}]")
        out = "[ovout]" if n == len(items) - 1 else f"[ovb{n}]"
        chain.append(f"{last}[ov{n}]overlay=x='{round(w * item['x'])}-w/2':y='{round(h * item['y'])}-h/2':"
                     f"eof_action={'pass' if item['kind'] == 'video' else 'repeat'}:"
                     f"enable='between(t,{item['start']:.3f},{item['end']:.3f})'{':format=auto' if alpha else ''}{out}")
        last = out
    return ";".join(prep + chain), inputs, videos


def _stack_graph(order, tl, overlays, video, branding, passes, first, size):
    """Explicit cross-type stack; legacy graph never enters this path."""
    from . import timeline
    w, h = size
    chains, inputs, videos = [], [], []
    last = "[ovin]"
    items = {o["id"]: o for o in overlays}
    for layer, key in enumerate(order):
        out = f"[stack{layer}]"
        if key in passes:
            chains.append(f"{last}subtitles={passes[key]}{out}")
        elif key in ("logo", "banner"):
            section = branding.get("watermark" if key == "logo" else "bottom_banner") or {}
            if not section.get("enabled"):
                continue
            path = Path(section.get("path") or "")
            if not path.is_file():
                raise ValueError(f"{key} file not found: {path}")
            inputs.append(path)
            index = first + len(inputs) - 1
            if key == "logo":
                width = max(1, round(min(w, h) * section.get("scale", .18)))
                prep = f"scale={width}:{h}:force_original_aspect_ratio=decrease,format=rgba,colorchannelmixer=aa={section.get('opacity', .85)}"
                position = f"x=(W-w)*{section.get('x', .95)}:y=(H-h)*{section.get('y', .05)}"
            else:
                top = min(.9 - 2 / h, max(.68, section.get("y", .76)))
                width, height = max(2, int(w * min(.75, section.get("width", .75)) / 2) * 2), max(2, int(h * (.9 - top) / 2) * 2)
                prep = f"scale={width}:{height}:force_original_aspect_ratio=decrease,format=rgba"
                position = f"x=(W-w)/2:y={round(h * top)}"
            interval = tl.get("blocks", {}).get(key)
            enable = f":enable='between(t,{interval['start']:.3f},{interval['end']:.3f})'" if interval else ""
            chains += [f"[{index}:v]{prep}[stimg{layer}]",
                       f"{last}[stimg{layer}]overlay={position}:eof_action=repeat{enable}{out}"]
        elif key in items and items[key]["kind"] != "text":
            fragment, added, audible = _overlay_graph([items[key]], first + len(inputs), size)
            fragment = re.sub(r"\[(ov[^]]*)\]", lambda m: f"[st{layer}_{m[1]}]", fragment)
            fragment = fragment.replace(f"[st{layer}_ovin]", last).replace(f"[st{layer}_ovout]", out)
            chains.append(fragment)
            inputs += added
            videos += audible
        elif any(t["id"] == key and t["type"] == "video" for t in tl["tracks"]):
            track = next(t for t in tl["tracks"] if t["id"] == key)
            segments = [s for s in tl["segments"] if s.get("track_id") == key]
            if not segments:
                continue
            for n, segment in enumerate(segments):
                index = first + len(inputs)
                duration = timeline.segment_frames(segment) / timeline.PLAN_FPS
                start = segment["tl_start"]
                inputs.append((video, ["-ss", f"{segment['src_start']:.9f}", "-t", f"{segment['src_end'] - segment['src_start']:.9f}"]))
                effect = {"none": "", "vivid": ",eq=contrast=1.08:saturation=1.2", "flash": ",fade=t=in:st=0:d=0.15:color=white",
                          "shake": f",crop=iw-16:ih-16:x='8+8*sin(t*60)*lt(t,0.4)':y='8+8*cos(t*53)*lt(t,0.4)',scale={w}:{h}",
                          "slow_zoom": f",zoompan=z='1+0.08*on/{timeline.segment_frames(segment)}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s={w}x{h}:fps=30"}[segment["effect"]]
                label = f"stvideo{layer}_{n}"
                target = out if n == len(segments) - 1 else f"[stpart{layer}_{n}]"
                chains += [f"[{index}:v]setpts=(PTS-STARTPTS)/{segment['speed']:g},fps=30,tpad=stop=-1:stop_mode=clone,"
                           f"trim=end_frame={timeline.segment_frames(segment)},scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2,"
                           f"crop={w}:{h},setsar=1{effect},setpts=PTS-STARTPTS+{start:.9f}/TB[{label}]",
                           f"{last}[{label}]overlay=eof_action=pass:enable='between(t,{start:.9f},{start + duration:.9f})'{target}"]
                last = target
                videos.append((index, {"path": str(video), "start": start, "end": start + duration,
                                       "volume": segment["volume"], "mute": track["muted"] or segment["mute"], "speed": segment["speed"]}))
        else:
            continue
        last = out
    chains.append(f"{last}null[ovout]")
    return ";".join(chains), inputs, videos


def _punch_filter(w, h):
    punch = "if(lt(t,0.35),1+0.05*sin(PI*t/0.35),1)"
    return (f"scale=w='ceil({w}*({punch})/2)*2':h='ceil({h}*({punch})/2)*2':eval=frame,"
            f"pad={math.ceil(w * 1.05 / 2) * 2}:{math.ceil(h * 1.05 / 2) * 2}:0:0,"
            f"crop={w}:{h}:x='(ceil({w}*({punch})/2)*2-{w})/2':"
            f"y='(ceil({h}*({punch})/2)*2-{h})/2'")


def _layout_graph(layout: dict, size: tuple[int, int], source_size: tuple[int, int],
                  directory: Path, duration: float, alpha: bool = False, micro_zoom: bool = False) -> str:
    from PIL import Image, ImageDraw

    w, h = size
    sw, sh = source_size
    even = lambda value: max(2, int(value / 2) * 2)
    panes = layout["panes"]
    overlay_format = ":format=auto" if alpha else ""
    graph = f"[0:v]settb=AVTB,setpts=PTS-STARTPTS,split={len(panes) + 1}[bg]" + "".join(f"[s{i}]" for i in range(len(panes)))
    if layout["bg"] in ("blur", "blur_dark"):
        dark = ",eq=brightness=-0.22:saturation=1.1" if layout["bg"] == "blur_dark" else ""
        graph += (f";[bg]scale={even(w / 4)}:{even(h / 4)}:force_original_aspect_ratio=increase,"
                  f"crop={even(w / 4)}:{even(h / 4)},gblur=sigma=8,scale={w}:{h}{dark},setsar=1[b0]")
    else:
        color = layout["color"] if layout["bg"] == "color" else "black"
        graph += f";[bg]nullsink;color=c={color}:s={w}x{h}:r=30:d={duration:.6f},settb=AVTB[b0]"
    border = round(layout["border"] * w / 1080)
    radius = round(layout["radius"] * w / 1080)
    for i, pane in enumerate(panes):
        src, dst = pane["src"], pane["dst"]
        keys = (pane.get("track") or {}).get("keys") or []
        if keys:
            src = keys[0]
        rw, rh = even(sw * src["w"]), even(sh * src["h"])
        sx, sy = int(sw * src["x"] / 2) * 2, int(sh * src["y"] / 2) * 2
        if keys:
            from .face import bounded_path_expression
            sx = "'" + bounded_path_expression([(k["t"], min(sw - rw, k["x"] * sw)) for k in keys], sw - rw) + "'"
            sy = "'" + bounded_path_expression([(k["t"], min(sh - rh, k["y"] * sh)) for k in keys], sh - rh) + "'"
        dw, dh = even(w * dst["w"]), even(h * dst["h"])
        dx, dy = int(w * dst["x"] / 2) * 2, int(h * dst["y"] / 2) * 2
        if pane["shape"] == "circle":
            side = min(dw, dh)
            dx += int((dw - side) / 4) * 2
            dy += int((dh - side) / 4) * 2
            dw = dh = side
        if pane.get("fit") == "contain":
            fit = min(dw / rw, dh / rh)
            fw, fh = even(rw * fit), even(rh * fit)
            dx += (dw - fw) // 2
            dy += (dh - fh) // 2
            dw, dh = fw, fh
        r = min(round(pane.get("radius", layout["radius"]) * w / 1080), dw / 2, dh / 2)
        graph += (f";[s{i}]crop={rw}:{rh}:{sx}:{sy},"
                  f"scale={dw}:{dh}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,"
                   f"crop={dw}:{dh},setsar=1")
        if micro_zoom and pane["label"] == "gameplay":
            graph += "," + _punch_filter(dw, dh)
        if pane["shape"] == "rect" and r == 0:
            if border:
                graph += f",pad={dw + border * 2}:{dh + border * 2}:{border}:{border}:color={layout['border_color']}"
            graph += f"[a{i}];[b{i}][a{i}]overlay={dx - border}:{dy - border}:eof_action=repeat{overlay_format}[b{i + 1}]"
            continue
        graph += f",format=rgba[p{i}]"
        mask = directory / f"mask-{i}.png"
        with Image.new("L", (dw, dh), 0) as image:
            draw = ImageDraw.Draw(image)
            if pane["shape"] == "circle":
                draw.ellipse((0, 0, dw - 1, dh - 1), fill=255)
            else:
                draw.rounded_rectangle((0, 0, dw - 1, dh - 1), radius=r, fill=255)
            image.save(mask)
        graph += (f";movie={directory.name}/{mask.name},format=gray[m{i}];"
                  f"[p{i}]split[pc{i}][pa{i}];[pa{i}]alphaextract[alpha{i}];"
                  f"[alpha{i}][m{i}]blend=all_mode=multiply[mask{i}];[pc{i}][mask{i}]alphamerge[a{i}]")
        base = f"b{i}"
        if border:
            path = directory / f"border-{i}.png"
            bw, bh = dw + border * 2, dh + border * 2
            with Image.new("RGBA", (bw, bh), (0, 0, 0, 0)) as image:
                draw = ImageDraw.Draw(image)
                if pane["shape"] == "circle":
                    draw.ellipse((0, 0, bw - 1, bh - 1), fill=layout["border_color"])
                else:
                    draw.rounded_rectangle((0, 0, bw - 1, bh - 1), radius=r + border if r else 0,
                                           fill=layout["border_color"])
                image.save(path)
            graph += (f";movie={directory.name}/{path.name},format=rgba[br{i}];"
                      f"[{base}][br{i}]overlay={dx - border}:{dy - border}:eof_action=repeat{overlay_format}[back{i}]")
            base = f"back{i}"
        graph += f";[{base}][a{i}]overlay={dx}:{dy}:eof_action=repeat{overlay_format}[b{i + 1}]"
    graph += f";[b{len(panes)}]"
    if layout["motion"] != "none":
        fraction = f"clip(t/{duration:.6f},0,1)"
        if layout["motion"] in ("pan_left", "pan_right"):
            pw, ph = even(w * 1.12), even(h * 1.12)
            pan = f"(1-{fraction})" if layout["motion"] == "pan_left" else fraction
            graph += (f"scale={pw}:{ph}:flags=lanczos,"
                      f"crop={w}:{h}:x='floor((iw-ow)*({pan})/2)*2':y='(ih-oh)/2',")
        else:
            zoom = (f"1+0.12*{fraction}" if layout["motion"] == "zoom_in"
                    else f"1.12-0.12*{fraction}" if layout["motion"] == "zoom_out"
                    else "1+0.06*(0.5-0.5*cos(2*PI*t/1.5))")
            graph += (f"scale=w='ceil({w}*({zoom})/2)*2':h='ceil({h}*({zoom})/2)*2':eval=frame,"
                      f"crop={w}:{h},")
    return graph + "null"


def filter_graph(mode: str, ass_name: str | None = None, x_expr: str | None = None,
                 size: tuple[int, int] = (1080, 1920), *, scaled_size: tuple[int, int] | None = None,
                 y: float = 0.5, split: dict | None = None,
                 source_size: tuple[int, int] | None = None, rect: dict | None = None,
                 fontsdir: str | None = None, layout: dict | None = None,
                  mask_dir: Path | None = None, duration: float = 1,
                   alpha: bool = False, transform: dict | None = None,
                  overlay: str = "", crop_keys: list | None = None, crop_time: str = "t", crop_zoom: float = 1,
                  micro_zoom: bool = False) -> str:
    w, h = size
    tail = ""
    if ass_name:
        # Escape both the filtergraph and subtitles option parsers; keep paths relative.
        def escaped(value):
            value = value.replace("\\", "\\\\").replace(":", r"\:").replace("'", r"\'")
            return "".join("\\" + char if char in "\\'[],;" else char for char in value)
        tail += f",subtitles={escaped(ass_name)}"
        if fontsdir:
            tail += f":fontsdir={escaped(fontsdir)}"
    tail += ",format=yuva420p" if alpha else ",format=yuv420p"
    # Media overlays go between the reframed video and the subtitle burn, which stays last.
    tail = (f",fps=30,setsar=1[ovin];{overlay};[ovout]{tail[1:]}" if overlay else ",fps=30,setsar=1" + tail)
    if micro_zoom and mode != "layout":
        # Punch only the composed gameplay, before media overlays/subtitles. Fixed canvas after .35s.
        tail = "," + _punch_filter(w, h) + tail

    if mode == "layout":
        if source_size is None or mask_dir is None or not math.isfinite(duration) or duration <= 0:
            raise ValueError("layout needs source dimensions, mask directory and positive duration")
        return _layout_graph(layout_settings(layout), size, source_size, mask_dir, duration, alpha, micro_zoom) + tail + "[v]"
    if mode == "split" and w <= h:
        layout = split_settings(split)
        if source_size is None:
            raise ValueError("split layout needs source dimensions")
        sw, sh = source_size
        ha = max(2, min(h - 2, round(h * layout["ratio"] / 2) * 2))
        graph = "[0:v]split=2[sa][sb]"
        for key, height in (("a", ha), ("b", h - ha)):
            rect = layout[key]
            rw, rh = max(2, int(sw * rect["w"] / 2) * 2), max(2, int(sh * rect["h"] / 2) * 2)
            x, y_px = int(sw * rect["x"] / 2) * 2, int(sh * rect["y"] / 2) * 2
            graph += (f";[s{key}]crop={rw}:{rh}:{x}:{y_px},"
                      f"scale={w}:{height}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,"
                      f"crop={w}:{height},setsar=1[p{key}]")
        order = "[pb][pa]" if layout["swap"] else "[pa][pb]"
        return graph + f";{order}vstack=inputs=2{tail}[v]"
    if mode == "source":
        return f"[0:v]crop=trunc(iw/2)*2:trunc(ih/2)*2{tail}[v]"
    if mode == "scale":
        return f"[0:v]scale={w}:{h}:flags=lanczos{tail}[v]"
    if mode in {"manual", "face", "center", "blur"} and crop_keys and any(len(k) == 4 for k in crop_keys):
        from .face import crop_value_expression
        if source_size is None:
            raise ValueError("animated crop needs source dimensions")
        sw, sh = source_size
        base = (min if mode == "blur" else max)(w / sw, h / sh)
        # Fixed output crop; only the source scale and position vary each frame.
        values = [crop_value_expression(crop_keys, axis, y, crop_zoom).replace("t-", f"({crop_time})-") for axis in (1, 2, 3)]
        x, cy, z = values
        width, height = f"ceil({sw * base!r}*({z})/2)*2", f"ceil({sh * base!r}*({z})/2)*2"
        max_zoom = max(k[3] if len(k) == 4 else crop_zoom for k in crop_keys)
        if mode == "blur":
            # Fixed foreground canvas avoids crop's cached input bounds while contain scale changes.
            max_w, max_h = math.ceil(sw * base * max_zoom / 2) * 2, math.ceil(sh * base * max_zoom / 2) * 2
            return ("[0:v]split=2[bg][fg];"
                    f"[bg]scale={w // 8 * 2}:{h // 8 * 2}:force_original_aspect_ratio=increase,"
                    f"crop={w // 8 * 2}:{h // 8 * 2},gblur=sigma=8,scale={w}:{h}[bgb];"
                    f"[fg]format=rgba,scale=w='{width}':h='{height}':eval=frame:flags=lanczos,"
                    f"pad={max_w}:{max_h}:0:0:color=black@0:eval=frame[fgd];"
                    f"[bgb][fgd]overlay=x='floor(({w}-({width}))*({x})/2)*2':"
                    f"y='floor(({h}-({height}))*({cy})/2)*2':eval=frame{tail}[v]")
        # Crop caches input dimensions. Fixed padding prevents stale bounds after scale changes.
        return (f"[0:v]scale=w='{width}':"
                f"h='{height}':eval=frame:flags=lanczos,"
                f"pad={math.ceil(sw * base * max_zoom / 2) * 2}:{math.ceil(sh * base * max_zoom / 2) * 2}:0:0:eval=frame,"
                f"crop={w}:{h}:x='floor(clip(({x})*({width})-ow/2,0,({width})-ow)/2)*2':"
                f"y='floor((({height})-oh)*({cy})/2)*2'{tail}[v]")
    if mode in {"center", "face", "manual"} and scaled_size:
        sw, sh = scaled_size
        return (f"[0:v]scale={sw}:{sh}:flags=lanczos,"
                f"crop={w}:{h}:x='{x_expr or f'(iw-ow)/2'}':y={(sh - h) * y:.3f}{tail}[v]")
    if mode in {"face", "manual"} and x_expr:
        return (
            f"[0:v]scale=-2:{h}:flags=lanczos,"
            f"crop={w}:{h}:x='{x_expr}':y=0{tail}[v]"
        )
    if mode == "center":
        return (
            f"[0:v]scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={w}:{h}{tail}[v]"
        )
    if mode == "transform":
        if source_size is None:
            raise ValueError("transform needs source dimensions")
        t = transform_settings(transform)
        x, y_px, fw, fh = transform_box(*source_size, w, h, t)
        overlay = f"overlay={x}:{y_px}{':format=auto' if alpha else ''}"
        if t["bg"] == "black":
            return (f"color=c=black:s={w}x{h}:r=30:d={duration:.6f},settb=AVTB[bgb];"
                    f"[0:v]settb=AVTB,scale={fw}:{fh}:flags=lanczos[fgd];"
                    f"[bgb][fgd]{overlay}:shortest=1{tail}[v]")
        return (
            "[0:v]split=2[bg][fg];"
            f"[bg]scale={w // 8 * 2}:{h // 8 * 2}:force_original_aspect_ratio=increase,"
            f"crop={w // 8 * 2}:{h // 8 * 2},gblur=sigma=8,scale={w}:{h}[bgb];"
            f"[fg]scale={fw}:{fh}:flags=lanczos[fgd];"
            f"[bgb][fgd]{overlay}{tail}[v]"
        )
    foreground = ""
    if mode == "free":
        box = crop_rect(rect)
        if source_size is None:
            raise ValueError("free crop needs source dimensions")
        sw, sh = source_size
        rw, rh = max(2, int(sw * box["w"] / 2) * 2), max(2, int(sh * box["h"] / 2) * 2)
        x, y_px = int(sw * box["x"] / 2) * 2, int(sh * box["y"] / 2) * 2
        foreground = f"crop={rw}:{rh}:{x}:{y_px},"
    return (
        "[0:v]split=2[bg][fg];"
        f"[bg]scale={w // 8 * 2}:{h // 8 * 2}:force_original_aspect_ratio=increase,"
        f"crop={w // 8 * 2}:{h // 8 * 2},gblur=sigma=8,scale={w}:{h}[bgb];"
        f"[fg]{foreground}scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos[fgd];"
        f"[bgb][fgd]overlay=(W-w)/2:(H-h)/2{':format=auto' if alpha else ''}{tail}[v]"
    )


def _clock_seconds(text: str) -> float | None:
    parts = text.split(":")
    if len(parts) != 3:
        return None
    try:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    except ValueError:
        return None


def render(
    video: Path,
    out_path: Path,
    start: float,
    duration: float,
    graph: str,
    on_progress: Progress | None = None,
    cancel: threading.Event | None = None,
    *,
    extra_inputs: list[Path] | None = None,
    audio_label: str | None = None,
    total_duration: float | None = None,
    container: str = "mp4",
    alpha: bool = False,
    export: dict | None = None,
    _cpu: bool = False,
) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    command = [
        ffmpeg(),
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        f"{start:.3f}",
        "-t",
        f"{duration:.3f}",
        "-i",
        str(video.resolve()),
    ]
    for item in extra_inputs or []:
        path, args = item if isinstance(item, tuple) else (item, [])
        command += [*args, "-i", str(path.resolve())]
    value = export_settings.settings(export if export is not None else export_settings.legacy(container))
    container = value["container"]
    from . import gpu
    hardware = None if _cpu else gpu.encoder(value["codec"])
    command += [
        "-map",
        "[v]",
        "-map",
        audio_label or "0:a?",
        *export_settings.encoding(value, alpha, hardware),
        "-b:a",
        "192k",
        "-progress",
        "pipe:1",
        "-nostats",
        out_path.name,
    ]
    if container in {"mp4", "mov"}:
        command[-1:-1] = ["-movflags", "+faststart"]
    errors: list[str] = []
    saw_time = False
    script = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", suffix=".tmp", prefix="graph-",
                                         dir=out_path.parent, delete=False) as handle:
            script = Path(handle.name)
            handle.write(graph)
        # FFmpeg 2026 removed filter_complex_script; slash syntax reads the option from a file.
        command[-1:-1] = ["-/filter_complex", str(script.resolve())]
        with child_process(command, cancel, cwd=str(out_path.parent), stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                           creationflags=CREATE_NO_WINDOW) as process:
            assert process.stdout is not None
            for raw in process.stdout:
                if cancel is not None and cancel.is_set():
                    raise Cancelled("cancelled")
                line = raw.strip()
                if line.startswith("out_time="):
                    saw_time = True
                    seconds = _clock_seconds(line.split("=", 1)[1])
                    total = total_duration if total_duration is not None else duration
                    if seconds is not None and total > 0 and on_progress:
                        on_progress(max(0.0, min(0.99, seconds / total)))
                if line and not re.fullmatch(r"\w+=\S*", line):
                    errors.append(line)
                    errors = errors[-10:]
            code = process.wait()
            if cancel is not None and cancel.is_set():
                raise Cancelled("cancelled")
            if code != 0:
                detail = "\n".join(errors) or "no output"
                raise RuntimeError(f"ffmpeg exited with {code}:\n{detail}")
    except Exception as error:
        out_path.unlink(missing_ok=True)
        if (hardware and not saw_time and not isinstance(error, Cancelled) and
                re.search(r"nvenc|qsv|amf|Error while opening encoder|No capable devices", "\n".join(errors), re.I)):
            logging.getLogger(__name__).warning("GPU encoder %s failed; retrying on CPU: %s", hardware, error)
            return render(video, out_path, start, duration, graph, on_progress, cancel, extra_inputs=extra_inputs,
                          audio_label=audio_label, total_duration=total_duration, export=value, alpha=alpha, _cpu=True)
        raise
    except BaseException:
        out_path.unlink(missing_ok=True)
        raise
    finally:
        if script is not None:
            script.unlink(missing_ok=True)
    if on_progress:
        on_progress(1.0)


def volume_keys_settings(value) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 200:
        raise ValueError("volume_keys needs at most 200 keys")
    keys = []
    for key in value:
        if not isinstance(key, dict) or set(key) != {"t", "gain"} or any(
                isinstance(key[k], bool) or not isinstance(key[k], (int, float)) or not math.isfinite(key[k]) for k in ("t", "gain")):
            raise ValueError("volume key needs finite t and gain")
        if key["t"] < 0 or not 0 <= key["gain"] <= 2:
            raise ValueError("volume key needs source time >= 0 and gain 0..2")
        keys.append({"t": float(key["t"]), "gain": float(key["gain"])})
    keys.sort(key=lambda k: k["t"])
    if any(b["t"] - a["t"] < .001 - 1e-9 for a, b in zip(keys, keys[1:])):
        raise ValueError("volume keys need distinct times, at least 0.001s apart")
    return keys


def volume_filters(keys: list[dict], start: float) -> str:
    """Source gain before cuts; input -ss resets filter timestamps to zero."""
    terms = []
    for i, (a, b) in enumerate(zip(keys, keys[1:])):
        x, y = a["t"] - start, b["t"] - start
        gain = f"({a['gain']:.9f}+({b['gain'] - a['gain']:.9f})*(t-({x:.9f}))/{b['t'] - a['t']:.9f}-1)"
        terms.append(f"{gain}*gte(t,{x:.9f})*{'lte' if i == len(keys) - 2 else 'lt'}(t,{y:.9f})")
    if len(keys) == 1:
        terms = [f"({keys[0]['gain'] - 1:.9f})*eq(t,{keys[0]['t'] - start:.9f})"]
    # ponytail: <= 12 linear intervals per filter, <= 200 keys; use command streams if this ceiling grows.
    return ",".join("volume='1+" + "+".join(terms[i:i + 12]) + "':eval=frame" for i in range(0, len(terms), 12))


def _timeline_graph(video, info, tl, p, volume_keys):
    """Independent bounded inputs keep repeated/reordered ranges and audio clocks aligned."""
    inputs, chains = [], []
    fps, sw, sh = p["fps"], info.width // 2 * 2, info.height // 2 * 2
    audible = has_audio(video)
    main_muted = next(t["muted"] for t in tl["tracks"] if t["id"] == "trk_main")
    previous_v = previous_a = None
    for run_index, r in enumerate(p["runs"]):
        s = tl["segments"][r["i"]]
        i, index = r["i"], len(inputs) + 1
        seconds = r["frames"] / fps
        inputs.append((video, ["-ss", f"{s['src_start']:.9f}", "-t", f"{s['src_end'] - s['src_start']:.9f}"]))
        effects = {"none": "", "vivid": ",eq=contrast=1.08:saturation=1.2",
                   "flash": ",fade=t=in:st=0:d=0.15:color=white",
                   "slow_zoom": (f",settb=expr=1/{fps:.8f},zoompan=z='1+0.08*on/{r['frames']}':x='iw/2-iw/zoom/2':"
                                 f"y='ih/2-ih/zoom/2':d=1:s={sw}x{sh}:fps={fps:.8f},settb=AVTB"),
                   "shake": (f",crop=iw-16:ih-16:x='8+8*sin(t*60)*lt(t,0.4)':"
                             f"y='8+8*cos(t*53)*lt(t,0.4)',scale={sw}:{sh}")}
        chains.append(f"[{index}:v]setpts=(PTS-STARTPTS)/{s['speed']:g},fps={fps:.8f},settb=AVTB,"
                      f"tpad=stop=-1:stop_mode=clone,trim=end_frame={r['frames']},"
                      f"scale={sw}:{sh},setsar=1,format=yuv420p{effects[s['effect']]}[rv{i}]")
        gain = 0 if s["mute"] or main_muted else s["volume"]
        source = f"[{index}:a]" if audible else "anullsrc=r=48000:cl=stereo,"
        volume = volume_filters(volume_keys, s["src_start"]) if audible and volume_keys else ""
        chains.append(f"{source}{volume + ',' if volume else ''}aresample=48000,"
                      f"aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,"
                      f"atempo={s['speed']:g},volume={gain:g},apad,atrim=end={seconds:.9f}[ra{i}]")
        # ponytail: native atempo onset smear reaches ~50 ms at 0.5x; use rubberband when shipped by ffmpeg.
        v, a = f"rv{i}", f"ra{i}"
        if r["gap"]:
            chains += [f"color=black:s={sw}x{sh}:r={fps:.8f}:d={r['gap']:.9f},trim=end_frame={math.floor(r['gap'] * fps + .5)},settb=AVTB[gv{i}]",
                       f"anullsrc=r=48000:cl=stereo,atrim=end={r['gap']:.9f}[ga{i}]",
                       f"[gv{i}][ga{i}][{v}][{a}]concat=n=2:v=1:a=1[rgv{i}][rga{i}]"]
            v, a = f"rgv{i}", f"rga{i}"
        if previous_v is not None:
            fade = p["runs"][run_index - 1]["fade"]
            if fade:
                transition = tl["segments"][p["runs"][run_index - 1]["i"]]["transition_out"]["type"]
                chains += [f"[{previous_v}][{v}]xfade=transition={transition}:duration={fade:.9f}:"
                           f"offset={r['out_start']:.9f}[jv{i}]",
                           f"[{previous_a}][{a}]acrossfade=d={fade:.9f}:c1=tri:c2=tri[ja{i}]"]
            else:
                chains.append(f"[{previous_v}][{previous_a}][{v}][{a}]concat=n=2:v=1:a=1[jv{i}][ja{i}]")
            v, a = f"jv{i}", f"ja{i}"
        previous_v, previous_a = v, a
    chains += [f"[{previous_v}]trim=end_frame={round(p['total'] * fps)},setpts=PTS-STARTPTS[tlv]",
               f"[{previous_a}]apad,atrim=end={p['total']:.9f},asetpts=PTS-STARTPTS[tla]"]
    return ";".join(chains) + ";", inputs


def render_clip(
    video: Path,
    info: VideoInfo,
    clip: dict,
    words: list[dict],
    out_path: Path,
    mode: str = "blur",
    captions: bool = True,
    on_progress: Progress | None = None,
    *,
    size: tuple[int, int] = (1080, 1920),
    style: dict | None = None,
    keyframes: list | None = None,
    cancel: threading.Event | None = None,
    zoom: float = 1.0,
    y: float = 0.5,
    branding: dict | None = None,
    probe_cache: dict | None = None,
    split: dict | None = None,
    rect: dict | None = None,
    layout: dict | None = None,
    container: str = "mp4",
    export: dict | None = None,
    transform: dict | None = None,
    cuts: list | None = None,
    overlays: list | None = None,
) -> None:
    if mode == "source":
        # ponytail: plain/source exports ignore export.resolution and keep source dimensions.
        size, captions, branding, overlays = (info.width // 2 * 2, info.height // 2 * 2), False, {}, []
    start = float(clip["start"])
    end = float(clip["end"])
    duration = end - start
    volume_keys = volume_keys_settings(clip.get("volume_keys"))
    cuts = validate_cuts(cuts if cuts is not None else clip.get("cuts"), start, end) if duration > 0 else []
    rel_cuts = [(a - start, b - start) for a, b in cuts]
    removed = sum(b - a for a, b in cuts)
    kept = duration - removed
    # Legacy clip bg_remove data is deliberately ignored.
    export = export_settings.settings(export if export is not None else export_settings.legacy(container))
    container = export["container"]
    from . import timeline
    tl = timeline.settings(clip["timeline"], start, end) if mode != "source" and clip.get("timeline") is not None else None
    p = None
    if tl is not None:
        if cuts or clip.get("splits"):
            raise ValueError("timeline replaces cuts and splits")
        folded = timeline.foldable(tl, start, end)
        if folded is not None:
            cuts, tl = folded, None
            rel_cuts = [(a - start, b - start) for a, b in cuts]
            removed = sum(b - a for a, b in cuts)
            kept = duration - removed
        else:
            # ponytail: timeline timing is 30 fps; 60 fps exports duplicate frames. Pass export fps to editor to upgrade.
            p = timeline.plan(tl, timeline.PLAN_FPS)
            cuts, rel_cuts, removed, kept = [], [], 0, p["total"]
    if duration <= 0 or start < 0:
        raise ValueError("clip needs 0 <= start < end")
    if len(size) != 2 or any(not isinstance(n, int) or n < 8 or n % 2 for n in size):
        raise ValueError("output size needs two positive even dimensions >= 8")
    if cancel is not None and cancel.is_set():
        raise Cancelled("cancelled")
    if mode not in {"split", "free", "layout", "transform", "source"} and (not math.isfinite(zoom) or not 1 <= zoom <= 4 or not math.isfinite(y) or not 0 <= y <= 1):
        raise ValueError("crop needs zoom 1..4 and y 0..1")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    effective = mode if mode in {"blur", "center", "face", "manual", "split", "free", "layout", "transform", "source"} else "blur"
    from .face import crop_keyframes
    keyframes = crop_keyframes(keyframes) if effective in {"manual", "face", "center", "blur"} else []
    if p and keyframes:
        if any(len(k) == 4 for k in keyframes):
            keyframes = [k if len(k) == 4 else [*k, y, zoom] for k in keyframes]
        keyframes = timeline.remap_keys([[k[0] + start, *k[1:]] for k in keyframes], p)
    animated = any(len(k) == 4 for k in keyframes)
    w, h = size
    if effective == "layout":
        layout = layout_settings(layout)
        zoom, y = 1.0, .5
        if p:
            layout = {**layout, "panes": [{**pane, "track": {"keys": timeline.remap_keys(
                [{**k, "t": k["t"] + start} for k in pane["track"]["keys"]], p)}}
                if pane.get("track") else pane for pane in layout["panes"]]}
        if rel_cuts:
            layout = {**layout, "panes": [
                {**pane, "track": {"keys": list({k["t"]: k for k in (
                    {**k, "t": k["t"] - removed_before(k["t"], rel_cuts)} for k in pane["track"]["keys"])}.values())}}
                if pane.get("track") else pane for pane in layout["panes"]]}
    if effective == "free":
        rect = crop_rect(rect)
        zoom, y = 1.0, .5
    if effective == "transform":
        transform = transform_settings(transform)
        zoom, y = 1.0, .5
    if effective == "split":
        split = split_settings(split)
        zoom, y = 1.0, 0.5
        if w > h:
            effective = "blur"
    if effective == "source":
        zoom, y = 1.0, .5
    same_aspect = abs(info.width / info.height - w / h) < 0.001
    if not animated and same_aspect and (effective == "blur" or zoom == 1 and effective in {"center", "face"}):
        effective = "scale"
    if not animated and zoom == 1 and effective in {"center", "face", "manual"} and info.width / info.height <= w / h:
        effective = "blur"

    x_expr = None
    crop_time, skipped = "t", 0
    for a, b in rel_cuts:
        crop_time += f"+{b-a:.9f}*gte(t,{a-skipped:.9f})"
        skipped += b - a
    if effective == "face" and not keyframes:
        try:
            from .face import keyframe_expression, track

            found = track(video, info, start, duration, cancel)
            if p:
                found = timeline.remap_keys([[k[0] + start, *k[1:]] for k in found], p)
            keyframes = found
            x_expr = keyframe_expression(found, info, w, h, zoom)
        except Cancelled:
            raise
        except Exception as error:
            print(f"face tracking off: {error}", file=sys.stderr)
        if not x_expr:
            effective = "center" if zoom > 1 else "blur"
    elif effective in {"manual", "face"}:
        from .face import keyframe_expression

        x_expr = keyframe_expression(keyframes, info, w, h, zoom)
        if not x_expr and not animated:
            effective = "center" if zoom > 1 else "blur"
    if x_expr and rel_cuts:
        x_expr = x_expr.replace("t-", f"({crop_time})-")

    ass_path = out_path.with_suffix(".ass")
    cta_path = out_path.with_suffix(".cta.ass")
    hook_style = (branding or {}).get("hook") or {}
    blocks = tl.get("blocks", {}) if tl else {}
    from .captions import caption_anchor, seam_handle_settings
    anchor = caption_anchor(clip, style or {}, branding or {}, size=size)
    if anchor["derived"]:
        style = {**(style or {}), "position": anchor["position"]}
    seam = seam_handle_settings(clip, branding or {})
    if (branding or {}).get("outro", {}).get("enabled") and (branding or {}).get("outro", {}).get("generate", {}).get("enabled") and not (branding or {}).get("outro", {}).get("path"):
        from .vfx import generated_outro
        from .config import merge_branding
        directory = out_path.parent.parent
        thumb = directory / "thumb.jpg"
        if not thumb.is_file():
            thumb = video.parent / "thumb.jpg"
        channel = video.stem
        metadata = thumb.parent / "project.json"
        if metadata.is_file():
            import json
            data = json.loads(metadata.read_text(encoding="utf-8"))
            channel = data.get("name") or Path(data.get("source", {}).get("original") or video.stem).stem
        card = generated_outro(thumb, (branding or {})["outro"], size, channel=channel, cancel=cancel)
        branding = merge_branding(branding, {"outro": {"path": str(card)}})
    hook = str(clip.get("hook") or "")
    overlays = overlay_settings(overlays if overlays is not None else clip.get("overlays"), kept)
    need_ass = bool(captions and words or hook_style.get("enabled") and hook.strip()
                    or any(o["kind"] == "text" for o in overlays) or seam.get("enabled") and seam.get("text"))
    fonts = None
    pass_paths = []
    try:
        ass_name = None
        if effective == "layout":
            fonts = tempfile.TemporaryDirectory(prefix="fonts-", dir=out_path.parent, ignore_cleanup_errors=True)
        if need_ass:
            caption_words = timeline.remap_words(words, p, tl["speakers"], tl["breaks"], segments=tl["segments"], captions=tl.get("captions")) if p else remap_cuts(words, cuts)
            build_ass(caption_words if captions else [], ass_path, 0 if p else start, kept if p else end - removed, style=style, size=size,
                      hook=hook, hook_style=hook_style, overlays=overlays, seam_handle=seam, tracks=tl["tracks"] if tl else None,
                      occurrences=tl.get("captions") if tl else None, hook_range=blocks.get("hook"))
            ass_name = ass_path.name
            if fonts is None:
                fonts = tempfile.TemporaryDirectory(prefix="fonts-", dir=out_path.parent, ignore_cleanup_errors=True)
            for index, path in enumerate(font_files([(style or {}).get("font", DEFAULT_STYLE["font"]), hook_style.get("font", "Arial"),
                                                *(o["font"] for o in overlays if o.get("font")),
                                                *(v["style"]["font"] for v in (tl.get("captions", {}) if tl else {}).values() if v.get("style", {}).get("font"))])):
                shutil.copy2(path, Path(fonts.name) / f"{index}-{path.name}")
        from .face import crop_size
        media = [o for o in overlays if o["kind"] != "text"]
        passes = {}
        explicit_z = tl is not None and "z" in tl
        stack_branding = branding or {}
        if explicit_z:
            timeline.layer_order(tl, overlays)
            if need_ass:
                body = ass_path.read_text(encoding="utf-8")
                header = body.split("Dialogue:", 1)[0]
                groups = {}
                text_ids = {10 + i: o["id"] for i, o in enumerate(overlays) if o["kind"] == "text"}
                for line in body.splitlines(keepends=True):
                    if not line.startswith("Dialogue:"):
                        continue
                    fields = line.split(",", 9)
                    key = "hook" if fields[3] == "Hook" else text_ids.get(int(fields[0].split(":")[1]), "captions")
                    groups.setdefault(key, []).append(line)
                for index, (key, lines) in enumerate(groups.items()):
                    path = ass_path.with_name(f"{ass_path.stem}.pass{index}.ass")
                    path.write_text(header + "".join(lines), encoding="utf-8")
                    pass_paths.append(path)
                    passes[key] = filter_graph("scale", path.name, fontsdir=Path(fonts.name).name).split(",subtitles=", 1)[1].split(",format=", 1)[0]
            ass_name = None
            branding = {k: v for k, v in (branding or {}).items() if k not in ("watermark", "bottom_banner")}
        elif blocks:
            branding = {**(branding or {})}
            for key, section in (("logo", "watermark"), ("banner", "bottom_banner")):
                if key in blocks:
                    branding[section] = {**branding.get(section, {}), "_range": blocks[key]}
        branded = sum(bool(((branding or {}).get(k) or {}).get("enabled")) for k in ("watermark", "intro", "outro", "bottom_banner"))
        branded += sum(bool(s.get("enabled")) for k, s in ((branding or {}).get("sfx") or {}).items() if isinstance(s, dict))
        overlay, overlay_inputs, overlay_videos = _overlay_graph(media, 1 + branded, size, False) if media else ("", [], [])
        extras = [t["id"] for t in tl["tracks"] if t["type"] == "video" and t["id"] != "trk_main"] if tl else []
        if explicit_z or extras:
            order = timeline.layer_order(tl, overlays) if explicit_z else [*extras, *(o["id"] for o in media)]
            overlay, overlay_inputs, overlay_videos = _stack_graph(order, tl, overlays, video, stack_branding, passes, 1 + branded, size)
        alpha = False
        graph = filter_graph(effective, ass_name=ass_name, x_expr=x_expr, size=size,
                             scaled_size=crop_size(info, w, h, zoom), y=y,
                             split=split, source_size=(info.width, info.height), rect=rect,
                             fontsdir=Path(fonts.name).name if fonts else None, layout=layout,
                              mask_dir=Path(fonts.name) if fonts else None, duration=kept, alpha=alpha,
                              transform=transform, overlay=overlay, crop_keys=keyframes, crop_time=crop_time, crop_zoom=zoom,
                              micro_zoom=bool(hook_style.get("enabled") and hook.strip() and hook_style.get("animation") == "slam" and hook_style.get("micro_zoom")))
        graph, inputs, audio, total = _branding_graph(graph, branding or {}, video, kept, size, probe_cache, alpha,
                                                     cta_path=cta_path, main_audio=bool(p))
        select = ""
        if cuts:
            select = "not(" + "+".join(f"between(t,{a:.6f},{b:.6f})" for a, b in rel_cuts) + ")"
        inputs += overlay_inputs
        mixes = [(i, o) for i, o in overlay_videos if not o["mute"] and has_audio(Path(o["path"]))]
        if mixes and (p or audio is None or has_audio(video)):
            # ponytail: overlay audio mixes into the main clip only (before intro/outro concat); needs main audio to reach a concat.
            sources = ["[0:a]"] if p or has_audio(video) else []
            chains = []
            for i, o in mixes:
                ms = round(o["start"] * 1000)
                speed = f"asetpts=PTS-STARTPTS,atempo={o['speed']:g},atrim=end={o['end'] - o['start']:.9f}," if "speed" in o else ""
                chains.append(f"[{i}:a]{speed}volume={o['volume']:g},adelay={ms}|{ms}[ova{i}]")
                sources.append(f"[ova{i}]")
            graph = graph.replace("[0:a]", "[mixa]")
            graph = ";".join(chains) + f";{''.join(sources)}amix=inputs={len(sources)}:normalize=0:duration=first[mixa];" + graph
            audio = audio or "[mixa]"
        if select:
            head = f"[0:v]select='{select}',setpts=N/FRAME_RATE/TB[cutv];"
            graph = graph.replace("[0:v]", "[cutv]")
            if has_audio(video):
                head += f"[0:a]aselect='{select}',asetpts=N/SR/TB[cuta];"
                graph = graph.replace("[0:a]", "[cuta]")
                audio = audio or "[cuta]"
            graph = head + graph
        if volume_keys and has_audio(video) and not p:
            graph = graph.replace("[0:a]", "[keya]")
            graph = f"[0:a]{volume_filters(volume_keys, start)}[keya];" + graph
            if audio is None:
                audio = "[keya]"
        fps = export_settings.source_fps(video) if export["fps"] == "source" else export["fps"]
        if p:
            head, run_inputs = _timeline_graph(video, info, tl, p, volume_keys)
            offset = len(run_inputs)
            graph = re.sub(r"\[(\d+):", lambda m: f"[{int(m[1]) + offset}:" if int(m[1]) else m[0], graph)
            graph = graph.replace("[0:v]", "[tlv]").replace("[0:a]", "[tla]")
            inputs = run_inputs + inputs
            detached = []
            muted = {t["id"] for t in tl["tracks"] if t["muted"]}
            for item in tl["audio"]:
                if item["track_id"] in muted or not has_audio(video):
                    continue
                inputs.append((video, ["-ss", f"{item['src_start']:.9f}", "-t", f"{item['src_end'] - item['src_start']:.9f}"]))
                index = len(inputs)
                ms = math.floor(item["tl_start"] * 1000 + .5)
                head += (f"[{index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                         f"asetpts=PTS-STARTPTS,atempo={item['speed']:g},volume={item['volume']:g},"
                         f"adelay={ms}|{ms}[da{index}];")
                detached.append(f"[da{index}]")
            if detached:
                graph = graph.replace("[tla]", "[dtla]")
                head += f"[tla]{''.join(detached)}amix=inputs={1 + len(detached)}:normalize=0:duration=first[dtla];"
            graph = head + graph
            audio = audio or ("[dtla]" if detached else "[tla]")
        if not p:
            graph = graph.replace("fps=30,", f"fps={fps:.8f},")
        if export["ten_bit"] and not alpha:
            graph = graph.replace("format=yuv420p", "format=yuv420p10le")
        scale = f",scale={w // 3 * 2}:{h // 3 * 2}:flags=lanczos" if export["resolution"] == "720" and mode != "source" else ""
        graph = graph.replace("[v]", "[exportframe]") + f";[exportframe]fps={fps:.8f},setparams=colorspace=bt709{scale}[v]"
        render(video, out_path, start, duration, graph, on_progress=on_progress, cancel=cancel,
               extra_inputs=inputs, audio_label=audio, total_duration=total, container=container, alpha=alpha, export=export)
    finally:
        if need_ass:
            ass_path.unlink(missing_ok=True)
        cta_path.unlink(missing_ok=True)
        for path in pass_paths:
            path.unlink(missing_ok=True)
        if fonts:
            fonts.cleanup()


def _branding_graph(graph: str, branding: dict, video: Path, duration: float,
                     size: tuple[int, int], probe_cache: dict | None = None, alpha: bool = False,
                     *, cta_path: Path | None = None, main_audio: bool = False
                     ) -> tuple[str, list[Path], str | None, float]:
    from .config import validate_branding
    from .vfx import cta_ass, outro_transition_graph, sfx_mix_graph
    outro, sfx = branding.get("outro") or {}, branding.get("sfx") or {}
    dissolve = outro.get("enabled") and outro.get("transition") == "dissolve"
    cta = outro.get("enabled") and (outro.get("cta") or {}).get("enabled")
    sounds = [(k, sfx[k]) for k in ("hook", "transition", "click") if (sfx.get(k) or {}).get("enabled")]
    active = dissolve or cta or sounds or sfx.get("main_gain", 1) != 1 or sfx.get("sfx_gain", 1) != 1
    if active:
        validate_branding({k: {field: v for field, v in section.items() if field != "_range"}
                           for k, section in branding.items()})
    graph, inputs, audio, total = _legacy_branding_graph(graph, branding, video, duration, size, probe_cache, alpha, main_audio=main_audio)
    if not active:
        return graph, inputs, audio, total
    cache = {} if probe_cache is None else probe_cache
    def seconds(key):
        section = branding.get(key) or {}
        if not section.get("enabled"):
            return 0.0
        path = Path(section["path"])
        if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
            return 3.0
        cache_key = (str(path.resolve()), path.stat().st_mtime_ns)
        if cache_key not in cache:
            cache[cache_key] = (probe(path).duration, has_audio(path))
        return cache[cache_key][0]
    intro_duration, outro_duration = seconds("intro"), seconds("outro")
    overlap = 0
    if dissolve:
        transition, overlap = outro_transition_graph(duration, outro_duration, outro.get("transition_duration", .75),
                                                     outro.get("hex", False), size)
        parts = [k for k in ("intro", "main", "outro") if k == "main" or (branding.get(k) or {}).get("enabled")]
        old = "".join(f"[{k}v][{k}a]" for k in parts) + f"concat=n={len(parts)}:v=1:a=1[v][a]"
        tail = (";[introv][introa][joinv][joineda]concat=n=2:v=1:a=1[v][a]" if intro_duration else
                ";[joinv]null[v];[joineda]anull[a]")
        graph = graph.replace(old, transition + tail)
        total -= overlap
    boundary = intro_duration + duration - overlap
    click_at = max(boundary, min(total - .2, total - 1.5 if outro.get("click_at") is None else outro["click_at"]))
    if cta and cta_path is not None:
        click_at = cta_ass(cta_path, size, total, boundary, outro["cta"], outro.get("click_at"))
        graph = graph.replace("[v]", "[precta]") + f";[precta]subtitles=filename='{cta_path.name}'[v]"
    times = {"hook": intro_duration, "transition": boundary, "click": click_at}
    delayed = []
    for name, item in sounds:
        inputs.append(Path(item["path"]))
        delayed.append((len(inputs), times[name]))
    if sounds or sfx.get("main_gain", 1) != 1:
        if audio is None:
            if main_audio or has_audio(video):
                audio = "[0:a]"
            else:
                graph += f";anullsrc=r=48000:cl=stereo,atrim=duration={total:.6f}[silent]"
                audio = "[silent]"
        graph += ";" + sfx_mix_graph(audio, delayed, total, sfx.get("main_gain", 1), sfx.get("sfx_gain", 1))
        audio = "[vfxa]"
    return graph, inputs, audio, total


def _legacy_branding_graph(graph: str, branding: dict, video: Path, duration: float,
                            size: tuple[int, int], probe_cache: dict | None = None, alpha: bool = False, *, main_audio: bool = False
                           ) -> tuple[str, list[Path], str | None, float]:
    w, h = size
    inputs = []
    sections = {}
    for key in ("watermark", "intro", "outro", "bottom_banner"):
        section = branding.get(key) or {}
        if section.get("enabled"):
            path = Path(section.get("path") or "")
            if not path.is_file():
                raise ValueError(f"{key} file not found: {section.get('path', '')}")
            image = key == "outro" and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
            inputs.append((path, ["-loop", "1", "-t", "3"]) if image else path)
            sections[key] = (len(inputs), path, section)
    if not sections:
        return graph, [], None, duration
    graph = graph.removesuffix("[v]") + "[main]"
    if "watermark" in sections:
        index, _, wm = sections["watermark"]
        wm_width = max(1, round(min(w, h) * wm.get("scale", 0.18)))
        # ponytail: cap unusually tall images to frame height; ordinary logos retain requested width.
        interval = wm.get("_range")
        enable = f":enable='between(t,{interval['start']:.3f},{interval['end']:.3f})'" if interval else ""
        graph += (f";[{index}:v]scale={wm_width}:{h}:force_original_aspect_ratio=decrease,"
                  f"format=rgba,colorchannelmixer=aa={wm.get('opacity', 0.85)}[wm];"
                  f"[main][wm]overlay=x=(W-w)*{wm.get('x', 0.95)}:y=(H-h)*{wm.get('y', 0.05)}:"
                  f"eof_action=repeat{':format=auto' if alpha else ''}{enable}[marked]")
        main = "marked"
    else:
        main = "main"
    if "bottom_banner" in sections:
        index, _, banner = sections["bottom_banner"]
        width = max(2, int(w * min(.75, banner.get("width", .75)) / 2) * 2)
        top = min(.9 - 2 / h, max(.68, banner.get("y", .76)))
        height = max(2, int(h * (.9 - top) / 2) * 2)
        interval = banner.get("_range")
        enable = f":enable='between(t,{interval['start']:.3f},{interval['end']:.3f})'" if interval else ""
        graph += (f";[{index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,format=rgba[banner];"
                  f"[{main}][banner]overlay=x=(W-w)/2:y={round(h * top)}:eof_action=repeat{enable}[bannered]")
        main = "bannered"
    if not {"intro", "outro"} & sections.keys():
        return graph + f";[{main}]null[v]", inputs, None, duration
    parts = []
    total = duration
    cache = {} if probe_cache is None else probe_cache
    for key in ("intro", "main", "outro"):
        if key != "main" and key not in sections:
            continue
        if key == "main":
            index, path, seconds = 0, video, duration
            graph += f";[{main}]setpts=PTS-STARTPTS[mainv]"
        else:
            index, path, _ = sections[key]
            cache_key = (str(path.resolve()), path.stat().st_mtime_ns)
            if cache_key not in cache:
                # ponytail: still outro lasts 3 seconds; add a duration control when variable still holds are needed.
                cache[cache_key] = ((3.0, False) if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
                                    else (probe(path).duration, has_audio(path)))
            seconds = cache[cache_key][0]
            total += seconds
            graph += (f";[{index}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
                      f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1,format=yuv420p,"
                      f"trim=duration={seconds:.6f},setpts=PTS-STARTPTS[{key}v]")
        cache_key = (str(path.resolve()), path.stat().st_mtime_ns)
        if cache_key not in cache:
            cache[cache_key] = (duration, has_audio(path))
        if (key == "main" and main_audio) or cache[cache_key][1]:
            graph += (f";[{index}:a]aresample=48000,aformat=channel_layouts=stereo,"
                      f"apad,atrim=duration={seconds:.6f},asetpts=PTS-STARTPTS[{key}a]")
        else:
            graph += (f";anullsrc=r=48000:cl=stereo,atrim=duration={seconds:.6f},"
                      f"asetpts=PTS-STARTPTS[{key}a]")
        parts.append(f"[{key}v][{key}a]")
    graph += ";" + "".join(parts) + f"concat=n={len(parts)}:v=1:a=1[v][a]"
    return graph, inputs, "[a]", total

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

from .captions import DEFAULT_STYLE, build_ass, font_files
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
    for key, choices in (("bg", ("blur", "black", "color")), ("motion", ("none", "zoom_in", "zoom_out"))):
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


def _layout_graph(layout: dict, size: tuple[int, int], source_size: tuple[int, int],
                  directory: Path, duration: float, alpha: bool = False) -> str:
    from PIL import Image, ImageDraw

    w, h = size
    sw, sh = source_size
    even = lambda value: max(2, int(value / 2) * 2)
    panes = layout["panes"]
    overlay_format = ":format=auto" if alpha else ""
    graph = f"[0:v]settb=AVTB,setpts=PTS-STARTPTS,split={len(panes) + 1}[bg]" + "".join(f"[s{i}]" for i in range(len(panes)))
    if layout["bg"] == "blur":
        graph += (f";[bg]scale={even(w / 4)}:{even(h / 4)}:force_original_aspect_ratio=increase,"
                  f"crop={even(w / 4)}:{even(h / 4)},gblur=sigma=8,scale={w}:{h},setsar=1[b0]")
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
        r = min(radius, dw / 2, dh / 2)
        graph += (f";[s{i}]crop={rw}:{rh}:{sx}:{sy},"
                  f"scale={dw}:{dh}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,"
                  f"crop={dw}:{dh},setsar=1")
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
        zoom = f"1+0.12*{fraction}" if layout["motion"] == "zoom_in" else f"1.12-0.12*{fraction}"
        graph += (f"scale=w='ceil({w}*({zoom})/2)*2':h='ceil({h}*({zoom})/2)*2':eval=frame,"
                  f"crop={w}:{h},")
    return graph + "null"


def filter_graph(mode: str, ass_name: str | None = None, x_expr: str | None = None,
                 size: tuple[int, int] = (1080, 1920), *, scaled_size: tuple[int, int] | None = None,
                 y: float = 0.5, split: dict | None = None,
                 source_size: tuple[int, int] | None = None, rect: dict | None = None,
                 fontsdir: str | None = None, layout: dict | None = None,
                  mask_dir: Path | None = None, duration: float = 1,
                  alpha: bool = False, matte: bool = False) -> str:
    w, h = size
    tail = ",fps=30,setsar=1"
    if ass_name:
        # Escape both the filtergraph and subtitles option parsers; keep paths relative.
        def escaped(value):
            value = value.replace("\\", "\\\\").replace(":", r"\:").replace("'", r"\'")
            return "".join("\\" + char if char in "\\'[],;" else char for char in value)
        tail += f",subtitles={escaped(ass_name)}"
        if fontsdir:
            tail += f":fontsdir={escaped(fontsdir)}"
        if matte:
            tail += ":alpha=1"
    tail += ",format=yuva420p" if alpha else ",format=yuv420p"

    if mode == "layout":
        if source_size is None or mask_dir is None or not math.isfinite(duration) or duration <= 0:
            raise ValueError("layout needs source dimensions, mask directory and positive duration")
        return _layout_graph(layout_settings(layout), size, source_size, mask_dir, duration, alpha) + tail + "[v]"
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
    if mode == "scale":
        return f"[0:v]scale={w}:{h}:flags=lanczos{tail}[v]"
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
    for path in extra_inputs or []:
        command += ["-i", str(path.resolve())]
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
    bg_remove: dict | None = None,
    container: str = "mp4",
    export: dict | None = None,
) -> None:
    start = float(clip["start"])
    end = float(clip["end"])
    duration = end - start
    from . import background
    bg_remove = background.settings(bg_remove)
    export = export_settings.settings(export if export is not None else export_settings.legacy(container))
    container = export["container"]
    if duration <= 0 or start < 0:
        raise ValueError("clip needs 0 <= start < end")
    if len(size) != 2 or any(not isinstance(n, int) or n < 8 or n % 2 for n in size):
        raise ValueError("output size needs two positive even dimensions >= 8")
    if cancel is not None and cancel.is_set():
        raise Cancelled("cancelled")
    if mode not in {"split", "free", "layout"} and (not math.isfinite(zoom) or not 1 <= zoom <= 4 or not math.isfinite(y) or not 0 <= y <= 1):
        raise ValueError("crop needs zoom 1..4 and y 0..1")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    effective = mode if mode in {"blur", "center", "face", "manual", "split", "free", "layout"} else "blur"
    w, h = size
    if effective == "layout":
        layout = layout_settings(layout)
        zoom, y = 1.0, .5
    if effective == "free":
        rect = crop_rect(rect)
        zoom, y = 1.0, .5
    if effective == "split":
        split = split_settings(split)
        zoom, y = 1.0, 0.5
        if w > h:
            effective = "blur"
    same_aspect = abs(info.width / info.height - w / h) < 0.001
    if same_aspect and (effective == "blur" or zoom == 1 and effective in {"center", "face"}):
        effective = "scale"
    if zoom == 1 and effective in {"center", "face", "manual"} and info.width / info.height <= w / h:
        effective = "blur"

    x_expr = None
    if effective == "face":
        try:
            from .face import keyframe_expression, track

            x_expr = keyframe_expression(track(video, info, start, duration, cancel), info, w, h, zoom)
        except Cancelled:
            raise
        except Exception as error:
            print(f"face tracking off: {error}", file=sys.stderr)
        if not x_expr:
            effective = "center" if zoom > 1 else "blur"
    elif effective == "manual":
        from .face import keyframe_expression

        x_expr = keyframe_expression(keyframes or [], info, w, h, zoom)
        if not x_expr:
            effective = "center" if zoom > 1 else "blur"

    ass_path = out_path.with_suffix(".ass")
    hook_style = (branding or {}).get("hook") or {}
    hook = str(clip.get("hook") or "")
    need_ass = bool(captions and words or hook_style.get("enabled") and hook.strip())
    fonts = None
    try:
        ass_name = None
        if effective == "layout" or bg_remove["enabled"]:
            fonts = tempfile.TemporaryDirectory(prefix="fonts-", dir=out_path.parent, ignore_cleanup_errors=True)
        matte = None
        if bg_remove["enabled"]:
            matte = Path(fonts.name) / "matte.mkv"
            background.generate(video, start, duration, background.dimensions(info.width, info.height),
                bg_remove, matte, cancel, (lambda f: on_progress(f * .3)) if on_progress else None)
        if need_ass:
            build_ass(words if captions else [], ass_path, start, end, style=style, size=size,
                      hook=hook, hook_style=hook_style)
            ass_name = ass_path.name
            if fonts is None:
                fonts = tempfile.TemporaryDirectory(prefix="fonts-", dir=out_path.parent, ignore_cleanup_errors=True)
            for index, path in enumerate(font_files([(style or {}).get("font", DEFAULT_STYLE["font"]), hook_style.get("font", "Arial")])):
                shutil.copy2(path, Path(fonts.name) / f"{index}-{path.name}")
        from .face import crop_size
        alpha = bool(matte and bg_remove["fill"] == "transparent" and export["codec"] in {"vp9", "prores4444"})
        graph = filter_graph(effective, ass_name=ass_name, x_expr=x_expr, size=size,
                             scaled_size=crop_size(info, w, h, zoom), y=y,
                             split=split, source_size=(info.width, info.height), rect=rect,
                             fontsdir=Path(fonts.name).name if fonts else None, layout=layout,
                             mask_dir=Path(fonts.name) if fonts else None, duration=duration, alpha=alpha, matte=bool(matte))
        graph, inputs, audio, total = _branding_graph(graph, branding or {}, video, duration, size, probe_cache, alpha)
        if matte:
            inputs.append(matte)
            graph = graph.replace("[0:v]", "[subject]")
            chroma = bg_remove["chroma"]
            prefix = (f"[{len(inputs)}:v]scale={info.width}:{info.height},format=gray[matte];"
                      f"[0:v]format=rgba{background.despill_filter(chroma)}[rgb];[rgb][matte]alphamerge")
            if alpha:
                prefix += "[subject];"
            else:
                prefix += (f"[cutout];color=c={bg_remove['fill_color']}:s={info.width}x{info.height}:r=30:"
                           f"d={duration:.6f},settb=AVTB[fill];[cutout]settb=AVTB[cut];"
                           "[fill][cut]overlay=shortest=1:format=auto[subject];")
            graph = prefix + graph
        fps = export_settings.source_fps(video) if export["fps"] == "source" else export["fps"]
        graph = graph.replace("fps=30,", f"fps={fps:.8f},")
        if export["ten_bit"] and not alpha:
            graph = graph.replace("format=yuv420p", "format=yuv420p10le")
        graph = graph.replace("[v]", "[exportframe]") + f";[exportframe]fps={fps:.8f},setparams=colorspace=bt709[v]"
        progress = (lambda f: on_progress(.3 + f * .7)) if matte and on_progress else on_progress
        render(video, out_path, start, duration, graph, on_progress=progress, cancel=cancel,
               extra_inputs=inputs, audio_label=audio, total_duration=total, container=container, alpha=alpha, export=export)
    finally:
        if need_ass:
            ass_path.unlink(missing_ok=True)
        if fonts:
            fonts.cleanup()


def _branding_graph(graph: str, branding: dict, video: Path, duration: float,
                    size: tuple[int, int], probe_cache: dict | None = None, alpha: bool = False
                    ) -> tuple[str, list[Path], str | None, float]:
    w, h = size
    inputs = []
    sections = {}
    for key in ("watermark", "intro", "outro"):
        section = branding.get(key) or {}
        if section.get("enabled"):
            path = Path(section.get("path") or "")
            if not path.is_file():
                raise ValueError(f"{key} file not found: {section.get('path', '')}")
            inputs.append(path)
            sections[key] = (len(inputs), path, section)
    if not sections:
        return graph, [], None, duration
    graph = graph.removesuffix("[v]") + "[main]"
    if "watermark" in sections:
        index, _, wm = sections["watermark"]
        wm_width = max(1, round(min(w, h) * wm.get("scale", 0.18)))
        # ponytail: cap unusually tall images to frame height; ordinary logos retain requested width.
        graph += (f";[{index}:v]scale={wm_width}:{h}:force_original_aspect_ratio=decrease,"
                  f"format=rgba,colorchannelmixer=aa={wm.get('opacity', 0.85)}[wm];"
                  f"[main][wm]overlay=x=(W-w)*{wm.get('x', 0.95)}:y=(H-h)*{wm.get('y', 0.05)}:"
                  f"eof_action=repeat{':format=auto' if alpha else ''}[marked]")
        main = "marked"
    else:
        main = "main"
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
                cache[cache_key] = (probe(path).duration, has_audio(path))
            seconds = cache[cache_key][0]
            total += seconds
            graph += (f";[{index}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
                      f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1,format=yuv420p,"
                      f"trim=duration={seconds:.6f},setpts=PTS-STARTPTS[{key}v]")
        cache_key = (str(path.resolve()), path.stat().st_mtime_ns)
        if cache_key not in cache:
            cache[cache_key] = (duration, has_audio(path))
        if cache[cache_key][1]:
            graph += (f";[{index}:a]aresample=48000,aformat=channel_layouts=stereo,"
                      f"apad,atrim=duration={seconds:.6f},asetpts=PTS-STARTPTS[{key}a]")
        else:
            graph += (f";anullsrc=r=48000:cl=stereo,atrim=duration={seconds:.6f},"
                      f"asetpts=PTS-STARTPTS[{key}a]")
        parts.append(f"[{key}v][{key}a]")
    graph += ";" + "".join(parts) + f"concat=n={len(parts)}:v=1:a=1[v][a]"
    return graph, inputs, "[a]", total

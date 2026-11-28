"""Shared ASS animation and ffmpeg branding graph pieces. No second render pipeline."""

from __future__ import annotations

import math
from pathlib import Path


def hook_slam_frame(t: float, duration: float = 3.25) -> tuple[float, float, float]:
    """Scale, opacity, motion amount; mirrored literally in core.js."""
    enter = min(.35, duration / 2)
    fade = max(enter, duration - .5)
    motion = 0 if t >= enter else 2 ** (-10 * max(0, t) / enter)
    alpha = max(0, min(1, (duration - t) / max(.001, duration - fade)))
    return 1 + .8 * motion, alpha, motion if t < enter else 1 - alpha


def hook_slam_tags(duration: float = 3.25) -> str:
    enter = min(.35, duration / 2)
    fade = max(enter, duration - .5)
    tags = r"\fscx180\fscy225\blur8"
    for i in range(1, 7):
        a, b = round(enter * 1000 * (i - 1) / 6), round(enter * 1000 * i / 6)
        motion = 0 if i == 6 else 2 ** (-10 * i / 6)
        tags += rf"\t({a},{b},\fscx{100 + 80 * motion:g}\fscy{100 + 125 * motion:g}\blur{8 * motion:g})"
    tags += rf"\fad(0,{round((duration - fade) * 1000)})\t({round(fade * 1000)},{round(duration * 1000)},\fscy145\blur8)"
    # ponytail: libass has no directional blur; stretch/blur plus ghost events approximate it. Use a raster layer for true motion blur.
    return tags


def outro_transition_graph(main_duration: float, outro_duration: float, transition_duration: float = .75,
                           hex: bool = False, size: tuple[int, int] = (1080, 1920)) -> tuple[str, float]:
    seconds = min(transition_duration, main_duration, outro_duration)
    offset = main_duration - seconds
    graph = ("[mainv]fps=30,settb=AVTB,setsar=1,format=yuv420p[mxf];"
             "[outrov]fps=30,settb=AVTB,setsar=1,format=yuv420p[oxf];"
             f"[mxf][oxf]xfade=transition=fade:duration={seconds:.6f}:offset={offset:.6f}[joined];"
             f"[maina][outroa]acrossfade=d={seconds:.6f}:c1=tri:c2=tri[joineda]")
    if hex:
        # Cache one procedural frame in ffmpeg's loop buffer; no PNG or disk cache needed.
        w, h = size
        edge = "lt(abs(mod(Y,48)-24),1)*lt(abs(mod(X+24*floor(Y/48),48)-24),16)+lt(abs(abs(mod(X+24*floor(Y/48),48)-24)-(24-abs(mod(Y,48)-24)/3)),1)"
        graph += (f";color=c=0xffd166:s=270x480:r=30:d=0.033333,format=rgba,"
                  f"geq=r=255:g=209:b=102:a='64*min(1,{edge})',scale={w}:{h},"
                  f"loop=loop=-1:size=1:start=0,setpts=N/30/TB,trim=duration={seconds:.6f},"
                  f"fade=t=in:st=0:d={seconds / 3:.6f}:alpha=1,"
                  f"fade=t=out:st={seconds * 2 / 3:.6f}:d={seconds / 3:.6f}:alpha=1,"
                  f"setpts=PTS+{offset:.6f}/TB[hex];"
                  f"[joined][hex]overlay=eof_action=pass:enable='between(t,{offset:.6f},{main_duration:.6f})'[joinv]")
    else:
        graph += ";[joined]null[joinv]"
    return graph, seconds


def sfx_mix_graph(audio: str, sounds: list[tuple[int, float]], duration: float,
                  main_gain: float = 1.0, sfx_gain: float = 1.0) -> str:
    for value in (main_gain, sfx_gain):
        if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 2:
            raise ValueError("audio gain needs 0..2")
    norm = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
    graph = f"{audio}{norm},volume={main_gain:g}[vfxbase]"
    labels = "[vfxbase]"
    for index, at in sounds:
        ms = round(max(0, at) * 1000)
        graph += (f";[{index}:a]{norm},asetpts=PTS-STARTPTS,volume={sfx_gain:g},"
                  f"adelay={ms}|{ms}[sfx{index}]")
        labels += f"[sfx{index}]"
    graph += (f";{labels}amix=inputs={1 + len(sounds)}:normalize=0:duration=first,"
              f"alimiter=limit=0.95:level=0:latency=1,atrim=duration={duration:.6f}[vfxa]")
    return graph


def cta_ass(path: Path, size: tuple[int, int], total: float, outro_start: float, cta: dict,
            click_at: float | None = None) -> float:
    from .captions import ASS_HEADER, ass_time
    w, h = size
    at = max(outro_start, min(total - .2, total - 1.5 if click_at is None else click_at))
    start = max(outro_start, at - .6)
    x, y = w * cta.get("x", .5), h * cta.get("y", .7)
    k = h / 1920
    header = ASS_HEADER.format(w=w, h=h, font="Arial", size=40, color="&HFFFFFF&", outline_color="&H100F0E&",
                               bold=0, outline=2, shadow=1, margin=0)
    arrow = "m 0 0 l 0 38 10 29 18 46 25 42 17 26 31 25 0 0"
    body = []
    for a, b, tags in ((start, at, rf"\move({x + 120*k:g},{y + 120*k:g},{x:g},{y:g},0,{round((at-start)*1000)})"),
                        (at, min(at + .12, total), rf"\pos({x:g},{y:g})\fscx{90*k:g}\fscy{90*k:g}"),
                        (at + .12, total, rf"\pos({x:g},{y:g})")):
        if b > a:
            body.append(f"Dialogue: 90,{ass_time(a)},{ass_time(b)},Cap,,0,0,0,,"
                        rf"{{\an7\bord2\shad2\1c&HFFFFFF&\3c&H0E0F10&\fscx{100*k:g}\fscy{100*k:g}{tags}\p1}}{arrow}" + "\n")
    ring = "m 24 0 b 37 0 48 11 48 24 48 37 37 48 24 48 11 48 0 37 0 24 0 11 11 0 24 0"
    body.append(f"Dialogue: 89,{ass_time(at)},{ass_time(min(total, at + .4))},Cap,,0,0,0,,"
                rf"{{\an5\pos({x:g},{y:g})\bord{3*k:g}\shad0\1a&HFF&\3c&H66D1FF&\fscx{40*k:g}\fscy{40*k:g}\t(0,400,\fscx{180*k:g}\fscy{180*k:g}\3a&HFF&)\p1}}{ring}" + "\n")
    path.write_text(header + "".join(body), encoding="utf-8")
    return at


def generated_outro(thumb: Path, outro: dict, size=(1080, 1920), *, channel="", cancel=None) -> Path:
    """Cache one ffmpeg-generated card; the existing still-outro slot holds it for 3s."""
    import hashlib
    import json
    import os
    import subprocess
    import tempfile
    from . import storage
    from .captions import ASS_HEADER, _escape, _hook_rectangle
    from .config import ffmpeg, validate_branding
    from .media import CREATE_NO_WINDOW, Cancelled, child_process
    validate_branding({"outro": outro})
    if not thumb.is_file():
        raise ValueError(f"outro thumbnail file not found: {thumb}")
    generated = outro.get("generate") or {}
    name = generated.get("channel") or channel or thumb.parent.name
    text = generated.get("cta_text") or "Ikuti channel"
    cta = outro.get("cta") or {}
    w, h = size
    key = hashlib.sha256(json.dumps([str(thumb.resolve()), thumb.stat().st_mtime_ns,
        thumb.stat().st_size, size, name, text, cta, 1], sort_keys=True).encode()).hexdigest()[:24]
    directory = storage.outro_cache_dir()
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{key}.png"
    if target.is_file():
        return target
    with tempfile.TemporaryDirectory(prefix="card-", dir=directory) as temporary:
        work = Path(temporary)
        x, y = w * cta.get("x", .5), h * cta.get("y", .7)
        # Keep button visible even when the cursor target is at a frame edge.
        box = (max(0, x - w * .3), max(0, y - h * .035), min(w, x + w * .3), min(h, y + h * .035))
        header = ASS_HEADER.format(w=w, h=h, font="Arial", size=64 * h / 1920,
            color="&HF3F1EC&", outline_color="&H100F0E&", bold=-1, outline=0, shadow=0, margin=round(w * .08))
        ass = header + (f"Dialogue: 0,0:00:00.00,0:00:03.00,Cap,,0,0,0,,"
            rf"{{\an5\pos({w/2:g},{h*.59:g})\fs{min(72, 1500/max(1,len(name))) * h/1920:g}}}{_escape(name)}" + "\n" +
            "Dialogue: 0,0:00:00.00,0:00:03.00,Cap,,0,0,0,," +
            rf"{{\an7\pos(0,0)\1c&H66D1FF&\p1}}{_hook_rectangle(box, .3)}" + "\n" +
            "Dialogue: 1,0:00:00.00,0:00:03.00,Cap,,0,0,0,," +
            rf"{{\an5\pos({(box[0]+box[2])/2:g},{(box[1]+box[3])/2:g})\1c&H0E0F10&\fs{min(54, 1000/max(1,len(text))) * h/1920:g}}}{_escape(text)}" + "\n")
        (work / "card.ass").write_text(ass, encoding="utf-8")
        tw, th = max(2, int(w * .84 / 2) * 2), max(2, int(h * .4 / 2) * 2)
        graph = (f"[0:v]scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1[thumb];"
                 f"color=c=0x100f0e:s={w}x{h}:d=1[bg];[bg][thumb]overlay=(W-w)/2:{round(h*.12)},"
                 "subtitles=card.ass,format=rgb24[out]")
        with child_process([ffmpeg(), "-v", "error", "-nostdin", "-y", "-i", str(thumb.resolve()),
                "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[out]", "-frames:v", "1",
                "-threads", "1", "card.png"], cancel, cwd=work, stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW) as process:
            _, error = process.communicate()
            if cancel is not None and cancel.is_set():
                raise Cancelled("outro generation cancelled")
            if process.returncode:
                raise RuntimeError(error.decode("utf-8", "replace").strip())
        os.replace(work / "card.png", target)
    return target


def compose(main_video, outro_path, hook_text, sfx_hook_path, sfx_transition_path,
            sfx_click_path=None, main_gain=1.0, sfx_gain=1.0, *, out):
    """Convenience entry into render_clip, using exactly the normal branding path."""
    from .config import validate_branding
    from .media import probe
    from .reframe import render_clip
    video, out = Path(main_video), Path(out)
    if not video.is_file():
        raise ValueError(f"main file not found: {video}")
    branding = {"outro": {"enabled": True, "path": str(Path(outro_path).resolve()), "transition": "dissolve", "hex": True},
                "hook": {"enabled": True, "animation": "slam", "duration": 3.25, "shape": "outline", "color": "#ffd166", "y": .5},
                "sfx": {name: {"enabled": bool(path), "path": str(Path(path).resolve()) if path else ""}
                        for name, path in (("hook", sfx_hook_path), ("transition", sfx_transition_path), ("click", sfx_click_path))}}
    branding["sfx"].update(main_gain=main_gain, sfx_gain=sfx_gain)
    validate_branding(branding)
    info = probe(video)
    render_clip(video, info, {"start": 0, "end": info.duration, "hook": hook_text}, [], out,
                captions=False, branding=branding)
    return out

"""Command line entry points."""

from __future__ import annotations

import argparse
import importlib.util
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

from . import __version__, storage
from .config import PROVIDERS, ffmpeg, ffprobe, find_ffmpeg, load_settings
from .llm import parse_time
from .media import CREATE_NO_WINDOW
from .pipeline import run


def _parse_segment(text: str) -> tuple[float, float]:
    if "-" not in text:
        raise argparse.ArgumentTypeError(f"expected START-END, got {text!r}")
    start_text, end_text = text.split("-", 1)
    try:
        start, end = parse_time(start_text), parse_time(end_text)
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"bad time in {text!r}") from error
    if end <= start:
        raise argparse.ArgumentTypeError(f"end must be after start in {text!r}")
    return start, end


def _printer() -> Callable[[dict], None]:
    state = {"stage": "", "when": 0.0}

    def emit(event: dict) -> None:
        now = time.monotonic()
        stage = event.get("stage", "")
        progress = float(event.get("progress") or 0.0)
        changed = stage != state["stage"]
        if not (changed or now - state["when"] > 0.5 or stage == "done"):
            return
        state["stage"] = stage
        state["when"] = now
        print(f"[{stage:<10}] {progress * 100:3.0f}%  {event.get('message', '')}", flush=True)

    return emit


def command_run(args: argparse.Namespace) -> int:
    settings = load_settings(
        provider=args.provider,
        base_url=args.base_url,
        model=args.model,
    )
    if args.min_seconds is not None:
        settings.min_seconds = args.min_seconds
    if args.max_seconds is not None:
        settings.max_seconds = args.max_seconds
    if args.whisper_model:
        settings.whisper_model = args.whisper_model
    settings.clamp()

    video = args.video
    if not video.exists():
        raise SystemExit(f"video not found: {video}")
    out_dir = args.out or Path("clips") / video.stem
    segments = args.segment or None

    print(f"clipx {__version__}")
    print(f"  video    {video}")
    print(f"  output   {out_dir.resolve()}")
    print(f"  reframe  {args.reframe or settings.reframe}")
    if not segments:
        print(f"  llm      {settings.provider} / {settings.model or '(no model)'}")
    print(f"  whisper  {settings.whisper_model}", flush=True)

    clips = run(
        video,
        out_dir,
        settings,
        direction=args.direction,
        count=args.clips,
        segments=segments,
        reframe=args.reframe,
        captions=not args.no_captions,
        transcript_path=args.transcript,
        retranscribe=args.retranscribe,
        on_event=_printer(),
    )
    print(f"\n{len(clips)} clip(s):")
    for clip in clips:
        print(f"  {clip['duration']:5.1f}s  {clip['title']}  ->  {out_dir / clip['file']}")
    print(f"\nmanifest: {out_dir / 'clips.json'}")
    return 0


def command_app(args: argparse.Namespace) -> int:
    try:
        from .desktop import main
        return main()
    except Exception as error:
        if sys.platform == "win32" and getattr(sys, "frozen", False):
            import ctypes, traceback
            detail = f"Gagal memuat modul desktop Cliepp:\n{error}\n\n{traceback.format_exc()[:800]}"
            try:
                ctypes.WinDLL("user32", use_last_error=True).MessageBoxW(None, detail, "Cliepp gagal dibuka", 0x00000010)
            except Exception:
                pass
        raise


def command_doctor(args: argparse.Namespace) -> int:
    print(f"clipx {__version__}  |  python {sys.version.split()[0]}  |  {sys.platform}")
    problems = 0

    exe = find_ffmpeg()
    if exe:
        try:
            version = subprocess.run(
                [exe, "-version"],
                capture_output=True,
                text=True,
                creationflags=CREATE_NO_WINDOW,
            ).stdout.splitlines()[0]
        except (OSError, IndexError):
            version = "(could not run)"
        print(f"ffmpeg   {exe}\n         {version}")
        try:
            print(f"ffprobe  {ffprobe()}")
        except RuntimeError as error:
            print(f"ffprobe  MISSING ({error})")
            problems += 1
    else:
        print("ffmpeg   MISSING - run: winget install Gyan.FFmpeg")
        problems += 1

    for module, label in [
        ("faster_whisper", "whisper"),
        ("mediapipe", "face"),
        ("fastapi", "web"),
        ("numpy", "numpy"),
        ("webview", "pywebview"),
        ("yt_dlp", "yt-dlp"),
    ]:
        found = importlib.util.find_spec(module) is not None
        print(f"{label:<8} {'ok' if found else 'missing'}")
        if not found and module != "mediapipe":
            problems += 1

    settings = load_settings()
    if sys.platform == "win32":
        from .desktop import has_webview2_runtime
        wv2 = "ok" if has_webview2_runtime() else "missing (install Microsoft Edge WebView2 Runtime)"
        print(f"webview2 {wv2}")
    key_state = "set" if settings.api_key else "missing"
    print(f"llm      {settings.provider} | {settings.model or '(no model)'} | key {key_state}")
    print(f"         {settings.base_url}")
    print(f"clips    {settings.min_seconds:.0f}-{settings.max_seconds:.0f}s, "
          f"{settings.clip_count} by default")
    s_info = storage.summary()
    print(f"storage  mode={s_info['mode']} | config={s_info['config_dir']}")
    print(f"         data={s_info['data_dir']}")
    print(f"         projects={s_info['projects_dir']} | exports={s_info['exports_dir'] or '(per-project/prompt)'}")
    print(f"         models={s_info['models_dir']} | cache={s_info['cache_dir']} | temp={s_info['temp_dir']}")
    return 1 if problems else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="clipx",
        description="Turn a local video into 9:16 captioned clips.",
    )
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)

    run_parser = sub.add_parser("run", help="clip a video end to end")
    run_parser.add_argument("video", type=Path)
    run_parser.add_argument("-o", "--out", type=Path, help="output folder")
    run_parser.add_argument("-n", "--clips", type=int, help="how many highlights")
    run_parser.add_argument("--min", "--min-seconds", dest="min_seconds", type=float)
    run_parser.add_argument("--max", "--max-seconds", dest="max_seconds", type=float)
    run_parser.add_argument("-d", "--direction", default="", help="free-text steering for the LLM")
    run_parser.add_argument("--reframe", choices=["blur", "center", "face"])
    run_parser.add_argument("--provider", choices=list(PROVIDERS))
    run_parser.add_argument("--model")
    run_parser.add_argument("--base-url")
    run_parser.add_argument("--whisper-model")
    run_parser.add_argument("--transcript", type=Path, help="reuse or write a transcript JSON")
    run_parser.add_argument("--retranscribe", action="store_true")
    run_parser.add_argument("--no-captions", action="store_true")
    run_parser.add_argument(
        "--segment",
        action="append",
        metavar="START-END",
        help="skip the LLM, e.g. --segment 1:20-2:05 (repeatable)",
    )
    run_parser.set_defaults(func=command_run)

    doctor_parser = sub.add_parser("doctor", help="check ffmpeg, deps and config")
    doctor_parser.set_defaults(func=command_doctor)
    app_parser = sub.add_parser("app", help="desktop app")
    app_parser.set_defaults(func=command_app)
    return parser


def main(argv: list[str] | None = None) -> int:
    if argv is None and getattr(sys, "frozen", False) and len(sys.argv) == 1:
        argv = ["app"]
    args = build_parser().parse_args(argv)
    if getattr(args, "segment", None):
        args.segment = [_parse_segment(text) for text in args.segment]
    try:
        return args.func(args)
    except RuntimeError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
        return 130

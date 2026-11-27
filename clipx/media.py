"""ffprobe wrapper: duration plus rotation-aware display size."""

from __future__ import annotations

import json
import subprocess
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from .config import ffprobe

CREATE_NO_WINDOW = 0x08000000


class Cancelled(RuntimeError):
    pass


@contextmanager
def child_process(args: list[str], cancel: threading.Event | None = None, **kwargs):
    """Own pipes/process and interrupt even a blocked pipe read on cancellation."""
    if cancel is not None and cancel.is_set():
        raise Cancelled("cancelled")
    process = subprocess.Popen(args, **kwargs)
    done = threading.Event()

    def interrupt() -> None:
        while not done.wait(0.05):
            if cancel.is_set():
                if process.poll() is None:
                    try:
                        process.kill()
                    except OSError:
                        pass
                return

    watcher = threading.Thread(target=interrupt, daemon=True) if cancel is not None else None
    try:
        if watcher:
            watcher.start()
        yield process
    finally:
        done.set()
        if watcher and watcher.ident is not None:
            watcher.join()
        try:
            if process.poll() is None:
                try:
                    process.kill()
                except OSError:
                    pass
            process.wait()
        finally:
            for pipe in (process.stdin, process.stdout, process.stderr):
                if pipe is not None:
                    pipe.close()


def run_quiet(args: list[str]) -> str:
    try:
        proc = subprocess.run(
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=CREATE_NO_WINDOW,
            timeout=60,
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f"{args[0]} timed out after 60 seconds") from error
    if proc.returncode != 0:
        raise RuntimeError(f"{args[0]} failed: {proc.stderr.strip()[:800]}")
    return proc.stdout


@dataclass
class VideoInfo:
    path: Path
    duration: float
    width: int
    height: int


def has_audio(path: Path) -> bool:
    raw = run_quiet([ffprobe(), "-v", "error", "-select_streams", "a:0",
                     "-show_entries", "stream=index", "-of", "json", str(path)])
    return bool(json.loads(raw).get("streams"))


def probe(path: Path) -> VideoInfo:
    raw = run_quiet(
        [
            ffprobe(),
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,duration:stream_side_data=rotation:format=duration",
            "-of",
            "json",
            str(path),
        ]
    )
    data = json.loads(raw)
    streams = data.get("streams") or []
    if not streams:
        raise RuntimeError(f"no video stream in {path.name}")
    stream = streams[0]
    width = int(stream.get("width") or 0)
    height = int(stream.get("height") or 0)
    for side in stream.get("side_data_list") or []:
        try:
            rotation = abs(int(float(side.get("rotation", 0))))
        except (TypeError, ValueError):
            continue
        if rotation % 180 == 90:
            width, height = height, width
    duration = 0.0
    for value in (stream.get("duration"), (data.get("format") or {}).get("duration")):
        try:
            duration = float(value)
            break
        except (TypeError, ValueError):
            continue
    if duration <= 0:
        raise RuntimeError(f"could not read duration of {path.name}")
    if width <= 0 or height <= 0:
        raise RuntimeError(f"could not read size of {path.name}")
    return VideoInfo(path=path, duration=duration, width=width, height=height)

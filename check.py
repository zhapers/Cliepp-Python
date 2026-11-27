"""One runnable check for the non-trivial logic. `python check.py`"""

from __future__ import annotations

import json
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
import urllib.error

from clipx.captions import ass_time, build_ass, caption_events, chunk_words
from clipx.config import find_ffmpeg
from clipx.llm import _extract_json, _parse_body, normalize_clips
from clipx.media import CREATE_NO_WINDOW, VideoInfo, has_audio, probe
from clipx.pipeline import slugify
from clipx.face import crop_size, keyframe_expression, path_expression
from clipx.reframe import filter_graph, render_clip

PASSED = 0


def check(name: str, condition: bool, detail: str = "") -> None:
    global PASSED
    if not condition:
        raise AssertionError(f"{name} failed {detail}".strip())
    PASSED += 1
    print(f"  ok  {name}")


def test_clip_validation() -> None:
    print("clip validation")
    clips = normalize_clips(
        [
            {"start": "0:02", "end": "0:20", "title": "padded to the floor"},
            {"start": 40, "end": 200, "title": "clamped and trimmed"},
            {"start": 20, "end": 60, "title": "overlaps the first"},
            {"start": 90, "end": 200, "title": "too short at the end"},
            {"start": -5, "end": 5, "title": "tiny"},
        ],
        duration=100,
        min_seconds=30,
        max_seconds=90,
        limit=5,
    )
    starts = [clip["start"] for clip in clips]
    check("sorted", starts == sorted(starts), starts)
    check("no overlap", all(a["end"] <= b["start"] + 0.001 for a, b in zip(clips, clips[1:])))
    check("duration floor", all(clip["end"] - clip["start"] >= 29.9 for clip in clips))
    check("duration ceiling", all(clip["end"] - clip["start"] <= 90.1 for clip in clips))
    check("clamped to video", all(0 <= clip["start"] < clip["end"] <= 100 for clip in clips))
    check("mm:ss parsed", clips[0]["start"] == 2.0, clips[0]["start"])
    check("fragments dropped", len(clips) == 2, len(clips))
    check("limit respected", len(normalize_clips(
        [{"start": i * 10, "end": i * 10 + 30} for i in range(6)], 200, 30, 90, 2
    )) == 2)
    normalized = normalize_clips([{"start": 0, "end": 30, "title": "Fallback"}], 100, 30, 90, 1)[0]
    check("missing hook falls back to title", normalized["hook"] == "Fallback" and normalized["description"] == "")
    normalized = normalize_clips([{"start": 0, "end": 30, "hook": "x" * 200,
                                    "description": "y" * 3000}], 100, 30, 90, 1)[0]
    check("generated hook fields truncated", len(normalized["hook"]) == 120 and len(normalized["description"]) == 2200)


def test_json_extract() -> None:
    print("llm json")
    payload = _extract_json('```json\n{"clips": [{"start": 1, "end": 2}]}\n```')
    check("fenced json", payload["clips"][0]["end"] == 2)
    payload = _extract_json('Sure! {"clips": []} hope that helps')
    check("json inside prose", payload["clips"] == [])
    body = _parse_body('{"choices": [1]}data: [DONE]\n\n')
    check("json body with trailing sse", body["choices"] == [1])


def test_captions() -> None:
    print("captions")
    check("ass clock", ass_time(3661.234) == "1:01:01.23", ass_time(3661.234))
    words = [
        {"s": 10.0, "e": 10.4, "w": "hello"},
        {"s": 10.4, "e": 10.8, "w": "world"},
        {"s": 11.6, "e": 12.0, "w": "again"},
    ]
    chunks = chunk_words(words, max_words=3, max_gap=0.7)
    check("pause splits chunks", [len(chunk) for chunk in chunks] == [2, 1], chunks)
    check("max words", all(len(chunk) <= 2 for chunk in chunk_words(
        words * 3, max_words=2, max_gap=9, max_span=99
    )))

    events = caption_events(words, clip_start=10.0, clip_end=14.0)
    check("one event per word", len(events) == 3, len(events))
    check("relative to clip", abs(events[0].start) < 1e-6, events[0].start)
    check("events do not overlap", all(a.end <= b.start + 1e-6 for a, b in zip(events, events[1:])))
    check("active word marked", "\\c&H00D7FF&" in events[0].text and "hello" in events[0].text)
    check("active word moves", events[2].text.index("again") > events[2].text.index("\\c&H00D7FF&"))
    check("stays inside clip", events[-1].end <= 4.0 + 1e-6, events[-1].end)
    shifted = caption_events(words, 10, 14, style={"x": 0.25, "animation": "none"})
    check("caption x shifts position", r"\pos(270,1497.6)" in shifted[0].text, shifted[0].text)
    clamped = caption_events(words, 10, 14, style={"x": -1, "position": 2, "animation": "none"})
    check("caption coordinates clamp", r"\pos(0,1920)" in clamped[0].text)

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "cap.ass"
        count = build_ass(words, path, 10.0, 14.0)
        body = path.read_text(encoding="utf-8")
        check("ass event count", count == 3 and body.count("Dialogue:") == 3)
        check("ass header", "PlayResY: 1920" in body and "Style: Cap" in body)
        count = build_ass([], path, 10, 12, hook="Opening hook", hook_style={"enabled": True, "duration": 3})
        body = path.read_text(encoding="utf-8")
        check("hook-only ASS duration", count == 1 and "Dialogue: 1,0:00:00.00,0:00:02.00,Hook" in body)
        check("hook ASS style and placement", "Style: Hook,Arial,84" in body and
              r"\an5\pos(540,422.4)\fad(150,150)" in body)
        build_ass([], path, 0, 5, hook="Opening", hook_style={"enabled": False})
        check("disabled hook no event", "Style: Hook" not in path.read_text() and "Dialogue:" not in path.read_text())
        build_ass([], path, 0, 5, hook="  ", hook_style={"enabled": True})
        check("empty hook no event", "Dialogue:" not in path.read_text())
        build_ass([], path, 0, 5, size=(1080, 1080), hook="Opening", hook_style={"enabled": True})
        check("hook size scales like captions", "Style: Hook,Arial,47.25" in path.read_text())


def test_face_expression() -> None:
    print("face path")
    keyframes = [(0.0, 100.0), (1.0, 200.0), (3.0, 140.0)]
    expression = path_expression(keyframes, max_x=420)
    check("no quotes", "'" not in expression, expression)
    inner = expression[len("clip("):].rsplit(",0,", 1)[0]
    base = float(inner.split("+")[0])
    terms = []
    for term in inner.split("+")[1:]:
        match = re.fullmatch(r"\((-?[\d.]+)\)\*clip\(t-([\d.]+),0,([\d.]+)\)", term)
        if not match:
            raise AssertionError(f"bad term {term!r}")
        terms.append(tuple(float(value) for value in match.groups()))

    def value_at(t: float) -> float:
        return base + sum(slope * max(0.0, min(t - start, span)) for slope, start, span in terms)

    for t, expected in [(0.0, 100.0), (0.5, 150.0), (1.0, 200.0), (2.0, 170.0), (3.0, 140.0)]:
        check(f"path at {t}s", abs(value_at(t) - expected) < 0.6, value_at(t))
    check("single keyframe is constant", path_expression([(0.0, 12.0)], 400) == "clip(12.0,0,400)")
    for width, height, zoom in ((1280, 720, 1), (721, 1281, 1.5), (720, 1280, 4)):
        info = VideoInfo(Path("source.mp4"), 10, width, height)
        sw, sh = crop_size(info, 1080, 1920, zoom)
        check(f"zoom crop bounds {width}x{height}/{zoom}",
              sw >= 1080 and sh >= 1920 and sw % 2 == sh % 2 == 0)
    square = VideoInfo(Path("source.mp4"), 10, 1000, 1000)
    check("zoom keyframes use scaled width", keyframe_expression([[0, .5]], square, 1080, 1080, 2)
          == "clip(540.0,0,1080)")
    zoom_graph = filter_graph("manual", x_expr="clip(50,0,1080)", size=(1080, 1080),
                              scaled_size=(2160, 2160), y=.25)
    check("zoom graph vertical crop", "scale=2160:2160" in zoom_graph and "y=270.000" in zoom_graph)


def test_filters() -> None:
    print("filter graph")
    blur = filter_graph("blur", ass_name="cap.ass")
    check("blur overlays", "overlay=" in blur and "gblur" in blur)
    check("subtitles relative", "subtitles=cap.ass" in blur and "[v]" in blur)
    center = filter_graph("center")
    check("center crops", "crop=1080:1920" in center)
    face = filter_graph("face", x_expr="clip(t,0,10)")
    check("face crop expression", "x='clip(t,0,10)'" in face)


def test_slug() -> None:
    print("filenames")
    check("slug", slugify("Harga Naik! (2026)") == "harga-naik-2026", slugify("Harga Naik! (2026)"))
    check("non-latin falls back", slugify("\u0410\u0411\u0412") == "")


def test_project_api() -> None:
    from fastapi.testclient import TestClient
    from clipx import config, project, reframe, web
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        pid, cid = "abc123def456", "def456abc123"
        data = {"id": pid, "name": "test", "updated": "2026-01-01", "status": "ready",
                "source": {"duration": 10}, "renders": [],
                "clips": [{"id": cid, "start": 0, "end": 3, "title": "Original",
                           "crop": {"mode": "manual", "keyframes": [[0, .3]], "zoom": 2, "y": .25},
                           "style": {"words": {"0": {"color": "#FFFFFF"}}}}]}
        project._write_json(root / "projects" / pid / "project.json", data)
        logo = root / "logo.png"
        logo.write_bytes(b"configured-image")
        with patch.object(config, "APP_DIR", root), patch.object(web, "APP_DIR", root), \
             patch.object(project, "PROJECTS_DIR", root / "projects"), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            check("branding global defaults", client.get("/api/branding").json()["watermark"]["x"] == .95)
            response = client.put("/api/branding", json={"watermark": {"enabled": True, "path": str(logo)}})
            check("branding global atomic save", response.status_code == 200 and (root / "branding.json").is_file())
            check("branding invalid enabled path", client.put("/api/branding", json={
                "intro": {"enabled": True, "path": str(root / "missing.mp4")}}).status_code == 400)
            response = client.put(f"/api/projects/{pid}/branding", json={"watermark": {"x": .2}})
            check("branding section merge", response.status_code == 200 and
                  response.json()["effective"]["watermark"]["path"] == str(logo))
            image = client.get("/media/branding/watermark", params={"pid": pid, "path": "ignored"})
            check("branding serves configured image only", image.content == b"configured-image" and
                  image.headers["cache-control"] == "no-store")
            response = client.get(f"/api/projects/{pid}").json()
            check("project exposes branding", response["branding"] == {"watermark": {"x": .2}} and
                  response["branding_effective"]["watermark"]["x"] == .2)
            response = client.post(f"/api/projects/{pid}/clips/{cid}/duplicate")
            duplicated = response.json()
            check("duplicate new id and title", response.status_code == 200 and duplicated["id"] != cid and
                  duplicated["title"] == "Original (copy)")
            project.update(pid, lambda p: p["clips"][1]["crop"]["keyframes"][0].__setitem__(1, .8))
            current = project.load(pid)
            check("duplicate deep copy and order", current["clips"][0]["id"] == cid and
                  current["clips"][0]["crop"]["keyframes"] == [[0, .3]])
            check("crop zoom rejects out of range", client.patch(f"/api/projects/{pid}/clips/{cid}",
                  json={"crop": {"mode": "center", "zoom": 4.1}}).status_code == 400)
            check("crop accepts zoom and y", client.patch(f"/api/projects/{pid}/clips/{cid}",
                  json={"crop": {"mode": "center", "zoom": 1.5, "y": .3}}).status_code == 200)
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"crop": {"mode": "split"}})
            check("split defaults accepted", response.status_code == 200 and response.json()["crop"]["split"]["ratio"] == .35)
            for layout in ({"a": {"x": .8, "y": 0, "w": .3, "h": .3}},
                           {"b": {"x": 0, "y": 0, "w": .04, "h": .5}},
                           {"ratio": .1}, {"swap": "true"}, {"a": {}}, None):
                response = client.patch(f"/api/projects/{pid}/clips/{cid}",
                                        json={"crop": {"mode": "split", "split": layout}})
                check("invalid split returns 400", response.status_code == 400)
            copied = client.post(f"/api/projects/{pid}/clips/{cid}/duplicate").json()
            check("duplicate copies split", copied["crop"]["split"] == reframe.split_settings())
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"crop": {
                "mode": "free", "rect": {"x": .1, "y": .2, "w": .5, "h": .6, "unknown": 1}, "unknown": 1}})
            check("free crop known keys only", response.status_code == 200 and "unknown" not in response.json()["crop"]
                  and "unknown" not in response.json()["crop"]["rect"])
            check("free crop invalid rectangle", client.patch(f"/api/projects/{pid}/clips/{cid}", json={"crop": {
                "mode": "free", "rect": {"x": .9, "y": 0, "w": .5, "h": 1}}}).status_code == 400)
            check("image dialog accepted", web.DialogInput(kind="image").kind == "image")
            response = client.put(f"/api/projects/{pid}/branding", json={})
            check("empty branding inherits global", response.json()["override"] == {} and
                  response.json()["effective"]["watermark"]["x"] == .95)
            check("PATCH hook length limit", client.patch(f"/api/projects/{pid}/clips/{cid}",
                  json={"hook": "h" * 121}).status_code == 422)
            check("PATCH description length limit", client.patch(f"/api/projects/{pid}/clips/{cid}",
                  json={"description": "d" * 2201}).status_code == 422)
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"hook": "h" * 120, "description": "keep"})
            check("PATCH hook valid limit", response.status_code == 200 and len(response.json()["hook"]) == 120)
            project.update(pid, lambda p: p.update(language="en", options={"title_language": "Indonesian"}))
            project.update(pid, lambda p: p["clips"][0].update(words={"en": [
                {"w": "outside", "s": 8, "e": 9}, {"w": "manual", "s": 1, "e": 2}]}))
            from clipx import llm
            def hook_chat(settings, messages, timeout=None, cancel=None):
                assert timeout == 60
                prompt = json.loads(messages[-1]["content"])
                assert prompt["transcript"] == "manual" and prompt["language"] == "Indonesian"
                return '{"hook":"Fresh hook","description":"Fresh description #Test #Video #Shorts"}'
            with patch.object(llm, "chat", side_effect=hook_chat):
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook", json={"fields": ["hook"]})
            check("hook endpoint uses manual words and selected field", response.status_code == 200 and
                  response.json()["hook"] == "Fresh hook" and response.json()["description"] == "keep")
            project.update(pid, lambda p: p["clips"][0].pop("words"))
            project._write_json(root / "projects" / pid / "transcript.json", {"segments": [{"words": [
                {"w": "transcript", "s": 1, "e": 2}, {"w": "outside", "s": 5, "e": 6}]}]})
            with patch.object(llm, "chat", return_value='{}') as hook_call:
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook")
            check("hook default fields and transcript fallback", response.status_code == 200 and
                  response.json()["hook"] == "Original" and response.json()["description"] == "" and
                  json.loads(hook_call.call_args.args[1][-1]["content"])["transcript"] == "transcript")
            with patch.object(llm, "chat", side_effect=RuntimeError("test LLM error")):
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook", json={})
            check("hook LLM failure is 502", response.status_code == 502 and "test LLM error" in response.text)
            check("hook semaphore released after failure", web._hook_busy.acquire(blocking=False))
            check("hook second slot available", web._hook_busy.acquire(blocking=False))
            try:
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook", json={})
                check("hook busy returns 429", response.status_code == 429 and response.json()["detail"] == "busy")
            finally:
                web._hook_busy.release()
                web._hook_busy.release()
            check("hook branding validation", client.put("/api/branding", json={"hook": {
                "enabled": True, "duration": 2, "shape": "outline"}}).status_code == 200 and
                  client.put("/api/branding", json={"hook": {"duration": 11}}).status_code == 400)
            branding_file = root / "branding.json"
            branding_file.write_text("{bad JSON", encoding="utf-8")
            check("corrupt branding JSON uses defaults", config.load_branding() == config.BRANDING_DEFAULTS)
            moved_logo = str(root / "moved.png")
            project._write_json(branding_file, {"unknown": {}, "watermark": {
                "enabled": True, "path": moved_logo, "x": "0.3", "y": float("nan"),
                "scale": 2, "opacity": .4, "unknown": 1}, "intro": {"enabled": "yes", "path": 123}})
            loaded = config.load_branding()
            check("branding invalid fields use individual defaults", loaded["watermark"] == {
                **config.BRANDING_DEFAULTS["watermark"], "enabled": True, "path": moved_logo, "opacity": .4}
                  and loaded["intro"] == config.BRANDING_DEFAULTS["intro"] and "unknown" not in loaded)
            check("missing logo preserves branding settings", loaded["watermark"]["enabled"] and
                  loaded["watermark"]["path"] == moved_logo)
            project._write_json(branding_file, {"watermark": {"enabled": False, "path": str(logo)}})
            check("disabled watermark returns 404", client.get("/media/branding/watermark").status_code == 404)
            nonimage = root / "private.txt"
            nonimage.write_text("not an image", encoding="utf-8")
            project._write_json(branding_file, {"watermark": {"enabled": True, "path": str(nonimage)}})
            check("non-image watermark returns 404", client.get("/media/branding/watermark").status_code == 404)
            project._write_json(branding_file, {"hook": {"enabled": "yes", "size": "84", "duration": float("nan"),
                                "color": "red", "font": "", "shape": "wrong", "y": .4}})
            check("hook corrupt fields default independently", config.load_branding()["hook"] == {
                **config.BRANDING_DEFAULTS["hook"], "y": .4})
            check("fonts endpoint reads installed Arial", "Arial" in client.get("/api/fonts").json()["fonts"])
            srt = "1\n00:00:01,000 --> 00:00:03,000\naa bbbbbb\n\n2\n00:00:04,000 --> 00:00:05,000\nSecond cue\n"
            project._write_json(root / "projects" / pid / "transcript.id.json", {"segments": []})
            response = client.post(f"/api/projects/{pid}/transcript/srt", json={"content": srt, "language": "en"})
            transcript = json.loads((root / "projects" / pid / "transcript.json").read_text())
            check("SRT import saves and invalidates translations", response.status_code == 200 and
                  response.json()["languages"] == ["en"] and transcript["model"] == "srt" and
                  not (root / "projects" / pid / "transcript.id.json").exists())
            check("SRT proportional word timing", transcript["segments"][0]["words"] == [
                {"w": "aa", "s": 1.0, "e": 1.5}, {"w": "bbbbbb", "s": 1.5, "e": 3.0}])
            check("SRT invalid cues return 400", client.post(f"/api/projects/{pid}/transcript/srt",
                  json={"content": "no cues"}).status_code == 400)
            srt_path = root / "input.srt"
            srt_path.write_text(srt, encoding="utf-8-sig")
            check("SRT path import", client.post(f"/api/projects/{pid}/transcript/srt",
                  json={"path": str(srt_path)}).status_code == 200)
            check("SRT keeps existing language", project.load(pid)["language"] == "en")
            response = client.post(f"/api/projects/{pid}/transcript/srt", json={"content": srt, "language": "id"})
            check("SRT merges language list", response.json()["languages"] == ["en", "id"])
            check("SRT content length bounded", client.post(f"/api/projects/{pid}/transcript/srt",
                  json={"content": "x" * (5 * 1024 * 1024 + 1)}).status_code == 422)
            from clipx import pipeline
            source = root / "source.mp4"
            project.update(pid, lambda p: p["source"].update(path=str(source)))
            media = []
            for kind in ("thumbs", "strips", "waves"):
                path = project.project_dir(pid) / kind / f"{cid}-old.cache"
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(b"cache")
                media.append(path)
            with patch.object(pipeline, "probe", return_value=VideoInfo(source, 10, 640, 360)), \
                 patch.object(pipeline, "transcribe", side_effect=AssertionError("SRT invoked Whisper")), \
                 patch.object(pipeline, "suggest_clips", return_value=[{"start": 1, "end": 3, "title": "SRT"}]):
                analyzed = pipeline.analyze(pid, config.Settings())
            check("analyze retains SRT without whisper", analyzed["status"] == "ready" and
                  json.loads((root / "projects" / pid / "transcript.json").read_text())["model"] == "srt")
            check("reanalyze removes old clip media", not any(path.exists() for path in media))
            with patch.object(config, "ENV_FILE", root / ".env"), patch.dict(os.environ, {}, clear=False):
                response = client.post("/api/settings/output", json={"output_dir": str(root)})
                check("output settings persist", response.status_code == 200 and
                      client.get("/api/config").json()["output_dir"] == str(root) and
                      "CLIPX_OUTPUT_DIR=" in (root / ".env").read_text())
                check("output setting rejects relative path", client.post("/api/settings/output",
                      json={"output_dir": "relative"}).status_code == 400)
                check("output setting clear", client.post("/api/settings/output", json={"output_dir": ""}).status_code == 200)


def test_cleanup() -> None:
    from fastapi.testclient import TestClient
    from clipx import project, web
    with tempfile.TemporaryDirectory(prefix="clipx-cleanup-") as folder:
        root = Path(folder)
        pid, cid, removed = "abc123def456", "def456abc123", "123abc456def"
        directory = root / "projects" / pid
        renders = directory / "renders"
        renders.mkdir(parents=True)
        kept = renders / "old-project-name.mp4"
        kept.write_bytes(b"keep")
        orphan = renders / "orphan.mp4"
        orphan.write_bytes(b"orphan")
        partial = renders / "render.partial.mp4"
        partial.write_bytes(b"partial")
        temporary = directory / "project.tmp"
        temporary.write_bytes(b"temporary")
        render_temporary = renders / "render.tmp"
        render_temporary.write_bytes(b"temporary")
        fonts = renders / "fonts-leftover"
        fonts.mkdir()
        (fonts / "font.ttf").write_bytes(b"font")
        caches, stale = [], []
        for kind in ("thumbs", "strips", "waves"):
            (directory / kind).mkdir()
            for clip_id, paths in ((cid, caches), (removed, stale)):
                path = directory / kind / f"{clip_id}-cache.bin"
                path.write_bytes(b"cache")
                paths.append(path)
        data = {"id": pid, "updated": "2026-01-01", "status": "rendering", "clips": [{"id": cid}],
                "renders": [{"id": removed, "file": "renders/old-project-name.mp4"}]}
        project._write_json(directory / "project.json", data)
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(web, "APP_DIR", root):
            with TestClient(web.app, base_url="http://127.0.0.1") as client:
                check("startup sweep preserves referenced legacy render and clip caches", kept.exists() and
                      all(path.exists() for path in caches))
                check("startup sweep removes unused renders fonts partials and tmp", not any(path.exists() for path in
                      [orphan, partial, temporary, render_temporary, fonts, *stale]))
                check("startup sweep marks interrupted project", project.load(pid)["status"] == "error")
                with kept.open("rb"):
                    response = client.delete(f"/api/projects/{pid}/renders/{removed}")
                    check("delete render removes entry even while file open", response.status_code == 200 and
                          not project.load(pid)["renders"] and (os.name != "nt" or kept.exists()))
                project.sweep()
                check("startup sweep removes unlocked orphan", not kept.exists())
                response = client.delete(f"/api/projects/{pid}/clips/{cid}")
                check("delete clip removes all media caches", response.status_code == 200 and
                      not any(path.exists() for path in caches) and not project.load(pid)["clips"])
                locked = directory / "thumbs" / f"{cid}-locked.jpg"
                locked.write_bytes(b"cache")
                with locked.open("rb"):
                    web._prune_media(locked.with_name(f"{cid}-new.jpg"), cid)
                    check("prune tolerates open cache file", os.name != "nt" or locked.exists())
                with patch.object(Path, "unlink", side_effect=PermissionError("locked")):
                    web._prune_media(locked.with_name(f"{cid}-new.jpg"), cid)
                check("prune tolerates OSError", True)
                with patch.object(project.shutil, "rmtree"), patch.object(project.threading, "Timer") as timer:
                    project.delete(pid)
                    check("project delete schedules one daemon retry", timer.call_count == 1 and
                          timer.call_args.args == (30, project._retry_delete) and
                          timer.call_args.kwargs["args"] == (directory,) and timer.return_value.daemon is True and
                          timer.return_value.start.call_count == 1)
                project._retry_delete(directory)
                check("project delete retry removes leftovers", not directory.exists())
            with web._media_slots, web._media_slots:
                def preview_run(*args, **kwargs):
                    assert not web._media_slots.acquire(blocking=False)
                    raise subprocess.TimeoutExpired(args[0], 60)
                with patch.object(web.subprocess, "run", side_effect=preview_run):
                    try:
                        web._media_run(["pipe:1"])
                    except web.HTTPException as error:
                        check("preview semaphore caps at three and reports timeout", error.status_code == 504)
                check("preview slot released after failure", web._media_slots.acquire(blocking=False))
                web._media_slots.release()


def test_desktop_drop() -> None:
    import ast
    import threading
    from unittest.mock import MagicMock
    from webview.dom import DOMEventHandler
    from webview.dom import element
    from webview.dom.dom import DOM
    from clipx import desktop
    tree = ast.parse(Path(desktop.__file__).read_text(encoding="utf-8"))
    main = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "main")
    factory = ast.parse("def bind(window, closing):\n    body = None\n").body[0]
    factory.body.extend(node for node in main.body if isinstance(node, ast.FunctionDef) and
                        node.name in {"loaded", "dropped"})
    factory.body.append(ast.parse("return loaded, dropped").body[0])
    state = {"paths": ["video.mp4"], "num_listeners": 0}
    namespace = {"json": json, "DOMEventHandler": DOMEventHandler, "_dnd_state": state}
    exec(compile(ast.fix_missing_locations(ast.Module(body=[factory], type_ignores=[])), "desktop-drop", "exec"), namespace)
    window = MagicMock()
    window.evaluate_js.side_effect = lambda code: "handler" if "var handlerId" in code else []
    window.dom = DOM(window)
    closing = threading.Event()
    loaded, dropped = namespace["bind"](window, closing)
    with patch.object(element, "_dnd_state", state):
        loaded()
        window.dom._elements.clear()  # pywebview resets this on every page load.
        loaded()
        check("desktop drop rebinds after DOM reset", "body" in window.dom._elements and
              len(window.dom._elements["body"]._event_handlers["drop"]) == 1 and state["num_listeners"] == 1)
        calls = window.evaluate_js.call_count
        dropped({"dataTransfer": {"files": [{"name": "video.mp4", "pywebviewFullPath": "C:/video.mp4"}]}})
        check("desktop drop uses run_js without waiting for result", window.run_js.call_args.args[0].startswith(
              "window.dispatchEvent") and window.evaluate_js.call_count == calls and not state["paths"])
        closing.set()
        loaded()
        check("desktop drop skips binding during shutdown", window.evaluate_js.call_count == calls)


def test_probe_timeout() -> None:
    from clipx import media
    with patch.object(media.subprocess, "run", side_effect=subprocess.TimeoutExpired("ffprobe", 60)) as run:
        try:
            media.run_quiet(["ffprobe"])
        except RuntimeError as error:
            check("probe timeout clear error", str(error) == "ffprobe timed out after 60 seconds")
        else:
            raise AssertionError("probe timeout not raised")
        check("probe timeout bounded", run.call_args.kwargs["timeout"] == 60)


def test_model_fallback() -> None:
    from clipx import config, llm, web
    from fastapi.testclient import TestClient
    def reply(text="OK", model="second"):
        return io.BytesIO(json.dumps({"model": model, "choices": [{"message": {"content": text}}]}).encode())
    def failure(code):
        return urllib.error.HTTPError("http://127.0.0.1/v1", code, "failed", {}, io.BytesIO(b"model unavailable"))
    settings = config.Settings(model="first", base_url="http://127.0.0.1/v1", fallback_mode="auto",
                               fallback_models=["second"])
    answered = []
    token = llm.on_model.set(answered.append)
    try:
        with patch.object(llm.urllib.request, "urlopen", side_effect=[failure(500), reply()]) as request:
            result = llm.chat(settings, [])
        check("auto fallback on 500", result == "OK" and result.model == "second" and
              [json.loads(call.args[0].data)["model"] for call in request.call_args_list] == ["first", "second"])
        check("answered model callback", answered == ["second"])
    finally:
        llm.on_model.reset(token)
    for code in (401, 403):
        with patch.object(llm.urllib.request, "urlopen", side_effect=failure(code)) as request:
            try:
                llm.chat(settings, [])
            except RuntimeError as error:
                check(f"no fallback on {code}", request.call_count == 1 and str(code) in str(error))
            else:
                raise AssertionError("authentication failure accepted")
    settings.fallback_mode = "manual"
    with patch.object(llm.urllib.request, "urlopen", side_effect=failure(500)) as request:
        try:
            llm.chat(settings, [])
        except RuntimeError as error:
            check("manual fallback guidance", request.call_count == 1 and "Model first failed" in str(error) and
                  "Pick another model in Settings or enable automatic switching" in str(error))
        else:
            raise AssertionError("manual switched models")
    settings.fallback_mode = "auto"
    for bad in (io.BytesIO(b"not json"), reply(""), failure(429), failure(404)):
        with patch.object(llm.urllib.request, "urlopen", side_effect=[bad, reply()]):
            check("retryable response switches", llm.chat(settings, []).model == "second")
    for error in (urllib.error.URLError("DNS failed"), TimeoutError("slow"), OSError("connection failed")):
        with patch.object(llm.urllib.request, "urlopen", side_effect=error) as request:
            try:
                llm.chat(settings, [])
            except RuntimeError:
                check("connection failure stops fallback", request.call_count == 1)
            else:
                raise AssertionError("connection failure accepted")
    import threading
    cancel = threading.Event()
    def cancel_attempt(*args, **kwargs):
        cancel.set()
        raise failure(500)
    with patch.object(llm.urllib.request, "urlopen", side_effect=cancel_attempt) as request:
        try:
            llm.chat(settings, [], cancel=cancel)
        except llm.Cancelled:
            check("cancel stops fallback loop", request.call_count == 1)
        else:
            raise AssertionError("cancel ignored")
    settings.api_key = "private-test-key"
    error = urllib.error.HTTPError("http://127.0.0.1", 500, "failed", {}, io.BytesIO(b"private-test-key rejected"))
    with patch.object(llm.urllib.request, "urlopen", side_effect=[error, failure(503)]):
        try:
            llm.chat(settings, [])
        except RuntimeError as error:
            check("key masked and attempts joined", "private-test-key" not in str(error) and "*** rejected" in str(error)
                  and "first:" in str(error) and "second:" in str(error))
        else:
            raise AssertionError("failures accepted")
    import queue
    job = web.Job("abc123def456", "analyze", "def456abc123")
    jobs = queue.Queue()
    def work(job):
        llm.chat(settings, [])
        return {"clips": []}
    jobs.put((job, work))
    jobs.put(None)
    with patch.object(llm.urllib.request, "urlopen", side_effect=[failure(500), reply()]):
        web._consume(jobs)
    check("job exposes answering model", job.public()["model"] == "second" and
          job.result["model"] == "second" and job.status == "done" and llm.on_model.get() is None)
    with patch.object(llm.urllib.request, "urlopen", return_value=reply()) as call:
        llm.chat(config.Settings(provider="anthropic", model="claude-opus-5-5", api_key="test"), [])
    check("anthropic compatibility payload", json.loads(call.call_args.args[0].data) == {
        "model": "claude-opus-5-5", "messages": [], "stream": False})
    with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {}, clear=False):
        for key in list(os.environ):
            if key.startswith("LLM_"):
                del os.environ[key]
        with patch.object(config, "ENV_FILE", Path(folder) / ".env"), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            body = {"provider": "custom", "base_url": "http://127.0.0.1/v1", "model": "first",
                    "fallback_models": ["first", "second", "second", "third"], "fallback_mode": "auto"}
            result = client.post("/api/settings", json=body)
            saved = config.load_settings()
            check("fallback settings round trip", result.status_code == 200 and saved.fallback_models == ["second", "third"]
                  and saved.fallback_mode == "auto" and client.get("/api/config").json()["fallback_models"] == ["second", "third"])
            check("fallback env persisted", "LLM_FALLBACK_MODELS=second,third" in config.ENV_FILE.read_text() and
                  "LLM_FALLBACK_MODE=auto" in config.ENV_FILE.read_text())
            check("fallback list max ten", client.post("/api/settings", json={**body,
                  "fallback_models": [str(i) for i in range(11)]}).status_code == 422)
            check("fallback mode validated", client.post("/api/settings", json={**body,
                  "fallback_mode": "invalid"}).status_code == 422)
            with patch.object(web.urllib.request, "urlopen", return_value=io.BytesIO(b'{"data":[{"id":"claude-test"}]}')) as request:
                result = client.post("/api/settings/models", json={"provider": "anthropic", "api_key": "test-key"})
            headers = {key.lower(): value for key, value in request.call_args.args[0].header_items()}
            check("anthropic model list headers", result.json()["models"] == ["claude-test"] and
                  headers["x-api-key"] == "test-key" and headers["anthropic-version"] == "2023-06-01" and
                  request.call_args.args[0].full_url.endswith("/models?limit=1000"))
            with patch.object(web.urllib.request, "urlopen", return_value=io.BytesIO(b'{"data":[]}')) as request:
                client.post("/api/settings/models", json={"provider": "custom", "base_url": "https://api.anthropic.com/v1",
                                                        "api_key": "test-key"})
            check("anthropic host detected for custom", request.call_args.args[0].get_header("X-api-key") == "test-key")
            with patch.object(web, "chat", return_value="OK") as call:
                result = client.post("/api/settings/test?model=third", json=body)
            check("test specific model never falls back", result.json()["ok"] and call.call_args.args[0].model == "third"
                  and call.call_args.args[0].fallback_mode == "manual" and not call.call_args.args[0].fallback_models)
    saved = config.Settings(provider="custom", base_url="https://saved.example/v1", api_key="saved-private-key")
    with patch.object(web, "load_settings", return_value=saved):
        changed = web._draft(web.LLMSettings(provider="custom", base_url="https://other.example/v1", model="first"))
        check("key not reused for changed host", changed.api_key == "")
    saved = config.Settings(provider="custom", base_url="https://saved.example/v1", api_key="saved-private-key")
    with patch.object(web, "load_settings", return_value=saved):
        same = web._draft(web.LLMSettings(provider="custom", base_url="https://saved.example/v2", model="first"))
        check("key reused for unchanged host", same.api_key == "saved-private-key")


def test_ffmpeg_render() -> None:
    print("ffmpeg render")
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("  skip (ffmpeg not installed)")
        return
    folder = Path(tempfile.mkdtemp(prefix="clipx-check-"))
    try:
        source = folder / "source.mp4"
        subprocess.run(
            [
                ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                str(source),
            ],
            check=True,
            creationflags=CREATE_NO_WINDOW,
        )
        info = probe(source)
        check("probe source", (info.width, info.height) == (1280, 720))
        check("probe duration", 3.5 < info.duration < 4.5, info.duration)

        words = [
            {"s": 1.2, "e": 1.5, "w": "this"},
            {"s": 1.5, "e": 1.9, "w": "is"},
            {"s": 1.9, "e": 2.4, "w": "a"},
            {"s": 2.4, "e": 3.1, "w": "test"},
        ]
        clip = {"start": 1.0, "end": 3.8}
        output = folder / "out" / "01-test.mp4"
        render_clip(source, info, clip, words, output, mode="blur", captions=True)

        check("output exists", output.exists() and output.stat().st_size > 10_000)
        check("ass cleaned up", not (output.parent / "01-test.ass").exists())
        rendered = probe(output)
        check("vertical 1080x1920", (rendered.width, rendered.height) == (1080, 1920),
              (rendered.width, rendered.height))
        check("trimmed duration", 2.4 < rendered.duration < 3.3, rendered.duration)

        intro, outro, watermark = folder / "intro.mp4", folder / "outro.mp4", folder / "watermark.png"
        for path, color, seconds, audio in ((intro, "red", .7, False), (outro, "blue", .5, True)):
            command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                       f"color=c={color}:size=320x240:rate=30:duration={seconds}"]
            if audio:
                command += ["-f", "lavfi", "-i", f"sine=frequency=880:duration={seconds}"]
            command += ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
            if audio:
                command += ["-c:a", "aac", "-shortest"]
            subprocess.run(command + [str(path)], check=True, creationflags=CREATE_NO_WINDOW, timeout=30)
        subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                        "color=c=lime:size=80x40", "-frames:v", "1", str(watermark)],
                       check=True, creationflags=CREATE_NO_WINDOW, timeout=30)
        check("silent intro detected", not has_audio(intro) and has_audio(outro) and has_audio(source))
        branding = {"watermark": {"enabled": True, "path": str(watermark), "x": .8, "y": .1,
                                  "scale": .2, "opacity": .7},
                    "intro": {"enabled": True, "path": str(intro)},
                    "outro": {"enabled": True, "path": str(outro)}}
        branded = folder / "out" / "branded.mp4"
        progress = []
        render_clip(source, info, clip, words, branded, mode="manual", keyframes=[[0, .3], [2, .7]],
                    size=(360, 640), zoom=1.5, y=.25, style={"x": .3}, branding=branding,
                    on_progress=progress.append)
        branded_info = probe(branded)
        expected = probe(intro).duration + clip["end"] - clip["start"] + probe(outro).duration
        check("branding concat duration", abs(branded_info.duration - expected) < .15,
              f"{branded_info.duration} vs {expected}")
        check("branding output dimensions", (branded_info.width, branded_info.height) == (360, 640))
        check("branding has audio", has_audio(branded))
        check("branding total progress", progress == sorted(progress) and progress[-1] == 1)
        check("branding ASS cleaned", not branded.with_suffix(".ass").exists())
        split_branded = folder / "out" / "split-branded.mp4"
        render_clip(source, info, {**clip, "hook": "Split opening"}, words, split_branded, mode="split",
                    size=(360, 640), branding={**branding, "hook": {"enabled": True}})
        check("split branding captions hook concat", abs(probe(split_branded).duration - expected) < .15 and
              has_audio(split_branded) and not split_branded.with_suffix(".ass").exists())
        from clipx import captions, reframe
        nondefault = folder / "out" / "fontsdir.mp4"
        with patch.object(reframe, "render", wraps=reframe.render) as render_call:
            render_clip(source, info, clip, words, nondefault, size=(360, 640), style={"font": "Georgia"},
                        branding={"hook": {"enabled": True, "font": "Georgia"}})
        check("fontsdir non-default font render", nondefault.is_file() and
              ":fontsdir=fonts-" in render_call.call_args.args[4] and captions.font_files(["Georgia"]))
        check("render font directories cleaned", not list(nondefault.parent.glob("fonts-*")))
        hook_output = folder / "out" / "hook-only.mp4"
        render_clip(source, info, {**clip, "hook": "Opening hook"}, words, hook_output, captions=False,
                    size=(360, 640), branding={"hook": {"enabled": True, "duration": 1}})
        check("hook renders without captions", hook_output.is_file() and probe(hook_output).duration > 2.5 and
              not hook_output.with_suffix(".ass").exists())
        from clipx import reframe
        cache = {}
        with patch.object(reframe, "probe", wraps=probe) as video_probe, \
             patch.object(reframe, "has_audio", wraps=has_audio) as audio_probe:
            for size in ((360, 640), (360, 360)):
                reframe._branding_graph(filter_graph("blur", size=size), branding, source, 2.8, size, cache)
            check("branding probes cached across formats", video_probe.call_count == 2 and audio_probe.call_count == 3)

        with tempfile.TemporaryDirectory() as clean:
            manifest = Path(clean) / "clips.json"
            manifest.write_text(json.dumps({"ok": True}), encoding="utf-8")
            check("manifest write", json.loads(manifest.read_text())["ok"] is True)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def test_split_render() -> None:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return
    from clipx import reframe
    with tempfile.TemporaryDirectory(prefix="clipx-split-") as folder:
        root = Path(folder)
        source = root / "quadrants.mp4"
        subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                        "color=red:size=640x360:rate=30:duration=1,"
                        "drawbox=x=320:y=0:w=320:h=180:color=lime:t=fill,"
                        "drawbox=x=0:y=180:w=320:h=180:color=blue:t=fill,"
                        "drawbox=x=320:y=180:w=320:h=180:color=yellow:t=fill",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source)],
                       check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        layout = {"ratio": .35, "swap": False,
                  "a": {"x": 0, "y": 0, "w": .5, "h": .5},
                  "b": {"x": .5, "y": .5, "w": .5, "h": .5}}
        def pixel(path, x, y):
            result = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", str(path),
                                     "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
                                    capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            offset = (y * probe(path).width + x) * 3
            return tuple(result.stdout[offset:offset + 3])
        def red(rgb):
            return rgb[0] > 200 and rgb[1] < 40 and rgb[2] < 40
        def yellow(rgb):
            return rgb[0] > 200 and rgb[1] > 200 and rgb[2] < 40
        for swap in (False, True):
            output = root / f"split-{swap}.mp4"
            render_clip(source, info, {"start": 0, "end": .6}, [], output, mode="split", captions=False,
                        size=(360, 640), split={**layout, "swap": swap})
            rendered = probe(output)
            check(f"split 9:16 size swap={swap}", (rendered.width, rendered.height) == (360, 640))
            top, bottom = pixel(output, 180, 50), pixel(output, 180, 590)
            check(f"split source regions swap={swap}", (yellow(top) and red(bottom)) if swap else
                  (red(top) and yellow(bottom)), f"top={top}, bottom={bottom}")
        check("split 16:9 graph falls back", filter_graph("split", size=(640, 360)) == filter_graph("blur", size=(640, 360)))
        output = root / "wide.mp4"
        render_clip(source, info, {"start": 0, "end": .6}, [], output, mode="split", captions=False,
                    size=(640, 360), split=layout)
        check("split 16:9 render fallback regions", red(pixel(output, 100, 80)) and yellow(pixel(output, 540, 280)))
        square = root / "square.mp4"
        render_clip(source, info, {"start": 0, "end": .6}, [], square, mode="split", captions=False,
                    size=(360, 360), split=layout)
        check("split square panels", red(pixel(square, 180, 40)) and yellow(pixel(square, 180, 300)))
        free = root / "free.mp4"
        render_clip(source, info, {"start": 0, "end": .6}, [], free, mode="free", captions=False,
                    size=(360, 640), rect={"x": .5, "y": .5, "w": .5, "h": .5})
        free_info = probe(free)
        check("free crop render dimensions", (free_info.width, free_info.height) == (360, 640))
        check("free crop foreground and blurred background", yellow(pixel(free, 180, 320)) and red(pixel(free, 50, 20)))
        wide_free = root / "free-wide.mp4"
        render_clip(source, info, {"start": 0, "end": .6}, [], wide_free, mode="free", captions=False,
                    size=(640, 360), rect={"x": .5, "y": .5, "w": .5, "h": .5})
        check("free crop applies to 16:9", yellow(pixel(wide_free, 100, 80)))


def test_timeline_media_export() -> None:
    from fastapi.testclient import TestClient
    from clipx import config, project, pipeline, web
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return
    with tempfile.TemporaryDirectory(prefix="clipx-media-") as folder:
        root = Path(folder)
        source = root / "source.mp4"
        subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                        "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "sine=duration=3",
                        "-c:v", "libx264", "-c:a", "aac", "-shortest", str(source)],
                       check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(config, "APP_DIR", root), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            p = project.create(source, str(source), name="Export project")
            pid, cid = p["id"], "abc123def456"
            clip = {"id": cid, "start": .5, "end": 2, "title": "Media", "crop": {"mode": "blur"}, "style": None}
            project.update(pid, lambda p: p.update(clips=[clip], language="en", languages=["en"]))
            project._write_json(project.project_dir(pid) / "transcript.json", {"language": "en", "segments": []})
            thumb = client.get(f"/media/{pid}/clips/{cid}/thumb.jpg")
            check("clip thumbnail JPEG endpoint", thumb.status_code == 200 and thumb.content[:2] == b"\xff\xd8")
            project.update(pid, lambda p: p["clips"][0].update(start=.6))
            client.get(f"/media/{pid}/clips/{cid}/thumb.jpg")
            check("stale clip thumbnail removed", len(list((project.project_dir(pid) / "thumbs").glob("*.jpg"))) == 1)
            strip = client.get(f"/media/{pid}/clips/{cid}/strip.jpg?n=6&h=48")
            check("strip JPEG and padded window", strip.status_code == 200 and strip.content[:2] == b"\xff\xd8" and
                  float(strip.headers["X-Strip-Start"]) == 0 and float(strip.headers["X-Strip-End"]) == 3)
            strip_path = next((project.project_dir(pid) / "strips").glob("*.jpg"))
            raw = subprocess.run([config.ffprobe(), "-v", "error", "-show_entries", "stream=width,height", "-of", "json",
                                  str(strip_path)], capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            dimensions = json.loads(raw.stdout)["streams"][0]
            check("strip sprite dimensions", dimensions["height"] == 48 and dimensions["width"] == 516)
            wave = client.get(f"/api/projects/{pid}/clips/{cid}/wave?n=50")
            values = wave.json()
            check("wave peaks bounded and nonzero", wave.status_code == 200 and len(values["peaks"]) == 50 and
                  all(0 <= p <= 1 for p in values["peaks"]) and max(values["peaks"]) > .05)
            with patch.object(web, "_media_run", side_effect=AssertionError("cached wave regenerated")):
                check("wave cached", client.get(f"/api/projects/{pid}/clips/{cid}/wave?n=50").json() == values)
            check("wave bounds validated", client.get(f"/api/projects/{pid}/clips/{cid}/wave?n=49").status_code == 400)
            silent = root / "silent.mp4"
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
                            "-an", "-c:v", "copy", str(silent)], check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            project.update(pid, lambda p: p["source"].update(path=str(silent)))
            check("silent waveform zero peaks", not any(client.get(
                f"/api/projects/{pid}/clips/{cid}/wave?n=51").json()["peaks"]))
            project.update(pid, lambda p: p["source"].update(path=str(source)))
            exported_root = root / "exports"
            exported_root.mkdir()
            settings = config.Settings(output_dir=str(exported_root))
            with patch.dict(pipeline.FORMATS, {"test": (180, 320)}):
                result = pipeline.render(pid, [cid], ["test"], "", settings)
                check("render output copied", Path(result[0]["exported"]).is_file() and
                      Path(result[0]["exported"]).parent == exported_root / "export-project" and
                      Path(result[0]["exported"]).read_bytes() == (project.project_dir(pid) / result[0]["file"]).read_bytes())
                first_path = project.project_dir(pid) / result[0]["file"]
                import re
                check("render filename has short uuid suffix", bool(re.search(r"-[0-9a-f]{8}\.mp4$", first_path.name)))
                rid = result[0]["id"]
                valid_export = result[0]["exported"]
                from clipx import desktop
                with patch.object(web.subprocess, "run") as explorer, patch.object(desktop, "_job_handle", None):
                    client.post("/api/reveal", json={"pid": pid, "rid": rid})
                    check("reveal valid exported mp4", explorer.call_args.args[0][-1] == valid_export)
                    project.update(pid, lambda p: p["renders"][0].update(exported=str(source)))
                    client.post("/api/reveal", json={"pid": pid, "rid": rid})
                    check("reveal rejects mismatched export filename", explorer.call_args.args[0][-1] ==
                          str((project.project_dir(pid) / result[0]["file"]).resolve()))
                removed = root / "removed-export"
                removed.mkdir()
                original_render = pipeline.render_clip
                def remove_output(*args, **kwargs):
                    original_render(*args, **kwargs)
                    removed.rmdir()
                events = []
                with first_path.open("rb"), patch.object(pipeline, "render_clip", side_effect=remove_output):
                    failed_export = pipeline.render(pid, [cid], ["test"], "", settings,
                                                    output_dir=str(removed), on_event=events.append)
                    check("rerender uses new filename while old file open", failed_export[0]["file"] != result[0]["file"] and
                          (os.name != "nt" or first_path.exists()))
                stored = project.load(pid)
                check("removed output dir does not lose render", stored["status"] == "ready" and
                      stored["renders"][0]["id"] == failed_export[0]["id"] and
                      "export_error" in stored["renders"][0] and not removed.exists() and
                      (project.project_dir(pid) / failed_export[0]["file"]).is_file())
                check("export copy failure emits warning", any(e["stage"] == "warning" for e in events))
                project.update(pid, lambda p: p["clips"][0].update(crop={"mode": "layout", "layout": {"radius": 20}}))
                with patch.object(pipeline, "render_clip", wraps=pipeline.render_clip) as layout_render:
                    result = pipeline.render(pid, [cid], ["test"], "", settings, output_dir="")
                check("pipeline forwards layout to renderer", layout_render.call_args.kwargs["layout"] == {"radius": 20})
                check("per-render output override clear", "exported" not in result[0])
        first = web._media_lock(root / "one")
        check("media locks shared per output path", first is web._media_lock(root / "one") and
              first is not web._media_lock(root / "two"))
        import gc
        del first
        gc.collect()
        check("media locks pruned after use", str((root / "one").resolve()) not in web._media_locks)


def test_layouts() -> None:
    import copy
    import cv2
    from fastapi.testclient import TestClient
    from clipx import face, project, reframe, web, config

    full = {"x": 0, "y": 0, "w": 1, "h": 1}
    def pane(dst, shape="rect"):
        return {"src": full.copy(), "dst": dst, "shape": shape, "label": "A"}
    defaults = reframe.layout_settings()
    check("layout defaults full frame", defaults["panes"][0]["src"] == full and defaults["panes"][0]["dst"] == full)
    invalid = [{"panes": []}, {"panes": [pane(full)] * 5}, {"bg": "image"}, {"motion": "spin"},
               {"color": "red"}, {"border_color": "#fff"}, {"radius": 121}, {"border": -1}, {"gap": True},
               {"gap": float("nan")}, {"template": 2}, {"panes": [pane(full, "triangle")]},
               {"panes": [{**pane(full), "label": "x" * 21}]}, {"panes": [pane({**full, "w": .01})]},
               {"panes": [{**pane(full), "src": {**full, "x": .2}}]}, {"panes": [None]}, {"panes": [pane(None)]}]
    with tempfile.TemporaryDirectory(prefix="clipx-layout-") as folder:
        root = Path(folder)
        pid, cid = "abc123def456", "def456abc123"
        source = root / "source.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
                        "testsrc2=size=320x180:rate=30:duration=1", "-c:v", "libx264", str(source)],
                       check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        project._write_json(root / "projects" / pid / "project.json", {
            "id": pid, "updated": "2026-01-01", "status": "ready", "renders": [],
            "source": {"path": str(source), "width": 320, "height": 180, "duration": 1},
            "clips": [{"id": cid, "start": .1, "end": .9, "title": "Layout"}]})
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(web, "APP_DIR", root), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            for value in invalid:
                response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"crop": {"mode": "layout",
                    "layout": {"gap": "nan"} if value.get("gap") != value.get("gap") else value}})
                check("invalid layout rejected", response.status_code == 400)
            try:
                reframe.layout_settings({"gap": float("nan")})
            except ValueError:
                check("layout rejects nonfinite number", True)
            dirty = copy.deepcopy(defaults)
            dirty["extra"] = 1
            dirty["panes"][0]["extra"] = 1
            dirty["panes"][0]["src"]["extra"] = 1
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"crop": {
                "mode": "layout", "layout": dirty, "extra": 1}})
            check("layout PATCH strips unknown keys", response.status_code == 200 and
                  response.json()["crop"]["layout"] == defaults and "extra" not in response.json()["crop"])
            check("layout presets initially empty", client.get("/api/layout-presets").json() == {"presets": []})
            saved = client.post("/api/layout-presets", json={"name": "Card", "layout": dirty}).json()
            check("layout preset create validated and persisted", saved["layout"] == defaults and
                  json.loads((root / "layout-presets.json").read_text()) == [saved] and
                  client.get("/api/layout-presets").json()["presets"] == [saved])
            check("layout preset name and layout rejected", client.post("/api/layout-presets", json={
                  "name": "x" * 41, "layout": defaults}).status_code == 422 and
                  client.post("/api/layout-presets", json={"name": " ", "layout": defaults}).status_code == 400 and
                  client.post("/api/layout-presets", json={"name": "Bad", "layout": {"panes": []}}).status_code == 400)
            for i in range(99):
                assert client.post("/api/layout-presets", json={"name": str(i), "layout": defaults}).status_code == 200
            check("layout presets 100 cap", len(client.get("/api/layout-presets").json()["presets"]) == 100 and
                  client.post("/api/layout-presets", json={"name": "Overflow", "layout": defaults}).status_code == 400)
            check("layout preset delete", client.delete(f"/api/layout-presets/{saved['id']}").json() == {"ok": True} and
                  len(client.get("/api/layout-presets").json()["presets"]) == 99 and
                  client.delete(f"/api/layout-presets/{saved['id']}").status_code == 404 and not list(root.glob("*.tmp")))
            (root / "layout-presets.json").write_text("{broken", encoding="utf-8")
            check("corrupt layout presets archived and recovered", client.get("/api/layout-presets").json() == {"presets": []}
                  and (root / "layout-presets.bad").read_text() == "{broken" and not (root / "layout-presets.json").exists())
            check("layout presets writable after recovery", client.post("/api/layout-presets", json={
                  "name": "Recovered", "layout": defaults}).status_code == 200)
            bundled = Path("build/models/blaze_face_short_range.tflite").resolve()
            if not bundled.is_file():
                bundled = face._model()
            from mediapipe.tasks.python import vision
            face._close_detector()
            with patch.object(face, "MODEL_PATH", bundled), \
                 patch.object(vision.FaceDetector, "create_from_options", wraps=vision.FaceDetector.create_from_options) as created:
                response = client.post(f"/api/projects/{pid}/clips/{cid}/faces")
                again = client.post(f"/api/projects/{pid}/clips/{cid}/faces")
                check("layout faces reuse one detector", response.status_code == again.status_code == 200 and created.call_count == 1)
            boxes = response.json().get("faces", [])
            check("layout faces endpoint samples real video", response.status_code == 200 and len(boxes) <= 4 and
                  boxes == sorted(boxes, key=lambda b: b["x"]) and all(reframe.crop_rect(b) == b for b in boxes))
            with patch.object(face, "layout_faces", side_effect=TimeoutError()):
                check("layout faces timeout", client.post(f"/api/projects/{pid}/clips/{cid}/faces").status_code == 504)
            check("layout faces releases preview slot", web._media_slots.acquire(blocking=False))
            web._media_slots.release()
            from types import SimpleNamespace
            from unittest.mock import MagicMock
            detector = MagicMock()
            detector.__enter__.return_value = detector
            detector.detect.return_value = SimpleNamespace(detections=[SimpleNamespace(bounding_box=SimpleNamespace(
                origin_x=60, origin_y=40, width=40, height=50))])
            with patch.object(face, "_face_detector", detector):
                response = client.post(f"/api/projects/{pid}/clips/{cid}/faces")
            merged = response.json()["faces"]
            check("layout faces merge frame detections and pad shoulders", response.status_code == 200 and
                  0 < len(merged) <= 4 and all(reframe.crop_rect(box) == box for box in merged) and
                  all(box["h"] > 50 / 270 for box in merged))
            import threading
            cancel = threading.Event()
            cancel.set()
            with patch.object(face.subprocess, "run") as sampling:
                try:
                    face.layout_faces(source, 320, 180, 0, 1, cancel=cancel)
                except face.Cancelled:
                    check("layout faces cancel before decoding", not sampling.called)
            with patch.object(face, "_face_detector", detector):
                detector.detect.side_effect = lambda image: (cancel.set(), SimpleNamespace(detections=[]))[1]
                cancel.clear()
                try:
                    face.layout_faces(source, 320, 180, 0, 1, cancel=cancel)
                except face.Cancelled:
                    check("layout faces cancel between samples", cancel.is_set())
            with face._detector_lock:
                try:
                    face.layout_faces(source, 320, 180, 0, 1, timeout=.01)
                except TimeoutError:
                    check("layout faces deadline bounds detector wait", True)
            import asyncio
            from unittest.mock import AsyncMock
            def disconnected_sampling(*args, cancel=None):
                assert cancel.wait(2)
                raise face.Cancelled("disconnected")
            with patch.object(face, "layout_faces", side_effect=disconnected_sampling):
                try:
                    asyncio.run(web.clip_faces(pid, cid, SimpleNamespace(is_disconnected=AsyncMock(return_value=True))))
                except web.HTTPException as error:
                    check("layout faces stops after client disconnect", error.status_code == 499)
            face._close_detector()

        cases = [
            ("stack3", (180, 320), {"panes": [pane({"x": 0, "y": i / 3, "w": 1, "h": 1 / 3}) for i in range(3)]}),
            ("grid4", (180, 180), {"bg": "black", "panes": [pane({"x": x / 2, "y": y / 2, "w": .5, "h": .5})
                                                            for y in range(2) for x in range(2)]}),
            ("circle", (320, 180), {"panes": [pane({"x": .25, "y": .1, "w": .5, "h": .8}, "circle")]}),
            ("card", (180, 320), {"bg": "black", "radius": 100, "border": 20, "border_color": "#ffffff",
                                   "panes": [pane({"x": .2, "y": .2, "w": .6, "h": .6})]}),
            ("gap", (320, 180), {"bg": "color", "color": "#00ff00", "gap": 80,
                                  "panes": [pane({"x": 0, "y": 0, "w": .4, "h": 1}),
                                             pane({"x": .6, "y": 0, "w": .4, "h": 1})]}),
            ("plain_border", (180, 180), {"bg": "black", "border": 20,
                                           "panes": [pane({"x": .2, "y": .2, "w": .6, "h": .6})]}),
            ("zoom_in", (180, 180), {"motion": "zoom_in"}),
            ("zoom_out", (320, 180), {"motion": "zoom_out"}),
        ]
        for name, size, layout in [(name, size, layout) for name, _, layout in cases
                                   for size in ((180, 320), (180, 180), (320, 180))]:
            output = root / f"{name}-{size[0]}x{size[1]}.mp4"
            with patch.object(reframe, "render", wraps=reframe.render) as rendered:
                reframe.render_clip(source, info, {"start": .1, "end": .9}, [], output,
                                    mode="layout", captions=False, size=size, layout=layout)
            output_info = probe(output)
            check(f"layout {name} render dimensions and duration", (output_info.width, output_info.height) == size and
                  abs(output_info.duration - .8) < .15, str(output_info))
            graph = rendered.call_args.args[4]
            check(f"layout {name} one source split", graph.count("split=") == 1)
            if name in {"stack3", "grid4", "gap", "plain_border", "zoom_in", "zoom_out"}:
                check(f"layout {name} skips masks", "alphamerge" not in graph and "movie=" not in graph)
            if name in {"gap", "grid4", "card", "plain_border"}:
                check(f"layout {name} solid colour source", "[bg]scale" not in graph and "color=c=" in graph)
            if name == "plain_border":
                check("layout square border uses pad", ",pad=" in graph)
            capture = cv2.VideoCapture(str(output))
            try:
                ok, frame = capture.read()
                assert ok
                if name == "gap":
                    b, g, r = map(int, frame[size[1] // 2, size[0] // 2])
                    check("layout gap preserves colour background", g > 200 and b < 40 and r < 40)
                if name == "card":
                    check("layout rounded card border visible", min(frame[size[1] // 2, int(size[0] * .2 / 2) * 2 - 2]) > 200
                          and max(frame[1, 1]) < 20)
                if name.startswith("zoom_"):
                    first = frame.copy()
                    while True:
                        ok, next_frame = capture.read()
                        if not ok:
                            break
                        frame = next_frame
                    check(f"layout {name} changes composed frame", cv2.absdiff(first, frame).mean() > 1)
            finally:
                capture.release()
            check(f"layout {name} mask cleanup", not list(root.glob("fonts-*")) and not list(root.rglob("mask-*.png")))
        with patch.object(reframe, "render", side_effect=RuntimeError("test render failure")), \
             patch.object(reframe.tempfile, "TemporaryDirectory", wraps=tempfile.TemporaryDirectory) as temp_dir:
            try:
                reframe.render_clip(source, info, {"start": 0, "end": .5}, [], root / "failed.mp4",
                                    mode="layout", captions=False, layout=defaults, size=(180, 180))
            except RuntimeError as error:
                check("layout mask cleanup after render failure", not list(root.glob("fonts-*")) and
                      str(error) == "test render failure" and temp_dir.call_args.kwargs["ignore_cleanup_errors"] is True)
        reframe.render_clip(source, info, {"start": 0, "end": .5, "hook": "Layout hook"},
                            [{"w": "Caption", "s": 0, "e": .4}], root / "captioned.mp4", mode="layout",
                            layout={"radius": 40}, size=(180, 320),
                            branding={"hook": {"enabled": True, "font": "Arial"}})
        check("layout captions share temp lifetime", (root / "captioned.mp4").is_file() and
              not list(root.glob("fonts-*")) and not list(root.glob("*.ass")))
        white = root / "white.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
                        "color=white:s=320x180:r=30:d=0.5", "-c:v", "libx264", str(white)],
                       check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        output = root / "round-circle.mp4"
        reframe.render_clip(white, probe(white), {"start": 0, "end": .5}, [], output, mode="layout",
                            captions=False, size=(320, 180), layout={"bg": "black", "panes": [
                                pane({"x": .1, "y": .1, "w": .8, "h": .8}, "circle")]})
        capture = cv2.VideoCapture(str(output))
        try:
            ok, frame = capture.read()
            check("layout non-square dst gives centred round circle", ok and
                  all(min(frame[y, x]) > 220 for x, y in ((160, 90), (94, 90), (226, 90), (160, 24), (160, 156))) and
                  all(max(frame[y, x]) < 25 for x, y in ((60, 90), (260, 90), (100, 30), (220, 150))))
        finally:
            capture.release()


def test_background() -> None:
    import copy
    import hashlib
    import io
    import threading
    import numpy as np
    from PIL import Image
    from fastapi.testclient import TestClient
    from clipx import background, config, face, project, reframe, web
    with tempfile.TemporaryDirectory(prefix="clipx-background-") as folder:
        root = Path(folder)
        source = root / "green.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
            "color=c=0x00ff00:s=160x90:r=30:d=0.6,drawbox=x=60:y=20:w=40:h=50:color=red:t=fill",
            "-c:v", "libx264", str(source)], check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        value = background.settings({"enabled": True, "chroma": {"enabled": True, "strength": 50}, "fill_color": "#0000ff"})
        pid, cid = "abc123def456", "def456abc123"
        project._write_json(root / "projects" / pid / "project.json", {"id": pid, "updated": "2026-01-01",
            "status": "ready", "renders": [], "source": {"path": str(source), "duration": .6, "width": 160, "height": 90},
            "clips": [{"id": cid, "start": 0, "end": .6, "title": "Green"}]})
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(web, "APP_DIR", root), \
             patch.object(background, "APP_DIR", root), TestClient(web.app, base_url="http://127.0.0.1") as client:
            invalid = [{"enabled": 1}, {"auto": {"model": "bad"}}, {"custom": {"size": 101}},
                {"chroma": {"shrink": 21}}, {"chroma": {"color": "bad"}}, {"fill_color": "auto"},
                {"custom": {"strokes": [{"mode": "keep", "size": .1, "pts": [[2, 0]]}]}},
                {"custom": {"strokes": [{"mode": "erase", "size": .1, "pts": [[0, 0]]}] * 201}},
                {"custom": {"strokes": [{"mode": "keep", "size": .1, "pts": [[0, 0]] * 2001}]}}]
            for bad in invalid:
                check("invalid bg_remove rejected", client.patch(f"/api/projects/{pid}/clips/{cid}",
                      json={"bg_remove": bad}).status_code == 400)
            dirty = copy.deepcopy(value)
            dirty["extra"] = dirty["chroma"]["extra"] = 1
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"bg_remove": dirty})
            check("bg_remove strips unknown keys", response.status_code == 200 and response.json()["bg_remove"] == value)
            for view in ("result", "matte"):
                response = client.get(f"/api/projects/{pid}/clips/{cid}/bgframe?t=0.1&view={view}")
                with Image.open(io.BytesIO(response.content)) as image:
                    check(f"bgframe {view} PNG", response.status_code == 200 and image.format == "PNG" and
                          image.height <= 720 and image.mode == ("RGBA" if view == "result" else "L"))
            import time
            started = time.monotonic()
            with patch.object(background, "frames", return_value=(frame for frame in [])):
                response = client.get(f"/api/projects/{pid}/clips/{cid}/bgframe?t=0.599&view=result")
            check("bgframe no last frame errors quickly", response.status_code == 400 and
                  response.json()["detail"] == "no frame at t" and time.monotonic() - started < 3)
            slots = [web._media_slots.acquire(blocking=False) for _ in range(3)]
            try:
                check("bgframe no-frame releases all slots", all(slots))
            finally:
                for acquired in slots:
                    if acquired:
                        web._media_slots.release()
            response = client.post(f"/api/projects/{pid}/clips/{cid}/track-face", json={"box": {"x": .3, "y": .1, "w": .4, "h": .7}})
            keys = response.json().get("keys", [])
            check("marked face track endpoint", response.status_code == 200 and len(keys) <= 600 and
                  "keys" in response.json() and all(0 <= k["t"] < .6 for k in keys))
            with patch.object(web.pipeline, "track", return_value=[]) as old_track:
                response = client.post(f"/api/projects/{pid}/clips/{cid}/track")
                web._track_queue.join()
                check("existing track job route still responds", response.status_code == 200 and
                      response.json()["job"]["kind"] == "track" and old_track.call_count == 1 and
                      client.get(f"/api/jobs/{response.json()['job']['id']}").json()["status"] == "done")
            check("container project setting", client.patch(f"/api/projects/{pid}", json={"container": "webm"}).json()["container"] == "webm"
                  and client.patch(f"/api/projects/{pid}", json={"container": "avi"}).status_code == 422)
            check("background models list", {m["id"] for m in client.get("/api/models").json()["models"]} == {"fast", "quality"})
            payload = b"local mock model"
            spec = {"file": "mock.onnx", "size": len(payload), "url": "https://example.invalid/model",
                    "sha256": hashlib.sha256(payload).hexdigest()}
            with patch.dict(background.MODELS, {"quality": spec}), \
                 patch.object(background.urllib.request, "urlopen", side_effect=lambda *a, **k: io.BytesIO(payload)):
                job = client.post("/api/models/quality/download").json()["job"]
                web._queue.join()
                check("model download job atomic and verified", client.get(f"/api/jobs/{job['id']}").json()["status"] == "done" and
                      (root / "models/mock.onnx").read_bytes() == payload and not list((root / "models").glob("*.part")))
                with patch.dict(spec, {"sha256": "0" * 64}):
                    job = client.post("/api/models/quality/download").json()["job"]
                    web._queue.join()
                    check("model sha256 mismatch keeps previous file", client.get(f"/api/jobs/{job['id']}").json()["status"] == "error"
                          and (root / "models/mock.onnx").read_bytes() == payload and not list((root / "models").glob("*.part")))
                cancel = threading.Event()
                def cancel_progress(f):
                    cancel.set()
                try:
                    background.download("quality", cancel, cancel_progress)
                except background.Cancelled:
                    check("model download cancel cleans part", not list((root / "models").glob("*.part")))
            check("unknown model download rejected", client.post("/api/models/missing/download").status_code == 404)
        for container in ("webm", "mov", "mp4"):
            output = root / f"keyed.{container}"
            with patch.object(reframe, "render", wraps=reframe.render) as rendered:
                reframe.render_clip(source, info, {"start": 0, "end": .6}, [], output, captions=False,
                                    size=(160, 90), bg_remove=value, container=container)
            if container == "mp4":
                check("opaque matte output does not force yuva", "format=yuva" not in rendered.call_args.args[4])
            raw = subprocess.run([config.ffprobe(), "-v", "error", "-show_streams", "-of", "json", str(output)],
                                 capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            stream = json.loads(raw.stdout)["streams"][0]
            args = [config.ffmpeg(), "-v", "error"] + (["-c:v", "libvpx-vp9"] if container == "webm" else [])
            raw = subprocess.run([*args, "-i", str(output), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
                                 capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            pixels = np.frombuffer(raw.stdout, np.uint8).reshape(90, 160, 4)
            if container != "mp4":
                check(f"chroma {container} transparent alpha", pixels[5, 5, 3] < 20 and pixels[40, 80, 3] > 230 and
                      (stream["pix_fmt"].startswith("yuva") or stream.get("tags", {}).get("alpha_mode") == "1"))
            else:
                check("transparent mp4 fills colour", pixels[5, 5, 2] > 220 and pixels[5, 5, 0] < 30)
            check(f"background {container} temp cleanup", not list(root.glob("fonts-*")))
        circle = root / "keyed-circle.webm"
        full = {"x": 0, "y": 0, "w": 1, "h": 1}
        reframe.render_clip(source, info, {"start": 0, "end": .6}, [], circle, captions=False, size=(160, 90),
            bg_remove=value, export={"container": "webm", "codec": "vp9"}, mode="layout", layout={
                "panes": [{"src": full, "dst": full, "shape": "circle"}]})
        raw = subprocess.run([config.ffmpeg(), "-v", "error", "-c:v", "libvpx-vp9", "-i", str(circle),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], capture_output=True,
            check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        pixels = np.frombuffer(raw.stdout, np.uint8).reshape(90, 160, 4)
        check("pane shape mask preserves background matte alpha", pixels[8, 80, 3] < 64 and pixels[40, 80, 3] > 230,
              str((pixels[8, 80].tolist(), pixels[40, 80].tolist())))
        for mode in ("blur", "free"):
            output = root / f"alpha-{mode}.webm"
            with patch.object(reframe, "render", wraps=reframe.render) as rendered:
                reframe.render_clip(source, info, {"start": 0, "end": .6}, [], output, captions=False,
                    size=(90, 160), bg_remove=value, export={"container": "webm", "codec": "vp9"}, mode=mode)
            raw = subprocess.run([config.ffmpeg(), "-v", "error", "-c:v", "libvpx-vp9", "-i", str(output),
                "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], capture_output=True,
                check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            pixels = np.frombuffer(raw.stdout, np.uint8).reshape(160, 90, 4)
            check(f"{mode} alpha background graph renders", pixels[2, 2, 3] < 64 and
                  ":format=auto,fps=" in rendered.call_args.args[4])
        captioned = root / "alpha-caption.mov"
        reframe.render_clip(source, info, {"start": 0, "end": .6}, [{"w": "TEST", "s": 0, "e": .5}], captioned,
            size=(320, 180), bg_remove=value, export={"container": "mov", "codec": "prores4444"},
            style={"font": "Arial", "size": 200, "position": .8, "outline": 0, "shadow": 0, "animation": "none",
                   "color": "#FFFFFF", "active_color": "#FFFFFF"})
        raw = subprocess.run([config.ffmpeg(), "-v", "error", "-ss", "0.2", "-i", str(captioned),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], capture_output=True,
            check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        pixels = np.frombuffer(raw.stdout, np.uint8).reshape(180, 320, 4)
        white = (pixels[135:, :, :3].min(axis=2) > 220) & (pixels[135:, :, 3] == 255)
        check("caption pixels opaque in alpha export", bool(white.any()))
        rgba = np.zeros((90, 160, 4), np.uint8)
        rgba[:, :, 3] = 128
        custom = background.settings({"enabled": True, "custom": {"enabled": True, "strokes": [
            {"mode": "keep", "size": .15, "pts": [[.25, .5]]},
            {"mode": "erase", "size": .15, "pts": [[.75, .5]]}]}})
        matte = background.matte_frame(rgba, custom, background.stroke_layers((160, 90), custom["custom"]))
        check("custom strokes keep and erase matte", matte[45, 40] == 255 and matte[45, 120] == 0 and matte[1, 1] == 128)
        with patch.object(background, "_stroke_layers", wraps=background._stroke_layers) as strokes:
            custom["custom"]["feather"] = 23
            first = background.stroke_layers((160, 90), custom["custom"])
            second = background.stroke_layers((160, 90), custom["custom"])
            check("stroke layers single-entry cache", first is second and strokes.call_count == 1 and not first[0].flags.writeable)
        from types import SimpleNamespace
        from unittest.mock import MagicMock
        session = MagicMock()
        session.get_inputs.return_value = [SimpleNamespace(name="input")]
        session.run.return_value = [np.linspace(0, 1, 320 * 320, dtype=np.float32).reshape(1, 1, 320, 320)]
        with patch.object(background, "_session", session), patch.object(background, "_session_model", "quality"):
            for _ in range(2):
                mask = background._segment(rgba[:, :, :3], "quality", None)
            check("quality segmentation reuses session with bounded tensor", session.run.call_count == 2 and
                  session.run.call_args.args[1]["input"].shape == (1, 3, 320, 320) and mask.shape == (90, 160))
            session.run.return_value = [np.linspace(.01, .1, 320 * 320, dtype=np.float32).reshape(1, 1, 320, 320)]
            mask = background._segment(rgba[:, :, :3], "quality", None)
            check("quality empty scene confidence not stretched", float(mask.max()) < .11)
        session.segment.return_value = SimpleNamespace(confidence_masks=[SimpleNamespace(numpy_view=lambda: np.ones((64, 64), np.float32))])
        with patch.object(background, "_session", session), patch.object(background, "_session_model", "fast"):
            mask = background._segment(rgba[:, :, :3], "fast", None)
            check("fast segmentation confidence matte", mask.shape == (90, 160) and mask.min() == 1)
        layout = {"panes": [{"src": {"x": 0, "y": 0, "w": .5, "h": 1},
            "dst": {"x": 0, "y": 0, "w": 1, "h": 1}, "track": {"keys": [
                {"t": 0, "x": 0, "y": 0, "w": .5, "h": 1}, {"t": .5, "x": .5, "y": 0, "w": .5, "h": 1}]}}]}
        with patch.object(reframe, "render", wraps=reframe.render) as rendered:
            reframe.render_clip(source, info, {"start": 0, "end": .6}, [], root / "tracked.mp4", captions=False,
                                size=(160, 90), mode="layout", layout=layout)
        check("tracked pane graph renders crop expression", "clip(t-" in rendered.call_args.args[4] and (root / "tracked.mp4").exists())
        keys = [{"t": i * .6 / 600, "x": (i % 2) * .5, "y": ((i // 2) % 2) * .5, "w": .5, "h": .5} for i in range(600)]
        panes = [{"src": full, "dst": {"x": x / 2, "y": y / 2, "w": .5, "h": .5}, "track": {"keys": keys}}
                 for y in range(2) for x in range(2)]
        with patch.object(reframe, "child_process", wraps=reframe.child_process) as process:
            reframe.render_clip(source, info, {"start": 0, "end": .6}, [], root / "tracked-600.mp4",
                captions=False, size=(160, 90), mode="layout", layout={"panes": panes})
            command = process.call_args.args[0]
        check("600 keys four panes render via script", (root / "tracked-600.mp4").is_file() and
              "-/filter_complex" in command and len(" ".join(command)) < 8000 and not list(root.glob("graph-*.tmp")))
        expression = face.bounded_path_expression([(k["t"], k["x"] * 80) for k in keys], 80)
        check("track axis compressed to at most 80 terms", expression.count("*clip(") <= 80)
        bad_track = {"panes": [{**layout["panes"][0], "track": {"keys": [{"t": 0, "x": 0, "y": 0, "w": .5, "h": 1}] * 601}}]}
        try:
            reframe.layout_settings(bad_track)
        except ValueError:
            check("tracked pane key cap validated", True)
        cancel = threading.Event()
        def stop(f):
            cancel.set()
        try:
            reframe.render_clip(source, info, {"start": 0, "end": .6}, [], root / "cancel.mp4", captions=False,
                size=(160, 90), bg_remove=value, cancel=cancel, on_progress=stop)
        except background.Cancelled:
            check("matte cancellation temp cleanup", not list(root.glob("fonts-*")) and not (root / "cancel.mp4").exists())


def test_export_settings() -> None:
    from fastapi.testclient import TestClient
    from clipx import config, project, reframe, web
    from clipx import export as exports
    from fractions import Fraction
    with tempfile.TemporaryDirectory(prefix="clipx-export-") as folder:
        root = Path(folder)
        source = root / "source.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
            "testsrc2=size=160x90:rate=25:duration=0.4", "-c:v", "libx264", str(source)],
            check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        pid, cid = "abc123def456", "def456abc123"
        project._write_json(root / "projects" / pid / "project.json", {"id": pid, "name": "Export",
            "updated": "2026-01-01", "status": "ready", "renders": [], "language": "en", "languages": ["en"],
            "source": {"path": str(source), "duration": .4, "width": 160, "height": 90},
            "clips": [{"id": cid, "start": 0, "end": .4, "title": "Export"}]})
        invalid = [{"container": "mp4", "codec": "vp9"}, {"container": "webm", "codec": "h264"},
            {"container": "mkv", "codec": "prores4444"}, {"container": "mov", "codec": "h265"},
            {"ten_bit": True}, {"ten_bit": 1}, {"fps": 29}, {"fps": True}, {"bitrate": 201},
            {"bitrate": 0}, {"dest": "relative"}, {"dest": str(root / "missing")}, {"dest": str(source)},
            {"dest": str(root / "..")}, {"name": "../escape"}, {"name": "x\\escape"}, {"name": "C:escape"},
            {"name": ".."}, {"name": "NUL"}, {"name": "x" * 81}]
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(web, "APP_DIR", root), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            for value in invalid:
                response = client.patch(f"/api/projects/{pid}", json={"export": value})
                check("invalid export rejected", response.status_code == 400)
                check("invalid export render rejected", client.post(f"/api/projects/{pid}/render", json={
                    "export": value, "clip_ids": [cid], "formats": ["9:16"]}).status_code == 400)
            value = {"container": "mp4", "codec": "h264", "fps": 24, "bitrate": 3, "dest": str(root), "name": "Safe?name", "extra": 1}
            response = client.patch(f"/api/projects/{pid}", json={"export": value})
            saved = response.json()["export"]
            check("saved export defaults strip and sanitize", response.status_code == 200 and saved["name"] == "Safe_name" and
                  saved["fps"] == 24 and "extra" not in saved)
            estimate = client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid]}).json()
            check("export estimate sane and uses default", estimate["clips"][0]["width"] == 1080 and
                  estimate["clips"][0]["height"] == 1920 and estimate["total"]["bytes"] == round(3.192 * 1e6 * .4 / 8) and
                  estimate["total"]["seconds"] == .4)
            estimate = client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid],
                "export": {"container": "mov", "codec": "prores4444", "fps": 30}, "formats": ["9:16", "1:1"]}).json()
            check("prores estimate scales pixels and fps", len(estimate["clips"]) == 2 and
                  estimate["clips"][0]["bytes"] > estimate["clips"][1]["bytes"] > 1_000_000)
            from clipx import pipeline
            project._write_json(project.project_dir(pid) / "transcript.json", {"language": "en", "segments": []})
            with patch.dict(pipeline.FORMATS, {"test": (160, 90)}):
                job = client.post(f"/api/projects/{pid}/render", json={"clip_ids": [cid], "formats": ["test"]}).json()["job"]
                web._queue.join()
                entry = project.load(pid)["renders"][0]
                check("saved export dest and name used by render", client.get(f"/api/jobs/{job['id']}").json()["status"] == "done" and
                      Path(entry["exported"]).parent == root and "Safe_name" in Path(entry["exported"]).stem)
        for container, codecs in exports.PAIRS.items():
            for codec in codecs:
                bits = (False, True) if codec in {"h265", "vp9", "prores4444"} else (False,)
                for ten in bits:
                    output = root / f"{container}-{codec}-{ten}.{container}"
                    value = {"container": container, "codec": codec, "ten_bit": ten, "fps": 24, "bitrate": 2}
                    reframe.render_clip(source, info, {"start": 0, "end": .4}, [], output, captions=False,
                                        size=(160, 90), export=value)
                    result = subprocess.run([config.ffprobe(), "-v", "error", "-show_streams", "-of", "json", str(output)],
                                            capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
                    stream = json.loads(result.stdout)["streams"][0]
                    expected_codec = {"h264": "h264", "h265": "hevc", "vp9": "vp9", "prores4444": "prores"}[codec]
                    pix_fmt = "yuva444p12le" if codec == "prores4444" else "yuv420p10le" if ten else "yuv420p"
                    check(f"export {container}/{codec} ten_bit={ten} codec pixel fps", stream["codec_name"] == expected_codec and
                          stream["pix_fmt"] == pix_fmt and abs(float(Fraction(stream["avg_frame_rate"])) - 24) < .01,
                          str((stream["codec_name"], stream["pix_fmt"], stream["avg_frame_rate"])))
        for fps in ("source", 25, 30, 60):
            output = root / f"fps-{fps}.mp4"
            reframe.render_clip(source, info, {"start": 0, "end": .4}, [], output, captions=False,
                                size=(160, 90), export={"fps": fps})
            result = subprocess.run([config.ffprobe(), "-v", "error", "-show_streams", "-of", "json", str(output)],
                                    capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
            stream = json.loads(result.stdout)["streams"][0]
            check(f"export fps {fps}", float(Fraction(stream["avg_frame_rate"])) == (25 if fps == "source" else fps))


def test_gpu() -> None:
    from types import SimpleNamespace
    from fastapi.testclient import TestClient
    from clipx import config, gpu, reframe, web, project
    with tempfile.TemporaryDirectory(prefix="clipx-gpu-") as folder:
        root = Path(folder)
        with patch.object(gpu, "_cache", None), patch.object(gpu.subprocess, "run", side_effect=OSError("no GPU")):
            value = gpu.detect(refresh=True)
            check("GPU detection never raises without hardware", not value["gpus"] and
                  value["encoders"] == {"h264": [], "h265": []})
        def probe_encoder(args, **kwargs):
            if args[0] == "powershell":
                return SimpleNamespace(returncode=0, stdout='["NVIDIA test","Intel test"]')
            return SimpleNamespace(returncode=0 if "h264_qsv" in args else 1)
        with patch.object(gpu, "_cache", None), patch.object(gpu.subprocess, "run", side_effect=probe_encoder):
            value = gpu.detect(refresh=True)
            check("GPU encoder list excludes failed probes", value["encoders"] == {"h264": ["h264_qsv"], "h265": []})
        source = root / "source.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
            "color=red:s=160x90:r=30:d=0.3", "-c:v", "libx264", str(source)],
            check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        with patch.object(gpu, "encoder", return_value="bogus_nvenc"):
            reframe.render_clip(source, probe(source), {"start": 0, "end": .3}, [], root / "fallback.mp4",
                                captions=False, size=(160, 90), export={"fps": 30})
        check("hardware failure retries CPU successfully", probe(root / "fallback.mp4").width == 160)
        with patch.object(gpu, "encoder", return_value="h264_nvenc"), \
             patch.object(reframe, "child_process", wraps=reframe.child_process) as process:
            try:
                reframe.render(source, root / "bad-filter.mp4", 0, .3, "[0:v]missing_filter[v]", export={"fps": 30})
            except RuntimeError:
                check("non-encoder error never retries GPU", process.call_count == 1 and not list(root.glob("graph-*.tmp")))
        from unittest.mock import MagicMock
        process = MagicMock()
        process.__enter__.return_value = SimpleNamespace(stdout=["out_time=00:00:00.100\n", "nvenc failed\n"], wait=lambda: 1)
        with patch.object(gpu, "encoder", return_value="h264_nvenc"), patch.object(reframe, "child_process", return_value=process) as child:
            try:
                reframe.render(source, root / "late-error.mp4", 0, .3, "[0:v]null[v]", export={"fps": 30})
            except RuntimeError:
                check("GPU failure after progress never retries", child.call_count == 1)
        import threading
        import time
        with patch.object(gpu, "_cache", None), patch.object(gpu, "_ready", threading.Event()), \
             patch.object(gpu, "start_detection"), patch.object(gpu, "detect", side_effect=AssertionError("render must not detect")):
            started = time.monotonic()
            check("render uses CPU while detection not ready", gpu.encoder("h264") is None and time.monotonic() - started < 1)
        with patch.object(config, "ENV_FILE", root / ".env"), patch.object(web, "APP_DIR", root), \
             patch.object(project, "PROJECTS_DIR", root / "projects"), patch.dict(os.environ, {}, clear=False), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            with patch.object(gpu, "detect", side_effect=AssertionError("config must not detect")):
                check("config never calls GPU detect", client.get("/api/config").status_code == 200)
            response = client.post("/api/settings", json={"gpu": {"enabled": False}})
            check("GPU config persists disabled", response.status_code == 200 and response.json()["gpu"] == {"enabled": False}
                  and "CLIPX_GPU_ENABLED=false" in (root / ".env").read_text() and not client.get("/api/gpu").json()["enabled"])
            check("GPU config round trips enabled", client.post("/api/settings", json={"gpu": {"enabled": True}}).json()["gpu"] ==
                  {"enabled": True} and client.get("/api/config").json()["gpu"]["enabled"])
            check("GPU config rejects nonboolean", client.post("/api/settings", json={"gpu": {"enabled": "false"}}).status_code == 422)
        check("VP9 and ProRes never choose GPU", gpu.encoder("vp9") is None and gpu.encoder("prores4444") is None)


def main() -> int:
    print(f"clipx checks (python {sys.version.split()[0]})")
    test_clip_validation()
    test_json_extract()
    test_captions()
    test_face_expression()
    test_filters()
    test_slug()
    test_project_api()
    test_cleanup()
    test_desktop_drop()
    test_probe_timeout()
    test_model_fallback()
    test_ffmpeg_render()
    test_split_render()
    test_timeline_media_export()
    test_layouts()
    test_background()
    test_export_settings()
    test_gpu()
    print(f"\n{PASSED} checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

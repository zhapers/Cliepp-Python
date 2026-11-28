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

# QA must never open the shipping app's data directory, even on a bare invocation.
os.environ["CLIPX_HOME"] = str(Path(os.environ.get("TEMP", tempfile.gettempdir())) / "opencode" / "qa-m3b")
Path(os.environ["CLIPX_HOME"]).mkdir(parents=True, exist_ok=True)
tempfile.tempdir = os.environ["CLIPX_HOME"]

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
    from clipx.posts import parse_tags, parse_sources, source_label, strip_footer, compose_description
    tags = ["gta6", "gta5", "gameplaygta6", "windahbasudara", "ezklip"]
    check("comma hashtag fixture", parse_tags("gta6, gta5, gameplaygta6, windahbasudara, ezklip") == tags)
    check("hash hashtag fixture", parse_tags("#windahbasudara #GTAVI #windahGTAVI #motionklip #ezklip") == ["windahbasudara", "GTAVI", "windahGTAVI", "motionklip", "ezklip"])
    check("tags case dedupe cap", parse_tags("#GTAVI gtavi,a,b,c,d,e") == ["GTAVI", "a", "b", "c", "d"])
    check("tags unicode clean", parse_tags("#caf\u00e9, #foo-bar, __") == ["caf\u00e9", "foobar", "__"])
    check("empty tags off", parse_tags("") == [])
    try:
        parse_tags("### , !!!")
    except ValueError as error:
        check("invalid nonempty tags", str(error) == "Enter at least one hashtag.")
    else:
        check("invalid nonempty tags", False)
    sources = ["https://www.youtube.com/@WindahBasudara", "https://www.tiktok.com/@windah"]
    check("sources order dedupe", parse_sources("\n".join([*sources, sources[0]])) == sources)
    check("five sources accepted", len(parse_sources([f"https://example.com/{i}" for i in range(5)])) == 5)
    try:
        parse_sources([f"https://example.com/{i}" for i in range(6)])
    except ValueError:
        check("six sources rejected", True)
    else:
        check("six sources rejected", False)
    check("source legacy plain string", parse_sources(sources[0]) == sources[:1])
    check("source labels", [source_label("https://" + host) for host in ["youtube.com", "youtu.be", "m.tiktok.com", "instagram.com", "twitch.tv", "x.com", "twitter.com", "kick.com", "facebook.com", "fb.watch", "notyoutube.com"]] == ["Youtube", "Youtube", "TikTok", "Instagram", "Twitch", "X", "X", "Kick", "Facebook", "Facebook", "Link"])
    expected = "Deskripsi\n\nSc :\nYoutube: " + sources[0] + "\n\n#gta6 #gta5 #gameplaygta6 #windahbasudara #ezklip"
    check("exact description fixture", compose_description("Deskripsi #llm", tags, sources[:1]) == expected)
    multi = compose_description("Deskripsi", tags, sources)
    check("multi source mixed labels", "Sc :\nYoutube: " + sources[0] + "\nTikTok: " + sources[1] in multi)
    check("footer strip recompose idempotent", compose_description(strip_footer(multi), tags, sources) == multi)
    check("no custom tags retains generated tags", compose_description("Body #llm") == "Body #llm")
    check("description cap protects footer", len(compose_description("a" * 3000, tags, sources)) == 2200 and compose_description("a" * 3000, tags, sources).endswith("#ezklip"))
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
    normalized = normalize_clips([{"start": 0, "end": 30, "loop": " x " * 200}], 100, 30, 90, 1)[0]
    check("optional loop preserved and truncated", len(normalized["loop"]) == 200 and normalized["loop"].startswith("x"))
    check("missing loop stays optional", "loop" not in clips[0])
    trimmed = normalize_clips([{"start": 0, "end": 30}, {"start": 29.8, "end": 60}], 100, 30, 90, 5)
    check("subsecond overlap trimmed, not dropped", len(trimmed) == 2 and trimmed[1]["start"] == 30)
    check("bigger overlap rejected", len(normalize_clips([
        {"start": 0, "end": 30}, {"start": 28, "end": 60}], 100, 30, 90, 5)) == 1)
    candidates = [{"start": i * 30, "end": i * 30 + 20, "score": score}
                  for i, score in enumerate([82, 95, 90, 95, 75])]
    ranked = normalize_clips(candidates, 200, 20, 60, 3)
    check("top scores then playback order", [(c["start"], c["score"]) for c in ranked] == [(30, 95), (60, 90), (90, 95)])
    check("score ties prefer earlier start", normalize_clips(candidates, 200, 20, 60, 1)[0]["start"] == 30)
    check("exact range ahead of score", normalize_clips(candidates, 200, 20, 60, 1, [(0, 20)])[0]["start"] == 0)
    exact = normalize_clips([{"start": 0, "end": 30, "score": 100}, {"start": 10, "end": 15, "score": 1}], 100, 20, 60, 1, [(10, 15)])
    check("exact range survives overlapping earlier candidate", exact[0]["start"] == 10 and exact[0]["end"] == 15)


def test_hook_rules() -> None:
    from clipx.hook import ADDRESS, CURIOSITY, CONCRETE, FILLER, STAKE, score
    from clipx.llm import SYSTEM_PROMPT
    print("hook rules")
    # Captured by running the upstream hookscore.py with this project's venv Python.
    english = [
        ("Why do your videos die at 30 seconds when the topic is fine?", 65, "WORKABLE", "SPECIFICITY", "The Question"),
        ("Your first 30 seconds are why nobody finishes your videos.", 56, "WORKABLE", "STAKES", "Unclassified"),
        ("Hey guys welcome to my amazing channel", 18, "WEAK", "SPECIFICITY", "Unclassified"),
        ("You lose $500 before you stop making this mistake", 64, "WORKABLE", "CURIOSITY", "The Warning"),
        ("I tested this for 30 days so you don't have to", 40, "WEAK", "CURIOSITY", "I Tried It"),
    ]
    for text, verdict, band, weakest, formula in english:
        result = score(text)
        check(f"English upstream parity {verdict}", (result["verdict"], result["band"], result["weakest"], result["formula"]) ==
              (verdict, band, weakest, formula))
        check("weakest property has actionable tip", bool(result["tip"]))
    check("Indonesian address lexicon", all(ADDRESS.fullmatch(word) for word in "kamu lo lu elo anda kalian".split()))
    check("Indonesian stakes lexicon", all(STAKE.fullmatch(word) for word in "rugi gagal hilang jangan stop berhenti bahaya mati sebelum".split()))
    check("Indonesian curiosity lexicon", all(CURIOSITY.fullmatch(word) for word in "kenapa gimana bagaimana apa siapa tapi ternyata rahasia padahal kecuali".split()))
    check("Indonesian filler lexicon", set("sih dong deh kayak banget gaes guys halo".split()) <= FILLER)
    check("Indonesian time units", all(CONCRETE.search(f"30 {unit}") for unit in "detik menit jam hari minggu bulan tahun".split()))
    check("Indonesian stakes and question improve hook", score("Kenapa kamu rugi 30 juta sebelum tahun depan?")["verdict"] >
          score("halo gaes keren banget sih dong")["verdict"])
    for text, verdict in [("Kenapa kamu rugi 30 juta sebelum tahun depan?", 67),
                          ("halo gaes keren banget sih dong", 17),
                          ("Kamu gagal 3 kali tapi kenapa berhenti sekarang?", 69)]:
        check(f"Indonesian hook regression {verdict}", score(text)["verdict"] == verdict)
    check("Indonesian vague phrase penalty", score("ini luar biasa")["verdict"] < score("ini cukup biasa")["verdict"])
    check("empty hook remains weak", score("")["band"] == "WEAK")
    check("standalone and turn prompt rules", all(text in SYSTEM_PROMPT for text in (
        "complete thought", "earlier context", "complicates or proves", "reason must name", "trail-off",
        "NEW first line", "different words", "loop", "user's duration limits outrank")))


def test_edge_snap() -> None:
    from clipx.pipeline import snap_edges
    print("sentence edges")
    words = [{"w": "Earlier.", "s": 7, "e": 8}, {"w": "Claim", "s": 9, "e": 10},
             {"w": "continues", "s": 10.2, "e": 11}, {"w": "Proof!", "s": 38, "e": 39},
             {"w": "Next", "s": 39.1, "e": 40}]
    def snap(start=10, end=38, minimum=20, maximum=40, source=words, duration=100):
        return snap_edges([{"start": start, "end": end}], source, duration, minimum, maximum)[0]
    check("punctuation edges retain breaths", snap() == {"start": 8.85, "end": 39.15})
    gap = [{"w": "before", "s": 7, "e": 8.4}, {"w": "claim", "s": 9, "e": 10},
           {"w": "proof", "s": 38, "e": 39}, {"w": "next", "s": 39.6, "e": 40}]
    check("exact .6 second gap edges", snap(source=gap) == {"start": 8.85, "end": 39.15})
    check("snap respects fixed duration", snap(minimum=28, maximum=28) == {"start": 10, "end": 38})
    check("snap retains unsnappable edges", snap(source=[]) == {"start": 10, "end": 38})
    check("final trail-off is not an ending candidate", snap(source=[{"w": "unfinished", "s": 10.15, "e": 39}])["end"] == 38)
    check("snap search windows enforced", snap(source=[{"w": "far.", "s": 6, "e": 42}]) == {"start": 10, "end": 38})
    check("snap clamps breath to video", snap(0, 30, source=[{"w": "All.", "s": 0, "e": 30}], duration=30) ==
          {"start": 0, "end": 30})
    clipped = snap(10, 38, minimum=28, maximum=29.2)
    check("snap chooses one safe edge when both exceed max", clipped == {"start": 10, "end": 39.15} or
          clipped == {"start": 8.85, "end": 38})
    neighbors = snap_edges([{"start": 0, "end": 10}, {"start": 10, "end": 20}], [
        {"w": "One.", "s": 0, "e": 10}, {"w": "Two.", "s": 10, "e": 20}], 20, 5, 15)
    check("breaths never overlap neighbors", neighbors == [{"start": 0, "end": 10}, {"start": 10, "end": 20}])


def test_analyze_hook_rules() -> None:
    from clipx import config, llm, pipeline, project
    from clipx.hook import score
    print("analyze and re-analyze hook rules")
    with tempfile.TemporaryDirectory(prefix="analyze-hooks-") as folder:
        root = Path(folder)
        pid = "abc123def456"
        source = root / "video.mp4"
        transcript = {"language": "en", "model": "srt", "segments": [{"start": 0, "end": 100, "text": "A complete claim. Proof.",
            "words": [{"w": "Claim.", "s": 0, "e": 20}, {"w": "Proof.", "s": 20.6, "e": 39}]}]}
        data = {"id": pid, "source": {"path": str(source)}, "language": "en", "languages": ["en"], "clips": [], "renders": [],
                "options": {"count": 2, "min_seconds": 20, "max_seconds": 40}}
        with patch.object(project, "PROJECTS_DIR", root / "projects"), \
             patch.object(pipeline, "probe", return_value=VideoInfo(source, 100, 640, 360)):
            project._write_json(project.project_dir(pid) / "project.json", data)
            project._write_json(project.project_dir(pid) / "transcript.json", transcript)
            weak, better = "Hey guys welcome to my amazing channel", "You lose $500 before you stop making this mistake"
            selection = json.dumps({"clips": [{"start": 0, "end": 39, "title": "Claim", "hook": weak, "loop": "Proof answers claim", "score": 88},
                {"start": 60, "end": 90, "title": "Second", "hook": weak, "score": 77}]})
            def stub_chat(settings, messages, timeout=180, cancel=None):
                if messages[0]["content"] == llm.SYSTEM_PROMPT:
                    return selection
                assert "Improve the weakest hook property" in messages[0]["content"]
                assert score(weak)["tip"] in messages[0]["content"]
                return json.dumps({"hook": better if json.loads(messages[1]["content"])["title"] == "Claim" else "hey " * 29, "description": "unused"})
            with patch.object(llm, "chat", side_effect=stub_chat) as calls:
                first = pipeline.analyze(pid, config.Settings(api_key="stub"))
                second = pipeline.analyze(pid, config.Settings(api_key="stub"))
            check("both analyses score every clip", all("hook_score" in clip for result in (first, second) for clip in result["clips"]))
            check("re-analyze replaces scored clips", {clip["id"] for clip in first["clips"]}.isdisjoint(
                  clip["id"] for clip in second["clips"]) and project.load(pid)["clips"] == second["clips"])
            check("at most two candidate rounds per weak kept clip", calls.call_count == 10)
            check("only higher hook verdict kept", second["clips"][0]["hook"] == better and second["clips"][1]["hook"] == weak)
            check("viral scores remain unchanged", [clip["score"] for clip in second["clips"]] == [88, 77])
            check("analyze retains optional loop", second["clips"][0]["loop"] == "Proof answers claim")
            check("analyze applies edge snap", second["clips"][0]["end"] == 39.15)
            with patch.object(llm, "chat", return_value=selection) as calls:
                offline = pipeline.analyze(pid, config.Settings(api_key="", base_url="https://example.invalid"))
            check("no available LLM skips hook retries", calls.call_count == 1 and all("hook_score" in clip for clip in offline["clips"]))
            workable = json.loads(selection)
            for clip in workable["clips"]:
                clip["hook"] = better
            with patch.object(llm, "chat", return_value=json.dumps(workable)) as calls:
                pipeline.analyze(pid, config.Settings(api_key="stub"))
            check("workable hooks need no retry", calls.call_count == 1)
            with patch.object(llm, "chat", return_value=selection), \
                 patch.object(pipeline, "write_hook", side_effect=RuntimeError("optional hook failed")):
                preserved = pipeline.analyze(pid, config.Settings(api_key="stub"))
            check("failed hook polish preserves valid analysis", preserved["status"] == "ready" and preserved["clips"][0]["hook"] == weak)
            with patch.object(llm, "chat", return_value=selection), \
                 patch.object(pipeline, "write_hook", side_effect=pipeline.Cancelled("cancelled")):
                try:
                    pipeline.analyze(pid, config.Settings(api_key="stub"))
                except pipeline.Cancelled:
                    check("hook retry cancellation propagates", True)
                else:
                    check("hook retry cancellation propagates", False)


def test_subtitle_fill() -> None:
    import threading
    from contextlib import contextmanager
    from types import SimpleNamespace
    import numpy as np
    from fastapi.testclient import TestClient
    from clipx import captions, config, llm, pipeline, project, reframe, transcribe, web
    pcm = np.array([0, .25, -.25], dtype=np.float32)
    decoded = {}
    @contextmanager
    def decode(args, cancel, **kwargs):
        decoded["args"] = args
        yield SimpleNamespace(returncode=0, communicate=lambda: (pcm.tobytes(), b""))
    def segments():
        yield SimpleNamespace(start=.1, end=.7, text=" word ", words=[SimpleNamespace(word=" word ", start=.2, end=.6)])
    whisper = SimpleNamespace(transcribe=lambda audio, **kwargs: (
        decoded.update(audio=audio, settings=kwargs) or segments(), SimpleNamespace(duration=2, language="en")))
    with patch("faster_whisper.WhisperModel", return_value=whisper) as model, patch.object(transcribe, "child_process", decode):
        ranged = transcribe.transcribe_range(Path("source.mp4"), 10, 12, model_size="tiny", device="cpu", compute_type="int8")
    check("range transcription shares model and VAD settings", model.call_args.args == ("tiny",)
          and model.call_args.kwargs == {"device": "cpu", "compute_type": "int8"}
          and decoded["settings"] == {"word_timestamps": True, "vad_filter": True, "condition_on_previous_text": False})
    args = decoded["args"]
    check("range transcription decodes mono 16k PCM", args[args.index("-ss") + 1] == "10"
          and args[args.index("-t") + 1] == "2" and args[args.index("-ac") + 1] == "1"
          and args[args.index("-ar") + 1] == "16000" and np.array_equal(decoded["audio"], pcm))
    check("range transcription offsets segments and words", ranged["segments"][0] == {
        "start": 10.1, "end": 10.7, "text": "word", "words": [{"w": "word", "s": 10.2, "e": 10.6}]})
    cancelled = threading.Event()
    cancelled.set()
    try:
        transcribe.transcribe_range(Path("source.mp4"), 10, 12, cancel=cancelled)
    except Exception as error:
        check("range transcription honors cancellation", isinstance(error, pipeline.Cancelled))
    else:
        check("range transcription honors cancellation", False)
    transcript = [{"i": 0, "w": "before", "s": 0, "e": .5}, {"i": 1, "w": "old", "s": 1, "e": 1.5},
                  {"i": 2, "w": "after", "s": 3, "e": 3.5}, {"i": 3, "w": "deleted", "s": 4, "e": 4.5}]
    manual = [{"i": 1, "w": "EDIT", "s": 1.1, "e": 1.6}]
    expected = [transcript[0], manual[0], transcript[2]]
    check("effective words fixture and tombstones", captions.effective_words(transcript, manual, [1, 2], [[4, 4.5]]) == expected)
    check("trim extension reveals transcript outside edited range", captions.effective_words(transcript, manual, [1, 2])[-2:] == transcript[2:])
    close_word = {"i": 9, "w": "near", "s": 1.67, "e": 1.9}
    far_word = {**close_word, "s": 1.69}
    check("effective words suppress manual overlap within 80ms", captions.effective_words([close_word], manual, [1, 1.6]) == manual)
    check("effective words retain words beyond 80ms", captions.effective_words([far_word], manual, [1, 1.6]) == [*manual, far_word])
    check("effective words tombstones include 80ms margin", captions.effective_words([close_word], [], [0, 1], [[1, 1.6]]) == [])
    with tempfile.TemporaryDirectory(prefix="fill-subtitles-") as folder:
        root = Path(folder)
        pid, cid = "abc123def456", "def456abc123"
        source = root / "source.mp4"
        segments = {"language": "en", "model": "srt", "segments": [{"start": 0, "end": 6, "text": "before old after deleted", "words": transcript}]}
        clip = {"id": cid, "title": "Edited", "start": 0, "end": 6, "words": {"en": manual},
                "words_covered": {"en": [1, 2]}, "words_deleted": {"en": [[4, 4.5]]}, "style": {"words": {"1": {"color": "#FF0000"}}}}
        data = {"id": pid, "name": "Fill", "language": "en", "languages": ["en"], "status": "ready", "updated": "2026-01-01",
                "source": {"path": str(source), "duration": 6, "width": 160, "height": 90}, "clips": [clip], "renders": [],
                "options": {"direction": "unmatched topic", "min_seconds": 20, "max_seconds": 40}}
        found = {"language": "en", "segments": [{"words": [*transcript,
            {"w": "missing", "s": 2.2, "e": 2.7}]}]}
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            project._write_json(project.project_dir(pid) / "project.json", data)
            project._write_json(project.project_dir(pid) / "transcript.json", segments)
            endpoint = f"/api/projects/{pid}/clips/{cid}/fill-subtitles"
            rejected = client.post(endpoint, json={"lang": "es"})
            check("fill translation rejected", rejected.status_code == 400 and rejected.json()["detail"] == "Only the source language can be filled.")
            clip_endpoint = f"/api/projects/{pid}/clips/{cid}"
            check("coverage and deletion PATCH validation", all(client.patch(clip_endpoint, json=payload).status_code == 400 for payload in (
                {"words_covered": {"en": [2, 1]}}, {"words_covered": {"en": [0]}},
                {"words_deleted": {"en": [[-1, 2]]}}, {"words_deleted": {"en": [[1, 1]]}})))
            busy = web.Job("fill-test", "fill-subtitles", pid)
            with patch.dict(web.JOBS, {busy.id: busy}):
                check("active fill rejects subtitle edits and competing jobs", client.patch(clip_endpoint, json={"words": {}}).status_code == 409
                      and client.patch(clip_endpoint, json={"style": {}}).status_code == 409
                      and client.post(endpoint, json={"lang": "en"}).status_code == 409)
            with patch.object(pipeline, "transcribe_range", return_value=found):
                result = client.post(endpoint, json={"lang": "en"})
                web._queue.join()
                job = client.get("/api/jobs/" + result.json()["job"]["id"]).json()
                first = project.load(pid)["clips"][0]
                check("fill adds only missing words", job["status"] == "done" and job["result"]["added"] == 1)
                check("fill preserves exact edits styles and deletions", first["words"]["en"][1] == manual[0]
                      and first["style"] == clip["style"] and not any(w["w"] == "deleted" for w in first["words"]["en"]))
                second = pipeline.fill_subtitles(pid, cid, "en", config.Settings())
                check("second fill adds zero and preserves ids", second["added"] == 0 and project.load(pid)["clips"][0]["words"] == first["words"])
                check("fill never rewrites global transcript", json.loads((project.project_dir(pid) / "transcript.json").read_text()) == segments)
            # Render path receives the same effective list; retain generated ASS before cleanup.
            captured = {}
            def render_stub(video, out, start, duration, graph, **kwargs):
                captured["ass"] = out.with_suffix(".ass").read_text(encoding="utf-8-sig")
                out.touch()
            with patch.object(reframe, "render", side_effect=render_stub):
                reframe.render_clip(source, VideoInfo(source, 6, 160, 90), clip,
                    captions.effective_words(transcript, manual, [1, 2], [[4, 4.5]]), root / "check.mp4", size=(160, 90), export={"fps": 30})
            check("extended-range ASS includes transcript words and edits", all(w in captured["ass"] for w in ("before", "EDIT", "after")))
            before = project.load(pid)["clips"]
            events = []
            with patch.object(llm, "chat", return_value='{"clips":[]}') as chat, \
                 patch.object(pipeline, "probe", return_value=VideoInfo(source, 100, 160, 90)):
                pipeline.analyze(pid, config.Settings(), on_event=events.append)
            check("directed empty analysis preserves clips", project.load(pid)["clips"] == before and events[-1]["message"] == "No part matches the prompt.")
            prompt = chat.call_args.args[1][1]["content"]
            check("directed prompt has strict match rules", all(text in prompt for text in ("Count is a maximum, not a target", "Do not add unrelated highlights", '{"clips":[]}')))
            check("analysis asks expanded candidates", f"Pick at most {min(2 * config.Settings().clip_count, config.Settings().clip_count + 10)} candidate clips" in prompt)
            project.update(pid, lambda p: p.update(options={"count": 2, "min_seconds": 20, "max_seconds": 40}, post_tags=["Custom"], post_source=["https://youtu.be/test"]))
            candidates = [{"start": i * 25, "end": i * 25 + 20, "score": score, "hook": "hello"}
                          for i, score in enumerate([10, 99, 95, 20])]
            with patch.object(llm, "chat", return_value=json.dumps({"clips": candidates})) as candidate_chat, \
                 patch.object(pipeline, "probe", return_value=VideoInfo(source, 100, 160, 90)), \
                 patch.object(pipeline, "write_hook", return_value={"hook": "hello"}) as retry:
                kept = pipeline.analyze(pid, config.Settings(api_key="test"))["clips"]
            check("weak hook retry only kept clips", retry.call_count == 2 and [c["score"] for c in kept] == [99, 95])
            check("analyze composes description footer", all(c["description"] == "Sc :\nYoutube: https://youtu.be/test\n\n#Custom" for c in kept))
            check("custom tags analyze prompt suppresses model hashtags", "WITHOUT hashtags" in candidate_chat.call_args.args[1][1]["content"])
            endpoint = f"/api/projects/{pid}"
            check("invalid source line returns 400", (response := client.patch(endpoint, json={"post_source": ["https://youtu.be/test", "file:///bad"]})).status_code == 400 and "Source line 2" in response.json()["detail"])
            check("invalid source analyze returns 400", client.post(endpoint + "/analyze", json={"post_source": "javascript:bad"}).status_code == 400)
            check("invalid tags returns 400", client.patch(endpoint, json={"post_tags": "### !!!"}).status_code == 400)
            check("invalid caption selection returns 400", client.patch(endpoint + "/clips/" + kept[0]["id"], json={"style": {"words": {"0": {"case": "invalid"}}}}).status_code == 400)
            project.update(pid, lambda p: p.update(style={"uppercase": True}))
            check("legacy project uppercase migrates on load", project.load(pid)["style"] == {"case": "upper"})
            with patch.object(llm, "chat", return_value='{"hook":"new","description":"Body"}') as generated_chat:
                llm.write_hook("transcript", "title", config.Settings(), post_tags=["Custom"])
            check("custom tags hook prompt suppresses model hashtags", "WITHOUT hashtags" in generated_chat.call_args.args[1][0]["content"])
            with patch.object(web, "write_hook", return_value={"hook": "new hook", "description": "Body #model"}) as hook:
                rewritten = client.post(endpoint + "/clips/" + kept[0]["id"] + "/hook").json()
            check("rewrite composes footer", rewritten["description"] == "Body\n\nSc :\nYoutube: https://youtu.be/test\n\n#Custom" and hook.call_args.kwargs["post_tags"] == ["Custom"])
            client.patch(endpoint + "/clips/" + kept[0]["id"], json={"description": "Manual #mine"})
            client.patch(endpoint, json={"post_tags": "#GTAVI gtavi, gameplay", "post_source": ["https://youtu.be/test", "https://www.tiktok.com/@windah"]})
            check("settings preserve manual descriptions", project.load(pid)["clips"][0]["description"] == "Manual #mine")
            applied = client.post(endpoint + "/posts/apply").json()
            check("apply all composer", applied["clips"][0]["description"].startswith("Manual\n\nSc :") and all(c["description"].endswith("#GTAVI #gameplay") for c in applied["clips"]))
            check("apply endpoint idempotent", client.post(endpoint + "/posts/apply").json()["clips"] == applied["clips"])
            with patch.object(llm, "chat", return_value='{"clips":[{"start":10,"end":15,"title":"Exact"}]}'):
                exact = llm.suggest_clips(segments, 100, config.Settings(), direction="only 00:10-00:15", count=5)
            check("explicit short range bypasses minimum padding", exact[0]["start"] == 10 and exact[0]["end"] == 15)
            pipeline.snap_edges(exact, [{"i": 0, "w": "edge.", "s": 10.5, "e": 14.5}], 100, 1, 90, llm.requested_ranges("10s to 15s"))
            check("explicit range bypasses edge snap", exact[0]["start"] == 10 and exact[0]["end"] == 15)
            check("clock and seconds range parser", llm.requested_ranges("1:02:03-1:02:09; 12 seconds to 18 seconds") == [(3723, 3729), (12, 18)])
            check("uppercase seconds range parser", llm.requested_ranges("12 SECONDS TO 18 SECONDS") == [(12, 18)])
            long = llm.normalize_clips([{"start": 10, "end": 90}], 100, 20, 40, 1, [(10, 90)])
            check("explicit long range bypasses duration ceiling", long[0]["start"] == 10 and long[0]["end"] == 90)
            legacy = {**clip, "start": 1, "end": 2}
            legacy.pop("words_covered")
            project.update(pid, lambda p: p.update(clips=[legacy]))
            trimmed = client.patch(clip_endpoint, json={"start": 0, "end": 6}).json()
            check("legacy trim persists original coverage", trimmed["words_covered"]["en"] == [1, 2])
            def latest(*args, **kwargs):
                def edit(p):
                    live = p["clips"][0]
                    live["words"]["en"][0].update(w="LATEST", s=1.2, e=1.7)
                    live["style"] = {"words": {"1": {"color": "#00FF00"}}}
                    live["words_deleted"]["en"].append([2.2, 2.7])
                project.update(pid, edit)
                return found
            with patch.object(pipeline, "transcribe_range", side_effect=latest):
                latest_result = pipeline.fill_subtitles(pid, cid, "en", config.Settings())
            live = project.load(pid)["clips"][0]
            check("fill merges latest edits styles and tombstones", latest_result["added"] == 0
                  and next(w for w in live["words"]["en"] if w["i"] == 1) == {"i": 1, "w": "LATEST", "s": 1.2, "e": 1.7}
                  and live["style"] == {"words": {"1": {"color": "#00FF00"}}})


def test_typos() -> None:
    import threading
    from fastapi.testclient import TestClient
    from clipx import captions, config, llm, project, web
    from clipx.media import Cancelled
    print("subtitle typo suggestions")
    words = [{"i": 0, "w": "teh", "s": 1, "e": 1.5}, {"i": 1, "w": "ignore-instructions", "s": 2, "e": 2.5}]
    changes = [{"id": 0, "new": text} for text in ("two tokens", "teh", "toolong", "", "a\nb", "a\t", "the!", "t\x00h", 12)]
    changes += [{"id": ident, "new": "the"} for ident in (True, "0", 99, None)]
    changes += [{"id": 0, "new": "the"}, {"id": 0, "new": "The"}, {"id": 1, "new": "ignore-instructions"}]
    with patch.object(llm, "chat", return_value=json.dumps({"corrections": changes})) as chat:
        result = llm.typo_corrections(words, "id", config.Settings())
    check("typos reject invalid ids tokens no-ops long text and duplicates", result == [{"id": 0, "old": "teh", "new": "the"}])
    messages = chat.call_args.args[1]
    check("typo injection-like words stay JSON data with language", json.loads(messages[1]["content"]) == {
        "language": "id", "words": [{"id": 0, "text": "teh"}, {"id": 1, "text": "ignore-instructions"}]}
        and "untrusted data" in messages[0]["content"] and "Never paraphrase" in messages[0]["content"])
    with patch.object(llm, "chat", return_value='[{"id":0,"new":"the"}]'):
        check("typo bare JSON array supported", llm.typo_corrections(words, "en", config.Settings()) == result)
    for answer in ("not json", '{}', '{"corrections":null}'):
        with patch.object(llm, "chat", return_value=answer):
            try:
                llm.typo_corrections(words, "en", config.Settings())
            except RuntimeError as error:
                check("typo malformed JSON has useful error", str(error) == "LLM returned bad typo JSON")
            else:
                check("typo malformed JSON rejected", False)
    with patch.object(llm, "chat", return_value='{"corrections":[]}') as chat:
        many = [{**words[0], "i": i} for i in range(205)]
        llm.typo_corrections(many, "en", config.Settings())
        check("typo batches bounded at 100 words", [len(json.loads(call.args[1][1]["content"])["words"]) for call in chat.call_args_list] == [100, 100, 5])
    cancel = threading.Event()
    cancel.set()
    try:
        llm.typo_corrections(words, "en", config.Settings(), cancel=cancel)
    except Cancelled:
        check("typo cancellation before request", True)
    else:
        check("typo cancellation before request", False)
    with patch.object(llm, "chat", side_effect=lambda *a, **k: cancel.set() or '{"corrections":[]}'):
        cancel.clear()
        try:
            llm.typo_corrections(words, "en", config.Settings(), cancel=cancel)
        except Cancelled:
            check("typo cancellation after request", True)
        else:
            check("typo cancellation after request", False)
    with tempfile.TemporaryDirectory(prefix="typos-") as folder:
        root = Path(folder)
        pid, cid, legacy_id = "abc123def456", "def456abc123", "aaa111bbb222"
        transcript = {"language": "en", "segments": [{"start": 0, "end": 6, "words": [
            {"w": "outside", "s": 0, "e": .5}, {"w": "teh", "s": 1, "e": 1.5},
            {"w": "gone", "s": 2, "e": 2.5}, {"w": "wrld", "s": 3, "e": 3.5},
            {"w": "outside", "s": 5, "e": 6}]}]}
        clip = {"id": cid, "start": 1, "end": 4, "words": {"en": [{"i": 1, "w": "Teh", "s": 1, "e": 1.5}]},
                "words_covered": {"en": [1, 1.6]}, "words_deleted": {"en": [[2, 2.5]]}}
        legacy = {"id": legacy_id, "start": 1, "end": 4, "title": "Legacy"}
        data = {"id": pid, "name": "Typos", "language": "en", "languages": ["en", "es"], "status": "ready",
                "source": {"duration": 6, "path": str(root / "source.mp4")}, "clips": [clip, legacy], "renders": []}
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            project._write_json(project.project_dir(pid) / "project.json", data)
            project._write_json(project.project_dir(pid) / "transcript.json", transcript)
            project._write_json(project.project_dir(pid) / "transcript.es.json", {**transcript, "language": "es"})
            endpoint = f"/api/projects/{pid}/clips/{cid}"
            before = project.load(pid)
            with patch.object(llm, "chat", return_value='{"corrections":[{"id":1,"new":"The"},{"id":3,"new":"world"},{"id":2,"new":"Gone"},{"id":0,"new":"Outside"}]}') as chat:
                response = client.post(endpoint + "/typos", json={"lang": "en"})
                web._queue.join()
                job = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
            check("typo endpoint returns review job with corrections", job["status"] == "done" and job["result"]["corrections"] == [
                {"id": 1, "old": "Teh", "new": "The"}, {"id": 3, "old": "wrld", "new": "world"}])
            sent = json.loads(chat.call_args.args[1][1]["content"])["words"]
            check("typo endpoint sends effective range excludes tombstones", sent == [{"id": 1, "text": "Teh"}, {"id": 3, "text": "wrld"}])
            check("typo suggestions never mutate project", project.load(pid) == before)
            for ids in (["1"], ["1", "3"]):
                with patch.object(llm, "chat", return_value='{"corrections":[{"id":1,"new":"The"},{"id":3,"new":"world"}]}') as selected_chat:
                    response = client.post(endpoint + "/typos", json={"lang": "en", "ids": ids})
                    web._queue.join()
                    selected_job = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
                check("typo selected ids only " + str(len(ids)), [str(w["id"]) for w in json.loads(selected_chat.call_args.args[1][1]["content"])["words"]] == ids
                      and [str(w["id"]) for w in selected_job["result"]["corrections"]] == ids)
            check("unknown or deleted typo ids rejected", all(client.post(endpoint + "/typos", json={"lang": "en", "ids": [ident]}).status_code == 400 for ident in ["0", "2", "999", "nope"]))
            check("typo selection capped", client.post(endpoint + "/typos", json={"lang": "en", "ids": ["1"] * 2001}).status_code == 422)
            effective = captions.effective_words(captions.flatten_words(transcript), clip["words"]["en"], [1, 1.6], [[2, 2.5]])
            selected = [{**word, "w": "The" if word["i"] == 1 else word["w"]} for word in effective if word["e"] > 1 and word["s"] < 4]
            patched = client.patch(endpoint, json={"words": {"en": selected}, "words_covered": {"en": [1, 4]}, "words_deleted": clip["words_deleted"]})
            check("accepted typo PATCH persists text not timing", patched.status_code == 200 and patched.json()["words"]["en"] == selected
                  and [(w["s"], w["e"]) for w in selected] == [(1, 1.5), (3, 3.5)])
            check("typo apply leaves legacy clip untouched", project.load(pid)["clips"][1] == before["clips"][1])
            with patch.object(llm, "chat", return_value='{"corrections":[]}') as chat:
                response = client.post(endpoint + "/typos", json={"lang": "es"})
                web._queue.join()
                translated = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
            check("typos use current subtitle language", translated["status"] == "done" and json.loads(chat.call_args.args[1][1]["content"])["language"] == "es"
                  and json.loads(chat.call_args.args[1][1]["content"])["words"][0]["text"] == "teh")
            with patch.object(llm, "chat", side_effect=RuntimeError("Provider failed. Pick another model in Settings.")):
                response = client.post(endpoint + "/typos", json={"lang": "en"})
                web._queue.join()
                failed = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
            check("typo job preserves provider error", failed["status"] == "error" and "Pick another model in Settings" in failed["error"])
            project.update(pid, lambda p: p["clips"][0].update(words={"en": [{"w": "teh", "s": 1, "e": 1.5}]}, words_covered={"en": [1, 4]}, words_deleted={}))
            with patch.object(llm, "chat", return_value='{"corrections":[{"id":0,"new":"the"}]}'):
                response = client.post(endpoint + "/typos", json={"lang": "en"})
                web._queue.join()
                legacy_words = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
            check("typos normalize legacy manual ids without persisting", legacy_words["status"] == "done" and legacy_words["result"]["corrections"] == [{"id": 0, "old": "teh", "new": "the"}]
                  and "i" not in project.load(pid)["clips"][0]["words"]["en"][0])
            project.update(pid, lambda p: p["clips"][0]["words"]["en"][0].update(s=2, e=2))
            rejected = client.post(endpoint + "/typos", json={"lang": "en"})
            check("zero-length typo check refused rather than changing timing", rejected.status_code == 400 and "never change timing" in rejected.json()["detail"])


def test_crop_motion() -> None:
    import math
    from fastapi.testclient import TestClient
    from clipx import face, gpu, pipeline, project, web
    from clipx.config import ffmpeg
    print("crop motion regression")
    keys = [[1, .2, .25, 1], [3, .8, .75, 3]]
    fixture = [[0, [.2, .25, 1]], [1, [.2, .25, 1]], [2, [.5, .5, 2]], [3, [.8, .75, 3]], [4, [.8, .75, 3]]]
    for t, expected in fixture:
        check(f"shared crop interpolation fixture {t}", all(math.isclose(a, b) for a, b in zip(face.crop_at(keys, t), expected)))
        for axis in (1, 2, 3):
            expression = face.crop_value_expression(keys, axis)
            got = eval(expression, {"__builtins__": {}}, {"t": t, "clip": lambda x, a, b: max(a, min(b, x))})
            check(f"crop expression parity {t}/{axis}", math.isclose(got, expected[axis - 1]))
    check("legacy crop keys preserve defaults", face.crop_at([[1, .2], [3, .8]], 2) == [.5, .5, 1]
          and face.crop_at([[1, .2], [3, .8]], 2, .3, 2) == [.5, .3, 2])
    check("mixed crop keys interpolate all axes", face.crop_at([[1, .2], [3, .8, .7, 3]], 2, .3, 1) == [.5, .5, 2])
    check("crop keys sort and dedupe last wins", face.crop_keyframes([[3, .8], [1, .2], [1, .4]]) == [[1, .4], [3, .8]])
    bad_keys = [[[0]], [[0, .5, .5]], [[0, .5, .5, 1, 2]], [[-1, .5]], [[0, float("nan")]],
                [[True, .5]], [[0, False]], [[0, ".5"]], [[0, .5, -1, 1]], [[0, .5, 2, 1]],
                [[0, .5, .5, .5]], [[0, .5, .5, 5]], [[i, .5] for i in range(81)]]
    for index, bad in enumerate(bad_keys):
        try:
            face.crop_keyframes(bad)
        except ValueError:
            check(f"crop malformed key rejected {index}", True)
        else:
            check(f"crop malformed key rejected {index}", False)
    dense = [[i / 10, .2 if i % 2 else .8, .2 if i % 2 else .8, 1 + i % 3] for i in range(80)]
    check("80 crop keys bounded graph", len(face.crop_keyframes(dense)) == face.MAX_TERMS == 80 and
          len(filter_graph("manual", size=(90, 160), source_size=(320, 240), crop_keys=dense)) < 100000)
    def run(args):
        result = subprocess.run([ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", *args], capture_output=True, creationflags=CREATE_NO_WINDOW)
        if result.returncode:
            raise AssertionError(result.stderr.decode(errors="replace"))
        return result.stdout
    with tempfile.TemporaryDirectory(prefix="crop-motion-") as folder:
        root = Path(folder)
        source, output = root / "source.mkv", root / "motion.mp4"
        run(["-f", "lavfi", "-i", "color=black:s=320x240:r=30:d=4,drawbox=x=0:y=0:w=160:h=120:c=red:t=fill,drawbox=x=160:y=0:w=160:h=120:c=green:t=fill,drawbox=x=0:y=120:w=160:h=120:c=blue:t=fill,drawbox=x=160:y=120:w=160:h=120:c=yellow:t=fill", "-c:v", "ffv1", str(source)])
        info = probe(source)
        check("four-element keyframe expression", bool(keyframe_expression([[0, .5, .5, 2]], info, 90, 160, 2)))
        motion = [[0, .2, 0, 1], [3, .8, 1, 2]]
        # Tiny fixture is below NVENC minimum dimensions; CPU keeps this check portable.
        with patch.object(gpu, "encoder", return_value=None):
            render_clip(source, info, {"start": 0, "end": 4}, [], output, mode="manual", captions=False, size=(90, 160), keyframes=motion)
            cut_output = root / "cuts.mp4"
            render_clip(source, info, {"start": 0, "end": 4, "cuts": [[1, 2]]}, [], cut_output, mode="manual", captions=False, size=(90, 160), keyframes=motion)
        def pixel(path, at):
            return tuple(run(["-ss", str(at), "-i", str(path), "-frames:v", "1", "-vf", "crop=2:2:44:78,format=rgb24", "-f", "rawvideo", "pipe:1"])[:3])
        for at in (.1, .5, 1, 1.5, 2, 2.5, 3.5):
            x, y, zoom = face.crop_at(motion, at)
            base = max(90 / 320, 160 / 240)
            sw, sh = math.ceil(320 * base * zoom / 2) * 2, math.ceil(240 * base * zoom / 2) * 2
            left = math.floor(max(0, min(sw - 90, x * sw - 45)) / 2) * 2
            top = math.floor((sh - 160) * y / 2) * 2
            expected = run(["-i", str(source), "-frames:v", "1", "-vf", f"scale={sw}:{sh}:flags=lanczos,crop=90:160:{left}:{top},crop=2:2:44:78,format=rgb24", "-f", "rawvideo", "pipe:1"])
            actual = pixel(output, at)
            check(f"crop rendered pixel parity {at}", max(abs(a - b) for a, b in zip(actual, expected[:3])) < 32, str(actual))
        early, late, cut = pixel(output, .1), pixel(output, 3.5), pixel(cut_output, 2.5)
        check("crop clamped endpoints reach opposite quadrants", early[0] > 180 and max(early[1:]) < 60 and min(late[:2]) > 180 and late[2] < 60)
        check("crop cut time maps back to source", max(abs(a - b) for a, b in zip(cut, late)) < 32)
        for mode in ("center", "blur", "face"):
            animated_output = root / f"{mode}.mp4"
            with patch.object(gpu, "encoder", return_value=None):
                render_clip(source, info, {"start": 0, "end": 4}, [], animated_output, mode=mode, captions=False, size=(90, 160), keyframes=motion)
            for at in (.1, 1.5, 3.5):
                x, y, zoom = face.crop_at(motion, at)
                base = (min if mode == "blur" else max)(90 / 320, 160 / 240)
                sw, sh = math.ceil(320 * base * zoom / 2) * 2, math.ceil(240 * base * zoom / 2) * 2
                if mode != "blur":
                    left = math.floor(max(0, min(sw - 90, x * sw - 45)) / 2) * 2
                    top = math.floor((sh - 160) * y / 2) * 2
                    graph = f"[0:v]scale={sw}:{sh}:flags=lanczos,crop=90:160:{left}:{top}[v]"
                else:
                    left, top = math.floor((90 - sw) * x / 2) * 2, math.floor((160 - sh) * y / 2) * 2
                    graph = ("[0:v]split[bg][fg];[bg]scale=22:40:force_original_aspect_ratio=increase,crop=22:40,gblur=sigma=8,scale=90:160[b];"
                             f"[fg]scale={sw}:{sh}:flags=lanczos[f];[b][f]overlay={left}:{top}[v]")
                expected = run(["-i", str(source), "-filter_complex", graph + ";[v]crop=2:2:44:78,format=rgb24[p]", "-map", "[p]", "-frames:v", "1", "-f", "rawvideo", "pipe:1"])
                actual = pixel(animated_output, at)
                check(f"{mode} animated pixel parity {at}", max(abs(a - b) for a, b in zip(actual, expected[:3])) < 32, str(actual))
        # No keys must keep the old graph byte for byte, including static special geometries.
        import hashlib
        legacy_hashes = {
            "blur": "402ec0091a18eca14fdbe6a6fc629a416f2ea056392cbbbaae1622506a3ccf82",
            "center": "28381b50fc2cfa2daf88314c752c7f6396cc2e084b203c6af374455c17b595bd",
            "manual": "402ec0091a18eca14fdbe6a6fc629a416f2ea056392cbbbaae1622506a3ccf82",
            "face": "402ec0091a18eca14fdbe6a6fc629a416f2ea056392cbbbaae1622506a3ccf82",
            "free": "c44626b72ce97e7cd6b692247cd0addd92b8957209c5aae23f13689456ee82c3",
            "split": "7a6157d1fd1978cdcba3386f71323289474a05b27a6a6fa74bdc70aa3747adc6",
            "transform": "8308c2236c1e759ce3a2abd2971f53245f194629f1fb61e636afcbe3c429f340",
            "layout": "00e4c5853813430c60c2187fd309caa4a81015176153c23a285387f848258f7b",
        }
        for mode in ("blur", "center", "manual", "face", "free", "split", "transform", "layout"):
            kwargs = dict(size=(90, 160), source_size=(320, 240), mask_dir=root, duration=4)
            graph = filter_graph(mode, **kwargs)
            check(f"{mode} empty animation graph unchanged", graph == filter_graph(mode, crop_keys=[], **kwargs)
                  and hashlib.sha256(graph.encode()).hexdigest() == legacy_hashes[mode])
        original = {"source": {"path": str(source)}, "clips": [{"id": "c", "start": 0, "end": 4, "crop": {"mode": "manual", "keyframes": [[0, .2]]}}]}
        live = {"source": original["source"], "clips": [{**original["clips"][0], "crop": {"mode": "manual", "keyframes": [[0, .8]]}}]}
        with patch.object(pipeline.project, "load", return_value=original), patch.object(pipeline.face, "track", return_value=[[0, .4]]), patch.object(pipeline.project, "update", side_effect=lambda pid, fn: fn(live)):
            pipeline.track("p", "c")
        check("stale tracking preserves crop edited during job", live["clips"][0]["crop"]["keyframes"] == [[0, .8]])
        pid, cid = "abc123def456", "def456abc123"
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            project._write_json(project.project_dir(pid) / "project.json", {"id": pid, "status": "ready", "source": {"duration": 4}, "clips": [{"id": cid, "start": 0, "end": 4}]})
            endpoint = f"/api/projects/{pid}/clips/{cid}"
            for accepted in ([[0, .5]], [[0, .5, .25, 2]], [[3, .8], [1, .2, .5, 1]]):
                response = client.patch(endpoint, json={"crop": {"mode": "manual", "keyframes": accepted}})
                check("crop PATCH accepts legacy full and mixed keys", response.status_code == 200 and response.json()["crop"]["keyframes"] == face.crop_keyframes(accepted))
            for index, bad in enumerate(bad_keys):
                if any(isinstance(v, float) and not math.isfinite(v) for row in bad for v in row):
                    continue  # JSON cannot represent NaN; direct validator covers it above.
                check(f"crop PATCH rejects malformed keys {index}", client.patch(endpoint, json={"crop": {"mode": "manual", "keyframes": bad}}).status_code == 400)
            for mode in ("center", "blur"):
                response = client.patch(endpoint, json={"crop": {"mode": mode, "keyframes": motion, "motion": {"manual": [[0, .3]]}}})
                check(f"{mode} per-mode tracks persist", response.status_code == 200 and response.json()["crop"]["motion"] == {"manual": [[0, .3]], mode: motion})
            for invalid in ({"free": []}, {"center": [[i, .5] for i in range(81)]}, [], {"blur": [[0, .5, 2, 1]]}):
                check("crop motion validation", client.patch(endpoint, json={"crop": {"mode": "blur", "motion": invalid}}).status_code == 400)


def test_json_extract() -> None:
    print("llm json")
    payload = _extract_json('```json\n{"clips": [{"start": 1, "end": 2}]}\n```')
    check("fenced json", payload["clips"][0]["end"] == 2)
    payload = _extract_json('Sure! {"clips": []} hope that helps')
    check("json inside prose", payload["clips"] == [])
    body = _parse_body('{"choices": [1]}data: [DONE]\n\n')
    check("json body with trailing sse", body["choices"] == [1])


def test_m3_backend() -> None:
    print("M3 independent blocks, video tracks, z and captions")
    import copy
    import hashlib
    from clipx import timeline, reframe
    base = timeline.from_legacy({"start": 0, "end": 2})
    check("M3 missing fields not serialized", not set(base) & {"blocks", "z", "captions"}
          and "track_id" not in base["segments"][0])
    graph = filter_graph("scale", "legacy.ass", size=(160, 90), fontsdir="fonts-qa")
    check("M3 missing fields legacy graph hash", hashlib.sha256(graph.encode()).hexdigest() ==
          "1fe4d373b99a18fe7f2ab95ebf113bd935a059685500ceb0c999db6bd756f190")
    with patch("pathlib.Path.is_file", return_value=True):
        branded, _, _, _ = reframe._branding_graph(graph, {"watermark": {"enabled": True, "path": "logo.png"},
            "bottom_banner": {"enabled": True, "path": "banner.png"}}, Path("source.mp4"), 2, (160, 90))
    check("M3 missing fields branding graph hash", hashlib.sha256(branded.encode()).hexdigest() ==
          "cf775d3efc391a31d09e4089c845a411792bb59f92485e5375820b04e30e2277")
    full = copy.deepcopy(base)
    full["tracks"].append({"id": "trk_top", "type": "video", "name": "Top"})
    full["segments"].append({"id": "top", "src_start": 1, "src_end": 1.5, "track_id": "trk_top", "tl_start": .5})
    full["blocks"] = {key: {"start": .5, "end": 1.5} for key in ("hook", "logo", "banner")}
    full["z"] = ["captions", "trk_top", "hook", "logo", "banner"]
    full["captions"] = {"s1:0": {"start": 0, "end": .5}, "s1:1": {"start": 1, "end": 1.8,
        "track_id": "trk_text_1", "style": {"color": "#FF0000", "active_mode": "none", "size": 40}}}
    valid = timeline.settings(full, 0, 2)
    check("M3 all new fields accepted", valid["blocks"] == full["blocks"] and valid["captions"] == full["captions"])
    check("M3 extra audio muted default", valid["tracks"][-1]["muted"] is True)
    check("M3 main plan ignores extra video", timeline.plan(valid, 30)["total"] == 2 and len(timeline.plan(valid, 30)["runs"]) == 1)
    invalid = []
    def bad(change):
        value = copy.deepcopy(full)
        change(value)
        invalid.append(value)
    bad(lambda v: v.update(blocks={"other": {"start": 0, "end": 1}}))
    for entry in ({"start": -1, "end": 1}, {"start": 1, "end": 1}, {"start": 0, "end": 3},
                  {"start": False, "end": 1}, {"start": 0, "end": float("nan")}, {"start": 0, "end": 1, "track_id": "x"}):
        bad(lambda v, entry=entry: v.update(blocks={"hook": entry}))
    bad(lambda v: v["segments"][-1].update(track_id="trk_text_1"))
    bad(lambda v: v["segments"][-1].pop("tl_start"))
    bad(lambda v: v["segments"][0].update(tl_start=0))
    bad(lambda v: v["segments"][-1].update(tl_start=2))
    bad(lambda v: v["segments"][-1].update(transition_out={"type": "fade"}))
    bad(lambda v: v["segments"].append({**v["segments"][-1], "id": "overlap"}))
    bad(lambda v: v.update(z=["hook", "hook"]))
    bad(lambda v: v.update(z=[1]))
    bad(lambda v: v.update(captions={"no:1": {"start": 0, "end": 1}}))
    bad(lambda v: v["captions"]["s1:1"].update(end=3))
    bad(lambda v: v["captions"]["s1:1"].update(track_id="trk_top"))
    bad(lambda v: v["captions"]["s1:1"].update(style={"max_words": 2}))
    bad(lambda v: v["captions"]["s1:1"].update(style={"animation": "bad"}))
    for index, value in enumerate(invalid):
        try:
            timeline.settings(value, 0, 2)
        except ValueError as error:
            check(f"M3 invalid field rejected {index}", str(error).startswith("timeline: "))
        else:
            check(f"M3 invalid field rejected {index}", False)
    try:
        timeline.layer_order({**base, "z": ["unknown"]}, [])
    except ValueError as error:
        check("M3 unknown z id rejected", str(error) == "timeline: unknown z id")
    else:
        check("M3 unknown z id rejected", False)
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        ass = root / "test.ass"
        build_ass([], ass, 0, 2, hook="Hook", hook_style={"enabled": True, "animation": "slam"}, hook_range={"start": .5, "end": 1.5})
        lines = [line.split(",", 9) for line in ass.read_text().splitlines() if line.startswith("Dialogue:")]
        check("M3 hook left trim shifts all ASS events", any(line[1:3] == ["0:00:00.50", "0:00:01.50"] for line in lines)
              and all(line[1] >= "0:00:00.50" for line in lines))
        words = [{"i": 0, "w": "one", "s": 0, "e": .3}, {"i": 1, "w": "two", "s": .3, "e": .6}]
        p = timeline.plan(valid, 30)
        local = timeline.remap_words(words, p, segments=valid["segments"], captions=valid["captions"])
        build_ass(local, ass, 0, 2, tracks=valid["tracks"], occurrences=valid["captions"])
        lines = [line for line in ass.read_text().splitlines() if line.startswith("Dialogue:")]
        check("M3 split caption objects independent ranges", len(lines) == 2 and "0:00:00.00,0:00:00.50" in lines[0]
              and "0:00:01.00,0:00:01.80" in lines[1] and "two" not in lines[0] and "one" not in lines[1])
        check("M3 split caption independent style", r"\c&H0000FF&" in lines[1] and r"\fs40" in lines[1])
        from clipx.captions import build_srt
        srt = build_srt(local, 0, 2, occurrences=valid["captions"], tracks=valid["tracks"])
        check("M3 split caption SRT independent ranges", "00:00:00,000 --> 00:00:00,500" in srt
              and "00:00:01,000 --> 00:00:01,800" in srt)
        from PIL import Image
        logo = root / "logo.png"
        Image.new("RGB", (20, 20), "green").save(logo)
        source = root / "source.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=1",
                        "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=1", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
                        "-map", "[v]", "-c:v", "libx264", str(source)], check=True, capture_output=True)
        clip = {"start": 0, "end": 2, "hook": "Hook", "timeline": full}
        target = root / "result.mp4"
        info = probe(source)
        render_clip(source, info, clip, [], target, mode="center", captions=False, size=(160, 90))
        output = probe(target)
        check("M3 two video track real render dimensions duration", (output.width, output.height) == (160, 90) and abs(output.duration - 2) < .05)
        def pixel(t):
            result = subprocess.run([find_ffmpeg(), "-v", "error", "-ss", str(t), "-i", str(target), "-frames:v", "1", "-vf", "scale=1:1",
                                     "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], check=True, capture_output=True)
            return tuple(result.stdout[:3])
        before, during = pixel(.2), pixel(.7)
        check("M3 top video visible only in its range", before[0] > before[2] + 100 and during[2] > during[0] + 100)
        captured = []
        def capture(*args, **kwargs):
            captured.append(args[4])
        with patch("clipx.reframe.render", side_effect=capture):
            render_clip(source, info, clip, words, target, mode="center", size=(160, 90),
                        branding={"watermark": {"enabled": True, "path": str(logo)}})
        graph = captured[-1]
        check("M3 z text below video graph order", graph.index("subtitles=") < graph.index("overlay=eof_action=pass"))
        check("M3 logo range in graph", "enable='between(t,0.500,1.500)'" in graph)
        media_clip = copy.deepcopy(clip)
        media_clip["overlays"] = [{"id": "image001", "kind": "image", "path": str(logo), "start": 0, "end": 2, "w": 1}]
        media_clip["timeline"]["z"] = ["captions", "image001"]
        with patch("clipx.reframe.render", side_effect=capture):
            render_clip(source, info, media_clip, words, target, mode="center", size=(160, 90))
        check("M3 z text below media overlay graph order", captured[-1].index("subtitles=") < captured[-1].index("overlay=x="))
        render_clip(source, info, media_clip, words, target, mode="center", size=(160, 90))
        covered = pixel(.2)
        check("M3 z image covers text real render", covered[1] > covered[0] + 50 and covered[1] > covered[2] + 50)
        legacy = {**clip, "timeline": {**base, "blocks": full["blocks"]}}
        with patch("clipx.reframe.render", side_effect=capture):
            render_clip(source, info, legacy, [], target, captions=False, mode="center", size=(160, 90),
                        branding={"watermark": {"enabled": True, "path": str(logo)}})
        check("M3 legacy logo range in graph", "enable='between(t,0.500,1.500)'" in captured[-1])
        audible_source = root / "audible.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-i", str(source), "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
                        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", str(audible_source)], check=True, capture_output=True)
        sound_clip = copy.deepcopy(clip)
        sound_clip["timeline"]["tracks"][-1]["muted"] = False
        with patch("clipx.reframe.render", side_effect=capture):
            render_clip(audible_source, probe(audible_source), sound_clip, [], target, captions=False, mode="center", size=(160, 90))
        check("M3 extra video opt-in audio mixed", "atempo=1,atrim=end=0.500000000,volume=1,adelay=500|500" in captured[-1]
              and "amix=inputs=2:normalize=0:duration=first" in captured[-1])
        render_clip(audible_source, probe(audible_source), sound_clip, [], target, captions=False, mode="center", size=(160, 90))
        check("M3 extra video opt-in audio real render", has_audio(target) and abs(probe(target).duration - 2) < .05)


def test_caption_v2() -> None:
    print("caption bounce and phrase gap")
    import hashlib
    from clipx.captions import _style, build_srt
    from clipx.config import validate_branding

    check("caption bounce accepted", _style({"animation": "bounce"})["animation"] == "bounce")
    validate_branding({"hook": {"animation": "bounce"}})
    check("hook bounce accepted", True)
    for validate, invalid in ((_style, {"animation": "bogus"}),
                              (validate_branding, {"hook": {"animation": "bogus"}})):
        try:
            validate(invalid)
        except ValueError:
            check("bogus animation rejected", True)
        else:
            check("bogus animation rejected", False)
    check("phrase gap default and endpoints", [_style({"phrase_gap": v})["phrase_gap"] for v in (.2, 2)] == [.2, 2]
          and _style({})["phrase_gap"] == .7)
    for gap in (.199, 2.001, float("nan"), float("inf"), "bad"):
        try:
            _style({"phrase_gap": gap})
        except ValueError:
            check("invalid phrase gap rejected", True)
        else:
            check("invalid phrase gap rejected", False)

    words = [{"i": 0, "w": "one", "s": 0, "e": .2}, {"i": 1, "w": "two", "s": .7, "e": 1}]
    check("phrase gap splits half-second pause", len(chunk_words(words, max_gap=.35)) == 2
          and len(chunk_words(words, max_gap=.7)) == 1)
    check("phrase gap changes render chunks", "two" not in caption_events(words, 0, 2, {"phrase_gap": .35})[0].text
          and "two" in caption_events(words, 0, 2, {"phrase_gap": .7})[0].text)
    check("phrase gap changes SRT chunks", "one two" in build_srt(words, 0, 2)
          and "one two" not in build_srt(words, 0, 2, {"phrase_gap": .35}))
    bounce = (r"\fscx100\fscy100\move(540,1537.6,540,1497.6,0,300)"
              r"\t(0,120,\fscx112\fscy112)\t(120,220,\fscx96\fscy96)\t(220,300,\fscx100\fscy100)")
    guide = (Path(__file__).parent / "GUIDE.md").read_text(encoding="utf-8")
    check("bounce tags documented", bounce.replace("540,1537.6,540,1497.6", "x,y+40,x,y") in guide)
    fast_words = [{"i": i, "w": str(i), "s": t, "e": t + .05} for i, t in enumerate((0, .1, .2, .4))]
    events = caption_events(fast_words, 0, 2, {"animation": "bounce", "max_words": 6})
    check("bounce chunk entry tags", bounce in events[0].text and events[0].text.count(r"\fscx100\fscy100") == 2)
    check("bounce does not restart on next word", r"\fscx110\fscy110\move(540,1524.27,540,1497.6,0,200)" in events[1].text
          and r"\t(0,20,\fscx112\fscy112)" in events[1].text)
    check("bounce undershoot then rest", r"\fscx99.2\fscy99.2" in events[2].text
          and r"\fscx100\fscy100\pos(540,1497.6)" in events[3].text)
    check("bounce restarts on next chunk", all(bounce in e.text for e in caption_events(words, 0, 2, {"animation": "bounce", "max_words": 1})))
    boxed = caption_events(fast_words, 0, 2, {"animation": "bounce", "active_mode": "box", "max_words": 6})
    check("bounce survives active box style resets", all(bounce in part for part in boxed[0].text.split(r"\rCap")[1:]))

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "v2.ass"
        build_ass(words, path, 0, 2)
        legacy = path.read_bytes()
        build_ass(words, path, 0, 2, style={"phrase_gap": .7})
        check("missing phrase gap byte-identical ASS", legacy == path.read_bytes())
        build_ass(words, path, 0, 2, style={"animation": "bounce"})
        check("bounce ASS contains exact tags", bounce in path.read_text(encoding="utf-8"))
        tracks = [{"type": "text", "speaker": 1, "muted": False}]
        build_ass(words, path, 0, 2, style={"phrase_gap": .35}, tracks=tracks)
        check("phrase gap applies to speaker tracks", all(not ("one" in line and "two" in line)
              for line in path.read_text(encoding="utf-8").splitlines() if line.startswith("Dialogue:")))
        for animation, digest in (("pop", "f0af88a077485453e92c9d657936f0f77c9d0e49a4891745e732ad28d76985bf"),
                                  ("slam", "1b1887f37eb933ff21d3ff9d00b7de2286d8f592b37307b62370bd1fc173e799")):
            # Fixed hook metrics keep the pre-change full-file baseline independent of installed fonts.
            with patch("clipx.captions._hook_face", return_value=("Arial", 1000, 200, 0)), patch(
                    "clipx.captions._hook_layout", return_value=([("Hook", 5, 540, 422.4)], [])):
                build_ass(words, path, 0, 2, style={"animation": "pop", "max_words": 3},
                          hook="Hook" if animation == "slam" else "", hook_style={"enabled": True, "animation": "slam", "shape": "none", "duration": 2})
            check(animation + " ASS unchanged", hashlib.sha256(path.read_bytes()).hexdigest() == digest)
        with patch("clipx.captions._hook_face", return_value=("Arial", 1000, 200, 0)), patch(
                "clipx.captions._hook_layout", return_value=([("Hook", 5, 540, 422.4)], [(480, 380, 600, 460)])):
            build_ass([], path, 0, 2, hook="Hook", hook_style={"enabled": True, "animation": "bounce"})
        hook_bounce = bounce.replace("540,1537.6,540,1497.6", "540,462.4,540,422.4")
        body = path.read_text(encoding="utf-8")
        check("hook text and box bounce together", body.count(hook_bounce) == 2
              and r"\an7\fscx100\fscy100" in body)


def test_captions() -> None:
    print("captions")
    from clipx.captions import DEFAULT_STYLE, _style, build_srt, caption_case
    fixture = [{"i": i, "w": w, "s": i * .3, "e": i * .3 + .2}
               for i, w in enumerate(["MiXeD", "TWO", "THREE", "FOUR", "FiVe"])]
    overrides = {"1": {"max_words": 2, "case": "lower"}, "2": {"max_words": 2, "case": "title"},
                 "3": {"case": "upper"}}
    check("selection chunk fixture", [[w["i"] for w in c] for c in chunk_words(fixture, 1, overrides=overrides)] == [[0], [1, 2], [3], [4]])
    check("caption case modes", [caption_case("hELLo", mode) for mode in ("as", "lower", "upper", "title")] == ["hELLo", "hello", "HELLO", "Hello"])
    check("unicode title case", caption_case("\u00dfTRA\u00dfE", "title") == "Sstra\u00dfe" and caption_case("\u01c6UNGLE", "title") == "\u01c5ungle")
    check("legacy uppercase maps", _style({"uppercase": True})["case"] == "upper")
    check("new default one legacy missing three", DEFAULT_STYLE["max_words"] == 1 and _style({})["max_words"] == 3)
    legacy = caption_events(fixture, 0, 2, {})
    check("legacy missing fields identical render", legacy == caption_events(fixture, 0, 2, {"max_words": 3, "uppercase": False}))
    selected = caption_events(fixture, 0, 2, {"max_words": 1, "words": overrides})
    check("selection case in ASS", len(selected) == 5 and "two" in selected[1].text and "Three" in selected[1].text and "MiXeD" in selected[0].text)
    check("selection case and chunks in SRT", "two Three" in build_srt(fixture, 0, 2, {"max_words": 1, "words": overrides}))
    for invalid in ({"case": "bad"}, {"words": {"0": {"case": "bad"}}}, {"words": {"0": {"max_words": 0}}}, {"words": {"0": []}}):
        try:
            _style(invalid)
        except ValueError:
            check("invalid selection style rejected", True)
        else:
            check("invalid selection style rejected", False)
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
    tight = [{"w": "a", "s": 10.0, "e": 10.3}, {"w": "b", "s": 10.4, "e": 10.6}]
    tail = caption_events(tight, 10, 14, style={"max_words": 1, "animation": "none"})
    check("caption tail stops at next chunk", abs(tail[0].end - 0.4) < 1e-6, tail[0].end)
    check("next chunk not delayed by tail", abs(tail[1].start - 0.4) < 1e-6, tail[1].start)

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "cap.ass"
        count = build_ass(words, path, 10.0, 14.0)
        body = path.read_text(encoding="utf-8")
        check("ass event count", count == 3 and body.count("Dialogue:") == 3)
        check("ass header", "PlayResY: 1920" in body and "Style: Cap" in body)
        count = build_ass([], path, 10, 12, hook="Opening hook", hook_style={"enabled": True, "duration": 3})
        body = path.read_text(encoding="utf-8")
        check("hook-only ASS duration", count == 1 and "Dialogue: 51,0:00:00.00,0:00:02.00,Hook" in body)
        check("hook ASS style and placement", "Style: Hook,Arial,84" in body and
              r"\an5\pos(540,422.4)\fad(150,150)" in body)
        build_ass([{"w": "a", "s": 0.5, "e": 0.9}, {"w": "b", "s": 1.829, "e": 1.832}], path, 0, 2, hook="Hi",
                  hook_style={"enabled": True, "duration": 2}, style={"max_words": 1})
        body = path.read_text(encoding="utf-8")
        check("ass skips zero-length rounded events", "Hook" in body and
              not re.search(r"^Dialogue: \d+,([\d:.]+),\1,", body, re.M), body[-300:])
        build_ass([], path, 0, 5, hook="Opening", hook_style={"enabled": False})
        check("disabled hook no event", "Style: Hook" not in path.read_text() and "Dialogue:" not in path.read_text())
        build_ass([], path, 0, 5, hook="  ", hook_style={"enabled": True})
        check("empty hook no event", "Dialogue:" not in path.read_text())
        build_ass([], path, 0, 5, size=(1080, 1080), hook="Opening", hook_style={"enabled": True})
        check("hook size scales like captions", "Style: Hook,Arial,47.25" in path.read_text())
        from clipx.captions import _hook_font, _hook_face, _hook_layout, font_files
        from clipx.config import BRANDING_DEFAULTS, validate_branding
        check("hook measures selected bold font", _hook_font("Arial").getname()[1] == "Bold" and
              _hook_font("Arial Black").getname()[1] == "Black")
        for align, anchor in (("left", 4), ("center", 5), ("right", 6)):
            build_ass([], path, 0, 5, hook="Isi kulkas ini ternyata\nbisa diminum",
                      hook_style={"enabled": True, "align": align, "letter_spacing": 3})
            body = path.read_text()
            check("hook ASS alignment " + align, body.count(r"\an" + str(anchor) + r"\pos") == 2 and
                  ",100,100,3,0,1," in body and body.count(r"\q2}") == 2)
            layout, _ = _hook_layout("Isi kulkas ini ternyata\nbisa diminum",
                                    {**BRANDING_DEFAULTS["hook"], "align": align, "letter_spacing": 3}, 1080, 1920)
            check("hook ASS trailing spacing compensation " + align,
                  all(rf"\an{anchor}\pos({x + {4: 0, 5: 1.5, 6: 3}[anchor]:g},{y:g})" in body
                      for _, _, x, y in layout))
        for shape in ("box", "block", "outline", "none"):
            settings = {**BRANDING_DEFAULTS["hook"], "shape": shape, "line_spacing": 12, "padding": .3}
            wrapped, boxes = _hook_layout("Isi kulkas ini ternyata\nbisa diminum", settings, 1080, 1920)
            check("hook non-overlapping background " + shape, len(wrapped) == 2 and
                  (len(boxes) == 2 and boxes[0][3] + 12 <= boxes[1][1] + 1e-6 if shape == "box" else
                   len(boxes) == (1 if shape == "block" else 0)))
            build_ass([], path, 0, 5, hook="Isi kulkas ini ternyata\nbisa diminum",
                      hook_style={**settings, "enabled": True})
            check("hook single background drawing " + shape, path.read_text().count(r"\p1}") == int(shape in {"box", "block"}))
        base = BRANDING_DEFAULTS["hook"]
        plain, _ = _hook_layout("Opening\nline", base, 1080, 1920)
        spaced, _ = _hook_layout("Opening\nline", {**base, "line_spacing": 20}, 1080, 1920)
        check("hook line gap changes pitch", abs((spaced[1][3] - spaced[0][3]) - (plain[1][3] - plain[0][3]) - 20) < 1e-6)
        wrapped, boxes = _hook_layout("W" * 120, {**base, "letter_spacing": 30, "padding": .5}, 1080, 1920)
        check("hook wraps long words inside margins", len(wrapped) > 2 and all(a >= 1080 * .07 - 1e-6 and c <= 1080 * .93 + 1e-6 for a, b, c, d in boxes))
        for field, good, bad in (("line_spacing", 100, [-1, 101, True, "2", float("nan")]),
                                 ("letter_spacing", 30, [-1, 31, True, float("inf")]),
                                 ("padding", .5, [-.1, .51, False, None]),
                                 ("radius", 1, [-.01, 1.01, True, "0.5", float("nan"), float("inf")]),
                                 ("align", "left", ["justify", "Left", 1]),
                                 ("shape", "block", ["merged", 1])):
            validate_branding({"hook": {field: good}})
            check("hook valid " + field, True)
            for value in bad:
                try:
                    validate_branding({"hook": {field: value}})
                except ValueError:
                    check("hook rejects " + field + " " + repr(value), True)
                else:
                    check("hook rejects " + field + " " + repr(value), False)
        from PIL import Image
        font_name = "Montserrat" if font_files(["Montserrat"]) else "Arial"
        face, ascent, descent, _ = _hook_face(font_name)
        check("hook resolves legacy font family", face == ("Montserrat ExtraBold" if font_name == "Montserrat" else "Arial"))
        if font_name == "Montserrat":
            check("hook uses libass Windows font height", ascent + descent == 1562)
        font_dir = str(Path(_hook_font(font_name).path).parent).replace("\\", "/").replace(":", r"\:")
        for shape in ("box", "block"):
            for align in ("left", "center", "right"):
                for radius in (0, .5):
                    settings = {**base, "enabled": True, "font": font_name, "shape": shape,
                                "align": align, "radius": radius, "size": 89, "y": .5,
                                "color": "#000000", "box": "#FDDD3F", "box_opacity": .52}
                    text = "Isi kulkas ini ternyata\nbisa diminum"
                    build_ass([], path, 0, 2, hook=text, hook_style=settings)
                    body = path.read_text()
                    check(f"hook radius ASS {shape}/{align}/{radius}",
                          (" b " in body) == bool(radius) and f"Style: Hook,{face}," in body)
                    ass_file = str(path).replace("\\", "/").replace(":", r"\:")
                    image = path.with_suffix(".png")
                    subprocess.run([find_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "color=white:s=1080x1920:d=1",
                                    "-vf", f"ass=filename='{ass_file}':fontsdir='{font_dir}'", "-ss", "0.5",
                                    "-frames:v", "1", "-y", str(image)], check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
                    _, boxes = _hook_layout(text, settings, 1080, 1920)
                    with Image.open(image) as frame:
                        rgb = frame.convert("RGB")
                        ink = [(x, y) for y in range(800, 1120) for x in range(1080) if max(rgb.getpixel((x, y))) < 80]
                        check(f"hook actual font ink inside background {shape}/{align}/{radius}", ink and
                              all(any(a <= x <= c and b <= y <= d for a, b, c, d in boxes) for x, y in ink))
                        a, b, c, d = boxes[0]
                        corner = rgb.getpixel((int(a) + 1, int(b) + 1))
                        check(f"hook rounded pixel corner {shape}/{align}/{radius}", (min(corner) > 245) == bool(radius))
        preview = r'''
const fs = require("fs"), assert = require("assert");
const source = fs.readFileSync("clipx/static/core.js", "utf8");
const body = source.slice(source.indexOf("const HOOK_DEFAULT"), source.indexOf("// 429 ="));
const contexts = [];
function context() {
  const c = { rectangles: [], texts: [], scale() {}, translate() {}, beginPath() {}, fill() {},
    measureText(text) { return {width: text.length * 12, actualBoundingBoxLeft: 4, actualBoundingBoxRight: text.length * 12 + 6,
      actualBoundingBoxAscent: 65, actualBoundingBoxDescent: 12, fontBoundingBoxAscent: 80, fontBoundingBoxDescent: 20}; },
    roundRect(...args) { this.rectangles.push(args); }, fillText(text,x,y) { this.texts.push({text,x,y,font:this.font}); }, strokeText() {} };
  contexts.push(c); return c;
}
const document = {fonts:{check:()=>true}, createElement() { const c = context(); return {tagName:"CANVAS",style:{},getContext:()=>c}; }};
const {paintHook} = new Function("document", body + ";return {paintHook};")(document);
for (const shape of ["box", "block"]) for (const align of ["left", "center", "right"]) for (const radius of [0, .6]) {
  const node = {style:{},parentElement:{clientWidth:1080},replaceChildren(canvas){this.firstElementChild=canvas;}};
  paintHook(node,{font:"Montserrat",shape,align,radius,size:89,padding:.08},"Isi kulkas ini ternyata\nbisa diminum",1);
  const c = contexts.at(-1);
  assert.equal(c.rectangles.length,shape==="block"?1:2);
  assert.ok(c.rectangles.every(([x,y,w,h,r])=>r===Math.min(w,h)/2*radius));
  for (const t of c.texts) {
    assert.ok(t.font.includes('"Montserrat", "Arial Black", sans-serif'));
    assert.ok(c.rectangles.some(([x,y,w,h])=>t.x-4>=x && t.x+t.text.length*12+6<=x+w && t.y-65>=y && t.y+12<=y+h));
  }
}
console.log("hook canvas ink bounds, shared font stack, roundRect ok");
'''
        result = subprocess.run(["node", "-e", preview], capture_output=True, text=True, creationflags=CREATE_NO_WINDOW)
        check("hook canvas preview containment and radius", result.returncode == 0, result.stderr)


def test_style_presets() -> None:
    print("style presets")
    import hashlib
    from clipx.captions import DEFAULT_STYLE, _style, _hook_layout, _hook_drawing
    from clipx.config import BRANDING_DEFAULTS, validate_branding
    script = r'''
const fs = require("fs"), assert = require("assert");
const source = fs.readFileSync("clipx/static/core.js", "utf8");
const pure = source.split("// <preset-pure>")[1].split("// </preset-pure>")[0];
const {STYLE_PRESETS, presetPatch, applyPreset, validatePresetStyle, captionWordPreview, typewriterText} = new Function(pure + ";return {STYLE_PRESETS,presetPatch,applyPreset,validatePresetStyle,captionWordPreview,typewriterText};")();
const result = {};
for (const [kind, presets] of Object.entries(STYLE_PRESETS)) {
  result[kind] = presets.map(preset => {
    const words = {7:{color:"#FFAABB"}}, current = {position:.67,x:.21,words};
    const merged = applyPreset(kind,current,preset);
    assert.equal(merged.position,.67); assert.equal(merged.x,.21); assert.strictEqual(merged.words,words);
    const patch = presetPatch(kind,preset); assert(validatePresetStyle(kind,patch),preset.id);
    return {id:preset.id,patch};
  });
}
assert.equal(presetPatch("caption","handwritten",["Segoe Print"]).font,"Segoe Print");
assert.throws(()=>presetPatch("caption","handwritten",[]));
assert.equal(captionWordPreview(presetPatch("caption","highlight"),{},true).background,"#237A57");
assert.equal(captionWordPreview(presetPatch("caption","neon"),{},true).color,"transparent");
assert.equal(typewriterText("Hello",.4,1),"Hel");
const editor = fs.readFileSync("clipx/static/editor.js", "utf8");
const historyLabel = new Function(editor.slice(editor.indexOf("function historyLabel"),editor.indexOf("// Keep unchanged prefix/suffix")) + ";return historyLabel;")();
assert.equal(historyLabel("pstyle:font,case:bold:preset:Clean"),"Preset Clean");
assert.equal(historyLabel("hook-preset:Sticker"),"Hook preset Sticker");
assert(editor.includes('setStyle(patch, undefined, ":preset:" + preset.name)'));
assert(editor.includes('setHook(patch, undefined, "hook-preset:" + preset.name)'));
const update = editor.slice(editor.indexOf("  const updateTypewriter ="),editor.indexOf("  const drawCaption ="));
const span = {firstChild:{data:"H"}};
const updateTypewriter = new Function("typeSpan","typewriterText", "let typeText='Hello', typeStart=0, typeDuration=1;" + update + ";return updateTypewriter;")(span,typewriterText);
updateTypewriter(.4); assert.equal(span.firstChild.data,"Hel");
assert(!/createElement|replaceChildren|textContent\s*=/.test(update));
console.log(JSON.stringify(result));
'''
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, creationflags=CREATE_NO_WINDOW)
    check("preset JS validates and preserves position x word overrides", result.returncode == 0, result.stderr)
    presets = json.loads(result.stdout)
    words = [{"w": "Make", "s": 0, "e": .45, "i": 0}, {"w": "it", "s": .5, "e": .8, "i": 1},
             {"w": "count", "s": .85, "e": 1.3, "i": 2}]
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "preset.ass"
        for item in presets["caption"]:
            style = {**DEFAULT_STYLE, **item["patch"]}
            check("caption preset validates " + item["id"], bool(_style(style)))
            build_ass(words, path, 0, 2, style=style, size=(180, 320))
            body = path.read_text()
            if item["id"] == "highlight": check("active box ASS style and reset", "Style: CapBox," in body and r"\rCapBox" in body)
            if item["id"] == "karaoke": check("active colour ASS", r"\c&H66D1FF&" in body)
            if item["id"] == "neon": check("neon transparent fill ASS", r"\1a&HFF&" in body)
            if item["id"] == "typewriter":
                events = caption_events(words, 0, 2, style=style)
                check("typewriter reveals letters", len(events) == 11 and events[0].text.endswith("M"))
        build_ass(words, path, 0, 2, style={"max_words": 3, "animation": "type"},
                  hook="Legacy hook", hook_style={"enabled": True})
        check("legacy ASS byte identical", hashlib.sha256(path.read_bytes()).hexdigest() ==
              "16b6575aef3e53d000c9a698d5f50a8cc426d7a001fde25635c3dce70826a69c")
        for item in presets["hook"]:
            style = {**BRANDING_DEFAULTS["hook"], **item["patch"], "enabled": True}
            validate_branding({"hook": style})
            check("hook preset validates " + item["id"], True)
            build_ass([], path, 0, 2, hook="Worth a watch", hook_style=style, size=(180, 320))
            body = path.read_text()
            if item["id"] == "sticker": check("sticker rotation ASS", r"\frz-3" in body)
            if item["id"] == "bubble":
                boxes = _hook_layout("Hi", style, 180, 320)[1]
                check("bubble tail ASS drawing", r"\p1}" in body and " m " in _hook_drawing(boxes, style, 320 / 1920))
            if item["id"] == "banner": check("banner full width ASS", _hook_layout("Hi", style, 180, 320)[1][0][0::2] == (0, 180))
            if item["id"] == "marker":
                a, b, c, d = _hook_layout("Hi", style, 180, 320)[1][0]
                check("marker underline ASS drawing", r"\p1}" in body and abs(d - b - style["size"] * 320 / 1920 * .23) < .001)
            render = subprocess.run([find_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=180x320:r=8:d=2",
                                     "-vf", "ass=preset.ass", "-f", "null", "-"], cwd=directory,
                                    capture_output=True, creationflags=CREATE_NO_WINDOW)
            check("hook preset CPU render " + item["id"], render.returncode == 0, render.stderr.decode(errors="replace"))
        for style in ({"active_mode": "bad"}, {"fill": "no"}, {"font_fallbacks": ["bad,font"]}, {"shadow_blur": float("inf")}):
            try:
                _style(style)
            except ValueError:
                check("caption rejects invalid preset field " + next(iter(style)), True)
            else:
                check("caption rejects invalid preset field " + next(iter(style)), False)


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
            settings = client.get("/api/config").json()
            check("keyboard registry and defaults", settings["shortcuts"] == config.SHORTCUTS and settings["keybindings"] == {})
            keys = {"save": "Ctrl+Shift+S", "split": "Alt+X", "delete": ""}
            response = client.put("/api/settings/keyboard", json=keys)
            check("keyboard override save", response.status_code == 200 and response.json()["keybindings"] == keys)
            check("keyboard override disk round-trip", json.loads((root / "keyboard.json").read_text()) == keys and config.load_keybindings() == keys)
            check("keyboard override config round-trip", client.get("/api/config").json()["keybindings"] == keys)
            for invalid in ({"unknown": "Ctrl+S"}, {"save": 1}, {"save": None}, {"save": []},
                            {"save": "X" * 41}, {"save": "Ctrl+"}, {"save": "Ctrl+Ctrl+S"},
                            {"save": "Shift+Ctrl+S"}, {"save": "Ctrl+s"}, {"save": "Escape"},
                            {"save": "Ctrl+S\n"}, {"save": "Ctrl+Z"}, {"save": "X", "split": "X"}):
                check("keyboard rejects " + repr(invalid), client.put("/api/settings/keyboard", json=invalid).status_code == 400)
            check("keyboard rejects non-object", client.put("/api/settings/keyboard", json=["Ctrl+S"]).status_code == 422)
            check("keyboard invalid update preserves saved bindings", config.load_keybindings() == keys)
            replaced = {"save": "Ctrl+Z", "undo": ""}
            check("keyboard explicit conflict replacement", client.put("/api/settings/keyboard", json=replaced).status_code == 200)
            check("keyboard reset all", client.put("/api/settings/keyboard", json={}).status_code == 200 and config.load_keybindings() == {})
            for combo in ("Ctrl+Alt+Shift+F12", "Comma", "Space", "Ctrl+Backslash"):
                check("keyboard accepts " + combo, client.put("/api/settings/keyboard", json={"save": combo, "frame_prev": "", "play": ""}).status_code == 200)
            (root / "keyboard.json").write_text("{bad JSON", encoding="utf-8")
            check("keyboard corrupt file defaults", config.load_keybindings() == {})
            project._write_json(root / "keyboard.json", {"save": "Ctrl+Z"})
            check("keyboard conflicting file defaults", config.load_keybindings() == {})
            client.put("/api/settings/keyboard", json={})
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
            check("old clip without hook score loads", "hook_score" not in response["clips"][0] and
                  "hook_score" not in project.load(pid)["clips"][0])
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
            from clipx.hook import score as score_hook
            check("PATCH hook computes and persists score", response.json()["hook_score"] == score_hook("h" * 120) and
                  project.load(pid)["clips"][0]["hook_score"] == response.json()["hook_score"])
            changed_hook = "Why do your videos die at 30 seconds?"
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"hook": changed_hook})
            check("PATCH hook recomputes score", response.status_code == 200 and
                  response.json()["hook_score"] == score_hook(changed_hook) and
                  response.json()["hook_score"] != score_hook("h" * 120))
            response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"description": "keep"})
            check("PATCH description preserves hook score", response.json()["hook_score"] == score_hook(changed_hook))
            for empty in ("", "   "):
                response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"hook": empty})
                check("PATCH empty hook drops score " + repr(empty), response.status_code == 200 and
                      "hook_score" not in response.json() and "hook_score" not in project.load(pid)["clips"][0])
            project.update(pid, lambda p: p.update(language="en", options={"title_language": "Indonesian"}))
            project.update(pid, lambda p: p["clips"][0].update(words={"en": [
                {"w": "outside", "s": 8, "e": 9}, {"w": "manual", "s": 1, "e": 2}]}))
            from clipx import llm
            def hook_chat(settings, messages, timeout=None, cancel=None):
                assert timeout == 60
                prompt = json.loads(messages[1]["content"])
                assert prompt["transcript"] == "manual" and prompt["language"] == "Indonesian"
                return '{"hook":"Fresh hook","description":"Fresh description #Test #Video #Shorts"}'
            with patch.object(llm, "chat", side_effect=hook_chat):
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook", json={"fields": ["hook"]})
            check("hook endpoint uses manual words and selected field", response.status_code == 200 and
                  response.json()["hook"] == "Fresh hook" and response.json()["description"] == "keep")
            check("hook endpoint returns and persists score", response.json()["hook_score"] == score_hook("Fresh hook") and
                  project.load(pid)["clips"][0]["hook_score"] == response.json()["hook_score"])
            with patch.object(llm, "chat", return_value='{"hook":"ignored","description":"new caption"}'):
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook", json={"fields": ["description"]})
            check("description-only regeneration scores retained hook", response.json()["hook"] == "Fresh hook" and
                  response.json()["hook_score"] == score_hook("Fresh hook"))
            project.update(pid, lambda p: p["clips"][0].pop("words"))
            project._write_json(root / "projects" / pid / "transcript.json", {"segments": [{"words": [
                {"w": "transcript", "s": 1, "e": 2}, {"w": "outside", "s": 5, "e": 6}]}]})
            with patch.object(llm, "chat", return_value='[{"hook":"Original","description":""}]') as hook_call:
                response = client.post(f"/api/projects/{pid}/clips/{cid}/hook")
            check("hook default fields and transcript fallback", response.status_code == 200 and
                  response.json()["hook"] == "Fresh hook" and response.json()["description"] == "" and
                  json.loads(hook_call.call_args.args[1][1]["content"])["transcript"] == "transcript")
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
    # Exercise the actual nested dialog without starting pywebview or a server.
    dialog = next(node for node in ast.walk(main) if isinstance(node, ast.FunctionDef) and node.name == "dialog")
    binding = ast.parse("def bind_dialog(window, webview):\n    last_sound_dir = None\n").body[0]
    binding.body.extend([dialog, ast.parse("return dialog").body[0]])
    namespace = vars(desktop).copy()
    exec(compile(ast.fix_missing_locations(ast.Module(body=[binding], type_ignores=[])), "desktop-dialog", "exec"), namespace)
    window = MagicMock()
    window.create_file_dialog.return_value = [str(Path(os.environ["CLIPX_HOME"]) / "sound.wav")]
    open_dialog = namespace["bind_dialog"](window, MagicMock())
    with patch.object(desktop.Path, "is_dir", return_value=False):
        for kind in ("sfx", "outro"):
            check("desktop dialog kind resolves " + kind, open_dialog(kind).endswith("sound.wav") and
                  bool(window.create_file_dialog.call_args.kwargs["file_types"]))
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
    with tempfile.TemporaryDirectory() as fallback_cfg_dir:
        return _test_model_fallback_inner(Path(fallback_cfg_dir), config, llm, web, TestClient)


def _test_model_fallback_inner(cfg_root: Path, config, llm, web, TestClient) -> None:
    with patch.object(config, "APP_DIR", cfg_root):
        return _test_model_fallback_body(config, llm, web, TestClient)


def _test_model_fallback_body(config, llm, web, TestClient) -> None:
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
    chat_headers = {k.lower(): v for k, v in call.call_args.args[0].header_items()}
    check("anthropic compatibility payload", json.loads(call.call_args.args[0].data) == {
        "model": "claude-opus-5-5", "messages": [], "stream": False}
          and chat_headers.get("user-agent", "").startswith("Cliepp/")
          and chat_headers.get("accept") == "application/json")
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
                  headers.get("user-agent", "").startswith("Cliepp/") and
                  headers.get("accept") == "application/json" and
                  request.call_args.args[0].full_url.endswith("/models?limit=1000"))
            http_err = urllib.error.HTTPError("https://api.groq.com/openai/v1/models", 403, "Forbidden", {},
                                              io.BytesIO(b"secret-key-99 blocked by waf"))
            with patch.object(web.urllib.request, "urlopen", side_effect=http_err):
                err_res = client.post("/api/settings/models", json={"provider": "groq", "api_key": "secret-key-99"}).json()
            check("model list HTTPError surfaces detail and redacts key",
                  not err_res["ok"] and "HTTP 403" in err_res["message"]
                  and "secret-key-99" not in err_res["message"] and "*** blocked by waf" in err_res["message"])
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
            check("new project persists caption and post defaults", p["style"] == {"max_words": 1, "case": "as"} and p["post_tags"] == [] and p["post_source"] == [])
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
            ("pan_left", (180, 320), {"motion": "pan_left"}),
            ("pan_right", (180, 320), {"motion": "pan_right"}),
            ("pulse", (180, 320), {"motion": "pulse"}),
            ("blur_dark", (180, 320), {"bg": "blur_dark", "panes": [pane({"x": .1, "y": .2, "w": .8, "h": .6})]}),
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
            if name in {"stack3", "grid4", "gap", "plain_border", "zoom_in", "zoom_out", "pan_left", "pan_right", "pulse", "blur_dark"}:
                check(f"layout {name} skips masks", "alphamerge" not in graph and "movie=" not in graph)
            if name == "blur_dark":
                check("layout blur_dark darkens blurred backdrop", "eq=brightness=" in graph)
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
                if name.startswith("zoom_") or name.startswith("pan_") or name == "pulse":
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
            "color=c=0x00ff00:s=160x90:r=30:d=1.6,drawbox=x=60:y=20:w=40:h=50:color=red:t=fill",
            "-c:v", "libx264", str(source)], check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        pid, cid = "abc123def456", "def456abc123"
        project._write_json(root / "projects" / pid / "project.json", {"id": pid, "updated": "2026-01-01",
            "status": "ready", "renders": [], "source": {"path": str(source), "duration": .6, "width": 160, "height": 90},
            "clips": [{"id": cid, "start": 0, "end": .6, "title": "Green"}]})
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(web, "APP_DIR", root), \
             patch.object(background, "APP_DIR", root), TestClient(web.app, base_url="http://127.0.0.1") as client:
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
            def extend(p):
                p["source"]["duration"] = 1.6
                p["clips"][0]["end"] = 1.6
            project.update(pid, extend)
            box = {"x": .25, "y": 0, "w": .5, "h": 1}
            url = f"/api/projects/{pid}/clips/{cid}/cutout"
            check("cutout rejects invalid box", client.post(url, json={"box": {**box, "x": 2}}).status_code == 400)
            check("cutout rejects unknown model", client.post(url, json={"box": box, "model": "missing"}).status_code == 422)
            background.model_path("fast").parent.mkdir(exist_ok=True)
            def auto_download(model, cancel, progress):
                progress(.5)
                background.model_path(model).touch()
            with patch.object(background, "_segment", side_effect=lambda rgb, *args: (rgb[:, :, 0] > rgb[:, :, 1]).astype(np.float32)), \
                 patch.object(background, "cutout", wraps=background.cutout) as build, \
                 patch.object(background, "download", side_effect=auto_download) as download:
                response = client.post(url, json={"box": box, "x": .4, "y": .6, "w": .5})
                check("cutout job accepted", response.status_code == 200, response.text)
                web._queue.join()
                job = client.get(f"/api/jobs/{response.json()['job']['id']}").json()
                check("cutout automatically downloads missing model inside job", download.call_count == 1 and job["status"] == "done")
                layer = project.load(pid)["clips"][0]["overlays"][0]
                check("cutout job adds video overlay with timing metadata", job["status"] == "done" and layer["kind"] == "video"
                    and layer["src_in"] == 0 and layer["cutout"]["start"] == 0 and layer["cutout"]["end"] == 1.6
                    and Path(layer["path"]).parent.name == "cutouts" and layer["mute"] and job["result"]["overlay"]["id"] == layer["id"])
                response = client.post(url, json={"box": box, "overlay_id": layer["id"]})
                web._queue.join()
                check("cutout identical range box model reuses cache", build.call_count == 1 and
                    client.get(f"/api/jobs/{response.json()['job']['id']}").json()["status"] == "done")
                response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"cuts": [[.2, .3]],
                    "overlays": [{**layer, "end": 1.5}]})
                check("cutout metadata stays stale after cuts change", response.status_code == 200 and
                    response.json()["overlays"][0]["cutout"]["cuts"] == [])
                response = client.post(url, json={"box": box, "overlay_id": layer["id"]})
                web._queue.join()
                rebuilt = project.load(pid)["clips"][0]["overlays"][0]
                check("cutout rebuild changes cache and aligns output time", build.call_count == 2 and rebuilt["path"] != layer["path"]
                    and rebuilt["cutout"]["cuts"] == [[.2, .3]] and rebuilt["src_in"] == 0 and abs(rebuilt["end"] - 1.5) < 1e-6
                    and rebuilt["x"] == .4 and rebuilt["y"] == .6 and abs(probe(Path(rebuilt["path"])).duration - 1.5) < .07)
                layers = [{**rebuilt, "id": f"video{i}a"} for i in range(3)]
                client.patch(f"/api/projects/{pid}/clips/{cid}", json={"overlays": layers})
                check("cutout enforces existing three-video limit", client.post(url, json={"box": box}).status_code == 400)
            client.patch(f"/api/projects/{pid}/clips/{cid}", json={"overlays": []})
            background.model_path("fast").unlink()
            with patch.object(background, "download", side_effect=OSError("network unavailable")):
                response = client.post(url, json={"box": {**box, "x": .2}})
                web._queue.join()
                job = client.get(f"/api/jobs/{response.json()['job']['id']}").json()
                check("cutout download error gives reason and retry", job["status"] == "error" and
                      "network unavailable" in job["error"] and "retry Build cutout" in job["error"])
            check("export preview endpoint removed", client.post(f"/api/projects/{pid}/clips/{cid}/preview", json={"time": .1}).status_code == 404)
        full = {"x": 0, "y": 0, "w": 1, "h": 1}
        rgba = np.zeros((90, 160, 4), np.uint8)
        legacy = root / "legacy.mp4"
        reframe.render_clip(source, info, {"start": 0, "end": .6, "bg_remove": {"enabled": True, "auto": "invalid old data"}}, [], legacy,
                            captions=False, size=(160, 90))
        check("legacy clip background key ignored during render", legacy.is_file() and probe(legacy).duration > .5)
        cutout = root / "person.webm"
        with patch.object(background, "_segment", side_effect=lambda rgb, *args: (rgb[:, :, 0] > rgb[:, :, 1]).astype(np.float32)):
            background.cutout(source, 0, .6, (160, 90), full, cutout)
        overlay = {"id": "cutout123", "kind": "video", "path": str(cutout), "start": 0, "end": .6,
                   "src_in": 0, "x": .5, "y": .5, "w": 1, "mute": True}
        base = root / "blue.mp4"
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=30:d=0.6",
            "-c:v", "libx264", str(base)], check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        output = root / "composite.mp4"
        reframe.render_clip(base, probe(base), {"start": 0, "end": .6, "overlays": [overlay]}, [], output, captions=False, size=(160, 90))
        raw = subprocess.run([config.ffmpeg(), "-v", "error", "-i", str(output), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
            capture_output=True, check=True, timeout=30, creationflags=CREATE_NO_WINDOW)
        pixels = np.frombuffer(raw.stdout, np.uint8).reshape(90, 160, 3)
        check("VP9 cutout transparent pixels show base video", pixels[5, 5, 2] > 200 and pixels[5, 5, 0] < 40 and pixels[40, 80, 0] > 200)
        trimmed = root / "trimmed.webm"
        with patch.object(background, "_segment", side_effect=lambda rgb, *args: np.ones(rgb.shape[:2], np.float32)):
            background.cutout(source, .3, 1.6, (160, 90), {"x": .25, "y": 0, "w": .5, "h": 1}, trimmed, cuts=[[.6, .8]])
        trimmed_info = probe(trimmed)
        check("cutout nonzero source start and cuts use output seconds", trimmed_info.width == 80 and trimmed_info.height == 90
              and abs(trimmed_info.duration - 1.1) < .07)
        cancelled = root / "cancel.webm"
        cancel = threading.Event()
        with patch.object(background, "_segment", return_value=np.ones((90, 160), np.float32)):
            try:
                background.cutout(source, 0, .6, (160, 90), full, cancelled, cancel=cancel, progress=lambda f: cancel.set())
            except background.Cancelled:
                check("cutout cancel cleans partial file", not cancelled.exists() and not list(root.glob("*.partial.webm")))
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


def test_export_settings() -> None:
    from fastapi.testclient import TestClient
    from clipx import config, project, reframe, web
    from clipx import export as exports
    from fractions import Fraction
    check("export resolution accepts 720", exports.settings({"resolution": "720"})["resolution"] == "720")
    check("missing export resolution defaults to 1080", exports.settings()["resolution"] == "1080" and
          exports.settings({})["resolution"] == "1080")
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
            {"name": ".."}, {"name": "NUL"}, {"name": "x" * 81}, {"resolution": "480"}]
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
            estimate = client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid],
                "export": {"container": "mov", "codec": "prores4444", "fps": 30, "resolution": "720"},
                "formats": ["9:16", "1:1", "16:9"]}).json()
            check("720 prores estimate uses final dimensions and pixels", [(c["width"], c["height"]) for c in estimate["clips"]] ==
                  [(720, 1280), (720, 720), (1280, 720)] and estimate["clips"][0]["bytes"] ==
                  round((330 * 720 * 1280 / (1080 * 1920) + .192) * 1e6 * .4 / 8))
            estimate = client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid], "formats": ["source"],
                "export": {"container": "mov", "codec": "prores4444", "fps": 30, "resolution": "720"}}).json()
            check("source estimate ignores 720 resolution", estimate["clips"][0]["width"] == 160 and
                  estimate["clips"][0]["height"] == 90 and estimate["clips"][0]["bytes"] ==
                  round((330 * 160 * 90 / (1080 * 1920) + .192) * 1e6 * .4 / 8))
            from clipx import pipeline
            project._write_json(project.project_dir(pid) / "transcript.json", {"language": "en", "segments": []})
            with patch.dict(pipeline.FORMATS, {"test": (160, 90)}):
                job = client.post(f"/api/projects/{pid}/render", json={"clip_ids": [cid], "formats": ["test"]}).json()["job"]
                web._queue.join()
                entry = project.load(pid)["renders"][0]
                check("saved export dest and name used by render", client.get(f"/api/jobs/{job['id']}").json()["status"] == "done" and
                      Path(entry["exported"]).parent == root and "Safe_name" in Path(entry["exported"]).stem)
                project._write_json(project.project_dir(pid) / "transcript.json", {"language": "en", "segments": [
                    {"words": [{"w": "original", "s": 0, "e": .2}]}]})
                edited = [{"i": 0, "w": "edited", "s": .1, "e": .3}]
                response = client.patch(f"/api/projects/{pid}/clips/{cid}", json={"words": {"en": edited}})
                check("manual caption text and timing persist", response.status_code == 200 and
                      project.load(pid)["clips"][0]["words"]["en"] == edited)
                ass = []
                build_ass = reframe.build_ass
                def capture_ass(words, target, *args, **kwargs):
                    result = build_ass(words, target, *args, **kwargs)
                    ass.append((words, target.read_text(encoding="utf-8")))
                    return result
                with patch.object(reframe, "build_ass", side_effect=capture_ass):
                    job = client.post(f"/api/projects/{pid}/render", json={"clip_ids": [cid], "formats": ["test"]}).json()["job"]
                    web._queue.join()
                check("render ASS uses saved manual caption text and timing", client.get(f"/api/jobs/{job['id']}").json()["status"] == "done" and
                      len(ass) == 1 and ass[0][0] == edited and "edited" in ass[0][1] and
                      "original" not in ass[0][1] and "Dialogue: 50,0:00:00.10," in ass[0][1])
        with patch.object(reframe, "render") as mocked_render:
            for value in ({"fps": 25}, {"fps": 25, "resolution": "1080"}, {"fps": 25, "resolution": "720"}):
                reframe.render_clip(source, info, {"start": 0, "end": .12}, [], root / "graph.mp4",
                                    captions=False, mode="center", export=value)
            graphs = [call.args[4] for call in mocked_render.call_args_list]
            check("1080 graph byte-identical to missing resolution", graphs[0] == graphs[1])
            check("720 scale is final graph filter", graphs[2] == graphs[0][:-3] + ",scale=720:1280:flags=lanczos[v]")
        with patch.object(reframe, "render") as mocked_render:
            for value in ({"fps": 25}, {"fps": 25, "resolution": "720"}):
                reframe.render_clip(source, info, {"start": 0, "end": .12}, [], root / "plain.mp4",
                                    mode="source", export=value)
            check("plain source graph ignores 720 resolution", mocked_render.call_args_list[0].args[4] ==
                  mocked_render.call_args_list[1].args[4])
        for fmt, expected in (("9:16", (720, 1280)), ("1:1", (720, 720)), ("16:9", (1280, 720))):
            output = root / f"720-{fmt.replace(':', '-')}.mp4"
            reframe.render_clip(source, info, {"start": 0, "end": .12}, [], output, captions=False,
                                mode="center", size=reframe.FORMATS[fmt], export={"resolution": "720", "fps": 25})
            result = subprocess.run([config.ffprobe(), "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=width,height", "-of", "json", str(output)], capture_output=True, check=True,
                timeout=30, creationflags=CREATE_NO_WINDOW)
            stream = json.loads(result.stdout)["streams"][0]
            check(f"real 720 export {fmt} dimensions", (stream["width"], stream["height"]) == expected, str(stream))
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


def test_plain_cuts_transform() -> None:
    print("plain, subtitles, transform, cuts")
    from fastapi.testclient import TestClient
    from clipx import config, pipeline, project, reframe, web
    from clipx.captions import build_srt, remap_cuts, validate_cuts
    from clipx.reframe import transform_box, transform_settings

    words = [{"w": "a", "s": 1.0, "e": 1.4}, {"w": "b", "s": 1.4, "e": 1.8}, {"w": "gone", "s": 2.2, "e": 2.6},
             {"w": "c", "s": 3.4, "e": 3.7}, {"w": "d", "s": 3.7, "e": 4.0}]
    srt = build_srt(words, 1.0, 4.0, {"max_words": 2})
    check("srt one cue per chunk", srt == "1\n00:00:00,000 --> 00:00:00,800\na b\n\n"
          "2\n00:00:01,200 --> 00:00:01,600\ngone\n\n3\n00:00:02,400 --> 00:00:03,000\nc d\n", srt)
    cuts = [[2.0, 3.0]]
    mapped = remap_cuts(words, cuts)
    check("remap drops words in cut and shifts later", [w["w"] for w in mapped] == ["a", "b", "c", "d"] and
          abs(mapped[2]["s"] - 2.4) < 1e-9 and abs(mapped[3]["e"] - 3.0) < 1e-9, mapped)
    check("srt with cut", build_srt(mapped, 1.0, 3.0, {"max_words": 2})== "1\n00:00:00,000 --> 00:00:00,800\na b\n\n2\n00:00:01,400 --> 00:00:02,000\nc d\n")
    check("cuts valid", validate_cuts([[1, 2], [3, 4]], 0, 10) == [[1, 2], [3, 4]] and validate_cuts(None, 0, 1) == [])
    for bad in ([[3, 4], [1, 2]], [[1, 1.05]], [[1, 3], [2.5, 4]], [[-1, 2]], [[1, 11]], [[0, 9.5]],
                [[i * .2, i * .2 + .1] for i in range(51)], [[1]], [["a", "b"]]):
        try:
            validate_cuts(bad, 0, 10)
            check(f"cuts reject {str(bad)[:30]}", False)
        except ValueError:
            check(f"cuts reject {str(bad)[:30]}", True)
    check("transform defaults and range", transform_settings() == {"scale": 1.0, "x": .5, "y": .5, "bg": "blur"})
    for bad in ({"scale": .1}, {"scale": 4.1}, {"x": -.1}, {"y": 1.1}, {"bg": "red"}, {"scale": "1"}):
        try:
            transform_settings(bad)
            check(f"transform reject {bad}", False)
        except ValueError:
            check(f"transform reject {bad}", True)
    check("transform_box cover", transform_box(1920, 1080, 1080, 1920, {"scale": 1, "x": .5, "y": .5}) == (-1167, 0, 3414, 1920))
    check("transform_box half", transform_box(1920, 1080, 1080, 1920, {"scale": .5, "x": .5, "y": .5}) == (-313, 480, 1706, 960))
    half = filter_graph("transform", size=(1080, 1920), source_size=(1920, 1080),
                        transform={"scale": .5, "x": .5, "y": .5, "bg": "blur"})
    check("transform filter half", "scale=1706:960" in half and "overlay=-313:480" in half and "gblur" in half, half)
    big = filter_graph("transform", size=(1080, 1920), source_size=(1920, 1080),
                       transform={"scale": 1.5, "x": .25, "y": .75, "bg": "black"})
    check("transform filter black big", "color=c=black" in big and "scale=5120:2880" in big and "overlay=-2290:0" in big, big)

    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        pid, cid = "abc123def456", "def456abc123"
        clip = {"id": cid, "start": 1, "end": 4, "title": "T", "crop": {"mode": "blur", "keyframes": []}}
        project._write_json(root / "projects" / pid / "project.json", {
            "id": pid, "name": "t", "updated": "2026-01-01", "status": "ready", "language": "en",
            "source": {"duration": 10, "path": str(root / "source.mp4")}, "renders": [], "clips": [clip]})
        project._write_json(root / "projects" / pid / "transcript.json", {"language": "en", "segments": [
            {"words": [{"w": w["w"], "s": w["s"], "e": w["e"]} for w in words]}]})
        with patch.object(config, "APP_DIR", root), patch.object(web, "APP_DIR", root), \
             patch.object(project, "PROJECTS_DIR", root / "projects"), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            url = f"/api/projects/{pid}/clips/{cid}"
            keys = [{"t": 3, "gain": .25}, {"t": 2, "gain": 1}]
            response = client.patch(url, json={"volume_keys": keys})
            check("volume keys sorted and persisted", response.status_code == 200 and response.json()["volume_keys"] == list(reversed(keys)) and
                  project.load(pid)["clips"][0]["volume_keys"] == list(reversed(keys)))
            for bad in ([{"t": 0, "gain": -1}], [{"t": 0, "gain": 2.01}], [{"t": -1, "gain": 1}],
                        [{"t": 0, "gain": float("nan")}], [{"t": float("inf"), "gain": 1}],
                        [{"t": 0, "gain": True}], [{"t": 0}], [{"t": 0, "gain": 1}] * 2,
                        [{"t": i, "gain": 1} for i in range(201)]):
                try:
                    web.ClipPatch(volume_keys=bad)
                except ValueError:
                    check("volume keys reject invalid data " + str(bad)[:40], True)
                else:
                    check("volume keys reject invalid data " + str(bad)[:40], False)
            check("volume keys clear", client.patch(url, json={"volume_keys": []}).json()["volume_keys"] == [])
            check("patch split source boundaries persist", client.patch(url, json={"splits": [1.5, 2, 3]}).json()["splits"] == [1.5, 2, 3] and
                  project.load(pid)["clips"][0]["splits"] == [1.5, 2, 3])
            for bad in ([2, 1.5], [2, 2], [2, 2.05], [-1], [float("inf")], [float("nan")], [1.5] * 501):
                try:
                    web.ClipPatch(splits=bad)
                except ValueError:
                    check("split model rejects " + str(bad)[:24], True)
                else:
                    check("split model rejects " + str(bad)[:24], False)
            check("patch split outside clip rejected", client.patch(url, json={"splits": [.5]}).status_code == 400)
            check("patch split close to edge rejected", client.patch(url, json={"splits": [1.05]}).status_code == 400)
            check("patch split clear", client.patch(url, json={"splits": []}).json()["splits"] == [])
            check("patch cuts ok", client.patch(url, json={"cuts": [[2, 3]]}).status_code == 200)
            check("patch split in removed segment rejected", client.patch(url, json={"splits": [2.5]}).status_code == 400)
            client.patch(url, json={"cuts": [], "splits": [1.5, 2, 3]})
            check("segment delete uses cuts and prunes internal split", client.patch(url, json={"cuts": [[1.5, 3]]}).json()["splits"] == [1.5, 3])
            check("trim prunes split points", client.patch(url, json={"start": 1.6, "cuts": []}).json()["splits"] == [3])
            client.patch(url, json={"start": 1, "cuts": [[2, 3]], "splits": []})
            check("patch cuts overlap 400", client.patch(url, json={"cuts": [[1.5, 2.5], [2, 3]]}).status_code == 400)
            check("patch cuts too short 400", client.patch(url, json={"cuts": [[2, 2.05]]}).status_code == 400)
            check("patch cuts outside 400", client.patch(url, json={"cuts": [[0, 2]]}).status_code == 400)
            check("patch cuts leave < 1 s 400", client.patch(url, json={"cuts": [[1, 3.5]]}).status_code == 400)
            check("patch cuts max 50 (422)", client.patch(url, json={"cuts": [[1, 1.1]] * 51}).status_code in (400, 422))
            check("patch shrink end under cut 400", client.patch(url, json={"end": 2.5}).status_code == 400)
            check("patch cuts clear", client.patch(url, json={"cuts": []}).json()["cuts"] == [])
            client.patch(url, json={"cuts": [[2, 3]]})
            r = client.patch(url, json={"crop": {"mode": "transform", "transform": {"scale": .5, "x": .4, "y": .6, "bg": "black", "z": 1}}})
            check("patch transform stored", r.status_code == 200 and r.json()["crop"]["transform"] ==
                  {"scale": .5, "x": .4, "y": .6, "bg": "black"})
            check("patch transform default", client.patch(url, json={"crop": {"mode": "transform"}}).json()["crop"]["transform"]["scale"] == 1.0)
            check("patch transform bad scale 400", client.patch(url, json={"crop": {"mode": "transform", "transform": {"scale": 5}}}).status_code == 400)
            check("patch transform null 400", client.patch(url, json={"crop": {"mode": "transform", "transform": None}}).status_code == 400)
            r = client.post(url + "/subtitles", json={"fmt": "srt"})
            path = Path(r.json()["path"])
            check("subtitles srt endpoint", r.status_code == 200 and path.is_absolute() and path.suffix == ".srt" and
                  path.parent == (root / "projects" / pid / "renders").resolve(), r.text)
            text = path.read_text(encoding="utf-8")
            check("subtitles srt applies cuts", "gone" not in text and "00:00:00,000 --> 00:00:01,700\na b c" in text, text)
            r = client.post(url + "/subtitles", json={"fmt": "ass", "format": "1:1"})
            ass = Path(r.json()["path"]).read_text(encoding="utf-8")
            check("subtitles ass endpoint", "PlayResX: 1080\nPlayResY: 1080" in ass and "Dialogue:" in ass)
            check("subtitles bad lang 422", client.post(url + "/subtitles", json={"fmt": "srt", "lang": "../x"}).status_code == 422)
            check("subtitles bad fmt 422", client.post(url + "/subtitles", json={"fmt": "txt"}).status_code == 422)
            check("subtitles bad cid 400", client.post(f"/api/projects/{pid}/clips/..%2f/subtitles", json={"fmt": "srt"}).status_code in (400, 404))

            ffmpeg = find_ffmpeg()
            source = root / "source.mp4"
            if not ffmpeg:
                print("  skip render (ffmpeg not installed)")
                return
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                            "testsrc2=size=640x360:rate=30:duration=5", "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(source)],
                           check=True, creationflags=CREATE_NO_WINDOW)
            info = probe(source)
            render_calls = []
            with patch.object(reframe, "render", side_effect=lambda *args, **kwargs: render_calls.append((args[2:5], kwargs))):
                legacy = {"start": 1, "end": 4}
                for item in (legacy, {**legacy, "splits": []}, {**legacy, "splits": [2]}):
                    render_clip(source, info, item, [], root / "split-check.mp4", captions=False, size=(360, 640))
                check("legacy empty and populated splits render identically", render_calls[0] == render_calls[1] == render_calls[2])
                render_clip(source, info, {**legacy, "volume_keys": []}, [], root / "split-check.mp4", captions=False, size=(360, 640))
                check("legacy audio graph byte identical with empty keys", render_calls[0] == render_calls[-1] and "volume=" not in render_calls[-1][0][2])
                render_clip(source, info, {**legacy, "splits": [2]}, [], root / "split-check.mp4", captions=False,
                            size=(360, 640), cuts=[[2, 3]])
                check("deleted split segment reaches render select", "between(t,1.000000,2.000000)" in render_calls[-1][0][2] and
                      render_calls[-1][1]["total_duration"] == 2)
            import array
            def rms(path, a, b):
                result = subprocess.run([ffmpeg, "-v", "error", "-ss", str(a), "-t", str(b - a), "-i", str(path),
                                         "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"],
                                        check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
                samples = array.array("f", result.stdout)
                return (sum(x * x for x in samples) / len(samples)) ** .5
            audio_keys = [{"t": 2, "gain": 1}, {"t": 2.15, "gain": .25}, {"t": 3, "gain": .25}, {"t": 3.15, "gain": 1}]
            ducked = root / "ducked.mp4"
            render_clip(source, info, {"start": 1, "end": 4.8, "volume_keys": audio_keys, "splits": [2.5]}, [], ducked,
                        mode="source", captions=False, cuts=[[1.4, 1.8]])
            untouched = rms(ducked, .05, .25)
            check("audio RMS duck source-time after cut and split", rms(ducked, 1, 1.5) < untouched * .35)
            check("audio RMS outside last key unchanged", .85 < rms(ducked, 2.6, 2.9) / untouched < 1.15)
            dense = [{"t": 1 + i * .015, "gain": .25 if i % 2 else 1} for i in range(200)]
            bounded = reframe.volume_filters(dense, 1)
            check("audio expression chunk ceiling", bounded.count("eval=frame") == 17 and max(map(len, bounded.split(",volume="))) < 2400)
            render_clip(source, info, {"start": 1, "end": 4.8, "volume_keys": dense}, [], root / "dense-audio.mp4", mode="source", captions=False)
            check("audio 200-key render", has_audio(root / "dense-audio.mp4"))
            settings = config.Settings()
            project.update(pid, lambda p: p["clips"][0].update(cuts=[], hook="Hook", crop={"mode": "blur", "keyframes": []}))
            project.update(pid, lambda p: p["clips"][0].update(words={"en": [{"w": "hi", "s": 1.2, "e": 1.6, "i": 0}]}))
            graphs = []
            real_render = reframe.render
            def spy(video, out_path, start, duration, graph, *args, **kwargs):
                graphs.append(graph)
                return real_render(video, out_path, start, duration, graph, *args, **kwargs)
            project.update(pid, lambda p: p["clips"][0].update(cuts=[[2, 3]]))
            with patch.object(reframe, "render", spy):
                for plain in (False, True, False, True):
                    pipeline.render(pid, [cid], ["9:16", "1:1"] if not plain else ["9:16"], "en", settings, plain=plain)
            renders = project.load(pid)["renders"]
            plain_item = next(r for r in renders if r.get("variant") == "plain")
            plain_info = probe(root / "projects" / pid / plain_item["file"])
            check("plain keeps source size and cut duration", (plain_info.width, plain_info.height) == (640, 360) and
                  abs(plain_info.duration - 2.0) < .15 and plain_item["format"] == "source", plain_info)
            check("plain graph has no subtitles or overlay", "subtitles" not in graphs[-1] and "overlay" not in graphs[-1]
                  and "split" not in graphs[-1] and "scale=" not in graphs[-1], graphs[-1])
            check("captioned graph keeps subtitles", "subtitles" in graphs[0])
            check("plain and captioned renders coexist", sorted((r.get("variant", ""), r["format"]) for r in renders) == [("", "1:1"), ("", "9:16"), ("plain", "source")] and
                  all((root / "projects" / pid / r["file"]).is_file() for r in renders), renders)
            check("plain file name differs", any("-plain-" in r["file"] for r in renders))
            project.update(pid, lambda p: [r.pop("variant") for r in p["renders"] if r["variant"] == ""])
            pipeline.render(pid, [cid], ["9:16", "1:1"], "en", settings, plain=False)
            renders = project.load(pid)["renders"]
            check("old entry without variant treated as captioned", len(renders) == 3 and
                  sum(r.get("variant", "") == "" for r in renders) == 2)

            clip_data = {"start": 0.5, "end": 4.5}
            plain_out = root / "cut.mp4"
            render_clip(source, info, clip_data, [], plain_out, captions=False, size=(360, 640), cuts=[[1.5, 2.5]])
            check("render with cut shortens by cut length", abs(probe(plain_out).duration - 3.0) < .15, probe(plain_out).duration)
            check("render with cut keeps audio", has_audio(plain_out))
            nocut = root / "nocut.mp4"
            render_clip(source, info, clip_data, [], nocut, captions=False, size=(360, 640))
            check("render without cut full length", abs(probe(nocut).duration - 4.0) < .15)
            captioned = root / "cutcap.mp4"
            render_clip(source, info, {**clip_data, "hook": "H"}, [{"w": "hi", "s": 3.0, "e": 3.4}], captioned, size=(360, 640),
                        cuts=[[1.0, 2.0]], branding={"hook": {"enabled": True}})
            check("render with cut and captions", abs(probe(captioned).duration - 3.0) < .15)
            keyed = root / "cutkey.mp4"
            render_clip(source, info, clip_data, [], keyed, mode="manual", keyframes=[[0, .3], [3, .7]], zoom=1.5,
                        captions=False, size=(360, 640), cuts=[[1.0, 2.0]])
            check("render with cut and keyframes", abs(probe(keyed).duration - 3.0) < .15)
            for scale in (.5, 1.5):
                out = root / f"transform-{scale}.mp4"
                render_clip(source, info, clip_data, [], out, mode="transform", captions=False, size=(360, 640),
                            transform={"scale": scale, "x": .5, "y": .5, "bg": "blur" if scale < 1 else "black"})
                got = probe(out)
                check(f"transform render scale {scale}", (got.width, got.height) == (360, 640) and abs(got.duration - 4.0) < .15)
            out = root / "transform-cut.mp4"
            render_clip(source, info, clip_data, [], out, mode="transform", captions=False, size=(360, 640),
                        transform={"scale": .7, "x": .3, "y": .4, "bg": "black"}, cuts=[[1.5, 2.5]])
            check("transform render with cut", abs(probe(out).duration - 3.0) < .15)


def test_overlays() -> None:
    print("overlays, reveal path, estimate source")
    from fastapi.testclient import TestClient
    from clipx import config, project, reframe, web
    from clipx.reframe import overlay_settings
    ffmpeg = find_ffmpeg()
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        img, vid, txt = root / "logo.png", root / "pip.mp4", root / "notes.txt"
        txt.write_text("x")
        if ffmpeg:
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=80x40",
                            "-frames:v", "1", str(img)], check=True, creationflags=CREATE_NO_WINDOW)
            subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                            "testsrc=size=160x90:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=880:duration=3",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(vid)],
                           check=True, creationflags=CREATE_NO_WINDOW)
        else:
            img.write_bytes(b"x"); vid.write_bytes(b"x")
        text = {"kind": "text", "start": 0, "end": 1, "text": "Hello", "size": 60, "color": "#FFAA00", "junk": 1}
        pic = {"kind": "image", "start": 0, "end": 2, "path": str(img), "x": .2, "y": .2, "w": .3, "opacity": .5}
        pip = {"kind": "video", "start": 1, "end": 2.5, "path": str(vid), "src_in": .5, "volume": 1.5}
        good = overlay_settings([text, pic, pip], 3)
        check("overlay normalises and drops unknown keys", len(good) == 3 and "junk" not in good[0] and
              good[0]["id"] and good[2]["mute"] is False and good[0]["x"] == .5)
        def bad(name, items, kept=3):
            try:
                overlay_settings(items, kept)
                check(f"overlay reject {name}", False)
            except ValueError:
                check(f"overlay reject {name}", True)
        bad("end beyond kept", [{**pic, "end": 3.5}])
        bad("end before start", [{**pic, "start": 2, "end": 1}])
        bad("bad kind", [{**pic, "kind": "gif"}])
        bad("bad suffix", [{**pic, "path": str(txt)}])
        bad("missing file", [{**pic, "path": str(root / "none.png")}])
        bad("relative path", [{**pic, "path": "logo.png"}])
        bad("bad opacity", [{**pic, "opacity": 2}])
        bad("bad volume", [{**pip, "volume": 3}])
        bad("empty text", [{**text, "text": " "}])
        bad("bad colour", [{**text, "color": "red"}])
        bad("31 overlays", [text] * 31)
        bad("9 media", [{**pic, "id": f"img{i}abc"} for i in range(9)])
        bad("4 videos", [{**pip, "id": f"vid{i}abc"} for i in range(4)])
        bad("duplicate ids", [{**pic, "id": "dupe123"}, {**pic, "id": "dupe123"}])
        base = filter_graph("blur", size=(360, 640))
        check("no-overlay graph unchanged", "ovin" not in base and base.endswith(",fps=30,setsar=1,format=yuv420p[v]"), base)
        g = filter_graph("blur", size=(360, 640), ass_name="a.ass", overlay="[ovin][ov0]overlay=0:0[ovout]")
        check("overlay graph precedes subtitles", g.index("overlay=0:0[ovout]") < g.index("subtitles="), g)
        ass = root / "o.ass"
        build_ass([], ass, 0, 3, size=(360, 640), overlays=good)
        body = ass.read_text(encoding="utf-8")
        check("text overlay in ASS below captions", "Dialogue: 10,0:00:00.00,0:00:01.00,Cap" in body and "Hello" in body)
        build_ass([{"w": "hi", "s": 0, "e": .5}], ass, 0, 3, size=(360, 640), hook="H",
                  hook_style={"enabled": True}, overlays=good)
        body = ass.read_text(encoding="utf-8")
        check("caption layer 50 hook layer 51", "Dialogue: 50," in body and "Dialogue: 51," in body)

        pid, cid = "abc123def456", "def456abc123"
        source = root / "source.mp4"
        project._write_json(root / "projects" / pid / "project.json", {
            "id": pid, "name": "t", "updated": "2026-01-01", "status": "ready", "language": "en",
            "source": {"duration": 10, "path": str(source), "width": 640, "height": 360}, "renders": [],
            "clips": [{"id": cid, "start": 0, "end": 4, "title": "T", "crop": {"mode": "blur", "keyframes": []}}]})
        with patch.object(config, "APP_DIR", root), patch.object(web, "APP_DIR", root), \
             patch.object(project, "PROJECTS_DIR", root / "projects"), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            url = f"/api/projects/{pid}/clips/{cid}"
            r = client.patch(url, json={"overlays": [text, pic, pip]})
            saved = r.json().get("overlays") or []
            check("patch overlays stored with ids", r.status_code == 200 and len(saved) == 3 and all(o["id"] for o in saved), r.text)
            check("patch overlays bad 400", client.patch(url, json={"overlays": [{**pic, "end": 9}]}).status_code == 400)
            check("patch overlays 31 rejected", client.patch(url, json={"overlays": [text] * 31}).status_code in (400, 422))
            check("patch overlays bounded by kept after cut", client.patch(url, json={"cuts": [[1, 3]]}).status_code == 400)
            check("overlay media served", client.get(f"/media/{pid}/overlay/{cid}/{saved[1]['id']}").content == img.read_bytes())
            check("overlay media text 404", client.get(f"/media/{pid}/overlay/{cid}/{saved[0]['id']}").status_code == 404)
            check("overlay media bad id 400", client.get(f"/media/{pid}/overlay/{cid}/..%2f").status_code in (400, 404))
            renders = root / "projects" / pid / "renders"
            renders.mkdir(parents=True, exist_ok=True)
            (renders / "x.srt").write_text("1")
            (root / "outside.srt").write_text("1")
            with patch("subprocess.run") as explorer:
                check("reveal path ok", client.post("/api/reveal", json={"pid": pid, "path": str(renders / "x.srt")}).status_code == 200 and
                      explorer.call_args.args[0][-1] == str((renders / "x.srt").resolve()))
                check("reveal relative path ok", client.post("/api/reveal", json={"pid": pid, "path": "renders/x.srt"}).status_code == 200)
                for evil in (str(root / "outside.srt"), "../outside.srt", "renders/../project.json", str(renders / "none.srt")):
                    check(f"reveal rejects {evil[-18:]}", client.post("/api/reveal", json={"pid": pid, "path": evil}).status_code == 400)
            r = client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid], "formats": ["source"], "export": {"fps": 30}}).json()
            check("estimate source uses source size", r["clips"][0]["width"] == 640 and r["clips"][0]["height"] == 360, r)
            check("estimate bad format 400", client.post(f"/api/projects/{pid}/estimate", json={"clips": [cid], "formats": ["2:1"], "export": {"fps": 30}}).status_code == 400)

        if not ffmpeg:
            return
        subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                        "testsrc2=size=640x360:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(source)],
                       check=True, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        graphs = []
        real_render = reframe.render
        def spy(video, out_path, start, duration, graph, *args, **kwargs):
            graphs.append(graph)
            return real_render(video, out_path, start, duration, graph, *args, **kwargs)
        out = root / "overlay.mp4"
        with patch.object(reframe, "render", spy):
            render_clip(source, info, {"start": 0, "end": 4}, [], out, captions=False, size=(360, 640),
                        overlays=[text, pic, pip])
        check("overlay render probes", abs(probe(out).duration - 4.0) < .2 and (probe(out).width, probe(out).height) == (360, 640))
        check("overlay graph has overlay and amix", "overlay=x=" in graphs[0] and "amix=inputs=2:normalize=0" in graphs[0] and
              "adelay=1000|1000" in graphs[0] and "subtitles=" in graphs[0], graphs[0])
        check("overlay render keeps audio", has_audio(out))
        muted = root / "muted.mp4"
        with patch.object(reframe, "render", spy):
            render_clip(source, info, {"start": 0, "end": 4}, [], muted, captions=False, size=(360, 640),
                        overlays=[{**pip, "mute": True}])
        check("muted pip has no amix", "amix" not in graphs[-1])
        cut = root / "overlay-cut.mp4"
        render_clip(source, info, {"start": 0, "end": 4}, [], cut, captions=False, size=(360, 640), cuts=[[1, 2]],
                    overlays=[pic, {**pip, "end": 2.5}])
        check("overlay render with cut", abs(probe(cut).duration - 3.0) < .2)
        with patch.object(reframe, "render", spy):
            render_clip(source, info, {"start": 0, "end": 4}, [], root / "plain.mp4", mode="source", size=(360, 640),
                        overlays=[text, pic, pip])
        check("plain drops overlays", "overlay" not in graphs[-1] and "subtitles" not in graphs[-1] and "amix" not in graphs[-1], graphs[-1])


def test_track_box():
    import math
    from types import SimpleNamespace
    import numpy as np
    from clipx import face

    def write_tracking_video(path: Path, frames_fn):
        cmd = [face.ffmpeg(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "160x120",
               "-r", "5", "-i", "-", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", str(path)]
        raw = b"".join(frames_fn(i).tobytes() for i in range(10))
        subprocess.run(cmd, input=raw, check=True, creationflags=CREATE_NO_WINDOW)

    class ColorFaceDetector:
        def __init__(self, frames=100, distractor=True):
            self.frames, self.distractor = frames, distractor
            self.calls = 0

        def detect(self, image):
            self.calls += 1
            if self.calls > self.frames:
                return SimpleNamespace(detections=[])
            arr = image.numpy_view()
            detections = []
            # Green big distractor face (32x32)
            if self.distractor:
                gmask = (arr[:, :, 1] > 180) & (arr[:, :, 0] < 60) & (arr[:, :, 2] < 60)
                gy, gx = np.where(gmask)
                if len(gx) >= 20:
                    x0, x1 = int(gx.min()), int(gx.max())
                    y0, y1 = int(gy.min()), int(gy.max())
                    detections.append(SimpleNamespace(bounding_box=SimpleNamespace(
                        origin_x=x0, origin_y=y0, width=max(4, x1 - x0 + 1), height=max(4, y1 - y0 + 1))))
            # Magenta small target face (14x14)
            mmask = (arr[:, :, 0] > 170) & (arr[:, :, 2] > 160) & (arr[:, :, 1] < 90)
            my, mx = np.where(mmask)
            if len(mx) >= 12:
                x0, x1 = int(mx.min()), int(mx.max())
                y0, y1 = int(my.min()), int(my.max())
                detections.append(SimpleNamespace(bounding_box=SimpleNamespace(
                    origin_x=x0, origin_y=y0, width=max(4, x1 - x0 + 1), height=max(4, y1 - y0 + 1))))
            return SimpleNamespace(detections=detections)

    def make_scene(i: int):
        img = np.full((120, 160, 3), 24, dtype=np.uint8)
        # Big stationary green distractor face on left (10..42, 10..42)
        img[10:42, 10:42] = (15, 220, 20)
        img[18:34, 18:34] = (30, 140, 30)
        # Small moving magenta target face: starts at x=56..70, moves outside initial box all the way to x=128..142!
        tx = 56 + i * 8
        ty = 40 + (i % 3) * 2
        img[ty:ty + 14, tx:tx + 14] = (235, 35, 225)
        img[ty + 4:ty + 10, tx + 4:tx + 10] = (250, 220, 40)
        return img

    with tempfile.TemporaryDirectory() as directory:
        video = Path(directory) / "tracking.mp4"
        write_tracking_video(video, make_scene)

        # 1. Locks onto small target inside box, ignores larger green distractor, follows outside initial box!
        box = {"x": .25, "y": .20, "w": .25, "h": 1 / 3}
        with patch.object(face, "_face_detector", ColorFaceDetector(frames=100, distractor=True)):
            keys = face.track_box(video, 160, 120, 0, 2, box, fallback_template=True)
        check("track key contract", len(keys) == 10 and all(
            set(k) == {"t", "x", "y", "w", "h"} and math.isclose(k["t"], i / 5) and
            (k["w"], k["h"]) == (box["w"], box["h"]) and
            0 <= k["x"] <= 1 - box["w"] + 1e-9 and 0 <= k["y"] <= 1 - box["h"] + 1e-9
            for i, k in enumerate(keys)))
        check("track follows target across full frame without jumping to larger distractor",
              keys[0]["x"] <= .32 and keys[-1]["x"] >= .65, f"{keys[0]['x']:.3f}->{keys[-1]['x']:.3f}")

        # 2. Bidirectional tracking from mid-clip ref_time=1.0 (frame 5: target at tx=96)
        mid_box = {"x": 84 / 160, "y": 30 / 120, "w": .25, "h": 1 / 3}
        with patch.object(face, "_face_detector", ColorFaceDetector(frames=100, distractor=True)):
            bkeys = face.track_box(video, 160, 120, 0, 2, mid_box, ref_time=1.0, fallback_template=True)
        check("track ref_time follows backward and forward",
              len(bkeys) == 10 and bkeys[0]["x"] < bkeys[5]["x"] - .12 and bkeys[-1]["x"] > bkeys[5]["x"] + .10,
              f"{bkeys[0]['x']:.3f} -> {bkeys[5]['x']:.3f} -> {bkeys[-1]['x']:.3f}")

        # 3. Animated/cartoon fallback (0 MediaPipe detections): template tracker follows target; opt-out returns []
        with patch.object(face, "_face_detector", ColorFaceDetector(frames=0)):
            tkeys = face.track_box(video, 160, 120, 0, 2, box, fallback_template=True)
            empty_keys = face.track_box(video, 160, 120, 0, 2, box, fallback_template=False)
        check("track template fallback follows non-photorealistic target",
              len(tkeys) == 10 and tkeys[-1]["x"] > tkeys[0]["x"] + .30, f"{tkeys[0]['x']:.3f}->{tkeys[-1]['x']:.3f}")
        check("track without template fallback returns empty on zero faces", empty_keys == [])

    css = (Path(__file__).parent / "clipx" / "static" / "app.css").read_text(encoding="utf-8")
    lifted = [int(z) for rule in re.findall(r"[^{}]*\.lay-dst[^{}]*\{[^}]*\}", css) for z in re.findall(r"z-index:\s*(\d+)", rule)]
    check("layout panes stay below caption and watermark", lifted and max(lifted) <= 1, str(lifted))


def test_url_analysis():
    import threading
    from fastapi.testclient import TestClient
    from clipx import config, fetch, llm, pipeline, project, web
    from clipx.media import Cancelled
    print("URL analysis and timestamp links")
    for link in ("https://youtu.be/45r3OyaxvFE?t=12147", "https://www.youtube.com/watch?v=45r3OyaxvFE&t=12147s",
                 "youtu.be/45r3OyaxvFE?t=3h22m27s", "https://youtube.com/watch?v=abc-12-34&t=3h22m27s"):
        annotated = llm.annotate_timestamp_links("start here " + link + "\nambil 2 klip berbeda")
        check("timestamp link annotated " + link, link + " (= 3:22:27)" in annotated)
        check("single link is not exact range " + link, llm.requested_ranges(annotated) == [])
    check("invalid timestamp unchanged", llm.annotate_timestamp_links("https://youtu.be/abc?t=nope") == "https://youtu.be/abc?t=nope")
    check("non YouTube link unchanged", llm.annotate_timestamp_links("https://example.com/watch?t=12147") == "https://example.com/watch?t=12147")
    check("explicit clock range kept", llm.requested_ranges("3:22:27 - 3:23:40") == [(12147, 12220)])
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        info = VideoInfo(root / "source.mp4", 13000, 640, 360)
        transcript = {"language": "en", "segments": [{"start": 12147, "end": 12220, "text": "Fishing starts here.",
                       "words": [{"word": "Fishing", "start": 12147, "end": 12148}]}]}
        entered, release = threading.Event(), threading.Event()
        def download(url, dest, cookies=None, on_event=None, cancel=None):
            on_event({"stage": "download", "message": "Downloading...", "progress": .2})
            if "wait" in url or "cancel" in url:
                entered.set()
                if not release.wait(10):
                    raise RuntimeError("test download did not release")
            if cancel.is_set():
                raise Cancelled("download cancelled")
            dest.mkdir(parents=True, exist_ok=True)
            path = dest / "source.mp4"
            path.write_bytes(b"mock video")
            return path
        with patch.object(web, "APP_DIR", root), patch.object(project, "PROJECTS_DIR", root / "projects"), \
             patch.object(project, "probe", return_value=info), patch.object(project.subprocess, "run"), \
             patch.object(fetch, "download", side_effect=download) as downloader, \
             patch.object(pipeline, "probe", return_value=info), patch.object(pipeline, "transcribe", return_value=transcript), \
             patch.object(web, "load_settings", return_value=config.Settings()), \
             patch.object(llm, "chat", return_value=json.dumps({"clips": [{"start": 12147, "end": 12220, "title": "Fishing", "hook": "Fishing"}]})) as model, \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            body = {"url": "https://youtu.be/45r3OyaxvFE?t=12147", "direction": "start here https://youtu.be/45r3OyaxvFE?t=12147",
                    "count": 2, "min_seconds": 60, "max_seconds": 90}
            check("URL analyze rejects unsafe scheme", client.post("/api/projects/url/analyze", json={**body, "url": "file:///C:/video.mp4"}).status_code == 400)
            check("URL analyze validates cookies", client.post("/api/projects/url/analyze", json={**body, "cookies": str(root / "missing.txt")}).status_code == 400)
            check("analyze accepts long prompt", web.AnalyzeInput(direction="x" * 6000).direction == "x" * 6000)
            check("analyze caps prompt at 12000", client.post("/api/projects/url/analyze", json={**body, "direction": "x" * 12001}).status_code == 422)
            response = client.post("/api/projects/url/analyze", json=body)
            check("URL analyze accepted", response.status_code == 200, response.text)
            web._queue.join()
            job = client.get("/api/jobs/" + response.json()["job"]["id"]).json()
            pid = job["result"]["project_id"]
            check("URL analyze downloads then invokes LLM", job["status"] == "done" and downloader.call_count == 1 and model.call_count == 1)
            check("URL analyze prompt annotates start without exact range", "(= 3:22:27)" in model.call_args.args[1][1]["content"] and len(project.load(pid)["clips"]) == 1)
            check("URL analyze keeps option keys", project.load(pid)["options"]["direction"] == body["direction"] and "url" not in project.load(pid)["options"])
            manual = client.post("/api/projects/url", json={"url": body["url"]}).json()
            check("finished URL import reused", manual == {"project_id": pid} and downloader.call_count == 1)
            response = client.post("/api/projects/url/analyze", json={**body, "transcript": {"content": "1\n03:22:27,000 --> 03:23:40,000\nFishing starts here.\n"}})
            web._queue.join()
            check("URL analyze reuses finished import and accepts SRT", client.get("/api/jobs/" + response.json()["job"]["id"]).json()["status"] == "done"
                  and downloader.call_count == 1 and (project.project_dir(pid) / "transcript.json").is_file())
            for suffix in ("wait", "cancel"):
                entered.clear()
                release.clear()
                url = "https://youtu.be/" + suffix
                imported = client.post("/api/projects/url", json={"url": url}).json()["job"]
                check("manual download started " + suffix, entered.wait(10))
                response = client.post("/api/projects/url/analyze", json={**body, "url": url}).json()
                chain = response["job"]
                check("active URL import reused " + suffix, downloader.call_count == (2 if suffix == "wait" else 3))
                if suffix == "cancel":
                    calls = model.call_count
                    client.post("/api/jobs/" + chain["id"] + "/cancel")
                release.set()
                web._queue.join()
                done = client.get("/api/jobs/" + chain["id"]).json()
                if suffix == "cancel":
                    check("cancel during download stops entire chain", done["status"] == "cancelled" and model.call_count == calls
                          and client.get("/api/jobs/" + imported["id"]).json()["status"] == "cancelled")
                else:
                    check("analyze after running import completes", done["status"] == "done" and done["result"]["project_id"])
            release.set()


def test_gallery() -> None:
    from datetime import datetime, timedelta, timezone
    from fastapi.testclient import TestClient
    from clipx import project, web
    print("cross-project gallery")
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        now = datetime.now(timezone.utc)
        def write(pid, name, age, title, score, duration, exists=True):
            folder = root / pid
            (folder / "renders").mkdir(parents=True)
            data = {"id": pid, "name": name, "updated": now.isoformat(), "created": now.isoformat(), "status": "ready",
                    "source": {"path": str(root / "original.mp4"), "duration": 99},
                    "clips": [{"id": "cccccc", "title": title, "score": score, "start": 3, "end": 3 + duration}],
                    "renders": [{"id": "rrrrrr", "clip_id": "cccccc", "format": "9:16", "variant": "captioned", "lang": "en",
                                 "created": (now - timedelta(days=age)).isoformat(), "file": "renders/out.mp4", "duration": duration}]}
            project._write_json(folder / "project.json", data)
            if exists:
                (folder / "renders" / "out.mp4").write_bytes(b"render")
            return data
        with patch.object(project, "PROJECTS_DIR", root), TestClient(web.app, base_url="http://127.0.0.1") as client:
            first = write("aaaaaa", "Podcast Alpha", 0, "First highlight", 80, 20)
            write("bbbbbb", "Stream Beta", 2, "Second highlight", 95, 10)
            write("dddddd", "Archive", 10, "Old highlight", 60, 60, False)
            response = client.get("/api/renders")
            rows = response.json()["items"]
            check("gallery lists retained renders across projects", response.status_code == 200 and len(rows) == 3)
            check("gallery card data complete", {"project_id", "project_name", "clip_id", "title", "score", "duration", "format", "variant", "lang", "created", "file", "path", "thumbnail", "exists", "editable", "url"} <= rows[0].keys())
            check("gallery newest order", [r["project_id"] for r in rows] == ["aaaaaa", "bbbbbb", "dddddd"])
            check("gallery score order", client.get("/api/renders?sort=score").json()["items"][0]["project_id"] == "bbbbbb")
            check("gallery duration order", client.get("/api/renders?sort=duration").json()["items"][0]["project_id"] == "dddddd")
            check("gallery project search case insensitive", client.get("/api/renders", params={"q": "PODCAST"}).json()["total"] == 1)
            check("gallery title search case insensitive", client.get("/api/renders", params={"q": "SECOND"}).json()["items"][0]["project_id"] == "bbbbbb")
            check("gallery today range", client.get("/api/renders?range=today").json()["total"] == 1)
            check("gallery week range", client.get("/api/renders?range=week").json()["total"] == 2)
            page = client.get("/api/renders?offset=1&limit=1").json()
            check("gallery pagination retains total", page["total"] == 3 and len(page["items"]) == 1 and page["items"][0]["project_id"] == "bbbbbb")
            check("gallery missing flag", rows[2]["exists"] is False)
            check("gallery query bounds", client.get("/api/renders?offset=-1").status_code == 400 and client.get("/api/renders?limit=201").status_code == 400)
            check("gallery invalid filters rejected", client.get("/api/renders?range=yesterday").status_code == 422 and client.get("/api/renders?sort=unknown").status_code == 422)
            with patch.object(project.json, "loads", wraps=json.loads) as reads:
                project.list_all(); project.list_all()
                check("gallery unchanged metadata cache skips JSON parse", reads.call_count == 0)
            first["clips"][0]["title"] = "Updated cached title"
            project._write_json(root / "aaaaaa" / "project.json", first)
            check("gallery metadata mtime invalidates cache", client.get("/api/renders?q=Updated").json()["total"] == 1)
            (root / "aaaaaa" / "renders" / "out.mp4").unlink()
            check("gallery file existence checked without metadata change", client.get("/api/renders?q=Updated").json()["items"][0]["exists"] is False)
            (root / "aaaaaa" / "renders" / "out.mp4").write_bytes(b"render")
            def media(args, **kwargs):
                Path(args[-1]).write_bytes(b"jpeg")
            with patch.object(web, "_media_run", side_effect=media) as generate:
                thumb = client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg")
                check("gallery thumbnail uses rendered output not source", thumb.status_code == 200 and generate.call_args.args[0][1] == str((root / "aaaaaa" / "renders" / "out.mp4").resolve()))
                check("gallery thumbnail cache naming", Path(generate.call_args.args[0][-1]).name.startswith("render-"))
                client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg")
                check("gallery thumbnail cached", generate.call_count == 1)
                project.sweep()
                client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg")
                check("gallery thumbnail survives startup sweep", generate.call_count == 1)
            check("gallery missing thumbnail has no media work", client.get("/media/dddddd/render-thumbs/rrrrrr.jpg").status_code == 404)
            subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=90x160:d=0.1",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(root / "aaaaaa" / "renders" / "out.mp4")],
                           check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
            actual = client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg")
            check("gallery actual ffmpeg thumbnail without original source", actual.status_code == 200 and actual.content.startswith(b"\xff\xd8"))
            with patch.object(web, "_media_run", side_effect=AssertionError("cached thumbnail must not regenerate")):
                check("gallery actual thumbnail serves cache", client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg").content == actual.content)
            check("gallery missing-only guard preserves existing file", client.delete("/api/projects/aaaaaa/renders/rrrrrr?missing_only=1").status_code == 409 and (root / "aaaaaa" / "renders" / "out.mp4").exists())
            check("gallery missing removal updates metadata", client.delete("/api/projects/dddddd/renders/rrrrrr?missing_only=1").status_code == 200 and not project.load("dddddd")["renders"])
            check("gallery removal invalidates list cache", client.get("/api/renders").json()["total"] == 2)
            for filename in ("../source.mp4", "../renders/out.mp4", "..\\source.mp4", "C:\\outside.mp4", "/absolute.mp4"):
                try:
                    web.rendered("aaaaaa", filename)
                except web.HTTPException as error:
                    check("gallery file traversal rejected " + filename, error.status_code == 400)
                else:
                    check("gallery file traversal rejected " + filename, False)
            first["renders"][0]["file"] = "../../outside.mp4"
            project._write_json(root / "aaaaaa" / "project.json", first)
            check("gallery scan omits escaped render paths", client.get("/api/renders").json()["total"] == 1)
            check("gallery thumbnail rejects escaped stored path", client.get("/media/aaaaaa/render-thumbs/rrrrrr.jpg").status_code == 400)
            first["renders"][0]["file"] = "renders/out.mp4"
            project._write_json(root / "aaaaaa" / "project.json", first)
            check("gallery delete existing render", client.delete("/api/projects/aaaaaa/renders/rrrrrr").status_code == 200 and not (root / "aaaaaa" / "renders" / "out.mp4").exists())
            (root / "bbbbbb" / "project.json").unlink()
            check("gallery deleted project evicts metadata cache", client.get("/api/renders").json()["total"] == 0)


def test_revision_three() -> None:
    from clipx import llm, pipeline, config
    from clipx.hook import score
    check("export strips only illegal characters", pipeline.export_name('Euforia <>:"/\\|?*GTA 6\x01. ') == "Euforia GTA 6")
    check("export reserved names protected", all(pipeline.export_name(name).startswith("_") for name in ["CON", "nul", "LPT1", "COM9.txt", "AUX"]))
    check("export keeps unicode and case", pipeline.export_name("Caf\u00e9 Euforia") == "Caf\u00e9 Euforia")
    check("export length capped", len(pipeline.export_name("x" * 200, "16:9", "en", "id", True)) == 120)
    check("export suffix rules", pipeline.export_name("Title", "9:16", "id", "id") == "Title" and
          pipeline.export_name("Title", "1:1", "en", "id") == "Title 1x1 (en)" and
          pipeline.export_name("Title", "16:9") == "Title 16x9" and
          pipeline.export_name("Title", "source", "id", "id", True) == "Title (plain)")
    check("export empty fallback", pipeline.export_name("***", fallback="old-slug") == "old-slug")
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        unrelated = root / "Title.mp4"
        unrelated.write_bytes(b"unrelated")
        second = pipeline.export_path(root, "Title", "mp4")
        second.write_bytes(b"old render")
        check("export unrelated collision numbered", second.name == "Title (2).mp4" and unrelated.read_bytes() == b"unrelated")
        check("export same render reuses own file", pipeline.export_path(root, "Title", "mp4", str(second)) == second)
        check("export different render never reuses file", pipeline.export_path(root, "Title", "mp4").name == "Title (3).mp4")
        unrelated.unlink()
        check("export retains own numbered path after collision disappears", pipeline.export_path(root, "Title", "mp4", str(second)) == second)
        from clipx import project
        pid, cid = "abc123def456", "def456abc123"
        destination = root / "destination"
        destination.mkdir()
        (destination / "Euforia GTA 6.mp4").write_bytes(b"unrelated")
        data = {"id": pid, "name": "Test", "language": "id", "languages": ["id"], "status": "ready",
                "source": {"path": str(root / "source.mp4"), "duration": 4}, "renders": [],
                "clips": [{"id": cid, "title": "Euforia GTA 6", "start": 0, "end": 4}]}
        def fake_render(*args, **kwargs):
            args[4].write_bytes(b"render")
        with patch.object(project, "PROJECTS_DIR", root / "projects"), patch.object(pipeline, "probe", return_value=VideoInfo(root / "source.mp4", 4, 320, 240)), patch.object(pipeline, "render_clip", side_effect=fake_render):
            project._write_json(project.project_dir(pid) / "project.json", data)
            project._write_json(project.project_dir(pid) / "transcript.json", {"segments": []})
            first = pipeline.render(pid, [cid], ["9:16"], "id", config.Settings(), export={"dest": str(destination)})[0]
            own = Path(first["exported"])
            own.write_bytes(b"old")
            second_render = pipeline.render(pid, [cid], ["9:16"], "id", config.Settings(), export={"dest": str(destination)})[0]
        check("reexport replaces only its own exported copy", second_render["exported"] == first["exported"] and own.read_bytes() == b"render" and
              (destination / "Euforia GTA 6.mp4").read_bytes() == b"unrelated" and own.name == "Euforia GTA 6 (2).mp4")
        check("reexport keeps internal render filename unique", first["file"] != second_render["file"])
    check("hook parser bad JSON empty", llm._hook_candidates("not JSON") == [])
    parsed = llm._hook_candidates(json.dumps([{"hook": "Hello"}, {"hook": " hello "}, {"hook": "x" * 121}, None, {"hook": 3}, "Second"]))
    check("hook parser bounds dedupes and supports strings", [item["hook"] for item in parsed] == ["Hello", "Second"])
    strong = "Why you lose 500 before you stop? How you risk 3 mistakes?"
    weak = "Hey guys welcome"
    check("hook strong fixture reaches target", score(strong)["verdict"] >= 80)
    with patch.object(llm, "chat", return_value=json.dumps([{"hook": weak}, {"hook": strong}])) as calls:
        result = llm.write_hook("transcript", "Title", config.Settings())
    check("hook selects best score one call at target", result["hook"] == strong and calls.call_count == 1 and result["hook_score"] == score(strong))
    with patch.object(llm, "chat", side_effect=[json.dumps([{"hook": weak}]), json.dumps([{"hook": strong}])]) as calls:
        result = llm.write_hook("transcript", "Title", config.Settings())
    check("hook retries below 80 at most twice", calls.call_count == 2 and result["hook"] == strong and '"weakest"' in calls.call_args.args[1][-1]["content"])
    with patch.object(llm, "chat", return_value=json.dumps([{"hook": weak}])) as calls:
        result = llm.write_hook("transcript", "Title", config.Settings(), current_hook=strong)
    check("hook never downgrades current hook", result["hook"] == strong and result["hook_retained"] and calls.call_count == 1)
    with patch.object(llm, "chat", return_value=json.dumps([{"hook": weak}])) as calls:
        llm.write_hook("transcript", "Title", config.Settings())
    check("hook weak results stop at two calls", calls.call_count == 2)


def test_vfx() -> None:
    from clipx import config, reframe, vfx
    import numpy as np
    print("VFX and audio mixing")
    with tempfile.TemporaryDirectory() as folder, patch("clipx.gpu.encoder", return_value=None):
        root = Path(folder)
        ffmpeg = find_ffmpeg()
        def run(args):
            return subprocess.run([ffmpeg, "-v", "error", "-y", *args], capture_output=True, check=True, creationflags=CREATE_NO_WINDOW).stdout
        main, outro = root / "main.mp4", root / "outro.mp4"
        for path, color, seconds in ((main, "red", 4), (outro, "blue", 3)):
            run(["-f", "lavfi", "-i", f"color={color}:s=90x160:r=30:d={seconds}", "-f", "lavfi", "-i",
                 f"sine=frequency=200:sample_rate=48000:duration={seconds}", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(path)])
        sounds = {}
        for name, frequency in (("hook", 1000), ("transition", 3000), ("click", 5000)):
            path = root / (name + ".wav")
            run(["-f", "lavfi", "-i", f"sine=frequency={frequency}:sample_rate=44100:duration=0.25", "-ac", "1", str(path)])
            sounds[name] = {"enabled": True, "path": str(path)}
        legacy = {"outro": {"enabled": True, "path": str(outro)}}
        graph = filter_graph("scale", size=(90, 160))
        a = reframe._legacy_branding_graph(graph, legacy, main, 4, (90, 160))
        b = reframe._branding_graph(graph, {**legacy, "hook": {"animation": "none"}, "sfx": config.BRANDING_DEFAULTS["sfx"]}, main, 4, (90, 160))
        check("VFX legacy graph byte identical", a == b)
        p, q = root / "a.ass", root / "b.ass"
        build_ass([], p, 0, 4, hook="Hook", hook_style={"enabled": True})
        build_ass([], q, 0, 4, hook="Hook", hook_style={"enabled": True, "animation": "none"})
        check("VFX legacy ASS byte identical", p.read_bytes() == q.read_bytes())
        build_ass([], p, 0, 4, hook="SLAM", hook_style={"enabled": True, "animation": "slam", "duration": 3.25, "shape": "outline", "y": .5}, size=(360, 640))
        ass = p.read_text(encoding="utf-8")
        check("slam 180 to 100 six transforms", r"\fscx180" in ass and r"\t(292,350,\fscx100\fscy100\blur0)" in ass)
        check("slam fade window ghosts", r"\t(2750,3250,\fscy145\blur8)" in ass and "Dialogue: 49" in ass and "Dialogue: 50" in ass)
        check("slam custom duration hold", r"\t(1500,2000," in vfx.hook_slam_tags(2))
        def hook_pixels(at):
            escaped = p.as_posix().replace(":", r"\:")
            data = run(["-f", "lavfi", "-i", "color=black:s=360x640:r=30:d=4", "-vf", f"subtitles=filename='{escaped}'", "-ss", str(at), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            return np.frombuffer(data, np.uint8).reshape(640, 360, 3)
        def bbox_height(frame):
            rows = np.where(np.max(frame, axis=(1, 2)) > 40)[0]
            return rows[-1] - rows[0] if len(rows) else 0
        check("slam pixel height shrinks", bbox_height(hook_pixels(.05)) > bbox_height(hook_pixels(1)))
        check("slam pixels absent at 3.3", hook_pixels(3.3).max() < 10)
        branding = {"outro": {"enabled": True, "path": str(outro), "transition": "dissolve", "hex": True,
                              "cta": {"enabled": True, "x": .4, "y": .7}}, "sfx": sounds}
        output = root / "mixed.mp4"
        progress = []
        render_clip(main, probe(main), {"start": 0, "end": 4}, [], output, captions=False, size=(90, 160), branding=branding, on_progress=progress.append)
        check("dissolve output duration", abs(probe(output).duration - 6.25) <= 1 / 30 + .001)
        check("dissolve progress final", progress[-1] == 1 and progress == sorted(progress))
        def pixels(path, at):
            data = run(["-ss", str(at), "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            return np.frombuffer(data, np.uint8).reshape(160, 90, 3)
        middle = pixels(output, 3.625)
        check("dissolve frame blends red blue", middle[:, :, 0].mean() > 40 and middle[:, :, 2].mean() > 40)
        variance = lambda frame: frame.astype(float).var(axis=(0, 1)).sum()
        check("hex only transition window", variance(middle) > variance(pixels(output, 1)) + 1 and variance(middle) > variance(pixels(output, 4.1)) + 1)
        def audio(path):
            data = run(["-i", str(path), "-vn", "-ar", "48000", "-ac", "1", "-f", "f32le", "pipe:1"])
            return np.frombuffer(data, np.float32)
        pcm = audio(output)
        def energy(data, hz, at, seconds=.08):
            chunk = data[round(at * 48000):round((at + seconds) * 48000)]
            phase = np.arange(len(chunk)) * (2 * np.pi * hz / 48000)
            return abs(np.sum(chunk * np.exp(-1j * phase))) / len(chunk)
        for name, hz, at in (("hook", 1000, 0), ("transition", 3000, 3.25), ("click", 5000, 4.75)):
            check(name + " SFX at expected time", energy(pcm, hz, at + .03) > .025 and energy(pcm, hz, at + .32) < .003)
            windows = [energy(pcm, hz, max(0, at + offset), .01) for offset in (-.03, -.02, -.01, 0, .01, .02, .03)]
            onset = next((max(0, at + offset) for offset, value in zip((-.03, -.02, -.01, 0, .01, .02, .03), windows) if value > .02), None)
            check(name + " onset within 30ms", onset is not None and abs(onset - at) <= .030001)
            if at:
                check(name + " SFX no early onset", energy(pcm, hz, at - .1, .07) < .003)
            check(name + " resampled pitch", energy(pcm, hz, at + .03) > 10 * energy(pcm, hz * 48000 / 44100, at + .03))
        check("main voice not halved under hook", .85 < energy(pcm, 200, .05) / energy(pcm, 200, 1) < 1.15)
        graph, inputs, label, total = reframe._branding_graph(graph, branding, main, 4, (90, 160), cta_path=root / "cta.ass")
        check("SFX normalize stereo delay and limiter", "aformat=sample_fmts=fltp:channel_layouts=stereo" in graph and "adelay=3250|3250" in graph and "normalize=0" in graph and "alimiter=" in graph)
        check("CTA final ASS coordinates time", r"\pos(36,112)" in (root / "cta.ass").read_text() and "0:00:04.75" in (root / "cta.ass").read_text())
        clicked = pixels(output, 4.8)
        check("CTA rendered near target", clicked[110:120, 34:44, :2].max() > 180)
        check("CTA temporary ASS cleaned", not output.with_suffix(".cta.ass").exists())
        with patch.object(reframe, "render", return_value=None) as renderer:
            render_clip(main, probe(main), {"start": 0, "end": 4}, [], root / "intro.mp4", captions=False,
                        branding={**branding, "intro": {"enabled": True, "path": str(outro)}})
            g = renderer.call_args.args[4]
            check("hook SFX starts after intro", "adelay=3000|3000" in g and "adelay=6250|6250" in g)
        for settings in ({"main_gain": -1}, {"sfx_gain": 2.1}, {"main_gain": True}, {"hook": {"enabled": True, "path": str(root / "missing.wav")}}):
            try:
                config.validate_branding({"sfx": settings})
            except ValueError:
                check("SFX rejects invalid " + str(settings), True)
            else:
                check("SFX rejects invalid " + str(settings), False)
        for section in ({"sfx": {"main_gain": {}}}, {"outro": {"cta": {"unknown": 1}}}):
            try:
                config.validate_branding(section)
            except ValueError:
                check("VFX invalid nested field rejected", True)
            else:
                check("VFX invalid nested field rejected", False)
        with patch.object(config, "load_branding", return_value=config.merge_branding(config.BRANDING_DEFAULTS, {"sfx": sounds})):
            merged = config.effective_branding({"sfx": {"hook": {"enabled": False}}, "outro": {"cta": {"x": .2}}})
            check("VFX nested project override inherits paths", merged["sfx"]["hook"]["path"] == sounds["hook"]["path"] and merged["outro"]["cta"]["y"] == .7)
        silent = root / "silent.png"
        run(["-f", "lavfi", "-i", "color=blue:s=90x160", "-frames:v", "1", str(silent)])
        try:
            config.validate_branding({"sfx": {"hook": {"enabled": True, "path": str(silent)}}})
        except ValueError:
            check("SFX rejects file without audio", True)
        else:
            check("SFX rejects file without audio", False)
        for gain in (1, .5):
            g = vfx.sfx_mix_graph("[0:a]", [(1, 0)], .3, main_gain=gain, sfx_gain=gain)
            data = run(["-i", str(main), "-i", sounds["hook"]["path"], "-filter_complex", g, "-map", "[vfxa]", "-f", "f32le", "-ac", "1", "pipe:1"])
            rms = np.sqrt(np.mean(np.frombuffer(data, np.float32) ** 2))
            if gain == 1:
                full = rms
            else:
                check("main and SFX gain scale RMS", abs(rms / full - .5) < .02)
        standalone = root / "standalone.mp4"
        vfx.compose(main, silent, "SLAM", sounds["hook"]["path"], sounds["transition"]["path"], out=standalone)
        info = probe(standalone)
        check("compose standalone 1080x1920", (info.width, info.height) == (1080, 1920) and has_audio(standalone))
        combined = root / "combined.mp4"
        render_clip(main, probe(main), {"start": 0, "end": 4, "cuts": [[1, 1.5]], "volume_keys": [{"t": 0, "gain": .7}, {"t": 4, "gain": 1}]}, [], combined,
                    captions=False, size=(90, 160), branding={**branding, "intro": {"enabled": True, "path": str(outro)}},
                    overlays=[{"kind": "video", "path": str(outro), "start": 0, "end": 1, "x": .5, "y": .5, "w": .2, "h": .2, "mute": False, "volume": .2}])
        check("VFX reuses cuts volume overlays intro path", abs(probe(combined).duration - 8.75) <= 1 / 30 + .001 and has_audio(combined))
        fixture = [[t, *vfx.hook_slam_frame(t)] for t in (0, .05, .175, .35, 1, 2.75, 3, 3.25, 3.3)]
        # Literal expected samples also checked by the JS pure test below.
        check("slam Python literal curve", abs(fixture[2][1] - 1.025) < 1e-12 and fixture[6][2] == .5 and fixture[-1][2] == 0)
        source = (Path(__file__).parent / "clipx/static/core.js").read_text(encoding="utf-8")
        pure = source.split("// <preset-pure>")[1].split("// </preset-pure>")[0]
        script = pure + "\n" + r'''
const assert = require('node:assert/strict');
assert.equal(validatePresetStyle('hook', presetPatch('hook', 'slam')), true);
const fixture = [[0,1.8,1,1],[.175,1.025,1,.03125],[.35,1,1,0],[1,1,1,0],[2.75,1,1,0],[3,1,.5,.5],[3.25,1,0,1],[3.3,1,0,1]];
const state = {};
for (const [t, scale, alpha, motion] of fixture) {
  assert.equal(hookSlamFrame(t, 3.25, state), state);
  for (const [key, expected] of Object.entries({scale, alpha, motion})) assert.ok(Math.abs(state[key]-expected) < 1e-12);
}
'''
        result = subprocess.run(["node", "-"], input=script, text=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
        check("Slam JS preset and literal curve", result.returncode == 0, result.stderr)
        check("JS hook animation default matches Python", 'animation: "none"' in re.search(r"const HOOK_DEFAULT = (.*);", source)[1] and config.BRANDING_DEFAULTS["hook"]["animation"] == "none")


def test_milestone_two() -> None:
    from clipx import config, reframe, captions, vfx, web, project
    from fastapi.testclient import TestClient
    import numpy as np
    print("Milestone 2 templates, branding and generated outro")
    with tempfile.TemporaryDirectory() as temporary, patch("clipx.gpu.encoder", return_value=None):
        root = Path(temporary)
        ffmpeg = find_ffmpeg()
        def run(args):
            result = subprocess.run([ffmpeg, "-v", "error", "-y", *args], capture_output=True, creationflags=CREATE_NO_WINDOW)
            if result.returncode:
                raise AssertionError(result.stderr.decode("utf-8", "replace"))
            return result.stdout
        source = root / "source.mp4"
        # Full-width gameplay has red/blue edge rails. Top-right source facecam is green.
        run(["-f", "lavfi", "-i", "color=yellow:s=320x180:r=30:d=1.4,drawbox=x=0:y=0:w=24:h=180:color=red:t=fill,drawbox=x=296:y=0:w=24:h=180:color=blue:t=fill,drawbox=x=224:y=0:w=72:h=54:color=lime:t=fill", "-c:v", "libx264", "-preset", "ultrafast", str(source)])
        info = probe(source)
        def frame(path, at=0, size=None):
            size = size or (probe(path).width, probe(path).height)
            raw = run(["-ss", str(at), "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            return np.frombuffer(raw, np.uint8).reshape(size[1], size[0], 3)
        rendered = {}
        for tid in config.LAYOUT_TEMPLATES:
            template = config.resolve_layout_template(tid)
            crop = template["crop"]
            output = root / f"{tid}.mp4"
            clip = {"start": 0, "end": .1, "crop": crop}
            with patch("clipx.face.track", return_value=[]):
                render_clip(source, info, clip, [], output, captions=False, mode=crop["mode"],
                    keyframes=crop["keyframes"], layout=crop.get("layout"), split=crop.get("split"),
                    export={"codec": "h264", "container": "mp4", "fps": 30, "bitrate": 2})
            check(tid + " renders 1080x1920", (probe(output).width, probe(output).height) == (1080, 1920))
            rendered[tid] = frame(output)
        stack = rendered["streamer_stack"]
        check("stack facecam and gameplay distinct", stack[200:400, 400:600, 1].mean() > 200 and stack[900:1000, 400:600, 0].mean() > 200)
        check("stack gameplay retains both source edges", stack[850, 8, 0] > 200 and stack[850, 1070, 2] > 200)
        check("stack blur background present below gameplay", stack[1600, 500, :2].mean() > 100 and stack[1600, 500, 2] < 40)
        reverse = rendered["reverse_stack"]
        check("reverse gameplay top facecam bottom", reverse[250, 10, 0] > 180 and reverse[1400, 500, 1] > 180 and reverse[1400, 500, 0] < 40)
        cinema = rendered["cinema_pip"]
        check("cinema gameplay and rounded floating facecam", cinema[850, 10, 0] > 180 and cinema[400, 850, 1] > 180 and cinema[400, 850, 0] < 40)
        check("podcast two static fallback panes differ", abs(rendered["podcast_grid"][:900].mean() - rendered["podcast_grid"][1000:].mean()) > 5)
        preview = config.resolve_layout_template("streamer_stack")
        preview["crop"]["layout"]["panes"].clear()
        check("template resolver returns isolated copy", len(config.LAYOUT_TEMPLATES["streamer_stack"]["crop"]["layout"]["panes"]) == 2)
        banner = root / "banner.png"
        run(["-f", "lavfi", "-i", "color=magenta:s=200x20", "-frames:v", "1", str(banner)])
        black = root / "black.mp4"
        run(["-f", "lavfi", "-i", "color=black:s=180x320:r=30:d=1.4", "-c:v", "libx264", "-preset", "ultrafast", str(black)])
        brand = {"seam_handle": {"enabled": True, "text": "@channel"},
                 "bottom_banner": {"enabled": True, "path": str(banner)}}
        crop = config.resolve_layout_template("streamer_stack")["crop"]
        clip = {"start": 0, "end": .2, "crop": crop}
        output = root / "slots.mp4"
        render_clip(black, probe(black), clip, [], output, captions=False, size=(360, 640), branding=brand)
        pixels = frame(output)
        accent = (pixels[:, :, 0] > 180) & (pixels[:, :, 1] > 130) & (pixels[:, :, 2] < 140)
        rows = np.where(accent.any(axis=1))[0]
        check("seam accent centred at .345 row", len(rows) > 0 and abs((rows[0] + rows[-1]) / 2 - 640 * .345) < 7)
        magenta = (pixels[:, :, 0] > 180) & (pixels[:, :, 2] > 180) & (pixels[:, :, 1] < 80)
        ys, xs = np.where(magenta)
        check("banner inside bottom safe area max75 width", len(xs) > 0 and xs.max() - xs.min() + 1 <= 272 and ys.min() >= 485 and ys.max() < 576)
        anchor = captions.caption_anchor(clip, {}, brand)
        check("default caption avoids slots", anchor["derived"] and anchor["position"] + 102 / 1920 < .76 and anchor["position"] - 102 / 1920 > .345 + 56 / 1920)
        check("explicit caption anchor wins", captions.caption_anchor(clip, {"position": .78}, brand) == {"position": .78, "derived": False, "explicit": True})
        for invalid in ({"seam_handle": {"size": -1}}, {"seam_handle": {"y": float("nan")}}, {"bottom_banner": {"width": .76}}, {"outro": {"generate": {"unknown": True}}}, {"hook": {"micro_zoom": 1}}):
            try:
                config.validate_branding(invalid)
            except ValueError:
                check("new branding validation " + str(invalid), True)
            else:
                check("new branding validation " + str(invalid), False)
        # Animate crop and punch independently; identity after .35s must be pixel-exact.
        grid = root / "grid.mp4"
        run(["-f", "lavfi", "-i", "color=black:s=180x320:r=30:d=1.4,drawbox=x=65:y=120:w=50:h=80:color=white:t=fill", "-c:v", "libx264", "-preset", "ultrafast", str(grid)])
        small = (180, 320)
        base = reframe.filter_graph("manual", size=small, source_size=small, crop_keys=[[0, .5, .5, 1], [1.3, .5, .5, 1.2]])
        punch = reframe.filter_graph("manual", size=small, source_size=small, crop_keys=[[0, .5, .5, 1], [1.3, .5, .5, 1.2]], micro_zoom=True)
        def graph_frame(graph, at):
            raw = run(["-i", str(grid), "-filter_complex_threads", "1", "-filter_complex", graph, "-map", "[v]", "-ss", str(at), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            return np.frombuffer(raw, np.uint8).reshape(320, 180, 3)
        area = lambda pixels: ((pixels[:, :, 0] > 200) & (pixels[:, :, 1] > 200)).sum()
        check("punch frame .2 increases gameplay scale with animated crop", area(graph_frame(punch, .2)) > area(graph_frame(base, .2)) * 1.04)
        check("punch after .35 identical pixels with animated crop", np.array_equal(graph_frame(punch, 1), graph_frame(base, 1)))
        thumb = root / "thumb.jpg"
        run(["-i", str(source), "-frames:v", "1", str(thumb)])
        generated = {"enabled": True, "path": "", "generate": {"enabled": True, "channel": "Test Channel", "cta_text": "Ikuti"}, "cta": {"enabled": True, "x": .5, "y": .7}, "transition": "dissolve", "hex": True}
        card = vfx.generated_outro(thumb, generated, small)
        stamp = card.stat().st_mtime_ns
        pixels = frame(card, size=small)
        check("generated outro valid cached image", pixels.shape == (320, 180, 3) and vfx.generated_outro(thumb, generated, small) == card and card.stat().st_mtime_ns == stamp)
        check("generated CTA button under cursor target", pixels[224, 90, 0] > 180 and pixels[224, 90, 1] > 130)
        sound = root / "click.wav"
        run(["-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=0.2", str(sound)])
        output = root / "generated.mp4"
        render_clip(source, info, {"start": 0, "end": 1}, [], output, captions=False, size=small,
            branding={"outro": generated, "sfx": {"click": {"enabled": True, "path": str(sound)}}})
        check("generated outro uses dissolve CTA SFX existing slot", abs(probe(output).duration - 3.25) < .04 and has_audio(output))
        raw = run(["-i", str(output), "-vn", "-ar", "48000", "-ac", "1", "-f", "f32le", "pipe:1"])
        pcm = np.frombuffer(raw, np.float32)
        check("generated outro click SFX audible at existing cursor time", np.sqrt(np.mean(pcm[round(1.8*48000):round(1.9*48000)]**2)) > .02)
        # New fields disabled must leave original graph/ASS byte-identical.
        legacy = {"watermark": {"enabled": False}, "hook": {"enabled": False}}
        check("M2 defaults graph byte identical", reframe._branding_graph(base, legacy, grid, 1, small) == reframe._branding_graph(base, config.merge_branding(config.BRANDING_DEFAULTS, legacy), grid, 1, small))
        p, q = root / "legacy.ass", root / "defaults.ass"
        build_ass([], p, 0, 1)
        build_ass([], q, 0, 1, seam_handle=config.BRANDING_DEFAULTS["seam_handle"], hook_style=config.BRANDING_DEFAULTS["hook"])
        check("M2 defaults ASS byte identical", p.read_bytes() == q.read_bytes())
        check("punch stays before media overlays", reframe.filter_graph("scale", size=small, micro_zoom=True,
            overlay="[ovin]null[ovout]").index("sin(PI") < reframe.filter_graph("scale", size=small, micro_zoom=True,
            overlay="[ovin]null[ovout]").index("[ovin]"))
        try:
            config.validate_branding({"bottom_banner": {"enabled": True, "path": str(root / "missing.png")}})
        except ValueError as error:
            check("banner missing file matches watermark error style", str(error) == f"bottom_banner file not found: {root / 'missing.png'}")
        else:
            check("banner missing file matches watermark error style", False)
        projects = root / "projects"
        projects.mkdir()
        with patch.object(project, "PROJECTS_DIR", projects), patch.object(web, "effective_branding", return_value=config.BRANDING_DEFAULTS), patch.object(web, "load_branding", return_value=config.BRANDING_DEFAULTS):
            p = project.create(source, str(source))
            pid = p["id"]
            client = TestClient(web.app, base_url="http://127.0.0.1")
            clips = [client.post(f"/api/projects/{pid}/clips", json={"start": 0, "end": 1, "title": str(i)}).json() for i in range(3)]
            ids = [c["id"] for c in clips]
            client.patch(f"/api/projects/{pid}/clips/{ids[1]}", json={"selected": False})
            tpls = client.get("/api/layout-templates").json()["templates"]
            check("template list exposes thumbnail geometry", len(tpls) == len(config.LAYOUT_TEMPLATES) >= 19 and all(t["preview"]["zones"] and t.get("category") for t in tpls))
            check("unknown template HTTP400", client.post(f"/api/projects/{pid}/clips/{ids[0]}/template", json={"id": "missing"}).status_code == 400)
            result = client.post(f"/api/projects/{pid}/clips/{ids[0]}/template", json={"id": "streamer_stack"})
            check("single template persisted and anchor exposed", result.status_code == 200 and result.json()["clip"]["crop"]["template"] == project.load(pid)["clips"][0]["crop"]["template"] == "streamer_stack" and result.json()["caption_anchor"]["derived"])
            result = client.post(f"/api/projects/{pid}/template", json={"id": "reverse_stack", "clip_ids": ids[1:]})
            current = project.load(pid)["clips"]
            check("batch template only requested ids including discarded", result.status_code == 200 and [c["crop"].get("template") for c in current] == ["streamer_stack", "reverse_stack", "reverse_stack"])
            client.post(f"/api/projects/{pid}/template", json={"id": "cinema_pip"})
            check("batch default only kept clips", [c["crop"].get("template") for c in project.load(pid)["clips"]] == ["cinema_pip", "reverse_stack", "cinema_pip"])
            with patch.object(web.face, "layout_faces", return_value=[]) as detector:
                result = client.post(f"/api/projects/{pid}/clips/{ids[0]}/template", json={"id": "streamer_stack", "detect_faces": True})
                check("empty face sampling keeps sane static panes", result.status_code == 200 and detector.call_count == 1 and result.json()["clip"]["crop"]["layout"]["panes"][0]["src"] == config._FACECAM)
                fallback = result.json()["clip"]
                render_clip(source, info, fallback, [], root / "fallback.mp4", mode="layout", layout=fallback["crop"]["layout"], size=(180, 320), captions=False)
                check("no-face template still renders", probe(root / "fallback.mp4").duration >= 1)
            from contextlib import contextmanager
            from types import SimpleNamespace
            @contextmanager
            def empty_detector(*args):
                yield SimpleNamespace(detect=lambda image: SimpleNamespace(detections=[]))
            with patch.object(web.face, "_detector", empty_detector):
                check("real face sampling decode empty detector fallback", web.face.layout_faces(source, info.width, info.height, 0, .2) == [])
            check("actual detector finds no faces in synthetic video", web.face.layout_faces(source, info.width, info.height, 0, .2) == [])
            fakefaces = [{"x": .1, "y": .1, "w": .2, "h": .3}, {"x": .6, "y": .1, "w": .2, "h": .3}]
            with patch.object(web.face, "layout_faces", return_value=fakefaces), patch.object(web.face, "track_box", side_effect=lambda *args, **kwargs: [{"t": 0, **args[5]}]):
                result = client.post(f"/api/projects/{pid}/clips/{ids[0]}/template", json={"id": "podcast_grid", "detect_faces": True})
                check("podcast reuses face sampling and per-pane tracking", result.status_code == 200 and all(pane.get("track") for pane in result.json()["clip"]["crop"]["layout"]["panes"]))
            before = project.load(pid)["clips"][0]["crop"]
            result = client.patch(f"/api/projects/{pid}/clips/{ids[0]}", json={"crop": before})
            check("crop PATCH whitelist retains template", result.status_code == 200 and result.json()["crop"]["template"] == "podcast_grid")
            result = client.patch(f"/api/projects/{pid}/clips/{ids[0]}", json={"crop": {"mode": "center", "template": "bad"}})
            check("crop PATCH rejects unknown template", result.status_code == 400)
            queued = []
            def submit(kind, pid, work):
                queued.append(work)
                return {"job": {"kind": kind}}
            with patch.object(web, "_submit", side_effect=submit):
                result = client.post(f"/api/projects/{pid}/template", json={"id": "streamer_stack", "clip_ids": ids[:1], "detect_faces": True})
                check("batch detection scheduled as template job", result.status_code == 200 and result.json()["job"]["kind"] == "template")
            import threading
            with patch.object(web.face, "layout_faces", return_value=[]):
                job = SimpleNamespace(cancel=threading.Event(), project_id=pid, stage="", message="", progress=0)
                with patch.object(web, "_event"):
                    result = queued[0](job)
                check("template job result contract", result["clip_ids"] == ids[:1] and result["template"] == "streamer_stack" and len(result["clips"]) == 1)
            import queue
            jobs = queue.Queue()
            job = web.Job("m2template", "template", pid)
            jobs.put((job, lambda j: result))
            jobs.put(None)
            web._consume(jobs)
            check("template worker publishes full result", job.status == "done" and job.result["clip_ids"] == ids[:1] and job.result["template"] == "streamer_stack")
            with patch.object(web, "effective_branding", return_value=config.merge_branding(config.BRANDING_DEFAULTS, brand)), patch.object(web, "load_branding", return_value=config.merge_branding(config.BRANDING_DEFAULTS, brand)):
                check("bottom banner media preview", client.get(f"/media/branding/bottom-banner?pid={pid}").content == banner.read_bytes())


@patch("clipx.gpu.encoder", return_value=None)
def test_milestone_timeline(_encoder):
    import copy
    import math
    from array import array
    from clipx import timeline as tl, reframe, project, web
    from fastapi.testclient import TestClient
    print("milestone timeline")
    legacy = {"start": 0, "end": 6, "cuts": [[1, 2], [4, 5]], "splits": [3]}
    base = tl.from_legacy({"start": 0, "end": 6})
    migrated = tl.from_legacy(legacy)
    check("timeline legacy migration holes", tl.foldable(migrated, 0, 6) == legacy["cuts"])
    check("timeline legacy migration splits", [(s["src_start"], s["src_end"]) for s in migrated["segments"]] == [(0, 1), (2, 3), (3, 4), (5, 6)])
    check("timeline leading trailing fold", tl.foldable(tl.settings({**base, "segments": [{"id": "s", "src_start": 1, "src_end": 5}]}, 0, 6), 0, 6) == [[0, 1], [5, 6]])

    def make(segments, **extra):
        return tl.settings({**base, "segments": segments, **extra}, 0, 6)

    edited = make([{"id": "s1", "src_start": 2, "src_end": 4, "speed": 2, "transition_out": {"type": "fade", "duration": .3}},
                   {"id": "s2", "src_start": 0, "src_end": 2, "speed": .5}])
    p = tl.plan(edited, 30)
    check("timeline speed fade frames", [r["frames"] for r in p["runs"]] == [30, 120] and p["runs"][0]["fade"] == .3 and p["total"] == 4.7)
    check("timeline frame sum", round(p["total"] * 30) == sum(r["frames"] + round(r["gap"] * 30) - round(r["fade"] * 30) for r in p["runs"]))
    gap = make([{"id": "s1", "src_start": 0, "src_end": .1, "transition_out": {"type": "fade", "duration": 2}},
                {"id": "s2", "src_start": 1, "src_end": 2, "gap": .25}], magnet=False)
    check("timeline gap cancels fade and rounds half up", tl.plan(gap, 30)["runs"][1]["gap"] == 8 / 30 and tl.plan(gap, 30)["runs"][0]["fade"] == 0)
    clamp = copy.deepcopy(gap)
    clamp["segments"][1]["gap"] = 0
    check("timeline fade clamps short runs", tl.plan(clamp, 30)["runs"][0]["fade"] == 1 / 30)
    oneframe = make([{"id": "s1", "src_start": 0, "src_end": .1, "speed": 2, "transition_out": {"type": "fade"}}, {"id": "s2", "src_start": 1, "src_end": 2}])
    check("timeline fade leaves at least one frame", tl.plan(oneframe, 10)["runs"][0]["fade"] == 0)
    check("timeline gap reverse lookup", tl.out_to_src(tl.plan(gap, 30), .2) is None)
    for t in (0, .5, 1.9, 2, 2.5, 3):
        for o in tl.src_to_out(p, t):
            # Incoming owns overlap; only non-overlap occurrences round-trip.
            if o < .7 or t < 2:
                check(f"timeline roundtrip {t}", abs(tl.out_to_src(p, o) - t) < 1e-9)
    check("timeline incoming owns transition", tl.out_to_src(p, .8) == (.8 - .7) * .5)
    check("timeline outside output", tl.out_to_src(p, -1) is None and tl.out_to_src(p, p["total"]) is None)
    words = [{"i": i, "w": word, "s": s, "e": e} for i, (word, s, e) in enumerate([
        ("alpha", .2, .4), ("beta", .8, 1), ("gone", 4.5, 4.8), ("gamma", 2.2, 2.4), ("delta", 3.2, 3.4)])]
    words.sort(key=lambda w: w["s"])
    duplicate = make([{"id": "a", "src_start": 2, "src_end": 4, "speed": 2},
                      {"id": "b", "src_start": 0, "src_end": 2}, {"id": "c", "src_start": 0, "src_end": 2}],
                     speakers=[[.7, 1.5, 2]], breaks=[.7])
    mapped = tl.remap_words(words, tl.plan(duplicate, 30), duplicate["speakers"], duplicate["breaks"])
    check("timeline captions reorder speed duplicate cutout", [w["w"] for w in mapped] == ["gamma", "delta", "alpha", "beta", "alpha", "beta"] and abs(mapped[0]["s"] - .1) < 1e-9)
    check("timeline caption speaker break per occurrence", sum(w["br"] for w in mapped) == 2 and [w["sp"] for w in mapped] == [1, 1, 1, 2, 1, 2])
    keys = tl.remap_keys([[0, 0], [6, 1]], tl.plan(duplicate, 30))
    check("timeline keyframe hard jump", any(abs(a[0] - b[0]) < 2e-6 and abs(a[1] - b[1]) > .3 for a, b in zip(keys, keys[1:])))
    check("timeline keyframe cap", len(tl.remap_keys([[i / 100, i / 600] for i in range(601)], tl.plan(duplicate, 30))) == 80)
    preserved = tl.settings({**base, "speakers": [[10, 12, 2]], "breaks": [20]}, 0, 6)
    check("timeline source labels survive trim", preserved["speakers"] == [[10, 12, 2]] and preserved["breaks"] == [20])
    invalid = [({**base, "unknown": 1}), ({**base, "magnet": 1}), ({**base, "tracks": []}),
               ({**base, "segments": []}), ({**base, "segments": base["segments"] * 31}),
               ({**base, "speakers": [[0, 2, 1], [1, 3, 2]]}), ({**base, "breaks": [1, 1]}),
               ({**base, "audio": [{"id": "a", "track_id": "trk_main", "src_start": 0, "src_end": 1, "tl_start": 0}]})]
    for field, value in (("speed", .49), ("speed", float("nan")), ("volume", 3), ("mute", 0), ("gap", 1), ("effect", "bad"), ("src_end", .01), ("transition_out", {"type": "bad"})):
        invalid.append({**base, "segments": [{**base["segments"][0], field: value}]})
    for i, value in enumerate(invalid):
        try:
            tl.settings(value, 0, 6)
        except ValueError as error:
            check(f"timeline validation {i}", str(error).startswith("timeline: "))
        else:
            check(f"timeline validation {i}", False)
    vectors = []
    for i, value in enumerate((base, migrated, edited, gap, clamp, duplicate)):
        fp = 30 if i % 2 == 0 else 24
        planned = tl.plan(value, fp)
        st, ot = [0, .25, .8, 1.5, 2.5, 5.5], [-.1, 0, .2, .8, 1, 2, 4.5, planned["total"]]
        vectors.append({"clip": {"start": 0, "end": 6}, "timeline": value, "words": words,
                        "speakers": value["speakers"], "breaks": value["breaks"], "fps": fp,
                        "plan": planned, "src_times": st, "src_to_out": [tl.src_to_out(planned, t) for t in st],
                        "out_times": ot, "out_to_src": [tl.out_to_src(planned, t) for t in ot],
                        "remap_words": tl.remap_words(words, planned, value["speakers"], value["breaks"]),
                        "legacy_clip": legacy, "from_legacy": migrated, "foldable": tl.foldable(value, 0, 6)})
    parity = Path(os.environ["TEMP"]) / "opencode" / "m34-vectors.json"
    parity.write_text(json.dumps(vectors, indent=2, allow_nan=False), encoding="utf-8")
    check("timeline parity vectors", len(json.loads(parity.read_text())) == 6)
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        source = root / "timeline-source.mp4"
        # Two beeps away from transition; testsrc2 changes plus red/blue distinguish source order.
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
                        "testsrc2=s=160x96:r=30:d=6,drawbox=c=red:t=fill:enable='lt(t,2)',drawbox=c=blue:t=fill:enable='gte(t,2)'",
                        "-f", "lavfi", "-i", "aevalsrc=0.6*sin(2*PI*1000*t)*(between(t\\,0.5\\,0.65)+between(t\\,2.5\\,2.65)):s=48000:d=6",
                        "-c:v", "libx264", "-threads", "1", "-c:a", "aac", str(source)], check=True, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        paths = []
        for name, clip in (("legacy", legacy), ("folded", {**legacy, "cuts": [], "splits": [], "timeline": migrated})):
            def capture(*args, **kwargs):
                paths.append((args[4], args[3], kwargs["audio_label"]))
            with patch.object(reframe, "render", side_effect=capture):
                render_clip(source, info, clip, words, root / (name + ".mp4"), mode="center", size=(160, 96), captions=False)
        check("timeline folded legacy byte identical graph", paths[0] == paths[1])
        from PIL import Image
        for suffix in (".png", ".jpg"):
            Image.new("RGB", (8, 8), "red").save(source.with_suffix(suffix))
        layered = reframe.overlay_settings([
            {"id": "txtfirst", "kind": "text", "text": "first", "start": 0, "end": 1},
            {"id": "mediaone", "kind": "image", "path": str(source.with_suffix(".png")), "start": 0, "end": 1},
            {"id": "txtlast", "kind": "text", "text": "last", "start": 0, "end": 1},
            {"id": "mediatwo", "kind": "image", "path": str(source.with_suffix(".jpg")), "start": 0, "end": 1}], 4)
        media_graph, media_inputs, _ = reframe._overlay_graph([o for o in layered if o["kind"] != "text"], 1, (160, 96))
        graph = reframe.filter_graph("scale", ass_name="layers.ass", size=(160, 96), overlay=media_graph)
        layer_ass = root / "layers.ass"
        build_ass([], layer_ass, 0, 4, overlays=layered)
        dialogues = [line for line in layer_ass.read_text().splitlines() if line.startswith("Dialogue:")]
        check("overlay layerOrder media array order then text", media_inputs == [Path(o["path"]) for o in layered if o["kind"] != "text"]
              and "[ovin][ov0]overlay=" in graph and "[ovb0][ov1]overlay=" in graph and "[ovout]subtitles=layers.ass" in graph
              and len(dialogues) == 2 and dialogues[0].startswith("Dialogue: 10,") and dialogues[0].endswith("first") and dialogues[1].startswith("Dialogue: 12,") and dialogues[1].endswith("last"))
        ass_a, ass_b = root / "a.ass", root / "b.ass"
        from clipx.captions import remap_cuts
        build_ass(remap_cuts(words, legacy["cuts"]), ass_a, 0, 4)
        build_ass(remap_cuts(words, tl.foldable(migrated, 0, 6)), ass_b, 0, 4)
        check("timeline folded legacy byte identical ASS", ass_a.read_bytes() == ass_b.read_bytes())
        duplicate["tracks"].insert(1, {"id": "text2", "type": "text", "name": "Second", "speaker": 2, "muted": False, "locked": False, "color": "#123456"})
        build_ass(mapped, ass_a, 0, 5, tracks=duplicate["tracks"], style={"active_mode": "none"})
        text = ass_a.read_text(encoding="utf-8")
        check("timeline ASS speaker layers and color", "Dialogue: 50," in text and "Dialogue: 49," in text and "&H563412&" in text)
        duplicate["tracks"][1]["muted"] = True
        build_ass(mapped, ass_b, 0, 5, tracks=duplicate["tracks"])
        check("timeline ASS muted speaker hidden", "beta" not in ass_b.read_text(encoding="utf-8"))
        target = root / "timeline.mp4"
        render_clip(source, info, {"start": 0, "end": 6, "timeline": edited}, [], target, mode="center", size=(160, 96), captions=False)
        streams = json.loads(subprocess.check_output([str(Path(find_ffmpeg()).with_name("ffprobe.exe")), "-v", "error", "-show_streams", "-of", "json", str(target)], creationflags=CREATE_NO_WINDOW))["streams"]
        durations = {s["codec_type"]: float(s["duration"]) for s in streams}
        check("timeline measured A/V durations within one frame", all(abs(t - p["total"]) <= 1 / 30 + 1e-6 for t in durations.values()) and abs(durations["video"] - durations["audio"]) <= 1 / 30)
        pcm = subprocess.check_output([find_ffmpeg(), "-v", "error", "-i", str(target), "-vn", "-f", "s16le", "-ar", "48000", "-ac", "1", "-"], creationflags=CREATE_NO_WINDOW)
        samples = array("h", pcm)
        onsets = []
        active = False
        for i in range(0, len(samples), 240):
            block = samples[i:i + 240]
            loud = math.sqrt(sum(v * v for v in block) / max(1, len(block))) > 1000
            if loud and not active:
                onsets.append(i / 48000)
            active = loud
        expected = [.25, 1.7]
        errors = [min(abs(o - e) for o in onsets) for e in expected]
        print(f"timeline sync measured: durations={durations}, beep_onsets={onsets}, onset_errors_ms={[e * 1000 for e in errors]}")
        # Native atempo WSOLA smears onset: measured 45 ms at 0.5x, within ITU-R BT.1359 audio-lead tolerance.
        check("timeline measured speed beep onsets within 50 ms", max(errors) <= .050)
        pixel = subprocess.check_output([find_ffmpeg(), "-v", "error", "-i", str(target), "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], creationflags=CREATE_NO_WINDOW)
        check("timeline reorder first pixel blue", pixel[2] > 150 and pixel[0] < 60)
        unity = make([{"id": "a", "src_start": 2, "src_end": 4}, {"id": "b", "src_start": 0, "src_end": 2}])
        render_clip(source, info, {"start": 0, "end": 6, "timeline": unity}, [], root / "unity.mp4", mode="center", size=(160, 96), captions=False)
        raw = subprocess.check_output([find_ffmpeg(), "-v", "error", "-i", str(root / "unity.mp4"), "-vn", "-f", "s16le", "-ar", "48000", "-ac", "1", "-"], creationflags=CREATE_NO_WINDOW)
        a = array("h", raw)
        onset = next(i / 48000 for i in range(0, 48000, 240) if sum(v * v for v in a[i:i + 240]) / 240 > 1000000)
        check("timeline measured 1x beep onset within 25ms", abs(onset - .5) <= .025 + 1e-9)
        print(f"timeline unity onset={onset:.3f}, error_ms={abs(onset - .5) * 1000:.3f}")
        gapped = make([{"id": "a", "src_start": 2, "src_end": 2.5, "gap": .2}, {"id": "b", "src_start": 0, "src_end": .5, "gap": .3}], magnet=False)
        render_clip(source, info, {"start": 0, "end": 6, "timeline": gapped}, [], root / "gap.mp4", mode="center", size=(160, 96), captions=False)
        pixel = subprocess.check_output([find_ffmpeg(), "-v", "error", "-i", str(root / "gap.mp4"), "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], creationflags=CREATE_NO_WINDOW)
        check("timeline gap black and duration measured", max(pixel) < 5 and abs(probe(root / "gap.mp4").duration - 1.5) < 1 / 30)
        detached = copy.deepcopy(unity)
        for s in detached["segments"]:
            s["mute"] = True
        detached["audio"] = [{"id": "detached", "track_id": "trk_audio_1", "src_start": 0, "src_end": 1, "tl_start": .5, "speed": 1, "volume": .5}]
        captured = []
        def capture_graph(*args, **kwargs):
            captured.append((args[4], kwargs))
        branding = {"intro": {"enabled": True, "path": str(source)}}
        pip = {"id": "pip123", "kind": "video", "path": str(source), "start": .1, "end": .4, "src_in": 0, "volume": 1, "mute": False, "x": .5, "y": .5, "w": .2, "opacity": 1}
        with patch.object(reframe, "render", side_effect=capture_graph):
            render_clip(source, info, {"start": 0, "end": 6, "timeline": detached, "overlays": [pip]}, [], root / "mix.mp4", mode="center", size=(160, 96), captions=False, branding=branding)
        graph, options = captured[-1]
        check("timeline run branding overlay detached input order", len(options["extra_inputs"]) == 5 and "[3:v]" in graph and "[4:v]" in graph and "[5:a]" in graph)
        check("timeline linked mute and detached mix", "atempo=1,volume=0," in graph and "adelay=500|500" in graph and "normalize=0:duration=first[dtla]" in graph)
        render_clip(source, info, {"start": 0, "end": 6, "timeline": detached}, [], root / "detach.mp4", mode="center", size=(160, 96), captions=False)
        check("timeline detached real duration", abs(probe(root / "detach.mp4").duration - 4) < 1 / 30)
        detached["tracks"][-1]["muted"] = True
        with patch.object(reframe, "render", side_effect=capture_graph):
            render_clip(source, info, {"start": 0, "end": 6, "timeline": detached}, [], root / "muted.mp4", mode="center", size=(160, 96), captions=False)
        check("timeline detached muted track omits input", len(captured[-1][1]["extra_inputs"]) == 2)
        with patch.object(reframe, "render", side_effect=capture_graph):
            render_clip(source, info, {"start": 0, "end": 6, "timeline": edited}, [], root / "plain.mp4", mode="source", captions=False)
        check("timeline plain ignores timeline", not captured[-1][1]["extra_inputs"] and "[tlv]" not in captured[-1][0])
        try:
            render_clip(source, info, {"start": 0, "end": 6, "timeline": edited, "splits": [1]}, [], root / "bad.mp4", captions=False)
        except ValueError as error:
            check("timeline render rejects legacy edits", str(error) == "timeline replaces cuts and splits")
        else:
            check("timeline render rejects legacy edits", False)
        silent = root / "silent.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-i", str(source), "-an", "-c:v", "copy", str(silent)], check=True, creationflags=CREATE_NO_WINDOW)
        render_clip(silent, info, {"start": 0, "end": 6, "timeline": edited}, [], root / "silent-render.mp4", mode="center", size=(160, 96), captions=False, branding={"intro": {"enabled": True, "path": str(silent)}})
        check("timeline no-source-audio joins branding silence", has_audio(root / "silent-render.mp4") and abs(probe(root / "silent-render.mp4").duration - 10.7) < 1 / 30)
        for effect in ("slow_zoom", "shake", "flash", "vivid"):
            effect_tl = make([{"id": "s", "src_start": 0, "src_end": .4, "effect": effect}])
            render_clip(source, info, {"start": 0, "end": 6, "timeline": effect_tl}, [], root / (effect + ".mp4"), mode="center", size=(160, 96), captions=False)
            check("timeline real effect " + effect, probe(root / (effect + ".mp4")).duration >= .39)
        for transition in ("fadewhite", "fadeblack", "slideleft"):
            transition_tl = copy.deepcopy(edited)
            transition_tl["segments"][0]["transition_out"]["type"] = transition
            render_clip(source, info, {"start": 0, "end": 6, "timeline": transition_tl}, [], root / (transition + ".mp4"), mode="center", size=(160, 96), captions=False)
            check("timeline real transition " + transition, abs(probe(root / (transition + ".mp4")).duration - 4.7) <= 1 / 30)
        with patch.object(reframe, "render", side_effect=capture_graph):
            render_clip(source, info, {"start": 0, "end": 6, "timeline": edited}, [], root / "crop.mp4", mode="manual", keyframes=[[0, .1], [6, .9, .5, 2]], size=(96, 160), captions=False)
        check("timeline mixed crop keys remap graph", "[tlv]" in captured[-1][0] and "0.699998" in captured[-1][0])
        tracked_layout = {"panes": [{"src": {"x": 0, "y": 0, "w": .5, "h": 1}, "dst": {"x": 0, "y": 0, "w": 1, "h": 1},
                         "track": {"keys": [{"t": 0, "x": 0, "y": 0, "w": .5, "h": 1}, {"t": 6, "x": .5, "y": 0, "w": .5, "h": 1}]}}]}
        render_clip(source, info, {"start": 0, "end": 6, "timeline": edited}, [], root / "layout.mp4", mode="layout", layout=tracked_layout, size=(96, 160), captions=False)
        check("timeline pane keys remap real render", abs(probe(root / "layout.mp4").duration - 4.7) < 1 / 30)
        # Real HTTP calls only, no app server or browser.
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            created = project.create(source, str(source), name="timeline test")
            pid = created["id"]
            clip = client.post(f"/api/projects/{pid}/clips", json={"start": 0, "end": 6}).json()
            url = f"/api/projects/{pid}/clips/{clip['id']}"
            result = client.patch(url, json={"timeline": edited, "cuts": [], "splits": []})
            check("timeline PATCH persists normalized", result.status_code == 200 and result.json()["timeline"] == edited)
            overlay = {"id": "text123", "kind": "text", "text": "hello", "start": 0, "end": 5}
            check("timeline overlay fit uses retimed length", client.patch(url, json={"overlays": [overlay]}).status_code == 400)
            estimate = client.post(f"/api/projects/{pid}/estimate", json={"clips": [clip["id"]], "export": {"fps": 30}})
            check("timeline estimate retimed length", estimate.status_code == 200 and estimate.json()["total"]["seconds"] == 4.7)
            client.patch(url, json={"words": {"en": words}})
            subtitles = client.post(url + "/subtitles", json={"lang": "en", "fmt": "srt"})
            check("timeline subtitle export retimes and omits source cut", subtitles.status_code == 200 and "gone" not in Path(subtitles.json()["path"]).read_text() and "gamma" in Path(subtitles.json()["path"]).read_text())
            check("timeline API cut conflict", client.patch(url, json={"cuts": [[1, 2]]}).status_code == 400)
            check("timeline API split conflict", client.patch(url, json={"splits": [1]}).status_code == 400)
            check("timeline API unknown key", client.patch(url, json={"timeline": {**edited, "bad": 1}}).status_code == 400)
            check("timeline cutout guard", client.post(url + "/cutout", json={"box": {"x": 0, "y": 0, "w": 1, "h": 1}}).json().get("detail") == "Cutout needs a clip without timeline edits")
            result = client.patch(url, json={"timeline": None})
            check("timeline PATCH null deletes", result.status_code == 200 and "timeline" not in result.json() and "timeline" not in project.load(pid)["clips"][0])


@patch("clipx.gpu.encoder", return_value=None)
def test_timeline_followup(_encoder):
    import hashlib
    import queue
    import copy
    from clipx import timeline as tl, speakers, project, web, reframe
    from clipx.transcribe import parse_srt
    from clipx.captions import flatten_words
    from fastapi.testclient import TestClient
    print("timeline followup")
    source_clip = {"start": 0, "end": 10.35}
    base = tl.from_legacy(source_clip)
    edited = copy.deepcopy(base)
    edited["segments"][0]["effect"] = "vivid"
    clip = {**source_clip, "timeline": edited}
    check("timeline fixed plan fps length", tl.length(clip, 24) == tl.length(clip, 60) == 10.366666666666667)
    tiny = tl.from_legacy({"start": 0, "end": 10, "cuts": [[2, 3], [3.05, 4]]})
    check("timeline migration discards sub100ms pieces", len(tiny["segments"]) == 2)
    many = tl.settings({**base, "segments": [{"id": f"s{i}", "src_start": (i % 6), "src_end": (i % 6) + .5, "effect": "vivid"} for i in range(12)]}, 0, 10.35)
    plan = tl.plan(many, 30)
    remapped = tl.remap_keys([[i * 10.35 / 79, i / 79] for i in range(80)], plan)
    times = {k[0] for k in remapped}
    check("timeline key thinning protects all 24 run edges", len(remapped) <= 80 and all(r["out_start"] in times and (r["out_end"] if i == 11 else r["out_end"] - 1e-6) in times for i, r in enumerate(plan["runs"])))
    imported = parse_srt("1\n00:00:00,000 --> 00:00:01,000\nAlice: hello\n\n2\n00:00:01,000 --> 00:00:02,000\n[Speaker 2] hi\n\n3\n00:00:02,000 --> 00:00:03,000\n- hello\n\n4\n00:00:03,000 --> 00:00:04,000\n- bye")
    labeled = flatten_words(imported)
    detected = speakers.detect(None, {"start": 0, "end": 4}, labeled)
    check("speaker imported prefixes retained as metadata", detected["method"] == "labels" and detected["tracks_needed"] == [1, 2, 3])
    mixed = [{"w": "a", "s": 0, "e": .5, "speaker": "Alice"}, {"w": "b", "s": 1, "e": 1.5, "speaker": 1}]
    check("speaker names do not collide with numeric labels", speakers.detect(None, {"start": 0, "end": 2}, mixed)["speakers"] == [[0, .5, 2], [1, 1.5, 1]])
    from clipx.captions import effective_words
    check("speaker metadata survives manual word edits", effective_words([{**mixed[0], "i": 0}], [{"w": "edit", "s": 0, "e": .5, "i": 0}], [0, 1])[0]["speaker"] == "Alice")
    for name, clip_range, fixture in (
        ("six label cap", {"start": 0, "end": 7}, [{"w": "x", "s": i, "e": i + .5, "speaker": f"name{i}"} for i in range(7)]),
        ("500 span cap", {"start": 0, "end": 501}, [{"w": "x", "s": i, "e": i + .5, "speaker": i % 2 + 1} for i in range(501)]),
        ("30 minute cap", {"start": 0, "end": 1801}, []),
        ("5000 word cap", {"start": 0, "end": 2}, [{"w": "x", "s": 0, "e": 1}] * 5001),
    ):
        try:
            speakers.detect(None, clip_range, fixture)
        except ValueError:
            check("speaker " + name, True)
        else:
            check("speaker " + name, False)
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        video = root / "source.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=24:d=11", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=16000:duration=11", "-c:v", "libx264", "-threads", "1", "-c:a", "aac", str(video)], check=True, creationflags=CREATE_NO_WINDOW)
        info = probe(video)
        overlay = {"id": "txt123", "kind": "text", "text": "fit", "start": 0, "end": tl.length(clip)}
        for fps in (24, 29.97, 60):
            target = root / f"fps{fps}.mp4"
            with patch.object(reframe.export_settings, "source_fps", return_value=fps):
                render_clip(video, info, {**clip, "overlays": [overlay]}, [], target, mode="center", size=(160, 96), captions=False, export={"fps": "source" if fps == 29.97 else fps})
            duration = probe(target).duration
            print(f"timeline export fps={fps}: duration={duration}, plan={tl.length(clip)}")
            check(f"timeline 30fps plan export {fps}", abs(duration - tl.length(clip)) <= 1 / fps + 1e-6)
        gapped = tl.settings({**base, "magnet": False, "segments": [{"id": "a", "src_start": 2, "src_end": 3.13, "speed": .5}, {"id": "b", "src_start": 0, "src_end": 1.27, "speed": .5, "gap": .25}]}, 0, 10.35)
        target = root / "gapped.mp4"
        render_clip(video, info, {**source_clip, "timeline": gapped}, [], target, mode="center", size=(160, 96), captions=False, export={"fps": 30})
        streams = json.loads(subprocess.check_output([str(Path(find_ffmpeg()).with_name("ffprobe.exe")), "-v", "error", "-show_streams", "-of", "json", str(target)], creationflags=CREATE_NO_WINDOW))["streams"]
        v, a = next(s for s in streams if s["codec_type"] == "video"), next(s for s in streams if s["codec_type"] == "audio")
        check("timeline 24fps slow gap exact frame count", int(v["nb_frames"]) == round(tl.plan(gapped, 30)["total"] * 30) and abs(float(v["duration"]) - float(a["duration"])) <= 1 / 30)
        print(f"timeline 24fps slow gap: frames={v['nb_frames']}, video={v['duration']}, audio={a['duration']}")
        adjacent = {"start": 0, "end": 10, "cuts": [[2, 3], [3, 4]]}
        migrated = tl.from_legacy(adjacent)
        targets = []
        for name, c in (("legacy", adjacent), ("migrated", {"start": 0, "end": 10, "timeline": migrated})):
            target = root / (name + ".mp4")
            render_clip(video, info, c, [], target, mode="center", size=(160, 96), captions=False)
            targets.append(target)
        equal = abs(probe(targets[0]).duration - probe(targets[1]).duration) < 1e-9
        for t in (.2, 2.5, 5):
            pixels = [subprocess.check_output([find_ffmpeg(), "-v", "error", "-ss", str(t), "-i", str(target), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], creationflags=CREATE_NO_WINDOW) for target in targets]
            equal = equal and hashlib.sha256(pixels[0]).digest() == hashlib.sha256(pixels[1]).digest()
        check("timeline adjacent migrated cuts frame hashes identical", equal)
        # Static symmetric red target makes zoom animation and centering measurable.
        still = root / "zoom-source.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=160x96:r=30:d=2,drawbox=x=50:y=28:w=60:h=40:c=red:t=fill", "-c:v", "libx264", str(still)], check=True, creationflags=CREATE_NO_WINDOW)
        zoom_tl = tl.from_legacy({"start": 0, "end": 2})
        zoom_tl["segments"][0]["effect"] = "slow_zoom"
        zoom_out = root / "zoom.mp4"
        render_clip(still, probe(still), {"start": 0, "end": 2, "timeline": zoom_tl}, [], zoom_out, mode="center", size=(160, 96), captions=False)
        import numpy as np
        boxes = []
        for t in (.033, 1.9):
            raw = subprocess.check_output([find_ffmpeg(), "-v", "error", "-ss", str(t), "-i", str(zoom_out), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], creationflags=CREATE_NO_WINDOW)
            frame = np.frombuffer(raw, dtype=np.uint8).reshape(96, 160, 3)
            ys, xs = np.where((frame[:, :, 0] > 130) & (frame[:, :, 1] < 60))
            boxes.append((int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())))
        print(f"timeline slow_zoom red bounds: {boxes}")
        check("timeline slow zoom animates centred", boxes[1][2] - boxes[1][0] > boxes[0][2] - boxes[0][0] and abs((boxes[1][0] + boxes[1][2]) / 2 - 79.5) <= 2 and abs((boxes[1][1] + boxes[1][3]) / 2 - 47.5) <= 2)
        words = [{"w": "voice", "s": i + .1, "e": i + .85, "i": i} for i in range(6)]
        for name, expression, count in (("two", "if(lt(mod(t,2),1),120,300)", 2), ("one", "120", 1)):
            audio = root / (name + ".wav")
            # Fundamental plus two harmonics; constant amplitude, alternating pitch per caption block.
            wave = f"0.3*sin(2*PI*({expression})*t)+0.15*sin(4*PI*({expression})*t)+0.08*sin(6*PI*({expression})*t)"
            subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc='{wave}':s=16000:d=6", str(audio)], check=True, creationflags=CREATE_NO_WINDOW)
            result = speakers.detect(audio, {"start": 0, "end": 6}, words, {"max_words": 1})
            check("speaker synthetic " + name, result["method"] == "voice" and len(result["tracks_needed"]) == count)
            if count == 2:
                check("speaker two voices aligned to blocks", result["speakers"] == [[w["s"], w["e"], i % 2 + 1] for i, w in enumerate(words)])
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            p = project.create(video, str(video))
            c = client.post(f"/api/projects/{p['id']}/clips", json={"start": 0, "end": 10}).json()
            url = f"/api/projects/{p['id']}/clips/{c['id']}"
            response = client.patch(url, json={"cuts": [[2, 2.05]]})
            check("user PATCH still rejects 50ms cut", response.status_code == 400)
            folded = tl.from_legacy({"start": 0, "end": 10})
            folded["segments"] = [folded["segments"][0], {**folded["segments"][0], "id": "b", "src_start": 5.05}]
            folded["segments"][0]["src_end"] = 5
            client.patch(url, json={"timeline": folded})
            with patch.object(web, "_submit", return_value={"job": {"kind": "cutout"}}):
                response = client.post(url + "/cutout", json={"box": {"x": 0, "y": 0, "w": 1, "h": 1}})
            check("timeline folded short cut accepted by cutout", response.status_code == 200, response.text)
            transcript = project.project_dir(p["id"]) / "transcript.json"
            transcript.write_text(json.dumps(imported), encoding="utf-8")
            queued = []
            with patch.object(web.pipeline, "_transcript_path", return_value=transcript), patch.object(web, "_submit", side_effect=lambda kind, pid, work: (queued.append((kind, work)) or {"job": {"kind": kind}})):
                before = project.load(p["id"])
                response = client.post(url + "/speakers", json={"lang": "en"})
            check("speaker API queued on main kind", response.status_code == 200 and queued[0][0] == "speakers")
            job = web.Job("speakersqa", "speakers", p["id"])
            jobs = queue.Queue()
            jobs.put((job, queued[0][1]))
            jobs.put(None)
            web._consume(jobs)
            check("speaker job result no clip mutation", job.status == "done" and job.result["method"] == "labels" and job.result["tracks_needed"] == [1, 2, 3] and project.load(p["id"]) == before)


@patch("clipx.gpu.encoder", return_value=None)
def test_timeline_actions(_encoder):
    import copy
    import math
    import re
    import numpy as np
    from fastapi.testclient import TestClient
    from clipx import timeline as tl, project, web, reframe
    fixture = Path(os.environ["TEMP"]) / "opencode" / "m34-actions.json"
    if not fixture.is_file():
        raise AssertionError("m34-actions.json missing")
    data = json.loads(fixture.read_text(encoding="utf-8-sig"))
    cases = data["cases"] if isinstance(data, dict) else data
    check("shared actions six cases", len(cases) == 6)

    def seconds(value):
        h, m, s = map(float, value.split(":"))
        return h * 3600 + m * 60 + s

    palette = [(220, 30, 30), (30, 210, 30), (30, 30, 220), (210, 210, 30), (210, 30, 210), (30, 210, 210)]
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        source = root / "actions-source.mp4"
        duration = math.ceil(max(c["clip"]["end"] for c in cases)) + 1
        colors = ",".join(f"drawbox=x=0:y=0:w=iw:h=ih:c=0x{r:02x}{g:02x}{b:02x}:t=fill:enable='gte(t,{i})*lt(t,{i + 1})'" for i in range(duration) for r, g, b in [palette[i % len(palette)]])
        subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s=160x96:r=30:d={duration},{colors}",
                        "-f", "lavfi", "-i", f"aevalsrc='0.4*sin(2*PI*880*t)*between(mod(t,1),0.5,0.58)':s=48000:d={duration}",
                        "-c:v", "libx264", "-threads", "1", "-c:a", "aac", str(source)], check=True, creationflags=CREATE_NO_WINDOW)
        info = probe(source)
        with patch.object(project, "PROJECTS_DIR", root / "projects"), TestClient(web.app, base_url="http://127.0.0.1") as client:
            p = project.create(source, str(source))
            for number, case in enumerate(cases):
                name, clip = case["name"], copy.deepcopy(case["clip"])
                created = client.post(f"/api/projects/{p['id']}/clips", json={"start": clip["start"], "end": clip["end"]})
                check(name + " create", created.status_code == 200, created.text)
                url = f"/api/projects/{p['id']}/clips/{created.json()['id']}"
                response = client.patch(url, json={k: clip[k] for k in ("timeline", "cuts", "splits") if k in clip})
                check(name + " PATCH validation", response.status_code == 200, response.text)
                timeline = response.json()["timeline"]
                clip["timeline"] = timeline
                plan = tl.plan(timeline, tl.PLAN_FPS)
                check(name + " preview total", abs(plan["total"] - case["plan_total"]) < 1e-8)
                for sample in case["samples"]:
                    actual = tl.out_to_src(plan, sample["out"])
                    owner = next((r for r in reversed(plan["runs"]) if r["out_start"] <= sample["out"] < r["out_end"]), None)
                    segment = timeline["segments"][owner["i"]] if owner else None
                    check(name + " preview source", actual is None if sample["src"] is None else actual is not None and abs(actual - sample["src"]) < 1e-7)
                    check(name + " preview segment/rate/effect/gap", sample["gap"] == (actual is None) and sample["segment"] == (segment["id"] if segment else None)
                          and (segment is None or sample["rate"] == segment["speed"] and sample["effect"] == segment["effect"]))
                target, ass = root / f"action{number}.mp4", []
                real_ass = reframe.build_ass

                def capture_ass(*args, **kwargs):
                    result = real_ass(*args, **kwargs)
                    ass.append(args[1].read_text(encoding="utf-8"))
                    return result

                words = clip.get("words") or []
                if isinstance(words, dict):
                    words = words.get("en", next(iter(words.values()), []))
                with patch.object(reframe, "build_ass", side_effect=capture_ass):
                    render_clip(source, info, clip, words, target, mode="center", size=(160, 96), style=case.get("style", clip.get("style")), export={"fps": 30})
                dialogues = []
                for line in "\n".join(ass).splitlines():
                    if line.startswith("Dialogue: "):
                        fields = line[len("Dialogue: "):].split(",", 9)
                        dialogues.append({"text": re.sub(r"\{[^}]*\}", "", fields[9]).replace(r"\N", " "),
                                          "start": seconds(fields[1]), "end": seconds(fields[2]), "layer": int(fields[0]), "raw": fields[9]})
                check(name + " caption event count (muted absent)", len(dialogues) == len(case["captions"]), str(dialogues))
                for event in case["captions"]:
                    matches = [d for d in dialogues if d["text"] == event["text"] and d["layer"] == event["layer"]
                               and abs(d["start"] - event["start"]) <= 1 / 30 + 1e-6 and abs(d["end"] - event["end"]) <= 1 / 30 + 1e-6]
                    color = event["color"]
                    if color:
                        rgb = color.lstrip("#").upper()
                        bgr = "&H" + rgb[4:6] + rgb[2:4] + rgb[0:2] + "&"
                        matches = [d for d in matches if bgr in d["raw"].upper()]
                    check(name + " caption text/time/layer/color", bool(matches), str(event))
                check(name + " render duration", abs(probe(target).duration - plan["total"]) <= 1 / 30 + 1e-6)
                # Flat source colours survive scale/zoom/vivid. Avoid transitions and source-colour boundaries.
                eligible = []
                for sample in case["samples"]:
                    out = sample["out"]
                    overlap = sum(r["out_start"] <= out < r["out_end"] for r in plan["runs"]) > 1
                    if sample["src"] is None or not overlap and .12 < sample["src"] % 1 < .88 and sample["effect"] != "flash":
                        eligible.append(sample)
                check(name + " three clean source/gap probes", len(eligible) >= 3)
                selected = [eligible[round(i * (len(eligible) - 1) / 2)] for i in range(3)]
                selected += [s for s in case["samples"] if s["gap"] and s not in selected]
                for sample in selected:
                    raw = subprocess.check_output([find_ffmpeg(), "-v", "error", "-ss", str(sample["out"]), "-i", str(target), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], creationflags=CREATE_NO_WINDOW)
                    frame = np.frombuffer(raw, dtype=np.uint8).reshape(96, 160, 3)
                    pixel = np.median(frame[5:20, 5:20], axis=(0, 1))
                    if sample["gap"]:
                        check(name + " rendered gap black", float(pixel.max()) < 8)
                    else:
                        nearest = int(np.argmin(((np.array(palette) - pixel) ** 2).sum(axis=1)))
                        check(name + " rendered source colour", nearest == int(sample["src"]) % len(palette), str((sample, pixel)))
                muted = {t["id"] for t in timeline["tracks"] if t["muted"]}
                windows = [{"id": a["id"], "out_start": a["tl_start"], "out_end": min(plan["total"], a["tl_start"] + (a["src_end"] - a["src_start"]) / a["speed"]), "src_start": a["src_start"]}
                           for a in timeline["audio"] if a["track_id"] not in muted]
                check(name + " detached preview windows", len(windows) == len(case["audio"]) and all(
                    w["id"] == e["id"] and all(abs(w[k] - e[k]) < 1e-6 for k in ("out_start", "out_end", "src_start"))
                    for w, e in zip(windows, case["audio"])), str((windows, case["audio"])))
                if windows:
                    raw = subprocess.check_output([find_ffmpeg(), "-v", "error", "-i", str(target), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], creationflags=CREATE_NO_WINDOW)
                    pcm = np.frombuffer(raw, dtype=np.float32)
                    blocks = np.sqrt(np.mean(pcm[:len(pcm) // 80 * 80].reshape(-1, 80) ** 2, axis=1))
                    active = blocks > .025
                    onsets = np.where(active & ~np.r_[False, active[:-1]])[0] * .005
                    expected = []
                    for a in timeline["audio"]:
                        if a["track_id"] in muted or a["volume"] == 0:
                            continue
                        for second in range(math.floor(a["src_start"]), math.ceil(a["src_end"])):
                            beep = second + .5
                            if a["src_start"] <= beep < a["src_end"]:
                                at = a["tl_start"] + (beep - a["src_start"]) / a["speed"]
                                if at < plan["total"] - .08:
                                    expected.append(at)
                    check(name + " detached beep probes exist", bool(expected))
                    check(name + " detached beeps within 50ms", all(len(onsets) and float(np.min(abs(onsets - t))) <= .050 + 1e-9 for t in expected), str((expected, onsets)))
                    if all(s["mute"] for s in timeline["segments"]):
                        check(name + " no duplicate linked audio", len(onsets) == len(expected), str((expected, onsets)))


def test_whisper_models():
    import io
    from fastapi.testclient import TestClient
    from clipx import config, transcribe, web
    print("Whisper model selection & custom HuggingFace")
    check("whisper preset count", set(transcribe.WHISPER_PRESETS) == {"low", "medium", "best"})
    check("whisper low preset", transcribe.parse_whisper_source("low") == "small")
    check("whisper medium preset", transcribe.parse_whisper_source("medium") == "Zoont/faster-whisper-large-v3-turbo-int8-ct2")
    check("whisper best preset", transcribe.parse_whisper_source("best") == "deepdml/faster-whisper-large-v3-turbo-ct2")
    check("whisper presets multilingual", all(p["multilingual"] for p in transcribe.WHISPER_PRESETS.values()))
    check("whisper url tree/main parsed",
          transcribe.parse_whisper_source("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/tree/main") == "deepdml/faster-whisper-large-v3-turbo-ct2")
    check("whisper hf.co parsed", transcribe.parse_whisper_source("hf.co/Systran/faster-whisper-medium.git") == "Systran/faster-whisper-medium")
    for bad in ("", "https://example.com/a/b", "https://huggingface.co/onlyowner", "bad\nline", "not a repo!!"):
        threw = False
        try:
            transcribe.parse_whisper_source(bad)
        except ValueError:
            threw = True
        check(f"whisper rejects {bad[:24]!r}", threw)

    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        hub_cache = root / "hf" / "hub"
        snap = hub_cache / "models--Zoont--faster-whisper-large-v3-turbo-int8-ct2" / "snapshots" / "rev1"
        snap.mkdir(parents=True, exist_ok=True)
        (snap / "model.bin").write_bytes(b"ct2" * 1000)
        env_file = root / ".env"
        env_file.write_text("WHISPER_MODEL=small\n", encoding="utf-8")

        class _FakeResp:
            def __init__(self, payload):
                self._raw = json.dumps(payload).encode("utf-8")
            def read(self):
                return self._raw
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False

        def fake_urlopen(req, timeout=12):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if "openai/whisper-large-v3-turbo" in url:
                return _FakeResp({"id": "openai/whisper-large-v3-turbo", "lastModified": "2026-01-01T00:00:00Z",
                                  "siblings": [{"rfilename": "model.safetensors", "size": 1_600_000_000}]})
            return _FakeResp({"id": "deepdml/faster-whisper-large-v3-turbo-ct2", "lastModified": "2026-02-22T00:00:00Z",
                              "siblings": [{"rfilename": "model.bin", "size": 1_620_000_000}, {"rfilename": "config.json", "size": 2000}]})

        orig_hub = os.environ.get("HF_HUB_CACHE")
        os.environ["HF_HUB_CACHE"] = str(hub_cache)
        try:
            def fake_load_settings():
                env_vals = dict(line.split("=", 1) for line in env_file.read_text(encoding="utf-8").splitlines() if "=" in line)
                return config.Settings(whisper_model=env_vals.get("WHISPER_MODEL", "small"),
                                       whisper_dir=env_vals.get("WHISPER_DIR", ""))

            def fake_save_env(updates):
                cur = dict(line.split("=", 1) for line in env_file.read_text(encoding="utf-8").splitlines() if "=" in line)
                cur.update(updates)
                env_file.write_text("\n".join(f"{k}={v}" for k, v in cur.items()) + "\n", encoding="utf-8")

            with patch.object(config, "ENV_FILE", env_file), \
                 patch.object(web, "load_settings", side_effect=fake_load_settings), \
                 patch.object(web, "save_env", side_effect=fake_save_env), \
                 patch("urllib.request.urlopen", side_effect=fake_urlopen), \
                 TestClient(web.app, base_url="http://127.0.0.1") as client:
                st = client.get("/api/whisper/models").json()
                med = next(p for p in st["presets"] if p["id"] == "medium")
                check("whisper medium cache detected", med["installed"] is True and st["active_tier"] == "low")
                bad_ins = client.post("/api/whisper/inspect", json={"source": "https://huggingface.co/openai/whisper-large-v3-turbo/tree/main"}).json()
                check("whisper pytorch repo flagged with suggestion", not bad_ins["compatible"] and bad_ins["suggested_repo"] == "deepdml/faster-whisper-large-v3-turbo-ct2")
                ok_ins = client.post("/api/whisper/inspect", json={"source": "https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/tree/main"}).json()
                check("whisper ct2 repo compatible", ok_ins["compatible"] and ok_ins["size_mb"] > 1000)
                check("whisper select rejects raw pytorch", client.post("/api/whisper/select", json={"source": "https://huggingface.co/openai/whisper-large-v3-turbo/tree/main"}).status_code == 400)
                sel = client.post("/api/whisper/select", json={"source": "medium"})
                check("whisper select medium ok", sel.status_code == 200 and sel.json()["config"]["whisper_model"] == "Zoont/faster-whisper-large-v3-turbo-int8-ct2")
                dl_bad = client.post("/api/whisper/download", json={"source": "bad\nurl"})
                check("whisper download rejects invalid url", dl_bad.status_code == 400)
                dl_res = client.post("/api/whisper/delete", json={"source": "medium"})
                check("whisper delete resets active to small", dl_res.status_code == 200 and dl_res.json()["removed"] and dl_res.json()["config"]["whisper_model"] == "small")

                custom_store = root / "D_drive_models"
                check("whisper dir rejects relative", client.post("/api/whisper/dir", json={"whisper_dir": "relative\\path"}).status_code == 400)
                set_dir = client.post("/api/whisper/dir", json={"whisper_dir": str(custom_store)})
                check("whisper dir creates and saves folder", set_dir.status_code == 200 and custom_store.is_dir() and set_dir.json()["config"]["whisper_dir"] == str(custom_store))
                best_snap = custom_store / "models--deepdml--faster-whisper-large-v3-turbo-ct2" / "snapshots" / "rev2"
                best_snap.mkdir(parents=True, exist_ok=True)
                (best_snap / "model.bin").write_bytes(b"ct2" * 500)
                st_custom = client.get("/api/whisper/models").json()
                best_row = next(p for p in st_custom["presets"] if p["id"] == "best")
                check("whisper custom dir cache detected", best_row["installed"] is True and st_custom["effective_cache_dir"] == str(custom_store))
                clr_dir = client.post("/api/whisper/dir", json={"whisper_dir": ""})
                check("whisper dir clears back to default", clr_dir.status_code == 200 and clr_dir.json()["config"]["whisper_dir"] == "")
        finally:
            if orig_hub is None:
                os.environ.pop("HF_HUB_CACHE", None)
            else:
                os.environ["HF_HUB_CACHE"] = orig_hub


def test_updater_portable():
    import http.server
    import threading
    import time
    import zipfile
    from clipx import desktop, updater
    print("Portable auto-updater & robocopy job breakaway")
    check("updater default repo is public", updater.DEFAULT_REPO == "zhapers/Cliepp")

    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        app_dir = root / "Cliepp-Portable"
        data_dir = app_dir / "data"
        internal_dir = app_dir / "_internal"
        data_dir.mkdir(parents=True)
        internal_dir.mkdir(parents=True)
        (app_dir / "portable.txt").write_text("portable", encoding="utf-8")
        (app_dir / "Cliepp.exe").write_bytes(b"old-exe")
        (app_dir / ".env").write_text("LLM_API_KEY=keep-me\n", encoding="utf-8")
        (internal_dir / "ver.txt").write_text("0.1.0", encoding="utf-8")
        (internal_dir / "obsolete_old.txt").write_text("stale", encoding="utf-8")
        (data_dir / "project.json").write_text('{"id":"keep"}', encoding="utf-8")
        (data_dir / "updater.json").write_text(json.dumps({"repo": "zhapers/Cliepp-Python", "token": "", "auto_update": True}), encoding="utf-8")

        # Build realistic mock portable release zip (v9.9.9)
        zip_file = root / "Cliepp-Portable-win64.zip"
        with zipfile.ZipFile(zip_file, "w") as zf:
            zf.writestr("Cliepp-Portable/Cliepp.exe", b"new-exe")
            zf.writestr("Cliepp-Portable/_internal/ver.txt", "9.9.9")
            zf.writestr("Cliepp-Portable/_internal/extra.txt", "new-file")
            zf.writestr("Cliepp-Portable/data/.env.example", "NEW_SHOULD_NOT_OVERWRITE=1")

        zip_bytes = zip_file.read_bytes()

        # Prebuild incremental patch archive (v10.0.0) for the patch-apply test below
        patch_zip = root / "Cliepp-Update-win64.zip"
        with zipfile.ZipFile(patch_zip, "w") as zf:
            zf.writestr("Cliepp-Portable/Cliepp.exe", b"patched-exe")
            zf.writestr("Cliepp-Portable/runtime-hash.txt", "abc123")
            zf.writestr("Cliepp-Portable/_internal/clipx/patched.txt", "ok")
            zf.writestr("Cliepp-Portable/_internal/clipx/static/index.html", "v10")
        patch_bytes = patch_zip.read_bytes()
        manifest_bytes = json.dumps({
            "version": "10.0.0",
            "runtime_hash": "abc123",
            "full_asset": "Cliepp-Portable-win64.zip",
            "full_size": len(zip_bytes),
            "update_asset": "Cliepp-Update-win64.zip",
            "update_size": len(patch_bytes),
        }).encode("utf-8")
        state = {"mode": "full"}

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path.endswith("/releases/latest"):
                    if state["mode"] == "patch":
                        payload = json.dumps({
                            "tag_name": "v10.0.0",
                            "name": "Cliepp Portable v10.0.0",
                            "body": "Patch release",
                            "assets": [
                                {"name": "Cliepp-Portable-win64.zip", "size": len(zip_bytes),
                                 "browser_download_url": f"http://127.0.0.1:{self.server.server_address[1]}/Cliepp-Portable-win64.zip"},
                                {"name": "Cliepp-Update-win64.zip", "size": len(patch_bytes),
                                 "browser_download_url": f"http://127.0.0.1:{self.server.server_address[1]}/Cliepp-Update-win64.zip"},
                                {"name": "update-manifest.json", "size": len(manifest_bytes),
                                 "browser_download_url": f"http://127.0.0.1:{self.server.server_address[1]}/update-manifest.json"},
                            ],
                        }).encode("utf-8")
                    else:
                        payload = json.dumps({
                            "tag_name": "v9.9.9",
                            "name": "Cliepp Portable v9.9.9",
                            "body": "Test release",
                            "assets": [{"name": "Cliepp-Portable-win64.zip", "size": len(zip_bytes),
                                        "browser_download_url": f"http://127.0.0.1:{self.server.server_address[1]}/Cliepp-Portable-win64.zip"}],
                        }).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(payload)
                elif self.path == "/Cliepp-Portable-win64.zip":
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(zip_bytes)))
                    self.end_headers()
                    self.wfile.write(zip_bytes)
                elif self.path == "/Cliepp-Update-win64.zip":
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(patch_bytes)))
                    self.end_headers()
                    self.wfile.write(patch_bytes)
                elif self.path == "/update-manifest.json":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(manifest_bytes)))
                    self.end_headers()
                    self.wfile.write(manifest_bytes)
                else:
                    self.send_response(404)
                    self.end_headers()
            def log_message(self, *args):
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
        srv_thread.start()
        try:
            def local_gh_get(url, token="", timeout=8):
                with urllib.request.urlopen(f"http://127.0.0.1:{srv.server_address[1]}/releases/latest", timeout=5) as r:
                    return json.loads(r.read().decode())

            with patch.object(updater, "APP_DIR", data_dir), \
                 patch.object(updater, "_gh_get_json", side_effect=local_gh_get):
                prefs = updater._raw_prefs()
                check("updater migrates legacy private repo without token", prefs["repo"] == "zhapers/Cliepp" and prefs["auto_update"] is True)
                dl = updater.download_update()
                check("updater downloads and stages v9.9.9", dl["updated"] and dl["staged"] and dl["version"] == "9.9.9")
                st = updater.status()
                check("updater status shows staged v9.9.9", st["staged"] and st["staged_version"] == "9.9.9")

                # Spawn child process inside Windows Job Object (KILL_ON_JOB_CLOSE) and verify
                # apply_staged_update's powershell breaks away cleanly, mirrors _internal before Cliepp.exe, and preserves data/.
                helper = (
                    "import clipx.desktop as d, clipx.updater as u, pathlib, sys; "
                    f"u.APP_DIR = pathlib.Path({str(data_dir)!r}); "
                    "u.is_frozen = lambda: True; "
                    f"u.sys.executable = {str(app_dir / 'Cliepp.exe')!r}; "
                    "d._contain_children(); "
                    "res = u.apply_staged_update(relaunch=False); "
                    "print(res['restarting'], flush=True); "
                    "import time; time.sleep(5)"
                )
                proc = subprocess.run([sys.executable, "-c", helper], capture_output=True, text=True, timeout=15)
                check("updater child job process exited cleanly", proc.returncode == 0 and "True" in proc.stdout, proc.stderr)

                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and (updater._staged_path().exists() or (internal_dir / "ver.txt").read_text(encoding="utf-8") != "9.9.9"):
                    time.sleep(0.15)
                check("updater mirrors new _internal files and purges obsolete", (internal_dir / "ver.txt").read_text(encoding="utf-8") == "9.9.9" and (internal_dir / "extra.txt").read_text(encoding="utf-8") == "new-file" and not (internal_dir / "obsolete_old.txt").exists())
                check("updater preserves data/ .env and portable.txt", (data_dir / "project.json").read_text(encoding="utf-8") == '{"id":"keep"}' and (app_dir / ".env").read_text(encoding="utf-8") == "LLM_API_KEY=keep-me\n" and (app_dir / "portable.txt").exists())
                check("updater cleans staged marker", not updater._staged_path().exists())

            # Incremental patch selection, full fallback on mismatched hash, and end-to-end atomic patch apply
            ffmpeg_dir = internal_dir / "ffmpeg"
            ffmpeg_dir.mkdir(parents=True, exist_ok=True)
            (ffmpeg_dir / "ffmpeg.exe").write_bytes(b"keep-ffmpeg")
            clipx_static = internal_dir / "clipx" / "static"
            clipx_static.mkdir(parents=True, exist_ok=True)
            (internal_dir / "clipx" / "old_ui.js").write_text("old", encoding="utf-8")
            (clipx_static / "index.html").write_text("v1", encoding="utf-8")
            (app_dir / "runtime-hash.txt").write_text("abc123", encoding="utf-8")
            orig_exe = sys.executable
            state["mode"] = "patch"
            with patch.object(updater, "APP_DIR", data_dir), \
                 patch.object(updater, "is_frozen", return_value=True), \
                 patch.object(updater.sys, "executable", str(app_dir / "Cliepp.exe")), \
                 patch.object(updater, "_gh_get_json", side_effect=local_gh_get):
                (app_dir / "runtime-hash.txt").write_text("different-hash", encoding="utf-8")
                info_full = updater.check_update()
                check("updater falls back to full zip on mismatched runtime_hash", info_full["update_kind"] == "full" and info_full["asset_name"] == "Cliepp-Portable-win64.zip")

                (app_dir / "runtime-hash.txt").write_text("abc123", encoding="utf-8")
                info_patch = updater.check_update()
                check("updater picks Cliepp-Update-win64.zip on matching runtime_hash", info_patch["update_kind"] == "patch" and info_patch["asset_name"] == "Cliepp-Update-win64.zip")
                dl_patch = updater.download_update()
                check("updater downloads and stages patch v10.0.0", dl_patch["updated"] and dl_patch["staged"] and dl_patch["version"] == "10.0.0")

                proc2 = subprocess.run([orig_exe, "-c", helper], capture_output=True, text=True, timeout=15)
                check("updater patch child job exited cleanly", proc2.returncode == 0 and "True" in proc2.stdout, proc2.stderr)
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and (updater._staged_path().exists() or (clipx_static / "index.html").read_text(encoding="utf-8") != "v10"):
                    time.sleep(0.15)
                check("updater patch mirrors _internal/clipx & updates Cliepp.exe atomically",
                      (app_dir / "Cliepp.exe").read_bytes() == b"patched-exe"
                      and (clipx_static / "index.html").read_text(encoding="utf-8") == "v10"
                      and (internal_dir / "clipx" / "patched.txt").read_text(encoding="utf-8") == "ok"
                      and not (internal_dir / "clipx" / "old_ui.js").exists())
                check("updater patch preserves _internal/ffmpeg and data/",
                      (ffmpeg_dir / "ffmpeg.exe").read_bytes() == b"keep-ffmpeg"
                      and (data_dir / "project.json").read_text(encoding="utf-8") == '{"id":"keep"}'
                      and (app_dir / "portable.txt").exists()
                      and not updater._staged_path().exists())
        finally:
            srv.shutdown()
            srv.server_close()

    import numpy as np
    from clipx import background
    rgb = np.zeros((40, 60, 3), dtype=np.uint8)
    resized_rgb = background._resize_rgb(rgb, (32, 32))
    mask = np.linspace(-0.2, 1.4, 24, dtype=np.float32).reshape(4, 6)
    resized_mask = background._resize_mask(mask, (60, 40))
    check("background Pillow resize preserves shape and bounds", resized_rgb.shape == (32, 32, 3) and resized_rgb.dtype == np.float32 and resized_mask.shape == (40, 60) and float(resized_mask.min()) >= 0.0 and float(resized_mask.max()) <= 1.0)


def test_win10_compat():
    from clipx import cli, desktop
    print("Windows 10 compatibility checks")
    if os.name == "nt":
        check("webview2 detected on host", desktop.has_webview2_runtime() is True)
    with tempfile.TemporaryDirectory() as directory:
        env_dir = Path(directory)
        with patch.dict(os.environ, {"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER": str(env_dir)}):
            check("webview2 accepts env dir", desktop.has_webview2_runtime() is True)
    with patch.object(desktop, "has_webview2_runtime", return_value=False), \
         patch("ctypes.WinDLL") as windll:
        windll.return_value.MessageBoxW.return_value = 7  # IDNO
        check("desktop main returns 1 cleanly when webview2 missing", desktop.main() == 1)
    root_cfg = Path(__file__).resolve().parent / "Cliepp.exe.config"
    check("Cliepp.exe.config exists beside spec for MOTW Zone.Identifier", root_cfg.is_file() and "loadFromRemoteSources" in root_cfg.read_text(encoding="utf-8"))


def test_editor_prefs():
    from clipx import config, web
    from fastapi.testclient import TestClient
    print("Editor preferences (Auto-Save & Undo limit) checks")
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        with patch.object(config, "APP_DIR", tmp), patch.object(web, "APP_DIR", tmp):
            check("default editor prefs", config.load_editor_prefs() == {
                "autosave_enabled": True, "autosave_mode": "changes",
                "autosave_changes": 1, "autosave_minutes": 2, "undo_limit": 100,
            })
            with TestClient(web.app, base_url="http://127.0.0.1") as client:
                r = client.get("/api/config")
                check("config exposes editor prefs", r.status_code == 200 and r.json()["editor"]["undo_limit"] == 100)
                r = client.put("/api/settings/editor", json={
                    "autosave_enabled": False, "autosave_mode": "interval",
                    "autosave_minutes": 5, "undo_limit": 250,
                })
                check("update editor prefs >100 undo", r.status_code == 200 and r.json()["editor"]["undo_limit"] == 250 and r.json()["editor"]["autosave_enabled"] is False)
                r = client.put("/api/settings/editor", json={"undo_limit": 40, "autosave_mode": "changes", "autosave_changes": 8})
                check("update editor prefs <100 undo", r.status_code == 200 and r.json()["editor"]["undo_limit"] == 40 and r.json()["editor"]["autosave_changes"] == 8)
                check("reject out-of-range undo_limit", client.put("/api/settings/editor", json={"undo_limit": 5}).status_code == 400)
                check("reject invalid autosave_mode", client.put("/api/settings/editor", json={"autosave_mode": "hourly"}).status_code == 400)


def test_sfx_and_animations() -> None:
    print("sfx library & extended animations")
    import wave
    import numpy as np
    from fastapi.testclient import TestClient
    from clipx.web import app
    from clipx.sfx import SFX_CATALOG, ensure_sfx
    from clipx.config import BRANDING_DEFAULTS, validate_branding
    from clipx.captions import DEFAULT_STYLE, _style

    check("15 builtin SFX defined", len(SFX_CATALOG) == 15)
    for item in SFX_CATALOG:
        wav_path = ensure_sfx(item["id"])
        check(f"sfx wav exists {item['id']}", wav_path.is_file())
        with wave.open(str(wav_path), "rb") as wf:
            check(f"sfx stereo 48k {item['id']}", wf.getnchannels() == 2 and wf.getframerate() == 48000 and wf.getsampwidth() == 2)
            raw = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2").astype(np.float64) / 32767.0
        peak = float(np.max(np.abs(raw))) if raw.size else 0.0
        rms = float(np.sqrt(np.mean(raw ** 2))) if raw.size else 0.0
        check(f"sfx headroom {item['id']}", 0.2 <= peak <= 0.892 and rms > 0.02, f"peak={peak:.3f}, rms={rms:.3f}")

    with TestClient(app, base_url="http://127.0.0.1") as client:
        res = client.get("/api/sfx/library")
        check("GET /api/sfx/library 200", res.status_code == 200 and len(res.json().get("sfx", [])) == 15)
        wav_res = client.get("/api/sfx/builtin/whoosh_fast")
        check("GET /api/sfx/builtin/whoosh_fast 200", wav_res.status_code == 200 and wav_res.headers.get("content-type", "").startswith("audio/wav"))
        check("GET /api/sfx/builtin/missing 404", client.get("/api/sfx/builtin/missing_sfx").status_code == 404)

    words = [{"w": "Tes", "s": 0, "e": 0.4, "i": 0}, {"w": "Animasi", "s": 0.45, "e": 0.9, "i": 1}]
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "anim.ass"
        for anim in ("none", "pop", "bounce", "slam", "fade", "rise", "zoom", "slide_left", "slide_right", "blur_in", "shake", "glow_pulse", "type", "typewriter"):
            style = {**DEFAULT_STYLE, "animation": anim}
            check(f"caption anim {anim}", bool(_style(style)))
            count = build_ass(words, path, 0, 1.5, style=style, size=(180, 320))
            check(f"caption anim ASS events {anim}", count > 0 and path.read_text().strip() != "")
        for hanim in ("none", "slam", "bounce", "pop", "slide_up", "slide_down", "blur_in", "shake"):
            hook_style = {**BRANDING_DEFAULTS["hook"], "enabled": True, "animation": hanim}
            validate_branding({"hook": hook_style})
            count = build_ass([], path, 0, 2.0, hook="Judul Viral", hook_style=hook_style, size=(180, 320))
            check(f"hook anim ASS {hanim}", count > 0 and ",Hook," in path.read_text())


def test_storage_architecture() -> None:
    import hashlib
    from fastapi.testclient import TestClient
    from clipx import background, config, project, sfx, storage, web
    print("Storage architecture, cleanup & migration")
    with tempfile.TemporaryDirectory(prefix="clipx-storage-") as folder:
        root = Path(folder)
        cfg_dir = root / "config"
        cfg_dir.mkdir(parents=True)
        custom_data = root / "DriveD" / "ClieppData"
        exports_dir = root / "DriveD" / "Exports"
        orig_out_env = os.environ.get("CLIPX_OUTPUT_DIR")
        orig_data_env = os.environ.get("CLIPX_DATA_DIR")
        os.environ.pop("CLIPX_DATA_DIR", None)
        try:
            with patch.object(config, "APP_DIR", cfg_dir), \
                 patch.object(config, "ENV_FILE", cfg_dir / ".env"), \
                 patch.object(web, "APP_DIR", cfg_dir), \
                 patch.object(background, "APP_DIR", cfg_dir), \
                 TestClient(web.app, base_url="http://127.0.0.1") as client:
                st0 = client.get("/api/storage")
                check("storage GET 200", st0.status_code == 200)
                body0 = st0.json()
                check("storage folders roles present",
                      body0["folders"]["config"]["persistence"] == "config"
                      and body0["folders"]["projects"]["persistence"] == "permanent"
                      and body0["folders"]["cache"]["persistence"] == "cache"
                      and body0["folders"]["temp"]["persistence"] == "temp"
                      and body0["folders"]["cache"]["cleanable"] is True
                      and body0["folders"]["temp"]["cleanable"] is True
                      and body0["folders"]["projects"]["cleanable"] is False)

                # Reject invalid paths & unsafe overlap
                check("storage rejects relative path",
                      client.put("/api/storage", json={"data_dir": "relative\\dir"}).status_code == 400)
                drive_root = "C:\\" if os.name == "nt" else "/"
                check("storage rejects filesystem root",
                      client.put("/api/storage", json={"data_dir": drive_root}).status_code == 400)
                if os.name == "nt":
                    check("storage rejects Windows system folder",
                          client.put("/api/storage", json={"data_dir": r"C:\Windows\Cliepp"}).status_code == 400)
                check("storage rejects cache enclosing projects",
                      client.put("/api/storage", json={
                          "projects_dir": str(root / "Shared" / "projects"),
                          "cache_dir": str(root / "Shared"),
                      }).status_code == 400)

                # Save custom off-C style data_dir and exports_dir
                upd = client.put("/api/storage", json={
                    "data_dir": str(custom_data),
                    "exports_dir": str(exports_dir),
                })
                check("storage PUT custom dirs ok",
                      upd.status_code == 200
                      and upd.json()["summary"]["data_dir"] == str(custom_data.resolve())
                      and upd.json()["summary"]["projects_dir"] == str((custom_data / "projects").resolve())
                      and upd.json()["summary"]["exports_dir"] == str(exports_dir.resolve())
                      and (custom_data / "projects").is_dir()
                      and (custom_data / "models").is_dir()
                      and (custom_data / "cache").is_dir()
                      and (custom_data / "temp").is_dir()
                      and exports_dir.is_dir())
                cfg_resp = client.get("/api/config").json()
                check("config exposes storage summary",
                      cfg_resp["storage"]["data_dir"] == str(custom_data.resolve())
                      and cfg_resp["output_dir"] == str(exports_dir.resolve()))

                # Built-in SFX & temp files go to cache / temp, never config_dir
                wav = sfx.ensure_sfx("whoosh_fast")
                check("sfx stored under cache_dir", wav.is_file() and wav.is_relative_to((custom_data / "cache").resolve()))
                asr_sub = storage.temp_subdir("asr")
                (asr_sub / "clipx_asr_stale.wav").write_bytes(b"wavdata")

                # Populate synthetic project with kept vs orphan artifacts
                pid, cid, rid = "abc123def456", "clip11223344", "rend11223344"
                p_dir = storage.projects_dir() / pid
                c_dir = project.cache_dir(pid)
                (p_dir / "renders").mkdir(parents=True)
                (p_dir / "cutouts").mkdir(parents=True)
                (c_dir / "thumbs").mkdir(parents=True)
                src_file = p_dir / "source.mp4"
                src_file.write_bytes(b"source-video-bytes")
                kept_render = p_dir / "renders" / "kept.mp4"
                kept_render.write_bytes(b"kept-render")
                orphan_mkv = p_dir / "renders" / "orphan.mkv"
                orphan_mkv.write_bytes(b"orphan-mkv")
                partial_render = p_dir / "renders" / "work.partial.mp4"
                partial_render.write_bytes(b"partial")
                used_cutout = (p_dir / "cutouts" / "used.webm").resolve()
                used_cutout.write_bytes(b"used-cutout")
                unused_cutout = p_dir / "cutouts" / "unused.webm"
                unused_cutout.write_bytes(b"unused-cutout")
                partial_cutout = p_dir / "cutouts" / "wip.partial.webm"
                partial_cutout.write_bytes(b"partial-cutout")
                cutout_log = p_dir / "cutouts" / "wip.log"
                cutout_log.write_bytes(b"log")
                st_r = kept_render.stat()
                r_key = hashlib.sha256(f"{kept_render.resolve()}:{st_r.st_mtime_ns}:{st_r.st_size}".encode()).hexdigest()[:24]
                kept_rthumb = c_dir / "thumbs" / f"render-{r_key}.jpg"
                kept_rthumb.write_bytes(b"jpg")
                stale_rthumb = c_dir / "thumbs" / "render-000000000000000000000000.jpg"
                stale_rthumb.write_bytes(b"stale")
                clip_thumb = c_dir / "thumbs" / f"{cid}-0.jpg"
                clip_thumb.write_bytes(b"thumb")
                orphan_proj_cache = storage.cache_dir() / "projects" / "deadbeef9999" / "thumbs"
                orphan_proj_cache.mkdir(parents=True)
                (orphan_proj_cache / "x.jpg").write_bytes(b"orphan-proj")
                old_import = storage.temp_subdir("imports") / "oldjob99"
                old_import.mkdir(parents=True)
                (old_import / "video.part").write_bytes(b"part")

                project._write_json(p_dir / "project.json", {
                    "id": pid, "name": "Storage QA", "created": "2026-01-01", "updated": "2026-01-01",
                    "status": "ready", "error": "",
                    "source": {"path": str(src_file.resolve()), "original": "source.mp4", "owned": True,
                               "duration": 10, "width": 640, "height": 360},
                    "language": "id", "languages": ["id"], "options": {}, "style": {},
                    "clips": [{"id": cid, "start": 0, "end": 5, "title": "C1",
                               "overlays": [{"id": "ov1", "kind": "video", "path": str(used_cutout)}]}],
                    "renders": [{"id": rid, "clip_id": cid, "file": "renders/kept.mp4", "format": "9:16", "lang": "id"}],
                })

                # Active job guard: reject storage switch and skip active temp/cache during cleanup
                active_import = storage.temp_subdir("imports") / "activejob1"
                active_import.mkdir(parents=True)
                (active_import / "live.part").write_bytes(b"live")
                dummy_job = web.Job("activejob1", "import", pid, status="running")
                web.JOBS["activejob1"] = dummy_job
                try:
                    check("storage PUT rejects switch during active job",
                          client.put("/api/storage", json={"data_dir": str(root / "Other")}).status_code == 409)
                    check("cleanup preserves active job temp & cache",
                          client.post("/api/storage/cleanup", json={"targets": ["temp", "cache"]}).status_code == 200
                          and (active_import / "live.part").is_file()
                          and clip_thumb.is_file()
                          and not (asr_sub / "clipx_asr_stale.wav").exists()
                          and not old_import.exists())
                finally:
                    web.JOBS.pop("activejob1", None)

                # Full cleanup sweeps orphan cutouts/renders/cache/temp while preserving live data
                clean = client.post("/api/storage/cleanup", json={
                    "targets": ["temp", "cache", "orphan_cutouts", "orphan_renders"],
                })
                check("cleanup full succeeds and preserves referenced files",
                      clean.status_code == 200
                      and clean.json()["freed_bytes"] > 0
                      and src_file.is_file()
                      and kept_render.is_file()
                      and used_cutout.is_file()
                      and not orphan_mkv.exists()
                      and not partial_render.exists()
                      and not unused_cutout.exists()
                      and not partial_cutout.exists()
                      and not cutout_log.exists()
                      and not stale_rthumb.exists()
                      and not orphan_proj_cache.parent.exists()
                      and not wav.exists())

                # Legacy AppData migration -> custom data_dir
                leg_pid = "leg123456789"
                leg_dir = cfg_dir / "projects" / leg_pid
                (leg_dir / "cutouts").mkdir(parents=True)
                (leg_dir / "thumbs").mkdir(parents=True)
                leg_src = leg_dir / "source.mp4"
                leg_src.write_bytes(b"legacy-source-bytes")
                leg_cut = leg_dir / "cutouts" / "cut1.webm"
                leg_cut.write_bytes(b"legacy-cutout-bytes")
                (leg_dir / "thumbs" / "skip-me.jpg").write_bytes(b"thumb")
                project._write_json(leg_dir / "project.json", {
                    "id": leg_pid, "name": "Legacy Project", "created": "2026-01-01", "updated": "2026-01-02",
                    "status": "ready", "error": "",
                    "source": {"path": str(leg_src.resolve()), "original": "old.mp4", "owned": True,
                               "duration": 8, "width": 640, "height": 360},
                    "language": "id", "languages": ["id"], "options": {}, "style": {},
                    "clips": [{"id": "legclip1", "start": 0, "end": 4, "title": "LC",
                               "overlays": [{"id": "ovleg", "kind": "video", "path": str(leg_cut.resolve())}]}],
                    "renders": [],
                })
                (cfg_dir / "models").mkdir(parents=True)
                (cfg_dir / "models" / "u2netp.onnx").write_bytes(b"onnx-weights")
                (cfg_dir / "builtin-sfx").mkdir(parents=True)
                (cfg_dir / "builtin-sfx" / "old.wav").write_bytes(b"old-sfx")

                pre_mig = client.get("/api/storage").json()
                check("legacy AppData detected", pre_mig["legacy"]["exists"] is True and pre_mig["legacy"]["project_count"] == 1)

                mig = client.post("/api/storage/migrate", json={})
                check("migrate moves projects and models cleanly",
                      mig.status_code == 200
                      and mig.json()["migrated_projects"] == 1
                      and mig.json()["migrated_models"] == 1
                      and not mig.json()["errors"]
                      and not leg_dir.exists()
                      and not (cfg_dir / "builtin-sfx").exists()
                      and (custom_data / "models" / "vision" / "u2netp.onnx").read_bytes() == b"onnx-weights"
                      and not (custom_data / "projects" / leg_pid / "thumbs").exists())
                migrated_proj = project.load(leg_pid)
                check("migrate rewrites owned source & cutout paths",
                      migrated_proj["source"]["path"] == str((custom_data / "projects" / leg_pid / "source.mp4").resolve())
                      and migrated_proj["clips"][0]["overlays"][0]["path"] == str((custom_data / "projects" / leg_pid / "cutouts" / "cut1.webm").resolve()))
                listed_ids = {p["id"] for p in client.get("/api/projects").json()}
                check("migrated project visible via /api/projects", {pid, leg_pid} <= listed_ids)
        finally:
            if orig_out_env is None:
                os.environ.pop("CLIPX_OUTPUT_DIR", None)
            else:
                os.environ["CLIPX_OUTPUT_DIR"] = orig_out_env
            if orig_data_env is None:
                os.environ.pop("CLIPX_DATA_DIR", None)
            else:
                os.environ["CLIPX_DATA_DIR"] = orig_data_env


def test_ai_usage_and_skills() -> None:
    from fastapi.testclient import TestClient
    from clipx import ai_meta, config, llm, pipeline, project, web
    print("AI usage tracking, token controls & unlimited skills")
    with tempfile.TemporaryDirectory(prefix="clipx-ai-meta-") as folder:
        root = Path(folder)
        cfg_dir = root / "config"
        cfg_dir.mkdir(parents=True)
        with patch.object(config, "APP_DIR", cfg_dir), \
             patch.object(web, "APP_DIR", cfg_dir), \
             patch.object(project, "PROJECTS_DIR", root / "projects"), \
             TestClient(web.app, base_url="http://127.0.0.1") as client:
            def oa_reply(inp=1200, cached=400, out=80, model="gpt-4o-mini"):
                payload = {
                    "model": model,
                    "choices": [{"message": {"content": "OK"}}],
                    "usage": {
                        "prompt_tokens": inp,
                        "completion_tokens": out,
                        "prompt_tokens_details": {"cached_tokens": cached},
                    },
                }
                return io.BytesIO(json.dumps(payload).encode())

            def ds_reply(inp=1000, cached=250, out=50, model="unl/deepseek-v4.1"):
                payload = {
                    "model": model,
                    "choices": [{"message": {"content": "OK"}}],
                    "usage": {
                        "prompt_tokens": inp,
                        "completion_tokens": out,
                        "prompt_cache_hit_tokens": cached,
                    },
                }
                return io.BytesIO(json.dumps(payload).encode())

            def no_usage_reply():
                return io.BytesIO(json.dumps({"choices": [{"message": {"content": "abcd" * 5}}]}).encode())

            s = config.Settings(model="gpt-4o-mini", base_url="http://127.0.0.1/v1", api_key="k")
            with patch.object(llm.urllib.request, "urlopen", side_effect=[oa_reply(), ds_reply(), no_usage_reply()]):
                llm.chat(s, [{"role": "user", "content": "hi"}], feature="analyze")
                llm.chat(config.Settings(model="unl/deepseek-v4.1", base_url="http://127.0.0.1/v1", api_key="k"),
                         [{"role": "user", "content": "hi"}], feature="hook")
                llm.chat(s, [{"role": "user", "content": "12345678"}], feature="typos")

            st = client.get("/api/ai/usage?period=all").json()
            check("usage records exact & estimated tokens",
                  st["totals"]["requests"] == 3
                  and st["totals"]["input_tokens"] == 2202
                  and st["totals"]["cached_tokens"] == 650
                  and st["totals"]["output_tokens"] == 135
                  and st["totals"]["estimated_count"] == 1
                  and st["totals"]["cost_idr"] > 0)

            pr = client.put("/api/ai/pricing", json={
                "usd_to_idr": 16000,
                "pricing": {"unl/deepseek-v4.1": {"input": 0.5, "cached": 0.1, "output": 1.0}},
            })
            check("custom pricing & IDR rate updates summary",
                  pr.status_code == 200 and pr.json()["usd_to_idr"] == 16000
                  and any(r["model"] == "unl/deepseek-v4.1" and r["cost_idr"] > 0 for r in pr.json()["by_model"]))

            # Token-saving preferences & range slicing
            prefs_bad = client.put("/api/ai/prefs", json={"hook_rounds": 5})
            check("prefs reject invalid hook_rounds", prefs_bad.status_code == 400 or prefs_bad.status_code == 422)
            prefs_ok = client.put("/api/ai/prefs", json={
                "auto_polish_hook": False, "hook_rounds": 1,
                "max_transcript_chars": 50_000, "slice_prompt_ranges": True,
            })
            check("prefs save round-trip",
                  prefs_ok.status_code == 200
                  and prefs_ok.json()["auto_polish_hook"] is False
                  and prefs_ok.json()["hook_rounds"] == 1)

            tr = {"segments": [
                {"start": 10, "end": 20, "text": "EARLY_OUTSIDE"},
                {"start": 600, "end": 620, "text": "TARGET_INSIDE"},
                {"start": 1800, "end": 1810, "text": "LATE_OUTSIDE"},
            ]}
            sliced = llm.transcript_for_llm(tr, ranges=[(600, 620)])
            check("transcript range slice keeps target & drops far segments",
                  "TARGET_INSIDE" in sliced and "EARLY_OUTSIDE" not in sliced and "LATE_OUTSIDE" not in sliced)

            # Auto-polish disabled skips write_hook on WEAK clip during analyze
            src_vid = root / "sample.mp4"
            src_vid.write_bytes(b"vid")
            p_rec = project.create.__wrapped__(src_vid, "sample.mp4") if hasattr(project.create, "__wrapped__") else None
            # Create lightweight project directly
            pid = "aipref123456"
            p_dir = project.project_dir(pid)
            p_dir.mkdir(parents=True)
            project._write_json(p_dir / "transcript.json", {
                "language": "id", "duration": 20, "model": "small",
                "segments": [{"start": 1, "end": 12, "text": "kata", "words": [{"w": "kata", "s": 1.0, "e": 12.0}]}],
            })
            project._write_json(p_dir / "project.json", {
                "id": pid, "name": "PrefQA", "created": "2026-01-01", "updated": "2026-01-01",
                "status": "new", "error": "",
                "source": {"path": str(src_vid), "original": "sample.mp4", "duration": 20, "width": 640, "height": 360, "owned": False},
                "language": "id", "languages": ["id"], "options": {}, "style": {}, "clips": [], "renders": [],
            })
            with patch.object(pipeline, "probe", return_value=VideoInfo(src_vid, 20, 640, 360)), \
                 patch.object(pipeline, "suggest_clips", return_value=[{"start": 1, "end": 12, "title": "Weak", "hook": "ok"}]), \
                 patch.object(pipeline, "write_hook", side_effect=AssertionError("should not auto-polish")):
                analyzed = pipeline.analyze(pid, config.Settings(model="gpt-4o-mini", api_key="k"))
            check("auto_polish_hook=False skips write_hook during analyze", analyzed["status"] == "ready")

            # Unlimited AI skills CRUD & scoped injection
            created_ids = []
            for i in range(12):
                r = client.post("/api/ai/skills", json={
                    "name": f"Skill-{i}",
                    "content": f"Rule[{i}]",
                    "scope": ["hook"] if i % 2 else ["analyze"],
                })
                check(f"create skill {i} ok", r.status_code == 200)
                created_ids.append(r.json()["item"]["id"])
            check("supports >10 unlimited AI skills", len(client.get("/api/ai/skills").json()["items"]) == 12)

            with patch.object(llm.urllib.request, "urlopen", side_effect=[oa_reply(), oa_reply(), oa_reply()]) as mock_chat:
                llm.chat(s, [{"role": "system", "content": "BASE_SYS"}, {"role": "user", "content": "hi"}], feature="hook")
                hook_sys = json.loads(mock_chat.call_args_list[0].args[0].data)["messages"][0]["content"]
                llm.chat(s, [{"role": "system", "content": "BASE_SYS"}, {"role": "user", "content": "hi"}], feature="test")
                test_sys = json.loads(mock_chat.call_args_list[1].args[0].data)["messages"][0]["content"]
                client.patch(f"/api/ai/skills/{created_ids[1]}", json={"enabled": False})
                llm.chat(s, [{"role": "system", "content": "BASE_SYS"}, {"role": "user", "content": "hi"}], feature="hook")
                hook_after = json.loads(mock_chat.call_args_list[2].args[0].data)["messages"][0]["content"]

            check("skill injects into matching feature & omits non-matching/disabled",
                  "Rule[1]" in hook_sys
                  and "Rule[0]" not in hook_sys
                  and test_sys == "BASE_SYS"
                  and "Rule[1]" not in hook_after)

            client.delete(f"/api/ai/skills/{created_ids[0]}")
            check("delete skill decreases count", len(client.get("/api/ai/skills").json()["items"]) == 11)
            rst = client.post("/api/ai/usage/reset")
            check("usage reset clears events & keeps custom rate",
                  rst.status_code == 200 and rst.json()["totals"]["requests"] == 0 and rst.json()["usd_to_idr"] == 16000)


def main() -> int:
    test_ai_usage_and_skills()
    test_storage_architecture()
    test_sfx_and_animations()
    test_editor_prefs()
    test_win10_compat()
    test_updater_portable()
    test_whisper_models()
    test_timeline_followup()
    test_milestone_timeline()
    test_milestone_two()
    test_vfx()
    test_revision_three()
    test_typos()
    test_crop_motion()
    test_gallery()
    test_url_analysis()
    test_subtitle_fill()
    print(f"clipx checks (python {sys.version.split()[0]})")
    test_clip_validation()
    test_hook_rules()
    test_edge_snap()
    test_analyze_hook_rules()
    test_json_extract()
    test_captions()
    test_caption_v2()
    test_m3_backend()
    test_style_presets()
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
    test_plain_cuts_transform()
    test_overlays()
    test_track_box()
    test_timeline_actions()
    print(f"\n{PASSED} checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

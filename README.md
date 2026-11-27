# Cliepp

Windows desktop app that turns a long video (local file or YouTube link) into short clips
with burned word-by-word captions, in 9:16, 1:1 or 16:9.

This is an independent implementation, not a fork. The feature set was inspired by
[yt-short-clipper](https://github.com/jipraks/yt-short-clipper) (MIT); the code here is
new and much smaller.

```
video -> faster-whisper transcript -> LLM highlights + viral score -> pick / edit
      -> reframe (blur | center | face | manual keyframes) -> ASS captions -> MP4
```

No telemetry, no upload service. Network calls: your LLM endpoint, YouTube when you
import a link, and the one-time Whisper / background-removal model downloads.

## Features

- Import a local file (drag-drop or file dialog) or a YouTube URL (yt-dlp, optional `cookies.txt`).
- AI picks highlights and gives each a 0-100 viral score; gallery sorted by score.
- Edit titles, add clips by hand, duplicate clips, Keep/Discard per clip, batch render kept clips.
- Formats 9:16, 1:1, 16:9 in one run.
- Caption editor: font, colours, size, outline, animation (pop, fade, rise, zoom, type),
  per-word colour/bold/size, drag/resize captions on the preview, edit word text and timing.
- Crop: blur, center, auto face track, manual keyframes, or split (cam on top, gameplay
  below, two source boxes), or free (any box, blurred fill); zoom and vertical position.
- Frame templates (crop mode Layout): stack 3, grid 4, B-roll, PiP, cam bubble, card, letterbox,
  cards with gap, Ken Burns, duo faces (auto-placed). Background, gap, corners, border, slow zoom;
  save your own as presets. Panes move/resize on the preview; PiP/bubble can follow a marked face.
- Remove background: auto (MediaPipe fast or U2NetP quality, one-time download on click),
  keep/erase brush, chroma key with eyedropper; Result/Matte view; transparent or colour fill.
- Export dialog: MP4 / WebM / MKV / MOV, codec (H.264, H.265, VP9, ProRes 4444), fps, bitrate,
  10-bit, destination, size estimate. Transparent output needs VP9 or ProRes 4444.
- GPU encoding (NVENC / QSV / AMF) when a probe passes; falls back to CPU.
- Preview fullscreen (F), grid modes (off/thirds/center/fine), number field with drag-scrub on
  every slider, searchable language picker.
- Timeline: ruler, zoom, filmstrip + waveform, trim handles, draggable caption and hook blocks.
- Snap grid while dragging captions, hook, watermark and crop boxes (hold Alt to skip).
- Any installed system font (Refresh picks up new ones); used in the render too.
- Import a transcript from `.srt` instead of transcribing.
- Optional output folder: renders are also copied there (`CLIPX_OUTPUT_DIR`).
- Hook text over the first seconds (optional, styled), plus an AI post description with
  hashtags; both editable and regenerable per clip.
- Branding: watermark (position, size, opacity), optional intro and outro videos. Global in
  Settings, overridable per project.
- Safe-area guides for TikTok, YouTube Shorts, Instagram Reels (editor only, not rendered).
- Translate subtitles to another language through the LLM; timing is kept.
- History of all projects and renders.
- AI model settings in the app (provider, base URL, model list, key; key never shown again).

## Run the desktop app

Built exe: `dist\Cliepp\Cliepp.exe` (onedir, ~810 MB, ffmpeg and face model included).

From source:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m clipx app
```

Needs Windows 10/11 with the WebView2 runtime (preinstalled on current Windows).
From source you also need ffmpeg with libass (`winget install Gyan.FFmpeg`); clipx finds the
winget install even when it is not on PATH.

## Build the exe

```powershell
.\build.ps1      # prints size and time; output in dist\Cliepp
```

## Data

Projects, renders, the face model cache and (for the exe) `.env` live in
`%LOCALAPPDATA%\clipx`. Set `CLIPX_HOME` to use another folder. A local source file is
referenced in place, not copied; downloads and browser uploads are stored in the project.
Deleting a project never deletes a referenced source file.

## CLI

```powershell
python -m clipx doctor
python -m clipx run talk.mp4 -d "focus on the pricing argument" -n 4 --reframe face
python -m clipx run talk.mp4 --segment 1:20-2:05 --segment 4:10-5:00
python -m clipx serve          # same UI in a browser, http://127.0.0.1:8000 (dev)
```

| Flag | Meaning |
|---|---|
| `-o, --out` | output folder (default `clips/<video stem>`) |
| `-n, --clips` | how many highlights to ask for |
| `--min`, `--max` | clip length in seconds (default 30-90) |
| `-d, --direction` | free-text steering, or an exact clock range |
| `--reframe` | `blur` (default), `center`, `face` |
| `--segment START-END` | skip the LLM entirely, repeatable |
| `--transcript PATH` | reuse/write a transcript JSON |
| `--no-captions` | render without subtitles |

## LLM config

Set it in the app (Settings) or in `.env` (see `.env.example`).

| Provider | Default base URL | Default model |
|---|---|---|
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| `groq` | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| `anthropic` | `https://api.anthropic.com/v1` | `claude-opus-5-5` |
| `custom` | `http://127.0.0.1:11434/v1` | set `LLM_MODEL` |

Any OpenAI-compatible endpoint works. A localhost `base_url` needs no key. Only the
transcript is sent to the model.

Fallback models (`LLM_FALLBACK_MODELS`, comma-separated, same provider and key) with
`LLM_FALLBACK_MODE=manual|auto`. Auto tries the next model on 429, 5xx, missing model
or a bad answer; never on a key error or a dead endpoint.

## Verify

```powershell
python check.py
```

Model-output validation, caption timing, ASS generation, face-path expression and a real
ffmpeg render of a generated test video.

## Notes

- The server listens on localhost only and refuses other origins. Do not expose it.
- The first transcription downloads the Whisper model (~500 MB for `small`, ~75 MB for
  `tiny`). Whisper runs on CPU by default; `WHISPER_DEVICE=cuda` needs cuBLAS/cuDNN 12.
- Closing the window cancels running jobs and kills child ffmpeg processes.
- YouTube may require `cookies.txt` exported from your browser.
- Only process video you own or are licensed to reuse.

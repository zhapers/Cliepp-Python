<p align="center">
  <img src="clipx/static/cliepp.png" alt="Cliepp logo" width="96" height="96">
</p>

# Cliepp

<p align="center"><strong>Long videos in. Short clips out.</strong><br>
Find the moment, cut it on a multitrack timeline, and export captioned clips in 9:16, 1:1, or 16:9 on Windows.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20%C2%B7%2064--bit-0078D4?style=flat-square" alt="Windows 10/11 64-bit">
  <img src="https://img.shields.io/badge/Source-Python%203.11%20%C2%B7%2064--bit-3776AB?style=flat-square" alt="Python 3.11 64-bit">
  <img src="https://img.shields.io/badge/WebView2-required-5E5E5E?style=flat-square" alt="WebView2 Runtime required">
  <img src="https://img.shields.io/badge/Transcription-local-2EA043?style=flat-square" alt="Local transcription">
</p>

<p align="center">
  <a href="https://github.com/zhapers/Cliepp/releases/latest"><strong>Download</strong></a>
  &nbsp;·&nbsp; <a href="#features">Features</a>
  &nbsp;·&nbsp; <a href="#workflow">Workflow</a>
  &nbsp;·&nbsp; <a href="#quick-start">Quick start</a>
  &nbsp;·&nbsp; <a href="#run-from-source">Run from source</a>
  &nbsp;·&nbsp; <strong>English</strong>
  &nbsp;·&nbsp; <a href="README.id.md">Bahasa Indonesia</a>
</p>

---

Cliepp is a Windows desktop app for turning long recordings into short, publishable clips. Transcribe locally, let AI suggest highlights through the endpoint you configure, then finish the cut on a real timeline before exporting.

<a id="features"></a>
## ✨ Features

| Area | What it does |
|---|---|
| **Timeline** | Trim clips, work an audio/SFX track with waveform and volume keyframes, add text, image, or video overlays, remove backgrounds, and apply transitions. |
| **Framing** | Reframe to 9:16, 1:1, or 16:9 with blur, center, or face modes. Per-panel face tracking and an OBS-style dual preview (EDIT + OUTPUT). |
| **Captions** | Edit word by word, apply styles and animations (Pop, Bounce, Highlight, Fade, Rise, Zoom, Typewriter), and export SRT or ASS. |
| **Speakers** | Group speech by speaker. Labels are approximate, with up to 6 labels. |
| **Transcription** | Local transcription with faster-whisper. |
| **AI highlights** | Send the transcript, timing, and your instructions to the configured endpoint, local or hosted, for highlight suggestions. |
| **Import and export** | Start from a local file or a YouTube link, then render the video or export caption files. |

<a id="workflow"></a>
## 🛠️ Workflow

1. **Find the moment.** Transcribe locally with faster-whisper. Ask AI for a topic or direction, or set the start and end times yourself.
2. **Make the cut.** Trim, adjust audio, add overlays, fix captions word by word, and keep speakers in frame with per-panel tracking.
3. **Export.** Pick vertical, square, or landscape. Burn in styled captions, render a clean video, or save SRT/ASS.

## 🔒 Privacy

> [!NOTE]
> Transcription and rendering run on your computer. AI highlight selection sends the transcript, timing, and your instructions to the endpoint you configure. Translation and typo review send text as well. Use a compatible local endpoint if you want that text to stay on your machine. YouTube imports, model downloads, and update checks need a network connection.

<a id="quick-start"></a>
## 🚀 Quick start

1. Download `Cliepp-Portable-win64.zip` from [Releases](https://github.com/zhapers/Cliepp/releases/latest).
2. Extract the whole archive and open `Cliepp.exe`. FFmpeg, FFprobe, and the face model are bundled. Windows 10/11 (64-bit) also needs the Microsoft Edge WebView2 Runtime.
3. Import a video file or a YouTube link you have permission to use. Add a clip by hand, or set up an AI provider in **Settings** for highlight suggestions.

## 📚 Reference

<a id="run-from-source"></a>
### 🧑‍💻 Run from source

Requirements: Windows 10/11 (64-bit), WebView2 Runtime, Python 3.11 (64-bit), and `ffmpeg`/`ffprobe` on `PATH`, with `libass` support for burned-in captions.

From the repository root in PowerShell:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor
.\.venv\Scripts\python.exe -m clipx app
```

### 🔑 AI configuration

Choose a provider and model in **Settings**. When running from source, use [`.env.example`](.env.example) as the template for a `.env` at the repository root. Hosted providers and compatible local endpoints both work. Keep API keys out of Git and shared archives.

### ⌨️ Command line

Use `--segment` to cut a known range without calling an LLM, `--direction` to guide highlight selection, and `-n` to set how many clips to request:

```powershell
python -m clipx run talk.mp4 --segment 1:20-2:05
python -m clipx run talk.mp4 -n 4 --direction "Find the pricing discussion"
python -m clipx run --help
```

### 💾 Data storage

- **Portable mode:** `data\` beside the exe when `portable.txt` is present. Keep that folder when moving the installation.
- **Standard mode:** `%LOCALAPPDATA%\clipx`
- **Override:** set `CLIPX_HOME`

Auto-updates come from GitHub releases.

### 📦 Build and check

```powershell
.\.venv\Scripts\python.exe -B check.py
.\build.ps1
.\build-portable.ps1
```

`build.ps1` produces `dist\Cliepp\Cliepp.exe`. `build-portable.ps1` packages it as `Cliepp-Portable-win64.zip`.

---

**Attribution:** upstream credits and third-party notices are in [THIRD-PARTY.md](THIRD-PARTY.md).

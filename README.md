<div align="center">
  <img src="clipx/static/cliepp.png" alt="Cliepp logo" width="76" height="76">

# Cliepp

<strong>Long videos into short, upload-ready clips — local on Windows</strong><br>
<sub>Turn long recordings into social-ready vertical &amp; multi-format clips with animated word-by-word captions, speaker lanes, and a CapCut-style multitrack timeline.</sub>

<img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-181A1F?style=for-the-badge&logo=windows&logoColor=F5C451" alt="Windows 10/11">
<img src="https://img.shields.io/badge/Python-3.11%2B-181A1F?style=for-the-badge&logo=python&logoColor=F5C451" alt="Python 3.11+">
<img src="https://img.shields.io/badge/Formats-9%3A16%20%C2%B7%201%3A1%20%C2%B7%2016%3A9-181A1F?style=for-the-badge" alt="9:16, 1:1, 16:9">
<img src="https://img.shields.io/badge/Build-Portable%20Ready-F5C451?style=for-the-badge&labelColor=181A1F" alt="Portable Ready">

**English** &nbsp;·&nbsp;
<a href="README.id.md">Bahasa Indonesia</a> &nbsp;·&nbsp;
<a href="#highlights">Highlights</a> &nbsp;·&nbsp;
<a href="#run-and-build">Run &amp; Build</a> &nbsp;·&nbsp;
<a href="#requirements">Requirements</a> &nbsp;·&nbsp;
<a href="#cli">CLI</a> &nbsp;·&nbsp;
<a href="https://github.com/zhapers/Cliepp/releases/latest">Download</a>

</div>

---

Cliepp is a Windows desktop application that turns long videos (local files or YouTube URLs) into upload-ready clips in `9:16`, `1:1`, or `16:9`, with animated word-by-word captions, speaker lanes, and a CapCut-style multitrack timeline.

> [!NOTE]
> **Local work and AI calls.** Transcription and rendering run on your computer. AI calls — highlight selection, translation, and typo review — send the transcript, text, and timing to the endpoint you configure. A network connection is needed only for the AI endpoint, YouTube import, model downloads, and update checks.

<a name="highlights"></a>
## ✨ Highlights

| Area | Capabilities |
|---|---|
| **AI Clip Selection** | Generate **1–30 clips** at once via custom prompts (*Moments to find*) or full-video analysis, complete with viral score (`0–100`), opening hook, and upload-ready social captions & hashtags. |
| **Transcript & Speakers** | Local `faster-whisper` transcription, speaker grouping onto separate text lanes with approximate labels (up to 6), AI translation that keeps speakers, AI typo review, timeline `double-click` inline edit, and **Space-to-add-word** in the floating Word Popup. |
| **Dual Preview & Framing** | Side-by-side **EDIT** + **OUTPUT** canvases, **Split 35% / 65%** default layout, MediaPipe face tracking, blur/center/face reframing, and TikTok/Reels/Shorts safe-area guides. |
| **Timeline, Audio & VFX** | Smooth cut transitions (`Fade`, `Fade White`, `Fade Black`, `Slide`), Audio & SFX track with waveform & volume keyframes, background removal, overlays, and inline `+ Add custom clip`. |
| **Caption Styling & Brand Kit** | Presets and animations (`Pop`, `Bounce`, `Highlight`, `Fade`, `Rise`, `Zoom`, `Typewriter`), full Windows font support, watermark, intro/outro, and styled hooks. |
| **Portable & Auto-Updater** | Self-contained portable folder (`Cliepp-Portable`) keeping all data in `.\data`, top-bar GitHub Release update notifications, and an **Auto-update** on/off switch in **Settings > Updates**. |

<a name="run-and-build"></a>
## 🚀 Run &amp; Build

### 📦 Portable Release

1. Download `Cliepp-Portable-win64.zip` from **[Releases (Public Repo)](https://github.com/zhapers/Cliepp/releases/latest)**.
2. Extract the whole folder anywhere (`Cliepp-Portable\`).
3. Launch `Cliepp.exe` (bundled `ffmpeg`, `ffprobe`, and the face detection model).
4. While `portable.txt` sits next to `Cliepp.exe`, projects, renders, `.env`, and model caches stay in `.\data`.

> [!TIP]
> Portable releases and auto-updates come straight from the public **[zhapers/Cliepp](https://github.com/zhapers/Cliepp)** repository, with no GitHub token required. Toggle **Auto-update** any time in **Settings > Updates**.

### 🧑‍💻 From Source

Requirements: **Windows 10/11** (WebView2 Runtime), **Python 3.11 (64-bit)**, and **FFmpeg** with `libass` support (`winget install Gyan.FFmpeg`).

```powershell
py -3.11 -m venv .venv                                      # create the environment
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor                  # check the setup
.\.venv\Scripts\python.exe -m clipx app                     # launch the desktop app
```

### 🏗️ Build

```powershell
.\build.ps1            # Output in dist\Cliepp\Cliepp.exe
.\build-portable.ps1   # Output in Cliepp-Portable\ and Cliepp-Portable-win64.zip
```

<a name="storage"></a>
## 💾 Data Storage

- **Portable mode** (`portable.txt` next to `Cliepp.exe`): projects, exports, `.env`, and model caches live in **`.\data`**.
- **Standard mode / Source**: stored in **`%LOCALAPPDATA%\clipx`** (override with the `CLIPX_HOME` environment variable).
- Local video files are only referenced, never copied, so deleting a project does not delete the original video.

<a name="requirements"></a>
## 💻 System Requirements

Cliepp supports **Windows 10 (64-bit) and newer** (Windows 10 version 1809+ and Windows 11).

| Component | Minimum | Recommended |
|---|---|---|
| **OS** | **Windows 10 64-bit** (version 1809 / build 17763 or newer) | **Windows 10 22H2** or **Windows 11 64-bit** |
| **CPU** | x64 **4-Core** with **AVX2** support *(Intel Core i3 6th Gen+ / AMD Ryzen 3+)* | x64 **6–8 Core+** *(Intel Core i5/i7 10th Gen+ / AMD Ryzen 5 3600+)* |
| **Memory (RAM)** | **8 GB RAM** *(sufficient for Whisper `Low / small` & 720p/1080p exports)* | **16 GB RAM+** *(recommended for `Medium Turbo INT8` / `Best Large-v3 Turbo` & long videos)* |
| **GPU** | Integrated GPU (Intel UHD / Radeon) or GTX 10-series *(CPU `libx264` fallback included)* | Hardware-encoding GPU (**NVIDIA NVENC** GTX 1650/RTX+, **Intel QSV**, or **AMD AMF**) |
| **Storage** | **4 GB** free space *(~812 MB portable app + ~486 MB `small` model + exports)* | **15 GB+ SSD** *(for `Medium` ~818 MB / `Best` ~1.62 GB Whisper models & exports)* |
| **Runtime (Portable)** | **Microsoft Edge WebView2 Runtime** *(built into Windows 11 & updated Windows 10; FFmpeg, FFprobe, & MSVC runtime are bundled)* | Up-to-date Windows 10/11 **WebView2 Runtime** |
| **Source / Dev Only** | Python **3.11+ (64-bit)**, `FFmpeg` (`libass`), & Visual C++ Redistributable 2015–2022 x64 | Python **3.11.9 (64-bit)** + `.venv` |
| **Network** | Internet for AI provider APIs (`Gemini`/`Groq`/etc.) or local LLM (`Ollama`), plus first-time model downloads | Stable broadband for YouTube import, auto-update, & HuggingFace downloads |

<a name="cli"></a>
## ⌨️ CLI &amp; AI Providers

### CLI Commands

```powershell
python -m clipx doctor
python -m clipx run talk.mp4 -d "focus on the pricing argument" -n 4 --reframe face
python -m clipx run talk.mp4 --segment 1:20-2:05 --segment 4:10-5:00
python -m clipx app
```

| Flag | Description |
|---|---|
| `-o, --out` | Output folder (default `clips/<video stem>`) |
| `-n, --clips` | Number of highlights to request |
| `--min`, `--max` | Clip duration bounds in seconds (default `30–90`) |
| `-d, --direction` | Free prompt direction or clock range |
| `--reframe` | `blur` (default), `center`, `face` |
| `--segment START-END` | Cut manually without an LLM, repeatable |
| `--transcript PATH` | Reuse or save transcript JSON |
| `--no-captions` | Render without burned captions |

### AI Providers

Configure in **Settings** in the app or in a `.env` file (see [`.env.example`](.env.example)):

| Provider | Default Base URL | Default Model |
|---|---|---|
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| `groq` | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| `anthropic` | `https://api.anthropic.com/v1` | `claude-opus-5-5` |
| `custom` | `http://127.0.0.1:11434/v1` | Set `LLM_MODEL` to match |

- Any OpenAI-compatible endpoint works (`localhost` needs no API key).
- Fallback models are supported via `LLM_FALLBACK_MODELS` (comma-separated) with `LLM_FALLBACK_MODE=manual|auto`, switching automatically on `429` rate limits, `5xx` errors, or malformed responses.

<a name="verification"></a>
## ✅ Verification

```powershell
python check.py
```

Runs the project's test suite, covering model output validation, caption timing, ASS rendering, timeline parity, speaker separation, the updater API, and a real FFmpeg render.

<a name="notes"></a>
## 📝 Notes &amp; Attribution

- Independent implementation (not a fork), inspired by [yt-short-clipper](https://github.com/jipraks/yt-short-clipper) (MIT). See [THIRD-PARTY.md](THIRD-PARTY.md) for third-party component licenses.
- Whisper runs on CPU by default (~500 MB first download for the `small` model). For NVIDIA GPU acceleration set `WHISPER_DEVICE=cuda` (needs cuBLAS/cuDNN 12), or enable GPU encoding (**NVENC / QSV / AMF**) in **Settings > Render**.
- Use only with videos you own or have permission to use.

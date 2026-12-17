# Cliepp

<img src="clipx/static/cliepp.png" width="64" height="64" alt="Cliepp logo">

**Turn long videos into short clips on Windows.** Find moments worth keeping, cut them on a multitrack timeline, and export with animated captions in 9:16, 1:1, or 16:9.

[Download for Windows](https://github.com/zhapers/Cliepp/releases/latest) · [Run from source](#run-from-source) · **English** · [Bahasa Indonesia](README.id.md)

## Quick start

1. Download `Cliepp-Portable-win64.zip` from [Cliepp Releases](https://github.com/zhapers/Cliepp/releases/latest). Choose the **Portable** ZIP for a fresh install, not the Update ZIP.
2. Extract the whole archive and open `Cliepp.exe`. The package includes FFmpeg and FFprobe. Windows 10/11 (64-bit) needs the Microsoft Edge WebView2 Runtime.
3. Import a video file or a YouTube link you have permission to use. Add a clip by hand or configure an AI provider in **Settings** to get highlight suggestions.

## From footage to finished clip

1. **Find the moment.** Transcribe with faster-whisper on your computer. Ask AI to look for a specific topic, or pick your own start and end times.
2. **Make the cut.** Trim clips, adjust audio, and add text or media overlays in Clip Studio. Edit captions word by word and use per-panel face tracking to keep speakers in frame.
3. **Export.** Reframe for vertical, square, or landscape video. Burn in styled captions, export a clean video, or save captions as SRT or ASS.

> [!NOTE]
> Transcription and rendering run on your computer. AI features send the relevant transcript or text to the model endpoint you configure. Highlight selection also sends timing and your editing instructions. Use a compatible local endpoint if you want to keep that text on your machine. YouTube imports, model downloads, and update checks need a network connection.

## Reference

### Run from source

Use Windows 10/11 (64-bit), WebView2 Runtime, Python 3.11 (64-bit), and `ffmpeg` and `ffprobe` on `PATH`. Your FFmpeg build needs `libass` support for burned-in captions.

From the repository root in PowerShell:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor
.\.venv\Scripts\python.exe -m clipx app
```

### AI configuration

Pick a provider and model in **Settings**, or use [`.env.example`](.env.example) as a template for `.env` at the repository root when running from source. Use a hosted provider or a compatible local endpoint. Keep API keys out of Git and shared project archives.

### Command line

With your virtual environment active, use `--segment` to cut a known time range without calling an LLM, or `--direction` to guide AI highlight selection:

```powershell
python -m clipx run talk.mp4 --segment 1:20-2:05
python -m clipx run talk.mp4 -n 4 --direction "Find the pricing discussion"
python -m clipx run --help
```

### Data storage

Standard mode uses `%LOCALAPPDATA%\clipx` for app data. Portable mode uses `data\` beside `Cliepp.exe` when `portable.txt` is present. Set `CLIPX_HOME` to choose another app data directory. Keep the `data\` folder when moving a portable installation.

### Build and check

After installing the source dependencies, run the project checks or build a Windows package from PowerShell:

```powershell
.\.venv\Scripts\python.exe -B check.py
.\build.ps1
.\build-portable.ps1
```

`build.ps1` produces `dist\Cliepp\Cliepp.exe`. `build-portable.ps1` packages the build as `Cliepp-Portable-win64.zip`.

## Attribution

See [THIRD-PARTY.md](THIRD-PARTY.md) for upstream credits and third-party license notices.

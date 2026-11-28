<div align="center">
  <img src="clipx/static/cliepp.png" alt="Cliepp logo" width="76" height="76">
  <h1>Cliepp</h1>
  <p>
    <strong>Video Panjang Jadi Klip Pendek Siap Upload — Lokal di Windows</strong><br>
    <sub>Turn long-form videos into social-ready vertical &amp; multi-format clips with animated captions, multi-speaker lanes, and CapCut-style timeline editing.</sub>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-181A1F?style=for-the-badge&logo=windows&logoColor=F5C451" alt="Windows 10/11">
    <img src="https://img.shields.io/badge/Python-3.11%2B-181A1F?style=for-the-badge&logo=python&logoColor=F5C451" alt="Python 3.11+">
    <img src="https://img.shields.io/badge/Formats-9%3A16%20%C2%B7%201%3A1%20%C2%B7%2016%3A9-181A1F?style=for-the-badge" alt="9:16, 1:1, 16:9">
    <img src="https://img.shields.io/badge/Build-Portable%20Ready-F5C451?style=for-the-badge&labelColor=181A1F" alt="Portable Ready">
  </p>
  <p>
    <a href="#-bahasa-indonesia">Bahasa Indonesia</a> &nbsp;·&nbsp;
    <a href="#-english">English</a> &nbsp;·&nbsp;
    <a href="#-spesifikasi--requirements">Requirements</a> &nbsp;·&nbsp;
    <a href="#-alur-kerja--pipeline">Pipeline</a> &nbsp;·&nbsp;
    <a href="#-cli--konfigurasi-llm">CLI &amp; LLM</a>
  </p>
</div>

---

## 🔄 Alur Kerja / Pipeline

```text
Video Lokal / Link YouTube
   └─▶ faster-whisper (transkrip + word timestamps)
         └─▶ AI Highlight Picker (1–30 klip · viral score · hook · deskripsi siap upload)
               └─▶ Cliepp Studio (Dual Preview EDIT/OUTPUT · Multi-Track Timeline · Multi-Speaker 2–6)
                     └─▶ FFmpeg + libass (9:16 / 1:1 / 16:9 · H.264 / H.265 / VP9 / ProRes)
```

> [!NOTE]
> **Privasi Lokal / Local-First:** Video sumber dan project tetap tersimpan di komputer Anda. Tanpa layanan upload cloud atau telemetri — panggilan jaringan hanya terjadi ke endpoint LLM pilihan Anda, YouTube (saat impor tautan), cek rilis pembaruan GitHub, dan unduhan model Whisper/MediaPipe saat pertama dipakai.

---

<a name="-bahasa-indonesia"></a>
## 🇮🇩 Bahasa Indonesia

Aplikasi desktop Windows untuk memotong video panjang (file lokal atau tautan YouTube) menjadi klip pendek siap publikasi lengkap dengan takarir (*captions*) kata-per-kata beranimasi, deteksi multi-pembicara, dan editor timeline bergaya CapCut.

### ✨ Fitur Utama

| Kategori | Kemampuan |
|---|---|
| **AI Highlights & Sosial Media** | Pilih **1–30 klip** sekaligus berdasarkan prompt (*Moments to find*) atau otomatis, lengkap dengan skor viral `0–100`, kalimat hook, serta deskripsi + tagar siap upload. |
| **Transkrip & Multi-Pembicara** | Transkripsi lokal `faster-whisper`, deteksi **2–6 suara pembicara** (*speaker lanes* terpisah), terjemahan multi-bahasa AI, periksa ejaan AI, serta edit kata langsung di timeline (`double-click`) atau Popup Kata (**Spasi = kata baru otomatis**). |
| **Dual Preview & Tata Letak** | Pratinjau ganda ala OBS (**EDIT** + **OUTPUT** hasil export), default **Split 35% / 65%** yang bisa digeser & disimpan sebagai preset, *face tracking* MediaPipe, PiP, Blur, Center, dan *Safe Area Guides* TikTok/Reels/Shorts. |
| **Timeline & Audio/SFX** | Track Video, Audio & SFX dengan waveform, *fade in/out*, keyframe volume, transisi halus antar segmen (`Fade`, `Fade White`, `Fade Black`, `Slide`), overlay teks/gambar/video/cutout (*background removal*), serta tombol cepat `+ Tambah klip custom`. |
| **Animasi Takarir & Brand Kit** | Preset gaya + animasi (`Pop`, `Bounce`, `Highlight`, `Fade`, `Rise`, `Zoom`, `Typewriter`), pemakaian font sistem Windows apa saja, logo watermark, intro/outro otomatis, dan penyesuaian Hook. |
| **Portable & In-App Updater** | Mode portable (`portable.txt` → semua data di `.\data`), notifikasi pembaruan dari GitHub Release di bar atas, dan sakelar **Auto-update** (on/off) di **Pengaturan > Pembaruan**. |

### 📦 Menjalankan Versi Portable

1. Unduh arsip **`Cliepp-Portable-win64.zip`** dari halaman **[Releases (Repo Public)](https://github.com/zhapers/Cliepp/releases)**.
2. Ekstrak seluruh isi folder ke lokasi mana pun (`Cliepp-Portable\`).
3. Jalankan **`Cliepp.exe`** (sudah termasuk `ffmpeg`, `ffprobe`, dan model deteksi wajah).
4. Selama file `portable.txt` ada di sebelah `Cliepp.exe`, seluruh project, hasil render, `.env`, dan cache model otomatis tersimpan di folder `.\data`.

> [!TIP]
> Rilis portable & pembaruan otomatis aplikasi ditarik langsung dari repositori publik **[zhapers/Cliepp](https://github.com/zhapers/Cliepp)** tanpa memerlukan GitHub Token (mode Auto-update dapat diaktifkan/nonaktifkan kapan saja di **Pengaturan > Pembaruan**).

### 🛠️ Menjalankan dari Source & Build

Prasyarat: **Windows 10/11** (WebView2 runtime), **Python 3.11+**, dan **FFmpeg** dengan dukungan `libass` (`winget install Gyan.FFmpeg`).

```powershell
# 1. Buat environment & pasang dependensi
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 2. Jalankan aplikasi desktop (dev mode)
python -m clipx app
```

Membangun versi executable & paket portable:

```powershell
.\build.ps1            # Output di dist\Cliepp\Cliepp.exe
.\build-portable.ps1   # Output di Cliepp-Portable\ dan Cliepp-Portable-win64.zip
```

### 💾 Lokasi Penyimpanan Data

- **Mode Portable** (`portable.txt` di sebelah `Cliepp.exe`): seluruh project, hasil export, `.env`, dan cache model disimpan di **`.\data`**.
- **Mode Standar / Source**: disimpan di **`%LOCALAPPDATA%\clipx`** (dapat diubah dengan env `CLIPX_HOME`).
- File video lokal hanya direferensikan (*tidak disalin*), sehingga menghapus project tidak akan menghapus video asli Anda.

<a name="-spesifikasi--requirements"></a>
### 💻 Spesifikasi Sistem (Minimum & Recommended)

Cliepp mendukung **Windows 10 (64-bit) ke atas** (Windows 10 versi 1809+ & Windows 11).

| Komponen | Minimum | Recommended |
|---|---|---|
| **Sistem Operasi** | **Windows 10 64-bit** (versi 1809 / build 17763 atau lebih baru) | **Windows 10 22H2** atau **Windows 11 64-bit** |
| **Prosesor (CPU)** | x64 **4-Core** dengan dukungan **AVX2** *(Intel Core i3 Gen 6+ / AMD Ryzen 3+)* | x64 **6–8 Core+** *(Intel Core i5/i7 Gen 10+ / AMD Ryzen 5 3600+)* |
| **RAM** | **8 GB RAM** *(cukup untuk model Whisper `Low / small` & render 720p/1080p)* | **16 GB RAM+** *(nyaman untuk model `Medium Turbo INT8` / `Best Large-v3 Turbo` & proyek panjang)* |
| **GPU / Grafis** | Integrated GPU (Intel UHD / AMD Vega) atau GTX 10-series *(fallback CPU `libx264` otomatis aktif)* | GPU dengan hardware encoder (**NVIDIA NVENC** GTX 1650/RTX+, **Intel QSV**, atau **AMD AMF**) |
| **Penyimpanan** | **4 GB** ruang kosong *(~812 MB app portable + ~486 MB model `small` + hasil render)* | **15 GB+ SSD** *(untuk model `Medium` ~818 MB / `Best` ~1.62 GB & file export)* |
| **Runtime (Portable)** | **Microsoft Edge WebView2 Runtime** *(bawaan Windows 11 & mayoritas Windows 10 ter-update; FFmpeg, FFprobe, & MSVC runtime sudah dibundel)* | Windows 10/11 dengan **WebView2 Runtime** terbaru |
| **Khusus Mode Source** | Python **3.11+ (64-bit)**, `FFmpeg` (`libass`), & Visual C++ Redistributable 2015–2022 x64 | Python **3.11.9 (64-bit)** + virtual environment `.venv` |
| **Jaringan** | Internet untuk API AI (`Gemini`/`Groq`/dll) atau endpoint lokal (`Ollama`), serta unduh model awal | Koneksi stabil untuk impor YouTube, auto-update, & unduh model HuggingFace |

---

<a name="-english"></a>
## 🇺🇸 English

Windows desktop application that turns long videos (local files or YouTube URLs) into upload-ready short clips in `9:16`, `1:1`, or `16:9` with animated word-by-word captions, multi-speaker lanes, and a CapCut-style multi-track timeline.

### ✨ Highlights

| Area | Capabilities |
|---|---|
| **AI Clip Selection** | Generate **1–30 clips** at once via custom prompts (*Moments to find*) or full-video analysis, complete with viral score (`0–100`), opening hook, and upload-ready social captions & hashtags. |
| **Transcript & Diarization** | Local `faster-whisper` transcription, **2–6 speaker** acoustic separation onto dedicated text lanes, AI translation preserving speakers, AI typo review, timeline `double-click` inline edit, and **Space-to-add-word** in the floating Word Popup. |
| **OBS-Style Dual Preview & Framing** | Side-by-side **EDIT** + **OUTPUT** canvases, **Split 35% / 65%** default layout, MediaPipe face tracking, blur/center/layout presets, and TikTok/Reels/Shorts safe-area guides. |
| **Timeline, Audio & VFX** | Smooth cut transitions (`Fade`, `Fade White`, `Fade Black`, `Slide`), Audio & SFX track with waveform & volume keyframes, background removal (`MediaPipe` / `U2NetP` / chroma key), overlays, and inline `+ Add custom clip`. |
| **Caption Styling & Brand Kit** | Presets + animations (`Pop`, `Bounce`, `Highlight`, `Fade`, `Rise`, `Zoom`, `Typewriter`), full Windows font support, watermark, intro/outro, and styled hooks. |
| **Portable & Auto-Updater** | Self-contained portable folder (`Cliepp-Portable`) keeping all data in `.\data`, top-bar GitHub Release update notifications, and an **Auto-update** on/off switch in **Settings > Updates**. |

### 📦 Running Portable / Source / Build

- **Portable Release**: Extract `Cliepp-Portable-win64.zip` from **[Releases (Public Repo)](https://github.com/zhapers/Cliepp/releases)** anywhere and launch `Cliepp.exe` (includes bundled FFmpeg, FFprobe, and face detection model; keeps projects, `.env`, and model caches in `.\data`; auto-updates directly from `zhapers/Cliepp` without requiring a GitHub token).
- **From Source** (requires Windows 10/11 WebView2, Python 3.11+, and FFmpeg with `libass`):

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m clipx app
```

```powershell
.\build.ps1            # Build dist\Cliepp\Cliepp.exe
.\build-portable.ps1   # Build Cliepp-Portable\ + Cliepp-Portable-win64.zip
```

### 💻 System Requirements (Windows 10 & Up)

Cliepp supports **Windows 10 (64-bit) and newer** (Windows 10 1809+ & Windows 11).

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

---

<a name="-cli--konfigurasi-llm"></a>
## ⌨️ CLI & Konfigurasi LLM / LLM Config

### Perintah CLI / CLI Commands

```powershell
python -m clipx doctor
python -m clipx run talk.mp4 -d "focus on the pricing argument" -n 4 --reframe face
python -m clipx run talk.mp4 --segment 1:20-2:05 --segment 4:10-5:00
python -m clipx app
```

| Flag | Deskripsi / Description |
|---|---|
| `-o, --out` | Folder output / Output folder (default `clips/<video stem>`) |
| `-n, --clips` | Jumlah klip yang diminta / Number of highlights to request |
| `--min`, `--max` | Durasi klip dalam detik / Clip duration bounds in seconds (default `30–90`) |
| `-d, --direction` | Arahan prompt bebas atau rentang waktu / Prompt direction or clock range |
| `--reframe` | `blur` (default), `center`, `face` |
| `--segment START-END` | Potong manual tanpa LLM (bisa diulang) / Skip LLM, repeatable |
| `--transcript PATH` | Gunakan ulang atau tulis JSON transkrip / Reuse or save transcript JSON |
| `--no-captions` | Render tanpa takarir / Render without burned subtitles |

### Penyedia AI / AI Providers

Atur melalui **Pengaturan** (*Settings*) di aplikasi atau file `.env` (lihat [`.env.example`](.env.example)):

| Provider | Default Base URL | Default Model |
|---|---|---|
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| `groq` | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| `anthropic` | `https://api.anthropic.com/v1` | `claude-opus-5-5` |
| `custom` | `http://127.0.0.1:11434/v1` | Sesuaikan `LLM_MODEL` |

- Endpoint apa pun yang kompatibel dengan OpenAI dapat digunakan (`localhost` tidak memerlukan API key).
- Mendukung model cadangan (`LLM_FALLBACK_MODELS` dipisahkan koma) dengan `LLM_FALLBACK_MODE=manual|auto` (otomatis pindah model saat rate-limit `429`, `5xx`, atau respons bermasalah).

### ✅ Verifikasi / Verification

```powershell
python check.py
```

Menjalankan **1.705+ pengujian** (*model output validation, caption timing, ASS rendering, timeline parity, speaker separation, updater API, & real FFmpeg render*).

---

## 📝 Catatan & Lisensi / Notes & Attribution

- Implementasi independen (bukan fork), terinspirasi dari [yt-short-clipper](https://github.com/jipraks/yt-short-clipper) (MIT). Lihat [THIRD-PARTY.md](THIRD-PARTY.md) untuk daftar lisensi komponen pihak ketiga.
- Whisper berjalan di CPU secara default (~500 MB unduhan pertama untuk model `small`); untuk akselerasi GPU NVIDIA atur `WHISPER_DEVICE=cuda` (butuh cuBLAS/cuDNN 12) atau aktifkan encoding GPU (**NVENC / QSV / AMF**) di **Pengaturan > Render**.
- Gunakan hanya untuk video yang Anda miliki atau memiliki izin penggunaan.

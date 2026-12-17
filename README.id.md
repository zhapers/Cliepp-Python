<div align="center">
  <img src="clipx/static/cliepp.png" alt="Logo Cliepp" width="76" height="76">

# Cliepp

<strong>Video panjang jadi klip pendek siap upload — lokal di Windows</strong><br>
<sub>Ubah rekaman panjang menjadi klip vertikal &amp; multi-format siap media sosial dengan takarir kata-per-kata beranimasi, lajur pembicara, dan timeline multitrack bergaya CapCut.</sub>

<img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-181A1F?style=for-the-badge&logo=windows&logoColor=F5C451" alt="Windows 10/11">
<img src="https://img.shields.io/badge/Python-3.11%2B-181A1F?style=for-the-badge&logo=python&logoColor=F5C451" alt="Python 3.11+">
<img src="https://img.shields.io/badge/Formats-9%3A16%20%C2%B7%201%3A1%20%C2%B7%2016%3A9-181A1F?style=for-the-badge" alt="9:16, 1:1, 16:9">
<img src="https://img.shields.io/badge/Build-Portable%20Ready-F5C451?style=for-the-badge&labelColor=181A1F" alt="Portable Ready">

<a href="README.md">English</a> &nbsp;·&nbsp;
**Bahasa Indonesia** &nbsp;·&nbsp;
<a href="#fitur-utama">Fitur Utama</a> &nbsp;·&nbsp;
<a href="#menjalankan-dan-build">Jalankan &amp; Build</a> &nbsp;·&nbsp;
<a href="#spesifikasi">Spesifikasi</a> &nbsp;·&nbsp;
<a href="#cli">CLI</a> &nbsp;·&nbsp;
<a href="https://github.com/zhapers/Cliepp/releases/latest">Unduh</a>

</div>

---

Cliepp adalah aplikasi desktop Windows yang mengubah video panjang (file lokal atau tautan YouTube) menjadi klip siap upload berasio `9:16`, `1:1`, atau `16:9`, dengan takarir kata-per-kata beranimasi, lajur pembicara, dan timeline multitrack bergaya CapCut.

> [!NOTE]
> **Kerja lokal dan panggilan AI.** Transkripsi dan render berjalan di komputer Anda. Panggilan AI — pemilihan bagian menarik, terjemahan, dan pemeriksaan salah ketik — mengirim transkrip, teks, dan waktu ke endpoint yang Anda atur. Koneksi jaringan hanya diperlukan untuk endpoint AI, impor YouTube, unduhan model, dan pemeriksaan pembaruan.

<a name="fitur-utama"></a>
## ✨ Fitur Utama

| Bagian | Kemampuan |
|---|---|
| **Pemilihan Klip AI** | Hasilkan **1–30 klip** sekaligus lewat prompt kustom (*Moments to find*) atau analisis video penuh, lengkap dengan skor viral (`0–100`), kalimat pembuka, serta takarir sosial & tagar siap upload. |
| **Transkrip & Pembicara** | Transkripsi lokal `faster-whisper`, pengelompokan pembicara ke lajur teks terpisah dengan label perkiraan (maksimal 6), terjemahan AI yang mempertahankan pembicara, pemeriksaan salah ketik AI, edit langsung di timeline (`double-click`), dan **Spasi = kata baru** di Popup Kata mengambang. |
| **Pratinjau Ganda & Bingkai** | Kanvas **EDIT** + **OUTPUT** berdampingan, tata letak default **Split 35% / 65%**, pelacakan wajah MediaPipe, pembingkaian blur/center/face, dan panduan safe area TikTok/Reels/Shorts. |
| **Timeline, Audio & VFX** | Transisi potongan halus (`Fade`, `Fade White`, `Fade Black`, `Slide`), trek Audio & SFX dengan waveform & keyframe volume, penghapusan latar, overlay, dan `+ Tambah klip custom` inline. |
| **Gaya Takarir & Brand Kit** | Preset dan animasi (`Pop`, `Bounce`, `Highlight`, `Fade`, `Rise`, `Zoom`, `Typewriter`), dukungan penuh font Windows, watermark, intro/outro, dan hook bergaya. |
| **Portable & Pembaruan Otomatis** | Folder portable mandiri (`Cliepp-Portable`) yang menyimpan semua data di `.\data`, notifikasi pembaruan GitHub Release di bar atas, dan sakelar **Auto-update** on/off di **Pengaturan > Pembaruan**. |

<a name="menjalankan-dan-build"></a>
## 🚀 Jalankan &amp; Build

### 📦 Rilis Portable

1. Unduh `Cliepp-Portable-win64.zip` dari **[Rilis (Repo Publik)](https://github.com/zhapers/Cliepp/releases/latest)**.
2. Ekstrak seluruh folder ke lokasi mana pun (`Cliepp-Portable\`).
3. Jalankan `Cliepp.exe` (sudah termasuk `ffmpeg`, `ffprobe`, dan model deteksi wajah).
4. Selama `portable.txt` ada di sebelah `Cliepp.exe`, project, hasil render, `.env`, dan cache model tersimpan di `.\data`.

> [!TIP]
> Rilis portable dan pembaruan otomatis ditarik langsung dari repositori publik **[zhapers/Cliepp](https://github.com/zhapers/Cliepp)** tanpa perlu token GitHub. Sakelar **Auto-update** bisa diubah kapan saja di **Pengaturan > Pembaruan**.

### 🧑‍💻 Dari Kode Sumber

Prasyarat: **Windows 10/11** (WebView2 Runtime), **Python 3.11 (64-bit)**, dan **FFmpeg** dengan dukungan `libass` (`winget install Gyan.FFmpeg`).

```powershell
py -3.11 -m venv .venv                                      # buat environment
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor                  # periksa setup
.\.venv\Scripts\python.exe -m clipx app                     # jalankan aplikasi desktop
```

### 🏗️ Build

```powershell
.\build.ps1            # Output di dist\Cliepp\Cliepp.exe
.\build-portable.ps1   # Output di Cliepp-Portable\ dan Cliepp-Portable-win64.zip
```

<a name="penyimpanan"></a>
## 💾 Lokasi Penyimpanan Data

- **Mode portable** (`portable.txt` di sebelah `Cliepp.exe`): project, hasil export, `.env`, dan cache model disimpan di **`.\data`**.
- **Mode standar / kode sumber**: disimpan di **`%LOCALAPPDATA%\clipx`** (dapat diubah lewat environment variable `CLIPX_HOME`).
- File video lokal hanya direferensikan, tidak disalin, sehingga menghapus project tidak menghapus video asli.

<a name="spesifikasi"></a>
## 💻 Spesifikasi Sistem

Cliepp mendukung **Windows 10 (64-bit) ke atas** (Windows 10 versi 1809+ dan Windows 11).

| Komponen | Minimum | Recommended |
|---|---|---|
| **Sistem Operasi** | **Windows 10 64-bit** (versi 1809 / build 17763 atau lebih baru) | **Windows 10 22H2** atau **Windows 11 64-bit** |
| **Prosesor (CPU)** | x64 **4-Core** dengan dukungan **AVX2** *(Intel Core i3 Gen 6+ / AMD Ryzen 3+)* | x64 **6–8 Core+** *(Intel Core i5/i7 Gen 10+ / AMD Ryzen 5 3600+)* |
| **RAM** | **8 GB RAM** *(cukup untuk model Whisper `Low / small` & render 720p/1080p)* | **16 GB RAM+** *(nyaman untuk model `Medium Turbo INT8` / `Best Large-v3 Turbo` & proyek panjang)* |
| **GPU / Grafis** | Integrated GPU (Intel UHD / AMD Vega) atau GTX 10-series *(fallback CPU `libx264` otomatis aktif)* | GPU dengan hardware encoder (**NVIDIA NVENC** GTX 1650/RTX+, **Intel QSV**, atau **AMD AMF**) |
| **Penyimpanan** | **4 GB** ruang kosong *(~812 MB app portable + ~486 MB model `small` + hasil render)* | **15 GB+ SSD** *(untuk model `Medium` ~818 MB / `Best` ~1.62 GB & file export)* |
| **Runtime (Portable)** | **Microsoft Edge WebView2 Runtime** *(bawaan Windows 11 & mayoritas Windows 10 ter-update; FFmpeg, FFprobe, & MSVC runtime sudah dibundel)* | Windows 10/11 dengan **WebView2 Runtime** terbaru |
| **Khusus Mode Source** | Python **3.11+ (64-bit)**, `FFmpeg` (`libass`), & Visual C++ Redistributable 2015–2022 x64 | Python **3.11.9 (64-bit)** + `.venv` |
| **Jaringan** | Internet untuk API penyedia AI (`Gemini`/`Groq`/dll) atau LLM lokal (`Ollama`), serta unduh model awal | Koneksi stabil untuk impor YouTube, auto-update, & unduh model HuggingFace |

<a name="cli"></a>
## ⌨️ CLI &amp; Penyedia AI

### Perintah CLI

```powershell
python -m clipx doctor
python -m clipx run talk.mp4 -d "focus on the pricing argument" -n 4 --reframe face
python -m clipx run talk.mp4 --segment 1:20-2:05 --segment 4:10-5:00
python -m clipx app
```

| Flag | Deskripsi |
|---|---|
| `-o, --out` | Folder output (default `clips/<video stem>`) |
| `-n, --clips` | Jumlah klip yang diminta |
| `--min`, `--max` | Batas durasi klip dalam detik (default `30–90`) |
| `-d, --direction` | Arahan prompt bebas atau rentang waktu |
| `--reframe` | `blur` (default), `center`, `face` |
| `--segment START-END` | Potong manual tanpa LLM, bisa diulang |
| `--transcript PATH` | Gunakan ulang atau tulis JSON transkrip |
| `--no-captions` | Render tanpa takarir yang dibakar |

### Penyedia AI

Atur di **Pengaturan** di aplikasi atau di file `.env` (lihat [`.env.example`](.env.example)):

| Provider | Default Base URL | Default Model |
|---|---|---|
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| `groq` | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| `anthropic` | `https://api.anthropic.com/v1` | `claude-opus-5-5` |
| `custom` | `http://127.0.0.1:11434/v1` | Sesuaikan `LLM_MODEL` |

- Endpoint apa pun yang kompatibel dengan OpenAI dapat dipakai (`localhost` tidak memerlukan API key).
- Model cadangan didukung lewat `LLM_FALLBACK_MODELS` (dipisahkan koma) dengan `LLM_FALLBACK_MODE=manual|auto`, pindah otomatis saat rate-limit `429`, error `5xx`, atau respons bermasalah.

<a name="verifikasi"></a>
## ✅ Verifikasi

```powershell
python check.py
```

Menjalankan rangkaian pengujian proyek, mencakup validasi output model, timing takarir, render ASS, paritas timeline, pemisahan pembicara, API pembaruan, dan render FFmpeg nyata.

<a name="catatan"></a>
## 📝 Catatan &amp; Atribusi

- Implementasi independen (bukan fork), terinspirasi dari [yt-short-clipper](https://github.com/jipraks/yt-short-clipper) (MIT). Lihat [THIRD-PARTY.md](THIRD-PARTY.md) untuk daftar lisensi komponen pihak ketiga.
- Whisper berjalan di CPU secara default (~500 MB unduhan pertama untuk model `small`); untuk akselerasi GPU NVIDIA atur `WHISPER_DEVICE=cuda` (butuh cuBLAS/cuDNN 12) atau aktifkan encoding GPU (**NVENC / QSV / AMF**) di **Pengaturan > Render**.
- Gunakan hanya untuk video yang Anda miliki atau memiliki izin penggunaan.

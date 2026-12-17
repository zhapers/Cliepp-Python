<p align="center">
  <img src="clipx/static/cliepp.png" alt="Logo Cliepp" width="96" height="96">
</p>

# Cliepp

<p align="center"><strong>Video panjang masuk. Klip pendek keluar.</strong><br>
Temukan momennya, potong di timeline multitrack, lalu ekspor klip bertakarir dalam rasio 9:16, 1:1, atau 16:9 di Windows.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20%C2%B7%2064--bit-0078D4?style=flat-square" alt="Windows 10/11 64-bit">
  <img src="https://img.shields.io/badge/Source-Python%203.11%20%C2%B7%2064--bit-3776AB?style=flat-square" alt="Python 3.11 64-bit">
  <img src="https://img.shields.io/badge/WebView2-required-5E5E5E?style=flat-square" alt="WebView2 Runtime diperlukan">
  <img src="https://img.shields.io/badge/Transcription-local-2EA043?style=flat-square" alt="Transkripsi lokal">
</p>

<p align="center">
  <a href="https://github.com/zhapers/Cliepp/releases/latest"><strong>Unduh</strong></a>
  &nbsp;·&nbsp; <a href="#fitur">Fitur</a>
  &nbsp;·&nbsp; <a href="#alur-kerja">Alur kerja</a>
  &nbsp;·&nbsp; <a href="#mulai-cepat">Mulai cepat</a>
  &nbsp;·&nbsp; <a href="#jalankan-dari-kode-sumber">Jalankan dari kode sumber</a>
  &nbsp;·&nbsp; <strong>Bahasa Indonesia</strong>
  &nbsp;·&nbsp; <a href="README.md">English</a>
</p>

---

Cliepp adalah aplikasi desktop Windows untuk mengubah rekaman panjang menjadi klip pendek yang siap dibagikan. Transkripsi berjalan lokal, AI menyarankan bagian menarik lewat endpoint yang Anda atur, lalu potongannya dirapikan di timeline sebelum diekspor.

<a id="fitur"></a>
## ✨ Fitur

| Bagian | Fungsi |
|---|---|
| **Timeline** | Potong klip, atur trek audio/SFX dengan waveform dan keyframe volume, tambahkan overlay teks, gambar, atau video, hapus latar, dan pasang transisi. |
| **Bingkai** | Sesuaikan bingkai ke 9:16, 1:1, atau 16:9 dengan mode blur, center, atau face. Pelacakan wajah per panel dan pratinjau ganda bergaya OBS (EDIT + OUTPUT). |
| **Takarir** | Edit kata per kata, pakai gaya dan animasi (Pop, Bounce, Highlight, Fade, Rise, Zoom, Typewriter), lalu ekspor SRT atau ASS. |
| **Pembicara** | Kelompokkan ucapan per pembicara. Labelnya perkiraan, maksimal 6 label. |
| **Transkripsi** | Transkripsi lokal dengan faster-whisper. |
| **Bagian menarik (AI)** | Kirim transkrip, waktu, dan arahan Anda ke endpoint yang diatur, lokal atau hosted, untuk saran bagian menarik. |
| **Impor dan ekspor** | Mulai dari file lokal atau tautan YouTube, lalu render video atau ekspor file takarir. |

<a id="alur-kerja"></a>
## 🛠️ Alur kerja

1. **Temukan momennya.** Transkripsi lokal dengan faster-whisper. Minta AI mencari topik atau arahan, atau tentukan sendiri waktu mulai dan selesai.
2. **Rapikan potongannya.** Potong, atur audio, tambahkan overlay, perbaiki takarir kata per kata, dan jaga pembicara tetap di bingkai dengan pelacakan per panel.
3. **Ekspor.** Pilih vertikal, persegi, atau lanskap. Bakar takarir bergaya, render video polos, atau simpan SRT/ASS.

## 🔒 Privasi

> [!NOTE]
> Transkripsi dan render berjalan di komputer Anda. Pemilihan bagian oleh AI mengirim transkrip, waktu, dan arahan Anda ke endpoint yang diatur. Terjemahan dan pemeriksaan salah ketik juga mengirim teks. Gunakan endpoint lokal yang kompatibel jika teks tidak boleh keluar dari komputer. Impor YouTube, unduhan model, dan pemeriksaan pembaruan memerlukan koneksi internet.

<a id="mulai-cepat"></a>
## 🚀 Mulai cepat

1. Unduh `Cliepp-Portable-win64.zip` dari [Rilis](https://github.com/zhapers/Cliepp/releases/latest).
2. Ekstrak seluruh arsip lalu buka `Cliepp.exe`. FFmpeg, FFprobe, dan model wajah sudah menyatu di paket. Windows 10/11 (64-bit) juga memerlukan Microsoft Edge WebView2 Runtime.
3. Impor file video atau tautan YouTube yang boleh Anda gunakan. Tambahkan klip secara manual, atau atur penyedia AI di **Pengaturan** untuk saran bagian menarik.

## 📚 Referensi

<a id="jalankan-dari-kode-sumber"></a>
### 🧑‍💻 Jalankan dari kode sumber

Kebutuhan: Windows 10/11 (64-bit), WebView2 Runtime, Python 3.11 (64-bit), serta `ffmpeg`/`ffprobe` di `PATH` dengan dukungan `libass` untuk takarir yang dibakar ke video.

Dari root repositori di PowerShell:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor
.\.venv\Scripts\python.exe -m clipx app
```

### 🔑 Konfigurasi AI

Pilih penyedia dan model di **Pengaturan**. Saat menjalankan dari kode sumber, gunakan [`.env.example`](.env.example) sebagai templat `.env` di root repositori. Penyedia hosted dan endpoint lokal yang kompatibel sama-sama bisa dipakai. Jangan simpan API key di Git atau arsip yang dibagikan.

### ⌨️ Baris perintah

Pakai `--segment` untuk memotong rentang waktu yang sudah diketahui tanpa memanggil LLM, `--direction` untuk mengarahkan pemilihan bagian, dan `-n` untuk menentukan jumlah klip yang diminta:

```powershell
python -m clipx run talk.mp4 --segment 1:20-2:05
python -m clipx run talk.mp4 -n 4 --direction "Cari pembahasan harga"
python -m clipx run --help
```

### 💾 Penyimpanan data

- **Mode portable:** `data\` di sebelah exe jika ada `portable.txt`. Simpan folder itu saat memindahkan instalasi.
- **Mode standar:** `%LOCALAPPDATA%\clipx`
- **Override:** atur `CLIPX_HOME`

Pembaruan otomatis diambil dari rilis GitHub.

### 📦 Build dan pemeriksaan

```powershell
.\.venv\Scripts\python.exe -B check.py
.\build.ps1
.\build-portable.ps1
```

`build.ps1` menghasilkan `dist\Cliepp\Cliepp.exe`. `build-portable.ps1` mengemasnya menjadi `Cliepp-Portable-win64.zip`.

---

**Atribusi:** kredit proyek hulu dan pemberitahuan pihak ketiga ada di [THIRD-PARTY.md](THIRD-PARTY.md).

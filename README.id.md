# Cliepp

<img src="clipx/static/cliepp.png" width="64" height="64" alt="Logo Cliepp">

**Ubah video panjang menjadi klip pendek di Windows.** Temukan bagian yang layak dipakai, potong di timeline multitrack, lalu ekspor dengan takarir beranimasi dalam rasio 9:16, 1:1, atau 16:9.

[Unduh untuk Windows](https://github.com/zhapers/Cliepp/releases/latest) · [Jalankan dari kode sumber](#jalankan-dari-kode-sumber) · **Bahasa Indonesia** · [English](README.md)

## Mulai cepat

1. Unduh `Cliepp-Portable-win64.zip` dari [Rilis Cliepp](https://github.com/zhapers/Cliepp/releases/latest). Pilih ZIP **Portable** untuk pemasangan baru, bukan ZIP Update.
2. Ekstrak seluruh arsip lalu buka `Cliepp.exe`. Paket ini sudah menyertakan FFmpeg dan FFprobe. Windows 10/11 (64-bit) memerlukan Microsoft Edge WebView2 Runtime.
3. Impor file video atau tautan YouTube yang boleh Anda gunakan. Tambahkan klip secara manual atau atur penyedia AI di **Pengaturan** untuk mendapatkan saran bagian menarik.

## Dari rekaman menjadi klip siap pakai

1. **Temukan bagiannya.** Transkripsi dengan faster-whisper di komputer Anda. Minta AI mencari topik tertentu, atau tentukan sendiri waktu mulai dan selesai.
2. **Rapikan potongannya.** Potong klip, atur audio, dan tambahkan overlay teks atau media di Studio Klip. Edit takarir kata per kata dan gunakan pelacakan wajah per panel agar pembicara tetap masuk bingkai.
3. **Ekspor.** Sesuaikan bingkai untuk video vertikal, persegi, atau lanskap. Bakar takarir bergaya, ekspor video polos, atau simpan takarir sebagai SRT atau ASS.

> [!NOTE]
> Transkripsi dan render berjalan di komputer Anda. Fitur AI mengirim teks atau transkrip yang relevan ke endpoint model yang Anda atur. Pemilihan bagian juga mengirim waktu dan arahan edit Anda. Gunakan endpoint lokal yang kompatibel jika teks tidak boleh keluar dari komputer. Impor YouTube, unduhan model, dan pemeriksaan pembaruan memerlukan koneksi internet.

## Referensi

### Jalankan dari kode sumber

Gunakan Windows 10/11 (64-bit), WebView2 Runtime, Python 3.11 (64-bit), serta `ffmpeg` dan `ffprobe` di `PATH`. Build FFmpeg Anda harus mendukung `libass` untuk takarir yang dibakar ke video.

Dari root repositori di PowerShell:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m clipx doctor
.\.venv\Scripts\python.exe -m clipx app
```

### Konfigurasi AI

Pilih penyedia dan model di **Pengaturan**, atau gunakan [`.env.example`](.env.example) sebagai templat `.env` di root repositori saat menjalankan dari kode sumber. Gunakan penyedia hosted atau endpoint lokal yang kompatibel. Jangan simpan API key di Git atau arsip project yang dibagikan.

### Baris perintah

Dengan virtual environment aktif, gunakan `--segment` untuk memotong rentang waktu yang sudah diketahui tanpa memanggil LLM, atau `--direction` untuk mengarahkan pemilihan bagian oleh AI:

```powershell
python -m clipx run talk.mp4 --segment 1:20-2:05
python -m clipx run talk.mp4 -n 4 --direction "Cari pembahasan harga"
python -m clipx run --help
```

### Penyimpanan data

Mode standar menyimpan data aplikasi di `%LOCALAPPDATA%\clipx`. Mode portable memakai `data\` di sebelah `Cliepp.exe` jika ada `portable.txt`. Atur `CLIPX_HOME` untuk memilih direktori data aplikasi lain. Simpan folder `data\` saat memindahkan instalasi portable.

### Build dan pemeriksaan

Setelah memasang dependensi sumber, jalankan pemeriksaan project atau buat paket Windows dari PowerShell:

```powershell
.\.venv\Scripts\python.exe -B check.py
.\build.ps1
.\build-portable.ps1
```

`build.ps1` menghasilkan `dist\Cliepp\Cliepp.exe`. `build-portable.ps1` mengemas build menjadi `Cliepp-Portable-win64.zip`.

## Atribusi

Lihat [THIRD-PARTY.md](THIRD-PARTY.md) untuk kredit proyek hulu dan pemberitahuan lisensi pihak ketiga.

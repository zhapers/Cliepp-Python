# MASTER BLUEPRINT: UPGRADE TOTAL APLIKASI CLIEPP (CAPCUT-STYLE NLE, VFX/SFX, MULTI-LAYOUT & AWAM-FRIENDLY UI)

## Konteks Proyek & Identitas Visual
Kamu bertugas melakukan perombakan menyeluruh pada aplikasi desktop video clipper **Cliepp** (stack: Python FastAPI, `pywebview`, Vanilla JS di `clipx/static/`, dan `FFmpeg` di `clipx/reframe.py`, `clipx/vfx.py`, `clipx/captions.py`) yang berfungsi memotong video panjang (VOD / *live stream*) menjadi banyak klip pendek vertikal **9:16 (`1080x1920`)** siap unggah ke **TikTok, Instagram Reels, dan YouTube Shorts**.

**Palet Warna & Identitas UI Wajib:**
- **Canvas Utama / Background:** `#100f0e` (Hitam Charcoal pekat)
- **Panel / Kartu / Surface:** `#181715` dan `#22201d` dengan garis batas halus `1px solid #2e2b27`
- **Warna Aksen Utama & Tombol CTA (Export / Mulai / Playhead / Aktif):** `#ffd166` (Kuning cerah) dengan teks tombol gelap `#100f0e`
- **Teks Utama:** `#f3f1ec` (Putih tulang) dan teks sekunder `#9e9a91`

> **ATURAN EKSEKUSI BERTAHAP:** Kerjakan blueprint ini secara berurutan dari **Milestone 1 hingga Milestone 4** agar setiap tahap terverifikasi lulus tes sebelum masuk ke tahap berikutnya, serta jaga kompatibilitas penuh (*backward-compatible*) dengan file `project.json` dan `branding.json` lama.

---

## MILESTONE 1: Stabilitas Dasar & Penyelesaian Bug Tertunda (Prioritas #1)
Pastikan fondasi aplikasi berjalan normal tanpa error sebelum menambah fitur baru:
1. **Perbaikan Bug Snapshot Saat Ini:**
   - Pastikan `desktop.py` mengimpor `pathlib.Path` dengan benar agar dialog pemilih file lokal `sfx` dan `outro` berjalan normal tanpa `NameError`.
   - Pastikan `core.js` memiliki default `animation: "none"` pada `HOOK_DEFAULT` dan label job `typos` pada objek `KIND`.
   - Bersihkan seluruh karakter rusak (*mojibake*) pada judul dokumen (`app.js`) dan label format (`core.js`).
2. **Validasi:** Jalankan `node --check` pada seluruh file JS di `clipx/static/` dan jalankan unit test `check.py` untuk memastikan 0 error.

---

## MILESTONE 2: Perombakan UI/UX Awam-Friendly Ala CapCut Desktop & Variasi Layout 1-Klik
**Target:** Menghilangkan kesan kaku dan istilah teknis bagi pengguna awam/non-teknis dengan mengadopsi tata letak modern **CapCut Desktop**, sekaligus menyediakan variasi *layout* otomatis.

### 2.1 Penyederhanaan Navigasi & Istilah Teknis (`index.html`, `app.css`, `app.js`, `views.js`)
- Hapus *desktop menu bar* klasik (`File | Edit | View`) agar header aplikasi bersih seperti CapCut Desktop.
- Sederhanakan navigasi utama menjadi 3 menu jelas: **Beranda**, **Brand Kit**, dan **Pengaturan**.
- Sembunyikan seluruh istilah teknis (`Cookies.txt`, `.srt`, `Base URL`, `Container`, `Codec`, `Bitrate`, `10-bit`, `Min/Max Detik`) ke dalam lipatan tersembunyi **"Opsi Tambahan / Pengaturan Lanjutan"**.
- Jika API Key AI belum diisi saat pertama kali dibuka, tampilkan kartu sambutan ramah ("Masukkan API Key AI untuk mulai mencari momen viral otomatis"), bukan langsung melempar user ke layar setting teknis.

### 2.2 Alur 3 Layar Utama yang Intuitif
1. **Layar 1 — Beranda (Home Hub: Gabungan `t-new` & `t-history`):**
   - **Bagian Atas (Hero Action Card):** Kotak besar untuk *Drag & Drop* file video panjang atau menempel link YouTube, dilengkapi pemilih kartu visual **Template Layout**, jumlah klip, dan tombol utama kuning `#ffd166` **"Cari Momen Viral"**.
   - **Bagian Bawah:** Grid **"Project Saya"** berisi kartu riwayat video yang sudah diproses beserta jumlah klip siap *export*.
2. **Layar 2 — Koleksi Klip (`t-project` — Batch Clipping Board):**
   - Tampilkan seluruh hasil potongan AI dalam bentuk **Grid Kartu Vertikal 9:16** (bukan daftar teks kaku) dengan badge Skor Viral, teks Hook, dan tombol *Play* cepat.
   - Sediakan toolbar cepat di atas grid: **Terapkan Template Layout ke Semua Klip (1-Klik)** dan tombol kuning **"Export Semua Terpilih"** di pojok kanan atas.
3. **Layar 3 — Studio Editor (`t-editor` — Layout 4 Kuadran CapCut Desktop):**
   - **Top Bar (`48px`):** Tombol kembali ke Koleksi Klip, **Clip Switcher Dropdown** (`Klip #1`, `Klip #2`, dst. agar bisa pindah antar-klip langsung di editor), judul klip, tombol `Undo` / `Redo`, dan tombol kuning **"Export"** di pojok kanan atas.
   - **Kuadran Kiri Atas (Dock Ikon Vertikal):** Bilah ikon vertikal di sisi paling kiri (`Transkrip & Typo AI`, `Hook`, `Template Layout`, `Brand & Stiker`, `Efek & Transisi`) dengan kartu visual bergambar.
   - **Kuadran Tengah Atas (Player 9:16 + Safe Zone):** Layar pratinjau vertikal di tengah dengan tombol toggle **Safe Zone Overlay (`Off`, `TikTok`, `Instagram Reels`, `YouTube Shorts`)** tepat di bilah kontrol pemutar video.
   - **Kuadran Kanan Atas (Inspector Kontekstual):** Ganti 5 tab lama yang padat menjadi panel properti dinamis yang otomatis menyesuaikan isinya berdasarkan objek yang sedang diklik user di layar/timeline (Subtitle, Hook, Area Facecam/Layout, Klip Video, atau Transisi Outro).
   - **Kuadran Bawah:** Multi-Track Timeline fleksibel (spesifikasi detail pada **Milestone 3**).
4. **Dialog Export Sederhana (`t-export`):**
   - Tampilkan 3 kartu pilihan cepat untuk pemula: **"Siap Upload TikTok/Reels (1080p 9:16)"**, **"Ukuran Hemat Kuota (720p)"**, dan **"Potongan Polos (Tanpa Edit)"**. Masukkan pilihan `Container`, `Codec`, `Bitrate`, dan `10-bit` ke dalam toggle **"Pengaturan Video Lanjutan"**.

### 2.3 Galeri 6 Template Layout 1-Klik & Safe-Zone Branding (`reframe.py`, `captions.py`, `config.py`)
1. **6 Template Layout Visual Siap Pakai (Auto-Detect Facecam via `face.py`):**
   - **1. Streamer Stack (Gaya Utama):** Latar penuh *blur* (`boxblur=25`), kotak **Facecam** otomatis di zona atas (`0% - 35%`), dan **Gameplay 16:9 utuh tanpa crop samping** di zona tengah (`35% - 68%`).
   - **2. Reverse Stack:** Gameplay 16:9 utuh di zona atas, kotak Facecam besar di zona bawah.
   - **3. Cinema Blur + Floating PiP:** Gameplay 16:9 di tengah dengan latar *blur* atas-bawah, ditambah kotak Facecam *rounded* mengambang yang bisa digeser.
   - **4. Dual Split 50:50:** Layar terbagi dua sama rata atas-bawah.
   - **5. Full Vertical Auto-Follow (`9:16`):** Layar penuh vertikal yang otomatis mengikuti wajah/subjek utama.
   - **6. Podcast / 2-Speaker Grid:** Otomatis memotong 2 wajah menjadi kotak atas-bawah.
2. **Slot Branding Terkunci Safe Zone (`branding.json`):**
   - **`seam_handle` (`@username`):** Slot teks watermark kuning `#ffd166` ber-outline hitam tebal yang otomatis duduk tepat di garis perbatasan antara kotak Facecam dan Gameplay (`y = 0.345` pada *Streamer Stack*).
   - **`bottom_banner`:** Slot gambar PNG transparan untuk banner promo/afiliasi yang otomatis dikunci di area aman bawah (`y = 0.76`, lebar maks `75%`) agar tidak tertutup tombol UI TikTok/Reels.
   - **Smart Safe-Zone Caption Anchor:** Posisi vertikal (`Y`) *subtitle* otomatis menyesuaikan template layout yang sedang aktif agar tidak bertabrakan dengan `seam_handle` maupun `bottom_banner`.

### 2.4 Pipeline VFX, File SFX Lokal & Dynamic Outro Generator (`vfx.py`, `reframe.py`, `captions.py`)
1. **Efek Hook Judul Slam (`00:00.00 - 00:03.50`):**
   - Teks judul hook di tengah layar dengan font sans-serif tebal, warna putih/kuning cerah (`#ffd166`), outline hitam tebal (`#100f0e`), dan *drop-shadow/glow* hangat.
   - **Animasi Masuk (`0.0s - 0.35s`):** *Scale-down* cepat dari `1.8` ke `1.0` (`ease-out-expo`) + *vertical motion blur* (`\blur` + stretch `\fscy`), disertai *micro-zoom punch* halus (`1.0 -> 1.05`) pada layar gameplay utama. Hold `0.35s - 2.75s`, fade-out `2.75s - 3.25s`.
2. **Dukungan File SFX Lokal & Audio Mixing Presisi:**
   - Sediakan file picker lokal (`kind="sfx"`) untuk 3 slot suara: `sfx_hook_path` (`00:00.00`), `sfx_transition_path` (titik awal transisi Outro), dan `sfx_click_path` (frame klik kursor CTA Outro).
   - Samakan seluruh jalur audio ke `48000Hz` stereo (`aformat=fltp:stereo`), gunakan `adelay` sesuai *timestamp* kejadian, gabungkan dengan `amix=normalize=0` + `alimiter=limit=0.95`, serta sediakan slider `main_gain` dan `sfx_gain`.
3. **Transisi Outro & Dynamic Outro Card Generator:**
   - **Transisi (`0.75s`):** *Cross-dissolve* (`xfade=transition=fade` + `acrossfade`) menuju Outro dipadukan *overlay* pola **Hexagon Grid** transparan warna `#ffd166`, diikuti animasi kursor mouse bergerak mengeklik tombol CTA (`cta_ass`).
   - **Generator Kartu Outro Otomatis:** Fitur auto-generate kartu penutup jika user tidak punya file video/gambar outro—cukup memasukkan Nama Channel/Sumber dan memakai thumbnail project (`thumb.jpg`) untuk merender layar penutup lengkap dengan tombol CTA yang diklik animasi kursor.

---

## MILESTONE 3: Full-Control Multi-Track Timeline Engine (100% Fleksibel Seperti CapCut)
**Masalah yang Dipecahkan:**
- Menghapus pembatasan timeline lama yang kaku (track statis terkunci, potongan video tidak bisa dipindah/ditukar urutannya, serta semua pembicara 1, 2, 3 digabung menjadi kapsul-kapsul kata kecil dalam satu baris `Captions`).

### 3.1 Struktur Data Baru: Unified Multi-Track & Clip Model (`project.json`)
Ganti struktur lama (`splits[]`, `cuts[]`, single `words`) dengan struktur berbasis **Tracks & Clips** (dilengkapi migrasi otomatis untuk project lama):

```json
"timeline": {
  "magnet": true,
  "tracks": [
    { "id": "trk_text_2", "type": "text", "name": "Teks Speaker 2", "z_index": 30, "muted": false, "locked": false },
    { "id": "trk_text_1", "type": "text", "name": "Teks Utama / Speaker 1", "z_index": 20, "muted": false, "locked": false },
    { "id": "trk_media_1", "type": "overlay", "name": "Overlay / Logo / PiP", "z_index": 10, "muted": false, "locked": false },
    { "id": "trk_main", "type": "video", "name": "Video Utama", "z_index": 0, "is_main": true, "muted": false, "locked": false },
    { "id": "trk_audio_1", "type": "audio", "name": "Audio & SFX", "z_index": -1, "muted": false, "locked": false }
  ],
  "clips": [
    {
      "id": "c_vid_1",
      "track_id": "trk_main",
      "kind": "video",
      "src_start": 10.0,
      "src_end": 25.5,
      "tl_start": 0.0,
      "speed": 1.0,
      "volume": 1.0,
      "effect": "none",
      "transition_out": { "type": "none", "duration": 0.3 },
      "linked_audio_id": "c_aud_1"
    },
    {
      "id": "c_txt_1",
      "track_id": "trk_text_1",
      "kind": "caption",
      "speaker": 1,
      "text": "Satu pilihan ini bisa",
      "words": [{ "w": "Satu", "s": 0.0, "e": 0.3 }],
      "tl_start": 0.2,
      "tl_end": 1.8,
      "style_override": null
    }
  ]
}
```

### 3.2 Interaksi & Fitur Timeline Lengkap (`editor.js` & `app.css`)
1. **Grouping Caption Menjadi Balok Frasa & Pemisahan Layer Speaker Otomatis:**
   - Kelompokkan kata-kata hasil transkrip menjadi **balok kalimat/frasa yang mudah dibaca** (maksimal 3–5 kata atau jeda antar kata `> 0.35s` otomatis membuat balok baru) dengan teks terbaca langsung di dalam balok timeline.
   - **Auto-Split Speaker Layers:** Jika transkrip memiliki label `speaker` atau jeda pergantian dialog antar sumber suara (Pembicara 1, 2, 3, dst.), otomatis pisahkan balok teksnya ke **track teks berbeda** (`Teks Speaker 1`, `Teks Speaker 2`, dst.) dengan warna pembeda. Sediakan juga tombol **"Pisah Pembicara"** di toolbar teks.
2. **Full Drag-and-Drop 2 Arah (Horizontal Timing + Vertical Layering):**
   - **Geser Atas/Bawah Antar Layer:** User dapat menyeret balok apa pun (Teks/Caption, Hook, Logo/Watermark, Video PiP, Audio) secara **vertikal ke track di atas atau bawahnya**. Menyeret ke ruang kosong di paling atas/bawah otomatis membuat **track layer baru**. Urutan track dari atas ke bawah menentukan urutan tumpukan (`z_index`) di preview dan render.
   - **Geser Kiri/Kanan & Tukar Urutan (Reorder):** Semua balok dapat digeser horizontal dengan *snapping* kuning `#ffd166`. Pada `Video Utama` (`is_main: true`), menyeret potongan klip melewati klip lain akan **menukar urutannya** (misal: memindahkan momen klimaks dari akhir klip ke posisi `00:00` sebagai hook) dengan indikator garis sisip yang jelas.
3. **True Split (`S`), Trim Independen, & Magnetic Track:**
   - **True Split:** Menekan `Split (S)` membelah balok terpilih (Video, Audio, Teks, atau Overlay) di posisi playhead menjadi **2 objek balok mandiri**.
   - **Trimming Tepi Klip:** Handle kiri/kanan pada setiap balok mengubah durasinya secara independen tanpa merusak balok sebelahnya.
   - **Sakelar Magnet Track:** Pada `Video Utama`, mode **Magnet** aktif secara default (menghapus atau memindah klip otomatis merapatkan celah kosong) dan bisa dimatikan lewat tombol toggle **Magnet**.
4. **Kontrol Track & Detach Audio:**
   - Setiap baris track memiliki kontrol: **Lock Track**, **Mute/Hide Track**, **Rename Layer**, dan **Drag Handle** untuk menggeser urutan posisi baris track ke atas/bawah.
   - Sediakan fitur **Detach Audio (Pisahkan Audio)** pada klip video agar audio asli bisa dipisahkan ke track audio di bawahnya dan diedit/digeser secara terpisah.
5. **Sinkronisasi Preview & FFmpeg Render (`editor.js`, `reframe.py`, `captions.py`):**
   - Canvas preview me-render tumpukan layer secara real-time sesuai `tl_start..tl_end` dan `z_index`, serta melompat mulus antar segmen di `trk_main`.
   - FFmpeg memotong segmen `trk_main` via `trim` + `concat`, menumpuk track atas via `overlay` dengan `enable='between(t,...)'`, menulis multi-layer ASS subtitle sesuai urutan track, dan mencampur audio aktif via `amix`.
   - Seluruh aksi timeline tercatat di stack **Undo / Redo** (`Ctrl+Z` / `Ctrl+Y`).

---

## MILESTONE 4: Kontrol Speed, Transisi Antar-Klip, & Efek Visual Klip
Tambahkan kontrol *finishing* kreatif pada setiap segmen video tanpa merusak sinkronisasi *subtitle* dan audio:
1. **Speed Control per Segmen (`0.5x` – `2.0x`):**
   - Di Inspector segmen, sediakan slider & preset kecepatan (`0.5x`, `0.75x`, `1.0x`, `1.25x`, `1.5x`, `2.0x`). Lebar balok segmen di timeline otomatis menyesuaikan durasi efektif `(src_end - src_start) / speed`.
   - Render FFmpeg memakai `setpts=(PTS-STARTPTS)/{speed}` dan `atempo={speed}`, dengan timing subtitle ASS ikut dikalkulasi ulang agar tetap presisi.
2. **Transisi Antar-Potongan Klip (`xfade` & `acrossfade`):**
   - Tampilkan tombol ikon transisi kecil `[><]` di titik sambungan antar segmen yang bersebelahan di `trk_main` dengan 5 pilihan preset: **None (Cut)**, **Dissolve (`fade`)**, **Flash Putih (`fadewhite`)**, **Flash Hitam (`fadeblack`)**, dan **Geser (`slideleft`)** (durasi default `0.3s`, di-clamp maks 40% durasi segmen terpendek).
3. **Efek Visual Klip (Clip VFX Presets):**
   - Sediakan 5 kartu efek instan per potongan klip:
     - `none`: Normal
     - `slow_zoom`: Zoom-in perlahan (`1.0x -> 1.08x`) sepanjang segmen
     - `shake`: Getaran kamera ringan di `0.4s` awal segmen
     - `flash`: Kilatan cahaya putih singkat (`0.15s`) di awal segmen
     - `vivid`: Peningkatan kontras dan saturasi warna (`eq=contrast=1.08:saturation=1.2`)

---

## Verifikasi Akhir
Setelah seluruh milestone selesai, jalankan `node --check` pada seluruh file JS, verifikasi seluruh suite di `check.py`, dan uji skenario end-to-end: *import video -> auto-analyze + pisah layer speaker -> geser potongan klip akhir ke awal timeline -> terapkan template Streamer Stack + Hook Slam + SFX lokal -> export 1080p 9:16*.
# MASTER REDESIGN BLUEPRINT: CLIEPP V2 (UNIFIED STUDIO WORKSPACE, OBSIDIAN & CHAMPAGNE THEME, & CAPCUT-STYLE NLE)

## Konteks & Tujuan Utama
Kamu bertugas melakukan redesign menyeluruh pada aplikasi desktop video clipper **Cliepp** (Python FastAPI, `pywebview`, Vanilla JS di `clipx/static/`, dan `FFmpeg` di `clipx/reframe.py`, `clipx/vfx.py`, `clipx/captions.py`).

**Target Desain & Pengalaman Pengguna:**
1. **Modern, Clean & Fancy Look:** Menerapkan sistem desain dark-mode mewah berpalet **Obsidian & Champagne** dengan kartu visual interaktif dan garis batas tipis (*glassy hairline borders*).
2. **Alur Kerja 1-Layar Terpadu (Unified Clipping Studio):** Mengadopsi tata letak modern di mana **Daftar Klip** berada di panel kiri, **Canvas Preview Interaktif 9:16** berada di tengah, **Inspector Kartu Visual** di kanan, dan **Multi-Track Timeline** di bawah—sehingga klipper bisa berpindah dan mengedit puluhan klip tanpa bolak-balik halaman.
3. **100% Awam-Friendly:** Menghilangkan menu bar klasik (`File | Edit | View`) serta menyembunyikan jargon teknis FFmpeg/LLM di balik kartu visual yang intuitif.
4. **Full-Control Multi-Track Timeline Ala CapCut:** Bebas memindahkan layer ke atas/bawah, menukar urutan potongan klip, memecah layer pembicara secara otomatis, dan mengatur transisi serta kecepatan.

> **ATURAN EKSEKUSI:** Kerjakan secara bertahap mulai dari **Milestone 1 hingga Milestone 4**. Pertahankan kompatibilitas penuh (*backward-compatible*) dengan endpoint API `web.py` serta file `project.json` dan `branding.json` yang sudah ada.

---

## Sistem Desain & Palet Warna Wajib ("Obsidian & Champagne")
Terapkan variabel CSS berikut di `clipx/static/app.css`:
```css
:root {
  --bg-base: #0B0C0E;          /* Canvas utama */
  --bg-surface: #121418;       /* Sidebar, inspector, timeline */
  --bg-elevated: #191C22;      /* Kartu interaktif, modal, input */
  --bg-hover: #22262F;         /* State hover */
  --border-subtle: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.16);
  --accent-primary: #F5C451;   /* Champagne Gold (CTA, aktif, playhead) */
  --accent-hover: #FFD166;
  --accent-tint: rgba(245, 196, 81, 0.12);
  --accent-secondary: #38BDF8; /* Crystal Sky (waveform, snapping) */
  --text-primary: #F4F5F7;
  --text-secondary: #9CA3AF;
  --text-muted: #6B7280;
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
}
```
- Gunakan tipografi sans-serif modern (`Inter`, `Plus Jakarta Sans`, atau `Segoe UI`) dengan jarak ruang (*whitespace*) yang lega dan tanpa *desktop menu bar* klasik.

---

## MILESTONE 1: Unified 1-Screen Workspace, Modal Pengaturan Visual & Stabilitas Dasar
1. **Perbaikan Bug Snapshot & Validasi Awal:**
   - Pastikan `desktop.py` mengimpor `pathlib.Path` untuk dialog file lokal `sfx` dan `outro`, `core.js` memiliki `animation: "none"` pada `HOOK_DEFAULT` serta label `typos` di `KIND`, dan bebas karakter *mojibake*.
2. **Halaman Beranda (Home Hub — Gabungan `New` & `Projects`):**
   - **Hero Card di Atas:** Kotak *Drag & Drop* video panjang atau tempel link YouTube dengan pemilih kartu **Gaya Layout Utama**, jumlah klip, dan tombol Champagne Gold `#F5C451` **"Cari Momen Viral"**.
   - **Opsi Tambahan Terlipat:** Sembunyikan `Cookies.txt`, `.srt`, `Min/Max Detik`, dan `Prompt AI` ke dalam *accordion* **"Opsi Tambahan"**.
   - **Riwayat Project di Bawah:** Grid kartu project dengan thumbnail, status, dan jumlah klip siap ekspor.
3. **Unified Clipping Studio (1-Layar Kerja Terpadu):**
   - Gabungkan tampilan koleksi klip (`t-project`) dan editor (`t-editor`) menjadi satu ruang kerja 4 kuadran yang mulus:
     - **Top Bar (`52px`):** Tombol kembali ke Beranda, judul project, toggle *Safe Zone* (`Off`, `TikTok`, `Reels`, `Shorts`), tombol `Brand Kit`, tombol `Pengaturan`, dan tombol utama `#F5C451` **"Ekspor"** di pojok kanan atas.
     - **Panel Kiri (`260px` — Daftar Klip & Aset):** Menampilkan daftar kartu klip hasil AI (`Klip (N)`) lengkap dengan badge skor viral, durasi, dan kotak centang seleksi massal. Mengklik kartu klip langsung memuat klip tersebut ke Canvas Tengah dan Timeline tanpa reload halaman. Dilengkapi tab ikon vertikal untuk berpindah antara **Daftar Klip**, **Transkrip & Typo AI**, dan **Brand & Stiker**.
     - **Panel Tengah — Interactive 9:16 Preview Canvas:** Pemutar video vertikal di tengah dengan kontrol transport bersih di bawahnya.
     - **Panel Kanan (`300px` — Visual Inspector):** Terbagi menjadi 3 tab bersih: **Layout**, **Subtitle & Hook**, dan **Efek & Audio**.
     - **Footer Status Bar (`32px`):** Menampilkan ringkasan status ramah pengguna di pojok kiri bawah (contoh: `8 klip · 2 terpilih · 1080×1920 MP4`) dan tombol pintas **"Buka Folder Hasil"**.
4. **Modal Pengaturan Modern (Kartu Provider AI 2 Kolom):**
   - Rombak layar Settings menjadi modal overlay bersih dengan navigasi kiri (`AI / API Key`, `Transkrip`, `Klip & Caption`, `Render`, `Tampilan & Shortcut`).
   - Pada tab `AI / API Key`, tampilkan pilihan provider (**Google Gemini**, **Groq**, **OpenRouter**, **Custom / Lokal**) dalam bentuk **kartu interaktif 2 kolom** lengkap dengan badge informasi kuota gratis (*"Free tier · context 1M token"*), input API Key tersembunyi, dan tombol **"Tes Koneksi"**.
5. **Dialog Ekspor Sederhana:**
   - Tampilkan 3 kartu preset cepat untuk pemula: **"Siap Upload TikTok/Reels (1080p)"**, **"Hemat Kuota (720p)"**, dan **"Potongan Polos (Tanpa Edit)"**. Sembunyikan pengaturan teknis (`Container`, `Codec`, `Bitrate`, `10-bit`) ke dalam toggle **"Pengaturan Video Lanjutan"**.

---

## MILESTONE 2: Direct Canvas Manipulation, Visual Preset Cards & Pipeline VFX/SFX
1. **Direct Manipulation di Atas Canvas 9:16 (`editor.js`):**
   - **Draggable Split Divider:** Pada mode layout bertumpuk (seperti *Streamer Stack* / *Split*), tampilkan garis pemisah interaktif dengan badge persentase (misal `Webcam 35%` | `Gameplay 33%` | `Blur 32%`) yang bisa **langsung ditarik naik-turun menggunakan mouse di atas canvas** untuk mengubah rasio kotak secara real-time.
   - **Draggable Subtitle & Hook Position:** User dapat mengklik dan menyeret posisi vertikal (`Y`) blok *Subtitle* maupun teks *Hook* langsung di layar preview 9:16 dengan garis bantu tengah magnetik (*snap-to-center*).
2. **Kartu Visual Bergambar di Inspector Kanan:**
   - **Tab Layout:** Tampilkan 6 kartu visual berilustrasi (**Streamer Stack**, **Reverse Stack**, **Cinema Blur + PiP**, **Dual Split 50:50**, **Full Auto-Follow**, **2-Speaker Grid**) beserta tombol 1-klik **"Terapkan Layout ke Semua Klip Terpilih"**.
   - **Tab Subtitle & Hook:** Tampilkan kartu pratinjau gaya teks (**Glow**, **Box**, **Karaoke**, **Clean**, **Comic**, **Neon**) + tombol pil animasi (**Slam**, **Bounce**, **Pop**, **Highlight**, **Static**).
3. **Slot Safe-Zone Branding, File SFX Lokal & Dynamic Outro Generator (`vfx.py`, `reframe.py`, `captions.py`):**
   - **Seam Handle (`@username`) & Bottom Promo Banner:** Slot teks handle kuning/champagne ber-outline hitam yang otomatis duduk di garis batas Webcam-Gameplay (`y = 0.345`), serta slot banner PNG transparan di zona aman bawah (`y = 0.76`) yang tidak tertutup UI TikTok/Reels.
   - **Hook Slam + Local SFX Mixing:** Animasi *Hook Slam* (`00:00.00 - 00:03.25`) dengan *micro-zoom punch* halus (`1.0 -> 1.05`), dipadukan dengan file SFX lokal (`sfx_hook_path`, `sfx_transition_path`, `sfx_click_path`) melalui `amix=normalize=0` + `alimiter=limit=0.95` pada `48000Hz` stereo.
   - **Outro Dissolve Hexagon & Auto-Generator:** Transisi *cross-dissolve* + grid *hexagon* menuju layar Outro lengkap dengan animasi kursor mengeklik tombol CTA, serta fitur **Generator Kartu Outro Otomatis** (memakai thumbnail project & nama channel) jika user tidak mengunggah file outro manual.

---

## MILESTONE 3: Full-Control Multi-Track Timeline Engine (100% Bebas Ala CapCut)
Rombak mesin timeline dari model linear lama (`splits[]`/`cuts[]`) menjadi **Unified Multi-Track NLE (`timeline.tracks` & `timeline.clips`)** dengan migrasi otomatis untuk project lama:
1. **Grouping Subtitle per Frasa & Auto-Split Layer Speaker:**
   - Kelompokkan kata-kata transkrip menjadi balok kalimat/frasa yang mudah dibaca (maksimal 3–5 kata atau jeda `> 0.35s`) dengan teks tampil jelas di dalam balok timeline.
   - **Auto-Split Speaker Layers:** Jika transkrip memiliki label `speaker` atau pergantian dialog antar sumber suara (Pembicara 1, 2, 3, dst.), otomatis pisahkan balok teksnya ke dalam **track teks berbeda** (`Teks Speaker 1`, `Teks Speaker 2`, dst.). Sediakan juga tombol **"Pisah Pembicara"** di toolbar teks.
2. **Full Drag-and-Drop 2 Arah (Vertical Layering + Horizontal Reorder):**
   - **Geser Atas/Bawah Antar Layer:** User dapat menyeret balok apa pun (Teks/Caption, Hook, Logo/Banner, Video PiP, Audio) secara **vertikal ke track di atas atau bawahnya**. Menyeret ke ruang kosong paling atas/bawah otomatis membuat **track layer baru**. Urutan track dari atas ke bawah menentukan urutan tumpukan layar (`z_index`) di preview dan render FFmpeg.
   - **Geser Kiri/Kanan & Tukar Urutan (Reorder):** Semua balok dapat digeser horizontal dengan *snapping* `#F5C451`. Pada `Video Utama` (`is_main: true`), menyeret potongan klip melewati klip lain akan **menukar urutannya** (misal: memindahkan momen klimaks dari akhir klip ke detik `00:00` sebagai hook) dengan indikator garis sisip vertikal yang jelas.
3. **True Split (`S`), Trim Independen, Magnet Track & Detach Audio:**
   - **True Split:** Menekan `Split (S)` membelah balok terpilih (Video, Audio, Teks, atau Overlay) di posisi playhead menjadi **2 objek balok mandiri**.
   - **Trimming Tepi Klip:** Handle kiri/kanan pada setiap balok mengubah durasinya secara independen.
   - **Sakelar Magnet Track:** Pada `Video Utama`, mode **Magnet** aktif secara default (menghapus atau memindah klip otomatis merapatkan celah kosong) dan bisa dimatikan lewat tombol toggle **Magnet**.
   - **Kontrol Track & Detach Audio:** Setiap baris track memiliki tombol **Lock**, **Mute/Hide**, **Rename**, dan **Drag Handle** urutan track, serta fitur **Detach Audio** untuk memisahkan audio video ke track audio mandiri.
4. **Sinkronisasi Preview & FFmpeg Render:**
   - Preview player melompat mulus mengikuti urutan segmen baru di `trk_main` dan merender tumpukan layer sesuai `z_index`.
   - Render FFmpeg memakai `trim` + `concat` untuk `trk_main`, `overlay` dengan `enable='between(t,...)'` untuk layer atas, multi-layer ASS untuk seluruh track teks, serta tercatat penuh di stack **Undo / Redo** (`Ctrl+Z` / `Ctrl+Y`).

---

## MILESTONE 4: Kontrol Speed, Transisi Antar-Klip & Efek Visual Klip
1. **Speed Control per Segmen (`0.5x` – `2.0x`):**
   - Slider & preset kecepatan (`0.5x`, `0.75x`, `1.0x`, `1.25x`, `1.5x`, `2.0x`) di Inspector segmen; lebar visual balok di timeline otomatis menyesuaikan `(src_end - src_start) / speed`, dan FFmpeg menerapkan `setpts=(PTS-STARTPTS)/{speed}` + `atempo={speed}` dengan kalkulasi ulang timing subtitle agar tetap sinkron.
2. **Transisi Antar-Potongan Klip (`xfade` & `acrossfade`):**
   - Tombol ikon transisi `[><]` di sambungan antar-segmen yang bersebelahan di `trk_main` dengan 5 pilihan: **None (Cut)**, **Dissolve (`fade`)**, **Flash Putih (`fadewhite`)**, **Flash Hitam (`fadeblack`)**, dan **Geser (`slideleft`)** (durasi default `0.3s`).
3. **Efek Visual Klip (Clip VFX Presets):**
   - 5 kartu efek instan per potongan klip: `none` (Normal), `slow_zoom` (`1.0x -> 1.08x`), `shake` (getaran kamera awal klip), `flash` (kilatan cahaya putih singkat), dan `vivid` (peningkatan kontras & saturasi warna).

---

## Verifikasi Akhir
Setelah setiap milestone selesai, jalankan `node --check` pada seluruh file JavaScript, jalankan suite test Python (`check.py`), dan pastikan seluruh fitur berjalan mulus tanpa regresi.
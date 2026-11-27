# Cliepp (Python): panduan teknis

Dokumen ini menjelaskan fitur, layout, dan alur setiap tombol, mulai dari elemen di DOM sampai handler, endpoint, payload, validasi, dan perubahan data.

**Snapshot: 22 Nov 2026.** Nomor baris (`file:line`) bisa bergeser karena lane VFX/SFX masih mengedit `reframe.py`, `captions.py`, `config.py`, `vfx.py`, `core.js`, `views.js`, dan `desktop.py`.

**Kredensial:** dokumen ini tidak memuat API key, token, atau secret. Yang ditulis hanya nama provider, nama field, dan cara penyimpanannya.

---

## 1. Arsitektur

| Lapis | Isi |
|---|---|
| Shell | pywebview (EdgeChromium), window tanpa title bar native |
| Server | FastAPI + uvicorn di thread daemon, bind `127.0.0.1:0` (port acak) |
| Frontend | Vanilla JS: `clipx/static/{index.html, app.js, core.js, views.js, editor.js, app.css}` |
| Media | ffmpeg/ffprobe (ikut di bundle `ffmpeg/`), faster-whisper, mediapipe, onnxruntime |
| Build | PyInstaller onedir lewat `build.ps1` dan `clipx.spec`, hasilnya `dist\Cliepp\Cliepp.exe` |

### 1.1 Startup (`desktop.py main()`)

1. Bind socket `127.0.0.1:0` untuk dapat port acak.
2. Tulis `APP_DIR/desktop.json` berisi `{pid, port, url}`.
3. Jalankan uvicorn di thread daemon.
4. Buka window `webview.create_window("Cliepp", url, 1280x820, maximized)`.
5. `_contain_children`: masukkan proses anak (ffmpeg) ke Win32 job object kill-on-close, supaya ikut mati saat app ditutup.
6. `_chrome`: expose `win(action, edge)` ke JS untuk min, max, close, drag, dan resize.
7. `drop` di body memicu event JS `clipx-drop` berisi `{files:[{name, pywebviewFullPath}]}`.
8. `web.open_dialog = dialog(kind)` membungkus `create_file_dialog`. Kind yang ada: `video`, `cookies`, `image`, `folder`, `srt`, `sfx`, `outro`.
9. Saat window ditutup, `web.cancel_all_jobs()` dipanggil.

Entry dev: `python -m clipx app`. `__main__.py` memanggil `clipx.cli.main`; subcommand yang ada `app`, `doctor`, `run`.

### 1.2 Server (`web.py`)

- App dibuat dengan `FastAPI(docs_url=None)`. `lifespan` menjalankan `gpu.start_detection()` dan `start_jobs()`. `/static` di-mount, dan `GET /` mengirim `index.html`.
- **Guard `_local_only` (`web.py:208`):** request ke `/api/*` dan `/media/*` ditolak 403 kecuali Host-nya `localhost`, `127.0.0.1`, atau `[::1]` dan Origin-nya cocok.
- Pemetaan error: `FileNotFoundError` jadi 404, `ValueError` jadi 400.
- Semaphore: `_media_slots` = 3 (preview ffmpeg), `_hook_busy` = 2 (LLM hook; kalau penuh, 429).
- Queue: `_queue` dan `_track_queue`, masing-masing maxsize 100.

### 1.3 Data dir

`APP_DIR` = `$CLIPX_HOME`, kalau tidak ada `%LOCALAPPDATA%\clipx` (`config.py:16`).

```
APP_DIR/
  desktop.json          pid, port, url
  keyboard.json         override shortcut
  branding.json         branding global
  layout-presets.json   preset layout crop (file rusak di-rename .bad)
  models/               u2netp.onnx, selfie_segmenter.tflite, model wajah
  imports/<id>/         temp download, disapu saat start
  projects/<12hex>/
    project.json        tulis atomik (tempfile + os.replace)
    source.<ext>        hanya kalau "owned" (download/upload); file lokal direferensikan di tempat
    thumb.jpg           480px, diambil di 10% durasi
    transcript.json, transcript.<lang>.json
    renders/<cid>-<name>-<fmt>-<lang>[-plain]-<8hex>.<container>
    thumbs/ strips/ waves/ cutouts/<sha1>.webm
```

- `project.sweep()` saat start menghapus file yatim. Project yang tertinggal berstatus `analyzing` atau `rendering` diberi `error:"Interrupted"`.
- Id project harus cocok dengan regex `[a-z0-9]{6,16}`.

### 1.4 Konfigurasi `.env`

Nama key saja, tanpa nilai.

- Lokasi `.env`: root repo saat dijalankan dari source, `APP_DIR` saat frozen. Ditulis lewat `config.save_env`.
- LLM:
  - `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`
  - `LLM_FALLBACK_MODELS` (daftar dipisah koma)
  - `LLM_FALLBACK_MODE` (`manual` atau `auto`)
- Key per provider: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`.
- Klip: `CLIP_MIN_SECONDS`, `CLIP_MAX_SECONDS`, `CLIP_COUNT`.
- Whisper (hanya lewat env, tidak ada di UI): `WHISPER_MODEL` (default `small`), `WHISPER_DEVICE`, `WHISPER_COMPUTE` (default `int8`).
- Lain-lain: `REFRAME`, `TITLE_LANGUAGE`, `CLIPX_OUTPUT_DIR`, `FFMPEG`.

**Provider** (`config.py:188`): `anthropic`, `openai`, `gemini`, `groq`, `custom`.
- Masing-masing punya preset base URL dan model default. `custom` default ke URL lokal tanpa model.
- `has_llm` bernilai true kalau key ada atau base URL-nya lokal.

**Penanganan API key:**
- Disimpan di `.env`.
- `GET /api/config` tidak pernah mengembalikan key; yang dikirim hanya `has_key` (bool) dan `key_hint` (beberapa karakter terakhir).
- Di UI, input bertipe `password` dengan toggle Show/Hide. Setelah save, field dikosongkan dan placeholder menjadi `saved · ••••<hint>`.
- Key dikirim di body `POST /api/settings`, `/api/settings/test`, dan `/api/settings/models`, hanya lewat loopback.
- Di luar app, key hanya dikirim ke base URL provider sebagai header Authorization saat memanggil LLM. Tidak ada telemetry.
- `api_key` kosong di body berarti key lama dipertahankan.

---

## 2. Routing dan navigasi (`app.js:4-12`)

| Hash | Template | View |
|---|---|---|
| `#/new` (default dan fallback) | `t-new` | `VIEWS.new` (`views.js:634`) |
| `#/history` | `t-history` | `VIEWS.history` (`views.js:1264`) |
| `#/gallery` | `t-gallery` | `VIEWS.gallery` (`views.js:1314`) |
| `#/models` (Settings) | `t-models` | `VIEWS.models` (`views.js:1463`) |
| `#/p/<pid>` | `t-project` | `VIEWS.project` (`views.js:825`) |
| `#/p/<pid>/edit/<cid>` | `t-editor` | `editor.js` |

- Load pertama tanpa hash dan tanpa LLM terkonfigurasi diarahkan ke `#/models`.
- **Top nav** (`index.html:92`): New, Projects, Gallery, Settings.
  - Logo mengarah ke `#/history`.
  - Route project dan editor menyorot "Projects".
- **Menu bar** (`app.js`, perintah lewat `Header.cmds`):
  - File: New project, Projects, Import .srt (khusus view project), Open output folder (khusus view project), Settings.
  - Edit (khusus editor): Save (`cmd=save`), Duplicate clip (`cmd=dup`).
  - View (khusus editor): Snap while dragging (`snap`), Fit timeline (`fit`), Reset panel sizes (`panes`).
- `Ctrl+S` global ditangkap di `app.js:63`.
- **Pojok kanan atas:**
  - Popover Jobs `#jobs`. Tombol Cancel (`core.js:916`) memanggil `POST /api/jobs/{id}/cancel`.
  - Chip model `#model-chip`, mengarah ke `#/models`.
  - `#tb-acts`.
  - Kontrol window `#winctl`.

Konvensi di tabel berikut: `els.X` berarti elemen dengan `data-el="X"`. `Jobs.run(url, body)` melakukan POST, mendaftarkan job yang dikembalikan ke polling, lalu resolve dengan objek job.

---

## 3. Layar New (`t-new`, `index.html:118-183`, `views.js:634-823`)

**Layout:** drop zone atau file terpilih di atas, lalu form URL (URL, cookies, Import), lalu form opsi (Prompt, Clips, Min/Max, Title language, Hashtags/Source, .srt, peringatan key), lalu tombol Analyze.

**State:** `project`, `importJob`, `analyzeJob`, `analyzing`, `reading`, `srtContent`.

| Kontrol | Hook | Handler | Panggilan dan efek |
|---|---|---|---|
| Drop zone | `els.drop` | `views.js:701-707` | Desktop: event `clipx-drop` (`:696`) mengambil `pywebviewFullPath` lalu memanggil `importPath`. Browser: `uploadFile`. |
| Choose file | `els.choose` | `:709` | `POST /api/dialog/open {kind:"video"}` mengembalikan `{path}`, lalu `importPath`. Kalau 404, fallback ke input tersembunyi `els.file`. |
| Upload | `els.file` | `:708` | XHR `POST /api/projects/upload` multipart (field `video`), dengan progress %. |
| `importPath` | - | `:670` | `POST /api/projects/file {path}` (sync). Server mem-probe file, membuat project, lalu `picked`. |
| `picked(data)` | - | `:657` | Tampilkan `els.picked`: nama, `durasi · WxH`, thumbnail `/media/<id>/thumb.jpg`. |
| Change | `els.pclear` | `:739` | Kosongkan `project`. Project yang sudah dibuat tetap ada di disk. |
| URL | `#url` | `:648` | `ready()`: Analyze aktif kalau ada project atau URL. |
| Cookies | `#cookies` + `els.pickcookies` | `:718` | Dialog `kind:"cookies"`. Kalau 404, tampil "Type the cookies.txt path by hand." |
| Import | `els.urlform` submit | `:746` | `POST /api/projects/url {url, cookies}`. Respons `project_id` berarti sudah pernah diimport; respons `{job}` berarti job `import`, dan `picked` dipanggil saat selesai. |
| Prompt | `#direction` | - | Maks 2000 karakter (server). |
| Clips | `#count` | - | Rentang 1-12. |
| Min/Max sec | `#minsec` `#maxsec` | `:789` | Harus `max >= min`. Pesan error: "Max seconds must be at least min seconds." |
| Title language | `#titlelang` | `langPicker` `:645` | Kosong berarti sama dengan bahasa video. |
| Hashtags / Source links | `postFields` | `posts.read()` `:787` | Masuk ke body sebagai `post_tags` dan `post_source`. |
| .srt | `els.srtpath` + `els.picksrt` | `:727-728` | Dialog `kind:"srt"`. Kalau 404, `readSrtFile()` membaca isi file (maks 5 MB). |
| Peringatan key | `els.keywarn` | `:646` | Disembunyikan kalau `CONFIG.llm_ready`. |
| **Analyze** | `els.opts` submit | `:783` | Lihat alur di bawah. |

**Alur Analyze:**
1. Hanya URL, belum ada project: `Jobs.run /api/projects/url/analyze {...opsi, url, cookies, transcript}`. Ini menjalankan job import lalu analyze berantai. Begitu `project_id` muncul, app pindah ke `#/p/<id>`.
2. Ada project dan ada .srt: `POST /api/projects/{id}/transcript/srt {path|content}` dulu.
3. `Jobs.run /api/projects/{id}/analyze`, lalu pindah ke `#/p/<id>`.

Model `AnalyzeInput`: `direction` (≤2000), `count` 1-12 (default 3), `min_seconds` 20, `max_seconds` 60, `title_language`, `post_tags`, `post_source`.

---

## 4. Layar Project (`t-project`, `index.html:185-248`, `views.js:825-1262`)

**Layout:** header (nama, status, sub), toolbar (Re-analyze, Import .srt, Open folder, Formats, Caption lang, Translate), filter dan kontrol keep, grid kartu klip, form Add clip, footer deskripsi, daftar Renders, panel Branding (scope dan editor).

`load()` (`:1007`) memanggil `GET /api/projects/{pid}` lalu menggambar ulang semuanya.

### 4.1 Header dan toolbar

| Kontrol | Hook | Handler | Efek |
|---|---|---|---|
| Status badge | `status` | `load` | Class `ok` (ready), `bad` (error), `run` (lainnya). |
| Re-analyze | `reanalyze` | `:1224` | Minta konfirmasi kalau sudah ada klip. `Jobs.run .../analyze` dengan opsi lama. Semua klip diganti. |
| Import .srt | `srt` | `:1195` | Konfirmasi: transcript diganti dan terjemahan dibuang. `POST .../transcript/srt`, lalu `load()`. |
| Open folder | `reveal` | `:1234` | `POST /api/reveal {pid}`. |
| Formats | `formats` | `:846` | Multi-select dari `CONFIG.formats`, minimal satu aktif. Disimpan di `lastFormats`. |
| Caption lang | `lang` | `drawLangs` `:1000` | Isinya dari `project.languages`. |
| Translate | `tlang` + `translate` | `:1219` | Kode bahasa harus cocok `^[a-z]{2,3}(-[a-z]{2,8})?$`. `Jobs.run .../translate {lang}`. |
| Keep all / Discard all | `selall` | `:1175` | Ubah `clip.selected` semua klip, lalu PATCH per klip (debounce 400 ms, key `"s"+id`). |
| Render kept (N) | `render` | `:1185` | Disabled kalau ada job aktif atau tidak ada klip yang di-keep. Klip diurutkan score lalu start, `save.flush()`, lalu membuka Export dialog. |
| Filter | `filter` | `:968` | `data-f` = all/keep/off. Hanya menyembunyikan kartu. |

`lockActions` (`:870`): selama `Jobs.forProject(pid)` aktif, tombol translate, reanalyze, srt, dan render dikunci dan muncul pesan "<kind> running: …". Listener job (`:1084`) memanggil reload saat job done, error, atau cancelled.

### 4.2 Kartu klip (`drawCards` `:878`, event delegation di `els.cards`)

| `data-act` | Handler | Efek |
|---|---|---|
| `preview` | `:1128` | Satu `<video>` bersama memutar source dari `clip.start` dan berhenti di `clip.end` (lewat `timeupdate`). |
| `keep` / `discard` | `:1122` | `PATCH clips/{cid} {selected}` (debounce). |
| `title` | `:1093` | `PATCH {title}`, maks 200. `drawTitleIssues` menampilkan peringatan judul. |
| `hook` | input | `PATCH {hook}`, maks 120. `hookRevisions++` dan `hook_score` dikosongkan; server menghitung ulang, dan badge baru digambar kalau revisinya masih sama. |
| `desc` | input | `PATCH {description}`, maks 2200. |
| `copydesc` | `:1129` | Salin ke clipboard, toast "Description copied." |
| `regen` (Rewrite) | `:1134` | `POST clips/{cid}/hook {fields:["hook","description"]}` (LLM sync, 429 kalau 2 sedang jalan). Field kartu dan `hook_score` ditimpa hasilnya. |
| `link` (Edit) | - | Pindah ke `#/p/{pid}/edit/{cid}`. |
| `duplicate` | `:1159` | `POST clips/{cid}/duplicate`, lalu `load()`. |
| `delete` | `:1169` | Konfirmasi, `DELETE clips/{cid}`, lalu `load()`. |

Badge di kartu: **Viral** (`score`, dari LLM) dan **Hook** (`hook_score {verdict, band, tip}`, heuristik `clipx/hook.py`).

### 4.3 Kontrol lain

| Kontrol | Hook | Efek |
|---|---|---|
| Add clip | `addform`, `#ac-title`, `#ac-start`, `#ac-end` (`:1235`) | `parseTime` menerima `m:ss` atau detik, dan `end > start`. `POST .../clips {start, end, title||"Untitled"}`. |
| Footer deskripsi | `postFields` (`:1026-1048`) | Save: `PATCH /api/projects/{pid} {post_tags, post_source}`. Apply to all: PATCH yang sama lalu `POST .../posts/apply`, yang menyusun ulang deskripsi semua klip. |
| Renders | `renders`, `rcount` (`:976`, klik `:1246`) | Play: `<video>` inline dari `item.url`. Download: `item.download`. Show: `POST /api/reveal {pid, rid}`. Delete: `DELETE .../renders/{rid}`. Urutan terbaru dulu. |
| Branding scope | `bscope` (`:1070`) | `custom`: editor bisa ditulis. `global`: konfirmasi, lalu `PUT /api/projects/{pid}/branding {}` (reset override). |
| Branding editor | `branding` | `brandingEditor` (`views.js:250`), disimpan dengan `PUT /api/projects/{pid}/branding` berisi override lengkap. |

---

## 5. Export dialog (`t-export`, `views.js:23-211`)

Dipanggil dari Project (Render kept) dan dari Editor (Render). Parameternya `{pid, project, clipIds, formats, lang}`, dan hanya format pertama yang valid yang dipakai.

Default `EXPORT_DEFAULT = {container:"mp4", codec:"h264", fps:"source", bitrate:8, ten_bit:false, dest:"", name:""}`, ditimpa oleh `project.export`.

`export.resolution` menerima `"1080"` (default, boleh tidak ada) atau `"720"`. Dengan `"720"`, frame di-scale di akhir graph: 9:16 → 720x1280, 1:1 → 720x720, 16:9 → 1280x720. Export `source`/`plain` tetap memakai ukuran source.

| Kontrol | Hook | Perilaku |
|---|---|---|
| Mode | `mode` (`data-v` video/plain/subs) | `video` = render normal. `plain` ("Clean video") = hanya rentang potong dengan resolusi source, tanpa edit apa pun (`plain:true`). `subs` = file subtitle saja. |
| Format | `fmts` | Disembunyikan untuk mode plain dan subs-srt. |
| Subtitle format | `subfmt` | `srt` atau `ass`. |
| Container / Codec | `container`, `codec` | Peta `CODECS`: mp4 → h264/h265, webm → vp9, mkv → h264/h265/vp9, mov → h264/prores4444. Ganti container memaksa codec yang valid. |
| Frame rate | `fps` | `source` atau angka. |
| Bitrate | `bitrate` | Slider `numScrub`, satuan Mbps. Disembunyikan untuk ProRes. |
| 10-bit | `ten` | Hanya aktif untuk h265, vp9, prores4444. |
| File name | `name` | Karakter `/ \ :` ditolak. |
| Browse / Default | `browse`, `reset` | Dialog `kind:"folder"` mengisi `dest`; Default mengosongkannya. |
| Ringkasan | `res`, `sfmt`, `sdur`, `scont`, `senc`, `ssize`, `path` | Ukuran dari `outSize(fmt)`. `encoderFor(gpu, codec)` memberi label GPU/CPU dari `GET /api/gpu`. |
| Estimasi | `ssize` | `POST .../estimate {clips, formats, export}` (debounce 300 ms, request sebelumnya di-abort). |
| Save as default | `def` | Saat submit: `PATCH /api/projects/{pid} {export}`. |
| **Export** | submit | Mode video/plain: `Jobs.run POST .../render {clip_ids, formats, export, plain?, lang?}`. Mode subs: `POST clips/{cid}/subtitles {fmt, lang, format}` per klip, lalu reveal. |

**Nama file export** (`pipeline.py` `export_name` dan `export_path`):
- Dasarnya judul klip apa adanya: spasi dan huruf besar/kecil dipertahankan. Karakter ilegal Windows dan nama reserved dibuang, dan panjang dibatasi sekitar 120 karakter.
- Sufiks: ` 1x1` atau ` 16x9` (tidak ada untuk 9:16), ` (lang)` kalau bukan bahasa source, ` (plain)`.
- Kalau nama bentrok jadi ` (2)`. Export ulang klip yang sama menimpa file miliknya sendiri.
- Tujuan: `export.dest`, kalau kosong `output_dir`, di subfolder bernama project. Kalau copy gagal, error-nya disimpan di `export_error`.
- Nama internal di `renders/` tetap unik (ada hash 8 hex).

---

## 6. Projects (`views.js:1264`) dan Gallery (`views.js:1314`)

### Projects
- Kartu per project dengan tombol Open, Rename, dan Delete.
  - Rename: `PATCH /api/projects/{pid} {name}`.
  - Delete: `DELETE /api/projects/{pid}`. 409 kalau ada job aktif. Video asli tidak dihapus.
- Reload otomatis saat job import, analyze, atau render selesai.

### Gallery
- **Kontrol:**
  - `search` (debounce 250 ms)
  - `range` (`all`, `today`, `week`)
  - `sort` (`newest`, `score`, `duration`)
  - `more` (Load more, atau Try again setelah error)
- **Data:** `GET /api/renders?q&range&sort&offset`, maks 200 per halaman.
  - Thumbnail lazy lewat IntersectionObserver, 3 sekaligus.
  - Yang tampil hanya render terbaru per (klip, format, lang, variant) (`project.py:208`).
- **Aksi kartu:**
  - Play: modal `<video>`.
  - Export: `url?download=1`.
  - Re-edit: membuka editor.
  - Open folder: `POST /api/reveal {pid, path}`; di browser, path disalin.
  - Delete file / Remove from list: `DELETE .../renders/{id}[?missing_only=1]`.
- **Keyboard:** Enter = play; panah, Home, dan End memindah fokus.

---

## 7. Settings (`#/models`, `views.js:1463`)

### 7.1 LLM

| Kontrol | Handler | Panggilan |
|---|---|---|
| Provider | `:1568` | Mengisi base_url dan model dari `CONFIG.providers`, dan mengosongkan daftar fallback. |
| Base URL | `basefield` | Diredupkan kecuali provider `custom`. |
| Model + datalist | - | - |
| Load models | `loadModels` `:1592` | `POST /api/settings/models {provider, base_url, model, api_key, fallback_models, fallback_mode}`. Juga dijalankan diam-diam sekali saat dibuka kalau `llm_ready`. |
| API key + Show | `:1575` | Input `password`, dikosongkan setelah save. Placeholder menunjukkan hint. |
| Fallback list | `fblist`, `fbnew`, `fbadd`, `fbmode` | Maks 10. Validasi `fbProblem`: tidak kosong, tanpa koma/newline, tidak sama dengan model utama, tidak duplikat. Tiap baris punya Up, Down, Test, Remove. |
| Test (per baris) | `:1560` | `POST /api/settings/test?model=<id>`. |
| Test | `:1606` | `POST /api/settings/test`, chat satu kata. |
| Save | `:1612` | `POST /api/settings` menulis `.env`. Respons berisi config lengkap, lalu `setConfig`. |

### 7.2 Output

- Kontrol: `outdir`, `outsave`, `outclear`, `outbrowse`. Enter di field juga menyimpan.
- Semua memanggil `saveOut`, yaitu `POST /api/settings/output {output_dir}`. Path harus absolut dan sudah ada.
- Kalau kosong, hasil render hanya ada di folder project.

### 7.3 Branding (`brandingEditor`, `views.js:250`)

- Global: dimuat dengan `GET /api/branding`, disimpan dengan `PUT /api/branding` (hanya field yang diedit, debounce 400 ms).
- Per project: `PUT /api/projects/{pid}/branding`.
- Branding efektif = `effective_branding` (`config.py:121`) = **deep merge** global + override project (`merge_branding`, `config.py:125`).

| Seksi | Field (`config.py:18` `BRANDING_DEFAULTS`) | UI |
|---|---|---|
| watermark | enabled, path, x .95, y .05, scale .18, opacity .85 | Switch, path, Browse (`image`), 4 slider. Bisa di-drag dan di-resize di preview `/media/branding/watermark?global=1`. |
| intro | enabled, path | Switch, path, Browse (`video`). |
| outro | enabled, path, `transition` cut/dissolve, `transition_duration` .75, `hex`, `cta {enabled, x .5, y .7}`, `click_at` | Switch, path, Browse (`outro`; video atau gambar, gambar ditahan 3 s), Transition, Seconds, Hex grid, CTA cursor, CTA X/Y, Click time. |
| sfx | `hook`, `transition`, `click` masing-masing `{enabled, path}`; `main_gain` 1, `sfx_gain` 1 (rentang 0..2) | Hook sound, Transition sound, Click sound (Browse `sfx`), Music/voice volume, Sound effects volume. |
| hook | enabled, duration 3, font, size 84, color, box, box_opacity, shape, y .22, line_spacing, letter_spacing, padding, align, radius, tilt, `animation` none/slam | Switch, preset, font, warna, 9 bentuk, align, slider, preview live, Animation (Classic/Slam). |

**Validasi** (`config.py:73` `_branding_field`, `:132` `validate_branding`):
- Section atau field yang tidak dikenal menghasilkan 400.
- `transition` harus `cut` atau `dissolve`. `animation` harus `none` atau `slam`. `click_at` boleh null atau angka ≥0.
- `transition_duration` 0.05-5. Gain 0-2. `duration` hook 0.5-10. `size` 20-200. `tilt` -15..15.
- Warna harus `#RRGGBB`. Font maks 80 karakter, tanpa `,\r\n\\{}`.
- SFX: file harus ada dan punya stream audio (`media.has_audio`).
- Section yang diaktifkan tanpa path diblok di client dengan pesan "Choose a file to turn this on."
- Kalau file hilang saat render: `"<key> file not found: <path>"`.

**Preset hook (7)** (`core.js:114`):

| Preset | Isi utama |
|---|---|
| Slam | animation slam, outline, `#FFD166` di atas `#100F0E`, size 100, y .5, 3.25 s |
| Sticker | shape sticker, tilt -3 |
| Banner | shape banner, y .1 |
| Bubble | shape bubble, radius .35 |
| Big type | shape none, size 160 |
| Marker | shape marker |
| Pill | shape pill, radius 1 |

`presetPatch` mereset field lain dulu (font Arial, `animation:"none"`, dan seterusnya), lalu menerapkan patch preset.

### 7.4 GPU dan Keyboard

- **GPU:**
  - `GET /api/gpu` saat dibuka; tombol Detect memanggil `POST /api/gpu/detect`.
  - Switch `gpuon` hanya aktif kalau ada encoder hardware, dan menyimpan `POST /api/settings {gpu:{enabled}}`.
  - Kalau encoder GPU gagal sebelum frame pertama, render otomatis diulang di CPU (`reframe.py:545`).
- **Keyboard** (`keyboardSettings`, `views.js:537`):
  - Tiap aksi punya tombol capture dan Reset; `keyreset` me-reset semuanya. Esc membatalkan capture.
  - Kalau kombinasi sudah dipakai: Replace mengosongkan aksi lain, Cancel mempertahankan yang lama.
  - Disimpan dengan `PUT /api/settings/keyboard` (map override lengkap), divalidasi `KEY_COMBO` dan cek duplikat (`config.py:49`).

---

## 8. Editor (`t-editor`, `index.html:254-670`, `editor.js`)

**Layout (grid `.ed`):**

```
+-----------------------------------------------------------------+
| Top bar: Back | Title/sub | brandnote | msg | Duplicate | Render |
+------------+----------------------------------+-----------------+
| Panel kiri | Preview head: fmt | lang | snap   | Panel kanan     |
| Words      |   grid | safe-area                | Caption | Crop  |
| Text       | Canvas preview (video + caption, | Hook | Brand    |
| Timing     |   hook, overlay, guide)          | Layers          |
|            | Transport: play, start/end,      |                 |
|            |   frame prev/next, mute, fs      |                 |
+------------+----------------------------------+-----------------+
| Timeline: toolbar (zoom, fit, split, cut, restore, snap, + Add) |
|   ruler | track video (strip) | caption | layer rows | audio    |
+-----------------------------------------------------------------+
```

- Pane bisa di-resize lewat `data-split` l, r, dan t (`editor.js:3012-3058`), dalam batas 220-460 px untuk panel samping dan 170-640 px untuk timeline.
- Ukurannya disimpan di `localStorage` key `clipx.pane.{l,r,t}`. Panah keyboard menggeser 16 px.

### 8.1 Simpan, undo, dan redo

- `patchClip(body, key)` (`:654`) mengirim `PATCH clips/{cid}`. Style project dikirim dengan `PATCH /api/projects/{pid} {style}` (`:674`), dan edit tab Brand dengan `PUT /api/projects/{pid}/branding` (`:1216`).
- History (`:691`): `HIST_MAX = 100`. `CLIP_KEYS` = start, end, title, hook, description, crop, style, words, words_covered, words_deleted, cuts, splits, overlays, volume_keys.
- Undo/redo mengembalikan snapshot dengan mem-PATCH ulang bagian yang berubah (`:754-762`).
- Label undo diambil dari key-nya, misalnya `clip:volume_keys` menjadi "Audio keyframes" (`:447`) dan `words:typos` menjadi "Fix typos".
- Tombol Render (`:4615`): blur elemen aktif, flush semua save, pause, lalu buka Export dialog dengan `clipIds:[cid]` serta `fmt` dan `lang` saat ini.
- Tombol Duplicate (`:4605`): `POST clips/{cid}/duplicate`, lalu pindah ke editor klip salinan.

### 8.2 Preview head dan transport

| Kontrol | Hook | Efek |
|---|---|---|
| Format | `fmt` (`:2830`) | `outSize(fmt)`. Pane layout dihitung ulang (`reDst`), lalu guide dan crop hint digambar ulang. |
| Bahasa | `lang` (`:2921`) | `GET /api/projects/{pid}/words?lang=`. Panel Fix typos ditutup. |
| Snap | `tsnap` (`:1924`) | Toggle `snapOn`, disimpan di `localStorage` key `clipx.snap`, sinkron dengan menu View. |
| Grid / safe area | `tgrid`, `gbtn`, `glist`, `gzones` (`:1273-1285`) | Pilihan zona disimpan di `clipx.guideZones`. |
| Transport | `play`, `tpstart`, `tpend`, `tpprev`/`tpnext` (1/30 s), `mute`, `fs` | Bar fullscreen: `fsplay`, `fsback`/`fsfwd` (±5 s), `fsseek`, `fsexit`. |

### 8.3 Panel kiri: Words

| Kontrol | Hook | Efek |
|---|---|---|
| Daftar kata | `words` (`:3342`, keydown `:3351`) | Pilih satu kata (`wordSel`). |
| Edit kata | `wtext` (kosong ditolak), `wstart`, `wend`, `wsetstart`, `wsetend`, `wplay` | Mengubah teks dan timing kata terpilih. |
| Style kata | `wcolor`, `wsize` (pengali), `wbold`, `wclear` | Disimpan di `style.words`. |
| Hapus | `wdel` | Kata dihapus dan diberi tombstone di `words_deleted`. |
| Add at playhead | `wadd` (`:3409`) | Kata baru di posisi playhead. |
| Reset to transcript | `wreset` (`:3422`) | Buang edit manual. |
| Fill missing subtitles | `wfill` (`:2869`) | `Jobs.run clips/{cid}/fill-subtitles {lang}`, hanya bahasa source. Selama job jalan, PATCH kata dibalas 409. |
| **Fix typos** | dibuat di JS (`:3212`), disisipkan setelah `wfill` | Lihat alur di bawah. |

Simpan kata: `PATCH {words:{lang:[...]}, words_covered, words_deleted}` (`:3199`).

**Alur Fix typos** (`editor.js:3211-3288`):
1. Klik tombol. Kalau `fillJob` atau `typoJob` sedang aktif, tidak terjadi apa-apa.
2. `save.flush()`. Kalau ada `wordsSaveError`, proses berhenti.
3. `Jobs.run clips/{cid}/typos {lang, ids?}`.
   - `ids` hanya dikirim kalau ada seleksi kata di timeline (`tlSel`). Label tombol menjadi "Fix typos (N selected)".
   - Validasi server: maks 2000 id, dan id yang tidak dikenal menghasilkan 400.
   - Server memprosesnya per batch 100 kata.
4. Panel review (`section` di atas `words`) menampilkan "Checking…". Cancel atau Esc (capture) menutup panel dan memanggil `POST /api/jobs/{id}/cancel`.
5. Job done: `typoReview` mencocokkan `result.corrections` dengan kata yang masih utuh. Tiap baris berupa checkbox "lama → baru".
6. **Accept selected**: `typoWords(...)` mengganti teks saja, timing tidak berubah. Lalu `saveWords("words:typos")` menjadi satu langkah undo. Kata berdurasi nol ditolak.
7. Mengganti bahasa juga menutup panel.

### 8.4 Panel kiri: Text dan Timing

| Kontrol | Hook | Efek |
|---|---|---|
| Hook | `htext` (`:1396`) + `hcount` | `PATCH {hook}`, `hook_score` dikosongkan. |
| Description | `desc` (`:1397`), `dcopy` | `PATCH {description}`, atau salin ke clipboard. |
| Regenerate | `hgen`, `dgen` (`:1420-1421`) | `POST clips/{cid}/hook {fields:[field]}`. |
| Start/End | `tstart`, `tend`, `data-nudge` (±0.1, ±1), `tlen` | `PATCH {start, end}`. |
| Title | `ttitle` (`:4589`) | `PATCH {title}`. |

**Regenerate hook** (`llm.py`, editor `~:1294`):
- 6 kandidat per panggilan, maks 2 panggilan LLM. Panggilan kedua hanya kalau skor terbaik di bawah 80.
- Hook lama dipertahankan kalau skornya lebih tinggi.
- Respons berisi `hook_candidates` dan `hook_retained`. Kandidat muncul sebagai tombol di bawah field hook (`els.htext.parentElement.after(hookChoices)`); tiap klik = satu langkah undo.
- Pemilihan yang sama juga dipakai saat analyze.

### 8.5 Panel kanan: Caption

- `scope` (`:3090`): style ditulis ke project (`PATCH project {style}`) atau ke klip (`PATCH clip {style}`). `resetclip` (`:3098`) menghapus style klip.
- **Preset caption (8):** Clean, Bold, Highlight, Karaoke, Typewriter, Serif, Handwritten, Neon (`core.js:104`).
  - Handwritten mencoba font Ink Free, lalu Segoe Script, Segoe Print, dan Bradley Hand ITC. Kalau tidak ada satu pun yang terpasang, muncul error "No handwritten font installed".
- Field: font, animation, colors, `active_mode`, fill, size, outline, shadow, `shadow_blur`, x, position, `max_words`, bold, `stylecase` (`:3125`, nilai `case`).
- `stylesclear` (`:3131`) membuang style per kata; `stylesdeselect` (`:3132`) membatalkan seleksi.

### 8.6 Panel kanan: Crop (seg `mode`, `:3748`)

Mode yang ada: `blur`, `center`, `face`, `manual`, `split`, `free`, `layout`, `transform`.

| Mode | Kontrol | Keyframe |
|---|---|---|
| blur / center / face / manual | `czoom` (`:4334`, 1-4), `cy` (`:4338`), `cx` (`:4343`), `kfadd` (`:4344`), `kfdel` (`:4345`), Auto track `track` (`:4522`) | Ya |
| split | `spratio`, `splock`, `spswap`, `spreset` (`:3844-3850`) | Statis |
| free | `fpreset`, `flock`, `freset` (`:3953-3963`) | Statis |
| layout | `ltpl`, `lbg`, `lmo`, `lcolor`, `lbc`, `lgap`, `lrad`, `lbor` (`:4088-4104`); `lfaces` (`POST clips/{cid}/faces`); `ltrack` (`POST clips/{cid}/track-face {box}`, bisa di-abort); `lpresets`/`lsave` (`/api/layout-presets`) | Statis |
| transform | dibuat di JS | Statis |

**Keyframe crop:**
- Formatnya `[t, x, y, scale]`. Format lama `[t, x]` memakai `crop.y` dan `crop.zoom` global.
- Edit dalam jarak 15 ms dari playhead memperbarui key yang ada; selain itu membuat key baru.
- Maks 80 key; kelebihannya ditolak.
- Ada satu bar keyframe bersama (`~:3455`), tetapi key disimpan terpisah per mode.
- Mode statis menampilkan catatan di UI.

**Auto track:**
- `Jobs.run clips/{cid}/track`, di queue track tersendiri.
- Hasilnya di-merge hanya kalau crop tidak berubah selama job jalan (`cropRevision` vs `trackRevision`, `:4662`).
- Server memakai CAS guard (`pipeline.py:226`) dan melewati merge kalau crop atau trim berubah.

**PATCH `{crop}`** hanya menerima mode, keyframes, motion, zoom 1-4, y 0-1, split, rect, layout, dan transform. Keyframe divalidasi `face.crop_keyframes`.

### 8.7 Panel kanan: Hook, Brand, dan Layers

- **Hook:** `hon` (`:1376`), `hshape` (`:1377`), preset, font, colors, size, `box_opacity`, y, duration, tilt, animation. Semua ditulis ke branding hook project lewat `setHook`.
  - Preview: `core.js` `paintHook`/`hookShapeGeometry`, dengan animasi Slam lewat `hookSlamFrame` (`core.js:167`) di rAF tanpa alokasi per frame.
- **Brand:** `brandbox` berisi `brandingEditor` dengan override project.
- **Layers (overlay):**
  - Menu `ovadd`/`ovlist` (`:2628-2641`), `data-add` = text, image, video (PiP), cutout. Maks 30, dengan catatan batas di `ovlim`.
  - Field: `ovtxt`, `ovcolor`, `ovsize`, `ovw`, `ovop`, `ovvol`, `ovmute`, `ovsrcin`, `ovstart`, `ovend`. Semua lewat `ovEdit`, lalu `PATCH {overlays}`.
  - `ovup`/`ovdown` mengatur urutan z, `ovdel` menghapus.
  - Cutout: `Jobs.run clips/{cid}/cutout {box, model, overlay_id, x, y, w}`. Model `fast` (MediaPipe selfie) atau `quality` (U2NetP). `ovrebuild` dipakai kalau `ovstale`.

### 8.8 Timeline

| Elemen | Efek |
|---|---|
| `timeline` klik/drag | Seek. Playhead mengikuti pointer, video seek di-throttle rAF (`fastSeek` saat drag, presisi saat dilepas) (`:1992`). |
| `tzoom` (1-24), `tzin`, `tzout`, `tfit` | Zoom timeline. |
| `tsplit`, `tcut`, `trestore` | Mengedit `splits` (detik source, maks 500) dan `cuts` (maks 50). |
| Tepi `tclip` (kiri/kanan) | Trim start/end. |
| Strip dan waveform | `GET clips/{cid}/wave?n=` dan strip sprite. Kepadatan 12/24/40 frame dan 600/1200/2000 peak menyesuaikan zoom (`:1648`). |
| **Snap** | `snapTargets` (`:1978`): 0, akhir, playhead, volume key, split, awal cut, tepi overlay, tepi blok caption. Toleransi 8 px (`timelineSnap`). Alt menonaktifkan snap sementara. Garis `tl-snap-line` muncul saat snap kena. |
| **Volume keyframe** | Tombol diamond `audio-key-toggle` di header track audio (`:1614`) toggle key di playhead (±15 ms). Key `{t, gain}`, gain 0-2, maks 200 (`:1634`). Titik `audio-key` bisa di-drag, dan Delete menghapus key terpilih. Preview gain lewat WebAudio `audioGain` (`:1602`). Disimpan `PATCH {volume_keys}`, label undo "Audio keyframes". |
| Layer rows | Overlay per baris, drag start/end dan pindah baris. |

### 8.9 Shortcut (`config.py:32`, handler `editor.js:2789`)

Shortcut tidak aktif saat fokus ada di `input`, `textarea`, `select`, `[contenteditable]`, atau `dialog`.

| Aksi | Default | Efek di editor |
|---|---|---|
| save | Ctrl+S | Flush semua save (`app.js:63`). |
| undo / redo | Ctrl+Z / Ctrl+Y, Ctrl+Shift+Z | History. |
| split | S | `doSplit()` di playhead. |
| delete | Delete, Backspace | Prioritas: volume key, lalu overlay terpilih, lalu segmen, lalu kata terpilih (tombstone). |
| select_all | Ctrl+A | Pilih semua blok caption. |
| fullscreen | F | `toggleFs()`. |
| frame_prev / frame_next | Comma / Period | ±1/30 s. |
| seek_start / seek_end | Home / End | Ke 0 atau akhir. |
| play | Space | Play/pause. |
| (tetap) | Esc | Bersihkan seleksi; tutup popup, panel typos, dan rail. |

Override disimpan di `keyboard.json`; string kosong menonaktifkan aksi.

---

## 9. API (`web.py`)

Kolom S/J: S = sync, J = job.

| Method dan path | Kegunaan dan field | S/J |
|---|---|---|
| GET `/api/config` | Config untuk UI (tanpa key; hanya `has_key` dan `key_hint`), providers, formats, fonts, shortcuts, `llm_ready` | S |
| GET `/api/fonts` | Daftar font | S |
| PUT `/api/settings/keyboard` | Map override shortcut | S |
| POST `/api/settings/output` | `output_dir` (absolut, sudah ada) | S |
| POST `/api/settings/models` | Daftar model provider | S |
| POST `/api/settings/test` | Tes chat, opsional `?model=` | S |
| POST `/api/settings` | Setting LLM dan `gpu:{enabled}`, menulis `.env` | S |
| GET `/api/gpu`, POST `/api/gpu/detect` | Status dan deteksi GPU | S |
| GET `/api/projects` | List project | S |
| GET `/api/renders` | Gallery: q, range, sort, offset, limit ≤200 | S |
| POST `/api/projects/file` | `path` | S |
| POST `/api/projects/upload` | Multipart `video` | S |
| POST `/api/projects/url` | `url`, `cookies`; bisa mengembalikan `project_id` | J (`import`) |
| POST `/api/projects/url/analyze` | Opsi analyze + `url` + `cookies` + `transcript` | J (berantai) |
| GET / PATCH / DELETE `/api/projects/{pid}` | GET menambahkan `branding_effective`; PATCH menerima post_tags, post_source, export, container, name, style, options; DELETE 409 kalau ada job | S |
| POST `.../posts/apply` | Susun ulang deskripsi semua klip | S |
| POST `.../analyze` | `AnalyzeInput` | J |
| GET / PUT `/api/branding` | Branding global | S |
| PUT `/api/projects/{pid}/branding` | Override project; `{}` = reset | S |
| GET `/media/branding/watermark` | `?pid=` atau `?global=1` | S |
| POST `.../clips` | start, end, title | S |
| PATCH `.../clips/{cid}` | hook ≤120, description ≤2200, title, start, end, selected, crop, style, words, words_covered, words_deleted, cuts, splits, volume_keys, overlays, caption_anchor, timeline (`null` = hapus); 409 saat fill-subtitles | S |
| DELETE `.../clips/{cid}`, POST `.../duplicate` | - | S |
| POST `.../hook` | `fields` (hook, description); 429 kalau sibuk | S (LLM) |
| POST `.../fill-subtitles` | `lang` | J |
| POST `.../faces` | Sampling wajah untuk layout | S |
| POST `.../track` | Face track (queue track) | J |
| POST `.../track-face` | `box` | S |
| POST `.../typos` | `lang`, `ids?` (≤2000) | J |
| POST `.../subtitles` | `fmt`, `lang`, `format`; mengembalikan path | S |
| POST `.../cutout` | box, model, overlay_id, x, y, w; 400 pada timeline non-foldable | J |
| POST `.../clips/{cid}/speakers` | `lang`; hasil `{speakers, tracks_needed, method}` (§16.00) | J (`speakers`) |
| POST `.../translate` | `lang` | J |
| POST `.../render` | clip_ids, formats, lang, export, container, output_dir, plain | J |
| POST `.../estimate` | clips, formats, export | S |
| POST `.../transcript/srt` | `path` atau `content`, `language` | S |
| DELETE `.../renders/{rid}` | `?missing_only` | S |
| GET `.../words` | `?lang=` | S |
| GET `.../clips/{cid}/wave` | `?n=` | S |
| GET / POST `/api/layout-presets`, DELETE `/{id}` | CRUD preset layout | S |
| GET `/api/models`, POST `/api/models/{id}/download` | Model cutout `fast` dan `quality` | S / J (`model`) |
| GET `/api/jobs`, `/api/jobs/{id}` | `?active=1` | S |
| POST `/api/jobs/{id}/cancel` | - | S |
| POST `/api/dialog/open` | `kind` | S |
| POST `/api/reveal` | `pid` + `rid` atau `path` | S |
| GET `/media/...` | source, thumb, strip, render-thumbs, overlay, renders (`?download=1`) | S |

---

## 10. Sistem job (`web.py:70-205`, `core.js`)

- **`Job`:** id, kind, project_id, status (`queued`, `running`, `done`, `error`, `cancelled`), stage, message, progress, error, result, model, cancel (Event), source_url.
- **`_submit(kind, pid, work, prepare)`:**
  - 503 kalau server sedang berhenti.
  - 409 "project has an active job" kalau project sibuk.
  - 429 kalau queue penuh.
- **Worker:** dua thread, `clipx-worker` (queue utama) dan `clipx-track` (queue face track).
- **Progress:** `_event(job, {stage, message, progress})`. `_prune` menyimpan 50 job selesai terakhir.
- **Cancel:** Event di-set. Job yang masih queued langsung `cancelled`, dan ffmpeg ikut dibunuh lewat `child_process`.
- **Shape `result`:** translate → `lang`, cutout → `overlay`, fill-subtitles → `added`, typos → `corrections`, analyze → `count`, speakers → `{speakers, tracks_needed, method}`.
- **Client:**
  - `Jobs` mem-poll `GET /api/jobs?active=1` tiap 1 s, mundur sampai 10 s.
  - `Jobs.on(cb)` mengembalikan fungsi unsubscribe. `Jobs.forProject(pid)` mengembalikan job aktif project.
  - `KIND` (`core.js:93`) memberi label job (`typos` sedang ditambah fixer, lihat §15).

---

## 11. Pipeline (`pipeline.py`)

**Analyze (`:119`):**
1. Status menjadi `analyzing`, lalu video di-probe.
2. Transcript: `transcript.json` dipakai ulang kalau modelnya sama atau berasal dari `srt`. Kalau tidak, `transcribe` dijalankan (progress 0.03-0.70).
3. `suggest_clips` (0.72) dengan direction, count, dan tags. Kalau ada prompt tetapi tidak ada bagian yang cocok, job error "No part matches the prompt."
   - Ranking viral memakai `min(2N, N+10)` kandidat.
4. `snap_edges` (`:90`): tepi klip di-snap ke akhir kalimat atau jeda ≥0.6 s, dengan pad 0.15 s, dalam batas min/max. Rentang waktu eksplisit dari prompt tidak di-snap (`:101`).
5. `score_hook`. Kalau band-nya WEAK dan LLM tersedia, `write_hook` dicoba sekali lagi dan yang lebih baik dipakai. Kegagalan di sini tidak membatalkan analisis (`:170`).
6. Tiap klip diberi id baru, `selected:true`, deskripsi berisi tags dan sources, `crop {mode:"blur", keyframes:[]}`, `style:null`.
7. Terjemahan lama dibuang kalau transcript baru atau bahasanya berubah (`:184`).

**Job lain:**
- **fill_subtitles (`:200`):** `transcribe_range`. Kata hanya di-merge kalau tidak overlap (±0.08 s) dengan kata yang ada atau tombstone. Id baru mulai dari 1.000.000, maks 5000 kata.
- **track (`:243`):** `face.track` menghasilkan keyframe, lalu mode menjadi `manual`. Dilewati kalau user mengubah crop atau trim selama job.
- **translate (`:262`):** menulis `transcript.<lang>.json` dan menambahkan bahasa ke `languages`.

**Render (`:281`):**
- `plain`: format `source`, branding kosong, variant `plain`.
- Tiap (klip, format): render ke `*.partial.<container>`, lalu `os.replace` ke nama final.
- Kata = `effective_words(transcript, manual, covered, deleted)`. Style = `{**project.style, **clip.style}`.
- Render baru menggantikan render lama dengan (klip, format, lang, variant) yang sama, dan file lamanya dihapus (`:319-328`). Setelah itu file di-copy ke tujuan export (§5).

### 11.1 Urutan graph render (`reframe.render_clip`, `reframe.py:593-779`)

1. Validasi: `0 <= start < end`, ukuran genap ≥8, zoom 1-4, y 0-1, cuts (`validate_cuts`), volume_keys (maks 200, jarak ≥1 ms, gain 0..2).
2. Tentukan mode efektif:
   - mode `source` = plain export;
   - aspek sama dan tanpa animasi berubah menjadi `scale`;
   - center/face/manual dengan zoom 1 dan source lebih sempit dari frame jatuh ke `blur`;
   - split di frame landscape jatuh ke `blur`.
3. Keyframe crop:
   - `face.crop_keyframes` untuk blur, center, face, dan manual;
   - mode `face` tanpa key menjalankan `track` langsung, dan kalau gagal jatuh ke center/blur;
   - cut di-remap ke ekspresi waktu `crop_time`.
4. ASS (`build_ass`, `captions.py`): caption (layer 50), hook (layer 51), text overlay (layer 10+).
   - Font di-copy ke `fonts-*` temp untuk `fontsdir`.
   - Hook `animation:"slam"` memakai `vfx.hook_slam_tags` (`captions.py:583`).
5. `filter_graph` (`:324`): crop/scale/blur/split/layout/transform, lalu overlay media, lalu `subtitles=<ass>`, menghasilkan label `[v]`.
6. `_branding_graph` (`:782`), memanggil `_legacy_branding_graph` (`:843`):
   - watermark `overlay`;
   - intro, main, dan outro di-normalisasi `scale+pad`, `fps=30`, `setsar=1`, `yuv420p`, audio `aresample=48000`, stereo;
   - lalu digabung dengan `concat`.
   - Kalau semua fitur VFX mati, keluaran ini **byte-identik** dengan versi lama.
7. VFX (kalau aktif):
   - transition `dissolve`: `concat` main+outro diganti `vfx.outro_transition_graph` (`xfade` dan `acrossfade`, plus overlay hex opsional), dan total durasi berkurang sebesar durasi transisi;
   - CTA: `vfx.cta_ass` menulis `*.cta.ass`, dipasang sebagai `subtitles` kedua **setelah** concat/xfade sehingga waktu ASS = waktu output;
   - SFX: `vfx.sfx_mix_graph` di `[a]` final.
8. Overlay audio (PiP): `adelay` + `amix normalize=0`, hanya ke klip utama (`:744`).
9. Cuts: `select`/`aselect` + `setpts` di awal graph.
10. Volume keys: `volume='1+…':eval=frame`, dipecah per 12 term (`:580`).
11. fps export (`source` atau angka); 10-bit mengganti `yuv420p` dengan `yuv420p10le`; lalu `setparams=colorspace=bt709`.
12. `render()` (`:456`): graph ditulis ke file temp dan dipakai lewat `-/filter_complex`. Progress dibaca dari `-progress pipe:1`. Audio `-b:a 192k`; mp4/mov memakai `+faststart`. Kalau encoder GPU gagal, render diulang di CPU.

---

## 12. VFX dan SFX (`clipx/vfx.py`)

| Fungsi | Isi |
|---|---|
| `hook_slam_frame(t, duration)` | Kurva scale/alpha/motion. Logika yang sama ada di `core.js:167` `hookSlamFrame` untuk preview. |
| `hook_slam_tags(duration)` | Tag ASS: mulai `\fscx180\fscy225\blur8`, lalu 6 segmen `\t()` ease-out-expo menuju 100% dalam 0.35 s. Fade-out 0.5 s terakhir dengan `\fad` + `\t(\fscy145\blur8)`. |
| `outro_transition_graph(main, outro, dur, hex, size)` | `[mainv]`/`[outrov]` → `fps=30,settb=AVTB,setsar=1,yuv420p` → `xfade=transition=fade:duration=d:offset=main-d`. Audio `acrossfade=d:c1=tri:c2=tri`. Hex: 1 frame `color`+`geq` (270x480, alpha ~25%, warna `#ffd166`) di-`loop` dan di-scale, fade in/out sepanjang jendela transisi, `overlay` dengan `enable=between(t,offset,main)`. |
| `sfx_mix_graph(audio, sounds, duration, main_gain, sfx_gain)` | Semua jalur `aresample=48000,aformat=fltp:stereo`. Main dikali `main_gain`; tiap SFX `asetpts`, dikali `sfx_gain`, lalu `adelay=ms`. Semua digabung `amix normalize=0:duration=first`, lalu `alimiter=limit=0.95`, lalu `atrim`. |
| `cta_ass(path, size, total, outro_start, cta, click_at)` | Kursor panah (vector `\p1`) bergerak 0.6 s dari offset (+120 px) ke (x, y), menekan (scale 90% selama 0.12 s), dan ring pulse 0.4 s. Layer 89-90. Default `click_at` = total - 1.5 s, di-clamp ke jendela outro. |
| `compose(main_video, outro_path, hook_text, sfx_hook_path, sfx_transition_path, sfx_click_path=None, main_gain=1.0, sfx_gain=1.0, *, out)` | Entry standalone. Membangun branding (outro dissolve + hex, hook slam, sfx), `validate_branding`, lalu `render_clip` 1080x1920. Jalur kodenya sama dengan render normal. |

**Waktu SFX** (`reframe.py:826`):

| SFX | Diputar di |
|---|---|
| hook | Awal **klip utama**, yaitu setelah intro kalau ada |
| transition | Batas main→outro: `intro + main - overlap` (offset xfade untuk dissolve, batas concat untuk cut) |
| click | `click_at` |

**Keputusan teknis:**
- Audio memakai 48 kHz stereo (bukan 44.1 kHz) karena graph yang ada sudah 48 kHz.
- `normalize=0` supaya suara utama tidak ikut mengecil, ditambah limiter untuk mencegah clipping.
- Main audio fade di akhir hanya saat dissolve (lewat acrossfade).

---

## 13. Model data

**`project.json`:**
- Field dasar: `id`, `name`, `created`, `updated`, `status` (new, analyzing, ready, rendering, error), `error`, `language`.
- `source {path, original, duration, width, height, owned}`.
- `languages[]`.
- `options {direction, count, min_seconds, max_seconds, title_language}`.
- `style {max_words, case, ...}`; key lama `uppercase` dimigrasi ke `case`.
- `clips[]`, `renders[]`, `post_tags[]`, `post_source[]`.
- Opsional: `export`, `container`, `branding` (override).

**Render:** `id`, `clip_id`, `format`, `lang`, `variant`, `file`, `created`, `duration`, `container`, `export`, dan setelah copy `exported`, `exported_name` (atau `export_error`).

**Clip:**

| Key | Isi |
|---|---|
| `id`, `title`, `reason`, `start`, `end`, `selected` | Dasar klip |
| `score` | Skor viral dari LLM |
| `hook`, `hook_score {verdict, band, tip}` | Hook dan skor heuristiknya |
| `description` | Deskripsi post |
| `crop {mode, keyframes, motion, zoom, y, split, rect, layout, transform}` | Keyframe `[t, x, y, scale]` |
| `style` | Boleh null; `style.words` = override per kata |
| `words{lang:[{w,s,e,i}]}`, `words_covered{lang}`, `words_deleted{lang}` | Kata manual, rentang yang tertutup kata manual, dan tombstone |
| `cuts[[a,b]]` | Maks 50 |
| `splits[]` | Detik source, maks 500 |
| `volume_keys[{t,gain}]` | Maks 200, gain 0..2 |
| `overlays[]` | Maks 30, urutan = z: id, kind, path, x, y, w, opacity, start, end, src_in, mute, volume, `cutout{box, model, start, end, cuts}` |

---

## 14. Batasan yang disengaja (`ponytail:`)

| Lokasi | Batas |
|---|---|
| `background.py:177` | Cutout memakai satu box source tetap, maks 720p 30 fps |
| `captions.py:393` | Reveal typewriter per codepoint, bukan grapheme |
| `export.py:81` | Alpha VP9 hanya 8-bit; alpha lebih diprioritaskan daripada `ten_bit` |
| `face.py:329` | BlazeFace butuh input persegi; pane lebar/tinggi di-tile |
| `llm.py:86` | Hanya rentang jam/detik eksplisit di prompt yang di-parse |
| `llm.py:328` | Skor hook = heuristik, bukan prediksi views |
| `project.py:208` | Gallery hanya menampilkan render terbaru per klip/format/lang/variant |
| `reframe.py:589` | Volume: maks 12 interval linear per filter, 200 key |
| `reframe.py:744` | Audio overlay hanya ke klip utama |
| `reframe.py:864` | Gambar watermark yang tinggi dibatasi setinggi frame |
| `reframe.py:887` | Outro berupa gambar diam selalu 3 s |
| `web.py:930` | Gate idle per project juga memblok render dan fill |
| `transcribe.py:50` | Satu buffer PCM per rentang klip |
| `vfx.py:27` | libass tidak punya directional blur; didekati dengan stretch `\fscy`, `\blur`, dan ghost |
| `vfx.py:40` | Grid hex dibuat dalam resolusi rendah lalu di-scale |
| `editor.js:323` | Hanya token yang punya timing |
| `editor.js:933` | Background blur tidak ikut di-scale oleh motion |
| `editor.js:1648` | Sprite maks 40 frame, waveform maks 2000 peak |
| `editor.js:1782` | Segmen video urut source di mode lama; reorder lewat `clip.timeline` (§16.00) |
| `timeline.py` `PLAN_FPS` | Klip timeline di-plan 30 fps; export 60 fps non-foldable menggandakan frame |
| `web.py` speakers job | Auto split suara maks 2 speaker, heuristik numpy |
| `editor.js:2541` | Satu box cutout tetap |
| `editor.js:3591` | Pane dengan aspek variabel tetap statis |

**Belum didukung:**
- Retype manual beberapa kata sekaligus (`wordSel` hanya satu kata).
- Keyframe crop untuk mode free/split/layout/transform.
- Reorder segmen video hanya lewat timeline (§16.00).
- Mute per rentang.
- Lompatan di cut sesekali menampilkan 1-2 frame di preview.
- Preview text overlay masih perkiraan.

---

## 15. Cacat yang diketahui

| Cacat | Status |
|---|---|
| `desktop.py:192/199` memakai `Path` tanpa import `pathlib`, sehingga dialog `sfx`/`outro` error `NameError` | Sudah diperbaiki (`desktop.py:12`), tes dialog di-mock |
| `core.js` `HOOK_DEFAULT` belum punya `animation:"none"` | Sudah diperbaiki |
| `core.js:93` `KIND` belum punya `typos`, sehingga label job tampil "Job" | Sudah diperbaiki |
| Mojibake di `app.js:54` (judul dokumen) dan `core.js:744` (`formatLabel`) | Sudah diperbaiki: escape `\u00b7` |
| README menyebut "Remove background"; di kode namanya Cutout overlay | Dokumentasi |

---

## 16. Update terakhir

### 16.000 Redesign V2 Milestone 1 (masuk build 24 Nov 2026 01:17, belum dites user)

Build: `.\build.ps1` exit 0, `dist\Cliepp\Cliepp.exe` 24,913,194 byte, total 811.43 MiB.

Blueprint: `REDESIGN_CLIEPP_V2.md`. Hanya `clipx/static/{app.css,app.js,index.html,views.js,editor.js}` yang diubah, plus backend 720p.
- **Bounce:** `style.animation:"bounce"` dan `branding.hook.animation:"bounce"`; tag masuk persis `\fscx100\fscy100\move(x,y+40,x,y,0,300)\t(0,120,\fscx112\fscy112)\t(120,220,\fscx96\fscy96)\t(220,300,\fscx100\fscy100)`, dengan `x,y` posisi akhir (piksel output), offset 40 px tetap. Caption memakai waktu relatif awal chunk (bukan restart tiap kata); hook termasuk box mengikuti gerak yang sama. `style.phrase_gap` float 0.2..2 detik, default 0.7; 0.35 memisah chunk pada jeda 0.5 detik. Key hilang mempertahankan ASS lama.
- **Frontend Bounce/jeda (belum di-build):** pil "Pantul" di caption dan hook, opsi `bounce` di select animasi, preview CSS `cap-bounce` (0.3 s, 40px naik, skala 112/96/100%). Slider "Jeda antar frasa" (`data-s="phrase_gap"`, 0.2..2); `chunkWords`/`captionEvents`/`timelineCaptionEvents` di `editor.js` menerima `gap` (default 0.7). Default tetap 0.7; 0.35 dipilih manual.
- **M2-M4 gap-fill (belum di-build):** divider canvas + badge %, drag Y subtitle/hook dengan snap tengah, 6 kartu layout + terapkan ke klip terpilih, preset Pijar/Komik, baris overlay di timeline (reorder/split/trim), 5 kartu efek di Segmen, popover junction dibatasi viewport.
- **M3 backend (belum di-build):** kontrak `%TEMP%\opencode\m3b-contract.md`. Field opsional `timeline.blocks.{hook,logo,banner}{start,end}` memakai detik output klip utama (sebelum intro/outro); `segments[].track_id` + `tl_start` menambah video source yang sama, cover frame dan overlay sesuai rentang. Track video ekstra default `muted:true` hanya untuk audio; `false` mencampur audio dengan speed/volume/mute segmen. `timeline.z` berisi id bottom-to-top (overlay, track video ekstra, `captions`, `hook`, `logo`, `banner`); item yang tidak disebut tetap berurutan di bawah item yang disebut. Z eksplisit memecah ASS menjadi satu burn per grup teks, sehingga biaya subtitle bertambah. `timeline.captions["segment_id:first_word_i"]={start,end,track_id?,style?}` memisah occurrence caption dan memberi rentang/style/track mandiri; `breaks[]` lama tetap berlaku. ASS/SRT mengikuti override. Tanpa field baru, hash ASS/graph lama tetap sama. Batas: 30 total segmen, video ekstra tanpa transisi/gap, bukan sumber video baru, tanpa edit teks atau z per occurrence.
- **M3 frontend (belum di-build):** `timeline.js`/`editor.js`/`app.css`. Row Hook/Logo/Banner (geser, trim kiri/kanan), tambah track video + drag vertikal segmen, mute/lock/rename/reorder track, reorder row menulis `timeline.z`, split caption jadi occurrence mandiri; semua lewat undo/redo. Preview transisi masih badge, bukan simulasi FFmpeg. Tes baru `qa-m3f\{contract,history,preview}.test.js` (21 vektor Python/JS + 4 ASS).
- **QA orchestrator:** 5 JS exit 0, 15 suite JS exit 0, `check.py` **1705 lulus** exit 0, scan 0. Visual belum dicek. Masuk build 24 Nov 2026 15:11 (811.49 MiB).
- **Polish UI (build 24 Nov 2026 16:43, 811.50 MiB):** toolbar timeline satu baris 48px tanpa scroll, dikelompokkan edit/susun/track/zoom, aksi jarang di menu "Lainnya", label Indonesia. Header track satu grid (handle, nama, aksi kanan) tinggi 32px; baris diamond jadi "Titik volume". Popover "Project dan hasil" satu kolom lima bagian tanpa kotak bertingkat; daftar hasil rata kiri, Hapus `--err`. Rail kiri tidak memotong label; Brand/Lapisan teks saja. Tes `qa-polish\studio-polish.test.js`. QA orchestrator: 16 suite JS exit 0, `check.py` 1705 exit 0, scan 0.
- **Revisi user 26 Nov (build 26 Nov 2026 00:19, 811.50 MiB, belum dites user):** badge % divider canvas dihapus (garis tipis 2px, angka hanya di `aria-valuetext`). Tab inspector/dock English (Transcript, Captions, Text, Hook, Layout, Crop, Brand, Layers, Segments, Duration; grup Layout / Text & Hook / Effects & Audio). Tombol Mute/Unmute lebar tetap 84px. Popover "Format & bahasa" gap 24px. Editor kata jadi popup 16px rounded tengah di bawah kata (judul kata + waktu, tombol tutup, Esc), sembunyi saat kata keluar area scroll. Dialog Export English. Pengaturan bahasa app belum dibuat. Tes hook-snapshot diubah ke "tidak ada hook hilang".
- **Palet Obsidian & Champagne** (`app.css:1-52`): token blueprint (`--bg-base`, `--accent-primary #F5C451`, ...). Nama lama (`--panel`, `--accent`, `--line`, ...) jadi alias. `--err #F0857A` dan `--ok #8FD694` tetap beda dari aksen.
- **Routing:** `#/new` dan `#/history` = `t-new` (Beranda: sumber, "Opsi Tambahan", riwayat project). `#/project/...` dan `#/editor/...` = `t-studio`: `t-project` jadi daftar klip kiri, `t-editor` jadi workspace (canvas, timeline, inspector 3 tab). Transkrip dan Aset pindah ke panel kiri. Template `t-history` dihapus.
- **Ganti klip:** menunggu simpan; undo/redo, posisi video, format, bahasa, dan tab inspector disimpan per klip.
- **Pengaturan:** `#/models` membuka modal tanpa melepas studio. 4 kartu provider (Gemini, Groq, OpenRouter lewat backend `custom`, Custom/Lokal), API key tersembunyi, Tes Koneksi.
- **Ekspor:** 3 preset. "Hemat Kuota" = `resolution:"720"` + 4 Mbps; dua lainnya `"1080"`. Kontrol teknis di "Pengaturan Video Lanjutan". Lihat §5 untuk `export.resolution`.
- **QA (dijalankan ulang orchestrator):** `node --check` 5 JS exit 0; 10 suite JS exit 0 (termasuk `qa-m2ui\studio.test.js` baru); hook 346 dipakai / 353 ada, 0 hilang; `check.py` **1638 lulus**, exit 0; scan CJK/mojibake 0.
- Belum dicek: semua tampilan, drag, dan modal di WebView.

**Perbaikan M1b (masuk build 24 Nov 2026 01:51, 811.44 MiB, belum dites user):**
- Alat project (cari ulang, buka folder, template, format, bahasa, terjemah, tambah klip) pindah ke menu "Project dan hasil" di topbar; panel Klip hanya filter, ekspor terpilih, dan kartu klip.
- Kolom header track timeline 184px; tombol mute/lock/eye tidak menyusut, nama ellipsis.
- Aset: satu kontrol per baris, slider selebar sisa panel; Logo/Intro/Outro/SFX/Seam/Banner jadi section lipat, hanya yang aktif terbuka. Aset punya tab Brand/Lapisan.
- Sub-tab inspector: `selectTab()` memilih panel langsung (dulu memilih grup, jadi klik tidak berefek).
- Cutout: tombol "Hapus latar (area terpilih)" di Efek & Audio, alur lama (box, job `cutout`, overlay).
- Modal Pengaturan dan Ekspor: tutup lewat X, Esc, atau klik backdrop; fokus kembali ke pembuka.
- QA orchestrator: 5 JS exit 0, 11 suite JS exit 0, `check.py` 1638 exit 0, scan 0.

### 16.00 Milestone 3 dan 4 (masuk build 22 Nov 2026 23:16, belum dites user)

Build: `.\build.ps1` exit 0, `dist\Cliepp\Cliepp.exe` 24,912,835 byte, total 811.41 MiB.

Rebuild 23:55: prompt analyze (`direction`) dinaikkan ke 12000 karakter (`web.py` `AnalyzeInput`, `index.html` `maxlength`); `llm.suggest_clips` meminta model mengabaikan format output dari prompt user dan tetap membalas JSON. `check.py` 1626.

Kontrak bersama: `%TEMP%\opencode\m34-contract.md` (di luar repo). Lane Python `[session ID removed]`, lane frontend `[session ID removed]`.

**Model data:** `clip.timeline` opsional `{magnet, tracks[], segments[], audio[], speakers[[s,e,n]], breaks[]}`.
- Tanpa `timeline` = jalur lama, byte-identik.
- Dengan `timeline`, `cuts` dan `splits` wajib `[]` (400 "timeline replaces cuts and splits").
- Batas:
  - 12 track;
  - 30 segmen utama;
  - 20 klip audio terpisah;
  - 6 speaker;
  - 500 break.
- Segmen `{id, src_start, src_end, speed 0.5..2, volume 0..2, mute, effect none|slow_zoom|shake|flash|vivid, transition_out {type none|fade|fadewhite|fadeblack|slideleft, duration 0.1..2}, gap}`.
- Gap hanya berlaku kalau magnet off.
- `speakers` dan `breaks` = waktu source ≥ 0, tidak dibatasi trim.
- Error diawali `timeline: `. `PATCH {timeline:null}` menghapus timeline.

**Rumus waktu:** `clipx/timeline.py` dan `clipx/static/timeline.js` berisi fungsi yang sama: `plan`, `src_to_out`/`srcToOut`, `out_to_src`/`outToSrc`, `remap_words`, `from_legacy`, `foldable(tl, start, end)`, `length`, `remap_keys`.
- Pembulatan `floor(x+0.5)` per frame.
- Durasi transisi di-clamp ke 40% dari segmen terpendek.
- Kecocokan JS dan Python diuji lewat 6 vektor `%TEMP%\opencode\m34-vectors.json` dengan toleransi 1e-9.

**Render (`reframe.render_clip`):**
- `foldable` true: timeline diubah jadi `cuts` dan memakai jalur lama (byte-identik).
- Kalau tidak, tiap segmen menjadi input ffmpeg sendiri (`-ss/-t`): `setpts/speed`, `fps`, `tpad` sampai 1 frame, `trim=end_frame`, lalu efek, lalu `atempo`. Sambungannya `concat` atau `xfade`+`acrossfade`. Hasilnya `[tlv][tla]` menggantikan `[0:v]/[0:a]`.
- Crop, layout, overlay, subtitle, dan branding tidak berubah.
- Keyframe crop, face, dan pane layout di-remap dengan lompatan di tepi segmen, maksimal 80 key.
- Audio terpisah: `atempo,volume,adelay`, lalu `amix normalize=0`.
- Plain export mengabaikan timeline.
- Batas teoretis jumlah input ffmpeg: 66.

**Caption:**
- Blok caption = chunk render, ditambah pemisahan saat speaker, break, atau segmen berganti.
- Layer ASS = `50 - rank` track teks. Track teks yang dimute menyembunyikan speaker-nya, dan `color` track menimpa warna utama.

**UI (`editor.js`):**
- Mode timeline menampilkan segmen, tombol junction `><`, klip audio terpisah, dan satu baris caption per speaker (rename, urut ulang, mute, lock).
- Tombol "Rapat" (magnet) dan "Pisah Pembicara".
- Panel dock baru "Segmen":
  - speed beserta preset;
  - 5 kartu efek;
  - volume dan mute;
  - Pisah Audio, Hapus segmen;
  - transisi ke segmen berikutnya (durasi efektif ditampilkan).
- Migrasi lazy di aksi timeline pertama: `{timeline: fromLegacy(clip), cuts:[], splits:[]}`. Klip lama dengan >30 potongan diblok dengan pesan.
- Undo memakai `timeline` di `CLIP_KEYS`.

**Pisah pembicara otomatis:** `POST /api/projects/{pid}/clips/{cid}/speakers {lang}`, job kind `speakers` (queue utama). Hasil `{speakers:[[s,e,n]], tracks_needed:[n], method}` dalam detik source; klip tidak ditulis. Frontend ("Otomatis") menulis `speakers` + track teks yang kurang sebagai satu langkah undo.
- `labels`: dipakai dulu. Prefix SRT (`Name:`, `[Speaker 2]`, `- `) disimpan sebagai metadata kata, tidak hilang saat edit manual.
- `voice`: PCM 16 kHz mono, 8 band log-spektrum (STFT) + median pitch autokorelasi per balok caption, 2-cluster deterministik.
- Dipisah hanya kalau: reduksi SSE ≥90%, rasio pitch ≥1.35, ≥4 balok. Selain itu 1 speaker.
- Batas: 6 label, 500 span, 5000 kata, klip ≤30 menit; `voice` maks 2 speaker (`ponytail:`, upgrade = model diarization).

**Keputusan setelah review oracle:**
- Plan selalu `PLAN_FPS = 30` (Python) = `TL_FPS = 30` (JS); filter `fps` export di akhir me-resample. Export 60 fps klip timeline non-foldable menggandakan frame (`ponytail:`).
- Run video: `tpad=stop=-1:stop_mode=clone` lalu `trim=end_frame=n`; gap `color` juga di-`trim` tepat.
- `slow_zoom`: `zoompan` terpusat dengan `settb` sebelumnya.
- Cap 80 key: dua key tepi per run dilindungi, hanya key dalam yang ditipiskan.
- Migrasi membuang potongan <0.1 s (cuts `[[2,3],[3.05,4]]` pada 0..10 → `[0,2],[4,10]`).
- `validate_cuts(..., minimum=.1, kept_min=1)`: default untuk PATCH user (cut 0.05 s tetap ditolak); jalur cutout/metadata/background memakai `minimum=1e-6, kept_min=.001`.
- Cut lama yang bersambung (`[[2,3],[3,4]]`) setelah migrasi dilipat jadi `[2,4]`: string `select` beda, frame dan durasi sama (diuji hash).
- Urutan z overlay = `layerOrder` (`editor.js:397`): media sesuai urutan array, semua teks ASS di atasnya. Disengaja, diuji.

**Preview (sinkron dengan render):**
- Caption dikelompokkan dulu, baru speaker yang dimute dibuang (sama dengan `build_ass`); layer dan warna per event.
- Magnet off: gap tampil hitam dan sunyi selama durasinya (`.tl-black`).
- Audio terpisah diputar di `tl_start` sesuai speed/volume; segmen yang di-detach membisukan video utama.
- Error migrasi/simpan timeline selalu muncul sebagai pesan.
- Bukti: `check.py` memuat `%TEMP%\opencode\m34-actions.json` (6 skenario dari helper editor asli: reorder, split+speed, gap, detach, speaker+mute, fade) dan merender tiap skenario: durasi, warna frame source, frame hitam di gap, ASS Dialogue (teks/waktu/layer/warna), dan beep audio terpisah (toleransi 50 ms). Generator: `node %TEMP%\opencode\qa-m34\actions.js`.

**Batasan:**
- Auto split suara maks 2 speaker; pisah manual tetap ada.
- Transisi di preview hanya badge.
- `atempo` membuat onset audio maju sampai ±45 ms di 0.5x; 25 ms di 1x.
- Overlay belum punya baris track di timeline; tetap lewat panel Lapisan.
- Overlay tidak ikut bergeser (ripple) saat segmen diubah.
- Cutout pada timeline non-foldable ditolak 400.
- Ikon lock sementara berupa huruf.

**QA (dijalankan ulang orchestrator):**
- `node --check` 5 file JS: exit 0.
- 9 suite JS: exit 0, termasuk `qa-m34\parity.test.js` (6 vektor) dan `timeline-pure.test.js`. Hook: 338 dipakai, semua ada.
- `check.py` **1624 lulus**, exit 0 (`CLIPX_HOME=%TEMP%\opencode\qa-m34verify`).
- Scan CJK/mojibake 31 file (`clipx\*.py`, `clipx\static\*.{js,css,html}`, `check.py`): 0.

Hasil ukur A/V di fixture `[2-4@2x] fade [0-2@0.5x]`: durasi plan, video, dan audio sama-sama 4.700 s.

Belum dicek sama sekali:
- tampilan dan drag di WebView;
- skenario end-to-end dari MASTER_PROMPT (import, analyze, reorder, Streamer Stack + Slam + SFX, export) di app;
- beban memori dengan banyak segmen pada video panjang.


### 16.0 Milestone 2 (masuk build 22 Nov 2026 20:15, belum dites user)

Build: `.\build.ps1` exit 0, `dist\Cliepp\Cliepp.exe` 24.883.850 byte, total 811,31 MiB.

Bagian 3-8 di atas menjelaskan susunan sebelum M2. Hook `data-el` dan handler masih sama; yang berubah adalah letak kontrolnya, seperti di tabel ini.

**Pengerjaan:** lane Python `[session ID removed]` (hanya mengubah `config.py`, `reframe.py`, `captions.py`, `vfx.py`, `web.py`, `check.py`) dan lane frontend `[session ID removed]` (hanya mengubah `clipx/static/*`).

| Area | Perubahan |
|---|---|
| Shell | Menu bar File/Edit/View dihapus. Nav sekarang 3 item: Beranda / Brand Kit / Pengaturan. Route history menjadi alias Beranda. Kalau API key belum ada, Beranda menampilkan kartu sambutan, tidak lagi redirect ke Pengaturan |
| Beranda | Gabungan `t-new` dan `t-history` ("Project Saya"). Cookies, import transcript dan Min/Max detik masuk ke "Opsi Tambahan" |
| Project | Grid kartu 9:16 dengan multi-select, tombol "Terapkan template ke semua" dan "Export Semua Terpilih" |
| Editor | Top bar 48px (clip switcher, Export), dock ikon kiri, player 9:16 dengan overlay safe-zone (Off/TikTok/Reels/Shorts), satu inspector kanan, timeline tidak berubah. Ada pane Layout (kartu template, opsi "Deteksi wajah"). Edit crop manual mengirim `template:null`. Preview canvas mengikuti `fit` dan `radius` pane |
| Export | 3 kartu preset, semuanya MP4/H.264/8-bit: Cepat (30 FPS, 4 Mbps), Seimbang (FPS sumber, 8 Mbps), Kualitas Tinggi (FPS sumber, 16 Mbps). Container/codec/FPS/bitrate/10-bit masuk ke "Pengaturan Video Lanjutan" |
| Pengaturan | Base URL masuk ke "Opsi Tambahan". Branding global dipindah ke halaman Brand Kit; override per project tetap ada |
| `config.py` | `LAYOUT_TEMPLATES` dan `resolve_layout_template`: `streamer_stack`, `reverse_stack`, `cinema_pip`, `dual_split`, `full_vertical`, `podcast_grid`. Default branding baru: `seam_handle`, `bottom_banner`, `hook.micro_zoom`, `outro.generate {enabled, channel, cta_text}` |
| `reframe.py` | Pane layout menerima `fit:"contain"\|"cover"` dan `radius` 0..120. Micro-zoom punch berupa pulsa sinus dengan puncak 1.05 di 0-0.35 s, aktif hanya saat hook `slam` dan `micro_zoom` on, lalu kembali tepat 1. Di mode layout hanya pane gameplay yang kena; mode lain kena sebelum overlay/ASS. Bottom banner digambar sebagai overlay PNG, rata tengah; `y` = tepi atas, dijepit ke 0.68..0.90, lebar maksimal 0.75 |
| `captions.py` | Seam handle memakai ASS layer 60 lewat burn subtitle yang sudah ada. `y:null` = seam dari template (0.345 untuk streamer_stack). Anchor caption otomatis menghindari seam/banner, hanya kalau `style.position` project/klip tidak diisi user |
| `vfx.py` | Kartu outro otomatis dibuat dari `thumb.jpg`, nama channel (default nama project) dan tombol CTA. Di-cache sebagai PNG di `APP_DIR/generated-outros` dan masuk ke slot outro still 3 s yang sudah ada |
| API | `GET /api/layout-templates` -> `{templates:[{id,name,description,kind,crop,preview:{zones,seam_y,caption_y}}]}`. `POST /api/projects/{pid}/clips/{cid}/template {id,detect_faces}` (sync) -> `{clip,caption_anchor}`. `POST /api/projects/{pid}/template {id,clip_ids?,detect_faces}` -> sync `{clips,clip_ids,template}`, atau job kind `template` kalau ada deteksi wajah. Error: 400 id tidak dikenal, 409 project sibuk atau crop berubah. `GET /media/branding/bottom-banner?pid=` (404 kalau tidak ada). Tiap klip di `GET /api/projects/{pid}` sekarang punya `caption_anchor {position,derived,explicit}` |
| Fallback tanpa wajah | Facecam memakai sumber kanan atas `{x:.7,y:0,w:.3,h:.3}`. Podcast memakai belahan kiri/kanan. `full_vertical` di tengah |

Batasan yang diambil:
- Gameplay streamer_stack menempati y 0.35..0.6664: tepat 16:9 tanpa crop samping, tidak di-stretch sampai 0.68.
- Background blur memakai `gblur` lama.
- Pilihan template di Beranda hilang kalau halaman di-reload.
- Sebagian label di opsi lanjutan masih berbahasa Inggris.

**QA (dijalankan ulang orchestrator):**
- `node --check` app/core/views/editor exit 0.
- 7 suite JS exit 0: 5 lama, plus `qa-m2ui\m2ui-pure.test.js` dan `hooks.test.js` (318 hook direferensikan, semuanya ada).
- `check.py` **1144 lulus** (+48), exit 0.
- Scan CJK/mojibake 0.

Belum dicek sama sekali: tampilan, layout responsif, alur API live di WebView, kualitas tracking wajah di video asli, tipografi seam/banner, dan rasa gerak punch.

### 16.1 Selesai dan masuk build 22 Nov 2026 18:50: pipeline VFX dan SFX

Dikerjakan oleh lane fixer `[session ID removed]`. Kode sudah ada di snapshot ini, QA lulus, sudah masuk build `dist\Cliepp\Cliepp.exe` (build.ps1 exit 0). Belum dites user.

| Bagian | Status di kode |
|---|---|
| `clipx/vfx.py` (slam, xfade+hex, sfx mix, CTA, `compose`) | Ada (116 baris) |
| `BRANDING_DEFAULTS` outro/sfx/hook.animation dan validasinya | Ada |
| Deep merge branding (`merge_branding`) | Ada |
| Integrasi ke `_branding_graph` | Ada |
| Hook slam di ASS (`captions.py:583`) | Ada |
| Preset Slam dan preview (`core.js:115`, `:167`) | Ada |
| UI Settings Brand (Animation, Transition, CTA, sound) | Ada (`views.js:389`, dan seterusnya) |
| Dialog `sfx`/`outro` di `desktop.py` | Ada; bug import `Path` sudah diperbaiki |
| Tes `check.py` | 44 tes baru: durasi dan piksel dissolve, jendela hex, bbox dan fade Slam, posisi kursor CTA, resample SFX 44.1 kHz mono tanpa geser pitch, onset ±30 ms, suara utama tetap ada, RMS gain, gabungan cuts + volume keys + overlay + intro + dissolve + SFX, `compose` 1080x1920, dialog di-mock |
| QA (dijalankan ulang orchestrator) | `node --check` 4 file exit 0; 5 suite JS exit 0; `check.py` **1096 lulus**, exit 0; scan CJK/mojibake bersih |
| Posisi CTA | Diisi lewat field angka X/Y (0..1), belum bisa klik di preview outro |

QA yang dijalankan:
- `node --check` untuk 4 file JS;
- 5 suite JS (`qa-editor`, `qa-keys`, `qa-url`, `qa-gal`, `qa-preset`);
- `.\.venv\Scripts\python.exe -B check.py` (1096 lulus; sebelumnya 1050);
- scan karakter CJK.

Hasil visual dan suara (gerak Slam, dissolve, kursor, mix SFX) tetap perlu dicek manual di app.

### 16.2 Juga di build (dari ronde sebelumnya)

- Gallery render (versi terbaru saja).
- Keyframe crop manual, plus center/blur.
- Fix typos (dengan seleksi kata).
- 8 preset caption dan 6 preset hook (Slam belum termasuk).
- Nama file export memakai judul klip.
- Regenerate hook memilih kandidat skor tertinggi, dengan perbaikan layout daftar kandidat.

QA saat build: 4 `node --check` lulus, 5 suite JS lulus, `check.py` 1050 lulus (exit 0), CJK 0.

**Menunggu tes dari user:**
- Fix typos dengan seleksi kata.
- Nama file di folder hasil.
- Kandidat Regenerate hook dan badge-nya.
- Keyframe crop center/blur dan catatan mode statis.


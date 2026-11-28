"use strict";
// Views: new, project (clip gallery), history, models. Each mount(root, ctx, params) uses ctx for cleanup.

let lastFormats = ["9:16"];

// Export dialog (project "Render kept" and editor "Render"). Resolves true once the render job is queued.
// opts: { pid, project, clipIds (render order), formats, lang }. Listeners live on a child context closed with the dialog.
const CODECS = { mp4: ["h264", "h265"], webm: ["vp9"], mkv: ["h264", "h265", "vp9"], mov: ["h264", "prores4444"] };
const CODEC_NAME = { h264: "H.264", h265: "H.265 (HEVC)", vp9: "VP9", prores4444: "ProRes 4444" };
const TEN_BIT = ["h265", "vp9", "prores4444"];
const EXPORT_DEFAULT = { container: "mp4", codec: "h264", fps: "source", bitrate: 8, ten_bit: false, resolution: "1080", dest: "", name: "" };
const EXPORT_PRESETS = [
  { id: "balanced", name: "Siap Upload TikTok/Reels (1080p)", description: "MP4 jernih, siap dibagikan.", mode: "video", params: { container: "mp4", codec: "h264", fps: "source", bitrate: 8, ten_bit: false, resolution: "1080" } },
  { id: "fast", name: "Hemat Kuota (720p)", description: "720p, 4 Mbps. File lebih ringan.", mode: "video", params: { container: "mp4", codec: "h264", fps: 30, bitrate: 4, ten_bit: false, resolution: "720" } },
  { id: "plain", name: "Potongan Polos (Tanpa Edit)", description: "Ukuran sumber, tanpa caption, layout, atau efek.", mode: "plain", params: { container: "mp4", codec: "h264", fps: "source", bitrate: 8, ten_bit: false, resolution: "1080" } },
];
function zoneStyle(zone) {
  const n = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  return "left:" + n(zone.x) * 100 + "%;top:" + n(zone.y) * 100 + "%;width:" + Math.min(n(zone.w), 1 - n(zone.x)) * 100 + "%;height:" + Math.min(n(zone.h), 1 - n(zone.y)) * 100 + "%";
}
const LAYOUT_CATS = [
  ["all", "Semua"],
  ["gaming", "Gaming"],
  ["podcast", "Podcast"],
  ["kpop_music", "K-Pop & Musik"],
  ["motion", "Motion"],
  ["general", "Umum"],
];
function templateTiles(box, templates, active, choose) {
  const hasCats = templates.filter((t) => t.id !== "" && t.category).length > 6;
  const activeCat = box._cat || "all";
  const nodes = [];
  if (hasCats) {
    const bar = el("div", { class: "layout-cats", role: "tablist", "aria-label": "Kategori tata letak" });
    for (const [id, label] of LAYOUT_CATS) {
      if (id !== "all" && !templates.some((t) => t.category === id)) continue;
      const btn = el("button", { type: "button", class: "chip", text: label, "aria-pressed": String(id === activeCat) });
      btn.addEventListener("click", () => { box._cat = id; templateTiles(box, templates, active, choose); });
      bar.append(btn);
    }
    nodes.push(bar);
  }
  const filtered = hasCats && activeCat !== "all"
    ? templates.filter((t) => t.id === "" || t.category === activeCat)
    : templates;
  for (const item of filtered) {
    const label = item.id === ""
      ? el("span", { class: "layout-auto-text" }, el("b", { text: item.name }), el("span", { class: "hint", text: item.description }))
      : el("span", { text: item.name });
    const button = el("button", { type: "button", class: "layout-tile", "data-template": item.id, "aria-pressed": String(item.id === active), title: item.description },
      el("span", { class: "layout-mini", "aria-hidden": "true" }, ...(item.preview?.zones || []).map((zone) =>
        el("i", { class: "zone zone-" + zone.role.replace(/[^a-z0-9_-]/gi, "") + (zone.shape === "circle" ? " round" : ""), style: zoneStyle(zone) }))),
      label);
    button.addEventListener("click", () => choose(item.id));
    nodes.push(button);
  }
  box.replaceChildren(...nodes);
}
const templateError = (error) => error.status === 400 ? "Template tidak tersedia. Muat ulang lalu pilih lagi." : error.status === 409 ? "Project sedang bekerja atau susunan gambar berubah. Tunggu, lalu coba lagi." : error.message;
// ponytail: pending choices last until page reload; persist by job ID if restart recovery is needed.
const pendingTemplates = new Map();
const applyInitialTemplate = async (job) => {
  const id = pendingTemplates.get(job.id);
  if (!id || job.kind !== "analyze" || !["done", "error", "cancelled"].includes(job.status)) return;
  pendingTemplates.delete(job.id);
  if (job.status !== "done") return;
  try { await api("/api/projects/" + job.project_id + "/template", { method: "POST", json: { id, detect_faces: false } }); window.dispatchEvent(new CustomEvent("clipx-template-applied", { detail: { pid: job.project_id } })); toast("Layout awal diterapkan."); }
  catch (error) { toast(templateError(error)); }
};
Jobs.on(applyInitialTemplate);
function sizeText(bytes) {
  if (!(bytes > 0)) return "-";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** i).toFixed(i > 1 ? 1 : 0) + " " + u[i];
}
function timecode(seconds, fps) {
  const f = Math.max(1, Math.round(fps)), total = Math.max(0, Math.round((Number(seconds) || 0) * f));
  const p = (n) => String(n).padStart(2, "0");
  return p(Math.floor(total / (3600 * f))) + ":" + p(Math.floor(total / (60 * f)) % 60) + ":" + p(Math.floor(total / f) % 60) + ":" + p(total % f);
}
function dismissDialog(ctx, dlg, close) {
  ctx.on(dlg, "cancel", (event) => { event.preventDefault(); close(); });
  ctx.on(dlg, "keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); }
  });
  const outside = (event) => {
    const b = dlg.getBoundingClientRect();
    return event.target === dlg && (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom);
  };
  let backdrop = false;
  ctx.on(dlg, "pointerdown", (event) => { backdrop = outside(event); });
  ctx.on(dlg, "click", (event) => { if (backdrop && outside(event)) close(); backdrop = false; });
}

function exportDialog(ctx, { pid, project, clipIds, formats, lang }) {
  const { root: dlg, els } = template("t-export");
  const opener = document.activeElement;
  const dc = context();
  const clips = clipIds.map((id) => project.clips.find((c) => c.id === id)).filter(Boolean);
  let ex = { ...EXPORT_DEFAULT, ...(project.export || {}) };
  if (!(CODECS[ex.container] || []).includes(ex.codec)) ex = { ...ex, container: "mp4", codec: "h264" };
  let gpu = null, estCtl = null, done = false;
  let mode = "video", subFmt = "srt";
  formats = [formats.find((f) => CONFIG.formats.includes(f)) || CONFIG.formats[0] || "9:16"];
  const src = project.source || {};
  const srcWH = src.width > 0 && src.height > 0 ? [src.width, src.height] : null;
  const later = debouncer(300);
  const sep = /^[a-z]:\\/i.test(ex.dest || CONFIG.output_dir || "") ? "\\" : "/";
  const seconds = clips.reduce((s, c) => s + (c.end - c.start), 0);
  const tcFps = () => (ex.fps === "source" ? 30 : ex.fps);
  const outs = () => formats;
  const press = (group, value) => group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === value)));
  els.fmts.replaceChildren(...CONFIG.formats.map((f) => el("button", { type: "button", text: f, "data-v": f })));

  const drawMode = () => {
    const plain = mode === "plain", subs = mode === "subs";
    press(els.mode, mode);
    press(els.fmts, formats[0]);
    press(els.subfmt, subFmt);
    els.fmts.hidden = plain || (subs && subFmt === "srt");
    els.subf.hidden = !subs;
    els.vopts.hidden = subs;
    els.ksize.hidden = els.kenc.hidden = els.defrow.hidden = subs;
    els.subhint.textContent = subFmt === "srt" ? "Teks dengan waktu. Cocok untuk pemutar video dan halaman unggah."
      : "Menjaga gaya dan posisi caption sesuai bentuk video.";
    els.go.textContent = subs ? "Ekspor takarir" : plain ? "Ekspor video polos" : "Ekspor";
  };
  dc.on(els.mode, "click", (event) => {
    const button = event.target.closest("[data-v]");
    if (!button || button.dataset.v === mode) return;
    mode = button.dataset.v;
    say(els.msg, null, "");
    drawMode(); fill(); estimate();
  });
  dc.on(els.fmts, "click", (event) => {
    const button = event.target.closest("[data-v]");
    if (!button) return;
    formats = [button.dataset.v];
    drawMode(); fill(); estimate();
  });
  dc.on(els.subfmt, "click", (event) => {
    const button = event.target.closest("[data-v]");
    if (!button) return;
    subFmt = button.dataset.v;
    drawMode(); fill();
  });

  // settings
  const fill = () => {
    els.container.value = ex.container;
    els.codec.replaceChildren(...CODECS[ex.container].map((c) => el("option", { value: c, text: CODEC_NAME[c] })));
    els.codec.value = ex.codec;
    els.fps.value = String(ex.fps);
    els.resolution.value = ex.resolution;
    els.resolution.disabled = mode === "plain";
    els.bitrate.value = ex.bitrate;
    els.ratef.hidden = ex.codec === "prores4444";
    const tenOk = TEN_BIT.includes(ex.codec);
    els.ten.disabled = !tenOk;
    els.ten.checked = tenOk && ex.ten_bit;
    els.tenhint.textContent = !tenOk ? "Perlu H.265, VP9, atau ProRes 4444." : "Warna lebih halus, file lebih besar.";
    if (document.activeElement !== els.name) els.name.value = ex.name;
    els.reset.hidden = !ex.dest;
    const dir = ex.dest || (CONFIG.output_dir ? CONFIG.output_dir + sep + (project.name || pid) : "");
    const stem = (ex.name || "clip-title") + "-" + (mode === "plain" ? "source" : formats[0].replace(":", "x")) + (mode === "plain" ? "-plain" : "") + "." + ex.container;
    els.path.textContent = dir ? dir + sep + stem : "Folder hasil project" + sep + stem;
    els.path.title = els.path.textContent;
    const res = mode === "plain" ? (srcWH ? srcWH.join("x") : "Ukuran sumber")
      : mode === "subs" && subFmt === "srt" ? "Tanpa ukuran frame"
      : outSize(formats[0]).map((n) => Math.round(n * (ex.resolution === "720" ? 2 / 3 : 1) / 2) * 2).join("x");
    const n = clips.length * outs().length;
    els.res.textContent = res;
    els.sfmt.textContent = mode === "subs" ? subFmt.toUpperCase() + " takarir" + (subFmt === "ass" ? " / " + formats[0] : "")
      : ex.container.toUpperCase() + " / " + CODEC_NAME[ex.codec] + (els.ten.checked ? " 10-bit" : "") + " / " + (ex.fps === "source" ? "fps sumber" : ex.fps + " fps");
    els.sdur.textContent = timecode(seconds * (mode === "subs" ? 1 : outs().length), tcFps());
    els.scont.textContent = n + " file dari " + clips.length + " klip"
      + (mode === "plain" ? ", gambar asli tanpa edit" : mode === "subs" ? "" : " x " + formats[0])
      + (lang && mode !== "plain" ? ", caption " + lang : "");
    const enc = encoderFor(gpu, ex.codec);
    els.senc.textContent = enc.name + (enc.gpu ? " (GPU)" : " (CPU)");
    els.sub.textContent = res;
  };
  const body = () => ({ ...ex, ten_bit: TEN_BIT.includes(ex.codec) && ex.ten_bit });
  const estimate = () => later.call("e", async () => {
    if (estCtl) estCtl.abort();
    if (mode === "subs") return;
    const ctl = new AbortController();
    estCtl = ctl;
    const stop = () => ctl.abort();
    dc.signal.addEventListener("abort", stop, { once: true });
    els.ssize.textContent = "...";
    try {
      const data = await api("/api/projects/" + pid + "/estimate", { method: "POST", json: { clips: clipIds, formats: mode === "plain" ? ["source"] : outs(), export: { ...body(), dest: "", name: "" } }, signal: ctl.signal });
      if (estCtl === ctl) els.ssize.textContent = "~" + sizeText(data.total.bytes);
    } catch (error) {
      if (error.name !== "AbortError" && estCtl === ctl) els.ssize.textContent = "-";
    } finally {
      dc.signal.removeEventListener("abort", stop);
      if (estCtl === ctl) estCtl = null;
    }
  });
  const set = (patch) => { ex = { ...ex, ...patch }; fill(); estimate(); };
  const presetBox = el("div", { class: "export-presets", role: "group", "aria-label": "Pilihan kualitas" });
  for (const preset of EXPORT_PRESETS) {
    const button = el("button", { type: "button", class: "export-preset", "aria-pressed": String(Object.entries(preset.params).every(([k, v]) => ex[k] === v)) }, el("b", { text: preset.name }), el("span", { class: "hint", text: preset.description }));
    dc.on(button, "click", () => { mode = preset.mode; drawMode(); set(preset.params); presetBox.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === button))); });
    presetBox.append(button);
  }
  els.fmtrow.before(presetBox);
  const syncPresets = () => presetBox.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(mode === EXPORT_PRESETS[i].mode && Object.entries(EXPORT_PRESETS[i].params).every(([k, v]) => ex[k] === v))));
  dc.on(els.vopts, "input", syncPresets);
  dc.on(els.vopts, "change", syncPresets);
  dc.on(els.mode, "click", syncPresets);
  syncPresets();
  dc.on(els.container, "change", () => { const c = els.container.value; set({ container: c, codec: CODECS[c].includes(ex.codec) ? ex.codec : CODECS[c][0] }); });
  dc.on(els.codec, "change", () => set({ codec: els.codec.value }));
  dc.on(els.fps, "change", () => set({ fps: els.fps.value === "source" ? "source" : Number(els.fps.value) }));
  dc.on(els.resolution, "change", () => set({ resolution: els.resolution.value }));
  dc.on(els.bitrate, "input", () => set({ bitrate: Number(els.bitrate.value) }));
  dc.on(els.ten, "change", () => set({ ten_bit: els.ten.checked }));
  dc.on(els.name, "input", () => {
    const bad = /[\/\\:]/.test(els.name.value);
    say(els.msg, bad ? false : null, bad ? "Nama file tidak boleh memuat / \\ atau :" : "");
    if (!bad) { ex = { ...ex, name: els.name.value.trim() }; fill(); }
  });
  dc.on(els.browse, "click", async () => {
    let path = "";
    try { path = await pickPath(dc, "folder"); }
    catch (error) {
      if (!dc.alive) return;
      if (error.status !== 404) { say(els.msg, false, error.message); return; }
      path = (await ask({ title: "Folder hasil (jalur lengkap)", input: true, value: ex.dest || CONFIG.output_dir || "", ok: "Pakai folder" }) || "").trim();
    }
    if (path && dc.alive) set({ dest: path });
  });
  dc.on(els.reset, "click", () => set({ dest: "" }));
  numScrub(dc, els.bitrate, { unit: " Mbps" });

  const close = () => { if (dlg.open) dlg.close(); };
  let resolveFn;
  const result = new Promise((resolve) => { resolveFn = resolve; });
  dc.on(dlg, "close", () => {
    dc.dispose();
    dlg.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    resolveFn(done);
  });
  dc.on(els.close, "click", close);
  dc.on(els.cancel, "click", close);
  dismissDialog(dc, dlg, close);
  // Subtitles: one file per clip in the selected format, then show the last one in Explorer.
  const exportSubs = async () => {
    els.go.disabled = true;
    say(els.msg, null, "Menulis takarir...");
    let count = 0, path = "";
    try {
      for (const cid of clipIds) for (const format of outs()) {
        ({ path } = await api("/api/projects/" + pid + "/clips/" + cid + "/subtitles", { method: "POST", json: { fmt: subFmt, lang: lang || "", format }, signal: dc.signal }));
        count++;
      }
      if (!dc.alive) return;
      say(els.msg, true, "Saved " + count + (count === 1 ? " file" : " files") + " to the project renders folder.");
      api("/api/reveal", { method: "POST", json: { pid, path } }).catch((error) => toast(error.message));
    } catch (error) {
      if (dc.alive) say(els.msg, false, (count ? "Saved " + count + ", then failed: " : "") + error.message);
    } finally {
      if (dc.alive) els.go.disabled = false;
    }
  };
  dc.on(els.form, "submit", async (event) => {
    event.preventDefault();
    if (mode === "subs") { exportSubs(); return; }
    if (/[\/\\:]/.test(ex.name)) { say(els.msg, false, "Nama file tidak boleh memuat / \\ atau :"); return; }
    els.go.disabled = true;
    say(els.msg, null, "Menyiapkan Export...");
    try {
      const value = body();
      if (els.def.checked) {
        await api("/api/projects/" + pid, { method: "PATCH", json: { export: value }, signal: dc.signal });
        project.export = value;
      }
      const json = { clip_ids: clipIds, formats, export: value };
      if (mode === "plain") json.plain = true;
      if (lang) json.lang = lang;
      await Jobs.run("/api/projects/" + pid + "/render", json);
      done = true;
      close();
    } catch (error) {
      if (dc.alive) { say(els.msg, false, error.message); els.go.disabled = false; }
    }
  });
  ctx.defer(close);
  document.body.append(dlg);
  dlg.showModal();
  drawMode();
  fill();
  estimate();
  api("/api/gpu", { signal: dc.signal }).then((g) => { gpu = g; if (dc.alive) fill(); }).catch(() => {});
  return result;
}

// Browser fallback when there is no native dialog: pick a .srt, resolve to { content } (or null when cancelled / too big).
const SRT_MAX = 5 * 1024 * 1024;
function readSrtFile() {
  return new Promise((resolve) => {
    const input = el("input", { type: "file", accept: ".srt,text/plain" });
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) { resolve(null); return; }
      if (file.size > SRT_MAX) { toast("The .srt is larger than 5 MB."); resolve(null); return; }
      resolve({ content: await file.text() });
    }, { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

function setAnalyzeDefaults(els, options = {}) {
  $("#direction", els.root).value = options.direction || "";
  $("#count", els.root).value = options.count || CONFIG.clip_count || 5;
  $("#minsec", els.root).value = Math.round(options.min_seconds || CONFIG.min_seconds || 30);
  $("#maxsec", els.root).value = Math.round(options.max_seconds || CONFIG.max_seconds || 90);
  $("#titlelang", els.root).value = options.title_language || "";
}

function analyzeBody(root) {
  return {
    direction: $("#direction", root).value.trim(),
    count: Number($("#count", root).value),
    min_seconds: Number($("#minsec", root).value),
    max_seconds: Number($("#maxsec", root).value),
    title_language: $("#titlelang", root).value.trim(),
  };
}

// Branding editor: watermark / intro / outro rows plus a live watermark placement preview (same box math as render).
// opts: { data() -> branding object, save(change) -> Promise<branding>, readonly() -> bool, imageUrl() -> url of the watermark file,
//   sections: subset of ["watermark","intro","outro","hook"] (default all), stage: false hides the built-in 9:16 previews }
function brandingEditor(box, ctx, opts) {
  const keys = opts.sections || ["watermark", "intro", "outro", "hook", "sfx", "seam_handle", "bottom_banner"];
  const showStage = opts.stage !== false;
  const compact = Boolean(opts.compact);
  const flat = Boolean(opts.flat);
  if (compact) box.classList.add("brand-compact");
  const SECTIONS = [
    ["watermark", "Logo", "Logo di setiap klip.", "image", "C:\\path\\logo.png"],
    ["intro", "Video pembuka", "Diputar sebelum klip.", "video", "C:\\path\\intro.mp4"],
    ["outro", "Penutup", "Diputar setelah klip.", "outro", "C:\\path\\outro.mp4"],
    ["hook", "Teks pembuka", "Kalimat pemancing di awal klip.", "", ""],
  ].filter(([key]) => keys.includes(key));
  const WM = [["x", "Horizontal", 0, 1, 0.005], ["y", "Vertical", 0, 1, 0.005], ["scale", "Size", 0.03, 1, 0.005], ["opacity", "Opacity", 0, 1, 0.01]];
  const WM_DEFAULT = { enabled: false, path: "", x: 0.95, y: 0.05, scale: 0.18, opacity: 0.85 };
  const HOOK_RANGE = [["duration", "Seconds", 0.5, 10, 0.1, (v) => v.toFixed(1) + "s"], ["size", "Size", 20, 200, 1, (v) => String(Math.round(v))],
    ["y", "Vertical", 0, 1, 0.01, (v) => Math.round(v * 100) + "%"], ["box_opacity", "Box opacity", 0, 1, 0.01, (v) => Math.round(v * 100) + "%"],
    ["line_spacing", "Line gap", 0, 100, 1, (v) => v + "px"], ["letter_spacing", "Letter spacing", 0, 30, 0.5, (v) => v + "px"],
    ["padding", "Box padding", 0, 0.5, 0.01, (v) => Math.round(v * 100) + "%"],
    ["radius", "Corner roundness", 0, 1, 0.01, (v) => Math.round(v * 100) + "%"], ["tilt", "Tilt", -15, 15, .5, (v) => v + " deg"]];
  const SHAPES = [["box", "Line boxes"], ["block", "Single box"], ["outline", "Outline"], ["none", "Plain"], ["sticker", "Sticker"], ["banner", "Banner"], ["bubble", "Bubble"], ["marker", "Marker"], ["pill", "Pill"]];
  const HOOK_SAMPLE = "Your hook\ngoes here";
  let data = {};
  let shownPath = null;
  const nodes = {};
  const folds = [];
  const sectionRow = (key, head, body) => {
    const dot = el("span", { class: "brand-dot", hidden: true, "aria-label": "Aktif" });
    const row = el("details", { class: "brand-row" }, el("summary", {}, head, dot), body);
    if (compact) ctx.on(row, "toggle", () => { if (row.open) for (const f of folds) if (f.row !== row) f.row.open = false; });
    folds.push({ key, row, dot, enabled: null });
    box.append(row);
  };
  const wm = () => ({ ...WM_DEFAULT, ...(data.watermark || {}) });
  const msg = el("p", { class: "msg", "aria-live": "polite" });
  const img = el("img", { class: "wm", alt: "", draggable: false, hidden: true });
  const frame = el("div", { class: "wm-frame" }, img, el("span", { class: "wm-hint", text: "9:16" }));
  const stage = el("div", { class: "wm-stage" }, frame);
  const place = () => placeWm(img, frame.clientWidth / 1080, 1080, 1920, wm());
  const observer = new ResizeObserver(() => place());
  observer.observe(frame);
  ctx.defer(() => observer.disconnect());
  ctx.on(img, "load", () => { img.hidden = false; place(); });
  ctx.on(img, "error", () => { img.hidden = true; });
  const hook = () => ({ ...HOOK_DEFAULT, ...(data.hook || {}) });
  const hookText = el("div", { class: "hook" });
  const hookFrame = el("div", { class: "wm-frame" }, hookText, el("span", { class: "wm-hint", text: "9:16" }));
  const drawHook = () => paintHook(hookText, hook(), HOOK_SAMPLE, hookFrame.clientHeight / 1920);
  const hookObserver = new ResizeObserver(() => drawHook());
  hookObserver.observe(hookFrame);
  ctx.defer(() => hookObserver.disconnect());

  // Only edited fields travel, so a project override stays a patch over the global settings.
  // Saves run one at a time: the project view builds each override from the previous response.
  const pending = {};
  let chain = Promise.resolve();
  let saveError = null;
  const send = (change, note) => {
    say(msg, null, "Menyimpan...");
    chain = chain.then(() => opts.save(change))
      .then((next) => { saveError = null; if (!ctx.alive) return; data = next; say(msg, true, note || "Tersimpan."); fill(); })
      .catch((error) => { saveError = error; if (!ctx.alive) return; say(msg, false, error.message); fill(true); });
    return chain;
  };
  const saver = debouncer(400);
  ctx.defer(() => saver.flush());
  // An enabled file section needs a path (server returns 400). Keep the switch on locally until a path is chosen.
  const commit = (key, patch, note) => {
    const section = { ...(data[key] || {}), ...patch };
    data = { ...data, [key]: section };
    pending[key] = { ...(pending[key] || {}), ...patch };
    if (["watermark", "intro", "outro", "bottom_banner"].includes(key) && section.enabled && !section.path && !(key === "outro" && section.generate?.enabled)) { say(msg, null, "Pilih file dahulu, atau buat kartu outro otomatis."); fill(); return; }
    const out = pending[key];
    delete pending[key];
    send({ [key]: out }, note);
  };
  // Slider edits: apply locally now, send all fields touched in the debounce window together.
  const queue = (key, patch) => {
    data = { ...data, [key]: { ...(data[key] || {}), ...patch } };
    pending[key] = { ...(pending[key] || {}), ...patch };
    saver.call(key, () => commit(key, {}));
  };

  // reload = re-read from opts.data() (after a failed save).
  const fill = (reload = false) => {
    if (reload) data = structuredClone(opts.data() || {});
    const off = opts.readonly();
    for (const [key] of SECTIONS) {
      const row = nodes[key];
      const section = data[key] || {};
      row.on.checked = Boolean(section.enabled);
      row.fields.hidden = !section.enabled;
      row.on.disabled = off;
      if (key === "hook") continue;
      if (document.activeElement !== row.path) row.path.value = section.path || "";
      row.name.textContent = section.path ? section.path.split(/[\\/]/).pop() : "Belum ada file";
      row.path.disabled = row.browse.disabled = off;
    }
    if (nodes.hk) {
      const hk = hook();
      for (const [field, , , , , show] of HOOK_RANGE) {
        nodes.hk[field].input.value = hk[field];
        nodes.hk[field].input.disabled = off;
        nodes.hk[field].out.textContent = show(Number(hk[field]));
      }
      if (![...nodes.hk.font.options].some((o) => o.value === hk.font)) nodes.hk.font.append(el("option", { value: hk.font, text: hk.font }));
      nodes.hk.font.value = hk.font;
      nodes.hk.color.value = String(hk.color).toLowerCase();
      nodes.hk.box.value = String(hk.box).toLowerCase();
      nodes.hk.animation.value = hk.animation || "none";
      nodes.hk.animation.disabled = off;
      nodes.hk.micro.checked = Boolean(hk.micro_zoom);
      nodes.hk.micro.disabled = off || hk.animation !== "slam";
      for (const node of [nodes.hk.font, nodes.hk.color, nodes.hk.box]) node.disabled = off;
      nodes.hk.shape.querySelectorAll("button").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.shape === hk.shape)); b.disabled = off; });
      nodes.hk.align.querySelectorAll("button").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.align === hk.align)); b.disabled = off; });
      nodes.hk.presets.refresh(hk, off);
      drawHook();
    }
    for (const item of nodes.extra || []) item.fill(off);
    let pickedInitial = folds.some((f) => f.enabled !== null);
    for (const fold of folds) {
      const enabled = fold.key === "sfx" ? ["hook", "transition", "click"].some((key) => data.sfx?.[key]?.enabled) : Boolean(data[fold.key]?.enabled);
      fold.dot.hidden = !enabled;
      fold.row.classList.toggle("is-on", enabled);
      if (enabled !== fold.enabled) {
        if (compact) {
          if (enabled && (!pickedInitial || fold.enabled !== null)) { fold.row.open = true; pickedInitial = true; }
          else if (!enabled && fold.enabled !== null) { fold.row.open = false; }
        } else {
          fold.row.open = enabled;
        }
        fold.enabled = enabled;
      }
    }
    if (!nodes.wm) return;
    const mark = wm();
    for (const [key] of WM) {
      nodes.wm[key].input.value = mark[key];
      nodes.wm[key].input.disabled = off;
      nodes.wm[key].out.textContent = Math.round(mark[key] * 100) + "%";
    }
    img.classList.toggle("locked", off);
    nodes.wmHint.textContent = off ? "Memakai Brand Kit utama. Pilih Khusus project ini untuk mengubah logo."
      : showStage ? "Geser logo untuk memindahkan. Tarik titik di tepi untuk mengubah ukuran."
      : "Geser logo pada pratinjau. Tarik titik di tepi untuk mengubah ukuran.";
    const want = showStage && mark.enabled && mark.path ? mark.path : "";
    stage.hidden = !want;
    if (want !== shownPath) {
      shownPath = want;
      img.hidden = true;
      if (want) img.src = opts.imageUrl() + "&v=" + Date.now(); else img.removeAttribute("src");
    } else place();
  };

  for (const [key, title, hint, kind, placeholder] of SECTIONS) {
    const on = el("input", { type: "checkbox", class: "sw", "aria-label": "Gunakan " + title.toLowerCase() });
    const sumHead = el("span", { class: "brand-sum-txt" }, el("b", { text: title }), ...(!compact && hint ? [el("span", { class: "hint", text: hint })] : []));
    const toggle = el("label", { class: "brand-head brand-toggle" }, on, el("span", {}, el("b", { text: "Aktifkan " + title }), ...(compact && hint ? [el("span", { class: "hint", text: hint })] : [])));
    ctx.on(on, "change", () => commit(key, { enabled: on.checked }));
    if (key === "hook") {
      const fields = el("div", { class: "stack brand-fields", hidden: true });
      nodes.hook = { on, fields };
      nodes.hk = {};
      const presets = presetPicker("hook", (patch) => { commit("hook", patch); fill(); }, ctx);
      nodes.hk.presets = presets;
      const fonts = CONFIG.fonts && CONFIG.fonts.length ? CONFIG.fonts : [HOOK_DEFAULT.font];
      const font = el("select", { class: "input", "aria-label": "Hook font" }, ...fonts.map((f) => el("option", { value: f, text: f })));
      const color = el("input", { class: "input", type: "color", "aria-label": "Hook text colour" });
      const boxc = el("input", { class: "input", type: "color", "aria-label": "Hook box colour" });
      const animation = el("select", { class: "input", "aria-label": "Animasi hook" },
        ...[["none", "Diam"], ["slam", "Hentak"], ["bounce", "Pantul"], ["pop", "Muncul"], ["slide_up", "Geser Atas"], ["slide_down", "Geser Bawah"], ["blur_in", "Fokus Blur"], ["shake", "Guncang"]].map(([v, text]) => el("option", { value: v, text })));
      const micro = el("input", { type: "checkbox" });
      nodes.hk.micro = micro;
      ctx.on(micro, "change", () => commit("hook", { micro_zoom: micro.checked }));
      nodes.hk.animation = animation;
      ctx.on(animation, "change", () => commit("hook", { animation: animation.value }));
      const shape = el("div", { class: "seg", role: "group", "aria-label": "Hook shape" },
        ...SHAPES.map(([value, label]) => el("button", { type: "button", text: label, "data-shape": value })));
      const align = el("div", { class: "seg", role: "group", "aria-label": "Hook alignment" },
        ...["left", "center", "right"].map((value) => el("button", { type: "button", text: value[0].toUpperCase() + value.slice(1), "data-align": value })));
      Object.assign(nodes.hk, { font, color, box: boxc, shape, align });
      ctx.on(font, "change", () => commit("hook", { font: font.value }));
      ctx.on(color, "input", () => { queue("hook", { color: color.value.toUpperCase() }); drawHook(); });
      ctx.on(boxc, "input", () => { queue("hook", { box: boxc.value.toUpperCase() }); drawHook(); });
      ctx.on(shape, "click", (event) => {
        const button = event.target.closest("[data-shape]");
        if (button) { commit("hook", { shape: button.dataset.shape }); drawHook(); }
      });
      ctx.on(align, "click", (event) => {
        const button = event.target.closest("[data-align]");
        if (button) { commit("hook", { align: button.dataset.align }); drawHook(); }
      });
      const grid = el("div", { class: "row" });
      for (const [field, label, min, max, step, show] of HOOK_RANGE) {
        const input = el("input", { class: "input", type: "range", min, max, step, "aria-label": "Hook " + label.toLowerCase() });
        const out = el("span", { class: "opt" });
        nodes.hk[field] = { input, out };
        ctx.on(input, "input", () => {
          out.textContent = show(Number(input.value));
          queue("hook", { [field]: Number(input.value) });
          drawHook();
        });
        grid.append(el("div", { class: "field" }, el("label", {}, label, " ", out), input));
      }
      fields.append(
        presets.root,
        el("label", { class: "field" }, "Animasi", animation),
        el("label", { class: "check" }, micro, " Zoom kecil saat Hentak"),
        el("span", { class: "hint", text: "Zoom kecil hanya bekerja saat animasi Hentak dipilih." }),
        el("div", { class: "colors" },
          el("div", { class: "field" }, el("label", { text: "Font" }), fontPicker(ctx, font, () => hook().font)),
          el("div", { class: "field" }, el("label", { text: "Teks" }), color),
          el("div", { class: "field" }, el("label", { text: "Kotak" }), boxc)),
        el("div", { class: "field" }, el("span", { class: "label", text: "Bentuk" }), shape),
        el("div", { class: "field" }, el("span", { class: "label", text: "Perataan" }), align),
        grid,
        ...(showStage ? [el("div", { class: "wm-stage" }, hookFrame)] : []),
        el("span", { class: "hint", text: "Kalimat pembuka tiap klip bisa diubah di editor atau kartu klip." }));
      sectionRow(key, sumHead, el("div", { class: "stack brand-body" }, toggle, fields));
      continue;
    }
    const path = el("input", { class: "input mono", spellcheck: false, placeholder, "aria-label": title + " file path" });
    const name = el("span", { class: "hint brand-file" });
    const browse = el("button", { class: "btn", type: "button", text: "Pilih file" });
    const fields = el("div", { class: "stack brand-fields", hidden: true }, el("div", { class: "url-row" }, path, browse), name);
    const body = fields;
    nodes[key] = { on, path, name, fields, browse };
    ctx.on(path, "change", () => commit(key, { path: path.value.trim() }));
    ctx.on(browse, "click", async () => {
      try {
        const picked = await ctx.api("/api/dialog/open", { method: "POST", json: { kind } });
        if (picked && picked.path) commit(key, { path: picked.path });
      } catch (error) {
        if (ctx.alive) say(msg, false, error.status === 404 ? "No file dialog here. Type the full file path." : error.message);
      }
    });
    sectionRow(key, sumHead, el("div", { class: "stack brand-body" }, toggle, fields));
    if (key === "outro") {
      nodes.extra = nodes.extra || [];
      const generated = el("input", { type: "checkbox" });
      const channel = el("input", { class: "input", maxLength: 120, "aria-label": "Nama channel" });
      const ctaText = el("input", { class: "input", maxLength: 200, "aria-label": "Ajakan di kartu outro" });
      const generateFields = el("div", { class: "stack" }, el("label", { class: "field" }, "Nama channel", channel), el("label", { class: "field" }, "Ajakan", ctaText));
      const generate = (patch) => commit("outro", { generate: { enabled: false, channel: "", cta_text: "Ikuti channel", ...(data.outro?.generate || {}), ...patch } });
      ctx.on(generated, "change", () => generate({ enabled: generated.checked }));
      ctx.on(channel, "change", () => generate({ channel: channel.value.trim() }));
      ctx.on(ctaText, "change", () => generate({ cta_text: ctaText.value.trim() }));
      body.prepend(el("label", { class: "check" }, generated, " Buat kartu outro otomatis"), generateFields);
      nodes.extra.push({ fill(off) { const o = data.outro || {}; generated.checked = !!o.generate?.enabled; generated.disabled = off || !!o.path; generateFields.hidden = !generated.checked || !!o.path; channel.disabled = ctaText.disabled = off || !!o.path; if (document.activeElement !== channel) channel.value = o.generate?.channel || ""; if (document.activeElement !== ctaText) ctaText.value = o.generate?.cta_text ?? "Ikuti channel"; } });
      const transition = el("select", { class: "input", "aria-label": "Perpindahan outro" }, el("option", { value: "cut", text: "Langsung" }), el("option", { value: "dissolve", text: "Larut" }));
      const seconds = el("input", { class: "input", type: "number", min: .05, max: 5, step: .05, "aria-label": "Transition seconds" });
      const hex = el("input", { type: "checkbox", class: "sw" });
      const cta = el("input", { type: "checkbox", class: "sw" });
      const x = el("input", { class: "input", type: "number", min: 0, max: 1, step: .01, "aria-label": "CTA horizontal position" });
      const y = el("input", { class: "input", type: "number", min: 0, max: 1, step: .01, "aria-label": "CTA vertical position" });
      const at = el("input", { class: "input", type: "number", min: 0, step: .01, placeholder: "End minus 1.5 s", "aria-label": "Click time in output seconds" });
      const position = (patch) => commit("outro", { cta: { enabled: false, x: .5, y: .7, ...(data.outro?.cta || {}), ...patch } });
      ctx.on(transition, "change", () => commit("outro", { transition: transition.value }));
      ctx.on(seconds, "change", () => commit("outro", { transition_duration: Number(seconds.value) }));
      ctx.on(hex, "change", () => commit("outro", { hex: hex.checked }));
      ctx.on(cta, "change", () => position({ enabled: cta.checked }));
      ctx.on(x, "change", () => position({ x: Number(x.value) })); ctx.on(y, "change", () => position({ y: Number(y.value) }));
      ctx.on(at, "change", () => commit("outro", { click_at: at.value === "" ? null : Number(at.value) }));
      body.append(el("div", { class: "row" }, el("label", { class: "field" }, "Perpindahan", transition), el("label", { class: "field" }, "Durasi (detik)", seconds)),
        el("label", { class: "brand-head" }, hex, "Pola segi enam"), el("label", { class: "brand-head" }, cta, "Kursor ajakan"),
        el("div", { class: "row" }, el("label", { class: "field" }, "CTA X (0-1)", x), el("label", { class: "field" }, "CTA Y (0-1)", y)),
        el("label", { class: "field" }, "Waktu klik (detik pada hasil)", at),
        el("span", { class: "hint", text: "Kursor menuju titik ini. Waktu kosong berarti 1,5 detik sebelum akhir. Gambar diam tampil 3 detik." }));
      nodes.extra.push({ fill(off) { const o = data.outro || {}; transition.value = o.transition || "cut"; seconds.value = o.transition_duration ?? .75; hex.checked = !!o.hex; cta.checked = !!o.cta?.enabled; x.value = o.cta?.x ?? .5; y.value = o.cta?.y ?? .7; if (document.activeElement !== at) at.value = o.click_at ?? ""; for (const n of [transition, seconds, hex, cta, x, y, at]) n.disabled = off; } });
    }
    if (key !== "watermark") continue;
    nodes.wm = {};
    const grid = el("div", { class: "row brand-wm-grid" });
    for (const [field, label, min, max, step] of WM) {
      const input = el("input", { class: "input", type: "range", min, max, step, "aria-label": "Watermark " + label.toLowerCase() });
      const out = el("span", { class: "opt" });
      nodes.wm[field] = { input, out };
      ctx.on(input, "input", () => {
        out.textContent = Math.round(Number(input.value) * 100) + "%";
        queue("watermark", { [field]: Number(input.value) });
        place();
      });
      grid.append(el("div", { class: "field" }, el("label", {}, label, " ", out), input));
    }
    nodes.wmHint = el("span", { class: "hint" });
    body.append(grid, ...(showStage ? [stage] : []), nodes.wmHint);
    wmDrag(ctx, img, () => ({ k: frame.clientWidth / 1080, W: 1080, H: 1920, wm: wm() }),
      ({ x, y }) => {
        if (opts.readonly()) return;
        data = { ...data, watermark: { ...(data.watermark || {}), x, y } };
        nodes.wm.x.input.value = x; nodes.wm.y.input.value = y;
        nodes.wm.x.out.textContent = Math.round(x * 100) + "%"; nodes.wm.y.out.textContent = Math.round(y * 100) + "%";
        place();
      },
      () => { if (!opts.readonly()) { const { x, y } = wm(); commit("watermark", { x, y }, "Watermark placed."); } }, snapGrid(frame));
    wmResize(ctx, img, () => ({ k: frame.clientWidth / 1080, W: 1080, H: 1920, wm: wm() }),
      (change) => {
        if (opts.readonly()) return;
        data = { ...data, watermark: { ...(data.watermark || {}), ...change } };
        for (const key of ["x", "y", "scale"]) { nodes.wm[key].input.value = change[key]; nodes.wm[key].out.textContent = Math.round(change[key] * 100) + "%"; }
        place();
      },
      () => {
        if (opts.readonly()) return;
        const r3 = (v) => Math.round(v * 1000) / 1000, { x, y, scale } = wm();
        commit("watermark", { x: r3(x), y: r3(y), scale: r3(scale) }, "Watermark resized.");
      });
  }
  if (keys.includes("sfx")) {
    nodes.extra = nodes.extra || [];
    const body = el("div", { class: "stack brand-body" });
    const sfxRows = [];
    for (const [name, label] of [["hook", "Suara pembuka"], ["transition", "Suara perpindahan"], ["click", "Suara klik"]]) {
      const on = el("input", { type: "checkbox", class: "sw", "aria-label": label });
      const libSel = el("select", { class: "input", "aria-label": "Pilih efek suara bawaan untuk " + label.toLowerCase() }, el("option", { value: "", text: "Pilih SFX bawaan..." }));
      const playBtn = el("button", { class: "ibtn", type: "button", title: "Putar pratinjau suara", "aria-label": "Putar pratinjau suara", innerHTML: icon("play-fill") });
      const path = el("input", { class: "input mono", spellcheck: false, "aria-label": label + " file path" });
      const browse = el("button", { class: "btn", type: "button", text: "Pilih file" });
      const update = (patch) => { const item = { enabled: false, path: "", ...(data.sfx?.[name] || {}), ...patch }; if (item.enabled && !item.path) { on.checked = false; say(msg, false, "Pilih file suara dahulu."); return; } commit("sfx", { [name]: item }); };
      ctx.on(on, "change", () => update({ enabled: on.checked })); ctx.on(path, "change", () => update({ path: path.value.trim() }));
      ctx.on(browse, "click", async () => { try { const picked = await ctx.api("/api/dialog/open", { method: "POST", json: { kind: "sfx" } }); if (picked?.path) update({ path: picked.path }); } catch (error) { say(msg, false, error.status === 404 ? "No file dialog here. Type the full file path." : error.message); } });
      let sfxList = [];
      const syncLib = () => {
        const curPath = (data.sfx?.[name] || {}).path || "";
        const match = sfxList.find((x) => x.path === curPath);
        libSel.value = match ? match.id : "";
        playBtn.disabled = !match;
      };
      ctx.on(libSel, "change", () => {
        const item = sfxList.find((x) => x.id === libSel.value);
        if (item) { update({ enabled: true, path: item.path }); playSfxPreview(item.url); }
      });
      ctx.on(playBtn, "click", () => {
        const item = sfxList.find((x) => x.id === libSel.value);
        if (item) playSfxPreview(item.url);
      });
      sfxRows.push({ setList(list) {
        sfxList = list;
        const groups = new Map();
        for (const item of list) {
          if (!groups.has(item.category_label)) groups.set(item.category_label, []);
          groups.get(item.category_label).push(item);
        }
        const opts = [el("option", { value: "", text: "Pilih SFX bawaan..." })];
        for (const [gLabel, arr] of groups) {
          const grp = el("optgroup", { label: gLabel });
          for (const item of arr) grp.append(el("option", { value: item.id, text: item.name + " (" + item.duration + "s)" }));
          opts.push(grp);
        }
        libSel.replaceChildren(...opts);
        syncLib();
      } });
      body.append(el("div", { class: "brand-subcard stack" },
        el("label", { class: "brand-head" }, on, label),
        el("div", { class: "sfx-pick-row" }, libSel, playBtn),
        el("div", { class: "url-row" }, path, browse)));
      nodes.extra.push({ fill(off) { const item = data.sfx?.[name] || {}; on.checked = !!item.enabled; if (document.activeElement !== path) path.value = item.path || ""; on.disabled = libSel.disabled = path.disabled = browse.disabled = off; syncLib(); } });
    }
    loadSfxLibrary().then((list) => { if (ctx.alive) for (const r of sfxRows) r.setList(list); }).catch(() => {});
    const gains = el("div", { class: "row" });
    for (const [field, label] of [["main_gain", "Volume suara utama"], ["sfx_gain", "Volume efek suara"]]) {
      const input = el("input", { class: "input", type: "number", min: 0, max: 2, step: .05, "aria-label": label });
      ctx.on(input, "change", () => commit("sfx", { [field]: Number(input.value) }));
      gains.append(el("label", { class: "field" }, label, input));
      nodes.extra.push({ fill(off) { input.value = data.sfx?.[field] ?? 1; input.disabled = off; } });
    }
    body.append(gains);
    body.append(el("span", { class: "hint", text: "Suara pembuka mulai bersama klip utama, setelah video pembuka. Volume: 0 senyap, 1 asli, 2 dua kali." }));
    if (flat) box.append(body);
    else sectionRow("sfx", el("span", { class: "brand-sum-txt" }, el("b", { text: "Efek suara" })), body);
  }
  // Reuse the same save chain and readonly state for template-aware branding.
  for (const key of ["seam_handle", "bottom_banner"].filter((k) => keys.includes(k))) {
    nodes.extra ||= [];
    const on = el("input", { type: "checkbox", class: "sw" });
    const fields = el("div", { class: "stack brand-fields" });
    const title = key === "seam_handle" ? (compact ? "Nama akun" : "Nama akun di batas gambar") : "Banner bawah";
    const toggle = el("label", { class: "brand-head brand-toggle" }, on, el("b", { text: "Aktifkan " + title }));
    sectionRow(key, el("span", { class: "brand-sum-txt" }, el("b", { text: title })), el("div", { class: "stack brand-body" }, toggle, fields));
    ctx.on(on, "change", () => commit(key, { enabled: on.checked }));
    nodes.extra.push({ fill(off) { on.checked = !!data[key]?.enabled; on.disabled = off; fields.hidden = !on.checked; } });
    const body = fields;
    const specFields = key === "seam_handle" ? [["text", "Nama akun", "text"], ["y", "Posisi vertikal (kosong = ikut template)", "number", 0, 1, .005], ["size", "Ukuran teks", "number", 20, 200, 1], ["color", "Warna teks", "color"], ["outline", "Warna garis teks", "color"]] : [["path", "File PNG", "text"], ["y", "Posisi vertikal", "number", 0, 1, .005], ["width", "Lebar (maksimal 75%)", "number", .05, .75, .01]];
    for (const [field, label, type, min, max, step] of specFields) {
      const input = el("input", { class: "input", type, "aria-label": label, ...(type === "number" ? { min, max, step, required: !(key === "seam_handle" && field === "y") } : {}), ...(field === "text" ? { maxLength: 120 } : {}) });
      ctx.on(input, "change", () => { if (type === "number" && !input.checkValidity()) { input.reportValidity(); return; } commit(key, { [field]: type === "number" ? (input.value === "" && key === "seam_handle" && field === "y" ? null : Number(input.value)) : input.value.trim() }); });
      body.append(el("label", { class: "field" }, label, input));
      nodes.extra.push({ fill(off) { input.disabled = off; if (document.activeElement !== input) input.value = data[key]?.[field] ?? (type === "color" ? "#ffd166" : ""); } });
      if (field === "path") {
        const browse = el("button", { class: "btn", type: "button", text: "Pilih PNG" });
        const preview = el("img", { class: "banner-preview", alt: "Pratinjau banner bawah", hidden: true });
        let shown = "";
        ctx.on(browse, "click", async () => { try { const path = await pickPath(ctx, "image"); if (path) commit(key, { path }); } catch (error) { if (ctx.alive) say(msg, false, error.status === 404 ? "Ketik lokasi lengkap file PNG di atas." : error.message); } });
        ctx.on(preview, "error", () => { preview.hidden = true; });
        ctx.on(preview, "load", () => { preview.hidden = false; });
        body.append(browse, preview);
        nodes.extra.push({ fill(off) { browse.disabled = off; const path = data.bottom_banner?.path || ""; if (path !== shown) { shown = path; preview.hidden = true; if (path) { const url = new URL(opts.imageUrl(), location.origin); const pid = url.searchParams.get("pid"); preview.src = "/media/branding/bottom-banner?" + (pid ? "pid=" + encodeURIComponent(pid) + "&" : "") + "v=" + Date.now(); } else preview.removeAttribute("src"); } } });
      }
    }
  }
  scrubAll(ctx, box);
  // Labels here are not tied by `for`, so hide the old readouts by hand.
  for (const group of [nodes.hk, nodes.wm]) for (const n of Object.values(group || {})) if (n.out) n.out.hidden = true;
  box.append(msg);
  const refill = () => fill(true);
  // Resolves once debounced slider edits reached opts.save (callers flush before render).
  refill.flush = async () => { await saver.flush(); await chain; return !saveError && !Object.keys(pending).length; };
  return refill;
}

function keyboardSettings(root, ctx) {
  const { els } = root;
  let capturing = "", keyPending = null, keyBusy = false, drawingKeys = false;
  const drawKeys = (focus = "") => {
    drawingKeys = true;
    els.keyreset.disabled = keyBusy || !Object.keys(CONFIG.keybindings || {}).length;
    els.keylist.replaceChildren(...Object.entries(CONFIG.shortcuts || {}).map(([id, info]) => {
      const combo = shortcutText(id);
      const row = el("div", { class: "keyboard-row", "data-keyrow": id },
        el("span", { id: "key-label-" + id, text: info.label }),
        el("button", { class: "btn key-capture" + (capturing === id ? " capturing" : ""), type: "button", text: capturing === id ? "Press keys..." : combo,
          "data-key": id, "aria-label": "Change " + info.label + " shortcut, " + combo, "aria-pressed": String(capturing === id), "aria-describedby": "keyboard-help", disabled: keyBusy }),
        el("button", { class: "btn ghost small", type: "button", text: "Reset", "data-keyreset": id,
          "aria-label": "Reset " + info.label + " shortcut", disabled: keyBusy || !Object.hasOwn(CONFIG.keybindings || {}, id) }));
      if (keyPending?.action === id) {
        const names = keyPending.conflicts.map((other) => CONFIG.shortcuts[other].label).join(", ");
        row.append(el("div", { class: "key-conflict" },
          el("p", { role: "status", text: keyPending.combos.join(" / ") + " already used by " + names + ". Replace unassigns those shortcuts." }),
          el("div", { class: "bar" },
            el("button", { class: "btn small", type: "button", text: "Replace", "data-keyreplace": id }),
            el("button", { class: "btn ghost small", type: "button", text: "Cancel", "data-keycancel": id }))));
      }
      return row;
    }));
    if (focus) els.keylist.querySelector('[data-key="' + focus + '"]')?.focus({ preventScroll: true });
    drawingKeys = false;
  };
  const saveKeys = async (overrides, focus = "") => {
    capturing = ""; keyPending = null; keyBusy = true;
    drawKeys();
    say(els.keymsg, null, "Saving shortcuts...");
    try {
      const data = await api("/api/settings/keyboard", { method: "PUT", json: overrides });
      CONFIG = { ...CONFIG, keybindings: data.keybindings };
      Header.draw();
      if (ctx.alive) say(els.keymsg, true, "Shortcuts saved.");
    } catch (error) { if (ctx.alive) say(els.keymsg, false, error.message + ". Try again."); }
    finally { keyBusy = false; if (ctx.alive) { drawKeys(focus); if (!focus) els.keyreset.focus({ preventScroll: true }); } }
  };
  const proposeKey = (action, combo) => {
    const overrides = { ...(CONFIG.keybindings || {}) };
    if (combo === null) delete overrides[action]; else overrides[action] = combo;
    const combos = bindingsFor(action, overrides), conflicts = keyConflicts(action, combos, overrides);
    capturing = "";
    if (conflicts.length) {
      keyPending = { action, overrides, combos, conflicts };
      drawKeys();
      els.keylist.querySelector("[data-keyreplace]")?.focus({ preventScroll: true });
      return;
    }
    saveKeys(overrides, action);
  };
  drawKeys();
  ctx.on(els.keylist, "click", (event) => {
    if (keyBusy) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.key) {
      capturing = button.dataset.key; keyPending = null;
      say(els.keymsg, null, "Press a shortcut for " + CONFIG.shortcuts[capturing].label + ". Esc cancels.");
      drawKeys(capturing);
    } else if (button.dataset.keyreset) proposeKey(button.dataset.keyreset, null);
    else if (button.dataset.keycancel) { const id = keyPending.action; keyPending = null; drawKeys(id); say(els.keymsg, null, "Shortcut unchanged."); }
    else if (button.dataset.keyreplace && keyPending) {
      const { action, overrides, conflicts } = keyPending;
      conflicts.forEach((id) => { overrides[id] = ""; });
      saveKeys(overrides, action);
    }
  });
  ctx.on(els.keylist, "keydown", (event) => {
    if (event.key === "Escape" && (capturing || keyPending)) {
      event.preventDefault(); event.stopPropagation();
      const id = capturing || keyPending.action;
      capturing = ""; keyPending = null; drawKeys(id); say(els.keymsg, null, "Shortcut unchanged.");
      return;
    }
    if (!capturing) return;
    if (event.key === "Tab") { capturing = ""; event.target.classList.remove("capturing"); event.target.textContent = shortcutText(event.target.dataset.key); event.target.setAttribute("aria-pressed", "false"); say(els.keymsg, null, "Shortcut unchanged."); return; }
    event.preventDefault(); event.stopPropagation();
    if (event.repeat || ["Control", "Meta", "Alt", "Shift"].includes(event.key)) return;
    const combo = eventCombo(event);
    if (!combo) { say(els.keymsg, false, "Choose a letter, number, function key or editing key. Esc cancels."); return; }
    proposeKey(capturing, combo);
  });
  ctx.on(els.keylist, "focusout", (event) => {
    if (drawingKeys || !capturing || event.relatedTarget === event.target) return;
    capturing = "";
    event.target.classList.remove("capturing");
    if (event.target.dataset.key) { event.target.textContent = shortcutText(event.target.dataset.key); event.target.setAttribute("aria-pressed", "false"); }
  });
  ctx.on(els.keyreset, "click", () => { if (!keyBusy) saveKeys({}, Object.keys(CONFIG.shortcuts || {})[0]); });
}

function canAnalyze(project, url, busy = false) {
  return !busy && Boolean(project?.id || url.trim());
}

VIEWS.new = async (root, ctx) => {
  const { els } = root;
  VIEWS.history({ ...root, els: { ...els, msg: els.historymsg } }, ctx);
  let initialTemplate = "";
  const templates = await ctx.api("/api/layout-templates").catch(() => ({ templates: [] }));
  if (!ctx.alive) return;
  const autoTpl = { id: "", name: "Otomatis", description: "Susunan video standar otomatis setelah klip dibuat.", preview: { zones: [{ role: "facecam", x: 0, y: 0, w: 1, h: 1 }] } };
  const allTemplates = [autoTpl, ...templates.templates];
  const syncLayoutSummary = () => {
    const cur = allTemplates.find((t) => t.id === initialTemplate) || autoTpl;
    if (els.layoutName) els.layoutName.textContent = typeof window.tr === "function" ? window.tr(cur.name) : cur.name;
    if (els.layoutMini) {
      els.layoutMini.replaceChildren(...(cur.preview?.zones || []).map((z) =>
        el("i", { class: "zone zone-" + z.role.replace(/[^a-z0-9_-]/gi, "") + (z.shape === "circle" ? " round" : ""), style: zoneStyle(z) })));
    }
  };
  const drawTemplates = () => {
    templateTiles(els.homeTemplates, allTemplates, initialTemplate, (id) => { initialTemplate = id; syncLayoutSummary(); drawTemplates(); });
    syncLayoutSummary();
  };
  drawTemplates();
  const setDrawer = (kind) => {
    const layOpen = kind === "layout" ? els.layoutDrawer.hidden : false;
    const advOpen = kind === "adv" ? els.advDrawer.hidden : false;
    if (els.layoutDrawer && els.layoutToggle) {
      els.layoutDrawer.hidden = !layOpen;
      els.layoutToggle.setAttribute("aria-expanded", String(layOpen));
    }
    if (els.advDrawer && els.advToggle) {
      els.advDrawer.hidden = !advOpen;
      els.advToggle.setAttribute("aria-expanded", String(advOpen));
    }
  };
  if (els.layoutToggle) ctx.on(els.layoutToggle, "click", () => setDrawer("layout"));
  if (els.advToggle) ctx.on(els.advToggle, "click", () => setDrawer("adv"));
  const postBox = el("div", { class: "stack" });
  $("#direction", root.root).parentElement.after(postBox);
  const posts = postFields(ctx, postBox);
  let project = null;
  let importJob = null;
  let analyzeJob = null, analyzing = false, reading = false;
  const urlInput = $("#url", root.root);
  await configReady;
  setAnalyzeDefaults({ root: root.root });
  langPicker(ctx, $("#titlelang", root.root), { mode: "name", empty: "Same as video" });
  els.keywarn.hidden = Boolean(CONFIG.llm_ready);
  els.welcome.hidden = Boolean(CONFIG.llm_ready);
  ctx.on(els.openkey, "click", () => { sessionStorage.setItem("clipx.focusKey", "1"); location.hash = "#/models"; });
  const ready = () => { els.analyze.disabled = !canAnalyze(project, urlInput.value, analyzing || reading); };
  ctx.on(urlInput, "input", ready);
  ctx.on(els.pthumb, "error", () => { els.pthumb.hidden = true; });

  const busy = (flag, text = "") => {
    els.choose.disabled = els.fetch.disabled = flag;
    reading = flag && !importJob;
    ready();
    say(els.srcmsg, null, text);
  };
  const picked = (data) => {
    project = data;
    els.picked.hidden = false;
    els.drop.hidden = true;
    els.pname.textContent = data.name;
    els.pmeta.textContent = clock(data.source.duration) + " · " + data.source.width + "x" + data.source.height;
    els.pthumb.src = "/media/" + data.id + "/thumb.jpg";
    els.pthumb.hidden = false;
    importJob = null;
    busy(false);
  };
  const fail = (error) => { busy(false); say(els.srcmsg, false, error.message); };

  const importPath = async (path) => {
    if (!path) return;
    busy(true, "Reading video...");
    try { picked(await ctx.api("/api/projects/file", { method: "POST", json: { path } })); } catch (error) { if (ctx.alive) fail(error); }
  };
  const uploadFile = (file) => {
    if (!file) return;
    busy(true, "Uploading " + file.name + "...");
    const xhr = new XMLHttpRequest();
    ctx.defer(() => xhr.abort());
    xhr.open("POST", "/api/projects/upload");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) say(els.srcmsg, null, "Uploading " + Math.round((event.loaded / event.total) * 100) + "%");
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) picked(data);
      else fail(new Error(detailText(data.detail) || "upload failed (" + xhr.status + ")"));
    };
    xhr.onerror = () => fail(new Error("Could not reach the Cliepp server."));
    const form = new FormData();
    form.append("video", file);
    xhr.send(form);
  };

  ctx.on(window, "clipx-drop", (event) => {
    const file = event.detail && event.detail.files && event.detail.files[0];
    els.drop.classList.remove("over");
    if (file && file.pywebviewFullPath) importPath(file.pywebviewFullPath);
  });
  ["dragenter", "dragover"].forEach((type) => ctx.on(els.drop, type, (event) => { event.preventDefault(); els.drop.classList.add("over"); }));
  ctx.on(els.drop, "dragleave", (event) => { if (!els.drop.contains(event.relatedTarget)) els.drop.classList.remove("over"); });
  ctx.on(els.drop, "drop", (event) => {
    event.preventDefault();
    els.drop.classList.remove("over");
    if (!CONFIG.desktop) uploadFile(event.dataTransfer.files[0]);
  });
  ctx.on(els.file, "change", () => { uploadFile(els.file.files[0]); els.file.value = ""; });
  ctx.on(els.choose, "click", async () => {
    try {
      const { path } = await ctx.api("/api/dialog/open", { method: "POST", json: { kind: "video" } });
      importPath(path);
    } catch (error) {
      if (error.status === 404) els.file.click();
      else if (ctx.alive) fail(error);
    }
  });
  ctx.on(els.pickcookies, "click", async () => {
    try {
      const { path } = await ctx.api("/api/dialog/open", { method: "POST", json: { kind: "cookies" } });
      if (path) $("#cookies", root.root).value = path;
    } catch (error) {
      if (ctx.alive) say(els.srcmsg, false, error.status === 404 ? "Type the cookies.txt path by hand." : error.message);
    }
  });
  let srtContent = null; // browser fallback: file text instead of a path
  ctx.on(els.srtpath, "input", () => { srtContent = null; });
  ctx.on(els.picksrt, "click", async () => {
    try {
      const path = await pickPath(ctx, "srt");
      if (path) { els.srtpath.value = path; srtContent = null; }
    } catch (error) {
      if (!ctx.alive) return;
      if (error.status !== 404) { say(els.optmsg, false, error.message); return; }
      const picked = await readSrtFile();
      if (picked && ctx.alive) { srtContent = picked.content; els.srtpath.value = "(file loaded, " + Math.ceil(picked.content.length / 1024) + " KB)"; }
    }
  });
  ctx.on(els.pclear, "click", () => {
    project = null;
    els.picked.hidden = true;
    els.drop.hidden = false;
    els.pthumb.removeAttribute("src");
    ready();
  });
  ctx.on(els.urlform, "submit", async (event) => {
    event.preventDefault();
    const url = urlInput.value.trim();
    const cookies = $("#cookies", root.root).value.trim();
    busy(true, "Starting download...");
    try {
      const result = await ctx.api("/api/projects/url", { method: "POST", json: { url, cookies: cookies || null } });
      if (!ctx.alive) return;
      if (result.project_id) picked(await ctx.api("/api/projects/" + result.project_id));
      else {
        importJob = result.job;
        Jobs.add(importJob);
        reading = false;
        ready();
        say(els.srcmsg, null, "Downloading... Progress shows under Jobs in the top bar.");
      }
    } catch (error) { if (ctx.alive) fail(error); }
  });
  ctx.defer(Jobs.on(async (job) => {
    if (analyzeJob && job.id === analyzeJob.id) {
      if (job.status === "error" || job.status === "cancelled") {
        analyzing = false;
        ready();
        say(els.optmsg, false, job.error || "Analyze cancelled.");
      } else if (job.project_id) location.hash = "#/p/" + job.project_id;
      else say(els.optmsg, null, job.message || "Downloading...");
    }
    if (!importJob || job.id !== importJob.id) return;
    if (job.status === "done" && job.result?.project_id) {
      try { const data = await ctx.api("/api/projects/" + job.result.project_id); if (ctx.alive) picked(data); }
      catch (error) { if (ctx.alive) fail(error); }
    } else if (job.status === "error" || job.status === "cancelled") {
      importJob = null;
      fail(new Error(job.error || "Import cancelled."));
    }
    else say(els.srcmsg, null, job.message || "Downloading...");
  }));
  ctx.on(els.opts, "submit", async (event) => {
    event.preventDefault();
    if (!canAnalyze(project, urlInput.value, analyzing || reading)) return;
    const body = analyzeBody(root.root);
    try { Object.assign(body, posts.read()); }
    catch (error) { say(els.optmsg, false, error.message); return; }
    if (!(body.max_seconds >= body.min_seconds)) { say(els.optmsg, false, "Durasi maksimal harus sama atau lebih besar dari durasi minimal."); return; }
    analyzing = true;
    ready();
    try {
      const srtPath = els.srtpath.value.trim();
      const transcript = srtContent ? { content: srtContent } : srtPath ? { path: srtPath } : null;
      if (!project) {
        const url = urlInput.value.trim(), cookies = $("#cookies", root.root).value.trim();
        analyzeJob = await Jobs.run("/api/projects/url/analyze", { ...body, url, cookies: cookies || null, transcript });
        if (initialTemplate) pendingTemplates.set(analyzeJob.id, initialTemplate);
        applyInitialTemplate(analyzeJob);
        if (ctx.alive) {
          if (analyzeJob.project_id) location.hash = "#/p/" + analyzeJob.project_id;
          else say(els.optmsg, null, "Downloading... Analyze starts when the download finishes. Cancel under Jobs.");
        }
        return;
      }
      if (srtContent || srtPath) {
        say(els.optmsg, null, "Importing transcript...");
        try {
          await ctx.api("/api/projects/" + project.id + "/transcript/srt", { method: "POST", json: srtContent ? { content: srtContent } : { path: srtPath } });
        } catch (error) {
          error.message = "Transcript: " + error.message;
          throw error;
        }
      }
      const job = await Jobs.run("/api/projects/" + project.id + "/analyze", body);
      if (initialTemplate) pendingTemplates.set(job.id, initialTemplate);
      applyInitialTemplate(job);
      location.hash = "#/p/" + project.id;
    } catch (error) {
      if (!ctx.alive) return;
      analyzing = false;
      ready();
      say(els.optmsg, false, error.message);
    }
  });
  ready();
};

VIEWS.studio = async (root, ctx, { pid, cid }) => {
  const { els } = root;
  const emptyHeader = el("div", { class: "tb-title" }, el("b", { text: "Studio Klip" }));
  const emptyActions = el("div", { class: "tb-acts" });
  Header.use(ctx, { mid: emptyHeader, acts: emptyActions });
  const collection = template("t-project");
  root.clipState = new Map();
  els.collection.append(collection.root);
  const tools = el("details", { class: "studio-project-tools" },
    el("summary", {}, "Project & Aksi", el("span", { class: "tb-chev", "aria-hidden": "true", innerHTML: icon("chevron-down") })));
  const toolsBody = el("div", { class: "stack" }); tools.append(toolsBody);
  collection.toolsBody = toolsBody;
  const tabBar = el("div", { class: "seg studio-tools-tabs", role: "tablist", "aria-label": "Kategori project" });
  toolsBody.append(tabBar);
  const toolTabs = [], toolPanels = new Map();
  let curToolTab = "project";
  const showToolTab = (key) => {
    curToolTab = key;
    for (const [k, list] of toolPanels) for (const node of list) node.hidden = k !== key;
    for (const btn of toolTabs) {
      const on = btn.dataset.ptab === key;
      btn.setAttribute("aria-selected", String(on));
      btn.setAttribute("aria-pressed", String(on));
      btn.tabIndex = on ? 0 : -1;
    }
  };
  for (const [key, label] of [["project", "Project"], ["format", "Format & AI"], ["renders", "Hasil"], ["brand", "Brand Kit"]]) {
    const btn = el("button", { type: "button", role: "tab", "data-ptab": key, text: label, "aria-selected": String(key === curToolTab), "aria-pressed": String(key === curToolTab), tabIndex: key === curToolTab ? 0 : -1 });
    tabBar.append(btn); toolTabs.push(btn); toolPanels.set(key, []);
  }
  ctx.on(tabBar, "click", (event) => { const btn = event.target.closest("[data-ptab]"); if (btn) showToolTab(btn.dataset.ptab); });
  ctx.on(tabBar, "keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (!step) return;
    event.preventDefault(); const i = toolTabs.indexOf(document.activeElement);
    const next = toolTabs[(i + step + toolTabs.length) % toolTabs.length];
    next.focus(); showToolTab(next.dataset.ptab);
  });
  const section = (cat, title, ...nodes) => {
    const node = el("section", { class: "project-section", "data-psec": cat, hidden: cat !== curToolTab }, el("h2", { text: title }), ...nodes);
    toolsBody.append(node); toolPanels.get(cat).push(node); return node;
  };
  section("project", "Project", el("div", { class: "bar" }, collection.els.reanalyze, collection.els.reveal), collection.els.srt.closest("details"));
  section("format", "Format & bahasa", collection.root.querySelector(".toolbar"));
  $("#tb-acts").prepend(tools);
  ctx.defer(() => tools.remove());
  ctx.on(document, "pointerdown", (event) => { if (!tools.contains(event.target)) tools.open = false; });
  ctx.on(tools, "toggle", () => {
    if (tools.open) $(".topbar")?.querySelectorAll("[data-menu][aria-expanded=true]").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
      if (btn.nextElementSibling) btn.nextElementSibling.hidden = true;
    });
  });
  ctx.on(tools, "keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); tools.open = false; tools.firstElementChild.focus(); } });
  const manual = collection.els.addform.closest("details");
  manual.className = "studio-addclip";
  const manualSum = manual.querySelector("summary");
  if (manualSum) manualSum.textContent = "+ Tambah klip custom";
  const fmtSec = (v) => {
    const t = Math.max(0, Number(v) || 0), m = Math.floor(t / 60), s = (t % 60).toFixed(1).replace(/\.0$/, "");
    return m + ":" + (Number(s) < 10 ? "0" : "") + s;
  };
  const playTime = () => {
    const v = document.querySelector(".stage video:not([hidden])") || document.querySelector(".stage video");
    return v && Number.isFinite(v.currentTime) ? fmtSec(v.currentTime) : null;
  };
  const useStart = el("button", { type: "button", class: "btn ghost small", text: "Set Mulai", title: "Ambil waktu mulai dari posisi video saat ini" });
  const useEnd = el("button", { type: "button", class: "btn ghost small", text: "Set Selesai", title: "Ambil waktu selesai dari posisi video saat ini" });
  ctx.on(useStart, "click", () => { const t = playTime(); const inp = $("#ac-start", collection.els.addform); if (t && inp) { inp.value = t; inp.focus(); } });
  ctx.on(useEnd, "click", () => { const t = playTime(); const inp = $("#ac-end", collection.els.addform); if (t && inp) { inp.value = t; inp.focus(); } });
  const addSubmit = collection.els.addform.querySelector('button[type="submit"]');
  if (addSubmit) addSubmit.before(el("div", { class: "bar addclip-picks" }, useStart, useEnd));
  const resultHeading = collection.els.renders.previousElementSibling;
  section("renders", "Hasil Export", collection.els.rcount, collection.els.renders, collection.els.player); resultHeading.remove();
  const brandPanel = collection.els.bscope.closest(".brand-panel"), brandHeading = brandPanel.previousElementSibling;
  section("brand", "Brand Kit", el("p", { class: "hint", text: "Logo, pembuka, dan penutup untuk project ini." }), brandPanel); brandHeading.remove();
  collection.showToolTab = showToolTab;
  const bulk = el("div", { class: "bar studio-bulk" }, collection.els.selall, collection.els.render);
  collection.els.cards.before(bulk, manual);
  let editor = null, editorCtx = null, active = "", project = null, opening = false, mounted = false;
  const library = (name) => {
    for (const key of ["clips", "transcript", "assets", "sfx"]) {
      const panel = key === "clips" ? els.collection : els[key];
      if (!panel) continue;
      panel.hidden = key !== name;
      const button = root.root.querySelector('[data-library="' + key + '"]');
      if (button) {
        button.setAttribute("aria-selected", String(key === name));
        button.tabIndex = key === name ? 0 : -1;
      }
    }
  };
  ctx.on(root.root.querySelector(".studio-rail"), "click", (event) => { const button = event.target.closest("[data-library]"); if (button) library(button.dataset.library); });
  ctx.on(root.root.querySelector(".studio-rail"), "keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault(); const buttons = [...root.root.querySelectorAll("[data-library]")];
    const next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length]; next.focus(); next.click();
  });
  const summary = () => {
    if (!project) return;
    els.summary.textContent = project.clips.length + " klip · " + project.clips.filter((c) => c.selected).length + " terpilih · 1080×1920 MP4";
    collection.els.cards.querySelectorAll("[data-cid]").forEach((card) => card.classList.toggle("active", card.dataset.cid === active));
  };
  root.beforeLeave = async () => {
    try {
      await collection.flush?.();
      if (project?.clips.some((clip) => clip.id === active)) await editor?.flush?.();
      return true;
    } catch (error) { toast(error.message); return false; }
  };
  root.openClip = async (id, force = false) => {
    id ||= active || project?.clips[0]?.id;
    if (!id || (id === active && !force) || opening || !ctx.alive) return;
    opening = true;
    try {
      if (!await root.beforeLeave()) return;
      await collection.refresh?.();
      await editorCtx?.dispose();
      if (!ctx.alive) return;
      if (editor) { killMedia(editor.root); editor.root.remove(); }
      els.transcript.replaceChildren(); els.assets.replaceChildren(); els.sfx?.replaceChildren();
      editor = template("t-editor"); editorCtx = context();
      emptyHeader.hidden = emptyActions.hidden = true;
      editor.studio = root;
      els.workspace.replaceChildren(editor.root);
      active = id; summary();
      await VIEWS.editor(editor, editorCtx, { pid, cid: id });
      if (!ctx.alive) return;
      history.replaceState(null, "", "#/p/" + pid + "/edit/" + id);
      if (typeof current !== "undefined" && current?.view === root) current.hash = location.hash;
    } catch (error) { if (ctx.alive) toast(error.message); }
    finally { opening = false; }
  };
  root.library = library;
  root.applySelectedLayout = async (id, detectFaces) => {
    if (!await root.beforeLeave()) throw new Error("Edit belum tersimpan. Simpan ulang sebelum menerapkan layout.");
    await collection.refresh();
    const clipIds = project.clips.filter((c) => c.selected).map((c) => c.id);
    if (!clipIds.length) throw new Error("Pilih minimal satu klip di daftar Klip.");
    const data = await ctx.api("/api/projects/" + pid + "/template", { method: "POST", json: { id, clip_ids: clipIds, detect_faces: detectFaces } });
    if (data.job) Jobs.add(data.job);
    else window.dispatchEvent(new CustomEvent("clipx-template-applied", { detail: { pid } }));
    return Boolean(data.job);
  };
  collection.projectChanged = (next) => {
    project = next; summary();
    if (!project.clips.length && active) {
      active = ""; editorCtx?.dispose(); editorCtx = null;
      emptyHeader.hidden = emptyActions.hidden = false;
      if (editor) { killMedia(editor.root); editor.root.remove(); editor = null; }
      els.transcript.replaceChildren(); els.assets.replaceChildren(); els.sfx?.replaceChildren();
      els.workspace.replaceChildren(el("div", { class: "empty", text: "Belum ada klip. Cari momen atau tambahkan klip dari Alat project." }));
    }
    if (mounted && (!active || !project.clips.some((c) => c.id === active))) root.openClip(cid && project.clips.some((c) => c.id === cid) ? cid : project.clips[0]?.id);
    if (!active) Header.cmds = { save: () => collection.flush?.(), srt: () => collection.els.srt.click(), reveal: () => collection.els.reveal.click() };
  };
  collection.selectionChanged = summary;
  collection.openClip = async (id) => { await root.openClip(id); };
  root.projectCommands = { srt: () => collection.els.srt.click(), reveal: () => collection.els.reveal.click() };
  collection.beforeExport = () => root.beforeLeave();
  collection.beforeEdit = () => root.beforeLeave();
  ctx.defer(async () => { await editorCtx?.dispose(); if (editor) { killMedia(editor.root); editor.root.remove(); } });
  ctx.on(els.outputFolder, "click", () => collection.els.reveal.click());
  ctx.on(window, "clipx-template-applied", (event) => { if (event.detail.pid === pid && active) root.openClip(active, true); });
  await VIEWS.project(collection, ctx, { pid });
  mounted = true;
  showToolTab("project");
  if (project) await root.openClip(cid && project.clips.some((c) => c.id === cid) ? cid : project.clips[0]?.id);
};

VIEWS.project = async (root, ctx, { pid }) => {
  const { els } = root;
  const manualTitle = $("#ac-title", els.addform), manualTitleHint = el("p", { class: "title-issues", "aria-live": "polite", hidden: true });
  manualTitle.after(manualTitleHint);
  drawTitleIssues(manualTitleHint, manualTitle.value);
  ctx.on(manualTitle, "input", () => drawTitleIssues(manualTitleHint, manualTitle.value));
  const drawAutosaveHint = (state) => {
    if (!els.autosaveHint) return;
    const h = formatAutosaveHint(state);
    els.autosaveHint.textContent = h.text;
    els.autosaveHint.className = h.cls;
    els.autosaveHint.title = h.title;
  };
  const save = autoSaver(drawAutosaveHint);
  configReady.then(() => { if (ctx.alive) save.syncSchedule(); });
  ctx.defer(() => save.teardown());
  root.flush = async () => { await save.flush(); if (failedSaves.size) throw new Error("Edit project belum tersimpan. Coba simpan ulang."); };
  let project = null;
  if (els.autosaveHint) {
    ctx.on(els.autosaveHint, "click", async () => {
      if (save.pendingCount() > 0) {
        say(els.msg, null, "Saving...");
        await save.flush();
        if (ctx.alive && els.msg.className === "msg") say(els.msg, true, "Saved.");
      } else {
        sessionStorage.setItem("clipx.settingsTab", "display");
        location.hash = "#/models";
      }
    });
  }
  Header.use(ctx, { cmds: { save: async () => {
    say(els.msg, null, "Saving...");
    await save.flush();
    if (ctx.alive && els.msg.className === "msg") say(els.msg, true, "Saved.");
  }, srt: () => els.srt.click(), reveal: () => els.reveal.click() } });
  const drawTlang = langPicker(ctx, els.tlang, { placeholder: "Pick a language", project: () => project ? project.languages : [] });
  let formats = lastFormats.filter((f) => CONFIG.formats.includes(f));
  if (!formats.length) formats = [CONFIG.formats[0] || "9:16"];

  for (const name of CONFIG.formats) {
    els.formats.append(el("button", { class: "chip", type: "button", text: name, "data-fmt": name, "aria-pressed": String(formats.includes(name)) }));
  }
  ctx.on(els.formats, "click", (event) => {
    const button = event.target.closest("[data-fmt]");
    if (!button) return;
    const on = button.getAttribute("aria-pressed") !== "true";
    if (!on && formats.length === 1) return;
    button.setAttribute("aria-pressed", String(on));
    formats = CONFIG.formats.filter((f) => (f === button.dataset.fmt ? on : formats.includes(f)));
    lastFormats = formats;
  });

  const hookRevisions = new Map();
  const failedSaves = new Set();
  const patchClip = (cid, body, revision = hookRevisions.get(cid)) => {
    const saveKey = cid + ":" + Object.keys(body).join(",");
    return api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: body })
    .then((next) => {
      failedSaves.delete(saveKey);
      if (!ctx.alive || !("hook" in body)) return;
      const clip = project.clips.find((item) => item.id === cid);
      if (!clip || clip.hook !== body.hook || hookRevisions.get(cid) !== revision) return;
      clip.hook_score = next.hook_score;
      const badge = els.cards.querySelector('[data-cid="' + cid + '"] .hook-score');
      if (badge) drawHookScore(badge, clip);
    })
    .catch((error) => { failedSaves.add(saveKey); if (ctx.alive) say(els.msg, false, error.message); });
  };

  const lockActions = () => {
    const job = Jobs.forProject(pid);
    for (const key of ["translate", "reanalyze", "srt"]) els[key].disabled = Boolean(job);
    els.render.disabled = Boolean(job) || !project || !project.clips.some((clip) => clip.selected);
    els.batchTemplate.disabled = Boolean(job) || !project?.clips.length;
    if (job) say(els.msg, null, (KIND[job.kind] || "Job") + " running: " + (job.message || job.stage || ""));
    else if (els.msg.className === "msg") say(els.msg, null, "");
  };

  const drawCards = () => {
    els.cards.replaceChildren();
    const clips = [...project.clips].sort((a, b) => (b.score || 0) - (a.score || 0) || a.start - b.start);
    if (!clips.length) {
      const box = el("div", { class: "empty", style: "grid-column:1/-1" }, el("b", { text: "Belum ada klip" }));
      if (project.status === "analyzing") {
        box.append(el("span", { class: "hint", text: "Sedang mencari momen menarik. Klip akan muncul otomatis." }));
      } else {
        box.append(el("span", { class: "hint", text: "Cari momen viral dengan AI atau tambah potongan klip manual." }),
          el("div", { class: "bar", style: "justify-content:center;width:100%" },
            el("button", { class: "btn primary small", type: "button", text: "Cari Momen Viral", "data-empty-act": "reanalyze" }),
            el("button", { class: "btn small", type: "button", text: "Tambah Klip Manual", "data-empty-act": "manual" })));
        box.addEventListener("click", (event) => {
          const act = event.target.closest("[data-empty-act]")?.dataset.emptyAct;
          if (act === "reanalyze") els.reanalyze.click();
          else if (act === "manual") {
            const tools = root.toolsBody?.closest("details");
            if (tools) tools.open = true;
            root.showToolTab?.("project");
            $("#ac-title", root.toolsBody || root.root)?.focus();
          }
        });
      }
      els.cards.append(box);
      applyFilter();
      return;
    }
    clips.forEach((clip, k) => {
      const thumb = "/media/" + pid + "/clips/" + clip.id + "/thumb.jpg?s=" + clip.start;
      const score = Math.round(clip.score || 0);
      const name = clip.title || "clip";
      const hookBadge = el("span", { class: "badge hook-score", hidden: true });
      drawHookScore(hookBadge, clip);
      const titleHint = el("p", { class: "title-issues", "aria-live": "polite", hidden: true });
      drawTitleIssues(titleHint, clip.title, clip.hook);
      els.cards.append(el("article", { class: "card" + (clip.selected ? "" : " off"), "data-cid": clip.id, tabIndex: 0, "aria-label": "Buka klip " + name },
        el("label", { class: "clip-bulk check" }, el("input", { type: "checkbox", checked: Boolean(clip.selected), "data-act": "select", "aria-label": "Pilih " + name })),
        el("button", { class: "thumb", type: "button", "data-act": "preview", "aria-label": "Preview " + name }, thumbImg(thumb),
          el("span", { class: "score" + (score >= 75 ? " hi" : ""), text: "#" + (k + 1) + " · Skor " + score, title: "Skor AI, bukan jaminan jumlah penonton", "aria-label": "Peringkat " + (k + 1) + ", skor " + score })),
        el("div", { class: "card-body" },
          el("div", { class: "seg keep", role: "group", "aria-label": "Keep or discard " + name },
            el("button", { type: "button", text: "Pilih", "data-act": "keep", "aria-pressed": String(Boolean(clip.selected)) }),
            el("button", { type: "button", text: "Lewati", "data-act": "discard", "aria-pressed": String(!clip.selected) })),
          el("input", { class: "title-in", value: clip.title || "", maxLength: 200, "data-act": "title", "aria-label": "Judul klip" }),
          titleHint,
          el("p", { class: "clip-hook", text: clip.hook || "Belum ada teks pembuka" }),
          el("details", { class: "card-hook" },
            el("summary", { class: "hint" }, "Hook dan deskripsi", hookBadge),
            el("p", { class: "hint", text: clip.reason || "" }),
            el("input", { class: "input", value: clip.hook || "", maxLength: 120, "data-act": "hook", placeholder: "Hook line", "aria-label": "Hook line" }),
            el("textarea", { class: "input", value: clip.description || "", maxLength: 2200, rows: 4, "data-act": "desc", placeholder: "Post description", "aria-label": "Post description" }),
            el("div", { class: "bar" },
              el("button", { class: "btn ghost small", type: "button", text: "Salin", "data-act": "copydesc" }),
              el("button", { class: "btn ghost small", type: "button", text: "Tulis ulang", "data-act": "regen", title: "Tulis hook dan deskripsi baru dengan AI" }))),
          el("div", { class: "meta" }, el("span", { text: clock(clip.start) + " - " + clock(clip.end) }), el("span", { text: Math.round(clip.end - clip.start) + " dtk" }))),
        el("div", { class: "card-foot" },
          el("a", { class: "btn primary small", href: "#/p/" + pid + "/edit/" + clip.id, text: "Edit", "data-act": "open" }),
          el("button", { class: "btn small", type: "button", text: "Putar", "data-act": "preview" }),
          el("button", { class: "btn small", type: "button", text: "Gandakan", "data-act": "duplicate" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Hapus", "data-act": "delete" }))));
    });
    applyFilter();
  };

  // Gallery filter and counts: cards are hidden, never rebuilt.
  let filter = "all";
  const applyFilter = () => {
    const kept = project.clips.filter((clip) => clip.selected).length;
    const total = project.clips.length;
    for (const card of els.cards.querySelectorAll("[data-cid]")) {
      const on = !card.classList.contains("off");
      card.hidden = filter === "keep" ? !on : filter === "off" ? on : false;
    }
    const [all, keep, off] = els.filter.querySelectorAll("button");
    all.textContent = "Semua " + total;
    keep.textContent = "Dipilih " + kept;
    off.textContent = "Dilewati " + (total - kept);
    els.gcount.textContent = total ? "Diurutkan dari skor tertinggi" : "";
    els.render.textContent = "Ekspor Semua Terpilih (" + kept + ")";
    els.selall.textContent = total && kept === total ? "Lepas semua" : "Pilih semua";
    els.selall.disabled = !total;
    root.selectionChanged?.();
    lockActions();
  };

  // One shared preview player for clip segments.
  let previewEnd = null, pending = null;
  const closePreview = () => {
    previewEnd = pending = null;
    killMedia(els.cplayer);
    els.cplayer.hidden = true;
  };
  const playFrom = (clip) => { els.cvideo.currentTime = clip.start; els.cvideo.play().catch(() => {}); };
  const openPreview = (clip) => {
    killMedia(els.player);
    els.player.hidden = true;
    previewEnd = clip.end;
    els.cplabel.textContent = (clip.title || "Clip") + " · " + clock(clip.start) + " - " + clock(clip.end);
    if (els.cvideo.getAttribute("src") !== project.source_url) { pending = clip; els.cvideo.src = project.source_url; }
    else if (els.cvideo.readyState >= 1) playFrom(clip);
    else pending = clip;
    els.cplayer.hidden = false;
    els.cplayer.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  ctx.on(els.cvideo, "loadedmetadata", () => { if (pending) { playFrom(pending); pending = null; } });
  ctx.on(els.cvideo, "timeupdate", () => {
    if (previewEnd !== null && els.cvideo.currentTime >= previewEnd) { els.cvideo.pause(); previewEnd = null; }
  });
  ctx.on(els.cvideo, "error", () => { if (els.cvideo.getAttribute("src")) say(els.msg, false, "Could not load the source video."); });
  ctx.on(els.cclose, "click", closePreview);
  ctx.on(els.filter, "click", (event) => {
    const button = event.target.closest("[data-f]");
    if (!button) return;
    filter = button.dataset.f;
    els.filter.querySelectorAll("button").forEach((node) => node.setAttribute("aria-pressed", String(node === button)));
    applyFilter();
  });

  const drawRenders = () => {
    els.player.hidden = true;
    killMedia(els.player);
    els.player.replaceChildren();
    els.renders.replaceChildren();
    const titles = Object.fromEntries(project.clips.map((clip) => [clip.id, clip.title]));
    els.rcount.textContent = project.renders.length ? String(project.renders.length) : "";
    if (!project.renders.length) {
      els.renders.append(el("div", { class: "hint", text: "Belum ada hasil. Pilih klip lalu tekan Export Semua Terpilih." }));
      return;
    }
    for (const item of [...project.renders].reverse()) {
      const title = titles[item.clip_id] || "Klip dihapus", label = title + " · " + item.format + " · " + item.lang;
      els.renders.append(el("div", { class: "render", "data-rid": item.id },
        el("div", { class: "render-info" }, el("b", { text: title, title: label }), el("span", { class: "hint", text: item.format + " · " + item.lang })),
        el("div", { class: "bar" },
          el("button", { class: "btn small", type: "button", text: "Putar", "data-act": "play", "data-url": item.url }),
          el("a", { class: "btn small", href: item.download, text: "Unduh", download: "" }),
          // Backend reveals the exported copy when the render has one, else the project file.
          el("button", { class: "btn ghost small", type: "button", text: "Buka folder", "data-act": "reveal", title: item.exported || "Tampilkan di folder project" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Hapus", "data-act": "rdelete" }))));
    }
  };

  const drawLangs = () => {
    const current = els.lang.value || project.language;
    els.lang.replaceChildren(...(project.languages.length ? project.languages : [project.language || ""]).map((lang) =>
      el("option", { value: lang, text: !lang ? "asli" : lang + (lang === project.language ? " (asli)" : "") })));
    if ([...els.lang.options].some((option) => option.value === current)) els.lang.value = current;
  };

  const load = async () => {
    await save.flush();
    project = await ctx.api("/api/projects/" + pid);
    els.name.textContent = root.openClip ? "Klip (" + project.clips.length + ")" : project.name;
    if (!root.openClip) Header.set(project.name);
    els.status.textContent = ({ ready: "Siap", error: "Gagal", new: "Baru", analyzing: "Mencari momen", rendering: "Mengekspor" })[project.status] || "Memproses";
    els.status.className = "badge" + (project.status === "ready" ? " ok" : project.status === "error" ? " bad" : project.status === "new" ? "" : " run");
    els.sub.textContent = clock(project.source.duration) + " · " + project.source.width + "x" + project.source.height;
    if (project.status === "error" && project.error) say(els.msg, false, project.error);
    drawLangs();
    drawCards();
    drawRenders();
    lockActions();
    root.projectChanged?.(project);
  };
  root.refresh = load;

  ctx.on(window, "clipx-template-applied", (event) => { if (event.detail.pid === pid) load().catch((error) => { if (ctx.alive) say(els.msg, false, error.message); }); });
  try { await load(); } catch (error) {
    if (ctx.alive) { els.cards.replaceChildren(el("div", { class: "err-box", text: error.message })); }
    return;
  }
  ctx.on(els.batchTemplate, "click", async () => {
    els.batchTemplate.disabled = true;
    try {
      const { templates } = await ctx.api("/api/layout-templates");
      if (!ctx.alive) return;
      const tiles = el("div", { class: "layout-tiles" });
      const faces = el("input", { type: "checkbox" });
      const cancel = el("button", { class: "btn", type: "button", text: "Batal" });
      const picker = el("section", { class: "template-picker" }, el("h2", { text: "Terapkan template ke semua" }), el("p", { class: "hint", text: "Mengubah semua klip, termasuk yang dilewati. Export tetap memakai klip terpilih." }), tiles, el("label", { class: "check" }, faces, " Deteksi wajah"), cancel);
      if (root.toolsBody) root.toolsBody.prepend(picker); else els.cards.before(picker);
      ctx.on(cancel, "click", () => { picker.remove(); lockActions(); });
      templateTiles(tiles, templates, "", async (id) => {
        tiles.querySelectorAll("button").forEach((b) => { b.disabled = true; });
        try {
          await save.flush();
          if (failedSaves.size) throw new Error("Edit belum tersimpan. Simpan ulang sebelum menerapkan template.");
          const data = await ctx.api("/api/projects/" + pid + "/template", { method: "POST", json: { id, clip_ids: project.clips.map((c) => c.id), detect_faces: faces.checked } });
          if (data.job) Jobs.add(data.job); else await load();
          picker.remove(); say(els.msg, true, data.job ? "Wajah sedang dicari. Progres ada di Proses." : "Template diterapkan ke semua klip.");
        } catch (error) { say(els.msg, false, templateError(error)); tiles.querySelectorAll("button").forEach((b) => { b.disabled = false; }); }
        finally { lockActions(); }
      });
    } catch (error) { if (ctx.alive) say(els.msg, false, templateError(error)); lockActions(); }
  });
  const postBox = el("section", { class: "stack post-defaults" });
  const fmtSec = root.toolsBody?.querySelector('[data-psec="format"]');
  if (fmtSec) fmtSec.append(postBox);
  else if (root.toolsBody) root.toolsBody.append(postBox);
  else els.cards.before(postBox);
  postBox.append(el("h2", { text: "Tambahan deskripsi" }));
  const posts = postFields(ctx, postBox, project);
  const postMessage = el("p", { class: "msg", "aria-live": "polite" });
  const postSave = el("button", { class: "btn", type: "button", text: "Simpan tambahan" });
  const postApply = el("button", { class: "btn", type: "button", text: "Pakai di semua klip" });
  postBox.append(el("div", { class: "bar" }, postSave, postApply), el("p", { class: "hint", text: "Pengaturan dipakai saat Cari ulang dan Tulis ulang. Deskripsi manual tidak berubah sampai diterapkan atau ditulis ulang." }), postMessage);
  const savePosts = async (apply) => {
    let body;
    try { body = posts.read(); } catch (error) { say(postMessage, false, error.message); return; }
    postSave.disabled = postApply.disabled = true;
    try {
      await save.flush();
      const next = await ctx.api("/api/projects/" + pid, { method: "PATCH", json: body });
      Object.assign(project, { post_tags: next.post_tags, post_source: next.post_source });
      if (apply) { project = await ctx.api("/api/projects/" + pid + "/posts/apply", { method: "POST" }); drawCards(); }
      if (ctx.alive) say(postMessage, true, apply ? "Tambahan diterapkan ke semua klip." : "Tambahan tersimpan untuk Tulis ulang.");
    } catch (error) { if (ctx.alive) say(postMessage, false, error.message); }
    finally { if (ctx.alive) postSave.disabled = postApply.disabled = false; }
  };
  ctx.on(postSave, "click", () => savePosts(false));
  ctx.on(postApply, "click", () => savePosts(true));

  // Branding: {} override = global. Custom stores only the fields edited here; the backend merges them per field over global.
  let customMode = Object.keys(project.branding || {}).length > 0;
  const putBranding = async (override) => {
    const data = await api("/api/projects/" + pid + "/branding", { method: "PUT", json: override });
    project.branding = data.override || {};
    project.branding_effective = data.effective || {};
    return project.branding_effective;
  };
  const fillBranding = brandingEditor(els.branding, ctx, {
    data: () => project.branding_effective || {},
    save: (change) => {
      const override = structuredClone(project.branding || {});
      for (const [key, fields] of Object.entries(change)) override[key] = { ...(override[key] || {}), ...fields };
      return putBranding(override);
    },
    readonly: () => !customMode,
    imageUrl: () => "/media/branding/watermark?pid=" + pid,
  });
  els.bscope.value = customMode ? "custom" : "global";
  fillBranding();
  ctx.on(els.bscope, "change", async () => {
    if (els.bscope.value === "custom") { customMode = true; fillBranding(); return; }
    if (Object.keys(project.branding || {}).length && !await ask({ title: "Atur ulang Brand Kit", text: "Hapus pengaturan Brand Kit project ini dan pakai pengaturan utama?", ok: "Atur ulang", danger: true })) { els.bscope.value = "custom"; return; }
    els.bscope.disabled = true;
    try {
      await putBranding({});
      customMode = false;
    } catch (error) {
      if (ctx.alive) { say(els.msg, false, error.message); els.bscope.value = "custom"; }
    } finally {
      if (ctx.alive) { els.bscope.disabled = false; fillBranding(); }
    }
  });

  ctx.defer(Jobs.on((job) => {
    if (job.project_id !== pid) return;
    lockActions();
    if (["done", "error", "cancelled"].includes(job.status)) {
      if (job.status === "done") say(els.msg, true, job.message === "No part matches the prompt." ? job.message : (KIND[job.kind] || "Job") + " finished.");
      load().catch(() => {});
    }
  }));

  ctx.on(els.cards, "input", (event) => {
    const act = event.target.dataset.act;
    const field = { title: "title", hook: "hook", desc: "description" }[act];
    if (!field) return;
    const card = event.target.closest("[data-cid]"), cid = card.dataset.cid;
    const value = event.target.value;
    const clip = project.clips.find((item) => item.id === cid);
    if (clip) {
      clip[field] = value;
      if (field === "hook") { hookRevisions.set(cid, (hookRevisions.get(cid) || 0) + 1); delete clip.hook_score; drawHookScore(card.querySelector(".hook-score"), clip); }
      if (field === "title" || field === "hook") drawTitleIssues(card.querySelector(".title-issues"), clip.title, clip.hook);
    }
    const revision = hookRevisions.get(cid);
    save.call(field[0] + cid, () => patchClip(cid, { [field]: value }, revision));
  });
  const setSelected = (clip, card) => {
    card.classList.toggle("off", !clip.selected);
    const [keep, discard] = card.querySelectorAll(".keep button");
    keep.setAttribute("aria-pressed", String(clip.selected));
    discard.setAttribute("aria-pressed", String(!clip.selected));
    card.querySelector('[data-act="select"]').checked = Boolean(clip.selected);
    save.call("s" + clip.id, () => patchClip(clip.id, { selected: clip.selected }));
  };
  ctx.on(els.cards, "click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) {
      const card = event.target.closest("[data-cid]");
      if (card && !event.target.closest("input, textarea, button, a, summary, label, details")) root.openClip?.(card.dataset.cid);
      return;
    }
    const act = button.dataset.act;
    const card = button.closest("[data-cid]");
    const clip = project.clips.find((item) => item.id === card.dataset.cid);
    if (!clip) return;
    if (act === "open" && root.openClip) { event.preventDefault(); root.openClip(clip.id); return; }
    if (act === "keep" || act === "discard" || act === "select") {
      clip.selected = act === "select" ? button.checked : act === "keep";
      setSelected(clip, card);
      applyFilter();
      return;
    }
    if (act === "preview") { if (root.openClip) root.openClip(clip.id); else openPreview(clip); return; }
    if (act === "copydesc") {
      const ok = await copyText(card.querySelector("[data-act=desc]").value);
      say(els.msg, ok, ok ? "Description copied." : "Could not copy. Select the text and press Ctrl+C.");
      return;
    }
    if (act === "regen") {
      const cid = clip.id;
      const fields = card.querySelectorAll("[data-act=hook], [data-act=desc]");
      button.disabled = true;
      button.textContent = typeof window.tr === "function" ? window.tr("Menulis...") : "Menulis...";
      fields.forEach((node) => { node.disabled = true; });
      try {
        await save.flush();
        const next = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/hook", { method: "POST", json: { fields: ["hook", "description"] } });
        // The gallery may have reloaded meanwhile: write into whatever is current now.
        const live = project.clips.find((item) => item.id === cid);
        if (live) { live.hook = next.hook || ""; live.description = next.description || ""; live.hook_score = next.hook_score; }
        const now = els.cards.querySelector('[data-cid="' + cid + '"]');
        if (!now) return;
        now.querySelector("[data-act=hook]").value = next.hook || "";
        now.querySelector("[data-act=desc]").value = next.description || "";
        if (live) { drawHookScore(now.querySelector(".hook-score"), live); drawTitleIssues(now.querySelector(".title-issues"), live.title, live.hook); }
        say(els.msg, true, "Hook and description rewritten.");
      } catch (error) {
        if (ctx.alive) say(els.msg, false, aiError(error));
      } finally {
        if (ctx.alive) { button.disabled = false; button.textContent = "Tulis ulang"; fields.forEach((node) => { node.disabled = false; }); }
      }
      return;
    }
    if (act === "duplicate") {
      button.disabled = true;
      try {
        await save.flush();
        await ctx.api("/api/projects/" + pid + "/clips/" + clip.id + "/duplicate", { method: "POST" });
        await load();
        if (ctx.alive) say(els.msg, true, "Clip duplicated.");
      } catch (error) { if (ctx.alive) { button.disabled = false; say(els.msg, false, error.message); } }
      return;
    }
    if (act === "delete" && root.beforeEdit && !await root.beforeEdit()) return;
    if (act !== "delete" || !await ask({ title: "Hapus klip", text: "Hapus klip ini?", ok: "Hapus", danger: true }) || !ctx.alive) return;
    try {
      await ctx.api("/api/projects/" + pid + "/clips/" + card.dataset.cid, { method: "DELETE" });
      await load();
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.cards, "keydown", (event) => {
    if (event.target.matches("article[data-cid]") && ["Enter", " "].includes(event.key)) { event.preventDefault(); root.openClip?.(event.target.dataset.cid); }
  });
  ctx.on(els.selall, "click", () => {
    const all = project.clips.every((clip) => clip.selected);
    for (const clip of project.clips) {
      if (clip.selected === !all) continue;
      clip.selected = !all;
      const card = els.cards.querySelector('[data-cid="' + clip.id + '"]');
      if (card) setSelected(clip, card);
    }
    applyFilter();
  });
  ctx.on(els.render, "click", async () => {
    if (root.beforeExport) {
      if (!await root.beforeExport()) return;
      await load();
    }
    const ids = project.clips.filter((clip) => clip.selected)
      .sort((a, b) => (b.score || 0) - (a.score || 0) || a.start - b.start).map((clip) => clip.id);
    if (!ids.length) { say(els.msg, false, "Keep at least one clip."); return; }
    try {
      await save.flush();
      if (await exportDialog(ctx, { pid, project, clipIds: ids, formats, lang: els.lang.value || project.language || "" }) && ctx.alive)
        say(els.msg, null, "Render queued. Progress shows under Jobs in the top bar.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.srt, "click", async () => {
    if (root.beforeEdit && !await root.beforeEdit()) return;
    if (!await ask({ title: "Impor transkrip", text: "Impor .srt mengganti transkrip project dan menghapus terjemahan. Lanjutkan?", ok: "Impor", danger: true }) || !ctx.alive) return;
    let json = null;
    try {
      const path = await pickPath(ctx, "srt");
      if (path) json = { path };
    } catch (error) {
      if (!ctx.alive) return;
      if (error.status !== 404) { say(els.msg, false, error.message); return; }
      json = await readSrtFile();
    }
    if (!json || !ctx.alive) return;
    els.srt.disabled = true;
    say(els.msg, null, "Importing transcript...");
    try {
      await ctx.api("/api/projects/" + pid + "/transcript/srt", { method: "POST", json });
      say(els.msg, true, "Transcript imported. Re-analyze to pick clips from it.");
      await load();
    } catch (error) {
      if (ctx.alive) say(els.msg, false, error.message);
    } finally {
      if (ctx.alive) els.srt.disabled = false;
    }
  });
  ctx.on(els.translate, "click", async () => {
    const lang = els.tlang.value.trim().toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z]{2,8})?$/.test(lang)) { say(els.msg, false, "Pick a language to translate to."); return; }
    try { await Jobs.run("/api/projects/" + pid + "/translate", { lang }); els.tlang.value = ""; drawTlang(); } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.reanalyze, "click", async () => {
    if (root.beforeEdit && !await root.beforeEdit()) return;
    if (project.clips.length && !await ask({ title: "Cari ulang", text: "Cari ulang mengganti semua klip saat ini. Lanjutkan?", ok: "Cari ulang", danger: true })) return;
    const o = project.options || {};
    const body = {
      direction: o.direction || "", count: o.count || CONFIG.clip_count || 5,
      min_seconds: o.min_seconds || CONFIG.min_seconds || 30, max_seconds: o.max_seconds || CONFIG.max_seconds || 90,
      title_language: o.title_language || "",
    };
    try { await Jobs.run("/api/projects/" + pid + "/analyze", body); } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.reveal, "click", () => api("/api/reveal", { method: "POST", json: { pid } }).catch((error) => toast(error.message)));
  ctx.on(els.addform, "submit", async (event) => {
    event.preventDefault();
    const startInput = $("#ac-start", els.addform), endInput = $("#ac-end", els.addform);
    const start = parseTime(startInput.value), end = parseTime(endInput.value);
    const errors = [[startInput, !startInput.value.trim() || !Number.isFinite(start) || start < 0 ? "Isi waktu mulai yang valid (m:ss atau detik)." : ""],
      [endInput, !endInput.value.trim() || !Number.isFinite(end) ? "Isi waktu selesai yang valid (m:ss atau detik)." : end <= start ? "Waktu selesai harus setelah waktu mulai." : end > project.source.duration ? "Waktu selesai melewati durasi video." : ""]];
    for (const [input, text] of errors) { const hint = $("#" + input.id + "-error", els.addform); hint.textContent = text; hint.hidden = !text; input.setAttribute("aria-invalid", String(Boolean(text))); }
    say($("#ac-message", els.addform), true, "");
    const invalid = errors.find(([, text]) => text); if (invalid) { invalid[0].focus(); return; }
    try {
      await ctx.api("/api/projects/" + pid + "/clips", { method: "POST", json: { start, end, title: manualTitle.value.trim() || "Tanpa judul" } });
      event.target.reset();
      await load();
    } catch (error) { if (ctx.alive) say($("#ac-message", els.addform), false, "Klip gagal ditambahkan: " + error.message); }
  });
  ctx.on(els.renders, "click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const rid = button.closest("[data-rid]").dataset.rid;
    if (button.dataset.act === "play") {
      closePreview();
      killMedia(els.player);
      els.player.replaceChildren(el("video", { controls: true, autoplay: true, src: button.dataset.url, "aria-label": "Pratinjau hasil ekspor" }));
      els.player.hidden = false;
      els.player.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (button.dataset.act === "reveal") {
      api("/api/reveal", { method: "POST", json: { pid, rid } }).catch((error) => toast(error.message));
    } else if (button.dataset.act === "rdelete" && await ask({ title: "Hapus hasil ekspor", text: "Hapus file hasil ekspor ini?", ok: "Hapus", danger: true }) && ctx.alive) {
      try { await ctx.api("/api/projects/" + pid + "/renders/" + rid, { method: "DELETE" }); await load(); } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    }
  });
};

VIEWS.history = async (root, ctx) => {
  const { els } = root;
  const draw = (projects) => {
    els.count.textContent = projects.length ? projects.length + " project" : "";
    els.grid.replaceChildren();
    if (!projects.length) {
      els.grid.append(el("div", { class: "empty", style: "grid-column:1/-1" }, el("b", { text: "Belum ada project" }), "Pilih video atau tempel tautan di atas untuk mulai."));
      return;
    }
    for (const p of projects) {
      const img = thumbImg(p.thumb);
      const badge = p.status === "ready" ? " ok" : p.status === "error" ? " bad" : p.status === "new" ? "" : " run";
      const statusLabel = ({ ready: "Siap", error: "Gagal", new: "Baru", analyzing: "Mencari", rendering: "Ekspor", importing: "Mengimpor" })[p.status] || p.status;
      els.grid.append(el("article", { class: "pcard", "data-pid": p.id },
        el("div", { class: "thumb" }, el("a", { href: "#/p/" + p.id, tabIndex: -1, "aria-label": p.name }, img)),
        el("div", { class: "body" },
          el("a", { class: "name", href: "#/p/" + p.id, text: p.name, title: p.name }),
          el("div", { class: "meta" }, el("span", { text: clock(p.duration) + " · " + p.clip_count + " klip · " + p.render_count + " hasil Export" }), el("span", { class: "badge" + badge, text: statusLabel })),
          el("span", { class: "hint", text: new Date(p.updated).toLocaleString() })),
        el("div", { class: "foot" },
          el("a", { class: "btn small", href: "#/p/" + p.id, text: "Buka" }),
          el("button", { class: "btn ghost small", type: "button", text: "Ganti nama", "data-act": "rename" }),
          el("span", { style: "flex:1" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Hapus", "data-act": "delete" }))));
    }
  };
  const load = async () => draw(await ctx.api("/api/projects"));
  ctx.on(els.grid, "click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const card = button.closest("[data-pid]");
    const pid = card.dataset.pid;
    try {
      if (button.dataset.act === "rename") {
        const current = card.querySelector(".name").textContent;
        const name = (await ask({ title: "Nama project", input: true, value: current, ok: "Simpan" }) || "").trim();
        if (!name || name === current) return;
        await ctx.api("/api/projects/" + pid, { method: "PATCH", json: { name } });
      } else {
        if (!await ask({ title: "Hapus project", text: "Hapus project ini beserta hasil exportnya? Video asli tetap tersimpan.", ok: "Hapus", danger: true }) || !ctx.alive) return;
        await ctx.api("/api/projects/" + pid, { method: "DELETE" });
      }
      await load();
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.defer(Jobs.on((job) => {
    if (["import", "analyze", "render"].includes(job.kind) && ["done", "error", "cancelled"].includes(job.status)) load().catch(() => {});
  }));
  try { await load(); } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
};

VIEWS.gallery = async (root, ctx) => {
  const { els } = root, searchDelay = debouncer(250);
  let range = "all", offset = 0, sequence = 0, loading = false, items = [], images = context(), closePlayer = () => {};
  const queue = [];
  let active = 0;
  const pump = () => {
    while (active < 3 && queue.length && ctx.alive) {
      const { img, url, owner } = queue.shift();
      if (!owner.alive) continue;
      active++;
      fetch(url, { signal: owner.signal }).then((response) => {
        if (!response.ok) throw new Error("Thumbnail unavailable");
        return response.blob();
      }).then((blob) => {
        if (!owner.alive) return;
        const src = URL.createObjectURL(blob);
        owner.defer(() => { img.removeAttribute("src"); URL.revokeObjectURL(src); });
        img.src = src;
        img.previousElementSibling.hidden = true;
      }).catch(() => {
        if (owner.alive) img.previousElementSibling.textContent = "Pratinjau tidak tersedia";
      }).finally(() => { active--; pump(); });
    }
  };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !entry.target.isConnected) continue;
      const img = entry.target;
      observer.unobserve(img);
      queue.push({ img, url: img.dataset.thumb, owner: images });
    }
    pump();
  }, { root: els.scroll, rootMargin: "160px" });
  ctx.defer(() => { searchDelay.cancel(); observer.disconnect(); queue.length = 0; images.dispose(); closePlayer(); });
  const play = (item, opener) => {
    if (item.missing) return;
    closePlayer();
    const media = context(), video = el("video", { controls: true, autoplay: true, playsInline: true, src: item.url, "aria-label": item.title });
    const close = el("button", { class: "btn", type: "button", text: "Tutup" });
    const dialog = el("dialog", { class: "xd gallery-player", "aria-labelledby": "gallery-player-title" },
      el("div", { class: "xd-in" }, el("header", { class: "xd-head" }, el("h2", { id: "gallery-player-title", text: item.title }), el("span", { class: "grow" }), close), video));
    let closed = false;
    closePlayer = () => {
      if (closed) return;
      closed = true;
      media.dispose(); killMedia(dialog); dialog.close(); dialog.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    media.on(close, "click", () => closePlayer());
    media.on(dialog, "close", () => closePlayer());
    media.on(video, "error", () => toast("Video hasil export tidak tersedia. Muat ulang halaman untuk memeriksa file."));
    document.body.append(dialog); dialog.showModal(); close.focus();
  };
  const button = (text, action, className = "") => el("button", { class: "btn small " + className, type: "button", text, "data-gallery-act": action });
  const card = (item, index) => {
    const preview = el("div", { class: "gallery-preview" }, el("span", { class: "gallery-placeholder", text: item.missing ? "File tidak ada" : "Memuat pratinjau" }));
    if (!item.missing) {
      const img = el("img", { alt: "", loading: "lazy", decoding: "async", "data-thumb": item.thumbnail });
      preview.append(img); observer.observe(img);
    }
    preview.append(el("span", { class: "gallery-duration", text: item.durationLabel }), el("span", { class: "gallery-score", text: item.scoreLabel, title: "Skor viral AI dari 100" }));
    const actions = el("div", { class: "gallery-actions" });
    if (!item.missing) actions.append(button("Putar", "play", "primary"), el("a", { class: "btn small", href: item.url + "?download=1", download: "", text: "Unduh" }));
    if (item.editUrl) actions.append(el("a", { class: "btn small", href: item.editUrl, text: "Edit ulang" }));
    if (!item.missing) actions.append(button("Buka folder", "reveal"));
    actions.append(button(item.missing ? "Hapus dari daftar" : "Hapus file", "delete", "danger"));
    preview.append(actions);
    return el("article", { class: "gallery-card" + (item.missing ? " missing" : ""), role: "listitem", tabIndex: index ? -1 : 0, "data-index": index,
      "aria-label": item.title + ". " + item.durationLabel + ". " + item.scoreLabel + (item.missing ? ". File hilang" : ". Tekan Enter untuk putar") }, preview,
      el("div", { class: "gallery-details" }, el("h2", { text: item.title, title: item.title }),
        el("a", { href: "#/p/" + item.project_id, text: item.project_name, title: item.project_name }),
        el("div", { class: "gallery-meta" }, el("time", { dateTime: item.created, text: item.dateLabel }), el("span", { text: item.formatLabel }))));
  };
  const load = async (append = false) => {
    const seq = ++sequence;
    loading = true; els.more.disabled = true; els.grid.setAttribute("aria-busy", "true"); say(els.msg, null, "");
    if (!append) {
      offset = 0; items = []; observer.disconnect(); queue.length = 0; images.dispose(); images = context();
      els.more.hidden = true;
      els.grid.replaceChildren(...Array.from({ length: 8 }, () => el("div", { class: "gallery-skeleton", "aria-hidden": "true" }, el("div"), el("span"), el("span"))));
    }
    try {
      const result = await ctx.api("/api/renders?" + galleryQuery({ q: els.search.value, range, sort: els.sort.value, offset }));
      if (!ctx.alive || seq !== sequence) return;
      const start = items.length;
      items.push(...result.items.map(galleryModel)); offset = items.length;
      if (!append) els.grid.replaceChildren();
      els.grid.append(...items.slice(start).map((item, i) => card(item, start + i)));
      els.count.textContent = result.total + " hasil export";
      els.more.hidden = offset >= result.total;
      if (!items.length) els.grid.append(el("div", { class: "empty gallery-empty" },
        el("b", { text: els.search.value.trim() || range !== "all" ? "Tidak ada hasil yang cocok" : "Belum ada hasil export" }),
        el("p", { text: els.search.value.trim() || range !== "all" ? "Coba kata kunci lain atau pilih Semua." : "Ekspor klip dari salah satu project. Hasil akan tampil di sini." }),
        el("a", { class: "btn", href: "#/new", text: "Buka Beranda" })));
    } catch (error) {
      if (ctx.alive && seq === sequence) {
        if (!append) els.grid.replaceChildren();
        say(els.msg, false, "Gagal memuat hasil export. " + error.message);
        els.more.hidden = false; els.more.textContent = "Coba lagi";
      }
    } finally {
      if (ctx.alive && seq === sequence) { loading = false; els.more.disabled = false; els.grid.setAttribute("aria-busy", "false"); }
    }
  };
  ctx.on(els.search, "input", () => { sequence++; searchDelay.call("search", () => load()); });
  ctx.on(els.range, "click", (event) => {
    const target = event.target.closest("[data-range]");
    if (!target || range === target.dataset.range) return;
    searchDelay.cancel(); range = target.dataset.range;
    els.range.querySelectorAll("button").forEach((node) => node.setAttribute("aria-pressed", String(node === target)));
    load();
  });
  ctx.on(els.sort, "change", () => { searchDelay.cancel(); load(); });
  ctx.on(els.more, "click", () => { if (!loading) { els.more.textContent = "Muat lagi"; load(items.length > 0); } });
  ctx.on(els.grid, "focusin", (event) => {
    const target = event.target.closest(".gallery-card");
    if (target) els.grid.querySelectorAll(".gallery-card").forEach((node) => { node.tabIndex = node === target ? 0 : -1; });
  });
  ctx.on(els.grid, "keydown", (event) => {
    const target = event.target.closest(".gallery-card");
    if (!target || event.target !== target || event.ctrlKey || event.metaKey || event.altKey) return;
    const index = Number(target.dataset.index), cards = [...els.grid.querySelectorAll(".gallery-card")];
    if (event.key === "Enter") { event.preventDefault(); play(items[index], target); return; }
    const columns = Math.max(1, getComputedStyle(els.grid).gridTemplateColumns.split(" ").length);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    const next = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1 : step ? Math.max(0, Math.min(cards.length - 1, index + step)) : -1;
    if (next >= 0) { event.preventDefault(); cards[next].focus(); }
  });
  ctx.on(els.grid, "click", async (event) => {
    const action = event.target.closest("[data-gallery-act]");
    if (!action) return;
    const item = items[Number(action.closest(".gallery-card").dataset.index)];
    try {
      if (action.dataset.galleryAct === "play") play(item, action);
      else if (action.dataset.galleryAct === "reveal") {
        if (CONFIG.desktop) await ctx.api("/api/reveal", { method: "POST", json: { pid: item.project_id, path: item.file } });
        else if (await copyText(item.path)) toast("Lokasi file disalin.", true);
        else toast("Tidak dapat menyalin lokasi file.");
      } else if (await ask({ title: item.missing ? "Hapus dari daftar" : "Hapus file hasil export", text: item.missing ? "Hapus item yang file-nya hilang ini dari daftar? Klip tetap tersedia untuk diedit." : "Hapus permanen file video hasil export ini? Klip tetap bisa diedit di project.", ok: item.missing ? "Hapus" : "Hapus file", danger: true, signal: ctx.signal }) && ctx.alive) {
        closePlayer();
        await ctx.api("/api/projects/" + item.project_id + "/renders/" + item.id + (item.missing ? "?missing_only=1" : ""), { method: "DELETE" });
        await load();
      }
    } catch (error) { if (ctx.alive) toast(error.message); }
  });
  ctx.defer(Jobs.on((job) => { if (job.kind === "render" && ["done", "error", "cancelled"].includes(job.status)) load(); }));
  await load();
};

VIEWS.brand = async (root, ctx) => {
  await configReady;
  let branding = await ctx.api("/api/branding");
  if (!ctx.alive) return;
  const fill = brandingEditor(root.els.branding, ctx, {
    data: () => branding,
    save: async (change) => (branding = await api("/api/branding", { method: "PUT", json: change })),
    readonly: () => false,
    imageUrl: () => "/media/branding/watermark?global=1",
  });
  fill();
  Header.use(ctx, { cmds: { save: () => fill.flush() } });
};

VIEWS.models = async (root, ctx) => {
  const { els } = root;
  await configReady;
  if (!ctx.alive) return;
  els.uilang.value = window.UI_LANG || "en";
  ctx.on(els.uilang, "change", () => window.setUiLang(els.uilang.value));
  const fillEditorPrefs = () => {
    const p = editorPrefs();
    els.asEnabled.checked = p.enabled;
    els.asMode.value = p.mode;
    els.asChanges.value = String(p.changes);
    els.asMinutes.value = String(p.minutes);
    els.undoLimit.value = String(p.undoLimit);
    els.asChangesWrap.hidden = p.mode !== "changes";
    els.asMinutesWrap.hidden = p.mode !== "interval";
    els.asMode.disabled = els.asChanges.disabled = els.asMinutes.disabled = !p.enabled;
  };
  fillEditorPrefs();
  const syncEditorVisibility = () => {
    els.asChangesWrap.hidden = els.asMode.value !== "changes";
    els.asMinutesWrap.hidden = els.asMode.value !== "interval";
    els.asMode.disabled = els.asChanges.disabled = els.asMinutes.disabled = !els.asEnabled.checked;
  };
  ctx.on(els.asEnabled, "change", syncEditorVisibility);
  ctx.on(els.asMode, "change", syncEditorVisibility);
  const putEditorPrefs = async (payload, okMsg) => {
    els.edSave.disabled = els.edReset.disabled = true;
    say(els.edMsg, null, "Saving...");
    try {
      const res = await ctx.api("/api/settings/editor", { method: "PUT", json: payload });
      if (!ctx.alive) return;
      CONFIG.editor = res.editor;
      fillEditorPrefs();
      say(els.edMsg, true, okMsg);
    } catch (error) {
      if (ctx.alive) say(els.edMsg, false, error.message);
    } finally {
      if (ctx.alive) els.edSave.disabled = els.edReset.disabled = false;
    }
  };
  ctx.on(els.edSave, "click", () => {
    const changes = Math.round(Number(els.asChanges.value));
    const minutes = Math.round(Number(els.asMinutes.value));
    const undo = Math.round(Number(els.undoLimit.value));
    if (!Number.isFinite(changes) || changes < 1 || changes > 100) { say(els.edMsg, false, "Perubahan auto-save harus 1 sampai 100."); return; }
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60) { say(els.edMsg, false, "Interval menit auto-save harus 1 sampai 60."); return; }
    if (!Number.isFinite(undo) || undo < 10 || undo > 2000) { say(els.edMsg, false, "Batas langkah Undo / Redo harus 10 sampai 2000."); return; }
    putEditorPrefs({
      autosave_enabled: els.asEnabled.checked,
      autosave_mode: els.asMode.value === "interval" ? "interval" : "changes",
      autosave_changes: changes,
      autosave_minutes: minutes,
      undo_limit: undo,
    }, "Pengaturan Auto-save & Undo tersimpan.");
  });
  ctx.on(els.edReset, "click", () => putEditorPrefs({
    autosave_enabled: true,
    autosave_mode: "changes",
    autosave_changes: 1,
    autosave_minutes: 2,
    undo_limit: 100,
  }, "Pengaturan Auto-save & Undo dikembalikan ke bawaan."));
  ctx.on(els.settingsNav, "click", (event) => {
    const button = event.target.closest("[data-settings]"); if (!button) return;
    els.settingsNav.querySelectorAll("button").forEach((node) => { if (node === button) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current"); });
    root.root.querySelectorAll("[data-settings-panel]").forEach((panel) => { panel.hidden = panel.dataset.settingsPanel !== button.dataset.settings; });
  });
  const wantTab = sessionStorage.getItem("clipx.settingsTab");
  if (wantTab) {
    sessionStorage.removeItem("clipx.settingsTab");
    els.settingsNav.querySelector('[data-settings="' + wantTab + '"]')?.click();
  }
  const drawProviders = () => els.providerCards.querySelectorAll("[data-provider]").forEach((button) => {
    const selected = els.provider.value === "openrouter" || (els.provider.value === "custom" && /openrouter\.ai/i.test(els.base.value)) ? "openrouter" : els.provider.value;
    button.setAttribute("aria-pressed", String(button.dataset.provider === selected));
  });
  ctx.on(els.providerCards, "click", (event) => {
    const button = event.target.closest("[data-provider]"); if (!button || els.save.disabled) return;
    const provider = button.dataset.provider;
    els.provider.value = provider;
    els.provider.dispatchEvent(new Event("change"));
    els.provider.value = provider;
    if (provider === "openrouter") { els.base.value = "https://openrouter.ai/api/v1"; els.model.value = ""; }
    els.key.value = ""; els.key.type = "password"; els.toggle.textContent = "Tampilkan"; els.toggle.setAttribute("aria-pressed", "false");
    els.basefield.closest("details").open = provider === "custom";
    drawProviders(); els.key.focus();
  });
  ctx.on(els.base, "input", drawProviders);
  if (sessionStorage.getItem("clipx.focusKey")) { sessionStorage.removeItem("clipx.focusKey"); els.key.focus(); els.key.scrollIntoView({ block: "center" }); }
  keyboardSettings(root, ctx);
  const FB_HINT = {
    manual: "Berhenti dan tampilkan masalah; pilih model lain sendiri.",
    auto: "Coba model berikutnya saat kuota, server, model, atau koneksi bermasalah. Tidak dicoba ulang jika kunci ditolak.",
  };
  let fallbacks = [], fbMode = "manual";
  const body = (model) => ({
    provider: els.provider.value === "openrouter" ? "custom" : els.provider.value,
    base_url: els.base.value.trim(), model: model ?? els.model.value.trim(), api_key: els.key.value.trim(),
    fallback_models: fallbacks, fallback_mode: fbMode,
  });
  const drawFallbacks = () => {
    els.fblist.replaceChildren(...fallbacks.map((id, k) => el("div", { class: "fb-row", role: "listitem", "data-k": k },
      el("span", { class: "fb-n", text: String(k + 1) }),
      el("input", { class: "input mono", value: id, list: "llmmodels", spellcheck: false, "data-fb": "edit", "aria-label": "Model cadangan " + (k + 1) }),
      el("button", { class: "btn ghost small", type: "button", text: "Naik", "data-fb": "up", disabled: k === 0, "aria-label": "Naikkan " + id }),
      el("button", { class: "btn ghost small", type: "button", text: "Turun", "data-fb": "down", disabled: k === fallbacks.length - 1, "aria-label": "Turunkan " + id }),
      el("button", { class: "btn ghost small", type: "button", text: "Tes", "data-fb": "test", "aria-label": "Tes " + id }),
      el("button", { class: "btn ghost small danger", type: "button", text: "Hapus", "data-fb": "del", "aria-label": "Hapus " + id }))));
    if (!fallbacks.length) els.fblist.append(el("span", { class: "hint", text: "Kosong. Hanya model utama yang digunakan." }));
    els.fbadd.disabled = els.fbnew.disabled = fallbacks.length >= 10;
    els.fbmode.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === fbMode)));
    els.fbhint.textContent = FB_HINT[fbMode];
  };
  // Returns an error text, or "" when id can go in the list (at index k, or appended).
  const fbProblem = (id, k = -1) => {
    if (!id) return "Ketik ID model dahulu.";
    if (/[,\r\n]/.test(id)) return "ID model tidak boleh mengandung koma.";
    if (id === els.model.value.trim()) return id + " sudah menjadi model utama.";
    if (fallbacks.some((other, j) => other === id && j !== k)) return id + " sudah ada di daftar.";
    if (k < 0 && fallbacks.length >= 10) return "Maksimal 10 model cadangan.";
    return "";
  };
  const apply = (config) => {
    setConfig(config);
    els.now.textContent = config.llm_ready ? "Aktif: " + config.provider + " / " + config.model : "Belum diatur";
    els.provider.value = (config.provider === "custom" && /openrouter\.ai/i.test(config.base_url || "")) ? "openrouter" : (config.provider || "openai");
    els.base.value = config.base_url || "";
    els.model.value = config.model || "";
    els.key.value = "";
    els.key.type = "password"; els.toggle.textContent = "Tampilkan"; els.toggle.setAttribute("aria-pressed", "false");
    els.key.placeholder = config.has_key ? "Tersimpan · ••••" + (config.key_hint || "") : "Tempel API Key";
    els.basefield.classList.toggle("secondary", !["custom", "openrouter"].includes(els.provider.value));
    fallbacks = [...(config.fallback_models || [])];
    fbMode = config.fallback_mode === "auto" ? "auto" : "manual";
    drawFallbacks();
    drawProviders();
  };
  apply(CONFIG);
  for (const name of Object.keys(CONFIG.providers || {})) {
    if (![...els.provider.options].some((o) => o.value === name)) els.provider.insertBefore(el("option", { value: name, text: name }), els.provider.lastElementChild);
  }
  els.provider.value = (CONFIG.provider === "custom" && /openrouter\.ai/i.test(CONFIG.base_url || "")) ? "openrouter" : (CONFIG.provider || "openai");
  ctx.on(els.fbadd, "click", () => {
    const id = els.fbnew.value.trim();
    const problem = fbProblem(id);
    if (problem) { say(els.msg, false, problem); return; }
    fallbacks.push(id);
    els.fbnew.value = "";
    say(els.msg, null, "Press Save to keep the list.");
    drawFallbacks();
  });
  ctx.on(els.fbnew, "keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); els.fbadd.click(); } });
  ctx.on(els.fbmode, "click", (event) => {
    const button = event.target.closest("[data-mode]");
    if (!button) return;
    fbMode = button.dataset.mode;
    drawFallbacks();
  });
  ctx.on(els.fblist, "change", (event) => {
    if (event.target.dataset.fb !== "edit") return;
    const k = Number(event.target.closest("[data-k]").dataset.k);
    const id = event.target.value.trim();
    const problem = fbProblem(id, k);
    if (problem) { say(els.msg, false, problem); event.target.value = fallbacks[k]; return; }
    fallbacks[k] = id;
    drawFallbacks();
  });
  ctx.on(els.fblist, "click", async (event) => {
    const button = event.target.closest("[data-fb]");
    if (!button || button.tagName !== "BUTTON") return;
    const k = Number(button.closest("[data-k]").dataset.k);
    const act = button.dataset.fb;
    if (act === "up" || act === "down") {
      const j = act === "up" ? k - 1 : k + 1;
      [fallbacks[k], fallbacks[j]] = [fallbacks[j], fallbacks[k]];
      drawFallbacks();
      els.fblist.querySelector('[data-k="' + j + '"] [data-fb="' + act + '"]')?.focus({ preventScroll: true });
      return;
    }
    if (act === "del") { fallbacks.splice(k, 1); drawFallbacks(); return; }
    const id = fallbacks[k];
    button.disabled = true;
    button.textContent = "Testing...";
    say(els.msg, null, "Testing " + id + "...");
    try {
      const data = await ctx.api("/api/settings/test?model=" + encodeURIComponent(id), { method: "POST", json: body(id) });
      say(els.msg, data.ok, data.message || (data.ok ? id + " works." : id + " failed."));
    } catch (error) {
      if (ctx.alive) say(els.msg, false, error.message);
    } finally {
      if (ctx.alive) { button.disabled = false; button.textContent = "Test"; }
    }
  });
  ctx.on(els.provider, "change", () => {
    if (els.provider.value === "openrouter") {
      els.base.value = "https://openrouter.ai/api/v1";
      els.model.value = "";
      els.basefield.classList.remove("secondary");
    } else {
      const preset = (CONFIG.providers || {})[els.provider.value];
      if (preset) { els.base.value = preset.base_url || ""; els.model.value = preset.model || ""; }
      els.basefield.classList.toggle("secondary", els.provider.value !== "custom");
    }
    // Fallbacks share the provider and key, so another provider's model IDs would not work.
    if (fallbacks.length) { fallbacks = []; drawFallbacks(); say(els.msg, null, "Daftar model cadangan direset untuk layanan baru."); }
    drawProviders();
  });
  ctx.on(els.toggle, "click", () => {
    const show = els.key.type === "password";
    els.key.type = show ? "text" : "password";
    els.toggle.textContent = show ? "Sembunyikan" : "Tampilkan";
    els.toggle.setAttribute("aria-pressed", String(show));
  });
  const send = async (path, pending) => {
    els.test.disabled = els.save.disabled = els.fetch.disabled = true;
    say(els.msg, null, pending);
    try {
      const json = body();
      json.fallback_models = fallbacks.filter((id) => id !== json.model);
      return await ctx.api(path, { method: "POST", json });
    } finally {
      if (ctx.alive) els.test.disabled = els.save.disabled = els.fetch.disabled = false;
    }
  };
  const loadModels = async (quiet) => {
    try {
      const data = await send("/api/settings/models", "Loading models...");
      if (!ctx.alive) return;
      els.models.replaceChildren(...data.models.map((id) => el("option", { value: id })));
      if (data.ok && data.models.length && !data.models.includes(els.model.value.trim())) els.model.value = "";
      if (!data.ok) say(els.msg, false, data.message);
      else if (!data.models.length) say(els.msg, false, "Endpoint returned no models. Type the model name.");
      else say(els.msg, true, data.models.length + " models found. Click Model to pick one.");
      if (quiet && data.ok) say(els.msg, null, "");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  };
  ctx.on(els.fetch, "click", () => loadModels(false));
  if (CONFIG.llm_ready) loadModels(true);
  ctx.on(els.test, "click", async () => {
    try {
      const data = await send("/api/settings/test", "Menguji koneksi...");
      say(els.msg, data.ok, data.message || (data.ok ? "Koneksi berhasil." : "Koneksi gagal. Periksa kunci dan alamat layanan."));
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.form, "submit", async (event) => {
    event.preventDefault();
    try {
      apply(await send("/api/settings", "Menyimpan..."));
      say(els.msg, true, "Tersimpan.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });

  els.outdir.value = CONFIG.output_dir || "";
  const saveOut = async (value) => {
    els.outsave.disabled = true;
    say(els.outmsg, null, "Menyimpan...");
    try {
      const data = await ctx.api("/api/settings/output", { method: "POST", json: { output_dir: value } });
      const dir = data && typeof data.output_dir === "string" ? data.output_dir : value;
      CONFIG = { ...CONFIG, output_dir: dir };
      els.outdir.value = dir;
      loadStorage();
      say(els.outmsg, true, dir ? "Salinan hasil export disimpan ke " + dir + "." : "Hasil export hanya disimpan di folder project.");
    } catch (error) {
      if (ctx.alive) say(els.outmsg, false, error.message);
    } finally {
      if (ctx.alive) els.outsave.disabled = false;
    }
  };
  ctx.on(els.outsave, "click", () => saveOut(els.outdir.value.trim()));
  ctx.on(els.outclear, "click", () => { els.outdir.value = ""; saveOut(""); });
  ctx.on(els.outdir, "keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); saveOut(els.outdir.value.trim()); } });
  ctx.on(els.outbrowse, "click", async () => {
    try {
      const path = await pickPath(ctx, "folder");
      if (path) { els.outdir.value = path; saveOut(path); }
    } catch (error) {
      if (ctx.alive) say(els.outmsg, false, error.status === 404 ? "No folder dialog here. Type the full folder path." : error.message);
    }
  });
  els.branding.replaceChildren(el("a", { class: "btn", href: "#/brand", text: "Buka Brand Kit" }));

  const PRESET = { nvenc: "preset p4", qsv: "preset medium", amf: "quality balanced" };
  let gpu = null;
  const drawGpu = () => {
    const list = (gpu && gpu.gpus) || [];
    els.gpuname.textContent = list.length ? list.map((g) => (g.vendor && !g.name.toUpperCase().startsWith(g.vendor.toUpperCase()) ? g.vendor.toUpperCase() + " " : "") + g.name).join(", ") : "GPU tidak terdeteksi — memakai CPU";
    const hw = gpu && gpu.active && isHwEnc(gpu.active.h264) ? gpu.active.h264 : "";
    els.gpuon.disabled = !hw;
    els.gpuon.checked = !!(hw && gpu.enabled);
    els.gpusub.textContent = hw ? "Encoder: " + hw + " · " + PRESET[hw.split("_").pop()] : "Tidak ada encoder hardware aktif";
    const enc = encoderFor(gpu, "h264");
    els.gpuencname.textContent = enc.name;
    els.gpuenc.classList.toggle("on", enc.gpu);
  };
  const loadGpu = async (path, init) => {
    els.gpudetect.disabled = true;
    els.gpudetect.classList.add("busy");
    if (init) say(els.gpumsg, null, "Memeriksa GPU...");
    try {
      gpu = await ctx.api(path, init);
      if (!ctx.alive) return;
      drawGpu();
      say(els.gpumsg, null, "");
    } catch (error) {
      if (ctx.alive) say(els.gpumsg, false, error.message);
    } finally {
      if (ctx.alive) { els.gpudetect.disabled = false; els.gpudetect.classList.remove("busy"); }
    }
  };
  ctx.on(els.gpudetect, "click", () => loadGpu("/api/gpu/detect", { method: "POST" }));
  ctx.on(els.gpuon, "change", async () => {
    const want = els.gpuon.checked;
    els.gpuon.disabled = true;
    try {
      await ctx.api("/api/settings", { method: "POST", json: { gpu: { enabled: want } } });
      gpu = { ...gpu, enabled: want };
      CONFIG = { ...CONFIG, gpu: { enabled: want } };
      say(els.gpumsg, true, want ? "GPU encoding on." : "GPU encoding off. Using CPU.");
    } catch (error) {
      if (ctx.alive) say(els.gpumsg, false, error.message);
    } finally {
      if (ctx.alive) drawGpu();
    }
  });
  loadGpu("/api/gpu");

  // In-app updater panel
  let updInfo = null, updJob = "";
  const drawUpdater = (info) => {
    if (!info) return;
    updInfo = info;
    window.syncUpdateBadge?.(info);
    const mode = info.portable ? "Portable" : info.frozen ? "Desktop" : "Dev";
    els.updBadge.textContent = "v" + (info.current_version || "0.1.0");
    els.updCur.textContent = "Versi saat ini: v" + (info.current_version || "0.1.0") + " · Mode " + mode;
    els.updAuto.checked = Boolean(info.prefs?.auto_update);
    els.updStartup.checked = Boolean(info.prefs?.check_on_startup ?? true);
    if (document.activeElement !== els.updRepo) els.updRepo.value = info.prefs?.repo || "";
    els.updToken.placeholder = info.prefs?.has_token ? "Tersimpan (..." + info.prefs.token_hint + ")" : "ghp_... / github_pat_...";
    els.updInstall.hidden = !info.available || Boolean(info.staged);
    els.updApply.hidden = !info.staged;
    if (info.release_notes && (info.available || info.staged)) {
      const noteRaw = [info.release_name && !info.release_notes.includes(info.release_name) ? "## " + info.release_name : "", info.release_notes].filter(Boolean).join("\n\n");
      renderUpdateNotes(els.updNotes, noteRaw);
      els.updNotes.hidden = false;
    } else {
      els.updNotes.hidden = true;
    }
    if (info.error) say(els.updStatus, false, info.error);
    else if (info.last_apply_error) say(els.updStatus, false, info.last_apply_error);
    else if (info.staged) say(els.updStatus, true, "Pembaruan v" + info.staged_version + " siap diterapkan. Klik Restart Aplikasi.");
    else if (info.available) say(els.updStatus, true, "Versi baru v" + info.latest_version + " tersedia.");
    else if (info.prefs?.last_checked) say(els.updStatus, null, "Aplikasi sudah menggunakan versi terbaru.");
    else say(els.updStatus, null, "");
  };
  ctx.api("/api/updater").then((info) => { if (ctx.alive) drawUpdater(info); }).catch(() => {});
  const saveUpdaterPref = async (patch) => {
    try {
      const next = await ctx.api("/api/updater/settings", { method: "POST", json: patch });
      if (ctx.alive) drawUpdater(next);
    } catch (error) { if (ctx.alive) say(els.updStatus, false, error.message); }
  };
  ctx.on(els.updAuto, "change", async () => {
    await saveUpdaterPref({ auto_update: els.updAuto.checked });
    if (!ctx.alive || !els.updAuto.checked) return;
    if (!updInfo?.available && !updInfo?.staged) {
      try {
        say(els.updStatus, null, "Memeriksa rilis terbaru...");
        const checked = await ctx.api("/api/updater/check", { method: "POST" });
        if (ctx.alive) drawUpdater(checked);
      } catch (error) {
        if (ctx.alive) say(els.updStatus, false, error.message);
      }
    }
    if (ctx.alive && updInfo?.available && !updInfo?.staged && !updJob) {
      els.updInstall.click();
    }
  });
  ctx.on(els.updStartup, "change", () => saveUpdaterPref({ check_on_startup: els.updStartup.checked }));
  ctx.on(els.updSave, "click", async () => {
    const patch = { repo: els.updRepo.value.trim() };
    if (els.updToken.value.trim()) patch.token = els.updToken.value.trim();
    els.updToken.value = "";
    await saveUpdaterPref(patch);
    if (ctx.alive && !updInfo?.error) say(els.updStatus, true, "Sumber pembaruan disimpan.");
  });
  ctx.on(els.updCheck, "click", async () => {
    els.updCheck.disabled = true;
    say(els.updStatus, null, "Memeriksa rilis terbaru...");
    try {
      const info = await ctx.api("/api/updater/check", { method: "POST" });
      if (ctx.alive) drawUpdater(info);
    } catch (error) { if (ctx.alive) say(els.updStatus, false, error.message); }
    finally { if (ctx.alive) els.updCheck.disabled = false; }
  });
  ctx.on(els.updInstall, "click", async () => {
    if (updJob) return;
    els.updInstall.disabled = true;
    say(els.updStatus, null, "Mengunduh pembaruan...");
    try {
      const job = await Jobs.run("/api/updater/install", {});
      if (ctx.alive) updJob = job.id;
    } catch (error) {
      if (ctx.alive) { els.updInstall.disabled = false; say(els.updStatus, false, error.message); }
    }
  });
  ctx.defer(Jobs.on((job) => {
    if (job.id !== updJob || !["done", "error", "cancelled"].includes(job.status)) return;
    updJob = "";
    els.updInstall.disabled = false;
    if (job.status !== "done") { say(els.updStatus, false, job.error || "Pembaruan dibatalkan."); return; }
    ctx.api("/api/updater").then((info) => { if (ctx.alive) drawUpdater(info); }).catch(() => {});
  }));
  ctx.on(els.updApply, "click", async () => {
    els.updApply.disabled = true;
    try {
      const res = await ctx.api("/api/updater/apply", { method: "POST" });
      if (ctx.alive) say(els.updStatus, true, res.message || "Memulai ulang untuk menerapkan pembaruan...");
    } catch (error) {
      if (ctx.alive) { els.updApply.disabled = false; say(els.updStatus, false, error.message); }
    }
  });

  // Whisper model manager (Low / Medium / Best / Custom HuggingFace)
  let whState = null, whTier = "low", whInspected = null, whSuggestRepo = "", whJob = "";
  const whSelectedSource = () => {
    if (whTier === "custom") return els.whCustomInput.value.trim();
    const preset = (whState?.presets || []).find((p) => p.id === whTier);
    return preset ? preset.model : whTier;
  };
  const drawWhisperInspect = (info) => {
    whInspected = info;
    if (!info) { els.whInspectBox.hidden = true; return; }
    els.whInspectBox.hidden = false;
    els.whInspectRepo.textContent = info.repo_id || info.source || "";
    const meta = [];
    if (info.size_mb) meta.push("~" + (info.size_mb >= 1000 ? (info.size_mb / 1000).toFixed(2) + " GB" : Math.round(info.size_mb) + " MB"));
    if (info.last_modified) meta.push("Update " + info.last_modified);
    els.whInspectMeta.textContent = meta.join(" · ");
    els.whInspectBadge.textContent = info.installed ? "Tersimpan" : info.compatible ? "Kompatibel CT2" : "Tidak kompatibel";
    els.whInspectBadge.className = "badge " + (info.installed || info.compatible ? "ok" : "bad");
    whSuggestRepo = info.suggested_repo || "";
    els.whSuggestWrap.hidden = !whSuggestRepo;
    if (whSuggestRepo) els.whSuggestBtn.textContent = "Pakai versi CTranslate2 (" + whSuggestRepo + ")";
    say(els.whInspectMsg, !info.error && info.compatible, info.error || (info.compatible ? "Repositori valid dan siap diunduh." : ""));
  };
  const drawWhisper = () => {
    if (!whState) return;
    const presets = whState.presets || [];
    const activeTier = whState.active_tier || "low";
    const curLabel = presets.find((p) => p.id === activeTier)?.title || "Custom";
    els.whNow.textContent = "Aktif: " + curLabel + " · " + (whState.current || "small");
    els.whNow.title = whState.current || "small";
    if (document.activeElement !== els.whDir) els.whDir.value = whState.cache_dir || "";
    els.whDirEff.textContent = "Lokasi aktif: " + (whState.effective_cache_dir || "");
    els.whCards.querySelectorAll("[data-whisper-tier]").forEach((btn) => {
      const id = btn.dataset.whisperTier;
      btn.setAttribute("aria-pressed", String(id === whTier));
      const badge = btn.querySelector("[data-wh-badge]");
      if (!badge) return;
      if (id === "custom") {
        const ci = whState.custom_info || {};
        badge.textContent = ci.installed ? "Tersimpan" : "Kustom";
        badge.className = "badge " + (ci.installed ? "ok" : "");
      } else {
        const p = presets.find((x) => x.id === id);
        if (p) {
          const sz = p.size_mb >= 1000 ? (p.size_mb / 1000).toFixed(2) + " GB" : p.size_mb + " MB";
          badge.textContent = (p.installed ? "Tersimpan · " : "~") + sz;
          badge.className = "badge " + (p.installed ? "ok" : "");
        }
      }
    });
    els.whCustomBox.hidden = whTier !== "custom";
    const preset = presets.find((p) => p.id === whTier);
    const customSame = whTier === "custom" && whState.custom_source && els.whCustomInput.value.trim() === whState.custom_source;
    const isInstalled = whTier === "custom"
      ? Boolean((whInspected && whInspected.installed) || (customSame && whState.custom_info?.installed))
      : Boolean(preset?.installed);
    const selectedSrc = whSelectedSource();
    const alreadyActive = Boolean(isInstalled && ((preset && activeTier === whTier) || (whTier === "custom" && selectedSrc && selectedSrc === whState.current)));
    const busy = Boolean(whJob);
    els.whActivate.hidden = !isInstalled;
    els.whActivate.disabled = busy || alreadyActive;
    els.whActivate.textContent = alreadyActive ? "Sedang Aktif" : "Aktifkan Model";
    els.whDownload.hidden = isInstalled;
    els.whDownload.disabled = busy;
    els.whDelete.hidden = !isInstalled;
    els.whDelete.disabled = busy;
    els.whDirSave.disabled = els.whDirClear.disabled = els.whDirBrowse.disabled = busy;
  };
  const saveWhDir = async (value) => {
    els.whDirSave.disabled = true;
    say(els.whDirMsg, null, "Menyimpan lokasi model...");
    try {
      const res = await ctx.api("/api/whisper/dir", { method: "POST", json: { whisper_dir: value } });
      if (!ctx.alive) return;
      if (res.config) setConfig(res.config);
      whState = res.whisper;
      els.whDir.value = whState.cache_dir || "";
      drawWhisperInspect(null);
      drawWhisper();
      say(els.whDirMsg, true, whState.cache_dir ? "Folder simpan model diatur ke " + whState.cache_dir + "." : "Menggunakan folder cache bawaan.");
    } catch (error) {
      if (ctx.alive) say(els.whDirMsg, false, error.message);
    } finally {
      if (ctx.alive) drawWhisper();
    }
  };
  ctx.on(els.whDirSave, "click", () => saveWhDir(els.whDir.value.trim()));
  ctx.on(els.whDirClear, "click", () => { els.whDir.value = ""; saveWhDir(""); });
  ctx.on(els.whDir, "keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); saveWhDir(els.whDir.value.trim()); } });
  ctx.on(els.whDirBrowse, "click", async () => {
    try {
      const path = await pickPath(ctx, "folder");
      if (path && ctx.alive) { els.whDir.value = path; saveWhDir(path); }
    } catch (error) {
      if (ctx.alive) say(els.whDirMsg, false, error.status === 404 ? "Dialog folder tidak tersedia. Ketik path folder lengkap." : error.message);
    }
  });
  const loadWhisper = async (syncTier = false) => {
    try {
      const data = await ctx.api("/api/whisper/models");
      if (!ctx.alive) return;
      whState = data;
      if (syncTier) {
        whTier = data.active_tier || "low";
        if (data.custom_source) els.whCustomInput.value = data.custom_source;
      }
      drawWhisper();
    } catch {}
  };
  loadWhisper(true);
  ctx.on(els.whCards, "click", (event) => {
    const btn = event.target.closest("[data-whisper-tier]");
    if (!btn || whJob) return;
    whTier = btn.dataset.whisperTier;
    say(els.whMsg, null, "");
    if (whTier !== "custom") drawWhisperInspect(null);
    drawWhisper();
  });
  ctx.on(els.whCustomInput, "input", () => { drawWhisperInspect(null); drawWhisper(); });
  ctx.on(els.whSuggestBtn, "click", async () => {
    if (!whSuggestRepo) return;
    els.whCustomInput.value = whSuggestRepo;
    els.whInspect.click();
  });
  ctx.on(els.whInspect, "click", async () => {
    const src = els.whCustomInput.value.trim();
    if (!src) { say(els.whMsg, false, "Masukkan URL HuggingFace atau owner/repo terlebih dahulu."); return; }
    els.whInspect.disabled = true;
    say(els.whMsg, null, "Memeriksa repositori HuggingFace...");
    try {
      const info = await ctx.api("/api/whisper/inspect", { method: "POST", json: { source: src } });
      if (!ctx.alive) return;
      drawWhisperInspect(info);
      drawWhisper();
      say(els.whMsg, null, "");
    } catch (error) {
      if (ctx.alive) say(els.whMsg, false, error.message);
    } finally {
      if (ctx.alive) els.whInspect.disabled = false;
    }
  });
  ctx.on(els.whActivate, "click", async () => {
    const src = whSelectedSource();
    if (!src) { say(els.whMsg, false, "Pilih atau masukkan model Whisper terlebih dahulu."); return; }
    els.whActivate.disabled = true;
    say(els.whMsg, null, "Menyimpan pilihan model...");
    try {
      const res = await ctx.api("/api/whisper/select", { method: "POST", json: { source: src } });
      if (!ctx.alive) return;
      if (res.config) setConfig(res.config);
      whState = res.whisper;
      whTier = whState.active_tier || whTier;
      drawWhisper();
      say(els.whMsg, true, "Model aktif diubah ke " + whState.current + ".");
    } catch (error) {
      if (ctx.alive) say(els.whMsg, false, error.message);
    } finally {
      if (ctx.alive) drawWhisper();
    }
  });
  ctx.on(els.whDownload, "click", async () => {
    const src = whSelectedSource();
    if (!src) { say(els.whMsg, false, "Masukkan URL HuggingFace atau owner/repo terlebih dahulu."); return; }
    if (whJob) return;
    say(els.whMsg, null, "Memulai unduhan model Whisper... Progres tampil di tombol Jobs.");
    try {
      const job = await Jobs.run("/api/whisper/download", { source: src, activate: true, cache_dir: els.whDir.value.trim() });
      if (ctx.alive) { whJob = job.id; drawWhisper(); }
    } catch (error) {
      if (ctx.alive) say(els.whMsg, false, error.message);
    }
  });
  ctx.defer(Jobs.on(async (job) => {
    if (job.id !== whJob) return;
    if (job.status === "running" && job.message) say(els.whMsg, null, job.message);
    if (!["done", "error", "cancelled"].includes(job.status)) return;
    whJob = "";
    if (job.status !== "done") {
      drawWhisper();
      say(els.whMsg, false, job.error || "Unduhan model dibatalkan.");
      return;
    }
    try {
      const [cfg, wh] = await Promise.all([ctx.api("/api/config"), ctx.api("/api/whisper/models")]);
      if (!ctx.alive) return;
      setConfig(cfg);
      whState = wh;
      whTier = wh.active_tier || whTier;
      if (wh.custom_source) els.whCustomInput.value = wh.custom_source;
      drawWhisper();
      say(els.whMsg, true, "Model " + (job.result?.repo_id || wh.current) + " siap dan sudah diaktifkan.");
    } catch (error) {
      if (ctx.alive) { drawWhisper(); say(els.whMsg, false, error.message); }
    }
  }));
  ctx.on(els.whDelete, "click", async () => {
    const src = whSelectedSource();
    if (!src) return;
    const ok = await ask({ title: "Hapus Cache Model Whisper?", text: "File cache " + src + " akan dihapus dari disk. Model bisa diunduh ulang kapan saja.", ok: "Hapus", danger: true });
    if (!ok || !ctx.alive) return;
    try {
      const res = await ctx.api("/api/whisper/delete", { method: "POST", json: { source: src } });
      if (!ctx.alive) return;
      if (res.config) setConfig(res.config);
      whState = res.whisper;
      whTier = whState.active_tier || "low";
      drawWhisperInspect(null);
      drawWhisper();
      say(els.whMsg, true, res.removed ? "Cache model dihapus." : "Cache model sudah kosong.");
    } catch (error) {
      if (ctx.alive) say(els.whMsg, false, error.message);
    }
  });

  // Storage & cleanup panel
  let stState = null;
  const ST_MODE = {
    auto_non_system: "Otomatis · Non-C:",
    custom: "Kustom",
    portable: "Portable",
    env: "Env Variable",
    default: "Default Lokal",
    isolated: "Terisolasi",
  };
  const ST_NAMES = {
    projects: "Project & Video Sumber",
    exports: "Salinan Hasil Export",
    models_whisper: "Model Whisper AI",
    models_vision: "Model Wajah & Cutout",
    cache: "Cache Pratinjau & SFX",
    temp: "Temp Scratch",
    config: "Konfigurasi & Preset",
  };
  const ST_ROLES = {
    permanent: "Permanen",
    cache: "Cache",
    temp: "Temp",
    config: "Config",
  };
  const ST_ORDER = ["projects", "exports", "models_whisper", "models_vision", "cache", "temp", "config"];
  const fmtBytes = (n) => n > 0 ? sizeText(n) : "0 B";
  const pickDrivePath = (driveRoot) => (driveRoot.endsWith("\\") || driveRoot.endsWith("/") ? driveRoot : driveRoot + "\\") + "ClieppData";

  const drawStorage = (st) => {
    if (!st) return;
    stState = st;
    const sum = st.summary || {};
    const cfg = st.config || {};
    CONFIG = { ...CONFIG, storage: sum, output_dir: sum.exports_dir || "" };
    if (document.activeElement !== els.outdir) els.outdir.value = sum.exports_dir || "";
    els.stModeBadge.textContent = ST_MODE[st.mode] || st.mode || "Default";

    if (document.activeElement !== els.stDataDir) els.stDataDir.value = cfg.data_dir || sum.data_dir || "";
    if (document.activeElement !== els.stProjectsDir) els.stProjectsDir.value = cfg.projects_dir || "";
    if (document.activeElement !== els.stExportsDir) els.stExportsDir.value = cfg.exports_dir || sum.exports_dir || "";
    if (document.activeElement !== els.stModelsDir) els.stModelsDir.value = cfg.models_dir || "";
    if (document.activeElement !== els.stCacheDir) els.stCacheDir.value = cfg.cache_dir || "";
    if (document.activeElement !== els.stTempDir) els.stTempDir.value = cfg.temp_dir || "";

    const curDataUpper = String(sum.data_dir || "").toUpperCase();
    els.stDrives.replaceChildren(...(st.drives || []).map((d) => {
      const active = curDataUpper.startsWith(String(d.root || "").toUpperCase());
      const tag = d.recommended ? "Disarankan" : d.is_system ? "Sistem" : "";
      const children = [
        el("b", { text: d.letter }),
        el("span", { text: sizeText(d.free_bytes) + " bebas" }),
      ];
      if (tag) children.push(el("span", { class: "st-dtag", text: tag }));
      return el("button", {
        type: "button",
        class: "st-drive",
        "data-drive-root": d.root,
        "data-rec": String(Boolean(d.recommended)),
        "aria-pressed": String(active),
      }, ...children);
    }));

    const pb = st.project_breakdown || {};
    els.stProjBreak.textContent = (pb.project_count || 0) + " project · Sumber " + fmtBytes(pb.sources_bytes || 0) + " · Render " + fmtBytes(pb.renders_bytes || 0) + " · Cutout " + fmtBytes(pb.cutouts_bytes || 0);
    els.stTotalBadge.textContent = "Total: " + fmtBytes(st.total_bytes || 0);
    if ((st.reclaimable_bytes || 0) > 0) {
      els.stReclaimBadge.hidden = false;
      els.stReclaimBadge.textContent = "Bisa dibersihkan: " + fmtBytes(st.reclaimable_bytes);
    } else {
      els.stReclaimBadge.hidden = true;
    }

    const folders = st.folders || {};
    els.stFolderList.replaceChildren(...ST_ORDER.filter((k) => folders[k]).map((key) => {
      const f = folders[key];
      const pathText = f.path || (key === "exports" ? "Belum diatur (pakai folder project / saat export)" : "-");
      const filesText = (f.file_count || 0) + " file";
      return el("div", { class: "st-row" },
        el("div", { class: "st-row-main" },
          el("div", { class: "st-row-top" },
            el("b", { text: ST_NAMES[key] || key }),
            el("span", { class: "st-role", "data-role": f.persistence, text: ST_ROLES[f.persistence] || f.persistence })),
          el("span", { class: "hint", text: f.description || "" }),
          el("span", { class: "mono st-path", text: pathText })),
        el("div", { class: "st-row-meta" },
          el("b", { text: fmtBytes(f.bytes || 0) }),
          el("span", { text: filesText })));
    }));

    const leg = st.legacy || {};
    els.stLegacyBanner.hidden = !leg.exists;
    els.stLegacyCleanWrap.hidden = !leg.exists;
    if (leg.exists) {
      els.stLegacyPath.textContent = leg.path || "";
      els.stLegacyMeta.textContent = (leg.project_count || 0) + " project · " + fmtBytes(leg.bytes || 0) + " masih berada di folder lama.";
    }
  };

  const loadStorage = async () => {
    try {
      const st = await ctx.api("/api/storage");
      if (ctx.alive) drawStorage(st);
    } catch (error) {
      if (ctx.alive) say(els.stMsg, false, error.message);
    }
  };

  const saveStorage = async (patch, successText) => {
    els.stDataSave.disabled = els.stDataReset.disabled = els.stAdvSave.disabled = els.stAdvReset.disabled = true;
    say(els.stMsg, null, "Menyimpan pengaturan penyimpanan...");
    try {
      const st = await ctx.api("/api/storage", { method: "PUT", json: patch });
      if (!ctx.alive) return;
      drawStorage(st);
      loadWhisper();
      say(els.stMsg, true, successText || "Lokasi penyimpanan diperbarui.");
    } catch (error) {
      if (ctx.alive) say(els.stMsg, false, error.message);
    } finally {
      if (ctx.alive) els.stDataSave.disabled = els.stDataReset.disabled = els.stAdvSave.disabled = els.stAdvReset.disabled = false;
    }
  };

  const browseStorageInto = async (input) => {
    try {
      const path = await pickPath(ctx, "folder");
      if (path && ctx.alive) input.value = path;
    } catch (error) {
      if (ctx.alive) say(els.stMsg, false, error.status === 404 ? "Dialog folder tidak tersedia. Ketik path folder lengkap." : error.message);
    }
  };

  ctx.on(els.stRefresh, "click", loadStorage);
  ctx.on(els.stDrives, "click", (event) => {
    const btn = event.target.closest("[data-drive-root]");
    if (!btn) return;
    els.stDataDir.value = pickDrivePath(btn.dataset.driveRoot);
    els.stDrives.querySelectorAll("[data-drive-root]").forEach((node) => node.setAttribute("aria-pressed", String(node === btn)));
  });
  ctx.on(els.stDataBrowse, "click", () => browseStorageInto(els.stDataDir));
  ctx.on(els.stProjectsBrowse, "click", () => browseStorageInto(els.stProjectsDir));
  ctx.on(els.stExportsBrowse, "click", () => browseStorageInto(els.stExportsDir));
  ctx.on(els.stModelsBrowse, "click", () => browseStorageInto(els.stModelsDir));
  ctx.on(els.stCacheBrowse, "click", () => browseStorageInto(els.stCacheDir));
  ctx.on(els.stTempBrowse, "click", () => browseStorageInto(els.stTempDir));
  ctx.on(els.stDataDir, "keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); saveStorage({ data_dir: els.stDataDir.value.trim() }); }
  });
  ctx.on(els.stDataSave, "click", () => saveStorage({ data_dir: els.stDataDir.value.trim() }));
  ctx.on(els.stDataReset, "click", () => {
    els.stDataDir.value = "";
    saveStorage({ data_dir: "" }, "Lokasi data utama dikembalikan ke mode otomatis.");
  });
  ctx.on(els.stAdvSave, "click", () => saveStorage({
    projects_dir: els.stProjectsDir.value.trim(),
    exports_dir: els.stExportsDir.value.trim(),
    models_dir: els.stModelsDir.value.trim(),
    cache_dir: els.stCacheDir.value.trim(),
    temp_dir: els.stTempDir.value.trim(),
  }, "Pengaturan folder lanjutan tersimpan."));
  ctx.on(els.stAdvReset, "click", () => {
    els.stProjectsDir.value = els.stModelsDir.value = els.stCacheDir.value = els.stTempDir.value = "";
    saveStorage({
      projects_dir: "",
      models_dir: "",
      cache_dir: "",
      temp_dir: "",
    }, "Semua subfolder mengikuti folder utama.");
  });
  ctx.on(els.stCleanBtn, "click", async () => {
    const targets = [...els.stTargets.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
    if (!targets.length) { say(els.stCleanMsg, false, "Pilih minimal satu kategori untuk dibersihkan."); return; }
    els.stCleanBtn.disabled = true;
    say(els.stCleanMsg, null, "Membersihkan file sisa & cache...");
    try {
      const res = await ctx.api("/api/storage/cleanup", { method: "POST", json: { targets } });
      if (!ctx.alive) return;
      if (res.storage) drawStorage(res.storage);
      say(els.stCleanMsg, true, "Selesai: " + (res.removed_files || 0) + " file dihapus, hemat " + fmtBytes(res.freed_bytes || 0) + (res.skipped ? " (" + res.skipped + " dilewati)." : "."));
    } catch (error) {
      if (ctx.alive) say(els.stCleanMsg, false, error.message);
    } finally {
      if (ctx.alive) els.stCleanBtn.disabled = false;
    }
  });
  ctx.on(els.stMigrateBtn, "click", async () => {
    const leg = stState?.legacy || {};
    const ok = await ask({
      title: "Pindahkan Data Lama dari AppData?",
      text: (leg.project_count || 0) + " project dan model AI (" + fmtBytes(leg.bytes || 0) + ") akan dipindahkan ke " + (stState?.summary?.data_dir || "folder utama baru") + ".",
      ok: "Pindahkan Sekarang",
    });
    if (!ok || !ctx.alive) return;
    els.stMigrateBtn.disabled = true;
    say(els.stMigrateMsg, null, "Memindahkan project & model AI... Jangan tutup aplikasi.");
    try {
      const res = await ctx.api("/api/storage/migrate", { method: "POST", json: {} });
      if (!ctx.alive) return;
      if (res.storage) drawStorage(res.storage);
      loadWhisper();
      const errs = res.errors || [];
      const summaryText = "Berhasil memindahkan " + (res.migrated_projects || 0) + " project dan " + (res.migrated_models || 0) + " model (" + fmtBytes(res.freed_bytes || 0) + " dibebaskan dari C:).";
      say(els.stMigrateMsg, errs.length === 0, errs.length ? summaryText + " Sebagian gagal: " + errs[0] : summaryText);
    } catch (error) {
      if (ctx.alive) say(els.stMigrateMsg, false, error.message);
    } finally {
      if (ctx.alive) els.stMigrateBtn.disabled = false;
    }
  });
  ctx.on(els.settingsNav, "click", (event) => {
    if (event.target.closest('[data-settings="storage"]')) loadStorage();
  });
  loadStorage();

  // AI Usage & Token Controls + Optional Unlimited AI Skills
  let aiPeriod = "all";
  let aiHookRounds = 2;
  const FEAT_NAME = { analyze: "Analyze", hook: "Hook", translate: "Terjemahan", typos: "Typo", test: "Tes Koneksi", other: "Lainnya" };
  const fmtInt = (n) => new Intl.NumberFormat("id-ID").format(Math.max(0, Math.round(Number(n) || 0)));
  const fmtIdr = (n) => "Rp" + new Intl.NumberFormat("id-ID").format(Math.max(0, Math.round(Number(n) || 0)));

  const drawAiUsage = (u) => {
    if (!u) return;
    const t = u.totals || {};
    els.aiTotReq.textContent = fmtInt(t.requests);
    els.aiTotIn.textContent = fmtInt(t.input_tokens);
    els.aiTotCa.textContent = fmtInt(t.cached_tokens);
    els.aiTotOut.textContent = fmtInt(t.output_tokens);
    els.aiTotIdr.textContent = fmtIdr(t.cost_idr);
    els.aiTotUsd.textContent = "≈ " + Number(t.cost_usd || 0).toFixed(4) + " USD";
    els.aiEstNote.textContent = (t.estimated_count || 0) > 0 ? t.estimated_count + " panggilan memakai estimasi karakter" : "";
    if (document.activeElement !== els.aiRateIdr) els.aiRateIdr.value = u.usd_to_idr || 16300;
    els.aiPeriod.querySelectorAll("[data-period]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.period === u.period)));

    const rows = u.by_model || [];
    if (!rows.length) {
      els.aiModelBody.replaceChildren(el("tr", {}, el("td", { class: "ai-empty", colspan: "7", text: "Belum ada pemakaian AI tercatat pada rentang waktu ini." })));
    } else {
      els.aiModelBody.replaceChildren(...rows.map((r) => el("tr", {},
        el("td", { class: "mono", text: r.model }),
        el("td", { text: fmtInt(r.requests) }),
        el("td", { text: fmtInt(r.input) }),
        el("td", { text: fmtInt(r.cached) }),
        el("td", { text: fmtInt(r.output) }),
        el("td", { text: fmtInt(r.total) }),
        el("td", { text: fmtIdr(r.cost_idr) }))));
    }
    const feats = u.by_feature || [];
    els.aiFeatStrip.replaceChildren(...feats.map((f) => el("span", { class: "ai-feat-pill" },
      el("b", { text: FEAT_NAME[f.feature] || f.feature }),
      el("span", { text: fmtInt(f.requests) + "x · " + fmtInt(f.total_tokens) + " tok" }))));
  };

  const drawAiPrefs = (p) => {
    if (!p) return;
    els.aiOptPolish.checked = Boolean(p.auto_polish_hook);
    els.aiOptSlice.checked = Boolean(p.slice_prompt_ranges);
    aiHookRounds = Number(p.hook_rounds) === 1 ? 1 : 2;
    els.aiHookRounds.querySelectorAll("[data-rounds]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.rounds) === aiHookRounds)));
    const mc = String(p.max_transcript_chars || 200000);
    if (![...els.aiMaxChars.options].some((o) => o.value === mc)) els.aiMaxChars.append(el("option", { value: mc, text: fmtInt(mc) + " karakter" }));
    els.aiMaxChars.value = mc;
  };

  const loadAiMeta = async () => {
    try {
      const [u, p] = await Promise.all([
        ctx.api("/api/ai/usage?period=" + encodeURIComponent(aiPeriod)),
        ctx.api("/api/ai/prefs"),
      ]);
      if (!ctx.alive) return;
      drawAiUsage(u);
      drawAiPrefs(p);
    } catch {}
  };

  ctx.on(els.aiPeriod, "click", (event) => {
    const btn = event.target.closest("[data-period]");
    if (!btn || btn.dataset.period === aiPeriod) return;
    aiPeriod = btn.dataset.period;
    loadAiMeta();
  });
  ctx.on(els.aiRefresh, "click", loadAiMeta);
  ctx.on(els.aiReset, "click", async () => {
    const ok = await ask({ title: "Reset Catatan Pemakaian AI?", text: "Semua statistik request & token akan dikosongkan. Tarif model & skill AI tetap tersimpan.", ok: "Reset", danger: true });
    if (!ok || !ctx.alive) return;
    try {
      drawAiUsage(await ctx.api("/api/ai/usage/reset", { method: "POST" }));
      say(els.aiPrefsMsg, true, "Statistik pemakaian AI direset.");
    } catch (error) {
      if (ctx.alive) say(els.aiPrefsMsg, false, error.message);
    }
  });
  ctx.on(els.aiHookRounds, "click", (event) => {
    const btn = event.target.closest("[data-rounds]");
    if (!btn) return;
    aiHookRounds = Number(btn.dataset.rounds) === 1 ? 1 : 2;
    els.aiHookRounds.querySelectorAll("[data-rounds]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.rounds) === aiHookRounds)));
  });
  ctx.on(els.aiPrefsSave, "click", async () => {
    els.aiPrefsSave.disabled = true;
    say(els.aiPrefsMsg, null, "Menyimpan pengaturan token...");
    try {
      const next = await ctx.api("/api/ai/prefs", {
        method: "PUT",
        json: {
          auto_polish_hook: els.aiOptPolish.checked,
          slice_prompt_ranges: els.aiOptSlice.checked,
          hook_rounds: aiHookRounds,
          max_transcript_chars: Number(els.aiMaxChars.value) || 200000,
        },
      });
      if (!ctx.alive) return;
      drawAiPrefs(next);
      say(els.aiPrefsMsg, true, "Pengaturan hemat token tersimpan.");
    } catch (error) {
      if (ctx.alive) say(els.aiPrefsMsg, false, error.message);
    } finally {
      if (ctx.alive) els.aiPrefsSave.disabled = false;
    }
  });
  ctx.on(els.aiRateSave, "click", async () => {
    const idr = Number(els.aiRateIdr.value);
    if (!Number.isFinite(idr) || idr <= 0) { say(els.aiRateMsg, false, "Kurs USD ke IDR harus > 0."); return; }
    try {
      drawAiUsage(await ctx.api("/api/ai/pricing", { method: "PUT", json: { usd_to_idr: idr } }));
      say(els.aiRateMsg, true, "Kurs USD -> IDR tersimpan.");
    } catch (error) {
      if (ctx.alive) say(els.aiRateMsg, false, error.message);
    }
  });
  ctx.on(els.aiPrSave, "click", async () => {
    const name = els.aiPrModel.value.trim();
    if (!name) { say(els.aiRateMsg, false, "Masukkan ID model untuk disimpan tarifnya."); return; }
    const pricingPatch = { [name]: { input: Number(els.aiPrIn.value) || 0, cached: Number(els.aiPrCa.value) || 0, output: Number(els.aiPrOut.value) || 0 } };
    try {
      const cur = await ctx.api("/api/ai/usage?period=" + encodeURIComponent(aiPeriod));
      const merged = { ...(cur.custom_pricing || {}), ...pricingPatch };
      drawAiUsage(await ctx.api("/api/ai/pricing", { method: "PUT", json: { pricing: merged } }));
      say(els.aiRateMsg, true, "Tarif model " + name + " tersimpan.");
    } catch (error) {
      if (ctx.alive) say(els.aiRateMsg, false, error.message);
    }
  });

  // Unlimited AI Skills CRUD
  let skEditId = "";
  let skScopes = ["all"];
  const SK_SCOPE_LABEL = { all: "Semua AI", analyze: "Analyze", hook: "Hook", translate: "Terjemahan", typos: "Typo" };

  const syncScopeButtons = () => {
    els.skScopes.querySelectorAll("[data-scope]").forEach((b) => {
      b.setAttribute("aria-pressed", String(skScopes.includes(b.dataset.scope)));
    });
  };
  const openSkillForm = (item = null) => {
    skEditId = item ? item.id : "";
    els.skName.value = item ? item.name : "";
    els.skContent.value = item ? item.content : "";
    skScopes = item && Array.isArray(item.scope) && item.scope.length ? [...item.scope] : ["all"];
    syncScopeButtons();
    els.skForm.hidden = false;
    els.skName.focus();
  };
  const drawSkills = (items) => {
    const list = Array.isArray(items) ? items : [];
    const activeCount = list.filter((s) => s.enabled).length;
    els.skBadge.textContent = activeCount + " aktif / " + list.length + " skill";
    if (!list.length) {
      els.skList.replaceChildren(el("div", { class: "sk-empty", text: "Belum ada Skill AI opsional. Tambahkan instruksi gaya hook, tone bahasa, atau aturan kurasi klip tanpa batas jumlah." }));
      return;
    }
    els.skList.replaceChildren(...list.map((s) => {
      const sw = el("input", { class: "sw", type: "checkbox", checked: Boolean(s.enabled), "aria-label": "Aktifkan skill " + s.name });
      sw.addEventListener("change", async () => {
        sw.disabled = true;
        try {
          const res = await ctx.api("/api/ai/skills/" + encodeURIComponent(s.id), { method: "PATCH", json: { enabled: sw.checked } });
          if (ctx.alive) drawSkills(res.items);
        } catch (error) {
          sw.checked = !sw.checked;
          if (ctx.alive) say(els.skMsg, false, error.message);
        } finally {
          sw.disabled = false;
        }
      });
      const editBtn = el("button", { type: "button", class: "btn small", text: "Edit" });
      editBtn.addEventListener("click", () => openSkillForm(s));
      const delBtn = el("button", { type: "button", class: "btn ghost small danger", text: "Hapus" });
      delBtn.addEventListener("click", async () => {
        const ok = await ask({ title: "Hapus Skill AI?", text: "Skill \"" + s.name + "\" akan dihapus permanen.", ok: "Hapus", danger: true });
        if (!ok || !ctx.alive) return;
        try {
          const res = await ctx.api("/api/ai/skills/" + encodeURIComponent(s.id), { method: "DELETE" });
          if (ctx.alive) {
            drawSkills(res.items);
            if (skEditId === s.id) els.skForm.hidden = true;
            say(els.skMsg, true, "Skill dihapus.");
          }
        } catch (error) {
          if (ctx.alive) say(els.skMsg, false, error.message);
        }
      });
      return el("div", { class: "sk-row" },
        el("div", { class: "sk-row-main" },
          el("div", { class: "sk-row-top" },
            el("b", { text: s.name }),
            ...(s.scope || ["all"]).map((sc) => el("span", { class: "st-role", "data-role": sc === "all" ? "permanent" : "cache", text: SK_SCOPE_LABEL[sc] || sc })),
            el("span", { class: "st-role", text: "~" + fmtInt(s.approx_tokens) + " tok" })),
          el("span", { class: "sk-preview", text: s.content })),
        el("div", { class: "sk-row-actions" }, sw, editBtn, delBtn));
    }));
  };
  const loadSkills = async () => {
    try {
      const res = await ctx.api("/api/ai/skills");
      if (ctx.alive) drawSkills(res.items);
    } catch {}
  };

  ctx.on(els.skNewBtn, "click", () => openSkillForm(null));
  ctx.on(els.skCancel, "click", () => { els.skForm.hidden = true; skEditId = ""; });
  ctx.on(els.skScopes, "click", (event) => {
    const btn = event.target.closest("[data-scope]");
    if (!btn) return;
    const sc = btn.dataset.scope;
    if (sc === "all") {
      skScopes = ["all"];
    } else {
      const filtered = skScopes.filter((x) => x !== "all");
      if (filtered.includes(sc)) {
        const next = filtered.filter((x) => x !== sc);
        skScopes = next.length ? next : ["all"];
      } else {
        skScopes = [...filtered, sc];
      }
    }
    syncScopeButtons();
  });
  ctx.on(els.skSave, "click", async () => {
    const name = els.skName.value.trim();
    const content = els.skContent.value.trim();
    if (!name || !content) { say(els.skMsg, false, "Nama dan instruksi skill wajib diisi."); return; }
    els.skSave.disabled = true;
    try {
      const path = skEditId ? "/api/ai/skills/" + encodeURIComponent(skEditId) : "/api/ai/skills";
      const res = await ctx.api(path, { method: skEditId ? "PATCH" : "POST", json: { name, content, scope: skScopes } });
      if (!ctx.alive) return;
      drawSkills(res.items);
      els.skForm.hidden = true;
      skEditId = "";
      say(els.skMsg, true, "Skill AI tersimpan dan langsung aktif.");
    } catch (error) {
      if (ctx.alive) say(els.skMsg, false, error.message);
    } finally {
      if (ctx.alive) els.skSave.disabled = false;
    }
  });
  ctx.on(els.skImportBtn, "click", () => els.skFileInput.click());
  ctx.on(els.skFileInput, "change", async () => {
    const file = els.skFileInput.files?.[0];
    els.skFileInput.value = "";
    if (!file) return;
    const text = (await file.text()).trim();
    if (!text) { say(els.skMsg, false, "File skill kosong."); return; }
    openSkillForm({ id: "", name: file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Imported Skill", content: text.slice(0, 50000), scope: ["all"] });
  });
  ctx.on(els.settingsNav, "click", (event) => {
    if (event.target.closest('[data-settings="ai_usage"]')) loadAiMeta();
    if (event.target.closest('[data-settings="ai_skills"]')) loadSkills();
  });
};

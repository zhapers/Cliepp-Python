"use strict";
// Views: new, project (clip gallery), history, models. Each mount(root, ctx, params) uses ctx for cleanup.

let lastFormats = ["9:16"];

// Export dialog (project "Render kept" and editor "Render"). Resolves true once the render job is queued.
// opts: { pid, project, clipIds (render order), formats, lang }. Listeners live on a child context closed with the dialog.
const CODECS = { mp4: ["h264", "h265"], webm: ["vp9"], mkv: ["h264", "h265", "vp9"], mov: ["h264", "prores4444"] };
const CODEC_NAME = { h264: "H.264", h265: "H.265 (HEVC)", vp9: "VP9", prores4444: "ProRes 4444" };
const TEN_BIT = ["h265", "vp9", "prores4444"], ALPHA = ["vp9", "prores4444"];
const EXPORT_DEFAULT = { container: "mp4", codec: "h264", fps: "source", bitrate: 8, ten_bit: false, dest: "", name: "" };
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
function exportDialog(ctx, { pid, project, clipIds, formats, lang }) {
  const { root: dlg, els } = template("t-export");
  const dc = context();
  const clips = clipIds.map((id) => project.clips.find((c) => c.id === id)).filter(Boolean);
  let ex = { ...EXPORT_DEFAULT, ...(project.export || {}) };
  if (!(CODECS[ex.container] || []).includes(ex.codec)) ex = { ...ex, container: "mp4", codec: "h264" };
  let gpu = null, estCtl = null, done = false;
  const later = debouncer(300);
  const sep = /^[a-z]:\\/i.test(ex.dest || CONFIG.output_dir || "") ? "\\" : "/";
  const total = clips.reduce((s, c) => s + (c.end - c.start), 0) * formats.length;
  const tcFps = () => (ex.fps === "source" ? 30 : ex.fps);

  // preview: source video inside the picked clip; timeupdate drives the scrub (no rAF)
  const video = els.video;
  let pv = clips[0];
  video.src = project.source_url;
  els.clip.replaceChildren(...clips.map((c, i) => el("option", { value: c.id, text: (i + 1) + ". " + (c.title || "Clip") })));
  els.clip.hidden = clips.length < 2;
  const drawTc = () => {
    const t = Math.max(0, video.currentTime - pv.start), len = pv.end - pv.start;
    els.scrub.value = len > 0 ? Math.min(1, t / len) : 0;
    els.tc.textContent = timecode(t, tcFps()) + " / " + timecode(len, tcFps());
  };
  const seekPv = (f) => { video.currentTime = pv.start + Math.max(0, Math.min(1, f)) * (pv.end - pv.start - 0.01); drawTc(); };
  dc.on(video, "loadedmetadata", () => seekPv(0));
  dc.on(video, "timeupdate", () => {
    if (!video.paused && video.currentTime >= pv.end) { video.pause(); seekPv(0); }
    drawTc();
  });
  const playIcon = () => {
    els.play.innerHTML = icon(video.paused ? "play-fill" : "pause-fill");
    els.play.setAttribute("aria-label", video.paused ? "Play" : "Pause");
  };
  dc.on(video, "play", playIcon);
  dc.on(video, "pause", playIcon);
  dc.on(els.play, "click", () => { if (video.paused) video.play().catch(() => {}); else video.pause(); });
  dc.on(els.scrub, "input", () => seekPv(Number(els.scrub.value)));
  dc.on(els.clip, "change", () => { pv = clips.find((c) => c.id === els.clip.value) || clips[0]; video.pause(); seekPv(0); });

  // settings
  const fill = () => {
    els.container.value = ex.container;
    els.codec.replaceChildren(...CODECS[ex.container].map((c) => el("option", { value: c, text: CODEC_NAME[c] })));
    els.codec.value = ex.codec;
    els.fps.value = String(ex.fps);
    els.bitrate.value = ex.bitrate;
    els.ratef.hidden = ex.codec === "prores4444";
    const tenOk = TEN_BIT.includes(ex.codec);
    els.ten.disabled = !tenOk;
    els.ten.checked = tenOk && ex.ten_bit;
    els.tenhint.textContent = !tenOk ? "Needs H.265, VP9 or ProRes 4444." : ex.codec === "vp9" ? "Ignored when the background is transparent." : "Smoother gradients, larger files.";
    if (document.activeElement !== els.name) els.name.value = ex.name;
    els.reset.hidden = !ex.dest;
    const dir = ex.dest || (CONFIG.output_dir ? CONFIG.output_dir + sep + (project.name || pid) : "");
    const stem = (ex.name || "clip-title") + "-" + formats[0].replace(":", "x") + "." + ex.container;
    els.path.textContent = dir ? dir + sep + stem : "Project renders folder" + sep + stem;
    els.path.title = els.path.textContent;
    const cut = clips.filter((c) => c.bg_remove && c.bg_remove.enabled && (c.bg_remove.fill || "transparent") === "transparent").length;
    els.bgnote.hidden = !cut;
    els.bgnote.textContent = ALPHA.includes(ex.codec)
      ? "Transparent background kept on " + cut + (cut === 1 ? " clip." : " clips.")
      : CODEC_NAME[ex.codec] + " has no transparency: the removed background is filled with colour on " + cut + (cut === 1 ? " clip." : " clips.");
    const res = [...new Set(formats.map((f) => outSize(f).join("x")))].join(", ");
    els.res.textContent = res;
    els.sfmt.textContent = ex.container.toUpperCase() + " / " + CODEC_NAME[ex.codec] + (els.ten.checked ? " 10-bit" : "") + " / " + (ex.fps === "source" ? "source fps" : ex.fps + " fps");
    els.sdur.textContent = timecode(total, tcFps());
    els.scont.textContent = clips.length + (clips.length === 1 ? " clip" : " clips") + " x " + formats.join(", ") + (lang ? ", captions " + lang : "");
    const enc = encoderFor(gpu, ex.codec);
    els.senc.textContent = enc.name + (enc.gpu ? " (GPU)" : " (CPU)");
    els.sub.textContent = res;
    drawTc();
  };
  const body = () => ({ ...ex, ten_bit: TEN_BIT.includes(ex.codec) && ex.ten_bit });
  const estimate = () => later.call("e", async () => {
    if (estCtl) estCtl.abort();
    const ctl = new AbortController();
    estCtl = ctl;
    const stop = () => ctl.abort();
    dc.signal.addEventListener("abort", stop, { once: true });
    els.ssize.textContent = "...";
    try {
      const data = await api("/api/projects/" + pid + "/estimate", { method: "POST", json: { clips: clipIds, formats, export: { ...body(), dest: "", name: "" } }, signal: ctl.signal });
      if (estCtl === ctl) els.ssize.textContent = "~" + sizeText(data.total.bytes);
    } catch (error) {
      if (error.name !== "AbortError" && estCtl === ctl) els.ssize.textContent = "-";
    } finally {
      dc.signal.removeEventListener("abort", stop);
      if (estCtl === ctl) estCtl = null;
    }
  });
  const set = (patch) => { ex = { ...ex, ...patch }; fill(); estimate(); };
  dc.on(els.container, "change", () => { const c = els.container.value; set({ container: c, codec: CODECS[c].includes(ex.codec) ? ex.codec : CODECS[c][0] }); });
  dc.on(els.codec, "change", () => set({ codec: els.codec.value }));
  dc.on(els.fps, "change", () => set({ fps: els.fps.value === "source" ? "source" : Number(els.fps.value) }));
  dc.on(els.bitrate, "input", () => set({ bitrate: Number(els.bitrate.value) }));
  dc.on(els.ten, "change", () => set({ ten_bit: els.ten.checked }));
  dc.on(els.name, "input", () => {
    const bad = /[\/\\:]/.test(els.name.value);
    say(els.msg, bad ? false : null, bad ? "File name cannot contain / \\ or :" : "");
    if (!bad) { ex = { ...ex, name: els.name.value.trim() }; fill(); }
  });
  dc.on(els.browse, "click", async () => {
    let path = "";
    try { path = await pickPath(dc, "folder"); }
    catch (error) {
      if (!dc.alive) return;
      if (error.status !== 404) { say(els.msg, false, error.message); return; }
      path = (prompt("Save renders to folder (full path)", ex.dest || CONFIG.output_dir || "") || "").trim();
    }
    if (path && dc.alive) set({ dest: path });
  });
  dc.on(els.reset, "click", () => set({ dest: "" }));
  numScrub(dc, els.bitrate, { unit: " Mbps" });

  const close = () => { if (dlg.open) dlg.close(); };
  let resolveFn;
  const result = new Promise((resolve) => { resolveFn = resolve; });
  dc.on(dlg, "close", () => {
    killMedia(dlg);
    dc.dispose();
    dlg.remove();
    resolveFn(done);
  });
  dc.on(els.close, "click", close);
  dc.on(els.cancel, "click", close);
  dc.on(dlg, "click", (event) => { if (event.target === dlg) close(); });
  dc.on(els.form, "submit", async (event) => {
    event.preventDefault();
    if (/[\/\\:]/.test(ex.name)) { say(els.msg, false, "File name cannot contain / \\ or :"); return; }
    els.go.disabled = true;
    say(els.msg, null, "Starting render...");
    try {
      const value = body();
      if (els.def.checked) {
        await api("/api/projects/" + pid, { method: "PATCH", json: { export: value }, signal: dc.signal });
        project.export = value;
      }
      const json = { clip_ids: clipIds, formats, export: value };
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
// opts: { data() -> branding object, save(change) -> Promise<branding>, readonly() -> bool, imageUrl() -> url of the watermark file }
function brandingEditor(box, ctx, opts) {
  const SECTIONS = [
    ["watermark", "Watermark", "Overlay a logo on each clip.", "image", "C:\\path\\logo.png"],
    ["intro", "Intro", "Plays before every clip.", "video", "C:\\path\\intro.mp4"],
    ["outro", "Outro", "Plays after every clip.", "video", "C:\\path\\outro.mp4"],
    ["hook", "Hook text", "Burns the clip's hook line over the opening seconds.", "", ""],
  ];
  const WM = [["x", "Horizontal", 0, 1, 0.005], ["y", "Vertical", 0, 1, 0.005], ["scale", "Size", 0.03, 1, 0.005], ["opacity", "Opacity", 0, 1, 0.01]];
  const WM_DEFAULT = { enabled: false, path: "", x: 0.95, y: 0.05, scale: 0.18, opacity: 0.85 };
  const HOOK_RANGE = [["duration", "Seconds", 0.5, 10, 0.1, (v) => v.toFixed(1) + "s"], ["size", "Size", 20, 200, 1, (v) => String(Math.round(v))],
    ["y", "Vertical", 0, 1, 0.01, (v) => Math.round(v * 100) + "%"], ["box_opacity", "Box opacity", 0, 1, 0.01, (v) => Math.round(v * 100) + "%"]];
  const SHAPES = [["box", "Box"], ["outline", "Outline"], ["none", "Plain"]];
  const HOOK_SAMPLE = "Your hook goes here";
  let data = {};
  let shownPath = null;
  const nodes = {};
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
  const send = (change, note) => {
    say(msg, null, "Saving...");
    chain = chain.then(() => opts.save(change))
      .then((next) => { if (!ctx.alive) return; data = next; say(msg, true, note || "Saved."); fill(); })
      .catch((error) => { if (!ctx.alive) return; say(msg, false, error.message); fill(true); });
    return chain;
  };
  const saver = debouncer(400);
  ctx.defer(() => saver.flush());
  // An enabled file section needs a path (server returns 400). Keep the switch on locally until a path is chosen.
  const commit = (key, patch, note) => {
    const section = { ...(data[key] || {}), ...patch };
    data = { ...data, [key]: section };
    pending[key] = { ...(pending[key] || {}), ...patch };
    if (key !== "hook" && section.enabled && !section.path) { say(msg, null, "Choose a file to turn this on."); fill(); return; }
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
      row.body.hidden = !section.enabled;
      row.on.disabled = off;
      if (key === "hook") continue;
      if (document.activeElement !== row.path) row.path.value = section.path || "";
      row.name.textContent = section.path ? section.path.split(/[\\/]/).pop() : "No file chosen";
      row.path.disabled = row.browse.disabled = off;
    }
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
    for (const node of [nodes.hk.font, nodes.hk.color, nodes.hk.box]) node.disabled = off;
    nodes.hk.shape.querySelectorAll("button").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.shape === hk.shape)); b.disabled = off; });
    drawHook();
    const mark = wm();
    for (const [key] of WM) {
      nodes.wm[key].input.value = mark[key];
      nodes.wm[key].input.disabled = off;
      nodes.wm[key].out.textContent = Math.round(mark[key] * 100) + "%";
    }
    img.classList.toggle("locked", off);
    nodes.wmHint.textContent = off ? "Using global settings. Set Source to \"Custom for this project\" to move or resize the logo here."
      : "Drag the logo to move it, drag a corner or edge dot to resize. The render uses the same box.";
    const want = mark.enabled && mark.path ? mark.path : "";
    stage.hidden = !want;
    if (want !== shownPath) {
      shownPath = want;
      img.hidden = true;
      if (want) img.src = opts.imageUrl() + "&v=" + Date.now(); else img.removeAttribute("src");
    } else place();
  };

  for (const [key, title, hint, kind, placeholder] of SECTIONS) {
    const on = el("input", { type: "checkbox", class: "sw", "aria-label": "Use " + title.toLowerCase() });
    const head = el("label", { class: "brand-head" }, on, el("span", {}, el("b", { text: title }), el("span", { class: "hint", text: hint })));
    ctx.on(on, "change", () => commit(key, { enabled: on.checked }));
    if (key === "hook") {
      const body = el("div", { class: "stack brand-body", hidden: true });
      nodes.hook = { on, body };
      nodes.hk = {};
      const fonts = CONFIG.fonts && CONFIG.fonts.length ? CONFIG.fonts : [HOOK_DEFAULT.font];
      const font = el("select", { class: "input", "aria-label": "Hook font" }, ...fonts.map((f) => el("option", { value: f, text: f })));
      const color = el("input", { class: "input", type: "color", "aria-label": "Hook text colour" });
      const boxc = el("input", { class: "input", type: "color", "aria-label": "Hook box colour" });
      const shape = el("div", { class: "seg", role: "group", "aria-label": "Hook shape" },
        ...SHAPES.map(([value, label]) => el("button", { type: "button", text: label, "data-shape": value })));
      Object.assign(nodes.hk, { font, color, box: boxc, shape });
      ctx.on(font, "change", () => commit("hook", { font: font.value }));
      ctx.on(color, "input", () => { queue("hook", { color: color.value.toUpperCase() }); drawHook(); });
      ctx.on(boxc, "input", () => { queue("hook", { box: boxc.value.toUpperCase() }); drawHook(); });
      ctx.on(shape, "click", (event) => {
        const button = event.target.closest("[data-shape]");
        if (button) commit("hook", { shape: button.dataset.shape });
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
      body.append(
        el("div", { class: "colors" },
          el("div", { class: "field" }, el("label", { text: "Font" }), fontPicker(ctx, font, () => hook().font)),
          el("div", { class: "field" }, el("label", { text: "Text" }), color),
          el("div", { class: "field" }, el("label", { text: "Box" }), boxc)),
        el("div", { class: "field" }, el("span", { class: "label", text: "Shape" }), shape),
        grid,
        el("div", { class: "wm-stage" }, hookFrame),
        el("span", { class: "hint", text: "Each clip's hook line is set in the editor or on its card." }));
      box.append(el("div", { class: "brand-row" }, head, body));
      continue;
    }
    const path = el("input", { class: "input mono", spellcheck: false, placeholder, "aria-label": title + " file path" });
    const name = el("span", { class: "hint brand-file" });
    const browse = el("button", { class: "btn", type: "button", text: "Browse" });
    const body = el("div", { class: "stack brand-body", hidden: true }, el("div", { class: "url-row" }, path, browse), name);
    nodes[key] = { on, path, name, body, browse };
    ctx.on(path, "change", () => commit(key, { path: path.value.trim() }));
    ctx.on(browse, "click", async () => {
      try {
        const picked = await ctx.api("/api/dialog/open", { method: "POST", json: { kind } });
        if (picked && picked.path) commit(key, { path: picked.path });
      } catch (error) {
        if (ctx.alive) say(msg, false, error.status === 404 ? "No file dialog here. Type the full file path." : error.message);
      }
    });
    box.append(el("div", { class: "brand-row" }, head, body));
    if (key !== "watermark") continue;
    nodes.wm = {};
    const grid = el("div", { class: "row" });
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
    body.append(grid, stage, nodes.wmHint);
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
  scrubAll(ctx, box);
  // Labels here are not tied by `for`, so hide the old readouts by hand.
  for (const group of [nodes.hk, nodes.wm]) for (const n of Object.values(group || {})) if (n.out) n.out.hidden = true;
  box.append(msg);
  return () => fill(true);
}

VIEWS.new = async (root, ctx) => {
  const { els } = root;
  let project = null;
  let importJob = null;
  await configReady;
  setAnalyzeDefaults({ root: root.root });
  langPicker(ctx, $("#titlelang", root.root), { mode: "name", empty: "Same as video" });
  els.keywarn.hidden = Boolean(CONFIG.llm_ready);

  const busy = (flag, text = "") => {
    els.choose.disabled = els.fetch.disabled = flag;
    say(els.srcmsg, null, text);
  };
  const picked = (data) => {
    project = data;
    els.picked.hidden = false;
    els.drop.hidden = true;
    els.pname.textContent = data.name;
    els.pmeta.textContent = clock(data.source.duration) + " · " + data.source.width + "x" + data.source.height;
    els.pthumb.src = "/media/" + data.id + "/thumb.jpg";
    els.analyze.disabled = false;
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
    els.analyze.disabled = true;
  });
  ctx.on(els.urlform, "submit", async (event) => {
    event.preventDefault();
    const url = $("#url", root.root).value.trim();
    const cookies = $("#cookies", root.root).value.trim();
    busy(true, "Starting download...");
    try {
      importJob = await Jobs.run("/api/projects/url", cookies ? { url, cookies } : { url });
      if (ctx.alive) say(els.srcmsg, null, "Downloading. Progress shows under Jobs in the top bar.");
    } catch (error) { if (ctx.alive) fail(error); }
  });
  ctx.defer(Jobs.on((job) => {
    if (!importJob || job.id !== importJob.id) return;
    if (job.status === "done" && job.result) picked(job.result);
    else if (job.status === "error" || job.status === "cancelled") fail(new Error(job.error || "Import cancelled."));
    else say(els.srcmsg, null, job.message || "Downloading...");
  }));
  ctx.on(els.opts, "submit", async (event) => {
    event.preventDefault();
    if (!project) return;
    const body = analyzeBody(root.root);
    if (!(body.max_seconds >= body.min_seconds)) { say(els.optmsg, false, "Max seconds must be at least min seconds."); return; }
    els.analyze.disabled = true;
    try {
      const srtPath = els.srtpath.value.trim();
      if (srtContent || srtPath) {
        say(els.optmsg, null, "Importing transcript...");
        try {
          await ctx.api("/api/projects/" + project.id + "/transcript/srt", { method: "POST", json: srtContent ? { content: srtContent } : { path: srtPath } });
        } catch (error) {
          error.message = "Transcript: " + error.message;
          throw error;
        }
      }
      await Jobs.run("/api/projects/" + project.id + "/analyze", body);
      location.hash = "#/p/" + project.id;
    } catch (error) {
      if (!ctx.alive) return;
      els.analyze.disabled = false;
      say(els.optmsg, false, error.message);
    }
  });
};

VIEWS.project = async (root, ctx, { pid }) => {
  const { els } = root;
  const save = debouncer(400);
  ctx.defer(() => save.flush());
  let project = null;
  Header.use(ctx, { cmds: { srt: () => els.srt.click(), reveal: () => els.reveal.click() } });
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

  const patchClip = (cid, body) => api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: body })
    .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); });

  const lockActions = () => {
    const job = Jobs.forProject(pid);
    for (const key of ["translate", "reanalyze", "srt"]) els[key].disabled = Boolean(job);
    els.render.disabled = Boolean(job) || !project || !project.clips.some((clip) => clip.selected);
    if (job) say(els.msg, null, (KIND[job.kind] || "Job") + " running: " + (job.message || job.stage || ""));
    else if (els.msg.className === "msg") say(els.msg, null, "");
  };

  const drawCards = () => {
    els.cards.replaceChildren();
    const clips = [...project.clips].sort((a, b) => (b.score || 0) - (a.score || 0) || a.start - b.start);
    if (!clips.length) {
      const text = project.status === "analyzing" ? "Analyzing. Clips show up here when it finishes." : "No clips yet. Run Re-analyze or add one manually below.";
      els.cards.append(el("div", { class: "empty", style: "grid-column:1/-1" }, el("b", { text: "No clips" }), text));
      applyFilter();
      return;
    }
    clips.forEach((clip, k) => {
      const thumb = "/media/" + pid + "/clips/" + clip.id + "/thumb.jpg?s=" + clip.start;
      const score = Math.round(clip.score || 0);
      const name = clip.title || "clip";
      els.cards.append(el("article", { class: "card" + (clip.selected ? "" : " off"), "data-cid": clip.id },
        el("button", { class: "thumb", type: "button", "data-act": "preview", "aria-label": "Preview " + name }, thumbImg(thumb),
          el("span", { class: "score" + (score >= 75 ? " hi" : ""), text: "#" + (k + 1) + " · " + score, title: "Rank and viral score", "aria-label": "Rank " + (k + 1) + ", viral score " + score })),
        el("div", { class: "card-body" },
          el("div", { class: "seg keep", role: "group", "aria-label": "Keep or discard " + name },
            el("button", { type: "button", text: "Keep", "data-act": "keep", "aria-pressed": String(Boolean(clip.selected)) }),
            el("button", { type: "button", text: "Discard", "data-act": "discard", "aria-pressed": String(!clip.selected) })),
          el("input", { class: "title-in", value: clip.title || "", maxLength: 200, "data-act": "title", "aria-label": "Clip title" }),
          el("p", { class: "reason", text: clip.reason || "" }),
          el("details", { class: "card-hook" },
            el("summary", { class: "hint", text: "Hook & description" }),
            el("input", { class: "input", value: clip.hook || "", maxLength: 120, "data-act": "hook", placeholder: "Hook line", "aria-label": "Hook line" }),
            el("textarea", { class: "input", value: clip.description || "", maxLength: 2200, rows: 4, "data-act": "desc", placeholder: "Post description", "aria-label": "Post description" }),
            el("div", { class: "bar" },
              el("button", { class: "btn ghost small", type: "button", text: "Copy", "data-act": "copydesc" }),
              el("button", { class: "btn ghost small", type: "button", text: "Rewrite", "data-act": "regen", title: "Write a new hook and description with the AI model" }))),
          el("div", { class: "meta" }, el("span", { text: clock(clip.start) + " - " + clock(clip.end) }), el("span", { text: Math.round(clip.end - clip.start) + "s" }))),
        el("div", { class: "card-foot" },
          el("a", { class: "btn small", href: "#/p/" + pid + "/edit/" + clip.id, text: "Edit" }),
          el("button", { class: "btn small", type: "button", text: "Preview", "data-act": "preview" }),
          el("button", { class: "btn small", type: "button", text: "Duplicate", "data-act": "duplicate" }),
          el("span", { style: "flex:1" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Delete", "data-act": "delete" }))));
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
    all.textContent = "All " + total;
    keep.textContent = "Kept " + kept;
    off.textContent = "Discarded " + (total - kept);
    els.gcount.textContent = total ? "Ranked by viral score" : "";
    els.render.textContent = "Render kept (" + kept + ")";
    els.selall.textContent = total && kept === total ? "Discard all" : "Keep all";
    els.selall.disabled = !total;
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
      els.renders.append(el("div", { class: "hint", text: "Nothing rendered yet. Keep clips and press Render kept." }));
      return;
    }
    for (const item of [...project.renders].reverse()) {
      const label = (titles[item.clip_id] || "Deleted clip") + " · " + item.format + " · " + item.lang;
      els.renders.append(el("div", { class: "render", "data-rid": item.id },
        el("span", { text: label, title: label }),
        el("div", { class: "bar" },
          el("button", { class: "btn small", type: "button", text: "Play", "data-act": "play", "data-url": item.url }),
          el("a", { class: "btn small", href: item.download, text: "Download", download: "" }),
          // Backend reveals the exported copy when the render has one, else the project file.
          el("button", { class: "btn small", type: "button", text: item.exported ? "Open folder" : "Show", "data-act": "reveal", title: item.exported || "Show in the project folder" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Delete", "data-act": "rdelete" }))));
    }
  };

  const drawLangs = () => {
    const current = els.lang.value || project.language;
    els.lang.replaceChildren(...(project.languages.length ? project.languages : [project.language || ""]).map((lang) =>
      el("option", { value: lang, text: !lang ? "original" : lang + (lang === project.language ? " (original)" : "") })));
    if ([...els.lang.options].some((option) => option.value === current)) els.lang.value = current;
  };

  const load = async () => {
    await save.flush();
    project = await ctx.api("/api/projects/" + pid);
    els.name.textContent = project.name;
    Header.set(project.name);
    els.status.textContent = project.status;
    els.status.className = "badge" + (project.status === "ready" ? " ok" : project.status === "error" ? " bad" : project.status === "new" ? "" : " run");
    els.sub.textContent = clock(project.source.duration) + " · " + project.source.width + "x" + project.source.height;
    if (project.status === "error" && project.error) say(els.msg, false, project.error);
    drawLangs();
    drawCards();
    drawRenders();
    lockActions();
  };

  try { await load(); } catch (error) {
    if (ctx.alive) { els.cards.replaceChildren(el("div", { class: "err-box", text: error.message })); }
    return;
  }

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
    if (Object.keys(project.branding || {}).length && !confirm("Drop this project's branding and use the global settings?")) { els.bscope.value = "custom"; return; }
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
      if (job.status === "done") say(els.msg, true, (KIND[job.kind] || "Job") + " finished.");
      load().catch(() => {});
    }
  }));

  ctx.on(els.cards, "input", (event) => {
    const act = event.target.dataset.act;
    const field = { title: "title", hook: "hook", desc: "description" }[act];
    if (!field) return;
    const cid = event.target.closest("[data-cid]").dataset.cid;
    const value = event.target.value;
    const clip = project.clips.find((item) => item.id === cid);
    if (clip) clip[field] = value;
    save.call(field[0] + cid, () => patchClip(cid, { [field]: value }));
  });
  const setSelected = (clip, card) => {
    card.classList.toggle("off", !clip.selected);
    const [keep, discard] = card.querySelectorAll(".keep button");
    keep.setAttribute("aria-pressed", String(clip.selected));
    discard.setAttribute("aria-pressed", String(!clip.selected));
    save.call("s" + clip.id, () => patchClip(clip.id, { selected: clip.selected }));
  };
  ctx.on(els.cards, "click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const act = button.dataset.act;
    const card = button.closest("[data-cid]");
    const clip = project.clips.find((item) => item.id === card.dataset.cid);
    if (!clip) return;
    if (act === "keep" || act === "discard") {
      clip.selected = act === "keep";
      setSelected(clip, card);
      applyFilter();
      return;
    }
    if (act === "preview") { openPreview(clip); return; }
    if (act === "copydesc") {
      const ok = await copyText(card.querySelector("[data-act=desc]").value);
      say(els.msg, ok, ok ? "Description copied." : "Could not copy. Select the text and press Ctrl+C.");
      return;
    }
    if (act === "regen") {
      const cid = clip.id;
      const fields = card.querySelectorAll("[data-act=hook], [data-act=desc]");
      button.disabled = true;
      button.textContent = "Writing...";
      fields.forEach((node) => { node.disabled = true; });
      try {
        await save.flush();
        const next = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/hook", { method: "POST", json: { fields: ["hook", "description"] } });
        // The gallery may have reloaded meanwhile: write into whatever is current now.
        const live = project.clips.find((item) => item.id === cid);
        if (live) { live.hook = next.hook || ""; live.description = next.description || ""; }
        const now = els.cards.querySelector('[data-cid="' + cid + '"]');
        if (!now) return;
        now.querySelector("[data-act=hook]").value = next.hook || "";
        now.querySelector("[data-act=desc]").value = next.description || "";
        say(els.msg, true, "Hook and description rewritten.");
      } catch (error) {
        if (ctx.alive) say(els.msg, false, aiError(error));
      } finally {
        if (ctx.alive) { button.disabled = false; button.textContent = "Rewrite"; fields.forEach((node) => { node.disabled = false; }); }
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
    if (act !== "delete" || !confirm("Delete this clip?")) return;
    try {
      await ctx.api("/api/projects/" + pid + "/clips/" + card.dataset.cid, { method: "DELETE" });
      await load();
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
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
    if (!confirm("Importing a .srt replaces this project's transcript (and drops translations). Continue?")) return;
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
    if (project.clips.length && !confirm("Re-analyze replaces the current clips. Continue?")) return;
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
    const start = parseTime($("#ac-start", root.root).value);
    const end = parseTime($("#ac-end", root.root).value);
    if (!(end > start)) { say(els.msg, false, "End must be after start. Use m:ss or seconds."); return; }
    try {
      await ctx.api("/api/projects/" + pid + "/clips", { method: "POST", json: { start, end, title: $("#ac-title", root.root).value.trim() || "Untitled" } });
      event.target.reset();
      await load();
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.renders, "click", async (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const rid = button.closest("[data-rid]").dataset.rid;
    if (button.dataset.act === "play") {
      closePreview();
      killMedia(els.player);
      els.player.replaceChildren(el("video", { controls: true, autoplay: true, src: button.dataset.url, "aria-label": "Render preview" }));
      els.player.hidden = false;
      els.player.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (button.dataset.act === "reveal") {
      api("/api/reveal", { method: "POST", json: { pid, rid } }).catch((error) => toast(error.message));
    } else if (button.dataset.act === "rdelete" && confirm("Delete this render file?")) {
      try { await ctx.api("/api/projects/" + pid + "/renders/" + rid, { method: "DELETE" }); await load(); } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    }
  });
};

VIEWS.history = async (root, ctx) => {
  const { els } = root;
  const draw = (projects) => {
    els.count.textContent = projects.length ? projects.length + (projects.length === 1 ? " project" : " projects") : "";
    els.grid.replaceChildren();
    if (!projects.length) {
      els.grid.append(el("div", { class: "empty", style: "grid-column:1/-1" }, el("b", { text: "No projects yet" }), "Import a video to start. ", el("a", { href: "#/new", text: "New project" })));
      return;
    }
    for (const p of projects) {
      const img = thumbImg(p.thumb);
      const badge = p.status === "ready" ? " ok" : p.status === "error" ? " bad" : p.status === "new" ? "" : " run";
      els.grid.append(el("article", { class: "pcard", "data-pid": p.id },
        el("div", { class: "thumb" }, el("a", { href: "#/p/" + p.id, tabIndex: -1, "aria-label": p.name }, img)),
        el("div", { class: "body" },
          el("a", { class: "name", href: "#/p/" + p.id, text: p.name, title: p.name }),
          el("div", { class: "meta" }, el("span", { text: clock(p.duration) + " · " + p.clip_count + " clips · " + p.render_count + " renders" }), el("span", { class: "badge" + badge, text: p.status })),
          el("span", { class: "hint", text: new Date(p.updated).toLocaleString() })),
        el("div", { class: "foot" },
          el("a", { class: "btn small", href: "#/p/" + p.id, text: "Open" }),
          el("button", { class: "btn ghost small", type: "button", text: "Rename", "data-act": "rename" }),
          el("span", { style: "flex:1" }),
          el("button", { class: "btn ghost small danger", type: "button", text: "Delete", "data-act": "delete" }))));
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
        const name = (prompt("Project name", current) || "").trim();
        if (!name || name === current) return;
        await ctx.api("/api/projects/" + pid, { method: "PATCH", json: { name } });
      } else {
        if (!confirm("Delete this project and its renders? The original video is kept.")) return;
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

VIEWS.models = async (root, ctx) => {
  const { els } = root;
  await configReady;
  const FB_HINT = {
    manual: "Stop and show the error; you pick another model.",
    auto: "Try the next model on rate limit, server error, missing model or timeout. Never on a key error.",
  };
  let fallbacks = [], fbMode = "manual";
  const body = (model) => ({
    provider: els.provider.value, base_url: els.base.value.trim(), model: model ?? els.model.value.trim(), api_key: els.key.value.trim(),
    fallback_models: fallbacks, fallback_mode: fbMode,
  });
  const drawFallbacks = () => {
    els.fblist.replaceChildren(...fallbacks.map((id, k) => el("div", { class: "fb-row", role: "listitem", "data-k": k },
      el("span", { class: "fb-n", text: String(k + 1) }),
      el("input", { class: "input mono", value: id, list: "llmmodels", spellcheck: false, "data-fb": "edit", "aria-label": "Fallback model " + (k + 1) }),
      el("button", { class: "btn ghost small", type: "button", text: "Up", "data-fb": "up", disabled: k === 0, "aria-label": "Move " + id + " up" }),
      el("button", { class: "btn ghost small", type: "button", text: "Down", "data-fb": "down", disabled: k === fallbacks.length - 1, "aria-label": "Move " + id + " down" }),
      el("button", { class: "btn ghost small", type: "button", text: "Test", "data-fb": "test", "aria-label": "Test " + id }),
      el("button", { class: "btn ghost small danger", type: "button", text: "Remove", "data-fb": "del", "aria-label": "Remove " + id }))));
    if (!fallbacks.length) els.fblist.append(el("span", { class: "hint", text: "None. Only the main model is used." }));
    els.fbadd.disabled = els.fbnew.disabled = fallbacks.length >= 10;
    els.fbmode.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === fbMode)));
    els.fbhint.textContent = FB_HINT[fbMode];
  };
  // Returns an error text, or "" when id can go in the list (at index k, or appended).
  const fbProblem = (id, k = -1) => {
    if (!id) return "Type a model ID.";
    if (/[,\r\n]/.test(id)) return "Model IDs cannot contain commas.";
    if (id === els.model.value.trim()) return id + " is already the main model.";
    if (fallbacks.some((other, j) => other === id && j !== k)) return id + " is already in the list.";
    if (k < 0 && fallbacks.length >= 10) return "At most 10 fallback models.";
    return "";
  };
  const apply = (config) => {
    setConfig(config);
    els.now.textContent = config.llm_ready ? "Using " + config.provider + " / " + config.model : "Not set up";
    els.provider.value = config.provider || "openai";
    els.base.value = config.base_url || "";
    els.model.value = config.model || "";
    els.key.value = "";
    els.key.placeholder = config.has_key ? "saved · ••••" + (config.key_hint || "") : "paste your key";
    els.basefield.classList.toggle("secondary", els.provider.value !== "custom");
    fallbacks = [...(config.fallback_models || [])];
    fbMode = config.fallback_mode === "auto" ? "auto" : "manual";
    drawFallbacks();
  };
  apply(CONFIG);
  for (const name of Object.keys(CONFIG.providers || {})) {
    if (![...els.provider.options].some((o) => o.value === name)) els.provider.insertBefore(el("option", { value: name, text: name }), els.provider.lastElementChild);
  }
  els.provider.value = CONFIG.provider || "openai";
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
    const preset = (CONFIG.providers || {})[els.provider.value];
    if (preset) { els.base.value = preset.base_url || ""; els.model.value = preset.model || ""; }
    els.basefield.classList.toggle("secondary", els.provider.value !== "custom");
    // Fallbacks share the provider and key, so another provider's model IDs would not work.
    if (fallbacks.length) { fallbacks = []; drawFallbacks(); say(els.msg, null, "Fallback list cleared for the new provider."); }
  });
  ctx.on(els.toggle, "click", () => {
    const show = els.key.type === "password";
    els.key.type = show ? "text" : "password";
    els.toggle.textContent = show ? "Hide" : "Show";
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
      const data = await send("/api/settings/test", "Testing...");
      say(els.msg, data.ok, data.message || (data.ok ? "Works." : "Test failed."));
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  ctx.on(els.form, "submit", async (event) => {
    event.preventDefault();
    try {
      apply(await send("/api/settings", "Saving..."));
      say(els.msg, true, "Saved.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });

  let branding = {};
  els.outdir.value = CONFIG.output_dir || "";
  const saveOut = async (value) => {
    els.outsave.disabled = true;
    say(els.outmsg, null, "Saving...");
    try {
      const data = await ctx.api("/api/settings/output", { method: "POST", json: { output_dir: value } });
      const dir = data && typeof data.output_dir === "string" ? data.output_dir : value;
      CONFIG = { ...CONFIG, output_dir: dir };
      els.outdir.value = dir;
      say(els.outmsg, true, dir ? "Renders are copied to " + dir + "." : "Renders stay in the project folder only.");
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
  const fillBranding = brandingEditor(els.branding, ctx, {
    data: () => branding,
    save: async (change) => (branding = await api("/api/branding", { method: "PUT", json: change })),
    readonly: () => false,
    imageUrl: () => "/media/branding/watermark?global=1",
  });
  try { branding = await ctx.api("/api/branding"); } catch (error) { if (ctx.alive) say(els.msg, false, "Branding: " + error.message); }
  if (ctx.alive) fillBranding();

  const PRESET = { nvenc: "preset p4", qsv: "preset medium", amf: "quality balanced" };
  let gpu = null;
  const drawGpu = () => {
    const list = (gpu && gpu.gpus) || [];
    els.gpuname.textContent = list.length ? list.map((g) => (g.vendor && !g.name.toUpperCase().startsWith(g.vendor.toUpperCase()) ? g.vendor.toUpperCase() + " " : "") + g.name).join(", ") : "No GPU found - using CPU";
    const hw = gpu && gpu.active && isHwEnc(gpu.active.h264) ? gpu.active.h264 : "";
    els.gpuon.disabled = !hw;
    els.gpuon.checked = !!(hw && gpu.enabled);
    els.gpusub.textContent = hw ? "Encoder: " + hw + " · " + PRESET[hw.split("_").pop()] : "No working hardware encoder";
    const enc = encoderFor(gpu, "h264");
    els.gpuencname.textContent = enc.name;
    els.gpuenc.classList.toggle("on", enc.gpu);
  };
  const loadGpu = async (path, init) => {
    els.gpudetect.disabled = true;
    els.gpudetect.classList.add("busy");
    if (init) say(els.gpumsg, null, "Detecting GPU...");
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
};

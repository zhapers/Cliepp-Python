"use strict";
// clipx UI core: API, view context (cleanup), jobs poller, config.

const $ = (selector, root = document) => root.querySelector(selector);
const KIND = { import: "Import", analyze: "Analyze", track: "Face track", translate: "Translate", render: "Render", model: "Model download" };
const DEFAULT_STYLE = {
  font: "Arial Black", size: 88, color: "#FFFFFF", active_color: "#FFD700", outline_color: "#101418",
  outline: 7, shadow: 2, bold: true, uppercase: false, x: 0.5, position: 0.78, max_words: 3, animation: "pop", words: {},
};
const OUT_SIZE = { "9:16": [1080, 1920], "1:1": [1080, 1080], "16:9": [1920, 1080] };
const outSize = (fmt) => OUT_SIZE[fmt] || [1080, 1920];

// Mirrors reframe._branding_graph: width min(W,H)*scale, fit inside the frame, left=(W-w)*x, top=(H-h)*y.
function wmBox(W, H, wm, aspect) {
  let w = Math.max(1, Math.round(Math.min(W, H) * wm.scale));
  let h = w / aspect;
  if (h > H) { h = H; w = H * aspect; }
  return { w, h, left: (W - w) * wm.x, top: (H - h) * wm.y };
}
// k = preview px per output px.
function placeWm(img, k, W, H, wm) {
  if (!img.naturalWidth || !k) return;
  const b = wmBox(W, H, wm, img.naturalWidth / img.naturalHeight);
  img.style.left = b.left * k + "px";
  img.style.top = b.top * k + "px";
  img.style.width = b.w * k + "px";
  img.style.height = b.h * k + "px";
  img.style.opacity = wm.opacity;
  const box = img.nextElementSibling;
  if (box && box.classList.contains("wm-box")) box.style.cssText = "left:" + img.style.left + ";top:" + img.style.top + ";width:" + img.style.width + ";height:" + img.style.height;
}
// Snap guides, shown only while dragging. Targets are normalized to the host box. Grid mode picks the lines.
const GRIDS = { off: [], thirds: [0, 1 / 3, 0.5, 2 / 3, 1], center: [0, 0.5, 1], fine: [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] };
const SNAP_PX = 6, SNAP_REL = 10; // catch / release (hysteresis)
const store = {
  get(key, fallback) { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};
// Editor toolbar toggle; Alt still skips snapping per drag.
let snapOn = store.get("clipx.snap", "1") === "1";
let gridMode = GRIDS[store.get("clipx.grid", "thirds")] ? store.get("clipx.grid", "thirds") : "thirds";
let SNAP_AT = GRIDS[gridMode];
function setGridMode(mode) { if (!GRIDS[mode]) return; gridMode = mode; SNAP_AT = GRIDS[mode]; store.set("clipx.grid", mode); }
// points: candidate normalized positions on one axis (edges, centre); px: host size; hold: line held last move.
// Returns shift d and hit line index.
function snapAxis(points, px, off, hold = -1) {
  let best = { d: 0, hit: -1 };
  if (off || !snapOn || !px) return best;
  for (const p of points) {
    for (let k = 0; k < SNAP_AT.length; k++) {
      const d = SNAP_AT[k] - p;
      if (Math.abs(d) * px <= (k === hold ? SNAP_REL : SNAP_PX) && (best.hit < 0 || Math.abs(d) < Math.abs(best.d))) best = { d, hit: k };
    }
  }
  return best;
}
function snapGrid(host) {
  const node = el("div", { class: "snap", hidden: true, "aria-hidden": "true" });
  const lines = { x: [], y: [] };
  let built = null;
  const build = () => {
    if (built === SNAP_AT) return;
    built = SNAP_AT;
    node.replaceChildren();
    lines.x = []; lines.y = [];
    for (const axis of ["x", "y"]) {
      SNAP_AT.forEach((v, k) => {
        const line = el("i", { class: "snap-" + axis + (v === 0.5 ? " mid" : v === 0 || v === 1 ? " edge" : "") });
        line.style[axis === "x" ? "left" : "top"] = v * 100 + "%";
        lines[axis].push(line);
        node.append(line);
      });
    }
  };
  host.append(node);
  let pinned = false;
  return {
    hold: { x: -1, y: -1 },
    show(on) { if (on || pinned) build(); node.hidden = !(on || pinned) || !SNAP_AT.length; node.classList.toggle("pin", pinned && !on); this.hold.x = this.hold.y = -1; if (!on) this.mark(-1, -1); },
    // Keep the lines visible (faint) outside drags; rebuilds for the current grid mode.
    pin(on) { pinned = on; built = null; this.show(false); },
    mark(hx, hy) {
      this.hold.x = hx; this.hold.y = hy;
      lines.x.forEach((line, k) => line.classList.toggle("on", k === hx));
      lines.y.forEach((line, k) => line.classList.toggle("on", k === hy));
    },
  };
}

// Snap a normalized rect in a pw x ph host. how: "move" (shift so an edge or centre hits a line),
// {l,r,t,b} (only those edges move), or null (no snap). Returns a new rect, clamped to the host.
function snapRect(rect, how, pw, ph, off, grid) {
  let { x, y, w, h } = rect;
  let hx = -1, hy = -1;
  if (how === "move") {
    const sx = snapAxis([x, x + w / 2, x + w], pw, off, grid ? grid.hold.x : -1), sy = snapAxis([y, y + h / 2, y + h], ph, off, grid ? grid.hold.y : -1);
    x += sx.d; y += sy.d; hx = sx.hit; hy = sy.hit;
  } else if (how) {
    const edge = (pos, px, apply, hold) => { const s = snapAxis([pos], px, off, hold); if (s.hit >= 0 && apply(s.d)) return s.hit; return -1; };
    const minW = 0.05;
    const gx = grid ? grid.hold.x : -1, gy = grid ? grid.hold.y : -1;
    if (how.r) hx = edge(x + w, pw, (d) => (w + d >= minW ? (w += d, true) : false), gx);
    if (how.l) hx = edge(x, pw, (d) => (w - d >= minW ? (x += d, w -= d, true) : false), gx);
    if (how.b) hy = edge(y + h, ph, (d) => (h + d >= minW ? (h += d, true) : false), gy);
    if (how.t) hy = edge(y, ph, (d) => (h - d >= minW ? (y += d, h -= d, true) : false), gy);
  }
  if (grid) grid.mark(hx, hy);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  w = Math.min(1, Math.round(w * 1000) / 1000);
  h = Math.min(1, Math.round(h * 1000) / 1000);
  x = Math.max(0, Math.min(r3(1 - w), r3(x)));
  y = Math.max(0, Math.min(r3(1 - h), r3(y)));
  return { x, y, w, h };
}

// pointermove batched to one call per frame (last event wins). Pointerup/cancel flush first, so the end
// position is never dropped. html.dragging kills transitions while a drag moves things.
function rafMove(ctx, target, fn) {
  let last = null, raf = 0;
  const run = () => { raf = 0; const event = last; last = null; if (event) fn(event); };
  ctx.on(target, "pointermove", (event) => {
    if (!event.buttons) return;
    last = event;
    if (!raf) { raf = requestAnimationFrame(run); document.documentElement.classList.add("dragging"); }
  });
  const flush = () => { if (raf) { cancelAnimationFrame(raf); run(); } document.documentElement.classList.remove("dragging"); };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(target, type, flush, { capture: true });
  ctx.defer(() => { if (raf) cancelAnimationFrame(raf); raf = 0; last = null; document.documentElement.classList.remove("dragging"); });
}

// Drag a placed watermark. geo() -> { k, W, H, wm }; onMove({x, y}) while dragging; onDone() once on release.
// grid (optional snapGrid on the same frame): snaps the logo edges/centre; Alt turns snapping off.
function wmDrag(ctx, img, geo, onMove, onDone, grid) {
  let drag = null;
  ctx.on(img, "pointerdown", (event) => {
    if (!img.naturalWidth) return;
    event.preventDefault();
    event.stopPropagation();
    const { k, W, H, wm } = geo();
    const b = wmBox(W, H, wm, img.naturalWidth / img.naturalHeight);
    img.setPointerCapture(event.pointerId);
    drag = { cx: event.clientX, cy: event.clientY, x: wm.x, y: wm.y, rx: (W - b.w) * k, ry: (H - b.h) * k, fw: W * k, fh: H * k, bw: b.w / W, bh: b.h / H };
    if (grid) grid.show(true);
  });
  rafMove(ctx, img, (event) => {
    if (!drag) return;
    const d = drag;
    const fit = (v) => Math.max(0, Math.min(1, Math.round(v * 1000) / 1000));
    let x = d.rx > 0 ? d.x + (event.clientX - d.cx) / d.rx : d.x;
    let y = d.ry > 0 ? d.y + (event.clientY - d.cy) / d.ry : d.y;
    let hx = -1, hy = -1;
    if (grid) {
      // left edge in frame units = x * (1 - bw)
      const sx = d.rx > 0 ? snapAxis([x * (1 - d.bw), x * (1 - d.bw) + d.bw / 2, x * (1 - d.bw) + d.bw], d.fw, event.altKey) : { d: 0, hit: -1 };
      const sy = d.ry > 0 ? snapAxis([y * (1 - d.bh), y * (1 - d.bh) + d.bh / 2, y * (1 - d.bh) + d.bh], d.fh, event.altKey) : { d: 0, hit: -1 };
      if (sx.hit >= 0) { x += sx.d / (1 - d.bw); hx = sx.hit; }
      if (sy.hit >= 0) { y += sy.d / (1 - d.bh); hy = sy.hit; }
      grid.mark(hx, hy);
    }
    onMove({ x: d.rx > 0 ? fit(x) : d.x, y: d.ry > 0 ? fit(y) : d.y });
  });
  const end = () => { if (!drag) return; drag = null; if (grid) grid.show(false); onDone(); };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(img, type, end);
}

// 8 aspect-locked resize handles in a .wm-box placed right after img (placeWm keeps it on the logo).
// geo() as wmDrag; onSize({x, y, scale}) while dragging; onDone() once on release. Anchor = opposite edge/corner.
const FH = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
function fhNodes() { return FH.map((h) => el("i", { class: "fh", "data-fh": h })); }
function wmResize(ctx, img, geo, onSize, onDone) {
  const box = el("div", { class: "wm-box", "aria-hidden": "true" }, ...fhNodes());
  img.after(box);
  let drag = null;
  ctx.on(box, "pointerdown", (event) => {
    const h = event.target.dataset && event.target.dataset.fh;
    if (!h || !img.naturalWidth || img.classList.contains("locked")) return;
    event.preventDefault();
    event.stopPropagation();
    const { k, W, H, wm } = geo();
    if (!k) return;
    const a = img.naturalWidth / img.naturalHeight;
    const b = wmBox(W, H, wm, a);
    box.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, cx: event.clientX, cy: event.clientY, k, W, H, a, b, hx: h.includes("e") ? 1 : h.includes("w") ? -1 : 0, hy: h.includes("s") ? 1 : h.includes("n") ? -1 : 0 };
  });
  rafMove(ctx, box, (event) => {
    const d = drag;
    if (!d || event.pointerId !== d.id) return;
    const dx = (event.clientX - d.cx) / d.k, dy = (event.clientY - d.cy) / d.k;
    const ex = d.hx * dx, ey = d.hy * dy * d.a;
    const dw = !d.hy ? ex : !d.hx ? ey : Math.abs(ex) > Math.abs(ey) ? ex : ey;
    const base = Math.min(d.W, d.H);
    const scale = Math.max(0.03, Math.min(1, (d.b.w + dw) / base));
    const n = wmBox(d.W, d.H, { x: 0, y: 0, scale }, d.a);
    const ax = d.hx > 0 ? d.b.left : d.hx < 0 ? d.b.left + d.b.w - n.w : d.b.left + (d.b.w - n.w) / 2;
    const ay = d.hy > 0 ? d.b.top : d.hy < 0 ? d.b.top + d.b.h - n.h : d.b.top + (d.b.h - n.h) / 2;
    const fit = (v) => Math.max(0, Math.min(1, v));
    onSize({ x: d.W - n.w > 0 ? fit(ax / (d.W - n.w)) : 0.5, y: d.H - n.h > 0 ? fit(ay / (d.H - n.h)) : 0.5, scale });
  });
  const end = (event) => {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    if (box.hasPointerCapture(drag.id)) box.releasePointerCapture(drag.id);
    drag = null;
    onDone();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(box, type, end);
  return box;
}

// Numeric field bound to a range input: drag to scrub (Shift fine, Ctrl coarse), click to type,
// Enter/blur commits, Esc cancels, arrows step. Writes the range and dispatches "input" on it.
// opts: { unit, scale (display = value * scale), digits }. Returns sync() for programmatic range.value sets.
function numScrub(ctx, range, opts = {}) {
  const scale = opts.scale || 1, unit = opts.unit || "";
  const step = Number(range.step) || 1;
  const digits = opts.digits ?? Math.max(0, Math.min(3, -Math.floor(Math.log10(step * scale) + 1e-9)));
  const input = el("input", { class: "num", type: "text", inputMode: "decimal", spellcheck: false, autocomplete: "off",
    "aria-label": (range.getAttribute("aria-label") || (range.labels && range.labels[0] ? range.labels[0].textContent.trim() : "Value")) + (unit ? " (" + unit.trim() + ")" : "") });
  const wrap = el("span", { class: "num-wrap" }, input, unit ? el("span", { class: "num-u", text: unit }) : "");
  const row = el("span", { class: "rng" });
  range.replaceWith(row);
  row.append(range, wrap);
  const lo = () => Number(range.min || 0), hi = () => Number(range.max || 100);
  const clampV = (v) => {
    const s = Number(range.step) || 1, min = lo();
    const q = Math.round((Math.min(hi(), Math.max(min, v)) - min) / s) * s + min;
    return Math.min(hi(), Math.max(min, Number(q.toFixed(6))));
  };
  const show = () => { input.value = (Number(range.value) * scale).toFixed(digits); };
  const set = (v) => {
    const next = clampV(v);
    if (next === Number(range.value)) { show(); return; }
    range.value = next;
    show();
    range.dispatchEvent(new Event("input", { bubbles: true }));
  };
  let scrub = null, typing = false;
  ctx.on(range, "input", () => { if (!typing) show(); });
  ctx.on(input, "pointerdown", (event) => {
    if (typing || range.disabled || event.button !== 0) return;
    event.preventDefault();
    input.setPointerCapture(event.pointerId);
    scrub = { id: event.pointerId, x: event.clientX, v: Number(range.value), moved: false };
  });
  ctx.on(input, "pointermove", (event) => {
    if (!scrub || event.pointerId !== scrub.id) return;
    const dx = event.clientX - scrub.x;
    if (!scrub.moved && Math.abs(dx) < 3) return;
    scrub.moved = true;
    // full range across ~200px; Shift x0.1, Ctrl x10
    const per = (hi() - lo()) / 200 * (event.shiftKey ? 0.1 : event.ctrlKey ? 10 : 1);
    set(scrub.v + dx * per);
  });
  const stop = (event) => {
    if (!scrub || (event.pointerId !== undefined && event.pointerId !== scrub.id)) return;
    const click = !scrub.moved;
    if (input.hasPointerCapture(scrub.id)) input.releasePointerCapture(scrub.id);
    scrub = null;
    if (click && event.type === "pointerup" && !range.disabled) { typing = true; input.classList.add("typing"); input.focus(); input.select(); }
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(input, type, stop);
  const commit = () => {
    if (!typing) return;
    typing = false;
    input.classList.remove("typing");
    const v = parseFloat(input.value.replace(",", "."));
    if (Number.isFinite(v)) set(v / scale); else show();
  };
  ctx.on(input, "focus", () => { if (!scrub) { typing = true; input.classList.add("typing"); } });
  ctx.on(input, "blur", commit);
  ctx.on(input, "keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); commit(); input.blur(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); typing = false; input.classList.remove("typing"); show(); input.blur(); }
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const s = (Number(range.step) || 1) * (event.shiftKey ? 0.1 : event.ctrlKey ? 10 : 1);
      typing = false;
      set(Number(range.value) + (event.key === "ArrowUp" ? s : -s));
      typing = true;
    }
  });
  const sync = () => { input.disabled = range.disabled; if (!typing) show(); };
  // Programmatic .value / .disabled sets don't fire events; poll-free sync via property hook.
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  Object.defineProperty(range, "value", { configurable: true, get() { return proto.get.call(this); }, set(v) { proto.set.call(this, v); sync(); } });
  const dis = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "disabled");
  Object.defineProperty(range, "disabled", { configurable: true, get() { return dis.get.call(this); }, set(v) { dis.set.call(this, v); input.disabled = Boolean(v); } });
  ctx.defer(() => { delete range.value; delete range.disabled; });
  sync();
  return sync;
}
// numScrub on every range under root. units: key (data-el / data-s / data-h / data-b / id) -> opts; 0..1 ranges default to %.
function scrubAll(ctx, root, units = {}) {
  root.querySelectorAll('input[type="range"]').forEach((range) => {
    if (range.parentNode.classList.contains("rng")) return;
    const d = range.dataset, key = d.el || d.s || d.h || d.b || range.id;
    // The scrub field shows the value now; hide the old read-only readout next to the label or after the range.
    const label = range.labels && range.labels[0];
    const old = label && label.querySelector(".opt");
    if (old) old.hidden = true;
    if (range.nextElementSibling && range.nextElementSibling.tagName === "B") range.nextElementSibling.hidden = true;
    numScrub(ctx, range, units[key] || (Number(range.max) <= 1 ? { unit: "%", scale: 100 } : {}));
  });
}

// Hook overlay. Mirrors captions.write_ass Hook style: font size*H/1920, bold, centred on (W/2, y*H), wrap inside 7% side margins,
// box = BorderStyle 3 (padding = size*0.08), outline = black stroke size*0.08, none = 2px shadow in box colour.
const HOOK_DEFAULT = { enabled: false, duration: 3, font: "Arial", size: 84, color: "#FFFFFF", box: "#000000", box_opacity: 0.75, shape: "box", y: 0.22 };
function rgba(hex, alpha) {
  const n = parseInt(String(hex).slice(1), 16) || 0;
  return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
}
// libass Fontsize = ascent + descent; CSS font-size = em. k converts one to the other, cached per font.
const fontK = new Map();
let fontCanvas = null;
function fontScale(font) {
  if (fontK.has(font)) return fontK.get(font);
  let k = 1;
  try {
    fontCanvas = fontCanvas || document.createElement("canvas").getContext("2d");
    fontCanvas.font = '100px "' + font + '"';
    const m = fontCanvas.measureText("H");
    const h = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    if (h > 0) k = 100 / h;
  } catch {}
  // Only cache once the face is loaded, or a fallback font's metrics would stick.
  if (!document.fonts || document.fonts.check('100px "' + font + '"')) fontK.set(font, k);
  return k;
}
// px = preview px per 1920-base px (frameH / 1920).
function paintHook(node, hook, text, px) {
  const s = { ...HOOK_DEFAULT, ...hook };
  const size = s.size * px, o = size * 0.08, back = rgba(s.box, s.box_opacity);
  const span = node.firstElementChild || node.appendChild(document.createElement("span"));
  span.textContent = text;
  node.style.top = s.y * 100 + "%";
  node.style.fontFamily = '"' + s.font + '", "Arial Black", sans-serif';
  node.style.fontSize = size * fontScale(s.font) + "px";
  node.style.maxWidth = s.shape === "box" ? "calc(86% + " + 2 * o + "px)" : "";
  node.style.color = s.color;
  span.style.background = s.shape === "box" ? back : "none";
  span.style.padding = s.shape === "box" ? o + "px" : "0";
  span.style.webkitTextStroke = s.shape === "outline" ? 2 * o + "px #000" : "0";
  span.style.textShadow = s.shape === "none" ? 2 * px + "px " + 2 * px + "px 0 " + back : "none";
}

// 429 = backend already running its max of hook requests.
const aiError = (error) => error.status === 429 ? "AI busy, try again in a moment" : error.message;
// "" unless the job's LLM answer came from a model other than the configured main one.
function fallbackNote(job) {
  const used = job.model || (job.result && job.result.model) || "";
  return used && CONFIG.model && used !== CONFIG.model ? "Answered by " + used + " (fallback)" : "";
}

function detailText(detail) {
  if (!detail) return "";
  if (Array.isArray(detail)) return detail.map((item) => item.msg || String(item)).join("; ");
  return String(detail);
}

async function api(path, { method = "GET", json, form, signal } = {}) {
  const init = { method, signal };
  if (json !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(json);
  } else if (form) {
    init.body = form;
  }
  const response = await fetch(path, init);
  let data = null;
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const error = new Error(detailText(data && data.detail) || "request failed (" + response.status + ")");
    error.status = response.status;
    throw error;
  }
  return data;
}

// One per mounted view. dispose() removes every listener, aborts fetches and runs deferred cleanups.
function context() {
  const controller = new AbortController();
  const cleanups = [];
  return {
    signal: controller.signal,
    get alive() { return !controller.signal.aborted; },
    on(target, type, fn, options = {}) { target.addEventListener(type, fn, { ...options, signal: controller.signal }); },
    defer(fn) {
      if (controller.signal.aborted) { try { fn(); } catch (error) { console.error(error); } return; }
      cleanups.push(fn);
    },
    api(path, options = {}) { return api(path, { ...options, signal: controller.signal }); },
    dispose() {
      controller.abort();
      const results = cleanups.splice(0).reverse().map((fn) => {
        try { return fn(); } catch (error) { console.error(error); return undefined; }
      });
      return Promise.allSettled(results);
    },
  };
}

// Keyed debounce. flush() runs pending saves now (used on teardown so edits are never dropped).
function debouncer(ms = 400) {
  const pending = new Map();
  const run = (key) => {
    const item = pending.get(key);
    if (!item) return undefined;
    clearTimeout(item.timer);
    pending.delete(key);
    return item.fn();
  };
  return {
    call(key, fn) {
      const item = pending.get(key);
      if (item) clearTimeout(item.timer);
      pending.set(key, { fn, timer: setTimeout(() => run(key), ms) });
    },
    flush() { return Promise.all([...pending.keys()].map(run)); },
  };
}

function template(id) {
  const root = document.getElementById(id).content.firstElementChild.cloneNode(true);
  const els = {};
  root.querySelectorAll("[data-el]").forEach((node) => { els[node.dataset.el] = node; });
  return { root, els };
}

function killMedia(root) {
  root.querySelectorAll("video, audio").forEach((media) => {
    media.pause();
    media.removeAttribute("src");
    media.load();
  });
}

function say(el, ok, text) {
  el.className = "msg" + (ok === true ? " ok" : ok === false ? " bad" : "");
  el.textContent = text || "";
}

// Clipboard API first; pywebview/older engines may refuse it, so fall back to a hidden textarea + execCommand.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const area = el("textarea", { value: text, readOnly: true });
  area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  area.remove();
  return ok;
}

function clock(seconds, precise = false) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  const secs = precise ? rest.toFixed(1).padStart(4, "0") : String(Math.floor(rest)).padStart(2, "0");
  return minutes + ":" + secs;
}

function parseTime(text) {
  const value = String(text).trim();
  if (!value) return NaN;
  const parts = value.split(":");
  if (parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return NaN;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("data-") || key.startsWith("aria-") || key === "role" || key === "for" || key === "list") node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children);
  return node;
}

// toast
let toastTimer = 0;
function toast(text, ok = false) {
  const box = $("#toast");
  clearTimeout(toastTimer);
  box.replaceChildren(el("div", { class: ok ? "panel pad msg ok" : "err-box", text }));
  toastTimer = setTimeout(() => box.replaceChildren(), 6000);
}
$("#toast").addEventListener("click", () => { clearTimeout(toastTimer); $("#toast").replaceChildren(); });

// The window must never navigate to a dropped file.
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

// config
let CONFIG = { formats: ["9:16", "1:1", "16:9"], fonts: [], desktop: false, providers: {}, llm_ready: false };
function setConfig(config) {
  CONFIG = config;
  const chip = $("#model-chip");
  chip.textContent = config.llm_ready ? config.provider + " / " + (config.model || "no model") : "No AI model set";
  chip.classList.toggle("bad", !config.llm_ready);
}
const configReady = api("/api/config").then(setConfig).catch(() => {
  $("#model-chip").textContent = "Server offline";
  $("#model-chip").classList.add("bad");
});

// jobs: polls only while something is active, then stops.
const Jobs = {
  live: new Map(),
  nodes: new Map(),
  subs: new Set(),
  timer: 0,
  delay: 1000,
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit(job) { for (const fn of this.subs) { try { fn(job); } catch (error) { console.error(error); } } },
  forProject(pid) { return [...this.live.values()].find((job) => job.project_id === pid) || null; },
  add(job) {
    this.live.set(job.id, job);
    this.emit(job);
    this.draw();
    this.schedule();
  },
  // timer: 0 idle, -1 tick in flight (blocks schedule), >0 pending timeout.
  schedule() {
    if (!this.timer && this.live.size) this.timer = setTimeout(() => this.tick(), this.delay);
  },
  async tick() {
    this.timer = -1;
    const known = new Set(this.live.keys());
    try {
      const active = await api("/api/jobs?active=1");
      this.delay = 1000;
      const ids = new Set(active.map((job) => job.id));
      for (const job of active) { this.live.set(job.id, job); this.emit(job); }
      for (const id of known) {
        if (ids.has(id) || !this.live.has(id)) continue;
        let job;
        try { job = await api("/api/jobs/" + id); } catch {
          job = { ...this.live.get(id), status: "error", error: "Job lost" };
        }
        if (job.status === "queued" || job.status === "running") { this.live.set(id, job); this.emit(job); continue; }
        this.live.delete(id);
        this.finished(job);
      }
    } catch {
      this.delay = Math.min(10000, this.delay * 2);
    }
    this.draw();
    this.timer = 0;
    this.schedule();
  },
  finished(job) {
    this.emit(job);
    const name = KIND[job.kind] || "Job";
    if (job.status === "error") toast(name + " failed: " + (job.error || "unknown error"));
    else if (job.status === "done" && fallbackNote(job)) toast(name + " finished. " + fallbackNote(job) + ".", true);
    this.announce(name + (job.status === "error" ? " failed" : job.status === "cancelled" ? " cancelled" : " finished"));
  },
  announce(text) { $("#jobs-live").textContent = text; },
  draw() {
    const box = $("#jobs");
    for (const [id, node] of this.nodes) {
      if (!this.live.has(id)) { node.remove(); this.nodes.delete(id); }
    }
    for (const job of this.live.values()) {
      let node = this.nodes.get(job.id);
      if (!node) {
        node = el("div", { class: "job" },
          el("div", { class: "job-top" }, el("span", { class: "job-kind" }),
            el("button", { class: "btn ghost small", type: "button", text: "Cancel", "data-cancel": job.id, "aria-label": "Cancel " + (KIND[job.kind] || "job") })),
          el("div", { class: "job-msg" }),
          el("div", { class: "job-note", hidden: true }),
          el("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": (KIND[job.kind] || "Job") + " progress" }, el("i")));
        this.nodes.set(job.id, node);
        box.append(node);
      }
      const pct = Math.round((job.progress || 0) * 100);
      const stage = job.status === "queued" ? "queued" : job.stage || "working";
      node.querySelector(".job-kind").textContent = (KIND[job.kind] || job.kind) + " " + pct + "%";
      node.querySelector(".job-msg").textContent = job.message || stage;
      node.querySelector(".job-msg").title = job.message || "";
      node.querySelector(".progress i").style.width = pct + "%";
      node.querySelector(".progress").setAttribute("aria-valuenow", pct);
      const note = node.querySelector(".job-note");
      note.textContent = fallbackNote(job);
      note.hidden = !note.textContent;
      if (node.dataset.stage !== stage) {
        node.dataset.stage = stage;
        this.announce((KIND[job.kind] || "Job") + ": " + stage);
      }
    }
    const wrap = $("#jobs-title");
    wrap.hidden = !this.live.size;
    if (wrap.hidden) {
      wrap.querySelector("[data-menu]").setAttribute("aria-expanded", "false");
      wrap.querySelector(".jobs-pop").hidden = true;
    }
    $("#jobs-n").textContent = this.live.size;
  },
  async run(path, json) {
    const { job } = await api(path, { method: "POST", json });
    this.add(job);
    return job;
  },
};

$("#jobs").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-cancel]");
  if (!button) return;
  button.disabled = true;
  button.textContent = "Stopping";
  try { await api("/api/jobs/" + button.dataset.cancel + "/cancel", { method: "POST" }); } catch (error) { toast(error.message); }
});

const VIEWS = {};

// Top bar. The mounted view may put its title block, actions and menu commands here; ctx.defer puts it back.
const Header = {
  cmds: {},
  set(page) { $("#tb-page").textContent = page; },
  use(ctx, { mid, acts, cmds = {} }) {
    if (mid) { $("#tb-page").hidden = true; $("#tb-mid").append(mid); }
    if (acts) $("#tb-acts").append(acts);
    this.cmds = cmds;
    this.draw();
    ctx.defer(() => {
      if (mid) mid.remove();
      if (acts) acts.remove();
      $("#tb-page").hidden = false;
      this.cmds = {};
      this.draw();
    });
  },
  // Menu entries exist only while a view registers their command.
  draw() {
    const menus = $("#menus");
    menus.querySelectorAll("[data-cmd]").forEach((node) => { node.hidden = !this.cmds[node.dataset.cmd]; });
    menus.querySelectorAll("hr[data-for]").forEach((node) => { node.hidden = !this.cmds[node.dataset.for]; });
    menus.querySelectorAll(".menu[data-for]").forEach((node) => { node.hidden = !node.querySelector("[data-cmd]:not([hidden])"); });
  },
  check(cmd, on) { const node = $("#menus [data-cmd=" + cmd + "]"); if (node) node.setAttribute("aria-checked", String(on)); },
};

// Thumbnails that already 404'd; never request them again this session.
const deadThumbs = new Set();
function thumbImg(url, props = {}) {
  const img = el("img", { alt: "", loading: "lazy", decoding: "async", ...props });
  if (deadThumbs.has(url)) { img.hidden = true; return img; }
  img.addEventListener("error", () => { deadThumbs.add(url); img.hidden = true; }, { once: true });
  img.src = url;
  return img;
}

// Native file/folder dialog. Returns the path, "" when cancelled; throws (status 404) when there is no desktop dialog.
async function pickPath(ctx, kind) {
  const data = await ctx.api("/api/dialog/open", { method: "POST", json: { kind } });
  return (data && data.path) || "";
}

// Whisper languages: code, English name, native name in Latin script.
const LANGS = ("af Afrikaans Afrikaans|am Amharic Amarigna|ar Arabic Al-arabiyya|as Assamese Asamiya|az Azerbaijani Azerbaycan|ba Bashkir Bashqort|"
  + "be Belarusian Bielaruskaja|bg Bulgarian Balgarski|bn Bengali Bangla|bo Tibetan Bodskad|br Breton Brezhoneg|bs Bosnian Bosanski|ca Catalan Catala|"
  + "cs Czech Cestina|cy Welsh Cymraeg|da Danish Dansk|de German Deutsch|el Greek Ellinika|en English English|es Spanish Espanol|et Estonian Eesti|"
  + "eu Basque Euskara|fa Persian Farsi|fi Finnish Suomi|fo Faroese Foroyskt|fr French Francais|gl Galician Galego|gu Gujarati Gujarati|ha Hausa Hausa|"
  + "haw Hawaiian Olelo_Hawaii|he Hebrew Ivrit|hi Hindi Hindi|hr Croatian Hrvatski|ht Haitian_Creole Kreyol_ayisyen|hu Hungarian Magyar|hy Armenian Hayeren|"
  + "id Indonesian Bahasa_Indonesia|is Icelandic Islenska|it Italian Italiano|ja Japanese Nihongo|jw Javanese Basa_Jawa|ka Georgian Kartuli|kk Kazakh Qazaqsha|"
  + "km Khmer Khmae|kn Kannada Kannada|ko Korean Hangugeo|la Latin Latina|lb Luxembourgish Letzebuergesch|ln Lingala Lingala|lo Lao Lao|lt Lithuanian Lietuviu|"
  + "lv Latvian Latviesu|mg Malagasy Malagasy|mi Maori Te_Reo_Maori|mk Macedonian Makedonski|ml Malayalam Malayalam|mn Mongolian Mongol|mr Marathi Marathi|"
  + "ms Malay Bahasa_Melayu|mt Maltese Malti|my Burmese Myanma|ne Nepali Nepali|nl Dutch Nederlands|nn Norwegian_Nynorsk Nynorsk|no Norwegian Norsk|"
  + "oc Occitan Occitan|pa Punjabi Panjabi|pl Polish Polski|ps Pashto Pashto|pt Portuguese Portugues|ro Romanian Romana|ru Russian Russkij|sa Sanskrit Samskrtam|"
  + "sd Sindhi Sindhi|si Sinhala Sinhala|sk Slovak Slovencina|sl Slovenian Slovenscina|sn Shona ChiShona|so Somali Soomaali|sq Albanian Shqip|sr Serbian Srpski|"
  + "su Sundanese Basa_Sunda|sv Swedish Svenska|sw Swahili Kiswahili|ta Tamil Tamil|te Telugu Telugu|tg Tajik Tojiki|th Thai Phasa_Thai|tk Turkmen Turkmence|"
  + "tl Tagalog Tagalog|tr Turkish Turkce|tt Tatar Tatarca|uk Ukrainian Ukrainska|ur Urdu Urdu|uz Uzbek Ozbekcha|vi Vietnamese Tieng_Viet|yi Yiddish Yidish|"
  + "yo Yoruba Yoruba|yue Cantonese Gwongdungwaa|zh Chinese Zhongwen").split("|").map((row) => {
  const [code, name, native] = row.split(" ");
  return { code, name: name.replace(/_/g, " "), native: native.replace(/_/g, " ") };
});

// Searchable language combobox over a hidden input or select (kept as the value source; "change" is dispatched on it).
// opts: { mode: "code" | "name", project: () => [codes] (group "In this project"), empty: label for "" (omit = not allowed),
//   onPick(lang) -> false to keep the old value (caller handles it, e.g. starts a translate job) }.
// Returns refresh() to redraw the button after the source value changes in code.
function langPicker(ctx, source, opts = {}) {
  const mode = opts.mode || "code";
  const uid = "lp-" + Math.random().toString(36).slice(2, 8);
  const btn = el("button", { class: "lp-btn input", type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": uid + "-l" });
  if (source.id) { const label = document.querySelector('label[for="' + source.id + '"]'); if (label) { label.htmlFor = uid + "-b"; } }
  btn.id = uid + "-b";
  const search = el("input", { class: "input lp-q", type: "text", placeholder: "Search languages", spellcheck: false, autocomplete: "off",
    role: "combobox", "aria-expanded": "true", "aria-controls": uid + "-l", "aria-autocomplete": "list", "aria-label": "Search languages" });
  const list = el("div", { class: "lp-list", role: "listbox", id: uid + "-l", "aria-label": "Languages" });
  const pop = el("div", { class: "lp-pop", hidden: true }, search, list);
  const wrap = el("div", { class: "lp" + (opts.compact ? " compact" : "") }, btn, pop);
  source.after(wrap);
  source.hidden = true;
  const find = (v) => LANGS.find((l) => mode === "code" ? l.code === v : l.name.toLowerCase() === String(v).toLowerCase());
  const valueOf = (l) => mode === "code" ? l.code : l.name;
  const draw = () => {
    const v = source.value, l = v ? find(v) : null;
    btn.replaceChildren(el("span", { class: "lp-v", text: v ? (l ? l.name : v) : (opts.empty || opts.placeholder || "Original") }),
      v && (l ? l.code : mode === "code") ? el("span", { class: "lp-c", text: l ? l.code : v }) : "");
    btn.insertAdjacentHTML("beforeend", icon("chevron-down"));
    btn.title = v ? (l ? l.name + " (" + l.code + ")" : v) : (opts.empty || opts.placeholder || "Original");
  };
  let items = [], active = -1;
  const option = (l, inProject) => {
    const v = l ? valueOf(l) : "";
    const node = el("div", { class: "lp-o", role: "option", id: uid + "-" + items.length, "aria-selected": String(v === source.value) },
      el("span", { class: "lp-n", text: l ? l.name : opts.empty }), l && l.native !== l.name ? el("span", { class: "lp-nat", text: l.native }) : "",
      l ? el("span", { class: "lp-c", text: l.code }) : "");
    node.dataset.v = v;
    if (inProject) node.dataset.p = "1";
    items.push(node);
    return node;
  };
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    const hit = (l) => !q || l.code.startsWith(q) || l.name.toLowerCase().includes(q) || l.native.toLowerCase().includes(q);
    const mine = (opts.project ? opts.project() : []).filter(Boolean);
    const known = mine.map((c) => LANGS.find((l) => l.code === c) || { code: c, name: c, native: c });
    items = [];
    const groups = [];
    const head = (text) => el("div", { class: "lp-g", role: "presentation", text });
    const own = known.filter(hit);
    if (opts.empty && !q) groups.push(option(null, true));
    if (own.length) groups.push(head("In this project"), ...own.map((l) => option(l, true)));
    const rest = LANGS.filter((l) => hit(l) && !mine.includes(l.code));
    if (rest.length) groups.push(head("All languages"), ...rest.map((l) => option(l, false)));
    if (!items.length) groups.push(el("div", { class: "lp-none", text: "No language matches" }));
    list.replaceChildren(...groups);
    const sel = items.findIndex((n) => n.getAttribute("aria-selected") === "true");
    move(q ? 0 : Math.max(0, sel));
  };
  const move = (i) => {
    if (active >= 0 && items[active]) items[active].classList.remove("on");
    active = items.length ? (i + items.length) % items.length : -1;
    const node = items[active];
    if (!node) { search.removeAttribute("aria-activedescendant"); return; }
    node.classList.add("on");
    search.setAttribute("aria-activedescendant", node.id);
    node.scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    if (!pop.hidden) return;
    pop.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    search.value = "";
    fill();
    search.focus();
  };
  const close = (refocus) => {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (refocus) btn.focus();
  };
  const pick = (node) => {
    if (!node) return;
    const v = node.dataset.v;
    close(true);
    if (v === source.value) return;
    if (opts.onPick && opts.onPick(v, node.dataset.p === "1") === false) return;
    if (source.tagName === "SELECT" && ![...source.options].some((o) => o.value === v)) source.append(el("option", { value: v, text: v }));
    source.value = v;
    draw();
    source.dispatchEvent(new Event("change", { bubbles: true }));
  };
  ctx.on(btn, "click", () => (pop.hidden ? open() : close(false)));
  ctx.on(btn, "keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); }
    else if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) { open(); search.value = event.key; fill(); event.preventDefault(); event.stopPropagation(); }
  });
  ctx.on(search, "input", fill);
  ctx.on(search, "keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key];
    if (step) { event.preventDefault(); move(active + step); }
    else if (event.key === "Home" && !search.value) { event.preventDefault(); move(0); }
    else if (event.key === "End" && !search.value) { event.preventDefault(); move(-1); }
    else if (event.key === "Enter") { event.preventDefault(); pick(items[active]); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "Tab") close(false);
  });
  ctx.on(list, "pointerdown", (event) => event.preventDefault());
  ctx.on(list, "click", (event) => pick(event.target.closest(".lp-o")));
  ctx.on(list, "pointermove", (event) => {
    const node = event.target.closest(".lp-o");
    if (node && items[active] !== node) move(items.indexOf(node));
  });
  ctx.on(document, "pointerdown", (event) => { if (!wrap.contains(event.target)) close(false); });
  ctx.on(search, "blur", () => setTimeout(() => { if (!wrap.contains(document.activeElement)) close(false); }));
  draw();
  return draw;
}

// Installed system fonts (GET /api/fonts reads them fresh). Falls back to CONFIG.fonts when the endpoint fails.
let fontList = null;
async function systemFonts(fresh = false) {
  if (fresh || !fontList) {
    try {
      const data = await api("/api/fonts");
      if (data && Array.isArray(data.fonts) && data.fonts.length) fontList = data.fonts;
    } catch {}
  }
  return fontList || (CONFIG.fonts && CONFIG.fonts.length ? CONFIG.fonts : [DEFAULT_STYLE.font]);
}
// Wraps select with a Refresh button; current() is the value to keep selected (kept even if no longer installed).
// Returns the wrapper (already swapped in when select had a parent).
// Bootstrap Icons (MIT) sprite lives in index.html; this references one symbol.
function icon(name) { return '<svg class="bi" aria-hidden="true"><use href="#bi-' + name + '"/></svg>'; }
// What render will use for codec given GET /api/gpu data; vp9/prores are always CPU (contract 2c).
const CPU_ENC = { h264: "libx264", h265: "libx265", vp9: "libvpx-vp9", prores4444: "prores_ks" };
const isHwEnc = (name) => typeof name === "string" && /_(nvenc|qsv|amf)$/.test(name);
function encoderFor(gpu, codec) {
  const hw = gpu && gpu.enabled && (codec === "h264" || codec === "h265") && gpu.active ? gpu.active[codec] : "";
  return isHwEnc(hw) ? { name: hw, gpu: true } : { name: CPU_ENC[codec] || codec, gpu: false };
}
function fontPicker(ctx, select, current) {
  const button = el("button", { class: "btn small font-ref", type: "button", title: "Reload installed fonts", "aria-label": "Refresh font list" });
  button.innerHTML = icon("arrow-clockwise");
  const wrap = el("div", { class: "font-row" });
  if (select.parentNode) select.replaceWith(wrap);
  wrap.append(select, button);
  const load = async (fresh) => {
    const fonts = await systemFonts(fresh);
    if (!ctx.alive) return fonts;
    const keep = current() || select.value;
    const list = keep && !fonts.includes(keep) ? [keep, ...fonts] : fonts;
    select.replaceChildren(...list.map((f) => el("option", { value: f, text: f })));
    if (keep) select.value = keep;
    return fonts;
  };
  ctx.on(button, "click", async () => {
    button.disabled = true;
    const n = (await load(true)).length;
    if (ctx.alive) { button.disabled = false; button.title = n + " fonts installed. Click to reload."; }
  });
  load(false);
  return wrap;
}

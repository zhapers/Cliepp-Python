"use strict";

function cutoutBox(values) {
  const keys = ["x", "y", "w", "h"], box = {};
  for (const key of keys) {
    if (String(values[key] ?? "").trim() === "" || !Number.isFinite(Number(values[key]))) throw new Error("Isi angka pada setiap kolom area.");
    box[key] = Number(values[key]);
  }
  if (box.x < 0 || box.y < 0 || box.w < .05 || box.h < .05 || box.x + box.w > 1 || box.y + box.h > 1)
    throw new Error("Area harus di dalam bingkai; lebar dan tinggi minimal 0,05.");
  return box;
}
// Editor: source preview cropped to the output format, live DOM captions, style / words / crop / timing.

const WORD_CHUNK = 300;

function captionStyle(value = {}) {
  return { ...value, max_words: value.max_words ?? 3, phrase_gap: value.phrase_gap ?? 0.7, case: value.case ?? (value.uppercase ? "upper" : "as") };
}
function captionCase(text, mode) {
  if (mode === "lower") return text.toLowerCase();
  if (mode === "upper") return text.toUpperCase();
  if (mode !== "title" || !text) return text;
  const first = [...text][0], code = first.codePointAt(0), upper = [...first.toUpperCase()];
  const title = { "\u01c4": "\u01c5", "\u01c7": "\u01c8", "\u01ca": "\u01cb", "\u01f1": "\u01f2",
    "\u0149": "\u02bcN", "\u1fb2": "\u1fba\u0345", "\u1fb3": "\u1fbc", "\u1fb4": "\u0386\u0345", "\u1fb7": "\u0391\u0342\u0345",
    "\u1fc2": "\u1fca\u0345", "\u1fc3": "\u1fcc", "\u1fc4": "\u0389\u0345", "\u1fc7": "\u0397\u0342\u0345",
    "\u1ff2": "\u1ffa\u0345", "\u1ff3": "\u1ffc", "\u1ff4": "\u038f\u0345", "\u1ff7": "\u03a9\u0342\u0345" };
  // Unicode titlecase differs from uppercase for digraphs, Georgian and Greek iota subscripts.
  const head = code >= 0x10d0 && code <= 0x10ff || /\p{Lt}/u.test(first) ? first
    : code >= 0x1f80 && code <= 0x1faf ? String.fromCodePoint(code | 8)
    : title[first] || title[upper.join("")] || upper[0] + upper.slice(1).join("").toLowerCase();
  return head + text.toLowerCase().slice(first.toLowerCase().length);
}
function selectionStyle(overrides, ids, change) {
  const all = { ...overrides };
  for (const id of ids) {
    const next = { ...(all[id] || {}), ...change };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if (Object.keys(next).length) all[id] = next; else delete all[id];
  }
  return all;
}
function chunkWords(words, maxWords, overrides = {}, gap = 0.7) {
  const chunks = [];
  let current = [];
  let limit = maxWords;
  for (const word of words) {
    const wordLimit = Math.trunc(overrides[word.i]?.max_words ?? maxWords);
    const prev = current[current.length - 1];
    if (current.length && (wordLimit !== limit || current.length >= limit || word.s - prev.e > gap || word.e - current[0].s > 2.6 ||
      word.sp !== prev.sp || word.br || word.run !== prev.run)) {
      chunks.push(current);
      current = [];
    }
    limit = wordLimit;
    current.push(word);
  }
  if (current.length) chunks.push(current);
  return chunks;
}

// Mirrors captions.caption_events: one event per spoken word, times relative to the clip.
function captionEvents(words, start, end, maxWords, overrides = {}, gap = 0.7) {
  const length = end - start;
  const local = [];
  for (const word of words) {
    if (word.e <= start || word.s >= end || !String(word.w).trim()) continue;
    const s = Math.max(0, word.s - start);
    local.push({ s, e: Math.max(s + 0.05, Math.min(length, word.e - start)), w: String(word.w).trim(), i: word.i,
      ...Object.fromEntries(["sp", "br", "run", "occ"].filter((k) => k in word).map((k) => [k, word[k]])) });
  }
  local.sort((a, b) => a.s - b.s);
  const events = [];
  let previous = 0;
  const chunks = chunkWords(local, maxWords, overrides, gap);
  chunks.forEach((chunk, k) => {
    const nextStart = k + 1 < chunks.length ? chunks[k + 1][0].s : Infinity;
    chunk.forEach((word, index) => {
      const s = Math.max(word.s, previous);
      const e = Math.min(index + 1 < chunk.length ? chunk[index + 1].s : Math.min(word.e + 0.22, Math.max(word.e, nextStart)), length);
      if (e <= s) return;
      events.push({ s, e, chunk, index });
      previous = e;
    });
  });
  return events;
}
// Mirrors captions.build_ass with tracks: chunk all remapped words (muted speakers included, so breaks match),
// then per chunk: skip a speaker without a live text track, events from caption_events(chunk), end clipped to the
// next chunk start, layer 50 - rank, track colour. Times are output seconds.
function timelineCaptionEvents(words, tracks, length, maxWords, overrides = {}, gap = 0.7, occurrences = {}) {
  const texts = tracks.filter((t) => t.type === "text"), events = [];
  const chunks = chunkWords(words, maxWords, overrides, gap);
  chunks.forEach((chunk, k) => {
    const entry = occurrences[chunk[0].occ], sp = chunk[0].sp ?? 1, rank = texts.findIndex((t) => entry?.track_id ? t.id === entry.track_id : t.speaker === sp);
    if (rank < 0 || texts[rank].muted) return;
    const delta = entry ? entry.start - chunk[0].s : 0;
    const shifted = entry ? chunk.map((w) => ({ ...w, s: w.s + delta, e: w.e + delta })) : chunk;
    const generated = captionEvents(shifted, 0, length, maxWords, overrides, gap);
    for (const ev of generated) {
      if (entry) { ev.s = Math.max(entry.start, ev.s); ev.e = Math.min(entry.end, ev.e); }
      else if (k + 1 < chunks.length) ev.e = Math.min(ev.e, Math.max(ev.s, chunks[k + 1][0].s));
      ev.layer = 50 - rank;
      ev.color = entry?.style?.color || texts[rank].color || null;
      ev.sp = texts[rank].speaker;
      ev.track_id = texts[rank].id;
      ev.occ = chunk[0].occ;
      ev.visual = entry?.style || {};
    }
    const live = generated.filter((ev) => ev.e > ev.s);
    if (entry && live.length) live[live.length - 1].e = entry.end;
    events.push(...live);
  });
  return events;
}

function cropAt(frames, t) {
  if (!frames.length) return 0.5;
  if (t <= frames[0][0]) return frames[0][1];
  for (let k = 1; k < frames.length; k++) {
    const [t1, x1] = frames[k];
    if (t <= t1) {
      const [t0, x0] = frames[k - 1];
      return t1 === t0 ? x1 : x0 + ((x1 - x0) * (t - t0)) / (t1 - t0);
    }
  }
  return frames[frames.length - 1][1];
}

// y is fraction of available vertical travel, scale is cover zoom (1..4).
function cropStateAt(frames, t, y = .5, zoom = 1, out = {}) {
  let a = frames[0], b = a, f = 0;
  if (a) {
    for (let i = 1; i < frames.length && t > a[0]; i++) {
      b = frames[i];
      if (t <= b[0]) { f = (t - a[0]) / (b[0] - a[0]); break; }
      a = b;
    }
    out.x = a[1] + ((b?.[1] ?? a[1]) - a[1]) * f;
    out.y = (a[2] ?? y) + ((b?.[2] ?? y) - (a[2] ?? y)) * f;
    out.scale = (a[3] ?? zoom) + ((b?.[3] ?? zoom) - (a[3] ?? zoom)) * f;
  } else { out.x = .5; out.y = y; out.scale = zoom; }
  return out;
}
function cropKeyIndex(frames, t) {
  let nearest = -1, gap = .015;
  frames.forEach(([at], i) => { const distance = Math.abs(at - t); if (distance <= gap) { nearest = i; gap = distance; } });
  return nearest;
}
function cropKeyEdit(frames, t, state) {
  const next = frames.map((k) => [...k]), i = cropKeyIndex(next, t);
  const key = [i < 0 ? t : next[i][0], state.x, state.y, state.scale];
  if (i < 0) { if (next.length >= 80) throw new Error("Maximum 80 crop keyframes. Remove one first."); next.push(key); }
  else next[i] = key;
  return next.sort((a, b) => a[0] - b[0]);
}
function cropWindow(sw, sh, W, H, state, out = {}) {
  const s = Math.max(W / sw, H / sh) * state.scale;
  const SW = Math.ceil(sw * s / 2) * 2, SH = Math.ceil(sh * s / 2) * 2;
  out.w = W / SW; out.h = H / SH;
  out.x = Math.floor(Math.max(0, Math.min(SW - W, state.x * SW - W / 2)) / 2) * 2 / SW;
  out.y = Math.floor((SH - H) * state.y / 2) * 2 / SH;
  return out;
}
function cropResize(rect, dir, dx, dy, aspect, minWidth) {
  const west = dir.includes("w"), north = dir.includes("n");
  const ax = west ? rect.x + rect.w : rect.x, ay = north ? rect.y + rect.h : rect.y;
  const delta = Math.abs(dx) >= Math.abs(dy * aspect) ? dx * (west ? -1 : 1) : dy * aspect * (north ? -1 : 1);
  const max = Math.min(west ? ax : 1 - ax, (north ? ay : 1 - ay) * aspect);
  const w = Math.max(Math.min(minWidth, max), Math.min(max, rect.w + delta)), h = w / aspect;
  return { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
}

// Safe-area mocks, editor only, never rendered. Units are the 1080x1920 viewBox.
// zones: [x, y, w, h] covered by the app UI. items:
//   ["t", x, y, size, text, {b, a, fill}]  text (a = text-anchor)
//   ["i", x, y, size, icon, {r, fill}]     ICONS path centred on x,y (r = rotate deg)
//   ["c", x, y, r, {fill}]                 circle
//   ["r", x, y, w, h, rx]                  rounded rect
//   ["u", x1, y, x2]                       underline
const ICONS = {
  search: "M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.5 15.5L20 20",
  heart: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z",
  comment: "M4 5h16v11H9l-5 4z",
  bookmark: "M7 4h10v16l-5-4-5 4z",
  share: "M13 5l7 7-7 7v-4c-5 0-8 1.5-10 5 1-6 4-9 10-10z",
  like: "M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2 3l-1 3h6a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7",
  remix: "M4 8h13l-3-3M20 16H7l3 3",
  send: "M21 3L3 10l7 3 3 7zM10 13L21 3",
  more: "M12 5v.01M12 12v.01M12 19v.01",
  dots: "M5 12h.01M12 12h.01M19 12h.01",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z",
  note: "M9 18V6l10-2v12M9 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0zM19 16a2 2 0 1 1-4 0a2 2 0 1 1 4 0z",
  signal: "M4 19v-2M9 19v-5M14 19v-8M19 19V8",
  wifi: "M3 10a13 13 0 0 1 18 0M6.5 13.5a8 8 0 0 1 11 0M10 17a3 3 0 0 1 4 0",
  battery: "M3 8h15v8H3zM21 11v2M5.5 10.5h8v3h-8z",
};
const STATUS = [["t", 80, 72, 36, "9:41", { b: 1 }], ["i", 905, 60, 40, "signal"], ["i", 958, 60, 40, "wifi"], ["i", 1015, 60, 46, "battery"]];
const guideAct = (y, icon, label, opts) => [["i", 990, y, 72, icon, opts], ["t", 990, y + 72, 30, label, { a: "middle", b: 1 }]];
const GUIDES = {
  tiktok: {
    name: "TikTok",
    zones: [[0, 0, 1080, 200], [925, 850, 155, 940], [0, 1520, 1080, 400]],
    items: [...STATUS,
      ["t", 330, 158, 38, "Explore", { a: "middle" }], ["t", 540, 158, 38, "Following", { a: "middle" }],
      ["t", 760, 158, 40, "Untukmu", { a: "middle", b: 1 }], ["u", 715, 182, 805], ["i", 1010, 146, 54, "search"],
      ["c", 990, 900, 46], ["c", 990, 948, 16, { fill: "#fff" }], ["t", 990, 958, 30, "+", { a: "middle", b: 1, fill: "#000" }],
      ...guideAct(1060, "heart", "2.8M"), ...guideAct(1200, "comment", "2.8M"), ...guideAct(1340, "bookmark", "2.8M"), ...guideAct(1480, "share", "2.8M"),
      ["c", 990, 1690, 44, { fill: "rgba(30,30,30,.85)" }], ["c", 990, 1690, 15, { fill: "rgba(255,255,255,.6)" }],
      ["t", 40, 1590, 40, "Namamu", { b: 1 }], ["t", 40, 1650, 34, "Deskripsi video tampil di sini"],
      ["t", 40, 1708, 32, "Lihat asli", { b: 1 }]],
  },
  shorts: {
    name: "YouTube Shorts",
    zones: [[0, 0, 1080, 210], [920, 930, 160, 870], [0, 1580, 1080, 340]],
    items: [...STATUS, ["i", 925, 150, 54, "search"], ["i", 1020, 150, 54, "more"],
      ...guideAct(1000, "like", "2.8M"), ...guideAct(1140, "like", "Dislike", { r: 180 }), ...guideAct(1280, "comment", "2.8M"),
      ...guideAct(1420, "share", "2.8M"), ...guideAct(1560, "remix", "2.8M"), ["r", 955, 1690, 70, 70, 14],
      ["c", 72, 1652, 34], ["t", 122, 1664, 36, "@namamu", { b: 1 }], ["t", 40, 1740, 34, "Deskripsi video tampil di sini"]],
  },
  reels: {
    name: "Instagram Reels",
    zones: [[0, 0, 1080, 210], [920, 1030, 160, 740], [0, 1550, 1080, 370]],
    items: [...STATUS, ["i", 60, 150, 54, "search"], ["i", 1020, 150, 56, "camera"],
      ...guideAct(1100, "heart", "2.8M"), ...guideAct(1240, "comment", "2.8M"), ...guideAct(1380, "send", "2.8M"),
      ["i", 990, 1530, 72, "dots"], ["r", 955, 1620, 70, 70, 14],
      ["c", 72, 1612, 34], ["t", 122, 1624, 36, "@namamu", { b: 1 }], ["t", 40, 1700, 34, "Deskripsi video tampil di sini"],
      ["i", 58, 1770, 40, "note"], ["t", 92, 1782, 32, "Nama musik"]],
  },
};
// v10 frame templates. dst(a) gets the output aspect W/H and returns boxes relative to the output frame;
// tall (< 1) and wide/square variants. float panes sit on top and take no gap.
const lrect = (x, y, w, h) => ({ x, y, w, h });
const LAYOUTS = {
  stack3: { name: "Tumpuk 3", gap: 12, src: [lrect(0, 0, 1 / 3, 1), lrect(1 / 3, 0, 1 / 3, 1), lrect(2 / 3, 0, 1 / 3, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, 1 / 3), lrect(0, 1 / 3, 1, 1 / 3), lrect(0, 2 / 3, 1, 1 / 3)] : [lrect(0, 0, 1 / 3, 1), lrect(1 / 3, 0, 1 / 3, 1), lrect(2 / 3, 0, 1 / 3, 1)] },
  grid4: { name: "Kisi 4", gap: 8, src: [lrect(0, 0, .5, .5), lrect(.5, 0, .5, .5), lrect(0, .5, .5, .5), lrect(.5, .5, .5, .5)],
    dst: () => [lrect(0, 0, .5, .5), lrect(.5, 0, .5, .5), lrect(0, .5, .5, .5), lrect(.5, .5, .5, .5)] },
  sidebyside_broll: { name: "B-roll", full: "Duo + B-roll", gap: 8, src: [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1), lrect(0, 0, 1, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, .5, .45), lrect(.5, 0, .5, .45), lrect(0, .45, 1, .55)] : [lrect(0, 0, .4, .5), lrect(0, .5, .4, .5), lrect(.4, 0, .6, 1)] },
  pip: { name: "PiP", full: "Gambar dalam gambar", radius: 24, border: 4, float: [1], src: [lrect(0, 0, 1, 1), lrect(.7, 0, .3, .3)],
    dst: (a) => { const w = a < 1 ? .42 : .3, h = w * a * 9 / 16; return [lrect(0, 0, 1, 1), lrect(1 - w - .04, .04 * a, w, h)]; } },
  cam_bubble: { name: "Balon", full: "Balon kamera", border: 6, float: [1], circle: [1], src: [lrect(0, 0, 1, 1), lrect(.7, 0, .3, .5)],
    dst: (a) => { const w = a < 1 ? .34 : .2; return [lrect(0, 0, 1, 1), lrect(.05, .05 * a, w, w * a)]; } },
  framed_card: { name: "Bingkai", full: "Gambar berbingkai", bg: "blur", radius: 40, src: [lrect(0, 0, 1, 1)],
    dst: (a) => [a < 1 ? lrect(.06, .28, .88, .44) : lrect(.12, .08, .76, .84)] },
  letterbox_title: { name: "Bilah judul", full: "Bingkai dengan bilah judul", bg: "black", src: [lrect(0, 0, 1, 1)],
    dst: (a) => [a < 1 ? lrect(0, .3, 1, .4) : lrect(0, .14, 1, .72)] },
  split_gap: { name: "Dua panel", full: "Panel terpisah", bg: "color", gap: 24, radius: 28, src: [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, .5), lrect(0, .5, 1, .5)] : [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)] },
  kenburns: { name: "Ken Burns", motion: "zoom_in", src: [lrect(0, 0, 1, 1)], dst: () => [lrect(0, 0, 1, 1)] },
  duo_face: { name: "Dua wajah", gap: 6, src: [lrect(.05, .1, .4, .8), lrect(.55, .1, .4, .8)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, .5), lrect(0, .5, 1, .5)] : [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)] },
  gamer_bubble: { name: "Gamer Balon", full: "Gameplay penuh + kamera bulat", border: 4, border_color: "#F5C451", float: [1], circle: [1],
    src: [lrect(0, 0, 1, 1), lrect(.7, 0, .3, .3)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, 1), lrect(.62, .06, .33, .19)] : [lrect(0, 0, 1, 1), lrect(.72, .06, .22, .22 * a)] },
  podcast_cards: { name: "Kartu Podcast", bg: "blur_dark", radius: 32, src: [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)],
    dst: (a) => a < 1 ? [lrect(.05, .06, .9, .4), lrect(.05, .5, .9, .4)] : [lrect(.04, .1, .44, .8), lrect(.52, .1, .44, .8)] },
  music_vinyl: { name: "Promo Musik", bg: "blur_dark", radius: 44, motion: "pulse", src: [lrect(.18, 0, .64, 1)],
    dst: (a) => [a < 1 ? lrect(.09, .11, .82, .46) : lrect(.25, .08, .5, .84)] },
  cinema_letterbox: { name: "Letterbox", full: "Sinema Letterbox", bg: "black", src: [lrect(0, 0, 1, 1)],
    dst: (a) => [a < 1 ? lrect(0, .28, 1, .44) : lrect(0, .1, 1, .8)] },
};
// Box inside 0..1, min .05, 3 decimals; sizes floor so x + w never passes 1.
const lclamp = (r) => {
  const w = Math.floor(Math.max(0.05, Math.min(1, r.w)) * 1000) / 1000, h = Math.floor(Math.max(0.05, Math.min(1, r.h)) * 1000) / 1000;
  const fit = (v, s) => Math.max(0, Math.min(Math.round((1 - s) * 1000) / 1000, Math.round(v * 1000) / 1000));
  return { x: fit(r.x, w), y: fit(r.y, h), w, h };
};
// Gap (px at 1080 wide) as a uniform gutter: full on outer edges, half on shared ones. Floating panes keep their box.
function layDst(id, gap, W, H) {
  const t = LAYOUTS[id], gx = gap / 1080, gy = gx * W / H;
  return t.dst(W / H).map((d, i) => {
    if ((t.float || []).includes(i)) return lclamp(d);
    const r = d.x + d.w, b = d.y + d.h;
    const l = d.x + (d.x < 0.001 ? gx : gx / 2), tp = d.y + (d.y < 0.001 ? gy : gy / 2);
    const rr = r - (r > 0.999 ? gx : gx / 2), bb = b - (b > 0.999 ? gy : gy / 2);
    return lclamp({ x: l, y: tp, w: rr - l, h: bb - tp });
  });
}
function layFrom(id, W, H) {
  const t = LAYOUTS[id], gap = t.gap || 0, dst = layDst(id, gap, W, H);
  return {
    template: id, bg: t.bg || "blur", color: t.color || "#101014", gap, radius: t.radius || 0, border: t.border || 0, border_color: t.border_color || "#ffffff", motion: t.motion || "none",
    panes: t.src.map((s, i) => ({ src: lclamp(s), dst: dst[i], shape: (t.circle || []).includes(i) ? "circle" : "rect", label: "ABCD"[i] })),
  };
}
const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}
function guideSvg(layout, zones) {
  const ink = { stroke: "#fff", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" };
  const grad = (id, a, b) => svgEl("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 },
    svgEl("stop", { offset: 0, "stop-color": "#000", "stop-opacity": a }), svgEl("stop", { offset: 1, "stop-color": "#000", "stop-opacity": b }));
  const out = [
    svgEl("defs", {}, grad("clipx-gt", 0.45, 0), grad("clipx-gb", 0, 0.55)),
    svgEl("rect", { x: 0, y: 0, width: 1080, height: 320, fill: "url(#clipx-gt)" }),
    svgEl("rect", { x: 0, y: 1380, width: 1080, height: 540, fill: "url(#clipx-gb)" }),
  ];
  if (zones) for (const [x, y, width, height] of layout.zones) out.push(svgEl("rect", { x, y, width, height, class: "zone" }));
  for (const [kind, ...a] of layout.items) {
    if (kind === "t") {
      const o = a[4] || {};
      out.push(svgEl("text", { x: a[0], y: a[1], "font-size": a[2], "font-weight": o.b ? 700 : 500, "text-anchor": o.a || "start", fill: o.fill || "#fff" }, a[3]));
    } else if (kind === "i") {
      const [x, y, s, icon, o = {}] = a;
      const t = "translate(" + (x - s / 2) + " " + (y - s / 2) + ") scale(" + s / 24 + ")" + (o.r ? " rotate(" + o.r + " 12 12)" : "");
      out.push(svgEl("path", { ...ink, d: ICONS[icon], transform: t, "stroke-width": icon === "more" || icon === "dots" ? 3 : 2, fill: o.fill || "none" }));
    } else if (kind === "c") {
      out.push(svgEl("circle", { cx: a[0], cy: a[1], r: a[2], fill: (a[3] || {}).fill || "rgba(255,255,255,.22)", stroke: "#fff", "stroke-width": 3 }));
    } else if (kind === "r") {
      out.push(svgEl("rect", { x: a[0], y: a[1], width: a[2], height: a[3], rx: a[4], fill: "rgba(255,255,255,.22)", stroke: "#fff", "stroke-width": 3 }));
    } else if (kind === "u") {
      out.push(svgEl("line", { x1: a[0], y1: a[1], x2: a[2], y2: a[1], stroke: "#fff", "stroke-width": 5, "stroke-linecap": "round" }));
    }
  }
  return out;
}

// <pure> (also eval'd by the node self-check; keep free of DOM / closure state)
// Mirrors reframe.transform_box. Math.floor on purpose: Math.round differs from Python on half-way cases.
function transformBox(sw, sh, ow, oh, t) {
  const cover = Math.max(ow / sw, oh / sh);
  const w = Math.max(2, Math.floor((sw * cover * t.scale) / 2 + 0.5) * 2), h = Math.max(2, Math.floor((sh * cover * t.scale) / 2 + 0.5) * 2);
  return [Math.floor(t.x * ow - w / 2 + 0.5), Math.floor(t.y * oh - h / 2 + 0.5), w, h];
}
// Output time (clip-relative, cuts removed) of absolute source time t; and back. cuts: sorted [a, b] in absolute source seconds.
// A time equal to a cut start maps back to the cut end (same output instant).
function srcToOut(cuts, t, start = 0) {
  let removed = 0;
  for (const [a, b] of cuts) { if (t <= a) break; removed += Math.min(t, b) - a; }
  return t - start - removed;
}
function outToSrc(cuts, o, start = 0) {
  let t = start + o;
  for (const [a, b] of cuts) { if (t < a) break; t += b - a; }
  return t;
}
function addCut(cuts, a, b) {
  const out = [];
  for (const c of cuts) { if (c[1] < a || c[0] > b) out.push(c); else { a = Math.min(a, c[0]); b = Math.max(b, c[1]); } }
  out.push([a, b]);
  return out.sort((x, y) => x[0] - y[0]);
}
// Same rules as the backend; "" when valid.
function cutsErr(cuts, start, end) {
  if (cuts.length > 50) return "Maksimal 50 potongan.";
  let prev = start, kept = end - start;
  for (const [a, b] of cuts) {
    if (!(b - a >= 0.1 - 1e-9)) return "Durasi tiap potongan minimal 0,1 detik.";
    if (a < prev - 1e-9 || b > end + 1e-9) return "Potongan harus dalam klip dan tidak bertumpuk.";
    prev = b;
    kept -= b - a;
  }
  return kept >= 1 - 1e-9 ? "" : "Sisakan minimal 1 detik dari klip.";
}
const FILLER_TOKENS = ["eh", "ehm", "em", "eee", "emm", "hmm", "uh", "um", "anu", "apa ya", "gitu loh"];
// ponytail: timed tokens only; add acoustic silence detection when transcript gaps prove insufficient.
function suggestCuts(words, start, end, cuts = []) {
  const list = words.filter((word) => word.e > start && word.s < end).map((word) => ({ ...word,
    s: Math.max(start, word.s), e: Math.min(end, word.e),
    token: String(word.w).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().replace(/\s+/g, " ")
  })).sort((a, b) => a.s - b.s);
  const candidates = [];
  for (let i = 0; i < list.length; i++) {
    const word = list[i], next = list[i + 1];
    if (next && next.s - word.e > 1.2 + 1e-9) candidates.push([word.e, next.s]);
    if (FILLER_TOKENS.includes(word.token)) candidates.push([word.s, word.e]);
    if (next && next.s - word.e <= 0.5 && FILLER_TOKENS.includes(word.token + " " + next.token)) candidates.push([word.s, next.e]);
  }
  const merged = [];
  for (const [a, b] of candidates.sort((x, y) => x[0] - y[0])) {
    const previous = merged[merged.length - 1];
    if (previous && a - previous[1] < 0.15 - 1e-9) previous[1] = Math.max(previous[1], b);
    else merged.push([a, b]);
  }
  // Subtract after merging so a suggestion never restores or bridges an existing cut.
  return merged.flatMap(([a, b]) => {
    let parts = [[a, b]];
    for (const [x, y] of cuts) parts = parts.flatMap(([s, e]) => x >= e || y <= s ? [[s, e]] : [[s, Math.min(e, x)], [Math.max(s, y), e]].filter(([l, r]) => r > l));
    return parts.filter(([s, e]) => e - s >= 0.1 - 1e-9);
  });
}
// Shift that moves the nearest of points onto a target within tol; 0 when none is close enough.
function snapT(points, targets, tol) {
  let best = 0, gap = tol;
  for (const p of points) for (const t of targets) if (Math.abs(t - p) <= gap) { gap = Math.abs(t - p); best = t - p; }
  return best;
}
function timelineSnap(points, targets, tol, off = false) {
  if (off) return { delta: 0, hit: null };
  let delta = 0, hit = null, gap = tol;
  for (const p of points) for (const t of targets) if (Math.abs(t - p) <= gap) { gap = Math.abs(t - p); delta = t - p; hit = t; }
  return { delta, hit };
}
function timelineZoom(zoom, next, scroll, anchor, width, max) {
  next = Math.max(1, Math.min(max, next));
  return { zoom: next, scroll: Math.max(0, Math.min(width * (next - 1), (scroll + anchor) / zoom * next - anchor)) };
}
function clipSegments(clip) {
  const pts = [...new Set([clip.start, clip.end, ...(clip.splits || []), ...clip.cuts.flat()])].filter((p) => p >= clip.start && p <= clip.end).sort((a, b) => a - b);
  return pts.slice(1).map((b, i) => ({ a: pts[i], b, cut: clip.cuts.findIndex(([x, y]) => x <= pts[i] + 1e-6 && y >= b - 1e-6) })).filter((s) => s.b - s.a > 1e-6);
}
function volumeGain(keys, t) {
  if (!keys.length || t < keys[0].t || t > keys[keys.length - 1].t) return 1;
  const i = keys.findIndex((k) => k.t >= t);
  if (!i || keys[i].t === t) return keys[i].gain;
  const a = keys[i - 1], b = keys[i];
  return a.gain + (b.gain - a.gain) * (t - a.t) / (b.t - a.t);
}
function trimPart(clip, part, edge, at) {
  const old = edge === "l" ? part.a : part.b, cuts = clip.cuts.map((c) => [...c]), splits = [...clip.splits];
  const ci = cuts.findIndex((c) => Math.abs(c[edge === "l" ? 1 : 0] - old) < 1e-6);
  const si = splits.indexOf(old), pts = [clip.start, ...splits, ...cuts.flat(), clip.end].sort((a, b) => a - b);
  const lo = edge === "l" ? (ci >= 0 ? cuts[ci][0] : [...pts].reverse().find((t) => t < old) ?? old) : part.a + .1;
  const hi = edge === "r" ? (ci >= 0 ? cuts[ci][1] : pts.find((t) => t > old) ?? old) : part.b - .1;
  at = Math.round(Math.max(lo + (si >= 0 && ci < 0 && edge === "l" ? .1 : 0), Math.min(hi - (si >= 0 && ci < 0 && edge === "r" ? .1 : 0), at)) * 1000) / 1000;
  if (ci >= 0) {
    cuts[ci][edge === "l" ? 1 : 0] = at;
    if (cuts[ci][1] - cuts[ci][0] < .1) cuts.splice(ci, 1);
    if (si >= 0) splits.splice(si, 1);
  } else if (si >= 0) splits[si] = at;
  else if (Math.abs(at - old) >= .1) cuts.push(edge === "l" ? [old, at] : [at, old]);
  cuts.sort((a, b) => a[0] - b[0]); splits.sort((a, b) => a - b);
  return { cuts, splits, at };
}
function splitLayer(layer, at, leftId, rightId) {
  if (at - layer.start < .1 - 1e-9 || layer.end - at < .1 - 1e-9) return null;
  return [{ ...layer, id: leftId, end: at }, { ...layer, id: rightId, start: at,
    ...(layer.kind === "video" ? { src_in: (layer.src_in || 0) + at - layer.start } : {}) }];
}
function trimLayer(layer, edge, at, kept) {
  const minStart = layer.kind === "video" ? Math.max(0, layer.start - (layer.src_in || 0)) : 0;
  const maxStart = layer.kind === "video" ? Math.min(layer.end - .1, layer.start + 86400 - (layer.src_in || 0)) : layer.end - .1;
  const start = edge === "l" ? Math.max(minStart, Math.min(maxStart, at)) : layer.start;
  const end = edge === "r" ? Math.max(layer.start + .1, Math.min(kept, at)) : layer.end;
  return { ...layer, start, end, ...(layer.kind === "video" ? { src_in: (layer.src_in || 0) + start - layer.start } : {}) };
}
function canvasPosition(value, delta, pixels, off = false) {
  const next = Math.max(0, Math.min(1, value + delta / Math.max(1, pixels)));
  const snapped = !off && Math.abs(next - .5) * pixels <= 6;
  return { value: snapped ? .5 : Math.round(next * 1000) / 1000, snapped };
}
function stackDividers(panes) {
  const rows = panes.map((p, i) => ({ i, ...p.dst })).sort((a, b) => a.y - b.y);
  if (!rows.length || rows.some((p, i) => panes[p.i].shape === "circle" || p.x > .01 || p.w < .98 || (i && p.y < rows[i - 1].y + rows[i - 1].h - .001))) return [];
  return rows.flatMap((p, i) => {
    const next = rows[i + 1], end = p.y + p.h;
    return end < .99 && p.h + (next ? next.h : 1 - end) >= .16 ? [{ upper: p.i, lower: next?.i ?? -1, at: end, gap: next ? next.y - end : 0 }] : [];
  });
}
function resizeStack(panes, divider, at) {
  const upper = panes[divider.upper].dst, lower = panes[divider.lower]?.dst;
  at = Math.round(Math.max(upper.y + .08, Math.min(lower ? lower.y + lower.h - divider.gap - .08 : .92, at)) * 1000) / 1000;
  return panes.map((p, i) => ({ ...p, dst: i === divider.upper ? { ...p.dst, h: at - upper.y }
    : i === divider.lower ? { ...p.dst, y: at + divider.gap, h: lower.y + lower.h - at - divider.gap } : { ...p.dst } }));
}
// ASS text always sits above media; reorder only within that render group.
function layerOrder(list) { return [...list.filter((o) => o.kind !== "text"), ...list.filter((o) => o.kind === "text")]; }
function moveLayerRow(list, id, targetId) {
  const ordered = layerOrder(list), from = ordered.findIndex((o) => o.id === id), to = ordered.findIndex((o) => o.id === targetId);
  if (from < 0 || to < 0 || (ordered[from].kind === "text") !== (ordered[to].kind === "text")) return ordered;
  const [item] = ordered.splice(from, 1); ordered.splice(to, 0, item);
  return ordered;
}
function rectHits(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
// Manual words must carry all four WordInput fields, including stable transcript ids.
function normalizeWordIds(list) {
  return list.map((word, index) => ({ ...word, i: word.i ?? index, e: word.e === word.s ? word.s + 0.05 : word.e }));
}
function effectiveWords(transcript, manual = null, covered = null, deleted = []) {
  const overlap = (w, interval) => w.s < interval[1] + .08 && w.e > interval[0] - .08;
  const base = Array.isArray(manual) ? manual : [];
  return [...base, ...transcript.filter((w) =>
    (!Array.isArray(manual) || !covered || w.e <= covered[0] || w.s >= covered[1]) &&
    !base.some((m) => w.i === m.i || overlap(w, [m.s, m.e])) && !deleted.some((interval) => overlap(w, interval)))].sort((a, b) => a.s - b.s || a.i - b.i);
}

function newWordId(list, overrides = {}) {
  return [...list.map((w) => w.i), ...Object.keys(overrides).map(Number)].reduce((id, i) => Math.max(id, i), 999999) + 1;
}
function place(list, at, start, end) {
  const s = Math.max(start, at, ...list.filter((w) => w.s <= at && w.e > at).map((w) => w.e));
  const next = list.find((w) => w.s > at), e = Math.min(end, next ? next.s : end, s + 0.4);
  return e - s >= 0.05 - 1e-9 ? { s, e } : null;
}
function wordEnd(word, next) {
  return next && next.s > word.s ? Math.min(word.e, next.s) : word.e;
}
function clampWordEnds(list) {
  for (let k = 1; k < list.length; k++) {
    const prev = list[k - 1], next = list[k];
    if (prev.e > next.s) prev.e = Math.max(prev.s + 0.05, next.s);
  }
}
const SPEAKER_COLORS = ["#ffd166", "#7fd1c7", "#f49c7a", "#a8c5ff", "#c7e08a", "#f2a7c3"];
const TRANSITIONS = { none: "Tanpa", fade: "Pudar", fadewhite: "Pudar putih", fadeblack: "Pudar hitam", slideleft: "Geser kiri" };
const EFFECTS = { none: "Tanpa", slow_zoom: "Zoom pelan", shake: "Getar", flash: "Kilat", vivid: "Cerah" };
const TIMELINE_LABELS = { migrate: "Aktifkan timeline", reorder: "Pindah segmen", move: "Geser segmen", trim: "Potong ujung segmen",
  split: "Belah segmen", delete: "Hapus segmen", speed: "Kecepatan segmen", effect: "Efek segmen", transition: "Transisi",
  volume: "Volume segmen", mute: "Bisukan segmen", detach: "Pisah audio", audio: "Edit klip audio", "audio-split": "Belah klip audio",
  "audio-delete": "Hapus klip audio", magnet: "Magnet timeline", track: "Edit track", "track-order": "Urutan track",
  "track-add": "Tambah track", speaker: "Pisah Pembicara", break: "Pisah blok caption" };
function historyLabel(key) {
  if (key.includes(":preset:")) return "Preset " + key.split(":preset:")[1];
  if (key.startsWith("hook-preset:")) return "Hook preset " + key.slice(12);
  if (key === "words:typos") return "Fix typos";
  if (key === "clip:crop:add") return "Tambah titik gerak";
  if (key === "clip:crop:remove") return "Hapus titik gerak";
  if (key === "clip:crop:time") return "Pindah titik gerak";
  if (key === "clip:crop:rectangle") return "Atur area gambar";
  if (key === "clip:crop:reset") return "Atur gambar ke tengah";
  if (key === "clip:part-trim") return "Potong bagian";
  if (key === "clip:volume_keys") return "Titik volume";
  if (key === "clip:splits") return "Belah video";
  if (key === "clip:segment-delete") return "Hapus segmen video";
  if (key === "clip:overlays:split") return "Belah lapisan";
  if (key === "clip:overlays:reorder") return "Pindah lapisan";
  if (key === "clip:suggested-cut") return "Terapkan saran potong";
  if (key.startsWith("clip:timeline:")) return TIMELINE_LABELS[key.slice(14)] || "Edit timeline";
  if (key.includes("max_words")) return "Kata per baris";
  if (key.includes("case")) return "Kapitalisasi takarir";
  if (key.includes("selection-clear")) return "Hapus gaya kata terpilih";
  if (key.includes("bold")) return "Teks tebal";
  if (key.startsWith("words")) return "Edit kata";
  if (key.includes("overlays")) return "Edit lapisan";
  if (key.includes("branding")) return "Edit Brand Kit";
  if (key.includes("crop")) return "Crop";
  if (key.includes("hook")) return "Teks pembuka";
  if (key.includes("style")) return "Gaya takarir";
  return "Edit " + key.replace(/^clip:/, "").replace(/[:,]/g, " ");
}
// Keep unchanged prefix/suffix words (including ids and timings) when splitting an edited word.
function replaceWordSpan(old, parts, start, end, id) {
  if (old.length === parts.length) return old.map((w, k) => ({ ...w, w: parts[k] }));
  let a = 0, b = old.length, z = parts.length;
  while (a < b && a < z && old[a].w === parts[a]) a++;
  while (b > a && z > a && old[b - 1].w === parts[z - 1]) { b--; z--; }
  const s = a < b ? old[a].s : a ? old[a - 1].e : start;
  const e = a < b ? old[b - 1].e : b < old.length ? old[b].s : end;
  const sp = old[a]?.speaker ?? old[0]?.speaker;
  const changed = parts.slice(a, z), total = changed.reduce((n, w) => n + w.length, 0) || 1;
  let at = s;
  const middle = changed.map((w) => {
    const next = at + (e - s) * w.length / total;
    const word = { i: id++, w, s: Math.round(at * 1000) / 1000, e: Math.round(Math.max(at + 0.05, next) * 1000) / 1000 };
    if (sp !== undefined) word.speaker = sp;
    at = next;
    return word;
  });
  return [...old.slice(0, a), ...middle, ...old.slice(b)];
}
function wordPayload(languages) {
  return Object.fromEntries(Object.entries(languages).map(([lang, list]) => [lang, list.map((word) => {
    const { i, w, s, e } = word;
    if (typeof w !== "string" || !w.trim() || w.length > 80 || !Number.isFinite(s) || s < 0 || !Number.isFinite(e) || e <= s || !Number.isInteger(i) || i < 0 || i > 1e7) throw new Error("Invalid word list: each word needs i, w, s and e.");
    return { i, w, s, e };
  })]));
}
function hookCandidates(items, current = "") {
  const seen = new Set([current.trim().toLowerCase()]);
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (typeof item?.hook !== "string" || !item.hook.trim() || item.hook.length > 120 || !Number.isFinite(item.hook_score?.verdict)) return false;
    const key = item.hook.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 3).map((item) => ({ hook: item.hook, hook_score: item.hook_score, label: item.hook_score.verdict + "/100 - " + item.hook }));
}

function typoReview(words, changes) {
  const originals = new Map(words.map((word) => [word.i, word.w])), seen = new Set();
  return (Array.isArray(changes) ? changes : []).filter((change) => {
    if (!change || !Number.isInteger(change.id) || seen.has(change.id) || typeof change.old !== "string" || originals.get(change.id) !== change.old || typeof change.new !== "string" ||
        !change.new || /[\s\p{C}]/u.test(change.new) || change.new === change.old || change.new.length > Math.min(80, change.old.length * 2)) return false;
    seen.add(change.id);
    return true;
  }).map((change) => ({ ...change, selected: true }));
}
function typoWords(words, rows) {
  const changes = new Map(typoReview(words, rows.filter((row) => row.selected)).map((row) => [row.id, row.new]));
  return words.map((word) => changes.has(word.i) ? { ...word, w: changes.get(word.i) } : word);
}
// Uniform scale about the centre; choose the nearest reachable edge/grid match in preview pixels.
function snapScale(scale, x, y, w, h, targets, pw, ph, tol, hold = {}) {
  let best = scale, gap = Infinity;
  for (const [center, size, px, axis] of [[x, w, pw, "x"], [y, h, ph, "y"]]) {
    for (const sign of [-1, 1]) targets.forEach((line, k) => {
      const next = 2 * (line - center) / (sign * size), distance = Math.abs(next - scale) * size * px / 2;
      if (next >= 0.2 && next <= 4 && distance <= (hold[axis] === k ? 10 : tol) && distance < gap) { best = next; gap = distance; }
    });
  }
  return best;
}
// Backend overlay limits (reframe.overlay_settings); "" when one more of kind fits.
function ovLimit(list, kind) {
  if (kind === "cutout") kind = "video";
  if (list.length >= 30) return "Maksimal 30 lapisan per klip.";
  if (kind !== "text" && list.filter((o) => o.kind !== "text").length >= 8) return "Maksimal 8 lapisan gambar dan video per klip.";
  if (kind === "video" && list.filter((o) => o.kind === "video").length >= 3) return "Maksimal 3 lapisan video per klip.";
  return "";
}
// Keep overlays inside a new output length (the backend rejects start > kept). Returns a new list.
function ovFit(list, kept) {
  return list.map((o) => {
    if (o.end <= kept) return o;
    const start = o.start < kept - 0.1 ? o.start : Math.max(0, kept - Math.min(o.end - o.start, kept));
    return { ...o, start, end: kept };
  });
}
// </pure>

// Approximate social UI blocks. Kept in normalized output coordinates, never exported.
function safeZoneRects(platform) {
  return ({ tiktok: [[0, 0, 1, .09], [.82, .38, .18, .48], [0, .78, 1, .22]], reels: [[0, 0, 1, .1], [.84, .42, .16, .44], [0, .8, 1, .2]], shorts: [[0, 0, 1, .08], [.82, .38, .18, .46], [0, .81, 1, .19]] })[platform] || [];
}

VIEWS.editor = async (root, ctx, { pid, cid }) => {
  const { els } = root;
  const r = root.studio?.root || root.root;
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
  if (els.autosaveHint) {
    ctx.on(els.autosaveHint, "click", async () => {
      if (save.pendingCount() > 0) await doSave();
      else {
        sessionStorage.setItem("clipx.settingsTab", "display");
        location.hash = "#/models";
      }
    });
  }
  let project, clip, words = [], events = [], raf = 0;  let fmt = root.studio?.clipState.get(cid)?.fmt || ((lastFormats[0] && CONFIG.formats.includes(lastFormats[0])) ? lastFormats[0] : (CONFIG.formats[0] || "9:16"));
  let frameW = 0, frameH = 0, shownEvent = -2, shownWord = -1, selectedKf = -1, dragging = null, wordSel = null;
  let previewPick = "", activePane = 0, paneDragTarget = "dst";
  let fsView = store.get("clipx.fsView", "edit") === "output" ? "output" : "edit";
  let cbPos = null, cbDrag = null;
  try {
    const rawCb = JSON.parse(store.get("clipx.canvasBarFloat", "") || "null");
    if (rawCb && Number.isFinite(rawCb.fx) && Number.isFinite(rawCb.fy)) cbPos = { fx: Math.max(0, Math.min(1, rawCb.fx)), fy: Math.max(0, Math.min(1, rawCb.fy)) };
  } catch {}
  let drawCanvasBar = () => {}, clampCanvasBar = () => {}, syncSplitOverlay = () => {}, syncFreeOverlay = () => {};
  if (els.back) els.back.href = "#/new";
  Header.use(ctx, { mid: els.hmid, acts: els.hacts });

  try {
    [project] = await Promise.all([ctx.api("/api/projects/" + pid), configReady]);
  } catch (error) {
    if (ctx.alive) say(els.msg, false, error.message);
    return;
  }
  if (!ctx.alive) return;
  els.title.textContent = project.name;
  clip = project.clips.find((item) => item.id === cid);
  if (!clip) { say(els.msg, false, "Klip tidak ditemukan."); return; }
  els.clipSwitch.replaceChildren(...project.clips.map((c, i) => el("option", { value: c.id, text: "Klip #" + (i + 1) + " - " + (c.title || "Tanpa judul") })));
  els.clipSwitch.value = cid;
  const clipIndex = project.clips.indexOf(clip);
  els.clipPrev.disabled = clipIndex === 0; els.clipNext.disabled = clipIndex === project.clips.length - 1;
  if (els.clipPos) {
    els.clipPos.textContent = "Klip " + (clipIndex + 1) + "/" + project.clips.length;
    els.clipPos.title = "Klip " + (clipIndex + 1) + " dari " + project.clips.length + " — " + (clip.title || "Tanpa judul") + " (klik untuk daftar klip)";
  }
  const switchClip = (id) => { if (id && id !== cid) { if (root.studio) root.studio.openClip(id); else location.hash = "#/p/" + pid + "/edit/" + id; } };
  ctx.on(els.clipSwitch, "change", () => switchClip(els.clipSwitch.value));
  ctx.on(els.clipPrev, "click", () => switchClip(project.clips[clipIndex - 1]?.id));
  ctx.on(els.clipNext, "click", () => switchClip(project.clips[clipIndex + 1]?.id));
  if (els.clipPos) ctx.on(els.clipPos, "click", () => root.studio?.library?.("clips"));
  const drawSafeZone = () => {
    store.set("clipx.safeZone", els.safeZone.value);
    els.safeOverlay.replaceChildren(...safeZoneRects(els.safeZone.value).map(([x, y, w, h]) => el("div", { class: "safe-block", style: zoneStyle({ x, y, w, h }) })));
  };
  els.safeZone.value = store.get("clipx.safeZone", "off");
  if (!els.safeZone.value) els.safeZone.value = "off";
  ctx.on(els.safeZone, "change", drawSafeZone); drawSafeZone();
  clip.crop = { mode: "blur", keyframes: [], zoom: 1, y: 0.5, ...(clip.crop || {}) };
  clip.crop.zoom = Number(clip.crop.zoom) || 1;
  clip.crop.y = Number.isFinite(clip.crop.y) ? clip.crop.y : 0.5;
  clip.crop.keyframes = [...(clip.crop.keyframes || [])].sort((a, b) => a[0] - b[0]);
  const SPLIT_DEFAULT = { ratio: 0.35, swap: false, a: { x: 0.72, y: 0.69, w: 0.28, h: 0.31 }, b: { x: 0.28, y: 0.0, w: 0.44, h: 1.0 } };
  const splitOf = (v) => structuredClone({ ...SPLIT_DEFAULT, ...(v && typeof v === "object" ? v : {}) });
  clip.crop.split = splitOf(clip.crop.split);
  const RECT_DEFAULT = { x: 0.25, y: 0, w: 0.5, h: 1 };
  const rectOf = (v) => {
    const ok = v && ["x", "y", "w", "h"].every((k) => Number.isFinite(v[k])) && v.x >= 0 && v.y >= 0 && v.w >= 0.05 && v.h >= 0.05 && v.x + v.w <= 1 && v.y + v.h <= 1;
    return ok ? { x: v.x, y: v.y, w: v.w, h: v.h } : { ...RECT_DEFAULT };
  };
  clip.crop.rect = rectOf(clip.crop.rect);
  const transformOf = (v) => {
    const n = (x, d, lo, hi) => Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d;
    v = v && typeof v === "object" ? v : {};
    return { scale: n(v.scale, 1, 0.2, 4), x: n(v.x, 0.5, 0, 1), y: n(v.y, 0.5, 0, 1), bg: v.bg === "black" ? "black" : "blur" };
  };
  clip.crop.transform = transformOf(clip.crop.transform);
  clip.cuts = Array.isArray(clip.cuts) ? clip.cuts.filter((c) => Array.isArray(c) && c.length === 2).map(([a, b]) => [Number(a), Number(b)]).sort((p, q) => p[0] - q[0]) : [];
  clip.splits = Array.isArray(clip.splits) ? clip.splits : [];
  clip.volume_keys = Array.isArray(clip.volume_keys) ? clip.volume_keys : [];
  if (clip.timeline) {
    try { clip.timeline = TL.validate(clip.timeline, clip.start, clip.end); } catch (error) { say(els.msg, false, error.message); }
  }
  const layoutOf = (v) => {
    const [W, H] = outSize(fmt);
    const okR = (r) => r && ["x", "y", "w", "h"].every((k) => Number.isFinite(r[k])) && r.x >= 0 && r.y >= 0 && r.w >= 0.05 && r.h >= 0.05 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001;
    if (!v || !Array.isArray(v.panes) || !v.panes.length || v.panes.length > 4 || !v.panes.every((p) => p && okR(p.src) && okR(p.dst))) return layFrom("stack3", W, H);
    const num = (x, hi) => Number.isFinite(x) ? Math.max(0, Math.min(hi, Math.round(x))) : 0;
    const hex = (c, d) => /^#[0-9a-f]{6}$/i.test(c || "") ? c : d;
    const trackOf = (t) => {
      const keys = t && Array.isArray(t.keys) ? t.keys.filter((k) => k && [k.t, k.x, k.y, k.w, k.h].every(Number.isFinite) && k.t >= 0).slice(0, 600) : [];
      return keys.length ? { keys } : undefined;
    };
    return {
      template: String(v.template || "custom").slice(0, 40), bg: ["blur", "blur_dark", "black", "color"].includes(v.bg) ? v.bg : "blur", color: hex(v.color, "#101014"),
      gap: num(v.gap, 80), radius: num(v.radius, 120), border: num(v.border, 20), border_color: hex(v.border_color, "#ffffff"),
      motion: ["zoom_in", "zoom_out", "pan_left", "pan_right", "pulse"].includes(v.motion) ? v.motion : "none",
      panes: v.panes.map((p, i) => {
        const pane = { src: lclamp(p.src), dst: lclamp(p.dst), shape: p.shape === "circle" ? "circle" : "rect", label: String(p.label || "ABCD"[i]).slice(0, 20), fit: p.fit === "contain" ? "contain" : "cover" };
        if (Number.isFinite(p.radius)) pane.radius = num(p.radius, 120);
        const track = trackOf(p.track);
        if (track) pane.track = track;
        return pane;
      }),
    };
  };
  clip.crop.layout = layoutOf(clip.crop.layout);
  clip.words = clip.words && typeof clip.words === "object" ? { ...clip.words } : {};
  clip.words_covered = clip.words_covered || {};
  clip.words_deleted = clip.words_deleted || {};
  for (const lang of Object.keys(clip.words)) clip.words_covered[lang] ||= [clip.start, clip.end];
  // Match captions._local_words: legacy list-index ids and positive display duration, before history/edits change positions.
  for (const [lang, list] of Object.entries(clip.words)) if (Array.isArray(list)) clip.words[lang] = normalizeWordIds(list);
  clip.overlays = Array.isArray(clip.overlays) ? clip.overlays : [];
  for (const value of [project.style, clip.style]) if (value && "uppercase" in value) {
    value.case ??= value.uppercase ? "upper" : "as";
    delete value.uppercase;
  }
  let scope = clip.style && Object.keys(clip.style).length ? "clip" : "project";
  const src = project.source;
  const srcAspect = src.width && src.height ? src.width / src.height : 16 / 9;
  const len = () => clip.end - clip.start;
  // Timeline mode: one cached plan; the cut-based globals stay for legacy clips (same call shape inside this view).
  const TL_FPS = 30;
  let tlPlanKey = "", tlPlanVal = null, tlRun = 0, tlLastOut = null;
  const tlPlan = () => {
    const key = JSON.stringify(clip.timeline);
    if (key !== tlPlanKey) { tlPlanKey = key; tlPlanVal = TL.plan(clip.timeline, TL_FPS); }
    return tlPlanVal;
  };
  // Source time not in any run maps to the nearest run edge, so removed ranges collapse to one point.
  const srcToOut = (cuts, t, start = 0) => {
    if (!clip.timeline) return globalThis.srcToOut(cuts, t, start);
    const p = tlPlan(), hit = TL.srcToOut(p, t);
    if (hit.length) return hit[0];
    let best = 0, gap = Infinity;
    for (const r of p.runs) for (const [x, o] of [[r.src_start, r.out_start], [r.src_end, r.out_end]]) if (Math.abs(x - t) <= gap) { gap = Math.abs(x - t); best = o; }
    return best;
  };
  const outToSrc = (cuts, o, start = 0) => {
    if (!clip.timeline) return globalThis.outToSrc(cuts, o, start);
    const p = tlPlan(), t = TL.outToSrc(p, o);
    let owner = null;
    for (const r of p.runs) if (r.out_start <= o) owner = r;
    owner ||= p.runs[0];
    // seekTo reads this to pick the occurrence, so a reordered/duplicated range seeks to the right run.
    tlLastOut = { src: t ?? (p.runs.find((r) => r.out_start > o) || owner).src_start, run: t === null ? (p.runs.find((r) => r.out_start > o) || owner).i : owner.i };
    return t !== null ? t : tlLastOut.src;
  };
  const outLen = () => clip.timeline ? tlPlan().total : len() - clip.cuts.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, clip.end) - Math.max(a, clip.start)), 0);
  const style = () => {
    const s = { ...DEFAULT_STYLE, ...captionStyle({ ...(project.style || {}), ...(clip.style || {}) }) };
    if (clip.caption_anchor?.derived) s.position = clip.caption_anchor.position;
    if ("position" in (project.style || {}) || "position" in (clip.style || {})) s.position = clip.style?.position ?? project.style.position;
    return { ...s, font: captionFont(s, CONFIG.fonts || []) };
  };
  const size = () => { const [w, h] = fmt.split(":").map(Number); return w / h; };

  // header
  els.title.textContent = root.studio ? project.name : clip.title || "Tanpa judul";
  const drawSub = () => { els.sub.textContent = clock(clip.start, true) + " - " + clock(clip.end, true) + " · " + outLen().toFixed(1) + "s"; };
  drawSub();
  const drawPvInfo = () => { const [w, h] = outSize(fmt); els.pvinfo.textContent = w + " x " + h + " · " + fmt; };
  drawPvInfo();
  for (const name of CONFIG.formats) els.fmt.append(el("button", { type: "button", text: name, "data-f": name, "aria-pressed": String(name === fmt) }));
  const langs = project.languages.length ? project.languages : [project.language || ""];
  els.lang.replaceChildren(...langs.map((lang) => el("option", { value: lang, text: lang || "original" })));
  els.lang.value = root.studio?.clipState.get(cid)?.lang || project.language || langs[0];
  // Picking a language the project lacks starts a translate job; the Jobs handler below switches to it when done.
  let translateJob = null;
  const drawLang = langPicker(ctx, els.lang, { compact: true, project: () => project.languages.length ? project.languages : [project.language],
    onPick: (lang, own) => {
      if (own || !lang) return true;
      if (translateJob) { say(els.msg, false, "Terjemahan masih berjalan."); return false; }
      say(els.msg, null, "Menerjemahkan takarir ke " + lang + "...");
      Jobs.run("/api/projects/" + pid + "/translate", { lang }).then((job) => { translateJob = { id: job.id, lang }; })
        .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); });
      return false;
    } });

  // saving
  let hookRevision = 0;
  const failedSaves = new Set();
  const patchClip = (body, key = "clip:" + Object.keys(body).join(",")) => { const revision = hookRevision, saveKey = "clip:" + Object.keys(body).join(","); if (key) record(key); save.call(saveKey, () =>
    api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: body })
      .then((next) => {
        failedSaves.delete(saveKey);
        if (!ctx.alive) return;
        if ("hook" in body && revision === hookRevision && clip.hook === body.hook) { clip.hook_score = next.hook_score; drawHookScore(hookBadge, clip); }
        say(els.msg, null, "Tersimpan");
      })
      .catch((error) => { failedSaves.add(saveKey); if (ctx.alive) say(els.msg, false, error.message); })); };
  let projectPatch = {};
  const setStyle = (key, value, detail = "") => {
    const change = typeof key === "string" ? { [key]: value } : key;
    if (clip.timeline && tlSel.size && [...tlSel].some((id) => typeof id === "string" && id.includes(":"))) {
      const next = structuredClone(clip.timeline), picked = blocks.filter((b) => tlSel.has(b.key));
      if (Object.keys(change).some((k) => !TL.CAPTION_KEYS.includes(k))) { say(els.msg, false, "Pengaturan ini berlaku global. Lepas pilihan caption dulu."); return; }
      if (picked.some((b) => next.tracks.find((t) => t.id === b.track_id)?.locked)) { say(els.msg, false, "Track caption terkunci. Buka kuncinya dulu."); return; }
      for (const b of picked) {
      const entry = (next.captions ||= {})[b.key] ||= { start: b.s, end: b.e };
        entry.style = { ...(entry.style || {}), ...change };
      }
      tlCommit(next, "caption-style:" + Object.keys(change).join(",") + detail);
      return;
    }
    if (scope === "clip") {
      clip.style = { ...(clip.style || {}), ...change };
      patchClip({ style: clip.style }, "clip:style:" + Object.keys(change).join(",") + detail);
    } else {
      project.style = { ...(project.style || {}), ...change };
      // Clear shadowed clip-level overrides for keys edited at project scope so changes apply immediately.
      if (clip.style) {
        let cleared = false;
        for (const k of Object.keys(change)) if (k in clip.style) { delete clip.style[k]; cleared = true; }
        if (cleared) patchClip({ style: clip.style }, "");
      }
      record("pstyle:" + Object.keys(change).join(",") + detail);
      Object.assign(projectPatch, change);
      save.call("pstyle", () => {
        const body = projectPatch;
        projectPatch = {};
        return api("/api/projects/" + pid, { method: "PATCH", json: { style: body } })
          .then(() => { failedSaves.delete("pstyle"); if (ctx.alive) say(els.msg, null, "Tersimpan"); })
          .catch((error) => { failedSaves.add("pstyle"); if (ctx.alive) say(els.msg, false, error.message); });
      });
    }
    if ("max_words" in change || "words" in change || "phrase_gap" in change) rebuildEvents();
    if ("position" in change) els.captionAnchor.textContent = "Posisi caption mengikuti pengaturanmu";
    captionPresets.refresh(style());
    for (const n of occurrenceCaps.values()) n.dataset.eventKey = "";
    shownEvent = -2;
    if ("animation" in change && video.paused && findEvent(clip.timeline ? smoothOvNow() : smoothRel()) < 0 && events.length) {
      seekTo(Math.max(0, Math.min(len() - 0.05, events[0].s + 0.02)));
    }
    paint();
  };
  let cropRevision = 0;
  const saveCrop = (key = "clip:crop") => {
    clip.crop.template = null;
    applySelected.disabled = true;
    clip.caption_anchor = { position: clip.style?.position ?? project.style?.position ?? DEFAULT_STYLE.position, derived: false, explicit: "position" in (project.style || {}) || "position" in (clip.style || {}) };
    els.captionAnchor.textContent = "Posisi caption mengikuti pengaturanmu";
    els.layoutTemplates.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
    if (clip.crop.motion && ["manual", "face", "center", "blur"].includes(clip.crop.mode)) clip.crop.motion[clip.crop.mode] = structuredClone(clip.crop.keyframes);
    cropRevision++; patchClip({ crop: structuredClone(clip.crop) }, key);
  };

  // undo/redo: snapshots are JSON strings of everything the editor edits; record() runs after each commit.
  const histMax = () => editorPrefs().undoLimit;
  const CLIP_KEYS = ["start", "end", "title", "hook", "description", "crop", "style", "words", "words_covered", "words_deleted", "cuts", "splits", "overlays", "volume_keys", "timeline"];
  const past = [], future = [];
  const snapshot = () => JSON.stringify({ clip: { ...clip, hook_score: undefined }, style: project.style, branding: project.branding });
  let hlast = snapshot(), hkey = "", hcontrol = null, hbusy = false;
  const undoBtn = el("button", { class: "btn ghost small", type: "button", innerHTML: icon("arrow-counterclockwise") + "Urungkan", title: "Urungkan (" + shortcutText("undo") + ")", disabled: true });
  const redoBtn = el("button", { class: "btn ghost small", type: "button", innerHTML: icon("arrow-clockwise") + "Ulangi", title: "Ulangi (" + shortcutText("redo") + ")", disabled: true });
  const drawHist = () => {
    for (const [button, stack, action, shortcut] of [[undoBtn, past, "Urungkan", "undo"], [redoBtn, future, "Ulangi", "redo"]]) {
      button.disabled = hbusy || !stack.length;
      const rawAct = stack.length ? stack[stack.length - 1].label.replace(/^Fix typos$/, "Perbaiki ejaan") : "";
      const actLabel = rawAct && typeof window.tr === "function" ? window.tr(rawAct) : rawAct;
      const tip = action + (actLabel ? ": " + actLabel : "") + " (" + shortcutText(shortcut) + ")";
      button.dataset.tip = tip;
      button.setAttribute("aria-label", tip);
    }
  };
  // A new gesture/focus session must not merge with an earlier edit of the same field.
  for (const type of ["pointerdown", "focusin", "change"]) ctx.on(r, type, () => { hkey = ""; });
  const record = (key) => {
    const now = snapshot();
    if (now === hlast) return;
    const control = document.activeElement;
    const continuous = control && control.matches("input:not([type=checkbox]):not([type=button]), textarea");
    if (!(continuous && key === hkey && control === hcontrol)) { past.push({ json: hlast, label: historyLabel(key) }); while (past.length > histMax()) past.shift(); }
    hkey = key; hcontrol = control; hlast = now;
    future.length = 0;
    drawHist();
  };
  // Server jobs replace the clip behind our back; old snapshots no longer apply.
  const resetHist = () => { past.length = future.length = 0; hlast = snapshot(); hkey = ""; drawHist(); };
  const travel = async (from, to) => {
    if (fillJob) return;
    if (hbusy) return;
    document.activeElement?.blur();
    if (!from.length) return;
    hbusy = true;
    drawHist();
    let timed = false, label = "";
    try {
      const brand = flushBrandEditors();
      await save.flush();
      await brand;
      await save.flush();
      if (!ctx.alive) return;
      const entry = from.pop();
      label = entry.label;
      const nowJson = snapshot(), cur = JSON.parse(nowJson), snap = JSON.parse(entry.json);
      to.push({ json: nowJson, label });
      while (to.length > histMax()) to.shift();
      const diff = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
      const body = {};
      for (const k of CLIP_KEYS) {
        if (!diff(cur.clip[k], snap.clip[k])) continue;
        const v = snap.clip[k];
        if (["style", "words", "words_covered", "words_deleted"].includes(k)) body[k] = v ?? {};
        else if (["cuts", "splits", "overlays", "volume_keys"].includes(k)) body[k] = v ?? [];
        else if (k === "timeline") body[k] = v ?? null;
        else if (v != null) body[k] = v;
      }
      timed = "start" in body || "end" in body;
      if ("crop" in body || timed) cropRevision++;
      const hookScore = clip.hook_score;
      for (const k of Object.keys(clip)) delete clip[k];
      Object.assign(clip, snap.clip);
      if (!("hook" in body)) clip.hook_score = hookScore;
      if ("hook" in body) { hookRevision++; delete clip.hook_score; drawHookScore(hookBadge, clip); }
      project.style = snap.style;
      project.branding = snap.branding;
      const jobs = [];
      if (Object.keys(body).length) jobs.push(api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: body })
        .then((next) => { if ("hook" in body) clip.hook_score = next.hook_score; }));
      if (diff(cur.style, snap.style)) {
        // The server merges style keys and cannot delete one; reset removed keys to their default.
        const old = cur.style || {}, want = snap.style || {}, st = { ...want };
        for (const k of Object.keys(old)) if (!(k in want)) { if (k === "max_words") st[k] = 3; else if (k in DEFAULT_STYLE) st[k] = DEFAULT_STYLE[k]; else if (k === "words") st.words = {}; }
        jobs.push(api("/api/projects/" + pid, { method: "PATCH", json: { style: st } }));
      }
      if (diff(cur.branding, snap.branding)) jobs.push(api("/api/projects/" + pid + "/branding", { method: "PUT", json: snap.branding || {} })
        .then((data) => { project.branding = data.override || {}; project.branding_effective = data.effective || {}; }));
      await Promise.all(jobs);
      const shownLabel = label.replace(/^Fix typos$/, "Perbaiki ejaan");
      if (ctx.alive) say(els.msg, null, (from === past ? "Diurungkan: " : "Diulangi: ") + (window.tr ? window.tr(shownLabel) : shownLabel));
    } catch (error) {
      if (ctx.alive) say(els.msg, false, error.message);
    } finally {
      hbusy = false;
      if (ctx.alive) {
        redrawAll(timed);
        hlast = snapshot();
        hkey = "";
        drawHist();
      }
    }
  };
  const redrawAll = (timed) => {
    clip.hook = clip.hook || "";
    clip.description = clip.description || "";
    clip.words = clip.words && typeof clip.words === "object" ? clip.words : {};
    scope = clip.style && Object.keys(clip.style).length ? "clip" : "project";
    els.title.textContent = root.studio ? project.name : clip.title || "Tanpa judul";
    selectedKf = -1;
    shownEvent = -2;
    drawSub();
    fillStyle();
    fillHook();
    fillTiming();
    drawHook(true);
    drawHookTrack();
    drawWmTrack();
    drawBrandNote();
    syncMark();
    syncBrandEditors(true);
    selSeg = null; selCut = -1; tlSeg = tlAud = -1;
    clip.splits ||= [];
    clip.volume_keys ||= [];
    audioKey = -1;
    wordsChanged();
    drawCropHint();
    if (els.captionAnchor) els.captionAnchor.textContent = clip.caption_anchor?.derived && !("position" in (project.style || {})) && !("position" in (clip.style || {})) ? "Posisi caption otomatis" : "Posisi caption mengikuti pengaturanmu";
    if (timed) { placed = ""; reloadMedia(); seekTo(0); }
    drawOv();
    drawOvTrack();
    fillOv();
    drawTimeline();
    fillSeg();
    drawTemplates();
    paint();
  };
  const undo = () => travel(past, future);
  const redo = () => travel(future, past);
  ctx.on(undoBtn, "click", undo);
  ctx.on(redoBtn, "click", redo);
  for (const button of [undoBtn, redoBtn]) { button.className = "ibtn"; button.setAttribute("aria-label", button === undoBtn ? "Urungkan" : "Ulangi"); button.innerHTML = icon(button === undoBtn ? "arrow-counterclockwise" : "arrow-clockwise"); button.removeAttribute("title"); }
  els.tzout.before(els.tsnap);
  els.tsnap.removeAttribute("title");
  els.tsnap.dataset.tip = "Magnet: lekatkan tepi timeline (tahan Alt untuk lewati)";
  drawHist();

  // layout — dual ping-pong <video> pair (vidA / vidB) for zero-pause pre-cued cuts & live transitions
  const vidA = els.video;
  const vidB = el("video", { playsInline: true, preload: "auto", hidden: true });
  vidA.after(vidB);
  ctx.defer(() => { vidB.pause(); vidB.removeAttribute("src"); vidB.load(); vidB.remove(); });
  let video = vidA, standby = vidB;
  const bg = els.bg;
  const frameGrid = snapGrid(els.frame);
  vidA.src = project.source_url;
  vidB.src = project.source_url;
  let dualOn = store.get("clipx.dualPreview", "1") !== "0";
  const showDual = () => dualOn && !document.fullscreenElement && els.screen.clientWidth >= 460;
  ctx.on(els.pvdual, "click", () => {
    dualOn = !dualOn;
    store.set("clipx.dualPreview", dualOn ? "1" : "0");
    layout();
  });
  let placed = "";
  const layout = () => {
    const fsActive = document.fullscreenElement === els.screen;
    const box = (fsActive && els.pvstage ? els.pvstage : els.screen).getBoundingClientRect();
    const dual = showDual();
    const showOut = dual || (fsActive && fsView === "output");
    const showEdit = !fsActive || fsView === "edit";
    els.editpane.hidden = !showEdit;
    els.outpane.hidden = !showOut;
    els.editbadge.hidden = !dual;
    els.pvdual.setAttribute("aria-pressed", String(dualOn));
    const barVis = els.canvasBar && !els.canvasBar.hidden && !cbPos && !(fsActive && fsView === "output");
    const barW = barVis ? 124 : 0;
    const padX = (dual ? 44 : 24) + barW, padY = fsActive ? 8 : (dual ? 46 : 24);
    const w = Math.max(0, dual ? (box.width - padX) / 2 : box.width - padX), h = Math.max(0, box.height - padY), aspect = size();
    let nextW, nextH;
    if (w / h > aspect) { nextH = h; nextW = h * aspect; } else { nextW = w; nextH = w / aspect; }
    nextW = Math.floor(nextW);
    nextH = Math.floor(nextH);
    if (nextW === frameW && nextH === frameH && els.outframe.style.width === nextW + "px") { clampCanvasBar(); return; }
    frameW = nextW;
    frameH = nextH;
    for (const f of [els.frame, els.outframe]) { f.style.width = frameW + "px"; f.style.height = frameH + "px"; }
    placed = "";
    shownEvent = -2;
    drawOv();
    paint();
    syncFreeOverlay();
    placeMark();
    drawHook(true);
    clampCanvasBar();
  };
  // .screen is sized by the grid/flex layout only; .frame is absolutely positioned inside it, so no RO feedback loop.
  const observer = new ResizeObserver(() => layout());
  observer.observe(els.screen);
  ctx.defer(() => observer.disconnect());

  const effectiveMode = () => {
    // Mirrors reframe.render_clip fallbacks; "blur" here also covers same-aspect "scale" (looks identical).
    const { mode, keyframes, zoom } = clip.crop;
    const [W, H] = outSize(fmt);
    if (mode === "split") return W <= H ? "split" : "blur";
    if (mode === "free") return "free";
    if (mode === "layout") return "layout";
    if (mode === "transform") return "transform";
    if (mode === "blur") return "blur";
     if (keyframes.some((k) => k.length === 4) && ["manual", "face", "center"].includes(mode)) return mode;
     if (zoom === 1 && Math.abs(srcAspect - W / H) < 0.001) return "blur";
    if (zoom === 1 && srcAspect <= W / H) return "blur";
    if (mode === "manual" && !keyframes.length) return zoom > 1 ? "center" : "blur";
    return mode;
  };
  // Contract 2: s = max(W/srcW, H/srcH) * zoom, SW/SH even-ceil; all in output px, k = preview px per output px.
   const cropState = {}, cropBox = {};
   const currentCrop = () => cropStateAt(clip.crop.mode === "center" && !clip.crop.keyframes.some((k) => k.length === 4) ? [] : clip.crop.keyframes,
     rel(), clip.crop.y, clip.crop.mode === "blur" && !clip.crop.keyframes.length ? 1 : clip.crop.zoom, cropState);
   const geom = (zoom = clip.crop.zoom) => {
    const [W, H] = outSize(fmt);
    const sw0 = src.width || Math.round(1080 * srcAspect), sh0 = src.height || 1080;
     const s = Math.max(W / sw0, H / sh0) * zoom;
    return { W, H, SW: Math.ceil((sw0 * s) / 2) * 2, SH: Math.ceil((sh0 * s) / 2) * 2, k: frameW / W };
  };
  const thumbUrl = () => "/media/" + pid + "/clips/" + cid + "/thumb.jpg?s=" + clip.start;
  const useBg = (on) => {
    const url = thumbUrl();
    if (on && bg.dataset.url !== url && !deadThumbs.has(url)) {
      bg.dataset.url = url;
      bg.addEventListener("error", () => { deadThumbs.add(url); bg.hidden = els.outbg.hidden = true; }, { once: true, signal: ctx.signal });
      bg.src = url;
      els.outbg.src = url;
    } else if (on && els.outbg.getAttribute("src") !== url && !deadThumbs.has(url)) {
      els.outbg.src = url;
    }
    bg.hidden = !on || deadThumbs.has(url);
    els.outbg.hidden = bg.hidden;
  };
  // Contract v6: same math as reframe.filter_graph split branch, in source px.
  const splitPanels = () => {
    const [W, H] = outSize(fmt);
    const sp = clip.crop.split;
    const sw = video.videoWidth || src.width || 1920, sh = video.videoHeight || src.height || 1080;
    const ha = Math.max(2, Math.min(H - 2, Math.round(H * sp.ratio / 2) * 2));
    return ["a", "b"].map((key) => {
      const rect = sp[key], ph = key === "a" ? ha : H - ha;
      const rw = Math.max(2, Math.trunc(sw * rect.w / 2) * 2), rh = Math.max(2, Math.trunc(sh * rect.h / 2) * 2);
      const s = Math.max(W / rw, ph / rh);
      const vw = W / s, vh = ph / s;
      const top = (key === "a") === !sp.swap ? 0 : key === "a" ? H - ha : ha;
      return { key, sx: Math.trunc(sw * rect.x / 2) * 2 + (rw - vw) / 2, sy: Math.trunc(sh * rect.y / 2) * 2 + (rh - vh) / 2, vw, vh, top: top / H, h: ph / H };
    });
  };
  const panes = { a: els.spa, b: els.spb };
  const tbox = el("div", { class: "tf-box", hidden: true, "aria-hidden": "true" }, ...["nw", "ne", "se", "sw"].map((h) => el("i", { class: "fh", "data-fh": h })));
  els.frame.append(tbox);
  const selectPreview = (kind) => {
    previewPick = kind;
    tbox.hidden = kind !== "video" || effectiveMode() !== "transform";
    els.cap.classList.toggle("picked", kind === "caption");
    els.wm.classList.toggle("picked", kind === "watermark");
    if (kind !== "overlay" && ovSel) ovSelect("");
    ovBoxPlace();
    const tab = { caption: "style", watermark: "brand", video: clip.crop.template ? "layout" : "crop", overlay: "ov" }[kind];
    if (tab) $("#tb-" + tab, r).click();
  };
  // Contract v7 free crop: crop rect (even source px), fit inside W x H keeping aspect, even sizes, centred over blur bg.
  // Preview px: video scaled per axis so the rect lands on the fg box, then clipped to it.
  const freeGeom = () => {
    const [W, H] = outSize(fmt);
    const k = frameW / W, fr = clip.crop.rect;
    const sw = video.videoWidth || src.width || 1920, sh = video.videoHeight || src.height || 1080;
    const rw = Math.max(2, Math.trunc(sw * fr.w / 2) * 2), rh = Math.max(2, Math.trunc(sh * fr.h / 2) * 2);
    const rx = Math.trunc(sw * fr.x / 2) * 2, ry = Math.trunc(sh * fr.y / 2) * 2;
    const s = Math.min(W / rw, H / rh);
    // ffmpeg decrease:force_divisible_by=2 rounds the scaled size, then trims to even.
    const fw = Math.min(W, Math.max(2, Math.floor(Math.round(rw * s) / 2) * 2)), fh = Math.min(H, Math.max(2, Math.floor(Math.round(rh * s) / 2) * 2));
    const ox = Math.floor((W - fw) / 2), oy = Math.floor((H - fh) / 2);
    const sx = fw / rw, sy = fh / rh;
    return { vw: sw * sx * k, vh: sh * sy * k, left: (ox - rx * sx) * k, top: (oy - ry * sy) * k, cl: rx * sx * k, ct: ry * sy * k, fw: fw * k, fh: fh * k };
  };
  const panes2d = { a: els.spa.getContext("2d"), b: els.spb.getContext("2d") };
  let panelGeo = [], splitDirty = true, vfc = 0;
  const drawSplit = () => {
    if (video.readyState < 2) return;
    for (const p of panelGeo) panes2d[p.key].drawImage(video, p.sx, p.sy, p.vw, p.vh, 0, 0, panes[p.key].width, panes[p.key].height);
  };
  // Layout preview: bg, then per pane border (shape grown by border px) and the src cover-fitted into dst, clipped to its shape.
  // Pane boxes use the render's even-px rounding at output size, then scale by k. Bg and borders draw even before
  // the video has a frame. Motion scales the composed canvas about the centre.
  // ponytail: the blur bg <img> is not scaled by motion; fine for a preview.
  const lay2d = els.lcv.getContext("2d");
  // Mirrors reframe pane track: size = first key, x/y piecewise-linear in clip time, clamped inside the source.
  const trackBox = { x: 0, y: 0, w: 1, h: 1 };
  const trackAt = (keys, t) => {
    const a = keys[0];
    trackBox.w = a.w; trackBox.h = a.h;
    let x = a.x, y = a.y;
    if (t >= keys[keys.length - 1].t) { x = keys[keys.length - 1].x; y = keys[keys.length - 1].y; }
    else if (t > a.t) {
      let i = 1;
      while (keys[i].t < t) i++;
      const p = keys[i - 1], q = keys[i], f = q.t > p.t ? (t - p.t) / (q.t - p.t) : 0;
      x = p.x + (q.x - p.x) * f; y = p.y + (q.y - p.y) * f;
    }
    trackBox.x = Math.max(0, Math.min(1 - a.w, x));
    trackBox.y = Math.max(0, Math.min(1 - a.h, y));
    return trackBox;
  };
  let layOn = false, outWH = outSize(fmt);
  const even = (v) => Math.max(2, Math.floor(v / 2) * 2);
  const layPath = (c, circle, x, y, w, h, r) => {
    c.beginPath();
    if (circle) c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (r && c.roundRect) c.roundRect(x, y, w, h, r);
    else c.rect(x, y, w, h);
  };
  const applyLayoutMotion = (c, motion, t, dur, cw, ch) => {
    if (!motion || motion === "none") return;
    const p = dur ? Math.min(1, Math.max(0, t / dur)) : 0;
    if (motion === "pan_left" || motion === "pan_right") {
      const z = 1.12, f = motion === "pan_left" ? (1 - p) : p;
      c.setTransform(z, 0, 0, z, -cw * (z - 1) * f, -ch * (z - 1) / 2);
    } else {
      const z = motion === "zoom_in" ? 1 + 0.12 * p
        : motion === "zoom_out" ? 1.12 - 0.12 * p
        : 1 + 0.06 * (0.5 - 0.5 * Math.cos(2 * Math.PI * t / 1.5));
      c.setTransform(z, 0, 0, z, (cw * (1 - z)) / 2, (ch * (1 - z)) / 2);
    }
  };
  const drawLayout = (t) => {
    if (!layOn) return;
    const L = clip.crop.layout, c = lay2d, cw = els.lcv.width, ch = els.lcv.height;
    const W = outWH[0], H = outWH[1], k = cw / W, live = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
    const sw = video.videoWidth || src.width || 1920, sh = video.videoHeight || src.height || 1080;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, cw, ch);
    if (L.bg === "blur_dark") { c.fillStyle = "rgba(0,0,0,0.48)"; c.fillRect(0, 0, cw, ch); }
    else if (L.bg !== "blur") { c.fillStyle = L.bg === "black" ? "#000" : L.color; c.fillRect(0, 0, cw, ch); }
    applyLayoutMotion(c, L.motion, t, len(), cw, ch);
    const border = Math.round(L.border * W / 1080), radius = Math.round(L.radius * W / 1080);
    for (let i = 0; i < L.panes.length; i++) {
      const p = L.panes[i], circle = p.shape === "circle";
      const ps = p.track && p.track.keys.length ? trackAt(p.track.keys, t) : p.src;
      let dw = even(W * p.dst.w), dh = even(H * p.dst.h), dx = Math.floor(W * p.dst.x / 2) * 2, dy = Math.floor(H * p.dst.y / 2) * 2;
      if (circle) {
        const side = Math.min(dw, dh);
        dx += Math.floor((dw - side) / 4) * 2;
        dy += Math.floor((dh - side) / 4) * 2;
        dw = dh = side;
      }
      const rw = even(ps.w * sw), rh = even(ps.h * sh);
      if (p.fit === "contain" && !circle) {
        const fit = Math.min(dw / rw, dh / rh), fw = even(rw * fit), fh = even(rh * fit);
        dx += Math.floor((dw - fw) / 2);
        dy += Math.floor((dh - fh) / 2);
        dw = fw; dh = fh;
      }
      const r = Math.min(Number.isFinite(p.radius) ? Math.round(p.radius * W / 1080) : radius, dw / 2, dh / 2);
      if (border) {
        layPath(c, circle, (dx - border) * k, (dy - border) * k, (dw + 2 * border) * k, (dh + 2 * border) * k, r ? (r + border) * k : 0);
        c.fillStyle = L.border_color;
        c.fill();
      }
      c.save();
      layPath(c, circle, dx * k, dy * k, dw * k, dh * k, r * k);
      c.clip();
      if (live) {
        if (p.fit === "contain" && !circle) {
          c.drawImage(video, ps.x * sw, ps.y * sh, ps.w * sw, ps.h * sh, dx * k, dy * k, dw * k, dh * k);
        } else {
          const scale = Math.max(dw / rw, dh / rh), vw = dw / scale, vh = dh / scale;
          c.drawImage(video, ps.x * sw + (rw - vw) / 2, ps.y * sh + (rh - vh) / 2, vw, vh, dx * k, dy * k, dw * k, dh * k);
        }
      } else {
        c.fillStyle = "#16161a";
        c.fill();
      }
      c.restore();
    }
  };
  const hasVfc = typeof vidA.requestVideoFrameCallback === "function";
  const stopVfc = () => {
    if (!vfc) return;
    try { vidA.cancelVideoFrameCallback(vfc); } catch {}
    try { vidB.cancelVideoFrameCallback(vfc); } catch {}
    vfc = 0;
  };
  // Shared frame compositor for any <video> element (used by Output canvas + live A/B transitions).
  const out2d = els.outcv.getContext("2d");
  const renderVideoCanvas = (srcVid, c2d, ocw, och, dpr, t) => {
    c2d.clearRect(0, 0, ocw, och);
    const mode = effectiveMode();
    if (mode === "layout") {
      if (srcVid === video && !els.lcv.hidden && els.lcv.width) { c2d.drawImage(els.lcv, 0, 0, ocw, och); return; }
      const L = clip.crop.layout, W = outWH[0], H = outWH[1], k = frameW / W, live = srcVid.readyState >= 2 && srcVid.videoWidth > 0 && srcVid.videoHeight > 0;
      const sw = srcVid.videoWidth || src.width || 1920, sh = srcVid.videoHeight || src.height || 1080;
      if (L.bg === "blur_dark") { c2d.fillStyle = "rgba(0,0,0,0.48)"; c2d.fillRect(0, 0, ocw, och); }
      else if (L.bg !== "blur") { c2d.fillStyle = L.bg === "black" ? "#000" : L.color; c2d.fillRect(0, 0, ocw, och); }
      c2d.save();
      applyLayoutMotion(c2d, L.motion, t, len(), ocw, och);
      const border = Math.round(L.border * W / 1080), radius = Math.round(L.radius * W / 1080);
      for (let i = 0; i < L.panes.length; i++) {
        const p = L.panes[i], circle = p.shape === "circle";
        const ps = p.track && p.track.keys.length ? trackAt(p.track.keys, t) : p.src;
        let dw = even(W * p.dst.w), dh = even(H * p.dst.h), dx = Math.floor(W * p.dst.x / 2) * 2, dy = Math.floor(H * p.dst.y / 2) * 2;
        if (circle) { const side = Math.min(dw, dh); dx += Math.floor((dw - side) / 4) * 2; dy += Math.floor((dh - side) / 4) * 2; dw = dh = side; }
        const rw = even(ps.w * sw), rh = even(ps.h * sh);
        if (p.fit === "contain" && !circle) {
          const fit = Math.min(dw / rw, dh / rh), fw = even(rw * fit), fh = even(rh * fit);
          dx += Math.floor((dw - fw) / 2);
          dy += Math.floor((dh - fh) / 2);
          dw = fw; dh = fh;
        }
        const r = Math.min(Number.isFinite(p.radius) ? Math.round(p.radius * W / 1080) : radius, dw / 2, dh / 2);
        if (border) { layPath(c2d, circle, (dx - border) * k * dpr, (dy - border) * k * dpr, (dw + 2 * border) * k * dpr, (dh + 2 * border) * k * dpr, r ? (r + border) * k * dpr : 0); c2d.fillStyle = L.border_color; c2d.fill(); }
        c2d.save();
        layPath(c2d, circle, dx * k * dpr, dy * k * dpr, dw * k * dpr, dh * k * dpr, r * k * dpr);
        c2d.clip();
        if (live) {
          if (p.fit === "contain" && !circle) { c2d.drawImage(srcVid, ps.x * sw, ps.y * sh, ps.w * sw, ps.h * sh, dx * k * dpr, dy * k * dpr, dw * k * dpr, dh * k * dpr); }
          else { const sc = Math.max(dw / rw, dh / rh), vw = dw / sc, vh = dh / sc; c2d.drawImage(srcVid, ps.x * sw + (rw - vw) / 2, ps.y * sh + (rh - vh) / 2, vw, vh, dx * k * dpr, dy * k * dpr, dw * k * dpr, dh * k * dpr); }
        } else { c2d.fillStyle = "#16161a"; c2d.fill(); }
        c2d.restore();
      }
      c2d.restore();
      return;
    }
    if (mode === "split") {
      if (srcVid.readyState >= 2) {
        for (const p of panelGeo) c2d.drawImage(srcVid, p.sx, p.sy, p.vw, p.vh, 0, Math.round(p.top * och), ocw, Math.round(p.h * och));
      }
      return;
    }
    if (srcVid.readyState < 2) return;
    const [W, H] = outSize(fmt), sw = srcVid.videoWidth || src.width || 1920, sh = srcVid.videoHeight || src.height || 1080;
    if (mode === "free") {
      const f = freeGeom(), s = dpr;
      const fr = clip.crop.rect, rw = Math.max(2, Math.trunc(sw * fr.w / 2) * 2), rh = Math.max(2, Math.trunc(sh * fr.h / 2) * 2);
      const rx = Math.trunc(sw * fr.x / 2) * 2, ry = Math.trunc(sh * fr.y / 2) * 2;
      c2d.drawImage(srcVid, rx, ry, rw, rh, Math.round((f.left + f.cl) * s), Math.round((f.top + f.ct) * s), Math.round(f.fw * s), Math.round(f.fh * s));
    } else if (mode === "transform") {
      const tf = clip.crop.transform, k = frameW / W;
      if (tf.bg === "black") { c2d.fillStyle = "#000"; c2d.fillRect(0, 0, ocw, och); }
      const [bx, by, bw, bh] = transformBox(sw, sh, W, H, tf);
      c2d.drawImage(srcVid, 0, 0, sw, sh, bx * k * dpr, by * k * dpr, bw * k * dpr, bh * k * dpr);
    } else if (mode === "blur") {
      const blurMotion = clip.crop.mode === "blur" && clip.crop.keyframes.some((k) => k.length === 4);
      if (blurMotion) {
        const state = cropStateAt(clip.crop.keyframes, t, clip.crop.y, clip.crop.zoom, cropState), base = Math.min(W / sw, H / sh) * state.scale;
        const SW = Math.ceil(sw * base / 2) * 2, SH = Math.ceil(sh * base / 2) * 2, k = frameW / W;
        const left = Math.floor((W - SW) * state.x / 2) * 2 * k * dpr, top = Math.floor((H - SH) * state.y / 2) * 2 * k * dpr;
        c2d.drawImage(srcVid, 0, 0, sw, sh, left, top, SW * k * dpr, SH * k * dpr);
      } else {
        const base = Math.min(ocw / sw, och / sh), dw = sw * base, dh = sh * base;
        c2d.drawImage(srcVid, 0, 0, sw, sh, (ocw - dw) / 2, (och - dh) / 2, dw, dh);
      }
    } else {
      const state = cropStateAt(mode === "center" && !clip.crop.keyframes.some((k) => k.length === 4) ? [] : clip.crop.keyframes, t, clip.crop.y, clip.crop.zoom, cropState);
      const g = geom(state.scale), xpx = Math.max(0, Math.min(g.SW - g.W, state.x * g.SW - g.W / 2)), ypx = (g.SH - g.H) * state.y;
      const left = Math.floor(xpx / 2) * 2, top = Math.floor(ypx / 2) * 2;
      c2d.drawImage(srcVid, left / g.SW * sw, top / g.SH * sh, g.W / g.SW * sw, g.H / g.SH * sh, 0, 0, ocw, och);
    }
  };
  const drawOutput = (t) => {
    if (els.outpane.hidden || !frameW || !frameH) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const ocw = Math.max(1, Math.round(frameW * dpr)), och = Math.max(1, Math.round(frameH * dpr));
    if (els.outcv.width !== ocw || els.outcv.height !== och) { els.outcv.width = ocw; els.outcv.height = och; }
    renderVideoCanvas(video, out2d, ocw, och, dpr, t);
    for (const o of clip.overlays) {
      if (o.kind !== "video") continue;
      const n = ovNodes.get(o.id);
      if (!n || n.hidden || n.readyState < 2) continue;
      out2d.save();
      out2d.globalAlpha = o.opacity ?? 1;
      const w = o.w * ocw, h = w * ((n.videoHeight || 9) / (n.videoWidth || 16));
      out2d.drawImage(n, o.x * ocw - w / 2, o.y * och - h / 2, w, h);
      out2d.restore();
    }
  };
  const vfcLoop = () => {
    vfc = 0;
    if (video.paused || (!panelGeo.length && !layOn)) return;
    if (layOn) drawLayout(rel()); else drawSplit();
    drawOutput(rel());
    vfc = video.requestVideoFrameCallback(vfcLoop);
  };
  if (hasVfc) ctx.defer(stopVfc);
  // Source picker backdrop: the current video frame, so boxes are placed on the clip itself (split or free picker).
  const pick2d = els.spcan.getContext("2d");
  const free2d = els.fcan.getContext("2d");
  const lpick2d = els.lcan.getContext("2d");
  const drawPick = () => {
    const free = !els.cfree.hidden, lay = !els.clayout.hidden;
    if ((els.csplit.hidden && !free && !lay) || video.readyState < 2) return;
    const can = lay ? els.lcan : free ? els.fcan : els.spcan, c2d = lay ? lpick2d : free ? free2d : pick2d;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(can.clientWidth * dpr), ch = Math.round(can.clientHeight * dpr);
    if (!cw || !ch) return;
    if (can.width !== cw || can.height !== ch) { can.width = cw; can.height = ch; }
    c2d.drawImage(video, 0, 0, cw, ch);
  };
  // Tab switches and resizes give the picker a size; redraw then, since paused video fires no events.
  const pickObserver = new ResizeObserver(() => drawPick());
  pickObserver.observe(els.spcan);
  pickObserver.observe(els.fcan);
  pickObserver.observe(els.lcan);
  ctx.defer(() => pickObserver.disconnect());
  const placeLayout = (on) => {
    layOn = on;
    els.lcv.hidden = !on;
    if (!on) { els.lcv.width = els.lcv.height = 0; return; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(frameW * dpr)), ch = Math.max(1, Math.round(frameH * dpr));
    if (els.lcv.width !== cw || els.lcv.height !== ch) { els.lcv.width = cw; els.lcv.height = ch; }
  };
  const placeSplit = (on) => {
    if (layOn) placeLayout(false);
    vidA.style.visibility = vidB.style.visibility = on ? "hidden" : "";
    els.spa.hidden = els.spb.hidden = !on;
    if (!on) {
      panelGeo = [];
      if (hasVfc) stopVfc();
      for (const c of [els.spa, els.spb]) c.width = c.height = 0;
      syncSplitOverlay();
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    panelGeo = splitPanels();
    for (const p of panelGeo) {
      const c = panes[p.key];
      c.style.top = p.top * 100 + "%";
      c.style.height = p.h * 100 + "%";
      const cw = Math.max(1, Math.round(frameW * dpr)), ch = Math.max(1, Math.round(frameH * p.h * dpr));
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    }
    syncSplitOverlay();
  };
  const placeVideo = (t) => {
    const mode = effectiveMode();
    els.frame.classList.toggle("transform-mode", mode === "transform");
    tbox.hidden = mode !== "transform" || previewPick !== "video";
    if (mode === "layout") {
      const bgMode = clip.crop.layout.bg;
      const key = "layout:" + fmt + ":" + frameW + ":" + frameH + ":" + bgMode;
      if (key !== placed) {
        placed = key;
        placeSplit(false);
        video.className = "fill";
        video.style.width = video.style.height = video.style.transform = video.style.clipPath = "";
        vidA.style.visibility = vidB.style.visibility = "hidden";
        placeLayout(true);
        useBg(bgMode === "blur" || bgMode === "blur_dark");
      }
      if (!hasVfc || video.paused) drawLayout(t);
      else if (!vfc) vfc = video.requestVideoFrameCallback(vfcLoop);
      return;
    }
    if (mode === "split") {
      const key = "split:" + fmt + ":" + frameW + ":" + frameH + ":" + video.videoWidth;
      if (key !== placed || splitDirty) {
        placed = key;
        splitDirty = false;
        useBg(false);
        video.className = "fill";
        video.style.width = video.style.height = video.style.transform = video.style.clipPath = "";
        placeSplit(true);
      }
      if (!hasVfc || video.paused) drawSplit();
      else if (!vfc) vfc = video.requestVideoFrameCallback(vfcLoop);
      return;
    }
    if (mode === "free") {
      const f = freeGeom();
      const key = "free:" + [f.vw, f.vh, f.left, f.top, f.cl, f.ct, f.fw, f.fh].map((v) => Math.round(v * 2) / 2).join(":");
      if (key === placed) return;
      placed = key;
      placeSplit(false);
      useBg(true);
      video.className = "crop free";
      video.style.width = f.vw + "px";
      video.style.height = f.vh + "px";
      video.style.transform = "translate(" + f.left + "px, " + f.top + "px)";
      video.style.clipPath = "inset(" + f.ct + "px " + (f.vw - f.cl - f.fw) + "px " + (f.vh - f.ct - f.fh) + "px " + f.cl + "px)";
      syncFreeOverlay();
      return;
    }
    if (mode === "transform") {
      const t = clip.crop.transform, [W, H] = outSize(fmt), k = frameW / W;
      const sw = video.videoWidth || src.width || 1920, sh = video.videoHeight || src.height || 1080;
      const [bx, by, bw, bh] = transformBox(sw, sh, W, H, t);
      const key = "tf:" + [bx, by, bw, bh, frameW, frameH, t.bg].join(":");
      if (key === placed) return;
      placed = key;
      placeSplit(false);
      useBg(t.bg === "blur");
      video.className = "crop";
      video.style.clipPath = "";
      video.style.width = bw * k + "px";
      video.style.height = bh * k + "px";
      video.style.transform = "translate(" + bx * k + "px, " + by * k + "px)";
      Object.assign(tbox.style, { left: bx * k + "px", top: by * k + "px", width: bw * k + "px", height: bh * k + "px" });
      // Corner handles stay reachable when the box spills past the frame.
      const clampIn = (v, max) => Math.max(6, Math.min(max - 6, v));
      for (const h of tbox.children) {
        const cx = clampIn(bx * k + (h.dataset.fh.includes("e") ? bw * k : 0), frameW), cy = clampIn(by * k + (h.dataset.fh.includes("s") ? bh * k : 0), frameH);
        h.style.left = cx - bx * k + "px";
        h.style.top = cy - by * k + "px";
      }
      return;
    }
    let key = "blur", left = 0, top = 0, g = null;
    const blurMotion = mode === "blur" && clip.crop.mode === "blur" && clip.crop.keyframes.some((k) => k.length === 4);
    if (blurMotion) {
      const state = cropStateAt(clip.crop.keyframes, t, clip.crop.y, clip.crop.zoom, cropState), [W, H] = outSize(fmt);
      const sw = src.width || 1920, sh = src.height || 1080, base = Math.min(W / sw, H / sh) * state.scale;
      g = { SW: Math.ceil(sw * base / 2) * 2, SH: Math.ceil(sh * base / 2) * 2, k: frameW / W };
      left = Math.floor((W - g.SW) * state.x / 2) * 2 * g.k;
      top = Math.floor((H - g.SH) * state.y / 2) * 2 * g.k;
      key = "blur-motion:" + [left, top, g.SW, g.SH].join(":");
    } else if (mode !== "blur") {
      const state = cropStateAt(mode === "center" && !clip.crop.keyframes.some((k) => k.length === 4) ? [] : clip.crop.keyframes, t, clip.crop.y, clip.crop.zoom, cropState);
      g = geom(state.scale);
      const x = state.x;
      const xpx = Math.max(0, Math.min(g.SW - g.W, x * g.SW - g.W / 2));
      const ypx = (g.SH - g.H) * state.y;
      left = -Math.floor(xpx / 2) * 2 * g.k;
      top = -Math.floor(ypx / 2) * 2 * g.k;
      key = "crop:" + left + ":" + top + ":" + g.SW + ":" + g.SH;
    }
    if (key === placed) return;
    placed = key;
    video.style.clipPath = "";
    placeSplit(false);
    useBg(mode === "blur");
    if (mode === "blur" && !blurMotion) {
      video.className = "fill";
      video.style.width = video.style.height = video.style.transform = "";
      return;
    }
    video.className = "crop";
    video.style.width = g.SW * g.k + "px";
    video.style.height = g.SH * g.k + "px";
    video.style.transform = "translate(" + left + "px, " + top + "px)";
  };

  // watermark overlay (effective branding; same box math as render)
  const wmUrl = () => "/media/branding/watermark?pid=" + pid + "&v=" + Date.now();
  let wmKey = "";
  const wmState = () => (project.branding_effective || {}).watermark || {};
  const placeMark = () => {
    const wm = wmState();
    if (!els.wm.hidden && frameW) {
      const [W, H] = outSize(fmt);
      placeWm(els.wm, frameW / W, W, H, wm);
      if (!els.outwm.hidden) placeWm(els.outwm, frameW / W, W, H, wm);
    }
  };
  const loadMark = () => {
    const wm = wmState();
    wmKey = wm.enabled + "|" + wm.path;
    els.wm.hidden = els.outwm.hidden = true;
    els.wm.removeAttribute("src");
    els.outwm.removeAttribute("src");
    if (!wm.enabled || !wm.path) return;
    const url = wmUrl();
    els.wm.src = url;
    els.outwm.src = url;
  };
  ctx.on(els.wm, "load", () => { els.wm.hidden = false; els.outwm.hidden = !els.outwm.getAttribute("src"); placeMark(); });
  ctx.on(els.wm, "error", () => { els.wm.hidden = els.outwm.hidden = true; });
  wmDrag(ctx, els.wm, () => { const [W, H] = outSize(fmt); return { k: frameW / W, W, H, wm: wmState() }; },
    ({ x, y }) => {
      project.branding_effective = { ...project.branding_effective, watermark: { ...wmState(), x, y } };
      placeMark();
    },
    () => {
      const { x, y } = wmState();
      saveBranding("watermark", { x, y }, "Posisi logo tersimpan untuk project ini.");
    }, frameGrid);
  wmResize(ctx, els.wm, () => { const [W, H] = outSize(fmt); return { k: frameW / W, W, H, wm: wmState() }; },
    (change) => {
      project.branding_effective = { ...project.branding_effective, watermark: { ...wmState(), ...change } };
      placeMark();
    },
    () => {
      const { x, y, scale } = wmState();
      const r3 = (v) => Math.round(v * 1000) / 1000;
      saveBranding("watermark", { x: r3(x), y: r3(y), scale: r3(scale) }, "Ukuran logo tersimpan untuk project ini.");
    });
  let brandPatch = {}, brandWait = [];
  const saveBranding = (section, patch, note, historyKey) => {
    brandPatch[section] = { ...(brandPatch[section] || {}), ...patch };
    project.branding = { ...(project.branding || {}), [section]: { ...((project.branding || {})[section] || {}), ...patch } };
    record(historyKey || "branding:" + section);
    save.call("branding", () => {
      // Built at send time from the latest override so queued edits never overwrite each other.
      const override = structuredClone(project.branding || {});
      for (const [key, fields] of Object.entries(brandPatch)) override[key] = { ...(override[key] || {}), ...fields };
      brandPatch = {};
      const waiters = brandWait;
      brandWait = [];
      return api("/api/projects/" + pid + "/branding", { method: "PUT", json: override })
        .then((data) => {
          project.branding = data.override || {};
          project.branding_effective = data.effective || {};
          if (ctx.alive) say(els.msg, null, note || "Tersimpan untuk project ini.");
          waiters.forEach((w) => w.res(project.branding_effective));
          if (!waiters.length && ctx.alive) { syncMark(); syncBrandEditors(true); }
        })
        .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); waiters.forEach((w) => w.rej(error)); });
    });
  };
  // Re-read effective branding into the main preview: reload the logo only when its file or switch changed.
  const syncMark = () => {
    const wm = wmState(), key = wm.enabled + "|" + wm.path;
    if (key !== wmKey) loadMark(); else placeMark();
    drawWmTrack();
    drawBrandNote();
  };
  const brandOpts = (sections, extra = {}) => ({
    sections,
    stage: false,
    compact: true,
    data: () => project.branding_effective || {},
    readonly: () => false,
    imageUrl: () => "/media/branding/watermark?pid=" + pid,
    save: (change) => new Promise((res, rej) => {
      brandWait.push({ res, rej });
      for (const [section, fields] of Object.entries(change)) saveBranding(section, fields);
    }).then((effective) => { syncMark(); syncSfxLibraryState(); return effective; }),
    ...extra,
  });
  // Brand tab: same editor as the project page, routed through saveBranding (undoable, one batched PUT).
  const fillBrandTab = brandingEditor(els.brandbox, ctx, brandOpts(root.studio ? ["watermark", "intro", "outro", "seam_handle", "bottom_banner"] : ["watermark", "intro", "outro", "sfx", "seam_handle", "bottom_banner"]));
  let fillSfxTab = null, syncSfxLibraryState = () => {};
  if (root.studio?.els?.sfx) {
    const sfxRoot = el("div", { class: "sfx-panel stack" });
    const libHead = el("div", { class: "sfx-sec-head" }, el("b", { text: "Efek Suara Bawaan" }), el("span", { class: "hint", text: "Klik putar untuk dengarkan, lalu pasang ke slot." }));
    const catRow = el("div", { class: "sfx-cats", role: "tablist", "aria-label": "Kategori SFX" });
    const libList = el("div", { class: "sfx-lib-list" });
    const slotsHead = el("div", { class: "sfx-sec-head" }, el("b", { text: "Slot Aktif & Volume" }));
    const sfxSlotsBox = el("div", { class: "sfx-slots-wrap stack" });
    sfxRoot.append(libHead, catRow, libList, slotsHead, sfxSlotsBox);
    root.studio.els.sfx.replaceChildren(sfxRoot);

    fillSfxTab = brandingEditor(sfxSlotsBox, ctx, brandOpts(["sfx"], { flat: true }));
    let sfxCatalog = [], activeCat = "all";
    const assignBtns = [];
    const SLOTS = [["hook", "Pembuka"], ["transition", "Transisi"], ["click", "Klik"]];

    syncSfxLibraryState = () => {
      const sfxCfg = project.branding_effective?.sfx || {};
      for (const { slot, path, btn } of assignBtns) {
        const active = Boolean(sfxCfg[slot]?.enabled && sfxCfg[slot]?.path === path);
        btn.setAttribute("aria-pressed", String(active));
      }
    };

    const drawSfxCatalog = () => {
      assignBtns.length = 0;
      const cats = [["all", "Semua"]];
      const seen = new Set();
      for (const item of sfxCatalog) {
        if (!seen.has(item.category)) { seen.add(item.category); cats.push([item.category, item.category_label]); }
      }
      catRow.replaceChildren(...cats.map(([key, label]) => {
        const pill = el("button", { type: "button", class: "sfx-cat", role: "tab", "aria-selected": String(key === activeCat), text: label });
        ctx.on(pill, "click", () => { activeCat = key; drawSfxCatalog(); });
        return pill;
      }));
      const items = activeCat === "all" ? sfxCatalog : sfxCatalog.filter((x) => x.category === activeCat);
      libList.replaceChildren(...items.map((item) => {
        const playBtn = el("button", { type: "button", class: "ibtn sfx-play-btn", title: "Putar " + item.name, "aria-label": "Putar " + item.name, innerHTML: icon("play-fill") });
        ctx.on(playBtn, "click", () => playSfxPreview(item.url));
        const assignRow = el("div", { class: "sfx-assign-row" });
        for (const [slot, slotLabel] of SLOTS) {
          const btn = el("button", { type: "button", class: "sfx-assign-btn", text: slotLabel, title: "Pasang ke slot " + slotLabel });
          ctx.on(btn, "click", () => {
            const cur = project.branding_effective?.sfx?.[slot];
            const isSame = Boolean(cur?.enabled && cur?.path === item.path);
            saveBranding("sfx", { [slot]: { enabled: !isSame, path: item.path } });
            if (!isSame) playSfxPreview(item.url);
          });
          assignBtns.push({ slot, path: item.path, btn });
          assignRow.append(btn);
        }
        return el("div", { class: "sfx-lib-row" },
          el("div", { class: "sfx-lib-top" },
            playBtn,
            el("div", { class: "sfx-lib-meta" },
              el("span", { class: "sfx-lib-name", text: item.name }),
              el("span", { class: "sfx-lib-dur", text: item.duration + "s" }))),
          assignRow);
      }));
      syncSfxLibraryState();
    };

    loadSfxLibrary().then((list) => {
      if (!ctx.alive) return;
      sfxCatalog = list;
      drawSfxCatalog();
    }).catch(() => {});
  }
  const syncBrandEditors = (force) => { fillBrandTab(force); fillSfxTab?.(force); syncSfxLibraryState(); };
  const flushBrandEditors = async () => {
    const a = await fillBrandTab.flush();
    const b = fillSfxTab ? await fillSfxTab.flush() : true;
    return a && b;
  };
  const drawBrandNote = () => {
    const b = project.branding_effective || {};
    const on = ["intro", "outro"].filter((key) => b[key] && b[key].enabled).map((key) => key === "intro" ? "Pembuka" : "Penutup");
    els.brandnote.hidden = !on.length;
    els.brandnote.textContent = on.join(" + ") + " aktif";
    els.brandnote.href = "#/p/" + pid;
    els.brandnote.title = "Ditambahkan saat ekspor, tidak tampil di pratinjau. Ubah lewat Brand Kit project.";
  };

  // safe-area guides (editor only, never rendered)
  let guide = store.get("clipx.guide", "none");
  if (guide !== "none" && !GUIDES[guide]) guide = "none";
  els.gzones.checked = store.get("clipx.guideZones", "0") === "1";
  const drawGuides = () => {
    frameGrid.pin(gridMode !== "off");
    const on = fmt === "9:16" && guide !== "none";
    els.guides.toggleAttribute("hidden", !on);
    els.guides.replaceChildren(...(on ? guideSvg(GUIDES[guide], els.gzones.checked) : []));
    els.glist.querySelectorAll("[data-g]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.g === guide)));
    els.gbtn.textContent = guide === "none" ? "Panduan" : GUIDES[guide].name;
    els.gbtn.disabled = fmt !== "9:16";
    els.gbtn.title = fmt === "9:16" ? "Tampilkan panduan aplikasi di atas video" : "Panduan area aman hanya untuk 9:16";
  };
  const popOpen = (open) => {
    els.gpop.hidden = !open;
    els.gbtn.setAttribute("aria-expanded", String(open));
    if (open) {
      els.gpop.classList.remove("pop-flip");
      const pane = els.gwrap.closest(".ed-pane, .stage")?.getBoundingClientRect();
      if (pane && els.gpop.getBoundingClientRect().left < pane.left + 8) els.gpop.classList.add("pop-flip");
    }
  };
  ctx.on(els.gbtn, "click", () => popOpen(els.gpop.hidden));
  ctx.on(els.glist, "click", (event) => {
    const button = event.target.closest("[data-g]");
    if (!button) return;
    guide = button.dataset.g;
    store.set("clipx.guide", guide);
    drawGuides();
    popOpen(false);
    els.gbtn.focus({ preventScroll: true });
  });
  ctx.on(els.gzones, "change", () => { store.set("clipx.guideZones", els.gzones.checked ? "1" : "0"); drawGuides(); });
  ctx.on(document, "pointerdown", (event) => { if (!els.gpop.hidden && !els.gwrap.contains(event.target)) popOpen(false); });
  ctx.on(document, "keydown", (event) => { if (event.key === "Escape" && !els.gpop.hidden) { popOpen(false); els.gbtn.focus({ preventScroll: true }); } });

  // captions
  // hook overlay + Hook tab. Style lives in branding (project override, changed fields only); text/description on the clip.
  clip.hook = clip.hook || "";
  clip.description = clip.description || "";
  const hookStyle = () => ({ ...HOOK_DEFAULT, ...((project.branding_effective || {}).hook || {}) });
  const hookBadge = el("span", { class: "badge hook-score", hidden: true });
  els.hcount.before(hookBadge);
  const hookChoices = el("div", { hidden: true, role: "group", "aria-label": "Pilihan pembuka lain", style: "display:grid;gap:var(--s2);margin-top:var(--s2);overflow-wrap:anywhere" });
  els.hgen.parentElement.after(hookChoices);
  let alternatives = [];
  const drawHookChoices = () => {
    const rows = hookCandidates(alternatives, clip.hook);
    hookChoices.hidden = !rows.length;
    hookChoices.replaceChildren(...rows.map((item, index) => el("button", { type: "button", class: "btn ghost small", "data-hook-choice": index,
      text: item.label, style: "white-space:normal;text-align:left;height:auto" })));
  };
  ctx.on(hookChoices, "click", (event) => {
    const button = event.target.closest("[data-hook-choice]");
    if (!button || els.hgen.disabled) return;
    const item = hookCandidates(alternatives, clip.hook)[Number(button.dataset.hookChoice)];
    if (!item) return;
    alternatives = [{ hook: clip.hook, hook_score: clip.hook_score }, ...alternatives.filter((row) => row.hook !== item.hook)];
    clip.hook = item.hook; clip.hook_score = item.hook_score; hookRevision++;
    patchClip({ hook: clip.hook }, "clip:hook:candidate");
    els.htext.value = clip.hook;
    fillHook(); drawHook(true); drawHookTrack(); drawHookChoices();
  });
  const titleHint = el("p", { class: "title-issues", "aria-live": "polite", hidden: true });
  els.ttitle.after(titleHint);
  const drawTitleHint = () => drawTitleIssues(titleHint, clip.title, clip.hook);
  let hookShown = null;
  let paintedHookStyle = null;
  const drawHook = (force) => {
    const s = force || !paintedHookStyle ? (paintedHookStyle = hookStyle()) : paintedHookStyle;
    const range = clip.timeline?.blocks?.hook, local = range ? ovNow() - range.start : rel();
    const on = Boolean(s.enabled && clip.hook.trim() && frameH && (range ? local >= 0 && ovNow() < range.end : local < s.duration));
    if (!force && on === hookShown) {
      if (on) { animateHook(els.hook, local); animateHook(els.outhook, local); }
      return;
    }
    hookShown = on;
    els.hook.hidden = els.outhook.hidden = !on;
    if (on) {
      paintHook(els.hook, s, clip.hook.trim(), frameH / 1920);
      animateHook(els.hook, local);
      paintHook(els.outhook, s, clip.hook.trim(), frameH / 1920);
      animateHook(els.outhook, local);
    }
  };
  const setHook = (patch, note, historyKey) => {
    project.branding_effective = { ...project.branding_effective, hook: { ...hookStyle(), ...patch } };
    saveBranding("hook", patch, note, historyKey);
    hookPresets.refresh(hookStyle());
    drawHook(true);
    drawHookTrack();
  };
  // Hook-only controls extend the existing tab without changing its text/description fields.
  els.hshape.querySelector('[data-shape="box"]').textContent = "Kotak per baris";
  els.hshape.insertBefore(el("button", { type: "button", "data-shape": "block", text: "Satu kotak" }), els.hshape.children[1]);
  const hookAlign = el("div", { class: "seg", role: "group", "aria-label": "Perataan pembuka" },
    ...["left", "center", "right"].map((value) => el("button", { type: "button", "data-align": value, text: { left: "Kiri", center: "Tengah", right: "Kanan" }[value] })));
  const hookSpacing = el("div", { class: "row" });
  const hookPills = el("div", { class: "animation-pills", role: "group", "aria-label": "Animasi hook" },
    ...[["slam", "Hentak"], ["bounce", "Pantul"], ["pop", "Muncul"], ["slide_up", "Geser Atas"], ["slide_down", "Geser Bawah"], ["blur_in", "Fokus Blur"], ["shake", "Guncang"], ["none", "Diam"]].map(([v, text]) =>
      el("button", { class: "chip", type: "button", "data-hook-animation": v, text })));
  ctx.on(hookPills, "click", (event) => { const b = event.target.closest("[data-hook-animation]"); if (b) { setHook({ animation: b.dataset.hookAnimation }); fillHook(); } });
  const hookMicroZoom = el("input", { type: "checkbox" });
  ctx.on(hookMicroZoom, "change", () => setHook({ micro_zoom: hookMicroZoom.checked }));
  els.hshape.parentElement.after(hookPills, el("label", { class: "check" }, hookMicroZoom, " Zoom kecil saat Hentak"));
  for (const [key, label, max, step] of [["line_spacing", "Jarak baris", 100, 1], ["letter_spacing", "Jarak huruf", 30, 0.5], ["padding", "Ruang kotak", 0.5, 0.01], ["radius", "Lengkung sudut", 1, 0.01]]) {
    const id = "h-" + key;
    hookSpacing.append(el("div", { class: "field" }, el("label", { for: id }, label, " ", el("span", { class: "opt", "data-hv": key })),
      el("input", { class: "input", type: "range", id, min: 0, max, step, "data-h": key })));
  }
  els.hshape.parentElement.after(el("div", { class: "field" }, el("span", { class: "label", text: "Perataan" }), hookAlign), hookSpacing);
  const hookSfxOn = el("input", { type: "checkbox", class: "sw", "aria-label": "Aktifkan suara pembuka" });
  const hookSfxSel = el("select", { class: "input", "aria-label": "Pilih efek suara pembuka" }, el("option", { value: "", text: "Tanpa suara" }));
  const hookSfxPlay = el("button", { type: "button", class: "ibtn", title: "Putar pratinjau suara", "aria-label": "Putar pratinjau suara", innerHTML: icon("play-fill") });
  const hookSfxRec = el("button", { type: "button", class: "btn small hook-sfx-rec", hidden: true });
  const hookSfxBox = el("div", { class: "hook-sfx-box" },
    el("label", { class: "brand-head" }, hookSfxOn, el("span", {}, el("b", { text: "Efek suara pembuka (SFX)" }), el("span", { class: "hint", text: "Diputar saat hook muncul di awal klip." }))),
    el("div", { class: "sfx-pick-row" }, hookSfxSel, hookSfxPlay),
    hookSfxRec);
  $("#tp-hook", r).append(hookSfxBox);
  let sfxItems = [];
  let suggestedSfxId = "";
  const syncHookSfxUi = () => {
    const cur = project.branding_effective?.sfx?.hook || {};
    hookSfxOn.checked = Boolean(cur.enabled);
    const match = sfxItems.find((x) => x.path === cur.path);
    const customOpt = hookSfxSel.querySelector('option[value="__custom__"]');
    if (cur.path && !match) {
      if (!customOpt) hookSfxSel.append(el("option", { value: "__custom__", text: "File khusus: " + cur.path.split(/[\\/]/).pop() }));
      hookSfxSel.value = "__custom__";
    } else {
      if (customOpt) customOpt.remove();
      hookSfxSel.value = match ? match.id : "";
    }
    hookSfxPlay.disabled = !match;
    const rec = sfxItems.find((x) => x.id === suggestedSfxId);
    hookSfxRec.hidden = !rec || (cur.enabled && cur.path === rec.path);
    if (rec) hookSfxRec.textContent = "Pakai SFX pasangan: " + rec.name;
  };
  const applyHookSfx = (patch) => {
    const next = { enabled: false, path: "", ...(project.branding_effective?.sfx?.hook || {}), ...patch };
    if (next.enabled && !next.path) { say(els.msg, false, "Pilih efek suara pembuka terlebih dahulu."); syncHookSfxUi(); return; }
    project.branding_effective = { ...project.branding_effective, sfx: { ...(project.branding_effective?.sfx || {}), hook: next } };
    saveBranding("sfx", { hook: next }, next.enabled ? "Efek suara pembuka aktif." : "Efek suara pembuka nonaktif.", "branding:sfx:hook");
    syncHookSfxUi();
  };
  ctx.on(hookSfxOn, "change", () => applyHookSfx({ enabled: hookSfxOn.checked }));
  ctx.on(hookSfxSel, "change", () => {
    const val = hookSfxSel.value;
    if (!val) { applyHookSfx({ enabled: false, path: "" }); return; }
    const item = sfxItems.find((x) => x.id === val);
    if (item) { applyHookSfx({ enabled: true, path: item.path }); playSfxPreview(item.url); }
  });
  ctx.on(hookSfxPlay, "click", () => {
    const item = sfxItems.find((x) => x.id === hookSfxSel.value);
    if (item) playSfxPreview(item.url);
  });
  ctx.on(hookSfxRec, "click", () => {
    const item = sfxItems.find((x) => x.id === suggestedSfxId);
    if (item) { applyHookSfx({ enabled: true, path: item.path }); playSfxPreview(item.url); }
  });
  loadSfxLibrary().then((list) => {
    if (!ctx.alive) return;
    sfxItems = list;
    const groups = new Map();
    for (const item of list) {
      if (!groups.has(item.category_label)) groups.set(item.category_label, []);
      groups.get(item.category_label).push(item);
    }
    const opts = [el("option", { value: "", text: "Tanpa suara" })];
    for (const [label, arr] of groups) {
      const grp = el("optgroup", { label });
      for (const item of arr) grp.append(el("option", { value: item.id, text: item.name + " (" + item.duration + "s)" }));
      opts.push(grp);
    }
    hookSfxSel.replaceChildren(...opts);
    syncHookSfxUi();
  }).catch(() => {});
  const hookInputs = [...r.querySelectorAll("[data-h]")];
  const hookPresets = presetPicker("hook", (patch, preset) => { suggestedSfxId = preset.recommended_sfx || ""; setHook(patch, undefined, "hook-preset:" + preset.name); fillHook(); }, ctx);
  els.hookpresets.append(hookPresets.root);
  fontPicker(ctx, $("[data-h=font]", r), () => hookStyle().font);
  const hookLabel = (key, v) => key === "tilt" ? v + " deg" : key === "duration" ? Number(v).toFixed(1) + "s" : key === "size" ? String(Math.round(v))
    : ["line_spacing", "letter_spacing"].includes(key) ? v + "px" : Math.round(v * 100) + "%";
  const counts = () => {
    els.hcount.textContent = clip.hook.length + "/120";
    els.dcount.textContent = clip.description.length + "/2200";
    drawHookScore(hookBadge, clip);
    drawTitleHint();
  };
  const fillHook = () => {
    const s = hookStyle();
    hookPills.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.hookAnimation === (s.animation || "none"))));
    hookMicroZoom.checked = !!s.micro_zoom;
    hookMicroZoom.disabled = s.animation !== "slam";
    hookPresets.refresh(s);
    els.hon.checked = Boolean(s.enabled);
    if (document.activeElement !== els.htext) els.htext.value = clip.hook;
    if (document.activeElement !== els.desc) els.desc.value = clip.description;
    const font = $("[data-h=font]", r);
    if (![...font.options].some((o) => o.value === s.font)) font.append(el("option", { value: s.font, text: s.font }));
    for (const input of hookInputs) {
      const key = input.dataset.h;
      input.value = input.type === "color" ? String(s[key]).toLowerCase() : s[key];
      const label = $("[data-hv=" + key + "]", r);
      if (label) label.textContent = hookLabel(key, s[key]);
    }
    els.hshape.querySelectorAll("[data-shape]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shape === s.shape)));
    hookAlign.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.align === s.align)));
    syncHookSfxUi();
    counts();
  };
  ctx.on(els.hon, "change", () => setHook({ enabled: els.hon.checked }, els.hon.checked ? "Hook aktif untuk project ini." : "Hook nonaktif untuk project ini."));
  ctx.on(els.hshape, "click", (event) => {
    const button = event.target.closest("[data-shape]");
    if (!button) return;
    setHook({ shape: button.dataset.shape });
    fillHook();
  });
  ctx.on(hookAlign, "click", (event) => {
    const button = event.target.closest("[data-align]");
    if (button) { setHook({ align: button.dataset.align }); fillHook(); }
  });
  for (const input of hookInputs) {
    ctx.on(input, input.tagName === "SELECT" ? "change" : "input", () => {
      const key = input.dataset.h;
      const value = input.type === "range" ? Number(input.value) : input.type === "color" ? input.value.toUpperCase() : input.value;
      const label = $("[data-hv=" + key + "]", r);
      if (label) label.textContent = hookLabel(key, value);
      setHook({ [key]: value });
    });
  }
  ctx.on(els.htext, "input", () => { clip.hook = els.htext.value; hookRevision++; delete clip.hook_score; counts(); patchClip({ hook: clip.hook }); drawHook(true); drawHookTrack(); });
  ctx.on(els.desc, "input", () => { clip.description = els.desc.value; counts(); patchClip({ description: clip.description }); });
  ctx.on(els.dcopy, "click", async () => {
    say(els.msg, ...(await copyText(els.desc.value) ? [true, "Deskripsi disalin."] : [false, "Gagal menyalin. Pilih teks lalu tekan Ctrl+C."]));
  });
  const regenerate = async (field, button, input) => {
    const label = button.textContent;
    button.disabled = input.disabled = true;
    button.textContent = typeof window.tr === "function" ? window.tr("Menulis...") : "Menulis...";
    try {
      await save.flush();
      const next = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/hook", { method: "POST", json: { fields: [field] } });
      clip[field] = next[field] || "";
      if (field === "hook") { hookRevision++; clip.hook_score = next.hook_score; alternatives = next.hook_candidates || []; drawHookChoices(); }
      record("clip:" + field + ":regenerate");
      fillHook();
      drawHook(true);
      say(els.msg, true, field === "hook" ? (next.hook_retained ? "Pembuka saat ini tetap mendapat skor tertinggi. Pilihan lain di bawah." : "Pembuka berskor tertinggi dipilih. Pilihan lain di bawah.") : "Deskripsi baru selesai ditulis.");
    } catch (error) {
      if (ctx.alive) say(els.msg, false, aiError(error));
    } finally {
      if (ctx.alive) { button.disabled = input.disabled = false; button.textContent = label; if (field === "hook") els.htext.value = clip.hook; else els.desc.value = clip.description; }
    }
  };
  ctx.on(els.hgen, "click", () => regenerate("hook", els.hgen, els.htext));
  ctx.on(els.dgen, "click", () => regenerate("description", els.dgen, els.desc));

  // captions
  // Render order (build_ass with tracks): chunk every remapped word, then drop chunks of hidden/missing speakers.
  const capWords = () => clip.timeline ? TL.remapWords(words, tlPlan(), clip.timeline.speakers, clip.timeline.breaks, clip.timeline.segments, clip.timeline.captions).map((w) => ({ ...w, occ: clip.timeline.segments[w.run].id + ":" + w.i })) : null;
  // Caption clock: source-relative for legacy clips, output time on a timeline (events are built in that space).
  const capNow = () => clip.timeline ? ovNow() : video.currentTime - clip.start;
  const rebuildEvents = () => {
    const s = style(), mapped = capWords();
    events = mapped ? timelineCaptionEvents(mapped, clip.timeline.tracks, outLen(), Math.trunc(s.max_words), s.words, s.phrase_gap, clip.timeline.captions) : captionEvents(words, clip.start, clip.end, Math.trunc(s.max_words), s.words, s.phrase_gap);
    shownEvent = -2; drawBlocks(); drawSuggestions();
  };
  const findEvent = (t) => {
    if (clip.timeline?.captions) return events.reduce((best, ev, i) => ev.s <= t && t < ev.e && (best < 0 || ev.layer >= events[best].layer) ? i : best, -1);
    let lo = 0, hi = events.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].e <= t) lo = mid + 1;
      else if (events[mid].s > t) hi = mid - 1;
      else return mid;
    }
    return -1;
  };
  const capHandle = el("span", { class: "cap-size", title: "Seret untuk mengubah ukuran" });
  const occurrenceCaps = new Map();
  ctx.defer(() => { for (const n of occurrenceCaps.values()) n.remove(); occurrenceCaps.clear(); });
  const paintOccurrences = (t, primary) => {
    const live = new Set();
    if (clip.timeline?.captions) events.forEach((ev, i) => {
      if (i === primary || !(ev.s <= t && t < ev.e)) return;
      const key = ev.occ || String(i); live.add(key);
      let n = occurrenceCaps.get(key);
      if (!n) { n = el("div", { class: "cap", "aria-hidden": "true" }); n.style.pointerEvents = "none"; els.cap.parentElement.append(n); occurrenceCaps.set(key, n); }
      const keyFrame = i + ":" + frameH + ":" + JSON.stringify(ev.visual) + ":" + JSON.stringify(style());
      const changed = n.hidden || n.dataset.eventKey !== keyFrame;
      n.hidden = false; n.dataset.captionLayer = String(ev.layer);
      if (changed) { drawCaption(i, n); n.dataset.eventKey = keyFrame; }
    });
    for (const [key, n] of occurrenceCaps) if (!live.has(key)) n.hidden = true;
  };
  let typeSpan = null, typeText = "", typeStart = 0, typeDuration = 0;
  const updateTypewriter = (t) => {
    if (!typeSpan) return;
    const text = typewriterText(typeText, t - typeStart, typeDuration);
    if (typeSpan.firstChild.data !== text) typeSpan.firstChild.data = text;
  };
  const drawCaption = (index, cap = els.cap) => {
    const s = { ...style(), ...(events[index]?.visual || {}) };
    const scale = frameH / 1920;
    cap.style.top = Math.max(0, Math.min(1, s.position)) * 100 + "%";
    cap.style.left = Math.max(0, Math.min(1, s.x ?? 0.5)) * 100 + "%";
    cap.style.fontFamily = '"' + s.font + '", "Arial Black", sans-serif';
    cap.style.fontSize = s.size * scale * fontScale(s.font, s.bold) + "px";
    cap.style.color = s.color;
    if (cap === els.cap) typeSpan = null;
    if (index < 0) { cap.replaceChildren(); return; }
    const event = events[index];
    const tcolor = event.color || null;
    const lineAnimClass = { rise: " a-rise", fade: " a-fade", bounce: " a-bounce", slide_left: " a-slide-left", slide_right: " a-slide-right", blur_in: " a-blur-in" }[s.animation] || "";
    const line = el("span", { class: "line" + lineAnimClass });
    const animSlug = String(s.animation || "none").replace(/_/g, "-");
    event.chunk.forEach((word, k) => {
      if (["type", "typewriter"].includes(s.animation) && k > event.index) return;
      const o = (s.words || {})[String(word.i)] || {};
      const active = k === event.index;
      const span = el("span", { class: "w" + (active ? " on a-" + animSlug : ""), text: captionCase(word.w, o.case ?? s.case) });
      span.style.color = o.color || (active ? s.active_color : tcolor || s.color);
      span.style.fontWeight = (o.bold ?? s.bold) ? "900" : "400";
      if (o.size) span.style.fontSize = o.size + "em";
      span.style.webkitTextStroke = (s.outline * scale * 2) + "px " + s.outline_color;
      span.style.textShadow = s.shadow ? (s.shadow * scale) + "px " + (s.shadow * scale) + "px 0 rgba(0,0,0,.37)" : "none";
      Object.assign(span.style, captionWordPreview(s, o, active, scale));
       if (active && s.animation === "typewriter" && cap === els.cap) {
        typeSpan = span; typeText = span.textContent; typeStart = event.s; typeDuration = Math.min(word.e, event.e) - event.s;
        updateTypewriter(capNow());
      }
      line.append(span);
    });
    cap.dataset.captionLayer = String(event.layer || 0);
    cap.replaceChildren(line, ...(cap === els.cap ? [capHandle] : []));
  };

  // words list (chunked)
  let wordNodes = new Map();
  let clipWords = [];
  let wordLimit = WORD_CHUNK;
  const drawWords = () => {
    const s = style();
    clipWords = words.filter((word) => word.e > clip.start && word.s < clip.end);
    els.words.replaceChildren();
    els.words.setAttribute("role", "listbox");
    els.words.setAttribute("aria-label", "Kata transkrip");
    wordNodes = new Map();
    if (!clipWords.length) { els.words.append(el("span", { class: "hint", text: "Belum ada kata di rentang ini. Tambahkan di posisi putar." })); return; }
    for (const word of clipWords.slice(0, wordLimit)) {
      const node = el("div", { class: "wrow" + ((s.words || {})[word.i] ? " styled" : ""), role: "option", tabindex: "0", "data-i": word.i, "aria-selected": String(wordSel === word.i) },
        el("small", { class: "wt-time", text: (word.s - clip.start).toFixed(2) }),
        el("span", { class: "wt", text: word.w }),
        el("button", { type: "button", class: "ibtn wdel", "data-del": word.i, "aria-label": "Hapus kata", title: "Hapus kata (Delete)", innerHTML: icon("trash") }));
      wordNodes.set(word.i, node);
      els.words.append(node);
    }
    if (clipWords.length > wordLimit) els.words.append(el("button", { type: "button", class: "btn small", text: "Tampilkan lagi (" + (clipWords.length - wordLimit) + ")", "data-more": "1" }));
  };
  const markWord = (t) => {
    const event = shownEvent >= 0 ? events[shownEvent] : null;
    const i = event ? event.chunk[event.index].i : -1;
    if (i === shownWord) return;
    if (wordNodes.has(shownWord)) wordNodes.get(shownWord).classList.remove("now");
    if (wordNodes.has(i)) wordNodes.get(i).classList.add("now");
    shownWord = i;
  };

  // paint one frame
  const rel = () => Math.max(0, Math.min(len(), video.currentTime - clip.start));
  // Timeline window uses output seconds; source-backed rows map through the cuts once.
  const tl = { ws: 0, we: 1, vw: 0, vh: 0, zoom: 1 };
  const tlWin = () => {
    const pad = Math.min(10, len());
    tl.ws = -Math.min(clip.start, pad);
    tl.we = outLen() + Math.min(pad, Math.max(0, (src.duration || clip.end + pad) - clip.end));
    if (tl.we <= tl.ws) tl.we = tl.ws + 1;
  };
  const pctOut = (t) => ((t - tl.ws) / (tl.we - tl.ws)) * 100;
  const pctAt = (t) => pctOut(srcToOut(clip.cuts, t, clip.start));
  const spanOut = (node, a, b) => { node.style.left = pctOut(a) + "%"; node.style.width = Math.max(0, pctOut(b) - pctOut(a)) + "%"; };
  const span = (node, a, b) => { node.style.left = pctAt(a) + "%"; node.style.width = Math.max(0, pctAt(b) - pctAt(a)) + "%"; };
  const tlPx = () => tl.vw * tl.zoom;
  const pps = () => tlPx() / (tl.we - tl.ws);
  const rulerLabel = (t, step) => {
    const a = Math.round(Math.abs(t) * 100) / 100, m = Math.floor(a / 60), s = a - m * 60;
    return (t < 0 ? "-" : "") + m + ":" + (step >= 1 ? String(Math.floor(s + 1e-6)).padStart(2, "0") : s.toFixed(2).padStart(5, "0"));
  };
  const drawRuler = () => {
    const kfs = [...els.timeline.querySelectorAll(".kf")], px = pps();
    if (!(px > 0)) return;
    const step = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((s) => s * px >= 90) || 3600;
    const ticks = [];
    // Round to whole steps from the clip start so float drift never skips or doubles a label.
    const left = tl.ws + els.tlscroll.scrollLeft / px, right = left + tl.vw / px;
    for (let n = Math.ceil((left - step) / step - 1e-6); n * step <= Math.min(tl.we, right + step) + 1e-6; n++) {
      const t = n * step;
      const node = el("span", { class: "tl-tick", text: rulerLabel(t, step) });
      node.style.left = pctOut(t) + "%";
      ticks.push(node);
    }
    // Minor ticks: one repeating background tile per subdivision, aligned to the clip start.
    const minor = (step * px) / (step * px >= 150 ? 10 : 5);
    const off = ((-tl.ws * px) % minor + minor) % minor;
    els.timeline.style.backgroundSize = minor + "px 5px";
    els.timeline.style.backgroundPosition = off + "px 100%";
    els.timeline.replaceChildren(...ticks, ...kfs);
  };
  // filmstrip: one sprite of n frames over [ss, se]; each slot shows its frame centred at track height.
  let strip = null, stripUrl = "", wave = null, mediaSeq = 0, mediaBusy = false, mediaAgain = false;
  const mediaCache = new Map();
  const mediaWindow = () => {
    const px = pps(), left = els.tlscroll.scrollLeft;
    return { a: Math.max(0, tl.ws + left / px), b: Math.min(outLen(), tl.ws + (left + tl.vw) / px) };
  };
  ctx.defer(() => { mediaSeq++; for (const value of mediaCache.values()) if (value.url) URL.revokeObjectURL(value.url); });
  const drawStrip = () => {
    if (!strip) { els.tstrip.replaceChildren(); return; }
    if (!(pps() > 0)) return;
    const { a, b } = mediaWindow();
    const h = els.tstrip.clientHeight || 40;
    const fdw = (h * strip.fw) / strip.fh, first = Math.max(0, Math.floor(a * pps() / fdw)), end = Math.ceil(Math.max(a, b) * pps() / fdw);
    const count = Math.max(0, end - first);
    spanOut(els.tstrip, first * fdw / pps(), Math.min(outLen(), end * fdw / pps()));
    if (els.tstrip.children.length !== count) {
      els.tstrip.replaceChildren(...Array.from({ length: count }, () => el("i")));
    }
    [...els.tstrip.children].forEach((node, k) => {
      const t = outToSrc(clip.cuts, (first + k + 0.5) * fdw / pps(), clip.start);
      const frame = Math.max(0, Math.min(strip.n - 1, Math.floor((t - strip.s) / (strip.e - strip.s) * strip.n)));
      node.style.backgroundImage = "url(" + stripUrl + ")";
      node.style.backgroundSize = fdw * strip.n + "px " + h + "px";
      node.style.width = fdw + "px";
      node.style.backgroundPosition = (-frame * fdw) + "px 0";
    });
  };
  const drawWave = () => {
    const c = els.twave;
    if (!wave || !wave.peaks.length) { c.hidden = true; return; }
    if (!(pps() > 0)) return;
    c.hidden = false;
    const { a, b } = mediaWindow();
    const w = Math.max(1, Math.min(Math.ceil(tl.vw), Math.ceil(Math.max(0, b - a) * pps()))), h = Math.max(1, c.clientHeight || 24);
    c.style.left = pctOut(a) + "%";
    c.style.width = w + "px";
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext("2d"), n = wave.peaks.length;
    g.clearRect(0, 0, w, h);
    g.fillStyle = getComputedStyle(els.ed).getPropertyValue("--accent-secondary").trim();
    for (let x = 0; x < w; x++) {
      const t = outToSrc(clip.cuts, a + x / pps(), clip.start);
      const p = Math.max(0, Math.min(1, wave.peaks[Math.max(0, Math.min(n - 1, Math.floor((t - wave.start) / (wave.end - wave.start) * n)))] || 0));
      const bh = Math.max(1, Math.min(h, p * h * volumeGain(clip.volume_keys, t)));
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
    g.strokeStyle = getComputedStyle(els.ed).getPropertyValue("--accent-primary").trim(); g.lineWidth = 1.5; g.beginPath();
    for (let x = 0; x < w; x++) {
      const gain = volumeGain(clip.volume_keys, outToSrc(clip.cuts, a + x / pps(), clip.start));
      const y = h - 3 - gain / 2 * (h - 6);
      if (x) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  };
  let audioContext = null, audioSourceA = null, audioSourceB = null, audioGain = null, audioKey = -1;
  const previewGain = () => { if (audioGain) audioGain.gain.value = volumeGain(clip.volume_keys, video.currentTime); };
  const ensureAudio = () => {
    if (!clip.volume_keys.length && !audioContext) return;
    try {
      if (!audioContext) {
        audioContext = new AudioContext();
        audioGain = audioContext.createGain();
        audioSourceA = audioContext.createMediaElementSource(vidA);
        audioSourceB = audioContext.createMediaElementSource(vidB);
        audioSourceA.connect(audioGain);
        audioSourceB.connect(audioGain);
        audioGain.connect(audioContext.destination);
      }
      previewGain(); audioContext.resume().catch((error) => say(els.msg, false, error.message));
    } catch (error) { say(els.msg, false, "Pratinjau audio: " + error.message); }
  };
  ctx.defer(() => { audioSourceA?.disconnect(); audioSourceB?.disconnect(); audioGain?.disconnect(); if (audioContext) audioContext.close().catch(() => {}); });
  const keyButton = el("button", { class: "ibtn audio-key-toggle", type: "button", "aria-label": "Titik volume", "data-tip": "Tambah/hapus titik volume (atau klik ganda track audio)", innerHTML: icon("soundwave") });
  const keyLayer = el("div", { class: "audio-keys" });
  const keyReadout = el("output", { class: "audio-gain-readout", hidden: true });
  els.taudio.append(keyLayer, keyReadout);
  ctx.defer(() => { keyButton.remove(); keyLayer.remove(); keyReadout.remove(); });
  const drawAudioKeys = () => {
    keyLayer.replaceChildren(...clip.volume_keys.flatMap((key, i) => {
      if (key.t < clip.start || key.t > clip.end || clip.cuts.some(([a, b]) => key.t > a && key.t < b)) return [];
      const n = el("button", { class: "audio-key" + (audioKey === i ? " sel" : ""), type: "button", "data-audio-key": i, "aria-label": "Titik volume " + clock(key.t, true) + ", " + Math.round(key.gain * 100) + "%", title: Math.round(key.gain * 100) + "%" });
      n.style.left = pctAt(key.t) + "%"; n.style.top = (100 - key.gain * 50) + "%";
      return [n];
    }));
    keyButton.setAttribute("aria-pressed", String(clip.volume_keys.some((k) => Math.abs(k.t - video.currentTime) < .015)));
  };
  const saveAudioKeys = () => { patchClip({ volume_keys: clip.volume_keys }, "clip:volume_keys"); drawWave(); drawAudioKeys(); ensureAudio(); };
  const deleteAudioKey = () => { if (audioKey < 0) return; clip.volume_keys.splice(audioKey, 1); audioKey = -1; saveAudioKeys(); };
  const toggleAudioKeyAt = (rawT, addOnly = false) => {
    const t = r3t(Math.max(clip.start, Math.min(clip.end, rawT))), i = clip.volume_keys.findIndex((k) => Math.abs(k.t - t) < .015);
    if (i >= 0) { if (addOnly) { audioKey = i; drawAudioKeys(); return; } audioKey = i; deleteAudioKey(); return; }
    if (clip.volume_keys.length >= 200) { say(els.msg, false, "Maksimal 200 titik volume per klip."); return; }
    const key = { t, gain: volumeGain(clip.volume_keys, t) };
    clip.volume_keys.push(key); clip.volume_keys.sort((a, b) => a.t - b.t); audioKey = clip.volume_keys.indexOf(key); saveAudioKeys();
  };
  ctx.on(keyButton, "click", () => toggleAudioKeyAt(video.currentTime));
  ctx.on(els.taudio, "dblclick", (event) => {
    if (event.target.closest("[data-taud], [data-audio-key]")) return;
    toggleAudioKeyAt(tAt(event.clientX), true);
  });
  ctx.on(keyLayer, "focusin", (event) => {
    const key = event.target.closest("[data-audio-key]");
    if (key) { audioKey = Number(key.dataset.audioKey); keyLayer.querySelectorAll(".audio-key").forEach((n) => n.classList.toggle("sel", n === key)); }
  });
  const loadMedia = async () => {
    if (!ctx.alive) return;
    if (mediaBusy) { mediaAgain = true; return; }
    mediaBusy = true;
    const seq = ++mediaSeq;
    const q = "s=" + clip.start + "&e=" + clip.end;
    // ponytail: existing sprite/peak endpoints cap at 40/2000; add source-window sprites for finer sampling.
    const density = outLen() * pps(), frames = density > 2400 ? 40 : density > 1000 ? 24 : 12;
    const peaks = density > 1200 ? 2000 : density > 600 ? 1200 : 600;
    const skey = q + ":strip:" + frames, wkey = q + ":wave:" + peaks;
    let url = "";
    try {
      const cached = mediaCache.get(skey);
      if (cached) { strip = cached.strip; stripUrl = cached.url; drawStrip(); }
      else {
      const res = await fetch("/media/" + pid + "/clips/" + cid + "/strip.jpg?n=" + frames + "&h=72&" + q, { signal: ctx.signal });
      if (res.ok) {
        const blob = await res.blob();
        const img = new Image();
        url = URL.createObjectURL(blob);
        img.src = url;
        await img.decode();
        if (seq !== mediaSeq || !ctx.alive) { URL.revokeObjectURL(url); url = ""; mediaBusy = false; return; }
        stripUrl = url;
        const ss = Number(res.headers.get("X-Strip-Start")), se = Number(res.headers.get("X-Strip-End"));
        strip = { s: Number.isFinite(ss) ? ss : clip.start, e: Number.isFinite(se) && se > ss ? se : clip.end, n: frames, fw: img.naturalWidth / frames, fh: img.naturalHeight };
        mediaCache.set(skey, { strip, url });
        drawStrip();
      }
      }
    } catch {
      // decode() can reject: drop the blob unless it already became the live strip.
      if (url && url !== stripUrl) URL.revokeObjectURL(url);
    }
    try {
      const data = mediaCache.get(wkey) || await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/wave?n=" + peaks + "&" + q);
      if (seq !== mediaSeq || !ctx.alive) { mediaBusy = false; return; }
      wave = data && Array.isArray(data.peaks) ? data : null;
      if (wave) mediaCache.set(wkey, wave);
      drawWave();
      if (clip.timeline?.audio?.length) drawTlTracks();
    } catch {}
    // Bound old trim/density cache entries, retaining current media until replacement arrives.
    while (mediaCache.size > 12) {
      const [key, value] = mediaCache.entries().next().value;
      mediaCache.delete(key);
      if (value.url === stripUrl) { mediaCache.set(key, value); continue; }
      if (value.url) URL.revokeObjectURL(value.url);
    }
    mediaBusy = false;
    if (mediaAgain && ctx.alive) { mediaAgain = false; reloadMedia(); }
  };
  const mediaLater = debouncer(700);
  ctx.defer(() => mediaLater.cancel());
  // Media endpoints read the saved clip, so wait for the trim PATCH first.
  const reloadMedia = () => mediaLater.call("m", async () => { await save.flush(); if (ctx.alive) loadMedia(); });
  // One timeline block per word; tlSel uses the same ids as the Words panel.
  let blocks = [];
  const tlSel = new Set();
  const markSel = () => {
    els.ttext.querySelectorAll(".tl-blk").forEach((node) => { const b = blocks[node.dataset.b]; node.classList.toggle("sel", Boolean(b && tlSel.has(b.key ?? b.ids[0]))); });
    if (!clip.timeline && tlSel.size === 1 && !tlSel.has(wordSel)) selectWord([...tlSel][0], false);
    r.querySelector(".tl-speaker")?.toggleAttribute("disabled", !tlSel.size);
    fillStyle();
  };
  const setSel = (keys, add = false) => { if (!add) tlSel.clear(); for (const k of keys) tlSel.add(k); markSel(); };
  const drawBlocks = () => {
    blocks = [];
    if (clip.timeline) {
      const rows = clip.timeline.tracks.filter((t) => t.type === "text"), seen = new Set();
      for (const ev of events) {
        if (seen.has(ev.chunk)) continue;
        seen.add(ev.chunk);
        const last = events.filter((x) => x.chunk === ev.chunk).pop();
        blocks.push({ key: ev.occ, chunk: ev.chunk, s: ev.s, e: last.e, ids: ev.chunk.map((w) => w.i), text: ev.chunk.map((w) => w.w).join(" "), sp: ev.sp, track_id: ev.track_id, run: ev.chunk[0].run, out: true });
      }
      const n = rows.length || 1;
      els.ttext.replaceChildren(...blocks.map((b, k) => {
        const row = Math.max(0, rows.findIndex((t) => t.speaker === b.sp)), t = rows[row];
        const node = el("div", { class: "tl-blk tl-cblk" + (tlSel.has(b.key) ? " sel" : ""), "data-b": k, title: b.text + " · Pembicara " + b.sp },
          el("i", { class: "tl-e", "data-edge": "l" }), el("span", { text: b.text }), el("i", { class: "tl-e", "data-edge": "r" }));
        spanOut(node, b.s, b.e);
        Object.assign(node.style, { top: "calc(" + row * 100 / n + "% + 2px)", height: "calc(" + 100 / n + "% - 4px)", bottom: "auto", borderLeft: "3px solid " + ((t && t.color) || SPEAKER_COLORS[b.sp - 1]) });
        return node;
      }));
      tinyBlocks();
      return;
    }
    for (let k = 0; k < words.length; k++) {
      const word = words[k];
      const a = Math.max(clip.start, word.s), b = Math.min(clip.end, wordEnd(word, words[k + 1]));
      if (b <= a || srcToOut(clip.cuts, b, clip.start) <= srcToOut(clip.cuts, a, clip.start)) continue;
      blocks.push({ s: a - clip.start, e: b - clip.start, ids: [word.i], text: word.w });
    }
    els.ttext.replaceChildren(...blocks.map((b, k) => {
      const node = el("div", { class: "tl-blk" + (tlSel.has(b.ids[0]) ? " sel" : ""), "data-b": k, title: b.text + " (double-click to edit)" },
        el("i", { class: "tl-e", "data-edge": "l" }), el("span", { text: b.text }), el("i", { class: "tl-e", "data-edge": "r" }));
      span(node, clip.start + b.s, clip.start + b.e);
      return node;
    }));
    tinyBlocks();
  };
  // Labels under ~28px are unreadable fragments; hide them (the title keeps the text).
  const tinyBlocks = () => {
    const px = pps();
    els.ttext.querySelectorAll(".tl-blk").forEach((node) => {
      const b = blocks[node.dataset.b];
      if (b) node.classList.toggle("tiny", (b.out ? b.e - b.s : srcToOut(clip.cuts, clip.start + b.e) - srcToOut(clip.cuts, clip.start + b.s)) * px < 28);
    });
  };
  const blockRange = (key) => clip.timeline?.blocks?.[key] || { start: 0, end: key === "hook" ? Math.min(outLen(), srcToOut(clip.cuts, clip.start + hookStyle().duration, clip.start)) : outLen() };
  const drawFreeBlock = (row, key, on, text) => {
    const node = row.firstElementChild || row.appendChild(el("div", { class: "tl-blk " + (key === "hook" ? "hook-blk" : "wm-blk"), "data-freeblock": key }, el("i", { class: "tl-e", "data-edge": "l" }), el("span"), el("i", { class: "tl-e", "data-edge": "r" })));
    node.classList.toggle("off", !on);
    node.querySelector("span").textContent = text;
    const range = blockRange(key); spanOut(node, range.start, range.end);
  };
  const drawHookTrack = () => {
    const s = hookStyle();
    const on = Boolean(s.enabled && clip.hook.trim());
    drawFreeBlock(els.thook, "hook", on, on ? clip.hook.trim() : "Hook nonaktif");
  };
  const drawWmTrack = () => {
    const wm = wmState();
    const on = Boolean(wm.enabled && wm.path);
    drawFreeBlock(els.twm, "logo", on, on ? "Logo" : "Logo nonaktif");
    const banner = project.branding_effective?.bottom_banner || {};
    drawFreeBlock(bannerRow, "banner", Boolean(banner.enabled && banner.path), banner.enabled && banner.path ? "Banner" : "Banner nonaktif");
  };
  const drawTrim = (a = clip.start, b = clip.end) => {
    span(els.tclip, a, b);
    spanOut(els.tdiml, tl.ws, srcToOut(clip.cuts, a, clip.start));
    spanOut(els.tdimr, srcToOut(clip.cuts, b, clip.start), tl.we);
  };
  // Source-second boundaries persist; deleting a segment uses the existing render cut path.
  let selSeg = null, selCut = -1;
  const cutLayer = el("div", { class: "tl-cuts" });
  els.tvideo.append(cutLayer);
  const bSplit = els.tsplit, bCut = els.tcut, bRestore = els.trestore;
  let suggestionsOn = false, suggestions = [];
  const suggestionLayer = el("div", { class: "tl-suggestions" });
  const suggestButton = el("button", { class: "btn small", type: "button", text: "Saran potong", "aria-pressed": "false" });
  const applySuggestions = el("button", { class: "btn small", type: "button", text: "Terapkan semua saran", hidden: true, disabled: true });
  const suggestionCount = el("span", { class: "hint", role: "status", hidden: true });
  els.tvideo.append(suggestionLayer);
  ctx.defer(() => { suggestionLayer.remove(); suggestButton.remove(); applySuggestions.remove(); suggestionCount.remove(); });
  const drawSuggestions = () => {
    suggestions = suggestionsOn ? suggestCuts(words, clip.start, clip.end, clip.cuts) : [];
    suggestionLayer.replaceChildren(...suggestions.map(([a, b], i) => {
      const label = "Terapkan saran potong: " + clock(a, true) + " - " + clock(b, true) + " (" + (b - a).toFixed(2) + " dtk)";
      const marker = el("button", { type: "button", class: "tl-suggestion", "data-suggestion": i, title: label, "aria-label": label });
      span(marker, a, b);
      return marker;
    }));
    applySuggestions.hidden = suggestionCount.hidden = !suggestionsOn;
    applySuggestions.disabled = !suggestions.length;
    suggestionCount.textContent = suggestions.length ? suggestions.length + " saran" : "Tidak ada saran potong";
  };
  const segs = () => clipSegments(clip);
  const drawCuts = () => {
    if (clip.timeline) { drawTlTracks(); return; }
    const nodes = [];
    for (const s of segs()) {
      if (s.cut >= 0) continue;
      const selected = selSeg && selSeg.a === s.a && selSeg.b === s.b;
      // ponytail: source-order segments only; reorder needs exact preview/caption/overlay remapping and trim+concat render.
      const node = el("div", { class: "tl-seg" + (selected ? " sel" : ""), "data-part-a": s.a, "data-part-b": s.b, title: "Pilih bagian; seret ujung untuk memotong · " + (s.b - s.a).toFixed(2) + " dtk" },
        el("i", { class: "tl-e", "data-edge": "l", title: "Potong awal bagian" }), el("span", { text: clip.title || "Video" }), el("i", { class: "tl-e", "data-edge": "r", title: "Potong akhir bagian" }));
      span(node, s.a, s.b);
      nodes.push(node);
    }
    clip.cuts.forEach(([a, b], k) => {
      const node = el("button", { type: "button", class: "tl-cut" + (selCut === k ? " sel" : ""), "data-cut": k, title: "Pulihkan bagian " + (b - a).toFixed(2) + " dtk", "aria-label": "Pulihkan bagian " + (b - a).toFixed(2) + " detik" });
      node.style.left = pctAt(a) + "%";
      nodes.push(node);
    });
    for (const p of clip.splits) { const m = el("i", { class: "tl-split" }); m.style.left = pctAt(p) + "%"; nodes.push(m); }
    cutLayer.replaceChildren(...nodes);
    bCut.disabled = !selSeg && !ovSel;
    bRestore.disabled = selCut < 0;
  };
  const selectAt = (t) => {
    ovSel = "";
    drawOvTrack();
    const s = segs().find((x) => x.a <= t && t < x.b);
    selSeg = s && s.cut < 0 ? { a: s.a, b: s.b } : null;
    selCut = s ? s.cut : -1;
    if (s) setSel([]);
    drawCuts();
    fillSeg();
  };
  const setCuts = (next, key, points = clip.splits || []) => {
    const bad = cutsErr(next, clip.start, clip.end);
    if (bad) { say(els.msg, false, bad); return; }
    clip.cuts = next;
    clip.splits = points.filter((p) => !next.some(([a, b]) => p > a && p < b));
    selSeg = null; selCut = -1;
    const body = { cuts: next, splits: clip.splits }, fit = ovFit(clip.overlays, outLen());
    if (JSON.stringify(fit) !== JSON.stringify(clip.overlays)) { clip.overlays = fit; body.overlays = fit; }
    patchClip(body, key);
    fillTiming();
    drawSub();
    drawTimeline();
    fillOv();
    shownEvent = -2;
    paint();
  };
  const doSplit = () => {
    const layer0 = ovById(ovSel);
    if (!layer0 && clip.timeline) { tlSplit(); return; }
    const layer = layer0;
    if (layer) {
      if (ovNow() <= layer.start || ovNow() >= layer.end) { say(els.msg, false, "Pindahkan posisi putar ke dalam lapisan untuk membelahnya."); return; }
      const why = ovLimit(clip.overlays, layer.kind);
      if (why) { say(els.msg, false, why); return; }
      const ids = [ovNewId(), ovNewId()];
      while (ids[0] === ids[1]) ids[1] = ovNewId();
      const parts = splitLayer(layer, r3t(ovNow()), ...ids);
      if (!parts) { say(els.msg, false, "Taruh posisi putar dalam lapisan, 0,1 detik dari ujungnya."); return; }
      clip.overlays.splice(clip.overlays.indexOf(layer), 1, ...parts);
      if (clip.timeline?.z?.includes(layer.id)) {
        clip.timeline.z.splice(clip.timeline.z.indexOf(layer.id), 1, ...parts.map((o) => o.id));
        patchClip({ overlays: clip.overlays, timeline: clip.timeline }, "clip:overlays:split");
      } else patchClip({ overlays: clip.overlays }, "clip:overlays:split");
      ovSelect(parts[1].id);
      return;
    }
    const p = r3t(clip.start + rel());
    if (clip.splits.length >= 500) { say(els.msg, false, "Maksimal 500 titik belah per klip."); return; }
    if (p <= clip.start + 0.1 || p >= clip.end - 0.1 || clip.cuts.some(([a, b]) => p > a - 0.1 && p < b + 0.1) || clip.splits.some((s) => Math.abs(s - p) < 0.1)) {
      say(els.msg, false, "Taruh posisi putar dalam bagian yang dipakai, 0,1 detik dari ujung dan titik belah lain.");
      return;
    }
    clip.splits.push(p);
    clip.splits.sort((a, b) => a - b);
    patchClip({ splits: clip.splits }, "clip:splits");
    selectAt(p + 0.001);
  };
  // True split at the playhead (source time of the playing run). Selected audio clip, else selected/under-playhead segment.
  const tlSplit = () => {
    const tlv = clip.timeline, out = ovNow();
    if (tlAud >= 0) {
      const a = tlv.audio[tlAud], t = r3t(a.src_start + (out - a.tl_start) * a.speed);
      const why = TL.limitError(tlv, "audio");
      if (why) { say(els.msg, false, why); return; }
      const next = TL.splitAudio(tlv, tlAud, t);
      if (!next) { say(els.msg, false, "Taruh posisi putar di dalam klip audio, 0,1 detik dari ujungnya."); return; }
      tlCommit(next, "audio-split");
      return;
    }
    // Independent boundaries belong to this main segment occurrence, never source-wide breaks.
    if (tlSel.size && tlSeg < 0) {
      const b = blocks.find((b) => tlSel.has(b.key) && b.s < out && out < b.e), next = structuredClone(tlv);
      const word = b?.chunk.find((w, i) => i > 0 && w.s >= out - 1e-9);
      if (!b || !word) { say(els.msg, false, "Taruh posisi putar sebelum kata kedua atau berikutnya dalam caption."); return; }
      if (next.tracks.find((t) => t.id === b.track_id)?.locked) return;
      const split = word.s, entries = next.captions ||= {}, prior = entries[b.key] || {};
      entries[b.key] = { ...prior, start: b.s, end: split };
      const key = next.segments[b.run].id + ":" + word.i;
      entries[key] = { ...structuredClone(prior), start: split, end: b.e };
      tlSel.clear(); tlSel.add(key);
      tlCommit(next, "caption-split");
      return;
    }
    if (tlLocked("video")) return;
    const i = tlSeg >= 0 ? tlSeg : tlRun, why = TL.limitError(tlv, "segments");
    if (why) { say(els.msg, false, why); return; }
    const s = tlv.segments[i], at = s.tl_start === undefined ? video.currentTime : s.src_start + (out - s.tl_start) * s.speed;
    const next = TL.splitSegment(tlv, i, r3t(at));
    if (!next) { say(els.msg, false, "Taruh posisi putar di dalam segmen, 0,1 detik dari ujungnya."); return; }
    if (next.captions) for (const key of Object.keys(next.captions)) {
      if (!key.startsWith(s.id + ":")) continue;
      const word = words.find((w) => w.i === Number(key.split(":")[1]));
      if (word && (word.s + word.e) / 2 >= at) { next.captions[next.segments[i + 1].id + ":" + word.i] = next.captions[key]; delete next.captions[key]; }
    }
    tlSeg = i + 1;
    tlCommit(next, "split");
  };
  const tlDelete = () => {
    const next = structuredClone(clip.timeline);
    if (tlAud >= 0) { if (next.tracks.find((t) => t.id === next.audio[tlAud].track_id)?.locked) return true; next.audio.splice(tlAud, 1); tlAud = -1; tlCommit(next, "audio-delete"); return true; }
    if (tlSeg < 0) return false;
    if (tlLocked("video")) return true;
    if ((next.segments[tlSeg].track_id || "trk_main") === "trk_main" && next.segments.filter((s) => (s.track_id || "trk_main") === "trk_main").length <= 1) { say(els.msg, false, "Timeline butuh minimal satu segmen utama."); return true; }
    if (next.captions) for (const key of Object.keys(next.captions)) if (key.startsWith(next.segments[tlSeg].id + ":")) delete next.captions[key];
    next.segments.splice(tlSeg, 1);
    tlSeg = -1;
    tlCommit(next, "delete");
    return true;
  };
  const delSeg = () => {
    if (clip.timeline) { tlDelete(); return; }
    if (selSeg) setCuts(addCut(clip.cuts, selSeg.a, selSeg.b), "clip:segment-delete");
  };
  const restoreCut = () => { if (selCut >= 0) setCuts(clip.cuts.filter((_, i) => i !== selCut)); };
  ctx.on(bSplit, "click", doSplit);
  ctx.on(bCut, "click", () => { if (clip.timeline && tlDelete()) return; if (selSeg) delSeg(); else if (ovSel) ovRemove(ovSel); });
  ctx.on(bRestore, "click", restoreCut);
  ctx.on(cutLayer, "click", (event) => {
    const join = event.target.closest("[data-cut]");
    if (join) setCuts(clip.cuts.filter((_, i) => i !== Number(join.dataset.cut)));
  });
  ctx.on(suggestButton, "click", () => { suggestionsOn = !suggestionsOn; suggestButton.setAttribute("aria-pressed", String(suggestionsOn)); drawSuggestions(); });
  ctx.on(suggestionLayer, "pointerdown", (event) => event.stopPropagation());
  ctx.on(suggestionLayer, "click", (event) => {
    const marker = event.target.closest("[data-suggestion]");
    if (!marker) return;
    const pair = suggestions[Number(marker.dataset.suggestion)];
    if (pair) setCuts(addCut(clip.cuts, ...pair), "clip:suggested-cut");
  });
  ctx.on(applySuggestions, "click", () => setCuts(suggestions.reduce((cuts, [a, b]) => addCut(cuts, a, b), clip.cuts), "clip:suggested-cut"));
  // Timeline (M3): segments on the video row, junctions, detached audio, text sub-rows per speaker.
  let tlSeg = -1, tlAud = -1, tlMagnet = null;
  const segLayer = el("div", { class: "tl-tsegs" }), audLayer = el("div", { class: "tl-auds" }), insertLine = el("div", { class: "tl-insert", hidden: true });
  els.tvideo.append(segLayer); els.taudio.append(audLayer); els.tlinner.append(insertLine);
  const textHead = els.tlheadinner.children[1], subHeads = el("div", { class: "tl-subheads" });
  textHead.append(subHeads);
  const mainHead = $(".tl-vh", r), audHead = $(".tl-ah", r);
  const bannerRow = el("div", { class: "tl-track tl-banner" }), bannerHead = el("div", { class: "tl-head", "data-zrow": "banner" }, el("i", { class: "tl-grip", "aria-hidden": "true" }), el("span", { class: "tl-tname", text: "Banner" }), el("span", { class: "tl-hbtns" }));
  els.twm.after(bannerRow); els.tlheadinner.children[3].after(bannerHead);
  const videoHeads = el("div", { class: "tl-subheads" }); mainHead.append(videoHeads);
  const addVideo = el("button", { class: "btn small", type: "button", text: "Tambah track video" });
  ctx.on(addVideo, "click", () => { const next = tlBase(); if (next && tlAddTrack(next, "video")) tlCommit(next, "video-track-add"); });
  const zRow = (node, id) => { node.dataset.zrow = id; };
  zRow(textHead, "captions"); zRow(els.tlheadinner.children[2], "hook"); zRow(els.tlheadinner.children[3], "logo");
  ctx.defer(() => { bannerRow.remove(); bannerHead.remove(); videoHeads.remove(); addVideo.remove(); });
  const mainBtns = mainHead.querySelector(".tl-hbtns"), audBtns = audHead.querySelector(".tl-hbtns");
  const audioHeads = el("div", { class: "tl-subheads" });
  audHead.append(audioHeads);
  const magBtn = el("button", { class: "ibtn", type: "button", "aria-pressed": "true", "aria-label": "Rapat otomatis: segmen video menempel", "data-tip": "Rapat otomatis: tutup celah antar video", innerHTML: icon("link-45deg") });
  const detachBtn = el("button", { class: "ibtn", type: "button", "aria-label": "Pisah Audio ke Track", "data-tip": "Pisah Audio ke Track Audio & SFX", innerHTML: icon("music-note-beamed") });
  const speakerBtn = el("button", { class: "btn small tl-speaker", type: "button", text: "Pisah Pembicara", title: "Pindahkan blok caption terpilih ke pembicara baru", disabled: true });
  const speakerAuto = el("button", { class: "btn small tl-speaker", type: "button", text: "Pisah pembicara otomatis", title: "Pisah pembicara dari suara. Progres ada di Proses." });
  $("[data-tools='edit']", r).prepend(undoBtn, redoBtn);
  $("[data-tools='arrange']", r).append(magBtn, detachBtn);
  const tlMore = $("#tl-more-button", r), tlMorePop = $("#tl-more", r);
  tlMore.before(keyButton);
  const moreSection = (name, ...nodes) => tlMorePop.append(el("section", { class: "tl-more-group" }, el("span", { class: "label", text: name }), ...nodes));
  moreSection("Edit", bRestore);
  moreSection("Track", addVideo, speakerBtn, speakerAuto);
  moreSection("Saran potong", suggestButton, applySuggestions, suggestionCount);
  document.body.append(tlMorePop);
  const moreClose = (focus = false) => { tlMorePop.hidden = true; tlMore.setAttribute("aria-expanded", "false"); if (focus) tlMore.focus(); };
  const morePlace = () => { const box = tlMore.getBoundingClientRect(); Object.assign(tlMorePop.style, { left: Math.max(8, Math.min(box.left, window.innerWidth - 288)) + "px", bottom: Math.max(8, window.innerHeight - box.top + 8) + "px", maxHeight: Math.max(0, box.top - 16) + "px" }); };
  ctx.on(tlMore, "click", () => { const open = tlMorePop.hidden; tlMorePop.hidden = !open; tlMore.setAttribute("aria-expanded", String(open)); if (open) { morePlace(); tlMorePop.querySelector("button:not(:disabled)")?.focus(); } });
  ctx.on(document, "pointerdown", (event) => { if (!tlMore.contains(event.target) && !tlMorePop.contains(event.target)) moreClose(); });
  ctx.on(tlMorePop, "keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); moreClose(true); } });
  ctx.on(document, "focusin", (event) => { if (!tlMore.contains(event.target) && !tlMorePop.contains(event.target)) moreClose(); });
  ctx.on(window, "resize", () => { if (!tlMorePop.hidden) morePlace(); });
  ctx.defer(() => tlMorePop.remove());
  ctx.defer(() => { for (const n of [segLayer, audLayer, insertLine, subHeads, mainBtns, audBtns, magBtn, detachBtn, speakerBtn, speakerAuto]) n.remove(); });
  const textTracks = () => (clip.timeline ? clip.timeline.tracks.filter((t) => t.type === "text") : []);
  const trackOf = (type) => clip.timeline?.tracks.find((t) => t.type === type && (type !== "video" || t.id === "trk_main"));
  // Lazy migration: the first timeline-only action works on fromLegacy(clip); legacy clips stay untouched until then.
  const tlBase = () => {
    if (clip.timeline) return structuredClone(clip.timeline);
    const why = TL.migrateError(clip);
    if (why) { say(els.msg, false, why); return null; }
    try { return TL.fromLegacy(clip); } catch (error) { say(els.msg, false, "Klip ini belum bisa diubah ke timeline: " + error.message); return null; }
  };
  const tlCommit = (next, key) => {
    if (!next) return false;
    let tlv;
    try { tlv = TL.validate(next, clip.start, clip.end); TL.layerOrder(tlv, clip.overlays); } catch (error) { say(els.msg, false, "Perubahan timeline ditolak: " + error.message.replace(/^timeline: /, "")); tlRedraw(); return false; }
    const body = { timeline: tlv };
    if (tlv.z) body.overlays = clip.overlays;
    if (!clip.timeline) { body.cuts = []; body.splits = []; }
    clip.timeline = tlv; clip.cuts = []; clip.splits = [];
    selSeg = null; selCut = -1;
    const fit = ovFit(clip.overlays, outLen());
    if (JSON.stringify(fit) !== JSON.stringify(clip.overlays)) { clip.overlays = fit; body.overlays = fit; }
    patchClip(body, "clip:timeline:" + key);
    tlRedraw();
    return true;
  };
  const tlRedraw = () => { if (clip.timeline && !tlPlan().runs.some((r) => r.i === tlRun)) tlRun = tlPlan().runs[0].i; fillTiming(); drawSub(); rebuildEvents(); drawTimeline(); fillOv(); fillSeg(); paint(); };
  const tlLocked = (type) => { const t = type === "video" && tlSeg >= 0 ? clip.timeline?.tracks.find((t) => t.id === (clip.timeline.segments[tlSeg]?.track_id || "trk_main")) : trackOf(type); if (t?.locked) { say(els.msg, false, "Track " + t.name + " terkunci. Buka kuncinya dulu."); return true; } return false; };
  // Legacy part {a, b} to its index in fromLegacy(clip), so the inspector can edit before migration.
  const segIndex = () => {
    if (clip.timeline) return tlSeg;
    if (!selSeg) return -1;
    return TL.legacyPieces(clip).findIndex(([a, b]) => Math.abs(a - selSeg.a) < 1e-6 && Math.abs(b - selSeg.b) < 1e-6);
  };
  const segOf = () => {
    const i = segIndex();
    if (i < 0) return null;
    if (clip.timeline) return clip.timeline.segments[i] || null;
    const [a, b] = TL.legacyPieces(clip)[i];
    return { id: "s" + (i + 1), src_start: a, src_end: b, speed: 1, volume: 1, mute: false, effect: "none", gap: 0, transition_out: { type: "none", duration: 0.3 } };
  };
  const editSeg = (key, change) => {
    const i = segIndex(), next = tlBase();
    if (i < 0 || !next || tlLocked("video")) return;
    change(next.segments[i], next);
    tlSeg = i;
    tlCommit(next, key);
  };
  const tlSelect = (seg = -1, aud = -1) => {
    tlSeg = seg; tlAud = aud;
    if (seg >= 0 || aud >= 0) { ovSel = ""; tlSel.clear(); audioKey = -1; drawOvTrack(); markSel(); }
    drawTlTracks(); fillSeg();
    if (seg >= 0 || aud >= 0) $("#tb-seg", r).click();
  };
  // Segmen & Audio inspector: works on legacy parts too (the edit migrates lazily).
  const fillSeg = () => {
    const s = segOf(), a = clip.timeline && tlAud >= 0 ? clip.timeline.audio[tlAud] : null;
    els.segnone.hidden = Boolean(s || a);
    els.segform.hidden = !s;
    els.audform.hidden = !a;
    if (a) {
      els.audname.textContent = "Audio " + (tlAud + 1) + " · " + clock(a.src_start, true) + " - " + clock(a.src_end, true);
      els.audvol.value = String(a.volume);
      els.audvolv.textContent = Math.round(a.volume * 100) + "%";
      els.audspeed.value = String(a.speed);
      els.audspeedv.textContent = a.speed + "x";
      els.audpresets.replaceChildren(...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => el("button", { type: "button", class: "chip", "data-audspeed": v, "aria-pressed": String(a.speed === v), text: v + "x" })));
      if (document.activeElement !== els.audstart) els.audstart.value = String(r3t(a.tl_start));
      els.auddur.textContent = ((a.src_end - a.src_start) / a.speed).toFixed(2) + " s";
    }
    if (!s) return;
    const i = segIndex();
    els.segname.textContent = "Segmen " + (i + 1) + " · " + clock(s.src_start, true) + " - " + clock(s.src_end, true);
    els.segspeed.value = String(s.speed);
    els.segspeedv.textContent = s.speed + "x";
    els.segpresets.replaceChildren(...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => el("button", { type: "button", class: "chip", "data-speed": v, "aria-pressed": String(s.speed === v), text: v + "x" })));
    els.segfx.replaceChildren(...Object.entries(EFFECTS).map(([k, label]) => el("button", { type: "button", class: "effect-card", "data-fx": k, "aria-pressed": String(s.effect === k) },
      svgEl("svg", { class: "bi", "aria-hidden": "true", viewBox: "0 0 16 16" }, svgEl("use", { href: "#bi-" + ({ none: "film", slow_zoom: "zoom-in", shake: "arrows-angle-expand", flash: "lightning-charge-fill", vivid: "brush" }[k]) })), el("span", { text: label }))));
    els.segvol.value = String(s.volume);
    els.segvolv.textContent = Math.round(s.volume * 100) + "%";
    els.segmute.checked = s.mute;
    els.segdel.disabled = clip.timeline ? clip.timeline.segments.length <= 1 : TL.legacyPieces(clip).length <= 1;
    const count = clip.timeline ? clip.timeline.segments.length : TL.legacyPieces(clip).length;
    const mainRuns = clip.timeline ? tlPlan().runs : null;
    els.segtrg.hidden = mainRuns ? !mainRuns.some((r, k) => r.i === i && k < mainRuns.length - 1) : i >= count - 1;
    if (els.segtrg.hidden) return;
    const tr = s.transition_out, run = clip.timeline ? tlPlan().runs.find((r) => r.i === i) : null;
    els.segtr.replaceChildren(...Object.entries(TRANSITIONS).map(([k, label]) => el("button", { type: "button", class: "chip", "data-tr": k, "aria-pressed": String(tr.type === k), text: label })));
    els.segtrd.value = String(tr.duration);
    els.segtrd.disabled = tr.type === "none";
    const used = run && tr.type !== "none" ? run.fade : tr.duration;
    els.segtrdv.textContent = tr.duration.toFixed(2) + " dtk" + (tr.type !== "none" && used + 1e-9 < tr.duration ? " (dipakai " + used.toFixed(2) + ")" : "");
  };
  ctx.on(els.segspeed, "input", () => { els.segspeedv.textContent = els.segspeed.value + "x"; });
  ctx.on(els.segspeed, "change", () => editSeg("speed", (s) => { s.speed = Number(els.segspeed.value); }));
  ctx.on(els.segpresets, "click", (event) => { const b = event.target.closest("[data-speed]"); if (b) editSeg("speed", (s) => { s.speed = Number(b.dataset.speed); }); });
  ctx.on(els.segfx, "click", (event) => { const b = event.target.closest("[data-fx]"); if (b) editSeg("effect", (s) => { s.effect = b.dataset.fx; }); });
  ctx.on(els.segvol, "input", () => { els.segvolv.textContent = Math.round(Number(els.segvol.value) * 100) + "%"; });
  ctx.on(els.segvol, "change", () => editSeg("volume", (s) => { s.volume = Number(els.segvol.value); }));
  ctx.on(els.segmute, "change", () => editSeg("mute", (s) => { s.mute = els.segmute.checked; }));
  ctx.on(els.segtr, "click", (event) => { const b = event.target.closest("[data-tr]"); if (b) editSeg("transition", (s) => { s.transition_out.type = b.dataset.tr; }); });
  ctx.on(els.segtrd, "change", () => editSeg("transition", (s) => { s.transition_out.duration = Number(els.segtrd.value); }));
  ctx.on(els.segdel, "click", delSeg);
  const detachActiveAudio = () => {
    const next = tlBase();
    if (!next) return;
    const i = segIndex() >= 0 ? segIndex() : tlRun;
    if (next.tracks.find((t) => t.id === (next.segments[i]?.track_id || "trk_main"))?.locked) { say(els.msg, false, "Track terkunci. Buka kuncinya dulu."); return; }
    const why = TL.limitError(next, "audio");
    if (why) { say(els.msg, false, why); return; }
    const out = TL.detachAudio(next, i, TL_FPS);
    if (!out) { say(els.msg, false, "Audio segmen ini sudah dipisah atau dibisukan."); return; }
    tlSeg = i;
    tlAud = out.audio.length - 1;
    tlCommit(out, "detach");
    $("#tb-seg", r)?.click();
  };
  ctx.on(els.segdetach, "click", detachActiveAudio);
  ctx.on(detachBtn, "click", detachActiveAudio);
  const editAud = (change) => {
    if (tlAud < 0 || !clip.timeline) return;
    const next = structuredClone(clip.timeline), a = next.audio[tlAud];
    if (!a) return;
    if (next.tracks.find((t) => t.id === a.track_id)?.locked) { say(els.msg, false, "Track audio terkunci. Buka kuncinya dulu."); fillSeg(); return; }
    change(a, next);
    tlCommit(next, "audio");
  };
  ctx.on(els.audvol, "input", () => { els.audvolv.textContent = Math.round(Number(els.audvol.value) * 100) + "%"; });
  ctx.on(els.audvol, "change", () => editAud((a) => { a.volume = Number(els.audvol.value); }));
  ctx.on(els.audspeed, "input", () => { els.audspeedv.textContent = els.audspeed.value + "x"; });
  ctx.on(els.audspeed, "change", () => editAud((a) => { a.speed = Number(els.audspeed.value); }));
  ctx.on(els.audpresets, "click", (event) => { const b = event.target.closest("[data-audspeed]"); if (b) editAud((a) => { a.speed = Number(b.dataset.audspeed); }); });
  ctx.on(els.audstart, "change", () => {
    const v = Number(els.audstart.value);
    if (Number.isFinite(v) && v >= 0) editAud((a) => { a.tl_start = r3t(v); });
    else fillSeg();
  });
  ctx.on(els.audsplit, "click", () => { if (tlAud >= 0) tlSplit(); });
  ctx.on(els.auddup, "click", () => editAud((a, next) => {
    const why = TL.limitError(next, "audio");
    if (why) { say(els.msg, false, why); return; }
    const copy = { ...structuredClone(a), id: TL.freeId(next, "a"), tl_start: r3t(a.tl_start + (a.src_end - a.src_start) / a.speed) };
    next.audio.push(copy);
    tlAud = next.audio.length - 1;
  }));
  ctx.on(els.auddel, "click", () => { if (tlAud >= 0) tlDelete(); });
  const addFadeKeys = (atStart) => {
    const fade = Math.min(0.5, Math.max(0.1, (clip.end - clip.start) * 0.25));
    const a = r3t(atStart ? clip.start : Math.max(clip.start, clip.end - fade));
    const b = r3t(atStart ? Math.min(clip.end, clip.start + fade) : clip.end);
    const keep = clip.volume_keys.filter((k) => k.t < a - .002 || k.t > b + .002);
    keep.push({ t: a, gain: atStart ? 0 : 1 }, { t: b, gain: atStart ? 1 : 0 });
    keep.sort((x, y) => x.t - y.t);
    if (keep.length > 200) { say(els.msg, false, "Maksimal 200 titik volume per klip."); return; }
    clip.volume_keys = keep; audioKey = -1; saveAudioKeys();
  };
  ctx.on(els.audfadein, "click", () => addFadeKeys(true));
  ctx.on(els.audfadeout, "click", () => addFadeKeys(false));
  ctx.on(els.audenvreset, "click", () => { clip.volume_keys = []; audioKey = -1; saveAudioKeys(); });
  ctx.on(els.audaddtrack, "click", () => { const next = tlBase(); if (next && tlAddTrack(next, "audio")) tlCommit(next, "track-add"); });
  ctx.on(els.audopensfx, "click", () => { root.studio?.library?.("sfx"); });
  const tlAddTrack = (next, type) => {
    const track = TL.addTrack(next, type);
    if (typeof track === "string") { say(els.msg, false, track); return null; }
    return track;
  };
  // Source span of a caption block (its words' own times).
  const blockSrc = (b) => { const ws = words.filter((w) => b.ids.includes(w.i)); return [Math.min(...ws.map((w) => w.s)), Math.max(...ws.map((w) => w.e))]; };
  const tlDrop = (d) => {
    if (d.kind === "tseg") {
      const next = structuredClone(clip.timeline);
      const s = next.segments[d.i], originalTrack = s.track_id || "trk_main", target = d.row || originalTrack;
      if (next.tracks.find((t) => t.id === target)?.locked) { drawTlTracks(); return; }
      if (d.edge) { if (d.ns === undefined) return; Object.assign(s, { src_start: r3t(d.ns), src_end: r3t(d.ne) }); if (originalTrack !== "trk_main" && d.edge === "l") s.tl_start = r3t(d.run.out_end - TL.segmentFrames(s) / 30); tlCommit(next, "trim"); return; }
      if (target !== "trk_main") {
        s.track_id = target; s.tl_start = r3t(d.nt ?? d.run.out_start); s.gap = 0; s.transition_out.type = "none";
        if (next.captions) for (const key of Object.keys(next.captions)) if (key.startsWith(s.id + ":")) delete next.captions[key];
        tlCommit(next, "video-track-move"); return;
      }
      if (originalTrack !== "trk_main") { s.track_id = "trk_main"; delete s.tl_start; tlCommit(next, "video-track-move"); return; }
      if (clip.timeline.magnet) { if (d.to === undefined || d.to === d.i) { drawTlTracks(); return; } tlSeg = d.to; tlCommit(TL.moveSegment(next, d.i, d.to), "reorder"); return; }
      if (d.gap === undefined) return;
      next.segments[d.i].gap = d.gap;
      tlCommit(next, "move");
      return;
    }
    if (d.kind === "taud") {
      const next = structuredClone(clip.timeline), a = next.audio[d.k];
      if (d.nt !== undefined) a.tl_start = r3t(d.nt);
      if (d.ns !== undefined) { a.src_start = r3t(d.ns); a.src_end = r3t(d.ne); }
      if (d.row === "new") { const t = tlAddTrack(next, "audio"); if (!t) { drawTlTracks(); return; } a.track_id = t.id; }
      else if (d.row) a.track_id = d.row;
      tlCommit(next, "audio");
      return;
    }
    // Caption range and assignment remain independent of transcript source words.
    const b = blocks[d.k];
    if (!b) return;
    const next = tlBase(), entry = (next.captions ||= {})[b.key] ||= { start: b.s, end: b.e };
    if (d.ns !== undefined) { entry.start = r3t(d.ns); entry.end = r3t(d.ne); }
    if (d.row !== undefined) {
      const track = d.row === "new" ? tlAddTrack(next, "text") : next.tracks.find((t) => t.type === "text" && t.speaker === d.row);
      if (!track || track.locked) { drawBlocks(); return; }
      entry.track_id = track.id;
    }
    tlCommit(next, "caption-range");
  };
  // Junction popover: 5 transitions, default 0.3 s, shows the clamped duration from plan.
  const junctionPop = el("div", { class: "pop tl-jpop", role: "dialog", "aria-label": "Transisi", hidden: true });
  document.body.append(junctionPop);
  ctx.defer(() => junctionPop.remove());
  let junctionAt = -1;
  const drawJunctionPop = () => {
    const tlv = clip.timeline, s = tlv?.segments[junctionAt];
    if (!s) { junctionPop.hidden = true; return; }
    const run = tlPlan().runs.find((r) => r.i === junctionAt), tr = s.transition_out;
    const clamp = tr.type !== "none" && run.fade + 1e-9 < tr.duration ? " (dipakai " + run.fade.toFixed(2) + " dtk, segmen terlalu pendek)" : "";
    junctionPop.replaceChildren(
      el("div", { class: "seg-fx" }, ...Object.entries(TRANSITIONS).map(([k, label]) => el("button", { type: "button", class: "chip", "data-jtype": k, "aria-pressed": String(tr.type === k), text: label }))),
      el("label", { class: "field" }, el("span", { text: "Durasi " + tr.duration.toFixed(2) + " dtk" + clamp }),
        el("input", { class: "input", type: "range", min: "0.1", max: "2", step: "0.05", value: String(tr.duration), "data-jdur": "1", "aria-label": "Durasi transisi" })));
  };
  ctx.on(segLayer, "click", (event) => {
    const j = event.target.closest("[data-junction]");
    if (!j) return;
    event.stopPropagation();
    junctionAt = Number(j.dataset.junction);
    junctionPop.hidden = false;
    drawJunctionPop();
    const box = j.getBoundingClientRect(), pop = junctionPop.getBoundingClientRect();
    junctionPop.style.left = Math.max(16, Math.min(window.innerWidth - pop.width - 16, box.left + box.width / 2 - pop.width / 2)) + "px";
    junctionPop.style.top = Math.max(16, Math.min(window.innerHeight - pop.height - 16, box.top - pop.height - 8)) + "px";
  });
  ctx.on(junctionPop, "pointerdown", (event) => event.stopPropagation());
  ctx.on(junctionPop, "click", (event) => {
    const b = event.target.closest("[data-jtype]");
    if (!b || tlLocked("video")) return;
    const next = structuredClone(clip.timeline);
    next.segments[junctionAt].transition_out.type = b.dataset.jtype;
    if (tlCommit(next, "transition")) drawJunctionPop();
  });
  ctx.on(junctionPop, "change", (event) => {
    if (!event.target.dataset.jdur || tlLocked("video")) return;
    const next = structuredClone(clip.timeline);
    next.segments[junctionAt].transition_out.duration = Number(event.target.value);
    if (tlCommit(next, "transition")) drawJunctionPop();
  });
  ctx.on(document, "pointerdown", (event) => { if (!junctionPop.hidden && !junctionPop.contains(event.target) && !event.target.closest("[data-junction]")) junctionPop.hidden = true; });
  ctx.on(document, "keydown", (event) => { if (event.key === "Escape" && !junctionPop.hidden) { junctionPop.hidden = true; event.preventDefault(); } });
  ctx.on(els.tlscroll, "scroll", () => { junctionPop.hidden = true; });
  ctx.on(window, "resize", () => { junctionPop.hidden = true; });
  // Track heads: mute/hide, lock, rename, drag to reorder text tracks.
  const trackEdit = (id, change, key = "track") => {
    const next = tlBase();
    if (!next) return;
    const t = next.tracks.find((x) => x.id === id);
    if (!t) return;
    change(t, next);
    tlCommit(next, key);
  };
  ctx.on(r, "click", (event) => {
    const m = event.target.closest("[data-tmute]"), l = event.target.closest("[data-tlock]");
    if (m) trackEdit(m.dataset.tmute, (t) => { t.muted = !t.muted; });
    else if (l) trackEdit(l.dataset.tlock, (t) => { t.locked = !t.locked; });
  });
  ctx.on(els.tlheadinner, "dblclick", (event) => {
    const n = event.target.closest("[data-trename]");
    if (!n) return;
    const id = n.dataset.trename, input = el("input", { class: "tl-edit", value: n.textContent, maxLength: 40, "aria-label": "Nama track" });
    n.replaceChildren(input); input.focus(); input.select();
    let done = false;
    const finish = (save) => {
      if (done) return; done = true;
      const name = input.value.trim();
      if (save && name && name !== clip.timeline?.tracks.find((t) => t.id === id)?.name) trackEdit(id, (t) => { t.name = name; }); else drawTlTracks();
    };
    input.addEventListener("blur", () => finish(true), { once: true });
    input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); finish(e.key === "Enter"); } });
  });
  // Pointer-based track/layer header vertical reorder (avoids native OLE drag freeze in Windows WebView2).
  let headDrag = null;
  const headRowId = (node) => node?.dataset.ttrack || node?.dataset.zrow || "";
  const canSwapRows = (base, from, to) => {
    if (!base || !from || !to || from === to) return false;
    const list = base.tracks, a = list.find((t) => t.id === from), b = list.find((t) => t.id === to);
    if (a && b && a.type === b.type) return true;
    const asLayer = (id) => list.find((t) => t.id === id)?.type === "text" ? "captions" : id;
    const bottom = TL.layerOrder(base, clip.overlays), f = asLayer(from), t = asLayer(to);
    return f !== "trk_main" && t !== "trk_main" && bottom.includes(f) && bottom.includes(t) && f !== t;
  };
  const clearHeadDrag = () => {
    if (!headDrag) return;
    els.tlheadinner.querySelectorAll(".tl-row-dragging, .tl-row-drop").forEach((n) => n.classList.remove("tl-row-dragging", "tl-row-drop"));
    document.body.style.userSelect = "";
    headDrag = null;
  };
  ctx.on(els.tlheadinner, "pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button, input, textarea, [data-trename] input")) return;
    const node = event.target.closest("[data-ttrack], [data-zrow]");
    const from = headRowId(node);
    if (!from) return;
    headDrag = { node, from, y0: event.clientY, active: false, over: "", targets: [] };
  });
  ctx.on(window, "pointermove", (event) => {
    if (!headDrag) return;
    if (!headDrag.active) {
      if (Math.abs(event.clientY - headDrag.y0) < 6) return;
      const base = tlBase();
      const rows = [...els.tlheadinner.querySelectorAll("[data-ttrack], [data-zrow]")].filter((el) => {
        const id = headRowId(el);
        return el.offsetParent !== null && !el.classList.contains("tl-multi") && canSwapRows(base, headDrag.from, id);
      });
      if (!rows.length) { headDrag = null; return; }
      headDrag.active = true;
      headDrag.base = base;
      headDrag.targets = rows.map((el) => ({ el, id: headRowId(el), rect: el.getBoundingClientRect() }));
      headDrag.node.classList.add("tl-row-dragging");
      document.body.style.userSelect = "none";
    }
    const hit = headDrag.targets.find((t) => event.clientY >= t.rect.top && event.clientY <= t.rect.bottom);
    const overId = hit ? hit.id : "";
    if (overId !== headDrag.over) {
      headDrag.over = overId;
      for (const t of headDrag.targets) t.el.classList.toggle("tl-row-drop", t.id === overId);
    }
  });
  const endHeadDrag = () => {
    if (!headDrag) return;
    const { active, from, over } = headDrag;
    clearHeadDrag();
    if (!active || !over || over === from) return;
    const next = tlBase();
    if (!next) return;
    const list = next.tracks, a = list.findIndex((t) => t.id === from), target = list.find((t) => t.id === over);
    if (a >= 0 && target && list[a].type === target.type) { const b = list.indexOf(target), [t] = list.splice(a, 1); list.splice(list.indexOf(target) + (a < b ? 1 : 0), 0, t); }
    const asLayer = (id) => list.find((t) => t.id === id)?.type === "text" ? "captions" : id;
    const bottom = TL.layerOrder(next, clip.overlays), f = asLayer(from), t = asLayer(over);
    if (f !== "trk_main" && t !== "trk_main" && bottom.includes(f) && bottom.includes(t) && f !== t) {
      bottom.splice(bottom.indexOf(f), 1); bottom.splice(bottom.indexOf(t) + 1, 0, f); next.z = bottom;
    }
    tlCommit(next, "track-order");
  };
  ctx.on(window, "pointerup", endHeadDrag);
  ctx.on(window, "pointercancel", clearHeadDrag);
  ctx.defer(clearHeadDrag);
  ctx.on(magBtn, "click", () => {
    const next = tlBase();
    if (!next) return;
    next.magnet = !next.magnet;
    if (next.magnet) for (const s of next.segments) s.gap = 0;
    tlCommit(next, "magnet");
  });
  // Pisah Pembicara: selected caption blocks go to the next free speaker (new text track).
  ctx.on(speakerBtn, "click", () => {
    if (!tlSel.size) return;
    const next = tlBase();
    if (!next) return;
    const track = tlAddTrack(next, "text");
    if (!track) return;
    const picked = clip.timeline ? blocks.filter((b) => tlSel.has(b.key)) : [];
    if (picked.length) {
      if (picked.some((b) => next.tracks.find((t) => t.id === b.track_id)?.locked)) { say(els.msg, false, "Track caption terkunci. Buka kuncinya dulu."); return; }
      for (const b of picked) { const entry = (next.captions ||= {})[b.key] ||= { start: b.s, end: b.e }; entry.track_id = track.id; }
      tlCommit(next, "caption-speaker"); return;
    }
    const spans = picked.length ? picked.map(blockSrc) : [...tlSel].map((i) => words.find((w) => w.i === i)).filter(Boolean).map((w) => [w.s, w.e]);
    for (const [a, b] of spans) next.speakers = TL.setSpeaker(next.speakers, r3t(a), r3t(b), track.speaker);
    tlCommit(next, "speaker");
  });
  const tlHeadBtns = (track) => {
    const trName = typeof window.tr === "function" ? window.tr(track.name) : track.name;
    return [
      el("button", { class: "ibtn tl-hb", type: "button", "data-tmute": track.id, "aria-pressed": String(track.muted), "aria-label": (track.muted ? "Tampilkan " : "Sembunyikan ") + trName, title: track.type === "text" ? "Sembunyikan/tampilkan" : "Bisukan/bunyikan", innerHTML: icon(track.muted ? "volume-mute-fill" : "volume-up-fill") }),
      el("button", { class: "ibtn tl-hb", type: "button", "data-tlock": track.id, "aria-pressed": String(track.locked), "aria-label": (track.locked ? "Buka kunci " : "Kunci ") + trName, title: "Kunci atau buka kunci track", innerHTML: icon(track.locked ? "lock-fill" : "unlock") }),
    ];
  };
  const trackHeader = (track) => el("div", { class: "tl-subhead", "data-ttrack": track.id, title: "Seret untuk mengurutkan. Klik dua kali nama untuk mengganti." },
    el("i", { class: "tl-grip", "aria-hidden": "true" }), el("span", { class: "tl-tname", "data-trename": track.id, text: track.name }), el("span", { class: "tl-hbtns" }, ...tlHeadBtns(track)));
  const drawTlTracks = () => {
    const tlv = clip.timeline;
    r.classList.toggle("tl-on", Boolean(tlv));
    magBtn.setAttribute("aria-pressed", String(tlv ? tlv.magnet : true));
    speakerBtn.disabled = !tlSel.size;
    const rows = textTracks();
    textHead.classList.toggle("tl-multi", Boolean(rows.length));
    r.style.setProperty("--tl-text-h", Math.max(1, rows.length) * 32 + "px");
    if (!tlv) { segLayer.replaceChildren(); audLayer.replaceChildren(); subHeads.replaceChildren(); audioHeads.replaceChildren(); videoHeads.replaceChildren(); mainHead.classList.remove("tl-multi"); r.style.setProperty("--tl-video-h", "32px"); mainBtns.replaceChildren(); audBtns.replaceChildren(el("button", { class: "ibtn tl-hb", type: "button", "aria-pressed": "false", title: "Track audio siap diedit (klik untuk memisah audio)", "aria-label": "Pisah audio ke track", innerHTML: icon("unlock"), onclick: detachActiveAudio })); audHead.classList.remove("tl-multi"); r.style.setProperty("--tl-audio-h", "32px"); return; }
    cutLayer.replaceChildren();
    bCut.disabled = tlSeg < 0 && tlAud < 0 && !ovSel;
    bRestore.disabled = true;
    const p = tlPlan(), nodes = [], videos = tlv.tracks.filter((t) => t.type === "video");
    r.style.setProperty("--tl-video-h", Math.max(1, videos.length) * 32 + "px");
    const placeVideoRow = (node, id) => { const row = videos.findIndex((t) => t.id === id); Object.assign(node.style, { top: row * 100 / videos.length + "%", height: 100 / videos.length + "%", bottom: "auto" }); };
    [...p.runs, ...TL.videoWindows(tlv)].forEach((run) => {
      const s = tlv.segments[run.i];
      const label = (s.speed !== 1 ? s.speed + "x " : "") + (s.effect !== "none" ? EFFECTS[s.effect] : "") || (clip.title || "Video");
      const node = el("div", { class: "tl-seg tl-tseg" + (run.i === tlSeg ? " sel" : "") + (s.mute ? " muted" : ""), "data-tseg": run.i, title: "Klik untuk memilih, seret untuk memindah, tarik ujung untuk memotong · " + (run.out_end - run.out_start).toFixed(2) + " dtk" },
        el("i", { class: "tl-e", "data-edge": "l", title: "Potong awal segmen" }), el("span", { text: label }), el("i", { class: "tl-e", "data-edge": "r", title: "Potong akhir segmen" }));
      spanOut(node, run.out_start, run.out_end);
      placeVideoRow(node, s.track_id || "trk_main");
      nodes.push(node);
      const next = s.tl_start === undefined ? p.runs[p.runs.findIndex((r) => r.i === run.i) + 1] : null;
      if (next && (tlv.magnet || next.gap === 0)) {
        const tr = s.transition_out.type;
        const trLabel = typeof window.tr === "function" ? window.tr(TRANSITIONS[tr]) : TRANSITIONS[tr];
        const j = el("button", { class: "tl-junction" + (tr !== "none" ? " on" : ""), type: "button", "data-junction": run.i, text: "><",
          "aria-label": "Transisi antara segmen " + (run.i + 1) + " dan " + (run.i + 2) + ": " + trLabel + (run.fade ? " " + run.fade.toFixed(2) + " detik" : ""), title: trLabel + (run.fade ? " · " + run.fade.toFixed(2) + " dtk" : "") });
        j.style.left = pctOut(next.out_start) + "%";
        placeVideoRow(j, "trk_main");
        nodes.push(j);
      }
    });
    segLayer.replaceChildren(...nodes);
    const auds = tlv.tracks.filter((t) => t.type === "audio");
    r.style.setProperty("--tl-audio-h", Math.max(1, auds.length) * 32 + "px");
    audHead.classList.toggle("tl-multi", Boolean(auds.length));
    const waveCss = getComputedStyle(els.ed);
    const waveColor = waveCss.getPropertyValue("--accent-secondary").trim() || "#5eead4";
    audLayer.replaceChildren(...tlv.audio.map((a, k) => {
      const row = Math.max(0, auds.findIndex((t) => t.id === a.track_id)), n = auds.length || 1;
      const dur = (a.src_end - a.src_start) / a.speed;
      const lbl = "Audio " + (k + 1) + (a.speed !== 1 ? " · " + a.speed + "x" : "") + (a.volume !== 1 ? " · " + Math.round(a.volume * 100) + "%" : "");
      const acv = el("canvas", { class: "tl-awave", "aria-hidden": "true" });
      const node = el("div", { class: "tl-blk tl-aclip" + (k === tlAud ? " sel" : ""), "data-taud": k, title: "Klip audio · " + dur.toFixed(2) + " dtk" },
        acv, el("i", { class: "tl-e", "data-edge": "l" }), el("span", { text: lbl }), el("i", { class: "tl-e", "data-edge": "r" }));
      spanOut(node, a.tl_start, a.tl_start + dur);
      Object.assign(node.style, { top: (row * 100 / n) + "%", height: (100 / n) + "%", bottom: "auto" });
      if (wave && wave.peaks.length && pps() > 0) {
        const w = Math.max(4, Math.min(800, Math.round(dur * pps()))), h = 24;
        acv.width = w; acv.height = h;
        const g = acv.getContext("2d"), len0 = wave.peaks.length, spanW = Math.max(1e-6, wave.end - wave.start);
        g.fillStyle = waveColor;
        for (let x = 0; x < w; x++) {
          const t = a.src_start + (x / w) * (a.src_end - a.src_start);
          const idx = Math.max(0, Math.min(len0 - 1, Math.floor((t - wave.start) / spanW * len0)));
          const amp = Math.max(0.08, Math.min(1, (wave.peaks[idx] || 0) * a.volume));
          const bh = Math.max(2, amp * h);
          g.fillRect(x, (h - bh) / 2, 1, bh);
        }
      }
      return node;
    }));
    subHeads.replaceChildren(...rows.map(trackHeader));
    mainBtns.replaceChildren(); mainHead.classList.add("tl-multi");
    videoHeads.replaceChildren(...videos.map(trackHeader));
    audBtns.replaceChildren();
    audioHeads.replaceChildren(...auds.map(trackHeader));
  };
  const drawTimeline = () => {
    drawAudioKeys();
    tlWin();
    els.timeline.querySelectorAll(".kf").forEach((node) => node.remove());
    clip.crop.keyframes.forEach(([t], k) => {
      const node = el("button", { type: "button", class: "kf", "data-k": k, "aria-pressed": String(k === selectedKf), "aria-label": "Titik gerak pada " + clock(t, true), title: clock(t, true) });
      node.style.left = pctAt(clip.start + t) + "%";
      els.timeline.append(node);
    });
    els.kfdel.disabled = selectedKf < 0;
    els.kfcount.textContent = clip.crop.keyframes.length ? clip.crop.keyframes.length + " titik gerak" : "Belum ada titik gerak.";
    els.timeline.setAttribute("aria-valuemax", outLen().toFixed(1));
    drawRuler();
    drawTrim();
    drawBlocks();
    drawHookTrack();
    drawWmTrack();
    drawStrip();
    drawWave();
    drawCuts();
    drawSuggestions();
    drawOvTrack();
    last.ph = "";
  };
  const setZoom = (z, anchor) => {
    const sc = els.tlscroll;
    const max = Math.max(1, 120 * (tl.we - tl.ws) / Math.max(1, tl.vw));
    const next = timelineZoom(tl.zoom, z, sc.scrollLeft, anchor, tl.vw, max);
    tl.zoom = next.zoom;
    els.tlinner.style.width = tl.zoom * 100 + "%";
    els.tzoom.max = max;
    els.tzoom.value = tl.zoom;
    els.tzoom.setAttribute("aria-valuetext", pps().toFixed(1) + " piksel per detik");
    sc.scrollLeft = next.scroll;
    tinyBlocks();
    drawRuler();
    drawStrip();
    drawWave();
    reloadMedia();
  };
  const zoomAtPlayhead = (z) => {
    const sc = els.tlscroll, x = pctAt(clip.start + rel()) / 100 * tlPx();
    if (x < sc.scrollLeft || x > sc.scrollLeft + tl.vw) sc.scrollLeft = x - tl.vw / 2;
    setZoom(z, Math.max(0, Math.min(tl.vw, x - sc.scrollLeft)));
  };
  ctx.on(els.tzoom, "input", () => zoomAtPlayhead(Number(els.tzoom.value)));
  ctx.on(els.tzin, "click", () => zoomAtPlayhead(tl.zoom * 1.5));
  ctx.on(els.tzout, "click", () => zoomAtPlayhead(tl.zoom / 1.5));
  const fitTl = () => {
    tlWin();
    // Zoom so the clip itself fills the view, then scroll its start into place.
    const z = (tl.we - tl.ws) / Math.max(0.5, outLen() * 1.04);
    setZoom(z, 0);
    els.tlscroll.scrollLeft = Math.max(0, (pctOut(-outLen() * 0.02) / 100) * tlPx());
  };
  ctx.on(els.tfit, "click", fitTl);
  const toggleSnap = () => {
    snapOn = !snapOn;
    store.set("clipx.snap", snapOn ? "1" : "0");
    els.tsnap.setAttribute("aria-pressed", String(snapOn));
    Header.check("snap", snapOn);
  };
  els.tsnap.setAttribute("aria-pressed", String(snapOn));
  ctx.on(els.tsnap, "click", toggleSnap);
  els.tgrid.value = gridMode;
  ctx.on(els.tgrid, "change", () => { setGridMode(els.tgrid.value); drawGuides(); });
  ctx.on(els.tlscroll, "wheel", (event) => {
    if (event.ctrlKey) {
      event.preventDefault();
      setZoom(tl.zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event.clientX - els.tlscroll.getBoundingClientRect().left);
    } else if (!event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX) && tl.zoom > 1) {
      if (event.target.closest(".tl-ovs")) return;
      event.preventDefault();
      if (window.ClieppSmoothScroll?.scrollBy) window.ClieppSmoothScroll.scrollBy(els.tlscroll, event.deltaY, 0);
      else els.tlscroll.scrollLeft += event.deltaY;
    }
  }, { passive: false });
  let scrollFrame = 0;
  ctx.on(els.tlscroll, "scroll", () => {
    els.tlheads.scrollTop = els.tlscroll.scrollTop;
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; drawRuler(); drawStrip(); drawWave(); });
  });
  ctx.defer(() => cancelAnimationFrame(scrollFrame));
  let fitted = false;
  const tlObserver = new ResizeObserver(() => {
    els.tlheadinner.style.height = els.tlscroll.clientHeight + "px";
    const w = els.tlscroll.clientWidth, h = els.tvideo.clientHeight;
    if (w === tl.vw && h === tl.vh) return;
    tl.vw = w;
    tl.vh = h;
    // First real width: open fitted to the clip instead of the padded window.
    if (!fitted && w) { fitted = true; fitTl(); }
    tinyBlocks();
    drawRuler();
    drawStrip();
    drawWave();
  });
  tlObserver.observe(els.tlscroll);
  tlObserver.observe(els.tvideo);
  ctx.defer(() => tlObserver.disconnect());

  // Timeline pointer: ruler/playhead = seek, trim handles, caption blocks (move / stretch), hook duration.
  let tdrag = null;
  const outAt = (clientX) => tl.ws + (clientX - (tdrag ? tdrag.left - els.tlscroll.scrollLeft : els.tlinner.getBoundingClientRect().left)) / pps();
  const tAt = (clientX) => outToSrc(clip.cuts, outAt(clientX), clip.start);
  const r3t = (v) => Math.round(v * 1000) / 1000;
  const phTime = el("span", { class: "tl-ph-t" });
  els.tlph.append(phTime);
  const band = el("div", { class: "tl-band", hidden: true });
  els.tlinner.append(band);
  const snapLine = el("div", { class: "tl-snap-line", hidden: true });
  els.tlinner.append(snapLine);
  const snapTargets = (d) => [0, outLen(), ovNow(),
    ...clip.volume_keys.filter((k) => k !== d.key).map((k) => srcToOut(clip.cuts, k.t, clip.start)),
    ...clip.splits.map((t) => srcToOut(clip.cuts, t, clip.start)),
    ...clip.cuts.map(([a]) => srcToOut(clip.cuts, a, clip.start)),
    ...clip.overlays.filter((o) => o.id !== d.id).flatMap((o) => [o.start, o.end]),
    ...blocks.filter((_, k) => d.kind !== "blk" || k !== d.k).flatMap((b) => [b.s, b.e].map((t) => b.out ? t : srcToOut(clip.cuts, clip.start + t, clip.start))),
    ...(clip.timeline ? [...tlPlan().runs, ...TL.videoWindows(clip.timeline)].flatMap((x) => (d.kind === "tseg" && x.i === d.i ? [] : [x.out_start, x.out_end])) : []),
    ...["hook", "logo", "banner"].filter((key) => d.key !== key).flatMap((key) => { const b = blockRange(key); return [b.start, b.end]; })];
  const snapMove = (points, d, off) => {
    const result = timelineSnap(points, d.targets, 8 / d.pps, !snapOn || off);
    snapLine.hidden = result.hit === null;
    if (result.hit !== null) snapLine.style.left = pctOut(result.hit) + "%";
    return result.delta;
  };
  const clearDrop = () => els.tov.querySelectorAll(".drop-row").forEach((n) => n.classList.remove("drop-row"));
  // Seek drag: playhead follows the pointer at once; the video seek is rAF-throttled (fastSeek while dragging, exact on release).
  const seekMove = (d) => {
    const at = outAt(d.cx);
    d.t = Math.max(0, Math.min(outLen(), at + snapMove([at], d, d.alt)));
    els.tlph.style.left = pctOut(d.t) + "%";
    phTime.textContent = clock(d.t, true);
    if (!d.raf) d.raf = requestAnimationFrame(() => {
      d.raf = 0;
      if (tdrag !== d) return;
      const at = outToSrc(clip.cuts, d.t, clip.start);
      tlPick(at);
      if (video.fastSeek) video.fastSeek(at); else video.currentTime = at;
    });
  };
  // Edge auto-scroll (40px zones): 1 + 23 * depth^2 px per 16ms frame, playhead re-placed from the same pointer x.
  const edgeScroll = (d) => {
    const sc = els.tlscroll, box = d.scrollBox;
    const depth = Math.max(0, Math.min(1, (box.left + 40 - d.cx) / 40)) || -Math.max(0, Math.min(1, (d.cx - box.right + 40) / 40));
    if (!depth || d.scroll) return;
    d.scroll = requestAnimationFrame(() => {
      d.scroll = 0;
      if (tdrag !== d) return;
      const before = sc.scrollLeft;
      sc.scrollLeft -= Math.sign(depth) * (1 + 23 * depth * depth);
      if (sc.scrollLeft === before) return;
      seekMove(d);
      edgeScroll(d);
    });
  };
  const bandHits = (d, x1, y1) => {
    const box = els.tlinner.getBoundingClientRect(), lane = els.ttext.getBoundingClientRect();
    const l = Math.min(d.x0, x1), rr = Math.max(d.x0, x1), t = Math.min(d.y0, y1), b = Math.max(d.y0, y1);
    const rect = { left: l, right: rr, top: t, bottom: b };
    const hits = b < lane.top || t > lane.bottom ? [] : [...els.ttext.querySelectorAll(".tl-blk")].filter((node) => rectHits(rect, node.getBoundingClientRect())).map((node) => { const b = blocks[node.dataset.b]; return b.key ?? b.ids[0]; });
    Object.assign(band.style, { left: l - box.left + "px", top: t - box.top + "px", width: rr - l + "px", height: b - t + "px" });
    return hits;
  };
  const startTDrag = (event) => {
    if (event.button !== 0 || event.target.closest(".kf")) return;
    if (event.target.closest("input")) return;
    const join = event.target.closest("[data-cut]");
    if (join) return;
    const audioNode = event.target.closest("[data-audio-key]");
    const trim = event.target.closest(".tl-trim");
    const part = event.target.closest(".tl-seg");
    const header = event.target.closest("[data-ovpick]");
    const blk = header ? els.tov.querySelector('[data-ov="' + header.dataset.ovpick + '"]') : event.target.closest(".tl-blk");
    const edge = event.target.dataset.edge || "";
    let d = null;
    const tsegNode = clip.timeline && event.target.closest("[data-tseg]");
    const taudNode = clip.timeline && event.target.closest("[data-taud]");
    const cblkNode = clip.timeline && event.target.closest(".tl-cblk");
    if (event.target.closest("[data-junction], .tl-hb, .tl-subhead")) return;
    if (tsegNode) {
      const i = Number(tsegNode.dataset.tseg), run = [...tlPlan().runs, ...TL.videoWindows(clip.timeline)].find((r) => r.i === i);
      tlSelect(i);
      if (tlLocked("video")) return;
      d = { kind: "tseg", i, edge, node: segLayer.querySelector('[data-tseg="' + i + '"]'), run, seg: structuredClone(clip.timeline.segments[i]), box: els.tvideo.getBoundingClientRect() };
    } else if (taudNode) {
      const k = Number(taudNode.dataset.taud);
      tlSelect(-1, k);
      const a = clip.timeline.audio[k];
      if (clip.timeline.tracks.find((t) => t.id === a.track_id)?.locked) return;
      d = { kind: "taud", k, edge, node: taudNode, a: structuredClone(a), box: els.taudio.getBoundingClientRect() };
    } else if (cblkNode && !(event.shiftKey || event.ctrlKey || event.metaKey)) {
      if (fillJob) return;
      const k = Number(cblkNode.dataset.b), b = blocks[k];
      const row = textTracks().find((t) => t.id === b.track_id);
      tlSelect(); setSel([b.key]);
      if (row?.locked) return;
      d = { kind: "cblk", k, node: cblkNode, edge, s: b.s, e: b.e, box: els.ttext.getBoundingClientRect() };
    }
    if (d) { /* timeline drag picked */ }
    else if (audioNode) {
      audioKey = Number(audioNode.dataset.audioKey);
      const key = clip.volume_keys[audioKey];
      d = { kind: "audio", key, node: audioNode, t: key.t, gain: key.gain, height: keyLayer.clientHeight || 26 };
      selSeg = null; selCut = -1; tlSel.clear(); ovSel = ""; drawCuts(); drawOvTrack(); drawAudioKeys();
    } else if (trim) d = { kind: "trim", edge: trim.dataset.edge, a: clip.start, b: clip.end };
    else if (part && edge) d = { kind: "part", edge, node: part, part: { a: Number(part.dataset.partA), b: Number(part.dataset.partB) } };
    else if (blk?.dataset.freeblock) {
      if (blk.classList.contains("off")) return;
      const range = blockRange(blk.dataset.freeblock);
      d = { kind: "freeblock", key: blk.dataset.freeblock, node: blk, edge, s: range.start, e: range.end };
    } else if (blk && blk.dataset.ov) {
      const o = ovById(blk.dataset.ov);
      if (!o) return;
      ovSel = o.id; selSeg = null; selCut = -1; tlSel.clear(); previewPick = "overlay";
      d = { kind: "ov", id: o.id, node: blk, edge, s: o.start, e: o.end, original: { ...o },
        rows: [...els.tov.children].map((n) => ({ node: n, id: n.dataset.ovrow, box: n.getBoundingClientRect() })),
        group: o.kind === "text", rowBox: els.tov.getBoundingClientRect() };
    } else if (blk && blk.dataset.b) {
      if (fillJob) return;
      ovSel = ""; selSeg = null; selCut = -1; drawCuts(); drawOvTrack();
      const k = Number(blk.dataset.b), b = blocks[k];
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const key = b.key ?? b.ids[0];
        if (tlSel.has(key)) tlSel.delete(key); else tlSel.add(key);
        markSel();
        return;
      }
      d = { kind: "blk", k, node: blk, edge, s: b.s, e: b.e, lo: k ? Math.min(b.s, blocks[k - 1].e) : 0, hi: k + 1 < blocks.length ? Math.max(b.e, blocks[k + 1].s) : len() };
    } else if (event.target.closest(".tl-ruler, .tl-ph, .tl-video, .tl-audio")) d = { kind: "seek", lane: Boolean(event.target.closest(".tl-video")), audLane: Boolean(event.target.closest(".tl-audio")) };
    else if (event.target.closest(".tl-track") && !blk) d = { kind: "band", y0: event.clientY, base: event.shiftKey ? [...tlSel] : [] };
    if (!d) return;
    if (d.kind !== "audio") { audioKey = -1; drawAudioKeys(); }
    event.preventDefault();
    if (!video.paused) video.pause();
    els.tlinner.setPointerCapture(event.pointerId);
    d.x0 = d.cx = event.clientX;
    d.y0 = event.clientY;
    d.pps = pps();
    d.left = els.tlinner.getBoundingClientRect().left + els.tlscroll.scrollLeft;
    d.scrollBox = els.tlscroll.getBoundingClientRect();
    d.alt = event.altKey;
    d.targets = snapTargets(d);
    d.moved = false;
    tdrag = d;
    if (d.kind === "seek") { stopAt = null; els.tlph.classList.add("drag"); seekMove(d); }
  };
  ctx.on(els.tlinner, "pointerdown", startTDrag);
  ctx.on(els.tovh, "pointerdown", startTDrag);
  rafMove(ctx, els.tlinner, (event) => {
    const d = tdrag;
    if (!d) return;
    const dt = (event.clientX - d.x0) / d.pps;
    if (d.kind === "band") {
      if (!d.moved && Math.hypot(event.clientX - d.x0, event.clientY - d.y0) <= 4) return;
      d.moved = true;
      band.hidden = false;
      setSel([...d.base, ...bandHits(d, event.clientX, event.clientY)]);
      return;
    }
    if (d.kind === "seek") { d.moved = true; d.cx = event.clientX; d.alt = event.altKey; seekMove(d); edgeScroll(d); return; }
    if (d.kind === "ov" && !d.edge && !d.axis) {
      if (Math.hypot(event.clientX - d.x0, event.clientY - d.y0) < 6) return;
      d.axis = Math.abs(event.clientY - d.y0) > Math.abs(event.clientX - d.x0) ? "y" : "x";
    }
    if (!d.moved && Math.hypot(event.clientX - d.x0, event.clientY - d.y0) < (["blk", "cblk"].includes(d.kind) && !d.edge ? 5 : 2)) return;
    d.moved = true;
    if (d.kind === "tseg") {
      const runs = tlPlan().runs, run = d.run, seg = d.seg;
      if (d.edge) {
        // Trim in source time; length on screen = source / speed.
        const pt = (d.edge === "l" ? run.out_start : run.out_end) + dt, shift = dt + snapMove([pt], d, event.altKey);
        const ds = shift * seg.speed;
        d.ns = d.edge === "l" ? Math.max(clip.start, Math.min(seg.src_end - 0.1, seg.src_start + ds)) : seg.src_start;
        d.ne = d.edge === "r" ? Math.min(clip.end, Math.max(seg.src_start + 0.1, seg.src_end + ds)) : seg.src_end;
        const w = (d.ne - d.ns) / seg.speed;
        spanOut(d.node, d.edge === "l" ? run.out_end - w : run.out_start, d.edge === "l" ? run.out_end : run.out_start + w);
        return;
      }
      const w = run.out_end - run.out_start;
      let s = run.out_start + dt;
      s += snapMove([s, s + w], d, event.altKey);
      spanOut(d.node, Math.max(0, s), Math.max(0, s) + w);
      d.node.style.zIndex = 3;
      const tracks = clip.timeline.tracks.filter((t) => t.type === "video");
      d.row = tracks[Math.max(0, Math.min(tracks.length - 1, Math.floor((event.clientY - d.box.top) / (d.box.height / tracks.length))))]?.id;
      d.nt = Math.max(0, Math.min(outLen() - w, s));
      if (d.row !== "trk_main" || seg.tl_start !== undefined) { spanOut(d.node, d.nt, d.nt + w); d.node.style.transform = "translateY(" + (event.clientY - d.y0) + "px)"; return; }
      if (clip.timeline.magnet) {
        // Reorder: insertion index by centre of the dragged block against other runs' centres.
        const mid = s + w / 2;
        let to = runs.filter((x) => x.i !== d.i && (x.out_start + x.out_end) / 2 < mid).length;
        const others0 = runs.filter((x) => x.i !== d.i);
        d.to = to < others0.length ? others0[to].i - (others0[to].i > d.i ? 1 : 0) : clip.timeline.segments.length - 1;
        const others = runs.filter((x) => x.i !== d.i);
        const at = to < others.length ? others[to].out_start : others.length ? others[others.length - 1].out_end : 0;
        insertLine.hidden = to === d.i;
        insertLine.style.left = pctOut(at) + "%";
      } else {
        // Magnet off: horizontal drag sets this segment's gap (>= 0) after the previous run.
        const rank = runs.findIndex((r) => r.i === d.i), prevEnd = rank > 0 ? runs[rank - 1].out_end - runs[rank - 1].fade : 0;
        d.gap = Math.max(0, Math.min(10, Math.round((s - prevEnd) * 1000) / 1000));
      }
      return;
    }
    if (d.kind === "taud") {
      const len0 = (d.a.src_end - d.a.src_start) / d.a.speed;
      if (d.edge) {
        const ds = (dt + snapMove([(d.edge === "l" ? d.a.tl_start : d.a.tl_start + len0) + dt], d, event.altKey)) * d.a.speed;
        d.ns = d.edge === "l" ? Math.max(clip.start, Math.min(d.a.src_end - 0.1, d.a.src_start + ds)) : d.a.src_start;
        d.ne = d.edge === "r" ? Math.min(clip.end, Math.max(d.a.src_start + 0.1, d.a.src_end + ds)) : d.a.src_end;
        d.nt = d.edge === "l" ? Math.max(0, d.a.tl_start + (d.ns - d.a.src_start) / d.a.speed) : d.a.tl_start;
        spanOut(d.node, d.nt, d.nt + (d.ne - d.ns) / d.a.speed);
        return;
      }
      let s = d.a.tl_start + dt;
      s = Math.max(0, s + snapMove([s, s + len0], d, event.altKey));
      d.nt = s;
      spanOut(d.node, s, s + len0);
      // Vertical: below the audio row = new audio track; inside = pick a row.
      const auds = clip.timeline.tracks.filter((t) => t.type === "audio"), y = event.clientY;
      d.row = y > d.box.bottom ? "new" : auds[Math.max(0, Math.min(auds.length - 1, Math.floor((y - d.box.top) / (d.box.height / auds.length))))]?.id;
      els.taudio.classList.toggle("drop-row", d.row === "new");
      return;
    }
    if (d.kind === "cblk") {
      const shift = dt + snapMove(d.edge === "r" ? [d.e + dt] : [d.s + dt, d.e + dt], d, event.altKey);
      if (d.edge === "l") { d.ns = Math.max(0, Math.min(d.e - .05, d.s + shift)); d.ne = d.e; }
      else if (d.edge === "r") { d.ns = d.s; d.ne = Math.min(outLen(), Math.max(d.s + .05, d.e + shift)); }
      else { d.ns = Math.max(0, Math.min(outLen() - (d.e - d.s), d.s + shift)); d.ne = d.ns + d.e - d.s; }
      spanOut(d.node, d.ns, d.ne);
      const rows = textTracks(), y = event.clientY;
      d.row = y < d.box.top - 4 || y > d.box.bottom + 4 ? "new" : rows[Math.max(0, Math.min(rows.length - 1, Math.floor((y - d.box.top) / (d.box.height / rows.length))))]?.speaker;
      els.ttext.classList.toggle("drop-row", d.row === "new");
      return;
    }
    if (d.kind === "audio") {
      const out = srcToOut(clip.cuts, d.t, clip.start) + dt;
      const others = clip.volume_keys.filter((k) => k !== d.key), sorted = others.map((k) => k.t).sort((a, b) => a - b);
      const lo = [...sorted].reverse().find((t) => t < d.t), hi = sorted.find((t) => t > d.t);
      d.key.t = r3t(Math.max(lo === undefined ? clip.start : lo + .001, Math.min(hi === undefined ? clip.end : hi - .001, outToSrc(clip.cuts, out + snapMove([out], d, event.altKey), clip.start))));
      d.key.gain = Math.max(0, Math.min(2, r3t(d.gain - (event.clientY - d.y0) / d.height * 2)));
      keyReadout.hidden = false; keyReadout.textContent = Math.round(d.key.gain * 100) + "%";
      drawAudioKeys(); drawWave(); previewGain(); return;
    }
    if (d.kind === "part") {
      const old = d.edge === "l" ? d.part.a : d.part.b, out = srcToOut(clip.cuts, old, clip.start);
      d.next = trimPart(clip, d.part, d.edge, old + dt + snapMove([out + dt], d, event.altKey));
      span(d.node, d.edge === "l" ? d.next.at : d.part.a, d.edge === "r" ? d.next.at : d.part.b);
      return;
    }
    if (d.kind === "trim") {
      const base = d.edge === "l" ? 0 : outLen(), shift = dt + snapMove([base + dt], d, event.altKey);
      if (d.edge === "l") d.na = Math.max(outToSrc(clip.cuts, tl.ws, clip.start), Math.min(clip.end - 1, clip.start + shift)), d.nb = clip.end;
      else d.na = clip.start, d.nb = Math.min(outToSrc(clip.cuts, tl.we, clip.start), Math.max(clip.start + 1, clip.end + shift));
      drawTrim(d.na, d.nb);
      return;
    }
    if (d.kind === "freeblock") {
      const shift = dt + snapMove((d.edge === "l" ? [d.s] : d.edge === "r" ? [d.e] : [d.s, d.e]).map((t) => t + dt), d, event.altKey);
      d.ns = d.edge === "r" ? d.s : Math.max(0, Math.min(d.edge === "l" ? d.e - .05 : outLen() - (d.e - d.s), d.s + shift));
      d.ne = d.edge === "l" ? d.e : d.edge === "r" ? Math.min(outLen(), Math.max(d.s + .05, d.e + shift)) : d.ns + d.e - d.s;
      spanOut(d.node, d.ns, d.ne);
      return;
    }
    if (d.kind === "ov") {
      // Output seconds; snaps to the playhead, the clip ends and other layer edges (6px), Alt or snap off skips it.
      const kept = outLen();
      let s = d.s, e = d.e;
      if (d.edge === "l") { s += dt; s += snapMove([s], d, event.altKey); s = Math.max(0, Math.min(e - 0.1, s)); }
      else if (d.edge === "r") { e += dt; e += snapMove([e], d, event.altKey); e = Math.min(kept, Math.max(s + 0.1, e)); }
      else if (d.axis !== "y") { const w = e - s; s += dt; s += snapMove([s, s + w], d, event.altKey); s = Math.max(0, Math.min(kept - w, s)); e = s + w; }
      if (!d.edge && d.axis === "y") {
        clearDrop();
        const eligible = d.rows;
        const row = d.rows.find((r) => event.clientY >= r.box.top && event.clientY < r.box.bottom)
          || (event.clientY < d.rowBox.top ? eligible[0] : event.clientY >= d.rowBox.bottom ? eligible.at(-1) : null);
        d.row = row?.id || "";
        if (d.row && d.row !== d.id) row.node.classList.add("drop-row");
        d.node.style.transform = "translateY(" + Math.max(d.rowBox.top - d.y0, Math.min(d.rowBox.bottom - d.y0, event.clientY - d.y0)) + "px)";
      }
      if (d.edge) { const next = trimLayer(d.original, d.edge, d.edge === "l" ? s : e, kept); s = next.start; e = next.end; }
      d.ns = s; d.ne = e;
      spanOut(d.node, s, e);
      return;
    }
    let s = d.s, e = d.e;
    const points = (d.edge === "l" ? [s] : d.edge === "r" ? [e] : [s, e]).map((t) => srcToOut(clip.cuts, clip.start + t, clip.start) + dt);
    const shift = dt + snapMove(points, d, event.altKey);
    const moved = (t) => outToSrc(clip.cuts, srcToOut(clip.cuts, clip.start + t, clip.start) + shift, clip.start) - clip.start;
    const minWord = Math.min(0.05, d.e - d.s);
    if (d.edge === "l") s = Math.max(d.lo, Math.min(d.e - minWord, moved(d.s)));
    else if (d.edge === "r") e = Math.min(d.hi, Math.max(d.s + minWord, moved(d.e)));
    else { const w = d.e - d.s; s = Math.max(d.lo, Math.min(d.hi - w, moved(d.s))); e = s + w; }
    d.ns = s; d.ne = e;
    span(d.node, clip.start + s, clip.start + e);
    d.node.classList.toggle("tiny", (e - s) * pps() < 28);
  });
  const applyBlock = (b, ns, ne) => {
    if (fillJob) return;
    const list = ensureManual(), ids = new Set(b.ids), k = (ne - ns) / (b.e - b.s || 1);
    const map = (t) => clip.start + ns + (t - clip.start - b.s) * k;
    for (const w of list) {
      if (!ids.has(w.i)) continue;
      const s = Math.max(clip.start, map(w.s));
      w.s = r3t(s);
      w.e = r3t(Math.min(clip.end, Math.max(s + 0.05, map(Math.min(w.e, clip.start + b.e)))));
    }
    saveWords();
    wordsChanged();
  };
  let lastTap = { k: -1, at: 0 };
  const endTDrag = () => {
    const d = tdrag;
    if (!d) return;
    tdrag = null;
    snapLine.hidden = true;
    clearDrop();
    insertLine.hidden = true;
    els.taudio.classList.remove("drop-row"); els.ttext.classList.remove("drop-row");
    if (d.kind === "tseg" || d.kind === "taud" || d.kind === "cblk") {
      if (!d.moved) {
        if (d.kind === "tseg") seekTo(outToSrc(clip.cuts, Math.max(d.run.out_start, outAt(d.x0)), clip.start) - clip.start);
        else if (d.kind === "cblk") {
          const b = blocks[d.k];
          if (b) {
            selectWord(b.ids[0], false);
            const now = performance.now();
            if (lastTap.k === d.k && now - lastTap.at < 400) { lastTap = { k: -1, at: 0 }; editBlock(d.k); return; }
            lastTap = { k: d.k, at: now };
          }
          seekTo(outToSrc(clip.cuts, d.s + 0.01, clip.start) - clip.start);
        } else drawTlTracks();
        return;
      }
      tlDrop(d);
      return;
    }
    if (d.kind === "audio") { keyReadout.hidden = true; if (d.moved) saveAudioKeys(); return; }
    if (d.kind === "seek") {
      cancelAnimationFrame(d.raf);
      cancelAnimationFrame(d.scroll);
      els.tlph.classList.remove("drag");
      if (d.t !== undefined) { const at = outToSrc(clip.cuts, d.t, clip.start); tlPick(at); video.currentTime = at; syncClock(at); }
      if (d.audLane && !d.moved) { tlSelect(-1, -1); $("#tb-seg", r)?.click(); }
      else if (d.lane && !ovSel && !d.moved && d.t !== undefined) selectAt(outToSrc(clip.cuts, d.t, clip.start));
      return;
    }
    if (d.kind === "band") {
      band.hidden = true;
      // A click on empty lane: seek there and drop the selection.
      if (!d.moved) { setSel(d.base); if (!d.base.length) { stopAt = null; seekTo(tAt(d.x0) - clip.start); } }
      return;
    }
    if (d.kind === "ov") {
      const o = ovById(d.id);
      d.node.style.transform = "";
      if (o && d.moved && d.ns !== undefined) {
        if (d.edge) Object.assign(o, trimLayer(d.original, d.edge, r3t(d.edge === "l" ? d.ns : d.ne), outLen()));
        else { o.start = r3t(d.ns); o.end = r3t(d.ne); }
        if (d.row && d.row !== d.id) {
          const next = tlBase(); if (!next) return;
          const order = TL.layerOrder(next, clip.overlays); order.splice(order.indexOf(d.id), 1); order.splice(order.indexOf(d.row) + 1, 0, d.id); next.z = order;
          tlCommit(next, "z-overlay-order");
        } else saveOv();
      }
      ovSelect(d.id);
      return;
    }
    if (!d.moved) {
      // Click on a block: jump to it. Second click within 400ms edits it (pointer capture retargets native dblclick).
      if (d.kind === "blk") {
        const id = blocks[d.k].ids[0];
        document.activeElement?.blur();
        selectWord(id, false);
        const now = performance.now();
        if (lastTap.k === d.k && now - lastTap.at < 400) { lastTap = { k: -1, at: 0 }; editBlock(d.k); return; }
        lastTap = { k: d.k, at: now };
        seekTo(d.s + 0.01);
      }
      return;
    }
    if (d.kind === "part" && d.next) setCuts(d.next.cuts, "clip:part-trim", d.next.splits);
    else if (d.kind === "trim" && d.na !== undefined) setTimes(d.na, d.nb);
    else if (d.kind === "freeblock" && d.ns !== undefined) { const next = tlBase(); if (next) { (next.blocks ||= {})[d.key] = { start: r3t(d.ns), end: r3t(d.ne) }; tlCommit(next, "block-" + d.key); } }
    else if (d.kind === "blk" && d.ns !== undefined) applyBlock(blocks[d.k], d.ns, d.ne);
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.tlinner, type, endTDrag);
  ctx.defer(() => { if (tdrag) { cancelAnimationFrame(tdrag.raf); cancelAnimationFrame(tdrag.scroll); tdrag = null; } });
  const editBlock = (k) => {
    const b = blocks[k];
    if (!b) return;
    const node = els.ttext.querySelector('[data-b="' + k + '"]');
    if (!node || node.querySelector("input")) return;
    const input = el("input", { class: "tl-edit", value: b.text, "aria-label": "Edit kata takarir", maxLength: 80 });
    node.classList.add("editing");
    node.append(input);
    input.focus({ preventScroll: true });
    input.select();
    let done = false;
    const finish = (cancel) => {
      if (done) return;
      done = true;
      const next = input.value;
      input.remove();
      node.classList.remove("editing");
      if (!cancel && next.trim() !== b.text) saveBlockText(b, next);
    };
    input.addEventListener("blur", () => finish(false), { once: true });
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); finish(event.key === "Escape"); }
    });
  };
  const saveBlockText = (b, next) => {
    if (fillJob) return;
    const parts = next.trim().split(/\s+/).filter(Boolean).map((w) => w.slice(0, 80));
    if (!parts.length) { say(els.msg, false, "Baris butuh minimal satu kata. Hapus kata lewat Transkrip."); return; }
    const list = ensureManual(), ids = new Set(b.ids);
    const old = list.filter((w) => ids.has(w.i)).sort((a, z) => a.s - z.s);
    const spanA = b.out && old.length ? old[0].s : clip.start + b.s;
    const spanB = b.out && old.length ? old[old.length - 1].e : clip.start + b.e;
    clip.words[langKey()] = [...list.filter((w) => !ids.has(w.i)), ...replaceWordSpan(old, parts, spanA, spanB, newWordId([...transcript, ...list], style().words))];
    saveWords("words:line:" + b.ids.join(","), false);
    wordsChanged();
  };
  ctx.on(els.timeline, "keydown", (event) => {
    if (event.target.closest(".kf")) return;
    const step = matches(event, "seek_start") ? -Infinity : matches(event, "seek_end") ? Infinity : { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    stopAt = null;
    seekTo(outToSrc(clip.cuts, Number.isFinite(step) ? ovNow() + step * (event.shiftKey ? 5 : 1) : step < 0 ? 0 : outLen(), clip.start) - clip.start);
  });
  const last = { ph: "", time: "", cx: "" };
  let fsOn = false, fsSeeking = false;
  // Smooth 60fps monotonic clock + transition/anti-blink compositor for glitch-free cuts & effects.
  let clockSrc = 0, clockWall = 0;
  const syncClock = (t = video.currentTime) => { clockSrc = t; clockWall = performance.now(); };
  const smoothSrc = () => {
    const raw = video.currentTime;
    if (video.paused || video.seeking || gapHold || !clockWall) return raw;
    const est = clockSrc + (performance.now() - clockWall) / 1000 * (video.playbackRate || 1);
    if (Math.abs(est - raw) > 0.085) { syncClock(raw); return raw; }
    return est;
  };
  const smoothRel = () => Math.max(0, Math.min(len(), smoothSrc() - clip.start));
  const smoothOvNow = () => {
    if (gapHold) return gapOut();
    const s = smoothSrc();
    if (!clip.timeline) return srcToOut(clip.cuts, s, clip.start);
    const r = tlPlan().runs.find((r) => r.i === tlRun);
    if (r && s >= r.src_start - 1e-6 && s <= r.src_end + 1e-6) return Math.min(r.out_end, r.out_start + Math.max(0, s - r.src_start) / r.speed);
    return srcToOut(clip.cuts, s, clip.start);
  };
  const snapCv = document.createElement("canvas"), snap2d = snapCv.getContext("2d");
  const inSnapCv = document.createElement("canvas"), inSnap2d = inSnapCv.getContext("2d");
  const tr2d = els.trcv.getContext("2d"), outTr2d = els.outtrcv.getContext("2d");
  const userMuted = () => els.mute.getAttribute("aria-pressed") === "true";
  let cueAt = -1, snapReady = false, holdSeeking = false, activeTr = null;
  const stopStandby = () => {
    if (!standby.paused) standby.pause();
    standby.muted = true; standby.volume = 0; standby.hidden = true;
    cueAt = -1;
  };
  const swapActive = (outgoing, incoming) => {
    stopVfc();
    video = incoming; standby = outgoing;
    video.hidden = false;
    placed = "";
    if (!video.paused && hasVfc && (panelGeo.length || layOn)) vfc = video.requestVideoFrameCallback(vfcLoop);
  };
  const captureOutgoing = () => {
    if (!frameW || !frameH) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(frameW * dpr)), h = Math.max(1, Math.round(frameH * dpr));
    if (snapCv.width !== w || snapCv.height !== h) { snapCv.width = w; snapCv.height = h; }
    renderVideoCanvas(video, snap2d, w, h, dpr, rel());
    snapReady = video.readyState >= 2 || els.outcv.width > 0;
    return snapReady;
  };
  const cueNextCut = () => {
    if (video.paused || activeTr) return;
    let target = -1;
    if (clip.timeline) {
      const p = tlPlan(), runs = p.runs, rank = runs.findIndex((r) => r.i === tlRun), r = runs[rank], next = runs[rank + 1];
      if (next && !next.gap) {
        const contiguous = !r.fade && Math.abs(next.src_start - r.src_end) < 0.05;
        const remain = (TL.handoff(p, tlRun) - video.currentTime) / (r?.speed || 1);
        if (!contiguous && remain > -0.1 && remain < 3.0) target = next.src_start;
      }
    } else if (clip.cuts.length) {
      const upcoming = clip.cuts.find(([a]) => a >= video.currentTime - 0.05 && a - video.currentTime < 3.0);
      if (upcoming) target = Math.min(upcoming[1], clip.end);
    }
    if (target >= 0 && Math.abs(cueAt - target) > 0.05) {
      cueAt = target;
      standby.muted = true; standby.volume = 0; standby.hidden = true;
      if (!standby.paused) standby.pause();
      if (standby.readyState >= 1) try { standby.currentTime = cueAt; } catch {}
    }
  };
  const drawTransition = (outNow) => {
    if (activeTr && outNow >= activeTr.startOut + activeTr.dur) {
      if (activeTr.outVid === standby) stopStandby();
      video.muted = activeTr.inMute;
      video.volume = activeTr.inVol;
      activeTr = null;
    }
    const trActive = Boolean(activeTr && !gapHold && outNow >= activeTr.startOut && outNow < activeTr.startOut + activeTr.dur);
    if (holdSeeking && !video.seeking && video.readyState >= 2) holdSeeking = false;
    const show = Boolean((trActive || (holdSeeking && !video.paused)) && frameW && frameH);
    els.trcv.hidden = !show;
    els.outtrcv.hidden = !show || els.outpane.hidden;
    if (!show) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(frameW * dpr)), h = Math.max(1, Math.round(frameH * dpr));
    if (trActive) {
      const p = Math.max(0, Math.min(1, (outNow - activeTr.startOut) / activeTr.dur)), type = activeTr.type;
      if (activeTr.outVid) {
        activeTr.outVid.muted = activeTr.outMute;
        activeTr.outVid.volume = activeTr.outVol * (1 - p);
        video.muted = activeTr.inMute;
        video.volume = activeTr.inVol * p;
      }
      if (snapCv.width !== w || snapCv.height !== h) { snapCv.width = w; snapCv.height = h; }
      if (inSnapCv.width !== w || inSnapCv.height !== h) { inSnapCv.width = w; inSnapCv.height = h; }
      if (activeTr.outVid && activeTr.outVid.readyState >= 2) {
        renderVideoCanvas(activeTr.outVid, snap2d, w, h, dpr, activeTr.outT0 + (outNow - activeTr.startOut) * activeTr.outSpeed);
        snapReady = true;
      }
      const inLive = video.readyState >= 2 && !video.seeking;
      if (inLive) renderVideoCanvas(video, inSnap2d, w, h, dpr, smoothRel());
      const paintTarget = (cv, c2d) => {
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
        c2d.clearRect(0, 0, w, h);
        if (type === "fade") {
          if (inLive) c2d.drawImage(inSnapCv, 0, 0, w, h);
          if (snapReady) { c2d.globalAlpha = 1 - p; c2d.drawImage(snapCv, 0, 0, w, h); c2d.globalAlpha = 1; }
        } else if (type === "fadeblack" || type === "fadewhite") {
          const col = type === "fadewhite" ? "#fff" : "#000";
          if (p < 0.5) {
            if (snapReady) c2d.drawImage(snapCv, 0, 0, w, h);
            c2d.fillStyle = col; c2d.globalAlpha = p * 2; c2d.fillRect(0, 0, w, h); c2d.globalAlpha = 1;
          } else {
            if (inLive) c2d.drawImage(inSnapCv, 0, 0, w, h);
            c2d.fillStyle = col; c2d.globalAlpha = (1 - p) * 2; c2d.fillRect(0, 0, w, h); c2d.globalAlpha = 1;
          }
        } else if (type === "slideleft") {
          if (inLive) c2d.drawImage(inSnapCv, (1 - p) * w, 0, w, h);
          if (snapReady) c2d.drawImage(snapCv, -p * w, 0, w, h);
        }
      };
      paintTarget(els.trcv, tr2d);
      if (!els.outtrcv.hidden) paintTarget(els.outtrcv, outTr2d);
      return;
    }
    if (!snapReady) return;
    for (const [cv, c2d] of [[els.trcv, tr2d], [els.outtrcv, outTr2d]]) {
      if (cv.hidden) continue;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      c2d.clearRect(0, 0, w, h);
      c2d.drawImage(snapCv, 0, 0, w, h);
    }
  };
  const paint = () => {
    if (!frameW) return;
    drawDividers();
    const t = smoothRel();
    placeVideo(t);
    drawManualSource();
    drawHook();
    const outNow = clip.timeline ? smoothOvNow() : t;
    const index = findEvent(outNow);
    if (index !== shownEvent) { shownEvent = index; drawCaption(index); drawCaption(index, els.outcap); markWord(t); }
    paintOccurrences(capNow(), index);
    updateTypewriter(capNow());
    if (typeSpan && els.outcap) { const ow = els.outcap.querySelector(".w.on"); if (ow) ow.textContent = typeSpan.textContent; }
    tlPreview(outNow);
    drawOutput(t);
    drawTransition(clip.timeline ? outNow : t);
    const tlOut = ovNow();
    tlAudioSync(tlOut, Boolean(gapHold) || !video.paused);
    const ph = pctOut(tlOut).toFixed(3);
    if (ph !== last.ph && !(tdrag && tdrag.kind === "seek")) {
      last.ph = ph;
      els.tlph.style.left = ph + "%";
      els.timeline.setAttribute("aria-valuenow", tlOut.toFixed(1));
      // Follow the playhead while playing when zoomed in.
      if (!video.paused && tl.zoom > 1 && !tdrag) {
        const x = (Number(ph) / 100) * tlPx(), sc = els.tlscroll;
        if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 20) sc.scrollLeft = x - 40;
      }
    }
    const time = clock(tlOut, true) + " / " + clock(outLen(), true);
    if (time !== last.time) { last.time = time; els.time.textContent = time; els.fstime.textContent = time; }
    if (fsOn && !fsSeeking) { els.fsseek.max = outLen().toFixed(2); els.fsseek.value = tlOut.toFixed(2); }
    ovPaint();
    paintTimelineLayers(tlOut);
    previewGain();
    cueNextCut();
    if (!dragging) {
      const x = currentCrop().x;
      const cx = x.toFixed(3);
      if (cx !== last.cx) {
        last.cx = cx;
        els.cx.value = cx;
        els.cxv.textContent = Math.round(x * 100) + "%";
      }
    }
  };
  let stopAt = null;
  const loop = () => {
    if (stopAt !== null && video.currentTime >= stopAt) { stopAt = null; video.pause(); }
    if (clip.timeline) { if (!video.paused) tlAdvance(); paint(); raf = video.paused ? 0 : requestAnimationFrame(loop); return; }
    const cut = !video.seeking && clip.cuts.find(([a, b]) => video.currentTime >= a && video.currentTime < b);
    if (cut && !video.paused) {
      const target = Math.min(cut[1], clip.end);
      if (standby.readyState >= 2 && !standby.seeking && Math.abs(standby.currentTime - target) < 0.2) {
        const outVid = video, inVid = standby;
        inVid.playbackRate = 1; inVid.volume = outVid.volume; inVid.muted = userMuted();
        inVid.play().catch(() => {});
        swapActive(outVid, inVid);
        stopStandby();
        syncClock(inVid.currentTime);
      } else {
        captureOutgoing(); holdSeeking = true; video.currentTime = target; syncClock();
      }
    }
    if (video.currentTime >= clip.end) { video.pause(); activeTr = null; holdSeeking = false; stopStandby(); video.currentTime = clip.start; syncClock(); }
    paint();
    raf = video.paused ? 0 : requestAnimationFrame(loop);
  };
  const stopLoop = () => { cancelAnimationFrame(raf); raf = 0; };
  ctx.defer(stopLoop);
  for (const v of [vidA, vidB]) {
    ctx.on(v, "play", (event) => {
      if (event.currentTarget !== video) return;
      syncClock();
      ensureAudio();
      els.play.innerHTML = icon("pause-fill") + "Jeda";
      els.play.setAttribute("aria-label", "Jeda");
      els.fsplay.innerHTML = icon("pause-fill");
      els.fsplay.setAttribute("aria-label", "Jeda");
      fsWake();
      if (!raf) raf = requestAnimationFrame(loop);
    });
    ctx.on(v, "pause", (event) => {
      if (event.currentTarget !== video) return;
      syncClock();
      holdSeeking = false; activeTr = null;
      stopStandby();
      els.play.innerHTML = icon("play-fill") + "Putar";
      els.play.setAttribute("aria-label", "Putar");
      els.fsplay.innerHTML = icon("play-fill");
      els.fsplay.setAttribute("aria-label", "Putar");
      fsWake();
      stopLoop();
      if (hasVfc) stopVfc();
      paint();
      drawPick();
    });
    ctx.on(v, "seeked", (event) => { if (event.currentTarget !== video) return; syncClock(); holdSeeking = false; if (video.paused) { paint(); drawPick(); } });
    ctx.on(v, "loadeddata", (event) => { if (event.currentTarget !== video) return; placed = ""; syncClock(); paint(); drawPick(); });
    ctx.on(v, "loadedmetadata", (event) => {
      if (event.currentTarget !== vidA) return;
      vidA.currentTime = root.studio?.clipState.get(cid)?.time ?? clip.start;
      syncClock(); layout();
    }, { once: true });
    ctx.on(v, "error", (event) => { if (event.currentTarget === video) say(els.msg, false, "Video sumber gagal dimuat."); });
  }
  const seekTo = (t) => {
    gapEnd(false);
    activeTr = null; holdSeeking = false; stopStandby();
    const at = clip.start + Math.max(0, Math.min(len(), t));
    if (clip.timeline) tlPick(at);
    video.currentTime = at;
    syncClock(at);
    if (video.paused) paint();
  };
  // Run owning source time t: the one outToSrc just resolved, else the first run containing it.
  const tlPick = (t) => {
    if (!clip.timeline) return;
    const runs = tlPlan().runs;
    if (tlLastOut && Math.abs(tlLastOut.src - t) < 1e-6) tlRun = tlLastOut.run;
    else { const r = runs.find((x) => x.src_start <= t && t < x.src_end); if (r) tlRun = r.i; }
    tlLastOut = null;
  };
  const fxNodes = () => [vidA, vidB, els.bg, els.spa, els.spb, els.lcv, els.outcv, els.outbg, els.trcv, els.outtrcv];
  const flash = el("div", { class: "tl-flash", hidden: true });
  els.frame.append(flash);
  const junctionBadge = el("span", { class: "tl-junction-badge", hidden: true });
  els.frame.append(junctionBadge);
  ctx.defer(() => { flash.remove(); junctionBadge.remove(); for (const n of fxNodes()) if (n) { n.style.scale = n.style.translate = n.style.filter = n.style.transformOrigin = ""; } });
  // Smooth 60fps effects + live transitions in Edit & Output preview.
  let tlFx = false;
  const tlPreview = (outNow = ovNow()) => {
    const tlv = clip.timeline;
    if (!tlv) {
      if (tlFx) { tlFx = false; vidA.playbackRate = vidB.playbackRate = 1; vidA.volume = 1; flash.hidden = els.outflash.hidden = junctionBadge.hidden = true; for (const n of fxNodes()) if (n) { n.style.scale = n.style.translate = n.style.filter = n.style.transformOrigin = ""; } }
      return;
    }
    tlFx = true;
    const p = tlPlan(), r = p.runs.find((r) => r.i === tlRun) || p.runs[0], seg = tlv.segments[r.i];
    if (video.playbackRate !== r.speed) { video.playbackRate = r.speed; syncClock(); }
    video.preservesPitch = true;
    const main = tlv.tracks.find((x) => x.id === "trk_main");
    if (!activeTr) {
      video.muted = userMuted() || seg.mute || main.muted;
      video.volume = seg.mute || main.muted ? 0 : Math.min(1, seg.volume);
    }
    const local = Math.max(0, outNow - r.out_start), L = Math.max(0.01, r.frames / p.fps);
    const scale = seg.effect === "slow_zoom" ? (1 + 0.08 * Math.min(1, local / L)).toFixed(4) : "";
    const decay = seg.effect === "shake" && local < 0.4 ? 1 - local / 0.4 : 0;
    const shake = decay > 0 ? (8 * decay * Math.sin(local * 45)).toFixed(2) + "px " + (6 * decay * Math.cos(local * 41)).toFixed(2) + "px" : "";
    const filter = seg.effect === "vivid" ? "contrast(1.08) saturate(1.2)" : "";
    const origin = seg.effect === "slow_zoom" ? "50% 50%" : "";
    for (const n of fxNodes()) if (n) {
      if (n.style.scale !== scale) n.style.scale = scale;
      if (n.style.translate !== shake) n.style.translate = shake;
      if (n.style.filter !== filter) n.style.filter = filter;
      if (n.style.transformOrigin !== origin) n.style.transformOrigin = origin;
    }
    flash.hidden = els.outflash.hidden = !(seg.effect === "flash" && local < 0.15);
    if (!flash.hidden) flash.style.opacity = els.outflash.style.opacity = String(Math.pow(Math.max(0, 1 - local / 0.15), 2).toFixed(3));
    junctionBadge.hidden = true;
  };
  // Detached audio: one hidden <audio> per clip on the source, following the output clock (render: adelay + amix).
  const tlAudioEls = new Map();
  ctx.defer(() => { for (const a of tlAudioEls.values()) { a.pause(); a.removeAttribute("src"); a.load(); } tlAudioEls.clear(); });
  const tlAudioSync = (out, playing) => {
    const wins = clip.timeline ? TL.audioWindows(clip.timeline, tlPlan()) : [];
    const live = new Set();
    for (const w of wins) {
      if (!playing || out < w.out_start || out >= w.out_end) continue;
      live.add(w.id);
      let a = tlAudioEls.get(w.id);
      if (!a) { a = new Audio(project.source_url); a.preload = "auto"; tlAudioEls.set(w.id, a); }
      const at = w.src_start + (out - w.out_start) * w.speed;
      a.playbackRate = w.speed; a.preservesPitch = true; a.volume = Math.min(1, w.volume);
      if (Math.abs(a.currentTime - at) > 0.25) a.currentTime = at;
      if (a.paused) a.play().catch(() => {});
    }
    for (const [id, a] of tlAudioEls) if (!live.has(id) && !a.paused) a.pause();
  };
  // Magnet-off gap: hold the video paused on black + silence for next.gap wall seconds, then resume (render: black/silence pad).
  const tlBlack = el("div", { class: "tl-black", hidden: true });
  els.frame.append(tlBlack);
  ctx.defer(() => tlBlack.remove());
  let gapHold = null; // { timer, from: out start of the gap, t0, len }
  const gapOut = () => gapHold ? Math.min(gapHold.from + gapHold.len, gapHold.from + (performance.now() - gapHold.t0) / 1000) : null;
  const gapEnd = (resume) => {
    if (!gapHold) return;
    clearTimeout(gapHold.timer); gapHold = null; tlBlack.hidden = els.outblack.hidden = true;
    if (resume) video.play().catch((error) => say(els.msg, false, error.message)); else paint();
  };
  ctx.defer(() => gapEnd(false));
  const gapTick = () => { if (!gapHold) return; paint(); requestAnimationFrame(gapTick); };
  // Playing timeline: switch to next run at TL.handoff; Ping-Pong pre-cued stream prevents pauses!
  const tlAdvance = () => {
    const p = tlPlan(), runs = p.runs, rank = runs.findIndex((r) => r.i === tlRun), r = runs[rank];
    if (!r || video.currentTime < TL.handoff(p, tlRun) - 1e-3) return false;
    const next = runs[rank + 1];
    if (!next) { video.pause(); activeTr = null; holdSeeking = false; stopStandby(); tlRun = runs[0].i; video.currentTime = runs[0].src_start; syncClock(); return true; }
    const contiguous = !r.fade && !next.gap && Math.abs(next.src_start - r.src_end) < 0.05 && Math.abs(video.currentTime - next.src_start) <= 0.16;
    if (contiguous) {
      tlRun = next.i;
      if (video.playbackRate !== next.speed) video.playbackRate = next.speed;
      syncClock();
      return true;
    }
    const tlv = clip.timeline, main = tlv.tracks.find((x) => x.id === "trk_main");
    const curSeg = tlv.segments[r.i], nextSeg = tlv.segments[next.i];
    const trType = curSeg?.transition_out?.type || "none";
    const outMute = userMuted() || curSeg.mute || main.muted, outVol = curSeg.mute || main.muted ? 0 : Math.min(1, curSeg.volume);
    const inMute = userMuted() || nextSeg.mute || main.muted, inVol = nextSeg.mute || main.muted ? 0 : Math.min(1, nextSeg.volume);
    const standbyReady = !next.gap && standby.readyState >= 2 && !standby.seeking && Math.abs(standby.currentTime - next.src_start) < 0.2;
    if (standbyReady) {
      const outVid = video, inVid = standby, outT0 = Math.max(0, outVid.currentTime - clip.start);
      inVid.playbackRate = next.speed; inVid.preservesPitch = true;
      inVid.muted = inMute;
      inVid.volume = r.fade > 0 && trType !== "none" ? 0 : inVol;
      inVid.play().catch(() => {});
      swapActive(outVid, inVid);
      tlRun = next.i;
      syncClock(inVid.currentTime);
      if (r.fade > 0 && trType !== "none") {
        activeTr = { type: trType, startOut: next.out_start, dur: r.fade, outVid, outVol, outMute, outT0, outSpeed: r.speed, inVol, inMute };
      } else {
        activeTr = null;
        stopStandby();
      }
      return true;
    }
    captureOutgoing();
    if (r.fade > 0 && trType !== "none" && !next.gap) activeTr = { type: trType, startOut: next.out_start, dur: r.fade, outVid: null, outVol, outMute, outT0: 0, outSpeed: r.speed, inVol, inMute };
    else activeTr = null;
    holdSeeking = true;
    tlRun = next.i;
    video.currentTime = next.src_start;
    syncClock(next.src_start);
    if (next.gap > 0) {
      activeTr = null; holdSeeking = false; stopStandby();
      gapHold = { from: next.out_start - next.gap, t0: performance.now(), len: next.gap, timer: setTimeout(() => gapEnd(true), next.gap * 1000) };
      tlBlack.hidden = els.outblack.hidden = false;
      video.pause();
      requestAnimationFrame(gapTick);
    }
    return true;
  };
  // Overlays: clip.overlays in output seconds, last item on top. Preview nodes live in .ov-layer, one timeline row each (top row = top layer).
  const OV_EXT = { image: /\.(png|jpe?g|webp)$/i, video: /\.(mp4|mov|mkv|webm)$/i };
  let ovSel = "", ovDrag = null;
  const ovNodes = new Map();
  const extraNodes = new Map();
  const bannerPreview = el("img", { class: "tl-banner-preview", alt: "", hidden: true });
  const seamPreview = el("div", { class: "tl-seam-preview", hidden: true });
  els.frame.append(bannerPreview, seamPreview);
  let bannerPath = "";
  ctx.defer(() => { bannerPreview.remove(); seamPreview.remove(); for (const n of extraNodes.values()) { n.pause(); n.removeAttribute("src"); n.load(); n.remove(); } extraNodes.clear(); });
  const paintTimelineLayers = (out) => {
    const tlv = clip.timeline, wins = tlv ? TL.videoWindows(tlv) : [], ids = new Set(wins.map((w) => w.id));
    for (const [id, n] of extraNodes) if (!ids.has(id)) { n.pause(); n.removeAttribute("src"); n.load(); n.remove(); extraNodes.delete(id); }
    for (const w of wins) {
      let n = extraNodes.get(w.id);
      if (!n) { n = el("video", { class: "tl-extra-video", playsInline: true, preload: "auto", muted: true }); n.src = project.source_url; els.frame.append(n); extraNodes.set(w.id, n); }
      const on = out >= w.out_start && out < w.out_end;
      n.hidden = !on;
      if (!on) { n.pause(); continue; }
      const local = out - w.out_start, at = Math.min(w.src_end, w.src_start + local * w.speed);
      n.muted = w.volume === 0; n.volume = Math.min(1, w.volume); n.playbackRate = w.speed; n.preservesPitch = true;
      if (n.readyState >= 1 && Math.abs(n.currentTime - at) > (video.paused ? .025 : .2)) n.currentTime = at;
      n.style.scale = w.effect === "slow_zoom" ? String(1 + .08 * local / (w.out_end - w.out_start)) : "";
      n.style.translate = w.effect === "shake" && local < .4 ? 8 * Math.sin(local * 60) + "px " + 8 * Math.cos(local * 53) + "px" : "";
      n.style.filter = w.effect === "vivid" ? "contrast(1.08) saturate(1.2)" : w.effect === "flash" && local < .15 ? "brightness(" + (1 + (1 - local / .15) * 3) + ")" : "";
      if (!video.paused || gapHold) { if (n.paused) n.play().catch(() => {}); } else if (!n.paused) n.pause();
    }
    const visible = (key) => { const range = tlv?.blocks?.[key]; return !range || out >= range.start && out < range.end; };
    const wm = wmState();
    els.wm.hidden = !(wm.enabled && wm.path && els.wm.complete && els.wm.naturalWidth && visible("logo")); placeMark();
    const banner = project.branding_effective?.bottom_banner || {};
    if (banner.path !== bannerPath) { bannerPath = banner.path || ""; if (bannerPath) bannerPreview.src = "/media/branding/bottom-banner?pid=" + pid + "&v=" + Date.now(); else bannerPreview.removeAttribute("src"); }
    bannerPreview.hidden = !(banner.enabled && banner.path && visible("banner"));
    const top = Math.min(.9 - 2 / Math.max(2, frameH), Math.max(.68, banner.y ?? .76));
    Object.assign(bannerPreview.style, { top: top * 100 + "%", width: Math.min(.75, banner.width ?? .75) * 100 + "%", maxHeight: (.9 - top) * 100 + "%" });
    const explicit = Boolean(tlv && Object.hasOwn(tlv, "z"));
    const seam = project.branding_effective?.seam_handle || {};
    seamPreview.hidden = !(seam.enabled && seam.text?.trim()); seamPreview.textContent = seam.text || "";
    const template = (CONFIG.layout_templates || []).find?.((t) => t.id === clip.crop.template);
    Object.assign(seamPreview.style, { top: (seam.y ?? template?.preview?.seam_y ?? .345) * 100 + "%", color: seam.color || "#FFFFFF", fontSize: (seam.size ?? 48) * frameH / 1920 + "px", webkitTextStroke: 10 * frameH / 1920 + "px " + (seam.outline || "#000000") });
    els.ovl.classList.toggle("tl-z-layers", explicit);
    const order = tlv ? TL.layerOrder(tlv, clip.overlays) : [];
    const z = (id) => String(10 + order.indexOf(id));
    const videoOrder = (tlv?.tracks || []).flatMap((track) => wins.filter((w) => w.track_id === track.id).map((w) => extraNodes.get(w.id)));
    const currentVideos = [...els.frame.querySelectorAll(".tl-extra-video")];
    if (!explicit && videoOrder.some((n, i) => currentVideos[i] !== n)) for (const n of videoOrder) els.frame.append(n);
    for (const w of wins) extraNodes.get(w.id).style.zIndex = explicit ? z(w.track_id) : "4";
    for (const [id, n] of ovNodes) n.style.zIndex = explicit ? z(id) : "";
    for (const [id, n] of [["captions", els.cap], ["hook", els.hook], ["logo", els.wm], ["banner", bannerPreview]]) n.style.zIndex = explicit ? z(id) : "";
    for (const n of [els.cap, ...occurrenceCaps.values()]) {
      const rank = Number(n.dataset.captionLayer || 0);
      n.style.zIndex = explicit ? z("captions") : "";
      // Integer CSS z-index: caption group uses reserved sublayers, never crossing another group.
      if (explicit) n.style.zIndex = String(Number(z("captions")) * 100 + rank);
      else if (tlv?.captions) n.style.zIndex = "2";
    }
    if (explicit) {
      for (const [id, n] of [["hook", els.hook], ["logo", els.wm], ["banner", bannerPreview], ...ovNodes]) n.style.zIndex = String(Number(z(id)) * 100);
      for (const w of wins) extraNodes.get(w.id).style.zIndex = String(Number(z(w.track_id)) * 100);
    }
    seamPreview.style.zIndex = explicit ? String(Number(z("captions")) * 100 + 60) : "2";
    if (!explicit) {
      els.ovl.style.zIndex = wins.length ? "5" : "";
      for (const n of [els.cap, ...occurrenceCaps.values(), els.hook, seamPreview]) n.style.zIndex = wins.length ? "6" : "";
      els.wm.style.zIndex = wins.length ? "7" : ""; bannerPreview.style.zIndex = wins.length ? "8" : "";
    }
  };
  const ovById = (id) => clip.overlays.find((o) => o.id === id);
  const ovNow = () => {
    if (gapHold) return gapOut();
    if (!clip.timeline) return srcToOut(clip.cuts, clip.start + rel(), clip.start);
    const r = tlPlan().runs.find((r) => r.i === tlRun), t = video.currentTime;
    if (r && t >= r.src_start - 1e-6 && t <= r.src_end + 1e-6) return Math.min(r.out_end, r.out_start + Math.max(0, t - r.src_start) / r.speed);
    return srcToOut(clip.cuts, t, clip.start);
  };
  const ovName = (o) => o.cutout ? "Cutout" : o.kind === "text" ? o.text : o.path.split(/[\\/]/).pop();
  const ovNewId = () => { let id; do id = (Math.random().toString(36).slice(2) + "000000").slice(0, 10); while (ovById(id)); return id; };
  const saveOv = (key) => patchClip({ overlays: clip.overlays }, key);
  ctx.defer(() => killMedia(els.ovl));
  // Text mirrors the ASS line: Cap style (caption font, bold, outline, shadow), \an5\pos(x*W, y*H), \fs size*H/1920.
  const ovPlace = (o, n) => {
    const s = n.style, k = frameH / 1920;
    s.left = o.x * 100 + "%";
    s.top = o.y * 100 + "%";
    s.opacity = o.opacity;
    if (o.kind !== "text") { s.width = o.w * 100 + "%"; return; }
    const st = style(), font = o.font || st.font;
    if (n.textContent !== o.text) n.textContent = o.text;
    s.fontFamily = '"' + font + '", "Arial Black", sans-serif';
    s.fontSize = o.size * k * fontScale(font) + "px";
    s.color = o.color;
    s.fontWeight = st.bold ? "900" : "400";
    s.webkitTextStroke = st.outline * k * 2 + "px " + st.outline_color;
    s.textShadow = st.shadow ? st.shadow * k + "px " + st.shadow * k + "px 0 rgba(0,0,0,.37)" : "none";
  };
  // Text renders after every image/video in the output (ASS on top), so the preview stacks it last too.
  const outOvNodes = new Map();
  const drawOv = () => {
    const ids = new Set(clip.overlays.map((o) => o.id));
    for (const [id, n] of ovNodes) if (!ids.has(id)) { if (n.tagName === "VIDEO") { n.pause(); n.removeAttribute("src"); n.load(); } n.remove(); ovNodes.delete(id); }
    for (const [id, n] of outOvNodes) if (!ids.has(id)) { n.remove(); outOvNodes.delete(id); }
    const order = [...clip.overlays.filter((o) => o.kind !== "text"), ...clip.overlays.filter((o) => o.kind === "text")];
    const want = order.map((o) => {
      let n = ovNodes.get(o.id);
      if (!n) {
        n = o.kind === "text" ? el("div", { class: "ov-text", "data-ov": o.id })
          : o.kind === "image" ? el("img", { class: "ov-media", "data-ov": o.id, draggable: false, alt: "" })
          : el("video", { class: "ov-media", "data-ov": o.id, muted: true, playsInline: true, preload: "auto" });
        if (o.kind !== "text") n.src = "/media/" + pid + "/overlay/" + cid + "/" + o.id;
        ovNodes.set(o.id, n);
      }
      ovPlace(o, n);
      return n;
    });
    if (want.some((n, i) => els.ovl.children[i] !== n)) els.ovl.replaceChildren(...want, els.ovbox);
    const wantOut = order.filter((o) => o.kind !== "video").map((o) => {
      let m = outOvNodes.get(o.id);
      if (!m) {
        m = o.kind === "text" ? el("div", { class: "ov-text" }) : el("img", { class: "ov-media", draggable: false, alt: "" });
        if (o.kind === "image") m.src = "/media/" + pid + "/overlay/" + cid + "/" + o.id;
        outOvNodes.set(o.id, m);
      }
      ovPlace(o, m);
      return m;
    });
    if (wantOut.some((m, i) => els.outovl.children[i] !== m) || els.outovl.children.length !== wantOut.length) els.outovl.replaceChildren(...wantOut);
  };
  const ovBoxPlace = () => {
    const n = ovSel && ovNodes.get(ovSel);
    els.ovbox.hidden = previewPick !== "overlay" || !n || n.hidden;
    if (els.ovbox.hidden) return;
    const f = els.frame.getBoundingClientRect(), b = n.getBoundingClientRect();
    Object.assign(els.ovbox.style, { left: b.left - f.left + "px", top: b.top - f.top + "px", width: b.width + "px", height: b.height + "px" });
  };
  // Per paint: show each layer inside [start, end]; PiP follows src_in + (t - start), playing with the main video.
  const ovPaint = () => {
    const t = ovNow(), play = !video.paused;
    for (const o of clip.overlays) {
      const n = ovNodes.get(o.id);
      if (!n) continue;
      const at = o.kind === "video" ? o.src_in + (t - o.start) : 0;
      const on = t >= o.start && t <= o.end && !(o.kind === "video" && n.duration && at > n.duration);
      if (n.hidden === on) n.hidden = !on;
      const m = outOvNodes.get(o.id);
      if (m && m.hidden === on) m.hidden = !on;
      if (o.kind !== "video") continue;
      if (!on) { if (!n.paused) n.pause(); continue; }
      if (n.readyState >= 1 && Math.abs(n.currentTime - at) > 0.2) n.currentTime = at;
      if (play && n.paused) n.play().catch(() => {});
      else if (!play && !n.paused) n.pause();
    }
    ovBoxPlace();
  };
  const drawOvTrack = () => {
    const order = clip.timeline?.z ? TL.layerOrder(clip.timeline, clip.overlays) : null;
    const list = order ? [...clip.overlays].sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id)) : layerOrder(clip.overlays).reverse();
    r.style.setProperty("--tl-layer-h", Math.min(128, list.length * 32) + "px");
    els.tov.replaceChildren(...list.map((o) => {
      const blk = el("div", { class: "tl-blk ov-blk ov-k-" + o.kind + (o.id === ovSel ? " sel" : ""), "data-ov": o.id, title: ovName(o) },
        el("i", { class: "tl-e", "data-edge": "l" }), el("span", { text: ovName(o) }), el("i", { class: "tl-e", "data-edge": "r" }));
      spanOut(blk, o.start, o.end);
      return el("div", { class: "tl-track", "data-ovrow": o.id }, blk);
    }));
    els.tovh.replaceChildren(...list.map((o) => el("div", { class: "tl-ovrow", role: "listitem", "data-zrow": o.id },
      el("i", { class: "tl-grip", "aria-hidden": "true" }),
      el("button", { class: "ov-h tl-tname", type: "button", "data-ovpick": o.id, "aria-pressed": String(o.id === ovSel), title: ovName(o), text: ovName(o) }),
      el("span", { class: "tl-hbtns" }, el("button", { class: "ibtn ov-del", type: "button", "data-ovdel": o.id, "aria-label": "Hapus lapisan " + ovName(o), title: "Hapus lapisan", innerHTML: icon("x-lg") })))));
  };
  const fillOv = () => {
    const why = [];
    for (const b of els.ovlist.querySelectorAll("[data-add]")) {
      const kind = b.dataset.add;
      const w = ["text", "image", "video", "cutout"].includes(kind) ? ovLimit(clip.overlays, kind)
        : kind === "audio-track" && (clip.timeline?.tracks.length || 0) >= 12 ? "Maksimal 12 track."
        : kind === "detach-audio" && clip.timeline && TL.limitError(clip.timeline, "audio") ? TL.limitError(clip.timeline, "audio") : "";
      b.disabled = Boolean(w);
      b.title = w;
      if (w && !why.includes(w)) why.push(w);
    }
    els.ovlim.textContent = why.join(" ");
    els.ovlim.hidden = !why.length;
    const o = ovById(ovSel);
    els.ovnone.hidden = Boolean(o);
    els.ovform.hidden = !o;
    if (!o) return;
    const set = (input, v) => { if (document.activeElement !== input) input.value = v; };
    els.ovname.textContent = ovName(o);
    els.ovrebuild.disabled = Boolean(cutoutJob);
    els.ovstale.hidden = !o.cutout || JSON.stringify([o.cutout.start, o.cutout.end, o.cutout.cuts]) === JSON.stringify([clip.start, clip.end, clip.timeline ? TL.foldable(clip.timeline, clip.start, clip.end) : clip.cuts]);
    els.ovtextg.hidden = o.kind !== "text";
    els.ovvidg.hidden = o.kind !== "video";
    els.ovwg.hidden = o.kind === "text";
    set(els.ovstart, clock(o.start, true));
    set(els.ovend, clock(o.end, true));
    els.ovop.value = o.opacity;
    const group = clip.timeline?.z ? TL.layerOrder(clip.timeline, clip.overlays) : layerOrder(clip.overlays).filter((item) => (item.kind === "text") === (o.kind === "text")).map((item) => item.id);
    els.ovup.disabled = group[group.length - 1] === o.id;
    els.ovdown.disabled = group[0] === o.id;
    if (o.kind === "text") { set(els.ovtxt, o.text); els.ovcolor.value = o.color; els.ovsize.value = o.size; }
    else els.ovw.value = o.w;
    if (o.kind === "video") { set(els.ovsrcin, o.src_in); els.ovvol.value = o.volume; els.ovmute.checked = o.mute; }
  };
  const ovAll = () => { drawOv(); drawOvTrack(); fillOv(); paint(); };
  const ovSelect = (id) => {
    if (id) { audioKey = -1; drawAudioKeys(); }
    if (id !== ovSel && els.ovform.contains(document.activeElement)) document.activeElement.blur();
    ovSel = id;
    if (id) { selSeg = null; selCut = -1; tlSel.clear(); els.ttext.querySelectorAll(".sel").forEach((n) => n.classList.remove("sel")); drawCuts(); bCut.disabled = false; }
    if (id) selectPreview("overlay");
    const tab = $("#tb-ov", r);
    if (id && tab.getAttribute("aria-selected") !== "true") tab.click();
    ovAll();
  };
  const ovRemove = (id) => {
    clip.overlays = clip.overlays.filter((o) => o.id !== id);
    if (ovSel === id) ovSel = "";
    if (clip.timeline?.z?.includes(id)) {
      clip.timeline.z = clip.timeline.z.filter((key) => key !== id);
      patchClip({ overlays: clip.overlays, timeline: clip.timeline }, "clip:overlays:delete");
    } else saveOv();
    ovAll();
  };
  const ovMove = (step) => {
    if (clip.timeline?.z) {
      const next = structuredClone(clip.timeline), list = TL.layerOrder(next, clip.overlays), i = list.indexOf(ovSel), j = i + step;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]]; next.z = list; tlCommit(next, "z-order"); ovAll(); return;
    }
    const list = layerOrder(clip.overlays), i = list.findIndex((o) => o.id === ovSel), j = i + step;
    if (i < 0 || j < 0 || j >= list.length) return;
    clip.overlays = moveLayerRow(list, ovSel, list[j].id);
    saveOv("clip:overlays:reorder");
    ovAll();
  };
  const ovEdit = (fn) => {
    const o = ovById(ovSel);
    if (!o) return;
    fn(o);
    saveOv();
    drawOv();
    drawOvTrack();
    fillOv();
    paint();
  };
  ctx.on(els.tovh, "click", (event) => {
    const del = event.target.closest("[data-ovdel]"), pick = event.target.closest("[data-ovpick]");
    if (del) ovRemove(del.dataset.ovdel);
    else if (pick) ovSelect(pick.dataset.ovpick);
  });
  ctx.on(els.ovup, "click", () => ovMove(1));
  ctx.on(els.ovdown, "click", () => ovMove(-1));
  ctx.on(els.ovdel, "click", () => ovRemove(ovSel));
  let cutoutJob = "";
  const runCutout = async (body) => {
    try {
      await save.flush();
      const job = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/cutout", body);
      if (ctx.alive) { cutoutJob = job.id; say(els.msg, null, "Menghapus latar. Progres dan Batal ada di Proses."); }
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  };
  ctx.on(els.ovrebuild, "click", async () => {
    const o = ovById(ovSel);
    if (o?.cutout) await runCutout({ box: o.cutout.box, model: o.cutout.model, overlay_id: o.id });
  });
  ctx.defer(Jobs.on(async (job) => {
    if (job.id !== cutoutJob || !["done", "error", "cancelled"].includes(job.status)) return;
    cutoutJob = "";
    if (job.status !== "done") { say(els.msg, false, job.error || "Hapus latar dibatalkan."); return; }
    try {
      await save.flush();
      const fresh = await ctx.api("/api/projects/" + pid);
      if (!ctx.alive) return;
      clip.overlays = fresh.clips.find((c) => c.id === cid).overlays || [];
      // A queued local layer save can arrive after the worker. Restore its completed cutout, not a stale whole list.
      const built = job.result?.overlay;
      if (built && !clip.overlays.some((o) => o.id === built.id && o.path === built.path)) {
        const live = clip.overlays.find((o) => o.id === built.id);
        const restored = live ? { ...live, path: built.path, start: built.start, end: built.end, src_in: 0, cutout: built.cutout } : built;
        clip.overlays = live ? clip.overlays.map((o) => o.id === built.id ? restored : o) : [...clip.overlays, restored];
        await ctx.api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: { overlays: clip.overlays } });
      }
      for (const n of ovNodes.values()) if (n.tagName === "VIDEO") { n.pause(); n.removeAttribute("src"); n.load(); n.remove(); }
      ovNodes.clear();
      record("clip:overlays:cutout");
      ovSelect(built?.id || clip.overlays.find((o) => o.cutout)?.id || "");
      say(els.msg, true, "Hasil hapus latar siap.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  }));
  const pickCutout = async () => {
    if (cutoutJob) { say(els.msg, false, "Tunggu hapus latar selesai, atau batalkan lewat Proses."); return; }
    if (video.readyState < 2) { say(els.msg, false, "Tunggu pratinjau siap sebelum menghapus latar."); return; }
    video.pause();
    // ponytail: one fixed box on a source-frame preview; add multiple boxes and tracking when needed.
    const canvas = el("canvas", { class: "cutout-preview", width: Math.min(960, src.width), height: Math.round(Math.min(960, src.width) / srcAspect), "aria-label": "Gambar area di atas subjek. Nilai area di bawah dapat diedit." });
    let box = { x: .25, y: .1, w: .5, h: .8 }, drag = null;
    const c = canvas.getContext("2d");
    const draw = () => { c.drawImage(video, 0, 0, canvas.width, canvas.height); c.strokeStyle = getComputedStyle(els.ed).getPropertyValue("--accent-primary").trim(); c.lineWidth = 2; c.strokeRect(box.x * canvas.width, box.y * canvas.height, box.w * canvas.width, box.h * canvas.height); };
    const fields = ["x", "y", "w", "h"].map((key) => el("label", { class: "field" }, key.toUpperCase(), el("input", { class: "input", type: "number", min: 0, max: 1, step: "any", value: box[key], "aria-label": "Box " + key })));
    const message = el("p", { class: "hint", role: "status", "aria-live": "polite" });
    const readBox = () => cutoutBox(Object.fromEntries(fields.map((f, i) => [["x", "y", "w", "h"][i], f.lastChild.value])));
    const sync = () => fields.forEach((f, i) => { f.lastChild.value = box[["x", "y", "w", "h"][i]]; });
    fields.forEach((f) => f.lastChild.addEventListener("input", () => {
      try { box = readBox(); say(message, null, ""); draw(); }
      catch (error) { say(message, false, error.message); }
    }));
    const point = (e) => { const b = canvas.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), y: Math.max(0, Math.min(1, (e.clientY - b.top) / b.height)) }; };
    canvas.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; e.preventDefault(); drag = point(e); canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => { if (!drag) return; const p = point(e); box = lclamp({ x: Math.min(p.x, drag.x), y: Math.min(p.y, drag.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) }); sync(); draw(); });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, () => { drag = null; });
    const model = el("select", { class: "input", "aria-label": "Model subjek" }, el("option", { value: "fast", text: "Cepat" }), el("option", { value: "quality", text: "Kualitas tinggi" }));
    const cancel = el("button", { type: "button", class: "btn", text: "Batal" });
    const form = el("form", { method: "dialog", class: "xd-in", noValidate: true }, el("header", { class: "xd-head" }, el("h2", { id: "cutout-title", text: "Hapus latar (area terpilih)" })),
      el("div", { class: "ask-body stack" }, el("p", { class: "hint", text: "Gambar kotak pada subjek. Kotak tetap sepanjang klip. Model yang belum tersedia diunduh saat proses dimulai. Hasil menjadi lapisan transparan yang bisa digeser pada pratinjau." }), canvas, el("div", { class: "row" }, ...fields), model, message),
      el("footer", { class: "xd-foot" }, cancel, el("button", { class: "btn primary", type: "submit", text: "Hapus latar" })));
    const dlg = el("dialog", { class: "xd cutout-dialog", "aria-labelledby": "cutout-title" }, form), opener = document.activeElement;
    cancel.addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      try { box = readBox(); }
      catch (error) { say(message, false, error.message); return; }
      dlg.close();
      // Match the source preview's contain-fit placement inside the output frame.
      const scale = Math.min(frameW / src.width, frameH / src.height);
      runCutout({ box, model: model.value, x: .5 + (box.x + box.w / 2 - .5) * src.width * scale / frameW,
        y: .5 + (box.y + box.h / 2 - .5) * src.height * scale / frameH, w: Math.max(.02, box.w * src.width * scale / frameW) });
    });
    dlg.addEventListener("close", () => { dlg.remove(); if (opener?.isConnected) opener.focus({ preventScroll: true }); }, { once: true });
    ctx.defer(() => { if (dlg.open) dlg.close(); });
    document.body.append(dlg); dlg.showModal(); draw();
  };
  ctx.on(els.ovtxt, "input", () => { const v = els.ovtxt.value; if (v.trim()) ovEdit((o) => { o.text = v; }); });
  ctx.on(els.ovtxt, "change", () => {
    const o = ovById(ovSel);
    if (o && !els.ovtxt.value.trim()) { say(els.msg, false, "Teks harus berisi minimal satu karakter."); els.ovtxt.value = o.text; }
  });
  ctx.on(els.ovcolor, "input", () => ovEdit((o) => { o.color = els.ovcolor.value; }));
  ctx.on(els.ovsize, "input", () => ovEdit((o) => { o.size = Number(els.ovsize.value); }));
  ctx.on(els.ovw, "input", () => ovEdit((o) => { o.w = Number(els.ovw.value); }));
  ctx.on(els.ovop, "input", () => ovEdit((o) => { o.opacity = Number(els.ovop.value); }));
  ctx.on(els.ovvol, "input", () => ovEdit((o) => { o.volume = Number(els.ovvol.value); }));
  ctx.on(els.ovmute, "change", () => ovEdit((o) => { o.mute = els.ovmute.checked; }));
  ctx.on(els.ovsrcin, "change", () => {
    const v = Number(els.ovsrcin.value);
    if (els.ovsrcin.value !== "" && v >= 0 && v <= 86400) ovEdit((o) => { o.src_in = r3t(v); });
    else say(els.msg, false, "Waktu sumber harus antara 0 dan 86400 detik.");
    fillOv();
  });
  const ovTime = (input, key) => ctx.on(input, "change", () => {
    const o = ovById(ovSel), v = parseTime(input.value);
    if (!o) return;
    const s = key === "start" ? v : o.start, e = key === "end" ? v : o.end, kept = outLen();
    if (!Number.isFinite(v) || s < 0 || e > kept + 1e-6 || e - s < 0.1) say(els.msg, false, "Lapisan harus dalam 0:00.0 - " + clock(kept, true) + ", durasi minimal 0,1 detik.");
    else {
      const next = trimLayer(o, key === "start" ? "l" : "r", r3t(v), kept);
      if (Math.abs(next[key] - v) > .001) say(els.msg, false, "Batas sumber video tercapai. Ubah waktu mulai sumber dahulu.");
      else ovEdit((x) => Object.assign(x, next));
    }
    input.value = clock(o[key], true);
  });
  ovTime(els.ovstart, "start");
  ovTime(els.ovend, "end");
  // Add menu: text is local; media is PATCHed first so a bad file never enters the list, and the media URL can serve it.
  // Portal escapes the toolbar's scrolling/clipping box; fixed coordinates never affect layout.
  document.body.append(els.ovpop);
  els.ovlist.setAttribute("role", "menu");
  els.ovlist.querySelectorAll("[data-add]").forEach((n) => n.setAttribute("role", "menuitem"));
  ctx.defer(() => els.ovpop.remove());
  const placeOvPop = () => {
    if (els.ovpop.hidden) return;
    const b = els.ovadd.getBoundingClientRect(), w = Math.min(220, window.innerWidth - 16);
    const above = b.top > window.innerHeight - b.bottom, room = Math.max(0, (above ? b.top : window.innerHeight - b.bottom) - 16);
    els.ovpop.style.width = w + "px";
    els.ovpop.style.maxHeight = room + "px";
    const h = Math.min(els.ovpop.scrollHeight, room);
    Object.assign(els.ovpop.style, { left: Math.max(8, Math.min(window.innerWidth - w - 8, b.left)) + "px", top: Math.max(8, above ? b.top - h - 6 : b.bottom + 6) + "px" });
  };
  const ovPop = (open) => {
    els.ovpop.hidden = !open; els.ovadd.setAttribute("aria-expanded", String(open));
    if (open) { placeOvPop(); els.ovlist.querySelector("button:not(:disabled)")?.focus({ preventScroll: true }); }
    else els.ovadd.focus({ preventScroll: true });
  };
  ctx.on(window, "resize", placeOvPop);
  ctx.on(document, "scroll", placeOvPop, { capture: true });
  ctx.on(els.ovadd, "click", () => { fillOv(); ovPop(els.ovpop.hidden); });
  ctx.on(els.ovadd, "keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); fillOv(); ovPop(true); }
  });
  ctx.on(document, "pointerdown", (event) => { if (!els.ovpop.hidden && !els.ovwrap.contains(event.target) && !els.ovpop.contains(event.target)) ovPop(false); });
  ctx.on(document, "keydown", (event) => {
    if (els.ovpop.hidden) return;
    if (event.key === "Escape" || event.key === "Tab") { if (event.key === "Escape") event.preventDefault(); ovPop(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...els.ovlist.querySelectorAll("button:not(:disabled)")], i = items.indexOf(document.activeElement);
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus({ preventScroll: true });
  });
  ctx.on(els.ovlist, "click", async (event) => {
    const b = event.target.closest("[data-add]");
    if (!b || b.disabled) return;
    ovPop(false);
    const kind = b.dataset.add;
    if (kind === "detach-audio") { detachActiveAudio(); return; }
    if (kind === "audio-track") { const next = tlBase(); if (next && tlAddTrack(next, "audio")) tlCommit(next, "track-add"); return; }
    if (kind === "sfx-panel") { root.studio?.library?.("sfx"); return; }
    const why = ovLimit(clip.overlays, kind), kept = outLen();
    if (why) { say(els.msg, false, why); return; }
    if (kind === "cutout") { await pickCutout(); return; }
    let start = Math.min(ovNow(), kept), end = Math.min(kept, start + 3);
    if (end - start < 0.5) { start = Math.max(0, kept - 3); end = kept; }
    const o = { id: ovNewId(), kind, start: r3t(start), end: r3t(end), x: 0.5, y: 0.5, w: 0.4, opacity: 1 };
    if (kind === "text") {
      clip.overlays.push(Object.assign(o, { text: "Teks", size: 64, color: "#FFFFFF" }));
      saveOv();
      ovSelect(o.id);
      return;
    }
    let path = "";
    try { path = await pickPath(ctx, kind); }
    catch (error) { if (ctx.alive) say(els.msg, false, error.status === 404 ? "Pilih file memerlukan aplikasi desktop." : error.message); return; }
    if (!ctx.alive || !path) return;
    if (!OV_EXT[kind].test(path)) { say(els.msg, false, kind === "image" ? "Pakai gambar PNG, JPG, atau WebP." : "Pakai video MP4, MOV, MKV, atau WebM."); return; }
    o.path = path;
    if (kind === "video") Object.assign(o, { src_in: 0, volume: 1, mute: false });
    say(els.msg, null, "Menambahkan...");
    try {
      await save.flush();
      const next = [...clip.overlays, o], again = ovLimit(clip.overlays, kind);
      if (again) throw new Error(again);
      await ctx.api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: { overlays: next } });
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); return; }
    if (!ctx.alive) return;
    clip.overlays.push(o);
    record("clip:overlays:add");
    say(els.msg, null, "Tersimpan");
    ovSelect(o.id);
  });
  // Preview drag: body moves x/y (snaps like the transform box), a corner scales w (text: size) around the centre.
  ctx.on(els.ovl, "pointerdown", (event) => {
    const node = event.target.closest("[data-ov], .ov-box");
    if (event.button !== 0 || !node) return;
    event.preventDefault();
    event.stopPropagation();
    if (node.dataset.ov && node.dataset.ov !== ovSel) ovSelect(node.dataset.ov);
    const o = ovById(ovSel), n = o && ovNodes.get(o.id);
    if (!n) return;
    if (!video.paused) video.pause();
    node.setPointerCapture(event.pointerId);
    const f = els.frame.getBoundingClientRect(), b = n.getBoundingClientRect(), corner = event.target.dataset.fh || "";
    const cx = f.left + o.x * frameW, cy = f.top + o.y * frameH;
    ovDrag = { id: event.pointerId, node, corner, o: { ...o }, px: event.clientX, py: event.clientY, cx, cy, moved: false,
      d0: Math.hypot(event.clientX - cx, event.clientY - cy) || 1, hw: b.width / frameW / 2, hh: b.height / frameH / 2 };
    if (!corner) frameGrid.show(true);
  });
  rafMove(ctx, els.ovl, (event) => {
    const d = ovDrag, o = d && ovById(d.o.id);
    if (!o || event.pointerId !== d.id) return;
    d.moved = true;
    if (d.corner) {
      const k = Math.hypot(event.clientX - d.cx, event.clientY - d.cy) / d.d0;
      if (o.kind === "text") o.size = Math.round(Math.max(8, Math.min(500, d.o.size * k)));
      else o.w = r3t(Math.max(0.02, Math.min(1, d.o.w * k)));
    } else {
      const x = d.o.x + (event.clientX - d.px) / frameW, y = d.o.y + (event.clientY - d.py) / frameH;
      const sx = snapAxis([x - d.hw, x, x + d.hw], frameW, event.altKey, frameGrid.hold.x), sy = snapAxis([y - d.hh, y, y + d.hh], frameH, event.altKey, frameGrid.hold.y);
      frameGrid.mark(sx.hit, sy.hit);
      o.x = r3t(Math.max(0, Math.min(1, x + sx.d)));
      o.y = r3t(Math.max(0, Math.min(1, y + sy.d)));
    }
    ovPlace(o, ovNodes.get(o.id));
    ovBoxPlace();
  });
  const endOv = (event) => {
    const d = ovDrag;
    if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
    ovDrag = null;
    frameGrid.show(false);
    if (d.node.hasPointerCapture(d.id)) d.node.releasePointerCapture(d.id);
    if (d.moved) { saveOv(); fillOv(); }
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.ovl, type, endOv);
  // Capture before watermark/overlay drag handlers stop propagation.
  ctx.on(els.screen, "pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest(".fs-bar")) return;
    const target = event.target;
    if (target.closest("[data-ov], .ov-box")) selectPreview("overlay");
    else if (target.closest(".cap")) selectPreview("caption");
    else if (target.closest(".wm, .wm-box")) selectPreview("watermark");
    else if (effectiveMode() === "transform" && (target === video || target.closest(".tf-box"))) selectPreview("video");
    else selectPreview("");
  }, { capture: true });
  // Layer rows scroll inside a capped band; heads and lanes stay level.
  ctx.on(els.tov, "scroll", () => { els.tovh.scrollTop = els.tov.scrollTop; });
  ctx.on(els.tovh, "scroll", () => { els.tov.scrollTop = els.tovh.scrollTop; });
  const toggle = () => {
    ensureAudio();
    stopAt = null;
    if (gapHold) { gapEnd(false); return; }
    if (!video.paused) { video.pause(); return; }
    if (video.currentTime < clip.start || video.currentTime >= clip.end - 0.05) video.currentTime = clip.start;
    video.play().catch((error) => say(els.msg, false, error.message));
  };
  ctx.on(els.play, "click", toggle);
  const frameStep = (dt) => { stopAt = null; video.pause(); seekTo(outToSrc(clip.cuts, Math.max(0, Math.min(outLen(), ovNow() + dt)), clip.start) - clip.start); };
  ctx.on(els.tpstart, "click", () => { stopAt = null; seekTo(0); });
  ctx.on(els.tpend, "click", () => { stopAt = null; video.pause(); seekTo(len()); });
  ctx.on(els.tpprev, "click", () => frameStep(-1 / 30));
  ctx.on(els.tpnext, "click", () => frameStep(1 / 30));
  ctx.on(els.mute, "click", () => {
    const muted = !userMuted();
    video.muted = muted;
    if (activeTr?.outVid) activeTr.outVid.muted = muted || activeTr.outMute;
    els.mute.setAttribute("aria-pressed", String(muted));
    els.mute.textContent = muted ? "Bunyikan" : "Bisukan";
  });
  // Fullscreen on the preview screen; supports Edit vs Output fullscreen choice.
  const closeFsPop = () => {
    if (!els.fspop || els.fspop.hidden) return;
    els.fspop.hidden = true;
    els.fs?.setAttribute("aria-expanded", "false");
  };
  const setFsView = (mode, redraw = true) => {
    fsView = mode === "output" ? "output" : "edit";
    store.set("clipx.fsView", fsView);
    els.screen.dataset.fsView = fsView;
    els.fsmode?.querySelectorAll("[data-fsv]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.fsv === fsView)));
    els.fspop?.querySelectorAll("[data-fs-pick]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.fsPick === fsView)));
    if (!redraw) return;
    layout();
    shownEvent = -2;
    paint();
    placeMark();
    drawHook(true);
    requestAnimationFrame(() => { if (ctx.alive) { layout(); paint(); } });
  };
  setFsView(fsView, false);
  const toggleFs = (pickedMode) => {
    if (pickedMode === "edit" || pickedMode === "output") {
      setFsView(pickedMode);
      closeFsPop();
      if (!document.fullscreenElement && els.screen.requestFullscreen) {
        els.screen.requestFullscreen().catch((error) => say(els.msg, false, "Layar penuh tidak tersedia: " + error.message));
      }
      return;
    }
    closeFsPop();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (els.screen.requestFullscreen) els.screen.requestFullscreen().catch((error) => say(els.msg, false, "Layar penuh tidak tersedia: " + error.message));
  };
  ctx.on(els.fs, "click", (event) => {
    event.stopPropagation();
    if (document.fullscreenElement) { toggleFs(); return; }
    if (!els.fspop) { toggleFs(); return; }
    const open = els.fspop.hidden;
    els.fspop.hidden = !open;
    els.fs.setAttribute("aria-expanded", String(open));
  });
  if (els.fspop) {
    ctx.on(els.fspop, "click", (event) => {
      const btn = event.target.closest("[data-fs-pick]");
      if (btn) toggleFs(btn.dataset.fsPick);
    });
    ctx.on(document, "pointerdown", (event) => {
      if (!els.fspop.hidden && !event.target.closest("[data-el=fswrap]")) closeFsPop();
    });
  }
  if (els.fsmode) {
    ctx.on(els.fsmode, "click", (event) => {
      const btn = event.target.closest("[data-fsv]");
      if (btn) { setFsView(btn.dataset.fsv); fsWake(); }
    });
  }
  for (const [node, action, label] of [[els.fs, "fullscreen", "Layar penuh"], [els.fsexit, "fullscreen", "Keluar layar penuh"],
    [els.play, "play", "Putar / jeda"], [els.fsplay, "play", "Putar / jeda"], [els.tsplit, "split", "Belah di posisi putar"],
    [els.tcut, "delete", "Hapus bagian terpilih"], [els.tpstart, "seek_start", "Ke awal"], [els.tpend, "seek_end", "Ke akhir"],
    [els.tpprev, "frame_prev", "Frame sebelumnya"], [els.tpnext, "frame_next", "Frame berikutnya"]]) {
    if (!node) continue;
    const text = label + " (" + shortcutText(action) + ")";
    if (node.closest(".tl-bar")) { node.dataset.tip = text; node.setAttribute("aria-label", text); node.removeAttribute("title"); }
    else node.title = text;
  }
  // Fullscreen bar: shown on mouse move, hidden (with the cursor) after 2.5s idle while playing.
  let fsTimer = 0;
  const fsWake = () => {
    clearTimeout(fsTimer);
    els.screen.classList.remove("idle");
    if (fsOn && !video.paused) fsTimer = setTimeout(() => {
      if (!video.paused && !els.fsbar.matches(":hover, :focus-within") && !els.canvasBar?.matches(":hover, :focus-within") && !cbDrag) els.screen.classList.add("idle");
    }, 2500);
  };
  ctx.defer(() => clearTimeout(fsTimer));
  ctx.on(els.screen, "pointermove", fsWake);
  ctx.on(els.fsplay, "click", toggle);
  ctx.on(els.fsback, "click", () => { stopAt = null; seekTo(outToSrc(clip.cuts, Math.max(0, ovNow() - 5), clip.start) - clip.start); });
  ctx.on(els.fsfwd, "click", () => { stopAt = null; seekTo(outToSrc(clip.cuts, Math.min(outLen(), ovNow() + 5), clip.start) - clip.start); });
  ctx.on(els.fsexit, "click", () => toggleFs());
  ctx.on(els.fsseek, "input", () => { fsSeeking = true; stopAt = null; seekTo(outToSrc(clip.cuts, Number(els.fsseek.value), clip.start) - clip.start); });
  ctx.on(els.fsseek, "change", () => { fsSeeking = false; });
  ctx.on(document, "fullscreenchange", () => {
    const on = document.fullscreenElement === els.screen;
    fsOn = on;
    fsWake();
    layout();
    paint();
    requestAnimationFrame(() => { if (ctx.alive) { layout(); paint(); } });
    els.fs.innerHTML = icon(on ? "fullscreen-exit" : "fullscreen");
    els.fs.setAttribute("aria-label", on ? "Keluar layar penuh" : "Layar penuh");
    els.fs.title = (on ? "Keluar layar penuh" : "Layar penuh") + " (" + shortcutText("fullscreen") + (on ? " atau Esc" : "") + ")";
  });
  ctx.defer(() => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); });
  ctx.on(document, "keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.target.closest("input, textarea, select, [contenteditable], dialog")) return;
    if (matches(event, "undo") || matches(event, "redo")) { event.preventDefault(); if (matches(event, "redo")) redo(); else undo(); return; }
    if (event.key === "Escape") { if (els.fspop && !els.fspop.hidden) { closeFsPop(); return; } audioKey = -1; drawAudioKeys(); if (tlSeg >= 0 || tlAud >= 0) tlSelect(); if (tlSel.size) setSel([]); if (selSeg || selCut >= 0) { selSeg = null; selCut = -1; drawCuts(); } if (ovSel) ovSelect(""); clearPick(); return; }
    if (matches(event, "split")) { event.preventDefault(); doSplit(); return; }
    if (matches(event, "delete") && audioKey >= 0) { event.preventDefault(); deleteAudioKey(); return; }
    if (matches(event, "delete") && !tlSel.size && clip.timeline && (tlSeg >= 0 || tlAud >= 0)) { event.preventDefault(); tlDelete(); return; }
    if (matches(event, "delete") && !tlSel.size && !selSeg && ovSel) { event.preventDefault(); ovRemove(ovSel); return; }
    if (matches(event, "delete") && !tlSel.size && selSeg) {
      event.preventDefault();
      delSeg();
      return;
    }
    if (matches(event, "select_all")) { event.preventDefault(); setSel(blocks.map((b) => b.key ?? b.ids[0])); return; }
    if (matches(event, "delete") && tlSel.size) {
      event.preventDefault();
      if (clip.timeline) { say(els.msg, false, "Occurrence caption tidak mengubah teks transkrip. Edit teks lewat panel Kata."); return; }
      const ids = new Set(blocks.filter((b) => tlSel.has(b.ids[0])).flatMap((b) => b.ids));
      if (fillJob) return;
      tombstone(ensureManual().filter((w) => ids.has(w.i)));
      clip.words[langKey()] = ensureManual().filter((w) => !ids.has(w.i));
      clearWordStyles(ids);
      if (ids.has(wordSel)) wordSel = null;
      tlSel.clear();
      saveWords();
      wordsChanged();
      return;
    }
    if (matches(event, "fullscreen")) { event.preventDefault(); toggleFs(); return; }
    if (matches(event, "frame_prev") || matches(event, "frame_next")) { event.preventDefault(); frameStep(matches(event, "frame_prev") ? -1 / 30 : 1 / 30); return; }
    if (matches(event, "seek_start") || matches(event, "seek_end")) {
      // The ruler slider has its own Home/End handler; skip it here so a press seeks once.
      if (event.target.closest("button, [role=slider], [role=tab], [data-split]")) return;
      event.preventDefault();
      stopAt = null;
      seekTo(matches(event, "seek_start") ? 0 : len());
      return;
    }
    if (!matches(event, "play") || event.target.closest("button")) return;
    event.preventDefault();
    toggle();
  });
  ctx.on(els.fmt, "click", (event) => {
    const button = event.target.closest("[data-f]");
    if (!button) return;
    fmt = button.dataset.f;
    outWH = outSize(fmt);
    els.fmt.querySelectorAll("button").forEach((node) => node.setAttribute("aria-pressed", String(node === button)));
    if (clip.crop.mode === "layout") { clip.crop.layout = { ...clip.crop.layout, panes: reDst(clip.crop.layout, clip.crop.layout.gap) }; saveCrop(); }
    layout();
    drawPvInfo();
    drawCropHint();
    drawGuides();
    placeMark();
  });

  // Preview and render merge manual words with transcript outside the covered range.
  let wordsSeq = 0;
  let transcript = [];
  let fillJob = "", fillLang = "";
  const langKey = () => {
    const raw = els.lang.value || project.language || "";
    return /^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(raw) ? raw : "id";
  };
  const manual = () => Array.isArray(clip.words[langKey()]);
  const useWords = () => {
    words = effectiveWords(transcript, clip.words[langKey()], clip.words_covered?.[langKey()] || [clip.start, clip.end], clip.words_deleted?.[langKey()] || []);
    els.wsource.textContent = manual() ? "diedit" : "transkrip";
    els.wsource.className = "badge" + (manual() ? " run" : "");
    els.wreset.hidden = !manual();
    els.wfill.disabled = Boolean(fillJob) || langKey() !== project.language;
    els.wfill.title = langKey() !== project.language ? "Hanya bahasa sumber yang dapat dilengkapi." : "";
  };
  const fillLock = (on) => {
    for (const panel of [$("#tp-words", r), $("#tp-style", r)]) if (panel) {
      panel.inert = on;
      for (const n of panel.querySelectorAll("input, button, select")) {
        if (on) { n.dataset.fillDisabled = String(n.disabled); n.disabled = true; }
        else if ("fillDisabled" in n.dataset) { n.disabled = n.dataset.fillDisabled === "true"; delete n.dataset.fillDisabled; }
      }
    }
    els.lang.disabled = on;
    useWords();
  };
  ctx.on(els.wfill, "click", async () => {
    if (fillJob) return;
    document.activeElement?.blur();
    fillLang = langKey();
    fillJob = "starting";
    fillLock(true);
    try {
      const brand = flushBrandEditors();
      await save.flush();
      await brand;
      await save.flush();
      if (wordsSaveError) throw wordsSaveError;
      if (!ctx.alive) return;
      const job = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/fill-subtitles", { lang: fillLang });
      if (ctx.alive) { fillJob = job.id; say(els.msg, null, "Memeriksa takarir yang hilang. Progres dan Batal ada di Proses."); }
    } catch (error) { if (ctx.alive) { fillJob = ""; fillLock(false); say(els.msg, false, error.message); } }
  });
  ctx.defer(Jobs.on(async (job) => {
    if (job.id !== fillJob) return;
    if (!["done", "error", "cancelled"].includes(job.status)) { say(els.msg, null, "Memeriksa takarir: " + Math.round(job.progress * 100) + "%"); return; }
    try {
      if (job.status === "done") {
        const fresh = await ctx.api("/api/projects/" + pid), live = fresh.clips.find((c) => c.id === cid);
        if (!ctx.alive) return;
        if (!live) throw new Error("Klip sudah tidak tersedia.");
        for (const key of ["words", "words_covered", "words_deleted"]) clip[key] = live[key] || {};
        record("words:fill:" + fillLang);
        await loadWords();
      }
      say(els.msg, job.status === "done", job.status === "done" ? (job.result?.added ? job.result.added + " kata ditambahkan." : "Tidak ada takarir yang hilang.") : job.error || "Melengkapi takarir dibatalkan.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    finally { if (ctx.alive) { fillJob = ""; fillLock(false); } }
  }));
  // Pisah Pembicara > Otomatis: server job "speakers"; result lands as one undo step (speakers + missing text tracks).
  let speakerJob = "";
  ctx.on(speakerAuto, "click", async () => {
    if (speakerJob) return;
    const why = clip.timeline ? "" : TL.migrateError(clip);
    if (why) { say(els.msg, false, why); return; }
    speakerJob = "starting"; speakerAuto.disabled = true; speakerQuickBtn.disabled = true;
    try {
      await save.flush();
      if (!ctx.alive) return;
      const job = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/speakers", { lang: langKey() });
      if (ctx.alive) { speakerJob = job.id; say(els.msg, null, "Memisah pembicara. Progres dan Batal ada di Proses."); }
    } catch (error) {
      if (!ctx.alive) return;
      speakerJob = ""; speakerAuto.disabled = false; speakerQuickBtn.disabled = false;
      say(els.msg, false, error.status === 404 || error.status === 405 ? "Fitur pisah pembicara otomatis belum tersedia di server ini." : error.message);
    }
  });
  ctx.defer(Jobs.on((job) => {
    if (job.id !== speakerJob || !["done", "error", "cancelled"].includes(job.status)) return;
    speakerJob = ""; speakerAuto.disabled = false; speakerQuickBtn.disabled = false;
    if (job.status !== "done") { say(els.msg, false, job.status === "error" ? job.error || "Pisah pembicara gagal." : "Pisah pembicara dibatalkan."); return; }
    const res = job.result || {};
    if (!Array.isArray(res.speakers) || !Array.isArray(res.tracks_needed)) { say(els.msg, false, "Hasil pisah pembicara tidak valid."); return; }
    const base = tlBase();
    if (!base) return;
    const next = TL.ensureSpeakerTracks(base, res.tracks_needed);
    if (!next) { say(els.msg, false, "Maksimal 12 track. Hapus track dulu, lalu ulangi."); return; }
    next.speakers = res.speakers;
    if (tlCommit(next, "speaker")) say(els.msg, true, res.tracks_needed.length > 1 ? "Ditemukan " + res.tracks_needed.length + " pembicara." : "Hanya satu pembicara ditemukan.");
  }));
  const loadWords = async () => {
    const seq = ++wordsSeq;
    let next = [];
    try {
      const data = await ctx.api("/api/projects/" + pid + "/words?lang=" + encodeURIComponent(els.lang.value || ""));
      next = data.words || [];
    } catch (error) {
      if (ctx.alive && seq === wordsSeq) say(els.msg, false, error.message);
    }
    if (!ctx.alive || seq !== wordsSeq) return;
    transcript = next;
    useWords();
    wordSel = null;
    fillWord();
    wordLimit = WORD_CHUNK;
    rebuildEvents();
    drawWords();
    paint();
  };
  ctx.on(els.lang, "change", loadWords);

  // Original tab IDs remain valid for timeline selection and canvas shortcuts.
  const groups = { layout: ["layout", "crop"], subtitle: ["style", "hook", "text"], effects: ["seg", "timing"], transcript: ["words"], assets: ["brand", "ov"] };
  const groupOf = (name) => Object.keys(groups).find((key) => groups[key].includes(name));
  let inspectorGroup = "layout";
  const activePanel = { layout: "layout", subtitle: "style", effects: "seg", transcript: "words", assets: "brand" };
  const right = $(".ed-right", r);
  const groupTabs = el("div", { class: "studio-inspector-tabs", role: "tablist", "aria-label": "Pengaturan klip" });
  const showGroup = (name) => {
    if (["transcript", "assets"].includes(name)) root.studio?.library(name);
    else {
      inspectorGroup = name;
      groupTabs.querySelectorAll("button").forEach((button) => { const on = button.dataset.group === name; button.setAttribute("aria-selected", String(on)); button.tabIndex = on ? 0 : -1; });
    }
    for (const [key, names] of Object.entries(groups)) for (const id of names) {
      const panel = $("#tp-" + id, r) || root.studio?.root.querySelector("#tp-" + id);
      if (panel) panel.hidden = ["transcript", "assets"].includes(key) ? id !== activePanel[key] : key !== inspectorGroup || id !== activePanel[key];
    }
    for (const button of [...els.dock.querySelectorAll("[data-inspect]"), ...assetTabs.querySelectorAll("[data-inspect]")]) {
      const group = groupOf(button.dataset.inspect), on = activePanel[group] === button.dataset.inspect;
      button.hidden = group === "assets" ? false : group !== inspectorGroup;
      button.setAttribute("aria-selected", String(on)); button.tabIndex = on ? 0 : -1;
    }
  };
  const assetTabs = el("div", { class: "studio-asset-tabs", role: "tablist", "aria-label": "Alat aset" });
  const selectTab = (name) => {
    const group = groupOf(name);
    if (!group) return;
    activePanel[group] = name;
    showGroup(group);
    for (const tab of [...els.ltabs.querySelectorAll("[role=tab]"), ...els.rtabs.querySelectorAll("[role=tab]")]) {
      const on = tab.dataset.tab === name;
      tab.setAttribute("aria-selected", String(on)); tab.tabIndex = on ? 0 : -1;
    }
    els.inspectorTitle.textContent = $("#tb-" + name, r).textContent.trim();
  };
  for (const [name, label] of [["layout", "Tata letak"], ["subtitle", "Teks & Hook"], ["effects", "Efek & Audio"]]) {
    const button = el("button", { type: "button", role: "tab", "data-group": name, text: label, "aria-selected": String(name === "layout"), tabIndex: name === "layout" ? 0 : -1 });
    button.setAttribute("aria-controls", groups[name].map((id) => "tp-" + id).join(" "));
    ctx.on(button, "click", () => showGroup(name)); groupTabs.append(button);
  }
  ctx.on(groupTabs, "keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (!step) return;
    event.preventDefault(); const buttons = [...groupTabs.children], next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length]; next.focus(); next.click();
  });
  right.prepend(groupTabs);
  const tabList = (list, onPick) => {
    const tabs = [...list.querySelectorAll("[role=tab]")];
    const show = (tab) => {
      selectTab(tab.dataset.tab);
    };
    ctx.on(list, "wheel", (event) => {
      if (list.scrollWidth <= list.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    }, { passive: false });
    ctx.on(list, "click", (event) => { const tab = event.target.closest("[role=tab]"); if (tab) { onPick(tab); show(tab); } });
    ctx.on(list, "keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
      next.focus({ preventScroll: true });
      show(next);
    });
  };
  tabList(els.ltabs, () => {});
  tabList(els.rtabs, () => {});
  for (const panel of els.pleft.querySelectorAll("[data-panel]")) right.append(panel);
  const tools = [["words", "Transkrip"], ["style", "Takarir"], ["text", "Teks"], ["hook", "Hook"], ["layout", "Tata letak"], ["crop", "Gambar"], ["brand", "Brand"], ["ov", "Lapisan"], ["seg", "Segmen"], ["timing", "Durasi"]];
  for (const [name, label] of tools) {
    const original = $("#tb-" + name, r);
    original.textContent = label;
    const button = el("button", { type: "button", role: "tab", "data-inspect": name, "aria-selected": String(name === "style"), "aria-controls": "tp-" + name, tabIndex: name === "style" ? 0 : -1, title: label, text: label });
    ctx.on(button, "click", () => selectTab(name));
    (groupOf(name) === "assets" ? assetTabs : els.dock).append(button);
    $("#tp-" + name, r).setAttribute("aria-labelledby", button.id = "dock-" + name);
  }
  const dockKeys = (event) => {
    const buttons = [...event.currentTarget.querySelectorAll("button:not([hidden])")], i = buttons.indexOf(document.activeElement);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault(); const next = buttons[(i + step + buttons.length) % buttons.length]; next.focus(); next.click();
  };
  ctx.on(els.dock, "keydown", dockKeys);
  ctx.on(assetTabs, "keydown", dockKeys);
  right.insertBefore(els.dock, els.inspectorTitle);
  if (root.studio) {
    root.studio.els.assets.replaceChildren(assetTabs);
    root.studio.els.transcript.append($("#tp-words", r));
    root.studio.els.assets.append($("#tp-brand", r), $("#tp-ov", r));
    const goHook = el("button", { class: "btn small", type: "button", text: "Atur Gaya & Posisi Hook" });
    ctx.on(goHook, "click", () => selectTab("hook"));
    els.htext.closest(".tab").querySelector(".hint")?.after(goHook);
    const goText = el("button", { class: "btn small", type: "button", text: "Edit Kalimat Pembuka" });
    ctx.on(goText, "click", () => selectTab("text"));
    els.hookpresets.before(goText);
  }
  const cutoutButton = el("button", { class: "btn small cutout-entry", type: "button", text: "Hapus latar (area terpilih)" });
  ctx.on(cutoutButton, "click", () => { fillOv(); els.ovlist.querySelector('[data-add="cutout"]').click(); });
  $("#tp-seg", r).prepend(cutoutButton);
  showGroup("layout");
  ctx.on(els.cap, "click", () => $("#tb-style", r).click());
  ctx.on(els.hook, "click", () => $("#tb-hook", r).click());
  ctx.on(els.ldst, "click", () => $("#tb-layout", r).click());
  ctx.on(els.tlinner, "click", (event) => {
    const tab = event.target.closest(".hook-blk") ? "hook" : event.target.closest(".wm-blk") ? "brand" : event.target.closest(".tl-tseg, .tl-aclip") ? "seg" : event.target.closest(".tl-junction, .tl-jpop") ? null : event.target.closest(".tl-video") ? "crop" : null;
    if (tab) $("#tb-" + tab, r).click();
  });

  // panel splitters: sizes are CSS vars on .ed, kept in localStorage.
  const PANE = { l: ["--lw", 300, 220, 460], r: ["--rw", 316, 240, 460], t: ["--th", 276, 190, 640] };
  const paneEl = { l: els.pleft, r: $(".ed-right", r), t: $(".ed-tl", r) };
  // Media queries and vw/vh caps can make the drawn size differ from the stored var; drag from what is on screen.
  const shown = (k) => { const b = paneEl[k].getBoundingClientRect(); return k === "t" ? b.height : b.width; };
  const setPane = (k, v) => {
    if (k === "l") return 76;
    const [name, , lo, hi] = PANE[k];
    v = Math.max(lo, Math.min(hi, Math.round(v)));
    els.ed.style.setProperty(name, v + "px");
    return v;
  };
  const paneSize = {};
  for (const k of Object.keys(PANE)) paneSize[k] = setPane(k, Number(store.get("clipx.pane." + k, "")) || PANE[k][1]);
  let sdrag = null;
  ctx.on(els.ed, "pointerdown", (event) => {
    const h = event.target.closest("[data-split]");
    if (!h || event.button !== 0) return;
    event.preventDefault();
    sdrag = { k: h.dataset.split, h, id: event.pointerId, x: event.clientX, y: event.clientY, v: shown(h.dataset.split) };
    h.setPointerCapture(event.pointerId);
    h.classList.add("on");
  });
  ctx.on(els.ed, "pointermove", (event) => {
    const d = sdrag;
    if (!d || event.pointerId !== d.id) return;
    const delta = d.k === "l" ? event.clientX - d.x : d.k === "r" ? d.x - event.clientX : d.y - event.clientY;
    paneSize[d.k] = setPane(d.k, d.v + delta);
  });
  const endSplit = (event) => {
    const d = sdrag;
    if (!d || event.pointerId !== d.id) return;
    sdrag = null;
    d.h.classList.remove("on");
    if (d.h.hasPointerCapture(d.id)) d.h.releasePointerCapture(d.id);
    store.set("clipx.pane." + d.k, String(paneSize[d.k]));
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.ed, type, endSplit);
  ctx.on(els.ed, "keydown", (event) => {
    const h = event.target.closest && event.target.closest("[data-split]");
    if (!h) return;
    const k = h.dataset.split;
    const dir = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!dir) return;
    event.preventDefault();
    const sign = k === "l" ? 1 : -1;
    paneSize[k] = setPane(k, shown(k) + dir * sign * 16);
    store.set("clipx.pane." + k, String(paneSize[k]));
  });

  // style tab
  const fontSelect = $("[data-s=font]", r);
  fontPicker(ctx, fontSelect, () => style().font);
  const styleInputs = [...r.querySelectorAll("[data-s]")];
  const captionPills = el("div", { class: "animation-pills", role: "group", "aria-label": "Animasi caption" }, ...[["pop", "Muncul"], ["bounce", "Pantul"], ["highlight", "Sorot"], ["none", "Diam"], ["fade", "Pudar"], ["rise", "Naik"]].map(([v, text]) => el("button", { class: "chip", type: "button", "data-caption-animation": v, text })));
  const animationSelect = $('[data-s="animation"]', r);
  animationSelect.parentElement.before(captionPills);
  ctx.on(captionPills, "click", (event) => {
    const b = event.target.closest("[data-caption-animation]");
    if (!b) return;
    setStyle({ animation: b.dataset.captionAnimation === "highlight" ? "none" : b.dataset.captionAnimation, active_mode: b.dataset.captionAnimation === "highlight" ? "color" : "none" }); fillStyle();
  });
  const captionPresets = presetPicker("caption", (patch, preset) => { setStyle(patch, undefined, ":preset:" + preset.name); fillStyle(); }, ctx);
  els.captionpresets.append(captionPresets.root);
  const fillStyle = () => {
    const occurrence = clip.timeline && blocks.find((b) => tlSel.has(b.key));
    const s = { ...style(), ...(occurrence ? clip.timeline.captions?.[occurrence.key]?.style : {}) };
    captionPresets.refresh(s);
    captionPills.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.captionAnimation === (s.animation === "none" && s.active_mode === "color" ? "highlight" : s.animation))));
    const ids = [...tlSel], selected = ids.length > 0;
    if (!typoJob) typoButton.textContent = selected ? "Periksa ejaan (" + ids.length + " dipilih)" : "Periksa ejaan";
    const values = (key) => ids.map((id) => s.words?.[id]?.[key] ?? s[key]);
    els.stylescope.textContent = occurrence ? "Berlaku untuk " + ids.length + " blok takarir" : selected ? "Berlaku untuk " + ids.length + " kata terpilih" : "Berlaku untuk " + (scope === "clip" ? "klip ini" : "takarir project");
    els.stylesclear.hidden = els.stylesdeselect.hidden = !selected;
    if (![...fontSelect.options].some((o) => o.value === s.font)) fontSelect.append(el("option", { value: s.font, text: s.font }));
    for (const input of styleInputs) {
      const key = input.dataset.s;
      input.disabled = Boolean(occurrence && !TL.CAPTION_KEYS.includes(key));
      const scoped = selected && !occurrence && ["max_words", "bold"].includes(key), list = scoped ? values(key) : [s[key]];
      const value = list[0], mixed = list.some((v) => v !== value);
      if (input.type === "checkbox") { input.checked = Boolean(value); input.indeterminate = mixed; }
      else if (input.type === "color") input.value = String(value).toLowerCase();
      else input.value = value;
      const label = $("[data-v=" + key + "]", r);
      if (label) label.textContent = mixed ? "Beragam" : key === "position" || key === "x" ? Math.round((value ?? 0.5) * 100) + "%" : String(value);
    }
    const cases = selected ? values("case") : [s.case];
    els.stylecase.querySelectorAll("[data-case]").forEach((button) => button.setAttribute("aria-pressed", String(cases.every((v) => v === button.dataset.case))));
    els.scope.value = scope;
    els.resetclip.hidden = scope !== "clip";
  };
  ctx.on(els.scope, "change", () => {
    scope = els.scope.value;
    if (scope === "clip" && !(clip.style && Object.keys(clip.style).length)) {
      clip.style = { ...style() };
      patchClip({ style: clip.style });
    }
    fillStyle();
  });
  ctx.on(els.resetclip, "click", () => {
    clip.style = {};
    patchClip({ style: {} });
    scope = "project";
    rebuildEvents();
    fillStyle();
    drawWords();
    shownEvent = -2;
    paint();
  });
  for (const input of styleInputs) {
    ctx.on(input, input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input", () => {
      const key = input.dataset.s;
      const value = input.type === "checkbox" ? input.checked : input.type === "range" ? Number(input.value) : input.type === "color" ? input.value.toUpperCase() : input.value;
      const label = $("[data-v=" + key + "]", r);
      if (label) label.textContent = key === "position" || key === "x" ? Math.round(value * 100) + "%" : String(value);
      if (!clip.timeline && tlSel.size && ["max_words", "bold"].includes(key)) applySelection({ [key]: value });
      else { setStyle(key, value); if (key === "animation" || key === "active_mode") fillStyle(); }
    });
  }
  const applySelection = (change, detail = Object.keys(change).join(",")) => {
    if (fillJob) return;
    if (clip.timeline) { setStyle(Object.fromEntries(Object.entries(change).filter(([k, v]) => TL.CAPTION_KEYS.includes(k) && v !== null)), undefined, detail); fillStyle(); return; }
    setStyle("words", selectionStyle(style().words, tlSel, change), ":" + [...tlSel].join(",") + ":" + detail);
    drawWords();
    fillWord();
    fillStyle();
  };
  ctx.on(els.stylecase, "click", (event) => {
    const button = event.target.closest("[data-case]");
    if (!button) return;
    if (tlSel.size) applySelection({ case: button.dataset.case });
    else { setStyle("case", button.dataset.case); fillStyle(); }
  });
  ctx.on(els.stylesclear, "click", () => {
    if (clip.timeline) { const next = structuredClone(clip.timeline); for (const key of tlSel) if (next.captions?.[key]) delete next.captions[key].style; tlCommit(next, "caption-style-clear"); fillStyle(); }
    else applySelection({ max_words: null, case: null, bold: null }, "selection-clear");
  });
  ctx.on(els.stylesdeselect, "click", () => { wordSel = null; setSel([]); drawWords(); fillWord(); });

  // words tab
  const wordStyle = () => ({ ...(style().words || {}) });
  const clearWordStyles = (ids) => {
    if (scope !== "clip") return;
    const all = wordStyle();
    for (const i of ids) delete all[i];
    clip.style = { ...(clip.style || {}), words: all };
    // Word deletion records words and their style cleanup as one action.
    patchClip({ style: clip.style }, null);
  };
  const rel2 = (t) => Math.round((t - clip.start) * 100) / 100;
  let popPos = null, popDrag = null, popSize = null, popResize = null;
  const clampWordPop = (left, top) => {
    const pop = els.wedit, w = pop.offsetWidth || 296, h = pop.offsetHeight || 280;
    return { left: Math.max(8, Math.min(Math.round(left), innerWidth - w - 8)), top: Math.max(8, Math.min(Math.round(top), innerHeight - h - 8)) };
  };
  const minWordPopW = () => Math.min(356, Math.max(240, innerWidth - 16));
  const applyWordSize = () => {
    const pop = els.wedit;
    if (!popSize) { pop.style.width = ""; pop.style.height = ""; return; }
    popSize = {
      width: Math.max(minWordPopW(), Math.min(Math.round(popSize.width), innerWidth - 16)),
      height: Math.max(268, Math.min(Math.round(popSize.height), innerHeight - 16)),
    };
    pop.style.width = popSize.width + "px";
    pop.style.height = popSize.height + "px";
  };
  const placeWordPop = () => {
    const node = wordNodes.get(wordSel), pop = els.wedit;
    pop.style.visibility = "";
    applyWordSize();
    if (popPos) {
      popPos = clampWordPop(popPos.left, popPos.top);
      pop.style.left = popPos.left + "px"; pop.style.top = popPos.top + "px";
      return;
    }
    const w = pop.offsetWidth || 296, h = pop.offsetHeight || 280;
    const box = els.words.getBoundingClientRect();
    const a = node ? node.getBoundingClientRect() : box;
    // Dock beside the transcript rail when space permits so the word list stays uncovered.
    const preferRight = box.right > 0 && box.right + 12 + w <= innerWidth - 8;
    const left = preferRight ? box.right + 12 : Math.max(8, Math.min(a.left + a.width / 2 - w / 2, innerWidth - w - 8));
    const tlTop = els.timeline?.getBoundingClientRect().top || innerHeight;
    const maxTop = Math.max(58, Math.min(innerHeight, tlTop) - h - 12);
    const anchorTop = Math.max(58, Math.min(a.top - 12, maxTop));
    const pos = clampWordPop(left, anchorTop);
    pop.style.left = pos.left + "px"; pop.style.top = pos.top + "px";
  };
  const whead = els.wedit.querySelector(".wordpop-head");
  if (whead) {
    ctx.on(whead, "pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest("button, input, a")) return;
      const r = els.wedit.getBoundingClientRect();
      popDrag = { id: event.pointerId, dx: event.clientX - r.left, dy: event.clientY - r.top };
      els.wedit.classList.add("dragging");
      try { whead.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
    });
    ctx.on(whead, "pointermove", (event) => {
      if (!popDrag || event.pointerId !== popDrag.id) return;
      popPos = clampWordPop(event.clientX - popDrag.dx, event.clientY - popDrag.dy);
      els.wedit.style.left = popPos.left + "px";
      els.wedit.style.top = popPos.top + "px";
    });
    const endDrag = (event) => {
      if (!popDrag || event.pointerId !== popDrag.id) return;
      popDrag = null;
      els.wedit.classList.remove("dragging");
    };
    ctx.on(whead, "pointerup", endDrag);
    ctx.on(whead, "pointercancel", endDrag);
  }
  if (els.wresize) {
    ctx.on(els.wresize, "pointerdown", (event) => {
      if (event.button !== 0) return;
      const r = els.wedit.getBoundingClientRect();
      popPos = { left: Math.round(r.left), top: Math.round(r.top) };
      els.wedit.style.left = popPos.left + "px";
      els.wedit.style.top = popPos.top + "px";
      popResize = { id: event.pointerId, x0: event.clientX, y0: event.clientY, w0: r.width, h0: r.height };
      els.wedit.classList.add("resizing");
      try { els.wresize.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
      event.stopPropagation();
    });
    ctx.on(els.wresize, "pointermove", (event) => {
      if (!popResize || event.pointerId !== popResize.id) return;
      const maxW = Math.min(540, innerWidth - popPos.left - 8);
      const maxH = Math.min(580, innerHeight - popPos.top - 8);
      popSize = {
        width: Math.max(minWordPopW(), Math.min(popResize.w0 + (event.clientX - popResize.x0), maxW)),
        height: Math.max(268, Math.min(popResize.h0 + (event.clientY - popResize.y0), maxH)),
      };
      applyWordSize();
    });
    const endResize = (event) => {
      if (!popResize || event.pointerId !== popResize.id) return;
      popResize = null;
      els.wedit.classList.remove("resizing");
    };
    ctx.on(els.wresize, "pointerup", endResize);
    ctx.on(els.wresize, "pointercancel", endResize);
  }
  ctx.on(els.wclose, "click", () => { const node = wordNodes.get(wordSel); wordSel = null; popPos = null; drawWords(); fillWord(); node?.focus?.({ preventScroll: true }); });
  ctx.on(els.wedit, "keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); els.wclose.click(); } });
  ctx.on(window, "resize", () => { if (!els.wedit.hidden) placeWordPop(); });
  const fillWord = () => {
    const word = wordSel === null ? null : words.find((item) => item.i === wordSel);
    if (!word) wordSel = null;
    els.wedit.hidden = !word;
    if (!word) return;
    els.wtitle.textContent = "\u201C" + word.w + "\u201D \u00B7 " + rel2(word.s).toFixed(2) + "s";
    placeWordPop();
    const o = wordStyle()[wordSel] || {};
    const s = style();
    if (document.activeElement !== els.wtext) els.wtext.value = word.w;
    if (document.activeElement !== els.wstart) els.wstart.value = rel2(word.s).toFixed(2);
    if (document.activeElement !== els.wend) els.wend.value = rel2(word.e).toFixed(2);
    els.wcolor.value = String(o.color || s.color).toLowerCase();
    els.wsize.value = o.size || 1;
    els.wsizev.textContent = (o.size || 1).toFixed(2) + "x";
    els.wbold.checked = Boolean(o.bold ?? s.bold);
  };
  const setWord = (change) => {
    if (fillJob) return;
    const all = wordStyle();
    const next = { ...(all[wordSel] || {}), ...change };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if (Object.keys(next).length) all[wordSel] = next; else delete all[wordSel];
    setStyle("words", all, ":" + wordSel + ":" + Object.keys(change).join(","));
    const node = wordNodes.get(wordSel);
    if (node) node.classList.toggle("styled", Boolean(all[wordSel]));
  };

  // Manual word list. First edit copies the clip-range transcript words; i is kept so style overrides still match.
  const ensureManual = (floor = true) => {
    const lang = langKey();
    const covered = clip.words_covered?.[lang] || [clip.start, clip.end];
    if (!manual() || clip.start < covered[0] || clip.end > covered[1]) {
      // Transcript can hold zero-length words (e === s); give them the same 0.05 s floor as loaded lists.
      const existing = clip.words[lang] || [];
      clip.words[lang] = effectiveWords(transcript, clip.words[lang], covered, clip.words_deleted?.[lang] || []).filter((w) => w.e > clip.start && w.s < clip.end || existing.includes(w)).map((word) => existing.includes(word) ? word : { ...word, e: floor ? Math.max(word.e, word.s + 0.05) : word.e });
      (clip.words_covered ||= {})[lang] = [Math.min(clip.start, covered[0]), Math.max(clip.end, covered[1])];
      useWords();
    }
    return clip.words[lang];
  };
  let wordsSaveError = null, wordsSaving = Promise.resolve();
  const tombstone = (list) => {
    const lang = langKey(), all = [...(clip.words_deleted?.[lang] || []).map((pair) => [...pair]), ...list.map((w) => [w.s, w.e])].sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const pair of all) { const last = merged[merged.length - 1]; if (last && pair[0] <= last[1] + .08) last[1] = Math.max(last[1], pair[1]); else merged.push(pair); }
    if (merged.length > 5000) { say(els.msg, false, "Deletion history is full. Reset subtitles before deleting more words."); throw new Error("Deletion history is full"); }
    (clip.words_deleted ||= {})[lang] = merged;
  };
  const saveWords = (key = "words", clamp = true) => {
    const list = clip.words[langKey()];
    if (list) { list.sort((a, b) => a.s - b.s || a.i - b.i); if (clamp) clampWordEnds(list); }
    try { clip.words = wordPayload(clip.words); }
    catch (error) { clip.words = JSON.parse(hlast).clip.words || {}; useWords(); wordsSaveError = error; say(els.msg, false, error.message); return; }
    record(key);
    save.call("clip:words", () => wordsSaving = wordsSaving.then(() =>
      api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: { words: { ...clip.words }, words_covered: clip.words_covered || {}, words_deleted: clip.words_deleted || {} } }))
        .then(() => { wordsSaveError = null; if (ctx.alive) say(els.msg, null, "Tersimpan"); })
        .catch((error) => { wordsSaveError = error; if (ctx.alive) say(els.msg, false, error.message); }));
  };
  const wordsChanged = (redraw = true) => {
    useWords();
    for (const id of tlSel) if (!words.some((w) => w.i === id && w.e > clip.start && w.s < clip.end)) tlSel.delete(id);
    rebuildEvents();
    if (redraw) { drawWords(); fillWord(); }
    fillStyle();
    paint();
  };
  // Inline review stays in the Words panel; accepted text uses the normal word PATCH/history path.
  const typoButton = el("button", { type: "button", class: "btn small", text: "Periksa ejaan", title: "Periksa ejaan takarir dengan AI pilihanmu" });
  const speakerQuickBtn = el("button", { type: "button", class: "btn small", text: "Pisah Pembicara", title: "Deteksi 2–6 suara berbeda dan pisah ke lane teks pembicara" });
  ctx.on(speakerQuickBtn, "click", () => speakerAuto.click());
  els.wfill.after(typoButton, speakerQuickBtn);
  const typoNote = el("p", { class: "hint", role: "status" });
  const typoList = el("div", { style: "display:grid;gap:8px;max-height:240px;overflow:auto;overflow-wrap:anywhere" });
  const typoAccept = el("button", { type: "button", class: "btn small", text: "Terima pilihan" });
  const typoCancel = el("button", { type: "button", class: "btn ghost small", text: "Batal" });
  const typoPanel = el("section", { hidden: true, "aria-label": "Tinjau perbaikan ejaan", style: "margin:12px 0" }, typoNote, typoList,
    el("div", { class: "row", style: "margin-top:12px;flex-wrap:wrap" }, typoAccept, typoCancel));
  els.words.before(typoPanel);
  let typoJob = "", typoLang = "", typoRows = [], typoRun = 0, typoIds = null;
  const cancelTypoJob = (id) => { if (id && id !== "starting") return api("/api/jobs/" + id + "/cancel", { method: "POST" }).catch(() => {}); };
  const closeTypos = (focus = true) => {
    typoRun++;
    cancelTypoJob(typoJob);
    typoJob = ""; typoRows = [];
    typoPanel.hidden = true;
    typoList.replaceChildren();
    typoButton.disabled = false;
    typoButton.textContent = tlSel.size ? "Periksa ejaan (" + tlSel.size + " dipilih)" : "Periksa ejaan";
    if (focus && ctx.alive) typoButton.focus({ preventScroll: true });
  };
  ctx.defer(() => closeTypos(false));
  ctx.on(typoCancel, "click", () => closeTypos());
  ctx.on(els.lang, "change", () => closeTypos(false));
  ctx.on(document, "keydown", (event) => {
    if (event.target.closest("dialog")) return;
    if (event.key !== "Escape" || typoPanel.hidden) return;
    event.preventDefault(); event.stopImmediatePropagation(); closeTypos();
  }, { capture: true });
  ctx.on(typoList, "change", (event) => {
    const row = typoRows.find((item) => String(item.id) === event.target.dataset.typo);
    if (row) row.selected = event.target.checked;
    typoAccept.disabled = !typoRows.some((item) => item.selected);
  });
  const acceptTypos = () => {
    if (fillJob || typoJob || typoLang !== langKey()) return;
    const current = words.filter((word) => word.e > clip.start && word.s < clip.end);
    const selected = typoReview(current, typoRows.filter((row) => row.selected));
    if (!selected.length) { closeTypos(); say(els.msg, null, "Tidak ada kata yang masih sama dipilih. Periksa ejaan ulang setelah mengedit."); return; }
    clip.words[langKey()] = typoWords(ensureManual(false), selected);
    saveWords("words:typos", false);
    wordsChanged();
    closeTypos();
  };
  ctx.on(typoAccept, "click", acceptTypos);
  ctx.on(typoButton, "click", async () => {
    if (fillJob || typoJob) return;
    document.activeElement?.blur();
    const run = ++typoRun;
    typoLang = langKey(); typoJob = "starting"; typoRows = [];
    typoIds = tlSel.size ? (clip.timeline ? [...new Set(blocks.filter((b) => tlSel.has(b.key)).flatMap((b) => b.ids))] : [...tlSel]).map(String) : null;
    typoButton.disabled = true; typoButton.textContent = "Memeriksa ejaan...";
    typoPanel.hidden = false; typoList.replaceChildren(); typoAccept.hidden = true;
    typoNote.textContent = "Memeriksa ejaan takarir dengan AI pilihanmu. Waktu tidak berubah.";
    try {
      await save.flush();
      if (wordsSaveError) throw wordsSaveError;
      if (!ctx.alive || run !== typoRun) return;
      const job = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/typos", { lang: typoLang, ...(typoIds ? { ids: typoIds } : {}) });
      if (!ctx.alive || run !== typoRun) { cancelTypoJob(job.id); return; }
      typoJob = job.id;
      say(els.msg, null, "Memeriksa ejaan takarir. Batalkan di sini atau lewat Proses.");
    } catch (error) { if (ctx.alive && run === typoRun) { closeTypos(); say(els.msg, false, error.message); } }
  });
  ctx.defer(Jobs.on((job) => {
    if (!ctx.alive || job.id !== typoJob || !["done", "error", "cancelled"].includes(job.status)) return;
    typoJob = "";
    if (job.status !== "done") { closeTypos(); say(els.msg, false, job.error || "Pemeriksaan ejaan dibatalkan."); return; }
    typoRows = typoReview(words.filter((word) => word.e > clip.start && word.s < clip.end && (!typoIds || typoIds.includes(String(word.i)))), job.result?.corrections);
    typoButton.disabled = false;
    typoButton.textContent = tlSel.size ? "Periksa ejaan (" + tlSel.size + " dipilih)" : "Periksa ejaan";
    typoNote.textContent = typoRows.length ? "Tinjau perbaikan. Hanya kata terpilih yang berubah." : "Tidak ada kesalahan ejaan.";
    typoList.replaceChildren(...typoRows.map((row) => el("label", { style: "display:flex;align-items:start;gap:8px" },
      el("input", { type: "checkbox", checked: true, "data-typo": row.id, style: "accent-color:var(--accent);flex-shrink:0" }),
      el("span", { text: row.old + " \u2192 " + row.new }))));
    typoAccept.hidden = !typoRows.length; typoAccept.disabled = !typoRows.length;
    typoCancel.focus({ preventScroll: true });
  }));
  const editWord = (change, redraw = true) => {
    if (fillJob) return false;
    if (wordSel === null) return false;
    const word = words.find((item) => item.i === wordSel);
    if (!word) return false;
    const next = { ...word, ...change };
    if (!String(next.w).trim()) { say(els.msg, false, "Teks kata tidak boleh kosong."); return false; }
    if (!(Number.isFinite(next.s) && Number.isFinite(next.e)) || next.e <= next.s) { say(els.msg, false, "Akhir kata harus setelah awalnya."); return false; }
    if (next.s < clip.start || next.e > clip.end) { say(els.msg, false, "Kata harus dalam klip (0 - " + len().toFixed(2) + " dtk)."); return false; }
    const target = ensureManual().find((item) => item.i === wordSel);
    Object.assign(target, { ...next, w: String(next.w).trim().slice(0, 80) });
    saveWords("words:" + langKey() + ":" + wordSel + ":" + Object.keys(change).join(","), "s" in change || "e" in change);
    wordsChanged(redraw);
    return true;
  };
  const selectWord = (i, seek = true) => {
    if (i !== wordSel && els.wedit.contains(document.activeElement)) document.activeElement.blur();
    const previous = wordNodes.get(wordSel);
    if (previous) previous.setAttribute("aria-selected", "false");
    wordSel = i;
    setSel([i]);
    const node = wordNodes.get(i);
    if (node) node.setAttribute("aria-selected", "true");
    const word = words.find((item) => item.i === i);
    if (word && seek) seekTo(word.s - clip.start + 0.01);
    fillWord();
  };
  const inlineWord = (row) => {
    if (fillJob) return;
    if (row.querySelector("input")) return;
    const i = Number(row.dataset.i), label = row.querySelector(".wt");
    selectWord(i, false);
    const input = el("input", { class: "wt-edit", value: label.textContent, maxLength: 80, "aria-label": "Edit kata" });
    label.replaceChildren(input);
    input.focus({ preventScroll: true });
    input.select();
    let done = false;
    const finish = (cancel, redraw = true) => {
      if (done) return;
      done = true;
      const text = input.value.trim(), old = words.find((word) => word.i === i);
      label.textContent = old ? old.w : "";
      if (!cancel && old && text !== old.w) {
        wordSel = i;
        if (editWord({ w: text }, redraw)) label.textContent = text.slice(0, 80);
      }
    };
    input.addEventListener("blur", () => finish(false, false), { once: true });
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); finish(event.key === "Escape"); wordNodes.get(i)?.focus({ preventScroll: true }); }
    });
  };
  ctx.on(els.words, "click", (event) => {
    if (event.target.dataset.more) { wordLimit += WORD_CHUNK; drawWords(); return; }
    const del = event.target.closest("[data-del]");
    if (del) { delWord(Number(del.dataset.del)); return; }
    const node = event.target.closest("[data-i]");
    if (node && event.target.tagName !== "INPUT") {
      if (event.target.closest(".wt")) inlineWord(node); else selectWord(Number(node.dataset.i));
    }
  });
  ctx.on(els.words, "keydown", (event) => {
    const row = event.target.closest(".wrow");
    if (!row || event.target !== row) return;
    const i = Number(row.dataset.i);
    if (matches(event, "delete")) {
      event.preventDefault();
      event.stopPropagation();
      const near = row.nextElementSibling && row.nextElementSibling.dataset.i ? row.nextElementSibling : row.previousElementSibling;
      const keep = near && near.dataset.i ? Number(near.dataset.i) : null;
      delWord(i);
      if (keep !== null && wordNodes.has(keep)) wordNodes.get(keep).focus({ preventScroll: true });
    } else if (event.key === "Enter" || event.code === "Space") {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") inlineWord(row); else selectWord(i);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
      if (next && next.dataset.i) next.focus({ preventScroll: true });
    }
  });
  // Space inside Word Popup automatically splits or spawns the next timed word (continuous add-word flow).
  const splitWordAt = (first, restRaw) => {
    if (fillJob || wordSel === null) return false;
    const parts = restRaw.trim().split(/\s+/).filter(Boolean).map((p) => p.slice(0, 80));
    if (!first || !parts.length) return false;
    const list = ensureManual();
    const target = list.find((item) => item.i === wordSel);
    if (!target) return false;
    const ordered = [...list].sort((a, z) => a.s - z.s || a.i - z.i);
    const idx = ordered.findIndex((item) => item.i === target.i);
    const nextWord = idx >= 0 && idx + 1 < ordered.length ? ordered[idx + 1] : null;
    const gapLimit = Math.min(clip.end, nextWord ? nextWord.s : clip.end);
    const round3 = (v) => Math.round(v * 1000) / 1000;
    let nextId = newWordId([...transcript, ...list], style().words);
    const spawned = [];
    const freeAfter = gapLimit - target.e;
    if (freeAfter >= 0.10 * parts.length) {
      target.w = first.slice(0, 80);
      const span = Math.min(freeAfter, 0.36 * parts.length), totalLen = parts.reduce((n, p) => n + p.length, 0) || 1;
      let cursor = target.e;
      for (const p of parts) {
        const dur = Math.max(0.08, span * p.length / totalLen);
        const s = round3(cursor), e = round3(Math.min(gapLimit, s + dur));
        if (e <= s) break;
        const w = { i: nextId++, w: p, s, e };
        if (target.speaker !== undefined) w.speaker = target.speaker;
        spawned.push(w);
        cursor = e;
      }
      if (!spawned.length) return false;
      list.push(...spawned);
    } else {
      const spanEnd = Math.max(target.e, Math.min(gapLimit, target.s + 0.14 * (1 + parts.length)));
      if (spanEnd - target.s < 0.12) { say(els.msg, false, "Ruang waktu penuh; geser kata berikutnya atau atur waktu selesai."); return false; }
      const allParts = [first.slice(0, 80), ...parts], totalLen = allParts.reduce((n, p) => n + p.length, 0) || 1;
      let cursor = target.s;
      const slots = allParts.map((p) => {
        const nextT = cursor + (spanEnd - target.s) * p.length / totalLen;
        const s = round3(cursor), e = round3(Math.min(spanEnd, Math.max(s + 0.05, nextT)));
        cursor = e;
        return { p, s, e };
      });
      target.w = slots[0].p;
      target.s = slots[0].s;
      target.e = slots[0].e;
      for (const slot of slots.slice(1)) {
        if (slot.e <= slot.s) continue;
        const w = { i: nextId++, w: slot.p, s: slot.s, e: slot.e };
        if (target.speaker !== undefined) w.speaker = target.speaker;
        spawned.push(w);
      }
      if (!spawned.length) return false;
      list.push(...spawned);
    }
    const lastNew = spawned[spawned.length - 1];
    saveWords("words:" + langKey() + ":split:" + wordSel, true);
    wordsChanged(true);
    selectWord(lastNew.i, false);
    els.wtext.value = lastNew.w;
    els.wtext.focus({ preventScroll: true });
    els.wtext.setSelectionRange(lastNew.w.length, lastNew.w.length);
    return true;
  };
  ctx.on(els.wtext, "input", () => {
    const raw = els.wtext.value;
    const match = raw.match(/^\s*(\S+)\s+([\s\S]+)$/);
    if (match && match[2].trim()) {
      if (splitWordAt(match[1], match[2])) return;
    }
    const text = raw.trim();
    // Typing only relabels the row; a full redraw per keystroke is slow on long clips.
    if (text && editWord({ w: text }, false)) {
      const node = wordNodes.get(wordSel), label = node && node.querySelector(".wt");
      if (label) label.textContent = text.slice(0, 80);
    }
  });
  ctx.on(els.wtext, "change", () => { if (!els.wtext.value.trim()) { say(els.msg, false, "Teks kata tidak boleh kosong."); fillWord(); } });
  const timeEdit = (input, key) => ctx.on(input, "change", () => {
    const value = clip.start + Number(input.value);
    if (!editWord({ [key]: Math.round(value * 1000) / 1000 })) { input.blur(); fillWord(); }
  });
  timeEdit(els.wstart, "s");
  timeEdit(els.wend, "e");
  const playhead = () => Math.round((clip.start + rel()) * 1000) / 1000;
  ctx.on(els.wsetstart, "click", () => editWord({ s: playhead() }));
  ctx.on(els.wsetend, "click", () => editWord({ e: playhead() }));
  ctx.on(els.wplay, "click", () => {
    const word = words.find((item) => item.i === wordSel);
    if (!word) return;
    seekTo(word.s - clip.start);
    stopAt = word.e;
    video.play().catch((error) => say(els.msg, false, error.message));
  });
  const delWord = (i) => {
    if (fillJob) return;
    const list = ensureManual();
    tombstone(list.filter((item) => item.i === i));
    clip.words[langKey()] = list.filter((item) => item.i !== i);
    clearWordStyles([i]);
    tlSel.delete(i);
    if (wordSel === i) wordSel = null;
    saveWords();
    wordsChanged();
  };
  ctx.on(els.wdel, "click", () => { if (wordSel !== null) delWord(wordSel); });
  ctx.on(els.wadd, "click", () => {
    if (fillJob) return;
    const position = place(words, playhead(), clip.start, clip.end);
    if (!position) { say(els.msg, false, "Tidak ada ruang di sini. Pindahkan posisi putar ke jeda."); return; }
    const list = ensureManual();
    const i = newWordId([...transcript, ...list], style().words);
    list.push({ i, w: "word", ...position });
    saveWords();
    wordsChanged();
    selectWord(i, false);
    els.wtext.focus({ preventScroll: true });
    els.wtext.select();
  });
  ctx.on(els.wreset, "click", async () => {
    if (fillJob) return;
    if (!manual() || !await ask({ title: "Atur ulang kata", text: "Hapus edit kata bahasa ini dan kembali memakai transkrip?", ok: "Atur ulang", danger: true }) || !ctx.alive) return;
    const next = { ...clip.words };
    delete next[langKey()];
    delete (clip.words_covered ||= {})[langKey()];
    delete (clip.words_deleted ||= {})[langKey()];
    clip.words = next;
    wordSel = null;
    saveWords();
    wordsChanged();
  });
  ctx.on(els.wcolor, "input", () => setWord({ color: els.wcolor.value.toUpperCase() }));
  ctx.on(els.wsize, "input", () => { const v = Number(els.wsize.value); els.wsizev.textContent = v.toFixed(2) + "x"; setWord({ size: v === 1 ? null : v }); });
  ctx.on(els.wbold, "change", () => setWord({ bold: els.wbold.checked }));
  ctx.on(els.wclear, "click", () => { const all = wordStyle(); delete all[wordSel]; setStyle("words", all); drawWords(); fillWord(); });

  // crop tab
  const manualSource = el("div", { class: "stack", hidden: true });
  const manualCanvas = el("canvas", { "aria-hidden": "true" });
  const manualLabel = el("span", { text: fmt });
  const manualRect = el("div", { class: "sp-rect", tabindex: "0", "aria-label": "Area gambar. Panah memindah; Shift dan panah mengubah ukuran." },
    manualLabel, ...["nw", "ne", "se", "sw"].map((dir) => el("i", { class: "fh", "data-fh": dir })));
  const thirds = svgEl("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true", style: "position:absolute;inset:0;width:100%;height:100%;pointer-events:none" },
    svgEl("path", { d: "M33.333 0V100M66.667 0V100M0 33.333H100M0 66.667H100", stroke: "#f3f1ec", "stroke-opacity": ".55", "stroke-width": ".6", fill: "none" }));
  manualRect.prepend(thirds);
  const manualPicker = el("div", { class: "sp-pick free", style: "aspect-ratio:" + srcAspect }, manualCanvas, manualRect);
  manualSource.append(el("span", { class: "label", text: "Sumber · seret area gambar" }), manualPicker,
    el("p", { class: "hint", text: "Pratinjau mengikuti area gambar. Edit di posisi putar untuk menambah titik gerak; edit pada titik yang ada untuk memperbaruinya." }));
  els.cstd.prepend(manualSource);
  els.kfadd.textContent = "Tambah titik gerak";
  els.kfdel.textContent = "Hapus titik gerak";
  const resetCrop = el("button", { type: "button", class: "btn small", text: "Atur ke tengah" });
  const allCrop = el("button", { type: "button", class: "btn small", text: "Pakai di semua klip" });
  const keyframeBar = el("div", { class: "stack" });
  keyframeBar.append(els.kfadd.parentElement, els.kfcount, el("div", { class: "row" }, resetCrop, allCrop));
  const motionNote = el("p", { class: "hint", role: "status" });
  keyframeBar.append(motionNote);
  els.cstd.after(keyframeBar);
  const manualContext = manualCanvas.getContext("2d"), manualGrid = snapGrid(manualPicker);
  let manualDrag = null, manualFrame = -1;
  const manualOn = () => ["manual", "face", "center", "blur"].includes(clip.crop.mode);
  const drawManualSource = () => {
    if (!manualOn() || manualSource.hidden) return;
    const [W, H] = outWH, state = currentCrop();
    const blur = clip.crop.mode === "blur";
    manualPicker.style.aspectRatio = blur ? W / H : srcAspect;
    let box;
    if (blur) {
      const sw = src.width || 1920, sh = src.height || 1080, base = Math.min(W / sw, H / sh) * state.scale;
      const w = Math.ceil(sw * base / 2) * 2 / W, h = Math.ceil(sh * base / 2) * 2 / H;
      box = Object.assign(cropBox, { x: (1 - w) * state.x, y: (1 - h) * state.y, w, h });
    } else box = cropWindow(src.width || 1920, src.height || 1080, W, H, state, cropBox);
    Object.assign(manualRect.style, { left: box.x * 100 + "%", top: box.y * 100 + "%", width: box.w * 100 + "%", height: box.h * 100 + "%" });
    manualLabel.textContent = blur ? "Bingkai pas" : fmt;
    els.czoom.value = state.scale;
    els.czoomv.textContent = Math.round(state.scale * 100) + "%";
    els.cy.value = state.y; els.cyv.textContent = Math.round(state.y * 100) + "%";
    const near = cropKeyIndex(clip.crop.keyframes, rel());
    els.kfdel.disabled = near < 0;
    const dpr = Math.min(2, window.devicePixelRatio || 1), cw = Math.round(manualPicker.clientWidth * dpr), ch = Math.round(manualPicker.clientHeight * dpr);
    if (!cw || !ch || video.readyState < 2) return;
    if (manualCanvas.width !== cw || manualCanvas.height !== ch) { manualCanvas.width = cw; manualCanvas.height = ch; manualFrame = -1; }
    if (manualFrame !== video.currentTime || blur) {
      manualContext.clearRect(0, 0, cw, ch);
      if (blur) manualContext.drawImage(video, box.x * cw, box.y * ch, box.w * cw, box.h * ch);
      else manualContext.drawImage(video, 0, 0, cw, ch);
      manualFrame = video.currentTime;
    }
  };
  const manualObserver = new ResizeObserver(drawManualSource);
  manualObserver.observe(manualPicker);
  ctx.defer(() => manualObserver.disconnect());
  for (const v of [vidA, vidB]) ctx.on(v, "seeked", (event) => { if (event.currentTarget === video) { manualFrame = -1; drawManualSource(); } });
  const editCropState = (state, persist = true, label = "clip:crop:rectangle") => {
    try {
      const t = Math.round(rel() * 1000) / 1000;
      state = { x: Math.max(0, Math.min(1, state.x)), y: Math.max(0, Math.min(1, state.y)), scale: Math.max(1, Math.min(4, state.scale)) };
      clip.crop = { ...clip.crop, keyframes: cropKeyEdit(clip.crop.keyframes, t, state) };
      cropRevision++;
      selectedKf = cropKeyIndex(clip.crop.keyframes, t);
      if (persist) { saveCrop(label); drawCropHint(); }
      paint();
    } catch (error) { say(els.msg, false, error.message.replace(/^Maximum 80 crop keyframes\. Remove one first\.$/, "Maksimal 80 titik gerak. Hapus satu dulu.")); }
  };
  const stateFromRect = (rect) => {
    const k = size() / srcAspect, baseW = Math.min(1, k), baseH = Math.min(1, 1 / k);
    return { x: rect.x + rect.w / 2, y: rect.h >= 1 - 1e-9 ? .5 : rect.y / (1 - rect.h), scale: Math.max(baseW / rect.w, baseH / rect.h) };
  };
  ctx.on(manualPicker, "pointerdown", (event) => {
    if (event.button !== 0 || !event.target.closest(".sp-rect")) return;
    if (clip.crop.keyframes.length >= 80 && cropKeyIndex(clip.crop.keyframes, rel()) < 0) { say(els.msg, false, "Maximum 80 crop keyframes. Remove one first."); return; }
    event.preventDefault(); video.pause(); manualRect.focus({ preventScroll: true }); manualPicker.setPointerCapture(event.pointerId);
    const bounds = manualPicker.getBoundingClientRect();
    manualDrag = { id: event.pointerId, cx: event.clientX, cy: event.clientY, bw: bounds.width, bh: bounds.height, rect: { ...cropBox }, state: { ...currentCrop() }, dir: event.target.dataset.fh || "", moved: false };
    manualGrid.show(true);
  });
  rafMove(ctx, manualPicker, (event) => {
    const d = manualDrag;
    if (!d || event.pointerId !== d.id) return;
    const dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh, k = size() / srcAspect;
    if (clip.crop.mode === "blur") {
      const state = { ...d.state };
      if (d.dir) state.scale *= Math.max(.25, 1 + (Math.abs(dx) >= Math.abs(dy) ? dx * (d.dir.includes("w") ? -1 : 1) / d.rect.w : dy * (d.dir.includes("n") ? -1 : 1) / d.rect.h));
      else {
        if (Math.abs(1 - d.rect.w) > .001) state.x += dx / (1 - d.rect.w);
        if (Math.abs(1 - d.rect.h) > .001) state.y += dy / (1 - d.rect.h);
      }
      d.moved = true; editCropState(state, false); return;
    }
    let rect;
    if (d.dir) {
      const sx = snapAxis([d.rect.x + (d.dir.includes("w") ? dx : d.rect.w + dx)], d.bw, event.altKey);
      const sy = snapAxis([d.rect.y + (d.dir.includes("n") ? dy : d.rect.h + dy)], d.bh, event.altKey);
      rect = cropResize(d.rect, d.dir, dx + sx.d, dy + sy.d, k, Math.min(1, k) / 4);
      manualGrid.mark(sx.hit, sy.hit);
    } else {
      rect = snapRect({ ...d.rect, x: Math.max(0, Math.min(1 - d.rect.w, d.rect.x + dx)), y: Math.max(0, Math.min(1 - d.rect.h, d.rect.y + dy)) }, "move", d.bw, d.bh, event.altKey, manualGrid);
      rect.w = d.rect.w; rect.h = d.rect.h;
      rect.x = Math.max(0, Math.min(1 - rect.w, rect.x)); rect.y = Math.max(0, Math.min(1 - rect.h, rect.y));
    }
    d.moved = true; editCropState(stateFromRect(rect), false);
  });
  const endManual = (event) => {
    const d = manualDrag;
    if (!d || event.pointerId !== d.id) return;
    manualDrag = null; manualGrid.show(false);
    if (manualPicker.hasPointerCapture(d.id)) manualPicker.releasePointerCapture(d.id);
    if (d.moved) { saveCrop("clip:crop:rectangle"); drawCropHint(); }
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(manualPicker, type, endManual);
  ctx.on(manualRect, "keydown", (event) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault(); video.pause();
    const state = { ...currentCrop() };
    if (event.shiftKey) state.scale += (step[0] || step[1]) * .05;
    else { state.x += step[0] * .01; state.y += step[1] * .01; }
    editCropState(state);
  });
  ctx.on(resetCrop, "click", () => {
    if (manualOn()) { clip.crop = { ...clip.crop, zoom: 1, y: .5, keyframes: [[0, .5, .5, 1]] }; selectedKf = 0; }
    else if (clip.crop.mode === "free") clip.crop.rect = rectOf();
    else if (clip.crop.mode === "split") clip.crop.split = splitOf();
    else if (clip.crop.mode === "layout") clip.crop.layout = layoutOf();
    else if (clip.crop.mode === "transform") clip.crop.transform = transformOf();
    saveCrop("clip:crop:reset"); drawCropHint(); paint();
  });
  ctx.on(allCrop, "click", async () => {
    if (!await ask({ title: "Terapkan gambar ke semua klip", text: "Ganti pengaturan gambar semua klip lain di project ini? Perubahan pada klip lain tidak dapat diurungkan di sini.", ok: "Terapkan ke semua" }) || !ctx.alive) return;
    allCrop.disabled = true;
    try {
      await save.flush();
      const fresh = await ctx.api("/api/projects/" + pid), crop = structuredClone(clip.crop);
      let count = 0;
      for (const item of fresh.clips) if (item.id !== cid) {
        await ctx.api("/api/projects/" + pid + "/clips/" + item.id, { method: "PATCH", json: { crop } }); count++;
      }
      say(els.msg, true, "Crop applied to " + count + " other clips. Other clips cannot be undone here.");
    } catch (error) { if (ctx.alive) say(els.msg, false, "Penerapan berhenti; sebagian klip mungkin sudah berubah. " + error.message); }
    finally { if (ctx.alive) allCrop.disabled = false; }
  });
  const fillCrop = () => {
    els.czoom.value = clip.crop.zoom;
    els.czoomv.textContent = Math.round(clip.crop.zoom * 100) + "%";
    els.cy.value = clip.crop.y;
    els.cyv.textContent = Math.round(clip.crop.y * 100) + "%";
    drawCanvasBar();
  };
  const drawCropHint = () => {
    els.layoutTemplates.querySelectorAll("[data-template]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.template === clip.crop.template)));
    // ponytail: variable-aspect rectangles/panes and off-canvas transforms stay static until render parity is proven.
    const supported = manualOn();
    els.kfadd.disabled = !supported;
    els.kfdel.disabled = !supported || cropKeyIndex(clip.crop.keyframes, rel()) < 0;
    motionNote.textContent = supported ? "Posisi dan zoom berubah linear. Tiap mode menyimpan titik geraknya sendiri."
      : "Bentuk ini belum mendukung titik gerak. Atur ulang dan Pakai di semua klip tetap tersedia.";
    manualSource.hidden = !manualOn();
    els.mode.querySelectorAll("[data-mode]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.mode === clip.crop.mode)));
    const isSplit = clip.crop.mode === "split", isFree = clip.crop.mode === "free", isLay = clip.crop.mode === "layout", isTf = clip.crop.mode === "transform";
    els.csplit.hidden = !isSplit;
    els.cfree.hidden = !isFree;
    els.clayout.hidden = !isLay;
    els.ldst.hidden = !isLay;
    els.cstd.hidden = isSplit || isFree || isLay || isTf;
    tfPanel.hidden = !isTf;
    if (isTf) {
      els.crophint.textContent = "Seret video di pratinjau untuk memindah, tarik sudut untuk mengubah ukuran.";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Pratinjau");
      syncSplitOverlay(); syncFreeOverlay();
      fillTf();
      drawTimeline();
      drawCanvasBar();
      return;
    }
    if (isLay) {
      els.crophint.textContent = "Seret kotak langsung di pratinjau Edit, gunakan toolbar di bawah untuk geser isi video, atau atur area sumber.";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Pratinjau");
      syncSplitOverlay(); syncFreeOverlay();
      drawLayUi();
      drawTimeline();
      drawCanvasBar();
      return;
    }
    if (isFree) {
      els.crophint.textContent = "Seret & ubah ukuran area langsung di pratinjau Edit atau panel kanan. Latar buram mengisi bagian luar pada " + fmt + ".";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Pratinjau");
      syncSplitOverlay(); syncFreeOverlay();
      drawFreeUi();
      drawTimeline();
      drawCanvasBar();
      return;
    }
    if (isSplit) {
      els.crophint.textContent = effectiveMode() === "split"
        ? "Seret video di pratinjau Edit untuk menggeser isi panel A/B, atau seret garis tengah untuk ubah rasio."
        : "Panel terbagi butuh format tinggi. " + fmt + " memakai latar buram.";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Pratinjau");
      syncFreeOverlay();
      drawSplitUi();
      drawTimeline();
      drawCanvasBar();
      return;
    }
    syncSplitOverlay(); syncFreeOverlay();
    const g = geom(currentCrop().scale);
    const room = g.SW - g.W > 1;
    const vroom = g.SH - g.H > 1;
    const hints = {
      blur: "Seret atau gulir mouse di pratinjau untuk memindah & zoom. Latar buram mengisi sisa bingkai.",
      center: "Gambar memenuhi bingkai. Seret atau gulir di pratinjau untuk atur posisi & zoom.",
      face: clip.crop.keyframes.length ? "Mengikuti titik pelacakan. Seret di pratinjau untuk menyesuaikan." : "Wajah dilacak saat ekspor. Jalankan Lacak wajah atau seret langsung di pratinjau.",
      manual: "Seret langsung di pratinjau atau kotak sumber. Gulir mouse untuk zoom.",
    };
    els.crophint.textContent = clip.crop.mode !== "blur" && !room && !vroom
      ? "Sumber memenuhi " + fmt + ". Perbesar (atau gulir mouse di pratinjau) untuk ruang gerak."
      : hints[clip.crop.mode];
    els.cx.disabled = clip.crop.mode === "blur" ? false : !room;
    els.kfadd.disabled = false;
    els.cy.disabled = clip.crop.mode === "blur" ? false : !vroom;
    els.czoom.disabled = false;
    const canMove = clip.crop.mode === "blur" || room || vroom;
    els.frame.classList.toggle("drag", canMove);
    els.frame.tabIndex = canMove ? 0 : -1;
    els.frame.setAttribute("aria-label", canMove ? "Area gambar. Gunakan panah untuk memindah." : "Pratinjau");
    fillCrop();
    drawTimeline();
    drawCanvasBar();
  };
  // Transform crop: scale/move the whole video inside the output frame. Box math = transformBox (mirrors reframe.transform_box).
  const tfPanel = el("div", { class: "stack", hidden: true });
  const tfScale = el("input", { class: "input", type: "number", min: 0.2, max: 4, step: "any", "aria-label": "Skala" });
  const tfBg = el("div", { class: "seg", role: "group", "aria-label": "Latar" }, el("button", { type: "button", text: "Buram", "data-bg": "blur" }), el("button", { type: "button", text: "Hitam", "data-bg": "black" }));
  const tfReset = el("button", { class: "btn small", type: "button", text: "Atur ulang" });
  tfPanel.append(el("div", { class: "row" }, el("div", { class: "field" }, el("label", { text: "Skala" }), tfScale), el("div", { class: "field" }, el("span", { class: "label", text: "Latar" }), tfBg)), tfReset);
  els.crophint.after(tfPanel);
  const fillTf = () => {
    const t = clip.crop.transform;
    if (document.activeElement !== tfScale) tfScale.value = t.scale;
    tfBg.querySelectorAll("[data-bg]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.bg === t.bg)));
    drawCanvasBar();
  };
  const setTf = (change, persist = true) => {
    clip.crop = { ...clip.crop, transform: transformOf({ ...clip.crop.transform, ...change }) };
    if (persist) { saveCrop(); fillTf(); }
    paint();
  };
  ctx.on(tfScale, "change", () => { const v = Number(tfScale.value); if (Number.isFinite(v)) setTf({ scale: v }); fillTf(); });
  ctx.on(tfBg, "click", (event) => { const b = event.target.closest("[data-bg]"); if (b) setTf({ bg: b.dataset.bg }); });
  ctx.on(tfReset, "click", () => setTf({ scale: 1, x: 0.5, y: 0.5 }));
  let tfDrag = null;
  const startTf = (event) => {
    if (event.button !== 0 || effectiveMode() !== "transform") return;
    selectPreview("video");
    event.preventDefault();
    event.stopPropagation();
    if (!video.paused) video.pause();
    tbox.setPointerCapture(event.pointerId);
    const t = clip.crop.transform, fr = els.frame.getBoundingClientRect(), corner = event.target.dataset.fh || "";
    const cx = fr.left + t.x * frameW, cy = fr.top + t.y * frameH;
    tfDrag = { id: event.pointerId, corner, t: { ...t }, px: event.clientX, py: event.clientY, cx, cy, d0: Math.hypot(event.clientX - cx, event.clientY - cy) || 1 };
    frameGrid.show(true);
  };
  ctx.on(tbox, "pointerdown", startTf);
  for (const v of [vidA, vidB]) ctx.on(v, "pointerdown", startTf);
  rafMove(ctx, els.frame, (event) => {
    const d = tfDrag;
    if (!d || event.pointerId !== d.id) return;
    if (d.corner) {
      const [W, H] = outSize(fmt), sw = video.videoWidth || src.width || 1920, sh = video.videoHeight || src.height || 1080;
      const cover = Math.max(W / sw, H / sh), w = sw * cover / W, h = sh * cover / H;
      let scale = Math.max(0.2, Math.min(4, d.t.scale * Math.hypot(event.clientX - d.cx, event.clientY - d.cy) / d.d0));
      if (snapOn && !event.altKey) scale = snapScale(scale, d.t.x, d.t.y, w, h, SNAP_AT, frameW, frameH, SNAP_PX, frameGrid.hold);
      scale = Math.round(scale * 1000) / 1000;
      const sx = snapAxis([d.t.x - w * scale / 2, d.t.x + w * scale / 2], frameW, event.altKey), sy = snapAxis([d.t.y - h * scale / 2, d.t.y + h * scale / 2], frameH, event.altKey);
      frameGrid.mark(Math.abs(sx.d) * frameW < 1 ? sx.hit : -1, Math.abs(sy.d) * frameH < 1 ? sy.hit : -1);
      setTf({ scale }, false);
      tfScale.value = scale;
      return;
    }
    const [W, H] = outSize(fmt), [, , bw, bh] = transformBox(video.videoWidth || src.width || 1920, video.videoHeight || src.height || 1080, W, H, d.t);
    const hw = bw / W / 2, hh = bh / H / 2;
    let x = d.t.x + (event.clientX - d.px) / frameW, y = d.t.y + (event.clientY - d.py) / frameH;
    const sx = snapAxis([x - hw, x, x + hw], frameW, event.altKey, frameGrid.hold.x), sy = snapAxis([y - hh, y, y + hh], frameH, event.altKey, frameGrid.hold.y);
    x += sx.d; y += sy.d;
    frameGrid.mark(sx.hit, sy.hit);
    setTf({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }, false);
  });
  const endTf = (event) => {
    const d = tfDrag;
    if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
    tfDrag = null;
    frameGrid.show(false);
    if (tbox.hasPointerCapture(d.id)) tbox.releasePointerCapture(d.id);
    saveCrop();
    fillTf();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.frame, type, endTf);
  const setCrop = (change) => {
    if (change.mode && change.mode !== clip.crop.mode) {
      const motion = { ...(clip.crop.motion || {}) };
      if (manualOn()) motion[clip.crop.mode] = structuredClone(clip.crop.keyframes);
      clip.crop.motion = motion;
      change = { ...change, keyframes: structuredClone(motion[change.mode] || []) };
      selectedKf = -1;
    }
    clip.crop = { ...clip.crop, ...change };
    saveCrop();
    drawCropHint();
    paint();
  };
  ctx.on(els.mode, "click", (event) => {
    const button = event.target.closest("[data-mode]");
    if (button) setCrop({ mode: button.dataset.mode });
  });
  // Split source picker. Rects are normalized to the source; aspect lock keeps w*sw : h*sh = W : panel height.
  const SP_MIN = 0.05;
  const spRects = { a: $("[data-r=a]", els.spick), b: $("[data-r=b]", els.spick) };
  const r3 = (v) => Math.round(v * 1000) / 1000;
  // Shared 8-handle resize for crop boxes. dir: n/s/e/w or a corner; k > 0 locks the normalized w/h.
  // Returns null when the locked shape cannot fit at its minimum size.
  const boxResize = (s, dir, dx, dy, k, bw, bh, alt, grid, clamp) => {
    const has = (c) => dir.includes(c);
    let l = s.x, t = s.y, rr = s.x + s.w, b = s.y + s.h;
    if (has("w")) l = Math.max(0, Math.min(rr - SP_MIN, l + dx));
    if (has("e")) rr = Math.min(1, Math.max(l + SP_MIN, rr + dx));
    if (has("n")) t = Math.max(0, Math.min(b - SP_MIN, t + dy));
    if (has("s")) b = Math.min(1, Math.max(t + SP_MIN, b + dy));
    if (!k) return clamp(snapRect({ x: l, y: t, w: rr - l, h: b - t }, { l: has("w"), r: has("e"), t: has("n"), b: has("s") }, bw, bh, alt, grid));
    let w = rr - l, h = b - t;
    // Edge handles drive one side; corners follow the larger change.
    if (dir === "n" || dir === "s" || (dir.length === 2 && Math.abs(dy * bh) > Math.abs(dx * bw))) w = h * k; else h = w / k;
    // Anchor: the opposite edge or corner stays; edge handles stay centred on the other axis.
    const ax = has("w") ? s.x + s.w : has("e") ? s.x : s.x + s.w / 2;
    const ay = has("n") ? s.y + s.h : has("s") ? s.y : s.y + s.h / 2;
    const maxW = Math.min(has("w") ? ax : has("e") ? 1 - ax : 2 * Math.min(ax, 1 - ax), (has("n") ? ay : has("s") ? 1 - ay : 2 * Math.min(ay, 1 - ay)) * k);
    w = Math.max(SP_MIN, SP_MIN * k, Math.min(w, maxW));
    if (w > maxW + 1e-9) return null;
    h = w / k;
    grid.mark(-1, -1);
    return clamp({ x: has("w") ? ax - w : has("e") ? ax : ax - w / 2, y: has("n") ? ay - h : has("s") ? ay : ay - h / 2, w, h });
  };
  const panelAspect = (key) => {
    const [W, H] = outSize(fmt);
    const ha = Math.max(2, Math.min(H - 2, Math.round(H * clip.crop.split.ratio / 2) * 2));
    return W / (key === "a" ? ha : H - ha);
  };
  // Normalized w/h ratio that matches the panel: (w*sw)/(h*sh) = aspect.
  const normAspect = (key) => panelAspect(key) / srcAspect;
  const fitRect = (rect, key, lock) => {
    let { x, y, w, h } = rect;
    if (lock) {
      // w <= k keeps h <= 1; w >= 0.05k keeps h >= 0.05.
      const k = normAspect(key);
      w = Math.max(SP_MIN, SP_MIN * k, Math.min(w, 1, k));
      h = w / k;
    }
    w = Math.max(SP_MIN, Math.min(1, w));
    h = Math.max(SP_MIN, Math.min(1, h));
    x = Math.max(0, Math.min(1 - w, x));
    y = Math.max(0, Math.min(1 - h, y));
    // Round down sizes so x + w never exceeds 1 after rounding.
    const out = { x: r3(x), y: r3(y), w: Math.floor(w * 1000) / 1000, h: Math.floor(h * 1000) / 1000 };
    out.x = Math.min(out.x, r3(1 - out.w));
    out.y = Math.min(out.y, r3(1 - out.h));
    return out;
  };
  const splitLive = () => effectiveMode() === "split";
  const drawSplitUi = () => {
    const sp = clip.crop.split, live = splitLive();
    els.spick.style.aspectRatio = String(srcAspect);
    els.spick.classList.toggle("off", !live);
    els.splock.disabled = !live;
    // Lock fits one panel shape; the other tall format has a different one.
    els.spfmt.hidden = !(lastFormats.includes("9:16") && lastFormats.includes("1:1"));
    for (const key of ["a", "b"]) {
      const node = spRects[key], rect = sp[key];
      node.style.left = rect.x * 100 + "%";
      node.style.top = rect.y * 100 + "%";
      node.style.width = rect.w * 100 + "%";
      node.style.height = rect.h * 100 + "%";
      node.tabIndex = live ? 0 : -1;
    }
    els.spratio.value = sp.ratio;
    els.spratiov.textContent = "Atas " + Math.round(sp.ratio * 100) + "% · Bawah " + Math.round((1 - sp.ratio) * 100) + "%";
    els.spswap.setAttribute("aria-pressed", String(sp.swap));
    drawPick();
    syncSplitOverlay();
    drawCanvasBar();
  };
  const setSplit = (change) => {
    clip.crop = { ...clip.crop, split: { ...clip.crop.split, ...change } };
    splitDirty = true;
    saveCrop();
    drawSplitUi();
    paint();
  };
  // Re-fit locked rects to the new panel shape, keeping each centre.
  const relock = () => {
    if (!els.splock.checked || !splitLive()) return {};
    const next = {};
    for (const key of ["a", "b"]) {
      const rect = clip.crop.split[key], k = normAspect(key);
      const area = rect.w * rect.h;
      let w = Math.sqrt(area * k), h = w / k;
      next[key] = fitRect({ x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w, h }, key, true);
    }
    return next;
  };
  ctx.on(els.spratio, "input", () => {
    clip.crop.split = { ...clip.crop.split, ratio: Number(els.spratio.value) };
    setSplit(relock());
  });
  ctx.on(els.splock, "change", () => setSplit(relock()));
  ctx.on(els.spswap, "click", () => setSplit({ swap: !clip.crop.split.swap }));
  ctx.on(els.spreset, "click", () => setSplit(structuredClone(SPLIT_DEFAULT)));
  let spDrag = null;
  const spGrid = snapGrid(els.spick);
  ctx.on(els.spick, "pointerdown", (event) => {
    const node = event.target.closest("[data-r]");
    if (!node || event.button !== 0 || !splitLive()) return;
    event.preventDefault();
    node.focus({ preventScroll: true });
    els.spick.setPointerCapture(event.pointerId);
    const key = node.dataset.r, box = els.spick.getBoundingClientRect();
    spDrag = { key, dir: event.target.dataset.fh || "", cx: event.clientX, cy: event.clientY, bw: box.width, bh: box.height, start: { ...clip.crop.split[key] }, moved: false };
    spGrid.show(true);
  });
  rafMove(ctx, els.spick, (event) => {
    if (!spDrag) return;
    const d = spDrag, dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh, s = d.start;
    const fit = (rect) => fitRect(rect, d.key, false);
    const rect = d.dir
      ? boxResize(s, d.dir, dx, dy, els.splock.checked ? normAspect(d.key) : 0, d.bw, d.bh, event.altKey, spGrid, fit)
      : snapRect(fit({ ...s, x: s.x + dx, y: s.y + dy }), "move", d.bw, d.bh, event.altKey, spGrid);
    if (!rect) return;
    d.moved = true;
    clip.crop.split = { ...clip.crop.split, [d.key]: rect };
    splitDirty = true;
    drawSplitUi();
    paint();
  });
  const endSpDrag = () => {
    if (!spDrag) return;
    const moved = spDrag.moved;
    spDrag = null;
    spGrid.show(false);
    if (moved) saveCrop();
  };
  ctx.on(els.spick, "pointerup", endSpDrag);
  ctx.on(els.spick, "pointercancel", endSpDrag);
  ctx.on(els.spick, "lostpointercapture", endSpDrag);
  ctx.on(els.spick, "keydown", (event) => {
    const node = event.target.closest("[data-r]");
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!node || !step || !splitLive()) return;
    event.preventDefault();
    const key = node.dataset.r, s = clip.crop.split[key], n = 0.01;
    let rect;
    if (event.shiftKey) {
      // Shift: Right/Down grow, Left/Up shrink, from the top-left corner.
      const grow = (step[0] || step[1]) * n;
      const k = els.splock.checked ? normAspect(key) : 0;
      const w = k || step[0] ? s.w + grow : s.w;
      const h = k ? w / k : step[1] ? s.h + grow : s.h;
      if (k && (w > 1 - s.x || h > 1 - s.y || w < SP_MIN || h < SP_MIN)) return;
      rect = fitRect({ ...s, w: Math.min(w, 1 - s.x), h: Math.min(h, 1 - s.y) }, key, false);
    } else {
      rect = fitRect({ ...s, x: s.x + step[0] * n, y: s.y + step[1] * n }, key, false);
    }
    setSplit({ [key]: rect });
  });
  // Free crop picker. Rect normalized to the source; lock keeps the pixel aspect (w*sw)/(h*sh) = freeAspect.
  const fNode = $("[data-r=free]", els.fpick);
  const fGrid = snapGrid(els.fpick);
  let freeAspect = 0;
  const fNorm = () => freeAspect / srcAspect; // normalized w/h for the locked aspect
  const clampFree = (rect) => {
    let { x, y, w, h } = rect;
    w = Math.max(SP_MIN, Math.min(1, w));
    h = Math.max(SP_MIN, Math.min(1, h));
    const out = { x: 0, y: 0, w: Math.floor(w * 1000) / 1000, h: Math.floor(h * 1000) / 1000 };
    out.x = Math.max(0, Math.min(r3(1 - out.w), r3(x)));
    out.y = Math.max(0, Math.min(r3(1 - out.h), r3(y)));
    return out;
  };
  // Fit a rect of normalized aspect k around a centre, as large as wanted width w allows.
  const shapeFree = (rect, k) => {
    let w = rect.w, h = w / k;
    if (h > 1) { h = 1; w = k; }
    if (w > 1) { w = 1; h = 1 / k; }
    if (w < SP_MIN) { w = SP_MIN; h = w / k; }
    if (h < SP_MIN) { h = SP_MIN; w = h * k; }
    const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    return clampFree({ x: cx - w / 2, y: cy - h / 2, w, h });
  };
  const pct = (v) => String(Math.round(v * 1000) / 10);
  const drawFreeUi = () => {
    const fr = clip.crop.rect;
    els.fpick.style.aspectRatio = String(srcAspect);
    fNode.style.left = fr.x * 100 + "%";
    fNode.style.top = fr.y * 100 + "%";
    fNode.style.width = fr.w * 100 + "%";
    fNode.style.height = fr.h * 100 + "%";
    for (const key of ["w", "h", "x", "y"]) {
      const input = els["f" + key];
      if (document.activeElement !== input) input.value = pct(fr[key]);
    }
    els.flock.checked = freeAspect > 0;
    drawPick();
    syncFreeOverlay();
    drawCanvasBar();
  };
  const setFree = (rect, persist = true) => {
    clip.crop = { ...clip.crop, rect };
    if (persist) saveCrop();
    drawFreeUi();
    paint();
  };
  const PRESET = { "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "16:9": 16 / 9 };
  ctx.on(els.fpreset, "change", () => {
    freeAspect = PRESET[els.fpreset.value] || 0;
    if (freeAspect) setFree(shapeFree(clip.crop.rect, fNorm())); else drawFreeUi();
  });
  ctx.on(els.flock, "change", () => {
    const fr = clip.crop.rect;
    freeAspect = els.flock.checked ? (fr.w * srcAspect) / fr.h : 0;
    if (!freeAspect) els.fpreset.value = "";
    drawFreeUi();
  });
  ctx.on(els.freset, "click", () => { freeAspect = 0; els.fpreset.value = ""; setFree({ ...RECT_DEFAULT }); });
  for (const key of ["w", "h", "x", "y"]) {
    ctx.on(els["f" + key], "change", () => {
      const v = Number(els["f" + key].value) / 100;
      if (!Number.isFinite(v)) { drawFreeUi(); return; }
      let rect = { ...clip.crop.rect, [key]: v };
      if (freeAspect && key === "w") rect.h = rect.w / fNorm();
      if (freeAspect && key === "h") rect.w = rect.h * fNorm();
      if (freeAspect && (key === "w" || key === "h")) {
        // keep the top-left corner, then shrink to fit inside the source
        const k = fNorm();
        let w = Math.min(rect.w, 1 - rect.x, (1 - rect.y) * k);
        rect = { ...rect, w, h: w / k };
        if (rect.w < SP_MIN || rect.h < SP_MIN) { drawFreeUi(); return; }
      } else if (key === "w") rect.w = Math.min(rect.w, 1 - rect.x);
      else if (key === "h") rect.h = Math.min(rect.h, 1 - rect.y);
      setFree(clampFree(rect));
    });
  }
  let fDrag = null;
  ctx.on(els.fpick, "pointerdown", (event) => {
    if (event.button !== 0 || !event.target.closest("[data-r=free]")) return;
    event.preventDefault();
    fNode.focus({ preventScroll: true });
    els.fpick.setPointerCapture(event.pointerId);
    const box = els.fpick.getBoundingClientRect();
    fDrag = { dir: event.target.dataset.fh || "", cx: event.clientX, cy: event.clientY, bw: box.width, bh: box.height, start: { ...clip.crop.rect }, moved: false };
    fGrid.show(true);
  });
  rafMove(ctx, els.fpick, (event) => {
    if (!fDrag) return;
    const d = fDrag, s = d.start, dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh;
    const rect = d.dir
      ? boxResize(s, d.dir, dx, dy, freeAspect ? fNorm() : 0, d.bw, d.bh, event.altKey, fGrid, clampFree)
      : snapRect(clampFree({ ...s, x: s.x + dx, y: s.y + dy }), "move", d.bw, d.bh, event.altKey, fGrid);
    if (!rect) return;
    d.moved = true;
    setFree(rect, false);
  });
  const endFDrag = () => {
    if (!fDrag) return;
    const moved = fDrag.moved;
    fDrag = null;
    fGrid.show(false);
    if (moved) saveCrop();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.fpick, type, endFDrag);
  ctx.on(fNode, "keydown", (event) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    const s = clip.crop.rect, n = 0.01;
    if (!event.shiftKey) { setFree(clampFree({ ...s, x: s.x + step[0] * n, y: s.y + step[1] * n })); return; }
    const grow = (step[0] || step[1]) * n;
    let w = step[0] || freeAspect ? s.w + grow : s.w;
    let h = freeAspect ? w / fNorm() : step[1] ? s.h + grow : s.h;
    if (w > 1 - s.x || h > 1 - s.y || w < SP_MIN || h < SP_MIN) return;
    setFree(clampFree({ ...s, w, h }));
  });
  // Layout (frame templates). Pane src boxes on the source picker share boxResize; dst comes from the template + gap.
  const lNodes = [...els.lpick.querySelectorAll("[data-l]")];
  const lGrid = snapGrid(els.lpick);
  const LCOL = ["#F5C451", "#F4F5F7", "#9CA3AF", "#38BDF8"];
  lNodes.forEach((node, i) => node.style.setProperty("--c", LCOL[i]));
  const drawTpl = () => {
    const [W, H] = outSize(fmt), cur = clip.crop.layout.template;
    els.ltpl.replaceChildren(...Object.entries(LAYOUTS).map(([id, t]) => {
      const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, "aria-hidden": "true" },
        ...layDst(id, t.gap || 0, W, H).map((d, i) => (t.circle || []).includes(i)
          ? svgEl("ellipse", { cx: (d.x + d.w / 2) * W, cy: (d.y + d.h / 2) * H, rx: d.w * W / 2, ry: d.h * H / 2, fill: LCOL[i] })
          : svgEl("rect", { x: d.x * W, y: d.y * H, width: d.w * W, height: d.h * H, rx: (t.radius || 0) * W / 1080, fill: LCOL[i] })));
      const button = el("button", { type: "button", class: "ltpl-b", "data-t": id, "aria-pressed": String(id === cur), title: t.full || t.name }, el("span", { class: "ltpl-th" }), el("span", { text: t.name }));
      button.firstChild.style.aspectRatio = W + " / " + H;
      button.firstChild.append(svg);
      return button;
    }), el("button", { type: "button", class: "ltpl-b ltpl-custom", "data-custom": "", "aria-pressed": "true", "aria-disabled": "true",
      title: "Panel diatur manual. Pilih template untuk mengatur ulang." }, el("span", { class: "ltpl-th", innerHTML: icon("brush") }), el("span", { text: "Khusus" })));
    els.ltpl.lastChild.hidden = Boolean(LAYOUTS[cur]);
    els.ltpl.lastChild.firstChild.style.aspectRatio = W + " / " + H;
  };
  let tplFmt = "";
  const trackCtl = new Map();
  const syncPaneOrderBtns = () => {
    const L = clip.crop.layout, busy = trackCtl.size > 0;
    const multi = L && L.panes && L.panes.length > 1;
    if (els.lpanedown) { els.lpanedown.hidden = !multi; els.lpanedown.disabled = busy || !multi || activePane <= 0; }
    if (els.lpaneup) { els.lpaneup.hidden = !multi; els.lpaneup.disabled = busy || !multi || activePane >= L.panes.length - 1; }
  };
  const drawLayUi = () => {
    const L = clip.crop.layout;
    if (activePane >= L.panes.length) activePane = Math.max(0, L.panes.length - 1);
    if (els.laddpane) els.laddpane.disabled = L.panes.length >= 4;
    if (tplFmt !== fmt) { tplFmt = fmt; drawTpl(); }
    else {
      els.ltpl.querySelectorAll("[data-t]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === L.template)));
      els.ltpl.lastChild.hidden = Boolean(LAYOUTS[L.template]);
    }
    els.lpick.style.aspectRatio = String(srcAspect);
    lNodes.forEach((node, i) => {
      const p = L.panes[i];
      node.hidden = !p;
      if (!p) return;
      node.style.left = p.src.x * 100 + "%";
      node.style.top = p.src.y * 100 + "%";
      node.style.width = p.src.w * 100 + "%";
      node.style.height = p.src.h * 100 + "%";
    });
    els.lfaces.hidden = L.template !== "duo_face";
    els.lfmt.hidden = new Set(lastFormats).size < 2;
    for (const [seg, v] of [[els.lbg, L.bg], [els.lmo, L.motion]]) seg.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === v)));
    els.lcolor.hidden = L.bg !== "color";
    els.lcolor.value = L.color;
    els.lbc.value = L.border_color;
    for (const [key, input, out] of [["gap", els.lgap, els.lgapv], ["radius", els.lrad, els.lradv], ["border", els.lbor, els.lborv]]) {
      input.value = L[key];
      out.textContent = L[key] + "px";
    }
    els.lbc.disabled = !L.border;
    const divs = fmt === "9:16" ? stackDividers(L.panes) : [];
    els.lratiowrap.hidden = divs.length !== 1;
    if (divs.length === 1) {
      els.lratio.value = divs[0].at;
      els.lratiov.textContent = "Atas " + Math.round(divs[0].at * 100) + "% · Bawah " + Math.round((1 - divs[0].at) * 100) + "%";
    }
    drawDst();
    drawTrackUi();
    drawPick();
    drawCanvasBar();
  };
  ctx.on(els.lratio, "input", () => {
    const divs = stackDividers(clip.crop.layout.panes);
    if (divs.length !== 1) return;
    setLay({ template: "custom", panes: resizeStack(clip.crop.layout.panes, divs[0], Number(els.lratio.value)) }, false);
  });
  ctx.on(els.lratio, "change", () => saveCrop());
  const setLay = (change, persist = true) => {
    clip.crop = { ...clip.crop, layout: { ...clip.crop.layout, ...change } };
    if (persist) saveCrop();
    drawLayUi();
    paint();
  };
  // Re-place dst for the current format and gap; known templates only (presets saved from custom ids keep their dst).
  const reDst = (L, gap) => {
    if (!LAYOUTS[L.template]) return L.panes;
    const [W, H] = outSize(fmt), dst = layDst(L.template, gap, W, H);
    return L.panes.map((p, i) => ({ ...p, dst: dst[i] || p.dst }));
  };
  ctx.on(els.ltpl, "click", (event) => {
    const b = event.target.closest("[data-t]");
    if (!b) return;
    const [W, H] = outSize(fmt);
    clip.crop = { ...clip.crop, mode: "layout", layout: layFrom(b.dataset.t, W, H) };
    saveCrop();
    drawLayUi();
    paint();
  });
  const segVal = (key) => (event) => { const b = event.target.closest("[data-v]"); if (b) setLay({ [key]: b.dataset.v }); };
  ctx.on(els.lbg, "click", segVal("bg"));
  ctx.on(els.lmo, "click", segVal("motion"));
  ctx.on(els.lcolor, "input", () => setLay({ color: els.lcolor.value }));
  ctx.on(els.lbc, "input", () => setLay({ border_color: els.lbc.value }));
  ctx.on(els.lgap, "input", () => { const gap = Number(els.lgap.value); setLay({ gap, panes: reDst(clip.crop.layout, gap) }); });
  ctx.on(els.lrad, "input", () => setLay({ radius: Number(els.lrad.value) }));
  ctx.on(els.lbor, "input", () => setLay({ border: Number(els.lbor.value) }));
  const setPaneSrc = (i, src, persist) => setLay({ panes: clip.crop.layout.panes.map((p, k) => {
    if (k !== i) return p;
    const { track, ...rest } = p;
    return { ...rest, src };
  }) }, persist);
  let lDrag = null;
  ctx.on(els.lpick, "pointerdown", (event) => {
    const node = event.target.closest("[data-l]");
    if (!node || event.button !== 0) return;
    event.preventDefault();
    node.focus({ preventScroll: true });
    els.lpick.setPointerCapture(event.pointerId);
    const i = Number(node.dataset.l), box = els.lpick.getBoundingClientRect();
    lDrag = { i, dir: event.target.dataset.fh || "", cx: event.clientX, cy: event.clientY, bw: box.width, bh: box.height, start: { ...clip.crop.layout.panes[i].src }, moved: false };
    lGrid.show(true);
  });
  rafMove(ctx, els.lpick, (event) => {
    if (!lDrag) return;
    const d = lDrag, dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh, s = d.start;
    const rect = d.dir
      ? boxResize(s, d.dir, dx, dy, 0, d.bw, d.bh, event.altKey, lGrid, lclamp)
      : snapRect(lclamp({ ...s, x: s.x + dx, y: s.y + dy }), "move", d.bw, d.bh, event.altKey, lGrid);
    if (!rect) return;
    d.moved = true;
    setPaneSrc(d.i, rect, false);
  });
  const endLDrag = () => {
    if (!lDrag) return;
    const moved = lDrag.moved;
    lDrag = null;
    lGrid.show(false);
    if (moved) saveCrop();
  };
  ctx.on(els.lpick, "pointerup", endLDrag);
  ctx.on(els.lpick, "pointercancel", endLDrag);
  ctx.on(els.lpick, "lostpointercapture", endLDrag);
  ctx.on(els.lpick, "keydown", (event) => {
    const node = event.target.closest("[data-l]");
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!node || !step) return;
    event.preventDefault();
    const i = Number(node.dataset.l), s = clip.crop.layout.panes[i].src, n = 0.01;
    setPaneSrc(i, lclamp(event.shiftKey
      ? { ...s, w: Math.min(s.w + step[0] * n, 1 - s.x), h: Math.min(s.h + step[1] * n, 1 - s.y) }
      : { ...s, x: s.x + step[0] * n, y: s.y + step[1] * n }), true);
  });
  ctx.on(els.lfaces, "click", async () => {
    els.lfaces.disabled = true;
    try {
      const { faces = [] } = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/faces", { method: "POST" });
      if (!ctx.alive) return;
      if (!faces.length) { say(els.msg, false, "Tidak ada wajah ditemukan di klip ini."); return; }
      setLay({ panes: clip.crop.layout.panes.map((p, i) => faces[i] ? { ...p, src: lclamp(faces[i]) } : p) });
      say(els.msg, true, faces.length + (faces.length === 1 ? " face" : " faces") + " placed.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    finally { if (ctx.alive) els.lfaces.disabled = false; }
  });
  // Pane boxes on the preview (output dst): drag to move, 8 handles resize; circles stay round in output px.
  // Any edit turns the layout "custom" so format/gap changes no longer re-place it.
  const dstNodes = [0, 1, 2, 3].map((i) => {
    const node = el("div", { class: "sp-rect lay-box", "data-d": String(i), tabIndex: 0, "aria-label": "Panel " + "ABCD"[i] + " pada hasil. Panah memindah, Shift dan panah mengubah ukuran." },
      el("span", { text: "ABCD"[i] }), ...fhNodes());
    node.style.setProperty("--c", LCOL[i]);
    return node;
  });
  els.ldst.append(...dstNodes);
  // Drawn box: circle panes render as the centred square of their dst.
  const shownDst = (p) => {
    const d = p.dst;
    if (p.shape !== "circle") return { x: d.x, y: d.y, w: d.w, h: d.h };
    const [W, H] = outWH, side = Math.min(d.w * W, d.h * H);
    return { x: d.x + (d.w - side / W) / 2, y: d.y + (d.h - side / H) / 2, w: side / W, h: side / H };
  };
  const drawDst = () => {
    const L = clip.crop.layout;
    els.ldst.hidden = clip.crop.mode !== "layout";
    if (els.ldst.hidden) return;
    dstNodes.forEach((node, i) => {
      const p = L.panes[i];
      node.hidden = !p;
      if (!p) return;
      const b = shownDst(p);
      node.style.left = b.x * 100 + "%";
      node.style.top = b.y * 100 + "%";
      node.style.width = b.w * 100 + "%";
      node.style.height = b.h * 100 + "%";
      node.classList.toggle("round", p.shape === "circle");
      node.classList.toggle("picked", i === activePane);
    });
    syncPaneOrderBtns();
  };
  const setPaneDst = (i, dst, persist) => setLay({ template: "custom", panes: clip.crop.layout.panes.map((p, k) => k === i ? { ...p, dst } : p) }, persist);
  const addLayoutPane = () => {
    const L = clip.crop.layout;
    if (L.panes.length >= 4) return;
    const idx = L.panes.length, off = (idx % 3) * 0.06;
    const nextPane = { src: lclamp({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), dst: lclamp({ x: 0.25 + off, y: 0.25 + off, w: 0.4, h: 0.35 }), shape: "rect", label: "ABCD"[idx] };
    activePane = idx;
    els.ldst.classList.remove("nosel");
    setLay({ template: "custom", panes: [...L.panes, nextPane] });
  };
  const removeLayoutPane = (idx) => {
    const L = clip.crop.layout;
    if (L.panes.length <= 1) return;
    const nextPanes = L.panes.filter((_, k) => k !== idx).map((p, k) => ({ ...p, label: "ABCD"[k] }));
    activePane = Math.max(0, Math.min(idx, nextPanes.length - 1));
    setLay({ template: "custom", panes: nextPanes });
  };
  const moveLayoutPane = (idx, dir) => {
    const L = clip.crop.layout;
    const target = idx + dir;
    if (trackCtl.size > 0 || target < 0 || target >= L.panes.length) return;
    const nextPanes = [...L.panes];
    [nextPanes[idx], nextPanes[target]] = [nextPanes[target], nextPanes[idx]];
    const labeled = nextPanes.map((p, k) => ({ ...p, label: "ABCD"[k] }));
    activePane = target;
    els.ldst.classList.remove("nosel");
    setLay({ template: "custom", panes: labeled });
  };
  if (els.laddpane) ctx.on(els.laddpane, "click", addLayoutPane);
  if (els.lpanedown) ctx.on(els.lpanedown, "click", () => moveLayoutPane(activePane, -1));
  if (els.lpaneup) ctx.on(els.lpaneup, "click", () => moveLayoutPane(activePane, 1));
  if (els.layoutCustomize) ctx.on(els.layoutCustomize, "click", () => $("#tb-crop", r)?.click());
  const drawDividers = () => {};
  let dDrag = null;
  ctx.on(els.ldst, "pointerdown", (event) => {
    const node = event.target.closest("[data-d]");
    if (!node || event.button !== 0 || !frameW) return;
    event.preventDefault();
    event.stopPropagation();
    if (!video.paused) video.pause();
    const i = Number(node.dataset.d), p = clip.crop.layout.panes[i];
    if (i !== activePane) { activePane = i; drawDst(); drawCanvasBar(); }
    els.ldst.classList.remove("nosel");
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    const dir = event.target.dataset.fh || "";
    const panMode = paneDragTarget === "src" || (!dir && event.altKey);
    dDrag = { id: event.pointerId, node, i, dir, panMode, cx: event.clientX, cy: event.clientY, bw: frameW, bh: frameH,
      start: panMode ? { ...p.src } : shownDst(p), k: (!panMode && p.shape === "circle") ? outWH[1] / outWH[0] : 0, moved: false };
    frameGrid.show(true);
  });
  rafMove(ctx, els.ldst, (event) => {
    const d = dDrag;
    if (!d || event.pointerId !== d.id) return;
    const dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh, s = d.start;
    if (!d.moved && Math.abs(dx * d.bw) < 2 && Math.abs(dy * d.bh) < 2) return;
    if (d.panMode) {
      d.moved = true;
      const next = d.dir
        ? boxResize(s, d.dir, dx * s.w, dy * s.h, 0, d.bw, d.bh, true, frameGrid, lclamp)
        : lclamp({ ...s, x: s.x - dx * s.w, y: s.y - dy * s.h });
      if (next) setPaneSrc(d.i, next, false);
      return;
    }
    const rect = d.dir
      ? boxResize(s, d.dir, dx, dy, d.k, d.bw, d.bh, event.altKey, frameGrid, lclamp)
      : snapRect(lclamp({ ...s, x: s.x + dx, y: s.y + dy }), "move", d.bw, d.bh, event.altKey, frameGrid);
    if (!rect) return;
    d.moved = true;
    setPaneDst(d.i, rect, false);
  });
  const endDDrag = (event) => {
    const d = dDrag;
    if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
    dDrag = null;
    if (d.node.hasPointerCapture(d.id)) d.node.releasePointerCapture(d.id);
    frameGrid.show(false);
    if (d.moved) saveCrop();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.ldst, type, endDDrag);

  // Split preview direct editing (drag Panel A/B to pan video, drag middle bar for ratio)
  const spHitA = el("div", { class: "split-hit", "data-sp": "a", tabIndex: 0 }, el("span", { text: "A · Geser isi" }));
  const spHitB = el("div", { class: "split-hit", "data-sp": "b", tabIndex: 0 }, el("span", { text: "B · Geser isi" }));
  const spDivBar = el("div", { class: "split-div", "data-sp": "div", tabIndex: 0, "aria-label": "Geser batas rasio panel" }, el("i", { "aria-hidden": "true" }));
  els.spdst.append(spHitA, spHitB, spDivBar);
  syncSplitOverlay = () => {
    const live = splitLive() && panelGeo.length === 2;
    els.spdst.hidden = !live;
    if (!live) return;
    const sp = clip.crop.split;
    for (const p of panelGeo) {
      const node = p.key === "a" ? spHitA : spHitB;
      node.style.top = p.top * 100 + "%";
      node.style.height = p.h * 100 + "%";
    }
    spDivBar.style.top = (sp.swap ? 1 - sp.ratio : sp.ratio) * 100 + "%";
  };
  let spBoxDrag = null;
  ctx.on(els.spdst, "pointerdown", (event) => {
    const node = event.target.closest("[data-sp]");
    if (!node || event.button !== 0 || !frameH || !splitLive()) return;
    event.preventDefault(); event.stopPropagation();
    if (!video.paused) video.pause();
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    const kind = node.dataset.sp;
    if (kind === "div") spDivBar.classList.add("dragging");
    spBoxDrag = { id: event.pointerId, node, kind, cx: event.clientX, cy: event.clientY, start: kind === "div" ? clip.crop.split.ratio : { ...clip.crop.split[kind] }, moved: false };
    frameGrid.show(true);
  });
  rafMove(ctx, els.spdst, (event) => {
    const d = spBoxDrag;
    if (!d || event.pointerId !== d.id) return;
    if (d.kind === "div") {
      const fr = els.frame.getBoundingClientRect();
      let pos = (event.clientY - fr.top) / Math.max(1, fr.height);
      let ratio = clip.crop.split.swap ? 1 - pos : pos;
      ratio = Math.max(0.2, Math.min(0.8, ratio));
      if (!event.altKey && Math.abs(ratio - 0.5) < 0.015) ratio = 0.5;
      ratio = r3(ratio);
      d.moved = true;
      clip.crop.split = { ...clip.crop.split, ratio };
      const next = relock();
      clip.crop = { ...clip.crop, split: { ...clip.crop.split, ...next } };
      splitDirty = true;
      drawSplitUi();
      paint();
      return;
    }
    const dx = (event.clientX - d.cx) / Math.max(1, frameW), dy = (event.clientY - d.cy) / Math.max(1, frameH);
    if (!d.moved && Math.abs(dx * frameW) < 2 && Math.abs(dy * frameH) < 2) return;
    d.moved = true;
    const s = d.start;
    clip.crop.split = { ...clip.crop.split, [d.kind]: fitRect({ ...s, x: s.x - dx * s.w, y: s.y - dy * s.h }, d.kind, false) };
    splitDirty = true;
    drawSplitUi();
    paint();
  });
  const endSpBox = (event) => {
    const d = spBoxDrag;
    if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
    spBoxDrag = null;
    spDivBar.classList.remove("dragging");
    if (d.node.hasPointerCapture(d.id)) d.node.releasePointerCapture(d.id);
    frameGrid.show(false);
    if (d.moved) saveCrop();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.spdst, type, endSpBox);

  // Free crop direct preview editing (move & 8-handle resize right on Edit canvas)
  const frBox = el("div", { class: "sp-rect free-box", "data-fr": "box", tabIndex: 0 }, el("span", { text: "Area Crop" }), ...fhNodes());
  els.frdst.append(frBox);
  syncFreeOverlay = () => {
    const live = effectiveMode() === "free" && frameW > 0 && frameH > 0;
    els.frdst.hidden = !live;
    if (!live) return;
    const f = freeGeom();
    Object.assign(frBox.style, { left: (f.left + f.cl) + "px", top: (f.top + f.ct) + "px", width: f.fw + "px", height: f.fh + "px" });
  };
  let frBoxDrag = null;
  ctx.on(els.frdst, "pointerdown", (event) => {
    if (event.button !== 0 || !event.target.closest("[data-fr]") || effectiveMode() !== "free" || !frameW) return;
    event.preventDefault(); event.stopPropagation();
    if (!video.paused) video.pause();
    frBox.focus({ preventScroll: true });
    frBox.setPointerCapture(event.pointerId);
    frBoxDrag = { id: event.pointerId, dir: event.target.dataset.fh || "", cx: event.clientX, cy: event.clientY, start: { ...clip.crop.rect }, f: freeGeom(), moved: false };
    frameGrid.show(true);
  });
  rafMove(ctx, els.frdst, (event) => {
    const d = frBoxDrag;
    if (!d || event.pointerId !== d.id) return;
    const s = d.start, dx = (event.clientX - d.cx) / Math.max(1, d.f.fw) * s.w, dy = (event.clientY - d.cy) / Math.max(1, d.f.fh) * s.h;
    if (!d.moved && Math.abs(event.clientX - d.cx) < 2 && Math.abs(event.clientY - d.cy) < 2) return;
    const rect = d.dir
      ? boxResize(s, d.dir, dx, dy, freeAspect ? fNorm() : 0, Math.max(1, d.f.fw), Math.max(1, d.f.fh), event.altKey, frameGrid, clampFree)
      : clampFree({ ...s, x: s.x - dx, y: s.y - dy });
    if (!rect) return;
    d.moved = true;
    setFree(rect, false);
  });
  const endFrBox = (event) => {
    const d = frBoxDrag;
    if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
    frBoxDrag = null;
    if (frBox.hasPointerCapture(d.id)) frBox.releasePointerCapture(d.id);
    frameGrid.show(false);
    if (d.moved) saveCrop();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.frdst, type, endFrBox);

  // Unified contextual canvas toolbar (docked between Edit & Output or draggable floating)
  const cbTr = (t) => (typeof window.tr === "function" ? window.tr(t) : t);
  const cbBtn = (text, opts = {}, onClick = null) => {
    const b = el("button", { type: "button", class: "btn small", text: cbTr(text), ...opts });
    if (onClick) b.addEventListener("click", onClick);
    return b;
  };
  clampCanvasBar = () => {
    const bar = els.canvasBar;
    if (!bar || bar.hidden) return;
    if (!cbPos) {
      bar.classList.remove("floating");
      bar.style.left = ""; bar.style.top = "";
      return;
    }
    bar.classList.add("floating");
    const sw = els.screen.clientWidth, sh = els.screen.clientHeight;
    if (!sw || !sh) return;
    const bw = bar.offsetWidth || 108, bh = bar.offsetHeight || 160;
    const bottomPad = document.fullscreenElement === els.screen ? 72 : 8;
    const minX = 8, minY = 8, maxX = Math.max(minX, sw - bw - 8), maxY = Math.max(minY, sh - bh - bottomPad);
    bar.style.left = Math.round(minX + cbPos.fx * (maxX - minX)) + "px";
    bar.style.top = Math.round(minY + cbPos.fy * (maxY - minY)) + "px";
  };
  const dockCanvasBar = () => {
    cbPos = null;
    store.set("clipx.canvasBarFloat", "");
    clampCanvasBar();
    layout();
  };
  drawCanvasBar = () => {
    const bar = els.canvasBar;
    if (!bar) return;
    const mode = clip.crop.mode, eff = effectiveMode();
    const dockBtn = el("button", { type: "button", class: "cb-dock", "data-cb-dock": "", title: cbTr("Tempelkan kembali ke tengah"), "aria-label": cbTr("Tempelkan kembali ke tengah"), text: "Dock" });
    dockBtn.addEventListener("click", (e) => { e.stopPropagation(); dockCanvasBar(); });
    const grip = el("div", { class: "cb-grip", "data-cb-grip": "", title: cbTr("Geser panel") }, el("span", { class: "cb-dots", "aria-hidden": "true" }), dockBtn);
    grip.addEventListener("dblclick", (e) => { e.stopPropagation(); if (cbPos) dockCanvasBar(); });
    const items = [grip];
    if (mode === "layout") {
      const L = clip.crop.layout, p = L.panes[activePane] || L.panes[0];
      items.push(el("div", { class: "cb-row" }, ...L.panes.map((_, i) => cbBtn("ABCD"[i], { "aria-pressed": String(i === activePane) }, () => { activePane = i; els.ldst.classList.remove("nosel"); drawDst(); drawCanvasBar(); }))));
      items.push(el("span", { class: "cb-sep" }));
      items.push(cbBtn("Geser Box", { "aria-pressed": String(paneDragTarget === "dst") }, () => { paneDragTarget = "dst"; drawCanvasBar(); }));
      items.push(cbBtn("Isi Video", { "aria-pressed": String(paneDragTarget === "src") }, () => { paneDragTarget = "src"; drawCanvasBar(); }));
      if (p) {
        items.push(el("span", { class: "cb-sep" }));
        items.push(cbBtn(p.shape === "circle" ? "Bentuk: Bulat" : "Bentuk: Kotak", { "aria-pressed": String(p.shape === "circle") }, () =>
          setLay({ template: "custom", panes: L.panes.map((x, k) => k === activePane ? { ...x, shape: x.shape === "circle" ? "rect" : "circle" } : x) })));
        if (p.shape !== "circle") {
          items.push(cbBtn(p.fit === "contain" ? "Contain" : "Cover", { "aria-pressed": String(p.fit === "contain") }, () =>
            setLay({ panes: L.panes.map((x, k) => k === activePane ? { ...x, fit: x.fit === "contain" ? "cover" : "contain" } : x) })));
        }
      }
      if (L.panes.length > 1) {
        items.push(el("span", { class: "cb-sep" }));
        items.push(el("span", { class: "cb-stat", text: cbTr("Urutan") + " " + (activePane + 1) + "/" + L.panes.length, title: cbTr("Urutan lapisan panel (1 = paling belakang)") }));
        items.push(el("div", { class: "cb-row" },
          cbBtn("↓", { disabled: trackCtl.size > 0 || activePane <= 0, title: cbTr("Pindah panel aktif ke belakang panel lain"), "aria-label": cbTr("Ke belakang") }, () => moveLayoutPane(activePane, -1)),
          cbBtn("↑", { disabled: trackCtl.size > 0 || activePane >= L.panes.length - 1, title: cbTr("Pindah panel aktif ke depan panel lain"), "aria-label": cbTr("Ke depan") }, () => moveLayoutPane(activePane, 1))));
      }
      if (L.panes.length < 4 || L.panes.length > 1) {
        items.push(el("span", { class: "cb-sep" }));
        if (L.panes.length < 4) items.push(cbBtn("+ Panel", {}, addLayoutPane));
        if (L.panes.length > 1) items.push(cbBtn("Hapus", { class: "btn ghost small danger", disabled: trackCtl.size > 0 }, () => removeLayoutPane(activePane)));
      }
    } else if (eff === "split") {
      const sp = clip.crop.split;
      items.push(el("span", { class: "cb-stat", text: Math.round(sp.ratio * 100) + "/" + Math.round((1 - sp.ratio) * 100) }));
      items.push(cbBtn("Tukar Atas/Bawah", { "aria-pressed": String(sp.swap) }, () => setSplit({ swap: !clip.crop.split.swap })));
      items.push(cbBtn("Reset", { class: "btn ghost small" }, () => els.spreset.click()));
    } else if (eff === "free") {
      const sel = el("select", { class: "cb-sel", "aria-label": "Rasio" },
        ...[ ["", "Bebas"], ["9:16", "9:16"], ["1:1", "1:1"], ["4:5", "4:5"], ["16:9", "16:9"] ].map(([v, l]) => el("option", { value: v, text: cbTr(l) })));
      sel.value = els.fpreset.value || "";
      sel.addEventListener("change", () => { els.fpreset.value = sel.value; els.fpreset.dispatchEvent(new Event("change")); });
      items.push(el("span", { class: "cb-stat", text: cbTr("Area Crop") }), sel, cbBtn("Reset", { class: "btn ghost small" }, () => els.freset.click()));
    } else if (eff === "transform") {
      const tf = clip.crop.transform;
      items.push(el("span", { class: "cb-stat", text: Math.round(tf.scale * 100) + "%" }));
      items.push(el("div", { class: "cb-row" },
        cbBtn("-", { "aria-label": "Perkecil" }, () => setTf({ scale: Math.max(0.2, Math.round((tf.scale - 0.1) * 100) / 100) })),
        cbBtn("+", { "aria-label": "Perbesar" }, () => setTf({ scale: Math.min(4, Math.round((tf.scale + 0.1) * 100) / 100) }))));
      items.push(el("span", { class: "cb-sep" }));
      items.push(cbBtn(tf.bg === "black" ? "Latar Hitam" : "Latar Buram", {}, () => setTf({ bg: tf.bg === "black" ? "blur" : "black" })));
      items.push(cbBtn("Reset", { class: "btn ghost small" }, () => tfReset.click()));
    } else {
      const st = currentCrop();
      items.push(el("span", { class: "cb-stat", text: st.scale.toFixed(1) + "x" }));
      items.push(el("div", { class: "cb-row" },
        cbBtn("-", { "aria-label": "Perkecil" }, () => { video.pause(); editCropState({ ...st, scale: Math.max(1, Math.round((st.scale - 0.1) * 100) / 100) }); }),
        cbBtn("+", { "aria-label": "Perbesar" }, () => { video.pause(); editCropState({ ...st, scale: Math.min(4, Math.round((st.scale + 0.1) * 100) / 100) }); })));
      items.push(el("span", { class: "cb-sep" }));
      items.push(cbBtn("+ Titik Gerak", {}, () => els.kfadd.click()));
      items.push(cbBtn("Reset", { class: "btn ghost small" }, () => resetCrop.click()));
    }
    const wasHidden = bar.hidden;
    bar.hidden = items.length <= 1;
    bar.replaceChildren(...items);
    clampCanvasBar();
    if (wasHidden !== bar.hidden) layout();
  };
  if (els.canvasBar) {
    ctx.on(els.canvasBar, "pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest("button, select, input, a")) return;
      event.preventDefault(); event.stopPropagation();
      els.canvasBar.setPointerCapture(event.pointerId);
      cbDrag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, rect: els.canvasBar.getBoundingClientRect(), scr: els.screen.getBoundingClientRect(), moved: false };
    });
    rafMove(ctx, els.canvasBar, (event) => {
      const d = cbDrag;
      if (!d || event.pointerId !== d.id) return;
      const dx = event.clientX - d.startX, dy = event.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      const wasDocked = !cbPos;
      d.moved = true;
      const sw = d.scr.width, sh = d.scr.height, bw = d.rect.width, bh = d.rect.height;
      const bottomPad = document.fullscreenElement === els.screen ? 72 : 8;
      const minX = 8, minY = 8, maxX = Math.max(minX, sw - bw - 8), maxY = Math.max(minY, sh - bh - bottomPad);
      const x = Math.max(minX, Math.min(maxX, d.rect.left - d.scr.left + dx));
      const y = Math.max(minY, Math.min(maxY, d.rect.top - d.scr.top + dy));
      cbPos = { fx: maxX > minX ? (x - minX) / (maxX - minX) : 0, fy: maxY > minY ? (y - minY) / (maxY - minY) : 0 };
      clampCanvasBar();
      if (wasDocked) layout();
    });
    const endCbDrag = (event) => {
      const d = cbDrag;
      if (!d || (event.pointerId !== undefined && event.pointerId !== d.id)) return;
      cbDrag = null;
      if (els.canvasBar.hasPointerCapture(d.id)) els.canvasBar.releasePointerCapture(d.id);
      if (d.moved && cbPos) store.set("clipx.canvasBarFloat", JSON.stringify(cbPos));
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.canvasBar, type, endCbDrag);
  }

  // Smooth mouse-wheel zoom directly on Edit preview across all modes
  const wheelSave = debouncer(260);
  ctx.defer(() => wheelSave.cancel());
  ctx.on(els.frame, "wheel", (event) => {
    if (!frameW || event.target.closest(".cap, .hook, .wm, [data-ov]")) return;
    const mode = clip.crop.mode, eff = effectiveMode();
    event.preventDefault();
    const factor = event.deltaY > 0 ? 1.07 : 1 / 1.07;
    if (mode === "layout") {
      const box = event.target.closest("[data-d]");
      const idx = box ? Number(box.dataset.d) : activePane;
      const pane = clip.crop.layout.panes[idx];
      if (!pane) return;
      if (idx !== activePane) { activePane = idx; drawDst(); drawCanvasBar(); }
      const s = pane.src, cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      let nw = Math.max(0.08, Math.min(1, s.w * factor)), nh = Math.max(0.08, Math.min(1, s.h * factor));
      const next = lclamp({ x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh });
      setPaneSrc(idx, next, false);
      wheelSave.call("wcrop", () => saveCrop());
    } else if (eff === "split") {
      const hit = event.target.closest("[data-sp]");
      const key = hit && (hit.dataset.sp === "a" || hit.dataset.sp === "b") ? hit.dataset.sp : "a";
      const s = clip.crop.split[key], cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      const locked = els.splock.checked;
      let nw = Math.max(0.08, Math.min(1, s.w * factor)), nh = locked ? nw / normAspect(key) : Math.max(0.08, Math.min(1, s.h * factor));
      const next = fitRect({ x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh }, key, locked);
      clip.crop.split = { ...clip.crop.split, [key]: next };
      splitDirty = true; drawSplitUi(); paint();
      wheelSave.call("wcrop", () => saveCrop());
    } else if (eff === "free") {
      const s = clip.crop.rect, cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      let nw = Math.max(0.08, Math.min(1, s.w * factor)), nh = freeAspect ? nw / fNorm() : Math.max(0.08, Math.min(1, s.h * factor));
      const next = freeAspect ? shapeFree({ x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh }, fNorm()) : clampFree({ x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh });
      setFree(next, false);
      wheelSave.call("wcrop", () => saveCrop());
    } else if (eff === "transform") {
      const z = Math.max(0.2, Math.min(4, Math.round(clip.crop.transform.scale / factor * 100) / 100));
      setTf({ scale: z }, false); fillTf();
      wheelSave.call("wcrop", () => saveCrop());
    } else {
      const st = currentCrop(), z = Math.max(1, Math.min(4, Math.round(st.scale / factor * 100) / 100));
      editCropState({ ...st, scale: z }, false);
      wheelSave.call("wcrop", () => { saveCrop("clip:crop:rectangle"); drawCropHint(); });
    }
  }, { passive: false });
  ctx.on(els.ldst, "keydown", (event) => {
    const node = event.target.closest("[data-d]");
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!node || !step) return;
    event.preventDefault();
    event.stopPropagation();
    const i = Number(node.dataset.d), p = clip.crop.layout.panes[i], s = shownDst(p), n = 0.01;
    const k = p.shape === "circle" ? outWH[1] / outWH[0] : 0;
    let next;
    if (event.shiftKey) {
      const w = Math.min(s.w + (step[0] || (k ? step[1] * k : 0)) * n, 1 - s.x);
      next = { ...s, w, h: k ? w / k : Math.min(s.h + step[1] * n, 1 - s.y) };
      if (k && next.y + next.h > 1) return;
    } else next = { ...s, x: s.x + step[0] * n, y: s.y + step[1] * n };
    setPaneDst(i, lclamp(next), true);
  });

  // Face track per pane: locks onto target in pane's src box at current frame, tracks across full frame.
  let trackSig = "";
  const buildTrackRows = (L) => L.panes.map((p, i) => {
    const busy = trackCtl.has(i), n = p.track ? p.track.keys.length : 0;
    const tag = el("b", { class: "ltrack-l", text: "ABCD"[i] });
    tag.style.setProperty("--c", LCOL[i]);
    return el("div", { class: "ltrack-row" }, tag,
      el("span", { class: "hint ltrack-s", text: busy ? "Melacak..." : n ? "Terkunci \u00B7 " + n + " frame" : "Belum dikunci" }),
      busy
        ? el("button", { class: "btn small", type: "button", text: "Batal", "data-tcancel": String(i), "aria-label": "Batalkan pelacakan panel " + "ABCD"[i] })
        : el("button", { class: "btn small", type: "button", "data-ttrack": String(i), text: n ? "Lacak ulang" : "Kunci & lacak", "aria-label": "Lacak wajah di panel " + "ABCD"[i] }),
      n && !busy ? el("button", { class: "btn ghost small", type: "button", text: "Lepas", "data-tclear": String(i), "aria-label": "Hapus pelacakan panel " + "ABCD"[i] }) : "");
  });
  const drawTrackUi = () => {
    const L = clip.crop.layout;
    const sig = clip.crop.mode + ":" + L.panes.map((p, i) => (trackCtl.has(i) ? "b" : "") + (p.track ? p.track.keys.length : 0)).join(",");
    if (sig === trackSig) return;
    trackSig = sig;
    els.ltrack.replaceChildren(...buildTrackRows(L));
    if (els.ltrackQuick) els.ltrackQuick.replaceChildren(...buildTrackRows(L));
    if (els.ltrackQuickWrap) els.ltrackQuickWrap.hidden = clip.crop.mode !== "layout" || !L.panes.length;
  };
  const onTrackClick = async (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    if ("tcancel" in b.dataset) { const ctl = trackCtl.get(Number(b.dataset.tcancel)); if (ctl) ctl.abort(); return; }
    if ("tclear" in b.dataset) {
      const i = Number(b.dataset.tclear);
      setLay({ panes: clip.crop.layout.panes.map((p, k) => { if (k !== i) return p; const { track, ...rest } = p; return rest; }) });
      say(els.msg, null, "Pelacakan panel " + "ABCD"[i] + " dihapus.");
      return;
    }
    if (!("ttrack" in b.dataset)) return;
    const i = Number(b.dataset.ttrack);
    if (trackCtl.has(i) || !clip.crop.layout.panes[i]) return;
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    ctx.signal.addEventListener("abort", stop, { once: true });
    trackCtl.set(i, ctl);
    drawTrackUi();
    say(els.msg, null, "Melacak wajah di panel " + "ABCD"[i] + "...");
    const refTime = Math.max(0, Math.min(len(), (Number.isFinite(video.currentTime) ? video.currentTime : clip.start) - clip.start));
    try {
      const { keys = [] } = await api("/api/projects/" + pid + "/clips/" + cid + "/track-face", { method: "POST", json: { box: clip.crop.layout.panes[i].src, ref_time: refTime }, signal: ctl.signal });
      if (!ctx.alive) return;
      if (!keys.length) { say(els.msg, false, "Tidak ada wajah di panel " + "ABCD"[i] + "."); return; }
      setLay({ panes: clip.crop.layout.panes.map((p, k) => k === i ? { ...p, track: { keys: keys.slice(0, 600) } } : p) });
      say(els.msg, true, "Panel " + "ABCD"[i] + " terkunci mengikuti target (" + Math.min(600, keys.length) + " frame).");
    } catch (error) {
      if (!ctx.alive) return;
      if (error.name === "AbortError") say(els.msg, null, "Pelacakan dibatalkan.");
      else say(els.msg, false, error.status === 429 ? "Pelacakan sibuk. Coba beberapa saat lagi." : error.status === 504 ? "Pelacakan terlalu lama. Coba klip lebih pendek." : error.message);
    } finally {
      trackCtl.delete(i);
      ctx.signal.removeEventListener("abort", stop);
      if (ctx.alive) drawTrackUi();
    }
  };
  ctx.on(els.ltrack, "click", onTrackClick);
  if (els.ltrackQuick) ctx.on(els.ltrackQuick, "click", onTrackClick);
  const bindPresets = (listEl, saveBtn, endpoint, field, readValue, applyValue) => {
    let items = [];
    const draw = () => {
      listEl.replaceChildren(...(items.length ? items.map((p) => el("div", { class: "lpreset" },
        el("button", { type: "button", class: "btn ghost small lp-name", text: p.name, title: "Terapkan " + p.name, "data-apply": p.id }),
        el("button", { type: "button", class: "ibtn", title: "Hapus preset", "aria-label": "Hapus preset " + p.name, "data-del": p.id, innerHTML: icon("trash") })))
        : [el("span", { class: "hint", text: "Belum ada preset." })]));
    };
    const load = async () => {
      try { items = (await ctx.api(endpoint)).presets || []; }
      catch (error) { if (!ctx.alive) return; listEl.replaceChildren(el("span", { class: "hint", text: "Presets: " + error.message })); return; }
      if (ctx.alive) draw();
    };
    ctx.on(listEl, "click", async (event) => {
      const apply = event.target.closest("[data-apply]"), del = event.target.closest("[data-del]");
      if (apply) {
        const p = items.find((item) => item.id === apply.dataset.apply);
        if (p) applyValue(p[field]);
      } else if (del && await ask({ title: "Hapus preset", text: "Hapus preset ini?", ok: "Hapus", danger: true }) && ctx.alive) {
        try { await ctx.api(endpoint + "/" + encodeURIComponent(del.dataset.del), { method: "DELETE" }); if (ctx.alive) load(); }
        catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
      }
    });
    ctx.on(saveBtn, "click", async () => {
      const name = (await ask({ title: "Nama preset", input: true, ok: "Simpan" }) || "").trim().slice(0, 40);
      if (!name) return;
      try {
        await ctx.api(endpoint, { method: "POST", json: { name, [field]: readValue() } });
        if (ctx.alive) { say(els.msg, true, "Preset tersimpan."); load(); }
      } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    });
    load();
  };
  bindPresets(els.lpresets, els.lsave, "/api/layout-presets", "layout", () => clip.crop.layout, (raw) => {
    const L = layoutOf(raw);
    clip.crop = { ...clip.crop, mode: "layout", layout: { ...L, panes: reDst(L, L.gap) } };
    saveCrop(); drawCropHint(); paint();
  });
  bindPresets(els.sppresets, els.spsave, "/api/split-presets", "split", () => clip.crop.split, (raw) => {
    clip.crop = { ...clip.crop, mode: "split", split: splitOf(raw) };
    splitDirty = true; saveCrop(); drawCropHint(); paint();
  });
  ctx.on(els.czoom, "input", () => {
    video.pause();
    editCropState({ ...currentCrop(), scale: Number(els.czoom.value) });
  });
  ctx.on(els.cy, "input", () => {
    video.pause();
    editCropState({ ...currentCrop(), y: Number(els.cy.value) });
  });
  const upsertKf = (x) => editCropState({ ...currentCrop(), x });
  ctx.on(els.cx, "input", () => { video.pause(); upsertKf(Number(els.cx.value)); });
  ctx.on(els.kfadd, "click", () => { video.pause(); editCropState({ ...currentCrop() }, true, "clip:crop:add"); });
  ctx.on(els.kfdel, "click", () => {
    selectedKf = cropKeyIndex(clip.crop.keyframes, rel());
    if (selectedKf < 0) return;
    const frames = clip.crop.keyframes.filter((_, k) => k !== selectedKf);
    clip.crop = { ...clip.crop, keyframes: frames };
    selectedKf = -1;
    saveCrop("clip:crop:remove");
    drawCropHint();
    paint();
  });
  ctx.on(els.timeline, "click", (event) => {
    if (keyDragged) { keyDragged = false; return; }
    const node = event.target.closest(".kf");
    if (!node) return;
    selectedKf = Number(node.dataset.k);
    seekTo(clip.crop.keyframes[selectedKf][0]);
    drawTimeline();
  });
  let keyDrag = null, keyDragged = false;
  ctx.on(els.timeline, "pointerdown", (event) => {
    const node = event.target.closest(".kf");
    if (!node || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); video.pause(); keyDragged = false;
    selectedKf = Number(node.dataset.k);
    els.timeline.querySelectorAll(".kf").forEach((n) => n.setAttribute("aria-pressed", String(n === node)));
    const key = clip.crop.keyframes[selectedKf];
    seekTo(key[0]);
    els.timeline.setPointerCapture(event.pointerId);
    keyDrag = { id: event.pointerId, key, x: event.clientX, t: key[0], node, start: clip.crop.keyframes.filter((k) => k !== key) };
  });
  rafMove(ctx, els.timeline, (event) => {
    const d = keyDrag;
    if (!d || event.pointerId !== d.id || Math.abs(event.clientX - d.x) < 3 && !keyDragged) return;
    keyDragged = true;
    const at = Math.max(0, Math.min(len(), tAt(event.clientX) - clip.start));
    const proposed = Math.round(at * 1000) / 1000;
    if (d.start.some(([t]) => Math.abs(t - proposed) < .015)) return;
    d.key[0] = proposed;
    cropRevision++;
    clip.crop.keyframes.sort((a, b) => a[0] - b[0]); selectedKf = clip.crop.keyframes.indexOf(d.key);
    d.node.style.left = pctAt(clip.start + proposed) + "%";
    seekTo(proposed);
  });
  const endKeyDrag = (event) => {
    const d = keyDrag;
    if (!d || event.pointerId !== d.id) return;
    keyDrag = null;
    if (els.timeline.hasPointerCapture(d.id)) els.timeline.releasePointerCapture(d.id);
    if (keyDragged) saveCrop("clip:crop:time");
    drawTimeline();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.timeline, type, endKeyDrag);
  ctx.on(els.timeline, "keydown", (event) => {
    const node = event.target.closest(".kf");
    if (!node || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const key = clip.crop.keyframes[Number(node.dataset.k)], t = Math.max(0, Math.min(len(), Math.round((key[0] + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? .5 : .05)) * 1000) / 1000));
    if (clip.crop.keyframes.some((k) => k !== key && Math.abs(k[0] - t) < .015)) return;
    key[0] = t; clip.crop.keyframes.sort((a, b) => a[0] - b[0]); selectedKf = clip.crop.keyframes.indexOf(key);
    saveCrop("clip:crop:time"); seekTo(t); drawTimeline();
  });
  // Pointer on the frame: caption body = move (style.x / position), caption corner = resize (style.size), else crop pan.
  const capRange = (v) => Math.max(0.05, Math.min(0.95, Math.round(v * 1000) / 1000));
  const centerGuide = el("div", { class: "canvas-center-guide", hidden: true, "aria-hidden": "true" });
  els.frame.append(centerGuide);
  // Deselect: a click on nothing (or Esc) hides pane boxes' handles until a box is clicked or focused again.
  const pickers = [els.ldst, els.spick, els.fpick, els.lpick];
  const clearPick = () => {
    selectPreview("");
    pickers.forEach((node) => node.classList.add("nosel"));
    if (document.activeElement && document.activeElement.closest(".lay-dst, .sp-pick")) document.activeElement.blur();
  };
  ctx.on(r, "focusin", (event) => { const box = event.target.closest(".sp-rect"); if (box) box.parentNode.classList.remove("nosel"); });
  const missPick = (event) => { if (event.button === 0 && !event.shiftKey && !event.target.closest(".sp-rect, .cap, .hook, .wm, .wm-box, .fs-bar, .tf-box, .canvas-bar, .split-hit, .split-div, .free-box, [data-ov]") && !(event.target === video && effectiveMode() === "transform")) clearPick(); };
  for (const node of [els.screen, els.spick, els.fpick, els.lpick]) ctx.on(node, "pointerdown", missPick);
  ctx.on(els.frame, "pointerdown", (event) => {
    if (event.button !== 0) return;
    if (event.target.closest(".hook")) {
      if (!video.paused) video.pause();
      event.preventDefault();
      els.frame.setPointerCapture(event.pointerId);
      dragging = { kind: "hook", cy: event.clientY, cx: event.clientX, y: hookStyle().y, hh: els.hook.offsetHeight / 2 / frameH };
      frameGrid.show(true);
      return;
    }
    const onCap = event.target.closest(".cap");
    if (onCap) {
      if (!video.paused) video.pause();
      event.preventDefault();
      els.frame.setPointerCapture(event.pointerId);
      const s = style();
      dragging = event.target === capHandle
        ? { kind: "size", cy: event.clientY, cx: event.clientX, size: s.size }
        : { kind: "cap", cx: event.clientX, cy: event.clientY, x: s.x ?? 0.5, y: s.position, hw: els.cap.offsetWidth / 2 / frameW, hh: els.cap.offsetHeight / 2 / frameH };
      if (dragging.kind === "cap") frameGrid.show(true);
      return;
    }
    if (!els.frame.classList.contains("drag")) return;
    if (!video.paused) video.pause();
    els.frame.setPointerCapture(event.pointerId);
    const state = { ...currentCrop() };
    dragging = { kind: "crop", cx: event.clientX, cy: event.clientY, ...state, moved: false };
  });
  rafMove(ctx, els.frame, (event) => {
    if (!dragging) return;
    const dx = event.clientX - dragging.cx, dy = event.clientY - dragging.cy;
    if (dragging.kind === "hook") {
      const center = canvasPosition(dragging.y, dy, frameH, event.altKey || !snapOn);
      let y = center.value;
      const sy = snapAxis([y - dragging.hh, y, y + dragging.hh], frameH, event.altKey);
      if (!center.snapped) y += sy.d;
      centerGuide.hidden = !center.snapped;
      frameGrid.mark(-1, sy.hit);
      y = Math.max(0, Math.min(1, Math.round(y * 1000) / 1000));
      dragging.change = { y };
      els.hook.style.top = y * 100 + "%";
      $("[data-hv=y]", r).textContent = Math.round(y * 100) + "%";
      return;
    }
    if (dragging.kind === "cap") {
      const d = dragging;
      const center = canvasPosition(d.y, dy, frameH, event.altKey || !snapOn);
      let x = d.x + dx / frameW, y = center.value;
      const sx = snapAxis([x - d.hw, x, x + d.hw], frameW, event.altKey);
      const sy = snapAxis([y - d.hh, y, y + d.hh], frameH, event.altKey);
      x += sx.d; if (!center.snapped) y += sy.d;
      centerGuide.hidden = !center.snapped;
      frameGrid.mark(sx.hit, sy.hit);
      const change = { x: capRange(x), position: capRange(y) };
      dragging.change = change;
      els.cap.style.left = change.x * 100 + "%";
      els.cap.style.top = change.position * 100 + "%";
      $("[data-v=x]", r).textContent = Math.round(change.x * 100) + "%";
      $("[data-v=position]", r).textContent = Math.round(change.position * 100) + "%";
      return;
    }
    if (dragging.kind === "size") {
      // Up or right grows; 1 preview px = 1920/frameH output px of font size.
      const size = Math.max(30, Math.min(200, Math.round(dragging.size + ((dx - dy) / 2) * (1920 / frameH))));
      dragging.change = { size };
      els.cap.style.fontSize = size * (frameH / 1920) * fontScale(style().font) + "px";
      $("[data-v=size]", r).textContent = String(size);
      return;
    }
    if (!dragging.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    dragging.moved = true;
    if (clip.crop.mode === "blur") {
      const [W, H] = outSize(fmt), sw = src.width || 1920, sh = src.height || 1080, base = Math.min(W / sw, H / sh) * dragging.scale;
      const w = Math.ceil(sw * base / 2) * 2 / W, h = Math.ceil(sh * base / 2) * 2 / H;
      const nx = Math.abs(1 - w) > 0.001 ? dragging.x + (dx / frameW) / (1 - w) : 0.5;
      const ny = Math.abs(1 - h) > 0.001 ? dragging.y + (dy / frameH) / (1 - h) : 0.5;
      editCropState({ x: nx, y: ny, scale: dragging.scale }, false);
      return;
    }
    const g = geom(dragging.scale);
    editCropState({ x: dragging.x - dx / (g.SW * g.k), y: g.SH > g.H ? dragging.y - dy / ((g.SH - g.H) * g.k) : .5, scale: dragging.scale }, false);
  });
  const endDrag = () => {
    if (!dragging) return;
    const done = dragging;
    dragging = null;
    centerGuide.hidden = true;
    frameGrid.show(false);
    if (done.kind === "hook") {
      if (done.change) { setHook(done.change, "Posisi Hook tersimpan untuk project ini."); fillHook(); }
      return;
    }
    if (done.kind === "cap" || done.kind === "size") {
      if (done.change) setStyle(done.change);
      fillStyle();
      return;
    }
    if (!done.moved) return;
    saveCrop("clip:crop:rectangle"); drawCropHint(); paint();
  };
  ctx.on(els.frame, "pointerup", endDrag);
  ctx.on(els.frame, "pointercancel", endDrag);
  ctx.on(els.frame, "lostpointercapture", endDrag);
  ctx.on(els.frame, "keydown", (event) => {
    if (!els.frame.classList.contains("drag")) return;
    const ystep = { ArrowUp: -0.02, ArrowDown: 0.02 }[event.key];
    if (ystep) {
      event.preventDefault();
      if (!els.cy.disabled) editCropState({ ...currentCrop(), y: currentCrop().y + ystep * (event.shiftKey ? 5 : 1) });
      return;
    }
    const step = { ArrowLeft: -0.01, ArrowRight: 0.01 }[event.key];
    if (!step || els.cx.disabled) return;
    event.preventDefault();
    upsertKf(currentCrop().x + step * (event.shiftKey ? 5 : 1));
  });
  let trackJob = null, trackRevision = 0;
  ctx.on(els.track, "click", async () => {
    els.track.disabled = true;
    try {
      await save.flush();
      trackRevision = cropRevision;
      trackJob = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/track");
      say(els.msg, null, "Melacak wajah...");
    } catch (error) {
      els.track.disabled = false;
      if (ctx.alive) say(els.msg, false, error.message);
    }
  });

  scrubAll(ctx, r, {
    size: { unit: "px" }, outline: { unit: "px" }, shadow: { unit: "px" }, wsize: { unit: "x" }, czoom: { unit: "x" }, tzoom: { unit: "x" },
    lgap: { unit: "px" }, lrad: { unit: "px" }, lbor: { unit: "px" }, duration: { unit: "s" }, ovsize: { unit: "px" }, ovvol: { unit: "%", scale: 100 },
  });
  document.body.append(els.wedit);
  ctx.defer(() => els.wedit.remove());
  // timing tab
  const fillTiming = () => {
    els.tstart.value = clock(clip.start, true);
    els.tend.value = clock(clip.end, true);
    els.tlen.textContent = "Length " + outLen().toFixed(1) + "s" + (clip.timeline ? " (timeline, " + clip.timeline.segments.length + " segmen)" : clip.cuts.length ? " (" + len().toFixed(1) + "s before cuts)" : "");
    els.ttitle.value = clip.title || "";
    drawTitleHint();
  };
  const setTimes = (start, end) => {
    const max = src.duration || Infinity;
    start = Math.max(0, Math.round(start * 10) / 10);
    end = Math.min(max, Math.round(end * 10) / 10);
    if (!(end - start >= 1)) { say(els.msg, false, "Clip must be at least 1 second."); fillTiming(); return; }
    let tlNext = null;
    if (clip.timeline) {
      // Speakers/breaks keep any source time; only segments and audio clips follow the clip bounds.
      const fit = (x) => ({ ...x, src_start: Math.max(x.src_start, start), src_end: Math.min(x.src_end, end) });
      tlNext = { ...structuredClone(clip.timeline), segments: clip.timeline.segments.map(fit).filter((x) => x.src_end - x.src_start >= 0.1),
        audio: clip.timeline.audio.map(fit).filter((x) => x.src_end - x.src_start >= 0.1) };
      try { if (!tlNext.segments.length) throw new Error("Rentang baru tidak berisi segmen timeline. Pilih awal dan akhir yang mencakup salah satu segmen."); tlNext = TL.validate(tlNext, start, end); }
      catch (error) { say(els.msg, false, error.message); fillTiming(); return; }
    }
    clip.start = start;
    clip.end = end;
    const body = { start, end };
    if (tlNext) { clip.timeline = tlNext; body.timeline = tlNext; tlSeg = tlAud = -1; }
    const trimmed = clip.cuts.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b - a >= 0.1);
    if (JSON.stringify(trimmed) !== JSON.stringify(clip.cuts)) { clip.cuts = trimmed; body.cuts = trimmed; }
    const fit = ovFit(clip.overlays, outLen());
    if (JSON.stringify(fit) !== JSON.stringify(clip.overlays)) { clip.overlays = fit; body.overlays = fit; }
    clip.splits = clip.splits.filter((p) => p >= start + .1 && p <= end - .1 && !trimmed.some(([a, b]) => p > a && p < b));
    body.splits = clip.splits;
    selSeg = null; selCut = -1;
    patchClip(body);
    fillTiming();
    drawSub();
    useWords();
    rebuildEvents();
    drawWords();
    fillWord();
    drawTimeline();
    fillOv();
    placed = "";
    reloadMedia();
    seekTo(0);
  };
  ctx.on(r, "click", (event) => {
    const button = event.target.closest("[data-nudge]");
    if (!button) return;
    const [edge, delta] = button.dataset.nudge.split(":");
    if (edge === "start") setTimes(clip.start + Number(delta), clip.end);
    else setTimes(clip.start, clip.end + Number(delta));
  });
  const timeInput = (input, edge) => ctx.on(input, "change", () => {
    const value = parseTime(input.value);
    if (!Number.isFinite(value)) { say(els.msg, false, "Pakai m:ss.s atau detik."); fillTiming(); return; }
    if (edge === "start") setTimes(value, clip.end); else setTimes(clip.start, value);
  });
  timeInput(els.tstart, "start");
  timeInput(els.tend, "end");
  ctx.on(els.ttitle, "input", () => {
    clip.title = els.ttitle.value;
    drawTitleHint();
    els.title.textContent = root.studio ? project.name : clip.title || "Tanpa judul";
    patchClip({ title: clip.title });
  });

  // footer
  const doSave = async () => {
    say(els.msg, null, "Saving...");
    const brand = flushBrandEditors();
    await save.flush();
    await brand;
    await save.flush();
    if (ctx.alive && els.msg.className === "msg") say(els.msg, true, "Saved.");
  };
  const doDup = async () => {
    if (els.dup) els.dup.disabled = true;
    try {
      await save.flush();
      const copy = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/duplicate", { method: "POST" });
      location.hash = "#/p/" + pid + "/edit/" + copy.id;
    } catch (error) {
      if (ctx.alive) { if (els.dup) els.dup.disabled = false; say(els.msg, false, error.message); }
    }
  };
  ctx.on(els.render, "click", async () => {
    els.render.disabled = true;
    try {
      // Commit inline text/timing before opening the modal can move focus and enqueue another save.
      document.activeElement?.blur();
      if (wordsSaveError) saveWords();
      const brand = flushBrandEditors();
      await save.flush();
      await brand;
      await save.flush();
      if (wordsSaveError) throw wordsSaveError;
      video.pause();
      if (await exportDialog(ctx, { pid, project, clipIds: [cid], formats: [fmt], lang: els.lang.value || project.language || "" }) && ctx.alive)
        say(els.msg, null, "Mengekspor " + fmt + ". Progres ada di Proses pada bar atas.");
    } catch (error) {
      if (ctx.alive) say(els.msg, false, error.message);
    } finally {
      if (ctx.alive) els.render.disabled = false;
    }
  });
  ctx.defer(Jobs.on(async (job) => {
    if (job.project_id !== pid || !["done", "error", "cancelled"].includes(job.status)) return;
    if (job.kind === "render" && job.status === "done") say(els.msg, true, "Render finished. Find it on the project page.");
    if (translateJob && job.id === translateJob.id) {
      const lang = translateJob.lang;
      translateJob = null;
      if (job.status !== "done") { say(els.msg, false, job.error || "Translation stopped."); return; }
      try {
        const fresh = await ctx.api("/api/projects/" + pid);
        if (!ctx.alive) return;
        project.languages = fresh.languages;
        if (![...els.lang.options].some((o) => o.value === lang)) els.lang.append(el("option", { value: lang, text: lang }));
        els.lang.value = lang;
        drawLang();
         say(els.msg, true, "Takarir selesai diterjemahkan.");
        els.lang.dispatchEvent(new Event("change"));
      } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
      return;
    }
    if (trackJob && job.id === trackJob.id) {
      trackJob = null;
      els.track.disabled = false;
      if (job.status !== "done") { say(els.msg, false, job.error || "Pelacakan berhenti."); return; }
      try {
        await save.flush();
        const fresh = await ctx.api("/api/projects/" + pid);
        if (!ctx.alive) return;
        if (cropRevision !== trackRevision) {
          await ctx.api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: { crop: clip.crop } });
          say(els.msg, null, "Kept manual crop edits made during tracking."); return;
        }
        const next = fresh.clips.find((item) => item.id === cid);
        if (next && next.crop) clip.crop = { mode: "manual", keyframes: [], zoom: 1, y: 0.5, ...next.crop, split: splitOf(next.crop.split), rect: rectOf(next.crop.rect), layout: layoutOf(next.crop.layout) };
        say(els.msg, true, clip.crop.keyframes.length ? "Pelacakan wajah siap. Seret untuk mengatur." : "Wajah tidak ditemukan. Latar buram dipakai.");
        selectedKf = -1;
        resetHist();
        drawCropHint();
        paint();
      } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    }
  }));

  fillStyle();
  fillTiming();
  fillHook();
  drawCropHint();
  drawGuides();
  drawBrandNote();
  loadMark();
  syncBrandEditors(true);
  layout();
  fillOv();
  loadMedia();
  const resetPanes = () => {
    for (const k of Object.keys(PANE)) { paneSize[k] = setPane(k, PANE[k][1]); store.set("clipx.pane." + k, ""); }
    popPos = null; popSize = null;
    els.wedit.style.width = ""; els.wedit.style.height = "";
    if (!els.wedit.hidden) placeWordPop();
    say(els.msg, null, "Ukuran panel diatur ulang.");
  };
  const saveKbd = els.saveNow?.querySelector("kbd");
  if (saveKbd) saveKbd.textContent = shortcutText("save");
  const drawAnchor = () => { els.captionAnchor.textContent = clip.caption_anchor?.derived && !("position" in (project.style || {})) && !("position" in (clip.style || {})) ? "Posisi caption otomatis" : "Posisi caption mengikuti pengaturanmu"; };
  drawAnchor();
  let templates = [];
  const applySelected = el("button", { class: "btn small", type: "button", text: "Terapkan Layout ke Semua Klip Terpilih", disabled: true });
  els.layoutTemplates.after(applySelected);
  ctx.on(applySelected, "click", async () => {
    if (!clip.crop.template || !root.studio) return;
    applySelected.disabled = true;
    try {
      const queued = await root.studio.applySelectedLayout(clip.crop.template, els.detectFaces.checked);
      if (ctx.alive) say(els.layoutmsg, true, queued ? "Layout sedang diterapkan. Progres ada di Proses." : "Layout diterapkan ke klip terpilih.");
    } catch (error) { if (ctx.alive) say(els.layoutmsg, false, templateError(error)); }
    finally { if (ctx.alive) applySelected.disabled = !clip.crop.template; }
  });
  const drawTemplates = () => {
    applySelected.disabled = !clip.crop.template || !root.studio;
    templateTiles(els.layoutTemplates, templates, clip.crop.template, async (id) => {
    els.layoutTemplates.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    say(els.layoutmsg, null, els.detectFaces.checked ? "Mencari wajah dan menyusun gambar..." : "Menerapkan layout...");
    try {
      await doSave();
      if (failedSaves.size || !await flushBrandEditors()) throw new Error("Edit belum tersimpan. Simpan ulang sebelum menerapkan template.");
      const data = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/template", { method: "POST", json: { id, detect_faces: els.detectFaces.checked } });
      if (!ctx.alive) return;
      const next = data.clip;
      Object.assign(clip, next);
      clip.caption_anchor = next.caption_anchor || data.caption_anchor;
      clip.crop = { mode: "blur", zoom: 1, y: .5, keyframes: [], ...clip.crop };
      clip.crop.split = splitOf(clip.crop.split); clip.crop.rect = rectOf(clip.crop.rect); clip.crop.transform = transformOf(clip.crop.transform); clip.crop.layout = layoutOf(clip.crop.layout);
      activePane = 0; paneDragTarget = "dst"; els.ldst.classList.remove("nosel");
      cropRevision++; record("clip:crop:template"); applySelected.disabled = false;
      drawCropHint(); layout(); shownEvent = -2; paint(); drawAnchor();
      say(els.layoutmsg, true, "Layout diterapkan ke klip ini.");
    } catch (error) { if (ctx.alive) say(els.layoutmsg, false, templateError(error)); }
    finally { if (ctx.alive) drawTemplates(); }
    });
  };
  ctx.api("/api/layout-templates").then((data) => { if (ctx.alive) { templates = data.templates; drawTemplates(); } }).catch((error) => { if (ctx.alive) say(els.layoutmsg, false, templateError(error)); });
  applySelected.disabled = !clip.crop.template || !root.studio;
  Header.cmds = { save: doSave, dup: doDup, snap: toggleSnap, fit: fitTl, panes: resetPanes };
  Object.assign(Header.cmds, root.studio?.projectCommands);
  root.flush = async () => {
    document.activeElement?.blur();
    if (wordsSaveError) saveWords();
    await doSave();
    if (wordsSaveError) throw wordsSaveError;
    if (failedSaves.size || !await flushBrandEditors()) throw new Error("Edit belum tersimpan. Simpan ulang sebelum pindah klip.");
  };
  Header.draw();
  Header.check("snap", snapOn);
  await loadWords();
  const activeFill = Jobs.forProject(pid);
  if (activeFill?.kind === "fill-subtitles") { fillJob = activeFill.id; fillLock(true); }
  resetHist();
  if (root.studio) {
    const previous = root.studio.clipState.get(cid);
    if (previous) {
      if (previous.json === snapshot()) {
        past.push(...previous.past.slice(-histMax()));
        future.push(...previous.future.slice(-histMax()));
        drawHist();
      }
      showGroup(previous.group);
      if (video.readyState && Number.isFinite(previous.time)) video.currentTime = previous.time;
    }
    ctx.defer(() => root.studio.clipState.set(cid, { json: snapshot(), past: [...past], future: [...future], fmt, lang: els.lang.value, group: inspectorGroup, time: video.currentTime }));
  }
};

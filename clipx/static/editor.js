"use strict";
// Editor: source preview cropped to the output format, live DOM captions, style / words / crop / timing.

const WORD_CHUNK = 300;

function chunkWords(words, maxWords) {
  const chunks = [];
  let current = [];
  for (const word of words) {
    if (current.length && (current.length >= maxWords || word.s - current[current.length - 1].e > 0.7 || word.e - current[0].s > 2.6)) {
      chunks.push(current);
      current = [];
    }
    current.push(word);
  }
  if (current.length) chunks.push(current);
  return chunks;
}

// Mirrors captions.caption_events: one event per spoken word, times relative to the clip.
function captionEvents(words, start, end, maxWords) {
  const length = end - start;
  const local = [];
  for (const word of words) {
    if (word.e <= start || word.s >= end || !String(word.w).trim()) continue;
    const s = Math.max(0, word.s - start);
    local.push({ s, e: Math.max(s + 0.05, Math.min(length, word.e - start)), w: String(word.w).trim(), i: word.i });
  }
  local.sort((a, b) => a.s - b.s);
  const events = [];
  let previous = 0;
  for (const chunk of chunkWords(local, maxWords)) {
    chunk.forEach((word, index) => {
      const s = Math.max(word.s, previous);
      const e = Math.min(index + 1 < chunk.length ? chunk[index + 1].s : word.e + 0.22, length);
      if (e <= s) return;
      events.push({ s, e, chunk, index });
      previous = e;
    });
  }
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
      ["t", 760, 158, 40, "For You", { a: "middle", b: 1 }], ["u", 715, 182, 805], ["i", 1010, 146, 54, "search"],
      ["c", 990, 900, 46], ["c", 990, 948, 16, { fill: "#fff" }], ["t", 990, 958, 30, "+", { a: "middle", b: 1, fill: "#000" }],
      ...guideAct(1060, "heart", "2.8M"), ...guideAct(1200, "comment", "2.8M"), ...guideAct(1340, "bookmark", "2.8M"), ...guideAct(1480, "share", "2.8M"),
      ["c", 990, 1690, 44, { fill: "rgba(30,30,30,.85)" }], ["c", 990, 1690, 15, { fill: "rgba(255,255,255,.6)" }],
      ["t", 40, 1590, 40, "Your name", { b: 1 }], ["t", 40, 1650, 34, "Here are some descriptions about videos"],
      ["t", 40, 1708, 32, "See original", { b: 1 }]],
  },
  shorts: {
    name: "YouTube Shorts",
    zones: [[0, 0, 1080, 210], [920, 930, 160, 870], [0, 1580, 1080, 340]],
    items: [...STATUS, ["i", 925, 150, 54, "search"], ["i", 1020, 150, 54, "more"],
      ...guideAct(1000, "like", "2.8M"), ...guideAct(1140, "like", "Dislike", { r: 180 }), ...guideAct(1280, "comment", "2.8M"),
      ...guideAct(1420, "share", "2.8M"), ...guideAct(1560, "remix", "2.8M"), ["r", 955, 1690, 70, 70, 14],
      ["c", 72, 1652, 34], ["t", 122, 1664, 36, "@Your name", { b: 1 }], ["t", 40, 1740, 34, "Here are some descriptions about videos"]],
  },
  reels: {
    name: "Instagram Reels",
    zones: [[0, 0, 1080, 210], [920, 1030, 160, 740], [0, 1550, 1080, 370]],
    items: [...STATUS, ["i", 60, 150, 54, "search"], ["i", 1020, 150, 56, "camera"],
      ...guideAct(1100, "heart", "2.8M"), ...guideAct(1240, "comment", "2.8M"), ...guideAct(1380, "send", "2.8M"),
      ["i", 990, 1530, 72, "dots"], ["r", 955, 1620, 70, 70, 14],
      ["c", 72, 1612, 34], ["t", 122, 1624, 36, "@Your name", { b: 1 }], ["t", 40, 1700, 34, "Here are some descriptions about videos"],
      ["i", 58, 1770, 40, "note"], ["t", 92, 1782, 32, "Music name"]],
  },
};
// v10 frame templates. dst(a) gets the output aspect W/H and returns boxes relative to the output frame;
// tall (< 1) and wide/square variants. float panes sit on top and take no gap.
const lrect = (x, y, w, h) => ({ x, y, w, h });
const LAYOUTS = {
  stack3: { name: "Stack 3", gap: 12, src: [lrect(0, 0, 1 / 3, 1), lrect(1 / 3, 0, 1 / 3, 1), lrect(2 / 3, 0, 1 / 3, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, 1 / 3), lrect(0, 1 / 3, 1, 1 / 3), lrect(0, 2 / 3, 1, 1 / 3)] : [lrect(0, 0, 1 / 3, 1), lrect(1 / 3, 0, 1 / 3, 1), lrect(2 / 3, 0, 1 / 3, 1)] },
  grid4: { name: "Grid 4", gap: 8, src: [lrect(0, 0, .5, .5), lrect(.5, 0, .5, .5), lrect(0, .5, .5, .5), lrect(.5, .5, .5, .5)],
    dst: () => [lrect(0, 0, .5, .5), lrect(.5, 0, .5, .5), lrect(0, .5, .5, .5), lrect(.5, .5, .5, .5)] },
  sidebyside_broll: { name: "B-roll", full: "Duo + B-roll", gap: 8, src: [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1), lrect(0, 0, 1, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, .5, .45), lrect(.5, 0, .5, .45), lrect(0, .45, 1, .55)] : [lrect(0, 0, .4, .5), lrect(0, .5, .4, .5), lrect(.4, 0, .6, 1)] },
  pip: { name: "PiP", full: "Picture in picture", radius: 24, border: 4, float: [1], src: [lrect(0, 0, 1, 1), lrect(.7, 0, .3, .3)],
    dst: (a) => { const w = a < 1 ? .42 : .3, h = w * a * 9 / 16; return [lrect(0, 0, 1, 1), lrect(1 - w - .04, .04 * a, w, h)]; } },
  cam_bubble: { name: "Bubble", full: "Cam bubble", border: 6, float: [1], circle: [1], src: [lrect(0, 0, 1, 1), lrect(.7, 0, .3, .5)],
    dst: (a) => { const w = a < 1 ? .34 : .2; return [lrect(0, 0, 1, 1), lrect(.05, .05 * a, w, w * a)]; } },
  framed_card: { name: "Card", full: "Framed card", bg: "blur", radius: 40, src: [lrect(0, 0, 1, 1)],
    dst: (a) => [a < 1 ? lrect(.06, .28, .88, .44) : lrect(.12, .08, .76, .84)] },
  letterbox_title: { name: "Letterbox", full: "Letterbox title", bg: "black", src: [lrect(0, 0, 1, 1)],
    dst: (a) => [a < 1 ? lrect(0, .3, 1, .4) : lrect(0, .14, 1, .72)] },
  split_gap: { name: "Cards", full: "Split cards", bg: "color", gap: 24, radius: 28, src: [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, .5), lrect(0, .5, 1, .5)] : [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)] },
  kenburns: { name: "Ken Burns", motion: "zoom_in", src: [lrect(0, 0, 1, 1)], dst: () => [lrect(0, 0, 1, 1)] },
  duo_face: { name: "Duo faces", gap: 6, src: [lrect(.05, .1, .4, .8), lrect(.55, .1, .4, .8)],
    dst: (a) => a < 1 ? [lrect(0, 0, 1, .5), lrect(0, .5, 1, .5)] : [lrect(0, 0, .5, 1), lrect(.5, 0, .5, 1)] },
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
    template: id, bg: t.bg || "blur", color: "#101014", gap, radius: t.radius || 0, border: t.border || 0, border_color: "#ffffff", motion: t.motion || "none",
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


VIEWS.editor = async (root, ctx, { pid, cid }) => {
  const { els } = root;
  const r = root.root;
  const save = debouncer(400);
  ctx.defer(() => save.flush());
  let project, clip, words = [], events = [], raf = 0;  let fmt = (lastFormats[0] && CONFIG.formats.includes(lastFormats[0])) ? lastFormats[0] : (CONFIG.formats[0] || "9:16");
  let frameW = 0, frameH = 0, shownEvent = -2, shownWord = -1, selectedKf = -1, dragging = null, wordSel = null;
  els.back.href = "#/p/" + pid;
  Header.use(ctx, { mid: els.hmid, acts: els.hacts });

  try {
    [project] = await Promise.all([ctx.api("/api/projects/" + pid), configReady]);
  } catch (error) {
    if (ctx.alive) say(els.msg, false, error.message);
    return;
  }
  if (!ctx.alive) return;
  clip = project.clips.find((item) => item.id === cid);
  if (!clip) { say(els.msg, false, "Clip not found."); return; }
  clip.crop = { mode: "blur", keyframes: [], zoom: 1, y: 0.5, ...(clip.crop || {}) };
  clip.crop.zoom = Number(clip.crop.zoom) || 1;
  clip.crop.y = Number.isFinite(clip.crop.y) ? clip.crop.y : 0.5;
  clip.crop.keyframes = [...(clip.crop.keyframes || [])].sort((a, b) => a[0] - b[0]);
  const SPLIT_DEFAULT = { ratio: 0.35, swap: false, a: { x: 0.70, y: 0, w: 0.30, h: 0.30 }, b: { x: 0.25, y: 0, w: 0.50, h: 1.0 } };
  const splitOf = (v) => structuredClone({ ...SPLIT_DEFAULT, ...(v && typeof v === "object" ? v : {}) });
  clip.crop.split = splitOf(clip.crop.split);
  const RECT_DEFAULT = { x: 0.25, y: 0, w: 0.5, h: 1 };
  const rectOf = (v) => {
    const ok = v && ["x", "y", "w", "h"].every((k) => Number.isFinite(v[k])) && v.x >= 0 && v.y >= 0 && v.w >= 0.05 && v.h >= 0.05 && v.x + v.w <= 1 && v.y + v.h <= 1;
    return ok ? { x: v.x, y: v.y, w: v.w, h: v.h } : { ...RECT_DEFAULT };
  };
  clip.crop.rect = rectOf(clip.crop.rect);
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
      template: String(v.template || "custom").slice(0, 40), bg: ["blur", "black", "color"].includes(v.bg) ? v.bg : "blur", color: hex(v.color, "#101014"),
      gap: num(v.gap, 80), radius: num(v.radius, 120), border: num(v.border, 20), border_color: hex(v.border_color, "#ffffff"),
      motion: ["zoom_in", "zoom_out"].includes(v.motion) ? v.motion : "none",
      panes: v.panes.map((p, i) => {
        const pane = { src: lclamp(p.src), dst: lclamp(p.dst), shape: p.shape === "circle" ? "circle" : "rect", label: String(p.label || "ABCD"[i]).slice(0, 20) };
        const track = trackOf(p.track);
        if (track) pane.track = track;
        return pane;
      }),
    };
  };
  clip.crop.layout = layoutOf(clip.crop.layout);
  clip.words = clip.words && typeof clip.words === "object" ? { ...clip.words } : {};
  let scope = clip.style && Object.keys(clip.style).length ? "clip" : "project";
  const src = project.source;
  const srcAspect = src.width && src.height ? src.width / src.height : 16 / 9;
  const len = () => clip.end - clip.start;
  const style = () => ({ ...DEFAULT_STYLE, ...(project.style || {}), ...(clip.style || {}) });
  const size = () => { const [w, h] = fmt.split(":").map(Number); return w / h; };

  // header
  els.title.textContent = clip.title || "Untitled";
  const drawSub = () => { els.sub.textContent = clock(clip.start, true) + " - " + clock(clip.end, true) + " · " + len().toFixed(1) + "s"; };
  drawSub();
  const drawPvInfo = () => { const [w, h] = outSize(fmt); els.pvinfo.textContent = w + " x " + h + " · " + fmt; };
  drawPvInfo();
  for (const name of CONFIG.formats) els.fmt.append(el("button", { type: "button", text: name, "data-f": name, "aria-pressed": String(name === fmt) }));
  const langs = project.languages.length ? project.languages : [project.language || ""];
  els.lang.replaceChildren(...langs.map((lang) => el("option", { value: lang, text: lang || "original" })));
  els.lang.value = project.language || langs[0];
  // Picking a language the project lacks starts a translate job; the Jobs handler below switches to it when done.
  let translateJob = null;
  const drawLang = langPicker(ctx, els.lang, { compact: true, project: () => project.languages.length ? project.languages : [project.language],
    onPick: (lang, own) => {
      if (own || !lang) return true;
      if (translateJob) { say(els.msg, false, "A translation is already running."); return false; }
      say(els.msg, null, "Translating captions to " + lang + "...");
      Jobs.run("/api/projects/" + pid + "/translate", { lang }).then((job) => { translateJob = { id: job.id, lang }; })
        .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); });
      return false;
    } });

  // saving
  const patchClip = (body) => save.call("clip:" + Object.keys(body).join(","), () =>
    api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: body })
      .then(() => { if (ctx.alive) say(els.msg, null, "Saved"); })
      .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); }));
  let projectPatch = {};
  const setStyle = (key, value) => {
    const change = typeof key === "string" ? { [key]: value } : key;
    if (scope === "clip") {
      clip.style = { ...(clip.style || {}), ...change };
      patchClip({ style: clip.style });
    } else {
      project.style = { ...(project.style || {}), ...change };
      Object.assign(projectPatch, change);
      save.call("pstyle", () => {
        const body = projectPatch;
        projectPatch = {};
        return api("/api/projects/" + pid, { method: "PATCH", json: { style: body } })
          .then(() => { if (ctx.alive) say(els.msg, null, "Saved"); })
          .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); });
      });
    }
    if ("max_words" in change) rebuildEvents();
    shownEvent = -2;
    paint();
  };
  const saveCrop = () => patchClip({ crop: clip.crop });

  // layout
  const video = els.video;
  const bg = els.bg;
  const frameGrid = snapGrid(els.frame);
  video.src = project.source_url;
  let placed = "";
  const layout = () => {
    const box = els.screen.getBoundingClientRect();
    const w = Math.max(0, box.width - 24), h = Math.max(0, box.height - 24), aspect = size();
    let nextW, nextH;
    if (w / h > aspect) { nextH = h; nextW = h * aspect; } else { nextW = w; nextH = w / aspect; }
    nextW = Math.floor(nextW);
    nextH = Math.floor(nextH);
    if (nextW === frameW && nextH === frameH) return;
    frameW = nextW;
    frameH = nextH;
    els.frame.style.width = frameW + "px";
    els.frame.style.height = frameH + "px";
    placed = "";
    shownEvent = -2;
    paint();
    placeMark();
    drawHook(true);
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
    if (mode === "blur") return "blur";
    if (zoom === 1 && Math.abs(srcAspect - W / H) < 0.001) return "blur";
    if (zoom === 1 && srcAspect <= W / H) return "blur";
    if (mode === "manual" && !keyframes.length) return zoom > 1 ? "center" : "blur";
    return mode;
  };
  // Contract 2: s = max(W/srcW, H/srcH) * zoom, SW/SH even-ceil; all in output px, k = preview px per output px.
  const geom = () => {
    const [W, H] = outSize(fmt);
    const sw0 = src.width || Math.round(1080 * srcAspect), sh0 = src.height || 1080;
    const s = Math.max(W / sw0, H / sh0) * clip.crop.zoom;
    return { W, H, SW: Math.ceil((sw0 * s) / 2) * 2, SH: Math.ceil((sh0 * s) / 2) * 2, k: frameW / W };
  };
  const thumbUrl = () => "/media/" + pid + "/clips/" + cid + "/thumb.jpg?s=" + clip.start;
  const useBg = (on) => {
    const url = thumbUrl();
    if (on && bg.dataset.url !== url && !deadThumbs.has(url)) {
      bg.dataset.url = url;
      bg.addEventListener("error", () => { deadThumbs.add(url); bg.hidden = true; }, { once: true, signal: ctx.signal });
      bg.src = url;
    }
    bg.hidden = !on || deadThumbs.has(url);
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
  const drawLayout = (t) => {
    if (!layOn) return;
    const L = clip.crop.layout, c = lay2d, cw = els.lcv.width, ch = els.lcv.height;
    const W = outWH[0], H = outWH[1], k = cw / W, live = video.readyState >= 2;
    const sw = video.videoWidth, sh = video.videoHeight;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, cw, ch);
    if (L.bg !== "blur") { c.fillStyle = L.bg === "black" ? "#000" : L.color; c.fillRect(0, 0, cw, ch); }
    if (L.motion !== "none") {
      const p = len() ? Math.min(1, t / len()) : 0, z = 1 + 0.12 * (L.motion === "zoom_in" ? p : 1 - p);
      c.setTransform(z, 0, 0, z, (cw * (1 - z)) / 2, (ch * (1 - z)) / 2);
    }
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
      const r = Math.min(radius, dw / 2, dh / 2);
      if (border) {
        layPath(c, circle, (dx - border) * k, (dy - border) * k, (dw + 2 * border) * k, (dh + 2 * border) * k, r ? (r + border) * k : 0);
        c.fillStyle = L.border_color;
        c.fill();
      }
      c.save();
      layPath(c, circle, dx * k, dy * k, dw * k, dh * k, r * k);
      c.clip();
      if (live) {
        const rw = ps.w * sw, rh = ps.h * sh, s = Math.max(dw / rw, dh / rh), vw = dw / s, vh = dh / s;
        c.drawImage(video, ps.x * sw + (rw - vw) / 2, ps.y * sh + (rh - vh) / 2, vw, vh, dx * k, dy * k, dw * k, dh * k);
      } else {
        c.fillStyle = "#16161a";
        c.fill();
      }
      c.restore();
    }
  };
  const hasVfc = typeof video.requestVideoFrameCallback === "function";
  const stopVfc = () => { if (vfc) video.cancelVideoFrameCallback(vfc); vfc = 0; };
  // Playing: draw once per decoded frame, not per display refresh.
  const vfcLoop = () => {
    vfc = 0;
    if (video.paused || (!panelGeo.length && !layOn)) return;
    if (layOn) drawLayout(rel()); else drawSplit();
    vfc = video.requestVideoFrameCallback(vfcLoop);
  };
  if (hasVfc) ctx.defer(stopVfc);
  // Source picker backdrop: the current video frame, so boxes are placed on the clip itself (split or free picker).
  const pick2d = els.spcan.getContext("2d");
  const free2d = els.fcan.getContext("2d");
  const lpick2d = els.lcan.getContext("2d");
  let drawBgSrc = () => {}; // set by the Background tab
  const drawPick = () => {
    drawBgSrc();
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
    video.style.visibility = on ? "hidden" : "";
    els.spa.hidden = els.spb.hidden = !on;
    if (!on) {
      panelGeo = [];
      if (hasVfc) stopVfc();
      for (const c of [els.spa, els.spb]) c.width = c.height = 0;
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
  };
  const placeVideo = (t) => {
    const mode = effectiveMode();
    if (mode === "layout") {
      const bgMode = clip.crop.layout.bg;
      const key = "layout:" + fmt + ":" + frameW + ":" + frameH + ":" + bgMode;
      if (key !== placed) {
        placed = key;
        placeSplit(false);
        video.className = "fill";
        video.style.width = video.style.height = video.style.transform = video.style.clipPath = "";
        video.style.visibility = "hidden";
        placeLayout(true);
        useBg(bgMode === "blur");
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
      return;
    }
    let key = "blur", left = 0, top = 0, g = null;
    if (mode !== "blur") {
      g = geom();
      const x = mode === "center" || !clip.crop.keyframes.length ? 0.5 : cropAt(clip.crop.keyframes, t);
      const xpx = Math.max(0, Math.min(g.SW - g.W, x * g.SW - g.W / 2));
      const ypx = (g.SH - g.H) * clip.crop.y;
      left = Math.round(-xpx * g.k * 2) / 2;
      top = Math.round(-ypx * g.k * 2) / 2;
      key = "crop:" + left + ":" + top + ":" + g.SW + ":" + g.SH;
    }
    if (key === placed) return;
    placed = key;
    video.style.clipPath = "";
    placeSplit(false);
    useBg(mode === "blur");
    if (mode === "blur") {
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
  const wmState = () => (project.branding_effective || {}).watermark || {};
  const placeMark = () => {
    const wm = wmState();
    if (!els.wm.hidden && frameW) { const [W, H] = outSize(fmt); placeWm(els.wm, frameW / W, W, H, wm); }
  };
  const loadMark = () => {
    const wm = wmState();
    els.wm.hidden = true;
    els.wm.removeAttribute("src");
    if (!wm.enabled || !wm.path) return;
    els.wm.src = wmUrl();
  };
  ctx.on(els.wm, "load", () => { els.wm.hidden = false; placeMark(); });
  ctx.on(els.wm, "error", () => { els.wm.hidden = true; });
  wmDrag(ctx, els.wm, () => { const [W, H] = outSize(fmt); return { k: frameW / W, W, H, wm: wmState() }; },
    ({ x, y }) => {
      project.branding_effective = { ...project.branding_effective, watermark: { ...wmState(), x, y } };
      placeMark();
    },
    () => {
      const { x, y } = wmState();
      saveBranding("watermark", { x, y }, "Watermark position saved for this project.");
    }, frameGrid);
  wmResize(ctx, els.wm, () => { const [W, H] = outSize(fmt); return { k: frameW / W, W, H, wm: wmState() }; },
    (change) => {
      project.branding_effective = { ...project.branding_effective, watermark: { ...wmState(), ...change } };
      placeMark();
    },
    () => {
      const { x, y, scale } = wmState();
      const r3 = (v) => Math.round(v * 1000) / 1000;
      saveBranding("watermark", { x: r3(x), y: r3(y), scale: r3(scale) }, "Watermark size saved for this project.");
    });
  let brandPatch = {};
  const saveBranding = (section, patch, note) => {
    brandPatch[section] = { ...(brandPatch[section] || {}), ...patch };
    save.call("branding", () => {
      // Built at send time from the latest override so queued edits never overwrite each other.
      const override = structuredClone(project.branding || {});
      for (const [key, fields] of Object.entries(brandPatch)) override[key] = { ...(override[key] || {}), ...fields };
      brandPatch = {};
      return api("/api/projects/" + pid + "/branding", { method: "PUT", json: override })
        .then((data) => {
          project.branding = data.override || {};
          project.branding_effective = data.effective || {};
          if (ctx.alive) say(els.msg, null, note || "Saved for this project.");
        })
        .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); });
    });
  };
  const drawBrandNote = () => {
    const b = project.branding_effective || {};
    const on = ["intro", "outro"].filter((key) => b[key] && b[key].enabled).map((key) => key[0].toUpperCase() + key.slice(1));
    els.brandnote.hidden = !on.length;
    els.brandnote.textContent = on.join(" + ") + " on";
    els.brandnote.href = "#/p/" + pid;
    els.brandnote.title = "Added at render, not shown in this preview. Change it in the project's Branding section.";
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
    els.gbtn.textContent = guide === "none" ? "Safe area" : GUIDES[guide].name;
    els.gbtn.disabled = fmt !== "9:16";
    els.gbtn.title = fmt === "9:16" ? "Preview app UI over the video" : "Safe-area guides are for 9:16 only";
  };
  const popOpen = (open) => {
    els.gpop.hidden = !open;
    els.gbtn.setAttribute("aria-expanded", String(open));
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
  let hookShown = null;
  const drawHook = (force) => {
    const s = hookStyle();
    const on = Boolean(s.enabled && clip.hook.trim() && frameH && rel() < s.duration);
    if (!force && on === hookShown) return;
    hookShown = on;
    els.hook.hidden = !on;
    if (on) paintHook(els.hook, s, clip.hook.trim(), frameH / 1920);
  };
  const setHook = (patch, note) => {
    project.branding_effective = { ...project.branding_effective, hook: { ...hookStyle(), ...patch } };
    saveBranding("hook", patch, note);
    drawHook(true);
    drawHookTrack();
  };
  const hookInputs = [...r.querySelectorAll("[data-h]")];
  fontPicker(ctx, $("[data-h=font]", r), () => hookStyle().font);
  const hookLabel = (key, v) => key === "duration" ? Number(v).toFixed(1) + "s" : key === "size" ? String(Math.round(v)) : Math.round(v * 100) + "%";
  const counts = () => {
    els.hcount.textContent = clip.hook.length + "/120";
    els.dcount.textContent = clip.description.length + "/2200";
  };
  const fillHook = () => {
    const s = hookStyle();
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
    counts();
  };
  ctx.on(els.hon, "change", () => setHook({ enabled: els.hon.checked }, els.hon.checked ? "Hook on for this project." : "Hook off for this project."));
  ctx.on(els.hshape, "click", (event) => {
    const button = event.target.closest("[data-shape]");
    if (!button) return;
    setHook({ shape: button.dataset.shape });
    fillHook();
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
  ctx.on(els.htext, "input", () => { clip.hook = els.htext.value; counts(); patchClip({ hook: clip.hook }); drawHook(true); drawHookTrack(); });
  ctx.on(els.desc, "input", () => { clip.description = els.desc.value; counts(); patchClip({ description: clip.description }); });
  ctx.on(els.dcopy, "click", async () => {
    say(els.msg, ...(await copyText(els.desc.value) ? [true, "Description copied."] : [false, "Could not copy. Select the text and press Ctrl+C."]));
  });
  const regenerate = async (field, button, input) => {
    const label = button.textContent;
    button.disabled = input.disabled = true;
    button.textContent = "Writing...";
    try {
      await save.flush();
      const next = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/hook", { method: "POST", json: { fields: [field] } });
      clip[field] = next[field] || "";
      fillHook();
      drawHook(true);
      say(els.msg, true, field === "hook" ? "New hook written." : "New description written.");
    } catch (error) {
      if (ctx.alive) say(els.msg, false, aiError(error));
    } finally {
      if (ctx.alive) { button.disabled = input.disabled = false; button.textContent = label; if (field === "hook") els.htext.value = clip.hook; else els.desc.value = clip.description; }
    }
  };
  ctx.on(els.hgen, "click", () => regenerate("hook", els.hgen, els.htext));
  ctx.on(els.dgen, "click", () => regenerate("description", els.dgen, els.desc));

  // captions
  const rebuildEvents = () => { events = captionEvents(words, clip.start, clip.end, Math.round(style().max_words)); shownEvent = -2; drawBlocks(); };
  const findEvent = (t) => {
    let lo = 0, hi = events.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].e <= t) lo = mid + 1;
      else if (events[mid].s > t) hi = mid - 1;
      else return mid;
    }
    return -1;
  };
  const capHandle = el("span", { class: "cap-size", title: "Drag to resize" });
  const drawCaption = (index) => {
    const s = style();
    const scale = frameH / 1920;
    const cap = els.cap;
    cap.style.top = s.position * 100 + "%";
    cap.style.left = (s.x ?? 0.5) * 100 + "%";
    cap.style.fontFamily = '"' + s.font + '", "Arial Black", sans-serif';
    cap.style.fontSize = s.size * scale * fontScale(s.font) + "px";
    cap.style.color = s.color;
    if (index < 0) { cap.replaceChildren(); return; }
    const event = events[index];
    const line = el("span", { class: "line" + (s.animation === "rise" ? " a-rise" : s.animation === "fade" ? " a-fade" : "") });
    event.chunk.forEach((word, k) => {
      if (s.animation === "type" && k > event.index) return;
      const o = (s.words || {})[String(word.i)] || {};
      const active = k === event.index;
      const span = el("span", { class: "w" + (active ? " on a-" + s.animation : ""), text: s.uppercase ? word.w.toUpperCase() : word.w });
      span.style.color = o.color || (active ? s.active_color : s.color);
      span.style.fontWeight = (o.bold ?? s.bold) ? "900" : "400";
      if (o.size) span.style.fontSize = o.size + "em";
      span.style.webkitTextStroke = (s.outline * scale * 2) + "px " + s.outline_color;
      span.style.textShadow = s.shadow ? (s.shadow * scale) + "px " + (s.shadow * scale) + "px 0 rgba(0,0,0,.37)" : "none";
      line.append(span);
    });
    cap.replaceChildren(line, capHandle);
  };

  // words list (chunked)
  let wordNodes = new Map();
  let clipWords = [];
  let wordLimit = WORD_CHUNK;
  const drawWords = () => {
    const s = style();
    clipWords = words.filter((word) => word.e > clip.start && word.s < clip.end);
    els.words.replaceChildren();
    wordNodes = new Map();
    if (!clipWords.length) { els.words.append(el("span", { class: "hint", text: "No words in this range. Add one at the playhead." })); return; }
    for (const word of clipWords.slice(0, wordLimit)) {
      const node = el("button", { type: "button", class: "word" + ((s.words || {})[word.i] ? " styled" : ""), "data-i": word.i, "aria-pressed": String(wordSel === word.i) },
        word.w, el("small", { text: (word.s - clip.start).toFixed(2) }));
      wordNodes.set(word.i, node);
      els.words.append(node);
    }
    if (clipWords.length > wordLimit) els.words.append(el("button", { type: "button", class: "btn small", text: "Show more (" + (clipWords.length - wordLimit) + ")", "data-more": "1" }));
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
  // Timeline. Window [ws, we] in source seconds = clip +- pad. Children are placed in % of .tl-inner, so zoom only resizes it.
  const tl = { ws: 0, we: 1, vw: 0, vh: 0, zoom: 1 };
  const tlWin = () => {
    const pad = Math.min(10, len());
    tl.ws = Math.max(0, clip.start - pad);
    tl.we = Math.min(src.duration || clip.end + pad, clip.end + pad);
    if (tl.we <= tl.ws) tl.we = tl.ws + 1;
  };
  const pctAt = (t) => ((t - tl.ws) / (tl.we - tl.ws)) * 100;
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
    for (let n = Math.ceil((tl.ws - clip.start) / step - 1e-6); clip.start + n * step <= tl.we + 1e-6; n++) {
      const t = n * step;
      const node = el("span", { class: "tl-tick", text: rulerLabel(t, step) });
      node.style.left = pctAt(clip.start + t) + "%";
      ticks.push(node);
    }
    // Minor ticks: one repeating background tile per subdivision, aligned to the clip start.
    const minor = (step * px) / (step * px >= 150 ? 10 : 5);
    const off = (((clip.start - tl.ws) * px) % minor + minor) % minor;
    els.timeline.style.backgroundSize = minor + "px 5px";
    els.timeline.style.backgroundPosition = off + "px 100%";
    els.timeline.replaceChildren(...ticks, ...kfs);
  };
  // filmstrip: one sprite of n frames over [ss, se]; each slot shows its frame centred at track height.
  let strip = null, stripUrl = "", wave = null, mediaSeq = 0;
  ctx.defer(() => { if (stripUrl) URL.revokeObjectURL(stripUrl); });
  const drawStrip = () => {
    if (!strip) { els.tstrip.replaceChildren(); return; }
    span(els.tstrip, strip.s, strip.e);
    const h = els.tstrip.clientHeight || 40;
    const fdw = (h * strip.fw) / strip.fh, slot = ((strip.e - strip.s) * pps()) / strip.n;
    if (els.tstrip.children.length !== strip.n) {
      els.tstrip.replaceChildren(...Array.from({ length: strip.n }, () => el("i")));
    }
    [...els.tstrip.children].forEach((node, k) => {
      node.style.backgroundImage = "url(" + stripUrl + ")";
      node.style.backgroundSize = fdw * strip.n + "px " + h + "px";
      node.style.backgroundPosition = (-k * fdw + (slot - fdw) / 2) + "px 0";
    });
  };
  const drawWave = () => {
    const c = els.twave;
    if (!wave || !wave.peaks.length) { c.hidden = true; return; }
    c.hidden = false;
    span(c, wave.start, wave.end);
    const w = Math.max(1, Math.min(16384, Math.round(((wave.end - wave.start) * pps())))), h = Math.max(1, c.clientHeight || 24);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext("2d"), n = wave.peaks.length;
    g.clearRect(0, 0, w, h);
    g.fillStyle = "rgba(120, 210, 255, .75)";
    for (let x = 0; x < w; x++) {
      const p = Math.max(0, Math.min(1, wave.peaks[Math.min(n - 1, Math.floor((x / w) * n))] || 0));
      const bh = Math.max(1, p * h);
      g.fillRect(x, (h - bh) / 2, 1, bh);
    }
  };
  const loadMedia = async () => {
    const seq = ++mediaSeq;
    const q = "s=" + clip.start + "&e=" + clip.end;
    let url = "";
    try {
      const res = await fetch("/media/" + pid + "/clips/" + cid + "/strip.jpg?n=12&h=72&" + q, { signal: ctx.signal });
      if (res.ok) {
        const blob = await res.blob();
        const img = new Image();
        url = URL.createObjectURL(blob);
        img.src = url;
        await img.decode();
        if (seq !== mediaSeq || !ctx.alive) { URL.revokeObjectURL(url); url = ""; return; }
        if (stripUrl) URL.revokeObjectURL(stripUrl);
        stripUrl = url;
        const ss = Number(res.headers.get("X-Strip-Start")), se = Number(res.headers.get("X-Strip-End"));
        strip = { s: Number.isFinite(ss) ? ss : tl.ws, e: Number.isFinite(se) && se > ss ? se : tl.we, n: 12, fw: img.naturalWidth / 12, fh: img.naturalHeight };
        drawStrip();
      }
    } catch {
      // decode() can reject: drop the blob unless it already became the live strip.
      if (url && url !== stripUrl) URL.revokeObjectURL(url);
    }
    try {
      const data = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/wave?n=1200&" + q);
      if (seq !== mediaSeq || !ctx.alive) return;
      wave = data && Array.isArray(data.peaks) ? data : null;
      drawWave();
    } catch {}
  };
  const mediaLater = debouncer(700);
  // Media endpoints read the saved clip, so wait for the trim PATCH first.
  const reloadMedia = () => mediaLater.call("m", async () => { await save.flush(); if (ctx.alive) loadMedia(); });
  // caption line blocks (one per chunk, the same grouping as the preview). tlSel keys a block by its first word id.
  let blocks = [];
  const tlSel = new Set();
  const markSel = () => els.ttext.querySelectorAll(".tl-blk").forEach((node) => node.classList.toggle("sel", tlSel.has((blocks[node.dataset.b] || { ids: [] }).ids[0])));
  const setSel = (keys, add = false) => { if (!add) tlSel.clear(); for (const k of keys) tlSel.add(k); markSel(); };
  const drawBlocks = () => {
    blocks = [];
    let prev = null;
    for (const ev of events) {
      if (ev.chunk === prev) continue;
      prev = ev.chunk;
      const c = ev.chunk;
      blocks.push({ s: c[0].s, e: Math.max(c[0].s + 0.05, c[c.length - 1].e), ids: c.map((w) => w.i), text: c.map((w) => w.w).join(" ") });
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
      if (b) node.classList.toggle("tiny", (b.e - b.s) * px < 28);
    });
  };
  const drawHookTrack = () => {
    const s = hookStyle();
    const on = Boolean(s.enabled && clip.hook.trim());
    const node = els.thook.firstElementChild || els.thook.appendChild(el("div", { class: "tl-blk hook-blk" }, el("span"), el("i", { class: "tl-e", "data-edge": "r", title: "Drag to change how long the hook shows" })));
    node.classList.toggle("off", !on);
    node.firstElementChild.textContent = on ? clip.hook.trim() : "Hook off";
    span(node, clip.start, clip.start + Math.min(len(), s.duration));
  };
  const drawWmTrack = () => {
    const wm = wmState();
    const on = Boolean(wm.enabled && wm.path);
    const node = els.twm.firstElementChild || els.twm.appendChild(el("div", { class: "tl-blk wm-blk" }, el("span")));
    node.classList.toggle("off", !on);
    node.firstElementChild.textContent = on ? "Watermark · whole clip" : "No watermark";
    span(node, clip.start, clip.end);
  };
  const drawTrim = (a = clip.start, b = clip.end) => {
    span(els.tclip, a, b);
    span(els.tdiml, tl.ws, a);
    span(els.tdimr, b, tl.we);
  };
  const drawTimeline = () => {
    tlWin();
    els.timeline.querySelectorAll(".kf").forEach((node) => node.remove());
    clip.crop.keyframes.forEach(([t], k) => {
      const node = el("button", { type: "button", class: "kf", "data-k": k, "aria-pressed": String(k === selectedKf), "aria-label": "Keyframe at " + clock(t, true), title: clock(t, true) });
      node.style.left = pctAt(clip.start + t) + "%";
      els.timeline.append(node);
    });
    els.kfdel.disabled = selectedKf < 0;
    els.kfcount.textContent = clip.crop.keyframes.length ? clip.crop.keyframes.length + " keyframes" : "No keyframes.";
    els.timeline.setAttribute("aria-valuemax", len().toFixed(1));
    drawRuler();
    drawTrim();
    drawBlocks();
    drawHookTrack();
    drawWmTrack();
    drawStrip();
    drawWave();
    last.ph = "";
  };
  const setZoom = (z, anchor) => {
    const sc = els.tlscroll;
    const at = tlPx() ? (sc.scrollLeft + anchor) / tlPx() : 0;
    tl.zoom = Math.max(1, Math.min(24, Math.round(z * 10) / 10));
    els.tlinner.style.width = tl.zoom * 100 + "%";
    els.tzoom.value = tl.zoom;
    sc.scrollLeft = at * tlPx() - anchor;
    tinyBlocks();
    drawRuler();
    drawStrip();
    drawWave();
  };
  ctx.on(els.tzoom, "input", () => setZoom(Number(els.tzoom.value), els.tlscroll.clientWidth / 2));
  ctx.on(els.tzin, "click", () => setZoom(tl.zoom * 1.5, els.tlscroll.clientWidth / 2));
  ctx.on(els.tzout, "click", () => setZoom(tl.zoom / 1.5, els.tlscroll.clientWidth / 2));
  const fitTl = () => {
    tlWin();
    // Zoom so the clip itself fills the view, then scroll its start into place.
    const z = (tl.we - tl.ws) / Math.max(0.5, len() * 1.04);
    setZoom(z, 0);
    els.tlscroll.scrollLeft = Math.max(0, (pctAt(clip.start - len() * 0.02) / 100) * tlPx());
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
      event.preventDefault();
      els.tlscroll.scrollLeft += event.deltaY;
    }
  }, { passive: false });
  let fitted = false;
  const tlObserver = new ResizeObserver(() => {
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
  ctx.defer(() => tlObserver.disconnect());

  // Timeline pointer: ruler/playhead = seek, trim handles, caption blocks (move / stretch), hook duration.
  let tdrag = null;
  const tAt = (clientX) => tl.ws + ((clientX - els.tlinner.getBoundingClientRect().left) / tlPx()) * (tl.we - tl.ws);
  const r3t = (v) => Math.round(v * 1000) / 1000;
  const phTime = el("span", { class: "tl-ph-t" });
  els.tlph.append(phTime);
  const band = el("div", { class: "tl-band", hidden: true });
  els.tlinner.append(band);
  // Seek drag: playhead follows the pointer at once; the video seek is rAF-throttled (fastSeek while dragging, exact on release).
  const seekMove = (d) => {
    d.t = Math.max(0, Math.min(len(), tAt(d.cx) - clip.start));
    els.tlph.style.left = pctAt(clip.start + d.t) + "%";
    phTime.textContent = clock(d.t, true);
    if (!d.raf) d.raf = requestAnimationFrame(() => {
      d.raf = 0;
      if (tdrag !== d) return;
      const at = clip.start + d.t;
      if (video.fastSeek) video.fastSeek(at); else video.currentTime = at;
    });
  };
  // Edge auto-scroll (40px zones): 1 + 23 * depth^2 px per 16ms frame, playhead re-placed from the same pointer x.
  const edgeScroll = (d) => {
    const sc = els.tlscroll, box = sc.getBoundingClientRect();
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
    Object.assign(band.style, { left: l - box.left + "px", top: t - box.top + "px", width: rr - l + "px", height: b - t + "px" });
    if (b < lane.top || t > lane.bottom) return [];
    const a = tAt(l) - clip.start, z = tAt(rr) - clip.start;
    return blocks.filter((bk) => bk.s < z && bk.e > a).map((bk) => bk.ids[0]);
  };
  ctx.on(els.tlinner, "pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest(".kf")) return;
    const trim = event.target.closest(".tl-trim");
    const blk = event.target.closest(".tl-blk");
    const edge = event.target.dataset.edge || "";
    let d = null;
    if (trim) d = { kind: "trim", edge: trim.dataset.edge, a: clip.start, b: clip.end };
    else if (blk && blk.classList.contains("hook-blk")) {
      if (edge !== "r" || blk.classList.contains("off")) return;
      d = { kind: "hook", dur: Math.min(len(), hookStyle().duration) };
    } else if (blk && blk.dataset.b) {
      const k = Number(blk.dataset.b), b = blocks[k];
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const key = b.ids[0];
        if (tlSel.has(key)) tlSel.delete(key); else tlSel.add(key);
        markSel();
        return;
      }
      d = { kind: "blk", k, node: blk, edge, s: b.s, e: b.e, lo: k ? blocks[k - 1].e : 0, hi: k + 1 < blocks.length ? blocks[k + 1].s : len() };
    } else if (event.target.closest(".tl-ruler, .tl-ph, .tl-video")) d = { kind: "seek" };
    else if (event.target.closest(".tl-track") && !blk) d = { kind: "band", y0: event.clientY, base: event.shiftKey ? [...tlSel] : [] };
    if (!d) return;
    event.preventDefault();
    if (!video.paused) video.pause();
    els.tlinner.setPointerCapture(event.pointerId);
    d.x0 = d.cx = event.clientX;
    d.moved = false;
    tdrag = d;
    if (d.kind === "seek") { stopAt = null; els.tlph.classList.add("drag"); seekMove(d); }
  });
  ctx.on(els.tlinner, "pointermove", (event) => {
    const d = tdrag;
    if (!d) return;
    const dt = (event.clientX - d.x0) / pps();
    if (d.kind === "band") {
      if (!d.moved && Math.hypot(event.clientX - d.x0, event.clientY - d.y0) <= 4) return;
      d.moved = true;
      band.hidden = false;
      setSel([...d.base, ...bandHits(d, event.clientX, event.clientY)]);
      return;
    }
    if (d.kind === "seek") { d.moved = true; d.cx = event.clientX; seekMove(d); edgeScroll(d); return; }
    if (!d.moved && Math.abs(event.clientX - d.x0) < 2) return;
    d.moved = true;
    if (d.kind === "trim") {
      if (d.edge === "l") d.na = Math.max(tl.ws, Math.min(clip.end - 1, clip.start + dt)), d.nb = clip.end;
      else d.na = clip.start, d.nb = Math.min(tl.we, Math.max(clip.start + 1, clip.end + dt));
      drawTrim(d.na, d.nb);
      return;
    }
    if (d.kind === "hook") {
      d.nd = Math.max(0.5, Math.min(10, len(), Math.round((d.dur + dt) * 10) / 10));
      span(els.thook.firstElementChild, clip.start, clip.start + d.nd);
      return;
    }
    let s = d.s, e = d.e;
    if (d.edge === "l") s = Math.max(d.lo, Math.min(d.e - 0.1, d.s + dt));
    else if (d.edge === "r") e = Math.min(d.hi, Math.max(d.s + 0.1, d.e + dt));
    else { const w = d.e - d.s; s = Math.max(d.lo, Math.min(d.hi - w, d.s + dt)); e = s + w; }
    d.ns = s; d.ne = e;
    span(d.node, clip.start + s, clip.start + e);
    d.node.classList.toggle("tiny", (e - s) * pps() < 28);
  });
  const applyBlock = (b, ns, ne) => {
    const list = ensureManual(), ids = new Set(b.ids), k = (ne - ns) / (b.e - b.s || 1);
    const map = (t) => clip.start + ns + (t - clip.start - b.s) * k;
    for (const w of list) {
      if (!ids.has(w.i)) continue;
      const s = Math.max(clip.start, map(w.s));
      w.s = r3t(s);
      w.e = r3t(Math.min(clip.end, Math.max(s + 0.05, map(w.e))));
    }
    saveWords();
    wordsChanged();
  };
  let lastTap = { k: -1, at: 0 };
  const endTDrag = () => {
    const d = tdrag;
    if (!d) return;
    tdrag = null;
    if (d.kind === "seek") {
      cancelAnimationFrame(d.raf);
      cancelAnimationFrame(d.scroll);
      els.tlph.classList.remove("drag");
      if (d.t !== undefined) video.currentTime = clip.start + d.t;
      return;
    }
    if (d.kind === "band") {
      band.hidden = true;
      // A click on empty lane: seek there and drop the selection.
      if (!d.moved) { setSel(d.base); if (!d.base.length) { stopAt = null; seekTo(tAt(d.x0) - clip.start); } }
      return;
    }
    if (!d.moved) {
      // Click on a block: jump to it. Second click within 400ms edits it (pointer capture retargets native dblclick).
      if (d.kind === "blk") {
        const now = performance.now();
        if (lastTap.k === d.k && now - lastTap.at < 400) { lastTap = { k: -1, at: 0 }; editBlock(d.k); return; }
        lastTap = { k: d.k, at: now };
        seekTo(d.s + 0.01);
      }
      return;
    }
    if (d.kind === "trim" && d.na !== undefined) setTimes(d.na, d.nb);
    else if (d.kind === "hook" && d.nd !== undefined) { setHook({ duration: d.nd }); fillHook(); }
    else if (d.kind === "blk" && d.ns !== undefined) applyBlock(blocks[d.k], d.ns, d.ne);
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.tlinner, type, endTDrag);
  const editBlock = (k) => {
    const b = blocks[k];
    if (!b) return;
    const next = prompt("Caption line", b.text);
    if (next === null || next.trim() === b.text) return;
    const parts = next.trim().split(/\s+/).filter(Boolean).map((w) => w.slice(0, 80));
    if (!parts.length) { say(els.msg, false, "A line needs at least one word. Delete words in the Words tab."); return; }
    const list = ensureManual(), ids = new Set(b.ids);
    const old = list.filter((w) => ids.has(w.i)).sort((a, z) => a.s - z.s);
    if (parts.length === old.length) old.forEach((w, k) => { w.w = parts[k]; });
    else {
      // New word count: spread the words over the line by character length.
      const s0 = clip.start + b.s, total = parts.reduce((n, w) => n + w.length, 0) || 1, dur = b.e - b.s;
      let i = Math.max(999999, ...[...transcript, ...list].map((w) => w.i)) + 1, at = s0;
      clip.words[langKey()] = list.filter((w) => !ids.has(w.i));
      for (const w of parts) {
        const e = at + (dur * w.length) / total;
        clip.words[langKey()].push({ i: i++, w, s: r3t(at), e: r3t(Math.max(at + 0.05, e)) });
        at = e;
      }
    }
    saveWords();
    wordsChanged();
  };
  ctx.on(els.timeline, "keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[event.key];
    if (!step) return;
    event.preventDefault();
    stopAt = null;
    seekTo(Number.isFinite(step) ? rel() + step * (event.shiftKey ? 5 : 1) : step < 0 ? 0 : len());
  });
  const last = { ph: "", time: "", cx: "" };
  let fsOn = false, fsSeeking = false;
  const paint = () => {
    if (!frameW) return;
    const t = rel();
    placeVideo(t);
    drawHook();
    const index = findEvent(t);
    if (index !== shownEvent) { shownEvent = index; drawCaption(index); markWord(t); }
    const ph = pctAt(clip.start + t).toFixed(3);
    if (ph !== last.ph && !(tdrag && tdrag.kind === "seek")) {
      last.ph = ph;
      els.tlph.style.left = ph + "%";
      els.timeline.setAttribute("aria-valuenow", t.toFixed(1));
      // Follow the playhead while playing when zoomed in.
      if (!video.paused && tl.zoom > 1 && !tdrag) {
        const x = (Number(ph) / 100) * tlPx(), sc = els.tlscroll;
        if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 20) sc.scrollLeft = x - 40;
      }
    }
    const time = clock(t, true) + " / " + clock(len(), true);
    if (time !== last.time) { last.time = time; els.time.textContent = time; els.fstime.textContent = time; }
    if (fsOn && !fsSeeking) { els.fsseek.max = len().toFixed(2); els.fsseek.value = t.toFixed(2); }
    if (!dragging) {
      const x = cropAt(clip.crop.keyframes, t);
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
    if (video.currentTime >= clip.end) { video.pause(); video.currentTime = clip.start; }
    paint();
    raf = video.paused ? 0 : requestAnimationFrame(loop);
  };
  const stopLoop = () => { cancelAnimationFrame(raf); raf = 0; };
  ctx.defer(stopLoop);
  ctx.on(video, "play", () => {
    els.play.innerHTML = icon("pause-fill") + "Pause";
    els.play.setAttribute("aria-label", "Pause");
    els.fsplay.innerHTML = icon("pause-fill");
    els.fsplay.setAttribute("aria-label", "Pause");
    fsWake();
    if (!raf) raf = requestAnimationFrame(loop);
  });
  ctx.on(video, "pause", () => {
    els.play.innerHTML = icon("play-fill") + "Play";
    els.play.setAttribute("aria-label", "Play");
    els.fsplay.innerHTML = icon("play-fill");
    els.fsplay.setAttribute("aria-label", "Play");
    fsWake();
    stopLoop();
    if (hasVfc) stopVfc();
    paint();
    drawPick();
  });
  ctx.on(video, "seeked", () => { if (video.paused) { paint(); drawPick(); } });
  ctx.on(video, "loadeddata", () => { placed = ""; paint(); drawPick(); });
  ctx.on(video, "loadedmetadata", () => { video.currentTime = clip.start; layout(); }, { once: true });
  ctx.on(video, "error", () => say(els.msg, false, "Could not load the source video."));
  const seekTo = (t) => { video.currentTime = clip.start + Math.max(0, Math.min(len(), t)); };
  const toggle = () => {
    stopAt = null;
    if (!video.paused) { video.pause(); return; }
    if (video.currentTime < clip.start || video.currentTime >= clip.end - 0.05) video.currentTime = clip.start;
    video.play().catch((error) => say(els.msg, false, error.message));
  };
  ctx.on(els.play, "click", toggle);
  const frameStep = (dt) => { stopAt = null; video.pause(); seekTo(rel() + dt); };
  ctx.on(els.tpstart, "click", () => { stopAt = null; seekTo(0); });
  ctx.on(els.tpend, "click", () => { stopAt = null; video.pause(); seekTo(len()); });
  ctx.on(els.tpprev, "click", () => frameStep(-1 / 30));
  ctx.on(els.tpnext, "click", () => frameStep(1 / 30));
  ctx.on(els.mute, "click", () => {
    video.muted = !video.muted;
    els.mute.setAttribute("aria-pressed", String(video.muted));
    els.mute.innerHTML = icon(video.muted ? "volume-mute-fill" : "volume-up-fill") + "Mute";
  });
  // Fullscreen on the preview screen; Esc exit is native. The screen ResizeObserver re-lays the frame and overlays.
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (els.screen.requestFullscreen) els.screen.requestFullscreen().catch((error) => say(els.msg, false, "Fullscreen not available: " + error.message));
  };
  ctx.on(els.fs, "click", toggleFs);
  // Fullscreen bar: shown on mouse move, hidden (with the cursor) after 2.5s idle while playing.
  let fsTimer = 0;
  const fsWake = () => {
    clearTimeout(fsTimer);
    els.screen.classList.remove("idle");
    if (fsOn && !video.paused) fsTimer = setTimeout(() => { if (!video.paused && !els.fsbar.matches(":hover, :focus-within")) els.screen.classList.add("idle"); }, 2500);
  };
  ctx.defer(() => clearTimeout(fsTimer));
  ctx.on(els.screen, "pointermove", fsWake);
  ctx.on(els.fsplay, "click", toggle);
  ctx.on(els.fsback, "click", () => { stopAt = null; seekTo(rel() - 5); });
  ctx.on(els.fsfwd, "click", () => { stopAt = null; seekTo(rel() + 5); });
  ctx.on(els.fsexit, "click", toggleFs);
  ctx.on(els.fsseek, "input", () => { fsSeeking = true; stopAt = null; seekTo(Number(els.fsseek.value)); });
  ctx.on(els.fsseek, "change", () => { fsSeeking = false; });
  ctx.on(document, "fullscreenchange", () => {
    const on = document.fullscreenElement === els.screen;
    fsOn = on;
    fsWake();
    paint();
    els.fs.innerHTML = icon(on ? "fullscreen-exit" : "fullscreen");
    els.fs.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen");
    els.fs.title = on ? "Exit fullscreen (F or Esc)" : "Fullscreen (F)";
  });
  ctx.defer(() => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); });
  ctx.on(document, "keydown", (event) => {
    if (event.target.closest("input, textarea, select, [contenteditable], dialog")) return;
    if (event.key === "Escape") { if (tlSel.size) setSel([]); clearPick(); return; }
    if ((event.key === "a" || event.key === "A") && (event.ctrlKey || event.metaKey) && !event.altKey) { event.preventDefault(); setSel(blocks.map((b) => b.ids[0])); return; }
    if ((event.key === "Delete" || event.key === "Backspace") && tlSel.size) {
      event.preventDefault();
      const ids = new Set(blocks.filter((b) => tlSel.has(b.ids[0])).flatMap((b) => b.ids));
      clip.words[langKey()] = ensureManual().filter((w) => !ids.has(w.i));
      if (ids.has(wordSel)) wordSel = null;
      tlSel.clear();
      saveWords();
      wordsChanged();
      return;
    }
    if ((event.key === "f" || event.key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); toggleFs(); return; }
    if (event.key === "," || event.key === ".") { event.preventDefault(); frameStep(event.key === "," ? -1 / 30 : 1 / 30); return; }
    if (event.key === "Home" || event.key === "End") {
      // The ruler slider has its own Home/End handler; skip it here so a press seeks once.
      if (event.target.closest("button, [role=slider], [role=tab], [data-split]")) return;
      event.preventDefault();
      stopAt = null;
      seekTo(event.key === "Home" ? 0 : len());
      return;
    }
    if (event.code !== "Space" || event.target.closest("button")) return;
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

  // words load. Effective words = clip.words[lang] (manual) or transcript; preview and render use the same list.
  let wordsSeq = 0;
  let transcript = [];
  const langKey = () => els.lang.value || project.language || "";
  const manual = () => Array.isArray(clip.words[langKey()]);
  const useWords = () => {
    words = manual() ? clip.words[langKey()] : transcript;
    els.wsource.textContent = manual() ? "edited" : "transcript";
    els.wsource.className = "badge" + (manual() ? " run" : "");
    els.wreset.hidden = !manual();
  };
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

  // tabs: left (content) and right (inspector) lists. In the narrow rail layout the left panel opens as an overlay.
  const rail = window.matchMedia("(max-width: 900px)");
  els.pleft.classList.add("shut");
  const tabList = (list, onPick) => {
    const tabs = [...list.querySelectorAll("[role=tab]")];
    const show = (tab) => tabs.forEach((node) => {
      const on = node === tab;
      node.setAttribute("aria-selected", String(on));
      node.tabIndex = on ? 0 : -1;
      $("[data-panel=" + node.dataset.tab + "]", r).hidden = !on;
    });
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
  tabList(els.ltabs, (tab) => {
    const again = tab.getAttribute("aria-selected") === "true";
    els.pleft.classList.toggle("shut", again && !els.pleft.classList.contains("shut"));
    // Drawer just opened: move focus into it; Esc returns it to the tab.
    if (rail.matches && !els.pleft.classList.contains("shut")) requestAnimationFrame(() => {
      const panel = $("[data-panel=" + tab.dataset.tab + "]", r);
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
    });
  });
  tabList(els.rtabs, () => {});
  ctx.on(document, "pointerdown", (event) => { if (rail.matches && !els.pleft.contains(event.target)) els.pleft.classList.add("shut"); });
  ctx.on(document, "keydown", (event) => {
    if (event.key !== "Escape" || !rail.matches || els.pleft.classList.contains("shut")) return;
    els.pleft.classList.add("shut");
    els.ltabs.querySelector("[aria-selected=true]")?.focus({ preventScroll: true });
  });

  // panel splitters: sizes are CSS vars on .ed, kept in localStorage.
  const PANE = { l: ["--lw", 300, 220, 460], r: ["--rw", 300, 220, 460], t: ["--th", 250, 170, 640] };
  const paneEl = { l: els.pleft, r: $(".ed-right", r), t: $(".ed-tl", r) };
  // Media queries and vw/vh caps can make the drawn size differ from the stored var; drag from what is on screen.
  const shown = (k) => { const b = paneEl[k].getBoundingClientRect(); return k === "t" ? b.height : b.width; };
  const setPane = (k, v) => {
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
  const fillStyle = () => {
    const s = style();
    if (![...fontSelect.options].some((o) => o.value === s.font)) fontSelect.append(el("option", { value: s.font, text: s.font }));
    for (const input of styleInputs) {
      const key = input.dataset.s;
      if (input.type === "checkbox") input.checked = Boolean(s[key]);
      else if (input.type === "color") input.value = String(s[key]).toLowerCase();
      else input.value = s[key];
      const label = $("[data-v=" + key + "]", r);
      if (label) label.textContent = key === "position" || key === "x" ? Math.round((s[key] ?? 0.5) * 100) + "%" : String(s[key]);
    }
    els.scope.value = scope;
    els.resetclip.hidden = scope !== "clip";
  };
  ctx.on(els.scope, "change", () => {
    scope = els.scope.value;
    if (scope === "clip" && !(clip.style && Object.keys(clip.style).length)) {
      clip.style = { ...DEFAULT_STYLE, ...(project.style || {}) };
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
      setStyle(key, value);
    });
  }

  // words tab
  const wordStyle = () => ({ ...(style().words || {}) });
  const rel2 = (t) => Math.round((t - clip.start) * 100) / 100;
  const fillWord = () => {
    const word = wordSel === null ? null : words.find((item) => item.i === wordSel);
    if (!word) wordSel = null;
    els.wedit.hidden = !word;
    if (!word) return;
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
    const all = wordStyle();
    const next = { ...(all[wordSel] || {}), ...change };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if (Object.keys(next).length) all[wordSel] = next; else delete all[wordSel];
    setStyle("words", all);
    const node = wordNodes.get(wordSel);
    if (node) node.classList.toggle("styled", Boolean(all[wordSel]));
  };

  // Manual word list. First edit copies the clip-range transcript words; i is kept so style overrides still match.
  const ensureManual = () => {
    const lang = langKey();
    if (!manual()) {
      clip.words[lang] = transcript.filter((w) => w.e > clip.start && w.s < clip.end).map(({ i, w, s, e }) => ({ i, w, s, e }));
      useWords();
    }
    return clip.words[lang];
  };
  const saveWords = () => {
    const list = clip.words[langKey()];
    if (list) list.sort((a, b) => a.s - b.s || a.i - b.i);
    save.call("clip:words", () =>
      api("/api/projects/" + pid + "/clips/" + cid, { method: "PATCH", json: { words: { ...clip.words } } })
        .then(() => { if (ctx.alive) say(els.msg, null, "Saved"); })
        .catch((error) => { if (ctx.alive) say(els.msg, false, error.message); }));
  };
  const wordsChanged = (redraw = true) => {
    useWords();
    rebuildEvents();
    if (redraw) { drawWords(); fillWord(); }
    paint();
  };
  const editWord = (change, redraw = true) => {
    if (wordSel === null) return false;
    const list = ensureManual();
    const word = list.find((item) => item.i === wordSel);
    if (!word) return false;
    const next = { ...word, ...change };
    if (!String(next.w).trim()) { say(els.msg, false, "Word text cannot be empty."); return false; }
    if (!(Number.isFinite(next.s) && Number.isFinite(next.e)) || next.e <= next.s) { say(els.msg, false, "Word end must be after its start."); return false; }
    if (next.s < clip.start || next.e > clip.end) { say(els.msg, false, "Keep the word inside the clip (0 - " + len().toFixed(2) + "s)."); return false; }
    Object.assign(word, { ...next, w: String(next.w).trim().slice(0, 80) });
    saveWords();
    wordsChanged(redraw);
    return true;
  };
  const selectWord = (i, seek = true) => {
    const previous = wordNodes.get(wordSel);
    if (previous) previous.setAttribute("aria-pressed", "false");
    wordSel = i;
    const node = wordNodes.get(i);
    if (node) node.setAttribute("aria-pressed", "true");
    const word = words.find((item) => item.i === i);
    if (word && seek) seekTo(word.s - clip.start + 0.01);
    fillWord();
  };
  ctx.on(els.words, "click", (event) => {
    if (event.target.dataset.more) { wordLimit += WORD_CHUNK; drawWords(); return; }
    const node = event.target.closest("[data-i]");
    if (node) selectWord(Number(node.dataset.i));
  });
  ctx.on(els.wtext, "input", () => {
    const text = els.wtext.value.trim();
    // Typing only relabels the chip; a full redraw per keystroke is slow on long clips.
    if (text && editWord({ w: text }, false)) {
      const node = wordNodes.get(wordSel);
      if (node && node.firstChild) node.firstChild.nodeValue = text.slice(0, 80);
    }
  });
  ctx.on(els.wtext, "change", () => { if (!els.wtext.value.trim()) { say(els.msg, false, "Word text cannot be empty."); fillWord(); } });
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
  ctx.on(els.wdel, "click", () => {
    if (wordSel === null) return;
    const list = ensureManual();
    clip.words[langKey()] = list.filter((item) => item.i !== wordSel);
    wordSel = null;
    saveWords();
    wordsChanged();
  });
  ctx.on(els.wadd, "click", () => {
    const list = ensureManual();
    const s = Math.min(playhead(), clip.end - 0.05);
    const e = Math.min(clip.end, s + 0.4);
    const pool = [...transcript, ...list];
    const i = Math.max(999999, ...pool.map((w) => w.i)) + 1;
    list.push({ i, w: "word", s, e });
    saveWords();
    wordsChanged();
    selectWord(i, false);
    els.wtext.focus({ preventScroll: true });
    els.wtext.select();
  });
  ctx.on(els.wreset, "click", () => {
    if (!manual() || !confirm("Drop your word edits for this language and use the transcript again?")) return;
    const next = { ...clip.words };
    delete next[langKey()];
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
  const fillCrop = () => {
    els.czoom.value = clip.crop.zoom;
    els.czoomv.textContent = clip.crop.zoom.toFixed(2) + "x";
    els.cy.value = clip.crop.y;
    els.cyv.textContent = Math.round(clip.crop.y * 100) + "%";
  };
  const drawCropHint = () => {
    els.mode.querySelectorAll("[data-mode]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.mode === clip.crop.mode)));
    const isSplit = clip.crop.mode === "split", isFree = clip.crop.mode === "free", isLay = clip.crop.mode === "layout";
    els.csplit.hidden = !isSplit;
    els.cfree.hidden = !isFree;
    els.clayout.hidden = !isLay;
    els.ldst.hidden = !isLay;
    els.cstd.hidden = isSplit || isFree || isLay;
    if (isLay) {
      els.crophint.textContent = "Pick a frame, then drag each lettered box on the source to choose what that pane shows.";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Preview");
      drawLayUi();
      drawTimeline();
      return;
    }
    if (isFree) {
      els.crophint.textContent = "Drag the box or its handles on the source. Outside the box, the blurred frame fills " + fmt + ".";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Preview");
      drawFreeUi();
      drawTimeline();
      return;
    }
    if (isSplit) {
      els.crophint.textContent = effectiveMode() === "split"
        ? "Panel A on top, panel B below. Drag the boxes on the source to pick each area."
        : "Split needs a tall format. " + fmt + " renders as blur.";
      els.frame.classList.remove("drag");
      els.frame.tabIndex = -1;
      els.frame.setAttribute("aria-label", "Preview");
      drawSplitUi();
      drawTimeline();
      return;
    }
    const g = geom();
    const room = g.SW - g.W > 1;
    const vroom = g.SH - g.H > 1;
    const hints = {
      blur: "Whole frame, blurred fill behind it. Zoom is ignored.",
      center: "Fixed crop in the middle.",
      face: clip.crop.keyframes.length ? "Following tracked keyframes." : "Face is tracked at render. Run Auto track to preview and adjust.",
      manual: clip.crop.keyframes.length ? "Crop follows your keyframes." : "Add a keyframe to place the crop. Until then it renders as blur.",
    };
    els.crophint.textContent = clip.crop.mode !== "blur" && !room && !vroom
      ? "Source fills " + fmt + " exactly. Zoom in to get room to move the crop."
      : hints[clip.crop.mode];
    els.cx.disabled = els.kfadd.disabled = !room || clip.crop.mode === "blur";
    els.cy.disabled = !vroom || clip.crop.mode === "blur";
    els.czoom.disabled = clip.crop.mode === "blur";
    const canMove = (room || vroom) && clip.crop.mode !== "blur";
    els.frame.classList.toggle("drag", canMove);
    els.frame.tabIndex = canMove ? 0 : -1;
    els.frame.setAttribute("aria-label", canMove ? "Crop window. Arrow keys move it." : "Preview");
    fillCrop();
    drawTimeline();
  };
  const setCrop = (change) => {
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
    els.spratiov.textContent = Math.round(sp.ratio * 100) + "%";
    els.spswap.setAttribute("aria-pressed", String(sp.swap));
    drawPick();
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
  const LCOL = ["var(--accent)", "#d9a441", "#5ec8f2", "#c58af9"];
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
      title: "Panes edited by hand. Pick a template to reset them." }, el("span", { class: "ltpl-th", innerHTML: icon("brush") }), el("span", { text: "Custom" })));
    els.ltpl.lastChild.hidden = Boolean(LAYOUTS[cur]);
    els.ltpl.lastChild.firstChild.style.aspectRatio = W + " / " + H;
  };
  let tplFmt = "";
  const drawLayUi = () => {
    const L = clip.crop.layout;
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
    drawDst();
    drawTrackUi();
    drawPick();
  };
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
  const setPaneSrc = (i, src, persist) => setLay({ panes: clip.crop.layout.panes.map((p, k) => k === i ? { ...p, src } : p) }, persist);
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
      if (!faces.length) { say(els.msg, false, "No faces found in this clip."); return; }
      setLay({ panes: clip.crop.layout.panes.map((p, i) => faces[i] ? { ...p, src: lclamp(faces[i]) } : p) });
      say(els.msg, true, faces.length + (faces.length === 1 ? " face" : " faces") + " placed.");
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    finally { if (ctx.alive) els.lfaces.disabled = false; }
  });
  // Pane boxes on the preview (output dst): drag to move, 8 handles resize; circles stay round in output px.
  // Any edit turns the layout "custom" so format/gap changes no longer re-place it.
  const dstNodes = [0, 1, 2, 3].map((i) => {
    const node = el("div", { class: "sp-rect lay-box", "data-d": String(i), tabIndex: 0, "aria-label": "Pane " + "ABCD"[i] + " on the output. Arrow keys move, Shift and arrows resize." },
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
    });
  };
  const setPaneDst = (i, dst, persist) => setLay({ template: "custom", panes: clip.crop.layout.panes.map((p, k) => k === i ? { ...p, dst } : p) }, persist);
  let dDrag = null;
  ctx.on(els.ldst, "pointerdown", (event) => {
    const node = event.target.closest("[data-d]");
    if (!node || event.button !== 0 || !frameW) return;
    event.preventDefault();
    event.stopPropagation();
    if (!video.paused) video.pause();
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    const i = Number(node.dataset.d), p = clip.crop.layout.panes[i];
    dDrag = { id: event.pointerId, node, i, dir: event.target.dataset.fh || "", cx: event.clientX, cy: event.clientY, bw: frameW, bh: frameH,
      start: shownDst(p), k: p.shape === "circle" ? outWH[1] / outWH[0] : 0, moved: false };
    frameGrid.show(true);
  });
  rafMove(ctx, els.ldst, (event) => {
    const d = dDrag;
    if (!d || event.pointerId !== d.id) return;
    const dx = (event.clientX - d.cx) / d.bw, dy = (event.clientY - d.cy) / d.bh, s = d.start;
    if (!d.moved && Math.abs(dx * d.bw) < 2 && Math.abs(dy * d.bh) < 2) return;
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

  // Face track per pane: POST track-face with the pane's src box (sync, may 429/504). Cancel aborts the request.
  const trackCtl = new Map();
  let trackSig = "";
  const drawTrackUi = () => {
    const L = clip.crop.layout;
    const sig = L.panes.map((p, i) => (trackCtl.has(i) ? "b" : "") + (p.track ? p.track.keys.length : 0)).join(",");
    if (sig === trackSig) return;
    trackSig = sig;
    els.ltrack.replaceChildren(...L.panes.map((p, i) => {
      const busy = trackCtl.has(i), n = p.track ? p.track.keys.length : 0;
      const tag = el("b", { class: "ltrack-l", text: "ABCD"[i] });
      tag.style.setProperty("--c", LCOL[i]);
      return el("div", { class: "ltrack-row" }, tag,
        el("span", { class: "hint ltrack-s", text: busy ? "Tracking..." : n ? "Tracked, " + n + (n === 1 ? " key" : " keys") : "Not tracked" }),
        busy
          ? el("button", { class: "btn small", type: "button", text: "Cancel", "data-tcancel": String(i), "aria-label": "Cancel tracking pane " + "ABCD"[i] })
          : el("button", { class: "btn small", type: "button", "data-ttrack": String(i), innerHTML: icon("person-bounding-box") + "Track face", "aria-label": "Track face in pane " + "ABCD"[i] }),
        n && !busy ? el("button", { class: "btn ghost small", type: "button", text: "Clear track", "data-tclear": String(i), "aria-label": "Clear track of pane " + "ABCD"[i] }) : "");
    }));
  };
  ctx.on(els.ltrack, "click", async (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    if ("tcancel" in b.dataset) { const ctl = trackCtl.get(Number(b.dataset.tcancel)); if (ctl) ctl.abort(); return; }
    if ("tclear" in b.dataset) {
      const i = Number(b.dataset.tclear);
      setLay({ panes: clip.crop.layout.panes.map((p, k) => { if (k !== i) return p; const { track, ...rest } = p; return rest; }) });
      say(els.msg, null, "Track cleared for pane " + "ABCD"[i] + ".");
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
    say(els.msg, null, "Tracking the face in pane " + "ABCD"[i] + "...");
    try {
      const { keys = [] } = await api("/api/projects/" + pid + "/clips/" + cid + "/track-face", { method: "POST", json: { box: clip.crop.layout.panes[i].src }, signal: ctl.signal });
      if (!ctx.alive) return;
      if (!keys.length) { say(els.msg, false, "No face found in pane " + "ABCD"[i] + "."); return; }
      setLay({ panes: clip.crop.layout.panes.map((p, k) => k === i ? { ...p, track: { keys: keys.slice(0, 600) } } : p) });
      say(els.msg, true, "Pane " + "ABCD"[i] + " follows the face (" + Math.min(600, keys.length) + " keys).");
    } catch (error) {
      if (!ctx.alive) return;
      if (error.name === "AbortError") say(els.msg, null, "Tracking cancelled.");
      else say(els.msg, false, error.status === 429 ? "Tracker busy, try again in a moment." : error.status === 504 ? "Tracking took too long. Try a shorter clip." : error.message);
    } finally {
      trackCtl.delete(i);
      ctx.signal.removeEventListener("abort", stop);
      if (ctx.alive) drawTrackUi();
    }
  });
  let presets = [];
  const drawPresets = () => {
    els.lpresets.replaceChildren(...(presets.length ? presets.map((p) => el("div", { class: "lpreset" },
      el("button", { type: "button", class: "btn ghost small lp-name", text: p.name, title: "Apply " + p.name, "data-apply": p.id }),
      el("button", { type: "button", class: "ibtn", title: "Delete preset", "aria-label": "Delete preset " + p.name, "data-del": p.id, innerHTML: icon("trash") })))
      : [el("span", { class: "hint", text: "No presets yet." })]));
  };
  const loadPresets = async () => {
    try { presets = (await ctx.api("/api/layout-presets")).presets || []; }
    catch (error) { if (!ctx.alive) return; els.lpresets.replaceChildren(el("span", { class: "hint", text: "Presets: " + error.message })); return; }
    if (ctx.alive) drawPresets();
  };
  ctx.on(els.lpresets, "click", async (event) => {
    const apply = event.target.closest("[data-apply]"), del = event.target.closest("[data-del]");
    if (apply) {
      const p = presets.find((item) => item.id === apply.dataset.apply);
      if (!p) return;
      const L = layoutOf(p.layout);
      clip.crop = { ...clip.crop, mode: "layout", layout: { ...L, panes: reDst(L, L.gap) } };
      saveCrop();
      drawCropHint();
      paint();
    } else if (del && confirm("Delete this preset?")) {
      try { await ctx.api("/api/layout-presets/" + encodeURIComponent(del.dataset.del), { method: "DELETE" }); if (ctx.alive) loadPresets(); }
      catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    }
  });
  ctx.on(els.lsave, "click", async () => {
    const name = (prompt("Preset name", "") || "").trim().slice(0, 40);
    if (!name) return;
    try {
      await ctx.api("/api/layout-presets", { method: "POST", json: { name, layout: clip.crop.layout } });
      if (ctx.alive) { say(els.msg, true, "Preset saved."); loadPresets(); }
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
  });
  loadPresets();
  ctx.on(els.czoom, "input", () => {
    clip.crop.zoom = Number(els.czoom.value);
    els.czoomv.textContent = clip.crop.zoom.toFixed(2) + "x";
    saveCrop();
    drawCropHint();
    paint();
  });
  ctx.on(els.cy, "input", () => {
    clip.crop.y = Number(els.cy.value);
    els.cyv.textContent = Math.round(clip.crop.y * 100) + "%";
    saveCrop();
    paint();
  });
  const upsertKf = (x) => {
    const t = Math.round(rel() * 20) / 20;
    const frames = clip.crop.keyframes.filter(([kt]) => Math.abs(kt - t) > 0.15);
    frames.push([t, Math.max(0, Math.min(1, Math.round(x * 1000) / 1000))]);
    frames.sort((a, b) => a[0] - b[0]);
    clip.crop = { ...clip.crop, mode: "manual", keyframes: frames };
    selectedKf = frames.findIndex(([kt]) => kt === t);
    saveCrop();
    drawCropHint();
    paint();
  };
  ctx.on(els.cx, "input", () => upsertKf(Number(els.cx.value)));
  ctx.on(els.kfadd, "click", () => upsertKf(cropAt(clip.crop.keyframes, rel())));
  ctx.on(els.kfdel, "click", () => {
    if (selectedKf < 0) return;
    const frames = clip.crop.keyframes.filter((_, k) => k !== selectedKf);
    clip.crop = { ...clip.crop, keyframes: frames };
    selectedKf = -1;
    saveCrop();
    drawCropHint();
    paint();
  });
  ctx.on(els.timeline, "click", (event) => {
    const node = event.target.closest(".kf");
    if (!node) return;
    selectedKf = Number(node.dataset.k);
    seekTo(clip.crop.keyframes[selectedKf][0]);
    drawTimeline();
  });
  // Pointer on the frame: caption body = move (style.x / position), caption corner = resize (style.size), else crop pan.
  const capRange = (v) => Math.max(0.05, Math.min(0.95, Math.round(v * 1000) / 1000));
  // Deselect: a click on nothing (or Esc) hides pane boxes' handles until a box is clicked or focused again.
  const pickers = [els.ldst, els.spick, els.fpick, els.lpick];
  const clearPick = () => {
    pickers.forEach((node) => node.classList.add("nosel"));
    if (document.activeElement && document.activeElement.closest(".lay-dst, .sp-pick")) document.activeElement.blur();
  };
  ctx.on(r, "focusin", (event) => { const box = event.target.closest(".sp-rect"); if (box) box.parentNode.classList.remove("nosel"); });
  const missPick = (event) => { if (event.button === 0 && !event.shiftKey && !event.target.closest(".sp-rect, .cap, .hook, .wm, .wm-box, .fs-bar")) clearPick(); };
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
    const x = clip.crop.mode === "center" || !clip.crop.keyframes.length ? 0.5 : cropAt(clip.crop.keyframes, rel());
    dragging = { kind: "crop", cx: event.clientX, cy: event.clientY, x, last: x, y: clip.crop.y, lastY: clip.crop.y, moved: false, moveX: false };
  });
  rafMove(ctx, els.frame, (event) => {
    if (!dragging) return;
    const dx = event.clientX - dragging.cx, dy = event.clientY - dragging.cy;
    if (dragging.kind === "hook") {
      let y = dragging.y + dy / frameH;
      const sy = snapAxis([y - dragging.hh, y, y + dragging.hh], frameH, event.altKey);
      y += sy.d;
      frameGrid.mark(-1, sy.hit);
      y = Math.max(0, Math.min(1, Math.round(y * 1000) / 1000));
      dragging.change = { y };
      els.hook.style.top = y * 100 + "%";
      $("[data-hv=y]", r).textContent = Math.round(y * 100) + "%";
      return;
    }
    if (dragging.kind === "cap") {
      const d = dragging;
      let x = d.x + dx / frameW, y = d.y + dy / frameH;
      const sx = snapAxis([x - d.hw, x, x + d.hw], frameW, event.altKey);
      const sy = snapAxis([y - d.hh, y, y + d.hh], frameH, event.altKey);
      x += sx.d; y += sy.d;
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
    const g = geom();
    const t = rel();
    if (g.SH - g.H > 1) {
      dragging.lastY = Math.max(0, Math.min(1, dragging.y - dy / ((g.SH - g.H) * g.k)));
      clip.crop.y = Math.round(dragging.lastY * 1000) / 1000;
      els.cy.value = clip.crop.y;
      els.cyv.textContent = Math.round(clip.crop.y * 100) + "%";
    }
    if (g.SW - g.W > 1 && Math.abs(dx) >= 3) {
      dragging.moveX = true;
      if (clip.crop.mode !== "manual") clip.crop = { ...clip.crop, mode: "manual", keyframes: clip.crop.mode === "face" ? clip.crop.keyframes : [] };
      dragging.last = Math.max(0, Math.min(1, dragging.x - dx / (g.SW * g.k)));
      const frames = clip.crop.keyframes.filter(([kt]) => Math.abs(kt - t) > 0.15);
      frames.push([Math.round(t * 20) / 20, dragging.last]);
      clip.crop.keyframes = frames.sort((a, b) => a[0] - b[0]);
      els.cx.value = dragging.last;
      els.cxv.textContent = Math.round(dragging.last * 100) + "%";
    }
    placeVideo(t);
  });
  const endDrag = () => {
    if (!dragging) return;
    const done = dragging;
    dragging = null;
    frameGrid.show(false);
    if (done.kind === "hook") {
      if (done.change) { setHook(done.change, "Hook position saved for this project."); fillHook(); }
      return;
    }
    if (done.kind === "cap" || done.kind === "size") {
      if (done.change) setStyle(done.change);
      fillStyle();
      return;
    }
    if (!done.moved) return;
    if (done.moveX) upsertKf(done.last);
    else { saveCrop(); drawCropHint(); paint(); }
  };
  ctx.on(els.frame, "pointerup", endDrag);
  ctx.on(els.frame, "pointercancel", endDrag);
  ctx.on(els.frame, "lostpointercapture", endDrag);
  ctx.on(els.frame, "keydown", (event) => {
    if (!els.frame.classList.contains("drag")) return;
    const ystep = { ArrowUp: -0.02, ArrowDown: 0.02 }[event.key];
    if (ystep) {
      event.preventDefault();
      if (!els.cy.disabled) setCrop({ y: Math.max(0, Math.min(1, Math.round((clip.crop.y + ystep * (event.shiftKey ? 5 : 1)) * 100) / 100)) });
      return;
    }
    const step = { ArrowLeft: -0.01, ArrowRight: 0.01 }[event.key];
    if (!step || els.cx.disabled) return;
    event.preventDefault();
    upsertKf(cropAt(clip.crop.keyframes, rel()) + step * (event.shiftKey ? 5 : 1));
  });
  let trackJob = null;
  ctx.on(els.track, "click", async () => {
    els.track.disabled = true;
    try {
      await save.flush();
      trackJob = await Jobs.run("/api/projects/" + pid + "/clips/" + cid + "/track");
      say(els.msg, null, "Tracking faces...");
    } catch (error) {
      els.track.disabled = false;
      if (ctx.alive) say(els.msg, false, error.message);
    }
  });

  // Background removal tab: clip.bg_remove, saved via patchClip. Brush strokes are source-normalized and stay local until Apply.
  // View Result/Matte asks /bgframe for the paused frame (reads the saved settings, so pending saves flush first).
  const BG_DEFAULT = {
    enabled: false, auto: { enabled: false, model: "fast", feather: 0 }, custom: { enabled: false, size: 30, feather: 0, strokes: [] },
    chroma: { enabled: false, color: "#00ff00", strength: 50, shadows: 0, balance: 50, clip_black: 0, clip_white: 100, shrink: 0, softness: 0, spill: 0, keep_brightness: true },
    fill: "transparent", fill_color: "#000000",
  };
  const bgOf = (v) => {
    const o = v && typeof v === "object" ? v : {};
    const sec = (k) => ({ ...BG_DEFAULT[k], ...(o[k] && typeof o[k] === "object" ? o[k] : {}) });
    const out = { ...BG_DEFAULT, ...o, auto: sec("auto"), custom: sec("custom"), chroma: sec("chroma") };
    out.custom.strokes = Array.isArray(out.custom.strokes) ? out.custom.strokes : [];
    return out;
  };
  let bgr = bgOf(clip.bg_remove);
  let strokes = bgr.custom.strokes.slice(), strokesDirty = false, bgView = "source", brush = "keep", dropper = false;
  const bgIn = [...r.querySelectorAll("[data-b]")];
  const bgGet = (path) => { const [a, b] = path.split("."); return bgr[a][b]; };
  const saveBg = () => { clip.bg_remove = bgr; patchClip({ bg_remove: bgr }); queueBgFrame(); };
  const bgSet = (path, value) => {
    const [a, b] = path.split(".");
    bgr = { ...bgr, [a]: { ...bgr[a], [b]: value } };
  };
  const fillBg = () => {
    els.bgon.checked = bgr.enabled;
    for (const input of bgIn) {
      const v = bgGet(input.dataset.b);
      if (input.type === "checkbox") input.checked = Boolean(v); else input.value = v;
    }
    els.bgauto.classList.toggle("off", !bgr.auto.enabled);
    els.bgcustom.classList.toggle("off", !bgr.custom.enabled);
    els.bgchroma.classList.toggle("off", !bgr.chroma.enabled);
    for (const sec of r.querySelectorAll(".bg-sec")) sec.classList.toggle("dim", !bgr.enabled);
    els.bgmodel.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === bgr.auto.model)));
    els.bgbrush.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === brush)));
    els.bgfill.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === bgr.fill)));
    els.bgvseg.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === bgView)));
    const auto = bgr.chroma.color === "auto";
    els.bgkeyauto.setAttribute("aria-pressed", String(auto));
    els.bgkey.value = auto ? "auto" : bgr.chroma.color;
    els.bgkey.disabled = auto;
    if (!auto) els.bgkeyc.value = bgr.chroma.color.toLowerCase();
    els.bgdrop.setAttribute("aria-pressed", String(dropper));
    els.bgfillc.hidden = bgr.fill !== "color";
    els.bgfillc.value = bgr.fill_color.toLowerCase();
    els.bgfillhint.textContent = bgr.fill === "transparent"
      ? "Transparent needs VP9 (WebM, MKV) or ProRes 4444 (MOV). Other codecs fill the background with the colour."
      : "The removed background is filled with this colour.";
    els.bgview.classList.toggle("checker", bgView !== "source" && bgr.fill === "transparent");
    drawCount();
  };
  const drawCount = () => {
    els.bgcount.textContent = strokes.length + (strokes.length === 1 ? " stroke" : " strokes") + (strokesDirty ? ", not applied" : "");
    els.bgundo.disabled = !strokes.length;
    els.bgclear.disabled = !strokes.length;
    els.bgapply.disabled = !strokesDirty;
  };
  ctx.on(els.bgon, "change", () => { bgr = { ...bgr, enabled: els.bgon.checked }; saveBg(); fillBg(); });
  for (const input of bgIn) {
    ctx.on(input, input.type === "checkbox" ? "change" : "input", () => {
      const path = input.dataset.b;
      let v = input.type === "checkbox" ? input.checked : Number(input.value);
      bgSet(path, v);
      // clip_black must stay below clip_white
      const c = bgr.chroma;
      if (path === "chroma.clip_black" && c.clip_black >= c.clip_white) bgSet("chroma.clip_white", Math.min(100, c.clip_black + 1));
      if (path === "chroma.clip_white" && c.clip_white <= c.clip_black) bgSet("chroma.clip_black", Math.max(0, c.clip_white - 1));
      if (path === "auto.enabled" && v) loadModels();
      saveBg();
      fillBg();
    });
  }
  const segPick = (seg, fn) => ctx.on(seg, "click", (event) => { const b = event.target.closest("[data-v]"); if (b) { fn(b.dataset.v); fillBg(); } });
  segPick(els.bgmodel, (v) => { bgSet("auto.model", v); saveBg(); drawModel(); });
  segPick(els.bgbrush, (v) => { brush = v; dropper = false; });
  segPick(els.bgfill, (v) => { bgr = { ...bgr, fill: v }; saveBg(); });
  segPick(els.bgvseg, (v) => { bgView = v; queueBgFrame(); });
  ctx.on(els.bgfillc, "input", () => { bgr = { ...bgr, fill_color: els.bgfillc.value.toLowerCase() }; saveBg(); });
  const setKey = (color) => { bgSet("chroma.color", color); saveBg(); fillBg(); };
  ctx.on(els.bgkeyc, "input", () => setKey(els.bgkeyc.value.toLowerCase()));
  ctx.on(els.bgkey, "change", () => {
    const v = els.bgkey.value.trim().toLowerCase(), hex = v.startsWith("#") ? v : "#" + v;
    if (/^#[0-9a-f]{6}$/.test(hex)) setKey(hex); else { say(els.msg, false, "Key colour needs #RRGGBB."); fillBg(); }
  });
  ctx.on(els.bgkeyauto, "click", () => setKey(bgr.chroma.color === "auto" ? "#00ff00" : "auto"));
  ctx.on(els.bgdrop, "click", () => { dropper = !dropper; fillBg(); });

  // source frame + strokes
  const bgc2d = els.bgcan.getContext("2d", { willReadFrequently: true }), ink2d = els.bgink.getContext("2d");
  els.bgview.style.aspectRatio = String(srcAspect);
  const bgVisible = () => !$("[data-panel=bg]", r).hidden && els.bgcan.clientWidth > 0;
  const fitCan = (can) => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(can.clientWidth * dpr), ch = Math.round(can.clientHeight * dpr);
    if (cw && ch && (can.width !== cw || can.height !== ch)) { can.width = cw; can.height = ch; }
    return cw && ch;
  };
  const inkStroke = (s, from) => {
    const c = ink2d, cw = els.bgink.width, ch = els.bgink.height, pts = s.pts;
    c.strokeStyle = c.fillStyle = s.mode === "keep" ? "rgba(80, 220, 120, .55)" : "rgba(255, 80, 80, .55)";
    c.lineWidth = Math.max(1, s.size * Math.min(cw, ch));
    c.lineCap = c.lineJoin = "round";
    c.beginPath();
    const start = Math.max(0, from - 1);
    c.moveTo(pts[start][0] * cw, pts[start][1] * ch);
    for (let i = start + 1; i < pts.length; i++) c.lineTo(pts[i][0] * cw, pts[i][1] * ch);
    if (pts.length - start === 1) c.lineTo(pts[start][0] * cw + 0.01, pts[start][1] * ch);
    c.stroke();
  };
  const drawInk = () => {
    if (!fitCan(els.bgink)) return;
    ink2d.clearRect(0, 0, els.bgink.width, els.bgink.height);
    if (bgView === "source") for (const s of strokes) inkStroke(s, 0);
  };
  drawBgSrc = () => {
    if (!bgVisible() || video.readyState < 2 || !fitCan(els.bgcan)) return;
    bgc2d.drawImage(video, 0, 0, els.bgcan.width, els.bgcan.height);
    drawInk();
  };
  pickObserver.observe(els.bgcan);
  let paintS = null;
  const bgPoint = (event) => {
    const b = els.bgink.getBoundingClientRect();
    return [Math.max(0, Math.min(1, Math.round((event.clientX - b.left) / b.width * 10000) / 10000)), Math.max(0, Math.min(1, Math.round((event.clientY - b.top) / b.height * 10000) / 10000))];
  };
  ctx.on(els.bgink, "pointerdown", (event) => {
    if (event.button !== 0) return;
    if (!video.paused) video.pause();
    if (dropper) {
      const [x, y] = bgPoint(event);
      try {
        const d = bgc2d.getImageData(Math.min(els.bgcan.width - 1, Math.floor(x * els.bgcan.width)), Math.min(els.bgcan.height - 1, Math.floor(y * els.bgcan.height)), 1, 1).data;
        dropper = false;
        setKey("#" + [d[0], d[1], d[2]].map((n) => n.toString(16).padStart(2, "0")).join(""));
      } catch (error) { say(els.msg, false, "Could not read the frame colour."); }
      return;
    }
    if (!bgr.custom.enabled) { say(els.msg, null, "Turn on Custom to paint keep or erase strokes."); return; }
    if (strokes.length >= 200) { say(els.msg, false, "Up to 200 strokes. Undo or clear some first."); return; }
    event.preventDefault();
    els.bgink.setPointerCapture(event.pointerId);
    if (bgView !== "source") { bgView = "source"; fillBg(); queueBgFrame(); }
    paintS = { id: event.pointerId, s: { mode: brush, size: Math.max(0.005, Math.min(0.3, bgr.custom.size / 100 * 0.3)), pts: [bgPoint(event)] } };
    strokes.push(paintS.s);
    strokesDirty = true;
    inkStroke(paintS.s, 0);
    drawCount();
  });
  ctx.on(els.bgink, "pointermove", (event) => {
    const p = paintS;
    if (!p || event.pointerId !== p.id || p.s.pts.length >= 2000) return;
    const pt = bgPoint(event), last = p.s.pts[p.s.pts.length - 1];
    if (Math.abs(pt[0] - last[0]) + Math.abs(pt[1] - last[1]) < 0.003) return;
    p.s.pts.push(pt);
    inkStroke(p.s, p.s.pts.length - 1);
  });
  const endPaint = (event) => {
    const p = paintS;
    if (!p || (event.pointerId !== undefined && event.pointerId !== p.id)) return;
    paintS = null;
    if (els.bgink.hasPointerCapture(p.id)) els.bgink.releasePointerCapture(p.id);
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ctx.on(els.bgink, type, endPaint);
  ctx.on(els.bgundo, "click", () => { strokes.pop(); strokesDirty = true; drawInk(); drawCount(); });
  ctx.on(els.bgclear, "click", () => { strokes = []; strokesDirty = true; drawInk(); drawCount(); });
  ctx.on(els.bgapply, "click", () => {
    bgSet("custom.strokes", strokes.map((s) => ({ mode: s.mode, size: s.size, pts: s.pts.slice() })));
    strokesDirty = false;
    saveBg();
    drawCount();
    say(els.msg, null, "Strokes applied.");
  });

  // Result / Matte frame from the server (paused only). One request at a time; old object URLs revoked.
  let bgUrl = "", bgCtl = null;
  const bgLater = debouncer(350);
  ctx.defer(() => { if (bgCtl) bgCtl.abort(); if (bgUrl) URL.revokeObjectURL(bgUrl); });
  const showBgImg = (url) => {
    if (bgUrl) URL.revokeObjectURL(bgUrl);
    bgUrl = url;
    if (url) els.bgimg.src = url; else els.bgimg.removeAttribute("src");
    els.bgimg.hidden = !url;
  };
  const queueBgFrame = () => {
    if (bgCtl) { bgCtl.abort(); bgCtl = null; }
    if (bgView === "source") { showBgImg(""); els.bgvhint.textContent = ""; drawInk(); fillBgViewOnly(); return; }
    els.bgvhint.textContent = video.paused ? "Updating preview..." : "Pause to see the " + bgView + ".";
    if (!video.paused || !bgVisible()) return;
    bgLater.call("f", async () => {
      if (!ctx.alive || bgView === "source" || !video.paused) return;
      await save.flush();
      const ctl = new AbortController();
      bgCtl = ctl;
      const stop = () => ctl.abort();
      ctx.signal.addEventListener("abort", stop, { once: true });
      const t = Math.max(clip.start, Math.min(clip.end - 0.01, video.currentTime));
      try {
        const res = await fetch("/api/projects/" + pid + "/clips/" + cid + "/bgframe?t=" + t.toFixed(3) + "&view=" + bgView, { signal: ctl.signal });
        if (!res.ok) {
          let detail = "";
          try { detail = detailText((await res.json()).detail); } catch {}
          throw Object.assign(new Error(detail || "preview failed (" + res.status + ")"), { status: res.status });
        }
        const blob = await res.blob();
        if (ctl.signal.aborted || !ctx.alive) return;
        showBgImg(URL.createObjectURL(blob));
        els.bgvhint.textContent = bgr.enabled ? "" : "Remove background is off; this is the frame as rendered.";
      } catch (error) {
        if (error.name === "AbortError" || !ctx.alive) return;
        els.bgvhint.textContent = error.status === 429 ? "Preview busy, try again in a moment." : error.message;
      } finally {
        ctx.signal.removeEventListener("abort", stop);
        if (bgCtl === ctl) bgCtl = null;
      }
    });
  };
  const fillBgViewOnly = () => {
    els.bgvseg.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === bgView)));
    els.bgview.classList.toggle("checker", bgView !== "source" && bgr.fill === "transparent");
  };
  ctx.on(video, "seeked", () => { if (bgView !== "source") queueBgFrame(); });
  ctx.on(video, "pause", () => { if (bgView !== "source") queueBgFrame(); });
  ctx.on(video, "play", () => { if (bgCtl) bgCtl.abort(); if (bgView !== "source") els.bgvhint.textContent = "Pause to see the " + bgView + "."; });
  ctx.on(els.rtabs, "click", (event) => {
    const tab = event.target.closest("[data-tab=bg]");
    if (!tab) return;
    requestAnimationFrame(() => { if (!ctx.alive) return; drawBgSrc(); loadModels(); queueBgFrame(); });
  });

  // Auto models: one-time download per model through the jobs runner.
  let models = null, modelJob = null;
  const drawModel = () => {
    const m = models && models.find((item) => item.id === bgr.auto.model);
    const busy = modelJob && modelJob.model === bgr.auto.model;
    els.bgdl.hidden = !m || m.installed || Boolean(busy);
    els.bgdlx.hidden = !busy;
    els.bgdlbar.hidden = !busy;
    if (!models) { els.bgmstat.textContent = "Checking model"; return; }
    if (!m) { els.bgmstat.textContent = "Model not available"; return; }
    if (busy) {
      const pct = Math.round((modelJob.progress || 0) * 100);
      els.bgmstat.textContent = "Downloading " + pct + "%";
      els.bgdlbar.querySelector("i").style.width = pct + "%";
      els.bgdlbar.setAttribute("aria-valuenow", pct);
      return;
    }
    els.bgmstat.textContent = m.installed ? "Model ready" : "Needs a one-time download (" + m.size_mb.toFixed(m.size_mb < 1 ? 2 : 1) + " MB)";
  };
  let modelsLoading = false;
  const loadModels = async (fresh) => {
    if ((models && !fresh) || modelsLoading) { drawModel(); return; }
    modelsLoading = true;
    try { models = (await ctx.api("/api/models")).models || []; }
    catch (error) { if (ctx.alive) els.bgmstat.textContent = "Models: " + error.message; return; }
    finally { modelsLoading = false; }
    if (ctx.alive) drawModel();
  };
  ctx.on(els.bgdl, "click", async () => {
    const id = bgr.auto.model;
    els.bgdl.disabled = true;
    try {
      const job = await Jobs.run("/api/models/" + id + "/download");
      if (ctx.alive) { modelJob = { id: job.id, model: id, progress: 0 }; drawModel(); }
    } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    finally { if (ctx.alive) els.bgdl.disabled = false; }
  });
  ctx.on(els.bgdlx, "click", async () => {
    if (!modelJob) return;
    els.bgdlx.disabled = true;
    try { await ctx.api("/api/jobs/" + modelJob.id + "/cancel", { method: "POST" }); }
    catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
    finally { if (ctx.alive) els.bgdlx.disabled = false; }
  });
  ctx.defer(Jobs.on((job) => {
    if (!modelJob || job.id !== modelJob.id) return;
    modelJob.progress = job.progress || 0;
    if (["done", "error", "cancelled"].includes(job.status)) {
      modelJob = null;
      if (job.status === "done") say(els.msg, true, "Model downloaded.");
      else if (job.status === "cancelled") say(els.msg, null, "Download cancelled.");
      loadModels(true);
      return;
    }
    drawModel();
  }));
  fillBg();
  scrubAll(ctx, r, {
    size: { unit: "px" }, outline: { unit: "px" }, shadow: { unit: "px" }, wsize: { unit: "x" }, czoom: { unit: "x" }, tzoom: { unit: "x" },
    lgap: { unit: "px" }, lrad: { unit: "px" }, lbor: { unit: "px" }, duration: { unit: "s" },
    "chroma.shrink": { unit: "px" }, "chroma.softness": { unit: "px" }, "auto.feather": { unit: "%" }, "custom.feather": { unit: "%" }, "custom.size": { unit: "%" },
  });
  // timing tab
  const fillTiming = () => {
    els.tstart.value = clock(clip.start, true);
    els.tend.value = clock(clip.end, true);
    els.tlen.textContent = "Length " + len().toFixed(1) + "s";
    els.ttitle.value = clip.title || "";
  };
  const setTimes = (start, end) => {
    const max = src.duration || Infinity;
    start = Math.max(0, Math.round(start * 10) / 10);
    end = Math.min(max, Math.round(end * 10) / 10);
    if (!(end - start >= 1)) { say(els.msg, false, "Clip must be at least 1 second."); fillTiming(); return; }
    clip.start = start;
    clip.end = end;
    patchClip({ start, end });
    fillTiming();
    drawSub();
    rebuildEvents();
    drawWords();
    fillWord();
    drawTimeline();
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
    if (!Number.isFinite(value)) { say(els.msg, false, "Use m:ss.s or seconds."); fillTiming(); return; }
    if (edge === "start") setTimes(value, clip.end); else setTimes(clip.start, value);
  });
  timeInput(els.tstart, "start");
  timeInput(els.tend, "end");
  ctx.on(els.ttitle, "input", () => {
    clip.title = els.ttitle.value;
    els.title.textContent = clip.title || "Untitled";
    patchClip({ title: clip.title });
  });

  // footer
  const doSave = async () => {
    say(els.msg, null, "Saving...");
    await save.flush();
    if (ctx.alive && els.msg.className === "msg") say(els.msg, true, "Saved.");
  };
  ctx.on(els.dup, "click", async () => {
    els.dup.disabled = true;
    try {
      await save.flush();
      const copy = await ctx.api("/api/projects/" + pid + "/clips/" + cid + "/duplicate", { method: "POST" });
      location.hash = "#/p/" + pid + "/edit/" + copy.id;
    } catch (error) {
      if (ctx.alive) { els.dup.disabled = false; say(els.msg, false, error.message); }
    }
  });
  ctx.on(els.render, "click", async () => {
    els.render.disabled = true;
    try {
      await save.flush();
      if (await exportDialog(ctx, { pid, project, clipIds: [cid], formats: [fmt], lang: els.lang.value || project.language || "" }) && ctx.alive)
        say(els.msg, null, "Rendering " + fmt + ". Progress shows under Jobs in the top bar.");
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
        say(els.msg, true, "Captions translated.");
        els.lang.dispatchEvent(new Event("change"));
      } catch (error) { if (ctx.alive) say(els.msg, false, error.message); }
      return;
    }
    if (trackJob && job.id === trackJob.id) {
      trackJob = null;
      els.track.disabled = false;
      if (job.status !== "done") { say(els.msg, false, job.error || "Tracking stopped."); return; }
      try {
        const fresh = await ctx.api("/api/projects/" + pid);
        const next = fresh.clips.find((item) => item.id === cid);
        if (next && next.crop) clip.crop = { mode: "manual", keyframes: [], zoom: 1, y: 0.5, ...next.crop, split: splitOf(next.crop.split), rect: rectOf(next.crop.rect), layout: layoutOf(next.crop.layout) };
        say(els.msg, true, clip.crop.keyframes.length ? "Face track ready. Drag to adjust." : "No face found. Using blur.");
        selectedKf = -1;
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
  layout();
  loadMedia();
  const resetPanes = () => {
    for (const k of Object.keys(PANE)) { paneSize[k] = setPane(k, PANE[k][1]); store.set("clipx.pane." + k, ""); }
  };
  Header.cmds = { save: doSave, dup: () => els.dup.click(), snap: toggleSnap, fit: fitTl, panes: resetPanes };
  Header.draw();
  Header.check("snap", snapOn);
  await loadWords();
};

"use strict";
// clipx UI core: API, view context (cleanup), jobs poller, config.

const $ = (selector, root = document) => root.querySelector(selector);
function parseTags(value) {
  const tags = [];
  for (const token of value.split(/[,\s]+/u)) {
    const tag = token.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  if (value.trim() && !tags.length) throw new Error("Isi minimal satu tagar.");
  return tags.slice(0, 5);
}
function postFields(ctx, box, data = {}) {
  const tags = el("input", { class: "input", type: "text", value: (data.post_tags || []).join(", "), "aria-label": "Tagar (opsional, maksimal 5)", placeholder: "gta6, gta5, gameplaygta6" });
  const source = el("textarea", { class: "input", rows: 3, maxLength: 2200, value: Array.isArray(data.post_source) ? data.post_source.join("\n") : data.post_source || "", "aria-label": "Tautan sumber (satu per baris)", placeholder: "https://www.youtube.com/@channel\nhttps://www.tiktok.com/@channel" });
  const hint = el("span", { class: "hint", "aria-live": "polite" });
  const read = () => {
    const post_tags = parseTags(tags.value), post_source = [];
    for (const [index, line] of source.value.split(/\r?\n/).entries()) {
      const value = line.trim();
      if (!value) continue;
      let url;
      const error = "Baris sumber " + (index + 1) + ": tautan harus berupa URL http(s).";
      try { url = new URL(value); } catch { throw new Error(error); }
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || /\s/.test(value)) throw new Error(error);
      if (!post_source.includes(value)) post_source.push(value);
    }
    if (post_source.length > 5) throw new Error("Tautan sumber maksimal 5.");
    return { post_tags, post_source };
  };
  const preview = () => {
    try { const value = read(); hint.textContent = (value.post_tags.length ? value.post_tags.map((tag) => "#" + tag).join(" ") + ". " : "") + "Hanya 5 tagar pertama yang dipakai."; hint.className = "hint"; tags.setCustomValidity(""); source.setCustomValidity(""); }
    catch (error) { hint.textContent = error.message; hint.className = "msg bad"; }
  };
  for (const input of [tags, source]) ctx.on(input, "input", preview);
  box.append(el("div", { class: "field" }, el("label", {}, "Tagar (opsional, maksimal 5)", tags), hint),
    el("div", { class: "field" }, el("label", {}, "Tautan sumber (satu per baris)", source), el("span", { class: "hint", text: "Opsional. Maksimal 5 tautan, urutan tetap." })));
  preview();
  return { read, tags, source };
}
// Clip text helpers: advisory only, never part of save validation.
function titleIssues(title, hook = "") {
  title = String(title || "").trim();
  const issues = [], tokens = (text) => new Set(String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  if (!title) issues.push("Title is empty.");
  if ([...title].length > 60) issues.push("Longer than 60 characters; may be cut off.");
  const words = tokens(title), hookWords = tokens(hook), union = new Set([...words, ...hookWords]);
  if (union.size && [...words].filter((word) => hookWords.has(word)).length / union.size > 0.6) issues.push("Title repeats the hook.");
  const letters = title.match(/\p{L}/gu) || [];
  if (letters.length && letters.filter((letter) => letter === letter.toUpperCase() && letter !== letter.toLowerCase()).length > letters.length / 2) issues.push("More than half the letters are ALL CAPS.");
  return issues;
}
function drawTitleIssues(node, title, hook) {
  const issues = titleIssues(title, hook);
  node.textContent = issues.join(" ");
  node.hidden = !issues.length;
}
function drawHookScore(node, clip) {
  const score = clip.hook_score;
  node.hidden = !score || !Number.isInteger(score.verdict) || score.verdict < 0 || score.verdict > 100;
  node.className = "badge hook-score" + (score?.band === "WEAK" ? " warn" : score?.band === "STRONG" ? " ok" : "");
  node.textContent = node.hidden ? "" : "Hook " + score.verdict;
  node.title = node.hidden ? "" : "Hook text score: " + score.verdict + "/100" + (score.tip ? ". " + score.tip : "");
  node.setAttribute("aria-label", node.title);
}
// End clip text helpers.
function ask({ title, text = "", input = false, value = "", ok = "OK", danger = false, signal }) {
  if (signal?.aborted) return Promise.resolve(null);
  const opener = document.activeElement;
  const field = input ? el("input", { class: "input", type: "text", value, "aria-label": title, autofocus: true }) : null;
  const cancel = el("button", { class: "btn", type: "button", text: "Batal" });
  const accept = el("button", { class: "btn " + (danger ? "danger" : "primary"), type: "submit", text: ok });
  const form = el("form", { method: "dialog", class: "xd-in" },
    el("header", { class: "xd-head" }, el("h2", { id: "ask-title", text: title })),
    el("div", { class: "ask-body" }, ...(text ? [el("p", { id: "ask-text", text })] : []), ...(field ? [field] : [])),
    el("footer", { class: "xd-foot" }, cancel, accept));
  const dialog = el("dialog", { class: "xd ask", "aria-labelledby": "ask-title", ...(text ? { "aria-describedby": "ask-text" } : {}) }, form);
  return new Promise((resolve) => {
    let result = null;
    const abort = () => dialog.close();
    signal?.addEventListener("abort", abort, { once: true });
    cancel.addEventListener("click", () => dialog.close());
    form.addEventListener("submit", (event) => { event.preventDefault(); result = field ? field.value : true; dialog.close(); });
    form.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
    dialog.addEventListener("close", () => { signal?.removeEventListener("abort", abort); dialog.remove(); if (opener?.isConnected) opener.focus({ preventScroll: true }); resolve(result); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    (field || cancel).focus();
    if (field) field.select();
  });
}
function _inlineReleaseParts(text) {
  const parts = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g;
  let last = 0, match;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("**")) parts.push(el("strong", { text: tok.slice(2, -2) }));
    else if (tok.startsWith("*")) parts.push(el("em", { text: tok.slice(1, -1) }));
    else parts.push(el("code", { text: tok.slice(1, -1) }));
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
function renderUpdateNotes(box, rawText) {
  const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
  const nodes = [];
  let list = null;
  const flushList = () => { if (list) { nodes.push(list); list = null; } };
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) { flushList(); continue; }
    const heading = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (heading) {
      flushList();
      nodes.push(el("h4", { class: "upd-h" }, ..._inlineReleaseParts(heading[1])));
      continue;
    }
    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      if (!list) list = el("ul", { class: "upd-list" });
      const nested = /^\s{2,}[-*]\s+/.test(raw);
      list.append(el("li", nested ? { class: "sub" } : {}, ..._inlineReleaseParts(bullet[1])));
      continue;
    }
    flushList();
    nodes.push(el("p", { class: "upd-p" }, ..._inlineReleaseParts(trimmed)));
  }
  flushList();
  box.replaceChildren(...nodes);
}
const KIND = { template: "Terapkan template", import: "Ambil video", analyze: "Cari momen", typos: "Perbaiki ejaan", track: "Lacak wajah", cutout: "Hapus latar", "fill-subtitles": "Lengkapi caption", translate: "Terjemahkan", speakers: "Pisah pembicara", render: "Export", model: "Unduh model", update: "Pembaruan aplikasi" };
const DEFAULT_STYLE = {
  font: "Arial Black", size: 88, color: "#FFFFFF", active_color: "#FFD700", outline_color: "#101418",
  outline: 7, shadow: 2, bold: true, case: "as", x: 0.5, position: 0.78, max_words: 1, animation: "pop", words: {},
  active_mode: "color", fill: true, shadow_blur: 0, font_fallbacks: [],
};
const OUT_SIZE = { "9:16": [1080, 1920], "1:1": [1080, 1080], "16:9": [1920, 1080] };
const outSize = (fmt) => OUT_SIZE[fmt] || [1080, 1920];

// <preset-pure>
const STYLE_PRESETS = {
  caption: [
    { id: "clean", name: "Clean", category: "podcast", patch: { font: "Arial", size: 62, bold: false, color: "#FFFFFF", active_color: "#FFFFFF", outline: 0, shadow: 2, shadow_blur: 1, max_words: 6, animation: "none" } },
    { id: "bold", name: "Bold", category: "viral", patch: { font: "Arial Black", size: 92, bold: true, outline: 7, max_words: 3, animation: "none" } },
    { id: "highlight", name: "Highlight", category: "podcast", patch: { font: "Arial", size: 80, bold: true, color: "#FFFFFF", active_color: "#237A57", active_mode: "box", outline: 0, shadow: 0, max_words: 4, animation: "none" } },
    { id: "karaoke", name: "Karaoke", category: "viral", patch: { font: "Arial Black", size: 84, active_color: "#FFD166", outline: 4, max_words: 4, animation: "none" } },
    { id: "typewriter", name: "Typewriter", category: "sinematik", patch: { font: "Consolas", size: 66, bold: false, active_mode: "none", outline: 2, shadow: 0, max_words: 4, animation: "typewriter" } },
    { id: "serif", name: "Serif", category: "sinematik", patch: { font: "Georgia", size: 60, bold: false, active_mode: "none", outline: 0, shadow: 2, max_words: 5, animation: "none" } },
    { id: "handwritten", name: "Handwritten", category: "sinematik", patch: { font: "Ink Free", font_fallbacks: ["Ink Free", "Segoe Script", "Segoe Print", "Bradley Hand ITC"], size: 82, bold: false, active_mode: "none", outline: 2, shadow: 1, max_words: 4, animation: "none" } },
    { id: "neon", name: "Neon", category: "gaming", patch: { font: "Arial", size: 94, bold: true, active_mode: "none", fill: false, outline_color: "#64F5CF", outline: 2, shadow: 0, max_words: 3, animation: "none" } },
    { id: "glow", name: "Pijar", category: "gaming", patch: { font: "Arial", size: 84, bold: true, color: "#FFFFFF", active_color: "#F5C451", outline_color: "#196080", outline: 2, shadow: 4, shadow_blur: 8, max_words: 3, animation: "none" } },
    { id: "comic", name: "Komik", category: "viral", patch: { font: "Arial", size: 92, bold: true, color: "#F5C451", active_color: "#FFFFFF", outline_color: "#0B0C0E", outline: 6, shadow: 3, max_words: 3, animation: "pop" } },
    { id: "hormozi", name: "Hormozi", category: "viral", patch: { font: "Impact", font_fallbacks: ["Impact", "Arial Black"], size: 96, bold: true, case: "upper", color: "#FFFFFF", active_color: "#FFE600", outline_color: "#0C0C0E", outline: 8, shadow: 3, max_words: 2, animation: "slam" } },
    { id: "mrbeast", name: "MrBeast", category: "viral", patch: { font: "Impact", font_fallbacks: ["Impact", "Arial Black"], size: 104, bold: true, case: "upper", color: "#FFFFFF", active_color: "#39FF14", outline_color: "#0A0C0E", outline: 9, shadow: 4, max_words: 2, animation: "bounce" } },
    { id: "iman", name: "Iman Aesthetic", category: "sinematik", patch: { font: "Georgia", size: 74, bold: true, color: "#F5F5F5", active_color: "#F5C451", outline_color: "#0C0C0E", outline: 0, shadow: 3, shadow_blur: 5, max_words: 4, animation: "blur_in" } },
    { id: "abdaal", name: "Ali Clean Box", category: "podcast", patch: { font: "Segoe UI", font_fallbacks: ["Segoe UI", "Arial"], size: 74, bold: true, color: "#FFFFFF", active_color: "#2563EB", active_mode: "box", outline: 0, shadow: 0, max_words: 4, animation: "rise" } },
    { id: "gaming_rgb", name: "Gaming Cyber", category: "gaming", patch: { font: "Impact", font_fallbacks: ["Impact", "Arial Black"], size: 94, bold: true, case: "upper", color: "#FFFFFF", active_color: "#00F0FF", outline_color: "#0A192F", outline: 7, shadow: 3, shadow_blur: 6, max_words: 2, animation: "shake" } },
    { id: "podcast_pro", name: "Podcast Pro", category: "podcast", patch: { font: "Bahnschrift", font_fallbacks: ["Bahnschrift", "Segoe UI", "Arial"], size: 76, bold: true, color: "#EAECEF", active_color: "#FFD166", outline_color: "#101418", outline: 3, shadow: 2, max_words: 4, animation: "slide_left" } },
    { id: "fire_red", name: "Alert Merah", category: "viral", patch: { font: "Arial Black", size: 92, bold: true, case: "upper", color: "#FFFFFF", active_color: "#DC2626", active_mode: "box", outline: 0, shadow: 0, max_words: 2, animation: "pop" } },
    { id: "kpop_dream", name: "K-Pop Dream", category: "sinematik", patch: { font: "Trebuchet MS", font_fallbacks: ["Trebuchet MS", "Segoe UI", "Arial"], size: 76, bold: true, color: "#FFF5FA", active_color: "#FF7AD9", outline_color: "#3B0764", outline: 3, shadow: 3, shadow_blur: 8, max_words: 4, animation: "glow_pulse" } },
    { id: "cinema_sub", name: "Film Serif", category: "sinematik", patch: { font: "Georgia", size: 58, bold: false, color: "#F8FAFC", active_color: "#F8FAFC", active_mode: "none", outline_color: "#0C0C0E", outline: 2, shadow: 2, shadow_blur: 2, max_words: 6, animation: "fade" } },
    { id: "tiktok_pill", name: "Violet Box", category: "viral", patch: { font: "Segoe UI Black", font_fallbacks: ["Segoe UI Black", "Arial Black"], size: 82, bold: true, color: "#FFFFFF", active_color: "#7C3AED", active_mode: "box", outline: 0, shadow: 0, max_words: 3, animation: "zoom" } },
  ],
  hook: [
    { id: "slam", name: "Slam", category: "viral", recommended_sfx: "slam_hit", patch: { animation: "slam", duration: 3.25, shape: "outline", font: "Arial", color: "#FFD166", box: "#100F0E", size: 100, y: .5 } },
    { id: "sticker", name: "Sticker", category: "viral", recommended_sfx: "pop_bubble", patch: { shape: "sticker", color: "#161616", box: "#FFFFFF", size: 88, padding: .18, radius: .08, tilt: -3 } },
    { id: "banner", name: "Banner", category: "podcast", recommended_sfx: "swoosh_soft", patch: { shape: "banner", color: "#FFFFFF", box: "#193C34", size: 78, padding: .22, y: .1 } },
    { id: "bubble", name: "Bubble", category: "viral", recommended_sfx: "pop_bubble", patch: { shape: "bubble", color: "#161616", box: "#FFFFFF", size: 78, padding: .22, radius: .35 } },
    { id: "big", name: "Big type", category: "sinematik", recommended_sfx: "boom_impact", patch: { shape: "none", color: "#FFFFFF", size: 160, letter_spacing: 0 } },
    { id: "marker", name: "Marker", category: "podcast", recommended_sfx: "ding_chime", patch: { shape: "marker", color: "#FFFFFF", box: "#287C61", size: 96, padding: .05 } },
    { id: "pill", name: "Pill", category: "podcast", recommended_sfx: "notify_ping", patch: { shape: "pill", color: "#151515", box: "#FFD166", size: 54, padding: .3, radius: 1 } },
    { id: "breaking", name: "Breaking News", category: "viral", recommended_sfx: "news_alert", patch: { animation: "slide_down", shape: "banner", font: "Arial Black", color: "#FFFFFF", box: "#DC2626", size: 76, padding: .22, y: .14 } },
    { id: "hormozi_hook", name: "Hormozi Punch", category: "viral", recommended_sfx: "boom_impact", patch: { animation: "slam", duration: 3.0, shape: "outline", font: "Impact", color: "#FFE600", box: "#0C0C0E", size: 108, y: .26 } },
    { id: "red_alert", name: "Peringatan", category: "viral", recommended_sfx: "vine_boom", patch: { animation: "shake", shape: "pill", font: "Arial Black", color: "#FFFFFF", box: "#E11D48", size: 62, padding: .28, radius: 1, y: .16 } },
    { id: "podcast_q", name: "Topik Podcast", category: "podcast", recommended_sfx: "whoosh_fast", patch: { animation: "slide_up", shape: "block", font: "Bahnschrift", color: "#111318", box: "#F5F6F8", size: 72, padding: .22, radius: .18, y: .18 } },
    { id: "tape_gold", name: "Label Emas", category: "viral", recommended_sfx: "pop_bubble", patch: { animation: "pop", shape: "box", font: "Arial Black", color: "#0C0C0E", box: "#F5C451", size: 78, padding: .14, radius: .08, tilt: -2, y: .2 } },
    { id: "gamer_clutch", name: "Gaming Clutch", category: "gaming", recommended_sfx: "glitch_cut", patch: { animation: "shake", shape: "outline", font: "Impact", color: "#00F0FF", box: "#09111E", size: 104, y: .22 } },
    { id: "cinema_title", name: "Judul Sinematik", category: "sinematik", recommended_sfx: "riser_whoosh", patch: { animation: "blur_in", shape: "none", font: "Georgia", color: "#F8FAFC", box: "#000000", size: 86, letter_spacing: 6, y: .22 } },
    { id: "dark_glass", name: "Kartu Gelap", category: "podcast", recommended_sfx: "swoosh_soft", patch: { animation: "blur_in", shape: "block", font: "Segoe UI", color: "#FFFFFF", box: "#0B0C0E", box_opacity: .72, size: 70, padding: .24, radius: .28, y: .18 } },
    { id: "green_hack", name: "Sorot Hijau", category: "podcast", recommended_sfx: "ding_chime", patch: { animation: "bounce", shape: "marker", font: "Arial Black", color: "#FFFFFF", box: "#16A34A", size: 88, padding: .08, y: .2 } },
    { id: "meme_quote", name: "Balon Meme", category: "viral", recommended_sfx: "notify_ping", patch: { animation: "pop", shape: "bubble", font: "Segoe UI", color: "#111111", box: "#FFFFFF", size: 68, padding: .24, radius: .25, y: .2 } },
    { id: "neon_violet", name: "Neon Violet", category: "gaming", recommended_sfx: "camera_shutter", patch: { animation: "slide_up", shape: "pill", font: "Arial Black", color: "#FFFFFF", box: "#7C3AED", size: 64, padding: .26, radius: 1, y: .18 } },
  ],
};
function presetPatch(kind, preset, fonts = null) {
  const item = typeof preset === "string" ? STYLE_PRESETS[kind]?.find((p) => p.id === preset) : preset;
  if (!item) throw new Error("Unknown style preset");
  const reset = kind === "caption" ? { color: "#FFFFFF", active_color: "#FFFFFF", active_mode: "color", fill: true, bold: true, outline_color: "#101418", shadow: 2, shadow_blur: 0, case: "as", font_fallbacks: [item.patch.font] }
    : { font: "Arial", animation: "none", box: "#000000", box_opacity: 1, radius: 0, tilt: 0, padding: 0, line_spacing: 0, letter_spacing: 0, align: "center" };
  const patch = { ...reset, ...item.patch };
  if (patch.font_fallbacks && fonts) {
    const resolved = patch.font_fallbacks.find((f) => fonts.some((name) => name.toLowerCase() === f.toLowerCase()));
    if (resolved) patch.font = resolved;
    else if (item.id === "handwritten") throw new Error("No handwritten font installed");
  }
  return patch;
}
function applyPreset(kind, style, preset, fonts = null) { return { ...style, ...presetPatch(kind, preset, fonts) }; }
function validatePresetStyle(kind, style) {
  const color = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  const number = (v, a, b) => typeof v === "number" && Number.isFinite(v) && v >= a && v <= b;
  const font = (v) => typeof v === "string" && !!v.trim() && v.length <= 80 && !/[,\r\n\\{}]/.test(v);
  if (!font(style.font) || !color(style.color)) return false;
  if (kind === "hook") return ["box", "block", "outline", "none", "sticker", "banner", "bubble", "marker", "pill"].includes(style.shape)
    && ["none", "slam", "bounce", "pop", "slide_up", "slide_down", "blur_in", "shake"].includes(style.animation ?? "none") && color(style.box) && number(style.size, 20, 200) && number(style.tilt ?? 0, -15, 15) && number(style.radius, 0, 1) && number(style.padding, 0, .5);
  return color(style.active_color) && color(style.outline_color) && number(style.size, 1, 500)
    && number(style.outline, 0, 50) && number(style.shadow, 0, 50) && number(style.shadow_blur ?? 0, 0, 10)
    && ["none", "color", "box"].includes(style.active_mode ?? "color") && typeof (style.fill ?? true) === "boolean"
    && ["none", "pop", "bounce", "fade", "rise", "zoom", "type", "typewriter", "slam", "slide_left", "slide_right", "blur_in", "shake", "glow_pulse"].includes(style.animation)
    && number(style.max_words, 1, 6) && (!style.font_fallbacks || Array.isArray(style.font_fallbacks) && style.font_fallbacks.length <= 8 && style.font_fallbacks.every(font));
}
function captionWordPreview(style, override = {}, active = false, scale = 1) {
  const mode = style.active_mode ?? "color", box = active && mode === "box", fill = style.fill !== false;
  const size = style.size * scale * (override.size ?? 1);
  return { color: fill ? override.color || (active && mode === "color" ? style.active_color : style.color) : "transparent",
    fontWeight: (override.bold ?? style.bold) ? "900" : "400",
    webkitTextStroke: style.outline * scale * 2 + "px " + style.outline_color,
    textShadow: style.shadow ? style.shadow * scale + "px " + style.shadow * scale + "px " + (style.shadow_blur || 0) * scale + "px rgba(0,0,0,.37)" : "none",
    background: box ? style.active_color : "transparent", boxShadow: box ? "0 0 0 " + size * .09 + "px " + style.active_color : "none" };
}
function typewriterText(text, elapsed, duration) {
  const chars = Array.from(text), count = Math.max(1, Math.min(chars.length, Math.floor(Math.max(0, elapsed) / Math.max(.001, duration) * chars.length) + 1));
  return chars.slice(0, count).join("");
}
function captionFont(style, fonts) {
  return [style.font, ...(style.font_fallbacks || [])].find((font) => fonts.some((name) => name.toLowerCase() === font.toLowerCase())) || style.font;
}
function hookSlamFrame(t, duration = 3.25, out = {}) {
  const enter = Math.min(.35, duration / 2), fade = Math.max(enter, duration - .5);
  const motion = t >= enter ? 0 : 2 ** (-10 * Math.max(0, t) / enter);
  out.scale = 1 + .8 * motion;
  out.alpha = Math.max(0, Math.min(1, (duration - t) / Math.max(.001, duration - fade)));
  out.motion = t < enter ? motion : 1 - out.alpha;
  return out;
}
// </preset-pure>

const PRESET_CATS = [
  ["all", "Semua"],
  ["viral", "Viral"],
  ["podcast", "Podcast"],
  ["gaming", "Gaming"],
  ["sinematik", "Sinematik"],
];

function presetPicker(kind, onPick, ctx = null) {
  const { root, els } = template("t-preset-picker");
  root.setAttribute("aria-label", kind === "caption" ? "Gaya caption" : "Gaya hook");
  const fonts = CONFIG.fonts || [], buttons = [];
  let activeCat = "all";
  const catBar = el("div", { class: "preset-cats", role: "tablist", "aria-label": "Kategori gaya" });
  const paintCats = () => {
    catBar.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cat === activeCat)));
    for (const b of buttons) {
      b.hidden = activeCat !== "all" && b.dataset.category !== activeCat;
      if (!b.hidden) b._paintPreset?.();
    }
  };
  for (const [id, label] of PRESET_CATS) {
    if (id !== "all" && !STYLE_PRESETS[kind].some((p) => p.category === id)) continue;
    const cb = el("button", { type: "button", class: "chip", "data-cat": id, text: label, "aria-pressed": String(id === activeCat) });
    const onCat = () => { activeCat = id; paintCats(); };
    if (ctx) ctx.on(cb, "click", onCat); else cb.addEventListener("click", onCat);
    catBar.append(cb);
  }
  if (catBar.children.length > 2) els.tiles.before(catBar);
  for (const preset of STYLE_PRESETS[kind]) {
    let patch;
    try { patch = presetPatch(kind, preset, fonts); } catch { continue; }
    const button = el("button", { class: "preset-tile", type: "button", "aria-pressed": "false", "data-preset": preset.id, "data-category": preset.category || "viral" });
    const sample = el("span", { class: "preset-sample", "aria-hidden": "true" });
    const s = { ...(kind === "caption" ? DEFAULT_STYLE : HOOK_DEFAULT), ...patch };
    if (kind === "caption") {
      sample.style.fontFamily = '"' + s.font + '"';
      const baseSize = Math.min(13.5, Math.max(11, s.size * .125));
      sample.style.fontSize = baseSize + "px";
      const toCase = s.case === "upper" ? (t) => t.toUpperCase() : s.case === "lower" ? (t) => t.toLowerCase() : (t) => t;
      ["Momen", "paling", "seru"].slice(0, Math.min(s.max_words, 3)).forEach((text) => sample.append(el("span", { class: "preset-word", text: toCase(text), style: "" })));
      [...sample.children].forEach((node, i) => Object.assign(node.style, captionWordPreview(s, {}, i === 1, .125)));
      button._paintPreset = () => {
        if (!sample.clientWidth) return;
        sample.style.fontSize = baseSize + "px";
        const maxW = sample.clientWidth - 12;
        if (maxW > 0 && sample.scrollWidth > maxW) {
          sample.style.fontSize = Math.max(9, Math.floor(baseSize * (maxW / sample.scrollWidth) * 10) / 10) + "px";
        }
      };
    } else {
      const stage = el("span", { class: "preset-hook-stage" }), node = el("span", { class: "hook" });
      stage.append(node); sample.append(stage);
      // Paint only after layout gives the preview stage a real width.
      button._paintPreset = () => {
        if (!stage.clientWidth) return;
        paintHook(node, { ...s, y: .5 }, "Jangan lewatkan", Math.min(.105, Math.max(.07, stage.clientWidth / 1200)));
      };
    }
    const labels = {
      clean: "Bersih", bold: "Tebal", highlight: "Kotak", typewriter: "Mesin ketik", serif: "Serif",
      handwritten: "Tulisan tangan", neon: "Neon", glow: "Pijar", comic: "Komik",
      hormozi: "Hormozi", mrbeast: "MrBeast", iman: "Iman Aesthetic", abdaal: "Ali Clean Box",
      gaming_rgb: "Gaming Cyber", podcast_pro: "Podcast Pro", fire_red: "Alert Merah",
      kpop_dream: "K-Pop Dream", cinema_sub: "Film Serif", tiktok_pill: "Violet Box",
      slam: "Hentak", sticker: "Stiker", banner: "Banner", bubble: "Balon", big: "Teks besar", marker: "Stabilo", pill: "Kapsul",
      breaking: "Breaking News", hormozi_hook: "Hormozi Punch", red_alert: "Peringatan",
      podcast_q: "Topik Podcast", tape_gold: "Label Emas", gamer_clutch: "Gaming Clutch",
      cinema_title: "Judul Sinematik", dark_glass: "Kartu Gelap", green_hack: "Sorot Hijau",
      meme_quote: "Balon Meme", neon_violet: "Neon Violet",
    };
    button.append(sample, el("span", { class: "preset-name", text: labels[preset.id] || preset.name }));
    const pick = () => { onPick(presetPatch(kind, preset, fonts), preset); };
    if (ctx) ctx.on(button, "click", pick); else button.addEventListener("click", pick);
    buttons.push(button); els.tiles.append(button);
  }
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      if (els.tiles.clientWidth > 0) for (const button of buttons) button._paintPreset?.();
    });
    observer.observe(els.tiles);
    if (ctx) ctx.defer(() => observer.disconnect());
  }
  const refresh = (style, disabled = false) => {
    for (const button of buttons) {
      const patch = presetPatch(kind, button.dataset.preset, fonts);
      const equal = Object.entries(patch).every(([key, value]) => JSON.stringify(style[key] ?? (kind === "caption" ? DEFAULT_STYLE[key] : HOOK_DEFAULT[key])) === JSON.stringify(value));
      button.setAttribute("aria-pressed", String(equal)); button.disabled = disabled;
      button._paintPreset?.();
    }
  };
  return { root, refresh };
}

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
    "aria-label": (range.getAttribute("aria-label") || (range.labels && range.labels[0] ? range.labels[0].textContent.trim() : "Nilai")) + (unit ? " (" + unit.trim() + ")" : "") });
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

// Hook layout mirrors captions._hook_layout: explicit lines, disjoint boxes, 7% side margins.
const HOOK_DEFAULT = { enabled: false, duration: 3, font: "Arial", size: 84, color: "#FFFFFF", box: "#000000", box_opacity: 0.75, shape: "box", y: 0.22, line_spacing: 0, letter_spacing: 0, padding: 0.08, align: "center", radius: 0, tilt: 0, animation: "none" };
function hookShapeGeometry(boxes, shape, width, size, radius = 0) {
  let result = boxes.map((b) => [...b]), tail = null;
  if (["block", "sticker", "banner", "bubble", "pill"].includes(shape) && boxes.length) {
    const a = Math.min(...boxes.map((b) => b[0])), b = Math.min(...boxes.map((b) => b[1]));
    const c = Math.max(...boxes.map((b) => b[0] + b[2])), d = Math.max(...boxes.map((b) => b[1] + b[3]));
    result = [[a, b, c - a, d - b]];
  }
  if (shape === "banner" && result.length) result[0] = [0, result[0][1], width, result[0][3]];
  if (shape === "marker") result = result.map(([a, b, c, d]) => [a, b + d - size * .23, c, size * .23]);
  if (shape === "bubble" && result.length) {
    const [a, b, w, h] = result[0], t = Math.min(w * .15, size * .35), x = a + w * .22;
    tail = [[x, b + h - 1], [x, b + h + t], [x + t, b + h - 1]];
  }
  return { boxes: result.map(([x, y, w, h]) => ({ x, y, w, h, r: Math.min(w, h) / 2 * radius })), tail };
}
function rgba(hex, alpha) {
  const n = parseInt(String(hex).slice(1), 16) || 0;
  return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
}
// libass Fontsize = ascent + descent; CSS font-size = em. k converts one to the other, cached per font.
const fontK = new Map();
let fontCanvas = null;
function fontScale(font, bold = false) {
  const key = (bold ? "bold " : "") + font;
  if (fontK.has(key)) return fontK.get(key);
  let k = 1;
  try {
    fontCanvas = fontCanvas || document.createElement("canvas").getContext("2d");
    fontCanvas.font = (bold ? "bold " : "") + '100px "' + font + '"';
    const m = fontCanvas.measureText("H");
    const h = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    if (h > 0) k = 100 / h;
  } catch {}
  // Only cache once the face is loaded, or a fallback font's metrics would stick.
  if (!document.fonts || document.fonts.check((bold ? "bold " : "") + '100px "' + font + '"')) fontK.set(key, k);
  return k;
}
// px = preview px per 1920-base px (frameH / 1920).
function paintHook(node, hook, text, px) {
  const s = { ...HOOK_DEFAULT, ...hook };
  const size = s.size * px, o = size * 0.08, back = rgba(s.box, s.box_opacity);
  const boxed = ["box", "block", "sticker", "banner", "bubble", "marker", "pill"].includes(s.shape), pad = boxed ? size * s.padding : 0;
  const fontSize = size * fontScale(s.font, true), spacing = s.letter_spacing * px;
  // Measure and paint with one font stack/context. DOM font fallback/synthesis cannot diverge.
  const font = 'bold ' + fontSize + 'px "' + s.font + '", "Arial Black", sans-serif';
  fontCanvas = fontCanvas || document.createElement("canvas").getContext("2d");
  Object.assign(fontCanvas, { font, textAlign: "left", textBaseline: "alphabetic", letterSpacing: "0px" });
  const metrics = (value) => {
    const m = fontCanvas.measureText(value), extra = Math.max(0, Array.from(value).length - 1) * spacing;
    const left = Math.min(0, -(m.actualBoundingBoxLeft || 0)), right = Math.max(m.width, m.actualBoundingBoxRight || 0) + extra;
    return { left, width: right - left, ascent: m.actualBoundingBoxAscent || 0, descent: m.actualBoundingBoxDescent || 0 };
  };
  const measure = (value) => metrics(value).width;
  const width = Math.max(1, node.parentElement.clientWidth * 0.86 - 2 * pad), lines = [];
  for (const paragraph of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    let line = "";
    const clean = paragraph.replace(/\\/g, "").replace(/\{/g, "(").replace(/\}/g, ")");
    for (const word of clean.trim().split(/\s+/).filter(Boolean)) {
      if (line && measure(line + " " + word) > width) { lines.push(line); line = ""; }
      for (const char of (line ? " " : "") + word) {
        if (line && measure(line + char) > width) { lines.push(line.trimEnd()); line = ""; }
        line += char;
      }
    }
    lines.push(line.trim());
  }
  const measured = lines.map(metrics), blockWidth = Math.max(...measured.map((m) => m.width));
  const fm = fontCanvas.measureText("Hg"), ascent = fm.fontBoundingBoxAscent || size * .8;
  const descent = fm.fontBoundingBoxDescent || size * .2, base = (size - ascent - descent) / 2 + ascent;
  const overTop = Math.max(0, ...measured.map((m) => m.ascent - base));
  const overBottom = Math.max(0, ...measured.map((m) => base + m.descent - size));
  const lineHeight = size + overTop + overBottom, pitch = lineHeight + 2 * pad + s.line_spacing * px;
  const height = lineHeight + (lines.length - 1) * pitch + 2 * pad, widthPx = s.shape === "banner" ? node.parentElement.clientWidth : blockWidth + 2 * pad;
  const canvas = node.firstElementChild?.tagName === "CANVAS" ? node.firstElementChild : document.createElement("canvas");
  const ratio = globalThis.devicePixelRatio || 1;
  const slam = s.animation === "slam";
  const bleed = slam ? o + 12 * px : s.shape === "outline" ? o : s.shape === "none" ? 2 * px : s.shape === "bubble" ? size * .35 : 0;
  canvas.width = Math.max(1, Math.ceil((widthPx + 2 * bleed) * ratio));
  canvas.height = Math.max(1, Math.ceil((height + 2 * bleed) * ratio));
  Object.assign(canvas.style, { display: "block", width: widthPx + 2 * bleed + "px", height: height + 2 * bleed + "px", margin: -bleed + "px", pointerEvents: "none" });
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  context.translate(bleed, bleed);
  Object.assign(context, { font, textAlign: "left", textBaseline: "alphabetic", letterSpacing: spacing + "px" });
  const offset = s.shape === "banner" ? (widthPx - blockWidth - 2 * pad) / 2 : 0;
  const positions = measured.map((m, i) => ({ x: offset + pad + (s.align === "left" ? 0 : s.align === "right" ? blockWidth - m.width : (blockWidth - m.width) / 2), y: pad + i * pitch }));
  if (boxed) {
    context.fillStyle = back;
    context.beginPath();
    const geometry = hookShapeGeometry(positions.map((p, i) => [p.x - pad, p.y - pad, measured[i].width + 2 * pad, lineHeight + 2 * pad]), s.shape, widthPx, size, s.radius);
    for (const { x, y, w, h, r } of geometry.boxes) context.roundRect(x, y, w, h, r);
    if (geometry.tail) { context.moveTo(...geometry.tail[0]); geometry.tail.slice(1).forEach((p) => context.lineTo(...p)); context.closePath(); }
    context.fill();
  }
  context.fillStyle = s.color;
  if (s.shape === "outline") { context.strokeStyle = slam ? "#100f0e" : "#000"; context.lineWidth = 2 * o; context.lineJoin = "round"; }
  if (slam) { context.shadowColor = "#ff9933"; context.shadowOffsetX = 2 * px; context.shadowOffsetY = 3 * px; context.shadowBlur = 4 * px; }
  if (s.shape === "none") { context.shadowColor = back; context.shadowOffsetX = 2 * px; context.shadowOffsetY = 2 * px; }
  lines.forEach((line, i) => {
    const x = positions[i].x - measured[i].left, y = positions[i].y + overTop + base;
    if (s.shape === "outline") context.strokeText(line, x, y);
    context.fillText(line, x, y);
  });
  node.style.top = s.y * 100 + "%";
  node.style.maxWidth = "none";
  node.style.width = widthPx + "px";
  node.style.display = "block";
  node.style.padding = "0";
  node.style.background = "none";
  node.style.transform = "translate(-50%,-50%)" + (s.tilt ? " rotate(" + -s.tilt + "deg)" : "");
  node.replaceChildren(canvas);
  node._slam = slam ? { state: {}, px, duration: s.duration } : null;
  const hookClassMap = { bounce: "a-bounce", pop: "a-hook-pop", slide_up: "a-hook-slide-up", slide_down: "a-hook-slide-down", blur_in: "a-hook-blur-in", shake: "a-hook-shake" };
  canvas.className = hookClassMap[s.animation] || "";
  canvas.style.transform = ""; canvas.style.filter = ""; canvas.style.opacity = "";
}

let _sfxLibCache = null;
let _sfxLibPromise = null;
let _sfxAudio = null;
async function loadSfxLibrary() {
  if (_sfxLibCache) return _sfxLibCache;
  if (!_sfxLibPromise) {
    _sfxLibPromise = api("/api/sfx/library").then((data) => {
      _sfxLibCache = data?.sfx || [];
      return _sfxLibCache;
    }).catch((err) => { _sfxLibPromise = null; throw err; });
  }
  return _sfxLibPromise;
}
function playSfxPreview(url) {
  if (!url) return;
  try {
    if (_sfxAudio) { _sfxAudio.pause(); _sfxAudio.currentTime = 0; }
    else _sfxAudio = new Audio();
    _sfxAudio.src = url;
    _sfxAudio.play().catch(() => {});
  } catch {}
}

function animateHook(node, elapsed) {
  const cached = node._slam;
  if (!cached) return;
  const state = hookSlamFrame(elapsed, cached.duration, cached.state), canvas = node.firstElementChild;
  canvas.style.transform = "scale(" + state.scale + "," + (state.scale + .45 * state.motion) + ")";
  canvas.style.opacity = state.alpha;
  canvas.style.filter = "blur(" + 8 * cached.px * state.motion + "px) drop-shadow(0 " + -12 * cached.px * state.motion + "px rgba(255,209,102,.18)) drop-shadow(0 " + 12 * cached.px * state.motion + "px rgba(255,209,102,.18))";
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
  const active = new Set();
  const run = (key) => {
    const item = pending.get(key);
    if (!item) return undefined;
    clearTimeout(item.timer);
    pending.delete(key);
    const task = Promise.resolve(item.fn());
    active.add(task);
    task.then(() => active.delete(task), () => active.delete(task));
    return task;
  };
  return {
    call(key, fn) {
      const item = pending.get(key);
      if (item) clearTimeout(item.timer);
      pending.set(key, { fn, timer: setTimeout(() => run(key), ms) });
    },
    flush() { return Promise.all([...active, ...[...pending.keys()].map(run)]); },
    cancel() { for (const item of pending.values()) clearTimeout(item.timer); pending.clear(); },
  };
}

function editorPrefs() {
  const e = CONFIG.editor || {};
  return {
    enabled: e.autosave_enabled !== false,
    mode: e.autosave_mode === "interval" ? "interval" : "changes",
    changes: Math.max(1, Math.min(100, Number(e.autosave_changes) || 1)),
    minutes: Math.max(1, Math.min(60, Number(e.autosave_minutes) || 2)),
    undoLimit: Math.max(10, Math.min(2000, Number(e.undo_limit) || 100)),
  };
}

// Configurable auto-save queue shared by Project and Studio views.
function autoSaver(onState = () => {}) {
  const pending = new Map();
  const active = new Set();
  let debounceTimer = 0, intervalTimer = 0, changeCount = 0, lastSavedAt = 0;
  const emit = () => {
    const p = editorPrefs();
    onState({
      enabled: p.enabled, mode: p.mode, changes: p.changes, minutes: p.minutes,
      pendingCount: pending.size, changeCount, saving: active.size > 0, lastSavedAt,
    });
  };
  const clearDebounce = () => { if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = 0; } };
  const clearIntervalTimer = () => { if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = 0; } };
  const runKey = (key) => {
    const fn = pending.get(key);
    if (!fn) return undefined;
    pending.delete(key);
    const task = Promise.resolve(fn()).then(
      (res) => { lastSavedAt = Date.now(); return res; },
      (err) => { throw err; },
    );
    active.add(task);
    emit();
    task.finally(() => { active.delete(task); emit(); });
    return task;
  };
  const flush = () => {
    clearDebounce();
    changeCount = 0;
    const keys = [...pending.keys()];
    if (!keys.length && !active.size) { emit(); return Promise.resolve([]); }
    return Promise.all([...active, ...keys.map(runKey)]);
  };
  const syncSchedule = () => {
    clearIntervalTimer();
    const p = editorPrefs();
    if (p.enabled && p.mode === "interval") {
      intervalTimer = setInterval(() => { if (pending.size) flush(); }, p.minutes * 60000);
    }
    emit();
  };
  syncSchedule();
  return {
    call(key, fn, opts = {}) {
      pending.set(key, fn);
      if (opts.count !== false) changeCount += 1;
      const p = editorPrefs();
      clearDebounce();
      if (p.enabled && p.mode === "changes" && changeCount >= p.changes) {
        debounceTimer = setTimeout(() => { flush(); }, 400);
      } else if (p.enabled && p.mode === "interval" && !intervalTimer) {
        syncSchedule();
      }
      emit();
    },
    flush,
    syncSchedule,
    pendingCount: () => pending.size,
    cancel() {
      clearDebounce();
      clearIntervalTimer();
      pending.clear();
      changeCount = 0;
      emit();
    },
    teardown() {
      clearDebounce();
      clearIntervalTimer();
      if (editorPrefs().enabled) return flush();
      pending.clear();
      changeCount = 0;
      return Promise.resolve([]);
    },
  };
}

function formatAutosaveHint(s) {
  const tr = (t) => (typeof window.tr === "function" ? window.tr(t) : t);
  if (s.saving) return { text: tr("Menyimpan perubahan..."), cls: "autosave-hint saving", title: tr("Sedang menyimpan perubahan ke project") };
  if (!s.enabled) {
    if (s.pendingCount > 0) {
      return {
        text: tr("Auto-save: Nonaktif") + " · " + s.pendingCount + " " + tr("belum disimpan"),
        cls: "autosave-hint warn",
        title: tr("Auto-save dimatikan. Klik untuk menyimpan sekarang (Ctrl+S), atau atur di Settings -> Tampilan & Shortcut."),
      };
    }
    return {
      text: tr("Auto-save: Nonaktif (manual)"),
      cls: "autosave-hint off",
      title: tr("Perubahan hanya disimpan saat menekan Simpan / Ctrl+S atau Ekspor. Klik untuk membuka pengaturan."),
    };
  }
  const modeText = s.mode === "interval"
    ? tr("Auto-save: tiap ") + s.minutes + " " + tr("menit")
    : (s.changes === 1 ? tr("Auto-save: Aktif") : tr("Auto-save: tiap ") + s.changes + " " + tr("perubahan"));
  if (s.pendingCount > 0 && s.mode === "changes" && s.changes > 1) {
    return {
      text: modeText + " (" + Math.min(s.changeCount, s.changes) + "/" + s.changes + ")",
      cls: "autosave-hint pending",
      title: tr("Akan tersimpan otomatis setelah mencapai batas perubahan. Klik untuk menyimpan sekarang."),
    };
  }
  if (s.pendingCount > 0 && s.mode === "interval") {
    return {
      text: modeText + " · " + tr("menunggu"),
      cls: "autosave-hint pending",
      title: tr("Menunggu jadwal auto-save berikutnya. Klik untuk menyimpan sekarang."),
    };
  }
  return {
    text: modeText,
    cls: "autosave-hint on",
    title: tr("Auto-save aktif. Klik untuk mengatur jadwal atau mode penyimpanan di Settings."),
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
  el.textContent = ({ "Saving...": "Menyimpan...", "Saved.": "Tersimpan." })[text] || text || "";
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

// <gallery-pure>
function galleryQuery({ q = "", range = "all", sort = "newest", offset = 0, limit = 48 } = {}) {
  return new URLSearchParams({ q: String(q).trim().slice(0, 500),
    range: ["all", "today", "week"].includes(range) ? range : "all",
    sort: ["newest", "score", "duration"].includes(sort) ? sort : "newest",
    offset: Math.max(0, Math.floor(Number(offset) || 0)), limit: Math.max(1, Math.min(200, Math.floor(Number(limit) || 48))) }).toString();
}
function galleryModel(item) {
  return { ...item, title: item.title || "Deleted clip", missing: !item.exists,
    editUrl: item.editable ? "#/p/" + item.project_id + "/edit/" + item.clip_id : "",
    durationLabel: clock(item.duration), scoreLabel: "Score " + (Number(item.score) || 0),
    formatLabel: [item.format, item.variant, item.lang || "original"].filter(Boolean).join(" \u00b7 "),
    dateLabel: Number.isFinite(Date.parse(item.created)) ? new Date(item.created).toLocaleDateString() : "Unknown date" };
}
// </gallery-pure>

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
// <keyboard-pure>
const COMBO_PATTERN = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Delete|Backspace|Home|End|PageUp|PageDown|Insert|Comma|Period|Slash|Backslash|Semicolon|Quote|BracketLeft|BracketRight|Minus|Equal|Backquote)$/;
function parseCombo(combo) { return typeof combo === "string" && combo.length <= 40 && COMBO_PATTERN.test(combo) ? combo.split("+") : null; }
function eventCombo(event) {
  if (event.isComposing || event.key === "Dead" || event.key === "Unidentified" || event.getModifierState?.("AltGraph") || event.ctrlKey && event.metaKey) return "";
  const punctuation = { ",": "Comma", ".": "Period", "/": "Slash", "\\": "Backslash", ";": "Semicolon", "'": "Quote", "[": "BracketLeft", "]": "BracketRight", "-": "Minus", "=": "Equal", "`": "Backquote", " ": "Space" };
  const symbol = event.shiftKey && (/^Digit[0-9]$/.test(event.code || "") ? event.code.slice(5) : /^(Comma|Period|Slash|Backslash|Semicolon|Quote|BracketLeft|BracketRight|Minus|Equal|Backquote)$/.test(event.code || "") ? event.code : "");
  const key = symbol || (/^[a-z0-9]$/i.test(event.key) ? event.key.toUpperCase() : punctuation[event.key] || event.key);
  const combo = (event.ctrlKey || event.metaKey ? "Ctrl+" : "") + (event.altKey ? "Alt+" : "") + (event.shiftKey ? "Shift+" : "") + key;
  return parseCombo(combo) ? combo : "";
}
function bindingsFor(action, overrides = CONFIG.keybindings || {}) {
  return Object.hasOwn(overrides, action) ? (overrides[action] ? [overrides[action]] : []) : CONFIG.shortcuts?.[action]?.default || [];
}
function matches(event, action) { const combo = eventCombo(event); return !!combo && bindingsFor(action).includes(combo); }
function keyConflicts(action, combos, overrides = CONFIG.keybindings || {}) {
  return Object.keys(CONFIG.shortcuts || {}).filter((id) => id !== action && bindingsFor(id, overrides).some((combo) => combos.includes(combo)));
}
function shortcutText(action) { return bindingsFor(action).join(" / ") || "Unassigned"; }
// </keyboard-pure>
function setConfig(config) {
  CONFIG = config;
  const chip = $("#model-chip");
  chip.textContent = config.llm_ready ? config.provider + " / " + (config.model || "tanpa model") : "Belum ada model AI";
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
    if (!menus) return;
    menus.querySelectorAll("[data-cmd]").forEach((node) => { node.hidden = !this.cmds[node.dataset.cmd]; });
    menus.querySelectorAll("hr[data-for]").forEach((node) => { node.hidden = !this.cmds[node.dataset.for]; });
    menus.querySelectorAll(".menu[data-for]").forEach((node) => { node.hidden = !node.querySelector("[data-cmd]:not([hidden])"); });
    menus.querySelectorAll('[data-cmd="save"] kbd').forEach((node) => { node.textContent = shortcutText("save"); });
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
    role: "combobox", "aria-expanded": "true", "aria-controls": uid + "-l", "aria-autocomplete": "list", "aria-label": "Cari bahasa" });
  const list = el("div", { class: "lp-list", role: "listbox", id: uid + "-l", "aria-label": "Bahasa" });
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
    if (!items.length) groups.push(el("div", { class: "lp-none", text: "Bahasa tidak ditemukan" }));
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
  const button = el("button", { class: "btn small font-ref", type: "button", title: "Muat ulang font terpasang", "aria-label": "Perbarui daftar font" });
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

// Floating cursor-hover tooltip for [data-tip] icon controls (including disabled .tl-bar buttons).
(() => {
  if (typeof document === "undefined") return;
  let tipEl = null, activeEl = null, showRaf = 0;
  const ensureTip = () => {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = document.createElement("div");
    tipEl.className = "ui-tip";
    tipEl.setAttribute("role", "tooltip");
    tipEl.hidden = true;
    document.body.append(tipEl);
    return tipEl;
  };
  const hideTip = () => {
    cancelAnimationFrame(showRaf);
    activeEl = null;
    if (!tipEl) return;
    tipEl.classList.remove("show");
    tipEl.hidden = true;
  };
  const findTarget = (event) => {
    const direct = event.target?.closest?.("[data-tip]");
    if (direct && direct.dataset.tip) return direct;
    const bar = event.target?.closest?.(".tl-bar");
    if (!bar) return null;
    const x = event.clientX, y = event.clientY;
    for (const node of bar.querySelectorAll("[data-tip]")) {
      if (!node.dataset.tip) continue;
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return node;
    }
    return null;
  };
  const showTip = (node) => {
    const raw = node.dataset.tip || "";
    if (!raw) { hideTip(); return; }
    const text = typeof window.tr === "function" ? window.tr(raw) : raw;
    const tip = ensureTip();
    const wasShown = tip.classList.contains("show") && !tip.hidden;
    tip.textContent = text;
    tip.hidden = false;
    const r = node.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = Math.round(r.left + r.width / 2 - tw / 2);
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    let top = Math.round(r.top - th - 6);
    if (top < 8) top = Math.round(r.bottom + 6);
    tip.style.left = left + "px";
    tip.style.top = top + "px";
    activeEl = node;
    if (!wasShown) {
      cancelAnimationFrame(showRaf);
      showRaf = requestAnimationFrame(() => { if (activeEl === node && tipEl) tipEl.classList.add("show"); });
    }
  };
  const sync = (event) => {
    const target = findTarget(event);
    if (!target) { if (activeEl) hideTip(); return; }
    const raw = target.dataset.tip || "";
    const text = typeof window.tr === "function" ? window.tr(raw) : raw;
    if (target === activeEl && tipEl && !tipEl.hidden && tipEl.textContent === text) return;
    showTip(target);
  };
  document.addEventListener("mousemove", sync, true);
  document.addEventListener("mouseover", sync, true);
  document.addEventListener("mouseleave", hideTip);
  document.addEventListener("pointerdown", hideTip, true);
  document.addEventListener("scroll", hideTip, true);
  document.addEventListener("wheel", hideTip, { capture: true, passive: true });
  window.addEventListener("blur", hideTip);
})();

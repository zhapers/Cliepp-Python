// Mirrors clipx/timeline.py line for line; parity is checked against shared vectors.
(function (root) {
  "use strict";
  const ID = /^[a-z0-9_]{1,32}$/;
  const round = (x) => Math.floor(x + 0.5);
  const fail = (reason) => { throw new Error("timeline: " + reason); };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const get = (o, k, d) => (has(o, k) ? o[k] : d);
  const object = (value, allowed) => {
    const keys = allowed.split(" ");
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !keys.includes(k))) fail("object has unknown keys or is not an object");
    return value;
  };
  const number = (value, low, high, name) => {
    if (typeof value !== "number" || !Number.isFinite(value) || !(low <= value && value <= high)) fail(name + " out of range");
    return value;
  };
  const bool = (value) => { if (typeof value !== "boolean") fail("expected boolean"); return value; };
  const array = (value, low, high, name) => {
    if (!Array.isArray(value) || !(low <= value.length && value.length <= high)) fail(name + " has invalid count");
    return value;
  };

  function validate(value, start, end) {
    value = object(value, "magnet tracks segments audio speakers breaks blocks z captions");
    start = number(start, 0, Infinity, "start");
    end = number(end, start, Infinity, "end");
    if (end <= start) fail("end must follow start");
    const ids = new Set(), speakerIds = new Set(), tracks = [];
    const identity = (item) => {
      const name = item.id;
      if (typeof name !== "string" || !ID.test(name) || ids.has(name)) fail("invalid or duplicate id");
      ids.add(name);
      return name;
    };
    for (let item of array(value.tracks, 1, 12, "tracks")) {
      item = object(item, "id type name muted locked speaker color");
      const kind = item.type, name = item.name;
      if (!["video", "text", "overlay", "audio"].includes(kind) || typeof name !== "string" || !(1 <= [...name].length && [...name].length <= 40)) fail("invalid track type or name");
      const track = { id: identity(item), type: kind, name, muted: bool(get(item, "muted", kind === "video" && item.id !== "trk_main")), locked: bool(get(item, "locked", false)) };
      if (kind === "text") {
        const speaker = item.speaker, color = get(item, "color", null);
        if (!Number.isInteger(speaker) || speaker < 1 || speaker > 6 || speakerIds.has(speaker)) fail("invalid or duplicate text speaker");
        if (color !== null && (typeof color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(color))) fail("invalid text color");
        speakerIds.add(speaker);
        track.speaker = speaker;
        track.color = color;
      } else if (has(item, "speaker") || has(item, "color")) fail("speaker and color are text-only");
      tracks.push(track);
    }
    const videos = tracks.filter((t) => t.type === "video");
    if (!videos.some((t) => t.id === "trk_main") || !speakerIds.has(1)) fail("needs trk_main video and speaker 1 text track");
    // Track ids have their own namespace; segments and audio share one.
    ids.clear();
    const magnet = bool(get(value, "magnet", true));
    const audioTracks = new Set(tracks.filter((t) => t.type === "audio").map((t) => t.id));
    const source = (item) => {
      const a = number(item.src_start, start, end, "src_start");
      const b = number(item.src_end, start, end, "src_end");
      if (b - a < 0.1 - 1e-9) fail("source range needs at least 0.1 s");
      return { id: identity(item), src_start: a, src_end: b, speed: number(get(item, "speed", 1), 0.5, 2, "speed"), volume: number(get(item, "volume", 1), 0, 2, "volume") };
    };
    const segments = [];
    for (let item of array(value.segments, 1, 30, "segments")) {
      item = object(item, "id src_start src_end speed volume mute effect transition_out gap track_id tl_start");
      const segment = source(item);
      const trackId = get(item, "track_id", "trk_main");
      if (!videos.some((t) => t.id === trackId)) fail("segment needs a video track");
      if (has(item, "track_id")) segment.track_id = trackId;
      if (trackId === "trk_main") { if (has(item, "tl_start")) fail("main segment cannot have tl_start"); }
      else {
        if (!has(item, "tl_start")) fail("extra segment needs tl_start");
        segment.tl_start = number(item.tl_start, 0, Infinity, "tl_start");
      }
      const effect = get(item, "effect", "none");
      if (!["none", "slow_zoom", "shake", "flash", "vivid"].includes(effect)) fail("invalid effect");
      const transition = object(get(item, "transition_out", {}), "type duration");
      const kind = get(transition, "type", "none");
      if (!["none", "fade", "fadewhite", "fadeblack", "slideleft"].includes(kind)) fail("invalid transition");
      const gap = number(get(item, "gap", 0), 0, 10, "gap");
      if (magnet && gap) fail("magnet requires zero gaps");
      if (trackId !== "trk_main" && (gap || kind !== "none")) fail("extra segments cannot have gaps or transitions");
      Object.assign(segment, { mute: bool(get(item, "mute", false)), effect, gap, transition_out: { type: kind, duration: number(get(transition, "duration", 0.3), 0.1, 2, "transition duration") } });
      segments.push(segment);
    }
    const audio = [];
    for (let item of array(get(value, "audio", []), 0, 20, "audio")) {
      item = object(item, "id track_id src_start src_end tl_start speed volume");
      if (!audioTracks.has(item.track_id)) fail("audio needs an audio track");
      audio.push({ ...source(item), track_id: item.track_id, tl_start: number(item.tl_start, 0, Infinity, "tl_start") });
    }
    const speakers = [];
    for (const span of array(get(value, "speakers", []), 0, 500, "speakers")) {
      if (!Array.isArray(span) || span.length !== 3 || !Number.isInteger(span[2]) || span[2] < 1 || span[2] > 6) fail("invalid speaker span");
      const a = number(span[0], 0, Infinity, "speaker start");
      const b = number(span[1], 0, Infinity, "speaker end");
      if (b <= a || (speakers.length && a < speakers[speakers.length - 1][1])) fail("speaker spans must be sorted and non-overlapping");
      speakers.push([a, b, span[2]]);
    }
    const breaks = array(get(value, "breaks", []), 0, 500, "breaks").map((t) => number(t, 0, Infinity, "break"));
    if (breaks.some((b, i) => i && b <= breaks[i - 1])) fail("breaks must be sorted and unique");
    const result = { magnet, tracks, segments, audio, speakers, breaks };
    const main = segments.filter((s) => (s.track_id || "trk_main") === "trk_main");
    if (!main.length) fail("needs a main segment");
    const total = plan(result, 30).total;
    for (const track of videos.filter((t) => t.id !== "trk_main")) {
      let previous = 0;
      for (const s of segments.filter((s) => s.track_id === track.id).sort((a, b) => a.tl_start - b.tl_start)) {
        const stop = s.tl_start + segmentFrames(s) / 30;
        if (stop > total + 1e-9) fail("extra segment outside main duration");
        if (s.tl_start < previous - 1e-9) fail("extra track segments overlap");
        previous = stop;
      }
    }
    const interval = (item, name) => {
      item = object(item, name === "block" ? "start end" : "start end track_id style");
      const a = item.start, b = item.end;
      if (![a, b].every((t) => typeof t === "number" && Number.isFinite(t)) || !(0 <= a && a < b && b <= total + 1e-9)) fail(name + " range out of bounds");
      return { start: a, end: b };
    };
    if (has(value, "blocks")) {
      const b = value.blocks;
      if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["hook", "logo", "banner"].includes(k))) fail("invalid block");
      result.blocks = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, interval(v, "block")]));
    }
    if (has(value, "z")) {
      const z = value.z;
      if (!Array.isArray(z) || z.length > 64 || z.some((k) => typeof k !== "string" || !ID.test(k)) || new Set(z).size !== z.length) fail("invalid z order");
      result.z = [...z];
    }
    if (has(value, "captions")) {
      const entries = value.captions;
      if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.keys(entries).length > 500) fail("invalid caption occurrence");
      result.captions = {};
      for (const [key, item] of Object.entries(entries)) {
        if (!/^[a-z0-9_]{1,32}:(?:0|[1-9][0-9]*)$/.test(key) || !main.some((s) => s.id === key.split(":")[0])) fail("invalid caption occurrence");
        const entry = interval(item, "caption");
        if (has(item, "track_id")) {
          if (!tracks.some((t) => t.type === "text" && t.id === item.track_id)) fail("caption needs a text track");
          entry.track_id = item.track_id;
        }
        if (has(item, "style")) { validateCaptionStyle(item.style); entry.style = { ...item.style }; }
        result.captions[key] = entry;
      }
    }
    return result;
  }

  const CAPTION_KEYS = "font size color active_color outline_color outline shadow bold case x position animation active_mode fill shadow_blur".split(" ");
  function validateCaptionStyle(s) {
    const bad = () => fail("invalid caption style");
    if (!s || typeof s !== "object" || Array.isArray(s) || Object.keys(s).some((k) => !CAPTION_KEYS.includes(k))) bad();
    for (const [k, v] of Object.entries(s)) {
      if (["bold", "fill"].includes(k) && typeof v !== "boolean") bad();
      if (k === "font" && (typeof v !== "string" || /[,\r\n\\{}]/.test(v))) bad();
      if (["color", "active_color", "outline_color"].includes(k) && (typeof v !== "string" || !/^#[0-9a-f]{6}$/i.test(v))) bad();
      const enums = { case: ["as", "lower", "upper", "title"], animation: ["none", "pop", "fade", "rise", "zoom", "type", "typewriter", "bounce"], active_mode: ["none", "color", "box"] };
      if (enums[k] && !enums[k].includes(v)) bad();
      const bounds = { size: [1, 500], outline: [0, 50], shadow: [0, 50], shadow_blur: [0, 10], x: [-Infinity, Infinity], position: [-Infinity, Infinity] };
      if (bounds[k] && (!["number", "string", "boolean"].includes(typeof v) || typeof v === "string" && !v.trim() || !Number.isFinite(Number(v)) || Number(v) < bounds[k][0] || Number(v) > bounds[k][1])) bad();
    }
  }
  const segmentFrames = (s) => Math.max(1, round((s.src_end - s.src_start) / s.speed * 30));
  function layerOrder(tl, overlays = []) {
    const defaults = [...tl.tracks.filter((t) => t.type === "video" && t.id !== "trk_main").map((t) => t.id),
      ...overlays.filter((o) => o.kind !== "text").map((o) => o.id), ...overlays.filter((o) => o.kind === "text").map((o) => o.id), "captions", "hook", "logo", "banner"];
    const z = tl.z || [];
    if (z.some((id) => !defaults.includes(id))) fail("unknown z id");
    return [...defaults.filter((id) => !z.includes(id)), ...z];
  }
  const videoWindows = (tl) => tl.segments.flatMap((s, i) => (s.track_id || "trk_main") === "trk_main" ? [] :
    [{ i, id: s.id, track_id: s.track_id, out_start: s.tl_start, out_end: s.tl_start + segmentFrames(s) / 30, src_start: s.src_start, src_end: s.src_end, speed: s.speed, effect: s.effect,
      volume: s.mute || tl.tracks.find((t) => t.id === s.track_id).muted ? 0 : s.volume }]);

  function plan(tl, fps) {
    fps = number(fps, 1e-9, Infinity, "fps");
    const indexed = tl.segments.map((s, i) => ({ s, i })).filter(({ s }) => (s.track_id || "trk_main") === "trk_main"), segs = indexed.map(({ s }) => s);
    const lengths = segs.map((s) => (s.src_end - s.src_start) / s.speed);
    const frames = lengths.map((t) => Math.max(1, round(t * fps)));
    const gaps = segs.map((s) => round((tl.magnet ? 0 : s.gap) * fps));
    const fades = segs.map(() => 0);
    for (let i = 0; i < segs.length - 1; i++) {
      if (segs[i].transition_out.type !== "none" && (tl.magnet || segs[i + 1].gap === 0)) {
        const duration = Math.min(segs[i].transition_out.duration, 0.4 * Math.min(lengths[i], lengths[i + 1]));
        fades[i] = Math.max(0, Math.min(round(duration * fps), frames[i] - 1, frames[i + 1] - 1));
      }
    }
    const runs = [];
    let pos = 0;
    segs.forEach((s, i) => {
      const start = pos + gaps[i];
      pos = start + frames[i] - fades[i];
      runs.push({ i: indexed[i].i, src_start: s.src_start, src_end: s.src_end, speed: s.speed, out_start: start / fps, frames: frames[i], gap: gaps[i] / fps, fade: fades[i] / fps, out_end: (start + frames[i]) / fps });
    });
    return { fps, runs, total: pos / fps };
  }

  function srcToOut(p, t) {
    const out = [];
    for (const r of p.runs) {
      if (!(r.src_start <= t && t < r.src_end)) continue;
      const o = r.out_start + (t - r.src_start) / r.speed;
      if (o < r.out_end) out.push(o);
    }
    return out.sort((a, b) => a - b);
  }

  function outToSrc(p, o) {
    let owner = null;
    for (const r of p.runs) if (r.out_start <= o) owner = r;
    if (!owner || o >= owner.out_end) return null;
    return Math.min(owner.src_end, owner.src_start + (o - owner.out_start) * owner.speed);
  }

  function remapWords(words, p, speakers = [], breaks = [], segments = [], captions = null) {
    if (captions && !Object.keys(captions).length) captions = null;
    const result = [];
    // Each run owns its break cursor, including duplicated source occurrences.
    for (const r of p.runs) {
      let previous = -Infinity;
      words.forEach((w, index) => {
        const mid = (w.s + w.e) / 2;
        if (!(r.src_start <= mid && mid < r.src_end)) return;
        const s = r.out_start + (Math.max(w.s, r.src_start) - r.src_start) / r.speed;
        const e = Math.min(r.out_end, r.out_start + (Math.min(w.e, r.src_end) - r.src_start) / r.speed);
        const low = Math.max(previous, r.src_start - 1e-9);
        const br = breaks.some((t) => low < t && t <= w.s);
        previous = w.s;
        if (e - s > 1e-6) {
          const span = speakers.find(([a, b]) => a <= mid && mid < b);
          const occ = captions ? segments[r.i].id + ":" + (w.i ?? index) : null;
          result.push([s, index, { ...w, s, e, sp: span ? span[2] : 1, br: br || Boolean(captions && has(captions, occ)), run: r.i, ...(captions ? { occ } : {}) }]);
        }
      });
    }
    return result.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  }

  function legacyPieces(clip) {
    const pieces = [];
    let pos = clip.start;
    for (const [a, b] of [...(clip.cuts || []), [clip.end, clip.end]]) {
      const points = [pos, ...(clip.splits || []).filter((t) => pos < t && t < a), a];
      // Pieces under 0.1 s cannot be segments; they are dropped (Python from_legacy does the same).
      for (let i = 1; i < points.length; i++) if (points[i] - points[i - 1] >= 0.1 - 1e-9) pieces.push([points[i - 1], points[i]]);
      pos = b;
    }
    return pieces;
  }

  // Throws "timeline: segments has invalid count" past 30 pieces; callers check migrateError first.
  function fromLegacy(clip) {
    const pieces = legacyPieces(clip);
    return validate({
      tracks: [
        { id: "trk_text_1", type: "text", name: "Teks Speaker 1", speaker: 1 },
        { id: "trk_media_1", type: "overlay", name: "Overlay" },
        { id: "trk_main", type: "video", name: "Video Utama" },
        { id: "trk_audio_1", type: "audio", name: "Audio & SFX" }],
      segments: pieces.map(([a, b], i) => ({ id: "s" + (i + 1), src_start: a, src_end: b })),
    }, clip.start, clip.end);
  }

  function foldable(tl, start = null, end = null) {
    const segs = tl.segments;
    if (tl.audio.length || tl.breaks.length || ["blocks", "z", "captions"].some((k) => has(tl, k)) || tl.segments.some((s) => (s.track_id || "trk_main") !== "trk_main") || tl.speakers.some((x) => x[2] !== 1) ||
        tl.tracks.some((t) => t.muted || t.color) ||
        segs.some((s) => s.speed !== 1 || s.volume !== 1 || s.mute || s.effect !== "none" || s.transition_out.type !== "none" || s.gap) ||
        segs.some((b, i) => i && b.src_start < segs[i - 1].src_end)) return null;
    start = start == null ? segs[0].src_start : start;
    end = end == null ? segs[segs.length - 1].src_end : end;
    const from = [start, ...segs.map((s) => s.src_end)], to = [...segs.map((s) => s.src_start), end];
    return from.map((a, i) => [a, to[i]]).filter(([a, b]) => b > a);
  }

  function length(clip, fps = 30) {
    const tl = clip.timeline;
    const legacy = (cuts) => clip.end - clip.start - cuts.reduce((sum, [a, b]) => sum + b - a, 0);
    if (tl == null) return legacy(clip.cuts || []);
    const cuts = foldable(tl, clip.start, clip.end);
    return cuts !== null ? legacy(cuts) : plan(tl, fps).total;
  }

  // Editor helpers (not in Python): pure, return new timelines.
  const MAX_SEGMENTS = 30, MAX_AUDIO = 20;
  const LIMIT = {
    migrate: "Klip ini punya lebih dari 30 potongan. Gabungkan beberapa potongan dulu sebelum memakai fitur timeline.",
    segments: "Timeline sudah punya 30 potongan video. Gabungkan atau hapus potongan dulu sebelum membelah lagi.",
    audio: "Timeline sudah punya 20 klip audio. Hapus klip audio dulu sebelum memisah audio lagi.",
  };
  const migrateError = (clip) => (legacyPieces(clip).length > MAX_SEGMENTS ? LIMIT.migrate : "");
  const copy = (tl) => JSON.parse(JSON.stringify(tl));
  const freeId = (tl, prefix) => {
    const used = new Set([...tl.segments, ...tl.audio, ...tl.tracks].map((x) => x.id));
    let n = 1;
    while (used.has(prefix + n)) n++;
    return prefix + n;
  };
  const nextSpeaker = (tl) => {
    const used = new Set(tl.tracks.filter((t) => t.type === "text").map((t) => t.speaker));
    for (let n = 1; n <= 6; n++) if (!used.has(n)) return n;
    return null;
  };
  const moveSegment = (tl, from, to) => {
    const next = copy(tl);
    const [seg] = next.segments.splice(from, 1);
    next.segments.splice(to, 0, seg);
    return next;
  };
  // Source-time split; both halves keep >= 0.1 s or nothing happens.
  const splitAt = (list, index, t, id) => {
    const item = list[index];
    if (!item || t - item.src_start < 0.1 - 1e-9 || item.src_end - t < 0.1 - 1e-9) return null;
    const tail = { ...JSON.parse(JSON.stringify(item)), id, src_start: t };
    item.src_end = t;
    if ("transition_out" in item) { tail.gap = 0; item.transition_out = { type: "none", duration: item.transition_out.duration }; }
    if ("tl_start" in item) tail.tl_start = item.tl_start + ("transition_out" in item ? segmentFrames(item) / 30 : (t - item.src_start) / item.speed);
    list.splice(index + 1, 0, tail);
    return list;
  };
  const splitSegment = (tl, index, t) => {
    if (tl.segments.length >= MAX_SEGMENTS) return null;
    const next = copy(tl);
    return splitAt(next.segments, index, t, freeId(next, "s")) ? next : null;
  };
  const splitAudio = (tl, index, t) => {
    if (tl.audio.length >= MAX_AUDIO) return null;
    const next = copy(tl);
    return splitAt(next.audio, index, t, freeId(next, "a")) ? next : null;
  };
  // Contract (e): detach = segment muted + new AudioClip at the run's out_start on the first audio track.
  const detachAudio = (tl, index, fps = 30) => {
    const track = tl.tracks.find((t) => t.type === "audio");
    const seg = tl.segments[index];
    if (!track || !seg || seg.mute || tl.audio.length >= MAX_AUDIO) return null;
    const next = copy(tl);
    next.segments[index].mute = true;
    next.audio.push({ id: freeId(next, "a"), track_id: track.id, src_start: seg.src_start, src_end: seg.src_end,
      tl_start: seg.tl_start ?? plan(tl, fps).runs.find((r) => r.i === index).out_start, speed: seg.speed, volume: seg.volume });
    return next;
  };
  // Assign source range [a, b] to speaker n: overlapping spans are trimmed, result stays sorted and disjoint.
  const setSpeaker = (spans, a, b, n) => {
    a = Math.max(0, a);
    const out = [];
    for (const [x, y, m] of spans) {
      if (y <= a || x >= b) { out.push([x, y, m]); continue; }
      if (x < a) out.push([x, a, m]);
      if (y > b) out.push([b, y, m]);
    }
    if (b > a && n !== 1) out.push([a, b, n]);
    return out.sort((p, q) => p[0] - q[0]);
  };
  // New track after the last one of its type (text: next free speaker). Mutates tl, returns the track or a reason string.
  const addTrack = (tl, type) => {
    if (tl.tracks.length >= 12) return "Maksimal 12 track. Hapus atau gabungkan track dulu.";
    const n = type === "text" ? nextSpeaker(tl) : null;
    if (type === "text" && !n) return "Maksimal 6 pembicara.";
    const same = tl.tracks.filter((t) => t.type === type), id = freeId(tl, "trk_" + type + "_");
    const track = type === "text" ? { id, type, name: "Teks Speaker " + n, muted: false, locked: false, speaker: n, color: null } : { id, type, name: (type === "video" ? "Video " : "Audio ") + (same.length + 1), muted: type === "video", locked: false };
    tl.tracks.splice(tl.tracks.indexOf(same[same.length - 1]) + 1, 0, track);
    return track;
  };
  // Text tracks for speakers ns (auto split): each missing speaker gets a track after the last text track. null past 12 tracks.
  const ensureSpeakerTracks = (tl, ns) => {
    const next = copy(tl);
    for (const n of [...new Set(ns)].sort((a, b) => a - b)) {
      const texts = next.tracks.filter((t) => t.type === "text");
      if (texts.some((t) => t.speaker === n)) continue;
      if (next.tracks.length >= 12) return null;
      const used = new Set(next.tracks.map((t) => t.id));
      const id = used.has("trk_text_" + n) ? freeId(next, "trk_text_") : "trk_text_" + n;
      next.tracks.splice(next.tracks.indexOf(texts[texts.length - 1]) + 1, 0, { id, type: "text", name: "Teks Speaker " + n, muted: false, locked: false, speaker: n, color: null });
    }
    return next;
  };
  // What the preview plays at out time o. Owner = out_to_src rule (incoming run owns a transition).
  // gap: true inside a magnet-off gap (black + silence); past the end src/segment are null and gap false.
  const previewAt = (tl, p, o) => {
    const src = outToSrc(p, o);
    if (src === null) {
      const gap = o >= 0 && o < p.total && p.runs.some((r) => r.gap > 0 && o >= r.out_start - r.gap - 1e-9 && o < r.out_start);
      return { src: null, segment: null, run: null, rate: null, effect: null, gap, volume: 0 };
    }
    let owner = null;
    for (const r of p.runs) if (r.out_start <= o) owner = r;
    const seg = tl.segments[owner.i], main = tl.tracks.find((t) => t.id === "trk_main");
    return { src, segment: seg.id, run: owner.i, rate: seg.speed, effect: seg.effect, gap: false, volume: seg.mute || main.muted ? 0 : seg.volume };
  };
  // Source time where run i hands over to the next one (its out time reaches next.out_start - next.gap); last run: src_end.
  const handoff = (p, i) => {
    const index = p.runs.findIndex((r) => r.i === i), r = p.runs[index], next = p.runs[index + 1];
    if (!next) return r.src_end;
    return Math.min(r.src_end, r.src_start + (next.out_start - next.gap - r.out_start) * r.speed);
  };
  // Detached audio as heard: muted audio tracks skipped, cut at plan.total (render amix duration=first).
  const audioWindows = (tl, p) => {
    const muted = new Set(tl.tracks.filter((t) => t.muted).map((t) => t.id));
    return tl.audio.flatMap((a) => {
      if (muted.has(a.track_id) || a.tl_start >= p.total) return [];
      return [{ id: a.id, out_start: a.tl_start, out_end: Math.min(p.total, a.tl_start + (a.src_end - a.src_start) / a.speed), src_start: a.src_start, speed: a.speed, volume: a.volume }];
    });
  };
  // Caption track per speaker: ASS layer 50 - rank among text tracks (top = 0), colour override, muted.
  const captionTracks = (tl) => new Map(tl.tracks.filter((t) => t.type === "text").map((t, rank) => [t.speaker, { layer: 50 - rank, color: t.color, muted: t.muted, id: t.id }]));
  // Message for a blocked action, "" when allowed.
  const limitError = (tl, kind) => (kind === "segments" ? tl.segments.length >= MAX_SEGMENTS : tl.audio.length >= MAX_AUDIO) ? LIMIT[kind] : "";

  const TL = { validate, plan, srcToOut, outToSrc, remapWords, fromLegacy, foldable, length, legacyPieces, migrateError, limitError, MAX_SEGMENTS, MAX_AUDIO, freeId, nextSpeaker, moveSegment, splitSegment, splitAudio, detachAudio, setSpeaker, addTrack, ensureSpeakerTracks, previewAt, handoff, audioWindows, captionTracks, layerOrder, videoWindows, segmentFrames, CAPTION_KEYS };
  root.TL = TL;
  if (typeof module !== "undefined") module.exports = TL;
})(typeof window !== "undefined" ? window : globalThis);

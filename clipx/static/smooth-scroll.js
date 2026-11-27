"use strict";
// Lightweight offline Lenis-style exponential inertia scroller for all scroll containers including timeline.
(() => {
  const SKIP_SELECTOR = ".tl-heads, .tl-ovs, .tl, .inspector-tabs, .tl-bar, textarea, select, [data-no-smooth]";
  const states = new WeakMap();

  const canScrollY = (el) => {
    if (!el || el.nodeType !== 1 || el.clientHeight <= 0) return false;
    if (el.scrollHeight <= el.clientHeight + 1) return false;
    const oy = getComputedStyle(el).overflowY;
    return oy === "auto" || oy === "scroll" || oy === "overlay";
  };

  const canConsumeY = (el, dy) => {
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) return false;
    return dy < 0 ? el.scrollTop > 0.5 : el.scrollTop < max - 0.5;
  };

  const findScrollTargetY = (start, dy) => {
    let node = start && start.nodeType === 1 ? start : start?.parentElement;
    let fallback = null;
    while (node && node !== document.documentElement) {
      if (node.matches?.(SKIP_SELECTOR)) return null;
      if (canScrollY(node)) {
        if (canConsumeY(node, dy)) return node;
        if (!fallback) fallback = node;
      }
      node = node.parentElement;
    }
    return fallback;
  };

  const ensureState = (el) => {
    let s = states.get(el);
    if (!s) {
      s = {
        cx: el.scrollLeft, tx: el.scrollLeft, ax: el.scrollLeft,
        cy: el.scrollTop, ty: el.scrollTop, ay: el.scrollTop,
        last: 0, raf: 0, lerp: 0.088,
      };
      states.set(el, s);
    }
    return s;
  };

  const stop = (el) => {
    const s = states.get(el);
    if (!s) return;
    if (s.raf) cancelAnimationFrame(s.raf);
    s.raf = 0;
    s.cx = s.tx = s.ax = el.scrollLeft;
    s.cy = s.ty = s.ay = el.scrollTop;
  };

  const startTick = (el, s) => {
    if (s.raf) return;
    s.last = performance.now();
    const tick = (now) => {
      if (!el.isConnected) { s.raf = 0; return; }
      const dt = Math.min(64, Math.max(4, now - s.last));
      s.last = now;
      const alpha = 1 - Math.exp(-s.lerp * (dt / 16.6667));
      let active = false;

      if (Math.abs(el.scrollLeft - s.ax) > 8) { s.cx = s.tx = s.ax = el.scrollLeft; }
      if (Math.abs(el.scrollTop - s.ay) > 8) { s.cy = s.ty = s.ay = el.scrollTop; }

      if (Math.abs(s.tx - s.cx) > 0.25) {
        s.cx += (s.tx - s.cx) * alpha;
        if (Math.abs(s.tx - s.cx) <= 0.25) s.cx = s.tx; else active = true;
        el.scrollLeft = s.cx;
        s.ax = el.scrollLeft;
      } else if (s.cx !== s.tx) {
        s.cx = s.tx; el.scrollLeft = s.tx; s.ax = el.scrollLeft;
      }

      if (Math.abs(s.ty - s.cy) > 0.25) {
        s.cy += (s.ty - s.cy) * alpha;
        if (Math.abs(s.ty - s.cy) <= 0.25) s.cy = s.ty; else active = true;
        el.scrollTop = s.cy;
        s.ay = el.scrollTop;
      } else if (s.cy !== s.ty) {
        s.cy = s.ty; el.scrollTop = s.ty; s.ay = el.scrollTop;
      }

      if (active) s.raf = requestAnimationFrame(tick);
      else s.raf = 0;
    };
    s.raf = requestAnimationFrame(tick);
  };

  const scrollBy = (el, dx, dy, discrete = true) => {
    if (!el || el.nodeType !== 1) return false;
    const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
    const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
    const s = ensureState(el);
    if (!s.raf || Math.abs(el.scrollLeft - s.ax) > 8) { s.cx = s.ax = el.scrollLeft; if (!s.raf) s.tx = el.scrollLeft; }
    if (!s.raf || Math.abs(el.scrollTop - s.ay) > 8) { s.cy = s.ay = el.scrollTop; if (!s.raf) s.ty = el.scrollTop; }
    const mult = discrete ? 1.08 : 1.0;
    s.lerp = discrete ? 0.088 : 0.15;
    const nextX = dx ? Math.max(0, Math.min(maxX, s.tx + dx * mult)) : s.tx;
    const nextY = dy ? Math.max(0, Math.min(maxY, s.ty + dy * mult)) : s.ty;
    const movedX = Math.abs(nextX - s.tx) >= 0.05 || Math.abs(s.cx - nextX) >= 0.35;
    const movedY = Math.abs(nextY - s.ty) >= 0.05 || Math.abs(s.cy - nextY) >= 0.35;
    if (!movedX && !movedY) return false;
    s.tx = nextX;
    s.ty = nextY;
    startTick(el, s);
    return true;
  };

  const normalizeDelta = (raw, mode, size) => {
    if (mode === 1) return raw * 36;
    if (mode === 2) return raw * size * 0.85;
    return raw;
  };

  document.addEventListener("pointerdown", (event) => {
    const target = event.target?.nodeType === 1 ? event.target : null;
    if (!target) return;
    let node = target;
    while (node && node !== document.documentElement) {
      if (states.has(node)) stop(node);
      node = node.parentElement;
    }
  }, { passive: true, capture: true });

  document.addEventListener("wheel", (event) => {
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target?.matches?.("input[type='number']:focus")) return;

    const tl = event.target?.closest?.(".tl-scroll");
    if (tl) {
      const dx = normalizeDelta(event.deltaX, event.deltaMode, tl.clientWidth);
      const dy = normalizeDelta(event.deltaY, event.deltaMode, tl.clientHeight);
      if (Math.abs(dx) > Math.abs(dy) && tl.scrollWidth > tl.clientWidth) {
        const discrete = event.deltaMode !== 0 || Math.abs(dx) >= 36;
        if (scrollBy(tl, dx, 0, discrete)) event.preventDefault();
        return;
      }
    }

    if (event.shiftKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const el = findScrollTargetY(event.target, event.deltaY);
    if (!el) return;
    const dy = normalizeDelta(event.deltaY, event.deltaMode, el.clientHeight);
    const discrete = event.deltaMode !== 0 || Math.abs(dy) >= 36;
    if (scrollBy(el, 0, dy, discrete)) event.preventDefault();
  }, { passive: false });

  window.ClieppSmoothScroll = { stop, scrollBy };
})();

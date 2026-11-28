"use strict";
// Hash router. Exactly one view is mounted; leaving it disposes its context and stops its media.

const ROUTES = [
  [/^#\/new$/, "new", "t-new", () => ({})],
  [/^#\/history$/, "new", "t-new", () => ({})],
  [/^#\/brand$/, "brand", "t-brand", () => ({})],
  [/^#\/gallery$/, "gallery", "t-gallery", () => ({})],
  [/^#\/p\/([a-z0-9]{6,16})$/, "studio", "t-studio", (m) => ({ pid: m[1] })],
  [/^#\/p\/([a-z0-9]{6,16})\/edit\/([a-z0-9]{6,16})$/, "studio", "t-studio", (m) => ({ pid: m[1], cid: m[2] })],
];
const NAV = { new: "new", history: "new", gallery: "gallery", studio: "new", brand: "brand" };

let current = null;
let routeSeq = 0;
let settling = Promise.resolve();
let settings = null, settingsReturn = "#/new";

function syncNav(activeNav) {
  document.querySelectorAll("[data-nav]").forEach((link) => {
    if (link.dataset.nav === activeNav) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

function closeSettings() {
  if (!settings) return;
  const { view, ctx, focus } = settings;
  settings = null;
  ctx.dispose();
  view.els.key.value = "";
  view.root.close();
  view.root.remove();
  syncNav(NAV[current?.name] || "");
  if (focus?.isConnected) focus.focus({ preventScroll: true });
}

function openSettings() {
  if (settings) return;
  settingsReturn = current?.hash || "#/new";
  const view = template("t-models"), ctx = context();
  settings = { view, ctx, focus: document.activeElement };
  syncNav("models");
  document.body.append(view.root);
  const close = () => { location.hash = settingsReturn; };
  ctx.on(view.els.settingsClose, "click", close);
  dismissDialog(ctx, view.root, close);
  view.root.showModal();
  Promise.resolve(VIEWS.models(view, ctx)).catch((error) => { if (ctx.alive) toast(error.message); });
}

function unmount() {
  if (!current) return Promise.resolve();
  const { root, ctx } = current;
  current = null;
  const settled = ctx.dispose();
  killMedia(root);
  root.querySelectorAll("img").forEach((img) => img.removeAttribute("src"));
  root.remove();
  return settled;
}

async function route() {
  const seq = ++routeSeq;
  const hash = location.hash || "#/new";
  if (hash === "#/models") {
    if (!current) { history.replaceState(null, "", "#/new"); await route(); history.replaceState(null, "", hash); }
    openSettings();
    return;
  }
  settingsReturn = hash;
  closeSettings();
  let match = null;
  for (const [pattern, name, tpl, params] of ROUTES) {
    const found = hash.match(pattern);
    if (found) { match = { name, tpl, params: params(found) }; break; }
  }
  if (!match) { location.replace("#/new"); return; }
  if (current?.hash === hash) return;
  if (match.name === "studio" && current?.name === "studio" && current.params.pid === match.params.pid) {
    await current.view.openClip?.(match.params.cid);
    history.replaceState(null, "", current.hash);
    return;
  }
  if (current?.beforeLeave && !await current.beforeLeave()) { history.replaceState(null, "", current.hash); return; }
  // Wait for the old view's pending saves so the next view loads fresh data.
  settling = Promise.all([settling, unmount()]);
  await settling;
  if (seq !== routeSeq) return;
  const view = template(match.tpl);
  const ctx = context();
  current = { root: view.root, view, ctx, name: match.name, params: match.params, hash };
  $("#main").append(view.root);
  closeMenus();
  syncNav(NAV[match.name]);
  document.body.dataset.route = match.name;
  const page = ({ new: "Beranda", history: "Beranda", gallery: "Hasil Export", brand: "Brand Kit", studio: "Studio Klip" })[match.name];
  Header.set(page);
  document.title = "Cliepp \u00b7 " + (window.tr ? window.tr(page) : page);
  Promise.resolve(VIEWS[match.name](view, ctx, match.params)).catch((error) => {
    if (error.name !== "AbortError" && ctx.alive) toast(error.message);
  });
  current.beforeLeave = () => view.beforeLeave ? view.beforeLeave() : true;
}

window.addEventListener("hashchange", route);

// Capture before inline editors stop bubbling. Save also commits fields that save on change/blur.
document.addEventListener("keydown", (event) => {
  if (settings && matches(event, "save")) { event.preventDefault(); settings.view.els.save.click(); return; }
  if (event.target.closest("[data-keyboard]")) { if (matches(event, "save")) event.preventDefault(); return; }
  if (!matches(event, "save")) return;
  event.preventDefault();
  if (!Header.cmds.save) return;
  event.stopImmediatePropagation();
  if (event.repeat) return;
  const focused = document.activeElement;
  if (focused?.matches("input, textarea, [contenteditable]")) {
    focused.blur();
    if (focused.isConnected) focused.focus({ preventScroll: true });
  }
  Promise.resolve(Header.cmds.save()).catch((error) => toast(error.message));
}, { capture: true });

// Top bar menus: one set of listeners for the app's lifetime; commands come from Header.cmds of the mounted view.
const topbar = $(".topbar");
Header.draw();
const menuItems = (pop) => [...pop.querySelectorAll("[role^=menuitem]:not([hidden])")];
function closeMenus(focusBtn) {
  topbar.querySelectorAll("[data-menu][aria-expanded=true]").forEach((btn) => {
    btn.setAttribute("aria-expanded", "false");
    btn.nextElementSibling.hidden = true;
    if (focusBtn) btn.focus({ preventScroll: true });
  });
}
function openMenu(btn, focusItem) {
  closeMenus();
  topbar.querySelectorAll("details.studio-project-tools[open]").forEach((d) => { d.open = false; });
  btn.setAttribute("aria-expanded", "true");
  const pop = btn.nextElementSibling;
  pop.hidden = false;
  if (focusItem) (menuItems(pop)[focusItem < 0 ? menuItems(pop).length - 1 : 0] || pop).focus?.({ preventScroll: true });
}
function runItem(node) {
  closeMenus(true);
  if (node.dataset.href) { location.hash = node.dataset.href; return; }
  const fn = Header.cmds[node.dataset.cmd];
  if (fn) fn();
}
topbar.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-menu]");
  if (btn) { btn.getAttribute("aria-expanded") === "true" ? closeMenus() : openMenu(btn, 0); return; }
  const item = event.target.closest(".menu-pop [role^=menuitem]");
  if (item && !item.disabled) runItem(item);
});
topbar.addEventListener("keydown", (event) => {
  const btn = event.target.closest("[data-menu]");
  const pop = event.target.closest(".menu-pop");
  const bar = [...topbar.querySelectorAll(".menus [data-menu]")].filter((node) => !node.closest(".menu").hidden);
  if (event.key === "Escape" && topbar.querySelector("[aria-expanded=true]")) { event.preventDefault(); closeMenus(true); return; }
  if (btn && ["ArrowDown", "Enter", " "].includes(event.key)) { event.preventDefault(); openMenu(btn, 1); return; }
  if (btn && event.key === "ArrowUp") { event.preventDefault(); openMenu(btn, -1); return; }
  const owner = btn || (pop && pop.previousElementSibling);
  const side = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (side && owner && bar.includes(owner)) {
    event.preventDefault();
    const next = bar[(bar.indexOf(owner) + side + bar.length) % bar.length];
    if (pop) openMenu(next, 1); else next.focus();
    return;
  }
  if (!pop || !pop.matches("[role=menu]")) return;
  const list = menuItems(pop), i = list.indexOf(document.activeElement);
  const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (move) { event.preventDefault(); list[(i + move + list.length) % list.length].focus(); }
  else if (event.key === "Home" || event.key === "End") { event.preventDefault(); list[event.key === "Home" ? 0 : list.length - 1].focus(); }
  else if (event.key === "Tab") closeMenus();
});
document.addEventListener("pointerdown", (event) => { if (!event.target.closest(".topbar .menu")) closeMenus(); });
window.addEventListener("blur", () => closeMenus());

// Desktop: the native title bar is gone, so the top bar drags the window and hosts min/max/close.
window.addEventListener("pywebviewready", () => {
  const win = (action, edge) => window.pywebview.api.win(action, edge || 0);
  const ctl = $("#winctl");
  const sync = () => win("state").then((max) => { document.body.classList.toggle("win-max", !!max); }).catch(() => {});
  document.body.classList.add("frameless");
  ctl.hidden = false;
  ctl.addEventListener("click", (event) => { const b = event.target.closest("[data-win]"); if (b) win(b.dataset.win).then(() => setTimeout(sync, 150)); });
  const bare = (t) => !t.closest("a, button, input, select, textarea, summary, .studio-project-tools, .menu, [role=menuitem], .chip-model, .clip-nav, .tb-acts, .tb-title .ibtn");
  let lastDown = 0;
  topbar.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !bare(event.target)) return;
    // The native move loop swallows the second click, so detect the double-click here.
    const now = performance.now();
    if (now - lastDown < 400) { lastDown = 0; win("max").then(() => setTimeout(sync, 150)); return; }
    lastDown = now;
    win("drag");
  });
  // Resize edges (hidden while maximized). Win32 hit codes: L10 R11 T12 TL13 TR14 B15 BL16 BR17.
  for (const [cls, hit] of [["l", 10], ["r", 11], ["t", 12], ["tl", 13], ["tr", 14], ["b", 15], ["bl", 16], ["br", 17]]) {
    const edge = el("div", { class: "win-rz " + cls, "aria-hidden": "true" });
    edge.addEventListener("pointerdown", (event) => { if (event.button === 0) win("resize", hit); });
    document.body.append(edge);
  }
  window.addEventListener("resize", sync);
  sync();
});
const updChip = $("#update-chip");
window.syncUpdateBadge = (info) => {
  if (!updChip || !info) return;
  const show = Boolean(info.staged || info.available);
  updChip.hidden = !show;
  if (!show) return;
  const ver = info.staged_version || info.latest_version || "";
  updChip.classList.toggle("ready", Boolean(info.staged));
  const raw = info.staged ? "Restart v" + ver : "Update v" + ver;
  updChip.textContent = typeof window.tr === "function" ? window.tr(raw) : raw;
  updChip.title = info.staged ? "Pembaruan siap dipasang. Klik untuk restart & terapkan." : "Versi baru tersedia. Klik untuk melihat detail.";
};
let updateDlg = null;
function openUpdateDialog() {
  if (updateDlg) return;
  const view = template("t-updater"), ctx = context(), { root: dlg, els } = view;
  const opener = document.activeElement;
  let info = null, busyApply = false;
  const close = () => {
    if (!updateDlg) return;
    updateDlg = null;
    ctx.dispose();
    dlg.close();
    dlg.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  updateDlg = { view, ctx, close };
  document.body.append(dlg);
  ctx.on(els.close, "click", close);
  ctx.on(els.later, "click", close);
  dismissDialog(ctx, dlg, close);
  dlg.showModal();

  const liveUpdateJob = () => [...Jobs.live.values()].find((j) => j.kind === "update");
  const draw = () => {
    if (!ctx.alive || !info) return;
    window.syncUpdateBadge(info);
    const cur = info.current_version || "0.1.0";
    const targetVer = info.staged ? info.staged_version : info.latest_version;
    const job = liveUpdateJob();
    const staged = Boolean(info.staged);
    els.title.textContent = tr(staged ? "Pembaruan Siap Dipasang" : info.available ? "Pembaruan Tersedia" : "Pembaruan Aplikasi");
    els.verBadge.textContent = targetVer ? "v" + targetVer : "v" + cur;
    els.verBadge.className = "badge wh-now " + (staged ? "ok" : info.available ? "warn" : "");
    els.verLine.textContent = targetVer && (staged || info.available)
      ? "v" + cur + " → v" + targetVer + (info.portable ? " · Mode Portable" : "")
      : tr("Aplikasi sudah menggunakan versi terbaru.") + " (v" + cur + ")";
    const mb = info.asset_size ? Math.max(1, Math.round(info.asset_size / 1048576)) : 0;
    const kindTag = info.update_kind === "patch" ? " \u00b7 Patch" : "";
    els.sizeBadge.textContent = mb ? mb + " MB" + kindTag : "";
    els.sizeBadge.hidden = !mb || staged;

    const noteRaw = [info.release_name && info.release_notes && !info.release_notes.includes(info.release_name) ? "## " + info.release_name : "", info.release_notes || ""].filter(Boolean).join("\n\n");
    if (noteRaw) { renderUpdateNotes(els.notes, noteRaw); els.notes.hidden = false; }
    else els.notes.hidden = true;

    if (job) {
      const pct = Math.max(0, Math.min(100, Math.round((job.progress || 0) * 100)));
      els.progWrap.hidden = false;
      els.progText.textContent = job.message || tr("Mengunduh pembaruan...");
      els.progPct.textContent = pct + "%";
      els.progBar.firstElementChild.style.width = pct + "%";
      els.progBar.setAttribute("aria-valuenow", String(pct));
      els.action.hidden = false;
      els.action.disabled = true;
      els.action.textContent = tr("Mengunduh...") + " " + pct + "%";
      els.action.dataset.mode = "busy";
      say(els.msg, null, "");
      return;
    }
    els.progWrap.hidden = true;
    if (staged) {
      els.action.hidden = false;
      els.action.disabled = busyApply;
      els.action.textContent = tr("Restart Aplikasi");
      els.action.dataset.mode = "apply";
      say(els.msg, true, "Pembaruan v" + targetVer + " siap! Klik Restart Aplikasi untuk menerapkan & memuat ulang versi terbaru.");
    } else if (info.available) {
      els.action.hidden = false;
      els.action.disabled = false;
      els.action.textContent = tr("Unduh Pembaruan");
      els.action.dataset.mode = "download";
      say(els.msg, null, info.error || "");
    } else {
      els.action.hidden = true;
      say(els.msg, info.error ? false : null, info.error || "");
    }
  };

  const refresh = async () => {
    try {
      let data = await api("/api/updater");
      if (!data.staged && (!data.release_notes || !data.available)) {
        try { data = await api("/api/updater/check", { method: "POST" }); } catch {}
      }
      if (!ctx.alive) return;
      info = data;
      draw();
    } catch (error) {
      if (ctx.alive) say(els.msg, false, error.message);
    }
  };
  ctx.defer(Jobs.on((job) => {
    if (job.kind !== "update" || !ctx.alive) return;
    if (["done", "error", "cancelled"].includes(job.status)) {
      if (job.status !== "done") {
        draw();
        say(els.msg, false, job.error || "Unduhan pembaruan dibatalkan.");
        return;
      }
      refresh();
      return;
    }
    draw();
  }));
  ctx.on(els.action, "click", async () => {
    const mode = els.action.dataset.mode;
    if (mode === "download") {
      els.action.disabled = true;
      say(els.msg, null, tr("Mengunduh pembaruan..."));
      try {
        await Jobs.run("/api/updater/install", {});
        draw();
      } catch (error) {
        if (ctx.alive) { els.action.disabled = false; say(els.msg, false, error.message); }
      }
    } else if (mode === "apply") {
      busyApply = true;
      els.action.disabled = true;
      els.later.disabled = true;
      say(els.msg, true, tr("Memasang pembaruan & memulai ulang aplikasi..."));
      try {
        const res = await api("/api/updater/apply", { method: "POST" });
        if (ctx.alive) say(els.msg, true, res.message || tr("Memasang pembaruan & memulai ulang aplikasi..."));
      } catch (error) {
        busyApply = false;
        els.later.disabled = false;
        if (ctx.alive) { draw(); say(els.msg, false, error.message); }
      }
    }
  });
  refresh();
}
if (updChip) updChip.addEventListener("click", openUpdateDialog);

let autoUpdateStarted = false;
Jobs.on((job) => {
  if (job.kind === "update" && job.status === "done") {
    api("/api/updater").then((info) => {
      window.syncUpdateBadge(info);
      if (info.staged && !updateDlg) {
        toast("Pembaruan v" + info.staged_version + " siap! Klik Restart Aplikasi untuk memasang & memuat ulang versi terbaru.", true);
        if (info.prefs?.auto_update && !settings) openUpdateDialog();
      }
    }).catch(() => {});
  }
});

function initCustomPickers() {
  const T = (s) => (typeof window.tr === "function" ? window.tr(s) : s);
  const SWATCHES = ["#ffffff", "#f5c451", "#ffd166", "#ff4d4d", "#22c55e", "#38bdf8", "#a855f7", "#ff6b9d", "#18181b", "#000000"];
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const parseHex = (v) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(v || "").trim());
    return m ? "#" + m[1].toLowerCase() : "";
  };
  const hexToRgb = (hex) => {
    const h = parseHex(hex) || "#f5c451";
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  };
  const rgbToHex = (r, g, b) => "#" + [r, g, b].map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, "0")).join("");
  const rgbToHsv = (r, g, b) => {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }
    return { h, s: max ? d / max : 0, v: max };
  };
  const hsvToRgb = (h, s, v) => {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  };

  let active = null; // { kind: "sel" | "clr", owner, trigger, wrap, pop, openedAt, picking }

  const closeActive = (restoreFocus = false) => {
    if (!active) return;
    const { owner, trigger, wrap, pop } = active;
    active = null;
    owner.classList.remove("ui-sel-open", "ui-clr-open");
    trigger?.classList.remove("ui-sel-open", "ui-clr-open");
    trigger?.setAttribute("aria-expanded", "false");
    wrap?.classList.remove("ui-sel-open", "ui-clr-open");
    pop.remove();
    const target = trigger && trigger.isConnected ? trigger : owner;
    if (restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
  };

  const placeFloat = (pop, anchor, minW = 168, maxW = 340, fixedW = 0) => {
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const pr = pop.getBoundingClientRect();
    const w = fixedW ? Math.min(vw - 16, fixedW) : Math.min(vw - 16, maxW, Math.max(minW, rect.width, pr.width));
    pop.style.width = w + "px";
    const measuredH = pop.getBoundingClientRect().height || pr.height || 260;
    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const flipUp = spaceBelow < Math.min(measuredH, 240) && spaceAbove > spaceBelow;
    const maxAvail = Math.max(120, (flipUp ? spaceAbove : spaceBelow) - 4);
    if (measuredH > maxAvail) pop.style.maxHeight = maxAvail + "px";
    const h = Math.min(measuredH, maxAvail);
    const top = flipUp ? Math.max(8, rect.top - 6 - h) : Math.min(vh - h - 8, rect.bottom + 6);
    const left = Math.max(8, Math.min(rect.left, vw - w - 8));
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  };

  const mountHost = (elRef) => elRef.closest("dialog[open]") || document.body;

  const openSelect = (sel) => {
    if (active?.owner === sel) { closeActive(true); return; }
    closeActive();
    const wrap = sel.closest(".isel");
    const pop = el("div", { class: "ui-sel-pop", role: "listbox", "aria-label": sel.getAttribute("aria-label") || sel.title || T("Pilihan") });
    const useSearch = sel.options.length > 10;
    let searchInp = null;
    if (useSearch) {
      searchInp = el("input", { type: "search", class: "input ui-sel-search", placeholder: T("Cari..."), "aria-label": T("Cari...") });
      pop.append(searchInp);
    }
    const list = el("div", { class: "ui-sel-list" });
    pop.append(list);

    const makeOptBtn = (opt) => {
      const selected = opt.value === sel.value;
      const btn = el("button", {
        type: "button",
        class: "ui-sel-opt",
        role: "option",
        "data-val": opt.value,
        "aria-selected": String(selected),
        disabled: opt.disabled,
      },
        el("span", { class: "ui-sel-lbl", text: opt.textContent }),
        el("span", {
          class: "ui-sel-tick",
          "aria-hidden": "true",
          innerHTML: '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        }));
      btn.addEventListener("click", () => {
        if (opt.disabled) return;
        const changed = sel.value !== opt.value;
        sel.value = opt.value;
        closeActive(true);
        if (changed) {
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      return btn;
    };

    const drawOptions = (query = "") => {
      const q = query.trim().toLowerCase();
      list.replaceChildren();
      let count = 0;
      for (const child of sel.children) {
        if (child.tagName === "OPTGROUP") {
          const matched = [...child.children].filter((opt) => !opt.hidden && (!q || opt.textContent.toLowerCase().includes(q)));
          if (!matched.length) continue;
          if (child.label) list.append(el("div", { class: "ui-sel-grp", text: child.label }));
          for (const opt of matched) { list.append(makeOptBtn(opt)); count++; }
        } else if (child.tagName === "OPTION" && !child.hidden) {
          if (q && !child.textContent.toLowerCase().includes(q)) continue;
          list.append(makeOptBtn(child));
          count++;
        }
      }
      if (!count) list.append(el("div", { class: "ui-sel-empty", text: T("Tidak ditemukan") }));
    };

    drawOptions("");
    sel.classList.add("ui-sel-open");
    wrap?.classList.add("ui-sel-open");
    mountHost(sel).append(pop);
    active = { kind: "sel", owner: sel, trigger: sel, wrap, pop, openedAt: performance.now(), picking: false };
    placeFloat(pop, wrap || sel, 168, 360);

    if (searchInp) {
      searchInp.addEventListener("input", () => {
        drawOptions(searchInp.value);
        placeFloat(pop, wrap || sel, 168, 360);
      });
    }

    pop.addEventListener("keydown", (event) => {
      const opts = [...list.querySelectorAll(".ui-sel-opt:not(:disabled)")];
      if (!opts.length) return;
      const cur = opts.indexOf(document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        opts[(cur + 1) % opts.length].focus({ preventScroll: false });
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        opts[(cur - 1 + opts.length) % opts.length].focus({ preventScroll: false });
      } else if (event.key === "Home" && document.activeElement !== searchInp) {
        event.preventDefault();
        opts[0].focus({ preventScroll: false });
      } else if (event.key === "End" && document.activeElement !== searchInp) {
        event.preventDefault();
        opts[opts.length - 1].focus({ preventScroll: false });
      } else if (event.key === "Enter" && document.activeElement === searchInp) {
        event.preventDefault();
        (list.querySelector('.ui-sel-opt[aria-selected="true"]:not(:disabled)') || opts[0]).click();
      } else if (event.key === "Tab") {
        closeActive(false);
      }
    });

    const chosen = list.querySelector('.ui-sel-opt[aria-selected="true"]:not(:disabled)');
    chosen?.scrollIntoView({ block: "nearest" });
    if (searchInp) searchInp.focus({ preventScroll: true });
    else (chosen || list.querySelector(".ui-sel-opt:not(:disabled)"))?.focus({ preventScroll: true });
  };

  const openColor = (inp, triggerBtn) => {
    if (active?.owner === inp) { closeActive(true); return; }
    closeActive();
    try {
      const anchor = triggerBtn || inp;
      const initialHex = parseHex(inp.value) || "#f5c451";
      let hsv = rgbToHsv(...hexToRgb(initialHex));
      if (hsv.s === 0) hsv.h = 42;

      const pop = el("div", { class: "ui-clr-pop", role: "dialog", "aria-label": inp.getAttribute("aria-label") || triggerBtn?.getAttribute("aria-label") || T("Pilih warna") });
      const thumb = el("span", { class: "ui-clr-thumb" });
      const sv = el("div", { class: "ui-clr-sv" }, thumb);
      const dot = el("span", { class: "ui-clr-dot" });
      const hthumb = el("span", { class: "ui-clr-hthumb" });
      const hue = el("div", { class: "ui-clr-hue" }, hthumb);
      const row = el("div", { class: "ui-clr-row" });

      if (typeof window.EyeDropper === "function") {
        const eye = el("button", { type: "button", class: "ibtn ui-clr-eye", title: T("Salin warna dari layar"), "aria-label": T("Salin warna dari layar") });
        eye.innerHTML = icon("eyedropper");
        eye.addEventListener("click", async () => {
          if (active) active.picking = true;
          try {
            const picked = await new window.EyeDropper().open();
            const hx = parseHex(picked?.sRGBHex);
            if (hx && active?.owner === inp) {
              hsv = rgbToHsv(...hexToRgb(hx));
              applyColor(true, true);
            }
          } catch {} finally {
            if (active) active.picking = false;
          }
        });
        row.append(eye);
      }
      row.append(dot, hue);

      const hexInp = el("input", { type: "text", class: "input mono ui-clr-hex", "aria-label": "Hex" });
      hexInp.maxLength = 7;
      hexInp.spellcheck = false;
      const rInp = el("input", { type: "number", class: "input mono ui-clr-ch", min: "0", max: "255", step: "1", "aria-label": "Red" });
      const gInp = el("input", { type: "number", class: "input mono ui-clr-ch", min: "0", max: "255", step: "1", "aria-label": "Green" });
      const bInp = el("input", { type: "number", class: "input mono ui-clr-ch", min: "0", max: "255", step: "1", "aria-label": "Blue" });
      const inputs = el("div", { class: "ui-clr-inputs" },
        el("label", { class: "ui-clr-field ui-clr-field-hex" }, el("span", { text: "HEX" }), hexInp),
        el("label", { class: "ui-clr-field" }, el("span", { text: "R" }), rInp),
        el("label", { class: "ui-clr-field" }, el("span", { text: "G" }), gInp),
        el("label", { class: "ui-clr-field" }, el("span", { text: "B" }), bInp));

      const swatches = el("div", { class: "ui-clr-swatches", role: "group", "aria-label": T("Warna cepat") });
      const swBtns = SWATCHES.map((swHex) => {
        const b = el("button", { type: "button", class: "ui-clr-sw", "aria-label": swHex, title: swHex });
        b.style.background = swHex;
        b.addEventListener("click", () => {
          const next = rgbToHsv(...hexToRgb(swHex));
          if (next.s > 0) hsv.h = next.h;
          hsv.s = next.s; hsv.v = next.v;
          applyColor(true, true);
        });
        swatches.append(b);
        return { hex: swHex, btn: b };
      });

      const applyColor = (emitInput, emitChange) => {
        const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
        const hex = rgbToHex(r, g, b);
        sv.style.backgroundColor = "hsl(" + Math.round(hsv.h) + ", 100%, 50%)";
        thumb.style.left = (hsv.s * 100).toFixed(2) + "%";
        thumb.style.top = ((1 - hsv.v) * 100).toFixed(2) + "%";
        hthumb.style.left = ((hsv.h / 360) * 100).toFixed(2) + "%";
        dot.style.backgroundColor = hex;
        if (document.activeElement !== hexInp) hexInp.value = hex.toUpperCase();
        if (document.activeElement !== rInp) rInp.value = String(Math.round(r));
        if (document.activeElement !== gInp) gInp.value = String(Math.round(g));
        if (document.activeElement !== bInp) bInp.value = String(Math.round(b));
        for (const sw of swBtns) sw.btn.setAttribute("aria-pressed", String(sw.hex === hex));
        if (emitInput && inp.value !== hex) {
          inp.value = hex;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (emitChange) {
          inp.value = hex;
          inp.dispatchEvent(new Event("change", { bubbles: true }));
        }
      };

      const bindPadDrag = (elTrack, onMove) => {
        let draggingId = null;
        const move = (clientX, clientY, emitInput, emitChange) => {
          const rect = elTrack.getBoundingClientRect();
          const fx = rect.width ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0;
          const fy = rect.height ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0;
          onMove(fx, fy);
          applyColor(emitInput, emitChange);
        };
        elTrack.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          draggingId = event.pointerId;
          elTrack.setPointerCapture(event.pointerId);
          move(event.clientX, event.clientY, true, false);
        });
        elTrack.addEventListener("pointermove", (event) => {
          if (draggingId === event.pointerId) move(event.clientX, event.clientY, true, false);
        });
        const done = (event) => {
          if (draggingId !== event.pointerId) return;
          draggingId = null;
          try { elTrack.releasePointerCapture(event.pointerId); } catch {}
          move(event.clientX, event.clientY, true, true);
        };
        elTrack.addEventListener("pointerup", done);
        elTrack.addEventListener("pointercancel", () => { draggingId = null; });
      };

      bindPadDrag(sv, (fx, fy) => { hsv.s = fx; hsv.v = 1 - fy; });
      bindPadDrag(hue, (fx) => { hsv.h = fx * 360; });

      hexInp.addEventListener("input", () => {
        const parsed = parseHex(hexInp.value);
        if (!parsed) return;
        const next = rgbToHsv(...hexToRgb(parsed));
        if (next.s > 0) hsv.h = next.h;
        hsv.s = next.s; hsv.v = next.v;
        applyColor(true, false);
      });
      hexInp.addEventListener("change", () => {
        const parsed = parseHex(hexInp.value);
        if (parsed) {
          const next = rgbToHsv(...hexToRgb(parsed));
          if (next.s > 0) hsv.h = next.h;
          hsv.s = next.s; hsv.v = next.v;
          applyColor(true, true);
        } else {
          hexInp.value = (parseHex(inp.value) || initialHex).toUpperCase();
        }
      });

      const syncFromRgb = (emitChange) => {
        const r = clamp(Number(rInp.value) || 0, 0, 255);
        const g = clamp(Number(gInp.value) || 0, 0, 255);
        const b = clamp(Number(bInp.value) || 0, 0, 255);
        const next = rgbToHsv(r, g, b);
        if (next.s > 0) hsv.h = next.h;
        hsv.s = next.s; hsv.v = next.v;
        applyColor(true, emitChange);
      };
      for (const cInp of [rInp, gInp, bInp]) {
        cInp.addEventListener("input", () => syncFromRgb(false));
        cInp.addEventListener("change", () => syncFromRgb(true));
      }

      pop.append(sv, row, inputs, swatches);
      applyColor(false, false);
      anchor.classList.add("ui-clr-open");
      if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "true");
      mountHost(anchor).append(pop);
      active = {
        kind: "clr",
        owner: inp,
        trigger: anchor,
        wrap: triggerBtn?.closest(".ui-clr-wrap") || null,
        pop,
        openedAt: performance.now(),
        picking: false,
      };
      placeFloat(pop, anchor, 256, 256, 256);
      hexInp.focus({ preventScroll: true });
    } catch (err) {
      console.error("openColor failed:", err);
      closeActive(false);
    }
  };

  const valDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  const disDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "disabled");
  const hidDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hidden");

  const upgradeColorInput = (inp) => {
    if (!inp || inp.tagName !== "INPUT" || inp.type !== "color" || inp.dataset.uiClr === "1" || inp.hasAttribute("data-native-color") || !inp.parentNode) return;
    inp.dataset.uiClr = "1";
    const label = inp.getAttribute("aria-label")
      || (inp.id && document.querySelector('label[for="' + CSS.escape(inp.id) + '"]')?.textContent?.trim())
      || T("Pilih warna");
    const wrap = el("span", { class: "ui-clr-wrap" });
    const fill = el("span", { class: "ui-clr-fill" });
    const btn = el("button", { type: "button", class: "ui-clr-btn", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-label": label }, fill);
    if (inp.id) btn.dataset.clrFor = inp.id;
    inp.replaceWith(wrap);
    wrap.append(inp, btn);
    inp.classList.add("ui-clr-native");
    inp.tabIndex = -1;
    inp.setAttribute("aria-hidden", "true");

    const syncBtn = () => {
      fill.style.backgroundColor = parseHex(valDesc.get.call(inp)) || "#f5c451";
      btn.disabled = Boolean(disDesc.get.call(inp));
      wrap.hidden = Boolean(hidDesc.get.call(inp));
    };

    Object.defineProperties(inp, {
      value: {
        configurable: true,
        get() { return valDesc.get.call(this); },
        set(v) { valDesc.set.call(this, v); syncBtn(); },
      },
      disabled: {
        configurable: true,
        get() { return disDesc.get.call(this); },
        set(v) { disDesc.set.call(this, v); syncBtn(); },
      },
      hidden: {
        configurable: true,
        get() { return hidDesc.get.call(this); },
        set(v) { hidDesc.set.call(this, v); syncBtn(); },
      },
    });

    syncBtn();
    inp.addEventListener("input", syncBtn);
    inp.addEventListener("change", syncBtn);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!btn.disabled) openColor(inp, btn);
    });
    inp.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!btn.disabled) openColor(inp, btn);
    });
  };

  const upgradeColorInputs = (root) => {
    if (!root) return;
    if (root.matches?.('input[type="color"]')) upgradeColorInput(root);
    root.querySelectorAll?.('input[type="color"]').forEach(upgradeColorInput);
  };

  upgradeColorInputs(document);
  if (document.body) {
    new MutationObserver((list) => {
      for (const m of list) {
        for (const node of m.addedNodes) {
          if (node.nodeType === 1) upgradeColorInputs(node);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    const sel = event.target.closest("select:not([data-native-select])");
    if (!sel || sel.disabled || sel.hidden || sel.multiple) return;
    event.preventDefault();
    sel.focus({ preventScroll: true });
    openSelect(sel);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && active) {
      event.preventDefault();
      event.stopPropagation();
      closeActive(true);
      return;
    }
    const sel = event.target.closest("select:not([data-native-select])");
    if (sel && !sel.disabled && !sel.hidden && !sel.multiple && [" ", "Enter", "ArrowDown", "ArrowUp", "F4"].includes(event.key)) {
      event.preventDefault();
      openSelect(sel);
    }
  }, true);

  document.addEventListener("pointerdown", (event) => {
    if (!active) return;
    if (active.pop.contains(event.target)) return;
    if (
      event.target === active.owner || active.owner.contains(event.target)
      || (active.trigger && (event.target === active.trigger || active.trigger.contains(event.target)))
      || (active.wrap && active.wrap.contains(event.target))
    ) return;
    closeActive(false);
  }, true);

  document.addEventListener("scroll", (event) => {
    if (!active || active.pop.contains(event.target)) return;
    if (performance.now() - active.openedAt < 120) return;
    const anchor = active.trigger || active.owner;
    if (event.target === document || event.target === window || (event.target?.contains && event.target.contains(anchor))) {
      closeActive(false);
    }
  }, true);
  window.addEventListener("resize", () => closeActive(false));
  window.addEventListener("blur", () => {
    if (!active || active.picking || performance.now() - active.openedAt < 120) return;
    closeActive(false);
  });
  window.addEventListener("hashchange", () => closeActive(false));
}
initCustomPickers();

configReady.then(() => {
  route();
  // Pick up jobs that were already running (e.g. after a reload).
  api("/api/jobs?active=1").then((jobs) => jobs.forEach((job) => Jobs.add(job))).catch(() => {});
  setTimeout(async () => {
    try {
      const cur = await api("/api/updater");
      window.syncUpdateBadge(cur);
      if (!cur.prefs?.check_on_startup) return;
      const checked = await api("/api/updater/check", { method: "POST" });
      window.syncUpdateBadge(checked);
      if (checked.available && !checked.staged) {
        if (checked.prefs?.auto_update && !autoUpdateStarted) {
          autoUpdateStarted = true;
          toast("Mengunduh pembaruan v" + checked.latest_version + " secara otomatis...");
          Jobs.run("/api/updater/install", {}).catch(() => {});
        } else {
          toast("Pembaruan Cliepp v" + checked.latest_version + " tersedia! Klik tombol Update di bar atas.");
        }
      }
    } catch {}
  }, 900);
});

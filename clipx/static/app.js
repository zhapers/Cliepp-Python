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
  if (item) runItem(item);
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
  const bare = (t) => !t.closest("a, button, input, select, textarea, summary, .studio-project-tools, .menu, [role=menuitem], .chip-model, .tb-acts, .tb-title .ibtn");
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
    const mb = info.asset_size ? Math.round(info.asset_size / 1048576) : 0;
    els.sizeBadge.textContent = mb ? mb + " MB" : "";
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
      if (info.staged && !updateDlg) toast("Pembaruan v" + info.staged_version + " siap! Klik Update di kanan atas untuk restart & pasang.");
    }).catch(() => {});
  }
});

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

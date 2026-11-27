"use strict";
// Hash router. Exactly one view is mounted; leaving it disposes its context and stops its media.

const ROUTES = [
  [/^#\/new$/, "new", "t-new", () => ({})],
  [/^#\/history$/, "history", "t-history", () => ({})],
  [/^#\/models$/, "models", "t-models", () => ({})],
  [/^#\/p\/([a-z0-9]{6,16})$/, "project", "t-project", (m) => ({ pid: m[1] })],
  [/^#\/p\/([a-z0-9]{6,16})\/edit\/([a-z0-9]{6,16})$/, "editor", "t-editor", (m) => ({ pid: m[1], cid: m[2] })],
];
const NAV = { new: "new", history: "history", project: "history", editor: "history", models: "models" };

let current = null;
let routeSeq = 0;
let settling = Promise.resolve();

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
  let match = null;
  for (const [pattern, name, tpl, params] of ROUTES) {
    const found = hash.match(pattern);
    if (found) { match = { name, tpl, params: params(found) }; break; }
  }
  if (!match) { location.replace("#/new"); return; }
  // Wait for the old view's pending saves so the next view loads fresh data.
  settling = Promise.all([settling, unmount()]);
  await settling;
  if (seq !== routeSeq) return;
  const view = template(match.tpl);
  const ctx = context();
  current = { root: view.root, ctx };
  $("#main").append(view.root);
  closeMenus();
  document.querySelectorAll("[data-nav]").forEach((link) => {
    if (link.dataset.nav === NAV[match.name]) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.body.dataset.route = match.name;
  const page = ({ new: "New project", history: "Projects", models: "Settings", project: "Project", editor: "Editor" })[match.name];
  Header.set(page);
  document.title = "Cliepp · " + page;
  Promise.resolve(VIEWS[match.name](view, ctx, match.params)).catch((error) => {
    if (error.name !== "AbortError" && ctx.alive) toast(error.message);
  });
}

window.addEventListener("hashchange", route);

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
  const bare = (t) => !t.closest("a, button, input, select, textarea, .menu, [role=menuitem], .chip-model, .tb-acts, .tb-title .ibtn");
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
configReady.then(() => {
  if (!location.hash && !CONFIG.llm_ready) location.replace("#/models");
  route();
  // Pick up jobs that were already running (e.g. after a reload).
  api("/api/jobs?active=1").then((jobs) => jobs.forEach((job) => Jobs.add(job))).catch(() => {});
});

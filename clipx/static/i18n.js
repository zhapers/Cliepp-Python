// UI language. Source strings are Indonesian; "en" rewrites them through I18N_EN. Changing the language reloads the page.
(() => {
  const KEY = "clipx.lang";
  let lang = "en";
  try { lang = localStorage.getItem(KEY) || "en"; } catch {}
  window.UI_LANG = lang;
  window.setUiLang = (value) => { try { localStorage.setItem(KEY, value); } catch {} location.reload(); };
  document.documentElement.lang = lang;
  if (lang === "id") return;
  const parts = window.I18N_PART || [];
  const dict = Object.assign({}, window.I18N_EN || {}, ...parts.map((p) => p.dict || {}), ...parts.map((p) => p.prefix || {}));
  const res = [...(window.I18N_EN_RE || []), ...parts.flatMap((p) => p.re || [])];
  const prefixes = Object.keys(dict).filter((k) => /[\s(:]$/.test(k)).sort((a, b) => b.length - a.length);
  const tr = (text) => {
    const core = text.trim();
    if (!core) return text;
    let out = dict[core];
    if (out === undefined) for (const [re, to] of res) if (re.test(core)) { out = core.replace(re, to); break; }
    if (out === undefined) {
      for (const k of prefixes) if (text.startsWith(k)) return dict[k] + text.slice(k.length);
      return text;
    }
    return text.replace(core, out);
  };
  const ATTRS = ["title", "aria-label", "placeholder", "alt", "data-tip"];
  const fix = (node) => {
    if (node.nodeType === 3) {
      const p = node.parentNode && node.parentNode.nodeName;
      if (p === "SCRIPT" || p === "STYLE" || p === "TEXTAREA") return;
      const next = tr(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
    } else if (node.nodeType === 1) {
      if (node.nodeName === "SCRIPT" || node.nodeName === "STYLE") return;
      for (const a of ATTRS) { const v = node.getAttribute(a); if (v) { const n = tr(v); if (n !== v) node.setAttribute(a, n); } }
      for (const child of node.childNodes) fix(child);
    }
  };
  const start = () => {
    fix(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "childList") m.addedNodes.forEach(fix);
        else if (m.type === "characterData") fix(m.target);
        else fix(m.target);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  };
  // Templates are cloned into the document, so observing the body covers them.
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
  window.tr = tr;
})();

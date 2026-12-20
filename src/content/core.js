// Lucid core: agent registry, shared helpers, undo journal.
// All content scripts share this isolated-world global.
(() => {
  const L = (globalThis.Lucid = globalThis.Lucid || {});

  L.LAYERS = ["perceive", "assess", "transform", "support"];
  L.LAYER_NAMES = {
    perceive: "Layer 1 · Perceive",
    assess: "Layer 2 · Assess & Plan",
    transform: "Layer 3 · Transform",
    support: "Layer 4 · Support & Verify",
  };

  // ---- agent registry -------------------------------------------------------
  L.agents = [];
  /**
   * Register an agent.
   * spec = { id, name, layer, description, ai?: bool, run(ctx) => any }
   * Transform/support agents should push undo fns via ctx.undo.push(fn).
   */
  L.registerAgent = (spec) => {
    L.agents.push(spec);
    return spec;
  };
  L.agentsInLayer = (layer) => L.agents.filter((a) => a.layer === layer);

  // ---- helpers --------------------------------------------------------------
  L.clamp01 = (x) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));

  L.isLucidUI = (el) => !!(el && el.closest && el.closest(".lucid-ui"));

  L.isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest(".lucid-hidden")) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  L.words = (text) => (text.match(/[\p{L}\p{N}'’-]+/gu) || []);

  L.sentences = (text) => {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t) return [];
    // Split after . ! ? followed by space + capital/quote/digit. Avoids "e.g. foo".
    return t
      .split(/(?<=[.!?…])["'”’)]?\s+(?=["'“‘(]?[\p{Lu}\p{N}])/u)
      .map((s) => s.trim())
      .filter(Boolean);
  };

  L.syllables = (word) => {
    const w = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!w) return 0;
    if (w.length <= 3) return 1;
    const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g);
    return Math.max(1, groups ? groups.length : 1);
  };

  /** Readable paragraphs inside the content root (p / li / blockquote / dd with real text). */
  L.paragraphs = (root, { minWords = 12 } = {}) => {
    if (!root) return [];
    return [...root.querySelectorAll("p, li, blockquote, dd")].filter((el) => {
      if (L.isLucidUI(el) || !L.isVisible(el)) return false;
      // skip containers of other paragraphs (avoid double counting)
      if (el.querySelector("p, li, blockquote")) return false;
      // skip menus, reference lists, tables, captions and footers
      if (el.closest(L.NON_PROSE)) return false;
      const text = el.textContent;
      if (L.words(text).length < minWords) return false;
      // a "paragraph" that is mostly links is a link list, not prose
      let linkChars = 0;
      for (const a of el.querySelectorAll("a")) linkChars += a.textContent.length;
      return linkChars / Math.max(1, text.length) < 0.5;
    });
  };

  L.NON_PROSE = "nav, [role=navigation], header, footer, aside, figure, table, menu, .references, .reflist, .refbegin, .navbox, .infobox, .mw-references-wrap, .toc, [role=complementary], [aria-hidden=true]";

  let pid = 0;
  L.paragraphId = (el) => {
    if (!el.dataset.lucidId) el.dataset.lucidId = `p${++pid}`;
    return el.dataset.lucidId;
  };

  /**
   * Snapshot an element's content + attributes so it can be restored exactly.
   * Restores in place (same node), so earlier/later undo entries that hold a
   * reference to this element keep working. Returns undo fn.
   */
  L.snapshot = (el) => {
    const html = el.innerHTML;
    const attrs = [...el.attributes].map((a) => [a.name, a.value]);
    return () => {
      el.innerHTML = html;
      for (const a of [...el.attributes]) el.removeAttribute(a.name);
      for (const [k, v] of attrs) el.setAttribute(k, v);
    };
  };

  /** Ask the background worker to run an AI task. Resolves {ok, data|error}. */
  L.askAI = (task, payload) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "lucid:ai", task, payload }, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res || { ok: false, error: "no response" });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });

  L.el = (tag, attrs = {}, children = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) n.append(c);
    return n;
  };
})();

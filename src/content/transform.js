// Layer 3 · Transform — nine agents that change the page. Every change is
// recorded in ctx.undo so "Restore original" puts the page back exactly.
(() => {
  const L = globalThis.Lucid;
  const addClass = (ctx, el, cls) => {
    if (el.classList.contains(cls)) return;
    el.classList.add(cls);
    ctx.undo.push(() => el.classList.remove(cls));
  };

  // 11 ─ Declutter
  L.registerAgent({
    id: "declutter",
    name: "Declutter Agent",
    layer: "transform",
    plan: "declutter",
    description: "Hides ads, popups, sticky bars and side panels (reversibly).",
    run(ctx, level) {
      const found = L.findDistractions(ctx.root, level);
      for (const { el } of found) addClass(ctx, el, "lucid-hidden");
      let extra = 0;
      if (level >= 3) {
        for (const el of document.querySelectorAll("body > header, body > nav, body > footer, header, nav, footer")) {
          if (L.isLucidUI(el) || el.contains(ctx.root) || ctx.root.contains(el) || !L.isVisible(el)) continue;
          addClass(ctx, el, "lucid-collapsed"); extra++;
        }
      }
      // popups often lock scrolling
      for (const el of [document.documentElement, document.body]) {
        if (getComputedStyle(el).overflow === "hidden") {
          const prev = el.style.overflow;
          el.style.setProperty("overflow", "auto", "important");
          ctx.undo.push(() => (el.style.overflow = prev));
        }
      }
      return { hidden: found.length, collapsedChrome: extra };
    },
  });

  // 12 ─ MotionCalmer
  L.registerAgent({
    id: "motion-calmer",
    name: "Motion Calmer",
    layer: "transform",
    plan: "motion",
    description: "Pauses autoplay video, freezes GIFs, stops looping animation.",
    run(ctx, level) {
      let videos = 0, frozen = 0, anims = 0;
      for (const v of document.querySelectorAll("video")) {
        if (L.isLucidUI(v)) continue;
        const wasAuto = v.autoplay, wasPlaying = !v.paused;
        if (!wasAuto && !wasPlaying) continue;
        v.autoplay = false; v.removeAttribute("autoplay"); v.pause(); videos++;
        ctx.undo.push(() => { v.autoplay = wasAuto; if (wasAuto) v.setAttribute("autoplay", ""); if (wasPlaying) v.play().catch(() => {}); });
      }
      for (const { el, kind } of L.findMotion()) {
        if (kind === "animated-image" && el.complete && el.naturalWidth) {
          const c = document.createElement("canvas");
          const r = el.getBoundingClientRect();
          c.width = el.naturalWidth; c.height = el.naturalHeight;
          c.style.width = r.width + "px"; c.style.height = r.height + "px";
          c.className = "lucid-frozen lucid-ui";
          c.title = "Animation paused by Lucid — click to play";
          try { c.getContext("2d").drawImage(el, 0, 0); } catch { continue; }
          c.addEventListener("click", () => { el.classList.remove("lucid-freeze-src"); c.remove(); });
          el.classList.add("lucid-freeze-src");
          el.after(c);
          ctx.undo.push(() => { c.remove(); el.classList.remove("lucid-freeze-src"); });
          frozen++;
        } else if (kind === "css-animation" || kind === "marquee") {
          addClass(ctx, el, "lucid-still"); anims++;
        }
      }
      if (level >= 3) addClass(ctx, document.documentElement, "lucid-calm");
      return { videosPaused: videos, imagesFrozen: frozen, animationsStopped: anims, globalCalm: level >= 3 };
    },
  });

  // 13 ─ TypographyAgent
  L.registerAgent({
    id: "typography",
    name: "Typography Agent",
    layer: "transform",
    plan: "typography",
    description: "Readable font, larger size, wider spacing, shorter lines, no justify.",
    run(ctx, level) {
      addClass(ctx, ctx.root, `lucid-typo-${level}`);
      addClass(ctx, ctx.root, "lucid-typo");
      return { level, rules: ["sans-serif font", "1.8 line height", "letter/word spacing", "≤68ch lines", "left aligned", "no italics"] };
    },
  });

  // 14 ─ PaletteAgent
  L.registerAgent({
    id: "palette",
    name: "Palette Agent",
    layer: "transform",
    plan: "palette",
    description: "Soft paper background; muted, low-saturation colours for sensory calm.",
    run(ctx, level) {
      addClass(ctx, document.documentElement, `lucid-pal-${ctx.palette}`);
      addClass(ctx, document.documentElement, `lucid-pal-l${level}`);
      return { palette: ctx.palette, level };
    },
  });

  // 15 ─ SimplifierAgent (AI, with on-device fallback)
  // Word swaps safe in any position. Words that are also adjectives with another
  // meaning ("individual cases", "objective view", "a concerning trend") are left out.
  const PLAIN_WORDS = {
    utilize: "use", utilise: "use", utilization: "use", approximately: "roughly", commence: "start", commenced: "started",
    terminate: "end", terminated: "ended", facilitate: "help", facilitates: "helps", subsequently: "later",
    sufficient: "enough", insufficient: "not enough", numerous: "many", additional: "extra", demonstrate: "show",
    demonstrates: "shows", demonstrated: "showed", endeavor: "try", endeavour: "try", ascertain: "find out", obtain: "get",
    obtained: "got", purchase: "buy", purchased: "bought", assist: "help", assistance: "help", regarding: "about",
    individuals: "people", objectives: "goals", component: "part", components: "parts", indicate: "show",
    indicates: "shows", modify: "change", modified: "changed", methodology: "method", implement: "carry out",
    implemented: "carried out", substantial: "major", substantially: "greatly", significant: "serious", significantly: "greatly",
    frequently: "often", initially: "at first", ultimately: "in the end", anticipate: "expect", anticipated: "expected",
    comprehend: "understand", inquire: "ask", magnitude: "size", optimal: "best", require: "need",
    requires: "needs", required: "needed", remainder: "rest", transmit: "send", visualize: "picture", whereas: "while",
  };
  // Linking words: only swapped where the result stays grammatical.
  const PLAIN_PHRASES = [
    [/(^|[.!?]\s+)However,\s/g, "$1But "],
    [/(^|[.!?]\s+)(?:Therefore|Consequently),\s/g, "$1So "],
    [/(^|[.!?]\s+)Nevertheless,\s/g, "$1Still, "],
    [/,\s+however,\s/g, ", though, "],
    [/\bprior to\b/g, "before"], [/\bPrior to\b/g, "Before"],
    [/\b([Aa])n additional\b/g, (m, a) => (a === "A" ? "Another" : "another")],
  ];
  const article = (a, word) => {
    const an = /^[aeiou]/i.test(word);
    return a[0] === "A" ? (an ? "An" : "A") : (an ? "an" : "a");
  };
  // Returns the plain version of a text, keeping capitals and fixing a/an.
  const plainText = (text) => {
    let t = text;
    for (const [re, rep] of PLAIN_PHRASES) t = t.replace(re, rep);
    return t.replace(/\b(?:(a|an|A|An)(\s+))?([A-Za-z]+)\b/g, (m, a, sp, w) => {
      const r = PLAIN_WORDS[w.toLowerCase()];
      if (!r) return m;
      const rr = w[0] === w[0].toUpperCase() ? r[0].toUpperCase() + r.slice(1) : r;
      return a ? `${article(a, rr)}${sp}${rr}` : rr;
    });
  };

  const linkLine = (links) => {
    if (!links.length) return null;
    const line = L.el("span", { class: "lucid-ui lucid-links" }, [L.el("span", { text: "Links: " })]);
    links.forEach((a, i) => {
      const c = a.cloneNode(true);
      c.removeAttribute("data-lucid-id");
      line.append(c);
      if (i < links.length - 1) line.append(", ");
    });
    return line;
  };

  L._plainText = plainText; // exposed for tests

  L.registerAgent({
    id: "simplifier",
    name: "Plain-Language Simplifier",
    layer: "transform",
    plan: "simplify",
    ai: true,
    description: "Rewrites hard paragraphs into short, plain sentences.",
    async run(ctx, level) {
      let ai = 0, local = 0;
      const aiResult = ctx.aiEnabled ? await ctx.ai.simplify : null;
      const map = new Map((aiResult?.ok ? aiResult.data.paragraphs : []).map((p) => [p.id, p.text]));
      for (const p of ctx.allParagraphs) {
        if (!p.isConnected) continue;
        const replacement = map.get(p.dataset.lucidId);
        if (replacement && replacement.trim()) {
          ctx.undo.push(L.snapshot(p));
          const links = [...p.querySelectorAll("a[href]")];
          p.textContent = replacement.trim();
          const ll = linkLine(links);
          if (ll) p.append(" ", ll);
          p.classList.add("lucid-simplified");
          p.title = "Simplified by Lucid — use Restore to see the original";
          ai++;
        } else {
          // on-device: swap formal words for everyday ones (keeps markup)
          let changed = false;
          const undo = L.snapshot(p);
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let n; (n = walker.nextNode()); ) {
            const next = plainText(n.nodeValue);
            if (next !== n.nodeValue) { n.nodeValue = next; changed = true; }
          }
          if (changed) { ctx.undo.push(undo); local++; }
        }
      }
      return {
        aiRewritten: ai, onDeviceSimplified: local,
        error: aiResult && !aiResult.ok ? aiResult.error : undefined,
      };
    },
  });

  // 16 ─ LiteralLanguageAgent (AI, with idiom-dictionary fallback)
  const IDIOMS = {
    "break the ice": "start a conversation", "hit the nail on the head": "describe exactly what is right",
    "piece of cake": "very easy", "under the weather": "slightly ill", "spill the beans": "tell a secret",
    "cost an arm and a leg": "be very expensive", "costs an arm and a leg": "is very expensive",
    "once in a blue moon": "very rarely", "the ball is in your court": "it is your decision now",
    "beat around the bush": "avoid saying something directly", "bite the bullet": "do something unpleasant that must be done",
    "on the fence": "undecided", "get the ball rolling": "start something", "in hot water": "in trouble",
    "a blessing in disguise": "something that seemed bad but turned out good", "back to the drawing board": "start planning again",
    "the tip of the iceberg": "a small visible part of a much bigger problem", "jump on the bandwagon": "do something because it is popular",
    "pull someone's leg": "joke with someone", "let the cat out of the bag": "reveal a secret", "move the needle": "make a noticeable difference",
    "low-hanging fruit": "easy tasks to do first", "game changer": "something that changes a situation a lot",
    "on the same page": "in agreement", "think outside the box": "think in a new way", "the elephant in the room": "an obvious problem nobody mentions",
    "raining cats and dogs": "raining very heavily", "hit the ground running": "start quickly and effectively",
    "cut corners": "do something badly to save time or money", "a drop in the ocean": "a very small amount compared to what is needed",
    "burn the midnight oil": "work late into the night", "go the extra mile": "make more effort than expected",
    "sit tight": "wait patiently", "call it a day": "stop working for now", "up in the air": "not decided yet",
    "skyrocketed": "rose very quickly", "a wake-up call": "a warning that makes people pay attention",
    "rule of thumb": "a general guideline", "a double-edged sword": "something with both good and bad effects",
  };

  const wrapPhrase = (ctx, root, phrase, meaning) => {
    const needle = phrase.toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode()); ) {
      if (n.parentElement.closest(".lucid-literal, .lucid-ui")) continue;
      const i = n.nodeValue.toLowerCase().indexOf(needle);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i); range.setEnd(n, i + phrase.length);
      const span = L.el("span", { class: "lucid-literal", "data-meaning": meaning, tabindex: "0", title: `Means: ${meaning}` });
      range.surroundContents(span);
      ctx.undo.push(() => { if (span.isConnected) span.replaceWith(...span.childNodes); });
      return true;
    }
    return false;
  };

  L.registerAgent({
    id: "literal-language",
    name: "Literal-Language Explainer",
    layer: "transform",
    plan: "literal",
    ai: true,
    description: "Marks idioms, sarcasm and figurative phrases with their literal meaning.",
    async run(ctx) {
      let marked = 0, viaAI = 0;
      const aiResult = ctx.aiEnabled ? await ctx.ai.literal : null;
      if (aiResult?.ok) {
        for (const item of aiResult.data.items) {
          const p = document.querySelector(`[data-lucid-id="${CSS.escape(item.id)}"]`);
          if (p && item.phrase && wrapPhrase(ctx, p, item.phrase, item.meaning)) { marked++; viaAI++; }
        }
      }
      for (const p of ctx.allParagraphs) {
        if (!p.isConnected) continue;
        const text = p.textContent.toLowerCase();
        for (const [phrase, meaning] of Object.entries(IDIOMS)) {
          if (text.includes(phrase) && wrapPhrase(ctx, p, phrase, meaning)) marked++;
        }
      }
      return { phrasesExplained: marked, fromAI: viaAI, error: aiResult && !aiResult.ok ? aiResult.error : undefined };
    },
  });

  // 17 ─ ChunkingAgent: split walls of text into 2–3 sentence chunks, keeping markup.
  L.registerAgent({
    id: "chunker",
    name: "Chunking Agent",
    layer: "transform",
    plan: "chunking",
    description: "Splits long paragraphs into short chunks at sentence boundaries.",
    run(ctx, level) {
      const maxWords = { 1: 80, 2: 55, 3: 35 }[level];
      const perChunk = { 1: 3, 2: 2, 3: 2 }[level];
      let split = 0, created = 0;
      for (const p of ctx.allParagraphs) {
        if (!p.isConnected || p.tagName !== "P") continue;
        const text = p.textContent;
        if (L.words(text).length <= maxWords) continue;
        // split per paragraph first so "This can include:" never fuses with the next block
    const sents = text.split(/\n{2,}/).flatMap(L.sentences).filter((s) => !/:$/.test(s))
      .filter((s, i, all) => all.indexOf(s) === i) // pages often repeat teaser text;
        if (sents.length <= perChunk) continue;
        // character offsets (in textContent) where each new chunk should start
        const cuts = [];
        let cursor = 0;
        sents.forEach((s, i) => {
          const at = text.indexOf(s.slice(0, 12), cursor);
          if (at >= 0) cursor = at;
          if (i > 0 && i % perChunk === 0) cuts.push(cursor);
        });
        if (!cuts.length) continue;
        const undo = L.snapshot(p);
        const pieces = [];
        for (const cut of cuts.reverse()) {
          const pos = locate(p, cut);
          if (!pos) continue;
          const range = document.createRange();
          range.setStart(pos.node, pos.offset);
          range.setEnd(p, p.childNodes.length);
          const frag = range.extractContents();
          const np = p.cloneNode(false);
          np.removeAttribute("data-lucid-id");
          np.classList.add("lucid-chunk");
          np.append(frag);
          pieces.push(np);
        }
        let anchor = p;
        for (const np of pieces.reverse()) { anchor.after(np); anchor = np; }
        p.classList.add("lucid-chunk", "lucid-chunk-first");
        // a single undo restores the original paragraph and removes the new chunks
        ctx.undo.push(() => { pieces.forEach((n) => n.remove()); undo(); });
        split++; created += pieces.length;
      }
      return { paragraphsSplit: split, chunksCreated: created, maxWordsPerBlock: maxWords };
    },
  });

  function locate(root, charOffset) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n; (n = walker.nextNode()); ) {
      const len = n.nodeValue.length;
      if (seen + len > charOffset) return { node: n, offset: charOffset - seen };
      seen += len;
    }
    return null;
  }

  // 18 ─ FocusAnchorAgent: bold word beginnings to guide the eye.
  L.registerAgent({
    id: "focus-anchor",
    name: "Focus Anchor Agent",
    layer: "transform",
    plan: "focusAnchor",
    description: "Bolds the start of each word as a fixation point for wandering eyes.",
    run(ctx, level) {
      const ratio = { 1: 0.3, 2: 0.4, 3: 0.5 }[level];
      const targets = [...ctx.root.querySelectorAll("p, li")].filter((p) => !L.isLucidUI(p) && L.isVisible(p) && L.words(p.textContent).length >= 8);
      for (const p of targets) {
        ctx.undo.push(L.snapshot(p));
        const nodes = [];
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode()); ) if (!n.parentElement.closest("a, code, .lucid-ui, .lucid-literal")) nodes.push(n);
        for (const n of nodes) {
          const frag = document.createDocumentFragment();
          for (const part of n.nodeValue.split(/(\s+)/)) {
            if (/^\s*$/.test(part) || part.length < 3) { frag.append(part); continue; }
            const k = Math.max(1, Math.ceil(part.length * ratio));
            frag.append(L.el("b", { class: "lucid-anchor", text: part.slice(0, k) }), part.slice(k));
          }
          n.replaceWith(frag);
        }
      }
      return { paragraphs: targets.length, boldRatio: ratio };
    },
  });

  // 19 ─ SummaryAgent: TL;DR card at the top (AI, with extractive fallback).
  const extractive = (text, n = 3) => {
    text = text.replace(/\[(?:\d+|[a-z]|citation needed|note \d+)\]/gi, ""); // strip [12] markers
    // split per paragraph first so "This can include:" never fuses with the next block
    const sents = text.split(/\n{2,}/).flatMap(L.sentences).filter((s) => !/:$/.test(s))
      .filter((s, i, all) => all.indexOf(s) === i) // pages often repeat teaser text.filter((s) => L.words(s).length >= 6 && L.words(s).length <= 40);
    const stop = new Set("the a an and or but of to in on for with is are was were be been it this that as at by from has have had not they he she we you i his her their its our".split(" "));
    const freq = {};
    for (const w of L.words(text.toLowerCase())) if (!stop.has(w) && w.length > 2) freq[w] = (freq[w] || 0) + 1;
    const scored = sents.map((s, i) => {
      const ws = L.words(s.toLowerCase()).filter((w) => !stop.has(w));
      return { s, i, score: ws.reduce((a, w) => a + (freq[w] || 0), 0) / Math.sqrt(ws.length + 1) + (i === 0 ? 2 : 0) };
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, n).sort((a, b) => a.i - b.i).map((x) => x.s);
  };

  L.registerAgent({
    id: "summary",
    name: "Summary Agent",
    layer: "transform",
    plan: "summary",
    ai: true,
    description: "Puts a short TL;DR and key points at the top of the article.",
    async run(ctx, level) {
      const aiResult = ctx.aiEnabled ? await ctx.ai.summary : null;
      let tldr, points, source;
      if (aiResult?.ok) {
        ({ tldr, key_points: points } = aiResult.data);
        source = "AI";
      } else {
        const text = ctx.originalText;
        const top = extractive(text, level >= 3 ? 4 : 3);
        tldr = top[0] || "";
        points = top.slice(1);
        source = "on-device (extractive)";
      }
      const minutes = Math.max(1, Math.round((ctx.stats.words || 0) / 200));
      const card = L.el("section", { class: "lucid-ui lucid-card", role: "note", "aria-label": "Lucid summary" }, [
        L.el("div", { class: "lucid-card-head" }, [
          L.el("strong", { text: "Quick summary" }),
          L.el("span", { class: "lucid-card-meta", text: `${minutes} min read · ${source}` }),
        ]),
        L.el("p", { class: "lucid-tldr", text: tldr }),
        points?.length ? L.el("ul", {}, points.map((pt) => L.el("li", { text: pt }))) : null,
      ]);
      // place it just above the first paragraph (below the headline), not above the title
      const first = ctx.allParagraphs.find((p) => p.isConnected);
      if (first && first.parentElement) first.before(card); else ctx.root.prepend(card);
      ctx.undo.push(() => card.remove());
      return { source, keyPoints: points?.length || 0, error: aiResult && !aiResult.ok ? aiResult.error : undefined };
    },
  });
})();

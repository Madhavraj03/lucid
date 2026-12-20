// Layer 1 · Perceive — six agents that read the page and turn it into the
// 8 normalised features the Cognitive Load Score model was trained on.
(() => {
  const L = globalThis.Lucid;

  // 1 ─ ContentLocator: find the main readable region of the page.
  L.registerAgent({
    id: "content-locator",
    name: "Content Locator",
    layer: "perceive",
    description: "Finds the main article region (readability-style scoring).",
    run(ctx) {
      if (ctx.root && ctx.root.isConnected) return { root: describe(ctx.root), reused: true };
      const explicit = [...document.querySelectorAll("article, main, [role=main], [itemprop=articleBody]")]
        .filter((e) => !L.isLucidUI(e) && L.isVisible(e))
        .map((e) => ({ e, s: textScore(e) }))
        .sort((a, b) => b.s - a.s)[0];

      let best = explicit && explicit.s > 300 ? explicit.e : null;
      if (!best) {
        // score parents of paragraphs by the text they contain
        const scores = new Map();
        for (const p of document.querySelectorAll("p")) {
          if (L.isLucidUI(p) || !L.isVisible(p)) continue;
          const len = p.textContent.trim().length;
          if (len < 60) continue;
          let node = p.parentElement, depth = 0;
          while (node && node !== document.body && depth < 3) {
            scores.set(node, (scores.get(node) || 0) + len / (depth + 1));
            node = node.parentElement; depth++;
          }
        }
        best = [...scores.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || document.body;
      }
      ctx.root = best;
      return { root: describe(best) };
    },
  });

  function textScore(el) {
    let s = 0;
    for (const p of el.querySelectorAll("p")) s += p.textContent.trim().length;
    return s;
  }
  function describe(el) {
    return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") +
      (el.classList.length ? "." + [...el.classList].slice(0, 2).join(".") : "");
  }

  // 2 ─ TextAnalyzer: sentence length + vocabulary complexity.
  L.registerAgent({
    id: "text-analyzer",
    name: "Text Analyzer",
    layer: "perceive",
    description: "Measures sentence length and share of long (3+ syllable) words.",
    run(ctx) {
      const paras = L.paragraphs(ctx.root, { minWords: 6 });
      const text = paras.map((p) => p.textContent).join(" ");
      const sents = L.sentences(text);
      const words = L.words(text);
      const avgSent = sents.length ? words.length / sents.length : 0;
      const complex = words.filter((w) => L.syllables(w) >= 3).length / Math.max(1, words.length);
      ctx.stats.words = words.length;
      ctx.stats.sentences = sents.length;
      ctx.features.sentence_length = L.clamp01(avgSent / 40);
      ctx.features.word_complexity = L.clamp01(complex * 2);
      return { words: words.length, avgSentenceWords: +avgSent.toFixed(1), complexWordShare: +complex.toFixed(3) };
    },
  });

  // 3 ─ DensityAnalyzer: wall-of-text and link density.
  L.registerAgent({
    id: "density-analyzer",
    name: "Density Analyzer",
    layer: "perceive",
    description: "Measures words per block and how much of the text is links.",
    run(ctx) {
      const paras = L.paragraphs(ctx.root, { minWords: 6 });
      const counts = paras.map((p) => L.words(p.textContent).length);
      const avgBlock = counts.length ? counts.reduce((a, b) => a + b, 0) / counts.length : 0;
      let linkChars = 0, allChars = 0;
      for (const p of paras) {
        allChars += p.textContent.length;
        for (const a of p.querySelectorAll("a")) linkChars += a.textContent.length;
      }
      // whole-page link clutter outside the article counts too
      const navLinks = [...document.querySelectorAll("a")].filter((a) => !ctx.root.contains(a) && L.isVisible(a)).length;
      const linkShare = allChars ? linkChars / allChars : 0;
      ctx.features.text_density = L.clamp01(avgBlock / 150);
      // long-form article vs. homepage/listing (many short teasers)
      const longParas = counts.filter((c) => c >= 35).length;
      ctx.stats.isArticle = longParas >= 5 || (longParas >= 3 && longParas / Math.max(1, counts.length) >= 0.25);
      ctx.features.link_density = L.clamp01(linkShare * 2 + navLinks / 300);
      return { pageType: ctx.stats.isArticle ? "article" : "listing/other", blocks: counts.length, avgWordsPerBlock: +avgBlock.toFixed(1), inTextLinkShare: +linkShare.toFixed(3), outsideLinks: navLinks };
    },
  });

  // 4 ─ DistractionScanner: ads, popups, sticky bars, sidebars, embeds.
  L.DISTRACTION_SELECTORS = [
    "ins.adsbygoogle", "[id^=ad-]", "[id^=ad_]", "[class*=advert]", "[class*=sponsor]", "[class^=ad-]", "[class*=' ad-']",
    "[class*=banner]", "[class*=popup]", "[class*=modal]", "[class*=newsletter]", "[class*=subscribe]",
    "[class*=cookie]", "[class*=promo]", "[class*=social-share]", "[class*=share-bar]", "[aria-label*=advert i]",
    "iframe[src*=doubleclick]", "iframe[src*=ads]", "[data-ad]", "[data-ad-slot]",
  ];
  L.SOFT_DISTRACTION_SELECTORS = ["aside", "[class*=sidebar]", "[class*=related]", "[class*=recommend]", "[class*=trending]", "[class*=ticker]", "iframe"];

  L.findDistractions = (root, level = 2) => {
    const hard = new Set(document.querySelectorAll(L.DISTRACTION_SELECTORS.join(",")));
    const soft = level >= 2 ? new Set(document.querySelectorAll(L.SOFT_DISTRACTION_SELECTORS.join(","))) : new Set();
    const sticky = new Set();
    if (level >= 2) {
      for (const el of document.body.querySelectorAll("div, section, aside, header, nav, footer")) {
        const pos = getComputedStyle(el).position;
        if ((pos === "fixed" || pos === "sticky") && el.getBoundingClientRect().height > 30) sticky.add(el);
      }
    }
    // ad slots that only say "Advertisement" / "Sponsored": hide their box
    for (const el of document.body.querySelectorAll("div, span, p, section, aside")) {
      if (el.children.length > 2) continue;
      const t = el.textContent.trim();
      if (t.length > 20 || !/^(advertisement|advertisment|sponsored|ad|ads|promoted|story continues below advertisement)$/i.test(t)) continue;
      let box = el;
      while (box.parentElement && box.parentElement !== document.body &&
             L.words(box.parentElement.textContent).length <= 4 && !box.parentElement.contains(root)) box = box.parentElement;
      hard.add(box);
    }
    const out = [];
    const seen = new Set();
    for (const [set, kind] of [[hard, "ad/popup"], [soft, "sidebar/embed"], [sticky, "sticky"]]) {
      for (const el of set) {
        if (seen.has(el)) continue; // same element can match several rules
        seen.add(el);
        if (L.isLucidUI(el) || !L.isVisible(el)) continue;
        if (root && (el === root || el.contains(root))) continue; // never hide the article itself
        // inside the article: only real ads, or sticky bars that carry no prose
        if (root && root.contains(el) && kind !== "ad/popup" &&
            !(kind === "sticky" && L.words(el.textContent).length < 60)) continue;
        if (el.matches("html, body")) continue;
        out.push({ el, kind });
      }
    }
    // drop nested duplicates
    return out.filter((d) => !out.some((o) => o.el !== d.el && o.el.contains(d.el)));
  };

  L.registerAgent({
    id: "distraction-scanner",
    name: "Distraction Scanner",
    layer: "perceive",
    description: "Finds ads, popups, sticky bars, sidebars and embeds.",
    run(ctx) {
      const found = L.findDistractions(ctx.root, 2);
      ctx.found.distractions = found;
      ctx.features.distractions = L.clamp01(found.length / 12);
      const byKind = {};
      for (const f of found) byKind[f.kind] = (byKind[f.kind] || 0) + 1;
      return { count: found.length, byKind };
    },
  });

  // 5 ─ MotionScanner: autoplay video, animated images, CSS animation.
  L.findMotion = () => {
    const out = [];
    for (const v of document.querySelectorAll("video")) if (L.isVisible(v) && (v.autoplay || !v.paused)) out.push({ el: v, kind: "video" });
    for (const img of document.querySelectorAll("img")) {
      if (!L.isVisible(img) || L.isLucidUI(img)) continue;
      const src = (img.currentSrc || img.src || "").toLowerCase();
      // .webp is usually a still photo, so only GIFs and GIF hosts count as motion
      if (/\.gif(\?|$)|giphy\.com|tenor\.com/.test(src)) out.push({ el: img, kind: "animated-image" });
    }
    for (const m of document.querySelectorAll("marquee, blink")) out.push({ el: m, kind: "marquee" });
    for (const el of document.body.querySelectorAll("*")) {
      if (out.length > 60) break;
      if (L.isLucidUI(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.animationName && cs.animationName !== "none" && cs.animationPlayState !== "paused" &&
          cs.animationIterationCount === "infinite" && L.isVisible(el)) out.push({ el, kind: "css-animation" });
    }
    return out;
  };

  L.registerAgent({
    id: "motion-scanner",
    name: "Motion Scanner",
    layer: "perceive",
    description: "Finds autoplaying video, GIFs and looping animations.",
    run(ctx) {
      const found = L.findMotion();
      ctx.found.motion = found;
      ctx.features.motion = L.clamp01(found.length / 6);
      const byKind = {};
      for (const f of found) byKind[f.kind] = (byKind[f.kind] || 0) + 1;
      return { count: found.length, byKind };
    },
  });

  // 6 ─ StructureAnalyzer: headings/lists vs length, and visual noise.
  L.registerAgent({
    id: "structure-analyzer",
    name: "Structure & Visual Analyzer",
    layer: "perceive",
    description: "Checks headings/lists per 300 words and font/colour variety.",
    run(ctx) {
      const words = Math.max(1, ctx.stats.words || L.words(ctx.root.textContent).length);
      const visibleIn = (sel) => [...ctx.root.querySelectorAll(sel)].filter((e) => L.isVisible(e)).length;
      const signposts = visibleIn("h1,h2,h3,h4,h5,h6") + visibleIn("ul,ol");
      const expected = words / 300;
      ctx.features.structure_deficit = expected < 1 ? 0.2 : L.clamp01(1 - signposts / expected);

      const fonts = new Set(), colors = new Set(), bgs = new Set();
      // measured inside the reading area: that's where variety costs attention
      const sample = [...ctx.root.querySelectorAll("p, span, a, li, h1, h2, h3, div, button")]
        .filter((e) => !L.isLucidUI(e) && L.isVisible(e)).slice(0, 400);
      for (const e of sample) {
        const cs = getComputedStyle(e);
        fonts.add(cs.fontFamily.split(",")[0].trim());
        colors.add(cs.color);
        bgs.add(cs.backgroundColor);
      }
      ctx.features.visual_noise = L.clamp01((fonts.size * 2 + colors.size + bgs.size) / 30);
      return { headingsAndLists: signposts, expectedSignposts: +expected.toFixed(1), fonts: fonts.size, colors: colors.size, backgrounds: bgs.size };
    },
  });

  /** Run all Layer-1 agents on a fresh context (used before and after transforms). */
  L.perceive = async (ctx, trace) => {
    for (const agent of L.agentsInLayer("perceive")) await L.runAgent(agent, ctx, trace);
    return ctx.features;
  };
})();

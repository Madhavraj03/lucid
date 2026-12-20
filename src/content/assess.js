// Layer 2 · Assess & Plan — score the page, interpret the reader's profile,
// decide which transform agents run and how hard, and budget AI usage.
(() => {
  const L = globalThis.Lucid;

  /** Ridge-regression Cognitive Load Score, 0 (easy) .. 1 (overloading). */
  L.scoreCLS = (features) => {
    const m = L.MODEL;
    let y = m.intercept;
    m.features.forEach((name, i) => {
      y += m.weights[i] * (((features[name] ?? 0) - m.mean[i]) / m.std[i]);
    });
    return L.clamp01(y);
  };
  L.clsBand = (s) => (s < 0.35 ? "low" : s < 0.55 ? "moderate" : s < 0.7 ? "high" : "very high");

  // 7 ─ LoadScorer
  L.registerAgent({
    id: "load-scorer",
    name: "Cognitive Load Scorer",
    layer: "assess",
    description: "Ridge-regression model → Cognitive Load Score (0–1).",
    run(ctx) {
      ctx.cls.before = L.scoreCLS(ctx.features);
      // per-feature contribution, so the UI can explain *why* the page is hard
      const m = L.MODEL;
      const contrib = m.features.map((name, i) => ({
        name, value: +(ctx.features[name] ?? 0).toFixed(3),
        impact: +(m.weights[i] * (((ctx.features[name] ?? 0) - m.mean[i]) / m.std[i])).toFixed(4),
      })).sort((a, b) => b.impact - a.impact);
      ctx.cls.drivers = contrib;
      return { cls: +ctx.cls.before.toFixed(3), band: L.clsBand(ctx.cls.before), topDrivers: contrib.slice(0, 3).map((c) => c.name) };
    },
  });

  // Which needs each profile has. Values are base strengths (0 = off, 1..3).
  L.PROFILE_NEEDS = {
    adhd:     { declutter: 3, motion: 3, chunking: 2, focusAnchor: 1, summary: 3, simplify: 1, focusDim: 2, outline: 2, typography: 0, palette: 0, literal: 0, ruler: 0 },
    dyslexia: { declutter: 1, motion: 1, chunking: 2, focusAnchor: 0, summary: 1, simplify: 2, focusDim: 0, outline: 1, typography: 3, palette: 2, literal: 0, ruler: 2 },
    autism:   { declutter: 3, motion: 3, chunking: 1, focusAnchor: 0, summary: 2, simplify: 2, focusDim: 0, outline: 3, typography: 1, palette: 3, literal: 3, ruler: 0 },
  };

  // 8 ─ ProfileInterpreter
  L.registerAgent({
    id: "profile-interpreter",
    name: "Profile Interpreter",
    layer: "assess",
    description: "Merges selected profiles + intensity into a needs vector.",
    run(ctx) {
      const { profiles = [], intensity = 2, overrides = {} } = ctx.settings;
      const needs = {};
      for (const p of profiles) {
        for (const [k, v] of Object.entries(L.PROFILE_NEEDS[p] || {})) needs[k] = Math.max(needs[k] || 0, v);
      }
      // intensity 1 = gentle, 2 = balanced, 3 = strong
      for (const k of Object.keys(needs)) if (needs[k] > 0) needs[k] = Math.max(1, Math.min(3, needs[k] + (intensity - 2)));
      for (const [k, on] of Object.entries(overrides)) if (on === false) needs[k] = 0; else if (on === true) needs[k] = Math.max(needs[k] || 0, 2);
      // palette flavour: dyslexia → cream paper; autism → muted, low saturation
      ctx.palette = profiles.includes("autism") ? "muted" : "cream";
      ctx.rulerMode = profiles.includes("dyslexia") ? "line" : "none";
      ctx.needs = needs;
      return { profiles, intensity, needs };
    },
  });

  // 9 ─ Planner: pick agents using needs AND what the page actually contains.
  L.registerAgent({
    id: "planner",
    name: "Adaptation Planner",
    layer: "assess",
    description: "Chooses which transforms run, using needs × page features × CLS.",
    run(ctx) {
      const n = ctx.needs, f = ctx.features, cls = ctx.cls.before;
      const plan = {};
      const want = (need, evidence, threshold = 0.05) => (n[need] || 0) > 0 && evidence >= threshold;
      plan.declutter = want("declutter", f.distractions, 0.01) ? n.declutter : 0;
      plan.motion = want("motion", f.motion, 0.01) ? n.motion : 0;
      plan.typography = n.typography || 0;
      plan.palette = n.palette || 0;
      plan.chunking = want("chunking", f.text_density, 0.25) ? n.chunking : 0;
      plan.focusAnchor = n.focusAnchor >= 2 || ctx.settings.overrides?.focusAnchor === true ? n.focusAnchor : 0;
      // AI-heavy rewriting only when the text itself is hard (or the reader asked for strong help)
      const textHard = (f.sentence_length + f.word_complexity) / 2;
      plan.simplify = want("simplify", textHard, n.simplify >= 3 ? 0 : 0.3) ? n.simplify : 0;
      plan.literal = n.literal || 0;
      plan.summary = (ctx.stats.words || 0) > 250 && (n.summary || 0) > 0 ? n.summary : 0;
      plan.focusDim = n.focusDim || 0;
      plan.ruler = ctx.rulerMode !== "none" ? n.ruler || 0 : 0;
      plan.outline = n.outline || 0;
      // homepages and listings: calm the page, but don't summarise or rewrite teasers
      if (!ctx.stats.isArticle) { plan.summary = 0; plan.chunking = 0; plan.simplify = 0; plan.focusAnchor = 0; plan.focusDim = 0; plan.typography = Math.min(plan.typography, 1); }
      // a page that's already easy gets a lighter touch
      if (cls < 0.3 && ctx.settings.intensity < 3) { plan.chunking = 0; plan.simplify = 0; }
      ctx.plan = plan;
      const on = Object.entries(plan).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`);
      return { enabled: on, skipped: Object.keys(plan).filter((k) => !plan[k]) };
    },
  });

  // 10 ─ BudgetGuard: decide AI vs on-device, cap how much text is sent.
  L.MAX_AI_PARAGRAPHS = 30;
  L.registerAgent({
    id: "budget-guard",
    name: "Budget Guard",
    layer: "assess",
    description: "Picks AI or on-device mode and caps paragraphs sent to the AI.",
    async run(ctx) {
      const status = await new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({ type: "lucid:ai-status" }, (r) => resolve(chrome.runtime.lastError ? null : r));
        } catch { resolve(null); }
      });
      ctx.aiEnabled = !!(status && status.ready && ctx.settings.useAI !== false);
      const paras = L.paragraphs(ctx.root);
      paras.forEach(L.paragraphId);
      ctx.aiParagraphs = paras.slice(0, L.MAX_AI_PARAGRAPHS);
      ctx.allParagraphs = paras;
      const capped = paras.length > ctx.aiParagraphs.length;
      return {
        mode: ctx.aiEnabled ? `AI (${status.model})` : "on-device fallback",
        paragraphs: paras.length,
        sentToAI: ctx.aiEnabled ? ctx.aiParagraphs.length : 0,
        note: capped && ctx.aiEnabled ? `Only the first ${L.MAX_AI_PARAGRAPHS} paragraphs are rewritten by AI; the rest get on-device help.` : undefined,
      };
    },
  });
})();

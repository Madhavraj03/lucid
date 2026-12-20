// Orchestrator: runs the 4 layers in order, starts AI calls in parallel as
// soon as the plan is known, keeps a trace for the popup, handles undo.
(() => {
  const L = globalThis.Lucid;
  if (L.__runLoaded) return; // guard against double injection
  L.__runLoaded = true;

  L.state = { ctx: null, running: false, report: null };

  L.runAgent = async (agent, ctx, trace, level) => {
    const t0 = performance.now();
    const entry = { id: agent.id, name: agent.name, layer: agent.layer, ai: !!agent.ai };
    try {
      entry.result = await agent.run(ctx, level);
      entry.status = entry.result?.error ? "fallback" : "ok";
    } catch (e) {
      entry.status = "error";
      entry.result = { error: String(e && e.message || e) };
      console.warn("[Lucid]", agent.id, e);
    }
    entry.ms = Math.round(performance.now() - t0);
    trace.push(entry);
    return entry;
  };

  L.undoAll = (ctx) => {
    while (ctx.undo.length) {
      try { ctx.undo.pop()(); } catch (e) { console.warn("[Lucid] undo", e); }
    }
  };

  L.restore = () => {
    if (L.state.ctx) L.undoAll(L.state.ctx);
    L.state.ctx = null;
    L.state.report = null;
  };

  const textOf = (paras) => paras.map((p) => p.textContent.trim()).join("\n\n");

  L.run = async (settings) => {
    if (L.state.running) return { ok: false, error: "Lucid is already adapting this page." };
    L.state.running = true;
    L.restore();
    const ctx = {
      settings, root: null, features: {}, stats: {}, found: {}, cls: {},
      needs: {}, plan: {}, undo: [], ai: {}, aiEnabled: false,
    };
    const trace = [];
    const t0 = performance.now();
    try {
      // Layer 1 + 2
      await L.perceive(ctx, trace);
      ctx.wordsBefore = ctx.stats.words || 0;
      for (const a of L.agentsInLayer("assess")) await L.runAgent(a, ctx, trace);
      ctx.originalText = textOf(ctx.allParagraphs);

      // Kick off AI requests in parallel before any transform runs.
      if (ctx.aiEnabled) {
        const profiles = settings.profiles;
        const paras = ctx.aiParagraphs.map((p) => ({ id: p.dataset.lucidId, text: p.textContent.trim() }));
        if (ctx.plan.simplify) ctx.ai.simplify = L.askAI("simplify", { profiles, level: ctx.plan.simplify, paragraphs: paras });
        if (ctx.plan.literal) ctx.ai.literal = L.askAI("literal", { paragraphs: paras });
        if (ctx.plan.summary) ctx.ai.summary = L.askAI("summary", { profiles, title: document.title, text: ctx.originalText });
      }

      // Layer 3 + 4 — each agent runs only if the planner enabled it.
      for (const layer of ["transform", "support"]) {
        for (const a of L.agentsInLayer(layer)) {
          const keys = [].concat(a.plan || []);
          const level = keys.length ? Math.max(...keys.map((k) => ctx.plan[k] || 0)) : 1;
          if (!a.always && !level) {
            trace.push({ id: a.id, name: a.name, layer: a.layer, ai: !!a.ai, status: "skipped", ms: 0 });
            continue;
          }
          await L.runAgent(a, ctx, trace, level);
        }
      }

      const report = {
        ok: true,
        url: location.href,
        title: document.title,
        totalMs: Math.round(performance.now() - t0),
        cls: { before: ctx.cls.before, after: ctx.cls.after, band: L.clsBand(ctx.cls.before), bandAfter: L.clsBand(ctx.cls.after) },
        drivers: ctx.cls.drivers,
        features: ctx.features,
        featuresAfter: ctx.featuresAfter,
        aiEnabled: ctx.aiEnabled,
        trace,
      };
      L.state.ctx = ctx;
      L.state.report = report;
      return report;
    } catch (e) {
      L.undoAll(ctx);
      return { ok: false, error: String(e && e.message || e), trace };
    } finally {
      L.state.running = false;
    }
  };

  /** Measure only (no changes) — used by the popup to show the page's score. */
  L.measure = async () => {
    const ctx = { root: L.state.ctx?.root || null, features: {}, stats: {}, found: {}, settings: {} };
    await L.perceive(ctx, []);
    const cls = L.scoreCLS(ctx.features);
    return { ok: true, cls, band: L.clsBand(cls), features: ctx.features, words: ctx.stats.words };
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string" || !msg.type.startsWith("lucid:")) return;
    (async () => {
      switch (msg.type) {
        case "lucid:ping": return { ok: true, adapted: !!L.state.ctx, running: L.state.running, report: L.state.report };
        case "lucid:run": return L.run(msg.settings);
        case "lucid:restore": L.restore(); return { ok: true };
        case "lucid:measure": return L.measure();
        default: return { ok: false, error: "unknown message" };
      }
    })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true; // async response
  });

  // Auto-adapt every page if the user turned it on.
  chrome.storage.local.get(["settings"], ({ settings }) => {
    if (settings?.autoAdapt && settings.profiles?.length && window.top === window) {
      const go = () => L.run(settings);
      document.readyState === "complete" ? setTimeout(go, 300) : addEventListener("load", () => setTimeout(go, 300), { once: true });
    }
  });
})();

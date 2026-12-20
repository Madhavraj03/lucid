// Layer 4 · Support & Verify — reading aids that stay on the page, and a
// verifier that re-measures the page and rolls back if something broke.
(() => {
  const L = globalThis.Lucid;

  // 20 ─ ReadingGuide: line ruler (dyslexia) or paragraph focus dimming (ADHD).
  L.registerAgent({
    id: "reading-guide",
    name: "Reading Guide",
    layer: "support",
    plan: ["ruler", "focusDim"],
    description: "Line ruler that follows the pointer, or dims everything but the current paragraph.",
    run(ctx) {
      const out = {};
      if (ctx.plan.ruler) {
        const band = L.el("div", { class: "lucid-ui lucid-ruler", "aria-hidden": "true" });
        band.style.transform = `translateY(${Math.round(innerHeight * 0.4)}px)`;
        document.body.append(band);
        const move = (e) => { band.style.transform = `translateY(${e.clientY - 22}px)`; };
        addEventListener("mousemove", move, { passive: true });
        ctx.undo.push(() => { removeEventListener("mousemove", move); band.remove(); });
        out.ruler = true;
      }
      if (ctx.plan.focusDim) {
        ctx.root.classList.add("lucid-focus-mode", `lucid-focus-${ctx.plan.focusDim}`);
        const blocks = () => [...ctx.root.querySelectorAll("p, li, h1, h2, h3, h4, blockquote, figure, .lucid-card")];
        let current = null;
        const update = () => {
          const mid = innerHeight * 0.4;
          let best = null, dist = Infinity;
          for (const b of blocks()) {
            const r = b.getBoundingClientRect();
            if (r.bottom < 0 || r.top > innerHeight) continue;
            const d = Math.abs((r.top + r.bottom) / 2 - mid);
            if (d < dist) { dist = d; best = b; }
          }
          if (best !== current) { current?.classList.remove("lucid-focused"); best?.classList.add("lucid-focused"); current = best; }
        };
        addEventListener("scroll", update, { passive: true });
        update();
        ctx.undo.push(() => {
          removeEventListener("scroll", update);
          current?.classList.remove("lucid-focused");
          ctx.root.classList.remove("lucid-focus-mode", `lucid-focus-${ctx.plan.focusDim}`);
        });
        out.focusDimming = true;
      }
      return out;
    },
  });

  // 21 ─ OutlineAgent: predictable structure — outline, progress, time left.
  L.registerAgent({
    id: "outline",
    name: "Outline & Progress Agent",
    layer: "support",
    plan: "outline",
    description: "Floating outline of headings, reading progress and time left.",
    run(ctx) {
      const heads = [...ctx.root.querySelectorAll("h1, h2, h3")].filter((h) => !L.isLucidUI(h) && L.isVisible(h) && h.textContent.trim());
      const bar = L.el("div", { class: "lucid-ui lucid-progress", role: "progressbar", "aria-label": "Reading progress" });
      const fill = L.el("div", { class: "lucid-progress-fill" });
      bar.append(fill);
      const left = L.el("span", { class: "lucid-outline-left" });
      const panel = L.el("nav", { class: "lucid-ui lucid-outline", "aria-label": "Page outline" }, [
        L.el("div", { class: "lucid-outline-head" }, [
          L.el("strong", { text: "On this page" }),
          L.el("span", {}, [
            L.el("button", { class: "lucid-outline-toggle", text: "–", title: "Collapse", "aria-label": "Collapse outline", onclick: (e) => { panel.classList.toggle("lucid-min"); e.target.textContent = panel.classList.contains("lucid-min") ? "+" : "–"; } }),
            L.el("button", { class: "lucid-outline-toggle", text: "×", title: "Close", "aria-label": "Close outline", onclick: (e) => { e.preventDefault(); e.stopPropagation(); panel.remove(); } }),
          ]),
        ]),
        heads.length ? L.el("ol", {}, heads.map((h) =>
          L.el("li", { class: `lucid-${h.tagName.toLowerCase()}` }, [
            L.el("a", { href: "#", text: h.textContent.trim().slice(0, 70), onclick: (e) => { e.preventDefault(); h.scrollIntoView({ behavior: "auto", block: "start" }); } }),
          ]))) : L.el("p", { class: "lucid-muted", text: "No headings on this page." }),
        left,
      ]);
      // on narrow windows start collapsed so the panel doesn't cover the text
      if (innerWidth < 1100) { panel.classList.add("lucid-min"); panel.querySelector(".lucid-outline-toggle").textContent = "+"; }
      document.body.append(bar, panel);
      const words = ctx.stats.words || 0;
      const update = () => {
        const r = ctx.root.getBoundingClientRect();
        const total = Math.max(1, r.height - innerHeight * 0.6);
        const done = L.clamp01(-r.top / total);
        fill.style.width = `${(done * 100).toFixed(1)}%`;
        bar.setAttribute("aria-valuenow", String(Math.round(done * 100)));
        const mins = Math.ceil(((1 - done) * words) / 200);
        left.textContent = done >= 0.98 ? "Finished ✓" : `About ${mins} min left`;
      };
      addEventListener("scroll", update, { passive: true });
      update();
      ctx.undo.push(() => { removeEventListener("scroll", update); bar.remove(); panel.remove(); });
      return { headings: heads.length };
    },
  });

  // 22 ─ Verifier: re-measure, check nothing important vanished, roll back if broken.
  L.registerAgent({
    id: "verifier",
    name: "Verifier",
    layer: "support",
    always: true,
    description: "Re-scores the adapted page and rolls back if the article was damaged.",
    async run(ctx) {
      const after = { root: ctx.root, features: {}, stats: {}, found: {}, settings: ctx.settings };
      const quietTrace = [];
      await L.perceive(after, quietTrace);
      ctx.cls.after = L.scoreCLS(after.features);
      ctx.featuresAfter = after.features;

      const rootVisible = L.isVisible(ctx.root);
      // Damage check: how many of the article's original paragraphs are still
      // on the page and visible? (Simplifying shortens text, so we count
      // paragraphs rather than words.)
      const originals = ctx.allParagraphs || [];
      const surviving = originals.filter((p) => p.isConnected && L.isVisible(p)).length;
      const retention = originals.length ? surviving / originals.length : 1;
      const broken = !rootVisible || retention < 0.6;
      if (broken) {
        L.undoAll(ctx);
        ctx.cls.after = ctx.cls.before;
      }
      return {
        clsBefore: +ctx.cls.before.toFixed(3),
        clsAfter: +ctx.cls.after.toFixed(3),
        change: +(ctx.cls.after - ctx.cls.before).toFixed(3),
        paragraphsKept: `${surviving}/${originals.length}`,
        verdict: broken ? "rolled back — article was damaged" : ctx.cls.after < ctx.cls.before ? "load reduced ✓" : "no measurable reduction",
      };
    },
  });
})();

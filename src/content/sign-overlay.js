// Sign captions overlay: a draggable caption bar on the call page, fed by the
// Lucid sign captions window (src/sign/sign.js) via "lucid:sign-caption".
// Lives in a shadow root so the page's CSS can't restyle it.
(() => {
  if (globalThis.__lucidSignOverlay) return;
  globalThis.__lucidSignOverlay = true;
  let host = null, textEl = null, stateEl = null;

  function build() {
    host = document.createElement("div");
    host.className = "lucid-ui";
    host.style.cssText = "position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        .bar { min-width:320px; max-width:min(80vw,900px); background:rgba(17,17,17,.88); color:#fff; border-radius:14px;
               padding:10px 40px 12px 16px; font:600 26px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;
               box-shadow:0 6px 24px rgba(0,0,0,.35); cursor:move; user-select:none; position:relative; }
        .state { font:500 12px system-ui,sans-serif; color:#7ee0a8; margin-bottom:2px; }
        .tag { font:700 10px system-ui,sans-serif; color:#111; background:#7ee0a8; border-radius:4px; padding:1px 5px; margin-right:6px; }
        .text:empty::before { content:"…"; color:#888; }
        button { position:absolute; top:6px; right:8px; background:none; border:0; color:#aaa; font-size:18px; cursor:pointer; }
        button:hover { color:#fff; }
      </style>
      <div class="bar" role="status" aria-live="polite">
        <div class="state"><span class="tag" id="tag">LUCID · SIGN</span><span id="state"></span></div>
        <div class="text" id="text"></div>
        <button title="Hide captions" aria-label="Hide captions">×</button>
      </div>`;
    textEl = root.getElementById("text");
    stateEl = root.getElementById("state");
    host.__tag = root.getElementById("tag");
    root.querySelector("button").addEventListener("click", () => { host.remove(); host = null; });
    // drag to move
    const bar = root.querySelector(".bar");
    bar.addEventListener("pointerdown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      const r = host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.setPointerCapture(e.pointerId);
      const move = (ev) => { host.style.left = `${ev.clientX - dx}px`; host.style.top = `${ev.clientY - dy}px`; host.style.bottom = "auto"; host.style.transform = "none"; };
      const up = () => { bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); };
      bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up);
    });
    document.documentElement.append(host);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== "lucid:sign-caption") return;
    if (msg.on === false) { host?.remove(); host = null; reply({ ok: true }); return; }
    if (!host) build();
    if (typeof msg.text === "string") textEl.textContent = msg.text;
    if (typeof msg.state === "string") stateEl.textContent = msg.state;
    if (typeof msg.lang === "string") host.__tag.textContent = `LUCID · ${msg.lang.toUpperCase()}`;
    reply({ ok: true });
  });
})();

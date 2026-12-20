// Lucid sign captions window.
// Opened from the popup with ?tab=<id>&stream=<tabCapture stream id>.
// Captures that tab, lets the user box the signer, tracks hands with
// MediaPipe Holistic (bundled locally) and asks the local ISL server
// (sign-server/server.py) which sign it is. Captions are shown here and,
// optionally, as an overlay on the call page itself.
const SERVER = "http://localhost:8770";
const $ = (id) => document.getElementById(id);
const err = (m) => { $("err").textContent = m || ""; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const params = new URLSearchParams(location.search);
const targetTab = params.has("tab") ? +params.get("tab") : null;
const hasChrome = !!globalThis.chrome?.tabs;
let lang = localStorage.getItem("lucidSignLang") || "asl"; // "asl" | "isl"

const preview = $("preview"), pctx = preview.getContext("2d");
const crop = document.createElement("canvas"), cctx = crop.getContext("2d");
let stream = null, region = null, selecting = false, running = false, holistic = null, lastResults = null;
let lastT = 0, fpsEMA = 0;
const setStep = (n) => [1, 2, 3].forEach((i) => { $("s" + i).className = "step" + (i === n ? " on" : i < n ? " done" : ""); });

// ---------- MediaPipe Holistic (files in ./mediapipe) ----------
const pts = (lm, n) => lm ? lm.map((p) => [p.x, p.y]) : Array.from({ length: n }, () => [0, 0]);
const toFrame = (r) => [...pts(r.poseLandmarks?.slice(0, 33), 33), ...pts(r.leftHandLandmarks, 21), ...pts(r.rightHandLandmarks, 21)];
function makeHolistic() {
  holistic = new Holistic({ locateFile: (f) => new URL(`mediapipe/${f}`, location.href).href });
  holistic.setOptions({ modelComplexity: 1, smoothLandmarks: true, refineFaceLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  holistic.onResults((r) => { lastResults = r; });
  const blank = document.createElement("canvas"); blank.width = blank.height = 64;
  window.__warm = holistic.send({ image: blank }).then(() => true); // load models up front
}

// ---------- preview + box selection ----------
let drag = null, dragStart = null;
function drawPreview(src, w, h) {
  const scale = Math.min(1, 720 / w);
  const pw = Math.round(w * scale), ph = Math.round(h * scale);
  if (preview.width !== pw || preview.height !== ph) { preview.width = pw; preview.height = ph; }
  pctx.drawImage(src, 0, 0, pw, ph);
  const r = selecting && drag ? drag : region;
  if (r) {
    const [x, y, rw, rh] = [r.x * pw, r.y * ph, r.w * pw, r.h * ph];
    pctx.fillStyle = "rgba(0,0,0,.45)";
    pctx.fillRect(0, 0, pw, y); pctx.fillRect(0, y + rh, pw, ph - y - rh);
    pctx.fillRect(0, y, x, rh); pctx.fillRect(x + rw, y, pw - x - rw, rh);
    pctx.strokeStyle = "#7ee0a8"; pctx.lineWidth = 3; pctx.strokeRect(x, y, rw, rh);
  }
  if (region && lastResults && !selecting) drawSkeleton(lastResults);
}
const HAND = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const ARMS = [[11,12],[11,13],[13,15],[12,14],[14,16]];
function drawSkeleton(r) {
  const map = (p) => [(region.x + p.x * region.w) * preview.width, (region.y + p.y * region.h) * preview.height];
  const lines = (lm, edges, color) => {
    if (!lm) return; pctx.strokeStyle = color; pctx.lineWidth = 2;
    for (const [a, b] of edges) { const [x1, y1] = map(lm[a]), [x2, y2] = map(lm[b]); pctx.beginPath(); pctx.moveTo(x1, y1); pctx.lineTo(x2, y2); pctx.stroke(); }
  };
  lines(r.poseLandmarks, ARMS, "rgba(255,255,255,.85)");
  lines(r.leftHandLandmarks, HAND, "#7ee0a8");
  lines(r.rightHandLandmarks, HAND, "#ffc86b");
}
const pos = (e) => { const b = preview.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (e.clientY - b.top) / b.height))]; };
preview.addEventListener("pointerdown", (e) => { if (!selecting) return; dragStart = pos(e); drag = null; preview.setPointerCapture(e.pointerId); });
preview.addEventListener("pointermove", (e) => {
  if (!selecting || !dragStart) return;
  const [x, y] = pos(e);
  drag = { x: Math.min(x, dragStart[0]), y: Math.min(y, dragStart[1]), w: Math.abs(x - dragStart[0]), h: Math.abs(y - dragStart[1]) };
});
preview.addEventListener("pointerup", () => {
  if (!selecting || !drag) return;
  dragStart = null;
  if (drag.w < 0.05 || drag.h < 0.05) { drag = null; return; }
  setRegion(drag);
});
function setRegion(r) {
  region = r; drag = null; selecting = false;
  $("hintbar").hidden = true; $("reselect").disabled = false;
  resetCaptions(); setStep(3);
  setState("Watching the box for signing…");
  overlay({ on: true });
}
function startSelecting() {
  selecting = true; region = null; $("hintbar").hidden = false; setStep(2);
  setState("Draw a box around the signer above.");
}
$("reselect").addEventListener("click", startSelecting);

// ---------- frames ----------
// MediaStreamTrackProcessor keeps delivering frames even when this window
// is behind the call window (requestAnimationFrame would pause).
async function pump(track) {
  running = true;
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  while (running) {
    const { value: frame, done } = await reader.read();
    if (done) break;
    try { await handleFrame(frame, frame.displayWidth, frame.displayHeight, frame.timestamp / 1000); }
    catch (e) { err("Tracking error: " + e.message); }
    finally { frame.close(); }
  }
  reader.releaseLock();
}
let lastPreview = 0;
async function handleFrame(src, w, h, t) {
  if (!w || !h) return;
  const now = performance.now();
  if (!document.hidden && now - lastPreview > 66) { drawPreview(src, w, h); lastPreview = now; }
  if (!region) return;
  const sx = region.x * w, sy = region.y * h, sw = region.w * w, sh = region.h * h;
  const k = Math.min(1, 1280 / Math.max(sw, sh));
  // The models were trained on 16:9 video, so put the box contents in the middle
  // of a black 16:9 canvas; stretching a tall box changes hand shapes and the
  // model sees different signs.
  const bw = Math.round(sw * k), bh = Math.round(sh * k);
  const cw = Math.max(bw, Math.round(bh * 16 / 9)), ch = Math.max(bh, Math.round(cw * 9 / 16));
  if (crop.width !== cw || crop.height !== ch) { crop.width = cw; crop.height = ch; }
  cctx.fillStyle = "#000"; cctx.fillRect(0, 0, cw, ch);
  cctx.drawImage(src, sx, sy, sw, sh, (cw - bw) / 2, (ch - bh) / 2, bw, bh);
  lastResults = null;
  await holistic.send({ image: crop });
  const r = lastResults;
  if (!r) return;
  if (lastT) fpsEMA = fpsEMA ? fpsEMA * 0.9 + (1000 / (now - lastT)) * 0.1 : 1000 / (now - lastT);
  lastT = now;
  $("fps").textContent = `${fpsEMA.toFixed(0)} fps`;
  $("dotBody").classList.toggle("on", !!r.poseLandmarks);
  $("dotLeft").classList.toggle("on", !!r.leftHandLandmarks);
  $("dotRight").classList.toggle("on", !!r.rightHandLandmarks);
  feed({ kps: toFrame(r), t, hands: !!(r.leftHandLandmarks || r.rightHandLandmarks), body: !!r.poseLandmarks });
}

function start(newStream) {
  err();
  if (!holistic) makeHolistic();
  stop(false);
  stream = newStream;
  const track = stream.getVideoTracks()[0];
  track.addEventListener("ended", () => { stop(); setStep(1); setState("Capture ended. Click “Capture another window” or reopen from the Lucid popup."); });
  $("msg").hidden = true; preview.hidden = false; $("stop").disabled = false;
  pump(track).catch((e) => err("Video error: " + e.message));
  startSelecting();
}
function stop(hideOverlay = true) {
  running = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null; region = null; $("captionGuess").textContent = "";
  $("stop").disabled = true; $("reselect").disabled = true; $("hintbar").hidden = true;
  if (hideOverlay) overlay({ on: false });
}
$("stop").addEventListener("click", () => { stop(); setStep(1); setState("Stopped."); });

// 1) tab capture: the stream id comes from the popup (no picker needed)
async function captureTab(streamId) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30 } },
  });
}
// 2) fallback: let the user pick a window (Zoom app, another browser, etc.)
$("pick").addEventListener("click", async () => {
  try { start(await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })); }
  catch (e) { if (e.name !== "NotAllowedError") err("Couldn't capture: " + e.message); }
});

// ---------- captions on the call page ----------
function overlay(msg) {
  if (!hasChrome || targetTab == null || (msg.on !== false && !$("onPage").checked)) return;
  chrome.tabs.sendMessage(targetTab, { type: "lucid:sign-caption", lang, ...msg }, () => void chrome.runtime.lastError);
}
$("onPage").addEventListener("change", () => overlay($("onPage").checked ? { on: true, text: $("captionText").textContent, state: $("state").textContent } : { on: false }));
window.addEventListener("beforeunload", () => overlay({ on: false }));

// ---------- server ----------
async function predict(fs, top = 3) {
  const res = await fetch(`${SERVER}/predict`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ frames: fs.map((f) => f.kps), t: fs.map((f) => f.t), top, lang }) });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || res.statusText);
  return j;
}
let serverOK = false, signList = [];
function renderSigns() {
  const box = $("signs"), q = $("search").value.toLowerCase();
  box.textContent = "";
  signList.filter((s) => s.toLowerCase().includes(q)).forEach((s) => box.append(Object.assign(document.createElement("span"), { textContent: s })));
  document.querySelector("details:last-of-type summary").textContent = `Signs it can recognise (${signList.length})`;
}
$("search").addEventListener("input", renderSigns);
$("lang").value = lang;
$("lang").addEventListener("change", () => {
  lang = $("lang").value;
  localStorage.setItem("lucidSignLang", lang);
  resetCaptions(); err(); checkServer();
  overlay({ on: !!region, lang });
});
async function checkServer() {
  try {
    const res = await fetch(`${SERVER}/signs?lang=${lang}`);
    const j = await res.json();
    if (!res.ok) {  // server is up but this language's model isn't downloaded
      serverOK = false;
      $("server").textContent = `server: no ${lang.toUpperCase()} model ✗`;
      err(`The sign server doesn't have the ${lang.toUpperCase()} model. Loaded: ${(j.languages || []).join(", ").toUpperCase() || "none"}. See sign-server/README.md to download it.`);
      return;
    }
    serverOK = true;
    signList = j.signs;
    $("server").textContent = "server: ready ✓";
    renderSigns();
    if ($("err").textContent.startsWith("The sign server")) err();
  } catch {
    serverOK = false;
    $("server").textContent = "server: not running ✗";
    err("The sign server isn't running. In the lucid/sign-server folder run:\nOPENHANDS_DIR=$PWD/OpenHands ./venv/bin/python server.py --ckpt ckpt");
    setTimeout(checkServer, 3000);
  }
}
checkServer();

// ---------- continuous captions ----------
// Sign-by-sign: watch how fast the wrists move. A sign starts when the hands
// start moving and ends when they pause; the whole sign (plus a little before
// and after) is then classified at once, the way the model was trained.
// Signing that never pauses is cut into 3.5 s pieces.
const ON_SPEED = 0.9, OFF_SPEED = 0.45; // shoulder-widths per second
const QUIET_MS = 350, PAD_MS = 300, MIN_SEG_MS = 450, MAX_SEG_MS = 3500, KEEP_MS = 8000;
let hist = [], speed = 0, seg = null, quietSince = null, queue = Promise.resolve(), words = [];
function resetCaptions() { hist = []; speed = 0; seg = null; quietSince = null; }
function shoulderWidth(k) { return k[11][0] && k[12][0] ? Math.hypot(k[11][0] - k[12][0], k[11][1] - k[12][1]) : 0; }
function wristSpeed(f) {
  // compare with the frame ~120 ms earlier
  let j = hist.length - 1;
  while (j > 0 && f.t - hist[j].t < 120) j--;
  const g = hist[j];
  if (!g || g === f || f.t <= g.t) return 0;
  const sw = shoulderWidth(f.kps);
  if (!sw) return 0;
  let best = 0;
  for (const w of [15, 16]) best = Math.max(best, Math.hypot(f.kps[w][0] - g.kps[w][0], f.kps[w][1] - g.kps[w][1]));
  return best / sw / ((f.t - g.t) / 1000);
}
function feed(f) {
  if (hist.length && f.t < hist[hist.length - 1].t) resetCaptions(); // clock jumped back
  hist.push(f);
  while (hist.length && f.t - hist[0].t > KEEP_MS) hist.shift();
  speed = speed * 0.6 + wristSpeed(f) * 0.4;
  window.__speeds?.push([+(window.__testVideo?.currentTime ?? 0).toFixed(2), +speed.toFixed(2)]);
  if (!f.body) {
    // the tracker can lose the person for a moment: finish the current sign rather than drop it
    if (seg) endSign(f.t, false);
    return setState("Can't see a person in the box. Redraw it around the signer.");
  }
  if (!seg) {
    if (speed > ON_SPEED && f.hands) { seg = { start: f.t - PAD_MS }; quietSince = null; setState("Reading a sign…"); }
    else setState(f.hands ? "Signer found · waiting for signing…" : "Signer found · waiting for hands…");
    return;
  }
  if (speed < OFF_SPEED) { quietSince ??= f.t; if (f.t - quietSince >= QUIET_MS) endSign(f.t, false); }
  else quietSince = null;
  if (seg && f.t - seg.start > MAX_SEG_MS) endSign(f.t, true);
}
function endSign(t, stillMoving) {
  const s = seg;
  seg = stillMoving ? { start: t - PAD_MS } : null;
  quietSince = null;
  const frames = hist.filter((x) => x.t >= s.start && x.t <= t);
  if (t - s.start < MIN_SEG_MS + PAD_MS || frames.length < 10 || frames.filter((x) => x.hands).length < frames.length * 0.25) return;
  if (!serverOK) return;
  // classify in order, one at a time
  queue = queue.then(() => predict(frames, 3)).then((r) => {
    showTop(r.top);
    window.__seglog?.push(`${(s.start / 1000).toFixed(1)}-${(t / 1000).toFixed(1)}s n${frames.length}: ` + r.top.map(([g, p]) => `${g} ${Math.round(p * 100)}`).join(", "));
    const [sign, p] = r.top[0];
    const alts = r.top.slice(1).filter(([, q]) => q >= 0.05).map(([g]) => g);
    if (p >= +$("threshold").value) { emit(sign, alts); $("captionGuess").textContent = ""; }
    else $("captionGuess").textContent = `${sign}? (not sure)`;
  }).catch((e) => { err(e.message); checkServer(); });
}
let lastState = "";
function setState(s) {
  $("state").textContent = s;
  if (s !== lastState) { lastState = s; if (region) overlay({ on: true, state: s }); }
}
function emit(sign, alts = []) {
  words.push(sign);
  const text = words.slice(-8).join(" · ");
  $("captionText").textContent = text;
  overlay({ on: true, text, state: $("state").textContent });
  const row = document.createElement("div");
  row.innerHTML = "<time></time><span></span>";
  row.firstChild.textContent = new Date().toLocaleTimeString();
  row.lastChild.textContent = alts.length ? `${sign}  (or: ${alts.join(", ")})` : sign;
  $("transcript").prepend(row);
}
function showTop(top) {
  const el = $("liveTop"); el.textContent = "";
  for (const [sign, p] of top) {
    const row = document.createElement("div"); row.className = "result";
    row.innerHTML = `<span></span><div class="bar"><div style="width:${(p * 100).toFixed(1)}%"></div></div><span class="p">${Math.round(p * 100)}%</span>`;
    row.firstChild.textContent = sign; el.append(row);
  }
}
$("clear").addEventListener("click", () => { words = []; $("captionText").textContent = ""; $("transcript").textContent = ""; overlay({ on: true, text: "" }); resetCaptions(); });
$("copy").addEventListener("click", () => navigator.clipboard.writeText([...$("transcript").children].reverse().map((d) => d.textContent).join("\n")));

// ---------- start ----------
(async () => {
  const streamId = params.get("stream");
  const testVideo = params.get("test_video"); // automated tests only
  try {
    if (streamId) start(await captureTab(streamId));
    else if (testVideo) {
      const v = document.createElement("video");
      v.muted = true; v.crossOrigin = "anonymous"; v.src = testVideo;
      await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error("test video failed to load")); });
      window.__testVideo = v;
      start(v.captureStream());
    } else if (params.has("pick")) {
      $("msg").textContent = "Click “Capture another window” and choose the tab or window with your call.\n(Tip: reload Lucid in chrome://extensions to skip this step next time.)";
      $("msg").style.whiteSpace = "pre-line";
      $("pick").classList.add("primary");
      makeHolistic();
    } else {
      $("msg").textContent = "Open this from the Lucid popup on the tab with your call, or click “Capture another window”.";
      makeHolistic();
    }
  } catch (e) {
    $("msg").textContent = "Couldn't capture the tab (" + e.message + "). Click “Capture another window” to pick it instead.";
    if (!holistic) makeHolistic();
  }
})();
window.__setRegion = setRegion;
window.__words = () => words;

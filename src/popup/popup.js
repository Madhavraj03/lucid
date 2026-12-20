const $ = (id) => document.getElementById(id);
const DEFAULTS = { profiles: [], intensity: 2, useAI: true, autoAdapt: false, overrides: {} };
let settings = { ...DEFAULTS };
let tabId = null;

const LAYER_NAMES = { perceive: "Layer 1 · Perceive", assess: "Layer 2 · Assess & Plan", transform: "Layer 3 · Transform", support: "Layer 4 · Support & Verify" };
const FEATURE_LABELS = {
  sentence_length: "long sentences", word_complexity: "complex words", text_density: "walls of text", distractions: "distractions",
  motion: "motion", link_density: "link clutter", visual_noise: "visual noise", structure_deficit: "little structure",
};

async function save() { await chrome.storage.local.set({ settings }); }

function render() {
  document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(settings.profiles.includes(c.dataset.profile))));
  document.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.intensity === settings.intensity)));
  $("useAI").checked = settings.useAI;
  $("autoAdapt").checked = settings.autoAdapt;
  $("focusAnchor").checked = settings.overrides.focusAnchor === true;
  $("run").disabled = !settings.profiles.length;
  if (!settings.profiles.length) msg("Pick at least one profile.");
}

function msg(text, isError = false) {
  $("message").textContent = text || "";
  $("message").classList.toggle("error", isError);
}

function showScore(before, after, drivers) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  $("meterBefore").style.width = pct(before);
  if (after != null) {
    $("meterAfter").style.width = pct(after);
    $("scoreNum").textContent = `${Math.round(before * 100)} → ${Math.round(after * 100)}`;
    const drop = before - after;
    $("scoreText").textContent = drop > 0.005 ? `Reduced by ${Math.round((drop / Math.max(before, 0.01)) * 100)}%` : "No measurable reduction";
  } else {
    $("meterAfter").style.width = "0";
    $("scoreNum").textContent = Math.round(before * 100);
    const band = before < 0.35 ? "Low" : before < 0.55 ? "Moderate" : before < 0.7 ? "High" : "Very high";
    $("scoreText").textContent = `${band} load`;
  }
  if (drivers?.length) {
    const top = drivers.filter((d) => d.impact > 0).slice(0, 3).map((d) => FEATURE_LABELS[d.name] || d.name);
    $("drivers").textContent = top.length ? `Main causes: ${top.join(", ")}` : "";
  }
}

function summarize(r) {
  if (!r) return "";
  if (r.error) return `⚠ ${r.error}`;
  if (r.note) return r.note;
  const parts = [];
  for (const [k, v] of Object.entries(r)) {
    if (v == null || typeof v === "object") continue;
    parts.push(`${k.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bai\b/g, "AI")}: ${v}`);
  }
  return parts.slice(0, 4).join(" · ");
}

function showReport(report) {
  $("report").hidden = false;
  $("totalMs").textContent = `· ${report.trace.filter((t) => t.status !== "skipped").length} ran · ${(report.totalMs / 1000).toFixed(1)}s`;
  const box = $("trace");
  box.textContent = "";
  let layer = null;
  for (const t of report.trace) {
    if (t.layer !== layer) {
      layer = t.layer;
      const h = document.createElement("div");
      h.className = "layer";
      h.textContent = LAYER_NAMES[layer];
      box.append(h);
    }
    const row = document.createElement("div");
    row.className = `agent ${t.status}`;
    const dot = document.createElement("span"); dot.className = "dot";
    const name = document.createElement("span"); name.textContent = t.name;
    if (t.ai) { const tag = document.createElement("span"); tag.className = "ai-tag"; tag.textContent = "AI"; name.append(tag); }
    const ms = document.createElement("span"); ms.className = "ms"; ms.textContent = t.status === "skipped" ? "skipped" : `${t.ms} ms`;
    row.append(dot, name, ms);
    const d = summarize(t.result);
    if (d) { const det = document.createElement("div"); det.className = "detail"; det.textContent = d; row.append(det); }
    box.append(row);
  }
  showScore(report.cls.before, report.cls.after, report.drivers);
  $("restore").disabled = false;
}

const CONTENT_FILES = ["content/model.js", "content/core.js", "content/perceive.js", "content/assess.js", "content/transform.js", "content/support.js", "content/run.js"];

async function send(message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Page was open before Lucid was installed: inject now and retry once.
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content/lucid.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  const stored = (await chrome.storage.local.get(["settings", "apiKey"]));
  settings = { ...DEFAULTS, ...(stored.settings || {}), overrides: { ...(stored.settings?.overrides || {}) } };
  $("aiStatus").textContent = stored.apiKey ? "· Claude ready" : "· add API key in ⚙ (works offline without it)";
  render();

  if (!tab?.url || !/^https?:/.test(tab.url)) {
    msg("Lucid works on regular web pages (http/https).", true);
    $("run").disabled = true;
    $("scoreText").textContent = "Not available on this page";
    return;
  }
  try {
    const status = await send({ type: "lucid:ping" });
    if (status?.report) showReport(status.report);
    else {
      const m = await send({ type: "lucid:measure" });
      if (m?.ok) showScore(m.cls, null, null);
    }
    if (status?.running) { $("run").disabled = true; msg("Adapting…"); }
  } catch (e) {
    $("scoreText").textContent = "Couldn't read this page";
    msg(String(e.message || e), true);
  }
}

document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", async () => {
  const p = c.dataset.profile;
  settings.profiles = settings.profiles.includes(p) ? settings.profiles.filter((x) => x !== p) : [...settings.profiles, p];
  await save(); render(); if (settings.profiles.length) msg("");
}));
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", async () => {
  settings.intensity = +b.dataset.intensity; await save(); render();
}));
$("useAI").addEventListener("change", async (e) => { settings.useAI = e.target.checked; await save(); });
$("autoAdapt").addEventListener("change", async (e) => { settings.autoAdapt = e.target.checked; await save(); });
$("focusAnchor").addEventListener("change", async (e) => {
  if (e.target.checked) settings.overrides.focusAnchor = true; else delete settings.overrides.focusAnchor;
  await save();
});
$("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  msg(settings.useAI ? "Adapting… (AI agents can take a few seconds)" : "Adapting…");
  try {
    const report = await send({ type: "lucid:run", settings });
    if (!report?.ok) throw new Error(report?.error || "Something went wrong.");
    showReport(report);
    const errs = report.trace.filter((t) => t.result?.error).map((t) => t.result.error);
    msg(errs.length ? `Used on-device fallback: ${errs[0]}` : "Done. Scroll the page to see the changes.", errs.length > 0);
  } catch (e) {
    msg(String(e.message || e), true);
  } finally {
    $("run").disabled = !settings.profiles.length;
  }
});

$("restore").addEventListener("click", async () => {
  await send({ type: "lucid:restore" });
  $("report").hidden = true;
  $("restore").disabled = true;
  msg("Original page restored.");
  const m = await send({ type: "lucid:measure" });
  if (m?.ok) showScore(m.cls, null, null);
});

// Sign captions: capture this tab (no picker) and open the captions window.
$("signBtn").addEventListener("click", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (/^https?:/.test(tab?.url || "")) {
      // pages opened before Lucid was installed don't have the overlay yet
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/sign-overlay.js"] }).catch(() => {});
    }
    // tabCapture needs the extension to be reloaded after the permission was added;
    // without it, open the window anyway and let the user pick the call window.
    let streamId = null;
    if (chrome.tabCapture?.getMediaStreamId) {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }).catch(() => null);
    }
    const q = streamId ? `&stream=${encodeURIComponent(streamId)}` : "&pick=1";
    await chrome.windows.create({ url: `sign/sign.html?tab=${tab.id}${q}`, type: "popup", width: 560, height: 820 });
    window.close();
  } catch (e) {
    msg(`Couldn't start sign captions: ${e.message || e}`, true);
  }
});

init();

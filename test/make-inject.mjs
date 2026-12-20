// Builds test/inject.js: one file with a chrome.* shim, Lucid's CSS and all
// content scripts, so the pipeline can be pasted/evaluated into any live site.
import { readFileSync, writeFileSync } from "node:fs";
const cs = JSON.parse(readFileSync("dist/manifest.json", "utf8")).content_scripts[0];
const css = cs.css.map((c) => readFileSync(`dist/${c}`, "utf8")).join("\n");
const js = cs.js.map((j) => readFileSync(`dist/${j}`, "utf8")).join("\n;\n");
const out = `(() => {
if (window.Lucid && window.Lucid.__runLoaded) return "already loaded";
window.chrome = window.chrome || {};
chrome.runtime = { lastError: null, sendMessage(m, cb) { setTimeout(() => cb && cb(m.type === "lucid:ai-status" ? { ready: false } : { ok: false, error: "no AI in test" }), 0); }, onMessage: { addListener() {} } };
chrome.storage = { local: { get(k, cb) { cb && cb({}); return Promise.resolve({}); } } };
const style = document.createElement("style"); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
${js}
return "loaded";
})()`;
writeFileSync("test/inject.js", out);
console.log("wrote test/inject.js", out.length, "bytes");

// Builds test/harness.html: the demo article + a tiny chrome.* shim + Lucid's
// content scripts, so the pipeline can be tested in any browser tab.
// Run: node test/make-harness.mjs   then serve the project root over http.
import { readFileSync, writeFileSync } from "node:fs";
const manifest = JSON.parse(readFileSync("dist/manifest.json", "utf8"));
const cs = manifest.content_scripts[0];
const shim = `<script>
window.chrome = {
  runtime: {
    lastError: null,
    // Set window.__aiMock = { simplify(payload) {...}, literal(...), summary(...) } to fake Claude.
    sendMessage(msg, cb) {
      const mock = window.__aiMock;
      let res;
      if (msg.type === "lucid:ai-status") res = { ready: !!mock, model: "mock" };
      else if (mock && mock[msg.task]) res = { ok: true, data: mock[msg.task](msg.payload) };
      else res = { ok: false, error: "no AI in harness" };
      setTimeout(() => cb && cb(res), 50);
    },
    onMessage: { addListener() {} },
  },
  storage: { local: { get(keys, cb) { cb && cb({}); return Promise.resolve({}); } } },
};
</script>`;
const tags = cs.css.map((c) => `<link rel="stylesheet" href="../dist/${c}">`).join("\n") + "\n" +
  cs.js.map((j) => `<script src="../dist/${j}"></script>`).join("\n");
const html = readFileSync("demo/article.html", "utf8").replace("</body>", `${shim}\n${tags}\n</body>`);
writeFileSync("test/harness.html", html);
console.log("wrote test/harness.html");

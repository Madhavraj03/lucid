// Save a real web page locally with Lucid's test harness attached, so the
// pipeline can be run against real-world markup and CSS.
// Usage: node test/snapshot-site.mjs <url> <name>   → test/sites/<name>.html
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [url, name] = process.argv.slice(2);
const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36", "accept-language": "en" } });
let html = await res.text();
html = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy[^>]*>/gi, "");
html = html.replace(/<head([^>]*)>/i, `<head$1><base href="${res.url}">`);
const harness = readFileSync("test/harness.html", "utf8");
const tags = harness.slice(harness.indexOf("<script>\nwindow.chrome"), harness.lastIndexOf("</body>"))
  .replaceAll('href="../dist/', 'href="http://localhost:8765/dist/').replaceAll('src="../dist/', 'src="http://localhost:8765/dist/');
html = html.includes("</body>") ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${tags}</body>`) : html + tags;
mkdirSync("test/sites", { recursive: true });
writeFileSync(`test/sites/${name}.html`, html);
console.log(name, res.status, html.length, "bytes");

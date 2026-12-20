// Build the unpacked extension into dist/.  Run: npm run build
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/content", { recursive: true });

// static files
for (const p of ["manifest.json", "popup", "options", "icons", "content"]) cpSync(`src/${p}`, `dist/${p}`, { recursive: true });

// sign captions window + MediaPipe Holistic files (extensions can't load code from a CDN).
// Only the "full" pose model is shipped; the window always uses modelComplexity 1.
cpSync("src/sign", "dist/sign", { recursive: true });
mkdirSync("dist/sign/mediapipe", { recursive: true });
for (const f of ["holistic.js", "holistic.binarypb", "holistic_solution_packed_assets.data", "holistic_solution_packed_assets_loader.js",
  "holistic_solution_simd_wasm_bin.js", "holistic_solution_simd_wasm_bin.wasm", "holistic_solution_wasm_bin.js", "holistic_solution_wasm_bin.wasm",
  "pose_landmark_full.tflite"]) cpSync(`node_modules/@mediapipe/holistic/${f}`, `dist/sign/mediapipe/${f}`);

// the trained model, exposed to content scripts as a global
const model = JSON.parse(readFileSync("src/model/cls_model.json", "utf8"));
writeFileSync("dist/content/model.js", `globalThis.Lucid = globalThis.Lucid || {};\nglobalThis.Lucid.MODEL = ${JSON.stringify(model)};\n`);

// background worker with the Anthropic SDK bundled in
await esbuild.build({
  entryPoints: ["src/background/index.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome120",
  outfile: "dist/background.js",
  minify: true,
  logLevel: "warning",
});
console.log("Built dist/ — load it at chrome://extensions → Load unpacked");

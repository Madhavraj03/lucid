// Lucid background service worker — the only place the API key is used.
// Bundled with esbuild (see build.mjs) so we can use the official Anthropic SDK.
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";

const getKey = async () => (await chrome.storage.local.get("apiKey")).apiKey || "";

const PROFILE_TEXT = {
  adhd: "ADHD (needs short, direct sentences and the main point first)",
  dyslexia: "dyslexia (needs common, easy-to-decode words and short sentences)",
  autism: "autism (needs literal, unambiguous wording: no idioms, sarcasm, metaphors or implied meaning)",
};
const describeProfiles = (ps = []) => ps.map((p) => PROFILE_TEXT[p]).filter(Boolean).join("; ") || "a general reader";

// One schema + prompt per AI task. Structured outputs guarantee valid JSON.
const TASKS = {
  simplify: {
    maxTokens: 16000,
    system: (p) =>
      `You rewrite web-page paragraphs in plain language for a reader with ${describeProfiles(p.profiles)}.
Rules:
- Keep every fact, number, name and the original meaning. Never add information or opinions.
- Use short sentences (about ${p.level >= 3 ? 10 : p.level === 2 ? 14 : 18} words or fewer) and everyday words.
- Replace idioms and figurative language with their literal meaning.
- Write in the same language as the input. Do not use markdown.
- Return every paragraph id you were given, each with its rewritten text.`,
    user: (p) => JSON.stringify({ paragraphs: p.paragraphs }),
    schema: {
      type: "object",
      properties: {
        paragraphs: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string" }, text: { type: "string" } },
            required: ["id", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["paragraphs"],
      additionalProperties: false,
    },
  },
  literal: {
    maxTokens: 8000,
    system: () =>
      `You help autistic readers with figurative language on web pages.
For each paragraph, find idioms, metaphors, sarcasm, hyperbole, euphemisms and other non-literal phrases.
For each one return: the paragraph id, the phrase copied EXACTLY as it appears (same spelling and case, a short span of 1-8 words), and its plain literal meaning in under 15 words.
Skip phrases whose meaning is already literal. Return an empty list if there are none.`,
    user: (p) => JSON.stringify({ paragraphs: p.paragraphs }),
    schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string" }, phrase: { type: "string" }, meaning: { type: "string" } },
            required: ["id", "phrase", "meaning"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
  summary: {
    maxTokens: 4000,
    system: (p) =>
      `You summarise web articles for a reader with ${describeProfiles(p.profiles)}.
Return a one- or two-sentence TL;DR stating the main point plainly, and 3-5 key points of at most 15 words each.
Only use information in the article. Write in the article's language. No markdown.`,
    user: (p) => `Title: ${p.title}\n\nArticle:\n${p.text}`,
    schema: {
      type: "object",
      properties: {
        tldr: { type: "string" },
        key_points: { type: "array", items: { type: "string" } },
      },
      required: ["tldr", "key_points"],
      additionalProperties: false,
    },
  },
};

async function runTask(task, payload) {
  const spec = TASKS[task];
  if (!spec) throw new Error(`Unknown AI task: ${task}`);
  const apiKey = await getKey();
  if (!apiKey) throw new Error("No API key set (open Lucid settings).");

  // Runs inside the extension's own service worker with the user's own key,
  // never inside the web page, so the browser flag is safe here.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: spec.maxTokens,
    // Fast, light rewriting work — low effort keeps page adaptation snappy.
    output_config: { effort: "low", format: { type: "json_schema", schema: spec.schema } },
    // If the model declines, the API retries on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: spec.system(payload),
    messages: [{ role: "user", content: spec.user(payload) }],
  });

  if (response.stop_reason === "refusal") throw new Error("The model declined this page.");
  if (response.stop_reason === "max_tokens") throw new Error("Response was cut off (page too long).");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

const describeError = (e) => {
  if (e instanceof Anthropic.AuthenticationError) return "API key was rejected — check it in Lucid settings.";
  if (e instanceof Anthropic.RateLimitError) return "Rate limited by the API — try again in a moment.";
  if (e instanceof Anthropic.APIStatusError) return `API error ${e.status}: ${e.message}`;
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach the API (offline?).";
  return String(e?.message || e);
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "lucid:ai-status") {
    getKey().then((k) => sendResponse({ ready: !!k, model: MODEL }));
    return true;
  }
  if (msg?.type === "lucid:ai") {
    runTask(msg.task, msg.payload)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((e) => sendResponse({ ok: false, error: describeError(e) }));
    return true;
  }
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});

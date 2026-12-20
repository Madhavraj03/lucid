const $ = (id) => document.getElementById(id);
const status = (t) => ($("status").textContent = t);

chrome.storage.local.get("apiKey").then(({ apiKey }) => {
  if (apiKey) { $("key").placeholder = "Key saved — paste a new one to replace it"; status("✓ A key is saved."); }
});

$("save").addEventListener("click", async () => {
  const key = $("key").value.trim();
  if (!key) return status("Paste a key first.");
  if (!key.startsWith("sk-ant-")) return status("That doesn't look like an Anthropic key (should start with sk-ant-).");
  await chrome.storage.local.set({ apiKey: key });
  $("key").value = "";
  $("key").placeholder = "Key saved — paste a new one to replace it";
  status("✓ Saved. AI agents are on.");
});

$("clear").addEventListener("click", async () => {
  await chrome.storage.local.remove("apiKey");
  $("key").placeholder = "sk-ant-…";
  status("Key removed. Lucid will use on-device agents only.");
});

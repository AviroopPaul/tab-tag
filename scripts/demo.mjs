// End-to-end demo: loads the unpacked extension into Chromium, seeds browsing
// history, injects GROQ_API_KEY from the environment, runs a real query and
// captures screenshots into docs/screenshots/.
//
// Usage: GROQ_API_KEY=gsk_… node scripts/demo.mjs
import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHOTS = path.join(ROOT, "docs", "screenshots");
const PROFILE = path.join(ROOT, ".demo-profile");
const API_KEY = process.env.GROQ_API_KEY;

if (!API_KEY) {
  console.error("Set GROQ_API_KEY in the environment first.");
  process.exit(1);
}

rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const context = await chromium.launchPersistentContext(PROFILE, {
  channel: "chromium",
  headless: true,
  viewport: { width: 400, height: 720 },
  args: [
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
  ],
});

// Resolve the extension id from its MV3 service worker.
let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent("serviceworker");
const extensionId = new URL(worker.url()).host;
console.log("extension id:", extensionId);

// ——— seed some browsing history ———
const SEED_URLS = [
  "https://en.wikipedia.org/wiki/Clothing",
  "https://en.wikipedia.org/wiki/Fast_fashion",
  "https://www.uniqlo.com/us/en/",
  "https://www2.hm.com/en_us/index.html",
  "https://news.ycombinator.com/",
  "https://developer.chrome.com/docs/extensions/reference/api/history",
  "https://github.com/anthropics/claude-code",
];

const seeder = await context.newPage();
for (const url of SEED_URLS) {
  try {
    await seeder.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 });
    console.log("visited:", url);
  } catch {
    console.log("visit failed (may still be in history):", url);
  }
}
await seeder.close();

// ——— open the side panel page ———
const panel = await context.newPage();
panel.on("console", (m) => {
  if (m.text().includes("[tabtag]")) console.log("  ", m.text().slice(0, 400));
});
await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
await panel.waitForTimeout(1200); // let webfonts settle

// 1. welcome / empty state (before any key is set)
await panel.screenshot({ path: path.join(SHOTS, "01-welcome.png") });
console.log("shot: 01-welcome");

// 2. settings drawer with the key field
await panel.click("#settings-btn");
await panel.fill("#api-key", "gsk_????????????????????????");
await panel.fill("#model", "openai/gpt-oss-120b");
await panel.waitForTimeout(300);
await panel.screenshot({ path: path.join(SHOTS, "02-settings.png") });
console.log("shot: 02-settings");
await panel.click("#settings-close");

// Inject the real key for the live run.
await panel.evaluate(
  (key) => chrome.storage.local.set({ groqApiKey: key }),
  API_KEY
);

// 3. run a real query
await panel.fill("#input", "I opened a clothing website a few days back — can you give me a list?");
await panel.click("#send-btn");

// catch the searching state
try {
  await panel.waitForSelector("#status:not([hidden])", { timeout: 5000 });
  await panel.waitForTimeout(600);
  await panel.screenshot({ path: path.join(SHOTS, "03-searching.png") });
  console.log("shot: 03-searching");
} catch {
  console.log("searching state too fast to capture");
}

// wait for result cards or a text answer
await panel.waitForSelector(".result-card, .msg-assistant, .msg-error", { timeout: 90000 });
await panel.waitForTimeout(800);
await panel.screenshot({ path: path.join(SHOTS, "04-results.png"), fullPage: false });
console.log("shot: 04-results");

const answer = await panel.evaluate(() => {
  const cards = [...document.querySelectorAll(".result-card")].map(
    (c) => c.querySelector(".result-title")?.textContent + " | " + c.href
  );
  const text = document.querySelector(".msg-assistant .msg-body p")?.textContent;
  const error = document.querySelector(".msg-error .msg-body")?.textContent;
  return { text, error, cards };
});
console.log("assistant said:", JSON.stringify(answer, null, 2));

// ——— chat history: second chat, then the history drawer ———
await panel.click("#new-chat-btn");
await panel.fill("#input", "the chrome extension docs page I was reading");
await panel.click("#send-btn");
await panel.waitForSelector(".result-card, .msg-assistant, .msg-error", { timeout: 90000 });
await panel.waitForTimeout(800);

await panel.click("#history-btn");
await panel.waitForSelector(".history-item");
await panel.waitForTimeout(300);
await panel.screenshot({ path: path.join(SHOTS, "05-history.png") });
console.log("shot: 05-history");

const historyBefore = await panel.evaluate(() =>
  [...document.querySelectorAll(".history-title")].map((n) => n.textContent)
);
console.log("history entries:", JSON.stringify(historyBefore));

// restore the first (clothing) chat and verify its cards come back
await panel.evaluate(() => {
  [...document.querySelectorAll(".history-item")].pop()?.querySelector(".history-open").click();
});
await panel.waitForSelector(".msg", { timeout: 5000 });
await panel.waitForTimeout(400);
await panel.screenshot({ path: path.join(SHOTS, "06-restored.png") });
const restoredCards = await panel.evaluate(
  () => document.querySelectorAll(".result-card").length
);
console.log("shot: 06-restored — cards restored:", restoredCards);

// delete the second chat and confirm the list shrinks
await panel.click("#history-btn");
await panel.waitForSelector(".history-item");
await panel.evaluate(() => document.querySelector(".history-delete").click());
await panel.waitForTimeout(400);
const historyAfter = await panel.evaluate(() =>
  [...document.querySelectorAll(".history-title")].map((n) => n.textContent)
);
console.log("after delete:", JSON.stringify(historyAfter));

await context.close();
rmSync(PROFILE, { recursive: true, force: true });
console.log("done");

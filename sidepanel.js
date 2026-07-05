/* TabTag — natural-language search over your Chrome history.
   A small tool-calling agent loop against Groq's chat completions API. */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const MAX_AGENT_STEPS = 12;

const $ = (id) => document.getElementById(id);
const chatEl = $("chat");
const inputEl = $("input");
const sendBtn = $("send-btn");
const statusEl = $("status");
const statusText = $("status-text");
const emptyEl = $("empty-state");
const settingsEl = $("settings");

let conversation = []; // OpenAI-style message history (user/assistant turns only)
let busy = false;

/* ————— settings ————— */

async function getSettings() {
  const stored = await chrome.storage.local.get(["groqApiKey", "model"]);
  return {
    apiKey: stored.groqApiKey || "",
    model: stored.model || DEFAULT_MODEL,
  };
}

function openSettings() {
  getSettings().then(({ apiKey, model }) => {
    $("api-key").value = apiKey;
    $("model").value = model;
    settingsEl.hidden = false;
  });
}

$("settings-btn").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", () => (settingsEl.hidden = true));

$("toggle-key").addEventListener("click", () => {
  const field = $("api-key");
  const showing = field.type === "text";
  field.type = showing ? "password" : "text";
  $("toggle-key").textContent = showing ? "show" : "hide";
});

$("save-settings").addEventListener("click", async () => {
  await chrome.storage.local.set({
    groqApiKey: $("api-key").value.trim(),
    model: $("model").value.trim() || DEFAULT_MODEL,
  });
  const note = $("save-note");
  note.hidden = false;
  setTimeout(() => (note.hidden = true), 1600);
});

$("clear-btn").addEventListener("click", () => {
  conversation = [];
  chatEl.querySelectorAll(".msg").forEach((n) => n.remove());
  emptyEl.hidden = false;
});

/* ————— tools the model can call ————— */

const TOOLS = [
  {
    type: "function",
    function: {
      name: "search_history",
      description:
        "Search the user's Chrome browsing history with one or more keyword queries at once. Each query is matched against page titles and URLs; results are merged and deduplicated. Pass many synonyms and likely brand/site names in a single call. An empty-string query returns the most recent history.",
      parameters: {
        type: "object",
        properties: {
          queries: {
            type: "array",
            items: { type: "string" },
            description:
              "1-10 short keyword queries (1-2 words each), e.g. [\"clothing\", \"fashion\", \"zara\", \"uniqlo\"].",
          },
          days_back: {
            type: "number",
            description: "How many days back to search. Default 30, max 365.",
          },
          max_results: {
            type: "number",
            description: "Max entries to return per query. Default 25, max 100.",
          },
        },
        required: ["queries"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_open_tabs",
      description: "List every tab currently open in the browser, across all windows.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_recently_closed",
      description: "List tabs the user closed recently in this browser session.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "show_results",
      description:
        "Present the final answer to the user as clickable tab cards. Call this exactly once, as your last step, whenever you found one or more matching pages — even a single match must go through show_results. Order results best-match first.",
      parameters: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description: "One or two short sentences introducing the results, plain text.",
          },
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                url: { type: "string" },
                title: { type: "string" },
                reason: {
                  type: "string",
                  description: "Optional short note, e.g. 'visited 3 days ago'.",
                },
              },
              required: ["url", "title"],
            },
          },
        },
        required: ["summary", "results"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reply",
      description:
        "Answer the user in plain text. Use ONLY when ZERO matching pages exist, you need a clarifying detail, or the user asked a general question about their browsing. If even one matching page exists, call show_results instead — never mention a found page inside a reply.",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "The plain-text answer." },
        },
        required: ["message"],
      },
    },
  },
];

async function execTool(name, args) {
  if (name === "search_history") {
    const daysBack = Math.min(Math.max(args.days_back ?? 30, 1), 365);
    const maxResults = Math.min(Math.max(args.max_results ?? 25, 1), 100);
    const queries = (Array.isArray(args.queries) ? args.queries : [args.query ?? ""])
      .slice(0, 10);
    const startTime = Date.now() - daysBack * 86400000;
    const batches = await Promise.all(
      queries.map((q) =>
        chrome.history
          .search({ text: String(q ?? ""), startTime, maxResults })
          .catch(() => [])
      )
    );
    const seen = new Set();
    const merged = [];
    for (const it of batches.flat()) {
      if (seen.has(it.url)) continue;
      seen.add(it.url);
      merged.push({
        title: (it.title || "(untitled)").slice(0, 120),
        url: it.url,
        lastVisited: new Date(it.lastVisitTime).toISOString(),
        visitCount: it.visitCount,
      });
    }
    merged.sort((a, b) => (a.lastVisited < b.lastVisited ? 1 : -1));
    return merged.slice(0, 80);
  }

  if (name === "get_open_tabs") {
    const tabs = await chrome.tabs.query({});
    return tabs
      .filter((t) => t.url && !t.url.startsWith("chrome-extension://"))
      .map((t) => ({
        title: (t.title || "(untitled)").slice(0, 120),
        url: t.url,
        active: t.active,
      }));
  }

  if (name === "get_recently_closed") {
    const sessions = await chrome.sessions.getRecentlyClosed({ maxResults: 25 });
    return sessions
      .filter((s) => s.tab && s.tab.url)
      .map((s) => ({
        title: (s.tab.title || "(untitled)").slice(0, 120),
        url: s.tab.url,
        closedAt: new Date(s.lastModified * 1000).toISOString(),
      }));
  }

  throw new Error(`Unknown tool: ${name}`);
}

function systemPrompt() {
  const now = new Date();
  return [
    "You are TabTag, an assistant living in a Chrome side panel. Your one job: help the user re-find pages — tabs they have open now, closed recently, or visited days or weeks ago.",
    `Current local date and time: ${now.toString()}.`,
    "Strategy: think about what words would appear in the page's TITLE or URL, then call search_history ONCE with a wide net of queries — synonyms, category words, and likely brand or site names (e.g. for 'clothing website': ['clothing','fashion','wear','zara','h&m','uniqlo','myntra','shop']). Use days_back generously when the user is vague about time. Add one follow-up search only if the first came back empty.",
    "Filter and rank the raw results yourself: drop irrelevant hits, deduplicate near-identical URLs from the same site, and respect any time hints the user gave (using lastVisited).",
    "OUTPUT PROTOCOL: you can only act through tools. Every conversation ends with exactly one call to either show_results (when you have any candidate pages — this renders clickable tab cards) or reply (only when you found nothing or the user asked a general question). Prefer recall over precision in show_results: the user wants a list to pick from, so include every plausible candidate (up to 8) rather than guessing a single winner.",
    "Never invent URLs — only ever show URLs returned by tools. Be concise; no filler.",
  ].join("\n");
}

/* ————— Groq call + agent loop ————— */

/* gpt-oss occasionally emits a hallucinated tool name (e.g. its internal
   "commentary" channel). Groq rejects that with code tool_use_failed and
   includes the raw generation — whose arguments are usually a perfectly
   valid show_results/reply payload. Salvage it; otherwise retry. */
function salvageFailedToolCall(errBody) {
  try {
    const failed = JSON.parse(JSON.parse(errBody).error.failed_generation);
    const args = failed.arguments || {};
    let name = failed.name;
    if (!TOOLS.some((t) => t.function.name === name)) {
      if (Array.isArray(args.results)) name = "show_results";
      else if (typeof args.message === "string") name = "reply";
      else if (Array.isArray(args.queries)) name = "search_history";
      else return null;
    }
    return {
      role: "assistant",
      tool_calls: [
        {
          id: "salvaged_" + Math.random().toString(36).slice(2, 10),
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    };
  } catch {
    return null;
  }
}

async function groqChat(messages, { apiKey, model }) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        tools: TOOLS,
        tool_choice: "required",
        temperature: 0.2,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      return data.choices[0].message;
    }

    const body = await res.text().catch(() => "");
    if (res.status === 401) throw new Error("AUTH");

    if (res.status === 400 && body.includes("tool_use_failed")) {
      const salvaged = salvageFailedToolCall(body);
      if (salvaged) return salvaged;
      lastErr = new Error(`Groq API error 400: ${body.slice(0, 300)}`);
      continue; // stochastic — retry
    }
    if (res.status === 429 || res.status >= 500) {
      lastErr = new Error(`Groq API error ${res.status}: ${body.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      continue;
    }
    throw new Error(`Groq API error ${res.status}: ${body.slice(0, 300)}`);
  }
  throw lastErr || new Error("Groq API: retries exhausted");
}

const TOOL_STATUS = {
  search_history: (a) =>
    `searching history · ${
      Array.isArray(a.queries) && a.queries.length
        ? a.queries.slice(0, 4).map((q) => `“${q}”`).join(" ")
        : "recent"
    }`,
  get_open_tabs: () => "reading open tabs",
  get_recently_closed: () => "checking recently closed tabs",
  show_results: () => "assembling results",
};

async function runAgent(settings) {
  const messages = [{ role: "system", content: systemPrompt() }, ...conversation];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    setStatus(step === 0 ? "thinking…" : "narrowing it down…");
    if (step === MAX_AGENT_STEPS - 2) {
      messages.push({
        role: "system",
        content:
          "You are almost out of tool budget. Stop searching now: call show_results with the best candidates you already have (or reply only if you found nothing).",
      });
    }
    const msg = await groqChat(messages, settings);
    console.debug(
      "[tabtag] step " + step + " " +
        JSON.stringify({
          content: msg.content?.slice(0, 200),
          tool_calls: msg.tool_calls?.map(
            (c) => c.function.name + " " + c.function.arguments.slice(0, 200)
          ),
        })
    );

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      // Plain-text answer.
      const text = msg.content || "I couldn't come up with an answer — try rephrasing?";
      conversation.push({ role: "assistant", content: text });
      renderAssistantText(text);
      return;
    }

    messages.push(msg);

    for (const call of msg.tool_calls) {
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* leave args empty */
      }

      if (call.function.name === "reply") {
        const text = args.message || "I couldn't come up with an answer — try rephrasing?";
        conversation.push({ role: "assistant", content: text });
        renderAssistantText(text);
        return;
      }

      if (call.function.name === "show_results") {
        const summary = args.summary || "Here's what I found:";
        const results = Array.isArray(args.results) ? args.results : [];
        conversation.push({
          role: "assistant",
          content: `${summary}\n${results.map((r) => `- ${r.title} — ${r.url}`).join("\n")}`,
        });
        renderResults(summary, results);
        return;
      }

      setStatus((TOOL_STATUS[call.function.name] || (() => "working…"))(args));
      let result;
      try {
        result = await execTool(call.function.name, args);
      } catch (err) {
        result = { error: String(err.message || err) };
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }

  const fallback = "I ran out of search attempts without a confident match — try adding a detail, like a word from the page title or roughly when you opened it.";
  conversation.push({ role: "assistant", content: fallback });
  renderAssistantText(fallback);
}

/* ————— rendering ————— */

function setStatus(text) {
  statusText.textContent = text;
  statusEl.hidden = false;
}

function clearStatus() {
  statusEl.hidden = true;
}

function addMsgShell(roleClass, roleLabel) {
  const wrap = document.createElement("div");
  wrap.className = `msg msg-${roleClass}`;
  const role = document.createElement("div");
  role.className = "msg-role";
  role.textContent = roleLabel;
  const body = document.createElement("div");
  body.className = "msg-body";
  wrap.append(role, body);
  chatEl.appendChild(wrap);
  chatEl.scrollTop = chatEl.scrollHeight;
  return body;
}

function renderUser(text) {
  emptyEl.hidden = true;
  addMsgShell("user", "you").textContent = text;
}

/* minimal safe markdown: paragraphs, line breaks, **bold**, `code`,
   [text](url) and bare links — built with DOM nodes, never innerHTML */
function renderInline(p, line) {
  const pattern =
    /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s)\]]+)/g;
  let last = 0;
  for (const m of line.matchAll(pattern)) {
    p.appendChild(document.createTextNode(line.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith("**")) {
      const b = document.createElement("strong");
      b.textContent = tok.slice(2, -2);
      p.appendChild(b);
    } else if (tok.startsWith("`")) {
      const c = document.createElement("code");
      c.textContent = tok.slice(1, -1);
      p.appendChild(c);
    } else {
      const a = document.createElement("a");
      const md = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      a.href = md ? md[2] : tok;
      a.textContent = md
        ? md[1]
        : tok.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48);
      a.target = "_blank";
      a.rel = "noreferrer";
      p.appendChild(a);
    }
    last = m.index + tok.length;
  }
  p.appendChild(document.createTextNode(line.slice(last)));
}

function renderAssistantText(text) {
  const body = addMsgShell("assistant", "tabtag");
  for (const para of text.split(/\n{2,}/)) {
    const p = document.createElement("p");
    const lines = para.trim().split("\n");
    lines.forEach((line, i) => {
      if (i > 0) p.appendChild(document.createElement("br"));
      renderInline(p, line.replace(/^\s*[-*•]\s+/, "• "));
    });
    body.appendChild(p);
  }
  chatEl.scrollTop = chatEl.scrollHeight;
}

function faviconUrl(pageUrl) {
  const u = new URL(chrome.runtime.getURL("/_favicon/"));
  u.searchParams.set("pageUrl", pageUrl);
  u.searchParams.set("size", "32");
  return u.toString();
}

function renderResults(summary, results) {
  const body = addMsgShell("assistant", "tabtag");
  const p = document.createElement("p");
  p.textContent = summary;
  body.appendChild(p);

  const list = document.createElement("div");
  list.className = "results";

  for (const r of results.slice(0, 10)) {
    let host = "";
    try {
      host = new URL(r.url).hostname.replace(/^www\./, "");
    } catch {
      continue; // skip malformed URLs
    }

    const card = document.createElement("a");
    card.className = "result-card";
    card.href = r.url;
    card.title = r.url;
    card.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: r.url });
    });

    const icon = document.createElement("img");
    icon.className = "result-favicon";
    icon.src = faviconUrl(r.url);
    icon.alt = "";

    const main = document.createElement("div");
    main.className = "result-main";

    const title = document.createElement("div");
    title.className = "result-title";
    title.textContent = r.title || host;

    const meta = document.createElement("div");
    meta.className = "result-meta";
    meta.textContent = host;

    main.append(title, meta);

    if (r.reason) {
      const reason = document.createElement("div");
      reason.className = "result-reason";
      reason.textContent = r.reason;
      main.appendChild(reason);
    }

    card.append(icon, main);
    list.appendChild(card);
  }

  body.appendChild(list);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function renderError(text, { linkSettings = false } = {}) {
  const body = addMsgShell("error", "error");
  body.textContent = text + (linkSettings ? " " : "");
  if (linkSettings) {
    const a = document.createElement("a");
    a.textContent = "Open settings";
    a.addEventListener("click", openSettings);
    body.appendChild(a);
  }
  chatEl.scrollTop = chatEl.scrollHeight;
}

/* ————— send flow ————— */

async function send() {
  const text = inputEl.value.trim();
  if (!text || busy) return;

  const settings = await getSettings();
  renderUser(text);
  inputEl.value = "";
  autosize();

  if (!settings.apiKey) {
    renderError("No Groq API key set yet — add one to start searching.", { linkSettings: true });
    return;
  }

  conversation.push({ role: "user", content: text });
  busy = true;
  sendBtn.disabled = true;

  try {
    await runAgent(settings);
  } catch (err) {
    if (String(err.message) === "AUTH") {
      renderError("Groq rejected the API key (401).", { linkSettings: true });
    } else {
      renderError(String(err.message || err));
    }
  } finally {
    busy = false;
    sendBtn.disabled = false;
    clearStatus();
    inputEl.focus();
  }
}

sendBtn.addEventListener("click", send);
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

function autosize() {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 120) + "px";
}
inputEl.addEventListener("input", autosize);

$("examples").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  inputEl.value = chip.textContent;
  autosize();
  send();
});

inputEl.focus();

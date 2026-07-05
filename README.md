# tab·tag

**Find any tab you've ever opened — by describing it in plain English.**

TabTag is a Chrome side-panel extension for that daily moment of *"I opened this
site a few days ago and I cannot find it anymore."* Ask it things like:

> *"I opened a clothing website a few days back — can you give me a list?"*

and it searches your Chrome history, open tabs and recently closed tabs with an
LLM, then hands you clickable tab cards.

| Welcome | Searching | Results |
| --- | --- | --- |
| ![Welcome](docs/screenshots/01-welcome.png) | ![Searching](docs/screenshots/03-searching.png) | ![Results](docs/screenshots/04-results.png) |

| History | Restored chat | Settings |
| --- | --- | --- |
| ![History](docs/screenshots/05-history.png) | ![Restored](docs/screenshots/06-restored.png) | ![Settings](docs/screenshots/02-settings.png) |

## How it works

The side panel runs a small **tool-calling agent loop** against
[Groq](https://groq.com)'s OpenAI-compatible API using **`openai/gpt-oss-120b`**
(configurable in settings). The model is given four tools:

| Tool | What it does |
| --- | --- |
| `search_history` | Batch keyword search over `chrome.history` (many queries per call, merged + deduped) |
| `get_open_tabs` | Lists every open tab across windows |
| `get_recently_closed` | Recently closed tabs via `chrome.sessions` |
| `show_results` | Terminal tool — renders the matches as clickable tab cards |

**Token-efficient by design** (Groq's free tier allows ~8k tokens/minute):
tool results are compact numeric-id records — host + trimmed path, never full
URLs. The extension keeps an id → URL map locally and `show_results`
references ids, so a typical request is ~1k tokens instead of 13k+.

**Chat history**: every conversation is saved to `chrome.storage.local`
automatically. The clock icon opens a history panel where chats can be
reopened (result cards restore exactly, and follow-up context is preserved)
or deleted. The `+` icon starts a fresh chat.

The model casts a wide net of synonyms and brand names ("clothing" → *fashion,
zara, uniqlo, myntra…*), filters and ranks the hits itself, and must finish by
calling `show_results` (or `reply` for plain text). `tool_choice: "required"`
plus a salvage/retry layer keeps `gpt-oss-120b`'s occasional malformed tool
calls from ever reaching the UI.

Everything runs inside the extension — **no backend, no server, no deploy**.
Your history is only ever sent to the Groq API within a chat you initiate.

## Install

1. Clone this repo (or download it as a zip and unpack).
2. Open `chrome://extensions`, enable **Developer mode** (top right).
3. Click **Load unpacked** and select the repo folder.
4. Click the TabTag icon in the toolbar — the side panel opens.
5. Open **Settings** (gear icon), paste your Groq API key, hit **Save**.
   Get a free key at [console.groq.com/keys](https://console.groq.com/keys).

The key is stored only in your browser via `chrome.storage.local` — it is never
committed to this repo and never leaves your machine except to call Groq.
Anyone you share the extension with adds their own key the same way.

## Development

Plain HTML/CSS/JS, Manifest V3, zero build step. Node is only needed for the
demo/screenshot tooling:

```sh
npm install                                   # playwright (dev only)
node scripts/make-icons.mjs                   # regenerate icons/
GROQ_API_KEY=gsk_… node scripts/demo.mjs      # end-to-end demo + screenshots
```

`scripts/demo.mjs` boots Chromium with the unpacked extension, seeds real
browsing history, runs a live query through Groq and writes the screenshots in
`docs/screenshots/` — it doubles as an integration test.

## Files

```
manifest.json    MV3 manifest (history, tabs, sessions, sidePanel, storage, favicon)
background.js    opens the side panel on toolbar click
sidepanel.html   chat UI + settings drawer
sidepanel.css    minimal dark theme (obsidian + amber)
sidepanel.js     agent loop, tools, rendering
scripts/         icon generator + live demo/screenshot harness
```

## License

MIT

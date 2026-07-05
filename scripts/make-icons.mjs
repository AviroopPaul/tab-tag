// Renders the TabTag icon with Playwright and writes 128/48/16 px PNGs.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const HTML = `<!doctype html><html><head><style>
  * { margin: 0; }
  body { width: 128px; height: 128px; }
  .icon {
    width: 128px; height: 128px;
    background: #0b0c0e;
    border-radius: 28px;
    display: grid; place-items: center;
    font-family: Georgia, serif;
    position: relative;
    overflow: hidden;
  }
  .icon::after {
    content: "";
    position: absolute; inset: 0;
    border-radius: 28px;
    box-shadow: inset 0 0 0 3px #23252a;
  }
  .glyph { font-size: 84px; font-style: italic; color: #e9e6df; line-height: 1; margin-top: -10px; }
  .dot { color: #e3a94f; }
</style></head><body>
  <div class="icon"><div class="glyph">t<span class="dot">·</span></div></div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
await page.setContent(HTML);
mkdirSync("icons", { recursive: true });
await page.screenshot({ path: "icons/icon128.png", omitBackground: true });
await browser.close();
console.log("icon128.png written");

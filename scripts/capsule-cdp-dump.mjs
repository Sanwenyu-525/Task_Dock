// 读取胶囊窗口（主窗 1421/）的实时 DOM 与几何，定位「面板不渲染」。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) {
  console.log("没有找到胶囊页");
  process.exit(0);
}

const errors = [];
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text()}`);
});
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

const dump = await page.evaluate(() => {
  const dock = document.querySelector(".capsule-dock");
  const rail = document.querySelector(".capsule-rail");
  const panel = document.querySelector(".capsule-panel");
  const more = document.querySelector(".cap-more");
  const r = (el) => (el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null);
  return {
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    dockClass: dock?.className ?? null,
    dockRect: r(dock),
    rail: rail ? { rect: r(rail), text: rail.innerText.replace(/\s+/g, " ").slice(0, 120) } : null,
    panel: panel ? { rect: r(panel), text: panel.innerText.replace(/\s+/g, " ").slice(0, 200) } : null,
    hasMore: !!more,
    bodyHtmlStart: document.body.innerHTML.slice(0, 400),
    dockStyle: dock ? (() => { const s = getComputedStyle(dock); return { display: s.display, visibility: s.visibility, opacity: s.opacity, width: s.width, height: s.height }; })() : null,
    rootDisplay: (() => { const el = document.getElementById("root"); return el ? getComputedStyle(el).display : null; })(),
  };
});
console.log(JSON.stringify(dump, null, 2));
await page.waitForTimeout(1500);
console.log("== console ==");
console.log(errors.slice(0, 30).join("\n") || "(无)");
await browser.close();
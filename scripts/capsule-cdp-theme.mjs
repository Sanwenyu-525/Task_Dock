// 诊断胶囊在真机上「发黑 / 图标看不清」：主题来源、材质、轨道实际背景。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) process.exit(0);

const data = await page.evaluate(() => {
  const html = document.documentElement;
  const body = document.body;
  const dock = document.querySelector(".capsule-dock");
  const rail = document.querySelector(".capsule-rail");
  const chip = document.querySelector(".cap-wing");
  const btn = document.querySelector(".cap-nav .cap-btn");
  const g = (el, p) => (el ? getComputedStyle(el).getPropertyValue(p) : null);
  return {
    htmlDataset: { theme: html.dataset.theme ?? null, class: html.className },
    bodyClass: body.className,
    prefersDark: matchMedia("(prefers-color-scheme: dark)").matches,
    dockClass: dock?.className,
    dockWindowClass: document.querySelector(".dock-window")?.className,
    rail: {
      background: g(rail, "background"),
      backgroundColor: g(rail, "background-color"),
      color: g(rail, "color"),
      boxShadow: g(rail, "box-shadow"),
      backdrop: g(rail, "backdrop-filter"),
    },
    wing: { fill: g(chip, "fill"), background: g(chip, "background") },
    btn: { color: g(btn, "color"), background: g(btn, "background-color"), opacity: g(btn, "opacity") },
    cssVars: ["--c-paper", "--c-ink", "--cap-glass", "--cap-surface", "--c-bg"]
      .map((v) => `${v}=${getComputedStyle(dock ?? html).getPropertyValue(v).trim()}`),
  };
});
console.log(JSON.stringify(data, null, 2));
await browser.close();
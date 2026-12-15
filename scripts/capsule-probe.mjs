// 用真实构建后的 CSS 渲染一份胶囊面板 DOM，确认样式本身没有把内容藏起来。
// 输出：tmp/capsule-render-probe.png + 计算样式报告（字号/可见性/高度）。
import { chromium } from "playwright";
import path from "node:path";

const file = path.resolve("tmp/capsule-render-probe.html");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 640, height: 620 }, deviceScaleFactor: 2 });
await page.goto("file://" + file.replace(/\\/g, "/"));
await page.waitForTimeout(300);

const report = await page.evaluate(() => {
  const pick = (sel) => document.querySelector(sel);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  const cs = (el, props) => {
    if (!el) return null;
    const s = getComputedStyle(el);
    return Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)]));
  };
  return {
    panel: rect(pick(".capsule-panel")),
    panelStyle: cs(pick(".capsule-panel"), ["background-color", "border-radius", "overflow", "display", "color", "mask-image", "opacity"]),
    title: { rect: rect(pick(".cap-title")), style: cs(pick(".cap-title"), ["font-size", "color", "opacity"]) },
    sub: { rect: rect(pick(".cap-sub")), style: cs(pick(".cap-sub"), ["font-size", "color"]) },
    seg: rect(pick(".cap-seg")),
    list: { rect: rect(pick(".cap-list")), style: cs(pick(".cap-list"), ["mask-image", "overflow-y", "opacity"]) },
    firstItem: { rect: rect(pick(".cap-item")), style: cs(pick(".cap-item"), ["height", "min-height", "box-shadow", "opacity"]) },
    itemTitle: { rect: rect(pick(".cap-item-title")), style: cs(pick(".cap-item-title"), ["font-size", "color"]) },
    foot: rect(pick(".cap-foot")),
  };
});

await page.screenshot({ path: "tmp/capsule-render-probe.png", fullPage: true });
console.log(JSON.stringify(report, null, 2));
await browser.close();
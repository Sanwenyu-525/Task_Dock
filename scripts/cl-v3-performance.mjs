// 组件库 V3 目录性能记录：真实 679 资产 + 合成 3000 资产。
// 只读浏览器渲染；输出 evidence-v3/performance.json。

import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://[::1]:5199/cl-preview.html";
const OUT = resolve(process.env.CL_PREVIEW_OUT ?? "docs/component-library/evidence-v3");

async function measure(browser, { label, query, width = 1440, height = 900 }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const jsHeapUsedSize = async () => {
    const metrics = await cdp.send("Performance.getMetrics");
    return metrics.metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? null;
  };
  const started = Date.now();
  await page.goto(`${BASE}?theme=light${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".cl-workbench", { timeout: 60000 });
  await page.waitForTimeout(500);
  const firstPaintMs = await page.evaluate(() => Math.round(performance.now()));
  const initial = await page.evaluate(() => ({
    mountedCards: document.querySelectorAll(".cl-virtual-item .cl-card, .cl-grid .cl-card").length,
    virtualItems: document.querySelectorAll(".cl-virtual-item").length,
    totalAssets: document.body.textContent?.match(/\d+ 个资产/)?.[0] ?? null,
  }));
  initial.heap = await jsHeapUsedSize();

  const searchStarted = Date.now();
  const search = page.getByLabel("搜索组件");
  await search.fill("WorkspacePanel");
  await page.waitForFunction(() => /WorkspacePanel/.test(document.querySelector(".cl-workbench")?.textContent ?? ""));
  await page.waitForTimeout(200);
  const searchMs = Date.now() - searchStarted;
  const filteredCount = await page.locator(".cl-card").count();
  await search.fill("");

  await page.evaluate(() => {
    const virtual = document.querySelector(".cl-virtual");
    if (virtual) virtual.scrollTop = 4200;
  });
  await page.waitForTimeout(300);
  const afterScroll = await page.evaluate(() => ({
    mountedCards: document.querySelectorAll(".cl-virtual-item .cl-card, .cl-grid .cl-card").length,
    virtualItems: document.querySelectorAll(".cl-virtual-item").length,
    scrollTop: document.querySelector(".cl-virtual")?.scrollTop ?? 0,
  }));
  afterScroll.heap = await jsHeapUsedSize();

  const result = {
    label,
    viewport: `${width}x${height}`,
    firstPaintMs,
    navigationToSelectorMs: Date.now() - started,
    searchMs,
    filteredCards: filteredCount,
    initial,
    afterScroll,
    heapDelta: initial.heap !== null && afterScroll.heap !== null ? afterScroll.heap - initial.heap : null,
  };
  await page.close();
  return result;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    // 先预热 Vite 模块转换，再记录首屏，避免把开发服务器冷启动算进页面性能。
    const warm = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await warm.goto(BASE, { waitUntil: "domcontentloaded" });
    await warm.waitForSelector(".cl-workbench", { timeout: 60000 });
    await warm.close();
    const results = {
      generatedAt: new Date().toISOString(),
      realCatalog: await measure(browser, { label: "real-679" }),
      synthetic3000: await measure(browser, { label: "synthetic-3000", query: "&synthetic=3000" }),
    };
    await writeFile(resolve(OUT, "performance.json"), JSON.stringify(results, null, 2), "utf8");
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

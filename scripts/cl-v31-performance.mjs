// V3.1 大规模目录性能证据：3000 条合成数据 + 真实可复用目录。
// 输出 docs/component-library/evidence-v31/performance.json。
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://[::1]:5199/cl-preview.html";
const OUT = resolve("docs/component-library/evidence-v31/performance.json");
await mkdir(resolve("docs/component-library/evidence-v31"), { recursive: true });

const browser = await chromium.launch();
const failures = [];

async function openPage(params) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(`${BASE}${params}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector(".cl-workbench", { timeout: 60000 });
  await page.waitForTimeout(500);
  return page;
}

async function frame(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function switchView(page, label) {
  const started = Date.now();
  await page.getByRole("button", { name: label, exact: true }).click();
  await frame(page);
  await page.waitForTimeout(250);
  return Date.now() - started;
}

async function metrics(page) {
  return page.evaluate(() => ({
    cards: document.querySelectorAll(".cl-card").length,
    virtualCards: document.querySelectorAll(".cl-virtual-item").length,
    rows: document.querySelectorAll(".cl-asset-row").length,
    treeGroups: document.querySelectorAll(".cl-tree-group").length,
    treeDirs: document.querySelectorAll(".cl-tree-dir").length,
    treeItems: document.querySelectorAll(".cl-tree-item").length,
    groupSections: document.querySelectorAll(".cl-group-section").length,
    scrollContainers: [...document.querySelectorAll(".cl-catalog, .cl-virtual-rows, .cl-tree-items, .cl-asset-list")].filter((el) => el.scrollHeight > el.clientHeight + 1).length,
    heapMB: window.performance?.memory ? Math.round(window.performance.memory.usedJSHeapSize / 1024 / 1024) : null,
  }));
}

async function collect(page, assets, label, searchSamples = false) {
  const result = { label, assets, views: {}, searchMs: [] };
  for (const [viewLabel, key] of [["网格", "grid"], ["列表", "list"], ["树形", "tree"], ["分组", "group"]]) {
    result.views[key] = { switchMs: await switchView(page, viewLabel), ...(await metrics(page)) };
    if (key === "tree") {
      const dirToggle = page.locator(".cl-tree-toggle.is-dir").first();
      if (await dirToggle.count()) {
        const started = Date.now();
        await dirToggle.click();
        await frame(page);
        await page.waitForTimeout(200);
        result.views.tree.expanded = { expandMs: Date.now() - started, ...(await metrics(page)) };
        const again = page.locator(".cl-tree-toggle.is-dir").first();
        if (await again.count()) await again.click();
      }
    }
  }
  await switchView(page, "网格");
  const search = page.locator(".cl-workbench-search input");
  for (const needle of ["Select", "Empty", "Toast", "Clipboard", "Panel"]) {
    const started = Date.now();
    await search.fill(needle);
    await frame(page);
    result.searchMs.push(Date.now() - started);
  }
  await search.fill("");
  await frame(page);
  return result;
}

try {
  {
    const page = await openPage("?synthetic=3000");
    const synthetic = await collect(page, 3000, "synthetic-3000");
    synthetic.searchP50Ms = [...synthetic.searchMs].sort((a, b) => a - b)[Math.floor(synthetic.searchMs.length / 2)] ?? null;
    await writeFile(OUT, `${JSON.stringify({ base: BASE, synthetic, failures }, null, 2)}\n`, "utf8");
    await page.close();
  }
  {
    const page = await openPage("");
    // 真实目录：筛出可复用入口当前显示的 41 个资产。
    const real = await collect(page, 41, "reusable-catalog");
    // 真实长列表：工程索引 711 条（641 发现资产 + 70 Hook）。
    await page.getByRole("tab", { name: "工程索引", exact: true }).click().catch(async () => {
      await page.getByRole("button", { name: "工程索引", exact: true }).click();
    });
    await page.waitForTimeout(600);
    const engineering = await collect(page, 711, "engineering-catalog");
    const previous = JSON.parse(await (await import("node:fs/promises")).readFile(OUT, "utf8"));
    previous.real = real;
    previous.engineering = engineering;
    previous.failures = failures;
    await writeFile(OUT, `${JSON.stringify(previous, null, 2)}\n`, "utf8");
    await page.close();
  }
} catch (error) {
  failures.push(error instanceof Error ? error.stack : String(error));
} finally {
  await browser.close();
}

console.log(JSON.stringify({ out: OUT, failures }, null, 2));
if (failures.length) process.exitCode = 1;

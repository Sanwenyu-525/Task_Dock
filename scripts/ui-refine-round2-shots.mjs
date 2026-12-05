//! 2026-12-05 第二轮 UI 精修 · 真实渲染截图
//! 前置：npx vite build && node scripts/make-preview.mjs && node scripts/serve-preview.mjs
//! 运行：node scripts/ui-refine-round2-shots.mjs
//! 输出：docs/acceptance/ui-refine-round2-2026-12-05/screenshots
//!
//! 覆盖 960 / 1200 / 1440 / 1920 四档宽度 × light / dark 两套主题 ×
//! 暂存网格、分区空态、应用中心、浏览器单卡、浏览器多卡五个场景。
//! 只读 harness 渲染，不启动 Tauri，不触碰用户数据。

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.PREVIEW_URL ?? "http://localhost:4173/workbench-preview.html";
const OUT = resolve(
  process.env.SHOTS_OUT ?? "docs/acceptance/ui-refine-round2-2026-12-05/screenshots",
);
const WIDTHS = (process.env.SHOT_WIDTHS ?? "960,1200,1440,1920").split(",").map(Number);
const THEMES = (process.env.SHOT_THEMES ?? "light,dark").split(",");

function heightFor(width) {
  return width >= 1920 ? 1080 : 900;
}

async function open(browser, width, theme, extra = "") {
  const page = await browser.newPage({
    viewport: { width, height: heightFor(width) },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (error) => console.log(`[pageerror ${width}/${theme}] ${error.message}`));
  await page.goto(`${BASE}?theme=${theme}${extra}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".wb-root", { timeout: 60_000 });
  await page.waitForTimeout(900);
  return page;
}

async function openShelf(page) {
  await page.locator(".wb-nav-item", { hasText: /收集/ }).first().click();
  await page.getByRole("tab", { name: "文件暂存" }).click();
  await page.waitForSelector(".shelf-workspace", { timeout: 30_000 });
  await page.waitForTimeout(500);
  const grid = page.getByRole("button", { name: "网格视图" });
  if (await grid.count()) await grid.click();
  await page.waitForSelector('[data-shelf-group-id="sg1"], .shelf-empty, .shelf-list', {
    timeout: 30_000,
  });
  await page.waitForTimeout(600);
}

async function openApps(page) {
  await page.locator(".wb-nav-item", { hasText: /应用/ }).first().click();
  await page.waitForSelector(".apps-panel", { timeout: 30_000 });
  await page.waitForTimeout(700);
}

async function openBrowser(page) {
  await openApps(page);
  await page.locator(".apps-panel button", { hasText: "浏览器" }).first().click();
  await page.waitForSelector(".browser-grid", { timeout: 30_000 });
  await page.waitForTimeout(700);
}

async function shot(page, name) {
  await page.screenshot({ path: resolve(OUT, name), fullPage: false });
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        const suffix = `${width}-${theme}`;

        {
          const page = await open(
            browser,
            width,
            theme,
            "&shelf=rich&shelfSpace=demo&shelfNoGroups=1",
          );
          await openShelf(page);
          await shot(page, `01-shelf-grid-${suffix}.png`);
          await page.close();
        }

        {
          const page = await open(browser, width, theme);
          await openShelf(page);
          const empty = page.locator('[data-shelf-group-id="sg2"]');
          await empty.scrollIntoViewIfNeeded();
          await page.waitForTimeout(400);
          await shot(page, `02-shelf-group-empty-${suffix}.png`);
          await page.close();
        }

        {
          const page = await open(browser, width, theme);
          await openApps(page);
          await shot(page, `03-apps-panel-${suffix}.png`);
          await page.close();
        }

        {
          const page = await open(browser, width, theme);
          await openBrowser(page);
          await shot(page, `04-browser-single-${suffix}.png`);
          await page.close();
        }

        {
          const page = await open(browser, width, theme, "&urls=many");
          await openBrowser(page);
          await shot(page, `05-browser-many-${suffix}.png`);
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`screenshots written to ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

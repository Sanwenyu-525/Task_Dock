// 组件库 V3 视觉验收截图：只读浏览器渲染，不启动 Tauri、不执行用户项目代码。
// 运行前先启动 `npx vite --port 5199`，再执行 `node scripts/cl-preview-screenshots.mjs`。
// 输出到 evidence-v3，不覆盖 V2 历史证据。

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://[::1]:5199/cl-preview.html";
const OUT = resolve(process.env.CL_PREVIEW_OUT ?? "docs/component-library/evidence-v3");

async function openPage(browser, width, height, theme) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}?theme=${theme}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".cl-workbench", { timeout: 60000 });
  await page.waitForTimeout(400);
  return page;
}

async function selectComponent(page, name) {
  const search = page.getByLabel("搜索组件");
  await search.fill(name);
  await page.waitForTimeout(200);
  const card = page.locator(".cl-card").filter({
    has: page.locator(".cl-card-name", { hasText: new RegExp(`^${name}$`) }),
  }).first();
  await card.locator(".cl-card-hit").click();
  await page.waitForSelector(".cl-focus-layout");
  await page.waitForTimeout(350);
}

async function shot(page, name) {
  await page.screenshot({ path: resolve(OUT, name), fullPage: false });
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    {
      const page = await openPage(browser, 1440, 900, "light");
      await shot(page, "browse-grid-1440-light.png");
      await page.locator(".cl-view-btn", { hasText: "列表" }).click();
      await page.waitForSelector(".cl-asset-list");
      await shot(page, "browse-list-1440-light.png");
      await page.locator(".cl-view-btn", { hasText: "树形" }).click();
      await page.waitForSelector(".cl-tree");
      await shot(page, "browse-tree-1440-light.png");
      await page.close();
    }

    for (const theme of ["light", "dark"]) {
      const page = await openPage(browser, 1440, 900, theme);
      await selectComponent(page, "Select");
      await shot(page, `focus-select-1440-${theme}.png`);
      await page.close();
    }

    {
      const page = await openPage(browser, 1920, 1080, "light");
      await shot(page, "browse-grid-1920-light.png");
      await selectComponent(page, "Select");
      await shot(page, "focus-select-1920-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1024, 900, "light");
      await shot(page, "browse-grid-1024-light.png");
      await page.close();
    }

    for (const theme of ["light", "dark"]) {
      const page = await openPage(browser, 1440, 900, theme);
      await selectComponent(page, "Select");
      await page.getByRole("button", { name: /完整预览/ }).click();
      await page.waitForSelector(".cl-full");
      await page.waitForTimeout(350);
      await shot(page, `full-preview-1440-${theme}.png`);
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 1400, "light");
      await selectComponent(page, "Select");
      await page.getByRole("combobox", { name: "预览尺寸" }).selectOption("viewport-standard");
      await page.waitForFunction(() =>
        Boolean(document.querySelector(".cl-preview-viewport")?.contentDocument?.querySelector(".ui-select-trigger")),
      null, { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(1200);
      await shot(page, "viewport-standard-1440-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 1100, "light");
      await selectComponent(page, "Button");
      await page.waitForSelector(".cl-style-gallery");
      await shot(page, "style-button-1440-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 900, "light");
      await selectComponent(page, "FileList");
      await page.waitForSelector(".cl-preview-stage .fw-body.fw-list");
      await shot(page, "business-filelist-1440-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 900, "light");
      await selectComponent(page, "Select");
      const splitter = page.locator(".cl-focus-splitter");
      const box = await splitter.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(250);
      }
      await shot(page, "panel-resized-1440-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1280, 900, "light");
      await selectComponent(page, "Select");
      await shot(page, "focus-select-1280-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 760, 900, "light");
      await shot(page, "browse-narrow-760-light.png");
      await selectComponent(page, "Select");
      await shot(page, "focus-select-760-light.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 900, "light");
      await selectComponent(page, "Select");
      await page.getByRole("combobox", { name: "预览主题" }).selectOption("dark");
      await page.waitForTimeout(400);
      await shot(page, "theme-isolation-1440-light-root-dark-preview.png");
      await page.close();
    }

    {
      const page = await openPage(browser, 760, 900, "light");
      await selectComponent(page, "Select");
      await page.getByRole("button", { name: /完整预览/ }).click();
      await page.waitForSelector(".cl-full");
      await page.waitForTimeout(350);
      await shot(page, "full-preview-760-light.png");
      await page.close();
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

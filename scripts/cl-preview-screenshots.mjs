// 组件库视觉验收截图：只读浏览器渲染，不启动 Tauri、不执行用户项目代码。
// 运行前先启动 `npx vite --port 5199`，再执行 `node scripts/cl-preview-screenshots.mjs`。

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://localhost:5199/cl-preview.html";
const OUT = resolve("docs/component-library/evidence");

async function openPage(browser, width, height, theme) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  await page.goto(`${BASE}?theme=${theme}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelectorAll(".cl-card").length === 25);
  await page.waitForTimeout(500);
  return page;
}

async function selectComponent(page, name) {
  await page.locator(`.cl-card-hit[aria-label^="${name} ·"]`).click();
  await page.waitForSelector(".cl-preview-workbench");
  await page.waitForTimeout(300);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 1440, 1920]) {
      for (const theme of ["light", "dark"]) {
        const page = await openPage(browser, width, 900, theme);
        await selectComponent(page, "Select");
        await page.screenshot({
          path: resolve(OUT, `main-${width}-${theme}.png`),
          fullPage: false,
        });
        await page.close();
      }
    }

    {
      const page = await openPage(browser, 1440, 900, "light");
      await selectComponent(page, "Select");
      await page.getByRole("combobox", { name: "选择尺寸" }).click();
      await page.waitForSelector(".ui-select-popover");
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(OUT, "select-menu-1440-light.png") });
      await page.close();
    }

    for (const theme of ["light", "dark"]) {
      const page = await openPage(browser, 1440, 900, theme);
      await selectComponent(page, "Select");
      await page.getByRole("button", { name: /完整预览/ }).click();
      await page.waitForSelector(".cl-full");
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(OUT, `full-preview-1440-${theme}.png`) });
      await page.close();
    }

    {
      const page = await openPage(browser, 1280, 900, "light");
      await selectComponent(page, "Popover");
      await page.getByRole("button", { name: "打开弹层" }).click();
      await page.waitForSelector(".cl-demo-popover");
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(OUT, "popover-1280-light.png") });
      await page.close();
    }

    {
      const page = await openPage(browser, 1440, 900, "light");
      await selectComponent(page, "Dialog");
      await page.getByRole("button", { name: "打开对话框" }).first().click();
      await page.waitForSelector(".ui-dialog");
      await page.waitForTimeout(300);
      await page.screenshot({ path: resolve(OUT, "dialog-1440-light.png") });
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

// V3 预览主题隔离验收：读取真实计算样式，确认暗色仅作用于预览宿主与 Portal。
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://[::1]:5199/cl-preview.html";
const OUT = resolve("docs/component-library/evidence-v3");

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${BASE}?theme=light`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector(".cl-workbench", { timeout: 60000 });
    await page.getByLabel("搜索组件").fill("Select");
    await page.waitForTimeout(220);
    const card = page.locator(".cl-card").filter({
      has: page.locator(".cl-card-name", { hasText: /^Select$/ }),
    }).filter({ hasText: /可交互/ }).first();
    await card.locator(".cl-card-hit").click();
    await page.waitForSelector(".cl-focus-layout");
    await page.getByRole("combobox", { name: "预览主题" }).selectOption("dark");
    await page.waitForTimeout(450);

    await page.locator(".cl-preview-stage .ui-select-trigger").click();
    await page.waitForSelector(".ui-select-popover");
    const result = await page.evaluate(() => {
      const host = document.querySelector(".cl-preview-host");
      const trigger = document.querySelector(".cl-preview-stage .ui-select-trigger");
      const popover = document.querySelector(".ui-select-popover");
      const rootStyle = getComputedStyle(document.documentElement);
      const hostStyle = host ? getComputedStyle(host) : null;
      const triggerStyle = trigger ? getComputedStyle(trigger) : null;
      return {
        rootTheme: document.documentElement.dataset.theme ?? null,
        rootSurface: rootStyle.getPropertyValue("--surface-raised").trim(),
        hostTheme: host?.getAttribute("data-theme") ?? null,
        hostPreset: host?.getAttribute("data-preset") ?? null,
        hostSurface: hostStyle?.getPropertyValue("--surface-raised").trim() ?? null,
        triggerBackground: triggerStyle?.backgroundColor ?? null,
        triggerColor: triggerStyle?.color ?? null,
        popoverInHost: Boolean(popover && host?.contains(popover)),
        popoverBackground: popover ? getComputedStyle(popover).backgroundColor : null,
        scopeStyleLength: document.getElementById("cl-preview-theme-scope-style")?.textContent?.length ?? 0,
      };
    });
    result.assertions = {
      rootNotPolluted: result.rootTheme === null,
      hostDark: result.hostTheme === "dark",
      darkSurfaceApplied: result.hostSurface !== result.rootSurface,
      triggerDark: result.triggerBackground !== null && !/255, 255, 255/.test(result.triggerBackground),
      portalFollowsHost: result.popoverInHost,
    };
    await writeFile(resolve(OUT, "theme-isolation.json"), JSON.stringify(result, null, 2), "utf8");
    console.log(JSON.stringify(result, null, 2));
    if (Object.values(result.assertions).some((value) => !value)) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

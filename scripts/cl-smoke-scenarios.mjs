// 遍历 25 组件全部预览场景：每个场景真实渲染并检查错误边界。
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const matrix = JSON.parse(await readFile(resolve("docs/component-library/evidence/interaction-matrix.json"), "utf8"));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://localhost:5199/cl-preview.html", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelectorAll(".cl-card").length === 25);

const failures = [];
let checked = 0;
for (const row of matrix.rows) {
  const search = page.locator('input[placeholder^="搜索组件名"]');
  await search.fill(row.name);
  await page.locator(`.cl-card-hit[aria-label^="${row.name} ·"]`).click();
  await page.waitForSelector(".cl-preview-workbench");
  await page.waitForTimeout(200);

  for (const scenario of row.scenarios) {
    const select = page.locator('.cl-preview-workbench [role="combobox"][aria-label="预览场景"]');
    await select.click();
    await page.waitForSelector(".ui-select-popover");
    const option = page.locator(".ui-select-popover .ui-option", { hasText: scenario }).first();
    if (!(await option.count())) {
      failures.push(`${row.name} / ${scenario}: 场景选项不存在`);
      await page.keyboard.press("Escape");
      continue;
    }
    await option.click();
    await page.waitForTimeout(280);
    checked += 1;

    const error = await page.evaluate(() => document.querySelector(".cl-preview-error")?.textContent ?? null);
    if (error) failures.push(`${row.name} / ${scenario}: ${error}`);

    // 关闭当前场景可能打开的弹层，保证下一次场景选择可点击。
    if ((await page.locator(".ui-dialog").count()) > 0) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(180);
      if ((await page.locator(".ui-dialog").count()) > 0) {
        const close = page.locator(".ui-dialog-head button").first();
        if (await close.count()) await close.click();
      }
    }
    if ((await page.locator(".cl-demo-popover").count()) > 0) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
    }
  }
}

await browser.close();
const out = resolve("docs/component-library/evidence/scenario-smoke.json");
const data = { checked, failures, components: matrix.rows.length };
await (await import("node:fs/promises")).writeFile(out, `${JSON.stringify(data, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ out, ...data }));
if (failures.length) process.exitCode = 1;

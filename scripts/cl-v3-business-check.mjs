// V3 受控业务预览验收：真实 FileList + 内存演示数据，不触碰真实文件系统。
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
    await page.getByLabel("搜索组件").fill("FileList");
    await page.waitForTimeout(220);
    const card = page.locator(".cl-card").filter({
      has: page.locator(".cl-card-name", { hasText: /^FileList$/ }),
    }).filter({ hasText: /可交互/ }).first();
    await card.locator(".cl-card-hit").click();
    await page.waitForSelector(".cl-focus-layout");
    await page.waitForSelector(".cl-preview-stage .fw-body.fw-list");
    const before = await page.evaluate(() => ({
      rows: document.querySelectorAll(".cl-preview-stage .fw-row").length,
      width: Math.round(document.querySelector(".cl-preview-stage .fw-body")?.getBoundingClientRect().width ?? 0),
      feedback: document.querySelector(".cl-preview-feedback")?.textContent ?? "",
    }));
    await page.getByText("README.md", { exact: true }).first().click();
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({
      feedback: document.querySelector(".cl-preview-feedback")?.textContent ?? "",
      selected: document.querySelectorAll(".cl-preview-stage .fw-row.is-selected").length,
      error: document.querySelector(".cl-preview-error")?.textContent ?? null,
    }));
    const result = {
      generatedAt: new Date().toISOString(),
      componentId: "taskdock:src/components/files/FileList.tsx#FileList",
      before,
      after,
      assertions: {
        rowsRendered: before.rows === 8,
        hostWidthReal: before.width > 800,
        interactionLogged: after.feedback.includes("选中「README.md」"),
        selectionApplied: after.selected === 1,
        noPreviewError: after.error === null,
      },
    };
    await writeFile(resolve(OUT, "business-preview.json"), JSON.stringify(result, null, 2), "utf8");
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

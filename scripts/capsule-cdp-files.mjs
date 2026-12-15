// 真机验收：打开胶囊里的「文件工作区」面板，截图确认目录列表不再为空。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) {
  console.log("no capsule page");
  process.exit(0);
}

// 折叠态先点分类即可 reveal；面板已展开时直接点。
const btn = page.locator('.capsule-rail button[aria-label="文件工作区"]').first();
await btn.click({ force: true });
await page.waitForTimeout(1200);

const state = await page.evaluate(() => {
  const panel = document.querySelector(".capsule-panel");
  return {
    dockClass: document.querySelector(".capsule-dock")?.className,
    panelText: panel?.innerText.replace(/\s+/g, " ").slice(0, 400) ?? null,
    rows: [...document.querySelectorAll(".cap-file-row")].map((r) => r.getAttribute("title") ?? r.innerText.replace(/\s+/g, " ")),
    empty: !!document.querySelector(".cap-empty"),
  };
});
console.log(JSON.stringify(state, null, 2));
await page.screenshot({ path: "tmp/capsule-live-files.png" });
console.log("saved tmp/capsule-live-files.png");
await browser.close();
// 点分类后轮询相位，区分「点没生效」和「展开后被引擎立刻收起」。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) process.exit(0);

const cls = () => page.evaluate(() => document.querySelector(".capsule-dock")?.className ?? "none");
console.log("before:", await cls());
const btn = page.locator('.capsule-rail button[aria-label="文件工作区"]').first();
console.log("count:", await page.locator('.capsule-rail button[aria-label="文件工作区"]').count());
await btn.dispatchEvent("mousedown").catch(() => {});
await btn.click({ force: true });
for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(200);
  const line = await cls();
  if (line.includes("is-expanded")) {
    console.log(`t=+${(i + 1) * 200}ms expanded`);
    break;
  }
}
console.log("after:", await cls());
const rows = await page.evaluate(() => [...document.querySelectorAll(".cap-file-row")].map((r) => r.getAttribute("title")));
console.log("rows:", JSON.stringify(rows));
await page.screenshot({ path: "tmp/capsule-live-files.png" });
await browser.close();
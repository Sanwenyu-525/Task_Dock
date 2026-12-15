// 直接截图胶囊窗口的渲染结果（CDP），用于人工确认「有没有画出来」。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) {
  console.log("no capsule page");
  process.exit(0);
}
await page.screenshot({ path: "tmp/capsule-live-collapsed.png" });
console.log("saved tmp/capsule-live-collapsed.png");
console.log(await page.evaluate(() => document.querySelector(".capsule-dock")?.className ?? "none"));
await browser.close();
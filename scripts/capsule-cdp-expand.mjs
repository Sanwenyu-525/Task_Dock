// 点一下轨道里的「任务」走真实 reveal 链路，看面板是否真的挂载并能截图。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) process.exit(0);

const buttons = await page.evaluate(() =>
  [...document.querySelectorAll(".capsule-rail button")].map((b) => ({
    aria: b.getAttribute("aria-label"),
    cls: b.className,
    pressed: b.getAttribute("aria-pressed") ?? b.getAttribute("aria-current"),
  })),
);
console.log(JSON.stringify(buttons, null, 2));

const target = page.locator('.capsule-rail button[aria-label*="任务"]').first();
if ((await target.count()) > 0) {
  await target.click({ force: true });
  await page.waitForTimeout(1200);
  const state = await page.evaluate(() => {
    const dock = document.querySelector(".capsule-dock");
    const panel = document.querySelector(".capsule-panel");
    return {
      dockClass: dock?.className,
      viewport: { w: innerWidth, h: innerHeight },
      panel: panel
        ? {
            w: Math.round(panel.getBoundingClientRect().width),
            h: Math.round(panel.getBoundingClientRect().height),
            text: panel.innerText.replace(/\s+/g, " ").slice(0, 200),
          }
        : null,
    };
  });
  console.log(JSON.stringify(state, null, 2));
  await page.screenshot({ path: "tmp/capsule-live-expanded.png" });
  console.log("saved tmp/capsule-live-expanded.png");
} else {
  console.log("没有找到任务按钮");
}
await browser.close();
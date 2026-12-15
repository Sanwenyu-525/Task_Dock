// 通过 WebView2 的 CDP 端口读取 TaskDock 各窗口的真实状态与前端报错。
import { chromium } from "playwright";

const res = await fetch("http://127.0.0.1:9222/json");
const targets = await res.json();
console.log("== targets ==");
for (const t of targets) console.log(`${t.type}\t${t.url}\t${t.title}`);

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
console.log("== pages ==");
for (const page of ctx.pages()) {
  const info = await page.evaluate(() => ({
    href: location.href,
    title: document.title,
    htmlLen: document.documentElement.outerHTML.length,
    bodyText: (document.body?.innerText ?? "").slice(0, 160).replace(/\s+/g, " "),
    rootChildren: document.getElementById("root")?.children.length ?? -1,
    dockWindow: !!document.querySelector(".dock-window"),
    capsuleDock: !!document.querySelector(".capsule-dock"),
    capsulePanel: !!document.querySelector(".capsule-panel"),
  })).catch((e) => ({ error: String(e) }));
  console.log(JSON.stringify(info, null, 2));
}
await browser.close();
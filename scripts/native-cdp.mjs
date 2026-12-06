//! 原生窗口取证（CDP 附加到 WebView2）：
//! 通过 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 打开远程调试端口，用 Playwright
//! 附加到真实运行中的 Tauri WebView2，读取控制台错误、DOM 状态并截图。
//!
//! 用法：
//!   在独立桌面内的同一验收驱动中启动应用并执行 node scripts/native-cdp.mjs [输出前缀]。
//!
//! 说明：这是**真实运行**的应用（不是预览 harness），用于抓取运行时错误与原生渲染证据。

import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";
import { openWorkbenchPage } from "./acceptance/open-workbench-page.mjs";
import { mkdirSync } from "node:fs";

const prefix = process.argv[2] || "docs/screenshots/v06/native-cdp";
const PORT = process.env.CDP_PORT || "9222";

mkdirSync(prefix.replace(/\/[^/]+$/, ""), { recursive: true });

const browser = await connectIsolatedCDP(`http://127.0.0.1:${PORT}`);
const page = await openWorkbenchPage(browser, "tasks");

const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});

await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
await page.waitForTimeout(2500);

const state = await page.evaluate(() => {
  const root = document.getElementById("root");
  const win = document.querySelector(".wb-root");
  return {
    url: location.href,
    rootChildren: root ? root.children.length : -1,
    rootHtmlLength: root ? root.innerHTML.length : -1,
    dataset: {
      theme: document.documentElement.dataset.theme,
      preset: document.documentElement.dataset.preset,
      material: document.documentElement.dataset.material,
      nativeGlass: document.documentElement.dataset.nativeGlass,
    },
    workbenchClass: win ? win.className : null,
    bodyText: (document.body.innerText || "").slice(0, 200),
    hasWebviewBackground: getComputedStyle(document.body).backgroundColor,
  };
});

console.log(JSON.stringify({ state, errors }, null, 2));

await page.screenshot({ path: `${prefix}-webview.png` });
await browser.close();

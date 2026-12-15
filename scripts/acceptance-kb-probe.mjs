// 临时探针：观察 label=main 窗口的启动进度（每 10s 打一次）。
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "须由独立桌面启动器运行");
const REPO = path.resolve(".");
const ROOT = path.join(REPO, "tmp", "acceptance", "knowledge-ux-review", "probe");
fs.mkdirSync(ROOT, { recursive: true });
const exe = path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const data = path.join(ROOT, "data");
fs.mkdirSync(data, { recursive: true });
const listener = net.createServer();
await new Promise((r) => listener.listen(0, "127.0.0.1", r));
const port = listener.address().port;
await new Promise((r) => listener.close(r));
const out = fs.openSync(path.join(ROOT, "app2.log"), "a");
const proc = spawn(exe, [], {
  env: {
    ...process.env,
    TASK_DOCK_DATA_DIR: data,
    WEBVIEW2_USER_DATA_FOLDER: path.join(ROOT, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --remote-debugging-port=" + port,
    NO_PROXY: "127.0.0.1,localhost",
  },
  windowsHide: true,
  stdio: ["ignore", out, out],
});
const deadline = Date.now() + 90000;
let browser = null;
while (!browser && Date.now() < deadline) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
  if (res?.ok) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20000 }).catch(() => null);
  if (!browser) await delay(500);
}
const findMain = () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url() === "http://localhost:1420/");
for (let i = 1; i <= 9; i += 1) {
  await delay(10000);
  const page = findMain();
  if (!page) { console.log(i * 10 + "s main 页不存在"); continue; }
  const info = await page.evaluate(() => ({
    rootKids: document.getElementById("root")?.childElementCount ?? -1,
    text: document.body.innerText.replace(/\s+/g, " ").slice(0, 140),
    navNodes: document.querySelectorAll(".wb-nav, .wb-sidebar, [class*=nav], [class*=sidebar]").length,
    head: Array.from(document.querySelectorAll("body *")).slice(0, 10).map((n) => n.tagName.toLowerCase() + "." + String(n.className || "").slice(0, 40)).join(" | ").slice(0, 260),
  })).catch((e) => ({ error: String(e).slice(0, 100) }));
  console.log(i * 10 + "s " + JSON.stringify(info));
}
await browser?.close().catch(() => {});
proc.kill();
process.exit(0);

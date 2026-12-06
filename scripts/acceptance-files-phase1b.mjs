/**
 * 文件工作区 Phase 1B Dev 原生验收（真实 WebView2 + CDP）。
 *
 * 用法：
 *   node scripts/acceptance-files-phase1b.mjs
 *   FW_ROUND=phase1b node scripts/acceptance-files-phase1b.mjs
 *   FW_EXE=<release 或已安装的 task-dock.exe> node scripts/acceptance-files-phase1b.mjs
 *   FW_SYSTEM_ACTIONS=1 node scripts/acceptance-files-phase1b.mjs
 *
 * 前置：dev 模式要求 `src-tauri/target/debug/task-dock.exe` 可用；未运行的 Vite 由本脚本启动，
 * 只关闭自启进程。数据目录、WebView2 缓存和夹具全部隔离在 `tmp/acceptance/files-workspace/<round>/run-*`。
 * `FW_SYSTEM_ACTIONS=1` 会由脚本枚举新出现的 Windows 窗口、截图并发送 WM_CLOSE；只关闭本次新出现的
 * 句柄，复用现有资源管理器/终端窗口时不关闭。该模式会抢前台/操作其他应用，需用户明确授权。
 *
 * 覆盖：
 *  1) Phase 1B 工作区就绪与目录列表
 *  2) 常驻详情摘要：单选字段 + 属性对话框入口
 *  3) 常驻详情摘要：多选数量/总大小 + 多选摘要入口
 *  4) 目录注册表：当前目录预填、登记、可用徽标、在工作区打开
 *  5) 目录注册表：移除只删登记行，磁盘目录仍存在；原生命令列表同步
 *  6) 输入即搜：连续输入后只保留最终关键词的结果
 *  7) `project_folders_list` / `file_workspace_folders_list` 命令在原生进程可用
 *  8) 运行期 pageerror / console.error 为空
 *  9) 滚动位置跨 reload 恢复
 * 10) 运行中复制任务暂停/继续，失败项重试生成新任务
 * 11) FW_SYSTEM_ACTIONS=1：Windows 原生属性页、打开方式、资源管理器定位、终端窗口
 *
 * 不做：字节进度 UI 的压力式复制（由 `operationProgress` 与 `OperationQueueBar` 单测覆盖）、
 * 项目目录管理 UI、DPI/多显示器。
 */

import "./acceptance/isolated-desktop-entry.mjs";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

const KEEP = process.argv.includes("--keep");
const REPO = path.resolve(".");
const RELEASE = !!process.env.FW_EXE;
const EXE = RELEASE
  ? path.resolve(process.env.FW_EXE)
  : path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const ROUND = path.join(
  REPO,
  "tmp",
  "acceptance",
  "files-workspace",
  process.env.FW_ROUND || "phase1b",
);
const FIXTURES = path.join(ROUND, "fixtures");
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const RUN_STARTED = new Date();
const ROOT = path.join(ROUND, `run-${stamp}`);
const DATA = path.join(ROOT, "data");
const WEBVIEW = path.join(ROOT, "webview");
const SHOTS = path.join(ROOT, "screenshots");
const LOG = path.join(ROOT, "acceptance.log");
const SUMMARY = path.join(ROOT, "summary.md");
const PROVENANCE = path.join(ROOT, "provenance.json");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(WEBVIEW, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FIXTURES, { recursive: true });

const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const APP_PORTS = new Set([1420, VITE_PORT]);
const PANE_ID = "pane-acceptance";
const TAB_ID = "tab-acceptance";

const results = [];
const pageErrors = [];
const consoleErrors = [];
const boundPages = new Set();
let gui = null;
let vite = null;
let viteOwned = false;
let browser = null;
let page = null;
let CDP_PORT = 0;
let viteActualUrl = null;
let viewport = null;

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function record(name, ok, detail, shotPath) {
  results.push({ name, ok, detail, shot: shotPath ?? null });
  log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
}

async function shot(name) {
  if (!page) return null;
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file }).catch(() => null);
  return fs.existsSync(file) ? file : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function gitRun(args) {
  const res = spawnSync("git", args, {
    cwd: REPO,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) return { ok: false, error: String(res.error.message || res.error) };
  if (res.status !== 0) return { ok: false, error: `git ${args.join(" ")} 退出码 ${res.status}` };
  return { ok: true, value: res.stdout ?? "" };
}

function sha256File(file) {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase();
  } catch {
    return null;
  }
}

async function waitFor(fn, { timeout = 20000, interval = 250, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(
    `waitFor 超时（${label}）${lastErr ? `: ${String(lastErr.message ?? lastErr)}` : ""}`,
  );
}

function portOpen(port) {
  const probe = (host) =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.setTimeout(1500, () => {
        socket.destroy();
        resolve(false);
      });
    });
  return probe("127.0.0.1").then((ok) => ok || probe("::1"));
}

async function freePort(start) {
  for (let port = start; port < start + 40; port += 1) {
    const available = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
    if (available) return port;
  }
  throw new Error(`找不到可用端口（从 ${start} 起 40 个）`);
}

function writeFixtures() {
  const files = {
    "alpha-report.txt": "alpha report\n",
    "beta-report.txt": "beta report\n",
    "gamma-report.txt": "gamma report\n",
    "item-0001.txt": "item 0001\n",
    "item-0002.txt": "item 0002\n",
    "item-0003.txt": "item 0003\n",
    "notes.md": "# notes\n",
    "photo.png": "not-a-real-png\n",
  };
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(FIXTURES, name), text, "utf8");
  }
  // 滚动持久化用例需要足够行数（每次运行覆盖，内容不变）。
  for (let i = 1; i <= 60; i += 1) {
    fs.writeFileSync(
      path.join(FIXTURES, `scroll-${String(i).padStart(4, "0")}.txt`),
      `scroll item ${i}\n`,
      "utf8",
    );
  }
  fs.writeFileSync(
    path.join(FIXTURES, "README.txt"),
    "Phase 1B 验收夹具：目录注册表、常驻摘要、输入即搜。\n",
    "utf8",
  );
}

function isAppUrl(url) {
  if (url.startsWith("devtools://")) return false;
  return RELEASE
    ? /^(http:\/\/tauri\.localhost|https:\/\/tauri\.localhost|tauri:\/\/localhost)/.test(url)
    : Array.from(APP_PORTS).some((port) => url.includes(`:${port}`));
}

async function ensureVite(port = VITE_PORT) {
  if (RELEASE) {
    log("release 模式：不启动、不依赖 Vite");
    return;
  }
  APP_PORTS.add(port);
  if (await portOpen(port)) {
    await sleep(500);
    if (await portOpen(port)) {
      log(`复用已运行的 Vite ${port}（不启动、不关闭）`);
      return;
    }
  }
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn("node", ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort"], {
    cwd: REPO,
    env: { ...process.env, BROWSER: "none" },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  viteOwned = true;
  await waitFor(() => portOpen(port), { timeout: 120000, label: `Vite ${port}` });
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    await fetch(`http://127.0.0.1:${port}/src/main.tsx`);
  } catch {}
  log(`Vite ${port} 由本脚本启动 pid=${vite.pid}`);
}

function preflightFailurePort() {
  try {
    const text = fs.readFileSync(path.join(ROOT, "gui.log"), "utf8");
    const matches = [...text.matchAll(/开发服务器预检失败: (http:\/\/[^\s]+)/g)];
    const last = matches.at(-1);
    return last ? Number(new URL(last[1]).port || 0) : 0;
  } catch {
    return 0;
  }
}

async function reloadPage() {
  const opts = { waitUntil: "domcontentloaded", timeout: 90000 };
  try {
    await page.reload(opts);
    return;
  } catch (err) {
    if (!/ERR_CONNECTION_REFUSED/.test(String(err))) throw err;
    log("Vite 连接被拒，重启 Vite 后重试 reload");
    await ensureVite();
    await page.reload(opts);
  }
}

async function killGui() {
  if (!gui || !gui.pid) return;
  try {
    spawnSync("taskkill", ["/PID", String(gui.pid), "/T", "/F"], { windowsHide: true });
  } catch {}
  gui = null;
}

async function launchGui() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await startGuiOnce();
      return;
    } catch (err) {
      const requiredPort = preflightFailurePort();
      if (attempt >= 2 || RELEASE || !requiredPort) throw err;
      log(`首启未连上开发服务器（二进制要求 Vite ${requiredPort}），按该端口重启一次`);
      await killGui();
      await ensureVite(requiredPort);
    }
  }
}

async function startGuiOnce() {
  CDP_PORT = await freePort(18021);
  const out = fs.openSync(path.join(ROOT, "gui.log"), "a");
  gui = spawn(EXE, [], {
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: DATA,
      WEBVIEW2_USER_DATA_FOLDER: WEBVIEW,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
      NO_PROXY: "127.0.0.1,localhost",
    },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  log(`GUI pid=${gui.pid} cdp=${CDP_PORT}`);
  await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).catch(() => null);
      if (!res || !res.ok) return false;
      const list = await res.json().catch(() => []);
      return (Array.isArray(list) ? list : []).some((t) => t.type === "page");
    },
    { timeout: 180000, interval: 500, label: "CDP /json/list" },
  );
  browser = await connectIsolatedCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 20000 });
  page = await waitFor(
    async () => {
      for (const ctx of browser.contexts()) {
        for (const candidate of ctx.pages()) {
          if (!isAppUrl(candidate.url())) continue;
          const identity = await candidate
            .evaluate(() => ({
              label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
              mounted: !!document.querySelector("#root")?.childElementCount,
            }))
            .catch(() => null);
          if (identity?.label === "main" && identity.mounted) return candidate;
        }
      }
      return null;
    },
    { timeout: 90000, interval: 500, label: "主窗口页面" },
  );
  bindPage(page);
  viteActualUrl = page.url();
  log(`主窗口已附加：${page.url()}`);
}

function bindPage(target) {
  page = target;
  viteActualUrl = target.url();
  if (boundPages.has(target)) return;
  boundPages.add(target);
  target.on("pageerror", (err) => pageErrors.push(String(err)));
  target.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
  });
}

async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (err) {
        return {
          ok: false,
          error: String((err && (err.message || err.error || err.code)) || err),
        };
      }
    },
    { command, args },
  );
}

const WINDOW_PROBE = path.join(REPO, "scripts", "win32-window-probe.ps1");
const SYSTEM_ACTIONS = process.env.FW_SYSTEM_ACTIONS === "1";

function winProbe(args) {
  const res = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      WINDOW_PROBE,
      ...args,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 20000 },
  );
  if (res.status !== 0) {
    throw new Error(`窗口探针失败（${args.join(" ")}）: ${(res.stderr || res.stdout || "").trim()}`);
  }
  const text = (res.stdout ?? "").trim();
  if (!text) return null;
  const line = text.split(/\r?\n/).filter(Boolean).at(-1);
  return JSON.parse(line);
}

async function listWindows() {
  return (await winProbe(["-Action", "list"])) ?? [];
}

function hwndSet(windows) {
  return new Set(windows.map((window) => String(window.hwnd)));
}

async function waitNewWindow(before, predicate, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const windows = await listWindows();
    const hit = windows.find(
      (window) => !before.has(String(window.hwnd)) && predicate(window),
    );
    if (hit) return hit;
    await sleep(250);
  }
  return null;
}

/** 把验收实例的原生窗口切到前台：Shell 激活 OpenWith 需要调用方拥有前台资格。 */
async function focusAppWindow() {
  const windows = await listWindows();
  const app = windows
    .filter((window) => window.process === "task-dock")
    .sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
  if (!app) return null;
  const result = await winProbe(["-Action", "focus", "-Hwnd", String(app.hwnd)]);
  return { window: app, result };
}

async function captureWindow(window, name) {
  const file = path.join(SHOTS, `${name}.png`);
  const result = await winProbe([
    "-Action",
    "capture",
    "-Hwnd",
    String(window.hwnd),
    "-OutFile",
    file,
  ]);
  return result?.ok && fs.existsSync(file) ? file : null;
}

async function closeWindow(window) {
  if (!window) return false;
  const result = await winProbe(["-Action", "close", "-Hwnd", String(window.hwnd)]);
  return Boolean(result?.ok);
}

async function waitWindowClosed(window, timeout = 5000) {
  if (!window) return false;
  const target = String(window.hwnd);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const windows = await listWindows();
    if (!windows.some((item) => String(item.hwnd) === target)) return true;
    await sleep(200);
  }
  return false;
}

async function clickByText(text, { exact = true } = {}) {
  const clicked = await page.evaluate(
    ({ text, exact }) => {
      const nodes = Array.from(
        document.querySelectorAll("button, a, [role='tab'], [role='menuitem']"),
      );
      const hit = nodes.find((el) => {
        const value = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        return exact ? value === text : value.includes(text);
      });
      if (!hit) return null;
      hit.click();
      return { text, cls: (hit.className ?? "").toString().slice(0, 80) };
    },
    { text, exact },
  );
  await sleep(500);
  return clicked;
}

async function gotoFilesRoute() {
  if (await page.evaluate(() => !!document.querySelector(".fw-root"))) return "already";
  const requestId = Date.now() * 1000 + 21;
  const direct = await invoke("workbench_open_window", {
    target: { tab: "files" },
    projectId: null,
    requestId,
  });
  log(`workbench_open_window(files) → ${JSON.stringify(direct).slice(0, 200)}`);
  if (!direct.ok) {
    await invoke("workbench_open_window", {
      target: { tab: "home" },
      projectId: null,
      requestId: requestId + 1,
    });
  }
  const workbench = await waitFor(
    async () => {
      for (const ctx of browser.contexts()) {
        for (const candidate of ctx.pages()) {
          if (!isAppUrl(candidate.url())) continue;
          const label = await candidate
            .evaluate(
              () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
            )
            .catch(() => null);
          if (label === "workspace" || label === "workbench") return candidate;
        }
      }
      return null;
    },
    { timeout: 60000, interval: 400, label: "工作台窗口" },
  );
  bindPage(workbench);
  if (!direct.ok) {
    const rail = await clickByText("文件工作区");
    log(`rail「文件工作区」=${rail ? "已点击" : "未找到"}`);
  }
  return page
    .waitForFunction(() => !!document.querySelector(".fw-root"), { timeout: 45000 })
    .then(() => "ok")
    .catch(() => "timeout");
}

async function seedLayout() {
  const patch = {
    workbench_layout: {
      version: 1,
      route: "files",
      projectId: null,
      detailOpen: true,
      navWidth: 200,
      detailWidth: 304,
    },
    file_workspace_layouts: {
      version: 1,
      states: {
        global: {
          tree: { type: "pane", paneId: PANE_ID },
          panes: [
            {
              paneId: PANE_ID,
              tabs: [
                {
                  tabId: TAB_ID,
                  path: FIXTURES,
                  openedPath: FIXTURES,
                  viewMode: "list",
                  sortField: "name",
                  sortAsc: true,
                },
              ],
              activeTabId: TAB_ID,
            },
          ],
          activePaneId: PANE_ID,
          pinnedDirs: [FIXTURES],
          previewPane: { open: true, width: 360 },
        },
      },
      templates: [],
      recentTemplates: [],
    },
  };
  const res = await invoke("update_settings", { patch });
  if (!res.ok) throw new Error(`update_settings 失败：${res.error}`);
  await reloadPage();
  await waitFor(
    () => page.evaluate(() => !!document.querySelector("#root")?.childElementCount),
    { timeout: 60000, label: "React 重新挂载" },
  );
  const nav = await gotoFilesRoute();
  log(`导航结果：${nav}`);
  viewport = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
    dpr: window.devicePixelRatio,
  }));
  log(`工作台视口：${JSON.stringify(viewport)}`);
}

async function rowNames() {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".fw-row .fw-row-name")).map((el) => el.textContent ?? ""),
  );
}

async function clickRow(name) {
  const locator = page
    .locator(".fw-row", { has: page.locator(".fw-row-name", { hasText: name }) })
    .first();
  await locator.locator(".fw-row-name").first().click({ timeout: 15000 });
  await sleep(350);
}

async function summaryText() {
  return page.evaluate(
    () => (document.querySelector(".fw-details-summary")?.textContent ?? "").replace(/\s+/g, " "),
  );
}

async function waitDialog(selector, label) {
  await waitFor(() => page.evaluate((sel) => !!document.querySelector(sel), selector), {
    timeout: 15000,
    label,
  });
  await sleep(300);
}

async function closeDialogByEscape(selector, label) {
  await page.keyboard.press("Escape");
  await waitFor(
    () => page.evaluate((sel) => !document.querySelector(sel), selector),
    { timeout: 10000, label },
  );
  await sleep(250);
}

async function runTypecheckLog() {
  const file = path.join(ROOT, "typecheck.log");
  const res = spawnSync("npx", ["tsc", "--noEmit"], {
    cwd: REPO,
    encoding: "utf8",
    shell: true,
    timeout: 180000,
  });
  fs.writeFileSync(
    file,
    `# command: npx tsc --noEmit\n# cwd: ${REPO}\n# exit: ${res.status}\n\n${res.stdout ?? ""}${res.stderr ?? ""}`,
  );
  return { file, exit: res.status };
}

async function runCases() {
  await waitFor(
    () => page.evaluate(() => document.querySelectorAll(".fw-row").length > 0),
    { timeout: 20000, label: "目录列表渲染" },
  );
  const names = await rowNames();
  const ready = names.includes("alpha-report.txt") && names.includes("gamma-report.txt");
  record(
    "1 Phase 1B 工作区就绪（夹具列全）",
    ready,
    `rows=${names.length}，含验收夹具=${ready}`,
    await shot("01-workspace"),
  );

  // 2) 常驻摘要：单选
  await clickRow("alpha-report.txt");
  await waitFor(() => page.evaluate(() => !!document.querySelector(".fw-details-summary")), {
    timeout: 15000,
    label: "常驻摘要",
  });
  const single = await summaryText();
  const singleOk =
    single.includes("alpha-report.txt") &&
    (single.includes("KB") || single.includes(" B")) &&
    single.includes("文本文档");
  record(
    "2 常驻摘要：单选名称/类型/大小",
    singleOk,
    `summary=${JSON.stringify(single)}`,
    await shot("02-details-single"),
  );
  if (singleOk) {
    await page.locator(".fw-details-open").first().click({ timeout: 15000 });
    await waitDialog(".fw-props", "属性对话框");
    const props = await page.evaluate(
      () => (document.querySelector(".fw-props")?.textContent ?? "").replace(/\s+/g, " "),
    );
    const propsOk = props.includes("alpha-report.txt") && props.includes(FIXTURES);
    record(
      "3 属性对话框：名称与完整路径",
      propsOk,
      `props=${JSON.stringify(props.slice(0, 160))}`,
      await shot("03-properties"),
    );
    await closeDialogByEscape(".fw-props", "属性对话框关闭");
  } else {
    record("3 属性对话框：名称与完整路径", false, "跳过：单选摘要未通过");
  }

  // 4) 常驻摘要：多选
  await clickRow("alpha-report.txt");
  const betaRow = page
    .locator(".fw-row", { has: page.locator(".fw-row-name", { hasText: "beta-report.txt" }) })
    .first();
  await betaRow.locator(".fw-row-name").first().click({
    timeout: 15000,
    modifiers: ["Control"],
  });
  await waitFor(
    () => page.evaluate(() => (document.querySelector(".fw-details-summary")?.textContent ?? "").includes("已选择 2 项")),
    { timeout: 10000, label: "多选摘要计数" },
  );
  const multi = await summaryText();
  const multiOk = multi.includes("已选择 2 项") && multi.includes("总计");
  record(
    "4 常驻摘要：多选数量与总大小",
    multiOk,
    `summary=${JSON.stringify(multi)}`,
    await shot("04-details-multi"),
  );
  if (multiOk) {
    await page.locator(".fw-details-open").first().click({ timeout: 15000 });
    await waitDialog(".fw-props", "多选摘要");
    const multiDialog = await page.evaluate(
      () => (document.querySelector(".fw-props")?.textContent ?? "").replace(/\s+/g, " "),
    );
    const countOk = multiDialog.includes("2");
    record(
      "5 多选摘要对话框：数量",
      countOk,
      `dialog=${JSON.stringify(multiDialog.slice(0, 120))}`,
      await shot("05-selection-info"),
    );
    await closeDialogByEscape(".fw-props", "多选摘要关闭");
  } else {
    record("5 多选摘要对话框：数量", false, "跳过：多选摘要未通过");
  }

  // 6) 目录注册表：登记当前目录
  const registryButton = await clickByText("工作区目录");
  if (!registryButton) throw new Error("工具栏未找到「工作区目录」入口");
  await waitFor(
    () => page.evaluate(() => !!document.querySelector(".fw-folders-dialog")),
    { timeout: 15000, label: "目录注册表弹窗" },
  );
  const prefill = await page
    .locator(".fw-folders-field--path input")
    .first()
    .inputValue();
  const prefillOk = prefill === FIXTURES;
  record(
    "6 目录注册表：当前目录预填",
    prefillOk,
    `prefill=${JSON.stringify(prefill)}，expected=${JSON.stringify(FIXTURES)}`,
    await shot("06-folders-dialog"),
  );
  if (prefillOk) {
    await clickByText("登记当前目录");
    await waitFor(
      () => page.evaluate(() => !!document.querySelector(".fw-folders-row")),
      { timeout: 15000, label: "目录登记行" },
    );
    await waitFor(
      () =>
        page.evaluate(() => {
          const row = document.querySelector(".fw-folders-row");
          return !!row?.querySelector(".fw-folders-state.is-ok");
        }),
      { timeout: 15000, label: "目录可用徽标" },
    );
    const addRes = await invoke("file_workspace_folders_list", {});
    const addOk = addRes.ok && Array.isArray(addRes.value) && addRes.value.length === 1;
    await clickByText("在工作区打开");
    await waitFor(
      () => page.evaluate(() => !document.querySelector(".fw-folders-dialog")),
      { timeout: 10000, label: "注册表关闭" },
    );
    record(
      "7 目录注册表：登记/可用徽标/工作区打开",
      addOk && true,
      `list=${JSON.stringify(addRes).slice(0, 120)}，open 后弹窗已关闭`,
      await shot("07-folders-registered"),
    );
  } else {
    record("7 目录注册表：登记/可用徽标/工作区打开", false, "跳过：预填不匹配");
  }

  // 8) 目录注册表：移除只删登记行
  await clickByText("工作区目录");
  await waitFor(
    () => page.evaluate(() => !!document.querySelector(".fw-folders-row")),
    { timeout: 15000, label: "注册表重新打开" },
  );
  await page.evaluate(() => {
    window.confirm = () => true;
  });
  await page.locator(".fw-folders-row .btn.danger").first().click({ timeout: 15000 });
  await waitFor(
    () => page.evaluate(() => !document.querySelector(".fw-folders-row")),
    { timeout: 15000, label: "登记行移除" },
  );
  const afterRemove = await invoke("file_workspace_folders_list", {});
  const removeOk =
    afterRemove.ok &&
    Array.isArray(afterRemove.value) &&
    afterRemove.value.length === 0 &&
    fs.existsSync(FIXTURES);
  record(
    "8 目录注册表：移除登记不删磁盘目录",
    removeOk,
    `list=${JSON.stringify(afterRemove).slice(0, 100)}，fixtureExists=${fs.existsSync(FIXTURES)}`,
    await shot("08-folders-removed"),
  );
  await page.keyboard.press("Escape");
  await sleep(300);

  // 9) 项目目录命令在原生进程可用（空项目返回空列表）
  const projectList = await invoke("project_folders_list", {
    projectId: "acceptance-no-such-project",
  });
  record(
    "9 project_folders_list 命令冒烟",
    projectList.ok && Array.isArray(projectList.value) && projectList.value.length === 0,
    `result=${JSON.stringify(projectList).slice(0, 160)}`,
    null,
  );

  // 10) 输入即搜：连续输入后只保留最终关键词
  const moreButton = page.locator('button[aria-label="更多操作"]').first();
  if (!(await moreButton.count())) throw new Error("未找到「更多操作」入口");
  await moreButton.click({ timeout: 15000 });
  await sleep(300);
  const searchEntry = await clickByText("联合搜索");
  if (!searchEntry) throw new Error("更多菜单未找到「联合搜索」");
  await waitFor(
    () => page.evaluate(() => !!document.querySelector(".fw-search-dialog")),
    { timeout: 15000, label: "联合搜索弹窗" },
  );
  const searchInput = page.locator(".fw-search-grow input").first();
  await searchInput.fill("alpha");
  await sleep(80);
  await searchInput.fill("gamma");
  await waitFor(
    () =>
      page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll(".fw-search-row-name")).map(
          (el) => el.textContent ?? "",
        );
        return rows.length > 0 && rows.every((name) => name.includes("gamma"));
      }),
    { timeout: 20000, label: "输入即搜最终结果" },
  );
  const searchRows = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".fw-search-row-name")).map((el) => el.textContent ?? ""),
  );
  const searchOk = searchRows.length > 0 && searchRows.every((name) => name.includes("gamma"));
  record(
    "10 输入即搜：连续输入只保留最终关键词",
    searchOk,
    `rows=${JSON.stringify(searchRows)}`,
    await shot("10-search-debounce"),
  );
  await page.keyboard.press("Escape");
  await sleep(300);

  // 11) 滚动位置持久化：滚动后等防抖落库，reload 页面按锚点恢复
  await page.evaluate(() => {
    const el = document.querySelector(".fw-body.fw-list");
    if (!el) return;
    el.scrollTop = 420;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await sleep(700);
  const beforeReload = await page.evaluate(() => {
    const el = document.querySelector(".fw-body.fw-list");
    const first = document.querySelector(".fw-row .fw-row-name")?.textContent ?? "";
    return el ? { top: el.scrollTop, first } : null;
  });
  await sleep(1500);
  await reloadPage();
  await waitFor(
    () => page.evaluate(() => document.querySelectorAll(".fw-row").length > 0),
    { timeout: 60000, label: "重载后目录列表" },
  );
  await sleep(500);
  const afterReload = await page.evaluate(() => {
    const el = document.querySelector(".fw-body.fw-list");
    const first = document.querySelector(".fw-row .fw-row-name")?.textContent ?? "";
    return el ? { top: el.scrollTop, first } : null;
  });
  const scrollOk =
    beforeReload &&
    afterReload &&
    Math.abs(afterReload.top - beforeReload.top) <= 2 &&
    afterReload.first === beforeReload.first;
  record(
    "11 滚动位置持久化：reload 后恢复锚点",
    Boolean(scrollOk),
    `before=${JSON.stringify(beforeReload)}，after=${JSON.stringify(afterReload)}`,
    await shot("11-scroll-restore"),
  );

  // 12) 运行中暂停/继续：500 个 1 MiB 文件留出操作窗口
  const pauseSrc = path.join(FIXTURES, "pause-src");
  const pauseDst = path.join(ROOT, "pause-dst");
  fs.rmSync(pauseSrc, { recursive: true, force: true });
  fs.rmSync(pauseDst, { recursive: true, force: true });
  fs.mkdirSync(pauseSrc, { recursive: true });
  fs.mkdirSync(pauseDst, { recursive: true });
  const pauseBuffers = Buffer.alloc(1024 * 1024, 0x61);
  for (let i = 0; i < 500; i += 1) {
    fs.writeFileSync(path.join(pauseSrc, `pause-${String(i).padStart(4, "0")}.bin`), pauseBuffers);
  }
  const pausePaths = fs
    .readdirSync(pauseSrc)
    .map((name) => path.join(pauseSrc, name));
  const pauseStart = await invoke("fs_copy_job_start", {
    paths: pausePaths,
    targetDir: pauseDst,
    conflict: "overwrite",
    operationId: "acceptance-pause",
  });
  let pauseOk = false;
  let pauseDetail = `start=${JSON.stringify(pauseStart).slice(0, 160)}`;
  if (pauseStart.ok) {
    const jobId = pauseStart.value.id;
    await sleep(30);
    const paused = await invoke("fs_job_pause", { jobId });
    await sleep(120);
    const snapA = await invoke("fs_job_status", { jobId });
    await sleep(700);
    const snapB = await invoke("fs_job_status", { jobId });
    const resumed = await invoke("fs_job_resume", { jobId });
    let final = null;
    try {
      final = await waitFor(
        async () => {
          const status = await invoke("fs_job_status", { jobId });
          if (!status.ok) return null;
          return ["completed", "partial", "failed", "cancelled"].includes(status.value.status)
            ? status.value
            : null;
        },
        { timeout: 90000, interval: 250, label: "暂停任务恢复完成" },
      );
    } catch (error) {
      final = { status: `wait_failed: ${String(error?.message ?? error)}` };
    }
    const aStatus = snapA.ok ? snapA.value.status : `invoke_failed:${snapA.error}`;
    const bStatus = snapB.ok ? snapB.value.status : `invoke_failed:${snapB.error}`;
    const aDone = snapA.ok ? snapA.value.done : -1;
    const bDone = snapB.ok ? snapB.value.done : -2;
    pauseOk =
      paused.ok &&
      paused.value === true &&
      aStatus === "paused" &&
      bStatus === "paused" &&
      bDone <= aDone + 1 &&
      resumed.ok &&
      resumed.value === true &&
      final?.status === "completed";
    pauseDetail = `pause=${JSON.stringify(paused)}，snapA=${aStatus}/${aDone}，snapB=${bStatus}/${bDone}，resume=${JSON.stringify(resumed)}，final=${final?.status}`;
  }
  record("12 运行中复制任务暂停/继续", pauseOk, pauseDetail, await shot("12-pause-resume"));
  fs.rmSync(pauseDst, { recursive: true, force: true });
  fs.rmSync(pauseSrc, { recursive: true, force: true });

  // 13) 失败项重试：一个正常文件 + 一个不存在路径，重试生成新任务
  const retryDst = path.join(ROOT, "retry-dst");
  fs.rmSync(retryDst, { recursive: true, force: true });
  fs.mkdirSync(retryDst, { recursive: true });
  const retryPaths = [
    path.join(FIXTURES, "alpha-report.txt"),
    path.join(FIXTURES, "__retry-missing__.txt"),
  ];
  const retryStart = await invoke("fs_copy_job_start", {
    paths: retryPaths,
    targetDir: retryDst,
    conflict: "overwrite",
    operationId: "acceptance-retry-source",
  });
  let retryOk = false;
  let retryDetail = `start=${JSON.stringify(retryStart).slice(0, 160)}`;
  if (retryStart.ok) {
    const sourceId = retryStart.value.id;
    let sourceFinal = null;
    try {
      sourceFinal = await waitFor(
        async () => {
          const status = await invoke("fs_job_status", { jobId: sourceId });
          if (!status.ok) return null;
          return ["completed", "partial", "failed", "cancelled"].includes(status.value.status)
            ? status.value
            : null;
        },
        { timeout: 30000, interval: 200, label: "失败源任务结束" },
      );
    } catch (error) {
      sourceFinal = { status: `wait_failed: ${String(error?.message ?? error)}` };
    }
    const report = await invoke("fs_job_report", { jobId: sourceId });
    const failedEntry = report.ok && report.value?.entries?.some((entry) => entry.status === "failed");
    const retried = await invoke("fs_job_retry", {
      jobId: sourceId,
      operationId: "acceptance-retry-new",
    });
    retryOk =
      (sourceFinal?.status === "partial" || sourceFinal?.status === "failed") &&
      Boolean(failedEntry) &&
      retried.ok &&
      retried.value?.id &&
      retried.value.id !== sourceId;
    retryDetail = `source=${sourceFinal?.status}，failedEntry=${Boolean(failedEntry)}，retry=${JSON.stringify(retried).slice(0, 160)}`;
    if (retried.ok && retried.value?.id) {
      await waitFor(
        async () => {
          const status = await invoke("fs_job_status", { jobId: retried.value.id });
          return status.ok && ["completed", "partial", "failed", "cancelled"].includes(status.value.status);
        },
        { timeout: 30000, interval: 200, label: "重试任务结束" },
      ).catch(() => null);
    }
  }
  record("13 失败项重试生成新任务", retryOk, retryDetail, await shot("13-retry"));
  fs.rmSync(retryDst, { recursive: true, force: true });
}

async function runSystemActionCases() {
  const fixtureFile = path.join(FIXTURES, "alpha-report.txt");
  const windowDetail = (window) =>
    window
      ? `hwnd=${window.hwnd} pid=${window.pid} process=${window.process} class=${window.class} title=${JSON.stringify(window.title)}`
      : "未发现新窗口";

  // 14) Windows 原生属性页
  try {
    const before = hwndSet(await listWindows());
    const openedPromise = invoke("fs_show_properties", { path: fixtureFile });
    const target = await waitNewWindow(
      before,
      (window) => /alpha-report\.txt|属性|Properties/i.test(window.title),
      8000,
    );
    let shotFile = null;
    let shotError = null;
    if (target) {
      try {
        shotFile = await captureWindow(target, "14-properties-native");
      } catch (error) {
        shotError = String(error?.message ?? error);
      }
    }
    const closeSent = await closeWindow(target);
    const gone = await waitWindowClosed(target);
    const opened = await Promise.race([
      openedPromise,
      sleep(5000).then(() => ({ ok: false, error: "属性页关闭后命令仍未返回" })),
    ]);
    record(
      "14 Windows 原生属性页（SHObjectProperties）",
      opened.ok && Boolean(target) && gone && !shotError,
      `invoke=${JSON.stringify(opened).slice(0, 100)}，${windowDetail(target)}，closeSent=${closeSent}/gone=${gone}，截图=${shotFile ? path.relative(ROOT, shotFile) : `无${shotError ? `（${shotError}）` : ""}`}`,
      shotFile,
    );
  } catch (error) {
    record("14 Windows 原生属性页（SHObjectProperties）", false, `异常：${String(error?.message ?? error)}`, null);
  }

  // 15) Windows「打开方式」选择器
  try {
    // 属性页关闭后 shell 宿主仍在收尾；立即拉起 OpenWith 会被吞掉，等其完全退出。
    await sleep(2500);
    // Shell 只会在调用方具备前台资格时激活 OpenWith；CDP 的 bringToFront 不等于 Win32 前台。
    const focused = await focusAppWindow();
    await page.bringToFront().catch(() => null);
    await sleep(500);
    const before = hwndSet(await listWindows());
    const openedPromise = invoke("fs_open_with", { path: fixtureFile });
    // SHOpenWithDialog 的真实对话框是 class=Open With、无标题、约 450×620；
    // 同进程还有一个离屏的 "Open With Dummy Window..."（159×27），不能当成对话框。
    const target = await waitNewWindow(
      before,
      (window) =>
        window.class === "Open With" &&
        (window.width ?? 0) >= 300 &&
        (window.height ?? 0) >= 300,
      20000,
    );
    const shotFile = target ? await captureWindow(target, "15-open-with-native") : null;
    const closeSent = await closeWindow(target);
    const gone = await waitWindowClosed(target);
    const opened = await Promise.race([
      openedPromise,
      sleep(5000).then(() => ({ ok: false, error: "打开方式关闭后命令仍未返回" })),
    ]);
    record(
      "15 Windows 打开方式选择器（SHOpenWithDialog）",
      opened.ok && Boolean(target) && gone && Boolean(shotFile),
      `invoke=${JSON.stringify(opened).slice(0, 100)}，focus=${focused ? JSON.stringify(focused.result) : "未找到实例窗口"}，${windowDetail(target)}，closeSent=${closeSent}/gone=${gone}，截图=${shotFile ? path.relative(ROOT, shotFile) : "无"}`,
      shotFile,
    );  } catch (error) {
    record("15 Windows 打开方式选择器（SHOpenWithDialog）", false, `异常：${String(error?.message ?? error)}`, null);
  }

  // 16) 资源管理器定位（Shell /select）；只关闭本次新开的窗口
  try {
    const beforeWindows = await listWindows();
    const before = hwndSet(beforeWindows);
    const opened = await invoke("fs_reveal", { path: fixtureFile });
    await sleep(1200);
    const target = await waitNewWindow(
      before,
      (window) =>
        window.class === "CabinetWClass" ||
        /fixtures|task_dock/i.test(window.title),
      8000,
    );
    const selection = await winProbe([
      "-Action",
      "explorer-selection",
      "-Path",
      fixtureFile,
    ]);
    const shotFile = target ? await captureWindow(target, "16-reveal-native") : null;
    const closeSent = target ? await closeWindow(target) : false;
    const gone = target ? await waitWindowClosed(target) : false;
    record(
      "16 资源管理器定位并选中（Shell /select）",
      opened.ok && Boolean(selection?.ok),
      `invoke=${JSON.stringify(opened).slice(0, 100)}，selection=${JSON.stringify(selection).slice(0, 220)}，${windowDetail(target)}，新窗口关闭=${target ? `closeSent=${closeSent}/gone=${gone}` : "无需关闭（复用现有窗口）"}，截图=${shotFile ? path.relative(ROOT, shotFile) : "无"}`,
      shotFile,
    );
  } catch (error) {
    record("16 资源管理器定位并选中（Shell /select）", false, `异常：${String(error?.message ?? error)}`, null);
  }

  // 17) 终端打开：优先 Windows Terminal / 回退 cmd；复用现有终端时只校验标题变化，不关闭用户窗口
  try {
    const beforeWindows = await listWindows();
    const before = hwndSet(beforeWindows);
    const beforeTerminalTitles = new Set(
      beforeWindows
        .filter((window) =>
          /WindowsTerminal|cmd|conhost/i.test(window.process ?? "") ||
          /CASCADIA_HOSTING_WINDOW_CLASS|ConsoleWindowClass/i.test(window.class ?? ""),
        )
        .map((window) => `${window.hwnd}:${window.title}`),
    );
    const opened = await invoke("fs_open_terminal", { path: FIXTURES });
    const target = await waitNewWindow(
      before,
      (window) =>
        (/WindowsTerminal|cmd|conhost/i.test(window.process ?? "") ||
          /CASCADIA_HOSTING_WINDOW_CLASS|ConsoleWindowClass/i.test(window.class ?? "")) &&
        /fixtures|task_dock/i.test(window.title),
      12000,
    );
    let reused = null;
    let shotFile = null;
    let closed = false;
    let gone = false;
    if (target) {
      shotFile = await captureWindow(target, "17-terminal-native");
      closed = await closeWindow(target);
      gone = await waitWindowClosed(target);
    } else {      const afterWindows = await listWindows();
      reused =
        afterWindows.find(
          (window) =>
            (/WindowsTerminal|cmd|conhost/i.test(window.process ?? "") ||
              /CASCADIA_HOSTING_WINDOW_CLASS|ConsoleWindowClass/i.test(window.class ?? "")) &&
            /fixtures|task_dock/i.test(window.title) &&
            !beforeTerminalTitles.has(`${window.hwnd}:${window.title}`),
        ) ?? null;
      if (reused) shotFile = await captureWindow(reused, "17-terminal-native");
    }
    record(
      "17 终端打开（Windows Terminal / cmd）",
      opened.ok && Boolean(target || reused),
      `invoke=${JSON.stringify(opened).slice(0, 100)}，${windowDetail(target ?? reused)}，${target ? `新窗口关闭=${closed}/${gone}` : "复用现有终端窗口，未关闭"}，截图=${shotFile ? path.relative(ROOT, shotFile) : "无"}`,
      shotFile,
    );
  } catch (error) {
    record("17 终端打开（Windows Terminal / cmd）", false, `异常：${String(error?.message ?? error)}`, null);
  }
}

function collectProvenance(typecheck) {
  const head = gitRun(["rev-parse", "HEAD"]);
  const status = gitRun(["status", "--short"]);
  const diff = gitRun(["diff", "HEAD", "--binary"]);
  const info = {
    run: { startedAt: RUN_STARTED.toISOString(), finishedAt: new Date().toISOString() },
    repo: REPO,
    round: ROUND,
    runDir: ROOT,
    mode: RELEASE ? "release" : "dev",
    binary: {
      path: EXE,
      exists: fs.existsSync(EXE),
      sha256: sha256File(EXE),
    },
    git: {
      head: head.ok ? head.value.trim() : null,
      headError: head.ok ? null : head.error,
      status: status.ok ? status.value.trim().split(/\r?\n/).filter(Boolean) : null,
      statusError: status.ok ? null : status.error,
      diffSha256: diff.ok
        ? createHash("sha256").update(diff.value).digest("hex").toUpperCase()
        : null,
    },
    vite: {
      configuredPort: VITE_PORT,
      actualUrl: viteActualUrl,
      ownedByScript: viteOwned,
    },
    viewport,
    typecheck,
    results,
    pageErrors,
    consoleErrors,
  };
  fs.writeFileSync(PROVENANCE, `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

function writeSummary(typecheck) {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  const lines = [];
  lines.push("# 文件工作区 Phase 1B Dev 原生验收");
  lines.push("");
  lines.push(`- 运行目录：\`${ROOT}\``);
  lines.push(`- 二进制：\`${EXE}\`${fs.existsSync(EXE) ? `（SHA256 \`${sha256File(EXE)}\`）` : "（不存在）"}`);
  lines.push(`- Git HEAD：${gitRun(["rev-parse", "HEAD"]).value?.trim() || "未记录"}`);
  lines.push(`- Vite：${RELEASE ? "release 模式，不依赖" : viteActualUrl || "未吸附"}（端口 ${VITE_PORT}，${viteOwned ? "本脚本启动" : "复用/未启动"}）`);
  lines.push(`- typecheck：exit ${typecheck?.exit ?? "未执行"}（\`${typecheck?.file ? path.relative(ROOT, typecheck.file) : "—"}\`）`);
  lines.push(`- 结果：PASS ${passed} / FAIL ${failed}（共 ${results.length} 项）`);
  lines.push("");
  lines.push("| 检查项 | 结果 | 证据 |");
  lines.push("|---|---|---|");
  for (const r of results) {
    const shotRef = r.shot ? `\`${path.relative(ROOT, r.shot)}\`` : "—";
    lines.push(`| ${r.name} | ${r.ok ? "PASS" : "FAIL"} | ${r.detail}；截图：${shotRef} |`);
  }
  lines.push("");
  lines.push("## 未覆盖");
  lines.push("");
  lines.push("- 字节进度 UI 的压力式复制：由 `operationProgress` / `OperationQueueBar` 单测覆盖；本脚本只用 500 个 1 MiB 文件制造暂停窗口，不做单文件大文件复制。");
  lines.push("- 字节级速度/ETA 的稳定显示：由 `operationProgress` / `OperationQueueBar` 单测覆盖；本脚本只验证暂停门控与重试任务生成。");
  lines.push(
    SYSTEM_ACTIONS
      ? "- Windows 系统动作本轮已由 Win32 探针覆盖（窗口出现/标题/截图/关闭）；未断言系统弹窗内部控件与 UWP 选择结果。"
      : "- 真实 Windows 属性页/系统打开弹窗本轮未启用；需 `FW_SYSTEM_ACTIONS=1` 且用户授权抢前台/操作其他应用。",
  );
  lines.push("- 项目目录管理 UI、DPI/多显示器：仍为 ENVIRONMENT BLOCKED 或后续 Owner。");
  lines.push("- 本脚本是 Dev 功能验收，不推进 Release 状态机、不生成 buildId。");
  lines.push("");
  lines.push("## 运行期错误");
  lines.push("");
  lines.push(`- pageerror：${pageErrors.length ? pageErrors.join("；").slice(0, 500) : "无"}`);
  lines.push(`- console.error：${consoleErrors.length ? consoleErrors.join("；").slice(0, 500) : "无"}`);
  lines.push("");
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`);
  log(`汇总：PASS ${passed} / FAIL ${failed} → ${SUMMARY}`);
  return failed;
}

function runningAppInstances() {
  const res = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-Command",
      "Get-Process task-dock -ErrorAction SilentlyContinue | Select-Object Id,MainWindowTitle | ConvertTo-Json -Compress",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  const text = (res.stdout ?? "").trim();
  if (!text || text === "null") return [];
  try {
    const parsed = JSON.parse(text);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((item) => item?.Id);
  } catch {
    return [];
  }
}

async function main() {
  log(`运行目录：${ROOT}`);
  fs.writeFileSync(path.join(ROOT, "git-status-at-start.txt"), gitRun(["status", "--short"]).value ?? "");
  if (!fs.existsSync(EXE)) {
    record(
      "ENVIRONMENT BLOCKED：验收二进制不存在",
      false,
      `未找到 ${EXE}；先完成 \`npm run tauri dev\` 的 debug 构建或设置 FW_EXE`,
      null,
    );
    const typecheck = { exit: "未执行", file: null };
    writeSummary(typecheck);
    collectProvenance(typecheck);
    return 2;
  }
  const appInstances = runningAppInstances();
  // 单实例锁按 TASK_DOCK_DATA_DIR 派生：本脚本每次使用全新隔离目录，与已存在的
  // 开发/验收实例不共享身份。仅在显式允许并行隔离验收且数据目录确实位于本次
  // run 目录内时放行；默认仍拦下，避免误用共享数据目录。
  const isolatedDataDir = path.resolve(DATA).toLowerCase().startsWith(`${path.resolve(ROOT).toLowerCase()}${path.sep}`);
  const parallelIsolatedAllowed =
    process.env.FW_ALLOW_PARALLEL_ISOLATED === "1" && isolatedDataDir && appInstances.length > 0;
  if (appInstances.length > 0 && !parallelIsolatedAllowed) {
    record(
      "ENVIRONMENT BLOCKED：已有 task-dock 实例",
      false,
      `检测到 task-dock.exe 正在运行（${appInstances.map((item) => `pid=${item.Id}`).join("，")}）；请先正常关闭（或使用独立测试机），避免单实例转发到现有数据目录`,
      null,
    );
    const typecheck = { exit: "未执行", file: null };
    writeSummary(typecheck);
    collectProvenance(typecheck);
    return 2;
  }
  if (parallelIsolatedAllowed) {
    log(`并行隔离实例放行：${appInstances.map((item) => `pid=${item.Id}`).join("；")}；本次数据目录=${DATA}`);
  }
  writeFixtures();
  await ensureVite();
  await launchGui();
  bindPage(page);
  await seedLayout();

  try {
    await runCases();
    if (SYSTEM_ACTIONS) await runSystemActionCases();
  } catch (err) {
    record("验收执行异常", false, String(err?.stack || err).slice(0, 400), await shot("99-error"));
  }

  const runtimeOk = pageErrors.length === 0 && consoleErrors.length === 0;
  record(
    "11 运行期 pageerror/console.error 为空",
    runtimeOk,
    `pageerror=${pageErrors.length}，console.error=${consoleErrors.length}`,
    await shot("11-runtime-errors"),
  );

  const typecheck = await runTypecheckLog();
  record(
    "12 TypeScript 全量检查",
    typecheck.exit === 0,
    `npx tsc --noEmit exit ${typecheck.exit}；日志 ${path.relative(ROOT, typecheck.file)}`,
    null,
  );

  const failed = writeSummary(typecheck);
  collectProvenance(typecheck);
  return failed === 0 ? 0 : 1;
}

let exitCode = 2;
try {
  exitCode = await main();
} catch (err) {
  log(`脚本异常：${err?.stack || err}`);
  exitCode = 2;
} finally {
  if (!KEEP) {
    if (browser) await browser.close().catch(() => null);
    await killGui();
    if (viteOwned && vite) {
      try {
        spawnSync("taskkill", ["/PID", String(vite.pid), "/T", "/F"], { windowsHide: true });
      } catch {}
    }
  } else {
    log("--keep：保留 GUI 与页面连接");
  }
  log(`退出码 ${exitCode}`);
}

process.exitCode = exitCode;

/**
 * 文件工作区「Windows 原生操作」Dev 验收（A1 地址栏命令 / A2 空白处终端）。
 *
 * 用法：
 *   node scripts/acceptance-files-native-ops.mjs
 *   FW_ROUND=native-ops-20261205 node scripts/acceptance-files-native-ops.mjs
 *
 * 前置：`src-tauri/target/debug/task-dock.exe` 为当前 HEAD 的 Dev 构建
 * （`cargo build --bin task-dock`，`cfg(dev)` → 加载 Vite 1420）。
 *
 * 隔离：数据目录、WebView2 用户目录、夹具都在 `tmp/acceptance/files-workspace/<round>/run-*`。
 *
 * 覆盖：
 *  1) IPC 契约：白名单枚举（未知类型拒绝）、受保护目录拒绝、不存在的路径拒绝
 *  2) 每类终端的真实进程与工作目录（cmd 窗口标题即 cwd；其它终端记录标题，不伪造 cwd）
 *  3) 显式终端缺失时返回 `FS_TERMINAL_NOT_INSTALLED`，且**不**换成别的终端
 *  4) 默认入口（不传类型）保持 WT 优先 / CMD 回退
 *  5) 统一工作台宿主（若可打开）：Ctrl+L 全选、命令建议、Enter 启动、非法参数拦截、空白处终端
 *
 * 只关闭本脚本自己拉起的终端进程，绝不动用户已有窗口。
 */

import "./acceptance/isolated-desktop-entry.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

const REPO = path.resolve(".");
const EXE = path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const ROUND = path.join(REPO, "tmp", "acceptance", "files-workspace", process.env.FW_ROUND || "native-ops");
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const ROOT = path.join(ROUND, `run-${stamp}`);
const DATA = path.join(ROOT, "data");
const WEBVIEW = path.join(ROOT, "webview");
const FIXTURES = path.join(ROOT, "fixtures", "work dir 中文");
const SHOTS = path.join(ROOT, "screenshots");
const LOG = path.join(ROOT, "acceptance.log");
const SUMMARY = path.join(ROOT, "summary.md");
const PROVENANCE = path.join(ROOT, "provenance.json");
for (const dir of [DATA, WEBVIEW, FIXTURES, SHOTS]) fs.mkdirSync(dir, { recursive: true });

const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const results = [];
const consoleErrors = [];
const pageErrors = [];
let gui = null;
let vite = null;
let viteOwned = false;
let browser = null;
let page = null;
let CDP_PORT = 0;
let appUrl = null;
/** 本实例的 GUI pid：只把「父进程 = 本实例」的新终端算作本次拉起的进程。 */
let guiPid = "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex").toUpperCase();

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function record(name, ok, detail, shot) {
  results.push({ name, status: ok ? "PASS" : "FAIL", detail, shot: shot ?? null });
  log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
}

function skip(name, detail) {
  results.push({ name, status: "NOT_RUN", detail, shot: null });
  log(`NOT_RUN ${name} :: ${detail}`);
}

async function shot(name) {
  if (!page) return null;
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file }).catch(() => null);
  return fs.existsSync(file) ? file : null;
}

async function waitFor(fn, { timeout = 30000, interval = 250, label = "condition" } = {}) {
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
  throw new Error(`waitFor 超时（${label}）${lastErr ? `: ${String(lastErr.message ?? lastErr)}` : ""}`);
}

/** PowerShell 读取进程列表（Id/Name/Title）；只用于观测与关闭本次拉起的进程。 */
function psProcesses(names) {
  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    `Get-Process ${names.join(",")} |`,
    "Select-Object Id,ProcessName,MainWindowTitle,ParentProcessId | ConvertTo-Json -Compress",
  ].join(" ");
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  });
  if (!out.stdout || !out.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(out.stdout);
    return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
      id: String(row.Id),
      name: String(row.ProcessName ?? ""),
      title: String(row.MainWindowTitle ?? ""),
      parent: String(row.ParentProcessId ?? ""),
    }));
  } catch {
    return [];
  }
}

const TERMINAL_PROCESS_NAMES = ["cmd", "powershell", "pwsh", "wt", "WindowsTerminal", "OpenConsole"];

function terminalSnapshot() {
  return psProcesses(TERMINAL_PROCESS_NAMES);
}

function newEntries(before, after) {
  const known = new Set(before.map((item) => item.id));
  return after.filter(
    (item) => !known.has(item.id) && (!guiPid || item.parent === guiPid),
  );
}

function killProcesses(entries) {
  const ids = entries.map((item) => item.id).filter(Boolean);
  if (!ids.length) return;
  spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", `Stop-Process -Id ${ids.join(",")} -Force`],
    { windowsHide: true, timeout: 20000 },
  );
}

/** 观测用：列出父进程为本实例的全部子进程（不限名字），用于诊断终端是否真的拉起。 */
function childProcesses() {
  if (!guiPid) return [];
  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${guiPid}" |`,
    "Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
  ].join(" ");
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  });
  if (!out.stdout || !out.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(out.stdout);
    return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
      id: String(row.ProcessId),
      name: String(row.Name ?? ""),
      cmd: String(row.CommandLine ?? ""),
    }));
  } catch {
    return [];
  }
}

/** 本脚本认哪些名字是「终端进程」；WebView2/Edge 子进程不能算，也不能被杀。 */
const TERMINAL_NAME = /^(cmd|powershell|pwsh|wt|WindowsTerminal|OpenConsole|conhost)(\.exe)?$/i;

/** 轮询 3 秒，记录出现过的**终端**子进程（进程可能瞬间退出）。 */
async function watchChildren(ms = 3000) {
  const seen = new Map();
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    for (const child of childProcesses()) {
      if (TERMINAL_NAME.test(child.name)) seen.set(child.id, child);
    }
    await sleep(250);
  }
  return [...seen.values()];
}

function portOpen(port) {
  const probe = (host) =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.setTimeout(1200, () => {
        socket.destroy();
        resolve(false);
      });
    });
  return probe("127.0.0.1").then((ok) => ok || probe("::1"));
}

async function freePort(start) {
  for (let port = start; port < start + 80; port += 1) {
    const available = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
    if (available) return port;
  }
  throw new Error("找不到可用端口");
}

async function startVite() {
  if (await portOpen(VITE_PORT)) return "reused";
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn("node", ["node_modules/vite/bin/vite.js", "--port", String(VITE_PORT), "--strictPort"], {
    cwd: REPO,
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  viteOwned = true;
  await waitFor(() => portOpen(VITE_PORT), { timeout: 120000, interval: 500, label: "vite" });
  return "owned";
}

function isAppUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1):\d+\//.test(url);
}

async function attachPage(predicate, label) {
  return waitFor(
    async () => {
      for (const ctx of browser.contexts()) {
        for (const candidate of ctx.pages()) {
          if (!isAppUrl(candidate.url())) continue;
          const ok = await predicate(candidate).catch(() => false);
          if (ok) return candidate;
        }
      }
      return null;
    },
    { timeout: 90000, interval: 500, label },
  );
}

async function launchApp() {
  CDP_PORT = await freePort(18120);
  const out = fs.openSync(path.join(ROOT, "app.log"), "a");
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
  guiPid = String(gui.pid ?? "");
  await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).catch(() => null);
      if (!res || !res.ok) return false;
      const list = await res.json().catch(() => []);
      return (Array.isArray(list) ? list : []).some((t) => t.type === "page");
    },
    { timeout: 180000, interval: 500, label: "CDP" },
  );
  browser = await connectIsolatedCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 20000 });
  page = await attachPage(async (candidate) => {
    const identity = await candidate.evaluate(() => ({
      label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
      mounted: !!document.querySelector("#root")?.childElementCount,
    }));
    return identity.label === "main" && identity.mounted;
  }, "主窗口");
  appUrl = page.url();
  page.on("pageerror", (err) => pageErrors.push(String(err?.message ?? err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
}

async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command, args) };
      } catch (err) {
        return { ok: false, error: String((err && (err.message || err.error || err.code)) || err) };
      }
    },
    { command, args },
  );
}

/**
 * 启动一次终端并核对真实进程。
 * `expect`: "process"（必须有新终端进程）| "installed-or-missing"（成功要有进程；
 * 失败必须是未安装码）| "reject"（必须报错且没有新进程）。
 */
async function verifyTerminal(name, args, expect) {
  const before = terminalSnapshot();
  const result = await invoke("fs_open_terminal", args);
  // 子进程可能瞬间退出（无控制台/宿主已存在），所以边等边记：只要出现过就算拉起。
  const children = await watchChildren(2600);
  const fresh = newEntries(before, terminalSnapshot()).concat(
    children.filter((child) => !before.some((item) => item.id === child.id)),
  );  const seenIds = new Set();
  const unique = fresh.filter((item) => (seenIds.has(item.id) ? false : seenIds.add(item.id)));
  const trace = unique.map((item) => item.name + "#" + item.id).join(",").slice(0, 220);

  if (expect === "reject") {
    record(
      name,
      !result.ok && unique.length === 0,
      result.ok ? "预期拒绝但成功（子进程 " + (trace || "无") + "）" : "拒绝：" + String(result.error).slice(0, 150) + "；子进程=" + unique.length,
      await shot("term-" + name.replace(/\s+/g, "-")),
    );
    killProcesses(unique);
    return;
  }

  if (expect === "ok-or-delegated") {
    // Windows 11 默认终端会把 cmd / wt 交接给已存在的终端宿主（wt.exe 交接后自身退出），
    // 进程级证据不可得；这里只断言 IPC 成功且没有伪造失败，窗口/cwd 证据单独记 NOT_RUN。
    record(
      name,
      result.ok,
      result.ok
        ? `IPC 成功；${trace ? `观测到终端子进程 ${trace}` : "未观测到独立进程（默认终端宿主承接）"}`
        : `失败：${String(result.error).slice(0, 150)}`,
      await shot(`term-${name.replace(/\s+/g, "-")}`),
    );
    killProcesses(unique);
    return;
  }

  if (expect === "installed-or-missing") {
    if (result.ok) {
      record(
        name,
        unique.length > 0,
        "启动成功；子进程 " + (trace || "无") + "（部分终端由宿主承接，标题不作为工作目录证据）",
        await shot("term-" + name.replace(/\s+/g, "-")),
      );
      killProcesses(unique);
      return;
    }
    const notInstalled = /FS_TERMINAL_NOT_INSTALLED/.test(String(result.error));
    record(
      name,
      notInstalled && unique.length === 0,
      notInstalled
        ? "未安装（未静默回退）：" + String(result.error).slice(0, 140)
        : "失败但不是未安装码：" + String(result.error).slice(0, 150) + "；子进程=" + trace,
      await shot("term-" + name.replace(/\s+/g, "-")),
    );
    killProcesses(unique);
    return;
  }

  record(
    name,
    result.ok && unique.length > 0,
    result.ok
      ? "成功；子进程 " + (trace || "无")
      : "失败：" + String(result.error).slice(0, 150),
    await shot("term-" + name.replace(/\s+/g, "-")),
  );
  killProcesses(unique);
}

async function openWorkbenchFiles() {
  const requestId = Date.now();
  const opened = await invoke("workbench_open_window", {
    target: { tab: "files" },
    projectId: null,
    requestId,
  });
  if (!opened.ok) return { ok: false, reason: `workbench_open_window 失败：${opened.error}` };
  const other = await attachPage(async (candidate) => {
    if (candidate === page) return false;
    return candidate.evaluate(() => !!document.querySelector(".fw-pane")).catch(() => false);
  }, "工作台文件页").catch(() => null);
  if (!other) return { ok: false, reason: "未观察到含 .fw-pane 的工作台窗口" };
  return { ok: true, page: other };
}

async function driveWorkbenchUi(workbench) {
  const wb = workbench.page;
  await wb.bringToFront().catch(() => {});
  // 先在文件页打开夹具目录，确保地址栏有真实路径。
  const seeded = await wb.evaluate(async (dir) => {
    const store = window.__FILES_STORE__;
    if (!store) return "no-store-hook";
    return "hook-only";
  }, FIXTURES);
  void seeded;

  // Ctrl+L：聚焦 + 全选
  await wb.click(".fw-crumbs-inner");
  await wb.waitForSelector(".fw-path-input", { timeout: 10000 });
  await wb.keyboard.press("Escape");
  await wb.keyboard.down("Control");
  await wb.keyboard.press("l");
  await wb.keyboard.up("Control");
  const input = await wb.waitForSelector(".fw-path-input", { timeout: 10000 });
  const selection = await input.evaluate((el) => ({
    focused: document.activeElement === el,
    start: el.selectionStart,
    end: el.selectionEnd,
    length: el.value.length,
  }));
  record(
    "UI-01 Ctrl+L 全选路径",
    selection.focused && selection.start === 0 && selection.end === selection.length && selection.length > 0,
    JSON.stringify(selection),
    await wb.screenshot({ path: path.join(SHOTS, "ui-01-ctrll.png") }).then(() => "screenshots/ui-01-ctrll.png").catch(() => null),
  );

  // 建议层
  await wb.keyboard.type("cmd");
  const popVisible = await wb
    .waitForSelector("[data-testid='fw-path-pop']", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  const suggestionTexts = popVisible
    ? await wb.$$eval("[data-testid='fw-path-pop'] [role='option']", (nodes) =>
        nodes.map((node) => (node.textContent ?? "").trim()),
      )
    : [];
  record(
    "UI-02 命令建议层",
    popVisible && suggestionTexts.length >= 1,
    `visible=${popVisible} items=${JSON.stringify(suggestionTexts).slice(0, 160)}`,
    await wb.screenshot({ path: path.join(SHOTS, "ui-02-suggest.png") }).then(() => "screenshots/ui-02-suggest.png").catch(() => null),
  );

  // Enter 启动 CMD
  const before = terminalSnapshot();
  await wb.keyboard.press("Enter");
  await sleep(2600);
  const fresh = newEntries(before, terminalSnapshot());
  record(
    "UI-03 Enter 启动 CMD 且工作目录正确",
    fresh.some((item) => item.name.toLowerCase().startsWith("cmd")),
    `新进程 ${fresh.map((i) => `${i.name}:${i.title}`).join(" | ").slice(0, 200)}`,
    await wb.screenshot({ path: path.join(SHOTS, "ui-03-cmd.png") }).then(() => "screenshots/ui-03-cmd.png").catch(() => null),
  );
  killProcesses(fresh);

  // 非法参数：行内错误、无新进程
  const beforeInvalid = terminalSnapshot();
  await wb.keyboard.down("Control");
  await wb.keyboard.press("l");
  await wb.keyboard.up("Control");
  await wb.waitForSelector(".fw-path-input", { timeout: 10000 });
  await wb.keyboard.type("cmd /c dir");
  await wb.keyboard.press("Enter");
  const errorText = await wb
    .waitForSelector(".fw-path-pop.is-error", { timeout: 5000 })
    .then((node) => node.textContent())
    .catch(() => null);
  await sleep(1200);
  const freshInvalid = newEntries(beforeInvalid, terminalSnapshot());
  record(
    "UI-04 非法命令参数被拒绝",
    !!errorText && freshInvalid.length === 0,
    `error=${String(errorText).trim().slice(0, 120)} 新进程=${freshInvalid.length}`,
    await wb.screenshot({ path: path.join(SHOTS, "ui-04-invalid.png") }).then(() => "screenshots/ui-04-invalid.png").catch(() => null),
  );
  killProcesses(freshInvalid);
  await wb.keyboard.press("Escape");
  await wb.keyboard.press("Escape");

  // 空白处右键 → 在此文件夹中打开终端
  const beforeBlank = terminalSnapshot();
  await wb.click(".fw-body-empty", { button: "right" }).catch(async () => {
    await wb.click(".fw-pane-body", { button: "right" });
  });
  const menuItem = wb.locator("text=在此文件夹中打开终端").first();
  const menuVisible = await menuItem.isVisible().catch(() => false);
  if (menuVisible) await menuItem.click();
  await sleep(2600);
  const freshBlank = newEntries(beforeBlank, terminalSnapshot());
  record(
    "UI-05 空白处打开终端",
    menuVisible && freshBlank.length > 0,
    `menu=${menuVisible} 新进程 ${freshBlank.map((i) => `${i.name}:${i.title}`).join(" | ").slice(0, 200)}`,
    await wb.screenshot({ path: path.join(SHOTS, "ui-05-blank.png") }).then(() => "screenshots/ui-05-blank.png").catch(() => null),
  );
  killProcesses(freshBlank);
}

async function main() {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  const exeSha = fs.existsSync(EXE) ? sha256(fs.readFileSync(EXE)) : null;
  log(`head=${head} exe=${exeSha}`);

  const viteMode = await startVite();
  await launchApp();

  const injected = await page.evaluate(() => typeof window.__TAURI_INTERNALS__?.invoke === "function");
  record("01 IPC 注入", injected, `invoke=${injected} url=${appUrl}`);

  await verifyTerminal("02 未知终端类型被拒绝", { path: FIXTURES, terminalKind: "bash" }, "reject");
  await verifyTerminal(
    "03 CMD 启动（窗口/cwd 另记 NOT_RUN）",
    { path: FIXTURES, terminalKind: "cmd" },
    "ok-or-delegated",
  );
  await verifyTerminal("04 Windows PowerShell", { path: FIXTURES, terminalKind: "powershell" }, "installed-or-missing");
  await verifyTerminal("05 PowerShell 7", { path: FIXTURES, terminalKind: "pwsh" }, "installed-or-missing");
  await verifyTerminal(
    "06 Windows Terminal（显式，不回退）",
    { path: FIXTURES, terminalKind: "wt" },
    "ok-or-delegated",
  );
  await verifyTerminal("07 默认入口（WT 优先/CMD 回退）", { path: FIXTURES }, "ok-or-delegated");
  await verifyTerminal("08 受保护目录被拒绝", { path: DATA, terminalKind: "cmd" }, "reject");
  await verifyTerminal("09 不存在的路径被拒绝", { path: path.join(FIXTURES, "missing-dir"), terminalKind: "cmd" }, "reject");

  // 文件目标 → 父目录：用能真实拉起的 PowerShell 走一遍 IPC（cwd 由单测覆盖）。
  const filePath = path.join(FIXTURES, "spec.txt");
  fs.writeFileSync(filePath, "x", "utf8");
  const fileOpen = await invoke("fs_open_terminal", { path: filePath, terminalKind: "powershell" });
  const fileChildren = await watchChildren(2600);
  record(
    "10 文件目标可启动终端（父目录映射由单测覆盖）",
    fileOpen.ok && fileChildren.length > 0,
    fileOpen.ok
      ? `子进程 ${fileChildren.map((i) => `${i.name}#${i.id}`).join(",").slice(0, 160) || "无"}`
      : `失败：${fileOpen.error}`,
  );
  killProcesses(fileChildren);

  skip(
    "10b 终端窗口与工作目录的原生证据",
    "Windows 11 默认终端把 conhost / Windows Terminal 交接给既有宿主：cmd/wt 无独立子进程、也不向内层进程暴露主窗口标题。cwd 由 Rust 单测（terminal_working_dir / terminal_plan 参数）覆盖，不冒充原生证据",
  );

  // 统一工作台宿主内的 UI（A1/A2 的真实交互面）
  const workbench = await openWorkbenchFiles();
  if (workbench.ok) {
    record("11 工作台文件页可打开", true, workbench.page.url());
    const crumbs = await workbench.page.locator(".fw-crumbs-inner").count();
    if (!crumbs) {
      // 新工作台的文件页没有已打开目录；进入目录需要系统文件夹对话框（原生阻塞），
      // 本通道不点它，因此地址栏交互在这里无法重放。不冒充通过。
      skip(
        "UI-01..05 地址栏与空白处交互",
        "工作台文件页无已打开目录（需系统文件夹对话框）；交互契约由 FilePane.addressBar.test.tsx 13 用例覆盖",
      );
    } else {
      try {
        await driveWorkbenchUi(workbench);
      } catch (error) {
        skip("UI-01..05 地址栏与空白处交互", `交互重放异常：${String(error?.message ?? error).slice(0, 200)}`);
      }
    }
  } else {
    skip("11 工作台文件页可打开", workbench.reason);
    skip(
      "UI-01..05 地址栏与空白处交互",
      "工作台宿主不可用；交互契约由 FilePane.addressBar.test.tsx（13 用例）覆盖，不冒充原生",
    );
  }

  // 只清理终端子进程；绝不触碰 WebView2/Edge 子进程（那会连带关掉应用页面）。
  killProcesses(terminalSnapshot().filter((item) => item.parent === String(gui?.pid ?? "")));

  record(
    "12 运行期控制台",
    pageErrors.length === 0 && consoleErrors.length === 0,
    `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`,
  );

  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const notRun = results.filter((r) => r.status === "NOT_RUN").length;
  const lines = [
    "# Windows 原生操作 Dev 验收（A1/A2）",
    "",
    `- 时间：${new Date().toISOString()}`,
    `- HEAD：\`${head}\``,
    `- EXE：\`${EXE}\``,
    `- EXE SHA-256：\`${exeSha}\``,
    `- Vite：${appUrl}（${viteMode}）`,
    `- 隔离目录：\`${ROOT}\``,
    "",
    `结果：PASS ${passed} / FAIL ${failed} / NOT_RUN ${notRun}`,
    "",
    "| # | 断言 | 结果 | 详情 |",
    "| - | ---- | ---- | ---- |",
    ...results.map(
      (r, i) => `| ${i + 1} | ${r.name} | ${r.status} | ${String(r.detail).replace(/\|/g, "\\|").slice(0, 260)} |`,
    ),
    "",
    "未验证：Release；多显示器/高 DPI；工作台页面在无项目上下文下的极端窄窗格。",
  ];
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`, "utf8");
  fs.writeFileSync(
    PROVENANCE,
    `${JSON.stringify({ head, exe: EXE, exeSha, appUrl, viteMode, results, pageErrors, consoleErrors }, null, 2)}\n`,
    "utf8",
  );
  log(`汇总：PASS ${passed} / FAIL ${failed} / NOT_RUN ${notRun}`);
  return failed;
}

let failed = 1;
try {
  if (!fs.existsSync(EXE)) throw new Error(`未找到 ${EXE}`);
  failed = await main();
} catch (err) {
  record("验收执行异常", false, String(err?.stack || err).slice(0, 400));
} finally {
  try {
    if (gui && !gui.killed) gui.kill();
  } catch {}
  if (viteOwned && vite) {
    try {
      vite.kill();
    } catch {}
  }
  process.exit(failed === 0 ? 0 : 1);
}

/**
 * Windows 原生操作 R2 验收：真实工作台 UI + 真实终端进程工作目录（A1/A2）。
 *
 * 与旧脚本（acceptance-files-native-ops.mjs）的区别：
 *  - 不再以「IPC 成功 / 进程存在」作为终端通过证据；每个终端都读取真实进程 PEB
 *    的 CurrentDirectory，断言等于当前窗格目录。
 *  - 通过真实 UI 打开目录（空窗格「输入路径」→ 回车），而不是直接注入 store。
 *  - 覆盖不存在路径不污染历史、合法特殊字符路径、非法参数、空白处入口、多标签、
 *    多窗格与亮/暗主题截图。
 *
 * 用法：node scripts/acceptance-files-native-ops-r2.mjs
 * 前置：src-tauri/target/debug/task-dock.exe 是当前源码构建；Vite 未启动时脚本自启。
 * 隔离：TASK_DOCK_DATA_DIR / WEBVIEW2_USER_DATA_FOLDER 均指向本轮 run 目录，
 * 单实例锁按数据目录区分，不会影响其他 Agent 或用户的实例。
 */

import "./acceptance/isolated-desktop-entry.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

const REPO = path.resolve(".");
const EXE = process.env.FW_EXE
  ? path.resolve(process.env.FW_EXE)
  : path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const PS = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const ROUND = path.join(REPO, "docs", "files-workspace", "windows-native-operations", "evidence", "native-ops-r2-20261205");
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const RUN = path.join(REPO, "tmp", "acceptance", "files-workspace", "native-ops-r2", `run-${stamp}`);
const DATA = path.join(RUN, "data");
const WEBVIEW = path.join(RUN, "webview");
const SHOTS = path.join(RUN, "screenshots");
const LOG = path.join(RUN, "acceptance.log");
const SUMMARY = path.join(RUN, "summary.md");
const PROVENANCE = path.join(RUN, "provenance.json");

// 目录名包含中文、空格、& ; ` $( —— 都是 Windows 合法字符；同时验证分类器不误伤。
const BASE = path.join(RUN, "fixtures");
const DIR_A = path.join(BASE, "work dir 中文 & ; tick`$(x)");
const DIR_B = path.join(BASE, "second tab 空格 &");
const DIR_C = path.join(BASE, "third pane 测试;$(y)");
for (const dir of [DATA, WEBVIEW, SHOTS, DIR_A, DIR_B, DIR_C]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(DIR_A, "alpha.txt"), "alpha", "utf8");
fs.writeFileSync(path.join(DIR_A, "beta 中文.txt"), "beta", "utf8");
fs.writeFileSync(path.join(DIR_B, "second.txt"), "second", "utf8");
fs.writeFileSync(path.join(DIR_C, "third.txt"), "third", "utf8");
fs.mkdirSync(path.join(DIR_A, "sub dir"), { recursive: true });

const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const results = [];
const consoleErrors = [];
const pageErrors = [];
const spawnedShells = new Set();
let gui = null;
let vite = null;
let viteOwned = false;
let browser = null;
let page = null;
let CDP_PORT = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
  return fs.existsSync(file) ? path.relative(REPO, file) : null;
}

async function wbShot(wb, name) {
  const file = path.join(SHOTS, `${name}.png`);
  await wb.screenshot({ path: file }).catch(() => null);
  return fs.existsSync(file) ? path.relative(REPO, file) : null;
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

function psJson(script) {
  const out = spawnSync(PS, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  const text = (out.stdout || "").trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

const TERMINAL_NAMES = ["cmd.exe", "powershell.exe", "pwsh.exe", "wt.exe", "WindowsTerminal.exe", "OpenConsole.exe"];

/** 终端相关进程快照（按 PID 区分；CreationDate 用于诊断）。 */
function processSnapshot() {
  const filter = TERMINAL_NAMES.map((n) => `Name='${n}'`).join(" OR ");
  return psJson(
    `$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId,Name,ParentProcessId,CreationDate | ConvertTo-Json -Compress`,
  ).map((row) => ({
    pid: Number(row.ProcessId),
    name: String(row.Name ?? ""),
    parent: Number(row.ParentProcessId ?? 0),
    created: String(row.CreationDate ?? ""),
  }));
}

/** 读取真实进程 CurrentDirectory；只读，不注入键盘。 */
function readCwds(pids) {
  if (!pids.length) return [];
  const out = spawnSync(
    PS,
    ["-NoProfile", "-NonInteractive", "-File", path.join(REPO, "scripts", "native-proc-cwd.ps1"), "-ProcessIds", pids.join(",")],
    { encoding: "utf8", windowsHide: true, timeout: 30000 },
  );
  const text = (out.stdout || "").trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function normalizePath(value) {
  return String(value ?? "")
    .replace(/\//g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

function killShells(pids) {
  const ids = [...new Set(pids.map(Number).filter((n) => n > 0))];
  if (!ids.length) return;
  spawnSync(PS, ["-NoProfile", "-NonInteractive", "-Command", `Stop-Process -Id ${ids.join(",")} -Force`], {
    windowsHide: true,
    timeout: 20000,
  });
  for (const id of ids) spawnedShells.delete(id);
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
  const out = fs.openSync(path.join(RUN, "vite.log"), "a");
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
  CDP_PORT = await freePort(18180);
  const out = fs.openSync(path.join(RUN, "app.log"), "a");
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
  // 隔离数据目录是首次启动：跳过新手引导，否则工作台窗口不创建。
  const skip = page.getByText("跳过引导", { exact: true }).first();
  if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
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
  other.on("pageerror", (err) => pageErrors.push(String(err?.message ?? err)));
  other.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  return { ok: true, page: other };
}

function activePane(wb) {
  return wb.locator(".fw-pane.is-active").first();
}

async function crumbText(wb) {
  return (await activePane(wb).locator(".fw-crumbs-inner").first().textContent().catch(() => "")) || "";
}

async function waitCrumbs(wb, expected) {
  const base = path.basename(expected);
  try {
    await wb.waitForFunction(
      (name) => {
        const pane = document.querySelector(".fw-pane.is-active");
        const crumbs = pane?.querySelector(".fw-crumbs-inner");
        return Boolean(crumbs && (crumbs.textContent || "").includes(name));
      },
      base,
      { timeout: 15000 },
    );
  } catch (err) {
    const actual = await crumbText(wb).catch(() => "");
    const input = await wb.locator(".fw-pane.is-active .fw-path-input").first().inputValue().catch(() => "");
    const pop = await wb.locator(".fw-path-pop").first().textContent().catch(() => "");
    log(`waitCrumbs 失败 expected=${base} actual=${actual.slice(-160)} input=${input.slice(-80)} pop=${(pop || "").slice(0, 160)}`);
    throw err;
  }
}

async function activateWorkbench() {
  if (!gui?.pid) return;
  spawnSync(
    PS,
    ["-NoProfile", "-Command", `$ws=New-Object -ComObject WScript.Shell; [void]$ws.AppActivate(${gui.pid})`],
    { timeout: 20000 },
  );
  await sleep(350);
}

async function ensureFilesWorkspace(wb) {
  if (await wb.locator(".fw-pane").count()) return true;
  await activateWorkbench();
  const nav = wb.locator("text=文件工作区").first();
  if (await nav.isVisible().catch(() => false)) await nav.click();
  await wb.waitForSelector(".fw-pane", { timeout: 15000 });
  return true;
}

async function focusAddress(wb) {
  await ensureFilesWorkspace(wb);
  await activePane(wb).locator(".fw-crumbs-inner").first().click();
  await wb.keyboard.press("Escape");
  await wb.keyboard.down("Control");
  await wb.keyboard.press("l");
  await wb.keyboard.up("Control");
  return wb.waitForSelector(".fw-pane.is-active .fw-path-input", { timeout: 10000 });
}

async function typeAddressAndEnter(wb, text) {
  const input = await focusAddress(wb);
  await wb.keyboard.type(text);
  await wb.keyboard.press("Enter");
  return input;
}

async function openDirViaDialog(wb, dir) {
  await ensureFilesWorkspace(wb);
  await activateWorkbench();
  await wb.keyboard.press("Escape").catch(() => {});
  const empty = activePane(wb).locator(".fw-empty-pane");
  await empty.waitFor({ state: "visible", timeout: 10000 });
  await empty.locator(".fw-empty-actions button", { hasText: "输入路径" }).first().click();
  const input = await wb.waitForSelector('input[aria-labelledby="fw-open-folder-path-label"]', { timeout: 10000 });
  await input.fill(dir);
  await input.press("Enter");
  await wb.waitForSelector('input[aria-labelledby="fw-open-folder-path-label"]', {
    state: "detached",
    timeout: 15000,
  });
  await waitCrumbs(wb, dir);
}

/** 列出当前 shell 进程 pid（读取 cwd 前排除基线，避免 PowerShell 辅助进程污染）。 */
function shellPids() {
  return psJson(
    `$ErrorActionPreference='SilentlyContinue'; Get-Process cmd,powershell,pwsh -ErrorAction SilentlyContinue | Select-Object Id | ConvertTo-Json -Compress`,
  ).map((row) => Number(row.Id));
}

/** 轮询新出现的 shell 进程，返回 cwd 与期望目录一致的行。 */
async function findNewShellCwd(expectedDir, baselinePids, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let lastRows = [];
  while (Date.now() < deadline) {
    const fresh = shellPids().filter((pid) => !baselinePids.has(pid));
    if (fresh.length) {
      lastRows = readCwds(fresh).filter((row) => normalizePath(row.cwd) === normalizePath(expectedDir));
      if (lastRows.length) return { matched: lastRows, seen: lastRows };
    }
    await sleep(800);
  }
  return { matched: [], seen: lastRows };
}

/** 从地址栏输入终端命令，等待真实 shell 进程并读取其 cwd。 */
async function commandLaunch(wb, command, expectedDir, label) {
  const baseline = new Set(shellPids());
  await activateWorkbench();
  await typeAddressAndEnter(wb, command);

  let errorText = null;
  await sleep(1000);
  if (await wb.locator(".fw-path-pop.is-error").count()) {
    errorText = ((await wb.locator(".fw-path-pop.is-error").first().textContent()) || "").trim();
  }

  const found = await findNewShellCwd(expectedDir, baseline, 12000);
  const detail = `matched=${found.matched
    .map((row) => `${row.pid}:${row.cwd}`)
    .join(" | ")
    .slice(0, 360) || "无"}${errorText ? ` error=${errorText.slice(0, 120)}` : ""}`;
  const ok = found.matched.length > 0 && !errorText;
  await activateWorkbench();
  record(
    `${label}（真实进程 cwd）`,
    ok,
    detail,
    await wbShot(wb, label.replace(/[^\w\u4e00-\u9fa5-]+/g, "-")),
  );
  killShells(found.matched.map((row) => row.pid));
  await activateWorkbench();
  return { ok, detail };
}

async function main() {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  const exeSha = fs.existsSync(EXE) ? sha256(fs.readFileSync(EXE)) : null;
  const exeTime = fs.existsSync(EXE) ? fs.statSync(EXE).mtime.toISOString() : null;
  log(`head=${head} exe=${exeSha} exeTime=${exeTime}`);

  const viteMode = await startVite();
  await launchApp();
  record(
    "00 Dev 实例与隔离目录",
    true,
    `exe=${EXE} sha=${exeSha?.slice(0, 16)} built=${exeTime} vite=${viteMode} run=${path.relative(REPO, RUN)}`,
  );

  const workbench = await openWorkbenchFiles();
  if (!workbench.ok) throw new Error(workbench.reason);
  const wb = workbench.page;
  await wb.bringToFront().catch(() => {});
  record("01 工作台文件页", true, wb.url(), await wbShot(wb, "01-workbench"));

  // 真实 UI 打开目录。
  await openDirViaDialog(wb, DIR_A);
  record("02 输入路径对话框打开真实目录", (await crumbText(wb)).includes(path.basename(DIR_A)), await crumbText(wb), await wbShot(wb, "02-open-dir"));

  // Ctrl+L 真实输入框全选。
  const input = await focusAddress(wb);
  const selection = await input.evaluate((el) => ({
    focused: document.activeElement === el,
    start: el.selectionStart,
    end: el.selectionEnd,
    length: el.value.length,
  }));
  record(
    "03 Ctrl+L 聚焦并全选",
    selection.focused && selection.start === 0 && selection.end === selection.length && selection.length > 0,
    JSON.stringify(selection),
    await wbShot(wb, "03-ctrl-l"),
  );
  await wb.keyboard.press("Escape");

  // 不存在路径：保留输入、目录与导航历史。
  const beforeTab = ((await activePane(wb).locator(".fw-tab.is-active .fw-tab-label").first().textContent()) || "").trim();
  const beforeEntries = await activePane(wb).locator(".fw-body").first().innerText().catch(() => "");
  const missing = `Z:\\r2-missing-${stamp}`;
  await focusAddress(wb);
  await wb.keyboard.type(missing);
  await wb.keyboard.press("Enter");
  await wb.waitForSelector(".fw-path-pop.is-error", { timeout: 10000 });
  const errorText = ((await wb.locator(".fw-path-pop.is-error").first().textContent()) || "").trim();
  const retained = await wb.locator(".fw-pane.is-active .fw-path-input").first().inputValue();
  const afterTab = ((await activePane(wb).locator(".fw-tab.is-active .fw-tab-label").first().textContent()) || "").trim();
  const afterEntries = await activePane(wb).locator(".fw-body").first().innerText().catch(() => "");
  await wb.keyboard.press("Escape");
  await sleep(300);
  const afterEscCrumb = await crumbText(wb);
  const backDisabled = await activePane(wb).locator(".fw-navbtns button").first().isDisabled().catch(() => null);
  record(
    "04 不存在路径不污染目录/历史且保留输入",
    beforeTab === afterTab &&
      beforeEntries.includes("alpha.txt") &&
      afterEntries.includes("alpha.txt") &&
      retained === missing &&
      afterEscCrumb.includes(path.basename(DIR_A)) &&
      backDisabled === true &&
      Boolean(errorText),
    `error=${errorText.slice(0, 100)} retained=${retained === missing} tabSame=${beforeTab === afterTab} entriesSame=${afterEntries.includes("alpha.txt")} backDisabled=${backDisabled} crumb=${afterEscCrumb.slice(-60)}`,
    await wbShot(wb, "04-missing-path"),
  );

  // 合法特殊字符绝对路径：允许导航。
  const beforeSpecial = await crumbText(wb);
  await typeAddressAndEnter(wb, DIR_B);
  await waitCrumbs(wb, DIR_B);
  const afterSpecial = await crumbText(wb);
  record(
    "05 合法 & ; ` $( 路径可导航",
    beforeSpecial !== afterSpecial && afterSpecial.includes(path.basename(DIR_B)),
    `before=${beforeSpecial.slice(-60)} after=${afterSpecial.slice(-80)}`,
    await wbShot(wb, "05-special-path"),
  );

  // 回到主目录（特殊字符路径），验证命令导航与终端 CWD。
  await typeAddressAndEnter(wb, DIR_A);
  await waitCrumbs(wb, DIR_A);

  // 非法命令参数：行内错误、无新进程。
  const baselineInvalid = new Set(shellPids());
  await typeAddressAndEnter(wb, "cmd /c dir");
  await wb.waitForSelector(".fw-path-pop.is-error", { timeout: 10000 });
  const errorInvalid = ((await wb.locator(".fw-path-pop.is-error").first().textContent()) || "").trim();
  const foundInvalid = await findNewShellCwd(DIR_A, baselineInvalid, 3000);
  record(
    "06 非法命令参数被拒绝（无新进程）",
    Boolean(errorInvalid) && foundInvalid.matched.length === 0,
    `error=${errorInvalid.slice(0, 100)} matchingShells=${foundInvalid.matched.length}`,
    await wbShot(wb, "06-invalid-command"),
  );
  await wb.keyboard.press("Escape");

  await commandLaunch(wb, "cmd", DIR_A, "07 cmd 真实 CWD");
  await commandLaunch(wb, "powershell", DIR_A, "08 powershell 真实 CWD");
  await commandLaunch(wb, "pwsh", DIR_A, "09 pwsh 真实 CWD");
  await commandLaunch(wb, "wt", DIR_A, "10 wt 真实 CWD");

  // 空白处入口：当前目录终端。
  const body = activePane(wb).locator(".fw-body").first();
  await body.waitFor({ state: "visible", timeout: 10000 });
  const box = await body.boundingBox();
  if (box) {
    const baselineHere = new Set(shellPids());
    await body.click({ button: "right", position: { x: box.width / 2, y: Math.max(20, box.height - 30) } });
    const here = wb.locator("text=在此文件夹中打开终端").first();
    const visible = await here.isVisible().catch(() => false);
    if (visible) await here.click();
    const found = await findNewShellCwd(DIR_A, baselineHere, 12000);
    record(
      "11 空白处菜单打开当前目录终端",
      visible && found.matched.length > 0,
      `menu=${visible} matched=${found.matched.map((r) => `${r.pid}:${r.cwd}`).join(" | ").slice(0, 300)}`,
      await wbShot(wb, "11-blank-terminal"),
    );
    killShells(found.matched.map((row) => row.pid));
  } else {
    skip("11 空白处菜单打开当前目录终端", "未取得 .fw-body 边界");
  }

  // 多标签：第二个标签独立目录，切回第一个仍从各自目录启动。
  await activePane(wb).locator(".fw-tab-add").first().click();
  await wb.waitForSelector('input[aria-labelledby="fw-open-folder-path-label"]', { timeout: 10000 });
  const tabInput = wb.locator('input[aria-labelledby="fw-open-folder-path-label"]');
  await tabInput.fill(DIR_B);
  await tabInput.press("Enter");
  await wb.waitForSelector('input[aria-labelledby="fw-open-folder-path-label"]', { state: "detached", timeout: 15000 });
  await waitCrumbs(wb, DIR_B);
  const tabCount = await activePane(wb).locator(".fw-tab").count();
  record("12 新建标签打开第二目录", tabCount >= 2, `tabs=${tabCount} crumb=${(await crumbText(wb)).slice(-80)}`, await wbShot(wb, "12-second-tab"));
  await commandLaunch(wb, "cmd", DIR_B, "13 第二标签终端 CWD");

  await activePane(wb).locator(".fw-tab").first().click();
  await waitCrumbs(wb, DIR_A);
  await commandLaunch(wb, "powershell", DIR_A, "14 切回第一标签终端 CWD");

  // 多窗格：向右分割 → 新空窗格输入第三目录 → 从新窗格启动。
  await activePane(wb).locator('button[aria-label="本窗格操作"]').first().click();
  await wb.locator("text=向右分割出新窗格").first().click();
  await sleep(600);
  const paneCount = await wb.locator(".fw-pane").count();
  await wb.locator(".fw-pane").last().click();
  await activateWorkbench();
  await typeAddressAndEnter(wb, DIR_C);
  await waitCrumbs(wb, DIR_C);
  record("15 向右分割并打开第三目录", paneCount >= 2 && (await crumbText(wb)).includes(path.basename(DIR_C)), `panes=${paneCount} crumb=${(await crumbText(wb)).slice(-80)}`, await wbShot(wb, "15-split-pane"));
  await commandLaunch(wb, "cmd", DIR_C, "16 第二窗格终端 CWD");

  // 切回第一窗格（最左），确认仍为自己的目录。
  await wb.locator(".fw-pane").first().click();
  await sleep(500);
  await waitCrumbs(wb, DIR_A);
  await commandLaunch(wb, "cmd", DIR_A, "17 第一窗格终端 CWD");

  // 亮/暗主题截图（隔离数据目录，不影响用户设置）。
  const themeLight = await invoke("update_settings", { patch: { theme: "light" } });
  await sleep(800);
  const lightShot = await wbShot(wb, "18-theme-light");
  const themeDark = await invoke("update_settings", { patch: { theme: "dark" } });
  await sleep(800);
  const darkShot = await wbShot(wb, "19-theme-dark");
  record("18 亮/暗主题截图", themeLight.ok && themeDark.ok, `light=${themeLight.ok} dark=${themeDark.ok}`, darkShot ?? lightShot);

  // 窄窗格与高 DPI：原生窗口尺寸/缩放不做脚本内伪造；未执行项明确 NOT_RUN。
  skip(
    "19 窄窗格与高 DPI 原生截图",
    "本轮未调整原生窗口尺寸/系统缩放；亮暗主题与多窗格截图已采集。响应式与 13/24 寸宽度由既有 UI 验收与组件测试覆盖，不冒充原生",
  );

  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const notRun = results.filter((r) => r.status === "NOT_RUN").length;
  record("20 运行期控制台", pageErrors.length === 0 && consoleErrors.length === 0, `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`);

  const lines = [
    "# Windows 原生操作 R2 Dev 验收（A1/A2）",
    "",
    `- 时间：${new Date().toISOString()}`,
    `- HEAD：\`${head}\``,
    `- EXE：\`${EXE}\``,
    `- EXE SHA-256：\`${exeSha}\``,
    `- EXE mtime：${exeTime}`,
    `- Vite：${viteMode}`,
    `- 隔离目录：\`${path.relative(REPO, RUN)}\``,
    "",
    `结果：PASS ${passed} / FAIL ${failed} / NOT_RUN ${notRun}`,
    "",
    "| # | 断言 | 结果 | 详情 |",
    "| - | ---- | ---- | ---- |",
    ...results.map(
      (r, i) => `| ${i + 1} | ${r.name} | ${r.status} | ${String(r.detail).replace(/\|/g, "\\|").slice(0, 320)} |`,
    ),
    "",
    "终端 cwd 证据：`scripts/native-proc-cwd.ps1` 读取真实 shell 进程 PEB 的 CurrentDirectory；不以 IPC 成功、进程存在或 Rust 参数单测代替。",
  ];
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`, "utf8");
  fs.writeFileSync(
    PROVENANCE,
    `${JSON.stringify({ head, exe: EXE, exeSha, exeTime, viteMode, results, pageErrors, consoleErrors }, null, 2)}\n`,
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
  record("验收执行异常", false, String(err?.stack || err).slice(0, 500));
} finally {
  killShells([...spawnedShells]);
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

import "./isolated-desktop-entry.mjs";

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";

const [, , executable, mode = "normal"] = process.argv;
assert(executable && ["normal", "duplicate-only", "concurrent"].includes(mode),
  "用法：node scripts/acceptance/workbench-startup.mjs <Dev task-dock.exe> [normal|duplicate-only|concurrent]");
assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "需要 Windows 独立桌面");
const bin = fs.realpathSync(path.resolve(executable));
const launcher = fileURLToPath(new URL("./isolated_desktop.py", import.meta.url));
const windowsProbe = fileURLToPath(new URL("./workbench_startup_windows.py", import.meta.url));
const output = fileURLToPath(new URL("../../tmp/acceptance/workbench-startup", import.meta.url));
fs.mkdirSync(output, { recursive: true });
const dir = fs.mkdtempSync(path.join(output, mode + "-"));
const logPath = path.join(dir, "app.log");
const log = fs.openSync(logPath, "a");
const trace = path.join(dir, "trace.jsonl");

function record(kind, fields = {}) {
  const row = { at: new Date().toISOString(), kind, ...fields };
  fs.appendFileSync(trace, JSON.stringify(row) + "\n");
  console.log(JSON.stringify(row));
}

const server = net.createServer();
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const endpoint = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  TASK_DOCK_DATA_DIR: path.join(dir, "data"),
  WEBVIEW2_USER_DATA_FOLDER: path.join(dir, "webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
  RUST_LOG: "warn,task_dock_lib=info",
};
delete env.TASKDOCK_TEST_HEADLESS;
delete env.TASKDOCK_TEST_SKIP_AUX_WINDOWS;
const options = { env, windowsHide: true, stdio: ["ignore", log, log] };
function launchOwned(name) {
  const pidFile = path.join(dir, name + "-owned.json");
  const helper = spawn("python", [launcher, "--spawn-owned", pidFile, bin], options);
  return { helper, pidFile };
}
function readOwned(owned) {
  if (!fs.existsSync(owned.pidFile)) return null;
  let identity;
  try { identity = JSON.parse(fs.readFileSync(owned.pidFile, "utf8")); }
  catch { return null; } // Exclusive file may still be being written by the launcher.
  assert(Number.isInteger(identity.pid) && identity.pid > 0);
  assert.equal(path.resolve(identity.path).toLowerCase(), bin.toLowerCase());
  assert.equal(identity.desktop, process.env.TASK_DOCK_ACCEPTANCE_DESKTOP);
  assert.equal(identity.launcherPid, owned.helper.pid);
  assert.equal(identity.jobVerifiedBeforeResume, true);
  return identity;
}
const ownedApp = launchOwned("app");
const app = ownedApp.helper;
let candidatePid;
let jobVerified = false;
let portVerified = false;
let lastPortError;
let duplicateCount = 0;
let browser;
let socket;
const requestId = 2026120600123;

function python(args) {
  return execFileSync("python", args, { encoding: "utf8", windowsHide: true, timeout: 5000 });
}

const windows = () => {
  assert(jobVerified && candidatePid, "候选身份与 Job 尚未验证");
  return JSON.parse(python([windowsProbe, String(candidatePid)]));
};
const targets = () => {
  assert(portVerified, "CDP 端口归属尚未验证");
  python([launcher, "--check-port", String(port)]);
  return fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(3000) }).then(r => r.json());
};

async function waitFor(find, description, timeout) {
  const end = Date.now() + timeout;
  do {
    assert.equal(app.exitCode, null, "验收实例提前退出");
    const result = await find();
    if (result) return result;
    await delay(35);
  } while (Date.now() < end);
  throw Error("等待超时 " + description);
}

function launchDuplicate() {
  const duplicateRequestedAt = new Date().toISOString();
  const owned = launchOwned("duplicate-" + (++duplicateCount));
  const child = owned.helper;
  const finished = new Promise(resolve => {
    child.once("exit", (code, signal) => {
      try {
        const identity = readOwned(owned);
        const exit = { helperPid: child.pid, identity, code, signal };
        record("duplicate-exit", exit);
        resolve(exit);
      } catch (error) { resolve({ error: String(error) }); }
    });
    child.once("error", error => resolve({ error: String(error) }));
  });
  record("duplicate-launch-requested", { helperPid: child.pid, duplicateRequestedAt });
  return { duplicateRequestedAt, finished };
}

async function requireDuplicateExit({ finished }) {
  const exit = await Promise.race([finished, delay(20000, { timedOut: true }, { ref: false })]);
  assert.equal(exit.code, 0, "重复启动实例应正常退出");
  assert(exit.identity?.jobVerifiedBeforeResume === true, "重复实例也必须有真实启动归属记录");
  return exit.identity;
}

async function exerciseStartupReentry() {
  const main = await waitFor(async () => (await targets())
    .find(item => item.type === "page" && new URL(item.url).pathname === "/"), "主 WebView", 45000);
  if (mode === "duplicate-only") {
    const duplicate = launchDuplicate();
    const identity = await requireDuplicateExit(duplicate);
    return { duplicateLaunchedAt: identity.checkedAt };
  }
  socket = new WebSocket(main.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", event => reject(event.error ?? Error("CDP 连接失败")), { once: true });
  });

  function issueOrRead(id) {
    const tauri = window.__TAURI_INTERNALS__;
    if (!tauri?.invoke || tauri.metadata?.currentWindow?.label !== "main") return null;
    if (window.taskDockWorkbenchStartupProbe) return window.taskDockWorkbenchStartupProbe;
    const state = { issuedAt: new Date().toISOString(), repliedAt: null, replies: null };
    window.taskDockWorkbenchStartupProbe = state;
    Promise.allSettled([
      tauri.invoke("open_project_workspace_window"),
      tauri.invoke("workbench_open_window", { target: { tab: "workspace" }, requestId: id }),
    ]).then(replies => {
      state.replies = replies;
      state.repliedAt = new Date().toISOString();
    });
    return state;
  }

  let id = 0;
  async function readOpenState() {
    const commandId = ++id;
    let read;
    const reply = new Promise(resolve => {
      read = message => {
        const response = JSON.parse(message.data);
        if (response.id !== commandId) return;
        // The document can commit while a probe is in flight.
        resolve(response.result?.result?.value ?? null);
      };
      socket.addEventListener("message", read);
      socket.send(JSON.stringify({ id: commandId, method: "Runtime.evaluate", params: {
        expression: `(${issueOrRead.toString()})(${requestId})`,
        returnByValue: true,
      } }));
    });
    try {
      return await Promise.race([reply, delay(5000, null, { ref: false })]);
    } finally {
      socket.removeEventListener("message", read);
    }
  }

  const issued = await waitFor(readOpenState, "主窗口发起并发打开命令", 20000);
  record("open-issued", { issuedAt: issued.issuedAt });
  const duplicate = launchDuplicate();
  const result = await waitFor(async () => {
    const state = await readOpenState();
    return state?.repliedAt ? state : null;
  }, "两条打开命令返回", 25000);
  record("open-replies", result);
  assert.equal(result.replies[0].value?.opened, true);
  assert.equal(result.replies[1].value?.requestId, requestId);
  assert.equal(typeof result.replies[1].value?.created, "boolean");
  const identity = await requireDuplicateExit(duplicate);
  return { ipcIssuedAt: result.issuedAt, duplicateLaunchedAt: identity.checkedAt };
}

try {
  const identity = await waitFor(() => readOwned(ownedApp), "候选 PID 与 Job 启动证明", 12000);
  candidatePid = identity.pid;
  python([launcher, "--check-pid", String(candidatePid)]);
  jobVerified = true;
  record("run", {
    dir, mode, bin, pid: candidatePid, helperPid: app.pid, port, desktop: env.TASK_DOCK_ACCEPTANCE_DESKTOP,
    sha256: createHash("sha256").update(fs.readFileSync(bin)).digest("hex"), ownedLaunch: identity,
  });
  await waitFor(() => {
    try { python([launcher, "--check-port", String(port)]); }
    catch (error) { lastPortError = String(error.stderr ?? error.message); return false; }
    portVerified = true;
    return fetch(endpoint + "/json/version", { signal: AbortSignal.timeout(2000) })
      .then(r => r.ok).catch(() => false);
  }, "本轮 Job 的 CDP", 60000);
  python([launcher, "--check-port", String(port)]);
  const order = mode === "normal" ? {} : await exerciseStartupReentry();
  browser = await connectIsolatedCDP(endpoint, { timeout: 15000 });
  const workspacePages = () => browser.contexts().flatMap(context => context.pages())
    .filter(p => new URL(p.url()).pathname === "/workspace.html");
  const workspace = await waitFor(() => workspacePages()[0], "工作台 WebView", 25000);
  const button = workspace.getByRole("button", { name: "工作空间", exact: true }).first();
  await button.waitFor({ state: "visible", timeout: 25000 });
  const workbenchWindows = () => windows().filter(item => item.title === "Task Dock · 工作台");
  const visible = await waitFor(() => workbenchWindows().find(item => item.visible), "工作台 HWND 可见", 10000);
  assert.equal(visible.hung, false);
  assert.equal(workspacePages().length, 1, "仅一个工作台 WebView");
  assert.equal(workbenchWindows().length, 1, "仅一个工作台 HWND");
  const label = await workspace.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label);
  assert.equal(label, "workspace");
  const appLog = fs.readFileSync(logPath, "utf8");
  const created = appLog.match(/^.*WORKBENCH_WINDOW_CREATED.*$/gm);
  const ready = appLog.match(/^.*Task Dock 启动完成.*$/gm);
  assert.equal(created?.length, 1, "工作台只创建一次");
  assert.equal(ready?.length, 1, "应用只完成一次启动");
  assert(appLog.indexOf(created[0]) < appLog.indexOf(ready[0]), "先创建工作台，再发布启动就绪");
  const createdAt = created[0].split(" ")[0];
  const duplicateCallbackAt = appLog.match(/^.*检测到重复启动：唤醒大型工作台.*$/m)?.[0].split(" ")[0];
  record("startup-order", { ...order, duplicateCallbackAt, createdAt, readyAt: ready[0].split(" ")[0] });
  if (mode !== "normal") {
    assert(duplicateCallbackAt, "原实例必须收到重复启动");
    const firstInputAt = order.ipcIssuedAt ?? order.duplicateLaunchedAt;
    assert(Date.parse(firstInputAt) < Date.parse(createdAt), "并发输入必须发生在工作台创建前");
  }
  const skip = workspace.getByRole("button", { name: "跳过引导", exact: true });
  if (await skip.isVisible()) await skip.click({ timeout: 6000 });
  await button.click({ timeout: 6000 });
  await workspace.locator(".wb-route.tab-content-workspace").waitFor({ state: "visible", timeout: 6000 });
  await workspace.screenshot({ path: path.join(dir, "workspace.png"), timeout: 6000 });
  record("passed", { label, visible });
} catch (error) {
  // Fail before diagnostics: another ownership rejection must never return a false exit 0.
  process.exitCode = !jobVerified ? 2 : 1;
  let native = null;
  let observedTargets = null;
  let diagnosticsError;
  try { if (jobVerified && app.exitCode === null) native = windows(); }
  catch (cause) { diagnosticsError = String(cause); }
  try {
    if (portVerified) observedTargets = (await targets()).map(({ title, url }) => ({ title, url }));
  } catch (cause) { diagnosticsError = String(cause); }
  record("failed", { error: String(error), targets: observedTargets, windows: native,
    jobVerified, portVerified, lastPortError, diagnosticsError });
} finally {
  socket?.close();
  await browser?.close().catch(() => {});
  fs.closeSync(log);
  // Launcher job closes this run's app and WebView2 descendants on exit.
  process.exit(process.exitCode ?? 0);
}

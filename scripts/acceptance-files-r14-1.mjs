/** * 文件工作区预览 Dev 桌面验收（真实 WebView2 + CDP；R14.2.1 收敛后含多窗格与窗口尺寸）。 * * 用法：node scripts/acceptance-files-r14-1.mjs [--keep] *       FW_ROUND=round14-2-1 node scripts/acceptance-files-r14-1.mjs（证据目录） *       FW_EXE=<release 或已安装的 task-dock.exe> node scripts/acceptance-files-r14-1.mjs * * 前置：dev 模式要求 `src-tauri/target/debug/task-dock.exe` 可用，Vite 1420 复用（未运行时由本脚本启动并只关闭自启进程）； *       设置 `FW_EXE` 后进入 release 模式：使用生产 `dist/`，不依赖 Vite，验收候选包/已安装副本。 * * 覆盖： *  1) 工作区就绪：夹具列全 *  2) 检查器读取文本（版本 V1） *  3) 外部改写同路径文件（size 变化）→ 工具栏刷新 → 预览显示 V2 *  4) 音频预览在页面切走后释放（元素消失 + 未激活占位），切回恢复 *  5) 页面切走期间外部改写 → 切回自动重列，预览显示 V3（无需手动刷新） *  6) 预览弹窗与检查器互斥：同一时刻只有一个音频实例 *  7) 检查器拖拽改变宽度并持久化 *  8) 运行期 pageerror / console.error 为空 *  9) R14.2.1：单窗格内联 / 720px 上限、双窗格活动切换、四宫格活动切换、窄窗格浮层、窗口尺寸变化 * * 不做：系统 DPI/多显示器、真实滚动帧率、生产构建（保持 ENVIRONMENT BLOCKED 口径）。 */ import { spawn, spawnSync } from "node:child_process";
import "./acceptance/isolated-desktop-entry.mjs";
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
  process.env.FW_ROUND || "round14-1",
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
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(WEBVIEW, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FIXTURES, { recursive: true });
/** 运行开始时的 HEAD；与结束时对比可发现「验收期间并行 Agent 又提交」。 */
const HEAD_AT_START = (() => {
  const res = gitRun(["rev-parse", "HEAD"]);
  return res.ok ? res.buffer.toString("utf8").trim() : null;
})();
const results = [];
let gui = null;
let vite = null;
let viteOwned = false;
let browser = null;
let page = null;
let CDP_PORT = 0;
/** 实际吸附到的应用页面地址（Vite 的真实端口，而非配置臆测值）。 */
let viteActualUrl = null;
// Vite 在 Windows 上可能只监听 IPv6 localhost（::1），端口探测与页面 URL 判定都要覆盖双栈。
const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const APP_PORTS = new Set([1420, VITE_PORT]);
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

// ── P3-02：来源指纹（Git HEAD / 工作区脏状态 / 差异 SHA256 / 二进制 SHA256 / Vite 地址 / 时间 / 结果）
// 原则：只记录真实取到的值；git 不可用时写明原因，绝不用推测值填空。
function gitRun(args) {
  const res = spawnSync("git", args, {
    cwd: REPO,
    encoding: "buffer",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    return { ok: false, error: `spawn 失败：${res.error.message || res.error}` };
  }
  if (res.status !== 0) {
    const stderr = String(res.stderr || "").trim().slice(0, 300);
    return { ok: false, error: `git ${args.join(" ")} 退出码 ${res.status}${stderr ? `：${stderr}` : ""}` };
  }
  return { ok: true, buffer: res.stdout || Buffer.alloc(0) };
}
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex").toUpperCase();
function sha256File(file) {
  try {
    return sha256(fs.readFileSync(file));
  } catch {
    return null;
  }
}
/**
 * 工作区差异指纹：sha256(`HEAD-DIFF` + `git diff HEAD --binary` + 每个未跟踪文件的 `UNTRACKED <rel> <sha256>`）。
 * 未跟踪文件逐个登记内容哈希，避免「只记文件名」让并行 Agent 的改动无法复核。
 */
function collectGitProvenance() {
  const info = {
    available: false,
    head: null,
    dirty: null,
    statusEntries: [],
    diffSha256: null,
    diffAlgorithm: null,
    note: null,
  };
  const head = gitRun(["rev-parse", "HEAD"]);
  if (!head.ok) {
    info.note = `git 不可用，未记录 HEAD/差异指纹（${head.error}）`;
    return info;
  }
  info.available = true;
  info.head = head.buffer.toString("utf8").trim();
  info.headAtStart = HEAD_AT_START;
  info.headAtEnd = info.head;
  info.headChanged = info.headAtStart !== info.head;
  info.headNote = info.headChanged
    ? `运行期间 HEAD 从 ${info.headAtStart} 变为 ${info.headAtEnd}（并行 Agent 提交），本 run 的指纹对应结束时状态`
    : "运行期间 HEAD 未变化";
  const status = gitRun(["status", "--porcelain"]);
  if (!status.ok) {
    info.note = `git status 失败，脏状态未知（${status.error}）`;
    return info;
  }
  const statusText = status.buffer.toString("utf8").replace(/\r\n/g, "\n");
  info.statusEntries = statusText.split("\n").filter(Boolean);
  info.dirty = info.statusEntries.length > 0;
  fs.writeFileSync(path.join(ROOT, "git-status.txt"), `${statusText.trimEnd()}\n`);
  const diff = gitRun(["diff", "HEAD", "--binary"]);
  const untracked = gitRun(["ls-files", "--others", "--exclude-standard"]);
  if (!diff.ok || !untracked.ok) {
    info.note = `差异指纹未生成（${(diff.ok ? untracked : diff).error}）`;
    return info;
  }
  const chunks = [Buffer.from("HEAD-DIFF\n"), diff.buffer];
  const untrackedList = untracked.buffer
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .sort();
  for (const rel of untrackedList) {
    chunks.push(Buffer.from(`UNTRACKED ${rel} ${sha256File(path.join(REPO, rel)) ?? "UNREADABLE"}\n`));
  }
  info.diffSha256 = sha256(Buffer.concat(chunks));
  info.diffAlgorithm = "sha256('HEAD-DIFF' + `git diff HEAD --binary` + 每个未跟踪文件的 'UNTRACKED <path> <sha256>')";
  info.untrackedCount = untrackedList.length;
  return info;
}
function collectProvenance() {
  const git = collectGitProvenance();
  const binary = {
    path: path.relative(REPO, EXE),
    exists: fs.existsSync(EXE),
    sha256: null,
    mtime: null,
  };
  try {
    binary.sha256 = sha256File(EXE);
    binary.mtime = fs.statSync(EXE).mtime.toISOString();
  } catch {
    /* 缺失时保持 null，由 summary 明示 */
  }
  return {
    capturedAt: new Date().toISOString(),
    mode: RELEASE ? "release(dist)" : "dev(vite)",
    git,
    binary,
    vite: {
      configuredPort: VITE_PORT,
      actualUrl: viteActualUrl,
      ownedByScript: viteOwned,
    },
    run: {
      startedAt: RUN_STARTED.toISOString(),
      finishedAt: null,
      passed: null,
      failed: null,
    },
  };
}
/** `FW_TYPECHECK=1` 时才跑，默认不改变脚本既有耗时与行为；结果独立落 `typecheck.log`。 */
async function runTypecheckLog() {
  const requested = process.env.FW_TYPECHECK === "1";
  if (!requested) return { requested: false, exitCode: null, logFile: null };
  const file = path.join(ROOT, "typecheck.log");
  fs.writeFileSync(file, `started=${new Date().toISOString()}\n`);
  const code = await new Promise((resolve) => {
    const child = spawn("npm", ["run", "typecheck"], {
      cwd: REPO,
      shell: true,
      windowsHide: true,
    });
    child.stdout.on("data", (d) => fs.appendFileSync(file, d));
    child.stderr.on("data", (d) => fs.appendFileSync(file, d));
    child.on("error", (err) => {
      fs.appendFileSync(file, `spawn error：${err}\n`);
      resolve(-1);
    });
    child.on("close", (c) => resolve(c ?? -1));
  });
  fs.appendFileSync(
    file,
    `typecheck exit=${code}\nfinished=${new Date().toISOString()}\n`,
  );
  log(`typecheck（FW_TYPECHECK=1）exit=${code} → ${path.relative(ROOT, file)}`);
  return { requested, exitCode: code, logFile: path.relative(ROOT, file) };
}

/** 应用页面 URL：dev 走本机 Vite（1420 默认 / 二进制内嵌端口），release 走打包后的 tauri origin。 */ function isAppUrl(
  url,
) {
  if (url.startsWith("devtools://")) return false;
  return RELEASE
    ? /^(http:\/\/tauri\.localhost|https:\/\/tauri\.localhost|tauri:\/\/localhost)/.test(
        url,
      )
    : Array.from(APP_PORTS).some((port) => url.includes(`:${port}`));
}
async function waitFor(
  fn,
  { timeout = 20000, interval = 250, label = "condition" } = {},
) {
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
// ── 夹具 ────────────────────────────────────────────────────────────────────
function wav(seconds = 1.2, freq = 440) {
  const sampleRate = 22050;
  const count = Math.round(sampleRate * seconds);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    data.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 8000),
      i * 2,
    );
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
function writeLive(version) {
  fs.writeFileSync(
    path.join(FIXTURES, "09-live.txt"),
    [
      `VERSION=${version}`,
      "本文件由验收脚本原地覆盖，用来验证预览在 size 变化后刷新。",
      version === 1
        ? "第一版正文。"
        : `第 ${version} 版正文：${"扩展内容 ".repeat(version * 6)}`,
      "",
    ].join("\n"),
    "utf8",
  );
  // 保证 mtime 至少前进 1 秒，避免粗粒度文件系统把两次写入判成同一版本。
  const future = new Date(Date.now() + version * 1000);
  fs.utimesSync(path.join(FIXTURES, "09-live.txt"), future, future);
}
function writeFixtures() {
  writeLive(1);
  fs.writeFileSync(path.join(FIXTURES, "07-tone.wav"), wav());
  const long = Array.from({ length: 6000 }, (_, index) =>
    index === 5499
      ? "needle-out-of-range"
      : `第 ${index + 1} 行：用于渲染上限与搜索范围一致性的人工走查。`,
  );
  fs.writeFileSync(
    path.join(FIXTURES, "08-long.txt"),
    `${long.join("\n")}\n`,
    "utf8",
  );
  // R14.2：真实视频播放（沿用 round5 的可解码样例，避免现场编码依赖 ffmpeg）。
  const sampleMp4 = path.join(
    REPO,
    "tmp",
    "acceptance",
    "files-workspace",
    "round5",
    "sample.mp4",
  );
  if (fs.existsSync(sampleMp4)) {
    fs.copyFileSync(sampleMp4, path.join(FIXTURES, "10-clip.mp4"));
  } else {
    log(`缺少视频夹具 ${sampleMp4}，视频播放检查将标记 FAIL`);
  }
  log(`夹具就绪：${FIXTURES}`);
}
// ── 启动 ────────────────────────────────────────────────────────────────────
// 注意：devUrl 在编译期被嵌进 Rust 二进制（`app.config().build.dev_url`），
// 若二进制比 `tauri.conf.json` 旧（并行 Agent 改过端口），其预检端口可能不是 1420。
// 因此端口可显式指定（FW_VITE_PORT），且首启预检失败时按日志里的实际端口再启一次。
async function ensureVite(port = VITE_PORT) {
  if (RELEASE) {
    log("release 模式：使用打包后的 dist，不启动、不依赖 Vite");
    return;
  }
  APP_PORTS.add(port);
  if (await portOpen(port)) {
    log(`复用已运行的 Vite ${port}（不启动、不关闭）`);
    return;
  }
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn(
    "node",
    ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort"],
    {
      cwd: REPO,
      env: { ...process.env, BROWSER: "none" },
      stdio: ["ignore", out, out],
      windowsHide: true,
    },
  );
  viteOwned = true;
  await waitFor(() => portOpen(port), { timeout: 90000, label: `Vite ${port}` });
  log(`Vite ${port} 由本脚本启动 pid=${vite.pid}`);
}
/** 从 gui.log 抽取 Rust 预检失败时使用的 devUrl 端口（二进制内嵌的 devUrl）。 */
function preflightFailurePort() {
  try {
    const text = fs.readFileSync(path.join(ROOT, "gui.log"), "utf8");
    const matches = [...text.matchAll(/开发服务器预检失败: (http:\/\/[^\s]+)/g)];
    const last = matches.at(-1);
    if (!last) return 0;
    return Number(new URL(last[1]).port || 0);
  } catch {
    return 0;
  }
}
async function killGui() {
  if (!gui || !gui.pid) return;
  try {
    process.kill(gui.pid);
  } catch {}
  await waitFor(
    async () => {
      try {
        process.kill(gui.pid, 0);
        return false;
      } catch {
        return true;
      }
    },
    { timeout: 15000, interval: 300, label: "GUI 退出" },
  ).catch(() => null);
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
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --autoplay-policy=no-user-gesture-required`,
      NO_PROXY: "127.0.0.1,localhost",
    },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  log(`GUI pid=${gui.pid} cdp=${CDP_PORT}`);
  await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).catch(
        () => null,
      );
      if (!res || !res.ok) return false;
      const list = await res.json().catch(() => []);
      return (Array.isArray(list) ? list : []).some((t) => t.type === "page");
    },
    { timeout: 180000, interval: 500, label: "CDP /json/list" },
  );
  browser = await connectIsolatedCDP(`http://127.0.0.1:${CDP_PORT}`, {
    timeout: 20000,
  });
  page = await waitFor(
    async () => {
      for (const ctx of browser.contexts()) {
        for (const candidate of ctx.pages()) {
          if (!isAppUrl(candidate.url())) continue;
          const identity = await candidate
            .evaluate(() => ({
              label:
                window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ??
                null,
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
  log(`主窗口已附加：${page.url()}`);
  viteActualUrl = page.url();
}
async function invoke(command, args) {
  return page.evaluate(
    async ({ command, args }) => {
      try {
        return {
          ok: true,
          value: await window.__TAURI_INTERNALS__.invoke(command, args),
        };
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
const PANE_ID = "pane-acceptance";
const TAB_ID = "tab-acceptance";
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
/** 完整工作台左侧 rail：按标签文本点击真正执行路由切换的按钮（不是拖拽行容器）。 */ async function clickNav(
  label,
) {
  const clicked = await page.evaluate((label) => {
    const items = Array.from(document.querySelectorAll(".wb-nav-item"));
    const item = items.find((row) => {
      const text = (
        row.querySelector(".wb-nav-label")?.textContent ?? ""
      ).trim();
      return text === label || text.startsWith(label);
    });
    if (!item) return null;
    const button =
      item.querySelector(".wb-nav-label")?.closest("button") ??
      item.querySelector("button.wb-nav-link, button") ??
      item;
    button.click();
    return {
      label: (item.querySelector(".wb-nav-label")?.textContent ?? "").trim(),
      tag: button.tagName,
      cls: (button.className ?? "").toString().slice(0, 60),
    };
  }, label);
  await sleep(700);
  return clicked;
}
async function gotoFilesRoute() {
  if (await page.evaluate(() => !!document.querySelector(".fw-root")))
    return "already";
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
              () =>
                window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ??
                null,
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
    .waitForFunction(() => !!document.querySelector(".fw-root"), {
      timeout: 45000,
    })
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
  await invoke("update_settings", { patch });
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor(
    () =>
      page.evaluate(() => !!document.querySelector("#root")?.childElementCount),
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
    Array.from(document.querySelectorAll(".fw-row .fw-row-name")).map(
      (el) => el.textContent ?? "",
    ),
  );
}
async function clickRow(name) {
  const locator = page
    .locator(".fw-row", {
      has: page.locator(".fw-row-name", { hasText: name }),
    })
    .first();
  // 检查器面板可能浮在行尾上方，点行中心会被拦截；点名称区域与真实用户操作一致。
  await locator.locator(".fw-row-name").first().click({ timeout: 15000 });
  await sleep(350);
}
async function panelText() {
  return page.evaluate(() =>
    (
      document.querySelector(".fw-preview-pane-preview")?.textContent ?? ""
    ).replace(/\s+/g, " "),
  );
}
async function openDialogFor(name) {
  await page.evaluate(
    (p) => {
      window.dispatchEvent(
        new CustomEvent("taskdock-fw-preview-request", {
          detail: { paneId: "pane-acceptance", path: p },
        }),
      );
    },
    path.join(FIXTURES, name),
  );
  await waitFor(
    () => page.evaluate(() => !!document.querySelector(".fw-preview-stage")),
    { timeout: 20000, label: `预览弹窗（${name}）` },
  );
  await sleep(700);
}
async function closeDialog() {
  await page.keyboard.press("Escape");
  await waitFor(
    () => page.evaluate(() => !document.querySelector(".fw-preview-stage")),
    { timeout: 10000, label: "弹窗关闭" },
  );
}
/** 记录媒体 IPC，用于证明切页/关闭后确实调用了 token 释放。 */ async function installInvokeLog() {
  return page.evaluate(() => {
    const w = window;
    w.__fwMediaCalls = [];
    const internals = w.__TAURI_INTERNALS__;
    const diag = {
      hasInternals: !!internals,
      hasInvoke: typeof internals?.invoke === "function",
      frozen: internals ? Object.isFrozen(internals) : null,
      descriptor: internals
        ? Object.getOwnPropertyDescriptor(internals, "invoke")
        : null,
    };
    if (!internals?.invoke) return diag;
    if (w.__fwInvokeWrapped) return { ...diag, already: true };
    const original = internals.invoke;
    const wrapper = (...args) => {
      const [command, params] = args;
      if (
        command === "fs_preview_media_url" ||
        command === "fs_release_preview_url"
      ) {
        w.__fwMediaCalls.push({ command, params });
      }
      return original.apply(internals, args);
    };
    try {
      internals.invoke = wrapper;
      diag.assigned = internals.invoke === wrapper;
    } catch (err) {
      diag.assignError = String(err?.message ?? err);
    }
    if (!diag.assigned) {
      try {
        Object.defineProperty(internals, "invoke", {
          configurable: true,
          writable: true,
          value: wrapper,
        });
        diag.defined = internals.invoke === wrapper;
      } catch (err) {
        diag.defineError = String(err?.message ?? err);
      }
    }
    w.__fwInvokeWrapped = internals.invoke === wrapper;
    w.__fwInvokeDiag = diag;
    return diag;
  });
}
/** 通过自定义控制条按钮触发音频播放（真实用户手势，不受自动播放策略影响）。 */ async function clickPlayAudio(
  scope,
  refName,
) {
  await page.evaluate(
    ({ scope, refName }) => {
      window[refName] = document.querySelector(`${scope} .fw-preview-audio-el`);
    },
    { scope, refName },
  );
  await page
    .locator(`${scope} .fw-preview-audio-play`)
    .click({ timeout: 20000 });
  await sleep(600);
  return page.evaluate(
    ({ refName }) => {
      const el = window[refName];
      if (!el) return { ok: false, error: "missing element" };
      return {
        ok: !el.paused,
        paused: el.paused,
        src: el.src,
        error: el.paused ? "still paused" : null,
      };
    },
    { refName },
  );
}
/** 点击原生控制条播放按钮启动视频（真实用户手势）。 */ async function clickPlayVideo(
  scope,
  refName,
) {
  await page.evaluate(
    ({ scope, refName }) => {
      window[refName] = document.querySelector(`${scope} .fw-preview-video`);
    },
    { scope, refName },
  );
  const video = page.locator(`${scope} .fw-preview-video`).first();
  const box = await video.boundingBox();
  if (!box) return { ok: false, error: "video not visible" };
  // 原生控制条左下角的播放按钮区域。
  await page.mouse.click(box.x + 22, box.y + box.height - 22);
  await sleep(900);
  let state = await page.evaluate(
    ({ refName }) => {
      const el = window[refName];
      return el ? { paused: el.paused, src: el.src } : null;
    },
    { refName },
  );
  if (state && state.paused) {
    // 个别 WebView2 版本点击只聚焦不播放：在用户手势的有效期内补一次 play()。
    await page.evaluate(
      ({ refName }) => window[refName]?.play().catch(() => undefined),
      { refName },
    );
    await sleep(700);
    state = await page.evaluate(
      ({ refName }) => {
        const el = window[refName];
        return el ? { paused: el.paused, src: el.src } : null;
      },
      { refName },
    );
  }
  return state
    ? { ...state, ok: !state.paused }
    : { ok: false, error: "missing element" };
}
/** 旧媒体元素在卸载后的真实状态（token 释放用独立探针证明）。 */ async function oldMediaState(
  refName,
  token,
) {
  return page.evaluate(
    ({ refName }) => {
      const el = window[refName];
      return {
        present: !!el,
        paused: el ? el.paused : null,
        srcAttr: el ? el.getAttribute("src") : null,
        srcProp: el ? el.src : null,
      };
    },
    { refName },
  );
}
/** * 用一次性媒体元素探测 token 是否仍被后端接受： * 释放前应能加载元数据，释放后自定义协议应返回错误。 */ async function probeMediaToken(
  url,
) {
  if (!url) return { ok: false, error: "no token" };
  return page.evaluate(
    (targetUrl) =>
      new Promise((resolve) => {
        const probe = new Audio();
        let settled = false;
        const finish = (ok, error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          probe.onloadedmetadata = null;
          probe.onerror = null;
          try {
            probe.removeAttribute("src");
            probe.load();
          } catch {
            /* jsdom/WebView 兜底 */
          }
          resolve({ ok, error: error ?? null });
        };
        const timer = window.setTimeout(() => finish(false, "timeout"), 5000);
        probe.onloadedmetadata = () => finish(true, null);
        probe.onerror = () =>
          finish(false, `media-error-${probe.error?.code ?? "unknown"}`);
        probe.preload = "metadata";
        // query 只用于绕开媒体缓存；协议层按 path 取 token，不改变 token 语义。
        probe.src = `${targetUrl}?probe=${Date.now()}`;
        probe.load();
      }),
    url,
  );
}
async function clickRefresh() {
  const clicked = await page.evaluate(() => {
    const button = document.querySelector(".fw-refresh-btn");
    if (!button) return null;
    button.click();
    return button.getAttribute("aria-label");
  });
  await sleep(900);
  return clicked;
}

// ── R14.2.1：多窗格内嵌检查器 / 窗口尺寸（P2-04 原生验收）────────────────────
let cdpSession = null;
/**
 * 通过 CDP Browser 域调整原生窗口尺寸（DIP）。
 * R14.2.2：窗口管理器可能延迟/忽略 setWindowBounds，只 sleep 后测量会读到旧尺寸（已复现为
 * 「第 19 项宽态窗格 865 而非 1173」的假失败）。这里改为轮询 `Browser.getWindowBounds` 直到
 * 实际 outer 尺寸与目标一致（±2 DIP），最多重设 3 次；始终不一致才返回 ok:false（不伪造通过）。
 */
async function resizeWindow(width, height) {
  try {
    if (!cdpSession) cdpSession = await page.context().newCDPSession(page);
    const { windowId } = await cdpSession.send("Browser.getWindowForTarget");
    // 记录调整前的视口：WebView2 的原生窗口与 Web 视口不是同步更新，只等 getWindowBounds 会读到旧布局。
    const beforeClient = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    }));
    let bounds = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await cdpSession.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      await sleep(120);
      await cdpSession.send("Browser.setWindowBounds", { windowId, bounds: { width, height } });
      for (let tick = 0; tick < 16; tick += 1) {
        await sleep(250);
        bounds = (await cdpSession.send("Browser.getWindowBounds", { windowId })).bounds;
        if (Math.abs(bounds.width - width) <= 2 && Math.abs(bounds.height - height) <= 2) {
          // 等视口真正重排：clientWidth/Height 变化后连续两次一致才算稳定（最多再等 3s）。
          let last = beforeClient;
          for (let settle = 0; settle < 12; settle += 1) {
            await sleep(250);
            const cur = await page.evaluate(() => ({
              width: document.documentElement.clientWidth,
              height: document.documentElement.clientHeight,
            }));
            if (cur.width !== beforeClient.width && cur.width === last.width && cur.height === last.height) {
              break;
            }
            last = cur;
          }
          const actual = await page.evaluate(() => ({
            width: document.documentElement.clientWidth,
            height: document.documentElement.clientHeight,
            dpr: window.devicePixelRatio,
          }));
          return { ok: true, window: { width: bounds.width, height: bounds.height }, ...actual };
        }
      }
      log(
        `窗口尺寸未达预期（第 ${attempt} 次）：期望 ${width}×${height}，实际 ${bounds?.width}×${bounds?.height}`,
      );
    }
    return {
      ok: false,
      requested: { width, height },
      window: bounds ? { width: bounds.width, height: bounds.height } : null,
      error: "窗口未达到目标尺寸",
    };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}
function paneSpec(paneId) {
  return {
    paneId,
    tabs: [
      {
        tabId: `tab-${paneId}`,
        path: FIXTURES,
        openedPath: FIXTURES,
        viewMode: "list",
        sortField: "name",
        sortAsc: true,
      },
    ],
    activeTabId: `tab-${paneId}`,
  };
}
/** 按给定树重新落库并重载：多窗格/四宫格/窄窗格场景的唯一入口。 */
async function seedTree({
  tree,
  paneIds,
  activePaneId,
  previewWidth = 360,
  previewOpen = true,
  detailOpen = true,
  view = { width: 1200, height: 760 },
}) {
  const patch = {
    workbench_layout: {
      version: 1,
      route: "files",
      projectId: null,
      detailOpen,
      navWidth: 200,
      detailWidth: 304,
    },
    file_workspace_layouts: {
      version: 1,
      states: {
        global: {
          tree,
          panes: paneIds.map(paneSpec),
          activePaneId,
          pinnedDirs: [FIXTURES],
          previewPane: { open: previewOpen, width: previewWidth },
        },
      },
      templates: [],
      recentTemplates: [],
    },
  };
  // 先重载一次让旧页面的待写持久化落盘/收敛，再干净写入种子；
  // 否则「旧页面 debounce 写入」可能盖掉种子，下一轮重载又回到上一用例的布局。
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor(() => page.evaluate(() => !!document.querySelector("#root")?.childElementCount), {
    timeout: 60000,
    label: "React 重新挂载（写种子前）",
  });
  await sleep(500);
  const write = await invoke("update_settings", { patch });
  await sleep(600);
  const expected = paneIds.length;
  let persisted = await invoke("get_settings");
  const countPanes = (value) => {
    const tree = value?.file_workspace_layouts?.states?.global?.tree;
    const walk = (node) =>
      !node ? 0 : node.type === "pane" ? 1 : walk(node.first) + walk(node.second);
    return walk(tree);
  };
  const detailMatches = (value) => value?.workbench_layout?.detailOpen === detailOpen;
  if (countPanes(persisted.value) !== expected || !detailMatches(persisted.value)) {
    log(
      `种子未完全生效（panes=${countPanes(persisted.value)} 期望=${expected}，detailOpen=${JSON.stringify(persisted.value?.workbench_layout?.detailOpen)} 期望=${detailOpen}），重写一次`,
    );
    await invoke("update_settings", { patch });
    await sleep(600);
    persisted = await invoke("get_settings");
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor(() => page.evaluate(() => !!document.querySelector("#root")?.childElementCount), {
    timeout: 60000,
    label: "React 重新挂载（多窗格）",
  });
  const nav = await gotoFilesRoute();
  const win = await resizeWindow(view.width, view.height);
  await waitFor(
    async () => {
      const names = await rowNames();
      return names.length >= 3 * expected ? names : null;
    },
    { timeout: 30000, label: "多窗格文件列表" },
  ).catch(() => null);
  return { nav, win, write, panes: countPanes(persisted.value) };
}
/** 在指定序号（DOM 顺序）的目录窗格里点选一行（真实指针点击）。 */
async function clickRowInPane(index, name) {
  const pane = page.locator(".fw-pane").nth(index);
  const rows = pane.locator(".fw-row");
  // 非活动/窄窗格可能延迟列目录：先点一次标签激活并等待列表出现，再点真实行。
  if ((await rows.count()) < 3) {
    await pane
      .locator(".fw-tab")
      .first()
      .click({ timeout: 10000 })
      .catch(() => null);
    await sleep(600);
  }
  try {
    await waitFor(async () => (await rows.count()) >= 3, {
      timeout: 25000,
      interval: 400,
      label: `窗格 ${index} 文件列表`,
    });
  } catch (err) {
    const snapshot = await page.evaluate(() => {
      const panes = Array.from(document.querySelectorAll(".fw-pane"));
      const aside = document.querySelector("#fw-preview-pane");
      return {
        panes: panes.length,
        ids: panes.map((p) => p.getAttribute("data-fw-pane-id")),
        rows: panes.map((p) => p.querySelectorAll(".fw-row").length),
        widths: panes.map((p) => Math.round(p.getBoundingClientRect().width)),
        active: panes.findIndex((p) => p.classList.contains("is-active")),
        aside: aside ? { overlay: aside.classList.contains("is-overlay"), width: Math.round(aside.getBoundingClientRect().width) } : null,
      };
    });
    throw new Error(`窗格 ${index} 文件列表超时：${JSON.stringify(snapshot)}（原始：${String(err.message ?? err)}）`);
  }
  // 点行名左侧（浮层检查器可能盖住窗格右侧，真实用户也是点列表左半边）
  await rows
    .filter({ hasText: name })
    .first()
    .locator(".fw-row-name")
    .click({ timeout: 20000, position: { x: 24, y: 9 } });
  await sleep(450);
}
/** 当前布局/检查器的实测状态：活动窗格、检查器宿主、实例数、宽度、浮层模式。 */
async function paneProbe() {
  return page.evaluate(() => {
    const panes = Array.from(document.querySelectorAll(".fw-pane"));
    const activeIndex = panes.findIndex((p) => p.classList.contains("is-active"));
    const hostIndex = panes.findIndex((p) => p.querySelector("#fw-preview-pane"));
    const aside = document.querySelector("#fw-preview-pane");
    return {
      panes: panes.length,
      active: activeIndex,
      host: hostIndex,
      inspectorCount: document.querySelectorAll("#fw-preview-pane").length,
      tabCount: document.querySelectorAll("#fw-preview-tab-preview").length,
      panelCount: document.querySelectorAll("#fw-preview-pane-panel-preview").length,
      audio: document.querySelectorAll(".fw-preview-audio").length,
      video: document.querySelectorAll(".fw-preview-video").length,
      overlay: aside?.classList.contains("is-overlay") ?? null,
      width: aside ? Math.round(aside.getBoundingClientRect().width) || parseInt(aside.style.width || "0", 10) : 0,
      basis: panes.map((p) => Math.round(p.querySelector(".fw-pane-body")?.getBoundingClientRect().width ?? 0)),
      resizer: document.querySelectorAll(".fw-preview-resizer").length,
      dragging: document.body.classList.contains("ui-resizer-dragging"),
    };
  });
}
const SPLIT_TWO = {
  type: "split",
  id: "split-two",
  direction: "horizontal",
  ratio: 0.5,
  first: { type: "pane", paneId: "pane-l" },
  second: { type: "pane", paneId: "pane-r" },
};
const SPLIT_QUAD = {
  type: "split",
  id: "split-quad",
  direction: "vertical",
  ratio: 0.5,
  first: {
    type: "split",
    id: "split-quad-top",
    direction: "horizontal",
    ratio: 0.5,
    first: { type: "pane", paneId: "pane-1" },
    second: { type: "pane", paneId: "pane-2" },
  },
  second: {
    type: "split",
    id: "split-quad-bottom",
    direction: "horizontal",
    ratio: 0.5,
    first: { type: "pane", paneId: "pane-3" },
    second: { type: "pane", paneId: "pane-4" },
  },
};
const singlePaneTree = { type: "pane", paneId: PANE_ID };
// ── 主流程 ──────────────────────────────────────────────────────────────────
const pageErrors = [];
const consoleErrors = [];
const boundPages = new WeakSet();
function bindPage(target) {
  page = target;
  if (boundPages.has(target)) return;
  boundPages.add(target);
  target.on("pageerror", (err) => pageErrors.push(String(err)));
  target.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
  });
}
try {
  log(`运行目录：${ROOT}`);
  writeFixtures();
  await ensureVite();
  await launchGui();
  bindPage(page);
  await waitFor(
    () =>
      page.evaluate(() => !!document.querySelector("#root")?.childElementCount),
    { timeout: 90000, interval: 300, label: "应用挂载" },
  );
  log(`invoke 日志包装：${JSON.stringify(await installInvokeLog())}`);
  await seedLayout();
  // 1) 工作区就绪
  const listed = await waitFor(
    async () => {
      const names = await rowNames();
      return names.length >= 3 ? names : null;
    },
    { timeout: 30000, label: "文件列表" },
  ).catch(async () => rowNames());
  record(
    "1 工作区列出夹具",
    ["07-tone.wav", "08-long.txt", "09-live.txt", "10-clip.mp4"].every((name) =>
      listed.includes(name),
    ),
    `实测 ${listed.length} 项：${listed.join(" / ")}`,
    await shot("01-workspace"),
  );
  // 2) 检查器读取文本 V1
  await clickRow("09-live.txt");
  const v1 = await waitFor(
    async () => {
      const text = await panelText();
      return text.includes("VERSION=1") ? text : null;
    },
    { timeout: 25000, label: "检查器 V1" },
  ).catch(() => panelText());
  record(
    "2 检查器读取文本",
    String(v1).includes("VERSION=1"),
    `预览正文包含 VERSION=1：${String(v1).slice(0, 120)}`,
    await shot("02-inspector-v1"),
  );
  // 3) 外部改写（size 变化）→ 工具栏刷新 → V2
  writeLive(2);
  const refreshed = await clickRefresh();
  const v2 = await waitFor(
    async () => {
      const text = await panelText();
      return text.includes("VERSION=2") ? text : null;
    },
    { timeout: 25000, label: "刷新后 V2" },
  ).catch(() => panelText());
  record(
    "3 外部改写 + 刷新 → V2",
    !!refreshed && String(v2).includes("VERSION=2"),
    `刷新按钮=${refreshed ?? "未找到"}；预览=${String(v2).slice(0, 120)}`,
    await shot("03-inspector-v2"),
  );
  // 3b) 等长改写（size 不变，仅 mtime 变化）→ 刷新也必须换版本
  const livePath = path.join(FIXTURES, "09-live.txt");
  const beforeStat = fs.statSync(livePath);
  const sameSizeText = fs
    .readFileSync(livePath, "utf8")
    .replace("第 2 版", "第 9 版");
  fs.writeFileSync(livePath, sameSizeText, "utf8");
  const bump = new Date(Date.now() + 15_000);
  fs.utimesSync(livePath, bump, bump);
  const afterStat = fs.statSync(livePath);
  const refreshed2 = await clickRefresh();
  const v2b = await waitFor(
    async () => {
      const text = await panelText();
      return text.includes("第 9 版") ? text : null;
    },
    { timeout: 25000, label: "等长改写后 V2b" },
  ).catch(() => panelText());
  record(
    "3b 等长改写（size 不变 / mtime 变）→ V2b",
    !!refreshed2 &&
      beforeStat.size === afterStat.size &&
      String(v2b).includes("第 9 版"),
    `size ${beforeStat.size}→${afterStat.size}（相等=${beforeStat.size === afterStat.size}）；预览=${String(v2b).slice(0, 120)}`,
    await shot("03b-inspector-v2b"),
  );
  // 4) 音频：页面切走释放，切回恢复
  await clickRow("07-tone.wav");
  const audioBefore = await waitFor(
    () =>
      page.evaluate(
        () =>
          !!document.querySelector(
            ".fw-preview-pane-preview .fw-preview-audio",
          ),
      ),
    { timeout: 25000, label: "检查器音频" },
  ).catch(() => false);
  const away = await clickNav("任务");
  let awayState = null;
  try {
    awayState = await waitFor(
      () =>
        page.evaluate(() => {
          const root = document.querySelector(".fw-root");
          const route = document.querySelector(".tab-content-files, .wb-route");
          return {
            fwRootPresent: !!root,
            fwRootHidden:
              !root ||
              root.closest(".wb-route")?.hasAttribute("hidden") === true,
            audio: document.querySelectorAll(".fw-preview-audio").length,
            inactive: /未激活/.test(
              document.querySelector(".fw-preview-pane-empty")?.textContent ??
                "",
            ),
            activeRoute:
              document.querySelector(".wb-nav-item.is-active .wb-nav-label")
                ?.textContent ?? null,
            routeHiddenFlags: Array.from(
              document.querySelectorAll(".wb-route"),
            ).map((el) => ({
              id: el.className,
              hidden: el.hasAttribute("hidden"),
            })),
          };
        }),
      { timeout: 20000, label: "页面切走" },
    );
  } catch (err) {
    log(`页面切走诊断失败：${String(err.message ?? err)}`);
    awayState = await page
      .evaluate(() => ({
        bodyText: (document.body.innerText || "")
          .replace(/\s+/g, " ")
          .slice(0, 300),
        routes: Array.from(document.querySelectorAll(".wb-route")).map(
          (el) => ({ cls: el.className, hidden: el.hasAttribute("hidden") }),
        ),
        audio: document.querySelectorAll(".fw-preview-audio").length,
      }))
      .catch(() => null);
  }
  const back = await clickNav("文件工作区");
  const audioAfter = await waitFor(
    () =>
      page.evaluate(
        () =>
          !!document.querySelector(
            ".fw-preview-pane-preview .fw-preview-audio",
          ),
      ),
    { timeout: 25000, label: "切回恢复音频" },
  ).catch(() => false);
  record(
    "4 页面切换释放/恢复音频",
    audioBefore === true &&
      !!awayState &&
      awayState.audio === 0 &&
      (awayState.inactive === true || awayState.fwRootHidden === true) &&
      audioAfter === true,
    `切换前音频=${audioBefore}；切到「${away?.label ?? away}」后 ${JSON.stringify(awayState)}；切回=${back?.label ?? back} 音频恢复=${audioAfter}`,
    await shot("04-page-inactive"),
  );
  // 5) 页面切走期间外部改写 → 切回自动重列 → V3
  await clickNav("任务");
  writeLive(3);
  await sleep(600);
  await clickNav("文件工作区");
  // 切回时 FilePane 的 pageActive 由 false→true，会强制重列一次当前目录；
  // 重新选中 09-live.txt：若没有重列，entry 仍是旧的 V2 版本，预览会停在 V2。
  await clickRow("09-live.txt");
  const v3 = await waitFor(
    async () => {
      const text = await panelText();
      return text.includes("VERSION=3") ? text : null;
    },
    { timeout: 25000, label: "切回自动重列 V3" },
  ).catch(() => panelText());
  record(
    "5 切回自动重列 → V3",
    String(v3).includes("VERSION=3"),
    `预览=${String(v3).slice(0, 140)}`,
    await shot("05-inspector-v3"),
  );
  // 6) 弹窗与检查器互斥：同一时刻只有一个音频实例
  await clickRow("07-tone.wav");
  await waitFor(
    () =>
      page.evaluate(
        () =>
          !!document.querySelector(
            ".fw-preview-pane-preview .fw-preview-audio",
          ),
      ),
    { timeout: 20000, label: "检查器音频" },
  ).catch(() => false);
  await openDialogFor("07-tone.wav");
  const exclusivity = await page.evaluate(() => ({
    dialogAudio: document.querySelectorAll(
      ".fw-preview-stage .fw-preview-audio",
    ).length,
    panelAudio: document.querySelectorAll(
      ".fw-preview-pane-preview .fw-preview-audio",
    ).length,
    panelSuspended: /快速预览窗口已打开|预览已释放/.test(
      document.querySelector(".fw-preview-pane-empty")?.textContent ?? "",
    ),
  }));
  record(
    "6 弹窗与检查器互斥",
    exclusivity.dialogAudio === 1 && exclusivity.panelAudio === 0,
    `弹窗音频=${exclusivity.dialogAudio} 检查器音频=${exclusivity.panelAudio} 检查器挂起=${exclusivity.panelSuspended}`,
    await shot("06-dialog-exclusive"),
  );
  await closeDialog();
  // 7) 检查器拖拽：宽度变化并持久化
  const widthBefore = await page.evaluate(() => {
    const aside = document.querySelector(".fw-preview-pane");
    return aside ? Math.round(aside.getBoundingClientRect().width) : 0;
  });
  const separator = page.locator(".fw-preview-resizer");
  const overlayMode = await page.evaluate(
    () =>
      document
        .querySelector(".fw-preview-pane")
        ?.classList.contains("is-overlay") ?? false,
  );
  const box = overlayMode ? null : await separator.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 90, box.y + box.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await sleep(500);
  }
  const afterDrag = await page.evaluate(() => ({
    width: Math.round(
      document.querySelector(".fw-preview-pane")?.getBoundingClientRect()
        .width ?? 0,
    ),
    dragging: document.body.classList.contains("ui-resizer-dragging"),
    resizeAxis: document.body.dataset.resizeAxis ?? null,
  }));
  const settingsAfter = await invoke("get_settings", {});
  const readPersistedWidth = () =>
    settingsAfter?.value?.file_workspace_layouts?.states?.global?.previewPane
      ?.width ?? null;
  let persistedWidth = readPersistedWidth();
  if (persistedWidth !== afterDrag.width) {
    // 布局持久化走 store → update_settings 的节流写回，等它落库再做断言。
    persistedWidth = await waitFor(
      async () => {
        const now = await invoke("get_settings", {});
        const width =
          now?.value?.file_workspace_layouts?.states?.global?.previewPane
            ?.width ?? null;
        return width !== persistedWidth ? width : null;
      },
      { timeout: 8000, label: "宽度持久化" },
    ).catch(() => readPersistedWidth());
  }
  const widthOk = overlayMode
    ? afterDrag.width > 0 && afterDrag.width <= 380
    : !!box && afterDrag.width !== widthBefore;
  const persistOk = overlayMode
    ? true
    : Math.abs((persistedWidth ?? 0) - afterDrag.width) <= 4;
  record(
    "7 检查器宽度模式",
    widthOk && afterDrag.dragging === false && persistOk,
    `${overlayMode ? "窄窗浮层（无拖拽条，按 380px 上限校验）" : "内联拖拽"}：拖动前=${widthBefore}px 拖动后=${afterDrag.width}px 持久化=${persistedWidth} 拖动残留=${afterDrag.dragging}`,
    await shot("07-drag"),
  );
  // 9) 音频真实播放：切页后旧元素 paused=true、src 清空、token 释放
  const audioPlay = await clickPlayAudio(
    ".fw-preview-pane-preview",
    "__fwOldAudio",
  );
  const audioToken = audioPlay.ok ? audioPlay.src : null;
  const audioProbeBefore = await probeMediaToken(audioToken);
  await clickNav("任务");
  await sleep(500);
  const audioOld = audioToken
    ? await oldMediaState("__fwOldAudio", audioToken)
    : null;
  const audioProbeAfter = await probeMediaToken(audioToken);
  await clickNav("文件工作区");
  await sleep(500);
  record(
    "9 音频真实播放 → 切页暂停并释放",
    audioPlay.ok === true &&
      audioPlay.paused === false &&
      audioOld?.paused === true &&
      audioOld?.srcAttr === null &&
      audioProbeBefore.ok === true &&
      audioProbeAfter.ok === false,
    `播放=${JSON.stringify(audioPlay)}；token 释放前=${JSON.stringify(audioProbeBefore)} 释放后=${JSON.stringify(audioProbeAfter)}；切页后=${JSON.stringify(audioOld)}`,
    await shot("09-audio-paused"),
  );
  // 10) 视频真实播放：同样在切页时停止并释放
  let videoPlay = { ok: false, error: "video fixture missing" };
  let videoOld = null;
  let videoTokenProbe = null;
  if (fs.existsSync(path.join(FIXTURES, "10-clip.mp4"))) {
    await clickRow("10-clip.mp4");
    await waitFor(
      () =>
        page.evaluate(
          () =>
            !!document.querySelector(
              ".fw-preview-pane-preview .fw-preview-video",
            ),
        ),
      { timeout: 20000, label: "检查器视频" },
    ).catch(() => false);
    videoPlay = await clickPlayVideo(
      ".fw-preview-pane-preview",
      "__fwOldVideo",
    );
    const videoToken = videoPlay.ok ? videoPlay.src : null;
    const videoBefore = await probeMediaToken(videoToken);
    await clickNav("任务");
    await sleep(500);
    videoOld = videoToken
      ? await oldMediaState("__fwOldVideo", videoToken)
      : null;
    const videoAfter = await probeMediaToken(videoToken);
    await clickNav("文件工作区");
    await sleep(500);
    videoTokenProbe = { before: videoBefore, after: videoAfter };
  }
  record(
    "10 视频真实播放 → 切页暂停并释放",
    videoPlay.ok === true &&
      videoPlay.paused === false &&
      videoOld?.paused === true &&
      videoOld?.srcAttr === null &&
      videoTokenProbe?.before?.ok === true &&
      videoTokenProbe?.after?.ok === false,
    `播放=${JSON.stringify(videoPlay)}；token=${JSON.stringify(videoTokenProbe)}；切页后=${JSON.stringify(videoOld)}`,
    await shot("10-video-paused"),
  );
  // 11) 弹窗关闭：正在播放的音频停止并释放
  await clickRow("07-tone.wav");
  await waitFor(
    () =>
      page.evaluate(
        () =>
          !!document.querySelector(
            ".fw-preview-pane-preview .fw-preview-audio",
          ),
      ),
    { timeout: 20000, label: "弹窗关闭前音频" },
  ).catch(() => false);
  await openDialogFor("07-tone.wav");
  const dialogPlay = await clickPlayAudio(
    ".fw-preview-stage",
    "__fwOldDialogAudio",
  );
  const dialogToken = dialogPlay.ok ? dialogPlay.src : null;
  const dialogBefore = await probeMediaToken(dialogToken);
  await closeDialog();
  await sleep(400);
  const dialogOld = dialogToken
    ? await oldMediaState("__fwOldDialogAudio", dialogToken)
    : null;
  const dialogAfter = await probeMediaToken(dialogToken);
  record(
    "11 弹窗关闭 → 音频暂停并释放",
    dialogPlay.ok === true &&
      dialogOld?.paused === true &&
      dialogOld?.srcAttr === null &&
      dialogBefore.ok === true &&
      dialogAfter.ok === false,
    `播放=${JSON.stringify(dialogPlay)}；token 释放前=${JSON.stringify(dialogBefore)} 释放后=${JSON.stringify(dialogAfter)}；关闭后=${JSON.stringify(dialogOld)}`,
    await shot("11-dialog-closed"),
  );
  // 12) Tab 键盘导航：ArrowRight / Home 与 aria-selected、tabpanel 显示一致
  await clickRow("09-live.txt");
  await waitFor(
    () =>
      page.evaluate(() => !!document.querySelector(".fw-preview-pane-tabs")),
    { timeout: 15000, label: "检查器 tabs" },
  );
  await page.evaluate(() =>
    document.getElementById("fw-preview-tab-preview")?.focus(),
  );
  await page.keyboard.press("ArrowRight");
  await sleep(300);
  const afterRight = await page.evaluate(() => ({
    selected:
      document.querySelector(
        '.fw-preview-pane [role="tab"][aria-selected="true"]',
      )?.id ?? null,
    detailsHidden:
      document.getElementById("fw-preview-pane-panel-details")?.hidden ?? null,
    previewHidden:
      document.getElementById("fw-preview-pane-panel-preview")?.hidden ?? null,
    focused: document.activeElement?.id ?? null,
  }));
  await page.keyboard.press("Home");
  await sleep(300);
  const afterHome = await page.evaluate(() => ({
    selected:
      document.querySelector(
        '.fw-preview-pane [role="tab"][aria-selected="true"]',
      )?.id ?? null,
    previewHidden:
      document.getElementById("fw-preview-pane-panel-preview")?.hidden ?? null,
    focused: document.activeElement?.id ?? null,
  }));
  record(
    "12 Tab 键盘导航",
    afterRight.selected === "fw-preview-tab-details" &&
      afterRight.detailsHidden === false &&
      afterRight.previewHidden === true &&
      afterRight.focused === "fw-preview-tab-details" &&
      afterHome.selected === "fw-preview-tab-preview" &&
      afterHome.previewHidden === false &&
      afterHome.focused === "fw-preview-tab-preview",
    `ArrowRight=${JSON.stringify(afterRight)}；Home=${JSON.stringify(afterHome)}`,
    await shot("12-tab-keyboard"),
  );
  // 13) 弹窗内文件版本变化：先提示、显式刷新后加载新版本
  await clickRow("09-live.txt");
  await openDialogFor("09-live.txt");
  const dialogV3 = await page.evaluate(() =>
    (document.querySelector(".fw-preview-stage")?.textContent ?? "").replace(
      /\s+/g,
      " ",
    ),
  );
  writeLive(5);
  const staleUp = await waitFor(
    () =>
      page.evaluate(
        () => !!document.querySelector(".fw-preview-layout .fw-preview-stale"),
      ),
    { timeout: 12000, interval: 300, label: "弹窗版本提示" },
  )
    .then(() => true)
    .catch(() => false);
  const dialogBeforeRefresh = await page.evaluate(() =>
    (document.querySelector(".fw-preview-stage")?.textContent ?? "").replace(
      /\s+/g,
      " ",
    ),
  );
  const refreshClicked = await clickByText("刷新预览");
  const dialogV5 = await waitFor(
    async () => {
      const text = await page.evaluate(() =>
        (
          document.querySelector(".fw-preview-stage")?.textContent ?? ""
        ).replace(/\s+/g, " "),
      );
      return text.includes("VERSION=5") ? text : null;
    },
    { timeout: 20000, label: "弹窗刷新 V5" },
  ).catch(async () =>
    page.evaluate(() =>
      (document.querySelector(".fw-preview-stage")?.textContent ?? "").replace(
        /\s+/g,
        " ",
      ),
    ),
  );
  const stageCount = await page.evaluate(
    () => document.querySelectorAll(".fw-preview-stage").length,
  );
  await closeDialog();
  record(
    "13 弹窗文件版本刷新",
    dialogV3.includes("VERSION=3") &&
      staleUp === true &&
      dialogBeforeRefresh.includes("VERSION=3") &&
      !dialogBeforeRefresh.includes("VERSION=5") &&
      !!refreshClicked &&
      String(dialogV5).includes("VERSION=5") &&
      stageCount === 1,
    `初始 V3=${dialogV3.includes("VERSION=3")}；提示=${staleUp}；刷新前仍 V3=${dialogBeforeRefresh.includes("VERSION=3")}；刷新按钮=${JSON.stringify(refreshClicked)}；刷新后 V5=${String(dialogV5).includes("VERSION=5")}；播放器/舞台数=${stageCount}`,
    await shot("13-dialog-refresh"),
  );
  // ── R14.2.1：内嵌检查器多窗格与窗口尺寸（P2-04）─────────────────────────
  // 15) 单窗格内联 + 1200px 宽窗格 + 720px 硬上限
  {
    const seeded = await seedTree({
      tree: singlePaneTree,
      paneIds: [PANE_ID],
      activePaneId: PANE_ID,
      previewWidth: 800,
      detailOpen: false,
      view: { width: 1400, height: 820 },
    });
    await clickRow("09-live.txt");
    await waitFor(() => page.evaluate(() => !!document.querySelector("#fw-preview-pane")), {
      timeout: 20000,
      label: "单窗格检查器",
    }).catch(() => false);
    const probe = await paneProbe();
    record(
      "15 单窗格内联 + 720px 上限",
      seeded.win.ok === true &&
        probe.panes === 1 &&
        probe.host === 0 &&
        probe.active === 0 &&
        probe.inspectorCount === 1 &&
        probe.overlay === false &&
        Math.abs(probe.width - 720) <= 2 &&
        probe.basis[0] >= 1150 &&
        Math.round(seeded.win.width) >= 1350,
      `窗口=${JSON.stringify(seeded.win)}；检查器=${JSON.stringify(probe)}（期望内联、窗格≈1200px、宽度=720）`,
      await shot("15-single-inline"),
    );
  }
  // 16) 双窗格：活动窗格切换，检查器只跟随一个窗格，旧媒体释放
  {
    const seeded = await seedTree({
      tree: SPLIT_TWO,
      paneIds: ["pane-l", "pane-r"],
      activePaneId: "pane-l",
      previewWidth: 360,
      view: { width: 1600, height: 900 },
    });
    await clickRowInPane(0, "07-tone.wav");
    await waitFor(
      () =>
        page.evaluate(() => !!document.querySelector("#fw-preview-pane .fw-preview-audio")),
      { timeout: 20000, label: "左窗格音频检查器" },
    ).catch(() => false);
    const left = await paneProbe();
    const leftToken = await page.evaluate(
      () => document.querySelector("#fw-preview-pane .fw-preview-audio-el")?.src ?? null,
    );
    const tokenBefore = await probeMediaToken(leftToken);

    await clickRowInPane(1, "09-live.txt");
    await sleep(700);
    const right = await paneProbe();
    const tokenAfter = await probeMediaToken(leftToken);
    const rightText = await panelText();
    record(
      "16 双窗格活动切换",
      seeded.win.ok === true &&
        left.active === 0 &&
        left.host === 0 &&
        left.inspectorCount === 1 &&
        right.active === 1 &&
        right.host === 1 &&
        right.inspectorCount === 1 &&
        right.tabCount === 1 &&
        right.panelCount === 1 &&
        right.audio === 0 &&
        tokenBefore.ok === true &&
        tokenAfter.ok === false &&
        String(rightText).includes("VERSION=5"),
      `窗口=${JSON.stringify(seeded.win)}；左=${JSON.stringify(left)}；右=${JSON.stringify(right)}；token 前=${JSON.stringify(tokenBefore)} 后=${JSON.stringify(tokenAfter)}；右侧正文=${String(rightText).slice(0, 80)}`,
      await shot("16-two-panes"),
    );
  }
  // 17) 四宫格：依次激活四个窗格，检查器始终唯一且只在一个窗格
  {
    const seeded = await seedTree({
      tree: SPLIT_QUAD,
      paneIds: ["pane-1", "pane-2", "pane-3", "pane-4"],
      activePaneId: "pane-1",
      previewWidth: 360,
      view: { width: 1600, height: 960 },
    });
    const names = ["07-tone.wav", "09-live.txt", "08-long.txt", "10-clip.mp4"];
    const steps = [];
    for (let index = 0; index < 4; index += 1) {
      await clickRowInPane(index, names[index]);
      await sleep(500);
      const probe = await paneProbe();
      steps.push({ index, probe });
    }
    const allOk = steps.every(
      (step) =>
        step.probe.active === step.index &&
        step.probe.host === step.index &&
        step.probe.inspectorCount === 1 &&
        step.probe.tabCount === 1 &&
        step.probe.panelCount === 1,
    );
    record(
      "17 四宫格活动切换",
      seeded.win.ok === true && steps[0].probe.panes === 4 && allOk,
      `窗口=${JSON.stringify(seeded.win)}；逐步=${JSON.stringify(steps.map((s) => ({ i: s.index, a: s.probe.active, h: s.probe.host, n: s.probe.inspectorCount })))}`,
      await shot("17-quad"),
    );
  }
  // 18) 窄窗格（<900px）退回浮层：380px 上限、无拖拽条
  {
    const seeded = await seedTree({
      tree: { ...SPLIT_TWO, ratio: 0.2 },
      paneIds: ["pane-l", "pane-r"],
      activePaneId: "pane-l",
      previewWidth: 360,
      previewOpen: false,
      view: { width: 1200, height: 760 },
    });
    // 窄窗格里浮层会盖满整个窗格，真实用户也是先选文件再按 Alt+P 打开检查器。
    await clickRowInPane(0, "09-live.txt");
    await sleep(400);
    await page.keyboard.press("Alt+p");
    await sleep(900);
    const probe = await paneProbe();
    record(
      "18 窄窗格浮层（380px 上限）",
      seeded.win.ok === true &&
        probe.host === 0 &&
        probe.inspectorCount === 1 &&
        probe.overlay === true &&
        probe.width > 0 &&
        probe.width <= 380 &&
        probe.resizer === 0,
      `窗口=${JSON.stringify(seeded.win)}；检查器=${JSON.stringify(probe)}（期望 is-overlay、≤380、无 resize 条）`,
      await shot("18-overlay"),
    );
  }
  // 19) 窗口尺寸变化：内联 ↔ 浮层实时切换，恢复后仍内联且宽度回到持久化值
  {
    const seeded = await seedTree({
      tree: singlePaneTree,
      paneIds: [PANE_ID],
      activePaneId: PANE_ID,
      previewWidth: 360,
      detailOpen: false,
      view: { width: 1400, height: 820 },
    });
    await clickRow("09-live.txt");
    await sleep(500);
    const wide = await paneProbe();
    const narrowWin = await resizeWindow(820, 780);
    await sleep(800);
    const narrow = await paneProbe();
    const wideWin = await resizeWindow(1400, 820);
    await sleep(800);
    const restored = await paneProbe();
    record(
      "19 窗口尺寸变化",
      seeded.win.ok === true &&
        narrowWin.ok === true &&
        wideWin.ok === true &&
        wide.overlay === false &&
        narrow.overlay === true &&
        narrow.width > 0 &&
        narrow.width <= 380 &&
        restored.overlay === false &&
        Math.abs(restored.width - 360) <= 2,
      `宽Win=${JSON.stringify(seeded.win)}；宽=${JSON.stringify(wide)}；窄(${JSON.stringify(narrowWin)})=${JSON.stringify(narrow)}；恢复(${JSON.stringify(wideWin)})=${JSON.stringify(restored)}`,
      await shot("19-window-resize"),
    );
  }
  // 14) 运行期错误（全部操作后）
  // token 探针会故意请求已释放的 URL，WebView2 会打印 404 资源错误；只保留其余错误。
  const probe404 = consoleErrors.filter((message) =>
    /Failed to load resource:.*404/.test(message),
  ).length;
  const unexpectedConsole = consoleErrors.filter(
    (message) => !/Failed to load resource:.*404/.test(message),
  );
  record(
    "14 运行期错误",
    pageErrors.length === 0 && unexpectedConsole.length === 0,
    `pageerror=${pageErrors.length} 非预期 console.error=${unexpectedConsole.length}（另有 token 探针预期 404 ${probe404} 条）${unexpectedConsole.length ? ` 首条=${unexpectedConsole[0]}` : ""}`,
    null,
  );
} catch (err) {
  record(
    "EXCEPTION",
    false,
    String(err?.stack ?? err).slice(0, 600),
    await shot("99-failure").catch(() => null),
  );
} finally {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const typecheck = await runTypecheckLog();
  const provenance = collectProvenance();
  provenance.run.finishedAt = new Date().toISOString();
  provenance.run.passed = passed;
  provenance.run.failed = failed;
  provenance.typecheck = typecheck;
  fs.writeFileSync(
    path.join(ROOT, "provenance.json"),
    `${JSON.stringify(provenance, null, 2)}\n`,
  );
  const lines = [];
  lines.push(
    RELEASE
      ? `# R14.2.1 文件预览缺陷收敛 · 候选 Release 包桌面验收（${stamp}）`
      : `# R14.2.1 文件预览缺陷收敛 · Dev 桌面验收（${stamp}）`,
  );
  lines.push("");
  lines.push(
    RELEASE
      ? `- 结论：**候选包功能验收${failed === 0 ? "通过" : "不通过"}**（基于候选包，非正式 buildId；不推进 Release 状态机）`
      : `- 结论：**Dev 功能验收${failed === 0 ? "通过" : "不通过"}**（不推进 Release 状态机，不生成 buildId）`,
  );
  lines.push(
    RELEASE
      ? "- 前端来源：生产 `dist/`（release 包内置，无 Vite）"
      : `- 前端来源：Vite ${VITE_PORT}（本脚本${viteOwned ? "自行启动，结束关闭" : "未启动也未关闭"}）`,
  );
  lines.push(
    `- 二进制：\`${path.relative(REPO, EXE)}\`（${fs.statSync(EXE).mtime.toISOString()}）`,
  );
  if (RELEASE) {
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256")
      .update(fs.readFileSync(EXE))
      .digest("hex")
      .toUpperCase();
    lines.push(`- 二进制 SHA256：\`${sha}\``);
  }
  lines.push(`- 数据目录（隔离）：\`${DATA}\``);
  lines.push(
    `- CDP 端口：${CDP_PORT || "-"}；窗口：原生 WebView2（非浏览器、非 jsdom）`,
  );
  if (viewport)
    lines.push(
      `- 工作台视口：${viewport.width}×${viewport.height} CSS px，devicePixelRatio=${viewport.dpr}`,
    );
  lines.push("");
  lines.push("## 来源指纹（P3-02 可追溯性）");
  lines.push(
    provenance.git.available
      ? `- Git HEAD：\`${provenance.git.head}\``
      : `- Git HEAD：未记录（${provenance.git.note}）`,
  );
  if (provenance.git.available && provenance.git.headChanged) {
    lines.push(
      `- HEAD 变化：\`${provenance.git.headAtStart}\` → \`${provenance.git.headAtEnd}\`（并行 Agent 提交；本轮指纹以后者为准）`,
    );
  }
  if (provenance.git.available) {
    lines.push(
      provenance.git.dirty
        ? `- 工作区脏状态：dirty（${provenance.git.statusEntries.length} 项，逐条见 \`git-status.txt\`）`
        : "- 工作区脏状态：clean",
    );
    lines.push(
      provenance.git.diffSha256
        ? `- HEAD↔工作区差异 SHA256：\`${provenance.git.diffSha256}\`（未跟踪文件 ${provenance.git.untrackedCount} 个）`
        : `- HEAD↔工作区差异 SHA256：未生成（${provenance.git.note}）`,
    );
    if (provenance.git.diffAlgorithm)
      lines.push(`- 差异指纹算法：${provenance.git.diffAlgorithm}`);
  }
  lines.push(
    provenance.binary.exists
      ? `- 二进制 SHA256：\`${provenance.binary.sha256}\`（\`${provenance.binary.path}\`）`
      : `- 二进制 SHA256：未记录（\`${provenance.binary.path}\` 不存在，不做推测）`,
  );
  lines.push(
    `- Vite 实际地址：${provenance.vite.actualUrl ? `\`${provenance.vite.actualUrl}\`` : "未记录（未吸附到应用页面）"}（配置端口 ${provenance.vite.configuredPort}，${provenance.vite.ownedByScript ? "本脚本启动" : "复用已有实例"}）`,
  );
  lines.push(
    `- 测试时间：开始 ${provenance.run.startedAt} / 结束 ${provenance.run.finishedAt}`,
  );
  lines.push(`- 测试结果：PASS ${passed} / FAIL ${failed}（共 ${results.length} 项）`);
  lines.push(
    typecheck.requested
      ? `- typecheck：独立 \`${typecheck.logFile}\`，exit=${typecheck.exitCode}`
      : "- typecheck：未执行（本轮未设置 `FW_TYPECHECK=1`，不产出 typecheck.log）",
  );
  lines.push("- 机器可读副本：`provenance.json`");
  lines.push("");
  lines.push("| 检查项 | 结果 | 证据 |");
  lines.push("|---|---|---|");
  for (const r of results) {
    const shotRel = r.shot ? `\`screenshots/${path.basename(r.shot)}\`` : "-";
    lines.push(
      `| ${r.name} | ${r.ok ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "\\|").slice(0, 400)} ${shotRel} |`,
    );
  }
  lines.push("");
  lines.push("## 未验证（本脚本范围外）");
  lines.push("- 系统 DPI 缩放 / 多显示器 / 真实滚动帧率（需人工真机走查）");
  lines.push("- 弹窗错误 toast（需构造默认程序不可用场景，已由单测覆盖）");
  lines.push(
    "- 干净 `npm run build`（构建守卫仍会拦截，见 docs/acceptance §14.6）",
  );
  lines.push("");
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`);
  log(`汇总：PASS ${passed} / FAIL ${failed} → ${SUMMARY}`);
  if (KEEP) {
    log("--keep：保留 GUI 与页面连接");
  } else {
    await page?.close?.().catch(() => {});
    await browser?.close?.().catch(() => {});
    if (gui) {
      try {
        gui.kill();
        log(`已关闭本脚本启动的 GUI pid=${gui.pid}`);
      } catch {
        /* 已退出 */
      }
    }
  }
  if (viteOwned && vite) {
    try {
      vite.kill();
    } catch {
      /* 已退出 */
    }
  }
  process.exit(failed === 0 ? 0 : 1);
}

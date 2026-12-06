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
    // 上一轮脚本退出时它自己拉起的 Vite 可能仍在关闭中：二次确认，避免附着到将死进程。
    await sleep(500);
    if (await portOpen(port)) {
      log(`复用已运行的 Vite ${port}（不启动、不关闭）`);
      return;
    }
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
  await waitFor(() => portOpen(port), { timeout: 120000, label: `Vite ${port}` });
  // 预热：首次模块请求会触发依赖预构建，避免种子阶段 reload 卡在 30s 默认超时。
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    await fetch(`http://127.0.0.1:${port}/src/main.tsx`);
  } catch {}
  log(`Vite ${port} 由本脚本启动 pid=${vite.pid}`);
}
async function reloadPage() {
  const opts = { waitUntil: "domcontentloaded", timeout: 90000 };
  try {
    await page.reload(opts);
    return;
  } catch (e) {
    if (!/ERR_CONNECTION_REFUSED/.test(String(e))) throw e;
    log("Vite 连接被拒（上一轮 Vite 进程退出中）：重启 Vite 后重试 reload");
    vite = null;
    viteOwned = false;
    await ensureVite(VITE_PORT);
    await page.reload(opts);
  }
}
/** 从 gui.log 抽取 Rust 预检失败时使用的 devUrl 端口（二进制内嵌的 devUrl）。 */function preflightFailurePort() {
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
  await reloadPage();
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
  await reloadPage();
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
  await reloadPage();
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
  // ── Phase 1A：P0 已实现项的原生验收（2026-11-27）──────────────────────────
  // 数据集：1k / 5k / 25k 目录按需生成，带 marker 幂等跳过。
  const BIG = {
    k1: path.join(FIXTURES, "many-1000"),
    k5: path.join(FIXTURES, "many-5000"),
    k25: path.join(FIXTURES, "many-25000"),
    paste1: path.join(FIXTURES, "paste-target"),
    paste2: path.join(FIXTURES, "paste-target-2"),
  };
  function ensureDirWithFiles(dir, count) {
    const marker = path.join(dir, `.ready-${count}`);
    if (fs.existsSync(marker)) {
      // 夹具会被拖拽/剪切用例真实搬走文件：条目数不足即重建，避免跨轮次互相污染。
      try {
        // marker 也占一个条目，因此完整集合应为 count + 1。
        if (fs.readdirSync(dir).length >= count + 1) return { dir, count, cached: true };
      } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const startedAt = Date.now();
    for (let index = 0; index < count; index += 1) {
      const name = `item-${String(index + 1).padStart(5, "0")}.txt`;
      fs.writeFileSync(path.join(dir, name), "");
    }
    fs.writeFileSync(marker, `${count}\n`);
    return { dir, count, cached: false, ms: Date.now() - startedAt };
  }
  const fixtureStart = Date.now();
  const k1 = ensureDirWithFiles(BIG.k1, 1000);
  const k5 = ensureDirWithFiles(BIG.k5, 5000);
  const k25 = ensureDirWithFiles(BIG.k25, 25000);
  fs.rmSync(BIG.paste1, { recursive: true, force: true });
  fs.rmSync(BIG.paste2, { recursive: true, force: true });
  fs.mkdirSync(BIG.paste1, { recursive: true });
  fs.mkdirSync(BIG.paste2, { recursive: true });
  log(
    `大数据集：1k ${k1.cached ? "缓存" : `${k1.ms}ms`} / 5k ${k5.cached ? "缓存" : `${k5.ms}ms`} / 25k ${k25.cached ? "缓存" : `${k25.ms}ms`}，总计 ${Date.now() - fixtureStart}ms`,
  );

  const splitSeed = await seedTree({
    tree: SPLIT_TWO,
    paneIds: ["pane-l", "pane-r"],
    activePaneId: "pane-l",
    detailOpen: false,
    previewOpen: false,
    view: { width: 1400, height: 820 },
  });
  const paneAt = (index) => page.locator(".fw-pane").nth(index);
  const paneFacts = async () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll(".fw-pane")).map((pane) => {
        const active = pane.classList.contains("is-active");
        const rows = pane.querySelectorAll(".fw-row").length;
        const dirs = pane.querySelectorAll(".fw-dir-row").length;
        const crumb = (pane.querySelector(".fw-crumbs")?.textContent ?? "")
          .replace(/\s+/g, " ")
          .trim();
        const sel = pane.querySelectorAll(".fw-row.is-selected").length;
        const selectionText = (
          pane.querySelector(".fw-selection-count")?.textContent ??
          pane.querySelector(".fw-status-count")?.textContent ??
          ""
        )
          .replace(/\s+/g, " ")
          .trim();
        return { active, rows, dirs, crumb, sel, selectionText };
      }),
    );
  const selectedCount = async (index) =>
    paneAt(index).evaluate(
      (pane) => pane.querySelectorAll(".fw-row.is-selected").length,
    );
  const rowCount = async (index) =>
    paneAt(index).evaluate((pane) => pane.querySelectorAll(".fw-row").length);
  async function dblclickDir(index, name) {
    const dir = paneAt(index)
      .locator('.fw-row[data-fw-kind="dir"]', { hasText: name })
      .first();
    await dir.dblclick({ timeout: 15000 });
    await sleep(400);
  }
  /** 用地址栏直达目录：比双击更可控，避免行未渲染/排序位置导致的偶发失败。 */
  async function goToDir(index, dirPath) {
    const pane = paneAt(index);
    await pane
      .locator(".fw-crumbs-inner")
      .first()
      .click({ position: { x: 6, y: 6 }, timeout: 10000 })
      .catch(() => {});
    let input = pane.locator(".fw-path-input").first();
    if (!(await input.isVisible().catch(() => false))) {
      await pane.locator(".fw-path-browse").first().click({ timeout: 10000 }).catch(() => {});
      input = pane.locator(".fw-path-input").first();
    }
    await input.click({ timeout: 10000 });
    await input.fill(dirPath, { timeout: 10000 });
    await input.press("Enter");
    const ok = await waitFor(
      async () => {
        const facts = await paneFacts();
        return (facts[index]?.crumb ?? "").includes(path.basename(dirPath))
          ? facts
          : null;
      },
      { timeout: 30000, interval: 250, label: `窗格 ${index} 进入 ${path.basename(dirPath)}` },
    ).catch(() => null);
    return ok;
  }
  /** 激活窗格：点 .fw-body 表头空白区（onBodyPointerDown 会 setActivePane，且不触发框选/选择）。 */
  async function activatePane(index) {
    const pane = paneAt(index);
    const body = pane.locator(".fw-body").first();
    if ((await body.count()) > 0) {
      const box = await body.boundingBox({ timeout: 5000 });
      if (box) {
        await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + 14);
        await sleep(200);
      }
    } else {
      // 空目录只有 .fw-body-empty（无 onBodyPointerDown），空白左键不会激活窗格；
      // 用空白右键（onBodyContextMenu 会 setActivePane）再 Escape 收起菜单。
      const empty = pane.locator(".fw-body-empty").first();
      const box = await empty.boundingBox({ timeout: 5000 });
      if (box) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
          button: "right",
        });
        await sleep(250);
        await page.keyboard.press("Escape");
        await sleep(150);
      }
    }
    return pane.evaluate((el) => el.className.includes("is-active"));
  }
  async function clickRowAt(index, name) {
    const row = paneAt(index)
      .locator(".fw-row", { hasText: name })
      .first()
      .locator(".fw-row-name");
    await row.click({ timeout: 15000 });
    await sleep(250);
  }
  async function waitRows(index, atLeast) {
    return waitFor(
      async () => {
        const facts = await paneFacts();
        return (facts[index]?.rows ?? 0) >= atLeast ? facts : null;
      },
      { timeout: 30000, interval: 250, label: `窗格 ${index} 行数 ≥ ${atLeast}` },
    ).catch(() => null);
  }

  // 20) 两窗格布局 + 重启恢复（FW-LAYOUT-001）
  const beforeReload = await paneFacts();
  await reloadPage();
  await waitFor(
    () => page.evaluate(() => !!document.querySelector("#root")?.childElementCount),
    { timeout: 60000, label: "刷新后 React 挂载" },
  );
  await gotoFilesRoute();
  await waitRows(0, 3);
  const afterReload = await paneFacts();
  record(
    "20 两窗格布局 + 重启恢复",
    splitSeed.panes === 2 &&
      beforeReload.length === 2 &&
      afterReload.length === 2 &&
      afterReload[0].active === true &&
      afterReload[0].rows >= 3 &&
      afterReload[1].rows >= 3 &&
      afterReload[0].crumb.includes("fixtures"),
    `seed.panes=${splitSeed.panes}；刷新前 ${JSON.stringify(beforeReload.map((p) => ({ rows: p.rows, active: p.active })))}；刷新后 ${JSON.stringify(
      afterReload.map((p) => ({ rows: p.rows, active: p.active, crumb: p.crumb.slice(-40) })),
    )}`,
    await shot("20-layout-restore"),
  );

  // 21) 导航：进入子目录 → 上一级/后退/前进（FW-NAV-002）
  await goToDir(0, BIG.k1);
  await waitRows(0, 15);
  const inK1 = (await paneFacts())[0];
  await page.keyboard.press("Alt+ArrowLeft");
  await sleep(600);
  const backCrumb = (await paneFacts())[0].crumb;
  await page.keyboard.press("Alt+ArrowRight");
  await sleep(600);
  const fwdCrumb = (await paneFacts())[0].crumb;
  await page.keyboard.press("Alt+ArrowUp");
  await sleep(600);
  const upCrumb = (await paneFacts())[0].crumb;
  record(
    "21 导航：进入 / 后退 / 前进 / 上一级",
    inK1.crumb.includes("many-1000") &&
      inK1.rows >= 15 &&
      !backCrumb.includes("many-1000") &&
      fwdCrumb.includes("many-1000") &&
      upCrumb === backCrumb,
    `进入=${inK1.crumb.slice(-40)} rows=${inK1.rows}；后退=${backCrumb.slice(-40)}；前进=${fwdCrumb.slice(-40)}；上一级=${upCrumb.slice(-40)}`,
    await shot("21-navigation"),
  );

  // 22) 选择：单选 / Ctrl 多选 / Shift 区间 / Ctrl+A 全选（FW-SELECT-001）
  await waitRows(0, 3);
  await clickRowAt(0, "07-tone.wav");
  const single = await selectedCount(0);
  await page.keyboard.down("Control");
  await clickRowAt(0, "08-long.txt");
  await page.keyboard.up("Control");
  const ctrlCount = await selectedCount(0);
  await page.keyboard.down("Shift");
  await clickRowAt(0, "10-clip.mp4");
  await page.keyboard.up("Shift");
  const shiftCount = await selectedCount(0);
  await paneAt(0).locator(".fw-pane-body").first().click({ position: { x: 8, y: 8 } }).catch(() => {});
  await page.keyboard.down("Control");
  await page.keyboard.press("a");
  await page.keyboard.up("Control");
  await sleep(300);
  const allCount = await selectedCount(0);
  const facts22 = (await paneFacts())[0];
  record(
    "22 选择：单选 / Ctrl / Shift / 全选",
    single === 1 &&
      ctrlCount === 2 &&
      shiftCount >= 3 &&
      allCount >= 3 &&
      allCount >= shiftCount &&
      facts22.selectionText.includes("已选"),
    `单选=${single} Ctrl=${ctrlCount} Shift=${shiftCount} 全选=${allCount}；状态栏=${JSON.stringify(facts22.selectionText)}`,
    await shot("22-selection"),
  );

  // 23) 框选：真实指针拖出矩形，命中行即选中（FW-SELECT-002）
  await page.keyboard.press("Escape");
  await sleep(200);
  const bodyBox = await paneAt(0).locator(".fw-pane-body").first().boundingBox();
  if (bodyBox) {
    const startX = bodyBox.x + bodyBox.width - 30;
    const startY = bodyBox.y + bodyBox.height - 16;
    const endX = bodyBox.x + 20;
    const endY = bodyBox.y + 40;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 40, startY - 60, { steps: 8 });
    const marqueeVisible = await page.evaluate(
      () => !!document.querySelector(".fw-marquee"),
    );
    await page.mouse.move(endX, endY, { steps: 18 });
    await page.mouse.up();
    await sleep(400);
    const marqueeSel = await selectedCount(0);
    record(
      "23 框选：矩形命中行",
      marqueeVisible && marqueeSel >= 1,
      `拖拽中 .fw-marquee=${marqueeVisible}；松开后选中=${marqueeSel}`,
      await shot("23-marquee"),
    );
  } else {
    record("23 框选：矩形命中行", false, "未取得 .fw-pane-body 几何", await shot("23-marquee"));
  }

  // 24) 25k 目录：首屏 / 虚拟化 / 分页提示（不逐页加载到 25000 项）
  await page.keyboard.press("Escape");
  const navStartedAt = Date.now();
  const k25Nav = await goToDir(0, BIG.k25);
  await waitRows(0, 20);
  const k25Facts = k25Nav;
  const firstPaintMs = Date.now() - navStartedAt;
  const domRows = await page.evaluate(
    () => document.querySelectorAll(".fw-pane")[0]?.querySelectorAll(".fw-row").length ?? 0,
  );
  const hasMore = await page.evaluate(
    () => !!document.querySelector(".fw-pane .fw-status-loadMore, .fw-pane .fw-status-truncated"),
  );
  const scrolled = await page.evaluate(() => {
    const pane = document.querySelector(".fw-pane");
    if (!pane) return null;
    const candidates = Array.from(pane.querySelectorAll("*"))
      .filter((el) => el.scrollHeight > el.clientHeight + 8)
      .sort((a, b) => b.scrollHeight - a.scrollHeight);
    const el = candidates[0];
    if (!el) return { found: false, top: 0, height: 0, cls: "" };
    el.scrollTop = el.scrollHeight;
    return { found: true, cls: String(el.className).slice(0, 60), top: el.scrollTop, height: el.scrollHeight };
  });
  await sleep(700);
  const bottomRows = await page.evaluate(() => {
    const pane = document.querySelector(".fw-pane");
    const names = Array.from(pane?.querySelectorAll(".fw-row .fw-row-name") ?? []).map(
      (el) => el.textContent ?? "",
    );
    return { names: names.slice(-3), dom: names.length };
  });
  record(
    "24 25k 目录：首屏 / 虚拟化 / 分页提示",
    !!k25Facts &&
      firstPaintMs < 10000 &&
      domRows >= 20 &&
      domRows < 800 &&
      hasMore &&
      scrolled?.found &&
      scrolled?.top > 0 &&
      bottomRows.dom < 800,
    `首屏=${firstPaintMs}ms；DOM行=${domRows}；滚到底 top=${scrolled?.top}/${scrolled?.height}；加载更多提示=${hasMore}；末尾=${JSON.stringify(bottomRows.names)}`,
    await shot("24-25k"),
  );

  // 25) 剪贴板：复制 → 粘贴、剪切 → 粘贴（FW-FILE-001/002/003/004 原生链路）
  await goToDir(0, FIXTURES);
  await waitRows(0, 3);
  const pasteNav = await goToDir(1, BIG.paste1);
  await waitRows(1, 0);
  const srcFacts = (await paneFacts())[0];
  await clickRowAt(0, "07-tone.wav").catch(() => {});
  const selBeforeCopy = await selectedCount(0);
  await page.keyboard.down("Control");
  await page.keyboard.press("c");
  await page.keyboard.up("Control");
  await sleep(400);
  const copyToast = await page.evaluate(() => {
    const text = document.body.innerText;
    return {
      copy: /已复制 \d+ 项/.test(text),
      cut: /已剪切 \d+ 项/.test(text),
      sample: text.slice(-260),
    };
  });
  const copyActive = await activatePane(1);
  const pasteEnv = await page.evaluate(() => ({
    panes: Array.from(document.querySelectorAll(".fw-pane")).map((p) => p.className),
  }));
  await page.keyboard.down("Control");
  await page.keyboard.press("v");
  await page.keyboard.up("Control");
  await sleep(600);
  const pasteToast = await page.evaluate(() => document.body.innerText.slice(-160));
  const copyStat = await waitFor(
    async () => {
      const res = await invoke("fs_stat", {
        paths: [path.join(BIG.paste1, "07-tone.wav")],
      });
      return res.ok && res.value?.[0]?.exists ? res.value[0] : null;
    },
    { timeout: 25000, interval: 400, label: "粘贴目标文件出现" },
  ).catch(() => null);
  const pasteListing = await invoke("fs_list_dir", {
    path: BIG.paste1,
    showHidden: false,
    offset: 0,
  });
  const cutNav = await goToDir(1, BIG.paste2);
  await clickRowAt(0, "07-tone.wav");
  await page.keyboard.down("Control");
  await page.keyboard.press("x");
  await page.keyboard.up("Control");
  await sleep(300);
  const cutVisual = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll(".fw-pane .fw-row")).find((r) =>
      (r.querySelector(".fw-row-name")?.textContent ?? "").includes("07-tone.wav"),
    );
    return row
      ? { cls: row.className, cut: row.classList.contains("is-cut") }
      : null;
  });
  const cutActive = await activatePane(1);
  await page.keyboard.down("Control");
  await page.keyboard.press("v");
  await page.keyboard.up("Control");
  const moveStat = await waitFor(
    async () => {
      const res = await invoke("fs_stat", {
        paths: [path.join(FIXTURES, "07-tone.wav"), path.join(BIG.paste2, "07-tone.wav")],
      });
      const [source, target] = res.ok ? res.value ?? [] : [];
      return target?.exists && !source?.exists ? { source, target } : null;
    },
    { timeout: 25000, interval: 400, label: "剪切粘贴完成" },
  ).catch(() => null);
  record(
    "25 剪贴板：复制粘贴 + 剪切粘贴",
    !!pasteNav && copyActive && !!copyStat && !!cutVisual?.cut && cutActive && !!moveStat,
    `源窗格=${JSON.stringify((srcFacts?.crumb ?? "").slice(-26))} 选中=${selBeforeCopy} 复制提示=${JSON.stringify(copyToast && { copy: copyToast.copy })}；激活目标=${copyActive}/${cutActive}；粘贴前窗格=${JSON.stringify(pasteEnv.panes)}；粘贴后正文=${JSON.stringify(pasteToast)}；目标窗格=${JSON.stringify((pasteNav?.[1]?.crumb ?? "").slice(-26))}→${JSON.stringify((cutNav?.[1]?.crumb ?? "").slice(-26))}；复制后目标存在=${!!copyStat}；paste目录=${JSON.stringify((pasteListing.value?.entries ?? []).map((e) => e.name).slice(0, 5))}；剪切态=${JSON.stringify(cutVisual)}；剪切后源消失且目标存在=${!!moveStat}`,
    await shot("25-clipboard"),
  );
  // 26) 应用内拖拽：跨窗格移动（FW-DRAG-001）
  await goToDir(0, BIG.k1);
  await waitRows(0, 10);
  await goToDir(1, BIG.paste2);
  await waitRows(1, 1);
  await clickRowAt(0, "item-00001.txt");
  const dragName = paneAt(0)
    .locator(".fw-row", { hasText: "item-00001.txt" })
    .first()
    .locator(".fw-row-name");
  const fromBox = await dragName.boundingBox({ timeout: 10000 });
  const toBox = await paneAt(1).locator(".fw-body").first().boundingBox({ timeout: 10000 });
  let dragHint = false;
  if (fromBox && toBox) {
    await page.mouse.move(fromBox.x + 24, fromBox.y + fromBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(fromBox.x + 44, fromBox.y + fromBox.height / 2, { steps: 4 });
    await page.mouse.move(toBox.x + toBox.width / 2, toBox.y + toBox.height * 0.72, { steps: 14 });
    await sleep(350);
    dragHint = await page.evaluate(() => !!document.querySelector(".fw-drop-center"));
    await page.mouse.up();
  }
  await sleep(500);
  const dragStat = await waitFor(
    async () => {
      const res = await invoke("fs_stat", {
        paths: [path.join(BIG.k1, "item-00001.txt"), path.join(BIG.paste2, "item-00001.txt")],
      });
      const [src, dst] = res.ok ? res.value ?? [] : [];
      return dst?.exists && !src?.exists ? { dst } : null;
    },
    { timeout: 25000, interval: 400, label: "拖拽移动完成" },
  ).catch(() => null);
  record(
    "26 应用内拖拽：跨窗格移动",
    !!fromBox && !!toBox && dragHint && !!dragStat,
    `源行=${!!fromBox} 目标区=${!!toBox} 拖拽中落点预览=${dragHint}；移动后源消失且目标存在=${!!dragStat}`,
    await shot("26-drag"),
  );

  // 27) 搜索条件：文本搜索 + 文件类型筛选 + 清空（FW-SEARCH-002）
  await waitRows(0, 20);
  const searchBox = paneAt(0).locator(".fw-searchbox input").first();
  await searchBox.fill("item-0001");
  await sleep(600);
  const searchRows = await rowCount(0);
  await paneAt(0)
    .locator('button[aria-label="筛选文件类型"]')
    .first()
    .click({ timeout: 10000 });
  await sleep(200);
  const filterBar = await page.evaluate(
    () => !!document.querySelector(".fw-pane .fw-filter-bar"),
  );
  await paneAt(0).locator(".fw-filter-chip", { hasText: "图片" }).first().click();
  await sleep(500);
  const imageRows = await rowCount(0);
  const imageEmpty = await page.evaluate(
    () => (document.querySelector(".fw-pane .fw-body-empty")?.textContent ?? "").trim(),
  );
  await paneAt(0).locator(".fw-filter-chip", { hasText: "文档" }).first().click();
  await sleep(500);
  const docRows = await rowCount(0);
  // .txt 的 category 是 text，没有独立筛选 chip；恢复“全部”再清空搜索。
  await paneAt(0).locator(".fw-filter-chip", { hasText: "全部" }).first().click();
  await sleep(400);
  await searchBox.click();
  await paneAt(0)
    .locator(".fw-searchbox button[aria-label]")
    .first()
    .click({ timeout: 5000 })
    .catch(() => {});
  await sleep(600);
  const clearedRows = await rowCount(0);
  record(
    "27 搜索条件：文本 + 类型筛选 + 清空",
    searchRows > 0 &&
      searchRows < 20 &&
      filterBar &&
      imageRows === 0 &&
      imageEmpty.length > 0 &&
      docRows === 0 &&
      clearedRows >= 20,
    `搜索“item-0001”行=${searchRows}；筛选栏=${filterBar}；图片筛选行=${imageRows} 空态=${JSON.stringify(imageEmpty.slice(0, 40))}；文档筛选行=${docRows}（.txt 属 text，无 chip）；恢复全部并清空搜索后行=${clearedRows}`,
    await shot("27-search"),
  );

  // 28) 内嵌检查器：选中文本 → Alt+P 开关 → 内容与详细信息（FW-PREVIEW-002）
  await goToDir(0, FIXTURES);
  await waitRows(0, 3);
  await clickRowAt(0, "08-long.txt");
  await page.keyboard.press("Alt+p");
  const inspector = await waitFor(
    async () =>
      page.evaluate(() => {
        const panel = document.getElementById("fw-preview-pane");
        if (!panel) return null;
        const text = panel.innerText;
        // 444 KB 文本读取是异步的：必须等到正文真正渲染，不能只看面板已出现。
        if (!text.includes("第 1 行")) return null;
        return {
          visible: panel.getBoundingClientRect().width > 0,
          text: text.slice(0, 200),
          hasFirstLine: true,
          hasDetailsTab: text.includes("详细信息"),
        };
      }),
    { timeout: 30000, interval: 400, label: "内嵌检查器正文" },
  ).catch(() => null);
  await page.keyboard.press("Alt+p");
  await sleep(500);
  const inspectorClosed = await page.evaluate(
    () => !document.getElementById("fw-preview-pane"),
  );
  record(
    "28 内嵌检查器：Alt+P 开关与内容",
    !!inspector?.visible && inspector?.hasFirstLine && inspector?.hasDetailsTab && inspectorClosed,
    `检查器=${JSON.stringify(inspector && { visible: inspector.visible, hasFirstLine: inspector.hasFirstLine, hasDetailsTab: inspector.hasDetailsTab })}；关闭后不存在=${inspectorClosed}；正文=${JSON.stringify((inspector?.text ?? "").slice(0, 120))}`,
    await shot("28-inspector"),
  );

  // 29) 操作预演：批量复制先预演，取消后不落盘（FW-OPS-003）
  await goToDir(0, BIG.k1);
  await waitRows(0, 20);
  await page.keyboard.press("Control+a");
  await sleep(300);
  const previewSelected = await selectedCount(0);
  await page.keyboard.down("Control");
  await page.keyboard.press("c");
  await page.keyboard.up("Control");
  await activatePane(1);
  await page.keyboard.down("Control");
  await page.keyboard.press("v");
  await page.keyboard.up("Control");
  const opPreview = await waitFor(
    async () =>
      page.evaluate(() => {
        const summary = document.querySelector(".fw-preview-summary");
        if (!summary) return null;
        return {
          text: (summary.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
          dialogText: (document.querySelector(".fw-preview-summary")?.closest("div[role=dialog]")?.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120),
        };
      }),
    { timeout: 20000, interval: 300, label: "操作预演弹窗" },
  ).catch(() => null);
  const cancelButton = page.locator("button", { hasText: "取消" }).last();
  await cancelButton.click({ timeout: 10000 }).catch(() => {});
  await sleep(600);
  const opDialogClosed = await page.evaluate(() => !document.querySelector(".fw-preview-summary"));
  const paste2After = await invoke("fs_list_dir", {
    path: BIG.paste2,
    showHidden: false,
    offset: 0,
  });
  record(
    "29 操作预演：批量复制确认门禁",
    previewSelected >= 20 && !!opPreview && opDialogClosed,
    `选中=${previewSelected}；预演摘要=${JSON.stringify(opPreview?.text)}；取消后弹窗关闭=${opDialogClosed}；目标目录=${JSON.stringify((paste2After.value?.entries ?? []).map((e) => e.name))}`,
    await shot("29-op-preview"),
  );
  // 30) 剪贴板状态：剪切横幅 + 行内剪切态 + 取消剪切（FW-FILE-004）
  await clickRowAt(0, "item-00003.txt");
  await page.keyboard.down("Control");
  await page.keyboard.press("x");
  await page.keyboard.up("Control");
  await sleep(400);
  const cutState = await waitFor(
    async () =>
      page.evaluate(() => {
        const banner = document.querySelector(".fw-cut-banner");
        const row = Array.from(document.querySelectorAll(".fw-pane .fw-row")).find((r) =>
          (r.querySelector(".fw-row-name")?.textContent ?? "").includes("item-00003.txt"),
        );
        if (!banner || !row?.classList.contains("is-cut")) return null;
        return {
          banner: (banner.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
          rowCut: true,
        };
      }),
    { timeout: 15000, interval: 300, label: "剪切横幅与行内剪切态" },
  ).catch(() => null);
  await page
    .locator('.fw-cut-banner button[aria-label="取消剪切"]')
    .first()
    .click({ timeout: 10000 })
    .catch(() => {});
  await sleep(500);
  const cutCleared = await page.evaluate(() => {
    const banner = document.querySelector(".fw-cut-banner");
    return { bannerGone: !banner, cutRows: document.querySelectorAll(".fw-pane .fw-row.is-cut").length };
  });
  record(
    "30 剪贴板状态：剪切横幅与取消",
    !!cutState && cutCleared.bannerGone && cutCleared.cutRows === 0,
    `横幅=${JSON.stringify(cutState?.banner)}；行内剪切态=${!!cutState?.rowCut}；取消后横幅消失=${cutCleared.bannerGone} 剩余剪切行=${cutCleared.cutRows}`,
    await shot("30-clipboard-state"),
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
      ? `# Phase 1A 文件工作区 P0 原生验收 · 候选 Release 包（${stamp}）`
      : `# Phase 1A 文件工作区 P0 原生验收 · Dev（${stamp}）`,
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
  lines.push("## 边界与未验证");
  lines.push(
    "- 二进制为既有 debug 构建（页脚“构建 <commit>”）；前端经 Vite 使用工作区源码。本轮已核对 `src-tauri/src/file_workspace/` 与 `commands/file_workspace.rs` 自该构建提交起无差异，后端行为与工作区一致；其他 Rust 模块不在本项范围。",
  );
  lines.push("- 25k 目录只验证首屏、DOM 虚拟化与“加载更多”提示，未逐页点到 25000 项（手动分页，非本轮 P0 口径）。");
  lines.push("- 系统 DPI 缩放 / 多显示器 / 真实滚动帧率（需人工真机走查）。");
  lines.push("- 资源管理器拖入（OLE / 系统拖放）、系统剪贴板互通（未在本轮范围）。");
  lines.push("- Release buildId、安装包、升级/卸载、签名（本脚本只出 Dev 结论）。");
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



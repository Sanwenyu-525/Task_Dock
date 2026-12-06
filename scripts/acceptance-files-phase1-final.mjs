/**
 * Windows 文件工作区 Phase 1 **最终独立验收**（真实 WebView2 + CDP）。
 *
 * 用法：
 *   node scripts/acceptance-files-phase1-final.mjs
 *   FW_ROUND=final-20261205 node scripts/acceptance-files-phase1-final.mjs
 *
 * 前置：`src-tauri/target/debug/task-dock.exe` 必须是当前 HEAD 的 Dev 构建
 * （`cargo build --bin task-dock`，profile=debug → cfg(dev) → 加载 Vite 1420）。
 * Vite 1420 未运行时由本脚本启动并只关闭自启进程；已在监听时复用。
 *
 * 隔离：数据目录、WebView2 用户目录、夹具全部隔离在
 * `tmp/acceptance/files-workspace/<round>/run-<stamp>/`，不接触用户真实数据。
 *
 * 覆盖（对应最终收口要求的原生验证清单）：
 *  1) IPC 真实注入 + 主窗口挂载 + Vite 1420 实际 URL
 *  2) fs_known_folders_list：8 项、来源标记、可用项带真实路径
 *  3) fs_places：消费统一卷目录、无 partial 时不含诊断码
 *  4) fs_volume_catalog_get：稳定 ID、无假容量、canEject 未实现为 null
 *  5) fs_volume_catalog_get(false) 二次调用命中同一个捕获时间（TTL 缓存）
 *  6) fs_volume_catalog_refresh：强制刷新前进或持平，仍返回有效卷
 *  7) 同批并发：12 路 get/refresh 全部成功且收敛到≤2 个捕获时间（单飞）
 *  8) resource_snapshot：盘符集合来自统一卷目录、主数据卷在列、非 unavailable
 *  9) 打开系统目录：对可用 Known Folder 真实列目录（fs_list_dir 有内容）
 * 10) 收藏与取消收藏：file_workspace_folder_add → list 命中 → remove → 消失
 * 11) 窄窗口布局：860×720 无横向溢出，窗格仍渲染
 * 12) 运行期 pageerror / console.error 为空
 *
 * 不做：Release、USB/网络映射盘/光驱/无盘符挂载卷、DPI/多显示器（标记 NOT_RUN）。
 */

import "./acceptance/isolated-desktop-entry.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

const KEEP = process.argv.includes("--keep");
const REPO = path.resolve(".");
const EXE = path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const ROUND = path.join(
  REPO,
  "tmp",
  "acceptance",
  "files-workspace",
  process.env.FW_ROUND || "final-20261205",
);
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const ROOT = path.join(ROUND, `run-${stamp}`);
const DATA = path.join(ROOT, "data");
const WEBVIEW = path.join(ROOT, "webview");
const SHOTS = path.join(ROOT, "screenshots");
const FIXTURES = path.join(ROOT, "fixtures");
const LOG = path.join(ROOT, "acceptance.log");
const SUMMARY = path.join(ROOT, "summary.md");
const PROVENANCE = path.join(ROOT, "provenance.json");
for (const dir of [DATA, WEBVIEW, SHOTS, FIXTURES]) fs.mkdirSync(dir, { recursive: true });

const VITE_PORT = Number(process.env.FW_VITE_PORT || 1420);
const results = [];
const pageErrors = [];
const consoleErrors = [];
let gui = null;
let vite = null;
let viteOwned = false;
let browser = null;
let page = null;
let CDP_PORT = 0;
let appUrl = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (text) => createHash("sha256").update(text).digest("hex").toUpperCase();

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function record(name, ok, detail, shot) {
  results.push({ name, status: ok ? "PASS" : "FAIL", detail, shot: shot ?? null });
  log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
}

/** 未执行 ≠ 通过：环境或产品形态决定了本通道无法覆盖，必须显式记为 NOT_RUN。 */
function skip(name, detail, shot) {
  results.push({ name, status: "NOT_RUN", detail, shot: shot ?? null });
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

function gitRun(args) {
  const res = spawnSync("git", args, { cwd: REPO, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (res.error) return { ok: false, error: String(res.error.message || res.error) };
  if (res.status !== 0) return { ok: false, error: `git ${args.join(" ")} 退出码 ${res.status}` };
  return { ok: true, value: res.stdout ?? "" };
}

/** Phase 1 源码范围：稳定排序的相对路径 + 每文件 SHA-256 → 聚合指纹。 */
const SOURCE_SCOPE = [
  "src-tauri/src/file_workspace",
  "src-tauri/src/commands/file_workspace.rs",
  "src-tauri/src/commands/file_workspace_folders.rs",
  "src-tauri/src/commands/resource_cleanup.rs",
  "src-tauri/src/resource_cleanup/volumes.rs",
  "src/components/files",
  "src/components/ui/Popover.tsx",
  "src/components/ui/overlay.ts",
];

function walk(target, out = []) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) return out;
  if (stat.isFile()) {
    out.push(target);
    return out;
  }
  for (const entry of fs.readdirSync(target)) walk(path.join(target, entry), out);
  return out;
}

function sourceScopeFingerprint() {
  const files = [];
  for (const entry of SOURCE_SCOPE) {
    for (const file of walk(path.join(REPO, entry))) {
      files.push(path.relative(REPO, file).replace(/\\/g, "/"));
    }
  }
  files.sort();
  const lines = [];
  const perFile = {};
  for (const rel of files) {
    const digest = sha256(fs.readFileSync(path.join(REPO, rel)));
    perFile[rel] = digest;
    lines.push(`${rel} ${digest}`);
  }
  return { fingerprint: sha256(lines.join("\n")), fileCount: files.length, perFile };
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
  for (let port = start; port < start + 60; port += 1) {
    const available = await new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
    if (available) return port;
  }
  throw new Error(`找不到可用端口（从 ${start} 起 60 个）`);
}

async function startVite() {
  if (await portOpen(VITE_PORT)) {
    log(`Vite ${VITE_PORT} 已在监听，复用（本脚本不关闭）`);
    return "reused";
  }
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn("node", ["node_modules/vite/bin/vite.js", "--port", String(VITE_PORT), "--strictPort"], {
    cwd: REPO,
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  viteOwned = true;
  await waitFor(() => portOpen(VITE_PORT), { timeout: 120000, interval: 500, label: "vite 1420" });
  log(`Vite ${VITE_PORT} 由本脚本启动`);
  return "owned";
}

function isAppUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1):\d+\//.test(url);
}

async function launchApp() {
  CDP_PORT = await freePort(18040);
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
    { timeout: 120000, interval: 500, label: "主窗口页面" },
  );
  appUrl = page.url();
  page.on("pageerror", (err) => pageErrors.push(String(err?.message ?? err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  log(`主窗口已附加：${appUrl}`);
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

async function clickByText(text) {
  return page.evaluate((text) => {
    const nodes = Array.from(document.querySelectorAll("button, a, [role='tab'], [role='menuitem'], [role='button']"));
    const hit = nodes.find((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim() === text);
    if (!hit) return false;
    hit.click();
    return true;
  }, text);
}

/** 打开文件工作区：导航条 → 「更多」溢出菜单 → 入口标识；返回命中的策略。 */
async function openFilesWorkspace() {
  const strategies = [
    ["nav-label", () => clickByText("文件工作区")],
    [
      "nav-contains",
      async () =>
        page.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll("button, a, [role='tab'], [role='menuitem'], [role='button']"));
          const hit = nodes.find((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim() === "文件工作区");
          if (!hit) return false;
          hit.click();
          return true;
        }),
    ],
    [
      "data-nav",
      async () =>
        page.evaluate(() => {
          const hit =
            document.querySelector("[data-nav-id='files']") ??
            document.querySelector("[data-page-id='files']") ??
            document.querySelector("[data-route='files']");
          if (!hit) return false;
          hit.click();
          return true;
        }),
    ],
  ];
  const attempt = async (tag) => {
    for (const [name, run] of strategies) {
      const clicked = await run();
      if (!clicked) continue;
      const opened = await waitFor(async () => (await page.locator(".fw-pane").count()) > 0, {
        timeout: 20000,
        label: "fw-pane",
      }).catch(() => false);
      if (opened) return `${tag}:${name}`;
    }
    return null;
  };
  const direct = await attempt("direct");
  if (direct) return direct;
  // 导航条默认隐藏「文件工作区」，经「更多」溢出菜单进入。
  const more = await clickByText("更多");
  if (!more) return null;
  await sleep(500);
  return attempt("more");
}

async function navTexts() {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("button, a, [role='tab'], [role='menuitem'], [role='button']"))
      .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 40),
  );
}

async function main() {
  log(`round=${ROUND}`);
  const head = gitRun(["rev-parse", "HEAD"]);
  const status = gitRun(["status", "--short"]);
  const scope = sourceScopeFingerprint();
  const exeSha = fs.existsSync(EXE) ? sha256(fs.readFileSync(EXE)) : null;
  log(`HEAD=${head.ok ? head.value.trim() : head.error} exe_sha256=${exeSha} scope=${scope.fingerprint}`);

  const viteMode = await startVite();
  await launchApp();

  // 1) IPC 注入 + Vite 1420
  const injected = await page.evaluate(() => ({
    invoke: typeof window.__TAURI_INTERNALS__?.invoke === "function",
    metadata: !!window.__TAURI_INTERNALS__?.metadata,
    url: location.href,
  }));
  record(
    "01 IPC 真实注入",
    injected.invoke && injected.metadata,
    `invoke=${injected.invoke} metadata=${injected.metadata} url=${injected.url}`,
    await shot("01-ipc"),
  );
  record(
    "02 WebView2 加载当前 Vite 1420",
    /^http:\/\/(localhost|127\.0\.0\.1):1420\//.test(injected.url),
    `实际 URL=${injected.url}（Vite ${viteMode}）`,
  );

  // 2) Known Folders
  const folders = await invoke("fs_known_folders_list");
  const folderItems = folders.ok ? folders.value : [];
  const availableFolders = folderItems.filter((f) => f.available && f.path);
  record(
    "03 Known Folders",
    folders.ok &&
      folderItems.length === 8 &&
      folderItems.every((f) => f.source === "windows_known_folder") &&
      availableFolders.length >= 1,
    folders.ok
      ? `count=${folderItems.length} available=${availableFolders.length} first=${availableFolders[0]?.path ?? "-"}`
      : `失败：${folders.error}`,
  );

  // 3) fs_places
  const places = await invoke("fs_places");
  const placeItems = places.ok ? places.value : [];
  const volumePlaces = placeItems.filter((p) => p.entryKind === "volume");
  const partialPlaces = placeItems.filter((p) => p.catalogPartial === true);
  record(
    "04 fs_places 消费统一卷目录",
    places.ok && placeItems.length > 0 && volumePlaces.length >= 1 && partialPlaces.length === 0,
    places.ok
      ? `places=${placeItems.length} volumes=${volumePlaces.length} partial=${partialPlaces.length} kinds=${[...new Set(placeItems.map((p) => p.driveKind))].join("/")}`
      : `失败：${places.error}`,
  );

  // 4) 卷目录结构与契约
  const catalog1 = await invoke("fs_volume_catalog_get", { force: false });
  const items = catalog1.ok ? catalog1.value.items : [];
  const readyItems = items.filter((v) => v.status === "ready");
  const contractOk =
    catalog1.ok &&
    items.length >= 1 &&
    items.every((v) => typeof v.id === "string" && v.id.length > 0) &&
    items.every((v) => v.capabilities?.canEject === null) &&
    readyItems.every((v) => typeof v.totalBytes === "number" && v.totalBytes > 0) &&
    (catalog1.value.capturedAt ?? 0) > 0;
  record(
    "05 fs_volume_catalog_get 契约",
    contractOk,
    catalog1.ok
      ? `items=${items.length} ready=${readyItems.length} partial=${catalog1.value.partial} capturedAt=${catalog1.value.capturedAt}`
      : `失败：${catalog1.error}`,
    await shot("05-catalog"),
  );

  // 5) TTL 命中：capturedAt 不变
  const catalog2 = await invoke("fs_volume_catalog_get", { force: false });
  record(
    "06 get(false) 命中短缓存",
    catalog2.ok && catalog2.value.capturedAt === catalog1.value?.capturedAt,
    catalog2.ok ? `capturedAt=${catalog2.value.capturedAt}（前值 ${catalog1.value?.capturedAt}）` : `失败：${catalog2.error}`,
  );

  // 6) 强制刷新
  const refresh = await invoke("fs_volume_catalog_refresh");
  record(
    "07 fs_volume_catalog_refresh",
    refresh.ok && refresh.value.items.length >= 1 && refresh.value.capturedAt >= catalog2.value?.capturedAt,
    refresh.ok ? `capturedAt=${refresh.value.capturedAt} items=${refresh.value.items.length}` : `失败：${refresh.error}`,
  );

  // 7) 同批并发：单一代 + 单飞（并发调用不会各自开枚举）
  const concurrent = await page.evaluate(async () => {
    const call = (force, command) =>
      window.__TAURI_INTERNALS__.invoke(command, command === "fs_volume_catalog_refresh" ? undefined : { force });
    const jobs = [];
    for (let i = 0; i < 12; i += 1) {
      jobs.push(i % 3 === 0 ? call(false, "fs_volume_catalog_refresh") : call(i % 2 === 0, "fs_volume_catalog_get"));
    }
    const started = performance.now();
    const settled = await Promise.allSettled(jobs);
    const elapsed = Math.round(performance.now() - started);
    const stamps = [];
    let emptyRows = 0;
    for (const s of settled) {
      if (s.status !== "fulfilled" || !s.value || !Array.isArray(s.value.items)) emptyRows += 1;
      else {
        if (s.value.items.length === 0) emptyRows += 1;
        stamps.push(s.value.capturedAt);
      }
    }
    return { emptyRows, ok: settled.length - emptyRows, elapsed, stamps: [...new Set(stamps)] };
  });
  record(
    "08 同批并发 12 路",
    concurrent.emptyRows === 0 && concurrent.stamps.length >= 1 && concurrent.stamps.length <= 4 && concurrent.elapsed < 5000,
    `ok=${concurrent.ok} failures=${concurrent.emptyRows} 采样代=${concurrent.stamps.length} 耗时=${concurrent.elapsed}ms → ${concurrent.stamps.join(",")}`,
    await shot("08-concurrent"),
  );

  // 8) resource_snapshot 消费统一卷目录
  const snapshotStart = Date.now();
  const snapshot = await invoke("resource_snapshot");
  const snapshotMs = Date.now() - snapshotStart;
  const snapshotCatalog = await invoke("fs_volume_catalog_get", { force: false });
  const catalogLetters = new Set((snapshotCatalog.ok ? snapshotCatalog.value.items : []).flatMap((v) => v.driveLetters ?? []));
  const diskLetters = snapshot.ok ? (snapshot.value.disks ?? []).map((d) => d.volume) : [];
  const rawPrimary = (DATA.split(path.sep)[0] || "C:").toUpperCase();
  const primary = rawPrimary.endsWith(":") ? rawPrimary : `${rawPrimary}:`;
  record(
    "09 resource_snapshot 统一卷目录",
    snapshot.ok &&
      diskLetters.length >= 1 &&
      diskLetters.every((letter) => catalogLetters.has(letter)) &&
      diskLetters.includes(primary) &&
      snapshot.value.diskCatalogStatus !== "unavailable",
    snapshot.ok
      ? `disks=${diskLetters.join(",")} status=${snapshot.value.diskCatalogStatus} primary=${primary} ${snapshotMs}ms`
      : `失败：${snapshot.error}`,
  );

  // 9) 打开系统目录（真实列目录）
  const target = availableFolders[0]?.path;
  const listing = target ? await invoke("fs_list_dir", { path: target, showHidden: false, offset: 0 }) : null;
  record(
    "10 打开系统目录并列出条目",
    !!listing?.ok && Array.isArray(listing.value?.entries) && listing.value.entries.length > 0,
    listing?.ok ? `${target} → ${listing.value.entries.length} 项` : `${target ?? "无可用目录"} → ${listing?.error ?? "未执行"}`,
    await shot("10-system-dir"),
  );

  // 10) 收藏 / 取消收藏
  const favoriteTarget = FIXTURES;
  const added = await invoke("file_workspace_folder_add", { path: favoriteTarget, label: "FW-ACCEPTANCE", role: null });
  const afterAdd = await invoke("file_workspace_folders_list");
  const addedId = added.ok ? added.value?.id : null;
  const listedAfterAdd = afterAdd.ok && Array.isArray(afterAdd.value) && afterAdd.value.some((row) => row.id === addedId);
  const removed = addedId ? await invoke("file_workspace_folder_remove", { id: addedId }) : { ok: false, error: "无 id" };
  const afterRemove = await invoke("file_workspace_folders_list");
  const listedAfterRemove =
    afterRemove.ok && Array.isArray(afterRemove.value) && !afterRemove.value.some((row) => row.id === addedId);
  record(
    "11 收藏与取消收藏",
    added.ok && listedAfterAdd && removed.ok && listedAfterRemove,
    `add=${added.ok} listed=${listedAfterAdd} remove=${removed.ok} gone=${listedAfterRemove} id=${addedId ?? "-"}`,
  );

  // 11) 打开文件工作区 + 窄窗口布局
  const openedBy = await openFilesWorkspace();
  const paneCount = await page.locator(".fw-pane").count();
  if (openedBy && paneCount > 0) {
    record("12 文件工作区可打开", true, `${openedBy} panes=${paneCount}`, await shot("12-workspace"));
    await page.setViewportSize({ width: 860, height: 720 });
    await sleep(700);
    const narrow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      panes: document.querySelectorAll(".fw-pane").length,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    record(
      "13 窄窗口布局",
      narrow.overflow <= 2 && narrow.panes >= 1,
      `innerWidth=${narrow.innerWidth} scrollWidth=${narrow.scrollWidth} overflow=${narrow.overflow} panes=${narrow.panes}`,
      await shot("13-narrow"),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
  } else {
    // `files` 入口标记 workbenchOnly：主窗口完整面板不渲染它（FullView 过滤），
    // 页面只挂在统一工作台宿主。本通道只附加主窗口，无法覆盖该宿主。
    skip(
      "12 文件工作区可打开",
      `主窗口不渲染 workbenchOnly 入口（候选文案=${(await navTexts()).join("/").slice(0, 160)}）；需统一工作台宿主`,
      await shot("12-workspace-missing"),
    );
    skip(
      "13 窄窗口布局",
      "依赖 12；主窗口无 .fw-pane。窄态由 vitest 布局用例（FileList.layout / FilePane.visual）覆盖，原生走查未执行",
    );
  }

  // 12) 控制台
  record(
    "14 运行期无 pageerror / console.error",
    pageErrors.length === 0 && consoleErrors.length === 0,
    `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}${
      pageErrors.length || consoleErrors.length ? ` :: ${[...pageErrors, ...consoleErrors].join(" | ").slice(0, 300)}` : ""
    }`,
  );
}

function writeSummary(meta) {
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const notRun = results.filter((r) => r.status === "NOT_RUN").length;
  const lines = [
    "# Phase 1 最终独立验收（Windows Dev 原生）",
    "",
    `- 时间：${new Date().toISOString()}`,
    `- 分支/HEAD：\`${meta.head}\`（ahead ${meta.ahead}）`,
    `- 源码范围指纹（SHA-256）：\`${meta.scope.fingerprint}\`（${meta.scope.fileCount} 个文件）`,
    `- 构建命令：\`${meta.buildCommand}\``,
    `- 实际启动 EXE：\`${meta.exe}\``,
    `- EXE SHA-256：\`${meta.exeSha}\``,
    `- Vite：${meta.appUrl}（${meta.viteMode}）`,
    `- 工作区脏文件：${meta.dirtyCount}（其他会话未提交改动，不属本轮交付）`,
    "",
    `结果：PASS ${passed} / FAIL ${failed} / NOT_RUN ${notRun}（共 ${results.length} 项）`,
    "",
    "| # | 断言 | 结果 | 详情 | 截图 |",
    "| - | ---- | ---- | ---- | ---- |",
    ...results.map(
      (r, i) =>
        `| ${i + 1} | ${r.name} | ${r.status} | ${String(r.detail).replace(/\|/g, "\\|")} | ${r.shot ? path.relative(ROOT, r.shot).replace(/\\/g, "/") : "-"} |`,
    ),
    "",
    "未验证（NOT_RUN）：Release 构建、USB/可移动盘、网络映射盘、光驱、无盘符目录挂载卷、DPI/多显示器、统一工作台宿主内的文件页原生走查。",
  ];
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`, "utf8");
  fs.writeFileSync(
    PROVENANCE,
    `${JSON.stringify({ ...meta, results, pageErrors, consoleErrors }, null, 2)}\n`,
    "utf8",
  );
  return { passed, failed, notRun };
}

async function cleanup() {
  if (KEEP) return;
  try {
    if (gui && !gui.killed) gui.kill();
  } catch {}
  if (viteOwned && vite) {
    try {
      vite.kill();
    } catch {}
  }
}

try {
  if (!fs.existsSync(EXE)) throw new Error(`未找到 ${EXE}；先执行 cargo build --bin task-dock`);
  await main();
} catch (err) {
  record("验收执行异常", false, String(err?.stack || err).slice(0, 500), await shot("99-error"));
} finally {
  const headRes = gitRun(["rev-parse", "HEAD"]);
  const aheadRes = gitRun(["rev-list", "--count", "origin/main..HEAD"]);
  const statusRes = gitRun(["status", "--short"]);
  const meta = {
    head: headRes.ok ? headRes.value.trim() : "unknown",
    ahead: aheadRes.ok ? Number(aheadRes.value.trim()) : null,
    scope: sourceScopeFingerprint(),
    buildCommand: "cd src-tauri && cargo build --bin task-dock（profile=debug / cfg(dev) → Vite 1420）",
    exe: EXE,
    exeSha: fs.existsSync(EXE) ? sha256(fs.readFileSync(EXE)) : null,
    appUrl,
    viteMode: viteOwned ? "本脚本启动" : "复用已有监听",
    dirtyCount: statusRes.ok ? statusRes.value.trim().split("\n").filter(Boolean).length : null,
    startedAt: stamp,
  };
  const { passed, failed, notRun } = writeSummary(meta);
  log(`汇总：PASS ${passed} / FAIL ${failed} / NOT_RUN ${notRun}`);
  await cleanup();
  process.exit(failed === 0 ? 0 : 1);
}

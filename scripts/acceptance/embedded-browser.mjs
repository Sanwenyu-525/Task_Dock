// 内嵌浏览器（工作台「浏览器」模块）真实 Dev 实例验收：
// 独立 Win32 桌面 + 隔离数据目录/WebView2 缓存 + CDP 驱动真实交互 + 本地 HTTP 夹具页。
//
// 用法（仓库根）：
//   node scripts/acceptance/embedded-browser.mjs [Dev task-dock.exe]
// 证据输出：tmp/acceptance/embedded-browser/run-<时间戳>/{trace.jsonl,*.png,*-app.log}
//
// 说明：Playwright CDP 连接会抑制 WebView2 宿主 DownloadStarting 事件，
// 因此下载验收在断开 CDP 后用原始 CDP Input.dispatchMouseEvent 做真实点击，
// 落盘后再重连 Playwright 验证下载面板。

import "./isolated-desktop-entry.mjs";

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connectIsolatedCDP } from "./isolated-cdp.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const launcher = fileURLToPath(new URL("./isolated_desktop.py", import.meta.url));
assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "需要 Windows 独立桌面（scripts/acceptance/isolated_desktop.py）");

const runId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const runDir = path.join(repo, "tmp", "acceptance", "embedded-browser", `run-${runId}`);
fs.mkdirSync(runDir, { recursive: true });
const tracePath = path.join(runDir, "trace.jsonl");
function record(kind, fields = {}) {
  const row = { at: new Date().toISOString(), kind, ...fields };
  fs.appendFileSync(tracePath, JSON.stringify(row) + "\n");
  console.log(JSON.stringify(row));
}

function python(args) {
  return execFileSync("python", args, { encoding: "utf8", windowsHide: true, timeout: 8000 });
}

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitFor(find, description, timeout = 30000, interval = 80) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await find();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await delay(interval);
  }
  throw new Error(`等待超时：${description}${last ? `（最后结果：${String(last?.message ?? last)}）` : ""}`);
}

// ── 本地夹具站点（不依赖外网） ───────────────────────────────
const downloadName = `taskdock-acceptance-${runId}.txt`;
const fixtureHits = [];
const fixtureServer = http.createServer((req, res) => {
  fixtureHits.push(req.url);
  const page = (title, body) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(
      `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
        `<body>${body}</body></html>`,
    );
  };
  if (req.url === "/") {
    return page(
      "Acceptance Home",
      '<h1 id="heading">Acceptance Home</h1>' +
        '<a id="blank-link" href="/second" target="_blank">open second</a>' +
        '<a id="download-link" href="/download">download</a>',
    );
  }
  if (req.url === "/second") {
    return page("Acceptance Second", '<h1 id="heading">Acceptance Second</h1>');
  }
  if (req.url === "/history-entry") {
    return page(
      "Acceptance History Entry",
      '<h1 id="heading">Acceptance History Entry</h1><p>visited only for history verification</p>',
    );
  }
  if (req.url === "/blank-shell") {
    // 模拟 Google 付款中心那类「页面壳加载完成但没有可见内容」：无标题、无可见文本/控件
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(
      '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
        '<div style="display:none">hidden shell</div>' +
        '<button style="display:none">hidden button</button>' +
        '</body></html>',
    );
  }
  if (req.url === "/download") {
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${downloadName}"`,
      "cache-control": "no-store",
    });
    return res.end(`acceptance-download-${runId}`);
  }
  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});
const fixturePort = await listen(fixtureServer);
const fixtureBase = `http://127.0.0.1:${fixturePort}`;

// ── 书签导入夹具：一份 Chrome 格式的 Bookmarks 文件（不触碰用户真实浏览器数据）──
const bookmarkFixturePath = path.join(runDir, "fixture-bookmarks.json");
fs.writeFileSync(
  bookmarkFixturePath,
  JSON.stringify(
    {
      checksum: "acceptance",
      roots: {
        bookmark_bar: {
          type: "folder",
          name: "书签栏",
          children: [
            { type: "url", name: "验收站点", url: `${fixtureBase}/second` },
            {
              type: "folder",
              name: "验收分组",
              children: [{ type: "url", name: "验收历史页", url: `${fixtureBase}/history-entry` }],
            },
            { type: "url", name: "坏书签", url: "javascript:alert(1)" },
          ],
        },
        other: {
          type: "folder",
          name: "其他书签",
          children: [{ type: "url", name: "验收站点重复", url: `${fixtureBase}/second` }],
        },
      },
    },
    null,
    2,
  ),
  "utf8",
);

// ── 应用实例 ────────────────────────────────────────────────
const exe = path.resolve(process.argv[2] ?? path.join(repo, "src-tauri", "target", "debug", "task-dock.exe"));
const dataDir = path.join(runDir, "data");
const webviewDir = path.join(runDir, "webview2");
const active = { browser: null, cdpPort: null, endpoint: null, logFd: null };

function spawnApp(label, cdpPort) {
  const logPath = path.join(runDir, `${label}-app.log`);
  const logFd = fs.openSync(logPath, "a");
  const env = {
    ...process.env,
    TASK_DOCK_DATA_DIR: dataDir,
    WEBVIEW2_USER_DATA_FOLDER: webviewDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort}`,
    RUST_LOG: "warn,task_dock_lib=info",
  };
  delete env.TASKDOCK_TEST_HEADLESS;
  delete env.TASKDOCK_TEST_SKIP_AUX_WINDOWS;
  const child = spawn(exe, [], {
    cwd: repo,
    env,
    windowsHide: true,
    stdio: ["ignore", logFd, logFd],
  });
  active.logFd = logFd;
  return { child, logPath };
}

function killApp(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once("exit", resolve);
    try {
      child.kill();
    } catch {
      resolve();
    }
    setTimeout(() => {
      try {
        if (child.exitCode === null) {
          execFileSync("C:\\Windows\\System32\\taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
          });
        }
      } catch {
        // 已退出
      }
      resolve();
    }, 5000);
  });
}

async function findWorkspacePage(browser) {
  for (const page of browser.contexts().flatMap((context) => context.pages())) {
    if (!page.url().includes("workspace.html")) continue;
    const label = await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(() => null);
    if (label === "workspace") return page;
  }
  return null;
}

async function connectRun(label) {
  const cdpPort = await freePort();
  const endpoint = `http://127.0.0.1:${cdpPort}`;
  const { child, logPath } = spawnApp(label, cdpPort);
  record("app-launch", { label, pid: child.pid, cdpPort, dataDir });
  await waitFor(async () => {
    assert.equal(child.exitCode, null, "验收实例提前退出");
    return fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2000) })
      .then((r) => r.ok)
      .catch(() => false);
  }, "CDP 端口就绪", 60000, 200);
  python([launcher, "--check-port", String(cdpPort)]);
  const browser = await connectIsolatedCDP(endpoint, { timeout: 15000 });
  active.browser = browser;
  active.endpoint = endpoint;
  const workspace = await waitFor(() => findWorkspacePage(browser), "工作台 workspace 页面", 45000, 150);
  await workspace.locator("button[data-nav-page]").first().waitFor({ state: "visible", timeout: 30000 });
  // 首次启动的新数据目录会自动弹出「认识 task_dock」引导浮层；它属于全局弹层，
  // 打开时按设计会隐藏原生子 WebView，先跳过引导再验收浏览器功能。
  let skippedOnboarding = false;
  const skip = workspace.getByRole("button", { name: "跳过引导", exact: true });
  try {
    await skip.waitFor({ state: "visible", timeout: 5000 });
    await skip.click({ timeout: 5000 });
    skippedOnboarding = true;
    await skip.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  } catch {
    // 引导已关闭或未出现
  }
  record("workspace-ready", { label, logPath, skippedOnboarding });
  return { child, browser, workspace, endpoint, cdpPort };
}

async function screenshot(page, name) {
  const file = path.join(runDir, name);
  await page.screenshot({ path: file, timeout: 10000 });
  return file;
}

async function openBrowserModule(workspace) {
  const nav = workspace.locator('button[data-nav-page][aria-label="浏览器"]').first();
  await nav.waitFor({ state: "visible", timeout: 20000 });
  await nav.click();
  await workspace.locator(".browser-panel").waitFor({ state: "visible", timeout: 15000 });
}

async function rawTargets(endpoint) {
  const res = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(3000) });
  return (await res.json()).map((t) => ({ url: t.url, title: t.title, type: t.type }));
}

/** 不经 Playwright：用原始 CDP WebSocket 向指定子页面发送真实鼠标点击（Input 管线）。 */
async function rawCdpClick(endpoint, pageUrl, selector) {
  const list = await (await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
  const target = list.find((t) => t.type === "page" && t.url === pageUrl);
  assert(target?.webSocketDebuggerUrl, `未找到子页面 target：${pageUrl}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("原始 CDP WebSocket 连接失败")), { once: true });
  });
  let seq = 0;
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const onMessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.id !== id) return;
        ws.removeEventListener("message", onMessage);
        if (payload.error) reject(new Error(`${method}: ${payload.error.message}`));
        else resolve(payload.result);
      };
      ws.addEventListener("message", onMessage);
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    const evaluated = await call("Runtime.evaluate", {
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`,
      returnByValue: true,
    });
    const point = evaluated.result?.value;
    assert(point, `原始 CDP 未找到元素：${selector}`);
    await call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
    await call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
  } finally {
    ws.close();
  }
}

let app = null;
const dlPath = path.join(os.homedir(), "Downloads", downloadName);

try {
  record("run", {
    runDir,
    exe,
    fixtureBase,
    head: (() => {
      try {
        const git = fs.existsSync("C:\\Program Files\\Git\\cmd\\git.exe")
          ? "C:\\Program Files\\Git\\cmd\\git.exe"
          : "git";
        return execFileSync(git, ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
      } catch {
        return "unknown";
      }
    })(),
    sha256: createHash("sha256").update(fs.readFileSync(exe)).digest("hex"),
  });

  app = await connectRun("r1");
  let workspace = app.workspace;
  const allPages = () => app.browser.contexts().flatMap((context) => context.pages());
  await openBrowserModule(workspace);

  // ── B1 空白起始页：单输入框 + 自动聚焦 ─────────────────────
  let address = workspace.getByLabel("地址栏", { exact: true });
  await address.waitFor({ state: "visible", timeout: 10000 });
  await waitFor(
    async () => (await workspace.locator(".browser-panel").getByRole("combobox").count()) === 1,
    "浏览器内仅地址栏一个 combobox",
    5000,
  );
  await waitFor(
    () => workspace.evaluate(() => document.activeElement?.className?.includes("browser-address-input")),
    "空白标签自动聚焦地址栏",
    5000,
  );
  // 起始页居中搜索框与工具栏地址栏并存：两处输入入口，combobox 仍只有地址栏一个。
  const newTabSearch = workspace.getByRole("searchbox", { name: "新标签页搜索框" });
  await newTabSearch.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(
    await workspace.locator(".browser-panel input").count(),
    2,
    "空白起始页应有两处输入入口（居中搜索框 + 工具栏地址栏）",
  );
  assert.equal(await workspace.getByRole("tab").count(), 1, "初始应只有一个空白标签");
  assert.equal(await workspace.getByText("在搜索框或地址栏输入网址、关键词（使用 Google 搜索），回车打开").isVisible(), true);
  assert.equal((await rawTargets(app.endpoint)).filter((t) => t.url.startsWith(fixtureBase)).length, 0, "空白标签不创建子 WebView");
  await screenshot(workspace, "C-01-blank-newtab.png");
  record("pass", { id: "B1-blank" });

  // ── B2 地址栏导航（裸回环地址补 http）与子 WebView 真实加载 ──
  await address.fill(`127.0.0.1:${fixturePort}`);
  await address.press("Enter");
  const childHome = await waitFor(async () => {
    for (const page of allPages()) {
      if (page.url() === `${fixtureBase}/`) return page;
    }
    return null;
  }, "子 WebView 打开夹具首页", 20000);
  await waitFor(
    () => workspace.getByText("Acceptance Home", { exact: true }).first().isVisible(),
    "标签标题更新为 Acceptance Home",
    15000,
  );
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "地址栏同步为规范化 URL", 10000);
  assert.equal(await childHome.locator("#heading").textContent(), "Acceptance Home");
  record("pass", { id: "B2-navigate", childUrl: childHome.url(), address: await address.inputValue() });
  await screenshot(workspace, "C-02-home-loaded.png");

  // ── B2b 前进/后退/刷新（原生 WebView2 历史，with_webview + COM） ──
  await address.fill(`${fixtureBase}/second`);
  await address.press("Enter");
  await waitFor(() => childHome.evaluate(() => location.pathname === "/second"), "第二页加载", 10000);
  const backBtn = workspace.getByRole("button", { name: "后退" });
  await waitFor(async () => !(await backBtn.isDisabled()), "后退按钮可用", 8000);
  await backBtn.click();
  await waitFor(() => childHome.evaluate(() => location.pathname === "/"), "后退回到首页", 10000);
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "后退后地址栏同步", 5000);
  const forwardBtn = workspace.getByRole("button", { name: "前进" });
  await waitFor(async () => !(await forwardBtn.isDisabled()), "前进按钮可用", 8000);
  await forwardBtn.click();
  await waitFor(() => childHome.evaluate(() => location.pathname === "/second"), "前进回到第二页", 10000);
  await waitFor(async () => !(await backBtn.isDisabled()), "再次后退可用", 8000);
  await backBtn.click();
  await waitFor(() => childHome.evaluate(() => location.pathname === "/"), "再次后退回到首页", 10000);
  await waitFor(() => childHome.evaluate(() => document.readyState === "complete"), "后退后首页加载完成", 10000);
  const homeHitsBeforeReload = fixtureHits.filter((u) => u === "/").length;
  await workspace.getByRole("button", { name: "刷新" }).click();
  await waitFor(() => fixtureHits.filter((u) => u === "/").length > homeHitsBeforeReload, "刷新重新请求首页", 10000);
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "刷新后地址栏仍为首页", 5000);
  await waitFor(
    () => childHome.evaluate(() => document.readyState === "complete" && location.pathname === "/"),
    "刷新后首页加载完成",
    10000,
  );
  record("pass", { id: "B2-history-reload" });

  // ── v2 页面缩放：工具栏缩放菜单（放大/重置）作用于原生子 WebView ──
  const dprBefore = await childHome.evaluate(() => window.devicePixelRatio);
  await workspace.getByRole("button", { name: "缩放 100%" }).click();
  const zoomMenu = workspace.getByRole("menu", { name: "缩放" });
  await zoomMenu.waitFor({ state: "visible", timeout: 5000 });
  await zoomMenu.getByRole("menuitem", { name: "放大" }).click();
  await zoomMenu.getByRole("menuitem", { name: "放大" }).click();
  await waitFor(
    async () => (await workspace.getByRole("button", { name: "缩放 120%" }).count()) > 0,
    "缩放按钮显示 120%",
    5000,
  );
  const dprZoomed = await waitFor(
    async () => {
      const value = await childHome.evaluate(() => window.devicePixelRatio);
      return value > dprBefore + 0.01 ? value : null;
    },
    "子 WebView 缩放生效（devicePixelRatio 增大）",
    5000,
  );
  await zoomMenu.getByRole("menuitem", { name: "重置为 100%" }).click();
  await waitFor(
    async () => (await workspace.getByRole("button", { name: "缩放 100%" }).count()) > 0,
    "缩放重置为 100%",
    5000,
  );
  await workspace.keyboard.press("Escape");
  await zoomMenu.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "v2-zoom", dprBefore, dprZoomed });

  // ── B9 子 WebView 能力隔离：无 IPC 权限 ─────────────────────
  const isolation = await childHome.evaluate(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") return { hasInvoke: false };
    try {
      const value = await internals.invoke("browser_list_downloads");
      return { hasInvoke: true, allowed: true, valueType: typeof value };
    } catch (error) {
      return { hasInvoke: true, allowed: false, error: String(error?.message ?? error).slice(0, 200) };
    }
  });
  assert.notEqual(isolation.allowed, true, "子 WebView 不得成功调用 Tauri IPC");
  record("pass", { id: "B9-isolation", isolation });

  // ── B4 收藏与书签菜单 ──────────────────────────────────────
  // 先种两个公网书签（图标抓取可直连），用于验证书签卡片上的真实站点图标；
  // 必须在点星标前写入，星标动作会 reloadTargets 把新书签带进前端 store。
  const seededBookmarks = await workspace.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const out = [];
    for (const [name, url] of [
      ["DeepSeek", "https://www.deepseek.com/"],
      ["QQ邮箱", "https://mail.qq.com/"],
    ]) {
      try {
        const saved = await invoke("nav_save_target", {
          input: { target_type: "url", display_name: name, url, overwrite_name: true },
        });
        await invoke("nav_update_target", { id: saved.id, patch: { favorite: true } });
        out.push({ name, ok: true });
      } catch (error) {
        out.push({ name, ok: false, error: String(error?.message ?? error).slice(0, 120) });
      }
    }
    return out;
  });
  record("seed-bookmarks", { seededBookmarks });
  await workspace.getByRole("button", { name: "收藏当前页" }).click();
  await waitFor(
    () => workspace.getByRole("button", { name: "取消收藏" }).getAttribute("aria-pressed").then((v) => v === "true"),
    "收藏星标点亮",
    8000,
  );
  await workspace.getByRole("button", { name: "书签", exact: true }).click();
  const menu = workspace.locator(".browser-bookmarks-menu");
  await menu.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await menu.getByText("Acceptance Home").first().isVisible(), true, "书签菜单应列出已收藏网址");
  await workspace.screenshot({ path: path.join(runDir, "C-03-bookmarks.png"), timeout: 8000 });
  await workspace.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "B4-favorite-bookmarks" });

  // ── v8 书签菜单卡片化：图标在上、站名在下；公网书签显示真实 favicon ──
  await workspace.getByRole("button", { name: "书签", exact: true }).click();
  await menu.waitFor({ state: "visible", timeout: 5000 });
  const cards = menu.locator(".browser-bookmark-card");
  await waitFor(async () => (await cards.count()) >= 3, "书签菜单列出多张卡片", 8000);
  // 图标全部落定（真实图片或首字回退），排除仍在 loading 的骨架
  await waitFor(
    async () =>
      (await menu.locator(".browser-bookmark-card-icon .website-favicon.is-loading").count()) === 0,
    "书签卡片图标加载完成",
    15000,
  );
  const cardState = await cards.evaluateAll((nodes) =>
    nodes.map((node) => ({
      name: node.querySelector(".browser-bookmark-card-name")?.textContent?.trim() ?? "",
      hasIconSlot: Boolean(node.querySelector(".browser-bookmark-card-icon")),
      iconKind: node.querySelector(".browser-bookmark-card-icon img.website-favicon")
        ? "image"
        : node.querySelector(".browser-bookmark-card-icon .website-favicon.is-fallback")
          ? "fallback"
          : "other",
      iconSize: (() => {
        const icon = node.querySelector(".browser-bookmark-card-icon .website-favicon");
        return icon ? Math.round(icon.getBoundingClientRect().width) : 0;
      })(),
    })),
  );
  assert.equal(
    cardState.every((card) => card.hasIconSlot && card.name.length > 0),
    true,
    "每张书签卡片都应有图标位与站点名",
  );
  assert.equal(
    cardState.some((card) => card.iconKind === "image"),
    true,
    "公网书签应显示真实站点图标（抓取不依赖代理的站点）",
  );
  // 收藏项只在「已收藏」出现一次：3 个收藏不该渲染成 6 张卡片
  assert.equal(cardState.length, 3, "每个收藏网址在菜单里只出现一次");
  record("pass", { id: "v9-bookmarks-cards", cardState });
  await workspace.screenshot({ path: path.join(runDir, "C-14-bookmarks-cards.png"), timeout: 8000 });
  await workspace.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 5000 });

  // ── v4 浏览历史：访问独立页面后离开，历史菜单可列出访问过的页面 ──
  await address.click();
  await address.fill(`${fixtureBase}/history-entry`);
  await address.press("Enter");
  await waitFor(
    () => childHome.evaluate(() => location.pathname === "/history-entry"),
    "历史测试页加载",
    10000,
  );
  await waitFor(
    () => workspace.getByRole("tab", { name: /Acceptance History Entry/ }).first().isVisible(),
    "历史测试页标题更新",
    10000,
  );
  await address.click();
  await address.fill(`${fixtureBase}/`);
  await address.press("Enter");
  await waitFor(() => childHome.evaluate(() => location.pathname === "/"), "历史测试后回到首页", 10000);
  await waitFor(
    () => workspace.getByText("Acceptance Home", { exact: true }).first().isVisible(),
    "首页标题恢复",
    10000,
  );
  await workspace.getByRole("button", { name: "历史记录" }).click();
  const historyMenu = workspace.locator(".browser-history-menu");
  await historyMenu.waitFor({ state: "visible", timeout: 5000 });
  await waitFor(
    () => historyMenu.getByText("Acceptance History Entry").first().isVisible(),
    "历史菜单包含访问过的页面",
    8000,
  );
  assert.equal(
    await historyMenu.getByText("Acceptance Home", { exact: true }).first().isVisible(),
    true,
    "历史菜单包含首页",
  );
  await workspace.screenshot({ path: path.join(runDir, "C-09-history-menu.png"), timeout: 8000 });
  await workspace.keyboard.press("Escape");
  await historyMenu.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "v4-history-menu" });

  // ── v3 地址栏建议：匹配书签；Esc 收起保留焦点；点击建议重新打开 ──
  const hitsBeforeSuggestion = fixtureHits.filter((u) => u === "/").length;
  await address.click();
  await address.fill("accept");
  const suggestionList = workspace.getByRole("listbox", { name: "地址栏建议" });
  await suggestionList.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(
    await suggestionList.getByRole("option", { name: /搜索「accept」/ }).isVisible(),
    true,
    "建议首行应为搜索",
  );
  await suggestionList.getByRole("option", { name: /Acceptance Home/ }).first().waitFor({ state: "visible", timeout: 5000 });
  await workspace.screenshot({ path: path.join(runDir, "C-06-address-suggestions.png"), timeout: 8000 });
  await workspace.keyboard.press("Escape");
  await suggestionList.waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(
    await workspace.evaluate(() => document.activeElement?.className?.includes("browser-address-input")),
    true,
    "Esc 收起建议后地址栏仍保持焦点",
  );
  // Esc 收起后按 ↓ 可重新展开建议（此时首行高亮）
  await address.press("ArrowDown");
  await suggestionList.waitFor({ state: "visible", timeout: 5000 });
  await suggestionList.getByRole("option", { name: /Acceptance Home/ }).first().click();
  await waitFor(
    () => fixtureHits.filter((u) => u === "/").length > hitsBeforeSuggestion,
    "点击书签建议重新导航首页",
    10000,
  );
  await suggestionList.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "v3-address-suggestions" });

  // ── B3 新建标签 / 切换 / target=_blank 转应用内新标签 ────────
  await workspace.getByRole("button", { name: "新建标签页" }).click();
  await waitFor(async () => (await workspace.getByRole("tab").count()) === 2, "新建第二个标签", 5000);
  await waitFor(
    () => workspace.evaluate(() => document.activeElement?.className?.includes("browser-address-input")),
    "新标签聚焦地址栏",
    5000,
  );
  assert.equal(await address.inputValue(), "", "新标签地址栏为空");

  // ── v4 地址栏建议接入浏览历史：历史条目带「历史」标记并可直接打开 ──
  await address.fill("history entry");
  const historySuggestionList = workspace.getByRole("listbox", { name: "地址栏建议" });
  await historySuggestionList.waitFor({ state: "visible", timeout: 5000 });
  const historyOption = historySuggestionList
    .getByRole("option", { name: /Acceptance History Entry/ })
    .first();
  await historyOption.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(
    await historyOption.getByText("历史", { exact: true }).isVisible(),
    true,
    "历史建议带「历史」标记",
  );
  await workspace.screenshot({
    path: path.join(runDir, "C-10-history-suggestion.png"),
    timeout: 8000,
  });
  await historyOption.click();
  await waitFor(async () => {
    for (const page of allPages()) {
      if (page.url() === `${fixtureBase}/history-entry`) return page;
    }
    return null;
  }, "点击历史建议在空白标签打开页面", 15000);
  record("pass", { id: "v4-history-suggestion" });

  await address.fill(`${fixtureBase}/second`);
  await address.press("Enter");
  const childSecond = await waitFor(async () => {
    for (const page of allPages()) {
      if (page.url() === `${fixtureBase}/second`) return page;
    }
    return null;
  }, "第二个标签加载 /second", 20000);
  assert.equal(await childSecond.locator("#heading").textContent(), "Acceptance Second");
  await waitFor(
    () => workspace.getByRole("tab", { name: /Acceptance Second/ }).first().isVisible(),
    "第二标签标题更新",
    10000,
  );

  // 切回第一标签（等待原生子 WebView 完成显示切换）
  await workspace.getByRole("tab", { name: /Acceptance Home/ }).first().click();
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "切回第一标签地址栏同步", 5000);
  await delay(500);

  // 在子页面里真实点击 target=_blank 链接 → 应由应用内新标签承载
  // （点击会触发自定义协议导航并被宿主拦截，故不等待 Playwright 的导航完成）
  await childHome.locator("#blank-link").click({ noWaitAfter: true });
  await waitFor(async () => (await workspace.getByRole("tab").count()) === 3, "target=_blank 打开应用内新标签", 10000);
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/second`, "新标签激活并显示 /second", 10000);
  await waitFor(
    async () => (await rawTargets(app.endpoint)).filter((t) => t.url === `${fixtureBase}/second`).length >= 2,
    "新标签创建独立子 WebView 加载 /second",
    15000,
  );
  await screenshot(workspace, "C-04-three-tabs.png");
  record("pass", { id: "B3-tabs", tabs: await workspace.getByRole("tab").count() });

  // ── v2 标签拖拽排序：把首页标签拖到第三个标签位置 ────────────
  const tabItems = workspace.getByRole("tab");
  await tabItems.nth(0).dragTo(tabItems.nth(2));
  await waitFor(async () => {
    const titles = await workspace.getByRole("tab").allTextContents();
    return (
      titles.length === 3 &&
      titles[0].includes("Acceptance Second") &&
      titles[2].includes("Acceptance Home")
    );
  }, "拖拽后标签顺序变为 [Second, Second, Home]", 8000);
  record("pass", { id: "v2-tab-drag-reorder" });

  // ── v2 标签右键菜单：重新加载（后台标签也可重载） ──────────
  await workspace.getByRole("tab").nth(2).click({ button: "right" });
  const tabMenu = workspace.getByRole("menu", { name: "标签页操作" });
  await tabMenu.waitFor({ state: "visible", timeout: 5000 });
  for (const label of ["重新加载", "复制网址", "关闭其他标签", "关闭右侧标签"]) {
    assert.equal(await tabMenu.getByRole("menuitem", { name: label }).isVisible(), true, `缺少菜单项 ${label}`);
  }
  const hitsBeforeTabReload = fixtureHits.filter((u) => u === "/").length;
  await tabMenu.getByRole("menuitem", { name: "重新加载" }).click();
  await waitFor(
    () => fixtureHits.filter((u) => u === "/").length > hitsBeforeTabReload,
    "右键菜单重新加载触发首页请求",
    10000,
  );
  record("pass", { id: "v2-tab-context-menu" });

  // ── B5 下载：断开 Playwright 后用原始 CDP 真实点击下载链接 ──
  await workspace.getByRole("tab", { name: /Acceptance Home/ }).first().click();
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "切回首页标签", 5000);
  await delay(300);
  await app.browser.close();
  active.browser = null;
  await delay(400);
  await rawCdpClick(app.endpoint, `${fixtureBase}/`, "#download-link");
  await waitFor(async () => {
    if (!fs.existsSync(dlPath)) return false;
    const stat = fs.statSync(dlPath);
    return stat.size > 0 ? stat : false;
  }, "下载文件落到系统下载目录", 15000, 200);
  const downloadedSize = fs.statSync(dlPath).size;
  assert.match(fs.readFileSync(dlPath, "utf8"), new RegExp(`acceptance-download-${runId}`), "下载内容一致");

  // 重连 Playwright 验证下载面板（真实点击工具栏「下载」）
  app.browser = await connectIsolatedCDP(app.endpoint, { timeout: 15000 });
  active.browser = app.browser;
  workspace = await waitFor(() => findWorkspacePage(app.browser), "重连后找到工作台页面", 15000, 150);
  address = workspace.getByLabel("地址栏", { exact: true });
  await workspace.getByRole("button", { name: "下载", exact: true }).click();
  const downloadsPanel = workspace.locator(".browser-downloads-panel");
  await downloadsPanel.waitFor({ state: "visible", timeout: 6000 });
  await waitFor(() => downloadsPanel.getByText(downloadName).first().isVisible(), "下载面板出现目标文件", 8000);
  await waitFor(() => downloadsPanel.getByText("已完成").first().isVisible(), "下载状态变为已完成", 8000);
  await screenshot(workspace, "C-05-downloads.png");
  await workspace.getByRole("button", { name: "关闭下载记录" }).click();
  await downloadsPanel.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "B5-download", downloadName, downloadedSize });

  // ── B6 DevTools：点击开发者工具按钮，出现 devtools target ──
  await workspace.getByRole("button", { name: "开发者工具" }).click();
  await waitFor(async () => {
    const targets = await rawTargets(app.endpoint);
    return targets.some((t) => /^devtools:/i.test(t.url));
  }, "DevTools 目标出现", 12000);
  record("pass", { id: "B6-devtools" });

  // ── B2c 关键词搜索拼装 Google 搜索 URL（外网不可达时按 URL 判定） ──
  await address.click();
  await address.fill("task dock acceptance");
  await address.press("Enter");
  await waitFor(
    () => address.inputValue().then((v) => v.startsWith("https://www.google.com/search?q=")),
    "关键词拼装为 Google 搜索 URL",
    10000,
  );
  const searchUrl = await address.inputValue();
  assert.match(searchUrl, /q=task(\+|%20)dock(\+|%20)acceptance/);
  record("pass", { id: "B2-google-search-url", searchUrl });

  // 回到夹具首页，留给会话恢复验证（此时第一标签仍处于活动状态）
  await address.click();
  await address.fill(`${fixtureBase}/`);
  await address.press("Enter");
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "回到首页", 10000);
  await delay(900); // 等待会话防抖保存（400ms）

  // ── B4b 应用与网址页「在 Task Dock 浏览器中打开」 ─────────
  // 该入口属于「网址库互通」的一部分，可能与网址页的其他改动分开交付：
  // 菜单里没有这一项时记为 skip（不伪造通过），有则必须打通到内嵌浏览器标签。
  await workspace.locator('button[data-nav-page][aria-label="应用"]').first().click();
  const allWebsites = workspace.getByText("全部网址", { exact: true }).first();
  await allWebsites.waitFor({ state: "visible", timeout: 12000 });
  await allWebsites.click();
  await workspace.getByText("Acceptance Home", { exact: true }).first().waitFor({ state: "visible", timeout: 12000 });
  await workspace.getByRole("button", { name: "Acceptance Home 的更多操作" }).first().click();
  const embeddedItem = workspace
    .getByRole("menuitem", { name: "在 Task Dock 浏览器中打开" })
    .or(workspace.getByText("在 Task Dock 浏览器中打开", { exact: true }))
    .first();
  const embeddedEntryAvailable = await embeddedItem
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!embeddedEntryAvailable) {
    await workspace.keyboard.press("Escape").catch(() => {});
    record("skip", { id: "B4-apps-open-embedded", reason: "网址页未提供「在 Task Dock 浏览器中打开」入口" });
    await openBrowserModule(workspace);
  } else {
    await embeddedItem.click();
    await workspace.locator(".browser-panel").waitFor({ state: "visible", timeout: 10000 });
    await waitFor(async () => (await workspace.getByRole("tab").count()) >= 3, "从应用与网址页打开内嵌浏览器标签", 10000);
    record("pass", { id: "B4-apps-open-embedded" });
  }

  // 确保活动标签是首页标签（会话恢复校验 activeIndex）
  await workspace.getByRole("tab", { name: /Acceptance Home/ }).first().click();
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "重启前激活首页", 5000);

  // ── v3 缩放持久化准备：把首页标签调到 130%，重启后应恢复并应用 ──
  await workspace.getByRole("button", { name: "缩放 100%" }).click();
  const persistZoomMenu = workspace.getByRole("menu", { name: "缩放" });
  await persistZoomMenu.waitFor({ state: "visible", timeout: 5000 });
  for (let i = 0; i < 3; i += 1) {
    await persistZoomMenu.getByRole("menuitem", { name: "放大" }).click();
  }
  await waitFor(
    async () => (await workspace.getByRole("button", { name: "缩放 130%" }).count()) > 0,
    "缩放按钮显示 130%",
    5000,
  );
  await workspace.keyboard.press("Escape");
  await persistZoomMenu.waitFor({ state: "hidden", timeout: 5000 });
  await delay(900);
  const tabsExpected = await workspace.getByRole("tab").allTextContents();
  record("session-saved", { tabsExpected });

  // ── B8 关闭重开恢复会话 ────────────────────────────────────
  await app.browser.close().catch(() => {});
  active.browser = null;
  await killApp(app.child);
  if (active.logFd) {
    fs.closeSync(active.logFd);
    active.logFd = null;
  }
  await waitFor(async () => {
    return fetch(`${app.endpoint}/json/version`, { signal: AbortSignal.timeout(1000) })
      .then(() => false)
      .catch(() => true);
  }, "旧实例 CDP 端口关闭", 15000, 300);
  await delay(600);

  app = await connectRun("r2");
  workspace = app.workspace;
  await openBrowserModule(workspace);
  address = workspace.getByLabel("地址栏", { exact: true });
  await waitFor(async () => (await workspace.getByRole("tab").count()) >= 2, "重启后恢复多个标签", 15000);
  const tabsAfter = await workspace.getByRole("tab").allTextContents();
  record("session-after-restart", { tabsAfter, before: tabsExpected });
  // 会话按 URL 去重保存：验收流程中的「首页 / /second」重复标签应恢复为 2 个
  assert.equal(tabsAfter.length, 2, "重启后按 URL 去重恢复 2 个标签");
  assert.equal(tabsAfter.some((t) => t.includes("Acceptance Home")), true);
  assert.equal(tabsAfter.some((t) => t.includes("Acceptance Second")), true);
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "恢复活动标签并加载首页", 15000);
  const restoredHome = await waitFor(async () => {
    for (const page of app.browser.contexts().flatMap((context) => context.pages())) {
      if (page.url() === `${fixtureBase}/`) return page;
    }
    return null;
  }, "恢复后活动标签创建子 WebView", 15000);
  assert.equal(await restoredHome.locator("#heading").textContent(), "Acceptance Home");
  // ── v3 缩放持久化：重启后活动标签恢复 130% 并真实应用 ────────
  await waitFor(
    async () => (await workspace.getByRole("button", { name: "缩放 130%" }).count()) > 0,
    "重启后缩放按钮恢复 130%",
    8000,
  );
  const dprRestored = await waitFor(
    async () => {
      const value = await restoredHome.evaluate(() => window.devicePixelRatio);
      return value > 1.5 ? value : null;
    },
    "重启后子 WebView 应用 130% 缩放",
    8000,
  );
  record("pass", { id: "v3-zoom-persist", dprRestored });
  // 惰性恢复：未激活的 /second 此时不应有子 WebView
  const secondCountEarly = (await rawTargets(app.endpoint)).filter((t) => t.url === `${fixtureBase}/second`).length;
  assert.equal(secondCountEarly, 0, "非活动标签应惰性恢复（暂不创建子 WebView）");
  await workspace.getByRole("tab", { name: /Acceptance Second/ }).first().click();
  await waitFor(async () => {
    for (const page of app.browser.contexts().flatMap((context) => context.pages())) {
      if (page.url() === `${fixtureBase}/second`) return page;
    }
    return null;
  }, "切到非活动标签时惰性加载 /second", 15000);
  await screenshot(workspace, "C-07-restored.png");
  record("pass", { id: "B8-session-restore", tabsAfter, secondCountEarly });

  // ── v2 标签右键菜单：关闭其他标签 ──────────────────────────
  await workspace.getByRole("tab", { name: /Acceptance Home/ }).first().click({ button: "right" });
  const closeMenu = workspace.getByRole("menu", { name: "标签页操作" });
  await closeMenu.waitFor({ state: "visible", timeout: 5000 });
  await closeMenu.getByRole("menuitem", { name: "关闭其他标签" }).click();
  await waitFor(async () => (await workspace.getByRole("tab").count()) === 1, "关闭其他标签后仅剩当前标签", 8000);
  const remainingTabs = await workspace.getByRole("tab").allTextContents();
  assert.equal(remainingTabs[0].includes("Acceptance Home"), true, "关闭其他标签后应保留被操作标签");
  record("pass", { id: "v2-tab-close-others", remainingTabs });

  // ── v3 新标签页常用网站快捷入口：展示收藏书签并点击打开 ────────
  await workspace.getByRole("button", { name: "新建标签页" }).click();
  await waitFor(async () => (await workspace.getByRole("tab").count()) === 2, "新建空白标签查看常用网站", 8000);
  await workspace.getByRole("heading", { name: "常用网站" }).waitFor({ state: "visible", timeout: 5000 });
  const quickLink = workspace.getByRole("button", { name: "打开「Acceptance Home」" });
  await quickLink.waitFor({ state: "visible", timeout: 5000 });
  // 图标位必须是站点图标组件（真实 favicon 或首字回退头像），不能再是通用地球占位。
  // 本地夹具地址属回环，后端图标抓取按安全策略拒绝 → 这里应稳定显示首字回退「A」。
  const shortcutIcon = quickLink.locator(".browser-newtab-shortcut-icon");
  await waitFor(async () => (await shortcutIcon.locator(".website-favicon").count()) === 1, "快捷入口渲染站点图标组件", 6000);
  assert.equal(await shortcutIcon.locator("svg").count(), 0, "快捷入口不应再渲染通用地球图标");
  const shortcutIconState = await shortcutIcon.locator(".website-favicon").evaluate((el) => ({
    className: el.className,
    letter: el.textContent?.trim() ?? "",
    tag: el.tagName.toLowerCase(),
  }));
  assert.equal(shortcutIconState.className.includes("is-fallback"), true, "回环站点图标应走首字回退");
  assert.equal(shortcutIconState.letter, "A", "回退头像取站点名首字符");
  await workspace.screenshot({ path: path.join(runDir, "C-08-newtab-quicklinks.png"), timeout: 8000 });
  await quickLink.click();
  await waitFor(async () => (await address.inputValue()) === `${fixtureBase}/`, "点击常用网站打开首页", 10000);
  await waitFor(async () => {
    for (const page of app.browser.contexts().flatMap((context) => context.pages())) {
      if (
        page.url() === `${fixtureBase}/` &&
        (await page.locator("#heading").textContent().catch(() => "")) === "Acceptance Home"
      ) {
        return page;
      }
    }
    return null;
  }, "快捷入口创建子 WebView 并加载首页", 15000);
  record("pass", { id: "v3-newtab-quicklinks" });

  // ── v4 浏览历史持久化与清空：重启后仍在，清空后为空状态 ────────
  await workspace.getByRole("button", { name: "历史记录" }).click();
  const restoredHistoryMenu = workspace.locator(".browser-history-menu");
  await restoredHistoryMenu.waitFor({ state: "visible", timeout: 5000 });
  await waitFor(
    () => restoredHistoryMenu.getByText("Acceptance History Entry").first().isVisible(),
    "重启后历史仍保留",
    8000,
  );
  assert.equal(
    await restoredHistoryMenu.getByText("Acceptance Home", { exact: true }).first().isVisible(),
    true,
    "重启后历史包含首页",
  );
  await workspace.screenshot({
    path: path.join(runDir, "C-11-history-persisted.png"),
    timeout: 8000,
  });
  await restoredHistoryMenu.getByRole("button", { name: "清空历史记录" }).click();
  await waitFor(
    () => restoredHistoryMenu.getByText("暂无历史记录").first().isVisible(),
    "清空历史后显示空状态",
    8000,
  );
  assert.equal(await workspace.getByRole("menuitem").count(), 0, "清空后不再有历史条目");
  await workspace.keyboard.press("Escape");
  await restoredHistoryMenu.waitFor({ state: "hidden", timeout: 5000 });
  record("pass", { id: "v4-history-persistence-clear" });

  // ── v5 地址栏聚焦只有一层焦点环（不再叠 1px 边框 + 白色间隙 + 强调色外环）──
  await address.click();
  // border-color / box-shadow 都带 120ms 过渡：聚焦后必须等过渡结束再读计算样式，
  // 否则读到的是过渡起点的旧值（会把「已单层」误判成「仍两层」）。
  const focusStyle = await workspace.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const input = document.querySelector(".browser-address-input");
    if (!input) return null;
    const read = () => {
      const style = getComputedStyle(input);
      return { border: style.borderTopColor, shadow: style.boxShadow, background: style.backgroundColor };
    };
    input.focus();
    await wait(320);
    const focused = read();
    input.blur();
    await wait(320);
    const blurred = read();
    return { focused, blurred };
  });
  assert(focusStyle, "未找到地址栏输入框");
  const focusedBorder = focusStyle.focused.border.replace(/\s+/g, "");
  assert.equal(focusedBorder, "rgba(0,0,0,0)", "聚焦时边框层应为透明（只保留一圈焦点）");
  assert.match(focusStyle.focused.shadow, /px/, "聚焦时应仍有一层可见焦点环");
  assert.equal(
    /255,\s*255,\s*255/.test(focusStyle.focused.shadow),
    false,
    "焦点环不应含白色间隙环（那会读成第二层）",
  );
  assert.notEqual(
    focusStyle.blurred.border.replace(/\s+/g, ""),
    "rgba(0,0,0,0)",
    "未聚焦时仍保留默认描边",
  );
  await workspace.locator(".browser-address-input").focus();
  await delay(320);
  await workspace.screenshot({ path: path.join(runDir, "C-12-address-focus.png"), timeout: 8000 });
  record("pass", { id: "v5-address-focus-single-ring", focusStyle });

  // ── v5 真实站点图标链路（外网可用时）：公网站点应返回 image/* data URL ──
  // 说明：图标抓取按 SSRF 策略禁用系统代理直连，因此用国内可直连站点做探针。
  const liveFavicon = await workspace.evaluate(async () => {
    try {
      const result = await window.__TAURI_INTERNALS__.invoke("nav_website_favicon", {
        url: "https://www.deepseek.com/",
        force: false,
      });
      return {
        ok: true,
        mime: String(result?.mime ?? ""),
        prefix: String(result?.data_url ?? "").slice(0, 24),
      };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error).slice(0, 200) };
    }
  });
  if (liveFavicon.ok) {
    assert.match(liveFavicon.mime, /^image\//, "真实站点图标 MIME 应为图片");
    assert.equal(liveFavicon.prefix.startsWith("data:image/"), true, "真实站点图标应为 data URL 图片");
    record("pass", { id: "v5-live-site-favicon", liveFavicon });
  } else {
    // 外网不可达时只记录环境阻塞，不伪造通过。
    record("skip", { id: "v5-live-site-favicon", reason: "公网站点图标抓取不可用", liveFavicon });
  }

  // ── v6 起始页居中搜索框：空白标签里用居中输入框导航，地址栏同步 ──────
  await workspace.getByRole("button", { name: "新建标签页" }).click();
  const blankTabCount = await workspace.getByRole("tab").count();
  // 新建的空标签会排在末尾；确认当前显示的是起始页（有居中搜索框）
  const centerSearch = workspace.getByRole("searchbox", { name: "新标签页搜索框" });
  await centerSearch.waitFor({ state: "visible", timeout: 8000 });
  await centerSearch.click();
  await centerSearch.fill(`127.0.0.1:${fixturePort}/second`);
  // 居中搜索框与地址栏共用「网址/搜索」解析规则，聚焦只由容器画一层焦点环
  const centerFocusStyle = await workspace.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const box = document.querySelector(".browser-newtab-search");
    const input = document.querySelector(".browser-newtab-search-input");
    if (!box || !input) return null;
    input.focus();
    await wait(320);
    const style = getComputedStyle(box);
    return { border: style.borderTopColor, shadow: style.boxShadow };
  });
  assert(centerFocusStyle, "未找到起始页搜索框");
  assert.equal(
    centerFocusStyle.border.replace(/\s+/g, ""),
    "rgba(0,0,0,0)",
    "起始页搜索框聚焦时边框层应为透明（焦点只画在容器上）",
  );
  assert.equal(/255,\s*255,\s*255/.test(centerFocusStyle.shadow), false, "起始页搜索框焦点环不应含白色间隙环");
  await workspace.screenshot({ path: path.join(runDir, "C-13-newtab-search-focus.png"), timeout: 8000 });
  const hitsBeforeCenterNav = fixtureHits.filter((u) => u === "/second").length;
  await centerSearch.press("Enter");
  await waitFor(
    () => fixtureHits.filter((u) => u === "/second").length > hitsBeforeCenterNav,
    "居中搜索框回车请求 /second",
    15000,
  );
  await waitFor(
    async () => (await address.inputValue()) === `${fixtureBase}/second`,
    "地址栏同步为居中搜索框导航的 URL",
    10000,
  );
  await waitFor(
    () => workspace.getByRole("tab", { name: /Acceptance Second/ }).first().isVisible(),
    "居中搜索框导航后标签标题更新",
    10000,
  );
  assert.equal(await workspace.getByRole("tab").count(), blankTabCount, "导航复用当前空白标签，不新增标签");
  assert.equal(await workspace.getByRole("searchbox", { name: "新标签页搜索框" }).count(), 0, "导航后起始页搜索框消失");
  record("pass", { id: "v6-newtab-search", centerFocusStyle });

  // ── v10 导入 Chrome/Edge 书签：解析、分区映射、幂等与菜单可见性 ──────
  const importOnce = await workspace.evaluate(async (fixturePath) => {
    try {
      return await window.__TAURI_INTERNALS__.invoke("nav_import_bookmarks", {
        path: fixturePath,
        createGroups: true,
      });
    } catch (error) {
      return { error: String(error?.message ?? error).slice(0, 200) };
    }
  }, bookmarkFixturePath);
  assert.equal(importOnce.error, undefined, `书签导入失败：${importOnce.error ?? ""}`);
  assert.deepEqual(
    {
      total: importOnce.total,
      imported: importOnce.imported,
      created: importOnce.created,
      existing: importOnce.existing,
      groupsCreated: importOnce.groupsCreated,
      skippedInvalid: importOnce.skippedInvalid,
      truncated: importOnce.truncated,
    },
    { total: 2, imported: 2, created: 2, existing: 0, groupsCreated: 1, skippedInvalid: 1, truncated: false },
    "首次导入应写入 2 条、去重 1 条、跳过 1 个非 http(s)、新建 1 个分区",
  );

  // 幂等：同一文件再导一次不新增网址、不重复建分区
  const importTwice = await workspace.evaluate(async (fixturePath) => {
    return window.__TAURI_INTERNALS__.invoke("nav_import_bookmarks", {
      path: fixturePath,
      createGroups: true,
    });
  }, bookmarkFixturePath);
  assert.equal(importTwice.created, 0, "重复导入不应新增网址");
  assert.equal(importTwice.existing, 2, "重复导入应全部计入已存在");
  assert.equal(importTwice.groupsCreated, 0, "重复导入不应重复建分区");

  // 数据落位：两条网址进了「验收分组」分区，分区实体存在
  const importedState = await workspace.evaluate(async (fixtureBase) => {
    const targets = await window.__TAURI_INTERNALS__.invoke("nav_list_targets", { includeHidden: true });
    const groups = await window.__TAURI_INTERNALS__.invoke("nav_browser_groups_list");
    const mine = targets.filter(
      (target) => target.target_type === "url" && String(target.url).startsWith(fixtureBase),
    );
    const group = groups.find((item) => item.name === "验收分组");
    return {
      urls: mine.map((target) => ({ name: target.display_name, url: target.url, groupId: target.browser_group_id })),
      group: group ? { id: group.id, name: group.name, itemCount: group.item_count } : null,
    };
  }, fixtureBase);
  assert(importedState.group, "应创建「验收分组」分区");
  const historyBookmark = importedState.urls.find((item) => item.url.endsWith("/history-entry"));
  assert(historyBookmark, "导入的历史页书签应写入网址库");
  assert.equal(historyBookmark.groupId, importedState.group.id, "书签应归入对应分区");
  assert.equal(importedState.group.itemCount >= 1, true, "分区应统计到导入的网址");

  // 重新载入工作台页面，让前端 store 重新读取网址库，再从 UI 确认导入结果可见
  await workspace.reload({ waitUntil: "domcontentloaded" });
  workspace = await waitFor(() => findWorkspacePage(app.browser), "重载后找到工作台页面", 20000, 150);
  await workspace.locator("button[data-nav-page]").first().waitFor({ state: "visible", timeout: 30000 });
  await openBrowserModule(workspace);
  await workspace.getByRole("button", { name: "书签", exact: true }).click();
  const importMenu = workspace.locator(".browser-bookmarks-menu");
  await importMenu.waitFor({ state: "visible", timeout: 8000 });
  await importMenu.getByText("导入浏览器书签").waitFor({ state: "visible", timeout: 5000 });
  await waitFor(
    () => importMenu.getByText("验收分组").first().isVisible(),
    "书签菜单出现导入的分区",
    8000,
  );
  const importedCard = importMenu.getByRole("menuitem", { name: "打开「验收历史页」" });
  await importedCard.waitFor({ state: "visible", timeout: 8000 });
  await workspace.screenshot({ path: path.join(runDir, "C-15-bookmarks-import.png"), timeout: 8000 });
  record("pass", {
    id: "v10-bookmark-import",
    importOnce,
    importTwice,
    group: importedState.group,
    importedUrls: importedState.urls.length,
  });
  await workspace.keyboard.press("Escape");
  await importMenu.waitFor({ state: "hidden", timeout: 5000 });

  // ── v11 加载完成但页面空白：提示条、重新加载/关闭与子 WebView 让位 ──────
  // 重载工作台后先新建空白标签再导航，避免与恢复标签的子 WebView 创建时序竞争
  await workspace.getByRole("button", { name: "新建标签页" }).click();
  await workspace.getByRole("searchbox", { name: "新标签页搜索框" }).waitFor({
    state: "visible",
    timeout: 8000,
  });
  const addressReloaded = workspace.getByLabel("地址栏", { exact: true });
  const blankHitsBefore = fixtureHits.filter((u) => u === "/blank-shell").length;
  await addressReloaded.fill(`${fixtureBase}/blank-shell`);
  await addressReloaded.press("Enter");
  await waitFor(
    () => fixtureHits.filter((u) => u === "/blank-shell").length > blankHitsBefore,
    "导航到空白夹具页",
    15000,
  );
  const blankHint = workspace.locator(".browser-blank-hint");
  await blankHint.waitFor({ state: "visible", timeout: 12000 });
  const blankHintText = (await blankHint.textContent()) ?? "";
  assert.equal(
    blankHintText.includes("页面已加载完成，但没有显示任何内容"),
    true,
    `空白页提示条文案不匹配：${blankHintText}`,
  );
  const blankPage = await waitFor(async () => {
    for (const context of app.browser.contexts()) {
      for (const page of context.pages()) {
        if (page.url().includes("/blank-shell")) return page;
      }
    }
    return null;
  }, "找到空白夹具子 WebView", 8000, 150);
  // 等子 WebView 边界随提示条占位同步完成后再记录高度
  await workspace.waitForTimeout(350);
  const innerWithHint = await blankPage.evaluate(() => window.innerHeight);
  await workspace.screenshot({ path: path.join(runDir, "C-16-blank-page-hint.png"), timeout: 8000 });

  // 重新加载：真实重新请求页面，提示先收起，第二轮探测再次显示
  const hitsBeforeReload = fixtureHits.filter((u) => u === "/blank-shell").length;
  await blankHint.getByRole("button", { name: "重新加载" }).click();
  await waitFor(
    () => fixtureHits.filter((u) => u === "/blank-shell").length > hitsBeforeReload,
    "点击重新加载后重新请求页面",
    12000,
  );
  await blankHint.waitFor({ state: "hidden", timeout: 5000 });
  await blankHint.waitFor({ state: "visible", timeout: 12000 });

  // 关闭提示：提示条消失，子 WebView 高度恢复（占布局高度而非覆盖）
  await blankHint.getByRole("button", { name: "关闭提示" }).click();
  await blankHint.waitFor({ state: "hidden", timeout: 5000 });
  const innerAfterDismiss = await waitFor(
    async () => {
      const height = await blankPage.evaluate(() => window.innerHeight);
      return height > innerWithHint ? height : null;
    },
    "关闭提示后子 WebView 高度恢复",
    5000,
    120,
  );
  assert.equal(
    innerAfterDismiss > innerWithHint,
    true,
    `提示条应压缩子 WebView 高度：${innerWithHint} -> ${innerAfterDismiss}`,
  );

  // 正常有内容的页面不应出现空白提示（探测延迟 2.5s，等过探测窗口）
  await addressReloaded.fill(`${fixtureBase}/second`);
  await addressReloaded.press("Enter");
  await waitFor(
    async () => blankPage.evaluate(() => location.pathname === "/second").catch(() => false),
    "离开空白页回到正常页面",
    10000,
  );
  await workspace.waitForTimeout(3200);
  assert.equal(
    await blankHint.isVisible().catch(() => false),
    false,
    "正常有内容的页面不应显示空白提示条",
  );
  record("pass", {
    id: "v11-blank-page-hint",
    innerWithHint,
    innerAfterDismiss,
    blankHits: fixtureHits.filter((u) => u === "/blank-shell").length,
  });

  record("passed", { runDir });
} catch (error) {
  record("failed", { error: String(error?.stack ?? error), fixtureHits: [...fixtureHits] });
  if (active.browser) {
    try {
      for (const context of active.browser.contexts()) {
        for (const page of context.pages()) {
          if (page.url().includes("workspace.html")) {
            await screenshot(page, "C-failure-workspace.png").catch(() => {});
          }
        }
      }
    } catch {
      // 忽略截图失败
    }
  }
  process.exitCode = 1;
} finally {
  try {
    await active.browser?.close();
  } catch {
    // 忽略
  }
  if (app?.child) await killApp(app.child);
  if (active.logFd) {
    try {
      fs.closeSync(active.logFd);
    } catch {
      // 忽略
    }
  }
  fixtureServer.close();
  // 清理本轮下载的验收文件（仅匹配本轮唯一文件名及其去重后缀）
  try {
    const downloads = path.join(os.homedir(), "Downloads");
    const base = downloadName.replace(/\.txt$/, "");
    for (const name of fs.readdirSync(downloads)) {
      if (name === downloadName || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(\\d+\\)\\.txt$`).test(name)) {
        fs.unlinkSync(path.join(downloads, name));
      }
    }
  } catch {
    // 清理失败不影响结论
  }
  process.exit(process.exitCode ?? 0);
}
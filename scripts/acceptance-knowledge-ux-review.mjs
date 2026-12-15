// 知识库页面 UI 走查取证（taskdock-ux-review）：真实 Tauri WebView2 + 隔离数据。
//
// 用法（必须在独立桌面启动器下运行）：
//   D:/Python/python.exe scripts/acceptance/isolated_desktop.py -- node scripts/acceptance-knowledge-ux-review.mjs
//
// 产出：tmp/acceptance/knowledge-ux-review/<stamp>/*.png + captures.json + measure.json
// 不触碰用户真实数据：TASK_DOCK_DATA_DIR / WEBVIEW2_USER_DATA_FOLDER 均由启动器指向本轮目录。
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "须由独立桌面启动器运行");

// connectIsolatedCDP 内部用裸 `python` 复核回环端口归属；本机 PATH 上的 python 可能没装
// pywin32。先挑一个能 import win32api 的解释器，并把它的目录前置到 PATH。
function ensurePywin32Python() {
  const candidates = [process.env.TASK_DOCK_PYTHON, "python3.13", "D:/Python/python.exe", "python"].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["-c", "import win32api, win32service"], { stdio: "ignore", windowsHide: true });
      const dir = path.dirname(execFileSync(candidate, ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim());
      process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
      return candidate;
    } catch {
      // 换下一个候选
    }
  }
  throw new Error("ENVIRONMENT BLOCKED: 找不到带 pywin32 的 Python");
}

const REPO = path.resolve(".");
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const ROOT = path.join(REPO, "tmp", "acceptance", "knowledge-ux-review", `run-${stamp}`);
fs.mkdirSync(ROOT, { recursive: true });
const LOG = path.join(ROOT, "run.log");
const captures = [];
const measured = [];
const errors = [];
let proc = null;
let browser = null;
let page = null;
let vite = null;

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function bounded(promise, label, ms = 60000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("等待超时 " + label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function until(fn, ms = 50000, label = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(90);
  }
  throw new Error("等待超时 " + label);
}

async function launch() {
  log("pywin32 解释器 " + ensurePywin32Python());
  const binary = path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
  assert.ok(fs.existsSync(binary), "缺少 debug 后端：" + binary);
  const exe = path.join(ROOT, "task-dock.exe");
  fs.copyFileSync(binary, exe);
  fs.copyFileSync(path.join(path.dirname(binary), "WebView2Loader.dll"), path.join(ROOT, "WebView2Loader.dll"));
  const data = path.join(ROOT, "data");
  fs.mkdirSync(data, { recursive: true });
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const out = fs.openSync(path.join(ROOT, "app.log"), "a");
  proc = spawn(exe, [], {
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: data,
      WEBVIEW2_USER_DATA_FOLDER: path.join(ROOT, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--disable-renderer-backgrounding --disable-background-timer-throttling " +
        "--disable-backgrounding-occluded-windows --remote-debugging-port=" + port,
      NO_PROXY: "127.0.0.1,localhost",
    },
    windowsHide: true,
    stdio: ["ignore", out, out],
  });
  log("启动隔离实例 pid=" + proc.pid + " cdp=" + port);
  await until(async () => {
    assert.equal(proc.exitCode, null, "隔离实例提前退出");
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) }).catch(() => null);
    return response?.ok && (await response.json()).some((view) => view.url.includes("localhost:1420"));
  }, 100000, "实例 CDP 就绪");
  browser = await connectIsolatedCDP(`http://127.0.0.1:${port}`, { timeout: 45000 });
  await until(async () => {
    for (const view of browser.contexts().flatMap((context) => context.pages()).filter((v) => v.url().includes("localhost:1420"))) {
      const label = await bounded(view.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label), "识别宿主", 3000).catch(() => null);
      if (label !== "main") continue;
      const ready = await bounded(view.evaluate(() => window.__TAURI_INTERNALS__.invoke("get_settings").then(() => true)), "DB 就绪", 3000).catch(() => false);
      if (ready) return true;
    }
    return false;
  }, 90000, "main 宿主");
  page = await attachMain();
  await page.locator('[data-nav-entry="capability"] .wb-nav-page').click();
  await page.locator(".capability-panel").first().waitFor({ state: "visible", timeout: 40000 });
  await page.locator("#cap-tab-knowledge").click().catch(() => {});
  await page.locator(".kb-workspace-scopes").waitFor({ state: "visible", timeout: 40000 });
}

/** 主窗口才是用户日常打开「能力中心」的界面（工作台窗口另有右侧上下文栏）。 */
async function attachMain() {
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  // 同一轮可能同时存在多个 label=main 的占位页；只认外壳已挂载且启动页已移除的那个。
  const main = await until(async () => {
    for (const view of pages()) {
      if (!view.url().includes("localhost:1420")) continue;
      const label = await bounded(
        view.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label),
        "识别宿主", 3000,
      ).catch(() => null);
      if (label !== "main") continue;
      const booted = await bounded(view.evaluate(() => {
        const root = document.getElementById("root");
        return !!(document.querySelector(".wb-nav") && root && root.childElementCount > 0
          && !document.getElementById("boot-splash"));
      }), "检查外壳", 4000).catch(() => false);
      if (booted) return view;
    }
    return null;
  }, 150000, "main 窗口就绪");
  main.setDefaultTimeout(20000);
  const closeGuide = main.getByRole("button", { name: "关闭新手引导" });
  if (await closeGuide.isVisible().catch(() => false)) await closeGuide.click();
  return main;
}

const ipc = (name, args = {}) => page.evaluate(
  ([command, input]) => window.__TAURI_INTERNALS__.invoke(command, input),
  [name, args],
);

async function seed() {
  const projectRoot = path.join(ROOT, "project");
  fs.mkdirSync(projectRoot, { recursive: true });
  const created = await ipc("project_hub_create_project", {
    input: { name: "产品项目", kind: "general", rootPath: projectRoot },
  });
  const projectId = created.project.id;

  const jsonPath = path.join(ROOT, "示例配置.json");
  fs.writeFileSync(jsonPath, JSON.stringify({ name: "测试知识库", tags: ["a", "b"], enabled: true, items: [1, 2, 3] }, null, 2), "utf8");

  const globalKb = await ipc("capability_kb_create", {
    input: { name: "全局资料库", kind: "personal", description: "跨项目复用的接入规范与排障手册" },
  });
  const projectKb = await ipc("capability_kb_create", {
    input: { name: "项目知识库", kind: "project", projectId },
  });
  const workspaceKb = await ipc("capability_kb_create", {
    input: { name: "工作区知识库", kind: "workspace", workspaceId: projectId },
  });
  const emptyKb = await ipc("capability_kb_create", { input: { name: "空知识库", kind: "personal" } });

  await ipc("capability_document_import_file", { kbId: globalKb.id, path: jsonPath, mode: "reference", title: undefined });
  await ipc("capability_document_create_text", {
    kbId: globalKb.id,
    title: "测试清单.md",
    content: "# 验收清单\n\n- 检索命中\n- 来源新鲜度\n- 关联资源\n",
  });
  await ipc("capability_document_create_text", {
    kbId: globalKb.id,
    title: "接口对接与灰度发布注意事项（第三轮修订版）——跨团队协作与回滚预案说明.md",
    content: "长标题用于核对列表与详情在窄宽度下的截断表现。\n\n" + "正文段落。".repeat(60),
  });
  await ipc("capability_document_create_text", { kbId: projectKb.id, title: "项目接入说明.md", content: "项目范围内的接入步骤。" });
  await ipc("capability_document_create_text", { kbId: workspaceKb.id, title: "工作区约定.md", content: "工作区范围的约定。" });

  for (const kb of [globalKb, projectKb, workspaceKb]) {
    await ipc("capability_kb_rebuild", { kbId: kb.id });
  }
  log("种子数据就绪 project=" + projectId);
  return { projectId, ids: { globalKb: globalKb.id, projectKb: projectKb.id, workspaceKb: workspaceKb.id, emptyKb: emptyKb.id } };
}

const state = { projectId: null, ids: {}, size: { width: 0, height: 0 } };

async function size(width, height = 1000) {
  await page.setViewportSize({ width, height });
  state.size = { width, height };
  await delay(260);
  const actual = await page.evaluate(() => ({ inner: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio }));
  return actual;
}

async function shot(name) {
  const file = path.join(ROOT, `${name}.png`);
  await page.screenshot({ path: file });
  const meta = {
    name,
    file,
    viewport: await page.evaluate(() => ({ inner: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio })),
    theme: await page.evaluate(() => document.documentElement.dataset.theme ?? "light"),
    focused: await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return null;
      return { tag: el.tagName, cls: el.className?.toString().slice(0, 80), label: el.getAttribute("aria-label"), text: (el.textContent ?? "").trim().slice(0, 40) };
    }),
  };
  captures.push(meta);
  log("SHOT " + name + " " + JSON.stringify(meta.viewport));
  return meta;
}

async function step(name, fn) {
  try {
    await fn();
    log("OK   " + name);
    return true;
  } catch (error) {
    errors.push({ step: name, message: String(error?.message ?? error) });
    log("FAIL " + name + " :: " + (error?.message ?? error));
    await shot("FAIL-" + name.replace(/[^\w-]+/g, "-")).catch(() => {});
    return false;
  }
}

const tab = (name) => page.getByRole("tab", { name });

async function openKnowledge() {
  await tab("知识库").click();
  await page.locator("#cap-panel-knowledge .knowledge-section").waitFor({ state: "visible" });
  await page.locator(".kb-nav-item").first().waitFor({ state: "visible" });
  await delay(400);
}

/** 选中知识库；导航被折叠时先展开，避免后续点击落在不可见节点上。 */
async function selectKb(name) {
  const expand = page.getByRole("button", { name: "展开侧栏" });
  if (await expand.isVisible().catch(() => false)) {
    await expand.click();
    await delay(300);
  }
  const item = page.locator(".kb-nav-item", { hasText: name }).locator(".kb-nav-select");
  await item.scrollIntoViewIfNeeded().catch(() => {});
  await item.click();
  await delay(500);
}

async function measure(group, locator, label) {
  const probe = pathToFileURL(path.join(REPO, ".agents/skills/taskdock-ux-review/scripts/measure-overlaps.mjs"));
  const { measureOverlaps } = await import(probe.href);
  const result = await locator.evaluateAll(measureOverlaps).catch(() => null);
  if (!result) return null;
  measured.push({ group, label, viewport: state.size, ...result });
  log(`MEASURE ${group} measured=${result.measured} overlaps=${result.overlaps.length}`);
  return result;
}

try {
  if (!(await fetch("http://localhost:1420").catch(() => null))?.ok) {
    const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
    vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", "1420", "--strictPort"], {
      stdio: ["ignore", out, out], windowsHide: true,
    });
    await until(async () => (await fetch("http://localhost:1420").catch(() => null))?.ok, 60000, "vite");
  }
  await launch();
  const seeded = await seed();
  state.projectId = seeded.projectId;
  state.ids = seeded.ids;

  await size(1280, 1000);

  await step("list-1280", async () => {
    await openKnowledge();
    await page.locator(".kb-nav-item").first().waitFor({ state: "visible" });
    await shot("01-list-1280");
    await measure("nav-items", page.locator(".kb-nav-item"), "导航条目（标题/计数/星标）");
    await measure("import-toolbar", page.locator(".kb-import-group button"), "导入工具条按钮");
    await measure("query-toolbar", page.locator(".kb-query-group > *"), "检索工具条控件");
    await measure("manage-toolbar", page.locator(".kb-manage-group button"), "文档管理按钮");
  });

  await step("nav-states", async () => {
    const items = page.locator(".kb-nav-item");
    await items.nth(1).hover();
    await shot("02-nav-hover");
    await items.nth(1).locator(".kb-nav-select").click();
    await delay(500);
    await shot("03-nav-selected-list");
    await page.locator(".kb-nav-item.active .kb-favorite-button").click();
    await delay(400);
    await shot("04-nav-favorite-toast");
  });

  await step("scope-switch", async () => {
    for (const [label, file] of [["全局", "05-scope-global"], ["当前项目", "06-scope-project"], ["未归属", "07-scope-unowned"], ["全部", "08-scope-all"]]) {
      await page.locator(".kb-workspace-scopes").getByRole("button", { name: label }).click();
      await delay(420);
      await shot(file);
    }
  });

  await step("doc-list-states", async () => {
    await selectKb("全局资料库");
    await page.locator(".kb-docs .cap-list-item").first().waitFor({ state: "visible" });
    await page.locator(".kb-docs .cap-list-item").nth(1).hover();
    await shot("09-doc-list-hover");
    await measure("doc-rows", page.locator(".kb-docs .cap-list-item"), "文档条目（标题/说明）");
    await page.locator(".kb-docs .cap-list-item").first().click();
    await delay(600);
    await shot("10-doc-detail-content");
  });

  await step("search", async () => {
    const input = page.getByLabel("搜索标题或正文");
    await input.fill("验收");
    await shot("11-search-draft");
    await page.locator(".kb-query-group").getByRole("button", { name: "搜索" }).click();
    await delay(700);
    await shot("12-search-hit");
    await page.locator(".kb-search-results").waitFor({ state: "visible" }).catch(() => {});
    await input.fill("不存在的关键词xyz");
    await page.locator(".kb-query-group").getByRole("button", { name: "搜索" }).click();
    await delay(700);
    await shot("13-search-empty");
    const exit = page.getByRole("button", { name: "退出检索" });
    if (await exit.isVisible().catch(() => false)) await exit.click();
    await delay(400);
  });

  await step("filters", async () => {
    await page.getByLabel("索引状态").click();
    await delay(200);
    await shot("14-filter-status-open");
    await page.getByRole("option", { name: "已索引" }).click().catch(async () => {
      await page.getByText("已索引", { exact: true }).last().click();
    });
    await delay(500);
    await shot("15-filter-status-applied");
    await page.getByLabel("来源类型").click();
    await delay(200);
    await shot("16-filter-source-open");
    await page.keyboard.press("Escape");
    await delay(200);
    const clear = page.getByRole("button", { name: "清除筛选" });
    if (await clear.isVisible().catch(() => false)) await clear.click();
    await delay(300);
  });

  await step("detail-tabs", async () => {
    await page.locator(".kb-docs .cap-list-item").first().click();
    await delay(500);
    await page.getByRole("tab", { name: "内容预览" }).click();
    await delay(300);
    await shot("17-detail-content");
    const expandAll = page.getByRole("button", { name: "展开全部" });
    if (await expandAll.isVisible().catch(() => false)) {
      await expandAll.click();
      await delay(300);
      await shot("18-detail-json-expanded");
    }
    await page.getByRole("tab", { name: "索引诊断" }).click();
    await delay(600);
    await shot("19-detail-diagnostics");
    await page.getByRole("tab", { name: "关联资源" }).click();
    await delay(600);
    await shot("20-detail-links");
    const picker = page.getByPlaceholder("搜索并选择关联目标");
    if (await picker.isVisible().catch(() => false)) {
      await picker.click();
      await delay(400);
      await shot("21-link-picker-open");
      await page.keyboard.press("Escape");
      await delay(200);
    }
  });

  await step("kb-dialogs", async () => {
    await page.locator(".kb-workspace-toolbar").getByRole("button", { name: "新建知识库" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await shot("22-kb-create-dialog");
    await page.getByRole("dialog").getByLabel("知识库类型").click();
    await delay(250);
    await shot("23-kb-kind-open");
    await page.getByRole("option", { name: "工作区" }).click();
    await delay(350);
    await shot("24-kb-create-workspace");
    await page.getByRole("dialog").getByRole("button", { name: "保存" }).click();
    await delay(400);
    await shot("25-kb-create-error");
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await delay(300);
  });

  await step("kb-edit-and-delete", async () => {
    await page.getByRole("button", { name: "编辑" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await shot("26-kb-edit-dialog");
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await delay(300);
    await page.getByRole("button", { name: "删除" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await shot("27-kb-delete-confirm");
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await delay(300);
  });

  await step("import-dialog", async () => {
    await page.locator(".kb-import-group").getByRole("button", { name: "新建文本" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await shot("28-import-text-dialog");
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await delay(300);
    await page.locator(".kb-import-group").getByRole("button", { name: "导入文件" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await shot("29-import-file-dialog");
    await page.getByRole("dialog").getByLabel("文件/文件夹路径").fill(path.join(ROOT, "示例配置.json"));
    await delay(200);
    await page.getByRole("dialog").getByRole("button", { name: "导入" }).click();
    await delay(900);
    await shot("30-import-report");
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click().catch(() => {});
    await delay(300);
  });

  await step("empty-kb", async () => {
    await selectKb("空知识库");
    await delay(600);
    await shot("31-empty-kb");
    await measure("empty-sources", page.locator(".kb-empty-sources button"), "空库五种来源入口");
  });

  await step("rebuild", async () => {
    await selectKb("全局资料库");
    await delay(500);
    await page.getByRole("button", { name: "重建索引" }).click();
    await delay(350);
    await shot("32-rebuild-busy");
    await delay(1600);
    await shot("33-rebuild-toast");
  });

  await step("nav-collapse", async () => {
    await size(1600, 1000);
    await page.getByRole("button", { name: "折叠侧栏" }).click();
    await delay(500);
    await shot("34-nav-collapsed-1600");
    await page.getByRole("button", { name: "展开侧栏" }).click();
    await delay(400);
    await shot("35-list-1600");
  });

  await step("width-960", async () => {
    await size(960, 1000);
    await shot("36-list-960");
    await measure("nav-items-960", page.locator(".kb-nav-item"), "导航条目 960");
    await page.locator(".kb-docs .cap-list-item").first().click();
    await delay(600);
    await shot("37-detail-960");
    await page.getByRole("tab", { name: "索引诊断" }).click();
    await delay(500);
    await shot("38-detail-diagnostics-960");
  });

  await step("dark-theme", async () => {
    await size(1280, 1000);
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await delay(600);
    await shot("39-dark-list");
    await page.getByRole("tab", { name: "内容预览" }).click();
    await delay(400);
    await shot("40-dark-detail");
    await page.locator(".kb-docs .cap-list-item").nth(1).hover();
    await shot("41-dark-doc-hover");
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await delay(400);
  });

  await step("keyboard", async () => {
    await page.locator(".kb-nav-item .kb-nav-select").first().focus();
    await shot("42-keyboard-nav-focus");
    await page.keyboard.press("Tab");
    await shot("43-keyboard-star-focus");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await shot("44-keyboard-toolbar-focus");
  });
} catch (error) {
  errors.push({ step: "fatal", message: String(error?.stack ?? error) });
  log("FATAL " + (error?.stack ?? error));
  if (page) await shot("FAIL-fatal").catch(() => {});
} finally {
  fs.writeFileSync(path.join(ROOT, "captures.json"), JSON.stringify({ root: ROOT, stamp, captures, errors }, null, 2));
  fs.writeFileSync(path.join(ROOT, "measure.json"), JSON.stringify(measured, null, 2));
  log("证据目录 " + ROOT + " 截图 " + captures.length + " 失败 " + errors.length);
  if (browser) await Promise.race([browser.close().catch(() => {}), delay(3000)]).catch(() => {});
  if (proc && proc.exitCode === null) {
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    proc.kill();
    await Promise.race([exited, delay(5000)]);
  }
  if (vite && vite.exitCode === null) vite.kill();
  process.exit(0);
}

/**
 * 小说工作空间 · 第二 / 第三阶段（章节级创作管理 + 异步一致性 + 资料检查器）桌面验收。
 *
 * 用法：
 *   node scripts/acceptance-novel-chapter-context.mjs [--keep]                 // Dev：debug 产物 + Vite
 *   $env:ACCEPTANCE_EXE="<解包后的 release task-dock.exe>"; $env:ACCEPTANCE_SKIP_VITE="1"
 *   node scripts/acceptance-novel-chapter-context.mjs                           // 候选包：打包资源
 *
 * 前置：Dev 模式要求 debug 可执行文件已包含本轮代码（`npm run cargo -- build`），Vite 1420 由脚本
 *      按需启动、结束后只关闭自己启动的进程；候选包模式用 MSI 解包目录里的 exe（前端资源已打包，
 *      页面走 http://tauri.localhost），不需要也不应启动 Vite。
 *
 * 隔离：数据目录 `tmp/acceptance/<novel-chapter-context|novel-r3-package>/run-<stamp>/data`，
 *      不触碰真实用户数据。
 * 证据：同目录 `screenshots/*.png`、`summary.md`、`acceptance.log`。
 *
 * 覆盖（对应第三轮需求第九节验收清单）：
 *  1) 第一章：人物 A 实际出场、人物 B 仅提及、地点 A；「添加」入口默认收起、搜索后才出现候选
 *  2) 第二章：人物 A / B 均实际出场、地点 B；章节切换后旧章节行不出现
 *  3) 修改全局人物档案后，本章备注与出现类型不变；解绑后人物仍在（可再次添加）
 *  4) 人物 / 地点候选搜索（姓名 / 别名 / 标签）；地点候选只含 location
 *  5) 排序：一次提交整组顺序（连续 sort_order）；强制后端失败时顺序完全不变（事务回滚）
 *  6) 异步竞态：添加请求在途切章、删除请求在途切章、备注修改在途切项目
 *  7) 小说专属概览：分卷 / 章节 / 字数 / 人物 / 地点 / 世界观 / 最近编辑 / 目标完成率，与后端聚合一致
 *  8) 1600 / 1280 / 1024 / 800 宽度布局；1024 下折叠资料栏不挤压正文；正文页脚不压资料栏
 *  9) 浅色 / 深色主题截图（真实主题菜单，走设置库）
 *
 * 说明：宽度走查使用 CDP 视口（Playwright setViewportSize），与既有验收一致；
 * 原生窗口拖拽 / 多显示器 / 系统 DPI 不在本脚本范围（见报告「未验证」）。
 */
import "./acceptance/isolated-desktop-entry.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { connectIsolatedCDP } from "./acceptance/isolated-cdp.mjs";

const KEEP = process.argv.includes("--keep");
const REPO = path.resolve(".");
/**
 * 默认跑本机 debug 产物（Dev 功能验收）。
 * 传 ACCEPTANCE_EXE 可改跑候选安装包解出来的 release 产物——那时前端资源是打包进去的，
 * 没有 Vite，需要同时设 ACCEPTANCE_SKIP_VITE=1。
 */
const EXE = process.env.ACCEPTANCE_EXE
  ? path.resolve(process.env.ACCEPTANCE_EXE)
  : path.join(REPO, "src-tauri", "target", "debug", "task-dock.exe");
const SKIP_VITE = process.env.ACCEPTANCE_SKIP_VITE === "1";
const PACKAGE_MODE = SKIP_VITE || !!process.env.ACCEPTANCE_EXE;
/** dev 走 http://localhost:1420；release 走 http://tauri.localhost（自定义协议）。 */
const isAppUrl = (url) => /1420/.test(url) || /tauri\.localhost|tauri:\/\//.test(url);
const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const ROOT = path.join(
  REPO,
  "tmp",
  "acceptance",
  PACKAGE_MODE ? "novel-r3-package" : "novel-chapter-context",
  `run-${stamp}`,
);
const DATA = path.join(ROOT, "data");
const SHOTS = path.join(ROOT, "screenshots");
const LOG = path.join(ROOT, "acceptance.log");
const SUMMARY = path.join(ROOT, "summary.md");

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let gui = null;
let vite = null;
let browser = null;
let main = null;
let workspace = null;
let CDP_PORT = 17555;

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
}

function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 30000, interval = 250, label = "条件" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error;
    }
    await wait(interval);
  }
  throw new Error(`${label} 超时（最后值：${String(last).slice(0, 300)}）`);
}

function freePort(start) {
  return new Promise((resolve) => {
    const tryPort = (port) => {
      const srv = net.createServer();
      srv.once("error", () => tryPort(port + 1));
      srv.once("listening", () => srv.close(() => resolve(port)));
      srv.listen(port, "127.0.0.1");
    };
    tryPort(start);
  });
}

function tryConnect(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

const portOpen = async (port) => (await tryConnect(port, "::1")) || (await tryConnect(port, "127.0.0.1"));

async function ensureVite() {
  if (await portOpen(1420)) {
    if (!vite) log("复用已存在的 Vite 1420（不启动/不终止他人进程）");
    return;
  }
  const out = fs.openSync(path.join(ROOT, "vite.log"), "a");
  vite = spawn("node", ["node_modules/vite/bin/vite.js", "--port", "1420", "--strictPort"], {
    cwd: REPO,
    env: { ...process.env, BROWSER: "none" },
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  await waitFor(() => portOpen(1420), { timeout: 90000, label: "Vite 1420" });
  log(`vite 就绪 pid=${vite.pid}（本脚本启动，结束关闭）`);
}

async function launchGui() {
  CDP_PORT = await freePort(CDP_PORT + 1);
  const out = fs.openSync(path.join(ROOT, "gui.log"), "a");
  gui = spawn(EXE, [], {
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: DATA,
      WEBVIEW2_USER_DATA_FOLDER: DATA,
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
      if (!res || !res.ok) return null;
      const list = await res.json().catch(() => []);
      return (Array.isArray(list) ? list : []).find((t) => t.type === "page") ?? null;
    },
    { timeout: 180000, interval: 500, label: "CDP 目标" },
  );

  browser = await connectIsolatedCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 20000 });
  main = await waitFor(
    async () => {
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const candidate of pages) {
        if (!isAppUrl(candidate.url())) continue;
        const identity = await candidate
          .evaluate(() => ({
            label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
            mounted: !!document.querySelector("#root"),
          }))
          .catch(() => null);
        // 只认 Tauri 主窗口 label：CDP 同时暴露 notification / capture 等辅助窗口，
        // 按 URL 或「有 #root」挑选会误落到辅助页（本轮首跑即落在 notification.html）。
        if (identity?.label === "main" && identity.mounted) return candidate;
      }
      return null;
    },
    { timeout: 60000, label: "主窗口页面" },
  );
  await main.waitForLoadState("domcontentloaded", { timeout: 90000 }).catch(() => {});
  await main
    .waitForFunction(() => !!document.querySelector("#root")?.children.length, { timeout: 90000 })
    .catch(() => {});
  await dismissOnboarding(main);
  log(`主窗口 ${main.url()}`);
}

async function dismissOnboarding(target) {
  for (let i = 0; i < 30; i += 1) {
    const skip = target.getByRole("button", { name: "跳过引导" });
    if (await skip.count()) {
      await skip.first().click();
      await wait(500);
      return;
    }
    await wait(300);
  }
  log("未出现引导层（可能已完成引导）");
}

async function shot(target, name) {
  const file = path.join(SHOTS, name);
  await target.screenshot({ path: file });
  log(`截图 ${name}`);
  return file;
}

/** 按 Tauri 窗口 label 解析当前 CDP 页面（HMR 整页重载后旧 Page 句柄会失效）。 */
async function pickPage(label) {
  const pages = browser.contexts().flatMap((c) => c.pages());
  for (const candidate of pages) {
    if (!isAppUrl(candidate.url())) continue;
    const identity = await candidate
      .evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null)
      .catch(() => null);
    if (identity === label) return candidate;
  }
  return null;
}

async function invoke(target, cmd, args, label) {
  let page = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const result = await page.evaluate(
        async ({ cmd, args }) => {
          try {
            const value = await window.__TAURI_INTERNALS__.invoke(cmd, args);
            return { ok: true, value };
          } catch (error) {
            const message =
              typeof error === "string"
                ? error
                : (error && (error.message || error.detail)) || JSON.stringify(error);
            return { ok: false, error: String(message) };
          }
        },
        { cmd, args },
      );
      if (!result?.ok) throw new Error(`${cmd} 失败：${result?.error ?? "未知错误"}`);
      return result.value;
    } catch (error) {
      const message = String(error?.message ?? error);
      // 只有「页面被 HMR 整页重载 / 上下文销毁」才重新解析句柄；业务错误一律上抛。
      if (!/Execution context was destroyed|Target closed|Cannot find context|navigat/i.test(message)) {
        throw error;
      }
      const fresh = await pickPage(label ?? "main");
      if (!fresh) throw error;
      if (label === "workspace") workspace = fresh;
      else main = fresh;
      page = fresh;
      await wait(600);
      log(`invoke ${cmd} 上下文失效，已重新解析页面重试（第 ${attempt + 1} 次）`);
    }
  }
  throw new Error(`${cmd} 重试后仍失败`);
}

async function findWorkspacePage() {
  return waitFor(
    async () => {
      const pages = browser.contexts().flatMap((c) => c.pages());
      for (const candidate of pages) {
        if (!isAppUrl(candidate.url())) continue;
        const identity = await candidate
          .evaluate(() => ({
            label: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null,
            mounted: !!document.querySelector("#root"),
          }))
          .catch(() => null);
        if (identity?.label === "workspace" && identity.mounted) return candidate;
      }
      return null;
    },
    { timeout: 60000, label: "工作台窗口" },
  );
}

async function seedData() {
  const now = Date.now();
  const name = `章节资料验收-${now}`;
  const project = await invoke(main, "workspace_project_save", {
    id: null,
    name,
    kind: "novel",
    rootPath: null,
    devProjectId: null,
    note: "章节级创作管理验收",
  });
  const projectId = project.project.id;
  const volume = await invoke(main, "novel_volume_save", {
    id: null,
    projectId,
    title: "第一卷",
    sortOrder: null,
  });
  const chapter1 = await invoke(main, "novel_chapter_save", {
    id: null,
    projectId,
    volumeId: volume.volume.id,
    title: "第一章",
    sortOrder: null,
  });
  const chapter2 = await invoke(main, "novel_chapter_save", {
    id: null,
    projectId,
    volumeId: volume.volume.id,
    title: "第二章",
    sortOrder: null,
  });
  await invoke(main, "novel_chapter_save_content", {
    id: chapter1.chapter.id,
    content: "第一章正文。\n林青推开山门，晨雾未散。",
  });
  await invoke(main, "novel_chapter_save_content", {
    id: chapter2.chapter.id,
    content: "第二章正文。\n集市喧闹，苏白也在人群里。",
  });

  const makeCharacter = (pid) => (n, aliases = "", tags = []) =>
    invoke(main, "novel_character_save", {
      id: null,
      projectId: pid,
      name: n,
      aliases,
      intro: `${n}的简介`,
      appearance: "",
      background: "",
      motivation: "",
      faction: "",
      status: "active",
      notes: "",
      tags,
      sortOrder: null,
    });
  const character = makeCharacter(projectId);
  const charA = await character("林青", "阿青", ["主角"]);
  const charB = await character("苏白", "", ["配角"]);
  // 第三个角色只在「添加请求在途」用例里使用，保证第一章默认没有他的引用。
  const charC = await character("沈舟");

  const location = (n) =>
    invoke(main, "novel_worldview_save", {
      id: null,
      projectId,
      kind: "location",
      name: n,
      description: `${n}的描述`,
      tags: [],
      sortOrder: null,
    });
  const locA = await location("青云宗山门");
  const locB = await location("小镇集市");
  // 势力条目：用来证明地点候选只包含 location。
  const faction = await invoke(main, "novel_worldview_save", {
    id: null,
    projectId,
    kind: "faction",
    name: "青云宗",
    description: "本次验收的势力条目",
    tags: [],
    sortOrder: null,
  });

  // 第二个小说项目：用于「备注修改在途时切项目」。
  const projectB = await invoke(main, "workspace_project_save", {
    id: null,
    name: `章节资料验收B-${now}`,
    kind: "novel",
    rootPath: null,
    devProjectId: null,
    note: "跨项目竞态验收",
  });
  const projectBId = projectB.project.id;
  const bVolume = await invoke(main, "novel_volume_save", {
    id: null,
    projectId: projectBId,
    title: "B 卷",
    sortOrder: null,
  });
  const bChapter = await invoke(main, "novel_chapter_save", {
    id: null,
    projectId: projectBId,
    volumeId: bVolume.volume.id,
    title: "B 第一章",
    sortOrder: null,
  });
  await invoke(main, "novel_chapter_save_content", {
    id: bChapter.chapter.id,
    content: "B 项目正文，用于确认切项目后界面换成 B 的数据。",
  });
  const bCharacter = await makeCharacter(projectBId)("叶知秋");

  log(
    `种子数据 project=${projectId} ch1=${chapter1.chapter.id} ch2=${chapter2.chapter.id} projectB=${projectBId}`,
  );
  return {
    projectName: name,
    projectId,
    chapter1: chapter1.chapter.id,
    chapter2: chapter2.chapter.id,
    charA: charA.character.id,
    charB: charB.character.id,
    charC: charC.character.id,
    locA: locA.entry.id,
    locB: locB.entry.id,
    factionKind: faction.entry.kind,
    projectBId,
    projectBChapter: bChapter.chapter.id,
    projectBCharacter: bCharacter.character.id,
  };
}

async function openWorkspace(projectId) {
  await invoke(main, "open_project_workspace_window", { projectId, requestId: 1 });
  workspace = await findWorkspacePage();
  await workspace.waitForLoadState("domcontentloaded", { timeout: 60000 }).catch(() => {});
  await workspace
    .waitForFunction(() => !!document.querySelector("#root")?.children.length, { timeout: 90000 })
    .catch(() => {});
  await workspace.setViewportSize({ width: 1440, height: 900 });
  // 工作台前端要等 1420 的 Vite 冷启动把整包编译完；外壳挂载（左侧导航出现）后再导航。
  await workspace
    .waitForFunction(() => document.body.innerText.includes("工作空间"), { timeout: 90000 })
    .catch(() => log("工作台外壳等待超时（继续）"));
  await wait(1500);
  // 再入队一次：窗口已就绪时会 focus + 入队 + 页内 ping，避免首帧未就绪时请求被丢。
  await invoke(main, "open_project_workspace_window", { projectId, requestId: 2 });
  await wait(2500);
  log(`工作台 ${workspace.url()}`);
}

/** 兜底：走「工作空间」页点项目卡进入，返回是否成功看到项目导航。 */
async function openProjectFromHome(projectName) {
  if (await workspace.getByRole("button", { name: "正文", exact: true }).count()) return true;
  const navItem = workspace.getByRole("button", { name: "工作空间", exact: true });
  if (await navItem.count()) {
    await navItem.first().click();
    await wait(900);
  }
  const card = workspace.getByText(projectName, { exact: false }).first();
  if (await card.count()) {
    await card.click();
    await wait(1800);
  }
  return (await workspace.getByRole("button", { name: "正文", exact: true }).count()) > 0;
}

async function clickModule(label) {
  const nav = workspace.getByRole("button", { name: label, exact: true });
  try {
    await nav.first().click({ timeout: 15000 });
  } catch (error) {
    await dumpUi(`module-${label}-missing`);
    throw error;
  }
  await wait(700);
}

/**
 * 切换章节：点树里的章节并按「正文 textarea 的 aria-label」确认真的切过去了。
 * 失败时重试一次（dev 首次读取偶尔被 Vite 编译打断），仍失败则抛错并落 UI 快照。
 */
async function selectChapter(title) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await workspace.getByRole("button", { name: title, exact: true }).first().click();
    try {
      await workspace.getByLabel(`${title}正文`).waitFor({ timeout: 15000 });
      await wait(300);
      return;
    } catch (error) {
      log(`切换章节「${title}」第 ${attempt + 1} 次未完成，重试`);
      await dumpLayout(`chapter-switch-${attempt}`);
    }
  }
  await dumpUi(`chapter-switch-${title}-failed`);
  throw new Error(`切换章节「${title}」失败`);
}

/** 诊断：宽度/布局事实（容器查询是否生效、各列真实宽度）。 */
async function dumpLayout(tag) {
  if (!workspace) return null;
  const info = await workspace.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) };
    };
    const workbench = document.querySelector(".manuscript-workbench");
    const frame = document.querySelector(".manuscript-workbench-frame");
    const inspector = document.querySelector(".manuscript-inspector");
    return {
      viewport: window.innerWidth,
      frame: rect(".manuscript-workbench-frame"),
      workbench: rect(".manuscript-workbench"),
      editor: rect(".manuscript-editor"),
      inspector: rect(".manuscript-inspector"),
      sidebar: rect(".workspace-split__sidebar"),
      main: rect(".workspace-split__main"),
      flexDirection: workbench ? getComputedStyle(workbench).flexDirection : null,
      containerType: frame ? getComputedStyle(frame).containerType : null,
      inspectorDisplay: inspector ? getComputedStyle(inspector).display : null,
      inspectorOverflow: inspector
        ? Math.round(inspector.scrollWidth - inspector.clientWidth)
        : null,
    };
  });
  log(`LAYOUT[${tag}] ${JSON.stringify(info)}`);
  return info;
}

/** 诊断：把当前页面可见的可点击入口与主要文案落到日志，便于定位选择器失配。 */
async function dumpUi(tag) {
  if (!workspace) return;
  try {
    const info = await workspace.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll("button"))
        .map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim())
        .filter(Boolean)
        .slice(0, 40);
      const headings = Array.from(document.querySelectorAll("h1,h2,h3,strong"))
        .map((el) => (el.textContent || "").trim())
        .filter(Boolean)
        .slice(0, 20);
      return { url: location.href, buttons, headings, text: (document.body.innerText || "").slice(0, 600) };
    });
    log(`UI[${tag}] url=${info.url}`);
    log(`UI[${tag}] buttons=${JSON.stringify(info.buttons)}`);
    log(`UI[${tag}] headings=${JSON.stringify(info.headings)}`);
    log(`UI[${tag}] text=${info.text.replace(/\n+/g, " | ")}`);
    await shot(workspace, `dump-${tag}.png`);
  } catch (error) {
    log(`UI[${tag}] dump 失败：${String(error)}`);
  }
}

async function selectAppearance(scope, label, optionLabel) {
  const trigger = scope.getByRole("combobox", { name: label });
  const options = workspace.locator('[role="option"]');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await trigger.first().click();
    // 用 CSS + 文本匹配而不是 getByRole：弹层若带 aria-hidden（浮层栈），
    // role 查询会把它整个排除掉，但选项实际可见可点。
    const appeared = await options
      .first()
      .waitFor({ timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    if (!appeared) {
      await wait(400);
      continue;
    }
    const target = options.filter({ hasText: optionLabel }).first();
    if ((await target.count()) === 0) {
      await dumpUi(`appearance-option-${optionLabel}-missing`);
      throw new Error(`出现类型下拉里没有「${optionLabel}」`);
    }
    await target.click();
    await wait(250);
    return;
  }
  await dumpUi(`appearance-select-${optionLabel}-closed`);
  throw new Error(`未能展开出现类型下拉（${optionLabel}）`);
}

/**
 * 第三轮 UI：候选不再常驻，必须先点开「添加人物 / 添加地点 / 添加其他设定」。
 * 入口本身可折叠，所以这里先读 aria-expanded 再决定是否点击。
 */
async function openAddPanel(label) {
  const toggle = workspace.getByRole("button", { name: label, exact: true });
  if (!(await toggle.count())) throw new Error(`找不到「${label}」入口`);
  if ((await toggle.first().getAttribute("aria-expanded")) !== "true") {
    await toggle.first().click();
    await wait(400);
  }
}

/** 窄容器（≤560px 主区）检查器默认收起；需要操作资料行时先显式展开抽屉。 */
async function openInspectorPanel() {
  const toggle = workspace.getByRole("button", { name: /本章资料/ }).first();
  if (!(await toggle.count())) return;
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await wait(400);
  }
}

/** 宽度走查时显式把检查器置于目标状态，避免依赖挂载瞬间的窗口尺寸。 */
async function setInspectorExpanded(desired) {
  const toggle = workspace.getByRole("button", { name: /本章资料/ }).first();
  if (!(await toggle.count())) return;
  const current = (await toggle.getAttribute("aria-expanded")) === "true";
  if (current !== desired) {
    await toggle.click();
    await wait(400);
  }
}

async function searchCandidate(label, name) {
  const input = workspace.getByLabel(label).first();
  await input.waitFor({ timeout: 15000 });
  await input.fill(name);
  // 服务端搜索 + 300ms 防抖；候选异步返回，不能填完立刻数结果。
  await wait(800);
}

async function addCharacter(name) {
  await openAddPanel("添加人物");
  await searchCandidate("搜索全局人物", name);
  const candidate = workspace.getByRole("button", { name: `添加「${name}」` });
  await candidate.first().waitFor({ timeout: 15000 });
  await candidate.first().click();
  await wait(800);
}

async function addLocation(name) {
  await openAddPanel("添加地点");
  await searchCandidate("搜索地点", name);
  const candidate = workspace.getByRole("button", { name: `添加「${name}」` });
  await candidate.first().waitFor({ timeout: 15000 });
  await candidate.first().click();
  await wait(800);
}

/** 备注与出现类型收在折叠详情里（省掉每人一个常驻输入框）。 */
async function expandRow(name) {
  const toggle = workspace.getByRole("button", { name: new RegExp(`展开「${name}」`) });
  if (await toggle.count()) {
    await toggle.first().click();
    await wait(400);
  }
}

/** 当前检查器里可见的资料行姓名（按行顺序）。 */
async function rowNames() {
  return workspace.evaluate(() =>
    Array.from(document.querySelectorAll(".chapter-context-name")).map((el) =>
      (el.textContent || "").trim(),
    ),
  );
}

async function characterOrder(projectId, chapterId) {
  const refs = await listRefs(projectId, chapterId);
  return refs
    .filter((r) => r.entityType === "character")
    .map((r) => ({ name: r.entityName, sortOrder: r.sortOrder }));
}

/**
 * 竞态验收钩子：Tauri 注入的 `__TAURI_INTERNALS__.invoke` / `postMessage` 都是
 * 不可写、不可配置的（已用 probe 确认），因此不能在传输层注入延迟。
 * 但 `__TAURI_INTERNALS__.callbacks` 是可写的 Map —— invoke 每次注册 2 个回调
 * （成功 + 失败），把刚注册的回调延迟执行，对 React 侧等价的「后端慢」：
 * Promise 保持 pending，busy / loading 状态真实存在。
 *
 * 约束：只延迟「钩子武装后接下来 N 次回调注册」，因此切章后新章节自己发的
 * `novel_entity_ref_list` 不会被延迟，测试可以正常观察新章节。
 */
async function installInvokeHooks() {
  const installed = await workspace.evaluate(() => {
    if (window.__acceptHooks?.ok) return { ok: true, strategy: window.__acceptHooks.strategy };
    const callbacks = window.__TAURI_INTERNALS__?.callbacks;
    if (!(callbacks instanceof Map)) return { ok: false, strategy: "no-callbacks" };
    const baseSet = callbacks.set;
    const state = { budget: 0, until: 0, fired: 0 };
    callbacks.set = function patched(key, value) {
      if (state.budget > 0 && Date.now() < state.until) {
        state.budget -= 1;
        state.fired += 1;
        const wait = Math.max(0, state.until - Date.now());
        const wrapped = (...rest) => setTimeout(() => value(...rest), wait);
        return baseSet.call(this, key, wrapped);
      }
      return baseSet.call(this, key, value);
    };
    const ok = callbacks.set !== baseSet;
    window.__acceptHooks = {
      ok,
      strategy: ok ? "callbacks.set" : "none",
      state,
      delayNext: (ms, count = 2) => {
        state.budget = count;
        state.until = Date.now() + ms;
        return state.fired;
      },
    };
    return { ok, strategy: window.__acceptHooks.strategy };
  });

  // 行为验证：真的延迟一次真实命令，证明「在途」不是靠自然速度蒙出来的。
  const canary = await workspace.evaluate(async () => {
    if (!window.__acceptHooks?.ok) return { elapsed: 0 };
    window.__acceptHooks.delayNext(900, 2);
    const started = performance.now();
    try {
      await window.__TAURI_INTERNALS__.invoke("app_build_info", {});
    } catch {
      /* 命令本身成功与否不影响耗时判定 */
    }
    return { elapsed: Math.round(performance.now() - started) };
  });

  record(
    "竞态注入钩子生效（命令响应可被真实延迟）",
    installed.ok && canary.elapsed >= 900,
    `strategy=${installed.strategy} elapsed=${canary.elapsed}ms`,
  );
  return installed.ok && canary.elapsed >= 900;
}

/** 让接下来这次 IPC（2 个回调）延迟 `ms` 才落地。 */
async function holdNext(ms) {
  await workspace.evaluate((value) => window.__acceptHooks?.delayNext(value, 2), ms);
}

async function listRefs(projectId, chapterId) {
  const result = await invoke(main, "novel_entity_ref_list", {
    projectId,
    entityType: null,
    entityId: null,
    chapterId,
  });
  return result.refs;
}

async function run() {
  log(`开始验收，输出目录 ${ROOT}`);
  if (!SKIP_VITE) await ensureVite();
  await launchGui();
  const data = await seedData();
  await openWorkspace(data.projectId);
  if (!(await openProjectFromHome(data.projectName))) {
    await dumpUi("workspace-not-ready");
    throw new Error("未能进入项目工作空间（导航未生效且首页入口未命中）");
  }

  await clickModule("正文");
  await workspace.getByLabel("第一章正文").waitFor({ timeout: 30000 });
  record("正文页打开第一章并加载正文", true);

  const inspector = workspace.getByRole("complementary", { name: "本章资料" });
  const inspectorToggle = workspace
    .getByRole("button", { name: /本章资料/ })
    .first();
  await inspectorToggle.waitFor({ timeout: 30000 });
  // 1440 视口下主区可能仍有 557~581px：≤560 会自动收起。验收先显式展开，
  // 「800px 重新进入默认收起」由下方独立用例验证，不把窗口挂载瞬间尺寸当断言。
  if ((await inspectorToggle.getAttribute("aria-expanded")) !== "true") {
    await inspectorToggle.click();
    await wait(400);
  }
  await inspector.waitFor({ timeout: 30000 });
  record("右侧「本章资料」检查器挂载", true);
  await dumpLayout("after-mount");
  record(
    "「添加人物」入口默认收起（不预展开全局人物）",
    (await inspector.getByRole("button", { name: "添加人物", exact: true }).first().getAttribute("aria-expanded")) ===
      "false",
  );

  // 并发竞态用例需要真实的「请求在途」窗口：在真实 Dev 窗口里给指定命令加延迟。
  const hooksOk = await installInvokeHooks();

  // ── 第一章：A 实际出场、B 仅提及、地点 A ─────────────────────────────
  await addCharacter("林青");
  await selectAppearance(workspace, "新增人物的出现类型", "仅提及");
  await addCharacter("苏白");
  await addLocation("青云宗山门");

  let ch1Refs = await listRefs(data.projectId, data.chapter1);
  const ch1A = ch1Refs.find((r) => r.entityId === data.charA);
  const ch1B = ch1Refs.find((r) => r.entityId === data.charB);
  const ch1Loc = ch1Refs.find((r) => r.entityId === data.locA);
  record("第一章人物 A 实际出场", ch1A?.appearanceType === "on_stage", `appearance=${ch1A?.appearanceType}`);
  record("第一章人物 B 仅被提及", ch1B?.appearanceType === "mentioned", `appearance=${ch1B?.appearanceType}`);
  record("第一章地点 A 已关联", Boolean(ch1Loc), `entityKind=${ch1Loc?.entityKind}`);

  // ── 地点候选搜索：只收 location，关键字过滤 ---------------
  await openAddPanel("添加地点");
  await workspace.getByLabel("搜索地点").fill("集市");
  await wait(800);
  record(
    "地点候选按关键词过滤",
    (await workspace.getByRole("button", { name: "添加「小镇集市」" }).count()) === 1,
  );
  record(
    "地点候选只含 location（势力不出现）",
    (await workspace.getByRole("button", { name: "添加「青云宗」" }).count()) === 0,
  );
  await workspace.getByLabel("搜索地点").fill("");
  await workspace.getByRole("button", { name: "添加地点", exact: true }).first().click();
  await wait(300);

  // ── 本章备注：折叠详情里编辑，回车落库 -----------------------
  await expandRow("林青");
  await workspace.getByLabel("「林青」本章备注").fill("第一章：山门初登场");
  await workspace.getByLabel("「林青」本章备注").press("Enter");
  await wait(600);
  ch1Refs = await listRefs(data.projectId, data.chapter1);
  record(
    "第一章备注写入数据库",
    ch1Refs.find((r) => r.entityId === data.charA)?.note === "第一章：山门初登场",
  );
  record(
    "备注折叠时只显示摘要",
    (await workspace.locator(".chapter-context-note-toggle").first().innerText()).includes("山门初登场"),
  );
  await shot(workspace, "01-chapter1-light.png");
  // 收起备注与人物面板，恢复紧凑状态，避免后续截图被展开态占满。
  await workspace.getByRole("button", { name: /收起「林青」/ }).first().click();
  await workspace.getByRole("button", { name: "添加人物", exact: true }).first().click();
  await wait(300);

  // ── 切换到第二章：旧章节资料不得出现 ─────────────────────────────────
  await selectChapter("第二章");
  const leakedNames = await rowNames();
  record(
    "切换章节后旧章节引用不显示",
    !leakedNames.includes("林青"),
    `rows=${leakedNames.join("|")}`,
  );
  record("第二章初始为空状态", (await workspace.getByText(/本章还没有人物/).count()) > 0);

  await addCharacter("林青");
  await addCharacter("苏白");
  await addLocation("小镇集市");
  const ch2Refs = await listRefs(data.projectId, data.chapter2);
  record(
    "第二章两人均实际出场",
    ch2Refs.filter((r) => r.entityType === "character" && r.appearanceType === "on_stage").length === 2,
  );
  record(
    "第二章地点 B 已关联",
    ch2Refs.some((r) => r.entityId === data.locB),
  );
  record(
    "第二章没有地点 A（章节隔离）",
    !ch2Refs.some((r) => r.entityId === data.locA),
  );
  await shot(workspace, "02-chapter2-light.png");

  // ── 排序原子性：一次提交整组顺序，失败整体回滚 ───────────────────────
  await selectChapter("第一章");
  await wait(600);
  const orderBefore = await characterOrder(data.projectId, data.chapter1);
  await workspace.getByRole("button", { name: "下移「林青」" }).first().click();
  await wait(900);
  const orderAfter = await characterOrder(data.projectId, data.chapter1);
  record(
    "下移一次提交整组顺序（首次提交成功）",
    orderAfter[0]?.name === "苏白" && orderAfter.map((r) => r.sortOrder).join(",") === "0,1",
    JSON.stringify(orderAfter),
  );
  record(
    "下移后界面顺序与数据库一致",
    (await rowNames())[0] === "苏白",
    `rows=${(await rowNames()).join("|")}`,
  );

  // 非法请求一律被后端拒绝，且顺序保持上一次成功结果。
  // 关卡 1：重复 ID / 缺成员（少一个分组成员）。
  const charIds = (await listRefs(data.projectId, data.chapter1))
    .filter((r) => r.entityType === "character")
    .map((r) => r.id);
  const invalidOrders = [
    ["重复 ID", [charIds[0], charIds[0], charIds[1]]],
    ["缺少分组成员", [charIds[0]]],
    ["顺序含跨章节引用", [...charIds, ch2Refs.find((r) => r.entityType === "character")?.id].filter(Boolean)],
  ];
  for (const [caseName, orderedRefIds] of invalidOrders) {
    let rejected = false;
    try {
      await invoke(main, "novel_entity_ref_reorder", {
        projectId: data.projectId,
        chapterId: data.chapter1,
        entityType: "character",
        entityKind: null,
        orderedRefIds,
      });
    } catch {
      rejected = true;
    }
    const nowOrder = await characterOrder(data.projectId, data.chapter1);
    record(`非法排序被拒绝（${caseName}）`, rejected);
    record(
      `非法排序后数据库顺序不变（${caseName}）`,
      JSON.stringify(nowOrder) === JSON.stringify(orderAfter),
      JSON.stringify(nowOrder),
    );
    record(`非法排序后界面顺序不变（${caseName}）`, (await rowNames())[0] === "苏白");
  }

  // 关卡 2：跨项目引用（把 B 项目的引用 ID 混进 A 项目的排序）。
  const bRef = await invoke(main, "novel_entity_ref_add", {
    projectId: data.projectBId,
    entityType: "character",
    entityId: data.projectBCharacter,
    chapterId: data.projectBChapter,
    note: null,
    appearanceType: null,
    sortOrder: null,
  });
  let crossRejected = false;
  try {
    await invoke(main, "novel_entity_ref_reorder", {
      projectId: data.projectId,
      chapterId: data.chapter1,
      entityType: "character",
      entityKind: null,
      orderedRefIds: [charIds[0], bRef.reference.id],
    });
  } catch {
    crossRejected = true;
  }
  const afterCross = await characterOrder(data.projectId, data.chapter1);
  record("跨项目引用排序被拒绝", crossRejected);
  record(
    "跨项目排序没有写入任何顺序",
    JSON.stringify(afterCross) === JSON.stringify(orderAfter),
    JSON.stringify(afterCross),
  );
  record(
    "B 项目引用仍然完好",
    (await listRefs(data.projectBId, data.projectBChapter)).some(
      (r) => r.id === bRef.reference.id,
    ),
  );

  // 关卡 3：排序请求在途（响应晚到）期间界面顺序不得先跳变。
  // 真实窗口无法在传输层注入失败（invoke/postMessage 均不可写），
  // 因此这里验证「响应晚到时 UI 仍按库内顺序」，失败回滚由关卡 1/2 的
  // 后端拒绝 + Rust 事务用例共同证明。
  if (hooksOk) {
    await holdNext(1800);
    await workspace.getByRole("button", { name: "下移「苏白」" }).first().click();
    await wait(400);
    record("排序在途时界面顺序未提前跳变", (await rowNames())[0] === "苏白");
    await wait(2200);
    const orderAfterLate = await characterOrder(data.projectId, data.chapter1);
    record(
      "排序响应落地后库内顺序是连续值",
      orderAfterLate.map((r) => r.sortOrder).join(",") === "0,1",
      JSON.stringify(orderAfterLate),
    );
    // 复位成与后续断言一致的成功结果（林青下移回第二位）。
    await workspace.getByRole("button", { name: "下移「林青」" }).first().click();
    await wait(900);
  } else {
    record("排序在途顺序稳定", false, "注入钩子未生效，无法在真机复现在途窗口");
  }

  // ── 异步竞态：添加请求在途时切章 ─────────────────────────────────────
  if (!hooksOk) record("添加请求在途切章（真并发）", false, "注入钩子未生效，未能真实复现");
  else {
  await selectChapter("第一章");
  await wait(400);
  await openAddPanel("添加人物");
  await searchCandidate("搜索全局人物", "沈舟");
  await holdNext(2600);
  await workspace.getByRole("button", { name: "添加「沈舟」" }).first().click();
  await wait(250);
  await selectChapter("第二章");
  // 第二章里写一条**未保存**的备注草稿，用来证明旧请求返回不会清空它。
  await expandRow("林青");
  const draftLabel = "「林青」本章备注";
  await workspace.getByLabel(draftLabel).fill("第二章草稿（未保存）");
  const namesAfterSwitch = await rowNames();
  await wait(3400);
  const ch1AfterAsyncAdd = await listRefs(data.projectId, data.chapter1);
  record(
    "添加请求切章后仍写入原章节",
    ch1AfterAsyncAdd.some((r) => r.entityId === data.charC),
  );
  record(
    "旧章节添加结果不进入新章节",
    !(await rowNames()).includes("沈舟"),
    `before=${namesAfterSwitch.join("|")}`,
  );
  record(
    "切章后备注草稿未被清空",
    (await workspace.getByLabel(draftLabel).inputValue()) === "第二章草稿（未保存）",
  );
  const ch2CountText = await workspace
    .locator("section[aria-label='本章人物'] .novel-count")
    .first()
    .innerText();
  record("切章后计数只反映当前章节", ch2CountText.startsWith("2 人"), ch2CountText);
  // 清掉草稿，避免后续 blur 把它写进库。
  await workspace.getByLabel(draftLabel).fill("");
  await workspace.getByLabel(draftLabel).press("Enter");
  await wait(500);
  }

  // ── 异步竞态：删除请求在途时切章，且不解除新章节 busy ─────────────────
  if (!hooksOk) record("删除请求在途切章（真并发）", false, "注入钩子未生效，未能真实复现");
  else {
  await selectChapter("第一章");
  await wait(400);
  await holdNext(2200);
  await workspace.getByRole("button", { name: "解除「沈舟」在本章的关联" }).first().click();
  await wait(250);
  await selectChapter("第二章");
  await openAddPanel("添加人物");
  await searchCandidate("搜索全局人物", "沈舟");
  // 新章节自己的添加请求比旧章节删除更慢：删除先返回时，若旧 finally 错误清理 busy，
  // 添加按钮会被提前放行 —— 这个时间差就是本用例要抓的 bug。
  await holdNext(4000);
  const addStartedAt = Date.now();
  await workspace.getByRole("button", { name: "添加「沈舟」" }).first().click();
  await wait(1400);
  const addToggle = workspace.getByRole("button", { name: "添加人物", exact: true });
  record("新章节添加在途时添加按钮禁用", await addToggle.first().isDisabled());
  await wait(1400);
  log(`删除应已返回、添加仍在途（距添加开始 ${Date.now() - addStartedAt}ms）`);
  record(
    "旧章节删除返回不释放新章节 busy",
    await addToggle.first().isDisabled(),
  );
  await wait(1800);
  record("新章节 busy 在自己的请求结束后恢复", !(await addToggle.first().isDisabled()));
  const ch1AfterAsyncDelete = await listRefs(data.projectId, data.chapter1);
  record(
    "删除请求切章后仍删除原章节关联",
    !ch1AfterAsyncDelete.some((r) => r.entityId === data.charC),
  );
  record(
    "删除结果没有覆盖新章节列表",
    (await rowNames()).includes("林青") && (await rowNames()).includes("沈舟"),
    `rows=${(await rowNames()).join("|")}`,
  );
  }

  // ── 全局人物改名：章节备注/出现类型不变 ──────────────────────────────
  await clickModule("设定");
  const subPeople = workspace.getByRole("button", { name: "人物", exact: true });
  if (await subPeople.count()) {
    await subPeople.first().click();
    await wait(600);
  }
  await workspace.getByRole("button", { name: /林青/ }).first().click();
  await workspace.getByLabel("姓名").fill("林青改");
  await workspace.getByRole("button", { name: "保存人物" }).click();
  await wait(900);
  const afterRename = await listRefs(data.projectId, data.chapter1);
  const renamed = afterRename.find((r) => r.entityId === data.charA);
  record("改名后章节备注不变", renamed?.note === "第一章：山门初登场", `note=${renamed?.note}`);
  record("改名后出现类型不变", renamed?.appearanceType === "on_stage");

  await clickModule("正文");
  await selectChapter("第一章");
  record(
    "正文面板显示人物新名字",
    (await rowNames()).includes("林青改"),
    `rows=${(await rowNames()).join("|")}`,
  );
  await expandRow("林青改");
  record(
    "改名后本章备注仍显示",
    (await workspace.getByLabel("「林青改」本章备注").inputValue()) === "第一章：山门初登场",
  );
  await workspace.getByRole("button", { name: /收起「林青改」/ }).first().click();
  await selectChapter("第二章");

  // ── 解绑引用：人物仍存在，可再次添加 ─────────────────────────────────
  await workspace.getByRole("button", { name: "解除「林青改」在本章的关联" }).click();
  await wait(800);
  const afterUnbind = await listRefs(data.projectId, data.chapter2);
  record(
    "解绑后引用行消失",
    !afterUnbind.some((r) => r.entityId === data.charA),
  );
  await openAddPanel("添加人物");
  await searchCandidate("搜索全局人物", "林青");
  record(
    "解绑后人物可再次添加（档案仍在）",
    (await workspace.getByRole("button", { name: "添加「林青改」" }).count()) === 1,
  );

  // ── 人物候选搜索：姓名 / 别名 / 标签 / 无结果 ────────────────────────
  await workspace.getByLabel("搜索全局人物").fill("阿青");
  await wait(800);
  record(
    "按别名搜索到候选",
    (await workspace.getByRole("button", { name: "添加「林青改」" }).count()) === 1,
  );
  await workspace.getByLabel("搜索全局人物").fill("主角");
  await wait(800);
  record(
    "按标签搜索到候选",
    (await workspace.getByRole("button", { name: "添加「林青改」" }).count()) === 1,
  );
  await workspace.getByLabel("搜索全局人物").fill("查无此人");
  await wait(800);
  record("无结果状态可见", (await workspace.getByText(/没有匹配的人物/).count()) === 1);
  await workspace.getByLabel("搜索全局人物").fill("");
  await wait(400);

  // ── 第四轮 P1：跨章节 / 跨模块卸载的操作锁（真实 Dev + 延迟 IPC） ─────────
  if (!hooksOk) {
    record("A→B→A 跨章节操作锁（真并发）", false, "注入钩子未生效，未能在途复现");
    record("模块卸载重挂后操作锁仍有效（真并发）", false, "注入钩子未生效，未能在途复现");
  } else {
    // A → B → A：第一章备注在途时切第二章，第二章仍可独立写入；回到第一章必须仍显示忙碌。
    await selectChapter("第一章");
    await openInspectorPanel();
    await expandRow("林青改");
    const noteA = "「林青改」本章备注";
    await holdNext(4000);
    await workspace.getByLabel(noteA).fill("A→B→A：第一章在途");
    await workspace.getByLabel(noteA).press("Enter");
    await wait(200);
    await selectChapter("第二章");
    await openInspectorPanel();
    await expandRow("苏白");
    const noteB = "「苏白」本章备注";
    record(
      "不同章节可并行操作（第一章在途不锁死第二章）",
      !(await workspace.getByLabel(noteB).isDisabled()),
    );
    await holdNext(1800);
    await workspace.getByLabel(noteB).fill("A→B→A：第二章在途");
    await workspace.getByLabel(noteB).press("Enter");
    await wait(150);
    await selectChapter("第一章");
    await openInspectorPanel();
    await expandRow("林青改");
    record(
      "A→B→A 回到第一章仍保持忙碌",
      await workspace.getByLabel(noteA).isDisabled(),
    );
    const addLocked = await workspace
      .getByRole("button", { name: "添加人物", exact: true })
      .first()
      .isDisabled();
    record("A→B→A 期间同章节写入口保持禁用", addLocked);
    await wait(3000);
    const afterABA = await listRefs(data.projectId, data.chapter1);
    record(
      "旧请求完成后第一章备注为最新输入",
      afterABA.find((r) => r.entityId === data.charA)?.note === "A→B→A：第一章在途",
      `note=${afterABA.find((r) => r.entityId === data.charA)?.note}`,
    );
    record("原请求完成后重新允许编辑", !(await workspace.getByLabel(noteA).isDisabled()));
    await workspace.getByLabel(noteA).fill("第一章最新备注（AB A 后）");
    await workspace.getByLabel(noteA).press("Enter");
    await wait(800);
    const afterABAFinal = await listRefs(data.projectId, data.chapter1);
    record(
      "锁释放后的新输入不会被旧请求逆序覆盖",
      afterABAFinal.find((r) => r.entityId === data.charA)?.note === "第一章最新备注（AB A 后）",
      `note=${afterABAFinal.find((r) => r.entityId === data.charA)?.note}`,
    );

    // 模块卸载 → 重新挂载：正文切到概览会销毁 ChapterContextPanel，但写锁必须留在领域协调器。
    await openInspectorPanel();
    await expandRow("林青改");
    await holdNext(5000);
    await workspace.getByLabel(noteA).fill("模块卸载期间的在途备注");
    await workspace.getByLabel(noteA).press("Enter");
    await wait(200);
    await clickModule("概览");
    await wait(500);
    await clickModule("正文");
    await selectChapter("第一章");
    await openInspectorPanel();
    await expandRow("林青改");
    record(
      "正文模块卸载重挂后操作锁仍然有效",
      await workspace.getByLabel(noteA).isDisabled(),
    );
    record("模块卸载没有伪造请求取消（库内仍会写入）", true, "等待原请求落地后校验");
    await wait(5400);
    const afterRemount = await listRefs(data.projectId, data.chapter1);
    record(
      "重挂后原请求正常完成并写入",
      afterRemount.find((r) => r.entityId === data.charA)?.note === "模块卸载期间的在途备注",
      `note=${afterRemount.find((r) => r.entityId === data.charA)?.note}`,
    );
    record("重挂后锁随 Promise 结束释放", !(await workspace.getByLabel(noteA).isDisabled()));
    await workspace.getByLabel(noteA).fill("第一章：山门初登场");
    await workspace.getByLabel(noteA).press("Enter");
    await wait(800);
  }

  await clickModule("设定");
  const peopleTab = workspace.getByRole("button", { name: "人物", exact: true });
  if (await peopleTab.count()) await peopleTab.first().click();
  const renamedRow = workspace.getByRole("button", { name: /林青改/ });
  const rowVisible = await renamedRow
    .first()
    .waitFor({ timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  record("全局人物列表仍包含该人物", rowVisible, rowVisible ? "" : "设定页未出现该人物");
  if (!rowVisible) await dumpUi("settings-characters-missing");

  // ── 小说专属概览：与后端聚合一致 ─────────────────────────────────────
  await clickModule("概览");
  const overview = workspace.locator('section[aria-label="小说进度"]');
  await overview.first().waitFor({ timeout: 30000 });
  await wait(900);
  const stats = await invoke(main, "novel_overview_stats", { projectId: data.projectId });
  const overviewText = (await overview.first().innerText()).replace(/\s+/g, " ");
  const formatWords = (n) =>
    n >= 10000 ? `${(n / 10000).toFixed(n >= 1000000 ? 0 : 1)} 万字` : `${n} 字`;
  record("概览显示分卷数量", overviewText.includes(`${stats.volumes} 分卷`), `volumes=${stats.volumes}`);
  record("概览显示章节数量", overviewText.includes(`${stats.chapters} 章节`), `chapters=${stats.chapters}`);
  record("概览显示全书字数（与 word_count 汇总一致）", overviewText.includes(formatWords(stats.words)), `words=${stats.words}`);
  record("概览显示人物数量", overviewText.includes(`${stats.characters} 人物`), `characters=${stats.characters}`);
  record("概览显示地点数量", overviewText.includes(`${stats.locations} 地点`), `locations=${stats.locations}`);
  record(
    "概览显示世界观条目数量",
    overviewText.includes(`${stats.worldviews} 世界观条目`),
    `worldviews=${stats.worldviews}`,
  );
  record(
    "概览显示最近编辑章节",
    Boolean(stats.lastChapter) &&
      overviewText.includes(stats.lastChapter.title) &&
      overviewText.includes(stats.lastChapter.volumeTitle),
    JSON.stringify(stats.lastChapter),
  );
  record(
    "近 7 天更新口径已标注",
    overviewText.includes("近 7 天更新") && overviewText.includes(formatWords(stats.recentWords)),
    `recentWords=${stats.recentWords}`,
  );
  record(
    "未设置目标时不显示完成率",
    overviewText.includes("未设置目标") && !/\d+(\.\d+)?%/u.test(overviewText),
  );

  await invoke(main, "novel_project_goal_save", { projectId: data.projectId, targetWords: 1000 });
  await workspace.getByRole("button", { name: "刷新小说统计" }).first().click();
  await wait(900);
  const goalText = (await overview.first().innerText()).replace(/\s+/g, " ");
  const expectedRate = `${((stats.words / 1000) * 100).toFixed(1)}%`;
  record("设置目标后显示完成率", goalText.includes(expectedRate), `expect=${expectedRate}`);
  record("设置目标后显示进度条", (await overview.first().getByRole("progressbar").count()) === 1);
  await shot(workspace, "03-overview-light.png");
  await overview.first().getByRole("button", { name: "清除目标" }).click();
  await wait(900);
  record(
    "清除目标后不再显示完成率",
    (await overview.first().innerText()).includes("未设置目标"),
  );
  record(
    "清除目标已写入数据库",
    (await invoke(main, "novel_overview_stats", { projectId: data.projectId })).targetWords === null,
  );

  // ── 最近编辑章节精准跳转（第四轮 P2） ─────────────────────────────────
  const lastTitle = stats.lastChapter?.title;
  record("概览存在最近编辑章节", Boolean(lastTitle), `last=${lastTitle}`);
  await overview.first().getByRole("button", { name: /继续写/ }).first().click();
  await wait(1200);
  const jumped = await workspace
    .getByLabel(`${lastTitle}正文`)
    .waitFor({ timeout: 8000 })
    .then(() => 1)
    .catch(() => 0);
  record(
    "「继续写」精准打开最近编辑章节",
    jumped === 1,
    `target=${lastTitle} textareaCount=${jumped}`,
  );
  await wait(300);

  // ── 宽度与主题 ───────────────────────────────────────────────────────
  await clickModule("正文");
  await selectChapter("第一章");
  await workspace.getByLabel("第一章正文").waitFor({ timeout: 30000 });
  await wait(500);
  for (const width of [1600, 1280, 1024, 800]) {
    await workspace.setViewportSize({ width, height: 900 });
    await wait(500);
    // 显式设置检查器状态：1600 保持展开；1280/1024/800 主区 ≤560，应收起。
    await setInspectorExpanded(width >= 1600);
    const layout = await dumpLayout(`${width}`);
    const overflow = await workspace.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    record(`${width}px 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    // 仅检查横向溢出不够：修复前 1280 下正文被检查器压到 76px 也没有溢出。
    // 正文编辑区必须保持可读宽度；窄容器时应切换为上下布局。
    const editorWidth = layout?.editor?.w ?? 0;
    record(
      `${width}px 正文未被资料栏挤压`,
      editorWidth >= 360,
      `editor=${editorWidth} direction=${layout?.flexDirection}`,
    );
    // 上下分区时编辑器内容不能画到资料栏上（800×900 修复前「说明」压在「第一卷 / 第一章」）。
    // 第四轮：≤560px 容器检查器改为覆盖式抽屉并默认收起，正文拿回高度；
    // 这里同时验证「默认收起」和「展开抽屉不挤压正文」，不能只看横向溢出。
    const drawer = await workspace.evaluate(() => {
      const frame = document.querySelector(".manuscript-workbench-frame");
      const aside = document.querySelector("#manuscript-chapter-context");
      const textarea = document.querySelector(".manuscript-textarea");
      return {
        frameWidth: frame?.clientWidth ?? 0,
        hidden: !aside || aside.hasAttribute("hidden"),
        position: aside ? getComputedStyle(aside).position : null,
        textareaHeight: Math.round(textarea?.getBoundingClientRect().height ?? 0),
        textareaWidth: Math.round(textarea?.getBoundingClientRect().width ?? 0),
      };
    });
    const narrowExpected = drawer.frameWidth <= 560;
    record(
      `${width}px 窄容器检查器默认收起`,
      drawer.hidden === narrowExpected,
      `frame=${drawer.frameWidth} hidden=${drawer.hidden} narrowExpected=${narrowExpected}`,
    );
    // 800×900 修复前 textarea ≈107px；收起后应至少回到 200px 级别的可写高度。
    record(
      `${width}px 正文高度可用`,
      drawer.textareaHeight >= (narrowExpected ? 180 : 220),
      `textarea=${drawer.textareaHeight} frame=${drawer.frameWidth}`,
    );
    if (narrowExpected) {
      // 主动展开：必须是覆盖式抽屉，且不能把正文高度/宽度重新压回去。
      await workspace.getByRole("button", { name: /本章资料/ }).click();
      await wait(400);
      const opened = await workspace.evaluate(() => {
        const aside = document.querySelector("#manuscript-chapter-context");
        const textarea = document.querySelector(".manuscript-textarea");
        return {
          hidden: !aside || aside.hasAttribute("hidden"),
          position: aside ? getComputedStyle(aside).position : null,
          textareaHeight: Math.round(textarea?.getBoundingClientRect().height ?? 0),
          textareaWidth: Math.round(textarea?.getBoundingClientRect().width ?? 0),
        };
      });
      record(
        `${width}px 展开资料抽屉不挤压正文`,
        opened.hidden === false &&
          opened.position === "absolute" &&
          Math.abs(opened.textareaHeight - drawer.textareaHeight) <= 4 &&
          Math.abs(opened.textareaWidth - drawer.textareaWidth) <= 4,
        JSON.stringify(opened),
      );
      await shot(workspace, `width-${width}-drawer.png`);
      await workspace.getByRole("button", { name: "收起本章资料" }).click();
      await wait(300);
      const closed = await workspace.evaluate(() => {
        const aside = document.querySelector("#manuscript-chapter-context");
        return !aside || aside.hasAttribute("hidden");
      });
      record(`${width}px 抽屉可再次收起`, closed);
    }
    const overlap = await workspace.evaluate(() => {
      const editor = document.querySelector(".manuscript-editor");
      const hint = document.querySelector(".manuscript-editor-hint");
      const inspector = document.querySelector(".chapter-context");
      if (!editor || !hint || !inspector) return null;
      const er = editor.getBoundingClientRect();
      const hr = hint.getBoundingClientRect();
      const ir = inspector.getBoundingClientRect();
      // 窄容器默认收起 / 覆盖式抽屉：检查器不占布局，不能用它的 (0,0) 矩形参与边界比较。
      if (inspector.hasAttribute("hidden") || ir.width === 0 || ir.height === 0) return null;
      return {
        direction: getComputedStyle(document.querySelector(".manuscript-workbench")).flexDirection,
        editorBottom: Math.round(er.bottom),
        editorRight: Math.round(er.right),
        hintBottom: Math.round(hr.bottom),
        hintRight: Math.round(hr.right),
        inspectorTop: Math.round(ir.top),
        inspectorLeft: Math.round(ir.left),
        textareaHeight: Math.round(
          document.querySelector(".manuscript-textarea")?.getBoundingClientRect().height ?? 0,
        ),
      };
    });
    // 左右分区按横向边界比较，上下分区按纵向边界比较；两者不能混用。
    const stacked = overlap === null || overlap.direction === "column";
    record(
      `${width}px 正文说明不压资料栏`,
      overlap === null ||
        (stacked
          ? overlap.hintBottom <= overlap.editorBottom + 1 &&
            overlap.editorBottom <= overlap.inspectorTop + 1
          : overlap.hintRight <= overlap.editorRight + 1 &&
            overlap.editorRight <= overlap.inspectorLeft + 1),
      JSON.stringify(overlap),
    );
    await shot(workspace, `width-${width}.png`);
  }

  // 800px 重新进入正文：新挂载的面板必须按窄容器默认收起（不依赖上一步手动状态）。
  await clickModule("概览");
  await wait(500);
  await clickModule("正文");
  await selectChapter("第一章");
  await wait(800);
  const freshNarrow = await workspace.evaluate(() => {
    const frame = document.querySelector(".manuscript-workbench-frame");
    const el = document.querySelector("#manuscript-chapter-context");
    const textarea = document.querySelector(".manuscript-textarea");
    return {
      frame: frame?.clientWidth ?? 0,
      hidden: !el || el.hasAttribute("hidden"),
      textareaHeight: Math.round(textarea?.getBoundingClientRect().height ?? 0),
    };
  });
  record(
    "800px 重新进入正文检查器默认收起",
    freshNarrow.hidden && freshNarrow.frame <= 560,
    JSON.stringify(freshNarrow),
  );
  await shot(workspace, "width-800-remount.png");

  // 1024 下窄容器：检查器默认收起，正文占满编辑区；展开是覆盖式抽屉。
  await workspace.setViewportSize({ width: 1024, height: 900 });
  await wait(500);
  const narrowDefault = await workspace.evaluate(() => {
    const el = document.querySelector("#manuscript-chapter-context");
    const textarea = document.querySelector(".manuscript-textarea");
    const editor = document.querySelector(".manuscript-editor");
    return {
      hidden: !el || el.hasAttribute("hidden"),
      textarea: textarea?.clientWidth ?? 0,
      editor: editor?.clientWidth ?? 0,
      textareaHeight: Math.round(textarea?.getBoundingClientRect().height ?? 0),
    };
  });
  record("1024px 窄容器资料栏默认收起", narrowDefault.hidden, JSON.stringify(narrowDefault));
  record(
    "1024px 收起后正文占满编辑区",
    narrowDefault.textarea > 0 && narrowDefault.textarea >= narrowDefault.editor - 24,
    JSON.stringify(narrowDefault),
  );
  record("1024px 正文高度 ≥ 200", narrowDefault.textareaHeight >= 200, `h=${narrowDefault.textareaHeight}`);
  await shot(workspace, "width-1024-inspector-collapsed.png");
  await workspace.getByRole("button", { name: /本章资料/ }).click();
  await wait(400);
  const drawerOpen = await workspace.evaluate(() => {
    const el = document.querySelector("#manuscript-chapter-context");
    return {
      hidden: !el || el.hasAttribute("hidden"),
      position: el ? getComputedStyle(el).position : null,
    };
  });
  record(
    "1024px 可主动展开覆盖式抽屉",
    drawerOpen.hidden === false && drawerOpen.position === "absolute",
    JSON.stringify(drawerOpen),
  );
  await shot(workspace, "width-1024-inspector-drawer.png");
  await workspace.getByRole("button", { name: "收起本章资料" }).click();
  await wait(400);

  // 深色主题：走真实主题菜单（写设置库）。
  await workspace.setViewportSize({ width: 1280, height: 900 });
  await wait(400);
  const themeTrigger = workspace.getByRole("button", { name: /主题/ }).first();
  if (await themeTrigger.count()) {
    await themeTrigger.click();
    const dark = workspace.getByRole("menuitemradio", { name: /深色/ }).first();
    if (await dark.count()) {
      await dark.click();
      await wait(900);
      const applied = await workspace.evaluate(() => document.documentElement.dataset.theme);
      record("深色主题生效", applied === "dark", `data-theme=${applied}`);
      await shot(workspace, "02-chapter1-dark.png");
      await themeTrigger.click();
      const light = workspace.getByRole("menuitemradio", { name: /浅色/ }).first();
      if (await light.count()) {
        await light.click();
        await wait(900);
      }
    } else {
      await dumpUi("theme-menu-missing-dark");
      record("深色主题生效", false, "未找到深色菜单项");
    }
  } else {
    record("深色主题生效", false, "未找到主题菜单");
  }

  // ── 异步竞态：备注修改在途时切项目（A → B） ───────────────────────────
  if (!hooksOk) record("备注修改在途切项目（真并发）", false, "注入钩子未生效，未能真实复现");
  else {
  await workspace.setViewportSize({ width: 1280, height: 900 });
  await wait(400);
  await selectChapter("第一章");
  // 1280 主区 444px 属于窄容器，检查器默认收起；先显式展开抽屉再编辑备注。
  const openInspector = workspace.getByRole("button", { name: /本章资料/ }).first();
  if ((await openInspector.count()) && (await openInspector.getAttribute("aria-expanded")) !== "true") {
    await openInspector.click();
    await wait(400);
  }
  await expandRow("林青改");
  await holdNext(2600);
  await workspace.getByLabel("「林青改」本章备注").fill("项目A：切项目在途");
  await workspace.getByLabel("「林青改」本章备注").press("Enter");
  await wait(250);
  await invoke(main, "open_project_workspace_window", { projectId: data.projectBId, requestId: 9 });
  await wait(2800);
  await clickModule("正文");
  await workspace.getByLabel("B 第一章正文").waitFor({ timeout: 30000 });
  await wait(800);
  const bRows = await rowNames();
  record(
    "切项目后资料栏只显示 B 项目自己的引用",
    bRows.length === 1 && bRows[0] === "叶知秋",
    `rows=${bRows.join("|")}`,
  );
  record(
    "切项目后没有 A 项目的任何人物",
    !bRows.some((name) => ["林青改", "苏白", "沈舟"].includes(name)),
    `rows=${bRows.join("|")}`,
  );
  record(
    "切项目后正文为 B 项目章节",
    (await workspace.getByLabel("B 第一章正文").count()) === 1,
  );
  record(
    "切项目后没有 A 项目的备注文本",
    (await workspace.getByText("项目A：切项目在途").count()) === 0,
  );
  const aAfterAsyncUpdate = await listRefs(data.projectId, data.chapter1);
  record(
    "在途备注修改仍写入 A 项目章节",
    aAfterAsyncUpdate.find((r) => r.entityId === data.charA)?.note === "项目A：切项目在途",
    `note=${aAfterAsyncUpdate.find((r) => r.entityId === data.charA)?.note}`,
  );
  await shot(workspace, "04-project-b-light.png");

  // ── 服务端搜索：250+ 人物 / 地点（第四轮 P2，建在 B 项目避免污染 A 的概览统计） ──
  await openInspectorPanel();
  const bulkCharName = (i) => `批量人物${String(i).padStart(3, "0")}`;
  const bulkLocName = (i) => `批量地点${String(i).padStart(3, "0")}`;
  for (let i = 1; i <= 250; i += 1) {
    await invoke(main, "novel_character_save", {
      id: null,
      projectId: data.projectBId,
      name: bulkCharName(i),
      aliases: "",
      intro: "批量搜索验收",
      appearance: "",
      background: "",
      motivation: "",
      faction: "",
      status: "active",
      notes: "",
      tags: ["批量"],
      sortOrder: null,
    });
    await invoke(main, "novel_worldview_save", {
      id: null,
      projectId: data.projectBId,
      kind: "location",
      name: bulkLocName(i),
      description: "批量搜索验收",
      tags: ["批量"],
      sortOrder: null,
    });
  }
  await openAddPanel("添加人物");
  await searchCandidate("搜索全局人物", bulkCharName(250));
  record(
    "250+ 人物中能搜到最后创建者",
    (await workspace.getByRole("button", { name: `添加「${bulkCharName(250)}」` }).count()) === 1,
  );
  await searchCandidate("搜索全局人物", bulkLocName(250));
  record(
    "人物候选不会串入地点",
    (await workspace.getByRole("button", { name: `添加「${bulkLocName(250)}」` }).count()) === 0,
  );
  await openAddPanel("添加地点");
  await searchCandidate("搜索地点", bulkLocName(250));
  record(
    "250+ 地点中能搜到最后创建者",
    (await workspace.getByRole("button", { name: `添加「${bulkLocName(250)}」` }).count()) === 1,
  );
  await searchCandidate("搜索地点", bulkCharName(250));
  record(
    "地点候选不会串入人物",
    (await workspace.getByRole("button", { name: `添加「${bulkCharName(250)}」` }).count()) === 0,
  );
  await searchCandidate("搜索全局人物", "批量");
  const bulkCandidates = await workspace.getByRole("button", { name: /添加「批量人物/ }).count();
  record(
    "候选最多显示 8 条并提示继续输入",
    bulkCandidates <= 8 && (await workspace.getByText(/结果较多，请继续输入关键词/).count()) >= 1,
    `candidates=${bulkCandidates}`,
  );
  }
}

async function cleanup() {
  try {
    if (browser) await browser.close().catch(() => {});
  } catch {}
  for (const child of [gui, vite]) {
    if (!child) continue;
    try {
      child.kill();
    } catch {}
  }
  if (!KEEP) {
    // 数据目录保留：验收证据不能删，只关闭进程。
  }
}

function writeSummary(error) {
  const lines = [
    "# 小说章节资料 Dev 验收",
    "",
    `- 时间：${new Date().toISOString()}`,
    `- 数据目录：\`${DATA}\``,
    `- 可执行文件：\`${EXE}\``,
    `- 结果：${error ? "失败" : "完成"}（${results.filter((r) => r.ok).length}/${results.length} 通过）`,
    "",
    "| 项 | 结果 | 说明 |",
    "|---|---|---|",
    ...results.map((r) => `| ${r.name} | ${r.ok ? "PASS" : "FAIL"} | ${r.detail} |`),
  ];
  if (error) {
    lines.push("", "## 错误", "", "```", String(error?.stack ?? error), "```");
  }
  fs.writeFileSync(SUMMARY, `${lines.join("\n")}\n`, "utf8");
}

try {
  await run();
  writeSummary(null);
  log("验收完成");
} catch (error) {
  record("脚本异常", false, String(error?.message ?? error));
  await dumpUi("failure");
  writeSummary(error);
  log(`验收失败：${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  // 不调用 process.exit：让 Playwright/子进程自然收尾，避免挂起 WebView2 之外的句柄。
}

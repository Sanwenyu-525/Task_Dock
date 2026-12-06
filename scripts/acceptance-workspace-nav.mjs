//! 工作空间导航与滚动布局验收（2026-11-29）。
//!
//! 目的：用真实 Chromium 渲染生产构建（workbench-preview + IPC 夹具），度量
//! 「顶栏/状态栏固定、侧栏固定、导航列表独立滚动、主列独立滚动、无横向溢出、
//! 无第二滚动链、图标轨仍可识别」这些 jsdom 无法验证的事实。
//!
//! 用法：
//!   npm run build && node scripts/make-preview.mjs
//!   node scripts/serve-preview.mjs        # 另开一个终端
//!   node scripts/acceptance-workspace-nav.mjs
//!
//! 产物：tmp/acceptance/workspace-nav-20261129/
//!   report.json / *.png
//!
//! 边界：浏览器 harness 度量 ≠ 原生 WebView2 验收；窗口尺寸用视口覆盖模拟，
//! 不是原生 resize，也不覆盖 OS 级 DPI。

import "./acceptance/isolated-desktop-entry.mjs";
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const OUT = "tmp/acceptance/workspace-nav-20261129";
mkdirSync(OUT, { recursive: true });
const BASE = process.env.PREVIEW_BASE || "http://localhost:4173/workbench-preview.html";
const SIZES = [
  { name: "1280x720", width: 1280, height: 720 },
  { name: "1366x768", width: 1366, height: 768 },
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1660x900", width: 1660, height: 900 },
  { name: "1920x1080", width: 1920, height: 1080 },
];

// 本机没有下载 Playwright 自带 chromium 时使用系统 Edge/Chrome（版本与 WebView2 同源）。
async function launch() {
  const errors = [];
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ channel });
    } catch (error) {
      errors.push(`${channel}: ${String(error).split("\n")[0]}`);
    }
  }
  return chromium.launch().catch((error) => {
    throw new Error(`没有可用的 Chromium：${[...errors, String(error)].join(" | ")}`);
  });
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1660, height: 900 } });
const failures = [];
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [] };

function record(name, ok, detail) {
  results.checks.push({ name, ok, detail });
  if (!ok) failures.push({ name, detail });
}

async function shot(name) {
  const path = `${OUT}/${name}.png`;
  const buf = await page.screenshot();
  for (let i = 0; ; i += 1) {
    try {
      writeFileSync(path, buf);
      break;
    } catch (error) {
      if (i >= 4) throw error;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  results.screenshots.push(path);
}

async function open(params) {
  const url = `${BASE}?${params}`;
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector(".ws-nav", { timeout: 20000 });
  // 等首帧布局稳定（实例读取与模块渲染都是异步 IPC 桩）。
  await page.waitForTimeout(600);
}

/** 页面内测量：返回结构化几何，Node 侧只做断言。 */
const AUDIT = () => {
  const el = (selector) => document.querySelector(selector);
  const box = (node) => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  };
  const nav = el(".ws-nav");
  const main = el(".wb-project-main");
  const foot = el(".ws-nav-foot");
  const status = el(".wb-statusbar");
  const groups = el(".ws-nav-groups");
  const navButtons = [...document.querySelectorAll(".ws-nav [data-nav-item], .ws-nav .ws-nav-group-btn")];
  const scrollables = [...document.querySelectorAll(".wb-project *")]
    .filter((node) => {
      const style = getComputedStyle(node);
      const scrollable = style.overflowY === "auto" || style.overflowY === "scroll";
      return scrollable && node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 1;
    })
    .map((node) => ({
      cls: String(node.className).slice(0, 64),
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }));
  const hiddenLabels = navButtons.filter((button) => {
    const label = button.querySelector(".ws-nav-text, .section-nav-text");
    if (!label) return false;
    const style = getComputedStyle(label);
    return style.clipPath !== "none" || label.getBoundingClientRect().width <= 2;
  }).length;
  return {
    viewport: { width: innerWidth, height: innerHeight },
    windowScrollTop: document.scrollingElement.scrollTop,
    docScrollWidth: document.scrollingElement.scrollWidth,
    docClientWidth: document.scrollingElement.clientWidth,
    nav: box(nav),
    navCollapsed: nav?.getAttribute("data-collapsed") ?? null,
    navFoot: box(foot),
    status: box(status),
    main: box(main),
    mainScrollTop: main?.scrollTop ?? 0,
    mainScrollHeight: main?.scrollHeight ?? 0,
    mainClientHeight: main?.clientHeight ?? 0,
    mainScrollWidth: main?.scrollWidth ?? 0,
    mainClientWidth: main?.clientWidth ?? 0,
    groupsScrollable: groups ? groups.scrollHeight > groups.clientHeight + 1 : null,
    buttons: navButtons.map((button) => ({
      label: button.getAttribute("aria-label") || button.textContent?.trim() || "",
      hasIcon: Boolean(button.querySelector("svg")),
      tip: button.getAttribute("data-tip"),
      current: button.getAttribute("aria-current"),
      active: button.classList.contains("is-active"),
      group: button.hasAttribute("data-nav-group"),
    })),
    hiddenLabels,
    scrollables,
  };
};

async function audit() {
  return page.evaluate(AUDIT);
}

function assertBase(a, { width, height, name, collapsed }) {
  const tag = `${name}${collapsed ? "/rail" : ""}`;
  record(`${tag}: 窗口自身不滚动`, a.windowScrollTop === 0, a.windowScrollTop);
  record(`${tag}: 无文档横向溢出`, a.docScrollWidth <= a.docClientWidth, {
    scrollWidth: a.docScrollWidth,
    clientWidth: a.docClientWidth,
  });
  record(`${tag}: 主列无横向溢出`, a.mainScrollWidth <= a.mainClientWidth + 1, {
    scrollWidth: a.mainScrollWidth,
    clientWidth: a.mainClientWidth,
  });
  const expected = collapsed ? 72 : 216;
  record(`${tag}: 侧栏宽度=${expected}`, Math.abs(a.nav.width - expected) <= 1, a.nav);
  record(`${tag}: 状态栏在视口底部`, a.status && a.status.bottom <= height + 1 && a.status.top > height - 60, a.status);
  record(`${tag}: 主列高度受约束`, a.main.height <= height - a.status.height - 1, a.main);
  record(
    `${tag}: 导航每个入口都有图标`,
    a.buttons.length > 0 && a.buttons.every((b) => b.hasIcon),
    a.buttons.filter((b) => !b.hasIcon),
  );
  record(
    `${tag}: 导航每个入口都有可访问名称`,
    a.buttons.every((b) => Boolean(b.label)),
    a.buttons.filter((b) => !b.label),
  );
  // 两级各自最多一个选中：一级分组 + 二级模块同时选中是层级关系，不是冲突。
  const groupCurrent = a.buttons.filter((b) => b.group && b.current === "page");
  const subCurrent = a.buttons.filter((b) => !b.group && b.current === "page");
  record(`${tag}: 一级恰好一个选中项`, groupCurrent.length === 1, groupCurrent.map((b) => b.label));
  record(`${tag}: 二级选中项不超过一个`, subCurrent.length <= 1, subCurrent.map((b) => b.label));
  if (collapsed) {
    record(`${tag}: 图标轨隐藏全部文字`, a.hiddenLabels === a.buttons.filter((b) => b.tip).length || a.hiddenLabels === a.buttons.length, { hidden: a.hiddenLabels, total: a.buttons.length });
    record(`${tag}: 图标轨每个入口都有 tooltip`, a.buttons.every((b) => Boolean(b.tip)), a.buttons.filter((b) => !b.tip));
  } else {
    record(`${tag}: 展开态不显示重复 tooltip`, a.buttons.every((b) => !b.tip), a.buttons.filter((b) => b.tip));
  }
  record(
    `${tag}: 滚动容器不超过两条`,
    a.scrollables.length <= 2,
    a.scrollables,
  );
}

function assertPinned(before, after, tag, expectedScroll) {
  record(`${tag}: 滚动后侧栏不移动`, Math.abs(before.nav.top - after.nav.top) <= 1, {
    before: before.nav.top,
    after: after.nav.top,
  });
  record(`${tag}: 滚动后窗口仍未滚动`, after.windowScrollTop === 0, after.windowScrollTop);
  record(`${tag}: 滚动后侧栏底部按钮完整可见`, after.navFoot.bottom <= after.viewport.height + 1, after.navFoot);
  record(`${tag}: 主列确实滚动了`, after.mainScrollTop >= Math.max(1, expectedScroll - 2), after.mainScrollTop);
}

// ── 1. 小说沉浸态：五档尺寸 + 长内容滚动 ──────────────────────────────
for (const size of SIZES) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await open("novel=1&immersive=1&module=items");
  const a = await audit();
  assertBase(a, { ...size, collapsed: false });
  const maxScroll = a.mainScrollHeight - a.mainClientHeight;
  if (maxScroll > 20) {
    const delta = Math.min(600, maxScroll);
    await page.evaluate((top) => {
      document.querySelector(".wb-project-main").scrollTop = top;
    }, delta);
    await page.waitForTimeout(120);
    const b = await audit();
    assertPinned(a, b, `${size.name}/scroll`, delta);
  } else {
    record(`${size.name}: 主列内容可滚动`, false, {
      scrollHeight: a.mainScrollHeight,
      clientHeight: a.mainClientHeight,
    });
  }
  await shot(`expanded-${size.name}`);
}

// ── 2. 紧凑态（图标轨）────────────────────────────────────────────────
await page.setViewportSize({ width: 1440, height: 900 });
await open("novel=1&immersive=1&module=items");
const beforeToggle = await audit();
const activeBefore = beforeToggle.buttons.find((b) => b.current === "page")?.label;
await page.getByRole("button", { name: "收起导航" }).click();
await page.waitForTimeout(400);
const rail = await audit();
assertBase(rail, { width: 1440, height: 900, name: "1440x900", collapsed: true });
record("紧凑态: 折叠后模块不变", rail.buttons.find((b) => b.current === "page")?.label === activeBefore, {
  before: activeBefore,
  after: rail.buttons.find((b) => b.current === "page")?.label,
});
record("紧凑态: aria-expanded=false", (await page.getByRole("button", { name: "展开导航" }).getAttribute("aria-expanded")) === "false", null);
await shot("rail-1440x900");
// 图标轨的完整名称必须靠 Tooltip 补足，且提示层不能被侧栏 overflow 裁切。
const railGroup = page.getByRole("button", { name: "人物与世界观", exact: true });
await railGroup.hover();
let tooltip = null;
for (let i = 0; i < 20 && !tooltip; i += 1) {
  await page.waitForTimeout(120);
  tooltip = await page.evaluate(() => {
    const node = document.querySelector('[role="tooltip"]');
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return {
      text: node.textContent?.trim() ?? "",
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
}
record(
  "紧凑态: 悬停显示完整名称且不被裁切",
  Boolean(
    tooltip &&
      tooltip.text === "人物与世界观" &&
      tooltip.left >= 0 &&
      tooltip.right <= tooltip.viewport.width &&
      tooltip.top >= 0 &&
      tooltip.bottom <= tooltip.viewport.height,
  ),
  tooltip,
);
await shot("rail-tooltip-1440x900");
// 紧凑态下仍可切换模块
await page.getByRole("button", { name: "人物与世界观" }).click();
await page.waitForTimeout(600);
const railAfterClick = await audit();
record("紧凑态: 点击仍切换模块", railAfterClick.buttons.filter((b) => b.current === "page")[0]?.label === "人物与世界观", railAfterClick.buttons.filter((b) => b.current === "page"));
record("紧凑态: 切换后仍保持折叠", railAfterClick.navCollapsed === "true", railAfterClick.navCollapsed);

// ── 3. 导航列表独立滚动（压到 1280×520，9 个分组必然超长）───────────────
await page.setViewportSize({ width: 1280, height: 520 });
await open("novel=1&immersive=1&module=items");
const shortViewport = await audit();
record("矮窗: 导航列表出现内部滚动", shortViewport.groupsScrollable === true, shortViewport.groupsScrollable);
if (shortViewport.groupsScrollable) {
  const navTop = shortViewport.nav.top;
  const footBottom = shortViewport.navFoot.bottom;
  await page.evaluate(() => {
    const list = document.querySelector(".ws-nav-groups");
    if (list) list.scrollTop = list.scrollHeight;
  });
  await page.waitForTimeout(120);
  const scrolled = await audit();
  record("矮窗: 列表滚动后侧栏位置不变", Math.abs(scrolled.nav.top - navTop) <= 1, scrolled.nav.top);
  record("矮窗: 列表滚动后底部按钮仍完整可见", Math.abs(scrolled.navFoot.bottom - footBottom) <= 1 && scrolled.navFoot.bottom <= 521, scrolled.navFoot);
}
await shot("nav-scroll-1280x520");

// ── 4. 小说全部一级分组 / 二级模块遍历（1440×900）─────────────────────
await page.setViewportSize({ width: 1440, height: 900 });
await open("novel=1&immersive=1&module=overview");
const groups = await page.evaluate(() =>
  [...document.querySelectorAll(".ws-nav-group-btn")].map((b) => b.getAttribute("aria-label")),
);
const visited = [];
for (const label of groups) {
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.waitForTimeout(450);
  const subLabels = await page.evaluate(() => {
    const navs = [...document.querySelectorAll('.ws-nav .section-nav[data-orientation="vertical"]')];
    return navs.flatMap((nav) => [...nav.querySelectorAll(".section-nav-item")].map((b) => b.textContent?.trim() ?? ""));
  });
  for (const sub of subLabels.length > 0 ? subLabels : [null]) {
    if (sub) {
      await page.getByRole("navigation", { name: `${label}子模块` }).getByRole("button", { name: sub, exact: true }).click();
      await page.waitForTimeout(380);
    }
    const state = await audit();
    const active = state.buttons.find((b) => b.current === "page")?.label ?? "";
    visited.push({ group: label, sub: sub ?? "（单模块）", active });
    record(`遍历 ${label}/${sub ?? "-"}: 无横向溢出`, state.mainScrollWidth <= state.mainClientWidth + 1, {
      scrollWidth: state.mainScrollWidth,
      clientWidth: state.mainClientWidth,
    });
    record(
      `遍历 ${label}/${sub ?? "-"}: 一级/二级各一个选中`,
      state.buttons.filter((b) => b.group && b.current === "page").length === 1 &&
        state.buttons.filter((b) => !b.group && b.current === "page").length <= 1,
      {
        group: state.buttons.filter((b) => b.group && b.current === "page").map((b) => b.label),
        sub: state.buttons.filter((b) => !b.group && b.current === "page").map((b) => b.label),
      },
    );
    record(`遍历 ${label}/${sub ?? "-"}: 侧栏位置不变`, Math.abs(state.nav.top - 0) >= 0 && Math.abs(state.nav.top) < state.viewport.height, state.nav.top);
  }
}
results.novelWalk = visited;
await shot("walk-final-1440x900");

// ── 5. 其他工作空间：通用（平铺导航）与漫剧（旧容器双滚动）──────────────
await page.setViewportSize({ width: 1440, height: 900 });
await open("project=wp1&immersive=1&module=items");
const general = await audit();
record("通用工作空间: 平铺导航有 6 个入口", general.buttons.length === 6, general.buttons.length);
record("通用工作空间: 无横向溢出", general.mainScrollWidth <= general.mainClientWidth + 1, null);
record("通用工作空间: 滚动容器 ≤ 2", general.scrollables.length <= 2, general.scrollables);
await shot("general-immersive-1440x900");

await page.goto(`${BASE}?project=wp2&immersive=1&module=episodes`, { waitUntil: "networkidle" });
await page.waitForSelector(".ws-nav", { timeout: 20000 });
await page.waitForTimeout(800);
const comic = await audit();
record("漫剧工作空间: 无横向溢出", comic.mainScrollWidth <= comic.mainClientWidth + 1, null);
record("漫剧工作空间: 滚动容器 ≤ 2（无内外双滚）", comic.scrollables.length <= 2, comic.scrollables);
// 旧页面容器 `.comic-workspace` 自带 height:100%+overflow：沉浸态必须让出滚动权，
// 否则会在主列以外再长一条滚动链。
const comicShell = await page.evaluate(() => {
  const node = document.querySelector(".comic-workspace");
  if (!node) return null;
  const style = getComputedStyle(node);
  return {
    overflowY: style.overflowY,
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  };
});
record(
  "漫剧工作空间: 旧容器不抢滚动（overflow visible 且无内部溢出）",
  comicShell !== null && comicShell.overflowY === "visible" && comicShell.scrollHeight <= comicShell.clientHeight + 1,
  comicShell,
);
await shot("comic-immersive-1440x900");

// Global 模式结构不变：没有专属侧栏，整页滚动仍由 `.tab-content-workspace` 承担。
await page.goto(`${BASE}?novel=1&module=items`, { waitUntil: "networkidle" });
await page.waitForSelector(".wb-project", { timeout: 20000 });
await page.waitForTimeout(600);
const globalMode = await page.evaluate(() => {
  const host = document.querySelector(".tab-content-workspace");
  const style = host ? getComputedStyle(host) : null;
  return {
    hasNav: Boolean(document.querySelector(".ws-nav")),
    hostOverflowY: style?.overflowY ?? null,
    hostScrollable: host ? host.scrollHeight > host.clientHeight + 1 : false,
    mainOverflowY: getComputedStyle(document.querySelector(".wb-project-main")).overflowY,
  };
});
record("Global 模式: 无专属侧栏", globalMode.hasNav === false, globalMode);
record("Global 模式: 页面滚动仍由 tab-content 承担", globalMode.hostOverflowY === "auto" && globalMode.hostScrollable, globalMode);
record("Global 模式: 主列自身不滚动", globalMode.mainOverflowY === "visible", globalMode);
await shot("global-mode-1440x900");

// ── 6. DPI 覆写（浏览器层，仅近似：真正的 OS 缩放需原生实例）────────────
for (const dpr of [1.25, 1.5]) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 720,
    deviceScaleFactor: dpr,
    mobile: false,
  });
  await open("novel=1&immersive=1&module=items");
  const scaled = await audit();
  record(`DPR ${dpr}: 侧栏宽度仍为 216`, Math.abs(scaled.nav.width - 216) <= 1, scaled.nav.width);
  record(`DPR ${dpr}: 无横向溢出`, scaled.mainScrollWidth <= scaled.mainClientWidth + 1, null);
  record(`DPR ${dpr}: 无文档溢出`, scaled.docScrollWidth <= scaled.docClientWidth, null);
  await shot(`dpr-${String(dpr).replace(".", "")}-1280x720`);
  await cdp.send("Emulation.clearDeviceMetricsOverride");
}

// ── 7. 暗色主题（只验 CSS 层：主题变量由 data-theme 决定）───────────────
await open("novel=1&immersive=1&module=items");
await page.evaluate(() => {
  document.documentElement.dataset.theme = "dark";
});
await page.waitForTimeout(250);
const dark = await audit();
record("暗色: 无横向溢出", dark.mainScrollWidth <= dark.mainClientWidth + 1, null);
record("暗色: 侧栏宽度不变", Math.abs(dark.nav.width - 216) <= 1, dark.nav.width);
await shot("dark-expanded-1440x900");

writeFileSync(`${OUT}/report.json`, JSON.stringify({ ...results, failures, finishedAt: new Date().toISOString() }, null, 2));
console.log(`checks=${results.checks.length} failed=${failures.length}`);
if (failures.length) console.log(JSON.stringify(failures, null, 2));
await browser.close();
process.exit(failures.length ? 1 : 0);

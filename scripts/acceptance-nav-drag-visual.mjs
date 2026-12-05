//! 全局侧栏拖拽视觉验收（真实渲染，C 通道）
//! 前置：npx vite build && node scripts/make-preview.mjs && node scripts/serve-preview.mjs
//! 运行：node scripts/acceptance-nav-drag-visual.mjs
//! 输出：docs/acceptance/nav-drag-visual-2026-12-05/{screenshots,geometry.json}
//!
//! 用真实浏览器指针事件驱动 workbench-preview.html（同一份生产 bundle + IPC mock），
//! 覆盖：普通态 / 向下拖拽 / 向上拖拽 / 分组边界 / 松手完成 / 无效落点 / 取消 / 深色主题，
//! 并在拖拽进行中测量「指示线 vs 手柄 / 图标 / 名称 / 徽标 / × / 预览」的像素关系。

import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.PREVIEW_URL ?? "http://localhost:4173/workbench-preview.html";
const OUT = resolve(
  process.env.SHOTS_OUT ?? "docs/acceptance/nav-drag-visual-2026-12-05/screenshots",
);
const JSON_OUT = resolve(
  process.env.SHOTS_JSON ?? "docs/acceptance/nav-drag-visual-2026-12-05/geometry.json",
);
const SIDEBAR_CLIP = { x: 0, y: 0, width: 520, height: 860 };

const results = [];

async function open(browser, { theme = "light", width = 1440, height = 900, dpr = 2 } = {}) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: dpr,
  });
  page.on("pageerror", (error) => console.log(`[pageerror] ${error.message}`));
  await page.goto(`${BASE}?theme=${theme}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('.wb-nav-items [data-nav-entry]', { timeout: 60_000 });
  await page.waitForTimeout(900);
  return page;
}

async function rowBox(page, index) {
  const rows = page.locator(".wb-nav-items [data-nav-entry]");
  const count = await rows.count();
  if (index < 0 || index >= count) throw new Error(`行下标越界：${index}/${count}`);
  const box = await rows.nth(index).boundingBox();
  if (!box) throw new Error(`行 ${index} 没有布局盒`);
  return box;
}

async function navWidth(page) {
  return page.evaluate(() => document.querySelector(".wb-nav-items")?.getBoundingClientRect().width ?? 0);
}

/** 从行首手柄位置按下（真实 pointer 事件），先纵向越过 6px 阈值，再移动到目标 y。 */
async function startAndMove(page, fromIndex, toY, { gripX = 18, overshoot = 14 } = {}) {
  const from = await rowBox(page, fromIndex);
  const x = from.x + gripX;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + overshoot, { steps: 3 });
  await page.mouse.move(x, toY, { steps: 16 });
  await page.waitForTimeout(260);
  return { x, y, targetY: toY };
}

/** 拖拽中测量：指示线是否侵入手柄 / 内容 / 操作列，是否与预览重叠，是否只有一条。 */
async function measure(page) {
  return page.evaluate(() => {
    const list = document.querySelector(".wb-nav-items");
    const rows = [...(list?.querySelectorAll("[data-nav-entry]") ?? [])];
    const indicator = document.querySelector(".wb-nav-drop-indicator");
    const preview = document.querySelector(".wb-nav-item.is-dragging");
    const grip = preview?.querySelector("[data-nav-grip]");
    const hide = preview?.querySelector("[data-nav-hide]");
    const rel = (node) => {
      if (!node || !indicator) return null;
      const a = indicator.getBoundingClientRect();
      const b = node.getBoundingClientRect();
      return {
        // 竖直方向是否真的相交（贴边视为不相交，留 0.5px 容差）
        verticalOverlap: a.top + 0.5 < b.bottom && a.bottom - 0.5 > b.top,
        horizontalOverlap: a.left < b.right && a.right > b.left,
        indicator: { top: +a.top.toFixed(1), bottom: +a.bottom.toFixed(1), left: +a.left.toFixed(1), right: +a.right.toFixed(1) },
        node: { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1) },
      };
    };
    const contentNodes = rows.flatMap((row) =>
      [...row.querySelectorAll(".wb-nav-icon, .wb-nav-label, .wb-nav-badge, [data-nav-hide], [data-nav-grip]")],
    );
    const contentOverlaps = contentNodes
      .map((node) => ({ node, hit: rel(node) }))
      .filter(({ hit }) => hit && hit.verticalOverlap && hit.horizontalOverlap)
      .map(({ node, hit }) => ({
        cls: node.className,
        owner: node.closest("[data-nav-entry]")?.dataset.navEntry ?? "?",
        ...hit,
      }));
    const a = indicator?.getBoundingClientRect();
    const p = preview?.getBoundingClientRect();
    return {
      indicatorCount: document.querySelectorAll(".wb-nav-drop-indicator").length,
      indicatorTop: indicator ? +(indicator.style.top || "").replace("px", "") : null,
      relation: indicator?.dataset.navDropRelation ?? null,
      anchor: indicator?.dataset.navDropAnchor ?? null,
      // 拖拽期 × 必须既不响应也不显形（假的可操作暗示）。
      hideOpacity: hide ? getComputedStyle(hide).opacity : null,
      hideDisabled: hide ? hide.disabled : null,
      previewBackground: preview ? getComputedStyle(preview).backgroundColor : null,
      indicatorBackground: indicator ? getComputedStyle(indicator).backgroundColor : null,
      indicator: a ? { top: +a.top.toFixed(1), bottom: +a.bottom.toFixed(1), left: +a.left.toFixed(1), right: +a.right.toFixed(1) } : null,
      preview: p ? { top: +p.top.toFixed(1), bottom: +p.bottom.toFixed(1), left: +p.left.toFixed(1), right: +p.right.toFixed(1) } : null,
      previewEntry: preview?.dataset.navEntry ?? null,
      previewValid: preview?.dataset.navDropValid ?? null,
      previewTransform: preview?.style.transform ?? "",
      // 指示线与预览的竖直间距：>=0 表示不重叠（线在预览上方）
      indicatorToPreviewGap: a && p ? +(p.top - a.bottom).toFixed(1) : null,
      gripTrackLeft: preview ? +(preview.getBoundingClientRect().left + 2).toFixed(1) : null,
      hideLeft: hide ? +hide.getBoundingClientRect().left.toFixed(1) : null,
      contentOverlaps,
      listHeight: list ? +list.getBoundingClientRect().height.toFixed(1) : null,
      draggingRowShiftsWidth: rows.map((row) => +row.getBoundingClientRect().width.toFixed(1)),
    };
  });
}

async function shot(page, name, { clip = SIDEBAR_CLIP, full = false } = {}) {
  const path = resolve(OUT, name);
  await page.screenshot({ path, clip: full ? undefined : clip });
  console.log(`  · ${name}`);
}

async function scenario(browser, label, options, run) {
  const page = await open(browser, options);
  try {
    await run(page);
  } finally {
    await page.close();
  }
  console.log(`[场景] ${label} 完成`);
}

(async () => {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();

  await scenario(browser, "普通态（浅色 1440×900）", { theme: "light" }, async (page) => {
    await shot(page, "01-nav-normal-light.png", { full: true });
    await shot(page, "01b-nav-normal-sidebar.png");
  });

  await scenario(browser, "向下拖拽（浅色）", { theme: "light" }, async (page) => {
    const from = await rowBox(page, 2);
    const target = await rowBox(page, 4);
    await startAndMove(page, 2, target.y + target.height * 0.75);
    const m = await measure(page);
    results.push({ label: "向下拖拽", ...m });
    await shot(page, "02-nav-drag-down-light.png");
    // 松手：预览与让位回到最终顺序
    await page.mouse.up();
    await page.waitForTimeout(420);
    const after = await page.evaluate(() => ({
      order: [...document.querySelectorAll("[data-nav-entry]")].map((row) => row.dataset.navEntry),
      indicator: document.querySelectorAll(".wb-nav-drop-indicator").length,
      dragging: document.querySelectorAll(".wb-nav-item.is-dragging").length,
      transforms: [...document.querySelectorAll("[data-nav-entry]")].map((row) => row.style.transform || "none"),
    }));
    results.push({ label: "松手完成", ...after, dragFromIndex: 2, fromTop: from.y });
    await shot(page, "03-nav-after-drop-light.png");
  });

  await scenario(browser, "向上拖拽（浅色）", { theme: "light" }, async (page) => {
    const first = await rowBox(page, 0);
    await startAndMove(page, 4, first.y + 3);
    const m = await measure(page);
    results.push({ label: "向上拖拽", ...m });
    await shot(page, "04-nav-drag-up-light.png");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(320);
    const cancelled = await page.evaluate(() => ({
      dragging: document.querySelectorAll(".wb-nav-item.is-dragging").length,
      indicator: document.querySelectorAll(".wb-nav-drop-indicator").length,
      order: [...document.querySelectorAll("[data-nav-entry]")].map((row) => row.dataset.navEntry),
    }));
    results.push({ label: "Escape 取消", ...cancelled });
    await page.mouse.up();
    await shot(page, "05-nav-cancelled-light.png");
  });

  await scenario(browser, "分组边界拖拽（浅色）", { theme: "light" }, async (page) => {
    // 找第二个分组标题之后的第一行，拖到第一个分组标题之后的第一行上方。
    const boundary = await page.evaluate(() => {
      const groups = [...document.querySelectorAll(".wb-nav-group")];
      const list = document.querySelector(".wb-nav-items");
      if (!list || groups.length < 2) return null;
      const rows = [...list.querySelectorAll("[data-nav-entry]")];
      const secondGroup = groups[1];
      const firstGroup = groups[0];
      const afterSecond = rows.find((row) => row.getBoundingClientRect().top > secondGroup.getBoundingClientRect().top);
      const afterFirst = rows.find((row) => row.getBoundingClientRect().top > firstGroup.getBoundingClientRect().top);
      return {
        from: afterSecond?.dataset.navEntry ?? null,
        to: afterFirst?.dataset.navEntry ?? null,
      };
    });
    if (!boundary?.from || !boundary?.to) throw new Error("没有找到两个分组边界");
    const fromIndex = await page.evaluate(
      (id) => [...document.querySelectorAll("[data-nav-entry]")].findIndex((row) => row.dataset.navEntry === id),
      boundary.from,
    );
    const toIndex = await page.evaluate(
      (id) => [...document.querySelectorAll("[data-nav-entry]")].findIndex((row) => row.dataset.navEntry === id),
      boundary.to,
    );
    const to = await rowBox(page, toIndex);
    await startAndMove(page, fromIndex, to.y + 2);
    const m = await measure(page);
    results.push({ label: "分组边界拖拽", ...m, boundary });
    await shot(page, "06-nav-drag-group-boundary-light.png");
    await page.mouse.up();
  });

  await scenario(browser, "无效落点（浅色）", { theme: "light" }, async (page) => {
    const width = await navWidth(page);
    const from = await rowBox(page, 2);
    const target = await rowBox(page, 4);
    await startAndMove(page, 2, target.y + target.height * 0.75);
    // 指针横向离开列表：指示线必须消失、预览回自有槽位并降级
    await page.mouse.move(from.x + width + 220, target.y + target.height * 0.75, { steps: 8 });
    await page.waitForTimeout(240);
    const m = await measure(page);
    results.push({ label: "无效落点", ...m });
    await shot(page, "07-nav-invalid-drop-light.png");
    await page.mouse.up();
  });

  await scenario(browser, "深色主题拖拽（1920×1080，24 寸）", { theme: "dark", width: 1920, height: 1080 }, async (page) => {
    const target = await rowBox(page, 4);
    await startAndMove(page, 2, target.y + target.height * 0.75);
    const m = await measure(page);
    results.push({ label: "深色向下拖拽", ...m });
    await shot(page, "08-nav-drag-down-dark.png", { clip: { x: 0, y: 0, width: 520, height: 1000 } });
    await page.mouse.up();
  });

  await scenario(browser, "13 寸宽度（1280×800）拖拽", { theme: "light", width: 1280, height: 800 }, async (page) => {
    const target = await rowBox(page, 3);
    await startAndMove(page, 1, target.y + target.height * 0.8);
    const m = await measure(page);
    results.push({ label: "1280 宽度拖拽", ...m });
    await shot(page, "09-nav-drag-1280.png", { clip: { x: 0, y: 0, width: 480, height: 780 } });
    await page.mouse.up();
  });

  await scenario(browser, "图标轨（72px）拖拽", { theme: "light" }, async (page) => {
    // 把导航分栏拖到图标轨：验证指示线 inset 20/20 不与手柄、× 相交。
    const resizer = page.locator(".wb-resizer-nav");
    const rbox = await resizer.boundingBox();
    await page.mouse.move(rbox.x + rbox.width / 2, rbox.y + 120);
    await page.mouse.down();
    await page.mouse.move(72, rbox.y + 120, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(360);
    const root = await page.evaluate(() => ({
      compact: document.querySelector(".wb-root")?.dataset.navCompact ?? null,
      navWidth: document.querySelector(".wb-nav")?.getBoundingClientRect().width ?? null,
    }));
    const rows = page.locator(".wb-nav-items [data-nav-entry]");
    const count = await rows.count();
    const from = await rows.nth(1).boundingBox();
    const to = await rows.nth(Math.min(3, count - 1)).boundingBox();
    const x = from.x + 36;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, from.y + from.height / 2 + 14, { steps: 3 });
    await page.mouse.move(x, to.y + to.height * 0.8, { steps: 14 });
    await page.waitForTimeout(260);
    const m = await measure(page);
    results.push({ label: "图标轨拖拽", ...m, ...root });
    await shot(page, "11-nav-compact-drag.png", { clip: { x: 0, y: 0, width: 420, height: 780 } });
    await page.mouse.up();
  });

  await scenario(browser, "深色主题放大细节", { theme: "dark", width: 1440, height: 900 }, async (page) => {
    const target = await rowBox(page, 4);
    await startAndMove(page, 2, target.y + target.height * 0.75);
    const m = await measure(page);
    results.push({ label: "深色放大", ...m });
    const from = await rowBox(page, 2);
    await shot(page, "12-nav-drag-dark-zoom.png", {
      clip: { x: 0, y: Math.max(0, from.y + from.height / 2 - 40), width: 260, height: 220 },
    });
    await page.mouse.up();
  });

  await scenario(browser, "浅色放大细节（3×）", { theme: "light", dpr: 3 }, async (page) => {
    const target = await rowBox(page, 4);
    await startAndMove(page, 2, target.y + target.height * 0.75);
    const m = await measure(page);
    results.push({ label: "浅色放大 3x", ...m });
    const from = await rowBox(page, 2);
    await shot(page, "10-nav-drag-zoom.png", {
      clip: { x: 0, y: Math.max(0, from.y + from.height / 2 - 40), width: 260, height: 220 },
    });
    await page.mouse.up();
  });

  await browser.close();
  await writeFile(JSON_OUT, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  console.log(`几何测量已写入 ${JSON_OUT}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

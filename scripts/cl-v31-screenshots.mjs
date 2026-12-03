// V3.1 组件库视觉验收：真实浏览器 + 真实应用样式 + 真实生产组件。
// 运行：node scripts/cl-v31-screenshots.mjs
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.env.CL_PREVIEW_URL ?? "http://[::1]:5199/cl-preview.html";
const OUT = resolve("docs/component-library/evidence-v31/screenshots");
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
const failures = [];
const captured = [];

async function openPage(width, height, params = "") {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
  await page.goto(`${BASE}${params}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector(".cl-workbench", { timeout: 60000 });
  await page.waitForTimeout(400);
  return page;
}

async function shot(page, name) {
  const path = resolve(OUT, `${name}.png`);
  await page.screenshot({ path });
  captured.push({ name, path: path.replace(/\\/g, "/") });
}

async function setView(page, label) {
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.waitForTimeout(450);
}

async function openAsset(page, name) {
  const search = page.locator(".cl-workbench-search input");
  await search.fill(name);
  await page.waitForTimeout(320);
  const card = page.locator(".cl-card").filter({
    has: page.locator(".cl-card-name", { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }),
  }).first();
  if (!(await card.count())) throw new Error(`未找到资产卡片：${name}`);
  await card.locator(".cl-card-hit").click();
  await page.waitForSelector(".cl-focus-workbench", { timeout: 20000 });
  await page.waitForTimeout(900);
}

async function backToCatalog(page) {
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await page.waitForTimeout(700);
}

try {
  // 1. 四视图 + 1440 明亮
  {
    const page = await openPage(1440, 900);
    await shot(page, "browse-grid-1440-light");
    for (const [label, name] of [["列表", "browse-list-1440-light"], ["树形", "browse-tree-1440-light"], ["分组", "browse-group-1440-light"]]) {
      await setView(page, label);
      await shot(page, name);
    }
    await setView(page, "网格");

    // 专注模式：三栏 + 检查器
    await openAsset(page, "Select");
    await shot(page, "focus-select-1440-light");
    const tabs = ["Props", "States", "Events", "Examples", "Source", "Dependencies"];
    for (const tab of tabs) {
      await page.locator(".cl-focus-inspector-tabs").getByRole("tab", { name: tab, exact: true }).click();
      await page.waitForTimeout(220);
    }
    await page.locator(".cl-focus-inspector-tabs").getByRole("tab", { name: "Dependencies", exact: true }).click();
    await shot(page, "focus-inspector-dependencies-1440-light");

    // 完整预览
    await page.getByRole("button", { name: "完整预览", exact: true }).click();
    await page.waitForSelector(".cl-full", { timeout: 15000 });
    await page.waitForTimeout(500);
    await shot(page, "full-preview-select-1440-light");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 面板拖拽
    const splitter = page.locator(".cl-focus-splitter").first();
    const box = await splitter.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 90, box.y + 40, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
    }
    await shot(page, "focus-resized-1440-light");

    // 返回目录保留搜索与筛选
    await backToCatalog(page);
    await shot(page, "browse-return-search-1440-light");
    await page.close();
  }

  // 1b. 三个产品入口：可复用组件 / 工程资产索引 / 设计系统
  {
    const page = await openPage(1440, 900);
    await page.getByRole("tab", { name: "工程索引", exact: true }).click().catch(async () => {
      await page.getByRole("button", { name: "工程索引", exact: true }).click();
    });
    await page.waitForTimeout(700);
    await shot(page, "boundary-engineering-711-1440-light");
    await page.getByRole("tab", { name: "设计系统", exact: true }).click().catch(async () => {
      await page.getByRole("button", { name: "设计系统", exact: true }).click();
    });
    await page.waitForTimeout(700);
    await shot(page, "boundary-design-system-1440-light");
    await page.close();
  }

  // 2. 暗色专注 + 暗色完整预览
  {
    const page = await openPage(1440, 900, "?theme=dark");
    await openAsset(page, "Select");
    await shot(page, "focus-select-1440-dark");
    await page.getByRole("button", { name: "完整预览", exact: true }).click();
    await page.waitForSelector(".cl-full", { timeout: 15000 });
    await page.waitForTimeout(500);
    await shot(page, "full-preview-select-1440-dark");
    await page.close();
  }

  // 2b. 1100–1439：目录与检查器可独立折叠
  {
    const page = await openPage(1280, 860);
    await openAsset(page, "Select");
    await shot(page, "focus-select-1280-light");
    const inspectorToggle = page.getByRole("button", { name: "收起检查器", exact: true });
    if (await inspectorToggle.count()) {
      await inspectorToggle.click();
      await page.waitForTimeout(300);
      await shot(page, "focus-select-1280-inspector-collapsed-light");
    }
    await page.close();
  }

  // 3. 第一批真实业务预览（明亮）
  {
    const page = await openPage(1440, 900);
    for (const [asset, name] of [
      ["ClipboardItemCard", "business-clipboard-item-1440-light"],
      ["ClipboardGroupCard", "business-clipboard-group-1440-light"],
      ["WorkspaceNavigation", "business-navigation-1440-light"],
      ["Toast", "business-toast-1440-light"],
      ["WorkbenchThemeMenu", "business-theme-menu-1440-light"],
      ["ShelfPanel", "business-shelf-1440-light"],
    ]) {
      await openAsset(page, asset);
      await shot(page, name);
      if (asset === "WorkbenchThemeMenu") {
        const trigger = page.locator(".cl-preview-content").getByRole("button").first();
        if (await trigger.count()) {
          await trigger.click();
          await page.waitForTimeout(350);
          await shot(page, "business-theme-menu-open-1440-light");
          await page.keyboard.press("Escape");
        }
      }
      await backToCatalog(page);
    }
    await page.close();
  }

  // 4. 明暗主题与 Portal 隔离：根明亮 + 预览暗色 Dialog
  {
    const page = await openPage(1440, 900);
    await openAsset(page, "Dialog");
    await page.getByRole("combobox", { name: "预览主题" }).selectOption("dark");
    await page.waitForTimeout(350);
    const openButton = page.locator(".cl-preview-content").getByRole("button").filter({ hasText: /打开|对话框|确认/ }).first();
    if (await openButton.count()) {
      await openButton.click();
      await page.waitForTimeout(450);
      await shot(page, "theme-isolation-dialog-root-light-preview-dark-1440");
    } else {
      failures.push("Dialog 未找到打开按钮");
    }
    await page.close();
  }

  // 5. 760 窄窗口
  {
    const page = await openPage(760, 900);
    await shot(page, "browse-760-light");
    await openAsset(page, "Select");
    await shot(page, "focus-select-760-light");
    await page.close();
  }

  // 6. 1024 / 1100 以下的独立面板切换
  {
    const page = await openPage(1024, 860);
    await openAsset(page, "Select");
    await shot(page, "focus-select-1024-light");
    const treeToggle = page.getByRole("button", { name: "展开目录", exact: true });
    if (await treeToggle.count()) {
      await treeToggle.click();
      await page.waitForTimeout(350);
      await shot(page, "focus-select-1024-tree-open-light");
    }
    await page.close();
  }

  // 7. 3000 条合成数据：四视图与返回目录滚动恢复
  {
    const page = await openPage(1440, 900, "?synthetic=3000");
    const scrollLog = {};
    for (const [label, name] of [["网格", "synthetic-grid-3000"], ["列表", "synthetic-list-3000"], ["树形", "synthetic-tree-3000"], ["分组", "synthetic-group-3000"]]) {
      await setView(page, label);
      await shot(page, name);
    }

    async function beforeFocus(selector, target, beforeShot, scrollTop = 900) {
      const scroller = page.locator(selector).first();
      await scroller.evaluate((node, top) => { node.scrollTop = top; }, scrollTop);
      await page.waitForTimeout(250);
      await shot(page, beforeShot);
      await target.evaluate((node) => node.click());
      await page.waitForSelector(".cl-focus-workbench", { timeout: 15000 });
      await page.waitForTimeout(500);
      await backToCatalog(page);
      await page.waitForTimeout(700);
      return page.locator(selector).first().evaluate((node) => node.scrollTop);
    }

    await setView(page, "网格");
    const grid = page.locator(".cl-virtual").first();
    scrollLog.grid = {
      before: await grid.evaluate((node) => { node.scrollTop = 900; return node.scrollTop; }),
      after: await beforeFocus(".cl-virtual", page.locator(".cl-card-hit").first(), "synthetic-return-scroll-3000"),
    };

    await setView(page, "列表");
    const list = page.locator(".cl-virtual-rows.is-virtual.cl-asset-list").first();
    scrollLog.list = {
      before: await list.evaluate((node) => { node.scrollTop = 900; return node.scrollTop; }),
      after: await beforeFocus(".cl-virtual-rows.is-virtual.cl-asset-list", page.locator(".cl-asset-row").first(), "synthetic-list-return-scroll-3000"),
    };

    await setView(page, "树形");
    if (!(await page.locator(".cl-tree-item").count())) {
      await page.locator(".cl-tree-toggle").first().click();
      await page.locator(".cl-tree-toggle.is-dir").first().click();
      await page.waitForTimeout(300);
    }
    const tree = page.locator(".cl-tree");
    scrollLog.tree = {
      before: await tree.evaluate((node) => { node.scrollTop = 600; return node.scrollTop; }),
      after: await beforeFocus(".cl-tree", page.locator(".cl-tree-item").first(), "synthetic-tree-return-scroll-3000", 600),
    };

    await setView(page, "分组");
    await page.locator(".cl-group-section").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(400);
    const group = page.locator(".cl-catalog");
    scrollLog.group = {
      before: await group.evaluate((node) => { node.scrollTop = 900; return node.scrollTop; }),
      after: await beforeFocus(".cl-catalog", page.locator(".cl-asset-row").first(), "synthetic-group-return-scroll-3000"),
    };

    await writeFile(resolve("docs/component-library/evidence-v31/scroll-restore.json"), `${JSON.stringify(scrollLog, null, 2)}\n`, "utf8");
    await page.close();
  }
} catch (error) {
  failures.push(`fatal: ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  await browser.close();
}

const data = { base: BASE, captured, failures };
await writeFile(resolve("docs/component-library/evidence-v31/screenshots.json"), `${JSON.stringify(data, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ captured: captured.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;

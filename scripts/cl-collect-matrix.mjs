// 从真实组件库页面采集覆盖矩阵：组件、交互类型、场景标题、说明。
import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const NAMES = [
  "AgentIcon", "Checkbox", "Combobox", "DatePicker", "DateTimePicker",
  "Dialog", "ConfirmDialog", "DataCard", "EmptyState", "NumberInput",
  "PageHeader", "PointerClickIcon", "Popover", "SearchField",
  "SectionNavigation", "SectionTabs", "Select", "SplitButton",
  "StatusBadge", "Switch", "Tooltip", "WorkspacePanel", "WorkspaceState",
  "CollapsibleSection", "DropdownMenu",
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://localhost:5199/cl-preview.html", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelectorAll(".cl-card").length === 25);

const rows = [];
for (const name of NAMES) {
  const search = page.locator('input[placeholder^="搜索组件名"]');
  await search.fill(name);
  await page.locator(`.cl-card-hit[aria-label^="${name} ·"]`).click();
  await page.waitForSelector(".cl-preview-workbench");
  await page.waitForTimeout(200);

  const info = await page.evaluate(() => {
    const workbench = document.querySelector(".cl-preview-workbench");
    return {
      description: workbench?.querySelector(".cl-scenario-desc")?.textContent?.trim() ?? "",
      bar: workbench?.querySelector(".cl-scenario-bar")?.textContent?.trim() ?? "",
      modulePath: document.querySelector(".cl-detail-meta")?.textContent ?? "",
    };
  });
  const badge = info.bar.match(/(交互|展示)\s*·\s*\d+\s*(场景|变体)/)?.[0] ?? info.bar;
  const interaction = badge.startsWith("交互") ? "interactive" : "display-only";

  await page.locator('.cl-preview-workbench [role="combobox"][aria-label="预览场景"]').click();
  await page.waitForSelector(".ui-select-popover");
  const scenarios = await page.locator(".ui-select-popover .ui-option-label").allTextContents();
  await page.keyboard.press("Escape");

  rows.push({ name, interaction, badge, scenarios, description: info.description });
}

await browser.close();
const out = resolve("docs/component-library/evidence/interaction-matrix.json");
await writeFile(out, `${JSON.stringify({ collectedAt: new Date().toISOString(), rows }, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ out, components: rows.length, scenarios: rows.reduce((n, row) => n + row.scenarios.length, 0) }));

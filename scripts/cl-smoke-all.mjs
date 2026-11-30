// 25 组件详情挂载烟测：真实浏览器、真实组件、默认场景。
import { chromium } from "playwright";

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

const failures = [];
for (const name of NAMES) {
  const search = page.locator('input[placeholder^="搜索组件名"]');
  await search.fill(name);
  const card = page.locator(`.cl-card-hit[aria-label^="${name} ·"]`);
  await card.waitFor({ state: "visible", timeout: 3000 }).catch(() => null);
  if (!(await card.count())) {
    failures.push(`${name}: 搜索后找不到组件卡`);
    continue;
  }
  await card.click();
  await page.waitForSelector(".cl-preview-workbench", { timeout: 5000 }).catch(() => null);
  await page.waitForTimeout(300);
  const snapshot = await page.evaluate(() => ({
    error: document.querySelector(".cl-preview-error")?.textContent ?? null,
    canvas: Boolean(document.querySelector(".cl-preview-workbench .cl-preview-host")),
    dialogs: document.querySelectorAll(".ui-dialog").length,
  }));
  if (snapshot.error) failures.push(`${name}: 渲染错误 ${snapshot.error}`);
  else if (!snapshot.canvas) failures.push(`${name}: 详情没有预览舞台`);
}
await browser.close();

console.log(JSON.stringify({ checked: NAMES.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;

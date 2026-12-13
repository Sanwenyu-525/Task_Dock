//! 快速预览切换文件几何走查：真实 CSS + Chromium，测量「切换图片」前后的面板/舞台尺寸。
//! 用法：node scripts/_probe-preview-jump.mjs             （当前工作树，输出 fixed-*）
//!       node scripts/_probe-preview-jump.mjs --baseline  （注入旧规则，输出 baseline-*）
//! 走查页：tmp/acceptance/files-workspace/preview-jump-20261205/harness.html
//! 说明：只读真实 CSS 与两张真实截图；不涉及 React / Tauri，用于几何证据，不替代真机观感。
import { chromium } from "playwright";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const REPO = path.resolve(".");
const DIR = path.join(REPO, "tmp", "acceptance", "files-workspace", "preview-jump-20261205");
const BASELINE = process.argv.includes("--baseline");
const PREFIX = BASELINE ? "baseline" : "fixed";
const OUT = path.join(DIR, `measure-${PREFIX}.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IMG_A = "tmp/acceptance/files-workspace/preview-jump-20261205/a-wide.png";
const IMG_B = "tmp/acceptance/files-workspace/preview-jump-20261205/b-tall.png";

/** 旧实现（2026-12-05 之前）：面板高度由内容撑开，`max-height` 只到 100dvh-32。 */
const BASELINE_CSS = `
  .ui-dialog.fw-preview-panel.fw-preview-layout-media:has(.fw-preview-stage[data-kind="image"]) {
    height: auto;
    max-height: calc(100dvh - 32px);
  }
`;

const browser = await chromium.launch();
const results = {};
for (const viewport of [
  { width: 1400, height: 975, label: "1400x975（用户截图同尺寸）" },
  { width: 1200, height: 760, label: "1200x760（历史验收视口）" },
]) {
  const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
  await page.goto(pathToFileURL(path.join(DIR, "harness.html")).href);
  if (BASELINE) await page.addStyleTag({ content: BASELINE_CSS });
  await page.waitForFunction(() => document.getElementById("img")?.complete);
  await sleep(150);

  const shot = async (name) => page.screenshot({ path: path.join(DIR, `${PREFIX}-${viewport.width}-${name}.png`) });
  const measure = async () => page.evaluate(() => window.__measure());

  const a = await measure();
  await shot("a");

  // 与真实切换一致：旧实现每次切换都会先渲染 loading 占位，再挂新图。
  await page.evaluate(() => window.__setLoading());
  await sleep(120);
  const loading = await measure();
  await shot("loading");

  await page.evaluate((src) => window.__setImage(src, "场景与章节-场景管理.png", "1.6 MB", "image-b"), IMG_B);
  await page.waitForFunction(() => document.getElementById("img")?.complete);
  await sleep(150);
  const b = await measure();
  await shot("b");

  await page.evaluate((src) => window.__setImage(src, "故事规划-故事企划.png", "1.5 MB", "image-a"), IMG_A);
  await page.waitForFunction(() => document.getElementById("img")?.complete);
  await sleep(150);
  const back = await measure();
  await shot("back-a");

  results[viewport.label] = { a, loading, b, back };
  await page.close();
}
await browser.close();
fs.writeFileSync(OUT, JSON.stringify({ baseline: BASELINE, results }, null, 2));
for (const [label, r] of Object.entries(results)) {
  console.log(`\n== ${label}（${PREFIX}）`);
  for (const [phase, m] of Object.entries(r)) {
    console.log(
      `${phase.padEnd(8)} panel=${m.panel.w}x${m.panel.h} top=${m.panel.top} stage=${m.stage.w}x${m.stage.h} image=${m.image?.w ?? "-"}x${m.image?.h ?? "-"} stageScroll=${m.stageScroll}`,
    );
  }
}
console.log(`\n结果：${OUT}`);

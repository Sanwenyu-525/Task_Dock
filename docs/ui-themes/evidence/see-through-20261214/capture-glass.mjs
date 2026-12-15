// 生成「面透、字不透」四格对比图（关闭 / 轻度 / 中度 / 深度）。
//
// 每一格都是 glass-harness.html 在 Chromium 里的真实渲染：样式来自生产 CSS，
// 结构用工作台真实类名；内容是示意数据，下层编辑器是 CSS 画的（不是截图）。
//
// 用法（仓库根目录）：node docs/ui-themes/evidence/see-through-20261214/capture-glass.mjs
import { chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const harness = pathToFileURL(resolve(here, "glass-harness.html")).href;
const out = resolve(here, "preview-glass.png");

const shots = [
  { level: "off", title: "关闭透视", note: "原样：窗口不透明" },
  { level: "soft", title: "轻度", note: "窗口底 40% / 卡片面 93%" },
  { level: "medium", title: "中度（默认）", note: "窗口底 28% / 卡片面 89%" },
  { level: "deep", title: "深度", note: "窗口底 16% / 卡片面 84%" },
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1260, height: 800 }, deviceScaleFactor: 1.5 });

const images = [];
for (const shot of shots) {
  await page.goto(`${harness}?level=${shot.level}&theme=light`, { waitUntil: "load" });
  await page.waitForTimeout(120);
  const png = await page.locator("#stage").screenshot();
  images.push({ ...shot, data: `data:image/png;base64,${png.toString("base64")}` });
}

const html = `<!doctype html><meta charset="utf-8" />
<style>
  body { margin: 0; padding: 40px 40px 32px; background: radial-gradient(1100px 560px at 18% -12%, #1b2130, #0b0d12 70%);
         color: #e8ecf5; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
  h1 { margin: 0 0 8px; font-size: 24px; letter-spacing: .4px; }
  p.sub { margin: 0; color: #8b95a9; font-size: 13px; line-height: 1.7; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; margin-top: 24px; }
  figure { margin: 0; }
  img { width: 100%; display: block; border-radius: 12px; box-shadow: 0 16px 40px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.07); }
  figcaption { margin-top: 10px; font-size: 13px; }
  figcaption b { font-size: 14px; }
  figcaption span { color: #8b95a9; margin-left: 8px; font-size: 12px; }
  .foot { margin-top: 20px; font-size: 12px; color: #79849b; line-height: 1.8; }
</style>
<h1>工作台透视 · 背景磨砂 + 面做实</h1>
<p class="sub">文字与图标始终 100% 不透明；下层被 Acrylic 磨砂（图里用等价的 backdrop-filter 模拟），看得清是哪个应用、但读不到它的字。</p>
<div class="grid">
  ${images
    .map(
      (img) => `<figure><img src="${img.data}" alt="${img.title}" />
      <figcaption><b>${img.title}</b><span>${img.note}</span></figcaption></figure>`,
    )
    .join("\n  ")}
</div>
<p class="foot">下层编辑器为 CSS 示意、不是截图；磨砂在真实运行时由 DWM Acrylic 完成，非最大化时自动退到「面更实」的兜底档。真实窗口圆角由 Win32 区域裁剪。</p>`;

await page.setViewportSize({ width: 2240, height: 1400 });
await page.setContent(html, { waitUntil: "load" });
await page.waitForTimeout(200);
const size = await page.evaluate(() => ({
  width: document.documentElement.scrollWidth,
  height: Math.ceil(document.querySelector(".foot").getBoundingClientRect().bottom) + 32,
}));
await page.setViewportSize(size);
await page.screenshot({ path: out });
await browser.close();

console.log(out);
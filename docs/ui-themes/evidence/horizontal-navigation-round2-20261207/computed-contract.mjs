import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const out = process.argv[2];
const sources = ["src/styles-tokens.css", "src/styles-themes.css", "src/components/ui/section-navigation.css", "src/components/ui/tab-strip.css", "src/styles-ui/chrome.css"];
const css = sources.map(p => fs.readFileSync(p, "utf8")).join("\n");
const long = "用于窄窗口验收的较长导航标签，向右滚动后仍应完整可读";
const tracks = `
<h2>SectionTabs · 页面</h2>
<div id="tabs" class="section-nav ui-horizontal-tabs" role="tablist"><button class="section-nav-item" role="tab" aria-selected="true">概览</button><button class="section-nav-item" role="tab" aria-selected="false">${long}</button></div>
<h2>SectionNavigation · 模块</h2>
<nav id="nav" class="section-nav ui-horizontal-tabs" data-tab-pill="ready" style="--ui-tab-pill-w: 94px; --ui-tab-pill-h: 28px; --ui-tab-pill-x: 3px; --ui-tab-pill-y: 3px">
<span class="ui-tab-pill" data-variant="underline" aria-hidden="true"></span><button class="section-nav-item" style="width:94px" data-nav-item="true" aria-current="page">项目管理</button><button class="section-nav-item" data-nav-item="true">${long}</button></nav>
<h2>SectionTabs · 分段</h2>
<div id="seg" class="section-nav" role="tablist" data-tab-appearance="segmented" data-tab-pill="ready" style="--ui-tab-pill-w: 80px; --ui-tab-pill-h: 28px; --ui-tab-pill-x: 3px; --ui-tab-pill-y: 3px">
<span class="ui-tab-pill" data-variant="accent" aria-hidden="true"></span><button class="section-nav-item" style="width:80px" role="tab" aria-selected="true">当前项目</button><button class="section-nav-item" role="tab" aria-selected="false">全局文件</button></div>
<h2>SectionTabs · 分段（测量前）</h2>
<div id="fallback" class="section-nav" role="tablist" data-tab-appearance="segmented"><button class="section-nav-item" role="tab" aria-selected="true">当前项目</button></div>
<i id="brand" style="color:var(--color-brand)" hidden></i>
<i id="face" style="color:var(--accent-soft)" hidden></i>
<i id="focus" style="color:var(--color-border-focus)" hidden></i>`;
const browser = await chromium.launch({channel:"msedge", headless:true});
try {
  console.log("Chromium", browser.version(), "CSS fixture (no React/Tauri)");
  const page = await browser.newPage({viewport:{width:390,height:500}, reducedMotion:"reduce"});
  for (const preset of ["dream-gradient", "frosted"]) for (const theme of ["light", "dark"]) {
    for (const width of [390, 1040]) {
      await page.setViewportSize({width,height:500});
      await page.setContent(`<!DOCTYPE html><html lang="zh-CN" data-preset="${preset}" data-theme="${theme}" data-material="solid"><head><meta charset="utf-8"><style>${css}
        body{padding:12px; margin:0; font:14px "Microsoft YaHei UI",sans-serif; color:var(--color-text-primary); background:var(--surface-base)} h2{font-size:14px; margin-block:20px 6px} .section-nav{box-sizing:border-box} .section-nav-item{box-sizing:border-box}
        </style></head><body>${tracks}</body></html>`);
      await page.keyboard.press("Tab");
      const x = await page.evaluate(() => {
        const e = (s) => document.querySelector(s);
        const g = (s,p) => getComputedStyle(e(s),p);
        const nav = g("#nav button"), tabs = g("#tabs button"), focus = g("#focus");
        const line = g("#tabs button","::after"), navLine = g("#nav .ui-tab-pill");
        return {
          tabFace:tabs.backgroundColor, navFace:nav.backgroundColor, focusVisible:e("#tabs button").matches(":focus-visible"),
          focus:[tabs.outlineWidth,tabs.outlineColor,tabs.outlineOffset], focusToken:focus.color,
          line:[line.borderBottomWidth,line.borderBottomColor,line.width], itemWidth:e("#tabs button").getBoundingClientRect().width,
          navLine:[navLine.borderBottomWidth,navLine.borderBottomColor,navLine.width], brand:g("#brand").color,
          navStatic:g("#nav button","::after").content,
          segment:[g("#seg .ui-tab-pill").backgroundColor,g("#seg button","::after").content,g("#fallback button").backgroundColor,g("#fallback button","::after").content],
          segmentToken:g("#face").color,
          fits:document.documentElement.scrollWidth === innerWidth, overflowing:e("#tabs").scrollWidth>e("#tabs").clientWidth,
          labelWrap:g("#tabs button:nth-of-type(2)").whiteSpace,
        };
      });
      assert.equal(x.tabFace,"rgba(0, 0, 0, 0)");
      assert.equal(x.navFace,x.tabFace);
      assert.deepEqual(x.focus,["2px", x.focusToken, "-2px"]);
      assert.equal(x.focusVisible,true);
      assert.deepEqual(x.line.slice(0,2),["2px",x.brand]);
      assert.ok(Math.abs(parseFloat(x.line[2])-x.itemWidth)<=2);
      assert.deepEqual(x.navLine,["2px",x.brand,"94px"]);
      assert.equal(x.navStatic,"none");
      assert.equal(x.segment[0],x.segmentToken);
      assert.equal(x.segment[1],"none");
      assert.notEqual(x.segment[2],"rgba(0, 0, 0, 0)");
      assert.equal(x.segment[3],"none");
      assert.equal(x.fits,true);
      assert.equal(x.overflowing,width===390);
      assert.equal(x.labelWrap,"nowrap");
      console.log(JSON.stringify({preset,theme,width,...x}));
      if(width===390) await page.screenshot({path:path.join(out,`css-fixture-${preset}-${theme}.png`),animations:"disabled"});
    }
  }
} finally {
  await browser.close();
}

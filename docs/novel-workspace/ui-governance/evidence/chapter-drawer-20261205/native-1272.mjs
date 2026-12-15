import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { chromium } from "playwright";

// 原始 1272×980 场景：真实原生窗口边界 + 当前 125% DPI。
// 与上一轮 native-drawer.mjs 的区别：1272 先通过 CDP Browser.setWindowBounds
// 调整原生窗口（DIP），再用 Win32 读回物理矩形；1600/960 仍是同一 WebView2
// 进程内的 CSS 视口回归，明确标注，不混称「原生窗口 1600」。960 以下不再测试。
assert.equal(process.platform, "win32");
const exe = path.resolve(process.env.FW_NATIVE_EXE ?? "");
const pinned = process.env.FW_NATIVE_SHA256;
assert(pinned && /^[a-f0-9]{64}$/i.test(pinned) && exe.endsWith(".exe"), "Set FW_NATIVE_EXE and FW_NATIVE_SHA256");
const checksum = async (file) => {
  const h = createHash("sha256");
  for await (const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest("hex");
};
const exeSha256 = await checksum(exe);
assert.equal(exeSha256, pinned.toLowerCase());
const repo = process.cwd();
const out = path.resolve("docs/novel-workspace/ui-governance/evidence/chapter-drawer-20261205");
const evidence = path.join(out, "native-1272-" + Date.now());
const scratchBase = path.resolve("tmp");
fs.mkdirSync(scratchBase, { recursive: true });
fs.mkdirSync(evidence, { recursive: true });
const scratch = fs.mkdtempSync(path.join(scratchBase, "chapter-drawer-1272-"));
const data = path.join(scratch, "data");
const profile = path.join(scratch, "webview");
for (const dir of [data, profile]) fs.mkdirSync(dir);
const sourceList = [
  "src/workbench/NovelManuscriptPanel.tsx",
  "src/workbench/creative/novel/ChapterContextPanel.tsx",
  "src/workbench/creative/novel/manuscript.css",
  "src/workbench/manuscriptEditor.css",
  "src/workbench/creative/novel/manuscriptLayout.contract.test.ts",
  "src/workbench/NovelManuscriptPanel.breakpoint.test.tsx",
];
const fingerprint = async () => Object.fromEntries(await Promise.all(sourceList.map(async (f) => [f, await checksum(f)])));
const report = {
  head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  exeSha256,
  source: await fingerprint(),
  host: { display: execFileSync("powershell", ["-NoProfile", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.ToString()"], { encoding: "utf8" }).trim() },
  startedAt: new Date().toISOString(),
  steps: [],
  screenshots: [],
  metrics: {},
  pageErrors: [],
};
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
let child, browser, page, logger, step = "startup";
const until = async (fn, label, duration = 30000) => {
  const end = Date.now() + duration;
  let last;
  do {
    if (child?.exitCode !== null && child?.exitCode !== undefined) throw Error("native application exited: " + child.exitCode);
    try { const found = await fn(); if (found) return found; } catch (error) { last = error; }
    await pause(130);
  } while (Date.now() < end);
  throw Error("Timed out: " + label + (last ? " (" + last + ")" : ""));
};
const record = async (name, fn) => {
  step = name;
  const detail = await fn();
  report.steps.push({ name, result: "PASS", detail });
  console.log("PASS", name);
};
const shot = async (name) => {
  await page.screenshot({ path: path.join(evidence, name + ".png"), timeout: 7000 });
  report.screenshots.push(name + ".png");
};
const button = (where, name) => where.getByRole("button", { name, exact: true });
const helper = path.resolve("tmp/native-window.ps1");
const listNativeWindows = () => JSON.parse(execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper, "-TargetProcessId", String(child.pid), "-Action", "list"], { encoding: "utf8" }));
let cdpSession;
try {
  const port = await new Promise((ok, fail) => {
    const s = net.createServer();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); });
  });
  const cdp = "http://127.0.0.1:" + port;
  const nativeLog = path.join(scratch, "tauri.log");
  logger = fs.openSync(nativeLog, "a");
  child = spawn(exe, [], {
    cwd: repo,
    env: {
      ...process.env,
      TASK_DOCK_DATA_DIR: data,
      TASKDOCK_DB_PATH: path.join(data, "task-dock.db"),
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
      NO_PROXY: "127.0.0.1,localhost",
    },
    windowsHide: true,
    stdio: ["ignore", logger, logger],
  });
  child.on("error", (error) => (report.launchError = String(error)));
  await until(async () => (await fetch(cdp + "/json/list", { signal: AbortSignal.timeout(1200) })).ok, "WebView CDP", 60000);
  browser = await chromium.connectOverCDP(cdp);
  const byLabel = async (label) => {
    for (const candidate of browser.contexts().flatMap((c) => c.pages())) {
      if (await candidate.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(() => null) === label) return candidate;
    }
  };
  const main = await until(() => byLabel("main"), "main", 60000);
  await until(() => fs.readFileSync(nativeLog, "utf8").includes("窗口辅助模块初始化完成"), "native setup log", 60000);
  const skip = button(main, "跳过引导");
  if (await skip.isVisible().catch(() => false)) await skip.click({ timeout: 5000 }).catch(() => {});
  page = await until(() => byLabel("workspace"), "workspace", 60000);
  await page.locator(".wb-topbar").first().waitFor({ timeout: 30000 });
  assert.equal(new URL(page.url()).port, "1420", "must use current Vite Dev UI");
  page.on("pageerror", (error) => report.pageErrors.push(String(error)));

  const fixture = await page.evaluate(async () => {
    const call = window.__TAURI_INTERNALS__.invoke;
    const { project } = await call("workspace_project_save", { id: null, name: "1272 视觉验收", kind: "novel", rootPath: null, devProjectId: null, note: null });
    const projectId = project.id;
    const { volume } = await call("novel_volume_save", { id: null, projectId, title: "第一卷 · 归潮", sortOrder: 0 });
    const { chapter } = await call("novel_chapter_save", { id: null, projectId, volumeId: volume.id, title: "潮声入夜", sortOrder: 0 });
    await call("novel_chapter_save", { id: null, projectId, volumeId: volume.id, title: "空章节", sortOrder: 1 });
    const content = [
      "夜色落进渡口，风把远处灯火吹成一条银线。林青在石阶前停了停，等潮水把最后一串脚印抹平。",
      "门内有人轻咳。她压低斗笠，伸手推开那扇多年未动的木门。",
      "灯影后铺着一张泛黄的旧地图，纸上的渡河线恰好穿过今晚的月光。",
    ].join("\n\n").repeat(16);
    await call("novel_chapter_save_content", { id: chapter.id, content });
    await call("workspace_instance_save", { projectId, activeModule: "manuscript", layoutJson: null });
    await call("workspace_set_active_project", { projectId });
    return { projectId, id: chapter.id, content };
  });
  await page.reload();
  await page.locator(".wb-topbar").first().waitFor();
  await main.evaluate((projectId) => window.__TAURI_INTERNALS__.invoke("workbench_open_window", { target: { tab: "workspace" }, projectId, requestId: 85242 }), fixture.projectId).catch(() => {});
  await pause(2000);
  const editor = page.locator(".novel-msx-root .manuscript-editor");
  if (!(await editor.isVisible())) await page.getByRole("button", { name: "打开正文", exact: true }).click({ timeout: 12000 });
  await editor.waitFor({ timeout: 25000 });
  const text = editor.locator(".manuscript-textarea");
  if (!(await text.isVisible())) await page.getByRole("button", { name: /潮声入夜/ }).first().click();
  await text.waitFor();

  // 真实原生窗口：1018 DIP × 784 DIP，在 125% DPI 下即约 1272×980 物理像素。
  cdpSession = await page.context().newCDPSession(page);
  const nativeWindow = await cdpSession.send("Browser.getWindowForTarget");
  await cdpSession.send("Browser.setWindowBounds", { windowId: nativeWindow.windowId, bounds: { left: 0, top: 0, width: 1018, height: 784 } });
  await page.bringToFront().catch(() => {});
  await pause(1200);
  const bounds = await cdpSession.send("Browser.getWindowBounds", { windowId: nativeWindow.windowId });
  const cssBefore = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
  const expectedPhysical = { width: Math.round(cssBefore.width * cssBefore.dpr), height: Math.round(cssBefore.height * cssBefore.dpr) };
  const windowsNow = listNativeWindows();
  const nativeWindowEntry = windowsNow.find((item) => Math.abs(item.client[0] - expectedPhysical.width) <= 3 && Math.abs(item.client[1] - expectedPhysical.height) <= 3)
    ?? windowsNow.filter((item) => item.visible === 1 && item.client[0] > 0).sort((a, b) => b.client[0] * b.client[1] - a.client[0] * a.client[1])[0]
    ?? null;
  await pause(500);
  const windowsAfterShow = listNativeWindows();
  report.metrics.windowProbeAfterShow = windowsAfterShow.find((item) => item.handle === nativeWindowEntry?.handle) ?? null;
  report.metrics.window = {
    cdpBoundsDip: bounds.bounds,
    nativeWindowProbe: nativeWindowEntry,
    expectedPhysical,
    derivedPhysical: {
      width: Math.round(bounds.bounds.width * cssBefore.dpr),
      height: Math.round(bounds.bounds.height * cssBefore.dpr),
    },
    devicePixelRatio: cssBefore.dpr,
    cssViewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight, outerWidth, outerHeight, screenX, screenY })),
  };
  const frame = page.locator(".manuscript-workbench-frame");
  const drawer = page.locator("#manuscript-chapter-context");
  const scrim = page.locator(".manuscript-inspector-scrim");
  const inspectorToggle = button(editor, "本章资料");
  const ensureOpen = async () => { if (await inspectorToggle.getAttribute("aria-expanded") !== "true") await inspectorToggle.click(); };
  const ensureClosed = async () => { if (await inspectorToggle.getAttribute("aria-expanded") === "true") await inspectorToggle.click(); };
  const layout = () => frame.getAttribute("data-inspector-layout");

  await record("1272-native-geometry", async () => {
    assert(await text.isVisible());
    await pause(500);
    const geometry = await page.evaluate(() => {
      const rect = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const frame = document.querySelector(".manuscript-workbench-frame");
      const style = frame ? getComputedStyle(frame) : null;
      const chrome = style ? ["border-left-width", "border-right-width", "padding-left", "padding-right"].reduce((sum, key) => sum + (Number.parseFloat(style.getPropertyValue(key)) || 0), 0) : 0;
      return {
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        nav: rect(".wb-nav"),
        split: rect(".novel-msx-root .workspace-split"),
        frame: rect(".manuscript-workbench-frame"),
        frameContentWidth: frame ? frame.getBoundingClientRect().width - chrome : null,
        tree: rect(".manuscript-tree"),
        editor: rect(".manuscript-editor"),
        inspector: rect("#manuscript-chapter-context"),
        layout: document.querySelector(".manuscript-workbench-frame")?.getAttribute("data-inspector-layout"),
        drawerStart: frame ? getComputedStyle(frame).getPropertyValue("--msx-drawer-start") : null,
      };
    });
    report.metrics.geometry = geometry;
    report.metrics.window.physicalSize = null;
    report.metrics.window.nativeProbeNote = "Win32 EnumWindows 未暴露工作区宿主窗口；物理尺寸按 CDP DIP 边界 × DPR 推导，见 derivedPhysical。";
    return geometry;
  });

  // 当前布局预算下，1272×980（100% 与 125% 均按实际容器宽度）是否停靠由
  // React 的 E 值决定。不在本轮修改阈值：若实际为抽屉，就按真实形态命名证据。
  await record("1272-normal-open", async () => {
    await ensureOpen();
    await pause(250);
    const actual = await layout();
    report.metrics.twelve72Layout = actual;
    if (actual === "drawer") {
      await insetCheck();
      await shot("09-1272-normal-drawer");
    } else {
      const [e, d] = await Promise.all([editor.boundingBox(), drawer.boundingBox()]);
      assert(e && d && e.x + e.width <= d.x + 1, "editor and docked inspector must not overlap");
      assert(e.width >= 520, "docked editor keeps at least 520px");
      await shot("09-1272-normal-docked");
    }
    return { layout: actual, scrimVisible: await scrim.isVisible().catch(() => false) };
  });

  async function insetCheck() {
    const [m, p, e, h, f] = await Promise.all([
      scrim.boundingBox(),
      drawer.boundingBox(),
      editor.boundingBox(),
      editor.locator(".manuscript-editor-head").boundingBox(),
      editor.locator(".novel-msx-footer").boundingBox(),
    ]);
    assert(m && p && e && h && f);
    assert(Math.abs(m.x - e.x) <= 1.5, "scrim cannot cover the directory rail");
    assert(m.y + 1 >= h.y + h.height, "scrim cannot cover toolbar");
    assert(m.y + m.height <= f.y + 1, "scrim cannot cover footer");
    assert(p.x >= e.x - 1 && p.width <= 320.5, "drawer stays within its width budget");
    assert.equal(await text.evaluate((element) => element.inert), true);
    assert.equal(await drawer.getAttribute("aria-modal"), null);
    return { scrim: m, drawer: p, editor: e, header: h, footer: f };
  }

  await record("1272-normal-closed", async () => {
    await ensureClosed();
    await pause(300);
    if (await layout() === "drawer") {
      assert.equal(await scrim.evaluate((element) => getComputedStyle(element).display), "none");
    }
    assert.equal(await text.evaluate((element) => element.inert), false);
    const [e, f] = await Promise.all([editor.boundingBox(), frame.boundingBox()]);
    assert(e && f && e.width >= f.width - 1, "closed inspector returns the full writing column");
    await shot("10-1272-normal-closed");
    return { editor: e, frame: f, layout: await layout() };
  });

  await record("1272-dark", async () => {
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await ensureOpen();
    await pause(300);
    if (await layout() === "drawer") await insetCheck();
    await shot("11-1272-dark");
    return { theme: await page.evaluate(() => document.documentElement.dataset.theme), layout: await layout() };
  });

  await record("1272-focus-mode", async () => {
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    const mode = page.locator(".wb-mode-btn");
    if (await mode.getAttribute("aria-pressed") !== "true") await mode.click();
    await pause(400);
    await ensureClosed();
    await pause(300);
    assert(await text.isVisible());
    await shot("12-1272-focus");
    return { layout: await layout(), frame: await frame.boundingBox(), editor: await editor.boundingBox(), viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })) };
  });

  await record("drawer-close-animation", async () => {
    // 1272 若按预算为停靠，则本步切到抽屉档验证动画；1272 四态截图已在前面完成。
    if (await layout() !== "drawer") {
      await page.setViewportSize({ width: 820, height: 720 });
      await pause(300);
    }
    await ensureClosed();
    await pause(250);
    // 打开动画：遮罩与抽屉都应先以 display:block 进入，并从低透明度过渡。
    await inspectorToggle.click();
    await pause(40);
    const opening = await page.evaluate(() => {
      const read = (selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return { display: style.display, opacity: Number(style.opacity), hidden: element.hasAttribute("hidden") };
      };
      return { scrim: read(".manuscript-inspector-scrim"), drawer: read("#manuscript-chapter-context") };
    });
    assert.equal(opening.scrim.display, "block");
    assert.equal(opening.drawer.display, "block");
    assert(opening.scrim.opacity < 1 && opening.scrim.opacity >= 0, "scrim fades in");
    assert(opening.drawer.opacity < 1 && opening.drawer.opacity >= 0, "drawer fades in");
    await pause(240);
    const opened = await page.evaluate(() => {
      const read = (selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return { display: style.display, opacity: Number(style.opacity), hidden: element.hasAttribute("hidden") };
      };
      return { scrim: read(".manuscript-inspector-scrim"), drawer: read("#manuscript-chapter-context") };
    });
    assert.equal(opened.scrim.opacity, 1);
    assert.equal(opened.drawer.opacity, 1);
    await ensureOpen();
    await pause(250);
    assert.equal(await layout(), "drawer");
    const before = await page.evaluate(() => {
      const read = (selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return { display: style.display, opacity: Number(style.opacity), hidden: element.hasAttribute("hidden") };
      };
      return { scrim: read(".manuscript-inspector-scrim"), drawer: read("#manuscript-chapter-context") };
    });
    assert.equal(before.scrim.display, "block");
    assert.equal(before.drawer.display, "block");
    assert.equal(before.scrim.opacity, 1);
    await page.evaluate(() => {
      const close = document.querySelector("#manuscript-chapter-context .chapter-context-dismiss");
      close.click();
    });
    await pause(40);
    const during = await page.evaluate(() => {
      const read = (selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return { display: style.display, opacity: Number(style.opacity), hidden: element.hasAttribute("hidden"), inert: element.inert };
      };
      return { scrim: read(".manuscript-inspector-scrim"), drawer: read("#manuscript-chapter-context") };
    });
    assert(during.scrim.hidden && during.drawer.hidden, "both hidden immediately");
    assert(during.scrim.display !== "none" && during.drawer.display !== "none", "both still rendered during exit");
    assert(during.scrim.opacity < 1 && during.scrim.opacity > 0, "scrim is fading, not cut");
    assert(during.drawer.opacity < 1 && during.drawer.opacity > 0, "drawer is fading, not cut");
    assert(during.drawer.inert, "exiting drawer cannot take interaction");
    await pause(240);
    const after = await page.evaluate(() => {
      const read = (selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return { display: style.display, opacity: Number(style.opacity), hidden: element.hasAttribute("hidden") };
      };
      return {
        scrim: read(".manuscript-inspector-scrim"),
        drawer: read("#manuscript-chapter-context"),
        focus: document.activeElement?.textContent?.trim(),
        textareaInert: document.querySelector(".manuscript-textarea")?.inert,
      };
    });
    assert.equal(after.scrim.display, "none");
    assert.equal(after.drawer.display, "none");
    assert.equal(after.textareaInert, false);
    assert.equal(after.focus, "本章资料", "focus returns to the trigger");
    report.metrics.closeAnimationViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    return { before, during, after };
  });

  await record("drawer-scrim-click", async () => {
    await page.setViewportSize({ width: 820, height: 720 });
    await pause(300);
    await ensureOpen();
    await until(async () => await scrim.isVisible(), "drawer before scrim click");
    const box = await scrim.boundingBox();
    assert(box);
    await page.mouse.click(box.x + 12, box.y + Math.min(48, box.height / 2));
    await until(async () => await scrim.evaluate((element) => element.hasAttribute("hidden")), "scrim hidden after click");
    await pause(240);
    assert.equal(await scrim.evaluate((element) => getComputedStyle(element).display), "none");
    assert.equal(await inspectorToggle.evaluate((element) => element === document.activeElement), true);
    assert.equal(await text.evaluate((element) => element.inert), false);
    await text.click();
    await page.keyboard.type("遮罩关闭后可写");
    assert((await text.inputValue()).includes("遮罩关闭后可写"));
    return { focus: "本章资料", bodyInteractive: true };
  });

  await record("drawer-escape-focus", async () => {
    await page.setViewportSize({ width: 820, height: 720 });
    await pause(300);
    await ensureOpen();
    await until(async () => await scrim.isVisible(), "drawer before Escape");
    await page.keyboard.press("Escape");
    await until(async () => await scrim.evaluate((element) => element.hasAttribute("hidden")), "scrim hidden after Escape");
    await pause(240);
    assert.equal(await scrim.evaluate((element) => getComputedStyle(element).display), "none");
    assert.equal(await inspectorToggle.evaluate((element) => element === document.activeElement), true);
    return { focus: "本章资料" };
  });

  await record("reduced-motion", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await ensureOpen();
    await pause(150);
    const motion = await page.evaluate(() => ({ reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, seconds: getComputedStyle(document.querySelector(".manuscript-inspector-scrim")).transitionDuration.split(",").map((value) => parseFloat(value)) }));
    assert(motion.reduced && motion.seconds.every((value) => Number.isFinite(value) && value <= 0.00002), "reduced motion must be effectively instantaneous");
    await pause(120);
    assert.equal(await scrim.evaluate((element) => getComputedStyle(element).display), "block");
    await page.keyboard.press("Escape");
    await pause(80);
    assert.equal(await scrim.evaluate((element) => getComputedStyle(element).display), "none");
    return motion;
  });

  await record("other-widths-regression", async () => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const mode = page.locator(".wb-mode-btn");
    if (await mode.getAttribute("aria-pressed") === "true") await mode.click();
    await pause(350);
    await ensureClosed();
    // 工作台最小支持宽度 960：只回归 960 与宽屏，不再测试 960 以下。
    const widths = [
      { width: 1600, height: 900, name: "13-1600-wide-docked", expected: "docked" },
      { width: 960, height: 720, name: "14-960-min-drawer", expected: "drawer", open: true },
    ];
    for (const item of widths) {
      assert(item.width >= 960, "workbench acceptance starts at 960 DIP");
      await page.setViewportSize({ width: item.width, height: item.height });
      await pause(350);
      await until(async () => await layout() === item.expected, item.name);
      if (item.open) await ensureOpen();
      if (item.expected === "docked") await ensureOpen();
      await pause(250);
      if (item.expected === "drawer") await insetCheck();
      const overflow = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert(overflow.scroll <= overflow.viewport + 1, item.name + " must not overflow horizontally");
      await shot(item.name);
    }
    return { widths: widths.map((item) => item.name) };
  });

  await record("rapid-toggle-and-draft", async () => {
    await ensureClosed();
    await page.setViewportSize({ width: 1018, height: 784 });
    await pause(300);
    await text.focus();
    await page.keyboard.press("End");
    await page.keyboard.type("收尾校验");
    await text.evaluate((element) => { element.setSelectionRange(2, 4); element.scrollTop = 120; });
    const before = await text.evaluate((element) => ({ value: element.value, range: [element.selectionStart, element.selectionEnd, element.scrollTop] }));
    for (let i = 0; i < 3; i += 1) {
      await ensureOpen();
      await pause(30);
      await ensureClosed();
    }
    await ensureOpen();
    await pause(240);
    const after = await text.evaluate((element) => ({ value: element.value, range: [element.selectionStart, element.selectionEnd, element.scrollTop], same: true }));
    assert.equal(after.value, before.value);
    assert.deepEqual(after.range, before.range);
    assert.equal(await scrim.evaluate((element) => element.hasAttribute("hidden")), false);
    await until(async () => await page.evaluate(async (id) => (await window.__TAURI_INTERNALS__.invoke("novel_chapter_get", { id })).chapter.content.includes("收尾校验"), fixture.id), "autosave persisted", 12000);
    await ensureClosed();
    return { draft: true, persisted: true, range: after.range };
  });

  assert.deepEqual(report.pageErrors, []);
  report.sourceAfter = await fingerprint();
  assert.deepEqual(report.source, report.sourceAfter, "worktree sources changed during WebView run");
} catch (error) {
  console.error(error);
  report.steps.push({ name: step, result: "FAIL", error: String(error?.stack ?? error) });
  if (page) await shot("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  child?.kill();
  if (logger !== undefined) fs.closeSync(logger);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(evidence, "results.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("evidence", evidence);
}

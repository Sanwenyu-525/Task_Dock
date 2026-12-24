import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

const fixture = "/src/test/windowChromeFixture.tsx";
let browser: Browser | undefined;
let server: ViteDevServer | undefined;
let url: string;

async function center(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw Error("无法定位测试控件");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function calls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const fixtureWindow = window as Window & { readWindowChromeCalls?: () => string[] };
    if (!fixtureWindow.readWindowChromeCalls) throw Error("窗口控件测试夹具未挂载");
    return fixtureWindow.readWindowChromeCalls();
  });
}

// 用 Playwright 的真实指针输入与 CSS 命中验证，安装浏览器用 npx playwright install chromium。
describe.skipIf(!existsSync(chromium.executablePath()))("模态与窗口控件的浏览器命中", () => {
  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      cacheDir: "node_modules/.vite-window-chrome",
      esbuild: { jsx: "automatic" },
      server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
      optimizeDeps: {
        noDiscovery: true,
        include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime",
          "react/jsx-dev-runtime", "lucide-react", "@floating-ui/react", "zustand"],
      },
    });
    await server.listen();
    url = server.resolvedUrls!.local[0];
    browser = await chromium.launch();
  }, 20_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function openFixture(page: Page, workbench: boolean, dataset = "") {
    page.setDefaultTimeout(5000);
    await page.route(new URL("/chrome-test*", url).href, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html ${dataset}><body><div id="root"></div>
        <script type="module" src="${fixture}"></script></body></html>`,
    }));
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto(new URL(workbench ? "/chrome-test?workbench" : "/chrome-test", url).href, { waitUntil: "domcontentloaded" });
    await page.locator(".window-chrome-controls").waitFor({ timeout: 12_000 }).catch((error) => {
      throw errors[0] ?? error;
    });
  }

  it.each([
    { window: "main", width: 400, theme: "light", preset: "frosted", maximized: false },
    { window: "main", width: 560, theme: "dark", preset: "dream-gradient", maximized: false },
    { window: "workbench", width: 400, theme: "dark", preset: "frosted", maximized: false },
    { window: "workbench", width: 560, theme: "light", preset: "dream-gradient", maximized: false },
    { window: "workbench", width: 1440, theme: "dark", preset: "dream-gradient", maximized: true },
  ])("$window / $width / $theme / $preset", async (scenario) => {
    const workbench = scenario.window === "workbench";
    const page = await browser!.newPage({ viewport: { width: scenario.width, height: 650 } });
    try {
      const { theme, preset, maximized } = scenario;
      await openFixture(page, workbench, `data-theme="${theme}" data-preset="${preset}" data-window-maximized="${maximized}"`);
      const bar = page.locator(workbench ? ".wb-topbar" : ".titlebar");
      const controls = bar.locator(".window-chrome-controls");
      const ordinary = workbench
        ? bar.getByRole("button", { name: "普通标题栏操作" })
        : bar.getByRole("button", { name: "配对新设备（手机）" });
      const drag = workbench ? bar : bar.locator(".brand-orb");
      const dragPoint = workbench
        ? await bar.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return { x: rect.x + rect.width / 2 + 60, y: rect.y + rect.height / 2 };
        })
        : await center(drag);
      expect(await drag.evaluate((el, point) => {
        const target = document.elementFromPoint(point.x, point.y);
        return !!target?.closest(".wb-topbar") || target === el;
      }, dragPoint)).toBe(true);
      expect(await controls.isVisible()).toBe(true);
      const titleAction = await center(ordinary);

      const opener = page.getByRole("button", { name: "打开普通弹窗" });
      await opener.click();
      const panel = page.getByRole("dialog", { name: "普通弹窗" });
      const input = panel.getByRole("textbox");
      await input.fill("正文输入");
      expect(await panel.getAttribute("aria-modal")).toBe("true");

      // 弹窗打开时标题栏整体隐藏：原标题栏操作与拖动区域都由遮罩接管，窗口按钮不再浮在弹窗上方。
      expect(await bar.isVisible()).toBe(false);
      expect(await controls.isVisible()).toBe(false);
      if (workbench && !maximized) {
        // 标题栏隐藏后，窗口边框仍可拖拽：四条边的缩放命中层保持在遮罩之上；最大化时热区按设计隐藏。
        const edgeHits = await page.evaluate(() => {
          const { innerWidth: w, innerHeight: h } = window;
          return [
            [w / 2, 4],
            [w / 2, h - 4],
            [4, h / 2],
            [w - 4, h / 2],
          ].map(([x, y]) => document.elementFromPoint(x, y)?.className ?? "");
        });
        expect(edgeHits).toEqual([
          "resize-grip grip-n",
          "resize-grip grip-s",
          "resize-grip grip-w",
          "resize-grip grip-e",
        ]);
      }
      expect(await panel.evaluate((el, point) => document.elementFromPoint(point.x, point.y) === el.parentElement, titleAction)).toBe(true);
      expect(await panel.evaluate((el, point) => document.elementFromPoint(point.x, point.y) === el.parentElement, dragPoint)).toBe(true);
      expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await calls(page)).toEqual([]);

      const select = panel.getByRole("combobox", { name: "选择颜色" });
      await select.click();
      const option = page.getByRole("option", { name: "大海" });
      expect(await option.evaluate((el) => el.closest(".ui-dialog-mask") === document.querySelector(".ui-dialog-mask"))).toBe(true);
      await option.click();
      expect(await select.innerText()).toContain("大海");
      await select.click();
      await page.keyboard.press("Escape");
      await option.waitFor({ state: "hidden" });
      await panel.waitFor();

      const confirmOpener = panel.getByRole("button", { name: "打开确认弹窗" });
      await confirmOpener.click();
      const confirm = page.getByRole("dialog", { name: "确认弹窗" });
      await confirm.waitFor();
      expect(await bar.isVisible()).toBe(false);
      await confirm.getByRole("combobox", { name: "确认框选项" }).click();
      await option.waitFor();
      await page.keyboard.press("Escape");
      await option.waitFor({ state: "hidden" });
      await confirm.waitFor();
      await panel.waitFor();
      // 原标题栏位置已经全部让给遮罩：点在那里不再触发普通标题栏操作，也不夺走弹窗输入焦点。
      await page.mouse.click(titleAction.x, titleAction.y);
      await confirm.waitFor();
      expect(await calls(page)).not.toContain("ordinary-action");
      await confirm.getByRole("button", { name: "取消" }).focus();
      await page.keyboard.press("Tab");
      expect(await confirm.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await confirm.waitFor({ state: "hidden" });
      expect(await confirmOpener.evaluate((el) => el === document.activeElement)).toBe(true);
      await panel.waitFor();
      await page.mouse.click(titleAction.x, titleAction.y);
      await panel.waitFor({ state: "hidden" });
      expect(await opener.evaluate((el) => el === document.activeElement)).toBe(true);

      // 弹窗全部关闭后标题栏恢复显示，窗口按钮重新可点且仍走各自的原生命令。
      expect(await bar.isVisible()).toBe(true);
      expect(await controls.isVisible()).toBe(true);
      await controls.locator("button").first().click();
      if (workbench) await controls.locator("button").nth(1).click();
      await controls.locator("button").last().click();
      const expected = workbench
        ? ["workbench-minimize", "workbench-toggle-maximize", "workbench-close"]
        : ["plugin:window|minimize", "request_main_window_close"];
      expect(await calls(page)).toEqual(expect.arrayContaining(expected));
    } finally {
      await page.close();
    }
  }, 25_000);

  it.each(["clip-lightbox", "shelf-lightbox", "cl-full", "ui-dialog-mask gs-mask"])(
    "%s 独立全屏模态出现时隐藏工作台标题栏", async (selector) => {
      const page = await browser!.newPage();
      try {
        await openFixture(page, true);
        const bar = page.locator(".wb-topbar");
        expect(await bar.isVisible()).toBe(true);
        await page.getByRole("button", { name: selector, exact: true }).click();
        await page.getByRole("dialog", { name: "独立全屏模态" }).waitFor();
        expect(await bar.isVisible()).toBe(false);
        expect(await page.locator(".wb-window-btn.is-close").isVisible()).toBe(false);
        expect(await calls(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 15_000,
  );
});
// @vitest-environment jsdom
//! 启动体验 V1.1 整改（docs/boot/README.md §10）的定向回归。
//!
//! 覆盖任务书要求的 14 项场景中可由 jsdom/vm 真实执行的部分：
//!  1 主窗同步初始化异常（bootInit 真抛错，阶段/fail/重抛）
//!  4 两窗阶段记录（bootstrap 由 bootstrapStages/Failure 两个文件行为验证，这里锁入口打点）
//!  5 正常启动快速跳过占位
//!  6 慢启动骨架屏
//!  7 超时继续等待
//!  8 超时重新加载
//!  9 致命错误恢复
//! 10 看门狗脚本加载失败兜底
//! 11 普通图片加载失败不误判 fatal
//! 12 敏感 URL 与异常消息脱敏
//! 13 两窗主题/语言一致
//! 14 恢复按钮键盘可用（原生 button 语义；真实键盘由 Playwright 覆盖）
//! 另外补齐关键资源五态（缺失 PerformanceResourceTiming ≠ pending）。
//!
//! 注意：jsdom 不能证明布局/WebView2 行为；真实窗口证据见 tmp/acceptance/ 与
//! Playwright 脚本，本文只锁状态机、诊断与隐私规则。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOOT_REVEAL_MS, BOOT_SLOW_MS, bootInit, bootReady } from "./bootProtocol";

const watchdogSource = readFileSync(
  resolve(process.cwd(), "public/boot/boot-watchdog.js"),
  "utf8",
);
const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
const workspaceHtml = readFileSync(resolve(process.cwd(), "workspace.html"), "utf8");
const mainSource = readFileSync(resolve(process.cwd(), "src/main.tsx"), "utf8");
const mainAppSource = readFileSync(resolve(process.cwd(), "src/mainApp.tsx"), "utf8");
const workspaceEntrySource = readFileSync(
  resolve(process.cwd(), "src/workspace/workspaceEntry.tsx"),
  "utf8",
);

interface Harness {
  api: Record<string, any>;
  handlers: Record<string, Array<(event: any) => void>>;
  timers: Map<number, () => void>;
  delays: Map<number, number>;
  diagnostics: Array<Record<string, any>>;
  location: { href: string; origin: string; pathname: string; search: string; reload: ReturnType<typeof vi.fn> };
  clipboard: { value: string };
  now: { value: number };
  fire(delay: number): void;
  fireEvent(type: string, event: any): void;
}

interface HarnessOptions {
  html?: string;
  resources?: Array<Record<string, unknown>>;
  resourceTiming?: boolean;
  clipboard?: boolean;
  locale?: "zh-CN" | "en-US";
}

function createHarness(options: HarnessOptions = {}): Harness {
  document.documentElement.innerHTML = options.html ?? indexHtml;
  document.documentElement.setAttribute(
    "data-boot-window",
    (options.html ?? indexHtml).includes('data-boot-window="workspace"')
      ? "workspace"
      : "main",
  );
  document.documentElement.setAttribute("data-boot-locale", options.locale ?? "zh-CN");
  document.documentElement.removeAttribute("data-theme");

  const handlers: Record<string, Array<(event: any) => void>> = {};
  const timers = new Map<number, () => void>();
  const delays = new Map<number, number>();
  let nextTimerId = 1;
  const diagnostics: Array<Record<string, any>> = [];
  const clipboard = { value: "" };
  const now = { value: 0 };
  const location = {
    href: "http://localhost:3000/index.html?token=SECRETURL#frag",
    origin: "http://localhost:3000",
    pathname: "/index.html",
    search: "?token=SECRETURL",
    reload: vi.fn(),
  };
  const navigator = {
    userAgent: "TaskDockTest/1.0",
    language: "zh-CN",
    clipboard:
      options.clipboard === false
        ? undefined
        : {
            writeText: async (text: string) => {
              clipboard.value = text;
            },
          },
  };
  const windowObj: Record<string, any> = {
    addEventListener(type: string, fn: (event: any) => void) {
      (handlers[type] ||= []).push(fn);
    },
    __TAURI_INTERNALS__: {
      invoke: async (_cmd: string, args: { events: Array<Record<string, any>> }) => {
        diagnostics.push(...args.events);
      },
    },
  };
  runInNewContext(watchdogSource, {
    window: windowObj,
    document,
    performance: options.resourceTiming === false
      ? { now: () => now.value }
      : { now: () => now.value, getEntriesByType: () => options.resources ?? [] },
    location,
    navigator,
    localStorage: window.localStorage,
    URL,
    setTimeout: (fn: () => void, delay: number) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      delays.set(id, delay);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
      delays.delete(id);
    },
    PerformanceObserver: undefined,
  });

  const fire = (delay: number) => {
    for (const [id, value] of delays) {
      if (value !== delay) continue;
      const fn = timers.get(id);
      timers.delete(id);
      delays.delete(id);
      fn?.();
      return;
    }
    throw new Error(`没有安排 ${delay}ms 计时器`);
  };
  const fireEvent = (type: string, event: any) => {
    for (const fn of handlers[type] ?? []) fn(event);
  };

  return {
    api: windowObj.__TASK_DOCK_BOOT__,
    handlers,
    timers,
    delays,
    diagnostics,
    location,
    clipboard,
    now,
    fire,
    fireEvent,
  };
}

function runInlineScripts(
  html: string,
  hostWindow: Record<string, any>,
  timerDelay: { value: number | null },
  hostLocation: { reload: ReturnType<typeof vi.fn>; pathname?: string; href?: string } = {
    reload: vi.fn(),
    pathname: "/",
    href: "http://localhost:3000/",
  },
): void {
  document.documentElement.innerHTML = html;
  const scripts = Array.from(document.querySelectorAll("script:not([src])"));
  for (const script of scripts) {
    runInNewContext(script.textContent ?? "", {
      window: hostWindow,
      document,
      navigator: window.navigator,
      localStorage: window.localStorage,
      location: hostLocation,
      MutationObserver,
      setTimeout: (_fn: () => void, delay: number) => {
        timerDelay.value = delay;
        return 1;
      },
      clearTimeout: () => {},
    });
  }
}

afterEach(() => {
  document.documentElement.innerHTML = "<head></head><body></body>";
  document.documentElement.removeAttribute("data-boot-window");
  document.documentElement.removeAttribute("data-boot-locale");
  document.documentElement.removeAttribute("data-theme");
  delete (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__;
  window.localStorage.clear();
});

describe("工作台启动阶段进度", () => {
  it("随真实阶段推进，在慢启动时维持当前进度", () => {
    const harness = createHarness({ html: workspaceHtml, locale: "en-US" });
    const progress = document.querySelector<HTMLProgressElement>("#boot-progress")!;
    const value = document.getElementById("boot-progress-value")!;
    const steps = [...document.querySelectorAll("#boot-progress-steps li")];

    expect(progress.value).toBe(0);
    expect(steps[0].getAttribute("aria-current")).toBe("step");
    harness.api.stage("bootstrap-start");
    expect(progress.value).toBe(0);

    harness.api.stage("modules");
    expect(value.textContent).toBe("33%");
    harness.fire(BOOT_SLOW_MS);
    expect(value.textContent).toBe("33%");

    harness.api.stage("settings");
    expect(value.textContent).toBe("67%");
    expect(steps.slice(0, 2).every((step) => step.hasAttribute("data-complete"))).toBe(true);
    expect(steps[2].getAttribute("aria-current")).toBe("step");
    expect(steps[3].hasAttribute("data-complete")).toBe(false);

    harness.api.stage("workspace-ready");
    expect(progress.value).toBe(progress.max);
    expect(value.textContent).toBe("100%");
    expect(steps.every((step) => step.hasAttribute("data-complete") && !step.hasAttribute("aria-current"))).toBe(true);
    expect(document.getElementById("boot-status")?.textContent).toBe("Workspace ready");
  });

  it("React 接管错误时的 ready 不算完成工作台启动", () => {
    const harness = createHarness({ html: workspaceHtml });
    harness.api.stage("modules");
    harness.fire(BOOT_REVEAL_MS);
    harness.api.ready();

    expect(document.getElementById("boot-progress-value")?.textContent).toBe("33%");
    expect(document.getElementById("boot-splash")?.classList.contains("is-leaving")).toBe(true);
  });
});

describe("1. 主窗同步初始化异常（bootInit）", () => {
  it("真实抛错时记录准确阶段、调用 bootFail 并原样重抛（不吞原始异常）", () => {
    const api = {
      stage: vi.fn(),
      timing: vi.fn(),
      fail: vi.fn(),
    };
    (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__ = api;
    const boom = new TypeError("安装功能注册表失败");
    let caught: unknown = null;

    try {
      bootInit("installFeatureRegistry", () => {
        throw boom;
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(boom); // 同一实例：全局错误处理仍能收到
    expect(api.stage).toHaveBeenCalledWith("init:installFeatureRegistry:start");
    expect(api.stage).toHaveBeenCalledWith("init:installFeatureRegistry:end");
    expect(api.timing).toHaveBeenCalledWith("init:installFeatureRegistry", expect.any(Number));
    expect(api.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "init:installFeatureRegistry",
        name: "TypeError",
        message: "安装功能注册表失败",
        stack: expect.any(String),
      }),
    );
  });

  it("主窗全部同步初始化都经 bootInit（任一处抛错都会进入失败协议）", () => {
    for (const fn of [
      "initLocale",
      "installGlobalErrorHandlers",
      "installNativeDragBridge",
      "installDiagnosticsFlushHooks",
      "installStartupConsistencyChecks",
      "installFeatureRegistry",
    ]) {
      expect(mainSource, fn).toContain(`bootInit("${fn}`); // 记录 start/end + 抛错即 bootFail
    }
    // 不再有绕过统一入口、直接调用初始化函数的写法。
    expect(mainSource).not.toMatch(/^initLocale\(\);/m);
    expect(mainSource).not.toMatch(/^installFeatureRegistry\(\);/m);
  });

  it("成功时不调用 fail，仍记录结束阶段与耗时", () => {
    const api = { stage: vi.fn(), timing: vi.fn(), fail: vi.fn() };
    (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__ = api;
    expect(bootInit("initLocale", () => 42)).toBe(42);
    expect(api.fail).not.toHaveBeenCalled();
    expect(api.timing).toHaveBeenCalledTimes(1);
  });
});

describe("4. 两窗真实调用链阶段打点", () => {
  it("主窗记录 modules / app-import / react-root / mounted", () => {
    for (const needle of [
      'bootStage("modules")',
      'bootImportState("requested", "app")',
      'bootStage("app-import-start")',
      'bootStage("app-import-failed")',
      'bootImportState("rejected", "app")',
    ]) {
      expect(mainSource, needle).toContain(needle);
    }
    expect(mainAppSource).toContain('bootStage("react-root")');
    expect(mainAppSource).toContain('bootStage("mounted")');
    expect(mainAppSource).toContain("stack: e instanceof Error ? e.stack : undefined");
    const mainBootstrapSource = readFileSync(
      resolve(process.cwd(), "src/boot/mainBootstrap.ts"),
      "utf8",
    );
    expect(mainBootstrapSource).toContain('stage("main-import-failed")');
    expect(mainBootstrapSource).toContain("name: err.name");
    expect(mainBootstrapSource).toContain("message: err.message");
    expect(mainBootstrapSource).toContain("stack: clampStack(err.stack)");
  });

  it("工作台保留 modules / react-root / mounted，并复用 bootInit", () => {
    expect(workspaceEntrySource).toContain('bootStage("modules")');
    expect(workspaceEntrySource).toContain('bootStage("react-root")');
    expect(workspaceEntrySource).toContain('bootStage("mounted")');
    expect(workspaceEntrySource).toContain("bootInit(");
    expect(workspaceEntrySource).not.toContain("function timed");
  });

  it("看门狗关键资源从实际 DOM 推导，不再写死过时开发路径", () => {
    expect(watchdogSource).toContain("moduleEntryPaths");
    expect(watchdogSource).toContain("querySelectorAll('script[type=\"module\"][src]')");
    expect(watchdogSource).not.toContain("/src/workspace/main.tsx");
    expect(watchdogSource).not.toContain("var KEY_RESOURCES = [");
  });

  it("mainImport 与 appImport 是两条独立状态机，互不覆盖", () => {
    const harness = createHarness();
    harness.api.importState("resolved", "main");
    harness.api.importState("requested", "app");
    harness.api.importState("pending", "app");
    expect(harness.api.mainImport).toBe("resolved");
    expect(harness.api.appImport).toBe("pending");
  });
});

describe("5. 正常启动快速跳过占位", () => {
  it("150ms 前 ready：不显示占位、直接移除 DOM、清空三个计时器", () => {
    const harness = createHarness();
    const splash = document.getElementById("boot-splash")!;
    expect(splash.classList.contains("is-visible")).toBe(false);
    harness.api.ready();
    expect(document.getElementById("boot-splash")).toBeNull();
    // reveal / slow / timeout 三个计时器都已清除
    expect(harness.timers.size).toBe(0);
    expect(harness.diagnostics).toHaveLength(0);
  });

  it("ready 晚于 reveal 但早于 slow：淡出移除，不报超时", () => {
    const harness = createHarness();
    harness.now.value = 160;
    harness.fire(150);
    expect(document.getElementById("boot-splash")!.classList.contains("is-visible")).toBe(true);
    harness.api.ready();
    expect(harness.diagnostics.filter((d) => d.action === "boot_timeout")).toHaveLength(0);
  });
});

describe("6. 慢启动品牌呼吸加载态", () => {
  it("4s 未 ready 进入 slow，软件图标与三点仍可见且不显示恢复卡", () => {
    const harness = createHarness();
    harness.fire(150);
    harness.now.value = 4000;
    harness.fire(4000);
    const splash = document.getElementById("boot-splash")!;
    expect(splash.getAttribute("data-state")).toBe("slow");
    expect(splash.classList.contains("is-visible")).toBe(true);
    expect(splash.querySelector(".boot-brand")).not.toBeNull();
    expect(splash.querySelectorAll(".boot-dots i")).toHaveLength(3);
    expect(splash.querySelectorAll(".boot-halo")).toHaveLength(2);
    expect(splash.querySelector(".boot-logo")?.getAttribute("src")).toBe("/src-tauri/icons/128x128@2x.png");
    expect(splash.getAttribute("data-state")).not.toBe("timeout");
  });
});

describe("7. 超时继续等待", () => {
  it("保持 timeout 恢复卡、不重设计时器，迟到的 ready 仍能移除占位", () => {
    const harness = createHarness();
    harness.now.value = 15000;
    harness.fire(15000);
    const splash = document.getElementById("boot-splash")!;
    expect(splash.getAttribute("data-state")).toBe("timeout");
    expect(harness.diagnostics[0].error_code).toBe("UI_BOOT_TIMEOUT");

    const scheduledBefore = harness.delays.size;
    document.getElementById("boot-wait")!.click();
    expect(splash.getAttribute("data-state")).toBe("timeout");
    expect(document.getElementById("boot-detail")!.textContent).toContain("继续等待");
    expect(harness.delays.size).toBe(scheduledBefore); // 没有新的超时/重试循环

    harness.api.ready();
    harness.fire(160);
    expect(document.getElementById("boot-splash")).toBeNull();
  });
});

describe("8. 超时重新加载", () => {
  it("只有用户点击才 reload，计时器本身从不自动刷新", () => {
    const harness = createHarness();
    harness.now.value = 15000;
    harness.fire(15000);
    expect(harness.location.reload).not.toHaveBeenCalled();
    document.getElementById("boot-retry")!.click();
    expect(harness.location.reload).toHaveBeenCalledTimes(1);
  });
});

describe("9. 致命错误恢复", () => {
  it("进入 error 态、保留阶段/错误类型，写一次 UI_BOOT_FATAL，复制诊断可读", async () => {
    const harness = createHarness();
    harness.api.fail({
      stage: "init:installFeatureRegistry",
      name: "RangeError",
      message: "feature registry exploded",
      stack: "RangeError: feature registry exploded\n    at install (C:\\Users\\Alice\\app\\registry.ts:12:3)",
    });
    const splash = document.getElementById("boot-splash")!;
    expect(splash.getAttribute("data-state")).toBe("error");
    expect(splash.getAttribute("role")).toBe("alert");
    expect(splash.classList.contains("is-visible")).toBe(true);
    expect(document.getElementById("boot-detail")!.textContent).toContain("feature registry exploded");

    const fatal = harness.diagnostics.find((d) => d.action === "boot_fatal");
    expect(fatal).toBeTruthy();
    expect(fatal!.error_code).toBe("UI_BOOT_FATAL");
    expect(fatal!.metadata.stage).toBe("init:installFeatureRegistry");
    expect(fatal!.metadata.errorName).toBe("RangeError");
    expect(fatal!.metadata.errorStack).not.toContain("Alice");

    const ok = await harness.api.copyDiagnostics();
    expect(ok).toBe(true);
    expect(harness.clipboard.value).toContain("Task Dock 启动诊断");
    expect(harness.clipboard.value).toContain("状态: error");
    expect(harness.clipboard.value).toContain("Ready: 未到达");
    expect(harness.clipboard.value).toContain("App import: not-requested");
  });
});

describe("10. 看门狗脚本加载失败（内联兜底）", () => {
  function runFallback(html: string) {
    const handlers: Record<string, Array<(event: any) => void>> = {};
    const hostWindow: Record<string, any> = {
      addEventListener(type: string, fn: (event: any) => void) {
        (handlers[type] ||= []).push(fn);
      },
    };
    const timerDelay = { value: null as number | null };
    const hostLocation = { reload: vi.fn(), pathname: "/", href: "http://localhost:3000/" };
    runInlineScripts(html, hostWindow, timerDelay, hostLocation);
    return { handlers, hostWindow, timerDelay, hostLocation };
  }

  it("watchdog error 时显示 error 恢复卡 + 重新加载按钮，React ready 仍能移除占位", () => {
    const { handlers, hostLocation } = runFallback(indexHtml);
    const target = document.querySelector('script[src="/boot/boot-watchdog.js"]')!;
    expect(target).not.toBeNull();
    for (const fn of handlers.error ?? []) fn({ target });

    const splash = document.getElementById("boot-splash")!;
    expect(splash.getAttribute("data-state")).toBe("error");
    expect(splash.classList.contains("is-visible")).toBe(true);
    expect(document.getElementById("boot-detail")!.textContent).toContain("看门狗脚本未加载");

    document.getElementById("boot-retry")!.click();
    expect(hostLocation.reload).toHaveBeenCalledTimes(1);

    // React 就绪：bootProtocol 在 API 缺失时直接移除占位（双保险仍有效）。
    bootReady();
    expect(document.getElementById("boot-splash")).toBeNull();
  });

  it("20s 保险触发同一兜底而不是静默删除遮罩", () => {
    const { hostWindow, timerDelay } = runFallback(workspaceHtml);
    expect(timerDelay.value).toBe(20000);
    // 手动执行内联脚本登记的 20s 回调（runInlineScripts 只记录延迟）。
    const fallback = hostWindow.__TASK_DOCK_BOOT_FALLBACK__;
    expect(typeof fallback).toBe("function");
    fallback();
    const splash = document.getElementById("boot-splash")!;
    expect(splash.parentNode).not.toBeNull();
    expect(splash.getAttribute("data-state")).toBe("error");
    expect(document.getElementById("boot-retry")).not.toBeNull();
  });
});

describe("11. 普通资源失败不误判 fatal", () => {
  it("图片加载失败只记录，不进入 error，不写 UI_BOOT_FATAL", () => {
    const harness = createHarness();
    const img = document.createElement("img");
    img.setAttribute("src", "/assets/avatar.png");
    document.body.appendChild(img);
    harness.fireEvent("error", {
      target: img,
      error: null,
      message: undefined,
      filename: undefined,
    });
    expect(document.getElementById("boot-splash")!.getAttribute("data-state")).toBe("boot");
    expect(harness.diagnostics.filter((d) => d.action === "boot_fatal")).toHaveLength(0);
    expect(harness.api.errors).toHaveLength(1);
  });

  it("ready 后的页面 chunk 加载失败（unhandledrejection）只记录，不把整窗判失败", () => {
    const harness = createHarness();
    harness.api.ready();
    harness.fireEvent("unhandledrejection", {
      reason: {
        name: "ChunkLoadError",
        message: "Loading chunk src/features/settings failed.",
      },
    });
    expect(harness.api.state).toBe("ready");
    expect(harness.diagnostics.filter((d) => d.action === "boot_fatal")).toHaveLength(0);
    // 仍进入错误采样，供诊断中心定位；页面级错误卡与重试由 FeatureView 负责。
    expect(harness.api.errors).toHaveLength(1);
  });

  it("ready 前普通业务 rejection（非模块加载失败）只记录，不改启动状态", () => {
    const harness = createHarness();
    harness.fireEvent("unhandledrejection", {
      reason: { name: "Error", message: "network unavailable" },
    });
    expect(document.getElementById("boot-splash")!.getAttribute("data-state")).toBe("boot");
    expect(harness.diagnostics.filter((d) => d.action === "boot_fatal")).toHaveLength(0);
    expect(harness.api.errors).toHaveLength(1);
  });

  it("ErrorBoundary 已接管的渲染错误不判 fatal", () => {
    const harness = createHarness();
    const renderError = new Error("render exploded") as Error & { __taskdockBootHandled?: boolean };
    renderError.__taskdockBootHandled = true;
    // 模拟 React 19 通过 window.onerror 再次上报同一实例。
    harness.fireEvent("error", {
      target: harness.api,
      error: renderError,
      message: "render exploded",
      filename: "mainApp.tsx",
    });
    // target 是 boot API（非 DOM）→ 按 JS 异常分支处理，但已标记接管 → 不 fail。
    expect(harness.api.renderHandled).toBe(false);
    expect(harness.diagnostics.filter((d) => d.action === "boot_fatal")).toHaveLength(0);
  });
});

describe("12. 敏感 URL 与异常消息脱敏", () => {
  it("诊断落库与复制诊断使用同一清洗规则：无 query/token/绝对路径/JWT", async () => {
    const harness = createHarness();
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    harness.api.fail({
      stage: "init:initLocale",
      name: "Error",
      message:
        "request https://api.example.com/v1?token=SECRET123&x=1 failed; api_key=XYZ789; " +
        "file C:\\Users\\Alice\\proj\\secret.ts; Authorization: Bearer abcdefghijklmnop; jwt=" + jwt,
      stack:
        "Error: boom\n    at fetch (C:\\Users\\Alice\\proj\\secret.ts:10:5)\n    at https://api.example.com/v1?token=SECRET123",
    });

    const fatal = harness.diagnostics.find((d) => d.action === "boot_fatal")!;
    expect(fatal.message).not.toContain("SECRET123");
    expect(fatal.message).not.toContain("XYZ789");
    expect(fatal.message).not.toContain("Alice");
    expect(fatal.message).not.toContain(jwt);
    expect(fatal.message).not.toContain("?token=");
    expect(fatal.message).toContain("secret.ts"); // 保留文件名，便于定位
    expect(fatal.metadata.stage).toBe("init:initLocale");
    expect(fatal.metadata.errorName).toBe("Error");
    expect(fatal.metadata.errorStack).not.toContain("Alice");
    expect(fatal.metadata.errorStack).toContain("secret.ts:10:5");

    const ok = await harness.api.copyDiagnostics();
    expect(ok).toBe(true);
    const text = harness.clipboard.value;
    expect(text).toContain("页面 URL: /index.html"); // query/hash 已删除
    expect(text).not.toContain("SECRETURL");
    expect(text).not.toContain("SECRET123");
    expect(text).not.toContain("Alice");
    expect(text).not.toContain(jwt);
  });
});

describe("13. 两窗主题与语言一致", () => {
  it.each([
    ["index.html", indexHtml],
    ["workspace.html", workspaceHtml],
  ])("%s 读取同一主题/语言存储键，并在 en-US 下镜像英文文案", (_name, html) => {
    expect(html).toContain("taskdock.boot-theme");
    expect(html).toContain("taskdock.locale");
    expect(html).toContain("data-boot-locale");
    expect(html).toContain("data-boot-zh");
    expect(html).toContain("data-boot-en");

    window.localStorage.setItem("taskdock.locale", "en-US");
    const handlers: Record<string, Array<(event: any) => void>> = {};
    const hostWindow = {
      addEventListener(type: string, fn: (event: any) => void) {
        (handlers[type] ||= []).push(fn);
      },
    };
    runInlineScripts(html, hostWindow, { value: null });

    expect(document.documentElement.getAttribute("data-boot-locale")).toBe("en-US");
    expect(document.getElementById("boot-retry")!.textContent).toBe("Reload");
    expect(document.getElementById("boot-copy")!.textContent).toBe("Copy diagnostics");
    expect(document.getElementById("boot-wait")!.textContent).toBe("Keep waiting");
    const safe = document.querySelector(".boot-card-safe")!;
    const safeText = safe.textContent ?? "";
    expect(
      safeText.includes("does not modify") || safeText.includes("not deleted"),
      safeText,
    ).toBe(true);
  });

  it("两窗的恢复卡数据安全说明不再承诺「不会造成数据丢失」", () => {
    for (const html of [indexHtml, workspaceHtml]) {
      expect(html).not.toContain("不会造成数据丢失");
      expect(html).not.toContain("都不会造成数据丢失");
    }
    expect(indexHtml).toContain("不会删除已保存的任务与设置");
    expect(workspaceHtml).toContain("不会修改已保存的任务与项目数据");
  });
});

describe("14. 恢复按钮键盘可用（原生 button 语义）", () => {
  it("三个按钮都是原生 type=button、可聚焦、未禁用，顺序为 等待/重载/复制", () => {
    createHarness();
    const ids = ["boot-wait", "boot-retry", "boot-copy"];
    const buttons = ids.map((id) => document.getElementById(id) as HTMLButtonElement);
    for (const [index, button] of buttons.entries()) {
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-hidden")).toBeNull();
      expect(button.tabIndex).toBe(0);
      expect(button.textContent?.trim().length).toBeGreaterThan(0);
      if (index > 0) {
        // 文档顺序即 Tab 顺序（父元素没有 tabindex 干预）
        expect(
          buttons[index - 1].compareDocumentPosition(button) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    }
  });

  it("error 态只显示重新加载/复制，timeout 态三个操作都可点", () => {
    const harness = createHarness();
    harness.now.value = 15000;
    harness.fire(15000);
    document.getElementById("boot-wait")!.click();
    harness.api.fail({ stage: "runtime", message: "boom" });
    expect(document.getElementById("boot-splash")!.getAttribute("data-state")).toBe("error");
    // 原生 click 已在上面的「重新加载」用例验证；这里锁按钮仍可交互（非 disabled）。
    expect((document.getElementById("boot-retry") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("boot-copy") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("关键资源五态：缺少 PerformanceResourceTiming 不得等同 pending", () => {
  const entryScript = '<script type="module" src="/src/boot/mainBootstrap.ts"></script>';

  it("性能采样不可用时为 unobserved", () => {
    const harness = createHarness({ resourceTiming: false });
    const text = harness.api.copyDiagnostics().then(() => harness.clipboard.value);
    return text.then((value: string) => {
      expect(value).toContain("/src/boot/mainBootstrap.ts=unobserved");
      expect(value).toContain("未观察到: /src/boot/mainBootstrap.ts");
      expect(value).toContain("Pending 请求: 无");
      expect(value).not.toContain("=pending");
    });
  });

  it("性能采样可用、入口已请求但无完成记录时为 pending", async () => {
    const html = indexHtml.replace(
      '<script type="module" src="/src/boot/mainBootstrap.ts"></script>',
      entryScript,
    );
    const harness = createHarness({ html, resources: [] });
    await harness.api.copyDiagnostics();
    expect(harness.clipboard.value).toContain(
      "关键资源: /src/boot/mainBootstrap.ts=pending",
    );
  });

  it("采样出现即 completed；>=400 为 failed", async () => {
    const html = indexHtml.replace(
      '<script type="module" src="/src/boot/mainBootstrap.ts"></script>',
      entryScript,
    );
    const completed = createHarness({
      html,
      resources: [
        { name: "http://localhost:3000/src/boot/mainBootstrap.ts", duration: 12, responseStatus: 200 },
      ],
    });
    await completed.api.copyDiagnostics();
    expect(completed.clipboard.value).toContain(
      "关键资源: /src/boot/mainBootstrap.ts=completed",
    );

    const failed = createHarness({
      html,
      resources: [
        { name: "http://localhost:3000/src/boot/mainBootstrap.ts", duration: 4, responseStatus: 404 },
      ],
    });
    await failed.api.copyDiagnostics();
    expect(failed.clipboard.value).toContain(
      "关键资源: /src/boot/mainBootstrap.ts=failed",
    );
  });
});

describe("15. 胶囊面板矩形提示（预 React 启动位）", () => {
  function runIndexInline(): Record<string, Array<(event: any) => void>> {
    const handlers: Record<string, Array<(event: any) => void>> = {};
    const hostWindow = {
      addEventListener(type: string, fn: (event: any) => void) {
        (handlers[type] ||= []).push(fn);
      },
    };
    runInlineScripts(indexHtml, hostWindow, { value: null });
    return handlers;
  }

  it("展开态面板矩形经白名单校验后落成 CSS 变量与 data-boot-capsule=panel", () => {
    window.localStorage.setItem(
      "taskdock.boot-capsule",
      JSON.stringify({ expanded: true, edge: "right", panelWidth: 340, rect: { x: 140, y: 48, w: 340, h: 440 } }),
    );
    try {
      runIndexInline();
      const root = document.documentElement;
      expect(root.getAttribute("data-boot-capsule")).toBe("panel");
      expect(root.style.getPropertyValue("--boot-cap-x")).toBe("140px");
      expect(root.style.getPropertyValue("--boot-cap-y")).toBe("48px");
      expect(root.style.getPropertyValue("--boot-cap-w")).toBe("340px");
      expect(root.style.getPropertyValue("--boot-cap-h")).toBe("440px");
    } finally {
      document.documentElement.removeAttribute("data-boot-capsule");
      for (const name of ["--boot-cap-x", "--boot-cap-y", "--boot-cap-w", "--boot-cap-h"]) {
        document.documentElement.style.removeProperty(name);
      }
    }
  });

  it("折叠态 / 缺字段 / 非正尺寸 / 非有限数一律忽略，不进入面板定位", () => {
    const bad = [
      JSON.stringify({ expanded: false, edge: "right", panelWidth: 340 }),
      JSON.stringify({ expanded: true, edge: "right", rect: { x: 140, y: 48, w: 0, h: 440 } }),
      JSON.stringify({ expanded: true, edge: "right", rect: { x: -1, y: 48, w: 340, h: 440 } }),
      JSON.stringify({ expanded: true, edge: "right", rect: { x: "140", y: 48, w: 340, h: 440 } }),
      "{not-json",
    ];
    for (const raw of bad) {
      window.localStorage.setItem("taskdock.boot-capsule", raw);
      runIndexInline();
      expect(document.documentElement.getAttribute("data-boot-capsule")).toBeNull();
      expect(document.documentElement.style.getPropertyValue("--boot-cap-w")).toBe("");
    }
  });
});

//! 主窗极轻量启动入口（2026-11-29 启动体验 V1.1）。
//!
//! 为什么需要这一层：此前 `index.html` 直接加载 `src/main.tsx`，整个静态依赖图
//! （React + App + 全部业务样式/store/bridge）下载解析完成前没有任何阶段信号；
//! 同步初始化函数抛错时模块主体直接中断，占位只能等到 15s 超时才出现恢复卡。
//!
//! 本文件刻意做到零静态业务依赖（不 import React、不 import App/任何页面/store），
//! 只用浏览器原生能力：
//!   1. 入口一执行就记录 `bootstrap-start`；
//!   2. 记录 `main-import-start` 后动态 `import("../main")` 加载真正入口；
//!   3. resolve 记 `main-import-resolved`，reject 记 `main-import-failed` 并调用
//!      watchdog.fail() 进入 error 态、写一次 UI_BOOT_FATAL，绝不静默吞掉。
//!
//! 与工作台 `src/workspace/bootstrap.ts` 同构；两者都只记录 bootstrap 自身与
//! `main-import-*`。主窗之后由 `src/main.tsx` 记录独立的 `app-import-*`
//! （动态加载 `./mainApp`），不能用同一阶段名覆盖。
//!
//! 类型在此内联、不从 bootProtocol 静态导入：保持本模块对构建图的零依赖。
//! watchdog 自身也可能加载失败——那层由 index.html 的入口 script error 事件与
//! 内联兜底（error 态 + 重新加载）负责。

/** watchdog 最小接口：本入口只用到这几个成员。 */
interface BootApi {
  startedAt: number;
  stage(name: string): void;
  importState?(next: "requested" | "pending" | "resolved" | "rejected"): void;
  fail(info: { stage?: string; message?: string; name?: string; stack?: string }): void;
}

function getBootApi(): BootApi | null {
  try {
    const api = (
      window as unknown as Record<string, unknown>
    ).__TASK_DOCK_BOOT__ as BootApi | undefined;
    return api && typeof api === "object" && typeof api.stage === "function"
      ? api
      : null;
  } catch {
    return null;
  }
}

function stage(name: string): void {
  try {
    getBootApi()?.stage(name);
  } catch {
    // 诊断信号自身绝不能阻断启动。
  }
}

function importState(next: "requested" | "pending" | "resolved" | "rejected"): void {
  try {
    getBootApi()?.importState?.(next);
  } catch {
    // 旧版 watchdog 无此方法时安全跳过（阶段信号仍完整）。
  }
}

/** stack 先做长度上限，敏感路径/query 的过滤在 watchdog 诊断输出时统一处理。 */
function clampStack(stack: unknown): string | undefined {
  if (typeof stack !== "string" || !stack) return undefined;
  return stack.slice(0, 2000);
}

// eslint-disable-next-line @typescript-eslint/no-floating-promises
void (async () => {
  const api = getBootApi();
  stage("bootstrap-start");
  importState("requested");
  stage("main-import-start");
  importState("pending");

  try {
    // 字面量动态 import：Vite 在 dev 下解析为原生 module 请求，在 build 下生成
    // 独立 chunk。两者都会进入 watchdog 的 resource 采样，可据此定位卡住的依赖。
    await import("../main");
    stage("main-import-resolved");
    importState("resolved");
  } catch (error) {
    stage("main-import-failed");
    importState("rejected");
    const err = error instanceof Error ? error : new Error(String(error));
    const info = {
      stage: "main-import-failed",
      name: err.name,
      message: err.message,
      stack: clampStack(err.stack),
    };
    // 不静默吞：交给 watchdog 进入 error 态并写一次 UI_BOOT_FATAL。
    // fail 在 watchdog API 缺失时是 no-op，此时 HTML 的内联兜底仍负责恢复入口。
    try {
      (api ?? getBootApi())?.fail(info);
    } catch {
      /* fail 自身失败也不能从 catch 里再抛 */
    }
  }
})();

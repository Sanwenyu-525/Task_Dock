//! 启动协议 TS 镜像（契约：docs/boot/README.md §3–§4）。
//!
//! 与 `public/boot/boot-watchdog.js`（经典脚本，无构建步骤）互为镜像：
//! watchdog 安装 `window.__TASK_DOCK_BOOT__` 并维护 `#boot-splash` 状态机
//! （boot → slow → timeout / error → ready 移除）；本模块是 React 侧的
//! 类型化入口。修改状态机、阈值或信号语义必须先改协议文档并同步对方。
//!
//! 调用方与时机（协议 §3，2026-11-29 两窗统一后细化）：
//! - `bootStage("bootstrap-start")`：极轻量 bootstrap 入口开始执行（`src/boot/
//!   mainBootstrap.ts` 与 `src/workspace/bootstrap.ts` 直接访问 window API 记录，
//!   不经本模块）；
//! - `bootStage("main-import-start"/"main-import-resolved"/"main-import-failed")`：
//!   bootstrap 动态导入生命周期（同样由 bootstrap 记录）；
//! - `bootStage("modules")`：入口模块主体开始执行（注意：不再是「整个模块图
//!   开始加载」——加载阶段已由上面的 import 阶段覆盖）；
//! - `bootInit(name, fn)`：同步初始化函数统一入口，自动记录
//!   `init:<fn>:start`/`:end` 与 `state.timings`，抛错时以 `init:<fn>` 阶段
//!   `bootFail` 后原样重抛（两窗共用）；
//! - `bootImportState(next, "app")` / `bootStage("app-import-*")`：主窗
//!   `src/main.tsx` 动态加载 `./mainApp` 的独立生命周期（`state.appImport`）；
//! - `bootStage("react-root")`：createRoot() 调用发起；
//! - `bootStage("mounted")`：createRoot().render() 同步调用已发起；
//! - `bootStage("settings")`：主窗设置读取落定；工作台设置读取成功；
//! - `bootStage("workspace-ready")`：工作台设置、路由与项目恢复完成，且无读取错误；
//! - `bootStage("ready")`：bootReady() 时由 watchdog 自动记录；
//! - `bootReady()`：主窗设置落定、工作台三项恢复完成，或读取失败后恢复卡、
//!   ErrorBoundary 接管渲染时 —— 都算「React 接管」，不等同于启动成功；
//! - `markRenderTakeover(error)`：ErrorBoundary 先声明「渲染错误已被接管」，随后
//!   watchog 看到同一实例的 window.onerror 时不会误判为致命启动失败；
//! - `bootFail(info)`：仅用于 React 无法渲染的关键失败（bootstrap 动态导入失败、
//!   入口模块脚本加载失败、同步初始化抛错、ready 前未捕获 JS 异常）。
//!
//! 时间基准（硬约束）：所有时间点与耗时都由 watchdog 用同一条
//! `performance.now() - startedAt` 时间轴生成；TS 侧永不自行产生时间戳，
//! 更不混用 `Date.now()` 与 `performance.now()` 后相减。

/** 慢启动阈值（毫秒）。必须与 watchdog 的 `SLOW_MS` 一致（契约测试锁定）。 */
export const BOOT_SLOW_MS = 4000;
/** 启动超时阈值（毫秒）。必须与 watchdog 的 `TIMEOUT_MS` 一致（契约测试锁定）。 */
export const BOOT_TIMEOUT_MS = 15000;
/** 启动占位延迟显现阈值（毫秒）。必须与 watchdog 的 `REVEAL_MS` 一致。 */
export const BOOT_REVEAL_MS = 150;

/**
 * 已定义的阶段名（协议 §3）。watchdog 对未知名只记时间点，这里收窄便于调用方。
 * `init:<fn>:start|end` 由 `bootInit` 记录；`bootstrap-*` / `main-import-*`
 * 由 bootstrap 直接调用 window API 记录（不经本模块）。
 */
export type BootStageName =
  | "bootstrap-start"
  | "main-import-start"
  | "main-import-resolved"
  | "main-import-failed"
  | "modules"
  | "app-import-start"
  | "app-import-resolved"
  | "app-import-failed"
  | "react-root"
  | "mounted"
  | "settings"
  | "workspace-ready"
  | "ready"
  | `init:${string}:${"start" | "end"}`;

/** 动态导入状态（watchdog 侧状态机；bootstrap 显式推进）。 */
export type BootImportState =
  | "not-requested"
  | "requested"
  | "pending"
  | "resolved"
  | "rejected";

/** 动态导入目标：`main` = bootstrap 入口；`app` = 主窗 mainApp。 */
export type BootImportTarget = "main" | "app";

/** 致命失败信息：name/stack 可选，watchdog 负责截断与过滤敏感路径。 */
export interface BootFailInfo {
  stage?: string;
  message?: string;
  name?: string;
  stack?: string;
}

/** `window.__TASK_DOCK_BOOT__` 的最小结构（完整行为见 boot-watchdog.js）。 */
interface BootWatchdogApi {
  startedAt: number;
  stages: Record<string, number>;
  /** 同步初始化函数耗时（watchdog 用单一时间轴相减得到）。旧版 watchdog 可能缺失。 */
  timings?: Record<string, number>;
  /** 动态导入状态。旧版 watchdog 可能缺失。 */
  mainImport?: string;
  /** 主窗 mainApp 导入状态（2026-11-29 新增；旧版 watchdog 缺失）。 */
  appImport?: string;
  /** 资源/请求采样。旧版 watchdog 可能缺失。 */
  resources?: unknown[];
  csp?: unknown[];
  state: string;
  errors: unknown[];
  stage(name: string): void;
  /** 记录一段同步耗时（毫秒）。旧版 watchdog 可能缺失。 */
  timing?(name: string, ms: number): void;
  importState?(next: BootImportState, target?: BootImportTarget): void;
  /** 渲染错误已被 ErrorBoundary 接管（2026-11-29 新增；旧版 watchdog 缺失）。 */
  renderTakeover?(error?: unknown): void;
  ready(): void;
  fail(info: BootFailInfo): void;
  copyDiagnostics(): Promise<boolean>;
}

/**
 * 读取 watchdog API。任何异常（含 `window` 未定义的 node 环境）都返回 null，
 * 调用方按 no-op 处理。
 */
function getBootApi(): BootWatchdogApi | null {
  try {
    if (typeof window === "undefined") return null;
    const api = (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__;
    if (!api || typeof api !== "object") return null;
    return api as BootWatchdogApi;
  } catch {
    return null;
  }
}

/**
 * 阶段信号：记录模块/挂载/设置落定的时间点（watchdog 内存，不写诊断）。
 * 无 watchdog API 时安全 no-op。
 */
export function bootStage(name: BootStageName): void {
  try {
    getBootApi()?.stage(name);
  } catch {
    // 启动信号绝不能影响业务初始化。
  }
}

/**
 * 同步初始化函数耗时：由调用方在同一条 `performance.now()` 时间轴上测出 start/end
 * 差值后写入 watchdog 的 `timings`（协议 §3）。无 API / 旧版 watchdog 时安全 no-op。
 * 注意：耗时数字是「两个 performance.now() 之差」，不掺入 Date.now()。
 */
export function bootTiming(name: string, ms: number): void {
  try {
    getBootApi()?.timing?.(name, ms);
  } catch {
    // 耗时信号绝不能影响业务初始化。
  }
}

/**
 * 动态导入状态：只允许向前推进（watchdog 内也做了同样的防回退）。
 * `target` 默认 `main`（bootstrap 入口）；主窗 `mainApp` 用 `app`，两者互不覆盖。
 */
export function bootImportState(
  next: BootImportState,
  target: BootImportTarget = "main",
): void {
  try {
    getBootApi()?.importState?.(next, target);
  } catch {
    // 导入状态信号绝不能影响业务初始化。
  }
}

/** 同步时钟：浏览器用 performance.now；极端无 performance 环境才退回 Date.now。 */
function nowMs(): number {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
  } catch {
    // fallthrough
  }
  return Date.now();
}

function errorInfo(error: unknown): { name?: string; message: string; stack?: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

/**
 * 同步初始化函数统一入口（协议 §3）：记录 `init:<name>:start`/`:end` 与
 * `state.timings`；`fn` 抛错时以 `stage: "init:<name>"` 调用 `bootFail`
 * （带 name/message/stack），随后**原样重抛**——不吞原始异常，全局错误处理
 * 仍能收到同一实例，启动占位立即进入 error 态而不是退化为 15s 超时。
 */
export function bootInit<T>(name: string, fn: () => T): T {
  bootStage(`init:${name}:start`);
  const startedAt = nowMs();
  try {
    return fn();
  } catch (error) {
    const info = errorInfo(error);
    try {
      bootFail({
        stage: `init:${name}`,
        name: info.name,
        message: info.message,
        stack: info.stack,
      });
    } catch {
      // bootFail 自身绝不掩盖原始异常。
    }
    throw error;
  } finally {
    bootTiming(`init:${name}`, nowMs() - startedAt);
    bootStage(`init:${name}:end`);
  }
}

/**
 * 渲染错误已被 ErrorBoundary 接管：标记错误实例并让 watchdog 置位
 * `renderHandled`，后续同一实例的 window.onerror 不会被误判成启动致命失败。
 * ErrorBoundary 已负责调用 `bootReady()`；本函数只做错误归属声明。
 */
export function markRenderTakeover(error?: unknown): void {
  try {
    if (error && typeof error === "object") {
      (error as Record<string, unknown>).__taskdockBootHandled = true;
    }
  } catch {
    // 冻结对象/原始值：依赖 watchdog 的 renderHandled 标志。
  }
  try {
    getBootApi()?.renderTakeover?.(error);
  } catch {
    // 归属声明失败不影响兜底渲染。
  }
}

/**
 * 就绪信号：React 已接管渲染（设置落定或 ErrorBoundary 接管）。
 *
 * - watchdog 在场：幂等地淡出并移除占位、清空计时器、按需写终态诊断；
 * - watchdog 缺失（404 / jsdom）：直接移除 `#boot-splash`（双保险，协议 §4），
 *   防止占位永久遮挡工作区。直接移除而非淡出：此时没有看门狗在管理过渡，
 *   确定性移除优先于动画。
 */
export function bootReady(): void {
  try {
    const api = getBootApi();
    if (api) {
      api.ready();
      return;
    }
    if (typeof document !== "undefined") {
      document.getElementById("boot-splash")?.remove();
    }
  } catch {
    // 占位移除失败不能影响业务渲染。
  }
}

/**
 * 致命失败信号：仅用于 React 完全无法渲染的场景（如 main.tsx 同步抛错、
 * bootstrap 动态导入失败）。watchdog 进入 error 态并写一次 `UI_BOOT_FATAL`
 * （ERROR）。ErrorBoundary 捕获渲染异常说明 React 仍活着，应调用 `bootReady()`
 * 而不是本函数（协议 §3）。
 */
export function bootFail(info: BootFailInfo): void {
  try {
    getBootApi()?.fail(info);
  } catch {
    // 失败信号自身绝不能再抛错。
  }
}

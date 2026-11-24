import "../styles.css";
import "../styles-themes.css";
import "../styles-flat.css";
import "../styles-tokens.css";
import "../styles-ui.css";
// 资源管理页专属样式（2026-11-14 CSS 拆分后唯一入口）：工作台窗口同样承载
// 资源管理页，缺失会导致该页在 workspace 窗口整页无样式（真机验收实测）。
import "../styles-resource.css";
import "./workspace.css";
import "../workbench/workbench.css";
import "../components/global-search/global-search.css";
import "../styles-components.css";
// 页面级适配层在页面 CSS 之后加载：统一工作区分栏、筛选栏、设置卡面。
import "../styles-pages.css";
// 全局拖拽条（分栏 / 分隔条）唯一视觉层，与主窗共用同一份口径。
import "../styles-resizer.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import ErrorBoundary from "../components/ErrorBoundary";
import { bootFail, bootStage, bootTiming } from "../boot/bootProtocol";
import { initLocale } from "../i18n";
import { setWindowHostRole } from "../lib/windowHost";
import { installFeatureRegistry } from "../lib/featureRegistry";
import { installNativeDragBridge } from "../lib/dragCursorSession";
import { initWorkbenchWindowFrame } from "../workbench/windowFrame";
import WorkspaceApp from "./WorkspaceApp";
import { ensureAgentOperationSync } from "../store/useAgentOperationsStore";
import { ensureAgentOperationBusinessRefresh } from "../lib/agentOperationRefresh";

// 本模块由 bootstrap.ts 动态 import：走到这里说明整个静态依赖图已下载+解析完成，
// 模块主体开始执行。modules 阶段因此改为「主体执行」语义，不再是「加载开始」——
// 加载阶段的细分（请求卡住/失败/CSP）由 bootstrap 阶段 + watchdog 资源采样覆盖。
bootStage("modules");

/**
 * 同步初始化函数计时：在同一条 performance.now() 时间轴上取 start/end，
 * 分别写 `init:<name>:start` / `init:<name>:end` 阶段与 `init:<name>` 耗时。
 * 函数抛错时仍记录 end 阶段（finally），让「卡在哪个函数」可被诊断。
 */
function timed<T>(name: string, fn: () => T): T {
  bootStage(`init:${name}:start`);
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    bootTiming(`init:${name}`, performance.now() - t0);
    bootStage(`init:${name}:end`);
  }
}

// 宿主角色必须在挂载前确定：业务页面（useFullViewVisible 等）据此判断自己
// 运行在唯一大型工作台，而不是主窗口的贴边/胶囊状态机里。
timed("setWindowHostRole", () => setWindowHostRole("workbench"));
// 工作台是功能最多的窗口：注册表只登记元数据，页面代码在首次进入时才下载。
timed("installFeatureRegistry", () => installFeatureRegistry());
// 顶栏 `data-tauri-drag-region="deep"` 的拖拽光标会话需要原生相位：Rust
// `drag_watch` 在 WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE 时向本窗口发 `window-drag`，
// 松手即撤 grabbing（系统模态移动循环期间 WebView2 收不到 pointerup）。
timed("installNativeDragBridge", () => installNativeDragBridge());
// 主题首帧提示（与主窗口同一 localStorage 键）：设置尚未从 SQLite 读取前，
// 先用上次解析结果避免深色 html 默认值闪一下。
timed("initLocale", () => {
  try {
    const hint = JSON.parse(
      localStorage.getItem("taskdock.boot-theme") ?? "null",
    ) as { theme?: string; preset?: string } | null;
    if (hint?.theme) document.documentElement.dataset.theme = hint.theme;
    if (hint?.preset) document.documentElement.dataset.preset = hint.preset;
  } catch {
    // 提示损坏/存储被拒：保持 index.html 默认值，设置加载后会覆盖。
  }
  initLocale();
});

// Agent 操作可视化：每个窗口各一条事件监听 + 一个可见期同步器。
// 工作台承载规划/任务等完整页面，缺了这层就会出现「主窗有徽标、工作台没有」。
timed("agentOperationSync", () => {
  ensureAgentOperationSync();
  ensureAgentOperationBusinessRefresh();
});

// 窗口级圆角/边框：CSS 弧与 Win32 区域同源（读当前预设的 --radius-window
// 下发给 Rust），并同步最大化状态。首帧前注册，启动门与外壳共用同一规则。
const stopWindowFrame = timed("initWorkbenchWindowFrame", () =>
  initWorkbenchWindowFrame(),
);
window.addEventListener("pagehide", stopWindowFrame, { once: true });

// react-root：createRoot 调用前打点，便于区分「模块主体慢」还是「React 挂载慢」。
bootStage("react-root");
try {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary scope="统一工作台">
        <WorkspaceApp />
      </ErrorBoundary>
    </StrictMode>,
  );
} catch (e) {
  // createRoot/render 同步抛错：React 无法接管，按协议 §3 通知看门狗进入 error 态
  // （写一次 UI_BOOT_FATAL），随后原样抛出交给全局错误处理，不吞异常。
  bootFail({
    stage: "mounted",
    message: e instanceof Error ? e.message : String(e),
    name: e instanceof Error ? e.name : undefined,
    stack: e instanceof Error ? e.stack?.slice(0, 2000) : undefined,
  });
  throw e;
}
bootStage("mounted");

import "../styles.css";
import "../windowControlStyles";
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
import { bootFail, bootInit, bootStage } from "../boot/bootProtocol";
import { initLocale } from "../i18n";
import { installGlobalErrorHandlers } from "../lib/globalErrors";
import { installDiagnosticsFlushHooks } from "../lib/diagnostics";
import { setWindowHostRole } from "../lib/windowHost";
import { installFeatureRegistry } from "../lib/featureRegistry";
import { installNativeDragBridge } from "../lib/dragCursorSession";
import { initWorkbenchWindowFrame } from "../workbench/windowFrame";
import {
  applySeeThroughToDocument,
  readSeeThroughHint,
} from "../workbench/useWorkbenchSeeThrough";
import WorkspaceApp from "./WorkspaceApp";
import { ensureAgentOperationSync } from "../store/useAgentOperationsStore";
import {
  ensureAgentOperationBusinessRefresh,
  disposeAgentOperationBusinessRefresh,
} from "../lib/agentOperationRefresh";

// 本模块由 bootstrap.ts 动态 import：走到这里说明整个静态依赖图已下载+解析完成，
// 模块主体开始执行。modules 阶段因此改为「主体执行」语义，不再是「加载开始」——
// 加载阶段的细分（请求卡住/失败/CSP）由 bootstrap 阶段 + watchdog 资源采样覆盖。
bootStage("modules");

// 同步初始化统一经 bootInit（与主窗同一口径）：记录 init:<name>:start/end 与耗时；
// 抛错时以 stage=init:<name> 调用 bootFail 后原样重抛，不吞原始异常。
// 宿主角色必须在挂载前确定：业务页面（useFullViewVisible 等）据此判断自己
// 运行在唯一大型工作台，而不是主窗口的贴边/胶囊状态机里。
bootInit("setWindowHostRole", () => setWindowHostRole("workbench"));
bootInit("installGlobalErrorHandlers", installGlobalErrorHandlers);
bootInit("installDiagnosticsFlushHooks", installDiagnosticsFlushHooks);
// 工作台是功能最多的窗口：注册表只登记元数据，页面代码在首次进入时才下载。
bootInit("installFeatureRegistry", () => installFeatureRegistry());
// 顶栏 `data-tauri-drag-region="deep"` 的拖拽光标会话需要原生相位：Rust
// `drag_watch` 在 WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE 时向本窗口发 `window-drag`，
// 松手即撤 grabbing（系统模态移动循环期间 WebView2 收不到 pointerup）。
bootInit("installNativeDragBridge", () => installNativeDragBridge());
// 主题首帧提示（与主窗口同一 localStorage 键）：设置尚未从 SQLite 读取前，
// 先用上次解析结果避免深色 html 默认值闪一下。
bootInit("initLocale", () => {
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
// 透视首帧提示（2026-12）：设置读库是异步的，先按上次状态打
// `html[data-see-through]`，避免重开窗口时先闪一下不透明再变透明
// （与 boot-theme 同一手法；权威值到达后由 `useSeeThroughDocument` 覆盖）。
bootInit("seeThroughHint", () => {
  const hint = readSeeThroughHint();
  if (hint) applySeeThroughToDocument(hint.enabled, hint.level);
});

// Agent 操作可视化：每个窗口各一条事件监听 + 一个可见期同步器。
// 工作台承载规划/任务等完整页面，缺了这层就会出现「主窗有徽标、工作台没有」。
bootInit("agentOperationSync", () => {
  ensureAgentOperationSync();
  ensureAgentOperationBusinessRefresh();
});
window.addEventListener("pagehide", disposeAgentOperationBusinessRefresh, { once: true });

// 窗口级圆角/边框：CSS 弧与 Win32 区域同源（读当前预设的 --radius-window
// 下发给 Rust），并同步最大化状态。首帧前注册，启动门与外壳共用同一规则。
const stopWindowFrame = bootInit("initWorkbenchWindowFrame", () =>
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

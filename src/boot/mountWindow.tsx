//! 独立窗口入口的统一 bootstrap：语言、错误兜底、提示层、错误边界与宿主挂载。
//!
//! 为什么需要这一层：`src/{capture,context-menu,notifications,tab-hint,toolbar,widgets}`
//! 六个窗口入口此前各自重复同一段样板，而样板已经走样——`initLocale()` 参数不一致
//! （微件窗口传 `{ preferences: false }`，其余传默认）、`installGlobalErrorHandlers()`
//! 在微件窗口整个缺失、`TooltipLayer` 有的挂有的不挂（导致 `data-tip` 变成死声明）、
//! 宿主判空只有微件窗口做。任何一处再改都得改六遍，且漏改没有任何守卫能发现。
//!
//! 样式**不**进这一层：Vite 只识别静态 `import`，样式必须在各窗口模块顶部列出，
//! 那本来也是各窗口自己的取舍（右键菜单只要 themes+flat，标签提示还要 tokens+overlay）。
//! 公共基础链已收敛在 `src/windowControlStyles.ts`。
//!
//! 错误边界固定 `variant="compact"`：独立窗口是悬浮小窗，主窗口完整错误页塞不进去。

import { StrictMode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";

import ErrorBoundary from "../components/ErrorBoundary";
import TooltipLayer from "../components/ui/TooltipLayer";
import { installNativeDragBridge } from "../lib/dragCursorSession";
import { installGlobalErrorHandlers } from "../lib/globalErrors";
import { initLocale } from "../i18n";

export interface MountWindowOptions {
  /** 错误卡片里的窗口名（用户看得懂的身份，如「快速捕获」）。 */
  scope: string;
  /**
   * 是否挂全局提示层：窗口内若有 `data-tip` 控件必须为 `true`，
   * 否则提示只是死声明（悬停无反应）。
   */
  tooltip?: boolean;
  /**
   * `"light"` 跳过用户偏好镜像对账：按需创建/销毁的窗口（微件）不应每开一次
   * 就重复发起同一组存储 IPC。默认 `"full"`。
   */
  locale?: "full" | "light";
  /** 头部拖拽走原生移动循环的窗口才需要相位桥（松手由 WM_EXITSIZEMOVE 收尾）。 */
  nativeDrag?: boolean;
  /**
   * 是否安装全局错误处理器，默认 `true`。小窗没有 Toast 宿主，因此固定
   * `{ toast: false }`：异常只进诊断，不把提示发到用户看不见的窗口。
   */
  errors?: boolean;
}

/**
 * 挂载一个独立窗口。调用顺序有意固定：语言与错误处理器先于取宿主，
 * 这样「宿主缺失」这类装配错误也能进入诊断，而不是静默白屏。
 * 返回根实例供调用方/测试卸载。
 */
export function mountWindow(App: ComponentType, options: MountWindowOptions): Root {
  const {
    scope,
    tooltip = false,
    locale = "full",
    nativeDrag = false,
    errors = true,
  } = options;

  initLocale(locale === "light" ? { preferences: false } : {});
  if (errors) installGlobalErrorHandlers({ toast: false });
  if (nativeDrag) installNativeDragBridge();

  const host = document.getElementById("root");
  if (!host) throw new Error(`窗口入口缺少 #root 宿主：${scope}`);

  const root = createRoot(host);
  root.render(
    <StrictMode>
      <ErrorBoundary scope={scope} variant="compact">
        <App />
        {tooltip ? <TooltipLayer /> : null}
      </ErrorBoundary>
    </StrictMode>,
  );
  return root;
}

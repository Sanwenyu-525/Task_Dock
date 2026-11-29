import { installGlobalErrorHandlers } from "./lib/globalErrors";
import { installNativeDragBridge } from "./lib/dragCursorSession";
import { installStartupConsistencyChecks } from "./lib/consistencyChecks";
import { installDiagnosticsFlushHooks } from "./lib/diagnostics";
import { installFeatureRegistry } from "./lib/featureRegistry";
import { initLocale } from "./i18n";
import { bootFail, bootImportState, bootInit, bootStage } from "./boot/bootProtocol";
import "./styles.css";
import "./styles-themes.css";
import "./styles-flat.css";
// Design System v1（2026-11-20）：Token 层必须在 flat 之后、组件层之前。
// 只覆盖取值与新增语义名，不承担结构样式；顺序见文件头注。
import "./styles-tokens.css";
import "./styles-ui.css";
import "./styles-resource.css";
// 主窗与工作台共用同一套页面页头（WorkbenchPageHeader → .wb-page-header/.wb-ph-*）。
// 这份样式原先只在 workspace 入口导入，主窗缺少它时页头退化为默认文档流：
// 图标缩成 19px、动作区整行下沉、标题与按钮错位（2026-11-15 真机截图实测）。
import "./workbench/workbench.css";
import "./components/global-search/global-search.css";
// 公共组件默认视觉放最后：需要压过 base/theme 层的旧按钮/徽标取值。
import "./styles-components.css";
// 页面级适配层在页面 CSS 之后加载：统一工作区分栏、筛选栏、设置卡面。
import "./styles-pages.css";
// 全局拖拽条（分栏 / 分隔条）唯一视觉层：命中带内 1px 细线与悬停/聚焦/拖拽
// 状态由 `.ui-resizer` 统一，页面 CSS 只保留布局（见文件头注）。
import "./styles-resizer.css";

// 启动协议阶段信号（docs/boot/README.md §3）：入口模块主体开始执行。
// 此前的加载阶段由 src/boot/mainBootstrap.ts 记录（bootstrap-start / main-import-*）。
// 只记时间不写诊断；此前的组件级异常由 index.html 看门狗捕获。
bootStage("modules");

// 全部同步初始化经 bootInit：记录 init:<fn>:start/end 与耗时；任一抛错会以
// stage=init:<fn> 调用 bootFail（立即显示 error 恢复卡）后原样重抛，绝不吞掉
// 原始异常，也不退化为 15s 超时。installGlobalErrorHandlers 尽早安装，保证后续
// 重抛的异常仍进入全局诊断。
bootInit("initLocale", initLocale);
bootInit("installGlobalErrorHandlers", installGlobalErrorHandlers);
// 原生拖拽相位桥：Win32 模态移动循环开始/结束（WM_ENTER/EXITSIZEMOVE）→ 事件带
// 单调代次（`drag_signal`），前端只结束代次匹配的会话——松手后鼠标静止也能立刻
// 从 grabbing 复原，迟到的旧结束信号不会清掉刚开始的新拖拽。浏览器预览下自动跳过。
bootInit("installNativeDragBridge", installNativeDragBridge);
// 诊断队列在窗口关闭前尽量刷盘；一致性校验在设置首次加载后跑一次（无轮询）。
bootInit("installDiagnosticsFlushHooks", installDiagnosticsFlushHooks);
bootInit("installStartupConsistencyChecks", installStartupConsistencyChecks);
// 功能注册表只登记导航级元数据（ID/代码入口/缓存策略），不 import 任何页面代码。
// 必须在首次渲染前完成，否则 `FeatureView` 会拿到「未注册」。
bootInit("installFeatureRegistry", installFeatureRegistry);

// 主窗 React 挂载放在独立模块里动态加载：入口本身不 import App/React，
// 避免页面 chunk 复用共享模块时连带执行 createRoot（多入口构建踩坑记录见 mainApp.tsx）。
// app-import-* 与 bootstrap 的 main-import-* 分开记录，互不覆盖。
bootImportState("requested", "app");
bootStage("app-import-start");
bootImportState("pending", "app");
void import("./mainApp").then(
  ({ mountMainWindow }) => {
    bootStage("app-import-resolved");
    bootImportState("resolved", "app");
    mountMainWindow();
  },
  (e: unknown) => {
    // 必需模块加载失败：记录准确阶段后进入 error 恢复卡，并原样抛出交给全局处理。
    bootStage("app-import-failed");
    bootImportState("rejected", "app");
    bootFail({
      stage: "app-import-failed",
      name: e instanceof Error ? e.name : undefined,
      message: e instanceof Error ? e.message : String(e),
      stack: e instanceof Error ? e.stack : undefined,
    });
    throw e;
  },
);

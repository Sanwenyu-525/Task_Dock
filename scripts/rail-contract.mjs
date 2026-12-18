//! 完整模式左侧导航契约（脚本侧共享常量）。
//!
//! 事实源：src/store/useUiStore.ts 的 `TAB_ORDER` / `RAIL_ORDER` + src/components/FullView.tsx
//! 的 `TAB_META` / `RAIL_ENTRIES`。Playwright 脚本独立运行、无法直接导入 TS 模块，故在此
//! 显式声明。v0.8 起「收集箱」与「暂存架」在侧边栏合并为单一视觉入口「收集与暂存」
//! （页面内双子页签）；v0.9 新增「工作流」视觉入口；v0.10 新增「应用」视觉入口；
//! v0.11 新增「帮助」视觉入口（settings 之前、不占 Ctrl+数字）；
//! v0.14 新增「诊断中心」视觉入口（帮助之后、设置之前，默认隐藏，不占 Ctrl+数字）
//! 与「资源管理」默认可见入口（设置之前、可隐藏/排序，不占 Ctrl+数字）；
//! v0.17 新增「手机互传」视觉入口（剪贴板之后、收集与暂存之前，不占 Ctrl+数字）；
//! 2026-11 新增「工作台」视觉入口（最前、开发模式主要入口，不占 Ctrl+数字）与
//! 「文件工作区」「生活」视觉入口；生活入口默认隐藏，用户可在导航自定义中开启。
//! 2026-12 补齐「安全保险箱」与「组件库」两个仅工作台入口（此前脚本侧清单漏配，
//! 契约测试因此变红），并把 roadmap 展示名同步为「路线图与协作」。
//! 因此 **22 个声明视觉入口（主窗口渲染 15 个）≠ 10 个逻辑 Tab**：
//! - `RAIL_ENTRIES`：视觉入口（渲染顺序、data-tip、aria-label 的事实源）；
//! - `LOGICAL_TABS`：逻辑 Tab 顺序（= useUiStore.TAB_ORDER，快捷键 Ctrl+1…9 与 Ctrl+0 的
//!   事实源，Ctrl+5=快速收集 inbox、Ctrl+6=文件暂存 shelf、Ctrl+0=设置，
//!   旧 setTab 调用不受视觉合并影响）；
//! - `RAIL_ONLY_TABS`：仅视觉入口、不占快捷键的 Tab
//!   （当前为 workbench/workspace/files/life/apps/browser/widgets/mobile/help/diagnostics/resource）。
//! 契约测试 src/components/FullView.navigationContract.test.tsx 校验两者与真实渲染一致，
//! 导航增删/改名/换序时契约测试失败，避免脚本侧清单与真实导航漂移。

export const LOGICAL_TABS = Object.freeze([
  "tasks",
  "agents",
  "actions",
  "clipboard",
  "inbox",
  "shelf",
  "workflows",
  "history",
  "roadmap",
  "settings",
]);

/** 仅视觉入口、不分配 Ctrl+数字的 Tab（避免既有快捷键语义漂移）。 */
export const RAIL_ONLY_TABS = Object.freeze([
  "workbench",
  "workspace",
  "files",
  "life",
  "vault",
  "apps",
  "browser",
  "widgets",
  "mobile",
  "capability",
  "component-library",
  "help",
  "diagnostics",
  "resource",
]);

export const RAIL_ENTRIES = Object.freeze([
  // 开发工作台：开发模式主要入口（任务优先布局），位于最前；不占 Ctrl+数字。
  { id: "workbench", label: "工作台", shortcut: "" },


  { id: "workspace", label: "工作空间", shortcut: "" },
  // 文件工作区：完整工作台内的多目录文件浏览器，不占 Ctrl+数字，默认可见；
  // 主窗口 FullView 不渲染 workbenchOnly 页面，故不计入侧栏 DOM 标签。
  { id: "files", label: "文件工作区", shortcut: "", workbenchOnly: true },
  { id: "tasks", label: "任务", shortcut: "Ctrl+1" },
  { id: "agents", label: "Agent", shortcut: "Ctrl+2" },
  // 生活：完整工作台内的生活效率页面，不占 Ctrl+数字，默认隐藏（可选业务领域）。
  { id: "life", label: "生活", shortcut: "", defaultVisible: false, workbenchOnly: true },
  // 安全保险箱：独立加密库，仅工作台宿主、不提供胶囊入口，不占 Ctrl+数字。
  { id: "vault", label: "安全保险箱", shortcut: "", workbenchOnly: true },
  { id: "apps", label: "应用", shortcut: "" },
  // 浏览器：工作台一级模块（内嵌 WebView2，ADR-0046），不占 Ctrl+数字，仅工作台宿主。
  { id: "browser", label: "浏览器", shortcut: "", workbenchOnly: true },
  { id: "widgets", label: "微件", shortcut: "" },
  { id: "actions", label: "行动", shortcut: "Ctrl+3" },
  { id: "clipboard", label: "剪贴板", shortcut: "Ctrl+4" },
  // 手机互传：从设置页提出的操作入口，不占 Ctrl+数字。
  { id: "mobile", label: "手机互传", shortcut: "" },
  {
    id: "collection",
    label: "收集与暂存",
    shortcut: "Ctrl+5 / Ctrl+6",
    tabs: ["inbox", "shelf"],
  },
  { id: "workflows", label: "工作流", shortcut: "Ctrl+7" },
  { id: "history", label: "历史", shortcut: "Ctrl+8" },
  { id: "roadmap", label: "路线图与协作", shortcut: "Ctrl+9" },
  // 能力中心：统一工作台内的知识与 AI 能力页面，不占 Ctrl+数字。
  { id: "capability", label: "能力中心", shortcut: "", workbenchOnly: true },
  // 组件库：UI 组件资产与设计规范，紧随能力中心，不占 Ctrl+数字，仅工作台宿主。
  { id: "component-library", label: "组件库", shortcut: "", workbenchOnly: true },
  // 帮助中心：仅视觉入口（不占 Ctrl+数字），位于「设置」之前；默认隐藏
  { id: "help", label: "帮助", shortcut: "", defaultVisible: false },
  // 诊断中心：仅视觉入口、默认隐藏（显式标记 defaultVisible: false），
  // 用户可在「导航自定义」开启；隐藏时仍可从「更多」进入。
  { id: "diagnostics", label: "诊断中心", shortcut: "", defaultVisible: false },
  // 资源管理：默认可见的普通入口（可隐藏/排序），默认顺序位于「设置」之前。
  { id: "resource", label: "资源管理", shortcut: "" },
  { id: "settings", label: "设置", shortcut: "Ctrl+0" },
]);

/**
 * **默认可见**的视觉入口数量（布局回归断言渲染出的默认条目数）。
 * 注意：不是 `RAIL_ENTRIES.length` —— 契约表包含默认隐藏入口（帮助、诊断中心），
 * 它们只出现在「更多」菜单里，不参与默认侧栏布局计数。
 */
export const RAIL_ITEM_COUNT = RAIL_ENTRIES.filter(
  (e) => e.defaultVisible !== false && e.workbenchOnly !== true,
).length;

/**
 * **默认渲染在侧栏**的视觉入口标签（顺序 = DOM 中 `.rail-item` 的 `.rail-label`）。
 * 默认隐藏入口（帮助、诊断中心）只出现在「更多」菜单里，不在默认 DOM 中，
 * 因此不进入本清单；布局回归脚本用它同时校验入口数量与顺序。
 */
export const RAIL_LABELS = Object.freeze(
  RAIL_ENTRIES.filter(
    (e) => e.defaultVisible !== false && e.workbenchOnly !== true,
  ).map((e) => e.label),
);

/** 导航顶部「新建任务」按钮；真实 DOM 类名见 FullView.tsx 的 `.rail-new-task`。 */
export const RAIL_ADD_BUTTON = Object.freeze({
  selector: ".rail-new-task",
  ariaLabel: "新建任务",
  tip: "新建任务 (Ctrl+K)",
});

//! 用途与能力只消费轻目录；内置控件按已核实的物理符号登记，不读取详情或执行组件。
import type { CatalogAsset } from "./catalogModel";

export const PURPOSES = [
  "selection", "actions", "navigation", "display", "feedback", "layout",
  "editing", "workspace", "infrastructure", "styles", "tokens", "hooks", "other",
] as const;
export type Purpose = typeof PURPOSES[number];

export const purposeFeatures: Record<Purpose, readonly string[]> = {
  selection: ["single", "searchable"],
  actions: ["submenu", "pointer"],
  navigation: ["tabs", "grouped", "collapsible"],
  display: ["empty", "status"],
  feedback: ["confirm", "customFooter"],
  layout: ["collapsible"],
  editing: [], workspace: [], infrastructure: [],
  styles: ["hover", "focus", "selected", "disabled"],
  tokens: [], hooks: [], other: [],
};

interface ComponentPurpose {
  purpose: Purpose;
  features?: readonly string[];
  aliases?: string;
}

// 路径与符号同时匹配；同名业务组件、外部项目和新增未知控件都不能继承这些能力。
const builtinPurposes: Record<string, ComponentPurpose> = {
  "src/components/ui/Select.tsx#Select": { purpose: "selection", features: ["single"], aliases: "下拉 下拉框 dropdown select 单选 选项" },
  "src/components/ui/Combobox.tsx#Combobox": { purpose: "selection", features: ["single", "searchable"], aliases: "下拉 下拉框 dropdown combobox 搜索选择" },
  "src/components/ui/DatePicker.tsx#DatePicker": { purpose: "selection", aliases: "日期 日历 date calendar" },
  "src/components/ui/DateTimePicker.tsx#DateTimePicker": { purpose: "selection", aliases: "日期时间 datetime 浮层卡片" },
  "src/components/ui/DateTimeDualPicker.tsx#DateTimeDualPicker": { purpose: "selection", aliases: "日期时间 日历 原生延续 双栏 滚轮 datetime calendar dual wheel" },
  "src/components/ui/DateTimePlannerPicker.tsx#DateTimePlannerPicker": { purpose: "selection", aliases: "日期时间 日历 双月 规划 排期 datetime calendar planner 双月规划" },
  "src/components/ui/DateTimeCapsulePicker.tsx#DateTimeCapsulePicker": { purpose: "selection", aliases: "日期时间 日历 极简 胶囊 datetime calendar capsule 极简胶囊" },
  "src/components/ui/NumberInput.tsx#NumberInput": { purpose: "selection", aliases: "数值 数字输入 number input" },
  "src/components/ui/SearchField.tsx#SearchField": { purpose: "selection", aliases: "搜索输入 search field" },
  "src/components/ui/Toggle.tsx#Checkbox": { purpose: "selection", aliases: "复选框 checkbox" },
  "src/components/ui/Toggle.tsx#Switch": { purpose: "selection", aliases: "开关 switch toggle" },
  "src/components/ui/MotionCheck.tsx#MotionCheck": { purpose: "selection", features: ["selected"], aliases: "勾选 动效 动画 任务完成 checkbox motion check animation" },
  "src/components/ui/MotionBackButton.tsx#MotionBackButton": { purpose: "navigation", aliases: "返回 返回箭头 描线 箭头 back button motion draw" },
  "src/components/ui/BootSplash.tsx#BootSplash": { purpose: "feedback", aliases: "启动 启动页 启动占位 品牌 呼吸 加载 boot splash loading" },
  "src/components/ui/DropdownMenu.tsx#DropdownMenu": { purpose: "actions", features: ["submenu"], aliases: "下拉 下拉菜单 操作菜单 dropdown menu" },
  "src/components/ui/SplitButton.tsx#SplitButton": { purpose: "actions", features: ["submenu"], aliases: "分裂按钮 更多操作 split button dropdown menu" },
  "src/components/ui/PointerMenu.tsx#PointerMenu": { purpose: "actions", features: ["pointer"], aliases: "右键菜单 上下文菜单 context menu" },
  "src/components/ui/SectionTabs.tsx#SectionTabs": { purpose: "navigation", features: ["tabs"] },
  "src/components/ui/SectionNavigation.tsx#SectionNavigation": { purpose: "navigation", aliases: "页面导航 page navigation" },
  "src/components/ui/ExpandableSideNavigation.tsx#ExpandableSideNavigation": { purpose: "navigation", features: ["grouped", "collapsible"], aliases: "侧栏 树形 side navigation tree" },
  "src/components/ui/EmptyState.tsx#EmptyState": { purpose: "display", features: ["empty"] },
  "src/components/ui/StatusBadge.tsx#StatusBadge": { purpose: "display", features: ["status"], aliases: "徽标 badge" },
  "src/components/ui/WorkspaceState.tsx#WorkspaceState": { purpose: "display", features: ["empty", "status"] },
  "src/components/ui/AgentIcon.tsx#AgentIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/PointerClickIcon.tsx#PointerClickIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#HomeChartIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#WorkbenchWindowIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#AppsBoxIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#ComponentHiveIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#WidgetCardsIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/NavIcons.tsx#WorkflowRouteIcon": { purpose: "display", aliases: "图标 icon" },
  "src/components/ui/Dialog.tsx#Dialog": { purpose: "feedback", features: ["customFooter"], aliases: "弹窗 对话框 dialog modal" },
  "src/components/ui/Dialog.tsx#ConfirmDialog": { purpose: "feedback", features: ["confirm"], aliases: "弹窗 对话框 dialog modal" },
  "src/components/ui/Tooltip.tsx#Tooltip": { purpose: "feedback", aliases: "提示气泡 tooltip" },
  "src/components/Toast.tsx#Toast": { purpose: "feedback", aliases: "消息 轻提示 toast notification" },
  "src/components/ui/Popover.tsx#Popover": { purpose: "layout", aliases: "浮层 弹出层 popover" },
  "src/components/ui/CollapsibleSection.tsx#CollapsibleSection": { purpose: "layout", features: ["collapsible"] },
  "src/components/ui/WorkspacePanel.tsx#WorkspacePanel": { purpose: "layout", aliases: "工作空间 面板 workspace panel" },
  "src/components/ui/PageHeader.tsx#PageHeader": { purpose: "layout", aliases: "页头 标题栏 page header" },
  "src/components/ui/DataCard.tsx#DataCard": { purpose: "layout", aliases: "数据卡片 data card" },
};

const purposeAliases: Record<Purpose, string> = {
  selection: "选择输入 选择 输入 表单 selection input form",
  actions: "操作菜单 操作 动作 actions command",
  navigation: "导航 navigation",
  display: "数据展示 展示 数据显示 display",
  feedback: "弹窗与反馈 反馈 提示 feedback",
  layout: "布局 容器 layout container",
  editing: "内容编辑 记录编辑 文档 编辑器 编写 editing editor",
  workspace: "业务工作台 工作页面 业务流程 workspace workflow",
  infrastructure: "运行支撑 上下文 宿主 infrastructure provider runtime",
  styles: "样式规则 样式 CSS style styles",
  tokens: "设计 Token 设计变量 design token tokens",
  hooks: "逻辑 hook hooks",
  other: "其他 未分类 other unclassified",
};

const featureAliases: Record<string, string> = {
  single: "单选 single select",
  searchable: "可输入搜索 可搜索 搜索选择 searchable search filter",
  submenu: "支持子菜单 子菜单 级联菜单 多级菜单 submenu cascade nested menu",
  pointer: "按指针定位 指针定位 右键 上下文 pointer context menu",
  tabs: "页签切换 页签 标签页 面板切换 tabs tablist",
  grouped: "分组导航 分组 grouped groups",
  collapsible: "可折叠 展开 收起 collapsible expand collapse",
  empty: "空状态 空数据 无结果 empty state no results",
  status: "状态标识 状态展示 status badge",
  confirm: "确认操作 确认 二次确认 confirm confirmation",
  customFooter: "自定义页脚 自定义底部 自定义操作区 custom footer",
  hover: "悬停 hover",
  focus: "焦点 聚焦 focus focus-visible focus-within",
  selected: "选中 已选 勾选 selected checked",
  disabled: "禁用 不可用 disabled",
};

const styleStateSelectors: Record<string, RegExp> = {
  hover: /:hover(?![\w-])/,
  focus: /:focus(?:-visible|-within)?(?![\w-])/,
  selected: /:checked(?![\w-])|\.(?:is-)?selected(?![\w-])|\[(?:aria-selected|aria-checked|aria-pressed|data-selected)\s*=\s*["']?true["']?\s*\]|\[data-state\s*=\s*["']?selected["']?\s*\]/,
  disabled: /:disabled(?![\w-])|\.(?:is-)?disabled(?![\w-])|\[disabled(?:\s*=[^\]]*)?\]|\[(?:aria-disabled|data-disabled)\s*=\s*["']?true["']?\s*\]/,
};

function builtinPurpose(asset: CatalogAsset): ComponentPurpose | undefined {
  if (asset.sourceId !== "builtin" || asset.assetType !== "react-component") return undefined;
  const symbol = asset.builtin?.name ?? asset.exportName;
  return builtinPurposes[`${asset.modulePath}#${symbol}`];
}

export function purposeOf(asset: CatalogAsset): Purpose {
  if (asset.assetType === "style") return "styles";
  if (asset.assetType === "design-token") return "tokens";
  if (asset.assetType === "hook") return "hooks";
  const known = builtinPurpose(asset);
  if (known) return known.purpose;
  if (asset.sourceId === "builtin" && asset.builtin?.purpose) return asset.builtin.purpose;
  // 既有明确用途可复用；basic/composite/business 不能推断具体用途。
  switch (asset.category) {
    case "selection": case "actions": case "navigation":
    case "display": case "feedback": case "layout": return asset.category;
    default: return "other";
  }
}

// 排除整个 :not() 参数（含嵌套），避免否定选择器被标为正向状态。
function positiveSelector(selector: string): string {
  let result = "";
  for (let index = 0; index < selector.length; index += 1) {
    if (selector.slice(index, index + 5).toLowerCase() !== ":not(") {
      result += selector[index];
      continue;
    }
    let depth = 1;
    let quote = "";
    index += 5;
    for (; index < selector.length && depth; index += 1) {
      const char = selector[index];
      if (char === "\\") { index += 1; continue; }
      if (quote) { if (char === quote) quote = ""; continue; }
      if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
    }
    index -= 1;
  }
  return result;
}

function styleFeatures(asset: CatalogAsset): readonly string[] {
  const style = asset.style;
  if (!style) return [];
  const selector = [style.selector, ...(style.selectors ?? [])].map(positiveSelector).join(" ");
  const states = new Set(style.states);
  return purposeFeatures.styles.filter((feature) => states.has(feature)
    || (feature === "focus" && (states.has("focus-visible") || states.has("focus-within")))
    || (feature === "selected" && states.has("checked"))
    || styleStateSelectors[feature].test(selector));
}

export function featuresOf(asset: CatalogAsset, purpose: Purpose): readonly string[] {
  if (purposeOf(asset) !== purpose) return [];
  if (purpose === "styles") return styleFeatures(asset);
  return builtinPurpose(asset)?.features ?? [];
}

export function purposeSearchText(asset: CatalogAsset, purpose: Purpose): string {
  return [purposeAliases[purpose], builtinPurpose(asset)?.aliases,
    ...featuresOf(asset, purpose).map((feature) => `${feature} ${featureAliases[feature] ?? ""}`),
  ].filter(Boolean).join(" ").toLowerCase();
}

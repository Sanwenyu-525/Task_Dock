//! 基础输入与图标组件的预览场景。
//!
//! 全部直接渲染真实组件；受控值由 PreviewStage 通过 buildPreviewHandlers 接回本地状态。
//! 回调不允许为空：每次选择/输入都会写事件日志。

import { useEffect, useRef, useState } from "react";
import { LayoutGrid, ListTree, Search, SlidersHorizontal } from "lucide-react";
import type { PreviewAdapterProps, PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import { MotionBackButton, type SelectOption } from "../../../ui";

const DIMENSION_OPTIONS: SelectOption[] = [
  { value: "sm", label: "紧凑" },
  { value: "md", label: "标准" },
  { value: "lg", label: "宽松" },
];

const LONG_OPTIONS: SelectOption[] = [
  { value: "very-long", label: "这是一个非常长的选项名称，用于验证弹层内部省略与宽度锁定" },
  { value: "standard", label: "标准" },
];

const DISABLED_OPTIONS: SelectOption[] = [
  { value: "sm", label: "紧凑" },
  { value: "md", label: "标准（不可选）", disabled: true },
  { value: "lg", label: "宽松" },
];

/** 外观变体四案的共用样例：带图标、说明与分组（A 经典 / B 浮岛 / C 搜索分组 / D 分段胶囊）。 */
const APPEARANCE_OPTIONS: SelectOption[] = [
  { value: "tasks", label: "任务面板", hint: "工作区", group: "工作区", icon: <ListTree size={14} /> },
  { value: "files", label: "文件面板", hint: "工作区", group: "工作区", icon: <LayoutGrid size={14} /> },
  { value: "search", label: "全局搜索", hint: "系统", group: "系统", icon: <Search size={14} /> },
  { value: "settings", label: "设置面板", hint: "系统", group: "系统", icon: <SlidersHorizontal size={14} /> },
];

const baseContext = ["theme", "portal", "overlay-stack", "locale"] as const;

const selectScenarios: PreviewScenario[] = [
  {
    scenarioId: "default",
    title: "默认状态",
    description: "未选中、显示占位文案；点击展开真实 Listbox。",
    initialProps: { value: "", options: DIMENSION_OPTIONS, ariaLabel: "选择尺寸" },
    contextRequirements: [...baseContext],
    expectedInteractions: [
      { id: "open", label: "点击触发按钮展开列表", kind: "click", observable: "紧凑" },
      { id: "select", label: "选择「标准」", kind: "click", observable: "onChange → md" },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "selected",
    title: "已选中",
    description: "已选值展示在触发按钮内，展开时高亮当前项。",
    initialProps: { value: "md", options: DIMENSION_OPTIONS, ariaLabel: "选择尺寸" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "switch", label: "改选「宽松」", kind: "click", observable: "onChange → lg" }],
    mode: "interactive",
  },
  {
    scenarioId: "empty",
    title: "无选项",
    description: "空列表展示组件自身的空态文案。",
    initialProps: { value: "", options: [], ariaLabel: "空选项" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "open", label: "点击展开空列表", kind: "click", observable: "没有可选项" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled-option",
    title: "存在禁用项",
    description: "禁用项不可选，键盘与指针都会跳过。",
    initialProps: { value: "sm", options: DISABLED_OPTIONS, ariaLabel: "含禁用项" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "select", label: "选择「宽松」", kind: "click", observable: "onChange → lg" }],
    mode: "interactive",
  },
  {
    scenarioId: "long-text",
    title: "长文本",
    description: "触发按钮严格匹配宽度，长选项在内部省略。",
    initialProps: { value: "very-long", options: LONG_OPTIONS, ariaLabel: "长文本", size: "sm" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "open", label: "展开长文本列表", kind: "click", observable: "标准" }],
    mode: "interactive",
  },
  {
    scenarioId: "appearance-island",
    title: "外观 B · 浮岛胶囊",
    description: "柔底触发器显示双行（名称 + 说明），浮层选项带图标磁贴与圆形勾选。",
    initialProps: { value: "tasks", options: APPEARANCE_OPTIONS, appearance: "island", ariaLabel: "选择面板" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "select", label: "选择「文件面板」", kind: "click", observable: "onChange → files" }],
    mode: "interactive",
  },
  {
    scenarioId: "appearance-chips",
    title: "外观 D · 分段胶囊",
    description: "胶囊触发器配双列 chip 矩阵弹层，选中项为强调实底胶囊。",
    initialProps: { value: "tasks", options: APPEARANCE_OPTIONS, appearance: "chips", ariaLabel: "选择面板" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "select", label: "选择「设置面板」", kind: "click", observable: "onChange → settings" }],
    mode: "interactive",
  },
];

const comboboxScenarios: PreviewScenario[] = [
  {
    scenarioId: "default",
    title: "默认状态",
    description: "聚焦或点击展开完整列表，输入即筛选。",
    initialProps: { value: "", options: DIMENSION_OPTIONS, ariaLabel: "搜索尺寸", placeholder: "选择尺寸" },
    contextRequirements: [...baseContext],
    expectedInteractions: [
      { id: "search", label: "输入「宽」", kind: "input", observable: "宽松" },
      { id: "select", label: "选择「宽松」", kind: "click", observable: "onChange → lg" },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "selected",
    title: "已选中",
    description: "收起状态显示当前选项，展开后可重新检索。",
    initialProps: { value: "md", options: DIMENSION_OPTIONS, ariaLabel: "搜索尺寸" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "select", label: "改选「紧凑」", kind: "click", observable: "onChange → sm" }],
    mode: "interactive",
  },
  {
    scenarioId: "empty",
    title: "无选项",
    description: "没有可选项时展示 emptyText。",
    initialProps: { value: "", options: [], ariaLabel: "空搜索", emptyText: "这个数据源没有可选项" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "open", label: "点击展开", kind: "click", observable: "这个数据源没有可选项" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled-option",
    title: "存在禁用项",
    description: "禁用项显示为不可选，不响应提交。",
    initialProps: { value: "", options: DISABLED_OPTIONS, ariaLabel: "含禁用项" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "select", label: "选择「紧凑」", kind: "click", observable: "onChange → sm" }],
    mode: "interactive",
  },
  {
    scenarioId: "long-text",
    title: "长文本",
    description: "长选项与长占位在窄容器内仍可搜索。",
    initialProps: { value: "", options: LONG_OPTIONS, ariaLabel: "长文本", size: "sm" },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "search", label: "输入「非常」", kind: "input", observable: "onChange" }],
    mode: "interactive",
  },
  {
    scenarioId: "search-only",
    title: "纯搜索模式",
    description: "browse=false：空输入不展开全量列表，只有输入检索词才出现结果。",
    initialProps: {
      value: "",
      options: DIMENSION_OPTIONS,
      ariaLabel: "纯搜索",
      browse: false,
      placeholder: "搜索组件…",
    },
    contextRequirements: [...baseContext],
    expectedInteractions: [{ id: "search", label: "输入「标」", kind: "input", observable: "标准" }],
    mode: "interactive",
  },
  {
    scenarioId: "appearance-command",
    title: "外观 C · 搜索分组",
    description: "输入即筛；结果按 group 分组并带小标题，高亮项左侧显示强调条，底部是快捷键提示与结果计数。",
    initialProps: {
      value: "tasks",
      options: APPEARANCE_OPTIONS,
      appearance: "command",
      ariaLabel: "搜索面板",
      placeholder: "搜索面板或命令…",
    },
    contextRequirements: [...baseContext],
    expectedInteractions: [
      { id: "search", label: "输入「文件」", kind: "input", observable: "文件面板" },
      { id: "select", label: "选择「文件面板」", kind: "click", observable: "onChange → files" },
    ],
    mode: "interactive",
  },
];

const numberInputScenarios: PreviewScenario[] = [
  {
    scenarioId: "default",
    title: "默认状态",
    description: "带步进按钮，范围 0–99。",
    initialProps: { value: 3, min: 0, max: 99, ariaLabel: "数量", showSteppers: true },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "increase", label: "点击「增加」", kind: "click", observable: "4" },
      { id: "decrease", label: "点击「减少」", kind: "click", observable: "2" },
      { id: "type", label: "输入 12", kind: "input", observable: "12" },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "max-boundary",
    title: "上边界",
    description: "value=max 时增加按钮禁用，输入超界在失焦时收敛。",
    initialProps: { value: 99, min: 0, max: 99, ariaLabel: "上边界" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "boundary", label: "尝试继续增加", kind: "click", observable: "保持 99" }],
    mode: "interactive",
  },
  {
    scenarioId: "min-boundary",
    title: "下边界",
    description: "value=min 时减少按钮禁用。",
    initialProps: { value: 0, min: 0, max: 99, ariaLabel: "下边界" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "boundary", label: "尝试继续减少", kind: "click", observable: "保持 0" }],
    mode: "interactive",
  },
  {
    scenarioId: "decimal-step",
    title: "小数步进",
    description: "step=0.5，验证非整数变化。",
    initialProps: { value: 1, min: 0, max: 4, step: 0.5, ariaLabel: "小数" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "increase", label: "增加 0.5", kind: "click", observable: "1.5" }],
    mode: "interactive",
  },
  {
    scenarioId: "no-steppers",
    title: "无步进按钮",
    description: "只保留输入框，验证键盘/滚轮输入。",
    initialProps: { value: 6, min: 0, max: 99, showSteppers: false, ariaLabel: "无步进" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "type", label: "输入 8", kind: "input", observable: "8" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled",
    title: "禁用",
    description: "禁用态不响应输入与步进。",
    initialProps: { value: 3, min: 0, max: 99, disabled: true, ariaLabel: "禁用数量" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [],
    mode: "display",
  },
  {
    scenarioId: "appearance-pill",
    title: "外观 B · 柔底胶囊",
    description: "44px 全圆角柔底胶囊，− / + 为圆形描边键；聚焦抬升白面 + 强调色描边与外环，范围 0–99。",
    initialProps: { value: 12, min: 0, max: 99, appearance: "pill", suffix: "个", ariaLabel: "并发上限" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "increase", label: "点击「增加」", kind: "click", observable: "13" },
      { id: "decrease", label: "点击「减少」", kind: "click", observable: "11" },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "appearance-island",
    title: "外观 C · 浮岛计数",
    description: "68px 浮岛卡：小标题「并发上限」+ 24px 大号数值，右侧 − 描边磁贴 / + 强调色实底磁贴。",
    initialProps: { value: 12, min: 0, max: 99, appearance: "island", caption: "并发上限", suffix: "个", ariaLabel: "并发上限" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "increase", label: "点击「增加」", kind: "click", observable: "13" },
      { id: "decrease", label: "点击「减少」", kind: "click", observable: "11" },
    ],
    mode: "interactive",
  },
];

const searchFieldScenarios: PreviewScenario[] = [
  {
    scenarioId: "empty",
    title: "空值",
    description: "清空按钮占位但不显示，输入后出现。",
    initialProps: { value: "", ariaLabel: "示例搜索框", placeholder: "搜索组件…" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "type", label: "输入「组件」", kind: "input", observable: "组件" },
      { id: "clear", label: "点击清空", kind: "click", observable: "onChange → " },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "filled",
    title: "有内容",
    description: "显示清空按钮，点击后回到空值并保留焦点。",
    initialProps: { value: "Design Token", ariaLabel: "示例搜索框" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "clear", label: "点击清空", kind: "click", observable: "onChange → " }],
    mode: "interactive",
  },
  {
    scenarioId: "compact",
    title: "紧凑尺寸",
    description: "compact 尺寸用于工具栏与窄容器。",
    initialProps: { value: "", size: "compact", ariaLabel: "紧凑搜索", placeholder: "筛选…" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "type", label: "输入「Dialog」", kind: "input", observable: "Dialog" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled",
    title: "禁用",
    description: "禁用态不响应输入与清空。",
    initialProps: { value: "只读筛选", disabled: true, ariaLabel: "禁用搜索" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [],
    mode: "display",
  },
  {
    scenarioId: "appearance-outline",
    title: "外观 A · 经典描边",
    description: "40px 白底 + 1px 描边 + 10px 圆角，聚焦强调色边框 + 3px 外环；清空按钮占位不挤动输入。",
    initialProps: { value: "组件", appearance: "outline", ariaLabel: "经典描边搜索", placeholder: "搜索组件…" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "type", label: "输入「搜索」", kind: "input", observable: "搜索" },
      { id: "clear", label: "点击清空", kind: "click", observable: "onChange → " },
    ],
    mode: "interactive",
  },
  {
    scenarioId: "appearance-pill",
    title: "外观 B · 柔底胶囊",
    description: "42px 全圆角胶囊，柔底无描边；聚焦抬升为白面 + 强调色描边与外环，清空按钮为圆形描边键。",
    initialProps: { value: "", appearance: "pill", ariaLabel: "柔底胶囊搜索", placeholder: "搜索组件…" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "type", label: "输入「Design」", kind: "input", observable: "Design" },
      { id: "clear", label: "点击清空", kind: "click", observable: "onChange → " },
    ],
    mode: "interactive",
  },
];

const checkboxScenarios: PreviewScenario[] = [
  {
    scenarioId: "checked",
    title: "已勾选",
    description: "真实 checkbox + 自绘勾选标记。",
    initialProps: { checked: true, label: "启用通知" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "toggle", label: "取消勾选", kind: "click", observable: "onChange → false" }],
    mode: "interactive",
  },
  {
    scenarioId: "unchecked",
    title: "未勾选",
    description: "点击后勾选并写日志。",
    initialProps: { checked: false, label: "启用通知" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "toggle", label: "勾选", kind: "click", observable: "onChange → true" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled",
    title: "禁用",
    description: "禁用态不可操作。",
    initialProps: { checked: true, disabled: true, label: "启用通知" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [],
    mode: "display",
  },
  {
    scenarioId: "no-label",
    title: "无标签",
    description: "只有控件本身，可访问名由 ariaLabel 提供。",
    initialProps: { checked: false, ariaLabel: "同意条款" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "toggle", label: "勾选", kind: "click", observable: "onChange → true" }],
    mode: "interactive",
  },
];

const motionCheckScenarios: PreviewScenario[] = [
  ...(
    [
      ["spring", "轻弹画勾", "圆点轻弹回弹，对勾按笔画方向描出。"],
      ["ripple", "水波扩散", "点击处扩出一圈水波，取消时反向内收。"],
      ["flip", "完成归位", "圆点翻转入位，对勾同步描出。"],
      ["jelly", "果冻挤压", "圆点先压扁再拉长回弹。"],
    ] as const
  ).map(([scenarioId, title, description]) => ({
    scenarioId,
    title,
    description,
    initialProps: {
      checked: false,
      variant: scenarioId,
      label: "开发工作空间：构建追溯数据链路",
      ariaLabel: `切换「${title}」勾选状态`,
    },
    contextRequirements: ["theme", "locale"] as PreviewScenario["contextRequirements"],
    expectedInteractions: [
      { id: "toggle", label: "点击勾选", kind: "click" as const, observable: "onChange → true" },
    ],
    mode: "interactive" as const,
  })),
  {
    scenarioId: "mark-draw",
    title: "描线画勾",
    description: "果冻圆圈 + 对勾按笔画从左到右写入（工作空间当前选用组合）。",
    initialProps: {
      checked: false,
      variant: "jelly",
      markMotion: "draw",
      label: "√ 描线画勾：按笔画写入",
      ariaLabel: "切换「描线画勾」状态",
    },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "toggle", label: "点击勾选", kind: "click", observable: "onChange → true" },
    ],
    mode: "interactive",
  },
];

function MotionBackButtonAdapter({ props, log }: PreviewAdapterProps) {
  const ariaLabel = typeof props.ariaLabel === "string" && props.ariaLabel ? props.ariaLabel : "返回项目列表";
  const tooltip = typeof props.tooltip === "string" ? props.tooltip : undefined;
  const disabled = Boolean(props.disabled);
  const [phase, setPhase] = useState<"visible" | "leaving" | "hidden">("visible");
  const [cycle, setCycle] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const back = () => {
    if (disabled || phase !== "visible") return;
    setPhase("leaving");
    log("onBack → 返回列表，箭头按笔画收回");
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setPhase("hidden");
    }, 200);
  };
  const enter = () => {
    setCycle((count) => count + 1);
    setPhase("visible");
    log("进入项目速览 → 返回箭头描线出现");
  };

  return (
    <div className="cl-demo-collapsible">
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
        {phase === "hidden" ? (
          <button type="button" className="btn sm" onClick={enter}>
            <span>进入项目速览</span>
          </button>
        ) : (
          <MotionBackButton
            key={cycle}
            onClick={back}
            leaving={phase === "leaving"}
            ariaLabel={ariaLabel}
            tooltip={tooltip}
            tooltipPlacement="left"
            disabled={disabled}
          />
        )}
        <span className="cl-muted">
          {phase === "hidden" ? "列表视图（返回箭头已隐藏）" : "项目速览"}
        </span>
      </div>
    </div>
  );
}

const motionBackButtonScenarios: PreviewScenario[] = [
  {
    scenarioId: "draw-cycle",
    title: "描线勾勒",
    description: "进入速览时返回箭头按笔画描出；点击箭头先按原路收回，再切回列表视图。",
    initialProps: { ariaLabel: "返回项目列表", tooltip: "返回项目列表", leaving: false },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [
      { id: "back", label: "点击返回箭头", kind: "click", observable: "onBack → 返回列表" },
      { id: "enter", label: "点击「进入项目速览」", kind: "click", observable: "进入项目速览 → 返回箭头描线出现" },
    ],
    mode: "interactive",
    Adapter: MotionBackButtonAdapter,
  },
  {
    scenarioId: "disabled",
    title: "禁用",
    description: "禁用态不响应返回点击，仍保留返回箭头的描线外观。",
    initialProps: { ariaLabel: "返回项目列表", tooltip: "返回项目列表", disabled: true },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [],
    mode: "display",
    Adapter: MotionBackButtonAdapter,
  },
];

const bootSplashScenarios: PreviewScenario[] = [
  {
    scenarioId: "boot",
    title: "首启阶段",
    description: "软件图标 + 双层呼吸光晕 + 三点波浪，状态文案为正在启动胶囊…。",
    initialProps: { phase: "boot" },
    contextRequirements: ["theme"],
    expectedInteractions: [],
    mode: "display",
  },
  {
    scenarioId: "slow",
    title: "慢启动",
    description: "超过慢启动阈值仍未就绪时切换为慢启动说明，视觉与动效保持不变。",
    initialProps: { phase: "slow" },
    contextRequirements: ["theme"],
    expectedInteractions: [],
    mode: "display",
  },
];

const switchScenarios: PreviewScenario[] = [
  {
    scenarioId: "on",
    title: "开启",
    description: "开态轨道与滑块。",
    initialProps: { checked: true, label: "自动保存" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "toggle", label: "关闭", kind: "click", observable: "onChange → false" }],
    mode: "interactive",
  },
  {
    scenarioId: "off",
    title: "关闭",
    description: "关态点击后开启。",
    initialProps: { checked: false, label: "自动保存" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [{ id: "toggle", label: "开启", kind: "click", observable: "onChange → true" }],
    mode: "interactive",
  },
  {
    scenarioId: "disabled",
    title: "禁用",
    description: "禁用态不响应切换。",
    initialProps: { checked: true, disabled: true, label: "自动保存" },
    contextRequirements: ["theme", "locale"],
    expectedInteractions: [],
    mode: "display",
  },
];

function iconScenarios(label: string): PreviewScenario[] {
  const sizes = [16, 24, 32, 48];
  return sizes.map((size) => ({
    scenarioId: `size-${size}`,
    title: `尺寸 ${size}`,
    description: `验证 ${label} 在 ${size}px 下的线条清晰度与等比缩放。`,
    initialProps: { size, strokeWidth: 1.75 },
    contextRequirements: ["theme"],
    expectedInteractions: [],
    mode: "display" as const,
  }));
}

export const basicScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.Select]: selectScenarios,
  [PREVIEW_COMPONENT_ID.Combobox]: comboboxScenarios,
  [PREVIEW_COMPONENT_ID.NumberInput]: numberInputScenarios,
  [PREVIEW_COMPONENT_ID.SearchField]: searchFieldScenarios,
  [PREVIEW_COMPONENT_ID.Checkbox]: checkboxScenarios,
  [PREVIEW_COMPONENT_ID.Switch]: switchScenarios,
  [PREVIEW_COMPONENT_ID.MotionCheck]: motionCheckScenarios,
  [PREVIEW_COMPONENT_ID.MotionBackButton]: motionBackButtonScenarios,
  [PREVIEW_COMPONENT_ID.BootSplash]: bootSplashScenarios,
  [PREVIEW_COMPONENT_ID.AgentIcon]: iconScenarios("AgentIcon"),
  [PREVIEW_COMPONENT_ID.PointerClickIcon]: iconScenarios("PointerClickIcon"),
};

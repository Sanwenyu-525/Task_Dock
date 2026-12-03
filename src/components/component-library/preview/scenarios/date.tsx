//! 日期与时间选择器的预览场景。
//!
//! 直接使用真实 DatePicker / DateTimePicker；展开、选择、清除全部走真实 Popover。

import type { PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";

const context = ["theme", "portal", "overlay-stack", "locale"] as const;

export const dateScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.DatePicker]: [
    {
      scenarioId: "selected",
      title: "已选日期",
      description: "输入框显示 ISO 日期；日历按钮展开真实日历。",
      initialProps: { value: "2026-11-15", ariaLabel: "选择日期", clearable: true },
      contextRequirements: [...context],
      expectedInteractions: [
        { id: "open", label: "点击日历图标", kind: "click", observable: "2026-11" },
        { id: "pick", label: "选择 20 日", kind: "click", observable: "onChange → 2026-11-20" },
        { id: "clear", label: "点击「清除」", kind: "click", observable: "onChange → " },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "empty",
      title: "空值",
      description: "未设置日期时显示占位文案，可直接键入合法日期。",
      initialProps: { value: "", ariaLabel: "选择日期", placeholder: "YYYY-MM-DD" },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "type", label: "输入 2026-12-01 并回车", kind: "input", observable: "onChange → 2026-12-01" }],
      mode: "interactive",
    },
    {
      scenarioId: "clearable-off",
      title: "不可清除",
      description: "clearable=false 时底部只有「今天」。",
      initialProps: { value: "2026-11-15", ariaLabel: "不可清除", clearable: false },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "today", label: "点击「今天」", kind: "click", observable: "onChange → 今天" }],
      mode: "interactive",
    },
    {
      scenarioId: "sm",
      title: "紧凑尺寸",
      description: "size=sm 用于工具栏。",
      initialProps: { value: "2026-11-15", size: "sm", ariaLabel: "紧凑日期" },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "open", label: "展开日历", kind: "click", observable: "2026-11" }],
      mode: "interactive",
    },
    {
      scenarioId: "disabled",
      title: "禁用",
      description: "禁用态不响应点击与输入。",
      initialProps: { value: "2026-11-15", disabled: true, ariaLabel: "禁用日期" },
      contextRequirements: ["theme", "locale"],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.DateTimePicker]: [
    {
      scenarioId: "selected",
      title: "已选时间",
      description: "展示日期与时间；展开后可改日期、改时间。",
      initialProps: { value: "2026-11-29T20:30", ariaLabel: "选择时间", clearable: true },
      contextRequirements: [...context],
      expectedInteractions: [
        { id: "open", label: "展开日期时间面板", kind: "click", observable: "2026-11" },
        { id: "pick", label: "选择 20 日", kind: "click", observable: "onChange → 2026-11-20T20:30" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "empty",
      title: "空值",
      description: "空值占位与直接键入。",
      initialProps: { value: "", ariaLabel: "选择时间" },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "open", label: "展开面板", kind: "click", observable: "2026-11" }],
      mode: "interactive",
    },
    {
      scenarioId: "minute-step",
      title: "15 分钟步进",
      description: "minuteStep=15，时间步进与分钟选项按 15 分钟。",
      initialProps: { value: "2026-11-29T20:30", minuteStep: 15, ariaLabel: "15 分钟步进" },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "open", label: "展开面板", kind: "click", observable: "20:30" }],
      mode: "interactive",
    },
    {
      scenarioId: "clearable-off",
      title: "不可清除",
      description: "clearable=false 时不显示清空按钮。",
      initialProps: { value: "2026-11-29T20:30", clearable: false, ariaLabel: "不可清除时间" },
      contextRequirements: [...context],
      expectedInteractions: [{ id: "open", label: "展开面板", kind: "click", observable: "2026-11" }],
      mode: "interactive",
    },
    {
      scenarioId: "disabled",
      title: "禁用",
      description: "禁用态不响应。",
      initialProps: { value: "2026-11-29T20:30", disabled: true, ariaLabel: "禁用时间" },
      contextRequirements: ["theme", "locale"],
      expectedInteractions: [],
      mode: "display",
    },
  ],
};

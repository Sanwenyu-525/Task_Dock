//! 内置组件预览注册表（唯一白名单）。
//!
//! 安全约束：`import()` 路径全部是静态字符串字面量，禁止根据数据库、用户输入或
//! 组件名称拼接路径。未登记在表里的组件只能显示元数据，不会尝试执行任何模块。
//!
//! V3 起预览以稳定组件 ID 匹配；`name` 只保留为显示/兼容键。

import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import { SCENARIOS } from "./scenarios";
import type { PreviewComponentEntry, PreviewScenario } from "./types";

type AnyComponent = ComponentType<any>;

export interface PreviewRegistryEntry extends PreviewComponentEntry {
  Component: LazyExoticComponent<AnyComponent>;
}

const COMPONENT_ID = (path: string, symbol: string) => `taskdock:${path}#${symbol}`;

const entry = (
  componentId: string,
  loader: () => Promise<{ default: AnyComponent }>,
  name: string,
  interaction: PreviewComponentEntry["interaction"],
  options: { playground?: boolean; cardPreview?: boolean } = {},
): PreviewRegistryEntry => {
  const scenarios = SCENARIOS[name];
  if (!scenarios?.length) {
    throw new Error(`组件 ${name} 缺少预览场景`);
  }
  return {
    componentId,
    name,
    load: loader,
    Component: lazy(loader),
    interaction,
    scenarios,
    playground: options.playground ?? true,
    cardPreview: options.cardPreview ?? true,
  };
};

const named = <T extends Record<string, AnyComponent>>(
  loader: () => Promise<T>,
  key: keyof T,
): (() => Promise<{ default: AnyComponent }>) => {
  return () => loader().then((module) => ({ default: module[key] }));
};

export const PREVIEW_REGISTRY: Record<string, PreviewRegistryEntry> = {
  Select: entry(
    COMPONENT_ID("src/components/ui/Select.tsx", "Select"),
    () => import("../../ui/Select"),
    "Select",
    "interactive",
  ),
  Combobox: entry(
    COMPONENT_ID("src/components/ui/Combobox.tsx", "Combobox"),
    () => import("../../ui/Combobox"),
    "Combobox",
    "interactive",
  ),
  NumberInput: entry(
    COMPONENT_ID("src/components/ui/NumberInput.tsx", "NumberInput"),
    () => import("../../ui/NumberInput"),
    "NumberInput",
    "interactive",
  ),
  SearchField: entry(
    COMPONENT_ID("src/components/ui/SearchField.tsx", "SearchField"),
    () => import("../../ui/SearchField"),
    "SearchField",
    "interactive",
  ),
  DatePicker: entry(
    COMPONENT_ID("src/components/ui/DatePicker.tsx", "DatePicker"),
    () => import("../../ui/DatePicker"),
    "DatePicker",
    "interactive",
  ),
  DateTimePicker: entry(
    COMPONENT_ID("src/components/ui/DateTimePicker.tsx", "DateTimePicker"),
    () => import("../../ui/DateTimePicker"),
    "DateTimePicker",
    "interactive",
  ),
  Checkbox: entry(
    COMPONENT_ID("src/components/ui/Toggle.tsx", "Checkbox"),
    named(() => import("../../ui/Toggle"), "Checkbox"),
    "Checkbox",
    "interactive",
  ),
  Switch: entry(
    COMPONENT_ID("src/components/ui/Toggle.tsx", "Switch"),
    named(() => import("../../ui/Toggle"), "Switch"),
    "Switch",
    "interactive",
  ),
  SplitButton: entry(
    COMPONENT_ID("src/components/ui/SplitButton.tsx", "SplitButton"),
    () => import("../../ui/SplitButton"),
    "SplitButton",
    "interactive",
  ),
  Dialog: entry(
    COMPONENT_ID("src/components/ui/Dialog.tsx", "Dialog"),
    named(() => import("../../ui/Dialog"), "Dialog"),
    "Dialog",
    "interactive",
    { playground: true },
  ),
  ConfirmDialog: entry(
    COMPONENT_ID("src/components/ui/Dialog.tsx", "ConfirmDialog"),
    named(() => import("../../ui/Dialog"), "ConfirmDialog"),
    "ConfirmDialog",
    "interactive",
    { playground: true },
  ),
  Popover: entry(
    COMPONENT_ID("src/components/ui/Popover.tsx", "Popover"),
    () => import("../../ui/Popover"),
    "Popover",
    "interactive",
    { playground: true },
  ),
  DropdownMenu: entry(
    COMPONENT_ID("src/components/ui/DropdownMenu.tsx", "DropdownMenu"),
    () => import("../../ui/DropdownMenu"),
    "DropdownMenu",
    "interactive",
  ),
  Tooltip: entry(
    COMPONENT_ID("src/components/ui/Tooltip.tsx", "Tooltip"),
    () => import("../../ui/Tooltip"),
    "Tooltip",
    "interactive",
    { playground: true },
  ),
  SectionTabs: entry(
    COMPONENT_ID("src/components/ui/SectionTabs.tsx", "SectionTabs"),
    () => import("../../ui/SectionTabs"),
    "SectionTabs",
    "interactive",
    { playground: true },
  ),
  SectionNavigation: entry(
    COMPONENT_ID("src/components/ui/SectionNavigation.tsx", "SectionNavigation"),
    () => import("../../ui/SectionNavigation"),
    "SectionNavigation",
    "interactive",
    { playground: true, cardPreview: false },
  ),
  StatusBadge: entry(
    COMPONENT_ID("src/components/ui/StatusBadge.tsx", "StatusBadge"),
    () => import("../../ui/StatusBadge"),
    "StatusBadge",
    "display-only",
  ),
  EmptyState: entry(
    COMPONENT_ID("src/components/ui/EmptyState.tsx", "EmptyState"),
    () => import("../../ui/EmptyState"),
    "EmptyState",
    "interactive",
  ),
  WorkspaceState: entry(
    COMPONENT_ID("src/components/ui/WorkspaceState.tsx", "WorkspaceState"),
    () => import("../../ui/WorkspaceState"),
    "WorkspaceState",
    "display-only",
  ),
  WorkspacePanel: entry(
    COMPONENT_ID("src/components/ui/WorkspacePanel.tsx", "WorkspacePanel"),
    () => import("../../ui/WorkspacePanel"),
    "WorkspacePanel",
    "display-only",
    { cardPreview: false },
  ),
  PageHeader: entry(
    COMPONENT_ID("src/components/ui/PageHeader.tsx", "PageHeader"),
    () => import("../../ui/PageHeader"),
    "PageHeader",
    "interactive",
    { cardPreview: false },
  ),
  DataCard: entry(
    COMPONENT_ID("src/components/ui/DataCard.tsx", "DataCard"),
    () => import("../../ui/DataCard"),
    "DataCard",
    "display-only",
  ),
  CollapsibleSection: entry(
    COMPONENT_ID("src/components/ui/CollapsibleSection.tsx", "CollapsibleSection"),
    () => import("../../ui/CollapsibleSection"),
    "CollapsibleSection",
    "interactive",
  ),
  AgentIcon: entry(
    COMPONENT_ID("src/components/ui/AgentIcon.tsx", "AgentIcon"),
    () => import("../../ui/AgentIcon"),
    "AgentIcon",
    "display-only",
  ),
  PointerClickIcon: entry(
    COMPONENT_ID("src/components/ui/PointerClickIcon.tsx", "PointerClickIcon"),
    () => import("../../ui/PointerClickIcon"),
    "PointerClickIcon",
    "display-only",
  ),
  FileList: entry(
    COMPONENT_ID("src/components/files/FileList.tsx", "FileList"),
    () => import("../../files/FileList"),
    "FileList",
    "interactive",
    { playground: false, cardPreview: false },
  ),
};

export const PREVIEW_REGISTRY_BY_ID: Record<string, PreviewRegistryEntry> = Object.fromEntries(
  Object.values(PREVIEW_REGISTRY).map((item) => [item.componentId, item]),
);

/** 名称兼容入口；新代码必须优先使用组件 ID。 */
export function previewEntryFor(name: string): PreviewRegistryEntry | null {
  return PREVIEW_REGISTRY[name] ?? null;
}

/** 按稳定组件 ID 匹配预览；找不到时回退名称兼容，且只允许已登记名称。 */
export function previewEntryForAsset(componentId: string, name: string): PreviewRegistryEntry | null {
  return PREVIEW_REGISTRY_BY_ID[componentId] ?? PREVIEW_REGISTRY[name] ?? null;
}

export function defaultScenario(entryValue: PreviewRegistryEntry): PreviewScenario {
  return entryValue.scenarios[0];
}

export function findScenario(entryValue: PreviewRegistryEntry, scenarioId: string): PreviewScenario {
  return entryValue.scenarios.find((scenario) => scenario.scenarioId === scenarioId) ?? entryValue.scenarios[0];
}

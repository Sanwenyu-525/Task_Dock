//! 内置组件预览注册表（唯一白名单）。
//!
//! 安全约束：`import()` 路径全部是静态字符串字面量，禁止根据数据库、用户输入或
//! 组件名称拼接路径。未登记在表里的组件只能显示元数据，不会尝试执行任何模块。

import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import { SCENARIOS } from "./scenarios";
import type { PreviewComponentEntry, PreviewScenario } from "./types";

type AnyComponent = ComponentType<any>;

export interface PreviewRegistryEntry extends PreviewComponentEntry {
  Component: LazyExoticComponent<AnyComponent>;
}

const entry = (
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
  Select: entry(() => import("../../ui/Select"), "Select", "interactive"),
  Combobox: entry(() => import("../../ui/Combobox"), "Combobox", "interactive"),
  NumberInput: entry(() => import("../../ui/NumberInput"), "NumberInput", "interactive"),
  SearchField: entry(() => import("../../ui/SearchField"), "SearchField", "interactive"),
  DatePicker: entry(() => import("../../ui/DatePicker"), "DatePicker", "interactive"),
  DateTimePicker: entry(() => import("../../ui/DateTimePicker"), "DateTimePicker", "interactive"),
  Checkbox: entry(named(() => import("../../ui/Toggle"), "Checkbox"), "Checkbox", "interactive"),
  Switch: entry(named(() => import("../../ui/Toggle"), "Switch"), "Switch", "interactive"),
  SplitButton: entry(() => import("../../ui/SplitButton"), "SplitButton", "interactive"),
  Dialog: entry(named(() => import("../../ui/Dialog"), "Dialog"), "Dialog", "interactive", {
    playground: true,
  }),
  ConfirmDialog: entry(named(() => import("../../ui/Dialog"), "ConfirmDialog"), "ConfirmDialog", "interactive", {
    playground: true,
  }),
  Popover: entry(() => import("../../ui/Popover"), "Popover", "interactive", { playground: true }),
  DropdownMenu: entry(() => import("../../ui/DropdownMenu"), "DropdownMenu", "interactive"),
  Tooltip: entry(() => import("../../ui/Tooltip"), "Tooltip", "interactive", { playground: true }),
  SectionTabs: entry(() => import("../../ui/SectionTabs"), "SectionTabs", "interactive", { playground: true }),
  SectionNavigation: entry(() => import("../../ui/SectionNavigation"), "SectionNavigation", "interactive", {
    playground: true,
    cardPreview: false,
  }),
  StatusBadge: entry(() => import("../../ui/StatusBadge"), "StatusBadge", "display-only"),
  EmptyState: entry(() => import("../../ui/EmptyState"), "EmptyState", "interactive"),
  WorkspaceState: entry(() => import("../../ui/WorkspaceState"), "WorkspaceState", "display-only"),
  WorkspacePanel: entry(() => import("../../ui/WorkspacePanel"), "WorkspacePanel", "display-only", {
    cardPreview: false,
  }),
  PageHeader: entry(() => import("../../ui/PageHeader"), "PageHeader", "interactive", { cardPreview: false }),
  DataCard: entry(() => import("../../ui/DataCard"), "DataCard", "display-only"),
  CollapsibleSection: entry(() => import("../../ui/CollapsibleSection"), "CollapsibleSection", "interactive"),
  AgentIcon: entry(() => import("../../ui/AgentIcon"), "AgentIcon", "display-only"),
  PointerClickIcon: entry(() => import("../../ui/PointerClickIcon"), "PointerClickIcon", "display-only"),
};

export function previewEntryFor(name: string): PreviewRegistryEntry | null {
  return PREVIEW_REGISTRY[name] ?? null;
}

export function defaultScenario(entryValue: PreviewRegistryEntry): PreviewScenario {
  return entryValue.scenarios[0];
}

export function findScenario(entryValue: PreviewRegistryEntry, scenarioId: string): PreviewScenario {
  return entryValue.scenarios.find((scenario) => scenario.scenarioId === scenarioId) ?? entryValue.scenarios[0];
}

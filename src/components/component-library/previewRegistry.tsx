//! 内置组件预览注册表（白名单）。
//!
//! 安全约束：`import()` 路径全部是静态字符串字面量，**不允许**根据数据库、用户输入
//! 或组件名称拼接路径。未登记在表里的组件只能显示元数据，不会尝试执行任何模块。

import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import { PREVIEW_FIXTURES, type PreviewFixture } from "./previewFixtures";

// 组件的 Props 各不相同；注册表只负责加载与渲染，统一按其真实 Props 传入
// fixture（由各组件源码决定），这里用宽类型承接，避免为 25 个组件复制 Props。
type AnyComponent = ComponentType<any>;

export interface PreviewRegistryEntry {
  Component: LazyExoticComponent<AnyComponent>;
  fixture: PreviewFixture;
  /** 适配器自管状态时，Playground 的改动不会反映到预览，需如实隐藏。 */
  playground: boolean;
  /** 页面级外壳不适配小卡片：卡片只给提示，详情页才真实渲染。 */
  cardPreview: boolean;
}

const entry = (
  loader: () => Promise<{ default: AnyComponent }>,
  name: string,
  options: { playground?: boolean; cardPreview?: boolean } = {},
): PreviewRegistryEntry => ({
  Component: lazy(loader),
  fixture: PREVIEW_FIXTURES[name] ?? { props: {} },
  playground: options.playground ?? true,
  cardPreview: options.cardPreview ?? true,
});

const named = <T extends Record<string, AnyComponent>>(
  loader: () => Promise<T>,
  key: keyof T,
): (() => Promise<{ default: AnyComponent }>) => {
  return () => loader().then((module) => ({ default: module[key] }));
};

export const PREVIEW_REGISTRY: Record<string, PreviewRegistryEntry> = {
  Select: entry(() => import("../ui/Select"), "Select"),
  Combobox: entry(() => import("../ui/Combobox"), "Combobox"),
  NumberInput: entry(() => import("../ui/NumberInput"), "NumberInput"),
  SearchField: entry(() => import("../ui/SearchField"), "SearchField"),
  DatePicker: entry(() => import("../ui/DatePicker"), "DatePicker"),
  DateTimePicker: entry(() => import("../ui/DateTimePicker"), "DateTimePicker"),
  Checkbox: entry(named(() => import("../ui/Toggle"), "Checkbox"), "Checkbox"),
  Switch: entry(named(() => import("../ui/Toggle"), "Switch"), "Switch"),
  SplitButton: entry(() => import("../ui/SplitButton"), "SplitButton"),
  Dialog: entry(named(() => import("../ui/Dialog"), "Dialog"), "Dialog", { playground: false }),
  ConfirmDialog: entry(named(() => import("../ui/Dialog"), "ConfirmDialog"), "ConfirmDialog", {
    playground: false,
  }),
  Popover: entry(() => import("../ui/Popover"), "Popover", { playground: false }),
  DropdownMenu: entry(() => import("../ui/DropdownMenu"), "DropdownMenu"),
  Tooltip: entry(() => import("../ui/Tooltip"), "Tooltip"),
  SectionTabs: entry(() => import("../ui/SectionTabs"), "SectionTabs", { playground: false }),
  SectionNavigation: entry(() => import("../ui/SectionNavigation"), "SectionNavigation", {
    playground: false,
    cardPreview: false,
  }),
  StatusBadge: entry(() => import("../ui/StatusBadge"), "StatusBadge"),
  EmptyState: entry(() => import("../ui/EmptyState"), "EmptyState"),
  WorkspaceState: entry(() => import("../ui/WorkspaceState"), "WorkspaceState"),
  WorkspacePanel: entry(() => import("../ui/WorkspacePanel"), "WorkspacePanel", { cardPreview: false }),
  PageHeader: entry(() => import("../ui/PageHeader"), "PageHeader", { cardPreview: false }),
  DataCard: entry(() => import("../ui/DataCard"), "DataCard"),
  CollapsibleSection: entry(() => import("../ui/CollapsibleSection"), "CollapsibleSection"),
  AgentIcon: entry(() => import("../ui/AgentIcon"), "AgentIcon"),
  PointerClickIcon: entry(() => import("../ui/PointerClickIcon"), "PointerClickIcon"),
};

export function previewEntryFor(name: string): PreviewRegistryEntry | null {
  return PREVIEW_REGISTRY[name] ?? null;
}

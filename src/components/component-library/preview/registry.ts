//! 内置组件预览注册表（唯一白名单）。
//!
//! 安全约束：`import()` 路径全部是静态字符串字面量，禁止根据数据库、用户输入或
//! 组件名称拼接路径。未登记在表里的组件只能显示元数据，不会尝试执行任何模块。
//!
//! V3.1.2 起注册表以稳定组件 ID 为唯一键构建：
//! - 注册声明、场景表与查询都不以名称作为键；
//! - 重复 ID、缺少场景、ID 与声明路径不一致在构建时直接失败；
//! - 名称只用于展示与旧 Manifest 迁移。

import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import { PREVIEW_COMPONENT_ID } from "./componentIds";
import { buildScenarioTable, SCENARIOS } from "./scenarios";
import type { PreviewComponentEntry, PreviewScenario } from "./types";

type AnyComponent = ComponentType<any>;

export interface PreviewRegistryEntry extends PreviewComponentEntry {
  Component: LazyExoticComponent<AnyComponent>;
}

/** 单条注册声明：唯一键是 componentId，名称仅展示。 */
export interface PreviewRegistration {
  componentId: string;
  load: () => Promise<{ default: AnyComponent }>;
  name: string;
  interaction: PreviewComponentEntry["interaction"];
  playground?: boolean;
  cardPreview?: boolean;
  /** 仅测试/受控扩展使用；生产注册必须从 SCENARIOS 取场景。 */
  scenarios?: PreviewScenario[];
}

const named = <T extends Record<string, AnyComponent>>(
  loader: () => Promise<T>,
  key: keyof T,
): (() => Promise<{ default: AnyComponent }>) => {
  return () => loader().then((module) => ({ default: module[key] }));
};

export function componentModulePath(componentId: string): string {
  const match = /^taskdock:(.+)#([^#]+)$/.exec(componentId);
  if (!match) throw new Error(`非法稳定组件 ID：${componentId}`);
  return match[1];
}

function buildEntry(
  registration: PreviewRegistration,
  scenariosTable: Record<string, PreviewScenario[]>,
): PreviewRegistryEntry {
  const modulePath = componentModulePath(registration.componentId);
  const scenarios = registration.scenarios ?? scenariosTable[registration.componentId];
  if (!scenarios?.length) {
    throw new Error(`组件 ${registration.componentId} 缺少预览场景`);
  }
  return {
    componentId: registration.componentId,
    modulePath,
    name: registration.name,
    load: registration.load,
    Component: lazy(registration.load),
    interaction: registration.interaction,
    scenarios,
    playground: registration.playground ?? true,
    cardPreview: registration.cardPreview ?? true,
  };
}

/**
 * 真实注册表构建函数：稳定 ID 唯一键，重复 ID 或缺少场景直接抛错。
 * 同名不同路径组件可以同时登记，只要 componentId 不同。
 */
export function buildPreviewRegistry(
  registrations: PreviewRegistration[],
  scenariosTable: Record<string, PreviewScenario[]> = SCENARIOS,
): Record<string, PreviewRegistryEntry> {
  const byId: Record<string, PreviewRegistryEntry> = {};
  for (const registration of registrations) {
    if (byId[registration.componentId]) {
      throw new Error(`预览注册表存在重复的稳定组件 ID：${registration.componentId}`);
    }
    byId[registration.componentId] = buildEntry(registration, scenariosTable);
  }
  return byId;
}

/** 生产注册声明：对象数组，键由 componentId 决定，不依赖名称。 */
export const PREVIEW_REGISTRATIONS: PreviewRegistration[] = [
  {
    componentId: PREVIEW_COMPONENT_ID.Select,
    load: () => import("../../ui/Select"),
    name: "Select",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Combobox,
    load: () => import("../../ui/Combobox"),
    name: "Combobox",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.NumberInput,
    load: () => import("../../ui/NumberInput"),
    name: "NumberInput",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.SearchField,
    load: () => import("../../ui/SearchField"),
    name: "SearchField",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DatePicker,
    load: () => import("../../ui/DatePicker"),
    name: "DatePicker",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DateTimePicker,
    load: () => import("../../ui/DateTimePicker"),
    name: "DateTimePicker",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DateTimeDualPicker,
    load: () => import("../../ui/DateTimeDualPicker"),
    name: "DateTimeDualPicker",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DateTimePlannerPicker,
    load: () => import("../../ui/DateTimePlannerPicker"),
    name: "DateTimePlannerPicker",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DateTimeCapsulePicker,
    load: () => import("../../ui/DateTimeCapsulePicker"),
    name: "DateTimeCapsulePicker",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Checkbox,
    load: named(() => import("../../ui/Toggle"), "Checkbox"),
    name: "Checkbox",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Switch,
    load: named(() => import("../../ui/Toggle"), "Switch"),
    name: "Switch",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.MotionCheck,
    load: () => import("../../ui/MotionCheck"),
    name: "MotionCheck",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.MotionBackButton,
    load: () => import("../../ui/MotionBackButton"),
    name: "MotionBackButton",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.BootSplash,
    load: () => import("../../ui/BootSplash"),
    name: "BootSplash",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.SplitButton,
    load: () => import("../../ui/SplitButton"),
    name: "SplitButton",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Dialog,
    load: named(() => import("../../ui/Dialog"), "Dialog"),
    name: "Dialog",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ConfirmDialog,
    load: named(() => import("../../ui/Dialog"), "ConfirmDialog"),
    name: "ConfirmDialog",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.PromptDialog,
    load: named(() => import("../../ui/Dialog"), "PromptDialog"),
    name: "PromptDialog",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Popover,
    load: () => import("../../ui/Popover"),
    name: "Popover",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DropdownMenu,
    load: () => import("../../ui/DropdownMenu"),
    name: "DropdownMenu",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Tooltip,
    load: () => import("../../ui/Tooltip"),
    name: "Tooltip",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.SectionTabs,
    load: () => import("../../ui/SectionTabs"),
    name: "SectionTabs",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.SectionNavigation,
    load: () => import("../../ui/SectionNavigation"),
    name: "SectionNavigation",
    interaction: "interactive",
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.StatusBadge,
    load: () => import("../../ui/StatusBadge"),
    name: "StatusBadge",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ExpandableSideNavigation,
    load: () => import("../../ui/ExpandableSideNavigation"),
    name: "ExpandableSideNavigation",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.PrimarySideNav,
    load: () => import("../../ui/PrimarySideNav"),
    name: "PrimarySideNav",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.EmptyState,
    load: () => import("../../ui/EmptyState"),
    name: "EmptyState",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkspaceState,
    load: () => import("../../ui/WorkspaceState"),
    name: "WorkspaceState",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkspacePanel,
    load: () => import("../../ui/WorkspacePanel"),
    name: "WorkspacePanel",
    interaction: "display-only",
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.PageHeader,
    load: () => import("../../ui/PageHeader"),
    name: "PageHeader",
    interaction: "interactive",
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.DataCard,
    load: () => import("../../ui/DataCard"),
    name: "DataCard",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.CollapsibleSection,
    load: () => import("../../ui/CollapsibleSection"),
    name: "CollapsibleSection",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ChapterRow,
    load: () => import("../../ui/ChapterRow"),
    name: "ChapterRow",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.VolumeRow,
    load: () => import("../../ui/VolumeRow"),
    name: "VolumeRow",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.AgentIcon,
    load: () => import("../../ui/AgentIcon"),
    name: "AgentIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.HomeChartIcon,
    load: named(() => import("../../ui/NavIcons"), "HomeChartIcon"),
    name: "HomeChartIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkbenchWindowIcon,
    load: named(() => import("../../ui/NavIcons"), "WorkbenchWindowIcon"),
    name: "WorkbenchWindowIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.AppsBoxIcon,
    load: named(() => import("../../ui/NavIcons"), "AppsBoxIcon"),
    name: "AppsBoxIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ComponentHiveIcon,
    load: named(() => import("../../ui/NavIcons"), "ComponentHiveIcon"),
    name: "ComponentHiveIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WidgetCardsIcon,
    load: named(() => import("../../ui/NavIcons"), "WidgetCardsIcon"),
    name: "WidgetCardsIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkflowRouteIcon,
    load: named(() => import("../../ui/NavIcons"), "WorkflowRouteIcon"),
    name: "WorkflowRouteIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.PointerClickIcon,
    load: () => import("../../ui/PointerClickIcon"),
    name: "PointerClickIcon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.FileList,
    load: () => import("../../files/FileList"),
    name: "FileList",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.FilePaneMenu,
    load: () => import("../../files/FilePaneMenu"),
    name: "FilePaneMenu",
    interaction: "interactive",
    playground: false,
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ClipboardItemCard,
    load: () => import("../../clipboard/ClipboardItemCard"),
    name: "ClipboardItemCard",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ClipboardGroupCard,
    load: () => import("../../clipboard/ClipboardGroupCard"),
    name: "ClipboardGroupCard",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkspaceNavigation,
    load: () => import("../../../workbench/WorkspaceNavigation"),
    name: "WorkspaceNavigation",
    interaction: "interactive",
    playground: false,
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Toast,
    load: () => import("../../Toast"),
    name: "Toast",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WorkbenchThemeMenu,
    load: () => import("../../../workbench/WorkbenchThemeMenu"),
    name: "WorkbenchThemeMenu",
    interaction: "interactive",
    playground: false,
    cardPreview: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.ShelfPanel,
    load: () => import("../../shelf/ShelfPanel"),
    name: "ShelfPanel",
    interaction: "interactive",
    playground: false,
  },
  {
    componentId: PREVIEW_COMPONENT_ID.GroupBoardCard,
    load: named(() => import("../../ui/GroupBoardSection"), "GroupBoardCard"),
    name: "GroupBoardCard",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.GroupBoardSunken,
    load: named(() => import("../../ui/GroupBoardSection"), "GroupBoardSunken"),
    name: "GroupBoardSunken",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.Spinner,
    load: () => import("../../ui/Spinner"),
    name: "Spinner",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.LoadingState,
    load: () => import("../../ui/LoadingState"),
    name: "LoadingState",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.WebsiteFavicon,
    load: () => import("../../ui/WebsiteFavicon"),
    name: "WebsiteFavicon",
    interaction: "display-only",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.InlineDisclosure,
    load: named(() => import("../../ui/InlineDisclosure"), "InlineDisclosure"),
    name: "InlineDisclosure",
    interaction: "interactive",
  },
  {
    componentId: PREVIEW_COMPONENT_ID.TextNavigationButton,
    load: () => import("../../ui/TextNavigationButton"),
    name: "TextNavigationButton",
    interaction: "interactive",
  },
];

/** 生产注册表：稳定 ID 唯一键。 */
export const PREVIEW_REGISTRY: Record<string, PreviewRegistryEntry> =
  buildPreviewRegistry(PREVIEW_REGISTRATIONS);

/** 显式别名：查询代码只按稳定 ID。 */
export const PREVIEW_REGISTRY_BY_ID: Record<string, PreviewRegistryEntry> = PREVIEW_REGISTRY;

/** 测试/受控扩展入口：必须显式传入场景，绝不按名称借用。 */
export function createPreviewEntry(
  componentId: string,
  loader: () => Promise<{ default: AnyComponent }>,
  name: string,
  interaction: PreviewComponentEntry["interaction"],
  options: { playground?: boolean; cardPreview?: boolean; scenarios?: PreviewScenario[] } = {},
): PreviewRegistryEntry {
  return buildEntry(
    { componentId, load: loader, name, interaction, ...options },
    {},
  );
}

/**
 * 旧 Manifest 迁移表：V2 的资产 id 是组件名，没有稳定 ID。
 * 只允许下列明确的旧 id → 稳定 ID 映射；路径不一致时拒绝迁移。
 * 不在此表的旧 id 一律没有预览，绝不按名称回退。
 */
export const LEGACY_PREVIEW_MIGRATIONS: Record<string, string> = {
  Select: PREVIEW_COMPONENT_ID.Select,
  Combobox: PREVIEW_COMPONENT_ID.Combobox,
  NumberInput: PREVIEW_COMPONENT_ID.NumberInput,
  SearchField: PREVIEW_COMPONENT_ID.SearchField,
  DatePicker: PREVIEW_COMPONENT_ID.DatePicker,
  DateTimePicker: PREVIEW_COMPONENT_ID.DateTimePicker,
  Checkbox: PREVIEW_COMPONENT_ID.Checkbox,
  Switch: PREVIEW_COMPONENT_ID.Switch,
  MotionCheck: PREVIEW_COMPONENT_ID.MotionCheck,
  MotionBackButton: PREVIEW_COMPONENT_ID.MotionBackButton,
  BootSplash: PREVIEW_COMPONENT_ID.BootSplash,
  SplitButton: PREVIEW_COMPONENT_ID.SplitButton,
  Dialog: PREVIEW_COMPONENT_ID.Dialog,
  ConfirmDialog: PREVIEW_COMPONENT_ID.ConfirmDialog,
  Popover: PREVIEW_COMPONENT_ID.Popover,
  DropdownMenu: PREVIEW_COMPONENT_ID.DropdownMenu,
  Tooltip: PREVIEW_COMPONENT_ID.Tooltip,
  SectionTabs: PREVIEW_COMPONENT_ID.SectionTabs,
  SectionNavigation: PREVIEW_COMPONENT_ID.SectionNavigation,
  StatusBadge: PREVIEW_COMPONENT_ID.StatusBadge,
  EmptyState: PREVIEW_COMPONENT_ID.EmptyState,
  WorkspaceState: PREVIEW_COMPONENT_ID.WorkspaceState,
  WorkspacePanel: PREVIEW_COMPONENT_ID.WorkspacePanel,
  PageHeader: PREVIEW_COMPONENT_ID.PageHeader,
  DataCard: PREVIEW_COMPONENT_ID.DataCard,
  CollapsibleSection: PREVIEW_COMPONENT_ID.CollapsibleSection,
  AgentIcon: PREVIEW_COMPONENT_ID.AgentIcon,
  PointerClickIcon: PREVIEW_COMPONENT_ID.PointerClickIcon,
  FileList: PREVIEW_COMPONENT_ID.FileList,
};

/**
 * 按稳定 ID 匹配预览；`modulePath` 用于旧 Manifest 迁移与路径一致性校验。
 * 命中不到明确稳定 ID 或迁移项时返回 null，不按组件名借用其他预览。
 */
export function previewEntryForAsset(
  componentId: string,
  modulePath?: string,
): PreviewRegistryEntry | null {
  const direct = PREVIEW_REGISTRY_BY_ID[componentId];
  if (direct) {
    if (modulePath && direct.modulePath !== modulePath.replace(/\\/g, "/")) return null;
    return direct;
  }
  const legacyTarget = LEGACY_PREVIEW_MIGRATIONS[componentId];
  if (!legacyTarget) return null;
  const migrated = PREVIEW_REGISTRY_BY_ID[legacyTarget];
  if (!migrated) return null;
  if (modulePath && migrated.modulePath !== modulePath.replace(/\\/g, "/")) return null;
  return migrated;
}

export function defaultScenario(entryValue: PreviewRegistryEntry): PreviewScenario {
  return entryValue.scenarios[0];
}

export function findScenario(entryValue: PreviewRegistryEntry, scenarioId: string): PreviewScenario {
  return entryValue.scenarios.find((scenario) => scenario.scenarioId === scenarioId) ?? entryValue.scenarios[0];
}

export { buildScenarioTable };

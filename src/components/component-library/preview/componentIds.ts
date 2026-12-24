//! 内置预览组件的稳定 ID 表。
//!
//! 场景定义、注册声明与查找都以稳定 ID 为键；名称只用于展示和旧 Manifest 迁移。
//! `taskdock:<modulePath>#<symbol>` 与组件发现脚本生成的 stableKey 保持一致。

export const previewComponentId = (modulePath: string, symbol: string) =>
  `taskdock:${modulePath}#${symbol}`;

export const PREVIEW_COMPONENT_ID = {
  Select: previewComponentId("src/components/ui/Select.tsx", "Select"),
  Combobox: previewComponentId("src/components/ui/Combobox.tsx", "Combobox"),
  NumberInput: previewComponentId("src/components/ui/NumberInput.tsx", "NumberInput"),
  SearchField: previewComponentId("src/components/ui/SearchField.tsx", "SearchField"),
  DatePicker: previewComponentId("src/components/ui/DatePicker.tsx", "DatePicker"),
  DateTimePicker: previewComponentId(
    "src/components/ui/DateTimePicker.tsx",
    "DateTimePicker",
  ),
  DateTimeDualPicker: previewComponentId(
    "src/components/ui/DateTimeDualPicker.tsx",
    "DateTimeDualPicker",
  ),
  DateTimePlannerPicker: previewComponentId(
    "src/components/ui/DateTimePlannerPicker.tsx",
    "DateTimePlannerPicker",
  ),
  DateTimeCapsulePicker: previewComponentId(
    "src/components/ui/DateTimeCapsulePicker.tsx",
    "DateTimeCapsulePicker",
  ),
  Checkbox: previewComponentId("src/components/ui/Toggle.tsx", "Checkbox"),
  Switch: previewComponentId("src/components/ui/Toggle.tsx", "Switch"),
  MotionCheck: previewComponentId("src/components/ui/MotionCheck.tsx", "MotionCheck"),
  MotionBackButton: previewComponentId("src/components/ui/MotionBackButton.tsx", "MotionBackButton"),
  SplitButton: previewComponentId("src/components/ui/SplitButton.tsx", "SplitButton"),
  Dialog: previewComponentId("src/components/ui/Dialog.tsx", "Dialog"),
  ConfirmDialog: previewComponentId("src/components/ui/Dialog.tsx", "ConfirmDialog"),
  PromptDialog: previewComponentId("src/components/ui/Dialog.tsx", "PromptDialog"),
  Popover: previewComponentId("src/components/ui/Popover.tsx", "Popover"),
  DropdownMenu: previewComponentId("src/components/ui/DropdownMenu.tsx", "DropdownMenu"),
  Tooltip: previewComponentId("src/components/ui/Tooltip.tsx", "Tooltip"),
  SectionTabs: previewComponentId("src/components/ui/SectionTabs.tsx", "SectionTabs"),
  SectionNavigation: previewComponentId(
    "src/components/ui/SectionNavigation.tsx",
    "SectionNavigation",
  ),
  ExpandableSideNavigation: previewComponentId("src/components/ui/ExpandableSideNavigation.tsx", "ExpandableSideNavigation"),
  PrimarySideNav: previewComponentId("src/components/ui/PrimarySideNav.tsx", "PrimarySideNav"),
  StatusBadge: previewComponentId("src/components/ui/StatusBadge.tsx", "StatusBadge"),
  EmptyState: previewComponentId("src/components/ui/EmptyState.tsx", "EmptyState"),
  WorkspaceState: previewComponentId(
    "src/components/ui/WorkspaceState.tsx",
    "WorkspaceState",
  ),
  WorkspacePanel: previewComponentId(
    "src/components/ui/WorkspacePanel.tsx",
    "WorkspacePanel",
  ),
  PageHeader: previewComponentId("src/components/ui/PageHeader.tsx", "PageHeader"),
  DataCard: previewComponentId("src/components/ui/DataCard.tsx", "DataCard"),
  CollapsibleSection: previewComponentId(
    "src/components/ui/CollapsibleSection.tsx",
    "CollapsibleSection",
  ),
  ChapterRow: previewComponentId("src/components/ui/ChapterRow.tsx", "ChapterRow"),
  VolumeRow: previewComponentId("src/components/ui/VolumeRow.tsx", "VolumeRow"),
  AgentIcon: previewComponentId("src/components/ui/AgentIcon.tsx", "AgentIcon"),
  HomeChartIcon: previewComponentId(
    "src/components/ui/NavIcons.tsx",
    "HomeChartIcon",
  ),
  WorkbenchWindowIcon: previewComponentId(
    "src/components/ui/NavIcons.tsx",
    "WorkbenchWindowIcon",
  ),
  AppsBoxIcon: previewComponentId("src/components/ui/NavIcons.tsx", "AppsBoxIcon"),
  ComponentHiveIcon: previewComponentId(
    "src/components/ui/NavIcons.tsx",
    "ComponentHiveIcon",
  ),
  WidgetCardsIcon: previewComponentId(
    "src/components/ui/NavIcons.tsx",
    "WidgetCardsIcon",
  ),
  WorkflowRouteIcon: previewComponentId(
    "src/components/ui/NavIcons.tsx",
    "WorkflowRouteIcon",
  ),
  PointerClickIcon: previewComponentId(
    "src/components/ui/PointerClickIcon.tsx",
    "PointerClickIcon",
  ),
  FileList: previewComponentId("src/components/files/FileList.tsx", "FileList"),
  FilePaneMenu: previewComponentId("src/components/files/FilePaneMenu.tsx", "FilePaneMenu"),
  ClipboardItemCard: previewComponentId(
    "src/components/clipboard/ClipboardItemCard.tsx",
    "ClipboardItemCard",
  ),
  ClipboardGroupCard: previewComponentId(
    "src/components/clipboard/ClipboardGroupCard.tsx",
    "ClipboardGroupCard",
  ),
  WorkspaceNavigation: previewComponentId(
    "src/workbench/WorkspaceNavigation.tsx",
    "WorkspaceNavigation",
  ),
  Toast: previewComponentId("src/components/Toast.tsx", "Toast"),
  WorkbenchThemeMenu: previewComponentId(
    "src/workbench/WorkbenchThemeMenu.tsx",
    "WorkbenchThemeMenu",
  ),
  ShelfPanel: previewComponentId("src/components/shelf/ShelfPanel.tsx", "ShelfPanel"),
  GroupBoardCard: previewComponentId("src/components/ui/GroupBoardSection.tsx", "GroupBoardCard"),
  GroupBoardSunken: previewComponentId("src/components/ui/GroupBoardSection.tsx", "GroupBoardSunken"),
  Spinner: previewComponentId("src/components/ui/Spinner.tsx", "Spinner"),
  LoadingState: previewComponentId("src/components/ui/LoadingState.tsx", "LoadingState"),
  BootSplash: previewComponentId("src/components/ui/BootSplash.tsx", "BootSplash"),
  WebsiteFavicon: previewComponentId("src/components/ui/WebsiteFavicon.tsx", "WebsiteFavicon"),
  InlineDisclosure: previewComponentId("src/components/ui/InlineDisclosure.tsx", "InlineDisclosure"),
  TextNavigationButton: previewComponentId(
    "src/components/ui/TextNavigationButton.tsx",
    "TextNavigationButton",
  ),
} as const;

export type PreviewComponentName = keyof typeof PREVIEW_COMPONENT_ID;

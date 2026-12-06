//! 新增资产宿主独立场景，沿用生产组件与稳定 ID。
import { lazy } from "react";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import type { PreviewScenario } from "../types";
const ExpandableNavigation = lazy(() => import("../adapters/ExpandableSideNavigationAdapter"));
const FileMenu = lazy(() => import("../adapters/FilePaneMenuAdapter"));
export const assetHostScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.ExpandableSideNavigation]: [false, true].map((collapsed) => ({
    scenarioId: collapsed ? "collapsed" : "default", title: collapsed ? "全部折叠" : "展开公共组件",
    description: "真实 ExpandableSideNavigation，展开与选择只更新本场景状态。",
    initialProps: { collapsed }, Adapter: ExpandableNavigation,
    contextRequirements: ["theme", "locale", "host-state"], mode: "interactive",
    expectedInteractions: [{ id: "expand", label: "展开文件模块", kind: "click", observable: "展开分组 files" }],
  })),
  [PREVIEW_COMPONENT_ID.FilePaneMenu]: [false, true].map((blank) => ({
    scenarioId: blank ? "blank" : "file", title: blank ? "文件窗格空白菜单" : "文件窗格文件菜单",
    description: "FilePane 实际复用的菜单宿主；菜单项由 Adapter 注入，选择仅更新本场景状态和日志，不代表完整文件菜单。",
    initialProps: { blank }, Adapter: FileMenu,
    contextRequirements: ["theme", "locale", "portal", "overlay-stack", "host-state"], mode: "interactive",
    expectedInteractions: [{ id: "select", label: blank ? "打开菜单并选择「新建示例文件夹」" : "打开菜单并选择「复制示例文件」", kind: "click", observable: blank ? "预览内存操作：new-folder" : "预览内存操作：copy" }],
  })),
};

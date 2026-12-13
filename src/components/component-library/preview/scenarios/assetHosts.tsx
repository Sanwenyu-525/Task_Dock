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
    description: "FilePane 实际使用的生产菜单宿主与生产菜单构造；仅演示菜单局部，所有动作写本实例日志。",
    initialProps: { blank }, Adapter: FileMenu,
    contextRequirements: ["theme", "locale", "portal", "overlay-stack", "host-state"], mode: "interactive",
    expectedInteractions: [{ id: "open", label: "打开菜单并选择动作", kind: "click", observable: "预览内存操作" }],
  })),
};

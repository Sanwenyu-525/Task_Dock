//! 受控业务组件预览场景：只声明演示契约，Adapter 由 React.lazy 按需加载。
//!
//! FileList 只有进入详情预览时才加载真实组件与 files.css；目录卡片不加载运行时。

import { lazy } from "react";

import type { PreviewContextRequirement, PreviewScenario } from "../types";

const FileListAdapter = lazy(() => import("../adapters/FileListAdapter"));
const ClipboardItemCardAdapter = lazy(() => import("../adapters/ClipboardItemCardAdapter"));
const ClipboardGroupCardAdapter = lazy(() => import("../adapters/ClipboardGroupCardAdapter"));
const WorkspaceNavigationAdapter = lazy(() => import("../adapters/WorkspaceNavigationAdapter"));
const ToastAdapter = lazy(() => import("../adapters/ToastAdapter"));
const WorkbenchThemeMenuAdapter = lazy(() => import("../adapters/WorkbenchThemeMenuAdapter"));
const ShelfPanelAdapter = lazy(() => import("../adapters/ShelfPanelAdapter"));

const base = {
  contextRequirements: ["theme", "locale", "host-state"] as PreviewContextRequirement[],
  mode: "interactive" as const,
};

export const businessScenarios: Record<string, PreviewScenario[]> = {
  "taskdock:src/components/files/FileList.tsx#FileList": [
    {
      ...base,
      scenarioId: "default",
      title: "演示文件列表",
      description: "真实 FileList 与真实文件工作区样式，传入内存演示条目；不访问本地文件。",
      initialProps: {},
      Adapter: FileListAdapter,
      expectedInteractions: [
        { id: "select", label: "点击任意文件行", kind: "click", observable: "演示操作：选中" },
      ],
    },
    {
      ...base,
      scenarioId: "selected",
      title: "已选中 README.md",
      description: "演示选中态与激活路径；只修改预览本地状态，不访问真实文件。",
      initialProps: { initialSelectedName: "README.md" },
      Adapter: FileListAdapter,
      expectedInteractions: [
        { id: "clear", label: "点击空白处", kind: "click", observable: "演示操作：清空选择" },
      ],
    },
  ],
  "taskdock:src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard": [
    {
      ...base,
      scenarioId: "text",
      title: "文本剪贴板条目",
      description: "真实 ClipboardItemCard；演示文本条目，复制/删除等动作只记录演示反馈。",
      initialProps: { kind: "text" },
      Adapter: ClipboardItemCardAdapter,
      expectedInteractions: [
        { id: "select", label: "点击勾选按钮", kind: "click", observable: "演示操作：选中条目" },
        { id: "copy", label: "点击复制按钮", kind: "click", observable: "演示操作：复制文本" },
      ],
    },
    {
      ...base,
      scenarioId: "files",
      title: "文件条目",
      description: "真实 ClipboardItemCard 的文件类型分支；演示路径只用于展示，不访问文件系统。",
      initialProps: { kind: "files" },
      Adapter: ClipboardItemCardAdapter,
      expectedInteractions: [
        { id: "copy", label: "点击复制按钮", kind: "click", observable: "演示操作：复制文本" },
      ],
    },
  ],
  "taskdock:src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard": [
    {
      ...base,
      scenarioId: "image",
      title: "截图分组卡片",
      description: "真实 ClipboardGroupCard；演示封面计数与整组操作，不读取缩略图文件。",
      initialProps: { kind: "image" },
      Adapter: ClipboardGroupCardAdapter,
      expectedInteractions: [
        { id: "select", label: "点击勾选按钮", kind: "click", observable: "演示操作：选中分组" },
        { id: "copy", label: "点击整组复制", kind: "click", observable: "演示操作：整组复制" },
      ],
    },
    {
      ...base,
      scenarioId: "files",
      title: "文件分组卡片",
      description: "真实 ClipboardGroupCard 的文件分组分支；演示文件路径不触发真实粘贴。",
      initialProps: { kind: "files" },
      Adapter: ClipboardGroupCardAdapter,
      expectedInteractions: [
        { id: "paste", label: "点击逐项粘贴", kind: "click", observable: "演示操作：逐项粘贴" },
      ],
    },
  ],
  "taskdock:src/workbench/WorkspaceNavigation.tsx#WorkspaceNavigation": [
    {
      ...base,
      scenarioId: "novel",
      title: "小说工作空间导航",
      description: "真实 WorkspaceNavigation；演示三组小说模块，切换只改预览本地状态。",
      initialProps: { initialGroup: "story", initialModule: "characters" },
      Adapter: WorkspaceNavigationAdapter,
      expectedInteractions: [
        { id: "group", label: "点击「写作与交付」分组", kind: "click", observable: "演示操作：切换到分组 写作与交付" },
      ],
    },
    {
      ...base,
      scenarioId: "collapsed",
      title: "折叠导航",
      description: "展示真实导航折叠态；展开/收起走组件自己的状态与 aria。",
      initialProps: { initialCollapsed: true },
      Adapter: WorkspaceNavigationAdapter,
      expectedInteractions: [
        { id: "expand", label: "点击折叠切换按钮", kind: "click", observable: "演示操作：展开导航" },
      ],
    },
  ],
  "taskdock:src/components/Toast.tsx#Toast": [
    {
      ...base,
      scenarioId: "single",
      title: "单条成功提示",
      description: "真实 Toast；受控快照与关闭回调，不写全局 useUiStore。",
      initialProps: { kind: "single" },
      Adapter: ToastAdapter,
      expectedInteractions: [
        { id: "close", label: "点击关闭按钮", kind: "click", observable: "演示操作：关闭 Toast" },
      ],
    },
    {
      ...base,
      scenarioId: "stack",
      title: "四态 Toast 队列",
      description: "依次显示四种反馈。关闭当前提示可查看下一条，最后一条可演示操作按钮。",
      initialProps: { kind: "stack" },
      Adapter: ToastAdapter,
      expectedInteractions: [
        { id: "close", label: "关闭当前提示，显示下一条", kind: "click", observable: "演示操作：关闭 Toast" },
      ],
    },
  ],
  "taskdock:src/workbench/WorkbenchThemeMenu.tsx#WorkbenchThemeMenu": [
    {
      ...base,
      scenarioId: "system",
      title: "跟随系统主题菜单",
      description: "真实 WorkbenchThemeMenu 与 DropdownMenu；菜单项只改本地演示主题。",
      initialProps: { current: "system" },
      Adapter: WorkbenchThemeMenuAdapter,
      expectedInteractions: [
        { id: "open", label: "点击主题按钮", kind: "click", observable: "菜单展开" },
      ],
    },
    {
      ...base,
      scenarioId: "dark",
      title: "深色主题选中",
      description: "展示真实菜单的 radio 选中态；不写 settings。",
      initialProps: { current: "dark" },
      Adapter: WorkbenchThemeMenuAdapter,
      expectedInteractions: [
        { id: "select", label: "选择「浅色」", kind: "click", observable: "演示操作：选择主题「浅色」" },
      ],
    },
  ],
  "taskdock:src/components/shelf/ShelfPanel.tsx#ShelfPanel": [
    {
      ...base,
      contextRequirements: ["theme", "locale", "host-state"],
      scenarioId: "filled",
      title: "内存暂存架",
      description: "真实 ShelfPanel/ShelfWorkspace；内存条目、分组与统计，不执行文件桥或真实 IPC。",
      initialProps: { mode: "filled" },
      Adapter: ShelfPanelAdapter,
      expectedInteractions: [
        { id: "view", label: "切换列表/网格视图", kind: "click", observable: "演示面板切换视图" },
        { id: "select", label: "点击条目勾选", kind: "click", observable: "演示操作：选中条目" },
      ],
    },
    {
      ...base,
      contextRequirements: ["theme", "locale", "host-state"],
      scenarioId: "empty",
      title: "空暂存架",
      description: "真实 ShelfWorkspace 空态；Store 只注入空列表，不触发真实加载。",
      initialProps: { mode: "empty" },
      Adapter: ShelfPanelAdapter,
      expectedInteractions: [
        { id: "empty", label: "观察空态与添加入口", kind: "state", observable: "空暂存架提示" },
      ],
    },
  ],
};

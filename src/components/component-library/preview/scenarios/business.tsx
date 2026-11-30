//! 受控业务组件预览场景：只声明演示契约，Adapter 由 React.lazy 按需加载。
//!
//! FileList 只有进入详情预览时才加载真实组件与 files.css；目录卡片不加载运行时。

import { lazy } from "react";

import type { PreviewContextRequirement, PreviewScenario } from "../types";

const FileListAdapter = lazy(() => import("../adapters/FileListAdapter"));

const base = {
  contextRequirements: ["theme", "locale", "host-state"] as PreviewContextRequirement[],
  mode: "interactive" as const,
};

export const businessScenarios: Record<string, PreviewScenario[]> = {
  FileList: [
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
};

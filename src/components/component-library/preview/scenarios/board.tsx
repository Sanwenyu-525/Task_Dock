//! 分区卡预览场景：同一份行数据跑两种堆叠方式，用于对照卡面层级。
//!
//! 组件是纯 Props 外壳，不读写 Store / IPC / 文件系统，因此不需要 Adapter；
//! 行尾的星标只是占位符号（`aria-hidden`），不冒充可点的收藏动作。

import type { PreviewContextRequirement, PreviewScenario } from "../types";

const base = {
  contextRequirements: ["theme"] as PreviewContextRequirement[],
  mode: "interactive" as const,
};

const rows = [
  { id: "chatgpt", title: "ChatGPT", subtitle: "chatgpt.com/g/g-6af47479ec088191907a7b4…" },
  { id: "deepseek", title: "deepseek", subtitle: "chat.deepseek.com" },
  { id: "github", title: "Github", subtitle: "github.com" },
];

const actions = { id: "actions", label: "行尾星标为占位符号", kind: "state" as const, observable: "行尾显示占位星标，非真实收藏动作" };

export const boardScenarios: Record<string, PreviewScenario[]> = {
  "taskdock:src/components/ui/GroupBoardSection.tsx#GroupBoardCard": [
    {
      ...base,
      scenarioId: "default",
      title: "白卡面分区卡（生产口径）",
      description: "分区是一张白卡面，行卡透明底 + 1px 描边；与「应用与网址」看板现在的堆叠一致。",
      initialProps: {
        title: "AI",
        countLabel: "3 个网址",
        rows,
      },
      expectedInteractions: [
        { id: "collapse", label: "点击分区标题行", kind: "click", observable: "内容收起，标题行 aria-expanded 变为 false" },
        actions,
      ],
    },
    {
      ...base,
      scenarioId: "collapsed",
      title: "折叠态只剩标题行",
      description: "折叠后不渲染行卡，标题分隔线一并隐藏，卡片收成一行。",
      initialProps: { title: "github", countLabel: "2 个网址", rows, defaultCollapsed: true },
      expectedInteractions: [],
    },
  ],
  "taskdock:src/components/ui/GroupBoardSection.tsx#GroupBoardSunken": [
    {
      ...base,
      scenarioId: "default",
      title: "下沉底分区卡（候选）",
      description: "分区换成下沉底色，行卡改成白卡面浮在凹槽上；只差两处 Token 声明。",
      initialProps: {
        title: "AI",
        countLabel: "3 个网址",
        rows,
      },
      expectedInteractions: [
        { id: "collapse", label: "点击分区标题行", kind: "click", observable: "内容收起，标题行 aria-expanded 变为 false" },
        actions,
      ],
    },
    {
      ...base,
      scenarioId: "empty",
      title: "空分区提示",
      description: "没有行卡时显示虚线空态提示，不出现空白卡身。",
      initialProps: { title: "未分组", countLabel: "0 个网址", rows: [], emptyHint: "这个分区还没有网址" },
      expectedInteractions: [],
    },
  ],
};
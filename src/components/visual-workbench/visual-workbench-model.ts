//! Visual Workbench 的纯展示常量与格式化函数。

import type { VisualLink } from "../../lib/collab";

export const KIND_LABEL: Record<string, string> = {
  flowchart: "流程图",
  architecture: "架构图",
  dataflow: "数据流图",
  prototype: "交互式原型",
  bug_annotation: "Bug 标注",
  static_image: "静态图片",
  diff: "版本对比",
};

export const LINK_KIND_LABEL: Record<VisualLink["targetKind"], string> = {
  issue: "需求 / Bug",
  collab_plan: "协作方案",
  task: "任务",
  planning_feature: "计划特性",
  workspace_item: "事项",
};

export const RELATION_LABEL: Record<VisualLink["relation"], string> = {
  related: "相关",
  evidence_for: "证据",
  illustrates: "说明",
  implements: "实现",
};

export type CreateKind = "flowchart" | "architecture" | "dataflow" | "prototype";

export const CREATE_OPTIONS = [
  { value: "flowchart" as const, label: "流程图" },
  { value: "architecture" as const, label: "架构图" },
  { value: "dataflow" as const, label: "数据流图" },
  { value: "prototype" as const, label: "交互式原型" },
];

export const FILTER_OPTIONS = [
  ...CREATE_OPTIONS,
  { value: "static_image", label: KIND_LABEL.static_image },
  { value: "bug_annotation", label: KIND_LABEL.bug_annotation },
  { value: "diff", label: KIND_LABEL.diff },
];

export function formatTime(value: string) {
  return value ? value.slice(0, 19).replace("T", " ") : "—";
}

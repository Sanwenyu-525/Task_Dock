//! Visual Workbench 的纯展示常量与格式化函数。

import type { VisualLink } from "../../lib/collab";
import { formatLocalizedDateTime } from "../../i18n/format";
import { STATUS_DEFINITIONS } from "../../workbench/creative/development/lifecycle/lifecycleStatus";
import { statusLabel } from "../../workbench/creative/development/ui";
import type { VisualSourceFeature } from "../../store/workspaceVisualFocus";

export interface VisualWorkbenchPanelProps {
  workspaceProjectId: string;
  projectName?: string;
  immersiveMode?: boolean;
  onToggleImmersive?: () => void;
  onOpenWorkspaceItem?: (itemId: string, documentId: string) => Promise<boolean>;
  onOpenPlanningFeature?: (
    featureId: string, planningProjectId: string | undefined, documentId: string, isCurrent: () => boolean,
  ) => Promise<boolean>;
  /** 同一跳转 token 只消费一次。来源仅在其指向的文档中显示。 */
  focusDocumentRequest?: { token: number; documentId: string; origin?: "linked-return"; sourceFeature?: VisualSourceFeature } | null;
  onFocusConsumed?: (token: number) => void;
  registerLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void;
}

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
  planning_feature: "功能",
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return formatLocalizedDateTime(value, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }) || "—";
}

export function linkStatusLabel(kind: VisualLink["targetKind"], status: string) {
  if (!status) return "—";
  if (kind === "workspace_item") return statusLabel(status);
  const definitions = STATUS_DEFINITIONS[kind === "planning_feature" ? "feature" : kind];
  return definitions?.find(([value]) => value === status)?.[1] ?? status;
}

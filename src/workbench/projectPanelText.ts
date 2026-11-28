//! 项目工作空间里跨面板共用的领域文案与轻量格式化。
//!
//! 从 ProjectWorkspacePanel 拆出：任务关联页与设置页各自成组件后，仍需要同一套
//! 「事项叫什么」「协同流程叫什么」的措辞，避免每个面板各写一份 kind 三元表达式。

import type { WorkspaceKind } from "../lib/bridge";
import { WORKSPACE_PROFILES, type WorkspaceProfile } from "../workspace/workspaceProfiles";

export const KIND_OPTIONS: { value: WorkspaceKind; label: string }[] = (
  Object.values(WORKSPACE_PROFILES) as WorkspaceProfile[]
).map((p) => ({ value: p.kind, label: p.label }));

/** 共享模块里会复用的领域文案：避免在 JSX 里散落 kind 三元表达式。 */
export const TASK_LINK_SUBJECT: Record<WorkspaceKind, string> = {
  development: "开发事项",
  game: "游戏制作",
  ai_comic: "漫剧制作",
  novel: "写作",
  general: "项目事项",
};

export const SETTINGS_COOP_PROCESS: Record<WorkspaceKind, string> = {
  development: "开发流程",
  game: "游戏制作流程",
  ai_comic: "漫剧制作流程",
  novel: "写作流程",
  general: "项目流程",
};

/** 任务关联表里的日期只到天，避免长格式把「截止 / 更新」列撑爆。 */
export function formatTaskDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("zh-CN");
}

/** 任务优先级 1/2/3 → 高/中/低；其他值按原数字显示，不猜语义。 */
export function taskPriorityLabel(priority: number): string {
  if (priority === 1) return "高";
  if (priority === 2) return "中";
  if (priority === 3) return "低";
  return String(priority);
}

/** 事项状态 → 中文标签；未知状态按原值显示，不猜语义。 */
export const ITEM_STATUS_LABEL: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  blocked: "受阻",
  done: "完成",
  archived: "归档",
};

/** 概览数字统一用千分位；小说口径只统计字数，不做万/亿缩写。 */
export function formatWordCount(value: number): string {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)).toLocaleString("zh-CN") : "0";
}

//! 跨模块复用的状态 / 类型映射：只登记「同一语义、两处以上各写一套」的表。
//!
//! 判据与 `formatBytes` 那批一致：**语义相同才合并**，只是名字撞上的不合并。
//! 例如 `CATEGORY_LABELS` 在动作中心、胶囊轨道、项目能力、应用分类各有一份，
//! 值域与含义完全不同；`statusTone` 在开发看板、游戏交接、时间线、移动同步里
//! 也各有自己的状态词表——这些都属于「同名不同义」，留原处。
//!
//! 本文件不 import `components/`：tone 只给语义名，组件侧用 `StatusTone`
//! 接收时天然兼容（本文件的值域是它的子集）。

import type { ShelfKind } from "./contracts/models";
import type { ExternalMcpServer } from "./bridge";

/** 服务连接状态的语义色调（`StatusTone` 的子集：成功 / 失败 / 中性）。 */
export type ServiceStatusTone = "neutral" | "success" | "danger";

/** 外部服务（MCP Server）的徽标色调：人工停用的一律中性，不显示成「失败」。
 *  列表与详情栏共用，避免两处各写一份 switch 后又漂移。 */
export function mcpServerTone(status: ExternalMcpServer["status"], enabled: boolean): ServiceStatusTone {
  if (!enabled || status === "disabled") return "neutral";
  if (status === "ok") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}

/** 剪贴板条目类型的可读名：列表、详情栏、组件库预览三处共用同一套词。 */
export const SHELF_KIND_LABELS: Readonly<Record<ShelfKind, string>> = {
  file: "文件",
  image: "图片",
  folder: "文件夹",
  link: "链接",
  text: "文本",
};

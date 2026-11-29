//! 从 `ResourceManagementPanel.tsx` 拆出：内部分区枚举、分区/刷新作用域文案映射、
//! 跨分区定位请求类型。
//!
//! 纯常量与类型：不含 React、IPC 与状态；分区切换与定位逻辑仍在主面板编排层。

import type { MessageKey } from "../../i18n";

export const SEGMENTS = ["overview", "modules", "disk", "memory", "process"] as const;

export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_LABELS: Record<Segment, MessageKey> = {
  overview: "resource.segment.overview",
  modules: "resource.segment.modules",
  disk: "resource.segment.disk",
  memory: "resource.segment.memory",
  process: "resource.segment.process",
};

/** 页头刷新的作用域说明：让用户知道这次点击会重读什么、不会触发什么。 */
export const REFRESH_SCOPE: Record<Segment, MessageKey> = {
  overview: "resource.refreshScope.overview",
  modules: "resource.refreshScope.modules",
  disk: "resource.refreshScope.disk",
  memory: "resource.refreshScope.memory",
  process: "resource.refreshScope.process",
};

export interface RevealRequest {
  segment: Segment;
  anchor: string;
  token: number;
}

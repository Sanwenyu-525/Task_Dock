//! 内嵌检查器的宽度策略（纯函数，UI 与测试共用）。
//!
//! 检查器最小可用宽度 280px；文件列表也需要一个可用的最小宽度。窗格无法
//! 同时容纳两者时不再强行把 280px 检查器挤进 320/400px 窗格，而是把检查器
//! 改为底部内嵌（高度受限、列表保持全宽），不恢复遮挡式浮层。

import { PREVIEW_PANE_MIN_WIDTH } from "./persist";

/** 并排布局时至少留给文件列表的宽度。 */
export const PREVIEW_LIST_MIN_WIDTH = 340;

/** 检查器最多占窗格主体宽度的比例：宽窗格也不允许把文件列表压成窄条。 */
export const PREVIEW_PANE_MAX_RATIO = 0.45;

/** 低于该内容宽度（280 + 340）改为上下布局。 */
export const PREVIEW_STACK_BREAKPOINT = PREVIEW_PANE_MIN_WIDTH + PREVIEW_LIST_MIN_WIDTH;

/** `availableWidth = 0` 表示尚未实测（首帧/jsdom），不得误判为窄窗格。 */
export function shouldStackPreviewPane(availableWidth: number): boolean {
  return availableWidth > 0 && availableWidth < PREVIEW_STACK_BREAKPOINT;
}

/**
 * 无选择时检查器的轻量目录上下文。数值全部来自当前目录缓存与已加载条目，
 * 不触发递归扫描或额外 IPC；`loadedCount` 只代表已经读入内存的条目数。
 */
export interface InspectorDirectoryOverview {
  path: string;
  viewMode: "list" | "grid";
  loadedCount: number;
  files: number;
  dirs: number;
  hasMore: boolean;
  loading: boolean;
  search: string;
  filterActive: boolean;
}


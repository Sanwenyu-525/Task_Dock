//! 从 ClipboardWorkspace 拆出：图片灯箱（ImageLightbox）的预览状态类型与分组图片序列拼接纯函数。
//!
//! 本文件不持有 React 状态、不自行发起 IPC；序列拼接规则（按 id 去重、保留已加载顺序）
//! 与灯箱分页请求共用，首屏占位与整组序列的区分见 PreviewState 注释。

import type { ClipboardItem } from "../../lib/bridge";

/**
 * 图片灯箱的预览上下文。
 * - `single`：从单条卡片打开，只有当前图片；
 * - `group`：从分组封面打开，`items` 是已加载的图片序列（只含图片、按 position），
 *   `total` 是组内图片真实总数（可能大于已加载数）。分组封面 `cover_items` 最多 3 张，
 *   绝不当作整组序列使用。
 */
export interface PreviewState {
  mode: "single" | "group";
  /** 打开时点击的图片 id（分组序列就绪前先用它占位） */
  itemId: string;
  groupId: string | null;
  items: ClipboardItem[];
  total: number;
  /** 后端内容版本；翻页时变化说明分组内容已移动，需要重取第一页 */
  revision: string | null;
  /**
   * 首屏真实图片序列是否已返回。false 时 items 只有打开的那张封面占位，
   * 灯箱不能把占位索引当成组内正式位置。
   */
  ready: boolean;
  loading: boolean;
  error: string | null;
}

/** 分组图片分页大小：与后端单页上限（50）一致，只取轻量元数据，不取原图。 */
export const PREVIEW_PAGE_SIZE = 50;

/** 追加下一页时按 id 去重，保证序列不重复、不改变已加载顺序。 */
export function mergePreviewItems(loaded: ClipboardItem[], next: ClipboardItem[]): ClipboardItem[] {
  const seen = new Set(loaded.map((i) => i.id));
  return [...loaded, ...next.filter((i) => !seen.has(i.id))];
}

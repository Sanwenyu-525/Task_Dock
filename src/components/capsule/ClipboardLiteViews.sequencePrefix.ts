//! 从 ClipboardLiteViews.useImageSequence 拆出：序列重建时的有界前缀补页。
//!
//! 纯异步工具：从已有首页顺序补页直到覆盖目标序位（含）或达到页数上限；
//! 每页校验 revision，页空/变化即停止拼接，绝不把不同 revision 的页拼在一起。
//! 不持有 React state，stale 判定由调用方传入。

import type { ClipboardGroup, ClipboardGroupPage, ClipboardItem } from "../../lib/bridge";
import { loadGroupPage } from "./ClipboardLiteViews.groupPage";
import { GROUP_THUMB_LIMIT, mergeThumbs } from "./ClipboardLiteViews.helpers";

export interface SequencePrefix {
  items: ClipboardItem[];
  total: number;
  truncated: boolean;
}

/**
 * 有界重建前缀：从 start 继续顺序补页直到覆盖 target 序位（含）或达到页数上限；
 * 返回是否未能覆盖 target（截断）。每页校验 revision，页空/变化即停止拼接，
 * 绝不把不同 revision 的页拼在一起。
 */
export async function buildSequencePrefix(
  group: ClipboardGroup,
  revision: string,
  start: ClipboardItem[],
  startTotal: number,
  target: number,
  maxExtraPages: number,
  stale: () => boolean,
): Promise<SequencePrefix> {
  let built = start;
  let builtTotal = Math.max(startTotal, built.length, 1);
  let pages = 0;
  while (target >= built.length && built.length < builtTotal && pages < maxExtraPages) {
    pages += 1;
    const page: ClipboardGroupPage = await loadGroupPage(group, GROUP_THUMB_LIMIT, built.length, true);
    if (stale()) return { items: built, total: builtTotal, truncated: true };
    if (page.revision !== revision || page.items.length === 0) break;
    built = mergeThumbs(built, page.items);
    builtTotal = Math.max(builtTotal, page.imageCount, built.length);
  }
  return { items: built, total: builtTotal, truncated: target >= built.length };
}

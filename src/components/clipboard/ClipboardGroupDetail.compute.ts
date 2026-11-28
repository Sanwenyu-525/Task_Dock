//! 从 ClipboardGroupDetail 拆出的纯计算：展示行合并、离场锚点、网格判定、分组图片列表、复制报告文案。
//! 不发起 IPC、不读 store、不持有 React 状态；输入输出均为纯数据。

import type { ClipboardItem, CopyReport } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";

/** 正在离场的行快照：行数据、原展示位置、实测高度。 */
export interface ExitRow {
  row: ClipboardItem;
  index: number;
  height: number;
}

/**
 * 服务端条目 + 离场快照按原位合并：已落地的条目优先，离场行作为视觉快照补回原位，
 * 不把旧顺序写回去；连续移除多行时互不覆盖。
 */
export function mergeRows(
  base: ClipboardItem[] | undefined,
  exitRows: ExitRow[],
): ClipboardItem[] {
  let out = base ?? [];
  for (const e of [...exitRows].sort((a, b) => a.index - b.index)) {
    if (out.some((i) => i.id === e.row.id)) continue;
    const at = Math.min(e.index, out.length);
    out = [...out.slice(0, at), e.row, ...out.slice(at)];
  }
  return out;
}

/**
 * 离场结束后焦点要去的相邻行：在实际展示顺序（含仍在离场的行）里，
 * 找被移除行之后第一个会留下的行；没有则往前提一个。
 * `gone` 是这次操作要离开的所有行（拆分时是多行）。
 */
export function findRowAnchor(
  rows: ClipboardItem[],
  exitingRows: Map<string, ExitRow>,
  gone: string[],
): string | null {
  const goneSet = new Set(gone);
  const first = rows.findIndex((r) => goneSet.has(r.id));
  if (first < 0) return null;
  const alive = (r: ClipboardItem) => !goneSet.has(r.id) && !exitingRows.has(r.id);
  const next = rows.slice(first + 1).find(alive);
  const prev = rows.slice(0, first).reverse().find(alive);
  return (next ?? prev)?.id ?? null;
}

/**
 * 纯图片分组（且不在整理模式）用双列缩略图卡片；混合分组必须保留原顺序列表，
 * 文字/文件/图片的先后不能被网格打乱；进入整理模式即切回列表。
 */
export function isImageGrid(tidy: boolean, rows: ClipboardItem[]): boolean {
  return !tidy && rows.length > 0 && rows.every((r) => r.kind === "image");
}

/** 灯箱只在这张分组内的图片之间切换，顺序与分组真实顺序一致（跳过文字/文件）。 */
export function imageRows(rows: ClipboardItem[]): ClipboardItem[] {
  return rows.filter((r) => r.kind === "image");
}

/**
 * 复制报告文案：写入成功即成功；统计/降级项未完成时显示「部分成功」，不报告成复制失败。
 */
export function copyReportMessage(
  r: CopyReport,
): { text: string; kind: "info" | "success" } {
  const warn = r.warnings.length > 0 ? `；${r.warnings.join("；")}` : "";
  const partial = r.warnings.length > 0 || r.stats_recorded === false;
  return {
    text: `${partial ? "已复制（部分成功）" : "已复制"} ${r.item_count} 项（${r.mode.toUpperCase()}，${formatBytes(r.bytes)}）${warn}`,
    kind: partial ? "info" : "success",
  };
}

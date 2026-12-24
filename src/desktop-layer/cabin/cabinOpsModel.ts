//! 桌面舱文件操作纯模型：选区规则、重命名草稿与校验。
//! 不依赖 DOM 与 Tauri，便于单测。

import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";

// ── 文件名拆分与重命名草稿 ──────────────────────────────

export interface NameParts {
  base: string;
  ext: string;
}

/** 拆分主名与扩展名；点开头的隐藏文件（.env）整体作为主名。 */
export function splitNameExt(name: string): NameParts {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) return { base: trimmed, ext: "" };
  return { base: trimmed.slice(0, dot), ext: trimmed.slice(dot + 1) };
}

export interface RenameDraft {
  value: string;
  selectStart: number;
  selectEnd: number;
}

/** 进入重命名：默认选中主名、保留扩展名；目录 / 无扩展名全选。 */
export function renameDraft(name: string): RenameDraft {
  const { base, ext } = splitNameExt(name);
  if (!ext) return { value: name, selectStart: 0, selectEnd: name.length };
  return { value: name, selectStart: 0, selectEnd: base.length };
}

export type RenameIssue = "empty" | "invalid";

/** 校验新文件名：非空且不含 Windows 保留字符；不做静默替换。 */
export function validateRename(
  name: string,
): { ok: true; next: string } | { ok: false; issue: RenameIssue } {
  const next = name.trim();
  if (!next) return { ok: false, issue: "empty" };
  if (/[\\/:*?"<>|]/.test(next)) return { ok: false, issue: "invalid" };
  return { ok: true, next };
}

// ── 选区规则 ───────────────────────────────────────────

export interface SelectionModifiers {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export interface SelectionResult {
  next: Set<string>;
  anchor: string | null;
}

/**
 * 点击选择规则：普通点击单选；Ctrl/⌘ 切换；Shift 在锚点与目标之间连选。
 * orderedIds 为当前分区视图顺序；锚点已不在当前列表时退化为单选。
 */
export function applyClickSelection(
  selected: ReadonlySet<string>,
  id: string,
  orderedIds: readonly string[],
  modifiers: SelectionModifiers,
  anchor: string | null,
): SelectionResult {
  if (modifiers.ctrlKey || modifiers.metaKey) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return { next, anchor: id };
  }
  if (modifiers.shiftKey && anchor && orderedIds.includes(anchor)) {
    const from = orderedIds.indexOf(anchor);
    const to = orderedIds.indexOf(id);
    if (from >= 0 && to >= 0) {
      const next = new Set(selected);
      const start = Math.min(from, to);
      const end = Math.max(from, to);
      for (let index = start; index <= end; index += 1) next.add(orderedIds[index]);
      return { next, anchor };
    }
  }
  return { next: new Set([id]), anchor: id };
}

/** 全选当前分区可见项。 */
export function selectAllItems(items: readonly DesktopFileItem[]): Set<string> {
  return new Set(items.map((item) => item.id));
}

/** 清理已不存在于当前列表的选中项。 */
export function pruneSelection(
  selected: ReadonlySet<string>,
  aliveIds: ReadonlySet<string>,
): Set<string> {
  return new Set([...selected].filter((id) => aliveIds.has(id)));
}

/** 选区路径：按当前分区视图顺序返回。 */
export function selectedPaths(
  items: readonly DesktopFileItem[],
  selected: ReadonlySet<string>,
): string[] {
  return items.filter((item) => selected.has(item.id)).map((item) => item.path);
}

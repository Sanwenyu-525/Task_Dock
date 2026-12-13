import type { FsEntry } from "../contracts/models/file-workspace";

export const FILE_GROUP_FIELDS = ["name", "modified", "type", "size"] as const;
export type FileGroupField = (typeof FILE_GROUP_FIELDS)[number];

type GroupLabel = { text: string } | {
  key: "fw.group.folders" | "fw.group.noExtension" | "fw.group.unknown" | "fw.group.empty" |
    "fw.group.underMb" | "fw.group.underGb" | "fw.group.atLeastGb";
};

export interface FileEntryGroup {
  key: string;
  label: GroupLabel;
  entries: FsEntry[];
}

function groupOf(entry: FsEntry, field: FileGroupField): Pick<FileEntryGroup, "key" | "label"> {
  if (field === "name") {
    const initial = entry.name.match(/^[\p{L}\d]/u)?.[0];
    const text = initial ? (/^\d$/.test(initial) ? "0–9" : initial.toUpperCase()) : "#";
    return { key: text, label: { text } };
  }
  if (field === "modified") {
    const date = new Date(entry.modifiedMs ?? NaN);
    if (!Number.isFinite(date.getTime())) return { key: "~", label: { key: "fw.group.unknown" } };
    const text = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part) => String(part).padStart(2, "0")).join("-");
    return { key: text, label: { text } };
  }
  if (entry.kind === "dir") return { key: "", label: { key: "fw.group.folders" } };
  if (field === "type") {
    const text = entry.ext.toUpperCase();
    return text ? { key: text, label: { text } } : { key: "~", label: { key: "fw.group.noExtension" } };
  }
  if (entry.size == null) return { key: "~", label: { key: "fw.group.unknown" } };
  if (entry.size === 0) return { key: "0", label: { key: "fw.group.empty" } };
  if (entry.size < 1024 ** 2) return { key: "1", label: { key: "fw.group.underMb" } };
  if (entry.size < 1024 ** 3) return { key: "2", label: { key: "fw.group.underGb" } };
  return { key: "3", label: { key: "fw.group.atLeastGb" } };
}

/** 接收当前筛选并排好序的条目，分组不改变组内排序。 */
export function groupFileEntries(entries: readonly FsEntry[], field: FileGroupField, ascending: boolean, locale: string): FileEntryGroup[] {
  const byKey = new Map<string, FileEntryGroup>();
  for (const entry of entries) {
    const descriptor = groupOf(entry, field);
    const group = byKey.get(descriptor.key);
    if (group) group.entries.push(entry);
    else byKey.set(descriptor.key, { ...descriptor, entries: [entry] });
  }
  const collator = new Intl.Collator(locale, { numeric: true });
  return [...byKey.values()].sort((a, b) => {
    if (a.key === "" || b.key === "") return a.key === "" ? -1 : 1;
    if (a.key === "~" || b.key === "~") return a.key === "~" ? 1 : -1;
    return collator.compare(a.key, b.key) * (ascending ? 1 : -1);
  });
}

export interface FileGroupSection {
  group: FileEntryGroup;
  expanded: boolean;
}

interface FileGroupRow {
  top: number;
  first: number;
  count: number;
  header?: FileGroupSection;
}

export interface FileGroupRows {
  rows: FileGroupRow[];
  entryRows: number[];
  height: number;
  rowAt: (offset: number) => number;
}

/** 组标题与文件行共用布局，滚动、渲染、框选读取同一行坐标。 */
export function layoutFileGroups(sections: readonly FileGroupSection[], columns: number, rowHeight: number, headerHeight: number): FileGroupRows {
  const rows: FileGroupRow[] = [];
  const entryRows: number[] = [];
  let height = 0;
  for (const section of sections) {
    rows.push({ top: height, first: entryRows.length, count: 0, header: section });
    height += headerHeight;
    const count = section.expanded ? section.group.entries.length : 0;
    for (let index = 0; index < count; index += columns) {
      const inRow = Math.min(columns, count - index);
      const row = rows.length;
      rows.push({ top: height, first: entryRows.length, count: inRow });
      for (let column = 0; column < inRow; column++) entryRows.push(row);
      height += rowHeight;
    }
  }
  return {
    rows, entryRows, height,
    rowAt(offset) {
      let low = 0;
      let high = rows.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (rows[mid].top <= offset) low = mid + 1;
        else high = mid;
      }
      return Math.max(0, low - 1);
    },
  };
}

export function moveBetweenGroupRows(layout: FileGroupRows, index: number, direction: 1 | -1): number {
  const row = layout.entryRows[index];
  if (row === undefined) return index;
  const column = index - layout.rows[row].first;
  for (let next = row + direction; next >= 0 && next < layout.rows.length; next += direction) {
    const target = layout.rows[next];
    if (target.count) return target.first + Math.min(column, target.count - 1);
  }
  return index;
}

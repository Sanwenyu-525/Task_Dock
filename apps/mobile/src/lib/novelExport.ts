// 小说摘录 Markdown 导出（v1.9）纯函数：只读本机摘录列表，整理成可预览 / 复制 / 分享的文本。
// 不依赖 React Native / expo / db；导出不修改数据、不新增存储、不联网。

import type { NovelAnnotationListEntry } from "./novelAnnotations";
import { classifyNovelMarker, novelMarkerTextLabel } from "./novelMarkerClassification";

export interface NovelExportData {
  markdown: string;
  chapters: number;
  totalRecords: number;
  excerpts: number;
  annotations: number;
  legacy: number;
  unknown: number;
  thoughts: number;
  empty: boolean;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function formatNovelExportTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

export function buildNovelBookExport(
  bookTitle: string,
  entries: readonly NovelAnnotationListEntry[],
  now: number = Date.now(),
): NovelExportData {
  const groups: Array<{
    chapterId: string;
    chapterNo: number;
    chapterTitle: string;
    items: NovelAnnotationListEntry[];
  }> = [];
  let excerpts = 0, annotations = 0, legacy = 0, unknown = 0, thoughts = 0;
  for (const item of entries) {
    const classification = classifyNovelMarker(item);
    if (classification.provenance === "legacy") legacy++;
    else if (classification.provenance === "unknown") unknown++;
    else if (classification.kind === "annotation") annotations++;
    else { excerpts++; if (item.note.trim()) thoughts++; }
    let group = groups.length > 0 ? groups[groups.length - 1] : null;
    if (!group || group.chapterId !== item.chapterId) {
      group = {
        chapterId: item.chapterId,
        chapterNo: item.chapterNo,
        chapterTitle: item.chapterTitle,
        items: [],
      };
      groups.push(group);
    }
    group.items.push(item);
  }
  const data: NovelExportData = {
    markdown: "",
    chapters: groups.length,
    totalRecords: entries.length,
    excerpts, annotations, legacy, unknown, thoughts,
    empty: entries.length === 0,
  };
  if (entries.length === 0) return data;

  const lines: string[] = [];
  lines.push(`# 《${bookTitle}》摘录与想法`);
  lines.push("");
  lines.push(`- 导出时间：${formatNovelExportTime(now)}`);
  lines.push(`- 统计：${data.chapters} 章 · ${data.totalRecords} 条记录 · ${data.excerpts} 条摘录 · ${data.annotations} 条批注 · ${data.legacy} 条历史记录（类型推测） · ${data.unknown} 条类型待核对`);
  lines.push(`- 摘录中有想法：${data.thoughts} 条`);
  lines.push("- 说明：导出当前本机可读取的记录快照，不会修改原稿或触发同步");
  for (const group of groups) {
    lines.push("");
    lines.push(`## ${group.chapterNo} · ${group.chapterTitle}`);
    for (const entry of group.items) {
      lines.push("");
      lines.push(
        `### 第 ${entry.paraIndex + 1} 段 · ${classifyNovelMarker(entry).label}${entry.unverified ? "（原段落暂无法核对）" : entry.stale ? "（原段落已变化）" : ""}`,
      );
      lines.push("");
      lines.push(`> ${entry.excerpt}`);
      if (entry.note) {
        lines.push("");
        lines.push(`${novelMarkerTextLabel(entry)}：${entry.note}`);
      }
      if (entry.conflict) {
        lines.push("");
        lines.push(`- 同步冲突：当前为本机版本${entry.conflict.localDeleted ? "（已请求删除）" : ""}，不代表已同步`);
        const remote = entry.conflict.remote;
        if (remote) {
          lines.push(`#### 电脑版本 · ${classifyNovelMarker(remote).label}${remote.deleted ? "（已删除）" : ""}`);
          lines.push(""); lines.push(`> ${remote.excerpt}`);
          if (remote.note) { lines.push(""); lines.push(`${novelMarkerTextLabel(remote)}：${remote.note}`); }
        } else lines.push("- 电脑版本尚未核实");
      }
    }
  }
  data.markdown = `${lines.join("\n")}\n`;
  return data;
}
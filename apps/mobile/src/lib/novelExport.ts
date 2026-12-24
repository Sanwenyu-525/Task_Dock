// 小说摘录 Markdown 导出（v1.9）纯函数：只读本机摘录列表，整理成可预览 / 复制 / 分享的文本。
// 不依赖 React Native / expo / db；导出不修改数据、不新增存储、不联网。

import type { NovelAnnotationListEntry } from "./novelAnnotations";

export interface NovelExportData {
  markdown: string;
  chapters: number;
  excerpts: number;
  notes: number;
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
  let notes = 0;
  for (const item of entries) {
    if (item.note) notes += 1;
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
    excerpts: entries.length,
    notes,
    empty: entries.length === 0,
  };
  if (entries.length === 0) return data;

  const lines: string[] = [];
  lines.push(`# 《${bookTitle}》摘录与想法`);
  lines.push("");
  lines.push(`- 导出时间：${formatNovelExportTime(now)}`);
  lines.push(`- 统计：${data.chapters} 章 · ${data.excerpts} 条摘录 · ${data.notes} 条想法`);
  lines.push("- 说明：仅包含本机摘录与想法，不会修改原稿或同步到电脑");
  for (const group of groups) {
    lines.push("");
    lines.push(`## ${group.chapterNo} · ${group.chapterTitle}`);
    for (const entry of group.items) {
      lines.push("");
      lines.push(
        `### 第 ${entry.paraIndex + 1} 段${entry.stale ? "（原段落已变化）" : ""}`,
      );
      lines.push("");
      lines.push(`> ${entry.excerpt}`);
      if (entry.note) {
        lines.push("");
        lines.push(`想法：${entry.note}`);
      }
    }
  }
  data.markdown = `${lines.join("\n")}\n`;
  return data;
}
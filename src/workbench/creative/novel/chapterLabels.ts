//! 章节选择器的展示层标签：`卷名 / 章名`。
//!
//! 为什么不在后端拼字符串：卷名是可改的展示事实，章标题也可能重名；拼装规则
//! 属于 UI，放在纯函数里方便单测（不同卷的同名章节必须能区分）。
//!
//! 未分卷章节显示 `未分卷 / 第一章`，与正文工作台左侧树的口径一致。

import type { NovelChapterSummary, NovelEntityRef } from "./types";

export const UNFILED_VOLUME_LABEL = "未分卷";
export const UNTITLED_CHAPTER_LABEL = "未命名章节";

export interface VolumeLabelSource {
  id: string;
  title: string;
  sortOrder: number;
}

export interface ChapterOption {
  id: string;
  /** `卷名 / 章名`，用于下拉与列表展示。 */
  label: string;
  volumeId: string | null;
}

/** 卷标题；空标题回退为「未命名卷」，避免出现 ` / 第一章` 这种残缺标签。 */
export function volumeLabel(title: string | null | undefined): string {
  const trimmed = (title ?? "").trim();
  return trimmed || UNFILED_VOLUME_LABEL;
}

/** 章标题；空标题回退为「未命名章节」。 */
export function chapterLabel(title: string | null | undefined): string {
  const trimmed = (title ?? "").trim();
  return trimmed || UNTITLED_CHAPTER_LABEL;
}

/**
 * 生成章节选项：按「卷顺序 → 章节顺序」排列，未分卷排最后。
 *
 * 不同卷的同名章节在标签上带卷名，因此不会只显示两个「第一章」而无法区分。
 */
export function buildChapterOptions(
  chapters: readonly NovelChapterSummary[],
  volumes: readonly VolumeLabelSource[],
): ChapterOption[] {
  const volumeOrder = new Map<string, number>();
  const volumeTitle = new Map<string, string>();
  [...volumes]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .forEach((volume, index) => {
      volumeOrder.set(volume.id, index);
      volumeTitle.set(volume.id, volume.title.trim() || "未命名卷");
    });

  return [...chapters]
    .sort((a, b) => {
      const aGroup = a.volumeId ? (volumeOrder.get(a.volumeId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      const bGroup = b.volumeId ? (volumeOrder.get(b.volumeId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      if (aGroup !== bGroup) return aGroup - bGroup;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      return a.id.localeCompare(b.id);
    })
    .map((chapter) => {
      const group = chapter.volumeId
        ? (volumeTitle.get(chapter.volumeId) ?? "所属卷暂不可用")
        : UNFILED_VOLUME_LABEL;
      return {
        id: chapter.id,
        label: `${group} / ${chapterLabel(chapter.title)}`,
        volumeId: chapter.volumeId,
      };
    });
}

/** 时间线的筛选、呈现绑定和记录回显共用卷章名，同卷重名时补充书内位置。 */
export function buildTimelineChapterOptions(chapters: readonly NovelChapterSummary[], volumes: readonly VolumeLabelSource[]) {
  const options = buildChapterOptions(chapters, volumes);
  const counts = new Map<string, number>();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);

  return options.map((option, index) => counts.get(option.label) === 1 ? option : {
    ...option, label: `${option.label}（目录第 ${index + 1} 项）`,
  });
}

/** 单条引用的章节标签（引用行已带卷名，无需再查卷表）。 */
export function refChapterLabel(ref: {
  volumeTitle: string;
  chapterTitle: string;
}): string {
  return `${volumeLabel(ref.volumeTitle)} / ${chapterLabel(ref.chapterTitle)}`;
}

/** 原始记录存在不代表仍是活动章节；所有实体引用正文入口使用同一口径。 */
export function refChapterAvailability(ref: Pick<NovelEntityRef, "chapterExists" | "chapterAvailable" | "chapterId">): string | null {
  if (ref.chapterExists === false) return "章节已删除";
  if (ref.chapterAvailable === false || !ref.chapterId) return "原章节不可用";
  if (ref.chapterAvailable !== true) return "章节状态未核实";
  return null;
}

import type { NovelChapterSummary } from "./types";

/** 与正文目录一致：分卷先后 → 卷内章序 → 未分卷；卷序并列沿用后端稳定顺序。 */
export function firstPublicationChapter(
  chapters: readonly NovelChapterSummary[],
  volumes: readonly { id: string; sortOrder: number }[],
): NovelChapterSummary | null {
  const occupied = new Set(chapters.map((chapter) => chapter.volumeId));
  const firstVolumeId = [...volumes].sort((a, b) => a.sortOrder - b.sortOrder)
    .find((volume) => occupied.has(volume.id))?.id ?? null;
  return chapters.filter((chapter) => chapter.volumeId === firstVolumeId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0] ?? null;
}

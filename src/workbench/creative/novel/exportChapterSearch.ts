import { matchesChapterSearch } from "./chapterTitleSearch";
import type { NovelExportDetail } from "./exportIpc";

/** 稿内位置以交付清单为准，选章导出时可能与原章号不同。 */
export function matchesExportChapter(chapter: NovelExportDetail["chapters"][number], query: string) {
  const position = /^稿内\s*第\s*(\d+)\s*项$/.exec(query);
  if (position) return chapter.position + 1 === Number(position[1]);
  return (/^\d+$/.test(query) && chapter.position + 1 === Number(query))
    || matchesChapterSearch(chapter.chapterTitle, query)
    || matchesChapterSearch(chapter.volumeTitle || "未分卷", query);
}

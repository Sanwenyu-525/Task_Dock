import type { NovelExportDetail } from "./exportIpc";

type Chapter = NovelExportDetail["chapters"][number];
type Change = { before?: Chapter; after?: Chapter; labels: string[] };

/** 只比较两次交付的历史清单。选章范围变化不应让后续所有章节都显示为调序。 */
export function compareExports(base: NovelExportDetail, current: NovelExportDetail) {
  const beforeById = new Map(base.chapters.map(row => [row.chapterId, row]));
  const afterIds = new Set(current.chapters.map(row => row.chapterId));
  const common = base.chapters.filter(row => afterIds.has(row.chapterId));
  const changes: Change[] = [];
  let modified = 0, unchanged = 0, commonIndex = 0;
  for (const after of current.chapters) {
    const before = beforeById.get(after.chapterId);
    if (!before) {
      changes.push({ after, labels: ["仅选中稿"] });
      continue;
    }
    const labels: string[] = [];
    if (!before.contentSha256 || !after.contentSha256) labels.push("正文无法核对");
    else if (before.contentSha256 !== after.contentSha256) {
      labels.push("正文改动");
      modified++;
    } else if (before.revisionId !== after.revisionId || before.revisionNo !== after.revisionNo) labels.push("版本变化，正文一致");
    if (before.chapterTitle !== after.chapterTitle) labels.push("章名变化");
    if (before.volumeId !== after.volumeId) labels.push("所属卷变化");
    else if (before.volumeTitle !== after.volumeTitle) labels.push("卷名变化");
    if (common[commonIndex++].chapterId !== after.chapterId) labels.push("顺序变化");
    if (labels.length) changes.push({ before, after, labels });
    else unchanged++;
  }
  for (const before of base.chapters) {
    if (!afterIds.has(before.chapterId)) changes.push({ before, labels: ["仅基准稿"] });
  }
  return { changes, modified, unchanged, onlyBefore: base.chapters.length - common.length,
    onlyAfter: current.chapters.length - common.length };
}

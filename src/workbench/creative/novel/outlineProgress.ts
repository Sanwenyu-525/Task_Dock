import { CHAPTER_POSITION_QUERY, matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import type { OutlineProgressChapter, OutlineProgressNode, OutlineProgressSnapshot } from "./outlineProgressIpc";

export const OUTLINE_PROGRESS_LABELS = {
  unbound: "未绑定正文",
  empty: "已绑定空稿",
  written: "已有正文",
  unplanned: "正文无当前大纲关联",
} as const;
export type OutlineProgressKind = keyof typeof OUTLINE_PROGRESS_LABELS;
export interface OutlineProgressView {
  rowId: string;
  page: number;
  query: string;
  kind: OutlineProgressKind | "all";
  volume: string;
  onlyIssues: boolean;
}
export interface OutlineProgressRow {
  id: string;
  kind: OutlineProgressKind;
  node: OutlineProgressNode | null;
  chapter: (OutlineProgressChapter & { bookNumber: number; volumeNumber: number | null }) | null;
  path: string[];
  droppedNodes: OutlineProgressNode[];
  issues: string[];
}

/** 保留作者状态，只根据快照计算对照；结构节点和舍弃计划不计为待建章。 */
export function deriveOutlineProgress(snapshot: OutlineProgressSnapshot) {
  const nodeById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  // 快照已按出版顺序排列。先给实际章编号，再展开同章的多个计划。
  const volumeCounts = new Map<string, number>();
  const chapterById = new Map(snapshot.chapters.map((chapter, index) => {
    const id = chapter.volumeId;
    const volumeNumber = id === null ? null : (volumeCounts.get(id) ?? 0) + 1;
    if (id !== null && volumeNumber !== null) volumeCounts.set(id, volumeNumber);
    return [chapter.id, { ...chapter, bookNumber: index + 1, volumeNumber }];
  }));
  const active = snapshot.nodes.filter((node) => node.status !== "dropped"
    && (node.nodeKind === "chapter_ref" || node.targetChapterId !== null));
  const referenced = new Set(active.map((node) => node.targetChapterId).filter((id) => id !== null));
  const pathOf = (node: OutlineProgressNode) => {
    const path: string[] = [];
    const seen = new Set([node.id]);
    let parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id); path.unshift(parent.title);
      parent = parent.parentId ? nodeById.get(parent.parentId) : undefined;
    }
    return path;
  };
  const rows = active.map<OutlineProgressRow>((node) => {
    const chapter = node.targetChapterId ? chapterById.get(node.targetChapterId) ?? null : null;
    const kind = !chapter ? "unbound" : chapter.wordCount > 0 ? "written" : "empty";
    const issues: string[] = [];
    if (node.targetChapterId && !chapter) issues.push("关联的章节已不存在");
    if ((node.status === "written" || node.status === "revised") && kind !== "written") {
      issues.push(chapter ? "计划标为已写或已修，但正文仍为空" : "计划标为已写或已修，但没有关联正文");
    }
    if (node.status === "planned" && kind === "written") issues.push("计划仍标为计划，但已经有正文");
    return { id: `node:${node.id}`, kind, node, chapter, path: pathOf(node), droppedNodes: [], issues };
  });
  const droppedByChapter = new Map<string, OutlineProgressNode[]>();
  snapshot.nodes.forEach((node) => {
    if (node.status !== "dropped" || !node.targetChapterId) return;
    const dropped = droppedByChapter.get(node.targetChapterId) ?? [];
    dropped.push(node); droppedByChapter.set(node.targetChapterId, dropped);
  });
  for (const chapter of chapterById.values()) {
    if (referenced.has(chapter.id)) continue;
    const droppedNodes = droppedByChapter.get(chapter.id) ?? [];
    rows.push({ id: `chapter:${chapter.id}`, kind: "unplanned", node: null, chapter, path: [], droppedNodes, issues: [] });
  }
  // 已有章按作品卷章顺序；尚未绑定的章纲保留大纲快照顺序并排在其后。
  rows.sort((a, b) => (a.chapter?.bookNumber ?? Infinity) - (b.chapter?.bookNumber ?? Infinity));
  const counts = { unbound: 0, empty: 0, written: 0, unplanned: 0 };
  rows.forEach((row) => { counts[row.kind] += 1; });
  return {
    rows, counts,
    totalChapters: snapshot.chapters.length,
    totalWords: snapshot.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    writtenChapters: snapshot.chapters.filter((chapter) => chapter.wordCount > 0).length,
    activePlans: active.length,
    structuralNodes: snapshot.nodes.filter((node) => node.status !== "dropped"
      && node.nodeKind !== "chapter_ref" && node.targetChapterId === null).length,
    droppedPlans: snapshot.nodes.filter((node) => node.status === "dropped").length,
    issueCount: rows.filter((row) => row.issues.length > 0).length,
  };
}

export function filterOutlineProgress(rows: OutlineProgressRow[], filters: Omit<OutlineProgressView, "rowId" | "page">) {
  const query = normalizeChapterSearch(filters.query);
  const position = CHAPTER_POSITION_QUERY.exec(query);
  return rows.filter((row) => {
    if (filters.kind !== "all" && row.kind !== filters.kind) return false;
    if (filters.onlyIssues && row.issues.length === 0) return false;
    if (filters.volume !== "all") {
      if (!row.chapter) {
        if (filters.volume !== "unbound") return false;
      } else if (filters.volume !== (row.chapter.volumeId === null ? "unfiled" : `volume:${row.chapter.volumeId}`)) return false;
    }
    if (position) return (position[1] === "全书" ? row.chapter?.bookNumber : row.chapter?.volumeNumber) === Number(position[2]);
    return !query || [row.node?.title, row.chapter?.title, row.chapter?.volumeTitle, ...row.path,
      ...row.droppedNodes.map((node) => node.title)].some((text) => Boolean(text && matchesChapterSearch(text, query)));
  });
}

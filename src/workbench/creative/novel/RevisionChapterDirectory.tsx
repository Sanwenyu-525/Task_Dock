import { useLayoutEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { Check, ChevronRight, Circle } from "lucide-react";
import { SearchField, WorkspacePanel, WorkspaceState } from "../../../components/ui";
import type { NovelChapterSummary } from "./types";
import { chapterLabel, UNFILED_VOLUME_LABEL } from "./chapterLabels";
import { useManuscriptDirectory } from "./useManuscriptDirectory";
import { ManuscriptDirectoryPagination } from "./ManuscriptDirectoryPagination";

export function revisionChapterTitle(chapters: NovelChapterSummary[], volumes: { id: string; title: string }[], chapterId: string) {
  const chapter = chapters.find(item => item.id === chapterId);
  if (!chapter) return null;
  const volume = chapter.volumeId ? volumes.find(item => item.id === chapter.volumeId) : null;
  const group = volume ? volume.title.trim() || "未命名卷" : chapter.volumeId ? "所属卷暂不可用" : UNFILED_VOLUME_LABEL;
  return `${group} / ${chapterLabel(chapter.title)}`;
}

/** 修订页只持有目录展示窗口；选章、版本读取、问题往返仍由原页面拥有。 */
export function RevisionChapterDirectory<V extends { id: string; title: string; sortOrder: number; createdAt?: string }>({
  projectId, chapters, volumes, chapterId, onSelect, query, onQuery, collapsedVolumes, setCollapsedVolumes, issueCounts,
}: {
  projectId: string;
  chapters: NovelChapterSummary[];
  volumes: V[];
  chapterId: string;
  onSelect: (id: string) => void;
  query: string;
  onQuery: (query: string) => void;
  collapsedVolumes: Set<string>;
  setCollapsedVolumes: Dispatch<SetStateAction<Set<string>>>;
  issueCounts: Map<string, number>;
}) {
  // 修订目录只列有章节的卷，保留原有小书布局；正文仍可管理空卷。
  const populatedVolumes = useMemo(() => {
    const ids = new Set(chapters.map(row => row.volumeId));
    return volumes.filter(volume => ids.has(volume.id));
  }, [volumes, chapters]);
  const directory = useManuscriptDirectory(projectId, populatedVolumes, chapters, chapterId, query, collapsedVolumes);
  const treeRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const tree = treeRef.current;
    const row = tree?.querySelector<HTMLElement>(".novel-rev-chapter-row.is-selected");
    const body = tree?.closest<HTMLElement>(".novel-rev-tree-body");
    if (!row || !body) return;
    // 目录自动翻到目标章时只滚自己的列表，不能把外层已定位的版本对比拉回目录。
    const bounds = body.getBoundingClientRect(), target = row.getBoundingClientRect();
    const top = bounds.top + body.clientTop, bottom = top + body.clientHeight;
    if (target.top < top) body.scrollTop += target.top - top;
    else if (target.bottom > bottom) body.scrollTop += target.bottom - bottom;
  }, [chapterId, directory.page]);
  function toggleVolume(key: string) {
    setCollapsedVolumes(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  return <WorkspacePanel className="novel-rev-tree" title="章节列表" subtitle="按卷归组；选中章节查看本章快照"
    toolbar={<SearchField value={query} onChange={onQuery} ariaLabel="搜索章节" placeholder="卷章名 全书12 卷内3" size="compact" />}
    bodyClassName="novel-rev-tree-body">
    <ManuscriptDirectoryPagination page={directory.page} pageCount={directory.pageCount} selectedPage={directory.selectedPage}
      onChange={directory.setPage} disabled={false} />
    {!directory.pageGroups.length ? (!chapters.length ? (
      <WorkspaceState kind="no-data" density="inline" title="还没有章节" hint="先在正文写作中创建章节，快照会按章节归档。" />
    ) : (
      <WorkspaceState kind="no-results" density="inline" title="没有匹配的章节" hint={`搜索「${query.trim()}」未命中卷名或章节名。`}
        action={<button type="button" className="novel-rev-link" onClick={() => onQuery("")}>清空搜索</button>} />
    )) : <ul className="novel-rev-tree-list" ref={treeRef}>
      {directory.pageGroups.map(group => {
        const key = group.volume?.id ?? "none";
        const collapsed = !directory.treeFiltering && collapsedVolumes.has(key);
        const fullRows = group.volume ? directory.chaptersOf(group.volume.id) : directory.unfiledChapters;
        return <li key={key}>
          <button type="button" className="novel-rev-vol-row" aria-expanded={!collapsed} onClick={() => toggleVolume(key)}>
            <ChevronRight size={13} className="novel-rev-chev" />
            <span className="novel-rev-vol-title">{group.volume?.title ?? "未分卷"}</span>{" "}
            <span className="novel-rev-count">{fullRows.length} 章</span>
          </button>
          {!collapsed && <ul className="novel-rev-vol-chapters">
            {group.rows.map(chapter => {
              const issues = issueCounts.get(chapter.id) ?? 0;
              const selected = chapter.id === chapterId;
              return <li key={chapter.id}>
                <button type="button" className={`novel-rev-chapter-row${selected ? " is-selected" : ""}`}
                  aria-label={chapter.title} aria-current={selected ? "true" : undefined} onClick={() => onSelect(chapter.id)}>
                  <span className="novel-rev-row-icon" aria-hidden="true">{chapter.wordCount > 0 ? <Check size={12} /> : <Circle size={12} />}</span>
                  <span className="novel-rev-chapter-body">
                    <span className="novel-rev-chapter-title">{chapter.title}</span>
                    {issues > 0 && <span className="novel-rev-meta">{issues} 个问题</span>}
                  </span>
                </button>
              </li>;
            })}
          </ul>}
        </li>;
      })}
    </ul>}
  </WorkspacePanel>;
}

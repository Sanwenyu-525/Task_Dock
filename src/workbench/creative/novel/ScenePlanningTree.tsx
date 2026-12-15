import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FileText, Trash2 } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import type { NovelChapterSummary, NovelCharacter } from "./types";
import { SCENE_STATUS_LABELS, type NovelScenePlan } from "./timelineScene";
import type { SceneVolume } from "./useSceneData";
import { ManuscriptDirectoryPagination } from "./ManuscriptDirectoryPagination";
import { NovelDirectoryChapterLine, NovelDirectoryVolumeBadge, NovelDirectoryWordCount } from "./NovelDirectoryLabels";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";

const PAGE_SIZE = 100;

interface VolumeGroup {
  key: string;
  title: string;
  chapters: NovelChapterSummary[];
  wordCount: number;
  isVolume: boolean;
}

export function ScenePlanningTree({
  chapters,
  volumes,
  characters,
  scenesByChapter,
  chapterId,
  selectedId,
  query,
  archived,
  busy,
  onSelectChapter,
  onSelectScene,
  onClearQuery,
  onMove,
  onDelete,
  revealRequestId,
  revealSceneId,
}: {
  chapters: NovelChapterSummary[];
  volumes: SceneVolume[];
  characters: NovelCharacter[];
  scenesByChapter: Map<string, NovelScenePlan[]>;
  chapterId: string;
  selectedId: string | null;
  query: string;
  archived: boolean;
  busy: boolean;
  onSelectChapter: (chapterId: string) => void;
  onSelectScene: (scene: NovelScenePlan) => void;
  onClearQuery: () => void;
  onMove: (scene: NovelScenePlan, direction: -1 | 1) => void;
  onDelete: (scene: NovelScenePlan) => void;
  revealRequestId?: string;
  revealSceneId?: string;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const revealedRequest = useRef("");
  const treeRef = useRef<HTMLUListElement>(null);
  const povNameById = useMemo(
    () => new Map(characters.map((item) => [item.id, item.name])),
    [characters],
  );

  const { groups, ordinals } = useMemo(() => {
    const q = normalizeChapterSearch(query);
    const matchChapter = (chapter: NovelChapterSummary) => {
      if (!q) return true;
      if (matchesChapterSearch(chapter.title, q)) return true;
      return (scenesByChapter.get(chapter.id) ?? []).some(scene => matchesChapterSearch(scene.title, q));
    };
    const volumeIds = new Set(volumes.map((volume) => volume.id));
    const buckets = new Map<string, NovelChapterSummary[]>();
    const totals = new Map<string, { chapters: number; words: number }>();
    const ordinals = new Map<string, number>();
    for (const chapter of chapters) {
      const volumeId = chapter.volumeId;
      const key = volumeId ? (volumeIds.has(volumeId) ? volumeId : "__missing__") : "__orphan__";
      const total = totals.get(key) ?? { chapters: 0, words: 0 };
      total.chapters += 1;
      total.words += chapter.wordCount;
      totals.set(key, total);
      ordinals.set(chapter.id, total.chapters);
      if (!matchChapter(chapter)) continue;
      const rows = buckets.get(key) ?? [];
      if (!buckets.has(key)) buckets.set(key, rows);
      rows.push(chapter);
    }
    const list: VolumeGroup[] = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => ({
        key: volume.id,
        title: volume.title,
        chapters: buckets.get(volume.id) ?? [],
        wordCount: totals.get(volume.id)?.words ?? 0,
        isVolume: true,
      }));
    for (const [key, title] of [["__missing__", "所属卷暂不可用"], ["__orphan__", "未分卷"]]) {
      const members = buckets.get(key);
      if (members) list.push({ key, title, chapters: members, wordCount: totals.get(key)?.words ?? 0, isVolume: false });
    }
    // 普通目录保留空卷；搜索时仅显示命中章/场景的卷。
    return { groups: q ? list.filter(group => group.chapters.length > 0) : list, ordinals };
  }, [chapters, volumes, scenesByChapter, query]);

  // 与正文目录相同，每批 100 个位置；卷头和当前章的场景也占额度。
  const windows = useMemo(() => {
    let offset = 0;
    const q = normalizeChapterSearch(query);
    return groups.map(group => {
      const open = Boolean(query.trim()) || !collapsed.has(group.key);
      const start = offset++;
      const rows = open ? group.chapters.map(chapter => {
        const start = offset++;
        const sceneOnlySearch = Boolean(q) && !matchesChapterSearch(chapter.title, q);
        const chapterScenes = chapter.id === chapterId || sceneOnlySearch ? scenesByChapter.get(chapter.id) ?? [] : [];
        // Scene-only matches can be opened directly, without letting unrelated siblings consume pagination slots.
        const scenes = sceneOnlySearch
          ? chapterScenes.filter(scene => matchesChapterSearch(scene.title, q))
          : chapterScenes;
        offset += scenes.length;
        return { chapter, scenes, start, end: offset };
      }) : [];
      return { ...group, open, rows, start, end: offset };
    });
  }, [groups, collapsed, query, chapterId, scenesByChapter]);
  const pageCount = Math.max(1, Math.ceil((windows.at(-1)?.end ?? 0) / PAGE_SIZE));
  const [requestedPage, setPage] = useState(0);
  const page = Math.min(requestedPage, pageCount - 1);
  const selectedPage = useMemo(() => {
    for (const group of windows) {
      const row = group.rows.find(item => item.chapter.id === chapterId);
      if (!row) continue;
      const sceneIndex = row.scenes.findIndex(scene => scene.id === selectedId);
      return Math.floor((row.start + (sceneIndex < 0 ? 0 : sceneIndex + 1)) / PAGE_SIZE);
    }
    return null;
  }, [windows, chapterId, selectedId]);
  const selectionKey = JSON.stringify([chapterId, selectedId, chapters.findIndex(row => row.id === chapterId),
    (scenesByChapter.get(chapterId) ?? []).findIndex(row => row.id === selectedId)]);
  const expandedSelection = useRef("");
  const appliedSelection = useRef("");
  const revealPending = Boolean(revealRequestId && revealedRequest.current !== revealRequestId && selectedId === revealSceneId);
  useEffect(() => {
    if (expandedSelection.current === selectionKey && !revealPending) return;
    const chapter = chapters.find(row => row.id === chapterId);
    if (!chapter) return;
    expandedSelection.current = selectionKey;
    const group = chapter.volumeId
      ? (volumes.some(row => row.id === chapter.volumeId) ? chapter.volumeId : "__missing__") : "__orphan__";
    setCollapsed(previous => {
      if (!previous.has(group)) return previous;
      const next = new Set(previous); next.delete(group); return next;
    });
  }, [selectionKey, revealPending, chapterId, chapters, volumes]);
  useEffect(() => {
    if (selectedPage === null || (appliedSelection.current === selectionKey && !revealPending)) return;
    setPage(selectedPage);
    appliedSelection.current = selectionKey;
    if (revealPending) revealedRequest.current = revealRequestId!;
  }, [selectionKey, selectedPage, revealPending, revealRequestId]);
  const previousQuery = useRef(query.trim());
  useEffect(() => {
    const next = query.trim(), previous = previousQuery.current;
    if (previous === next) return;
    previousQuery.current = next;
    setPage(previous && !next ? selectedPage ?? 0 : 0);
  }, [query, selectedPage]);
  useLayoutEffect(() => {
    const tree = treeRef.current;
    const row = tree?.querySelector<HTMLElement>("[data-scene-tree-id].is-selected")
      ?? tree?.querySelector<HTMLElement>("[data-chapter-tree-id].is-selected");
    if (!tree || !row) return;
    // 只滚目录自己的容器，不能将场景详情/正文拉走，也不改变编辑焦点。
    const bounds = tree.getBoundingClientRect(), target = row.getBoundingClientRect();
    const top = bounds.top + tree.clientTop, bottom = top + tree.clientHeight;
    if (target.top < top) tree.scrollTop += target.top - top;
    else if (target.bottom > bottom) tree.scrollTop += target.bottom - bottom;
  }, [selectionKey, page, query, collapsed, revealRequestId]);

  function toggleGroup(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const visibleChapters = groups.reduce((sum, group) => sum + group.chapters.length, 0);
  if (query.trim() && visibleChapters === 0) {
    // 搜索/筛选无结果：回显关键词并给清除入口，不能显示「还没有章节」。
    return (
      <WorkspaceState
        kind="no-results"
        title={`没有匹配「${query.trim()}」的章节或场景`}
        hint="换一个关键词，或清除搜索查看全部章节。"
        action={
          <button type="button" className="novel-btn-ghost" onClick={onClearQuery}>
            清除搜索
          </button>
        }
      />
    );
  }

  return (
    <>
    <ManuscriptDirectoryPagination page={page} pageCount={pageCount} selectedPage={selectedPage} disabled={busy}
      onChange={next => { setPage(next); if (treeRef.current) treeRef.current.scrollTop = 0; }} />
    <ul className="novel-scb-tree" ref={treeRef} aria-label="章节与场景目录">
      {windows.filter(group => group.end > page * PAGE_SIZE && group.start < (page + 1) * PAGE_SIZE).map((group) => {
        const open = group.open;
        return (
          <li key={group.key} className="novel-scb-tree-group">
            <button
              type="button"
              className="ui-list-row novel-scb-tree-row"
              data-selection-variant="neutral"
              aria-label={`${group.title}，${query.trim() ? "匹配 " : ""}${group.chapters.length} 章`}
              aria-expanded={open}
              disabled={Boolean(query.trim())}
              onClick={() => toggleGroup(group.key)}
            >
              {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              <span className="novel-scb-row-text">
                <span className="novel-scb-directory-label">
                  <NovelDirectoryVolumeBadge volume={group.isVolume} />
                  <span className="novel-scb-row-name">{group.title}</span>
                </span>
                <NovelDirectoryWordCount count={group.wordCount} />
              </span>
              <span className="novel-scb-badge">{group.chapters.length}</span>
            </button>
            {open && (
              <div className="novel-scb-tree-children novel-directory-child">
                {group.rows.filter(row => row.end > page * PAGE_SIZE && row.start < (page + 1) * PAGE_SIZE).map((row) => {
                  const { chapter } = row;
                  const chapterScenes = scenesByChapter.get(chapter.id) ?? [];
                  const firstScene = Math.max(0, page * PAGE_SIZE - row.start - 1);
                  const isActive = chapterId === chapter.id;
                  const visibleScenes = row.scenes.slice(firstScene, Math.max(0, (page + 1) * PAGE_SIZE - row.start - 1));
                  const sceneIsCurrent = visibleScenes.some(scene => scene.id === selectedId);
                  return (
                    <div key={chapter.id}>
                      <button
                        type="button"
                        className={`ui-list-row novel-scb-tree-row${isActive ? " is-selected" : ""}`}
                        data-selection-variant="neutral"
                        data-chapter-tree-id={chapter.id}
                        aria-current={isActive && !sceneIsCurrent ? "true" : undefined}
                        aria-expanded={chapterScenes.length > 0 ? visibleScenes.length > 0 : undefined}
                        onClick={() => onSelectChapter(chapter.id)}
                      >
                        <span className="novel-scb-row-text">
                          <NovelDirectoryChapterLine as="span" className="novel-scb-directory-label"
                            ordinal={ordinals.get(chapter.id) ?? null}>
                            <span className="novel-scb-row-name">{chapter.title}</span>
                          </NovelDirectoryChapterLine>
                          <NovelDirectoryWordCount count={chapter.wordCount} />
                        </span>
                        <span className="novel-scb-badge">{chapterScenes.length}</span>
                      </button>
                      {visibleScenes.map(scene => (
                          <div className="novel-scb-tree-children" key={scene.id}>
                            <div className="novel-scb-tree-row-wrap">
                              <button
                                type="button"
                                className={`ui-list-row novel-scb-tree-row${selectedId === scene.id ? " is-selected" : ""}`}
                                data-selection-variant="neutral"
                                aria-label={`场景 ${scene.title}`}
                                data-scene-tree-id={scene.id}
                                aria-current={selectedId === scene.id ? "true" : undefined}
                                onClick={() => onSelectScene(scene)}
                              >
                                <FileText size={13} />
                                <span className="novel-scb-row-text">
                                  <span className="novel-scb-row-name">{scene.title}</span>
                                  <span className="novel-scb-row-meta">
                                    {SCENE_STATUS_LABELS[scene.status]}
                                    {scene.povCharacterId
                                      ? ` · POV ${
                                          povNameById.get(scene.povCharacterId) ?? "已选对象"
                                        }`
                                      : ""}
                                    {scene.targetWordCount > 0
                                      ? ` · 预计 ${scene.targetWordCount.toLocaleString("zh-CN")} 字`
                                      : ""}
                                  </span>
                                </span>
                              </button>
                              {isActive && <span className="novel-scb-row-actions">
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`上移场景 ${scene.title}`}
                                  data-tip="上移"
                                  disabled={archived || busy || chapterScenes[0]?.id === scene.id}
                                  onClick={() => onMove(scene, -1)}
                                >
                                  <ArrowUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`下移场景 ${scene.title}`}
                                  data-tip="下移"
                                  disabled={archived || busy || chapterScenes.at(-1)?.id === scene.id}
                                  onClick={() => onMove(scene, 1)}
                                >
                                  <ArrowDown size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`删除场景 ${scene.title}`}
                                  data-tip="删除场景"
                                  disabled={archived || busy}
                                  onClick={() => onDelete(scene)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </span>}
                            </div>
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </li>
        );
      })}
    </ul>
    </>
  );
}

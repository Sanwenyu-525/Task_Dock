import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, ChevronRight, FileText, Trash2 } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import type { NovelChapterSummary, NovelCharacter } from "./types";
import { SCENE_STATUS_LABELS, type NovelScenePlan } from "./timelineScene";
import type { SceneVolume } from "./useSceneData";

interface VolumeGroup {
  key: string;
  title: string;
  chapters: NovelChapterSummary[];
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
  useEffect(() => {
    if (!revealRequestId || revealedRequest.current === revealRequestId || selectedId !== revealSceneId) return;
    const chapter = chapters.find(row => row.id === chapterId);
    if (!chapter) return;
    const group = volumes.some(row => row.id === chapter.volumeId) ? chapter.volumeId! : "__orphan__";
    setCollapsed(previous => {
      if (!previous.has(group)) return previous;
      const next = new Set(previous); next.delete(group); return next;
    });
    revealedRequest.current = revealRequestId;
  }, [revealRequestId, revealSceneId, selectedId, chapterId, chapters, volumes]);
  const povNameById = useMemo(
    () => new Map(characters.map((item) => [item.id, item.name])),
    [characters],
  );

  const groups = useMemo<VolumeGroup[]>(() => {
    const q = query.trim();
    const matchChapter = (chapter: NovelChapterSummary) => {
      if (!q) return true;
      if (chapter.title.includes(q)) return true;
      return (scenesByChapter.get(chapter.id) ?? []).some((scene) => scene.title.includes(q));
    };
    const volumeIds = new Set(volumes.map((volume) => volume.id));
    const list: VolumeGroup[] = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => ({
        key: volume.id,
        title: volume.title,
        chapters: chapters.filter(
          (chapter) => chapter.volumeId === volume.id && matchChapter(chapter),
        ),
      }));
    const orphans = chapters.filter(
      (chapter) => !chapter.volumeId || !volumeIds.has(chapter.volumeId),
    );
    if (orphans.length > 0) {
      list.push({
        key: "__orphan__",
        title: "未分卷",
        chapters: orphans.filter(matchChapter),
      });
    }
    return list;
  }, [chapters, volumes, scenesByChapter, query]);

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
    <ul className="novel-scb-tree">
      {groups.map((group) => {
        const open = query.trim() ? true : !collapsed.has(group.key);
        return (
          <li key={group.key} className="novel-scb-tree-group">
            <button
              type="button"
              className="novel-scb-tree-row"
              aria-expanded={open}
              onClick={() => toggleGroup(group.key)}
            >
              <ChevronRight size={13} />
              <span className="novel-scb-row-name">{group.title}</span>
              <span className="novel-scb-badge">{group.chapters.length}</span>
            </button>
            {open && (
              <div className="novel-scb-tree-children">
                {group.chapters.map((chapter) => {
                  const chapterScenes = scenesByChapter.get(chapter.id) ?? [];
                  const isActive = chapterId === chapter.id;
                  return (
                    <div key={chapter.id}>
                      <button
                        type="button"
                        className={`novel-scb-tree-row${isActive ? " is-active" : ""}`}
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => onSelectChapter(chapter.id)}
                      >
                        <BookOpen size={13} />
                        <span className="novel-scb-row-name">{chapter.title}</span>
                        <span className="novel-scb-badge">{chapterScenes.length}</span>
                      </button>
                      {isActive &&
                        chapterScenes.map((scene, index) => (
                          <div className="novel-scb-tree-children" key={scene.id}>
                            <div className="novel-scb-tree-row-wrap">
                              <button
                                type="button"
                                className={`novel-scb-tree-row${selectedId === scene.id ? " is-active" : ""}`}
                                aria-label={`场景 ${scene.title}`}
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
                                      ? ` · 计划 ${scene.targetWordCount} 字`
                                      : ""}
                                  </span>
                                </span>
                              </button>
                              <span className="novel-scb-row-actions">
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`上移场景 ${scene.title}`}
                                  data-tip="上移"
                                  disabled={archived || busy || index === 0}
                                  onClick={() => onMove(scene, -1)}
                                >
                                  <ArrowUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`下移场景 ${scene.title}`}
                                  data-tip="下移"
                                  disabled={archived || busy || index === chapterScenes.length - 1}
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
                              </span>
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
  );
}

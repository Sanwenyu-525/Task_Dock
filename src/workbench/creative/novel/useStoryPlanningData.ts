import { useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import type { CreativeModuleProps } from "../types";
import { novelChapterList, novelStoryPlanningSnapshot, novelVolumeList } from "./ipc";
import { readNovelChapterPages, UnsupportedChapterPagingError } from "./readNovelDirectory";
import { firstPublicationChapter } from "./firstPublicationChapter";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";
import type { NovelChapterSummary } from "./types";
import { errorText } from "./shared";

const KINDS = ["novel.story_brief", "novel.plotlines", "novel.story_thread", "novel.outline", "novel.chapter", "novel.volume", "novel.character_arc", "novel.character_arc_node"] as const;
type Data = {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  chapters: NovelChapterSummary[];
  volumes: Array<{ id: string; title: string; sortOrder: number }>;
  volumeError: string | null;
  firstChapter: NovelChapterSummary | null;
  chapterOrderError: string | null;
  pagingError: string | null;
};

async function planningDirectory(projectId: string, valid: () => boolean) {
  const directory = await readNovelChapterPages(projectId, novelChapterList, valid).catch((error: unknown) => {
    if (error instanceof UnsupportedChapterPagingError) return null;
    throw error;
  });
  if (!directory) {
    // 老宿主无法验证后续页，企划仍可查看，不能拿截断目录编辑大纲。
    return { chapters: [], volumes: [], volumeError: null, pagingError: "章节或分卷列表未完整读取，请更新桌面版本后重新读取。" };
  }
  const { chapters, volumes } = directory;
  if (volumes) return { chapters, volumes, volumeError: null, pagingError: null };
  try {
    const legacy = await novelVolumeList(projectId);
    const volumeError = legacy?.truncated ? "分卷列表未完整读取，请重新读取。"
      : !Array.isArray(legacy?.volumes) ? "未取得分卷列表，请重新读取。" : null;
    return { chapters, volumes: legacy?.volumes ?? [], volumeError, pagingError: null };
  } catch (error) {
    return { chapters, volumes: [], volumeError: errorText(error), pagingError: null };
  }
}

export function useStoryPlanningData(projectId: string, onNotice: CreativeModuleProps["onNotice"]) {
  const scopeRef = useRef({ projectId, epoch: 0, seq: 0, active: true });
  if (scopeRef.current.projectId !== projectId) scopeRef.current = { projectId, epoch: 0, seq: 0, active: true };
  const scope = scopeRef.current;
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  async function read(notify: boolean) {
    if (scopeRef.current !== scope || !scope.active) return;
    const epoch = scope.epoch;
    const seq = ++scope.seq;
    const valid = () => scopeRef.current === scope && scope.epoch === epoch && scope.seq === seq;
    setLoading(true);
    setLoadError(null);
    try {
      const [snapshot, directory] = await Promise.all([
        novelStoryPlanningSnapshot(projectId), planningDirectory(projectId, valid),
      ]);
      if (!valid()) return;
      if (snapshot == null) throw new Error("故事规划快照返回为空");
      const chapterOrderError = directory.pagingError || directory.volumeError;
      setData({
        projectId, snapshot, ...directory, chapterOrderError,
        firstChapter: chapterOrderError ? null : firstPublicationChapter(directory.chapters, directory.volumes),
      });
      return snapshot;
    } catch (error) {
      if (valid()) {
        setLoadError(errorText(error));
        if (notify) onNotice("error", errorText(error));
      }
    } finally {
      if (valid()) setLoading(false);
    }
  }
  const load = () => read(false);
  const refresh = async () => { await read(true); };
  useEffect(() => {
    scope.active = true;
    setData(null);
    void read(false);
    return () => { scope.active = false; scope.epoch += 1; };
    // 每个项目代次拥有读取序列，A→B→A 不复用 A 的旧闭包。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useProjectOperationRefresh(projectId, KINDS, () => void refresh());
  const current = data?.projectId === projectId ? data : null;
  return {
    snapshot: current?.snapshot ?? null, chapters: current?.chapters ?? [],
    volumes: current?.volumes ?? [], volumeError: current?.volumeError ?? null,
    firstChapter: current?.firstChapter ?? null, chapterOrderError: current?.chapterOrderError ?? null,
    pagingError: current?.pagingError ?? null, loading, loadError, load, refresh, readForNavigation: () => read(true),
  };
}

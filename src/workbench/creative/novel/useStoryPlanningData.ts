import { useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import type { CreativeModuleProps } from "../types";
import { novelChapterList, novelStoryPlanningSnapshot, novelVolumeList } from "./ipc";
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
};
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
      const [snapshot, chapters, volumeResult] = await Promise.all([
        novelStoryPlanningSnapshot(projectId), novelChapterList(projectId),
        novelVolumeList(projectId).then(
          (value) => ({ value, error: null }),
          (error: unknown) => ({ value: null, error: errorText(error) }),
        ),
      ]);
      if (!valid()) return;
      // 主快照兑现 null，或章节辅助列表缺数组：按页面级失败分流（catch 落 loadError 与重试），
      // 不解引用空值，也不用空数组冒充成功空态。
      if (snapshot == null || !Array.isArray(chapters?.chapters)) {
        throw new Error("故事规划快照返回为空");
      }
      const chapterOrderError = chapters.truncated || volumeResult.value?.truncated
        ? "章节或分卷列表未完整读取，请到正文目录选择章节。"
        : volumeResult.error || (!Array.isArray(volumeResult.value?.volumes)
          ? "未取得分卷顺序，请到正文目录选择章节。" : null);
      setData({
        projectId, snapshot, chapters: chapters.chapters, chapterOrderError,
        volumes: volumeResult.value?.volumes ?? [],
        volumeError: volumeResult.error || (volumeResult.value?.truncated ? "分卷列表未完整读取，请重新读取。"
          : !Array.isArray(volumeResult.value?.volumes) ? "未取得分卷列表，请重新读取。" : null),
        firstChapter: chapterOrderError ? null : firstPublicationChapter(chapters.chapters, volumeResult.value!.volumes),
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
    loading, loadError, load, refresh, readForNavigation: () => read(true),
  };
}

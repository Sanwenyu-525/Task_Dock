import { useCallback, useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../../hooks/useProjectOperationRefresh";
import { novelChapterList, novelVolumeList, novelStoryPlanningSnapshot, novelTimelineSnapshot } from "../ipc";
import { readNovelDirectory } from "../readNovelDirectory";
import { novelScenePlanningSnapshot } from "../sceneIpc";
import { errorText } from "../shared";
import { NARRATIVE_SOURCES, type NarrativeSource, type NarrativeSourceData } from "./novelGraph.providers";

const EXTERNAL_KINDS = ["novel.character", "novel.worldview"];

/** 世界观与人物外部提交统一作废图谱和所选节点引用，保留视图及选中 ID。 */
export function useNovelGraphRefresh(projectId: string) {
  const [reloadCounter, setReloadCounter] = useState(0);
  const [refsReloadCounter, setRefsReloadCounter] = useState(0);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    setReloadCounter((counter) => counter + 1);
    setRefsReloadCounter((counter) => counter + 1);
  });
  return { reloadCounter, setReloadCounter, refsReloadCounter, setRefsReloadCounter };
}

type Stage = { state: "idle" | "loading" | "ready" | "error"; message?: string; truncated?: boolean };
type Scope = {
  project: string;
  data: Partial<NarrativeSourceData>;
  status: Record<NarrativeSource, Stage>;
};
function baseline(project: string): Scope {
  return { project, data: {}, status: {
    scene: { state: "idle" }, timeline: { state: "idle" }, story: { state: "idle" }, chapter: { state: "idle" },
  } };
}
const readers: { [K in NarrativeSource]: (projectId: string, isCurrent: () => boolean) => Promise<NarrativeSourceData[K]> } = {
  scene: novelScenePlanningSnapshot, timeline: novelTimelineSnapshot,
  story: novelStoryPlanningSnapshot,
  chapter: async (projectId, isCurrent) => ({
    ...await readNovelDirectory(projectId, novelChapterList, novelVolumeList, isCurrent), truncated: false,
  }),
};

function validate<K extends NarrativeSource>(key: K, input: NarrativeSourceData[K]) {
  const spec = {
    scene: ["scenes", "links"],
    timeline: ["events", "relations", "presentations", "eventLinks"],
    story: ["nodes", "plotlines", "nodePlotlines"],
    chapter: ["chapters"],
  }[key];
  if (!input || !spec.every((field) => Array.isArray((input as unknown as Record<string, unknown>)[field]))) {
    throw new Error("数据来源未返回有效快照");
  }
  return input;
}

/** Each opt-in source owns its request id and stale data; changing project hides old data immediately. */
export function useNovelGraphSources(projectId: string, enabled: boolean) {
  const [stored, setStored] = useState<Scope>(() => baseline(projectId));
  const [revision, setRevision] = useState(0);
  const scope = useRef<{ projectId: string; ticket: Record<NarrativeSource, number> } | null>(null);
  const run = useCallback(async <K extends NarrativeSource>(key: K, request: NonNullable<typeof scope.current>) => {
    const t = ++request.ticket[key];
    const current = () => scope.current === request && request.ticket[key] === t;
    setStored((previous) => previous.project === request.projectId
      ? { ...previous, status: { ...previous.status, [key]: { state: "loading", truncated: previous.status[key].truncated } } }
      : previous);
    try {
      const value = validate(key, await readers[key](request.projectId, current));
      if (!current()) return;
      const truncated = key === "chapter" && Boolean((value as NarrativeSourceData["chapter"]).truncated);
      setStored((previous) => current() && previous.project === request.projectId
        ? { ...previous, data: { ...previous.data, [key]: value }, status: { ...previous.status, [key]: { state: "ready", truncated } } }
        : previous);
    } catch (error) {
      if (!current()) return;
      setStored((previous) => current() && previous.project === request.projectId
        ? { ...previous, status: { ...previous.status, [key]: { ...previous.status[key], state: "error", message: errorText(error) } } }
        : previous);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      scope.current = null;
      setStored(baseline(projectId));
      return;
    }
    const request = { projectId, ticket: { scene: 0, timeline: 0, story: 0, chapter: 0 } };
    scope.current = request;
    setStored((v) => v.project === projectId ? v : baseline(projectId));
    for (const key of NARRATIVE_SOURCES) void run(key, request);
    return () => { if (scope.current === request) scope.current = null; };
  }, [enabled, projectId, revision, run]);
  const reload = useCallback((source?: NarrativeSource) => {
    if (!source) { setRevision((n) => n + 1); return; }
    if (scope.current?.projectId === projectId) void run(source, scope.current);
  }, [projectId, run]);
  const result = enabled && stored.project === projectId ? stored : baseline(projectId);
  return { data: result.data, status: result.status, reload };
}

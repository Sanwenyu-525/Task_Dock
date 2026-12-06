import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { normalizeError } from "../../../lib/errors";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import type { NovelStoryThreadSnapshot } from "./arcsThreads";
import type { NovelScenePlan, NovelTimelineSnapshot } from "./timelineScene";
import { novelStoryThreadSnapshot, novelTimelineSnapshot, novelWorldviewGet } from "./ipc";
import { errorText } from "./shared";

type ReadResult<T> = { projectId: string; refreshKey: unknown; value: T | null; error: string | null };
type WorldviewRead = {
  projectId: string;
  refreshKey: unknown;
  ids: string[];
  entries: Map<string, { available: boolean; error?: string }>;
};
type ObjectContext = {
  projectId: string;
  findingId: string;
  scenes: NovelScenePlan[];
  sceneUnavailable: boolean;
  timeline: ReadResult<NovelTimelineSnapshot> | null;
  threads: ReadResult<NovelStoryThreadSnapshot> | null;
  worldview: WorldviewRead | null;
  worldviewIds: string[];
  refreshKey: unknown;
  blocked: boolean;
  onNavigate?: CreativeModuleProps["navigateTo"];
};
const Context = createContext<ObjectContext | null>(null);

type Props = Omit<ObjectContext, "timeline" | "threads" | "worldview"> & { children: ReactNode };

/** 一次读取同项目快照供整份详情复用，历史证据保持原样；每行不发请求。 */
export function ContinuityObjectNavigation(props: Props) {
  const { projectId, refreshKey, worldviewIds } = props;
  const enabled = Boolean(props.onNavigate);
  const [timeline, setTimeline] = useState<ReadResult<NovelTimelineSnapshot> | null>(null);
  const [threads, setThreads] = useState<ReadResult<NovelStoryThreadSnapshot> | null>(null);
  const [worldview, setWorldview] = useState<WorldviewRead | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setTimeline(null); setThreads(null);
    void Promise.resolve().then(() => novelTimelineSnapshot(projectId)).then(value => {
      if (!value || !Array.isArray(value.events) || !Array.isArray(value.relations) || !Array.isArray(value.presentations)) {
        throw new Error("时间线快照不完整");
      }
      if (current) setTimeline({ projectId, refreshKey, value, error: null });
    }).catch(error => {
      if (current) setTimeline({ projectId, refreshKey, value: null, error: errorText(error) });
    });
    void Promise.resolve().then(() => novelStoryThreadSnapshot(projectId)).then(value => {
      if (!value || !Array.isArray(value.threads) || !Array.isArray(value.links)) throw new Error("线索快照不完整");
      if (current) setThreads({ projectId, refreshKey, value, error: null });
    }).catch(error => {
      if (current) setThreads({ projectId, refreshKey, value: null, error: errorText(error) });
    });
    return () => { current = false; };
  }, [projectId, refreshKey, enabled]);
  useEffect(() => {
    if (!enabled || worldviewIds.length === 0) return;
    let current = true;
    // 世界观列表有分页，逐个读取本条发现实际引用的 ID，并在各证据行之间复用。
    void Promise.all(worldviewIds.map(async id => {
      try {
        const { entry } = await novelWorldviewGet(id);
        return [id, { available: entry?.id === id && entry.projectId === projectId }] as const;
      } catch (error) {
        const failure = normalizeError(error);
        return [id, { available: false, error: failure.code === "NOT_FOUND" ? undefined : failure.message }] as const;
      }
    })).then(rows => {
      if (current) setWorldview({ projectId, refreshKey, ids: worldviewIds, entries: new Map(rows) });
    });
    return () => { current = false; };
  }, [projectId, refreshKey, enabled, worldviewIds]);
  return <Context.Provider value={{ ...props, timeline, threads, worldview }}>{props.children}</Context.Provider>;
}

const LABELS: Record<string, string> = {
  thread: "打开线索",
  thread_link: "打开线索关联",
  timeline_event: "打开时间线事件",
  timeline_relation: "打开时间关系",
  scene: "打开场景",
  presentation: "打开事件呈现",
  worldview: "打开世界观条目",
};

/** 只接受当前快照里同项目的稳定对象，不按标题或关联端点替代缺失对象。 */
export function ContinuityObjectLink({ refType, refId }: { refType: string; refId: string }) {
  const context = useContext(Context);
  const label = LABELS[refType];
  if (!context?.onNavigate || !label) return null;
  const { projectId, findingId, refreshKey, blocked } = context;
  const returnTo = { moduleId: "continuity" as const, findingId };
  let target: CreativeNavigationTarget | null = null;
  let unavailable = "原对象已不存在或不属于当前项目。";
  if (refType === "scene") {
    if (context.sceneUnavailable) unavailable = "场景引用尚未核实，请刷新后重试。";
    else if (context.scenes.some(row => row.id === refId && row.projectId === projectId)) {
      target = { moduleId: "scenePlanning", sceneId: refId, returnTo };
    }
  } else if (refType === "worldview") {
    const read = context.worldview;
    if (read?.projectId !== projectId || read.refreshKey !== refreshKey || read.ids !== context.worldviewIds) {
      unavailable = "正在核实原对象…";
    } else {
      const entry = read.entries.get(refId);
      if (entry?.available) target = { moduleId: "worldview", entryId: refId, returnTo };
      else if (entry?.error) unavailable = `原对象读取失败：${entry.error}。请刷新后重试。`;
    }
  } else {
    const read = ["thread", "thread_link"].includes(refType) ? context.threads : context.timeline;
    if (!read || read.projectId !== projectId || read.refreshKey !== refreshKey) unavailable = "正在核实原对象…";
    else if (read.error) unavailable = `原对象读取失败：${read.error}。请刷新后重试。`;
    else if (refType === "thread" || refType === "thread_link") {
      const data = context.threads?.value;
      if (refType === "thread" && data?.threads.some(row => row.id === refId && row.projectId === projectId)) {
        target = { moduleId: "threads", threadId: refId, returnTo };
      } else if (refType === "thread_link") {
        const link = data?.links.find(row => row.id === refId && row.projectId === projectId);
        if (link && data?.threads.some(row => row.id === link.threadId && row.projectId === projectId)) {
          target = { moduleId: "threads", threadLinkId: refId, returnTo };
        }
      }
    } else {
      const data = context.timeline?.value;
      if (refType === "timeline_event" && data?.events.some(row => row.id === refId && row.projectId === projectId)) {
        target = { moduleId: "timeline", eventId: refId, returnTo };
      } else if (refType === "timeline_relation" && data?.relations.some(row => row.id === refId && row.projectId === projectId)) {
        target = { moduleId: "timeline", relationId: refId, returnTo };
      } else if (refType === "presentation") {
        const presentation = data?.presentations.find(row => row.id === refId && row.projectId === projectId);
        if (presentation && data?.events.some(row => row.id === presentation.eventId && row.projectId === projectId)) {
          target = { moduleId: "timeline", presentationId: refId, returnTo };
        }
      }
    }
  }
  if (!target) return <span className="novel-meta" data-ref-type={refType} data-ref-id={refId}>{unavailable}</span>;
  return (
    <button type="button" className="novel-btn" data-ref-type={refType} data-ref-id={refId}
      disabled={blocked} onClick={() => target && context.onNavigate?.(target)}>{label}</button>
  );
}

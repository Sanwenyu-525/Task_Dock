import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import type { NovelCharacterArc, NovelCharacterArcNode, NovelCharacterArcSnapshot } from "./arcsThreads";
import { novelChapterList, novelCharacterArcSnapshot } from "./ipc";
import { readNovelChapterPages } from "./readNovelDirectory";
import { errorText } from "./shared";
import type { ArcDataState } from "./useArcData";

type Origin = Extract<CreativeNavigationTarget, { moduleId: "characterArcs" }>;
type Options = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "navigateTo" | "onNotice"> & {
  data: ArcDataState;
  selectedArcId: string | null;
  nodeTarget: string | null;
  tab: "arcs" | "stages";
  blocked: boolean;
  select: (arc: NovelCharacterArc) => void;
};

function checkOrigin(snapshot: Pick<NovelCharacterArcSnapshot, "arcs" | "nodes">, projectId: string, origin: Origin) {
  const arc = snapshot.arcs.find(row => row.id === origin.arcId && row.projectId === projectId);
  if (!arc) throw new Error("当前项目中找不到原弧光。");
  const node = snapshot.nodes.find(row => row.id === origin.nodeId && row.projectId === projectId && row.arcId === arc.id);
  if (!node) throw new Error("原弧光中找不到这个节点。");
  if (!node.chapterId) throw new Error("原弧光节点已解除章节关联。");
  if (node.chapterId !== origin.fromChapterId) throw new Error("原弧光节点已改为关联其他章节。");
  // 快照中的章名由节点和章节的项目 ID 共同 JOIN，失效的弱引用返回空串。
  if (!node.chapterTitle) throw new Error("原弧光节点关联的章节已不可用。");
  return arc;
}

async function verifyActiveChapter(projectId: string, chapterId: string, current: () => boolean) {
  const { chapters } = await readNovelChapterPages(projectId, novelChapterList, current);
  if (!chapters.some(row => row.id === chapterId)) throw new Error("原弧光节点关联的章节已不可用。");
}

export function useArcNodeNavigation(options: Options) {
  const { projectId, navigationRequest: request, data: { readCore }, selectedArcId, nodeTarget, tab, blocked } = options;
  const latest = useRef(options);
  latest.current = options;
  const [located, setLocated] = useState<{ projectId: string; requestId: string; origin: Origin } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const pending = useRef<symbol | null>(null);
  const consumed = useRef<string | null>(null);
  const requestOwner = useRef<{ id: string; projectId: string } | null>(null);
  useLayoutEffect(() => {
    setOpening(null);
    return () => { pending.current = null; };
  }, [projectId, selectedArcId, nodeTarget, tab, blocked, request?.id]);

  useEffect(() => {
    if (!request || request.target.moduleId !== "characterArcs" || consumed.current === request.id) return;
    if (requestOwner.current?.id === request.id && requestOwner.current.projectId !== projectId) return;
    requestOwner.current = { id: request.id, projectId };
    let active = true;
    const { id: requestId, target: origin } = request;
    const current = () => active && latest.current.projectId === projectId && latest.current.navigationRequest?.id === requestId;
    const problem = () => {
      if (Date.now() - request.createdAt >= 20_000) return "返回原弧光节点的请求已过期。";
      if (latest.current.blocked || dirtyModuleGuard()?.id === `novel-relation-stages:${projectId}`)
        return "当前有未完成的编辑，请处理后再定位弧光节点。";
      return null;
    };
    async function locate() {
      try {
        const before = problem();
        if (before) throw new Error(before);
        const snapshot = await readCore(true);
        if (!current()) return;
        const after = problem();
        if (after) throw new Error(after);
        if (!snapshot) throw new Error("未能核对当前项目的弧光节点，请重新打开。");
        const arc = checkOrigin(snapshot, projectId, origin);
        await verifyActiveChapter(projectId, origin.fromChapterId, current);
        if (!current()) return;
        const finalProblem = problem();
        if (finalProblem) throw new Error(finalProblem);
        latest.current.select(arc);
        setLocated({ projectId, requestId, origin });
      } catch (error) {
        if (!current()) return;
        setLocated(null);
        latest.current.onNotice("info", errorText(error));
      }
      if (current()) {
        consumed.current = requestId;
        latest.current.onNavigationConsumed?.(requestId);
      }
    }
    void locate();
    return () => { active = false; };
  }, [projectId, request, readCore]);

  async function open(node: NovelCharacterArcNode) {
    if (blocked || tab !== "arcs" || pending.current || !options.navigateTo || !node.chapterId ||
        node.projectId !== projectId || node.arcId !== selectedArcId) return;
    const origin: Origin = { moduleId: "characterArcs", arcId: node.arcId, nodeId: node.id, fromChapterId: node.chapterId };
    const ticket = Symbol();
    pending.current = ticket;
    setOpening(node.id);
    try {
      const snapshot = await novelCharacterArcSnapshot(projectId);
      if (pending.current !== ticket) return;
      if (!snapshot) throw new Error("未能读取当前项目的弧光快照。");
      checkOrigin(snapshot, projectId, origin);
      await verifyActiveChapter(projectId, origin.fromChapterId, () => pending.current === ticket);
      if (pending.current !== ticket) return;
      checkOrigin(latest.current.data, projectId, origin);
      latest.current.navigateTo?.({ moduleId: "manuscript", chapterId: origin.fromChapterId, returnTo: origin });
    } catch (error) {
      if (pending.current !== ticket) return;
      latest.current.onNotice("error", `无法打开正文：${errorText(error)}`);
      void latest.current.data.reload();
    } finally {
      if (pending.current === ticket) {
        pending.current = null;
        setOpening(null);
      }
    }
  }

  return {
    open: options.navigateTo ? open : undefined, blocked, opening,
    located: located?.projectId === projectId && located.origin.arcId === selectedArcId ? located : null,
  };
}

export type ArcNodeNavigation = ReturnType<typeof useArcNodeNavigation>;

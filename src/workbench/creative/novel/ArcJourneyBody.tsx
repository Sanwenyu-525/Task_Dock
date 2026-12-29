import { useEffect, useMemo, useRef } from "react";
import { Trash2 } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import { ARC_NODE_KIND_LABELS, ARC_STATUS_LABELS, type NovelCharacterArc, type NovelCharacterArcNode } from "./arcsThreads";
import type { ChapterOption } from "./chapterLabels";
import type { NovelScenePlan } from "./timelineScene";
import type { ArcNodeNavigation } from "./useArcNodeNavigation";

/** 成长轨迹主体：成长阶段（起点 / 转折 / 终点）+ 关键事件时间线。 */
export function ArcJourneyBody({
  arc,
  nodes,
  chapterOptions,
  chapterCatalogReady,
  scenes,
  sceneCatalogReady,
  navigation,
  archived,
  onAddNode,
  onSelectNode,
  onDeleteNode,
}: {
  arc: NovelCharacterArc;
  nodes: NovelCharacterArcNode[];
  chapterOptions: ChapterOption[];
  chapterCatalogReady: boolean;
  scenes: NovelScenePlan[];
  sceneCatalogReady: boolean;
  navigation: ArcNodeNavigation;
  archived: boolean;
  onAddNode: () => void;
  onSelectNode: (node: NovelCharacterArcNode) => void;
  onDeleteNode: (node: NovelCharacterArcNode) => void;
}) {
  const linkedChapters = useMemo(
    () => new Set(nodes.map((node) => node.chapterId).filter((id): id is string => Boolean(id))).size,
    [nodes],
  );
  const labels = useMemo(() => new Map(chapterOptions.map(option => [option.id, option.label])), [chapterOptions]);
  const locatedTitle = useRef<HTMLButtonElement>(null);
  const { located } = navigation;
  useEffect(() => {
    locatedTitle.current?.focus({ preventScroll: true });
    locatedTitle.current?.scrollIntoView?.({ block: "nearest" });
  }, [located]);

  return (
    <>
      <p className="novel-arc-premise">{arc.premise.trim() || "未填写弧光概述。"}</p>

      <section className="novel-arc-rail" aria-label="成长阶段">
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">起点 · 初始信念</span>
          <strong>{arc.initialBelief.trim() || "未填写"}</strong>
          <span className="novel-meta">初始目标：{arc.initialGoal.trim() || "未填写"}</span>
        </article>
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">转折 · 内在缺陷 / 关键挑战</span>
          <strong>{arc.innerFlaw.trim() || "未填写内在缺陷"}</strong>
          <span className="novel-meta">{arc.keyChallenge.trim() || "未填写关键挑战"}</span>
        </article>
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">终点 · 终局状态</span>
          <strong>{arc.finalState.trim() || "未填写"}</strong>
          <span className="novel-meta">状态变化：{ARC_STATUS_LABELS[arc.status]}</span>
        </article>
      </section>

      <header className="novel-arc-timeline-head">
        <h4>关键事件</h4>
        <span className="novel-meta">
          {nodes.length} 个节点 · 关联 {linkedChapters} 章
        </span>
      </header>

      {nodes.length === 0 ? (
        <WorkspaceState
          kind="no-data"
          title="这条弧光还没有节点"
          hint="节点记录起点、转折、危机、抉择与收束，可关联章节、场景、时间事件与大纲 Beat。"
          action={
            <button type="button" className="novel-btn" disabled={archived} onClick={onAddNode}>
              新增第一个节点
            </button>
          }
        />
      ) : (
        <ol className="novel-arc-timeline" aria-label="弧光关键事件时间线">
          {nodes.map((node, index) => {
            const volumeChapter = node.chapterId ? labels.get(node.chapterId) : undefined;
            const chapter = volumeChapter || node.chapterTitle || node.chapterId;
            // 历史名称不是活动章节证明；只在目录已核验且存在精确ID时提供正文入口。
            const openChapter = chapterCatalogReady && node.chapterId && volumeChapter ? navigation.open : undefined;
            const isLocated = located?.origin.nodeId === node.id && located.origin.fromChapterId === node.chapterId;
            const scene = node.sceneId ? scenes.find(row => row.id === node.sceneId) : null;
            const sceneIssue = !node.sceneId ? null : !sceneCatalogReady || !chapterCatalogReady
              ? "场景位置待核验" : !scene || !labels.has(scene.chapterId)
                ? "原场景或所属章节已不可用" : node.chapterId && scene.chapterId !== node.chapterId
                  ? "原场景与所记章节不一致" : null;
            const refs = [
              !openChapter && chapter ? `章节 · ${chapter}` : null,
              node.sceneTitle || node.sceneId ? `场景 · ${node.sceneTitle || node.sceneId}` : null,
              node.timelineEventTitle || node.timelineEventId ? `事件 · ${node.timelineEventTitle || node.timelineEventId}` : null,
              node.outlineNodeTitle || node.outlineNodeId ? `大纲 · ${node.outlineNodeTitle || node.outlineNodeId}` : null,
            ].filter((item): item is string => Boolean(item));
            return (
              <li className="novel-arc-timeline-item" key={node.id} data-arc-node-id={node.id}
                aria-current={isLocated ? "location" : undefined}>
                <span className="novel-arc-timeline-marker" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="novel-arc-timeline-card">
                  <div className="novel-arc-timeline-top">
                    <button
                      type="button"
                      className="novel-arc-timeline-title"
                      ref={isLocated ? locatedTitle : undefined}
                      aria-label={`编辑弧光节点 ${node.title}`}
                      onClick={() => onSelectNode(node)}
                    >
                      {node.title}
                    </button>
                    <span className="novel-arc-node-kind">{ARC_NODE_KIND_LABELS[node.nodeKind]}</span>
                    <button
                      type="button"
                      className="novel-icon-btn"
                      aria-label={`删除弧光节点 ${node.title}`}
                      data-tip="删除节点"
                      disabled={archived}
                      onClick={() => onDeleteNode(node)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {isLocated && <span className="novel-meta" role="status">已从正文返回此节点</span>}
                  {node.description.trim() && (
                    <p className="novel-arc-timeline-desc">{node.description}</p>
                  )}
                  <div className="novel-arc-timeline-refs">
                    {openChapter && <button type="button" className="novel-btn-ghost novel-arc-chapter-link"
                      disabled={navigation.blocked || navigation.opening !== null}
                      data-tip={navigation.blocked ? "请先处理当前编辑，再打开正文" : undefined}
                      onClick={() => void openChapter(node)}>
                      {navigation.opening === node.id ? "正在核对章节…" : `打开正文 · ${volumeChapter ?? `${chapter}（卷名暂不可用）`}`}
                    </button>}
                    {refs.map((ref) => (
                      <span className="novel-arc-timeline-ref" key={ref}>
                        {ref}
                      </span>
                    ))}
                    {node.chapterId && (!chapterCatalogReady || !volumeChapter) && <span className="novel-meta">
                      {chapterCatalogReady ? "原章节已不可用" : "章节位置待核验"}
                    </span>}
                    {sceneIssue && <span className="novel-meta">{sceneIssue}</span>}
                    {!openChapter && refs.length === 0 && <span className="novel-meta">未关联位置</span>}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

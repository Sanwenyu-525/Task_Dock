//! 图谱所选节点详情；精确打开交由宿主执行，沿用保存与导航门禁。
import { ArrowRight } from "lucide-react";
import { WorkspaceState } from "../../../../components/ui";
import type { CreativeModuleProps } from "../../types";
import type { NovelEntityRef } from "../types";
import { refChapterAvailability } from "../chapterLabels";
import { KindIcon, PathNode, NARRATIVE_LABELS, kindLabelOf } from "./NovelGraphNodePresentation";
import type { GraphEdge, GraphNode, NarrativeNodeKind } from "./novelGraph.project";
import "./novelGraphReferences.css";

export interface GraphPath {
  edges: GraphEdge[];
  hops: number;
}

interface DetailPanelProps {
  node: GraphNode;
  incident: GraphEdge[];
  membershipCount: number;
  relationCount: number;
  refs: NovelEntityRef[];
  refsLoading: boolean;
  refsError: string | null;
  onRetryRefs: () => void;
  nodeById: Map<string, GraphNode>;
  onSelect: (id: string) => void;
  switchModule: CreativeModuleProps["switchModule"];
  navigateTo?: CreativeModuleProps["navigateTo"];
  openManuscriptChapter?: (chapterId: string | null) => void;
  path: GraphPath | null;
  pathDepth: number;
  pathNodeIds: string[];
}

export function NovelGraphDetailPanel({
  node,
  incident,
  membershipCount,
  relationCount,
  refs,
  refsLoading,
  refsError,
  onRetryRefs,
  nodeById,
  onSelect,
  switchModule,
  navigateTo,
  openManuscriptChapter,
  path,
  pathDepth,
  pathNodeIds,
}: DetailPanelProps) {
  const isCharacter = node.kind === "character";
  const factionText = isCharacter ? node.faction.trim() : "";
  const isNarrative = node.kind in NARRATIVE_LABELS;
  const narrativeModule = { scene: "scenePlanning", timeline_event: "timeline", outline_node: "storyPlanning",
    plotline: "storyPlanning", chapter: "manuscript" } as const;

  const related = incident
    .map((edge) => {
      const target = nodeById.get(edge.from === node.id ? edge.to : edge.from);
      return target ? { edge, target } : null;
    })
    .filter((item): item is { edge: GraphEdge; target: GraphNode } => Boolean(item));

  const exactJump = node.kind === "chapter" ? Boolean(openManuscriptChapter) : Boolean(navigateTo);
  const narrativeJumpLabels = {
    scene: "打开场景规划", timeline_event: "打开时间线事件", outline_node: "打开大纲节点",
    plotline: "打开剧情线", chapter: "定位正文中的章节",
  };

  function handleJump() {
    if (node.kind === "chapter" && openManuscriptChapter) {
      openManuscriptChapter(node.entityId);
      return;
    }
    if (node.kind !== "chapter" && navigateTo) {
      if (node.kind === "character") navigateTo({ moduleId: "characters", characterId: node.entityId });
      else if (node.kind === "scene") navigateTo({ moduleId: "scenePlanning", sceneId: node.entityId });
      else if (node.kind === "timeline_event") navigateTo({ moduleId: "timeline", eventId: node.entityId });
      else if (node.kind === "outline_node") navigateTo({ moduleId: "storyPlanning", outlineNodeId: node.entityId });
      else if (node.kind === "plotline") navigateTo({ moduleId: "storyPlanning", plotlineId: node.entityId });
      else navigateTo({ moduleId: "worldview", entryId: node.entityId });
      return;
    }
    void switchModule(isCharacter ? "characters" : isNarrative ? narrativeModule[node.kind as NarrativeNodeKind] : "worldview");
  }

  return (
    <div className="novel-graph-detail-body">
      <header className="novel-graph-detail-head">
        <KindIcon node={node} size={20} />
        <div>
          <h3>{node.label}</h3>
          <span className="novel-badge">{node.sub}</span>
        </div>
      </header>

      <section className="novel-graph-detail-section" aria-label="基础信息">
        <h4>基础信息</h4>
        {isCharacter ? (
          <dl className="novel-graph-fields">
            <dt>别名</dt>
            <dd>{node.alias.trim() || "暂无别名"}</dd>
            <dt>状态</dt>
            <dd>{node.sub || "状态未知"}</dd>
            <dt>阵营 / 身份文字</dt>
            <dd>{factionText || "暂未提供"}</dd>
            <dt>关联势力</dt>
            <dd>{node.factionEntryId ? `已关联：${node.factionEntryName?.trim() || "名称暂未提供"}`
              : node.factionEntryId === undefined ? "旧版记录未提供关联信息，文字匹配待确认" : "仅文本，未关联势力"}</dd>
            <dt>标签</dt>
            <dd>{node.tags.length > 0 ? node.tags.join("、") : "暂无标签"}</dd>
            <dt>出场章节</dt>
            <dd>
              <RefsBlock refs={refs} loading={refsLoading} error={refsError} onRetry={onRetryRefs}
                openManuscriptChapter={openManuscriptChapter} />
            </dd>
          </dl>
        ) : isNarrative ? (
          <dl className="novel-graph-fields">
            <dt>类型</dt><dd>{node.sub || kindLabelOf(node)}</dd>
            <dt>摘要</dt><dd>{node.description || "暂无摘要"}</dd>
          </dl>
        ) : (
          <dl className="novel-graph-fields">
            <dt>类型</dt>
            <dd>{node.sub}</dd>
            <dt>描述</dt>
            <dd>{node.description.trim() || "暂无描述"}</dd>
            <dt>标签</dt>
            <dd>{node.tags.length > 0 ? node.tags.join("、") : "暂无标签"}</dd>
            <dt>关联章节</dt>
            <dd>
              <RefsBlock refs={refs} loading={refsLoading} error={refsError} onRetry={onRetryRefs}
                openManuscriptChapter={openManuscriptChapter} />
            </dd>
          </dl>
        )}
      </section>

      <section className="novel-graph-detail-section" aria-label="模块跳转">
        <h4>模块跳转</h4>
        <button
          type="button"
          className="novel-btn novel-btn-ghost novel-graph-jump"
          onClick={handleJump}
        >
          {isCharacter ? "打开人物档案" : isNarrative ? exactJump ? narrativeJumpLabels[node.kind as NarrativeNodeKind] : "打开对应模块" : "打开设定条目"}
        </button>
        {!exactJump && <p className="novel-meta">仅切换到对应模块，不会自动定位到该条目。</p>}
      </section>

      <section className="novel-graph-detail-section" aria-label="关联统计">
        <h4>关联统计</h4>
        <div className="novel-graph-stats">
          <div className="novel-graph-stat">
            <strong>{incident.length}</strong>
            <span>关系数</span>
          </div>
          <div className="novel-graph-stat">
            <strong>{membershipCount}</strong>
            <span>所属组织/成员</span>
          </div>
          <div className="novel-graph-stat">
            <strong>{relationCount}</strong>
            <span>人物关系</span>
          </div>
        </div>
        <p className="novel-meta">关联地点、物品、规则/能力、事件：暂未提供可核对数据。</p>
      </section>

      <section className="novel-graph-detail-section" aria-label="关联路径">
        <h4>路径分析（基于当前可见子图）</h4>
        {path ? (
          <>
            <ol className="novel-graph-path">
              <PathNode node={node} />
              {path.edges.map((edge, index) => {
                const target = pathNodeIds[index + 1]
                  ? nodeById.get(pathNodeIds[index + 1])
                  : undefined;
                return (
                  <li key={edge.id} className="novel-graph-path-step">
                    <ArrowRight size={13} aria-hidden="true" />
                    <span className="novel-graph-path-edge">
                      {edge.label}{edge.from !== pathNodeIds[index] ? "（反向）" : ""}
                    </span>
                    {target ? <PathNode node={target} /> : null}
                    {index === path.edges.length - 1 ? (
                      <span className="novel-graph-path-hops">（{path.hops} 跳）</span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <p className="novel-meta novel-graph-path-note">
              基于当前可见子图：节点与边只来自已加载数据，不是全量。
            </p>
          </>
        ) : (
          <WorkspaceState
            kind="no-data"
            density="inline"
            title={pathDepth === 2 ? "当前可见子图中暂未找到两跳内可达路径" : `当前可见子图中暂未找到 ${pathDepth} 跳内可达路径`}
            hint="路径只基于已加载且当前可见的节点与边；加载更多子图后可能出现新路径。"
          />
        )}
      </section>

      <section className="novel-graph-detail-section" aria-label="主要关联（部分）">
        <h4>主要关联（部分）</h4>
        {related.length === 0 ? (
          <WorkspaceState
            kind="no-data"
            density="inline"
            title="暂无可核对的关联"
            hint="该节点与当前子图中的其他节点没有已登记的真实关系。"
          />
        ) : (
          <ul className="novel-graph-related">
            {related.map(({ edge, target }) => (
              <li key={edge.id}>
                <button
                  type="button"
                  className="novel-graph-row"
                  onClick={() => onSelect(target.id)}
                >
                  <KindIcon node={target} size={13} />
                  <span className="novel-graph-row-label">{target.label}</span>
                  <span className="novel-graph-row-sub">{edge.label}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RefsBlock({
  refs,
  loading,
  error,
  onRetry,
  openManuscriptChapter,
}: {
  refs: NovelEntityRef[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  openManuscriptChapter?: DetailPanelProps["openManuscriptChapter"];
}) {
  if (loading) {
    return <WorkspaceState kind="loading" density="inline" title="读取章节关联中…" />;
  }
  if (error) {
    return (
      <WorkspaceState
        kind="error"
        density="inline"
        title="章节关联读取失败"
        hint={error}
        action={
          <button type="button" className="novel-btn novel-btn-ghost" onClick={onRetry}>
            重试
          </button>
        }
      />
    );
  }
  if (refs.length === 0) {
    return (
      <WorkspaceState
        kind="no-data"
        density="inline"
        title="暂无关联章节"
        hint="该实体尚未在章节中被引用。"
      />
    );
  }
  return (
    <span className="novel-graph-refs">
      <span>{`共 ${refs.length} 章：`}</span>
      {refs.map((ref) => (
        refChapterAvailability(ref) === null && openManuscriptChapter ? (
          <button key={ref.id} type="button" className="novel-graph-cell-link"
            aria-label={`打开正文：${ref.volumeTitle.trim() || "未分卷"} · ${ref.chapterTitle || ref.chapterId}`}
            onClick={() => openManuscriptChapter(ref.chapterId)}>
            <span className="novel-meta">{ref.volumeTitle.trim() || "未分卷"} · </span>
            <span>{ref.chapterTitle || ref.chapterId}</span>
          </button>
        ) : (
          <span key={ref.id} className="novel-graph-refs-item">
            <span className="novel-meta">{ref.volumeTitle.trim() || "未分卷"} · </span>
            <span>{ref.chapterTitle || ref.chapterId}{refChapterAvailability(ref) ? `（${refChapterAvailability(ref)}）` : ""}</span>
          </span>
        )
      ))}
      {!openManuscriptChapter && <span className="novel-meta">正文导航未接入，当前仅显示章节关联。</span>}
    </span>
  );
}

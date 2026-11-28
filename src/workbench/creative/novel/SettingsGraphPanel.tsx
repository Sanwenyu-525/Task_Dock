//! 小说工作空间「设定关系总览」模块面板（三栏：导航/筛选 · 关系图 · 选中详情）。
//!
//! ## 数据口径（只绘制本地可核对的两类关系，其余一律「未接入」）
//! - 节点：人物（NovelCharacter）+ 世界观条目（六类 kind：location/faction/event/item/ability/custom）。
//! - 边 1「所属/成员」：人物 → 势力条目，当且仅当
//!   `character.faction.trim() === entry.name.trim()`（kind=faction），精确匹配，不做包含/模糊匹配。
//! - 边 2「人物关系」：NovelCharacterRelation 的 from→to，边标签取 RELATION_TYPE_LABELS。
//! - 事件参与方、物品持有流转、地点归属、规则适用、因果影响等边本地无字段：不画、不计数。
//!
//! 本面板全部为只读 IPC；归档项目仅展示归档只读说明，不提供任何写入口。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Box,
  CalendarDays,
  ListTree,
  MapPin,
  Network,
  Package,
  Shield,
  Sparkles,
  Table2,
  Users,
} from "lucide-react";
import { EmptyState } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelCharacterList,
  novelCharacterRelationList,
  novelEntityRefList,
  novelWorldviewList,
} from "./ipc";
import {
  CHARACTER_STATUS_LABELS,
  RELATION_TYPE_LABELS,
  WORLDVIEW_KIND_LABELS,
  type CharacterStatus,
  type NovelCharacter,
  type NovelCharacterRelation,
  type NovelEntityRef,
  type NovelWorldviewEntry,
  type RelationType,
  type WorldviewKind,
} from "./types";
import { LoadError, errorText } from "./shared";
import "./settingsGraph.css";

const WORLDVIEW_KINDS = Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[];

type GraphNodeKind = "character" | WorldviewKind;

interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  /** 节点副标：人物用状态/所属，世界观用类型标签。 */
  sub: string;
  /** 人物别名原文；世界观条目为空串。 */
  alias: string;
  tags: string[];
  faction: string;
  status: CharacterStatus | "";
  description: string;
}

type EdgeKind = "membership" | "relation";

interface GraphEdge {
  id: string;
  edgeKind: EdgeKind;
  source: string;
  target: string;
  label: string;
  relationType?: RelationType;
}

type GraphView = "graph" | "tree" | "list";

/** 左栏设定类型筛选项（顺序即原型顺序）。 */
const KIND_FILTERS: Array<{ key: GraphNodeKind; label: string }> = [
  { key: "character", label: "人物" },
  { key: "faction", label: "组织/势力" },
  { key: "location", label: "地点" },
  { key: "event", label: "事件" },
  { key: "item", label: "物品" },
  { key: "ability", label: "规则/能力" },
  { key: "custom", label: "自定义" },
];

/** 底部概览计数卡（原型六类；自定义条目计入左栏筛选，不在概览卡单列）。 */
const OVERVIEW_CARDS: Array<{ key: GraphNodeKind; label: string }> = [
  { key: "character", label: "人物" },
  { key: "faction", label: "组织" },
  { key: "location", label: "地点" },
  { key: "item", label: "物品" },
  { key: "ability", label: "规则/能力" },
  { key: "event", label: "事件" },
];

const KIND_ICONS: Record<GraphNodeKind, typeof Users> = {
  character: Users,
  faction: Shield,
  location: MapPin,
  event: CalendarDays,
  item: Package,
  ability: Sparkles,
  custom: Box,
};

/** 左栏导航组：仅「关系图谱」是本面板自身视图，其余入口未接入。 */
const NAV_ITEMS: Array<{ id: string; label: string; available: boolean }> = [
  { id: "graph", label: "关系图谱", available: true },
  { id: "search", label: "关联检索", available: false },
  { id: "matrix", label: "设定矩阵", available: false },
  { id: "impact", label: "影响分析", available: false },
  { id: "consistency", label: "一致性检查", available: false },
  { id: "report", label: "关系报表", available: false },
];

/** 可用的关系类型筛选项；其余关系类型本地无字段，禁用并标注未接入。 */
const EDGE_FILTERS: Array<{ key: EdgeKind; label: string }> = [
  { key: "membership", label: "所属/成员" },
  { key: "relation", label: "人物关系" },
];

const DISABLED_EDGE_LABELS = [
  "发生于/活动地点",
  "持有/使用",
  "因果/影响",
  "约束/适用",
  "其他",
];

const VIEW_TABS: Array<{ key: GraphView; label: string; icon: typeof Network }> = [
  { key: "graph", label: "关系图", icon: Network },
  { key: "tree", label: "层级图", icon: ListTree },
  { key: "list", label: "列表图", icon: Table2 },
];

const SVG_W = 640;
const SVG_H = 440;
const SVG_CX = 320;
const SVG_CY = 220;
const SVG_RX = 170;
const SVG_RY = 128;

/** SVG 文本过长时截断，避免环形布局互相压字。 */
function shortLabel(label: string, max = 8): string {
  return label.length > max ? `${label.slice(0, max)}…` : label;
}

/**
 * 无向 BFS：从起点出发两跳以内的第一条可达路径。
 * 只在当前可见节点/边构成的子图上计算；不可达返回 null。
 */
function findShortestPath(
  startId: string,
  adjacency: Map<string, GraphEdge[]>,
  maxDepth: number,
): GraphEdge[] | null {
  const visited = new Set<string>([startId]);
  const queue: Array<{ id: string; path: GraphEdge[] }> = [{ id: startId, path: [] }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.path.length > maxDepth) continue;
    for (const edge of adjacency.get(current.id) ?? []) {
      const nextId = edge.source === current.id ? edge.target : edge.source;
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      const nextPath = [...current.path, edge];
      if (nextPath.length >= 1) return nextPath;
      queue.push({ id: nextId, path: nextPath });
    }
  }
  return null;
}

export function SettingsGraphPanel({ projectId, archived }: CreativeModuleProps) {
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [entries, setEntries] = useState<NovelWorldviewEntry[]>([]);
  const [relations, setRelations] = useState<NovelCharacterRelation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadCounter, setReloadCounter] = useState(0);

  const [view, setView] = useState<GraphView>("graph");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kindChecked, setKindChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(KIND_FILTERS.map((item) => [item.key, true])),
  );
  const [edgeChecked, setEdgeChecked] = useState<Record<EdgeKind, boolean>>({
    membership: true,
    relation: true,
  });

  const [refs, setRefs] = useState<NovelEntityRef[]>([]);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const listSeqRef = useRef(0);
  const refsSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ── 主数据加载：人物 + 世界观 + 人物关系，seq token 防切项目/在途串数据 ──
  useEffect(() => {
    const token = ++listSeqRef.current;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      novelCharacterList(projectId),
      novelWorldviewList(projectId, null, null),
      novelCharacterRelationList(projectId),
    ])
      .then(([charResult, worldResult, relationResult]) => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        setCharacters(charResult.characters ?? []);
        setEntries(worldResult.entries ?? []);
        setRelations(relationResult.relations ?? []);
      })
      .catch((error) => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        setLoadError(errorText(error));
      })
      .finally(() => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        setLoading(false);
      });
    return () => {
      // 卸载即作废在途请求；切项目由 token 校验丢弃旧结果。
    };
  }, [projectId, reloadCounter]);

  // ── 派生：节点 ──────────────────────────────────────────────────────
  const nodes = useMemo<GraphNode[]>(() => {
    const characterNodes: GraphNode[] = characters.map((character) => ({
      id: character.id,
      kind: "character",
      label: character.name,
      sub: CHARACTER_STATUS_LABELS[character.status] ?? "",
      alias: character.aliases,
      tags: character.tags,
      faction: character.faction,
      status: character.status,
      description: character.intro,
    }));
    const entryNodes: GraphNode[] = entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      label: entry.name,
      sub: WORLDVIEW_KIND_LABELS[entry.kind] ?? "",
      alias: "",
      tags: entry.tags,
      faction: "",
      status: "",
      description: entry.description,
    }));
    return [...characterNodes, ...entryNodes];
  }, [characters, entries]);

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  // ── 派生：边（只允许 membership + relation 两类） ─────────────────────
  const edges = useMemo<GraphEdge[]>(() => {
    const factionByName = new Map(
      entries.filter((entry) => entry.kind === "faction").map((entry) => [
        entry.name.trim(),
        entry.id,
      ]),
    );
    const membership: GraphEdge[] = characters.flatMap((character) => {
      const factionName = character.faction.trim();
      if (!factionName) return [];
      const factionId = factionByName.get(factionName);
      if (!factionId) return [];
      return [
        {
          id: `membership-${character.id}-${factionId}`,
          edgeKind: "membership" as const,
          source: character.id,
          target: factionId,
          label: "所属/成员",
        },
      ];
    });
    const relationEdges: GraphEdge[] = relations
      .filter(
        (relation) =>
          nodeById.has(relation.fromCharacterId) && nodeById.has(relation.toCharacterId),
      )
      .map((relation) => ({
        id: `relation-${relation.id}`,
        edgeKind: "relation" as const,
        source: relation.fromCharacterId,
        target: relation.toCharacterId,
        label: RELATION_TYPE_LABELS[relation.relationType] ?? "其他",
        relationType: relation.relationType,
      }));
    return [...membership, ...relationEdges];
  }, [characters, entries, relations, nodeById]);

  // ── 计数（真实数据，不受筛选影响） ────────────────────────────────────
  const kindCounts = useMemo(() => {
    const counts: Record<string, number> = { character: characters.length };
    for (const kind of WORLDVIEW_KINDS) counts[kind] = 0;
    for (const entry of entries) {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
    }
    return counts;
  }, [characters, entries]);

  // ── 可见子图（类型 + 关系类型筛选） ───────────────────────────────────
  const visibleNodes = useMemo(
    () => nodes.filter((node) => kindChecked[node.kind] !== false),
    [nodes, kindChecked],
  );
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () =>
      edges.filter(
        (edge) =>
          edgeChecked[edge.edgeKind] &&
          visibleNodeIds.has(edge.source) &&
          visibleNodeIds.has(edge.target),
      ),
    [edges, edgeChecked, visibleNodeIds],
  );

  const buildAdjacency = useCallback((edgeList: GraphEdge[]) => {
    const map = new Map<string, GraphEdge[]>();
    for (const edge of edgeList) {
      const sourceList = map.get(edge.source) ?? [];
      sourceList.push(edge);
      map.set(edge.source, sourceList);
      const targetList = map.get(edge.target) ?? [];
      targetList.push(edge);
      map.set(edge.target, targetList);
    }
    return map;
  }, []);

  const fullAdjacency = useMemo(() => buildAdjacency(edges), [edges, buildAdjacency]);
  const visibleAdjacency = useMemo(
    () => buildAdjacency(visibleEdges),
    [visibleEdges, buildAdjacency],
  );

  // ── 选中节点：筛选后失效则回退到第一个可见节点 ────────────────────────
  useEffect(() => {
    setSelectedId((current) => {
      if (current && visibleNodeIds.has(current)) return current;
      return visibleNodes[0]?.id ?? null;
    });
  }, [visibleNodes, visibleNodeIds]);

  const selected = selectedId ? nodeById.get(selectedId) ?? null : null;

  // ── 选中节点的章节引用（只读；失败/空态分别诚实展示） ─────────────────
  useEffect(() => {
    if (!selected) {
      setRefs([]);
      setRefsError(null);
      setRefsLoading(false);
      return;
    }
    const token = ++refsSeqRef.current;
    const entityType = selected.kind === "character" ? "character" : "worldview";
    setRefsLoading(true);
    setRefsError(null);
    novelEntityRefList(projectId, entityType, selected.id)
      .then((result) => {
        if (!mountedRef.current || token !== refsSeqRef.current) return;
        setRefs(result.refs ?? []);
      })
      .catch((error) => {
        if (!mountedRef.current || token !== refsSeqRef.current) return;
        setRefsError(errorText(error));
      })
      .finally(() => {
        if (mountedRef.current && token === refsSeqRef.current) setRefsLoading(false);
      });
  }, [projectId, selected]);

  const chapterRefs = useMemo(() => {
    const seen = new Set<string>();
    const list: NovelEntityRef[] = [];
    for (const ref of refs) {
      if (!ref.chapterId || seen.has(ref.chapterId)) continue;
      seen.add(ref.chapterId);
      list.push(ref);
    }
    return list;
  }, [refs]);

  // ── 详情：可核对的邻接边与统计 ───────────────────────────────────────
  const incident = selectedId ? fullAdjacency.get(selectedId) ?? [] : [];
  const membershipIncident = incident.filter((edge) => edge.edgeKind === "membership");
  const relationIncident = incident.filter((edge) => edge.edgeKind === "relation");

  const neighborEdges = selectedId ? visibleAdjacency.get(selectedId) ?? [] : [];

  const path = useMemo(() => {
    if (!selectedId) return null;
    return findShortestPath(selectedId, visibleAdjacency, 2);
  }, [selectedId, visibleAdjacency]);

  // ── 交互 ───────────────────────────────────────────────────────────
  function toggleKind(key: GraphNodeKind) {
    setKindChecked((current) => ({ ...current, [key]: !current[key] }));
  }

  function toggleEdge(key: EdgeKind) {
    setEdgeChecked((current) => ({ ...current, [key]: !current[key] }));
  }

  function resetFilters() {
    setKindChecked(Object.fromEntries(KIND_FILTERS.map((item) => [item.key, true])));
    setEdgeChecked({ membership: true, relation: true });
  }

  function toggleOverviewCard(key: GraphNodeKind) {
    setKindChecked((current) => ({ ...current, [key]: current[key] === false }));
  }

  // ── 三态：加载 / 失败 / 内容 ─────────────────────────────────────────
  if (loading) {
    return (
      <section className="novel-graph-shell" aria-label="设定关系总览">
        <p className="novel-meta">正在加载设定关系…</p>
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="novel-graph-shell" aria-label="设定关系总览">
        <LoadError message={loadError} onRetry={() => setReloadCounter((counter) => counter + 1)} />
      </section>
    );
  }

  function edgeTargetNode(edge: GraphEdge): GraphNode | undefined {
    if (!selectedId) return undefined;
    return nodeById.get(edge.source === selectedId ? edge.target : edge.source);
  }

  return (
    <section className="novel-graph-shell" aria-label="设定关系总览">
      {archived ? (
        <div className="novel-banner novel-banner-archived novel-graph-archive" role="status">
          项目已归档；本面板为只读视图，可查看人物、组织与已登记的人物关系，不能新增或编辑。
        </div>
      ) : null}

      {/* ── 左栏：导航 + 关系筛选 ── */}
      <aside className="novel-graph-side" aria-label="关系筛选与模块导航">
        <h2 className="novel-graph-title">设定关系总览</h2>

        <nav className="novel-graph-nav" aria-label="模块导航">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`novel-graph-nav-item${item.available ? " is-active" : ""}`}
              disabled={!item.available}
              aria-current={item.available ? "page" : undefined}
              title={item.available ? undefined : "该模块尚未接入本轮实现"}
            >
              <span>{item.label}</span>
              {item.available ? null : (
                <span className="novel-graph-pending">未接入</span>
              )}
            </button>
          ))}
        </nav>

        <div className="novel-graph-filter-head">
          <h3>关系筛选</h3>
          <button type="button" className="novel-btn novel-btn-ghost" onClick={resetFilters}>
            清空
          </button>
        </div>

        <fieldset className="novel-graph-filter-group" aria-label="设定类型筛选">
          <legend className="novel-graph-filter-legend">设定类型</legend>
          {KIND_FILTERS.map((item) => (
            <label key={item.key} className="novel-graph-check">
              <input
                type="checkbox"
                checked={kindChecked[item.key] !== false}
                onChange={() => toggleKind(item.key)}
              />
              <span className="novel-graph-check-label">{item.label}</span>
              <span className="novel-graph-count">{kindCounts[item.key] ?? 0}</span>
            </label>
          ))}
        </fieldset>

        <fieldset className="novel-graph-filter-group" aria-label="关系类型筛选">
          <legend className="novel-graph-filter-legend">关系类型</legend>
          {EDGE_FILTERS.map((item) => (
            <label key={item.key} className="novel-graph-check">
              <input
                type="checkbox"
                checked={edgeChecked[item.key]}
                onChange={() => toggleEdge(item.key)}
              />
              <span className="novel-graph-check-label">{item.label}</span>
            </label>
          ))}
          {DISABLED_EDGE_LABELS.map((label) => (
            <label key={label} className="novel-graph-check is-disabled">
              <input type="checkbox" disabled checked={false} />
              <span className="novel-graph-check-label">{label}</span>
              <span className="novel-graph-pending">未接入</span>
            </label>
          ))}
        </fieldset>
      </aside>

      {/* ── 中栏：视图 + 图区 + 底部两卡 ── */}
      <div className="novel-graph-main">
        <header className="novel-graph-main-head">
          <div>
            <h3>设定关系图谱</h3>
            <p className="novel-meta">
              当前只绘制本地可核对的两类关系：所属/成员（按人物档案「所属组织」精确匹配）与人物关系。
            </p>
          </div>
          <div className="novel-graph-view-tabs" role="tablist" aria-label="图谱视图切换">
            {VIEW_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={view === tab.key}
                  className={`novel-graph-view-tab${view === tab.key ? " is-active" : ""}`}
                  onClick={() => setView(tab.key)}
                >
                  <Icon size={13} /> {tab.label}
                </button>
              );
            })}
          </div>
        </header>

        {visibleNodes.length === 0 ? (
          <div className="novel-graph-stage">
            <EmptyState
              title="当前筛选下没有可绘制的节点"
              hint="在左侧勾选设定类型，或点击「清空」恢复全部节点。"
            />
          </div>
        ) : view === "graph" ? (
          <GraphStage
            edges={neighborEdges}
            selectedId={selectedId}
            onSelect={setSelectedId}
            nodeById={nodeById}
          />
        ) : view === "tree" ? (
          <TreeStage nodes={visibleNodes} selectedId={selectedId} onSelect={setSelectedId} />
        ) : (
          <ListStage edges={visibleEdges} nodeById={nodeById} onSelect={setSelectedId} />
        )}

        <div className="novel-graph-bottom">
          <section className="novel-graph-card" aria-label="关联路径">
            <h4>关联路径（示例）</h4>
            {path && selected ? (
              <ol className="novel-graph-path">
                <PathNode node={selected} />
                {path.map((edge) => {
                  const target = edgeTargetNode(edge);
                  return (
                    <li key={edge.id} className="novel-graph-path-step">
                      <ArrowRight size={13} aria-hidden="true" />
                      <span className="novel-graph-path-edge">{edge.label}</span>
                      {target ? <PathNode node={target} /> : null}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="novel-meta">暂未提供可核对路径。</p>
            )}
          </section>

          <section className="novel-graph-card" aria-label="关系网络概览">
            <h4>关系网络概览</h4>
            <div className="novel-graph-overview">
              {OVERVIEW_CARDS.map((card) => {
                const Icon = KIND_ICONS[card.key];
                const active = kindChecked[card.key] !== false;
                return (
                  <button
                    key={card.key}
                    type="button"
                    className={`novel-graph-overview-card${active ? " is-active" : ""}`}
                    data-kind={card.key}
                    aria-pressed={active}
                    onClick={() => toggleOverviewCard(card.key)}
                  >
                    <span className="novel-graph-overview-icon">
                      <Icon size={15} />
                    </span>
                    <span className="novel-graph-overview-body">
                      <strong>{kindCounts[card.key] ?? 0}</strong>
                      <span>{card.label}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>

      {/* ── 右栏：选中节点详情 ── */}
      <aside className="novel-graph-detail" aria-label="选中节点详情">
        {selected ? (
          <DetailPanel
            node={selected}
            incident={incident}
            membershipCount={membershipIncident.length}
            relationCount={relationIncident.length}
            refs={chapterRefs}
            refsLoading={refsLoading}
            refsError={refsError}
            nodeById={nodeById}
            onSelect={setSelectedId}
          />
        ) : (
          <EmptyState title="未选择节点" hint="从关系图、层级图或列表中选择一个节点查看详情。" />
        )}
      </aside>
    </section>
  );
}

// ── 子视图 ──────────────────────────────────────────────────────────────

function KindIcon({ node, size = 15 }: { node: GraphNode; size?: number }) {
  const Icon = KIND_ICONS[node.kind];
  return (
    <span className="novel-graph-kind-icon" data-kind={node.kind} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}

function PathNode({ node }: { node: GraphNode }) {
  return (
    <span className="novel-graph-path-node">
      <KindIcon node={node} size={12} />
      <span>{node.label}</span>
    </span>
  );
}

interface GraphStageProps {
  edges: GraphEdge[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  nodeById: Map<string, GraphNode>;
}

function GraphStage({ edges, selectedId, onSelect, nodeById }: GraphStageProps) {
  const selected = selectedId ? nodeById.get(selectedId) ?? null : null;
  const neighborEdges = edges;
  const neighbors = neighborEdges
    .map((edge) => nodeById.get(edge.source === selectedId ? edge.target : edge.source))
    .filter((node): node is GraphNode => Boolean(node));

  if (!selected) {
    return (
      <div className="novel-graph-stage">
        <EmptyState title="暂无可绘制节点" hint="从左侧筛选中勾选设定类型。" />
      </div>
    );
  }

  const total = neighbors.length;
  const positions = new Map<string, { x: number; y: number }>();
  neighbors.forEach((node, index) => {
    const angle = (-90 + (360 / Math.max(total, 1)) * index) * (Math.PI / 180);
    positions.set(node.id, {
      x: SVG_CX + SVG_RX * Math.cos(angle),
      y: SVG_CY + SVG_RY * Math.sin(angle),
    });
  });

  return (
    <div className="novel-graph-stage">
      <svg
        className="novel-graph-svg"
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-label={`以「${selected.label}」为中心的关系图`}
      >
        {neighborEdges.map((edge) => {
          const neighbor = nodeById.get(edge.source === selected.id ? edge.target : edge.source);
          if (!neighbor) return null;
          const point = positions.get(neighbor.id);
          if (!point) return null;
          const midX = (SVG_CX + point.x) / 2;
          const midY = (SVG_CY + point.y) / 2;
          return (
            <g key={edge.id}>
              <line
                className="novel-graph-edge"
                x1={SVG_CX}
                y1={SVG_CY}
                x2={point.x}
                y2={point.y}
              />
              <text className="novel-graph-edge-label" x={midX} y={midY} textAnchor="middle">
                {edge.label}
              </text>
            </g>
          );
        })}

        {neighbors.map((node) => {
          const point = positions.get(node.id);
          if (!point) return null;
          return (
            <GraphNodeGroup
              key={node.id}
              node={node}
              x={point.x}
              y={point.y}
              radius={24}
              selected={node.id === selectedId}
              onSelect={onSelect}
            />
          );
        })}

        <GraphNodeGroup node={selected} x={SVG_CX} y={SVG_CY} radius={30} selected onSelect={onSelect} />
      </svg>
      {total === 0 ? (
        <p className="novel-meta novel-graph-stage-hint">该节点暂无可核对的邻接关系。</p>
      ) : null}
    </div>
  );
}

function GraphNodeGroup({
  node,
  x,
  y,
  radius,
  selected,
  onSelect,
}: {
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <g
      className={`novel-graph-node${selected ? " is-selected" : ""}`}
      data-kind={node.kind}
      role="button"
      tabIndex={0}
      aria-label={`节点 ${node.label}`}
      onClick={() => onSelect(node.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(node.id);
        }
      }}
    >
      <circle className="novel-graph-node-circle" cx={x} cy={y} r={radius} />
      <text className="novel-graph-node-initial" x={x} y={y} textAnchor="middle" dominantBaseline="middle">
        {node.label.slice(0, 1)}
      </text>
      <text className="novel-graph-node-label" x={x} y={y - radius - 8} textAnchor="middle">
        {shortLabel(node.label)}
      </text>
      {node.sub ? (
        <text className="novel-graph-node-sub" x={x} y={y + radius + 15} textAnchor="middle">
          {shortLabel(node.sub, 6)}
        </text>
      ) : null}
    </g>
  );
}

function TreeStage({
  nodes,
  selectedId,
  onSelect,
}: {
  nodes: GraphNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="novel-graph-stage novel-graph-tree" role="group" aria-label="层级图">
      {KIND_FILTERS.map((group) => {
        const groupNodes = nodes.filter((node) => node.kind === group.key);
        if (groupNodes.length === 0) return null;
        return (
          <section key={group.key} className="novel-graph-tree-group">
            <h4 className="novel-graph-tree-group-title">
              {group.label}
              <span className="novel-graph-count">{groupNodes.length}</span>
            </h4>
            <ul>
              {groupNodes.map((node) => (
                <li key={node.id}>
                  <button
                    type="button"
                    className={`novel-graph-row${node.id === selectedId ? " is-selected" : ""}`}
                    onClick={() => onSelect(node.id)}
                  >
                    <KindIcon node={node} />
                    <span className="novel-graph-row-label">{node.label}</span>
                    {node.sub ? <span className="novel-graph-row-sub">{node.sub}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function ListStage({
  edges,
  nodeById,
  onSelect,
}: {
  edges: GraphEdge[];
  nodeById: Map<string, GraphNode>;
  onSelect: (id: string) => void;
}) {
  if (edges.length === 0) {
    return (
      <div className="novel-graph-stage">
        <EmptyState title="暂无可核对的关系边" hint="当前筛选下没有所属/成员或人物关系。" />
      </div>
    );
  }
  return (
    <div className="novel-graph-stage novel-graph-list">
      <table className="novel-graph-table">
        <thead>
          <tr>
            <th>源</th>
            <th>关系</th>
            <th>目标</th>
          </tr>
        </thead>
        <tbody>
          {edges.map((edge) => {
            const source = nodeById.get(edge.source);
            const target = nodeById.get(edge.target);
            return (
              <tr key={edge.id}>
                <td>
                  {source ? (
                    <button
                      type="button"
                      className="novel-graph-cell-link"
                      onClick={() => onSelect(source.id)}
                    >
                      <KindIcon node={source} size={13} /> {source.label}
                    </button>
                  ) : (
                    <span className="novel-meta">未知节点</span>
                  )}
                </td>
                <td>
                  <span className="novel-badge">{edge.label}</span>
                </td>
                <td>
                  {target ? (
                    <button
                      type="button"
                      className="novel-graph-cell-link"
                      onClick={() => onSelect(target.id)}
                    >
                      <KindIcon node={target} size={13} /> {target.label}
                    </button>
                  ) : (
                    <span className="novel-meta">未知节点</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface DetailPanelProps {
  node: GraphNode;
  incident: GraphEdge[];
  membershipCount: number;
  relationCount: number;
  refs: NovelEntityRef[];
  refsLoading: boolean;
  refsError: string | null;
  nodeById: Map<string, GraphNode>;
  onSelect: (id: string) => void;
}

function DetailPanel({
  node,
  incident,
  membershipCount,
  relationCount,
  refs,
  refsLoading,
  refsError,
  nodeById,
  onSelect,
}: DetailPanelProps) {
  const isCharacter = node.kind === "character";
  const factionText = isCharacter ? node.faction.trim() : "";

  const chapterLine = refsLoading
    ? "读取章节关联中…"
    : refsError
      ? "暂未提供"
      : refs.length === 0
        ? "暂无关联章节"
        : `共 ${refs.length} 章：${refs
            .slice(0, 3)
            .map((ref) => ref.chapterTitle || ref.chapterId)
            .join("、")}${refs.length > 3 ? ` 等 ${refs.length} 章` : ""}`;

  const related = incident
    .map((edge) => {
      const target = nodeById.get(edge.source === node.id ? edge.target : edge.source);
      return target ? { edge, target } : null;
    })
    .filter((item): item is { edge: GraphEdge; target: GraphNode } => Boolean(item));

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
            <dt>所属组织</dt>
            <dd>{factionText || "暂未提供"}</dd>
            <dt>标签</dt>
            <dd>{node.tags.length > 0 ? node.tags.join("、") : "暂无标签"}</dd>
            <dt>出场章节</dt>
            <dd>{chapterLine}</dd>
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
            <dd>{chapterLine}</dd>
          </dl>
        )}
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

      <section className="novel-graph-detail-section" aria-label="主要关联（部分）">
        <h4>主要关联（部分）</h4>
        {related.length === 0 ? (
          <p className="novel-meta">暂无可核对的关联。</p>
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

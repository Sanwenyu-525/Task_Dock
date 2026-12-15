//! 小说工作空间「设定关系图谱」模块面板（三栏：筛选 · 关系图 · 选中详情）。
//!
//! ## 数据口径（只绘制本地可核对的两类关系，其余一律「未接入」）
//! - 节点：人物（NovelCharacter）+ 世界观条目（六类 kind：location/faction/event/item/ability/custom）。
//! - 边 1「所属/成员」：人物 → 势力条目，优先使用人物已持久化的 factionEntryId。
//!   仅旧版缺字段时在完整已加载设定中按唯一名称降级；新契约 null 禁止按名称猜测。
//! - 边 2「人物关系」：NovelCharacterRelation 的 from→to，边标签取 RELATION_TYPE_LABELS。
//! - 事件参与方、物品持有流转、地点归属、规则适用、因果影响等边本地无字段：不画、不计数。
//!
//! ## 分页与截断口径
//! - 人物 / 世界观各自分页加载：首屏 `limit=200, offset=0`；「加载更多子图」按已加载条数作
//!   offset 追加下一页，不做无上限全量加载。
//! - 首屏与分页使用各自独立代次：项目切换/重载递增首屏代次并作废旧首屏与旧分页在途响应，
//!   同时复位分页忙碌态；分页请求不递增首屏代次。分页失败保留已加载人物/条目与图谱，
//!   仅展示局部错误与重试，重试按当前已加载条数继续 offset。
//! - `total` 为服务端口径（不再被 200 截断）；面板同时展示「已加载」与「后端 total」，
//!   截断时明确标注当前为已加载子图，路径与计数不代表全量。
//!
//! ## 状态与无障碍
//! - 首次加载 / 首次失败 / 后台刷新保留旧数据（refreshing）/ 刷新失败保留旧数据（stale-error）
//!   分别表达；失败不显示成空列表或 0。
//! - 公共画布组合 SVG 边与原生按钮，不是静态图片；节点可 Tab 聚焦、Enter/Space 选择，
//!   方向键在邻接节点间移动；层级图 / 列表图是等价的可读文本视图。
//!
//! 本面板全部为只读 IPC；归档项目仅展示归档只读说明，不提供任何写入口。

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ListTree,
  Network,
  Table2,
} from "lucide-react";
import {
  EmptyState,
  PageHeader,
  SearchField,
  Select,
  WorkspacePanel,
  WorkspaceState,
} from "../../../components/ui";
import { isNavKey, nextNavIndex } from "../../../components/ui/sectionNavKeyboard";
import type { CreativeModuleProps } from "../types";
import {
  novelCharacterList,
  novelEntityRefList,
  novelWorldviewList,
} from "./ipc";
import {
  type NovelCharacter,
  type NovelEntityRef,
  type NovelWorldviewEntry,
} from "./types";
import { errorText } from "./shared";
import { NovelGraphStage } from "./novelGraph/NovelGraphStage";
import { graphEdgeOriginLabel, projectNovelGraph, type EdgeOrigin, type GraphEdge, type GraphNode, type GraphNodeKind, type NarrativeNodeKind } from "./novelGraph/novelGraph.project";
import { NARRATIVE_SOURCES, projectNarrativeProviders } from "./novelGraph/novelGraph.providers";
import { useNovelGraphRefresh, useNovelGraphSources } from "./novelGraph/useNovelGraphSources";
import { useNovelRelationPage } from "./novelGraph/useNovelRelationPage";
import { NovelGraphDetailPanel, type GraphPath } from "./novelGraph/NovelGraphDetailPanel";
import { KIND_ICONS, KindIcon, NARRATIVE_LABELS, kindLabelOf, nodeContexts } from "./novelGraph/NovelGraphNodePresentation";
import "./settingsGraph.css";

const SOURCE_LABELS = { scene: "场景规划", timeline: "故事时间线", story: "故事规划", chapter: "章节元数据" };

/** 首屏与翻页单页条数；服务端 clamp 默认 200，单页最大 500。 */
const PAGE_LIMIT = 200;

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
const NARRATIVE_FILTERS = (Object.entries(NARRATIVE_LABELS) as [NarrativeNodeKind, string][])
  .map(([key, label]) => ({ key, label }));

/** 底部概览计数卡（原型六类；自定义条目计入左栏筛选，不在概览卡单列）。 */
const OVERVIEW_CARDS: Array<{ key: GraphNodeKind; label: string }> = [
  { key: "character", label: "人物" },
  { key: "faction", label: "组织" },
  { key: "location", label: "地点" },
  { key: "item", label: "物品" },
  { key: "ability", label: "规则/能力" },
  { key: "event", label: "事件" },
];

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
const EDGE_FILTERS: Array<{ key: EdgeOrigin; label: string }> = [
  { key: "faction", label: "所属/成员" },
  { key: "relation", label: "人物关系" },
];

const NARRATIVE_EDGE_FILTERS: Array<{ key: EdgeOrigin; label: string }> = [
  { key: "scene", label: "场景来源" }, { key: "timeline", label: "时间线来源" }, { key: "story", label: "故事规划来源" },
];
const DEFAULT_EDGES = { faction: true, relation: true, scene: true, timeline: true, story: true };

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

/**
 * 有向或可选无向 BFS：从起点出发，逐层扩展、visited 防环，在 ≤`maxDepth` 跳内求最短路径。
 *
 * 产品口径：优先展示可达的 2 跳路径；没有 2 跳再退回 1 跳。即先按 BFS 分层收集，
 * 一旦在第 2 跳层发现可达节点即返回该 2 跳路径；否则返回第一条 1 跳路径；都不存在返回 null。
 * 只在当前可见节点/边构成的子图上计算，不可达返回 null。
 */
function findShortestPath(
  startId: string,
  adjacency: Map<string, GraphEdge[]>,
  maxDepth: number,
  directed: boolean,
): GraphPath | null {
  const visited = new Set<string>([startId]);
  let frontier: Array<{ id: string; path: GraphEdge[] }> = [{ id: startId, path: [] }];
  let fallback: GraphPath | null = null;
  for (let depth = 1; depth <= maxDepth; depth++) {
    const next: Array<{ id: string; path: GraphEdge[] }> = [];
    for (const current of frontier) for (const edge of adjacency.get(current.id) ?? []) {
      if (directed && edge.from !== current.id) continue;
      const id = edge.from === current.id ? edge.to : edge.from;
      if (visited.has(id)) continue;
      visited.add(id);
      next.push({ id, path: [...current.path, edge] });
    }
    if (!next.length) break;
    fallback = { edges: next[0].path, hops: depth };
    frontier = next;
  }
  return fallback;
}

interface Props extends CreativeModuleProps {
  openManuscriptChapter?: (chapterId: string | null) => void;
}

export function SettingsGraphPanel({ projectId, archived, switchModule, navigateTo, openManuscriptChapter }: Props) {
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [entries, setEntries] = useState<NovelWorldviewEntry[]>([]);
  const [charactersTotal, setCharactersTotal] = useState(0);
  const [entriesTotal, setEntriesTotal] = useState(0);
  const [charactersTruncated, setCharactersTruncated] = useState(false);
  const [entriesTruncated, setEntriesTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  /** 已有旧数据时的后台刷新：旧图谱保留，仅给轻提示，不整页 spinner。 */
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 分页局部错误：失败时保留已加载人物/条目与图谱，仅在分页区展示错误与重试。 */
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { reloadCounter, setReloadCounter, refsReloadCounter, setRefsReloadCounter } = useNovelGraphRefresh(projectId);
  const relationPage = useNovelRelationPage(projectId, reloadCounter);
  const [narrativeEnabled, setNarrativeEnabled] = useState(false);
  const narrative = useNovelGraphSources(projectId, narrativeEnabled);
  const kindFilters = narrativeEnabled ? [...KIND_FILTERS, ...NARRATIVE_FILTERS] : KIND_FILTERS;
  const edgeFilters = narrativeEnabled ? [...EDGE_FILTERS, ...NARRATIVE_EDGE_FILTERS] : EDGE_FILTERS;

  const [view, setView] = useState<GraphView>("graph");
  const viewTabsId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [smallPanel, setSmallPanel] = useState<"filters" | "detail" | null>(null);
  const [directed, setDirected] = useState(true);
  const [pathDepth, setPathDepth] = useState(2);
  function selectNode(id: string) { setSelectedId(id); setSelectedEdgeId(null); setSmallPanel("detail"); }
  function selectEdge(id: string) { setSelectedEdgeId(id); setSelectedId(null); setSmallPanel("detail"); }
  const [search, setSearch] = useState("");
  const [kindChecked, setKindChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(KIND_FILTERS.map((item) => [item.key, true])),
  );
  const [edgeChecked, setEdgeChecked] = useState<Record<EdgeOrigin, boolean>>(DEFAULT_EDGES);

  const [refs, setRefs] = useState<NovelEntityRef[]>([]);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  /** 首屏代次：项目切换/重载递增，作废旧首屏在途响应。 */
  const listSeqRef = useRef(0);
  /** 分页代次：与首屏独立；首屏重载/切项目时作废旧分页在途响应并复位忙碌态。 */
  const moreSeqRef = useRef(0);
  const refsSeqRef = useRef(0);
  /**
   * 是否仍保留上次成功读取的数据行（人物/条目任一非空）。
   * 整页错误/首载 spinner 只在「无保留数据」时进入；刷新失败时旧图与旧详情保留，
   * 仅在页面顶部给 stale-error 内联提示。该 ref 仅用于 effect 起始判断后台刷新，
   * 渲染口径以实际行数据 `hasData` 为准，避免标记与数据失步。
   */
  const hasDataRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 项目切换：立即清空旧项目数据与选中态，防止旧项目图谱闪现到新项目；
  // 同时作废旧首屏/分页在途响应。
  useEffect(() => {
    listSeqRef.current += 1;
    moreSeqRef.current += 1;
    refsSeqRef.current += 1;
    setCharacters([]);
    setEntries([]);
    setCharactersTotal(0);
    setEntriesTotal(0);
    setCharactersTruncated(false);
    setEntriesTruncated(false);
    setSelectedId(null);
    setSelectedEdgeId(null);
    setSmallPanel(null);
    setRefs([]);
    setRefsError(null);
    setRefsLoading(false);
    setLoadError(null);
    setMoreError(null);
    setLoadingMore(false);
    hasDataRef.current = false;
    setRefreshing(false);
    setLoading(true);
  }, [projectId]);

  // ── 主数据加载：人物 + 世界观 + 人物关系，seq token 防切项目/在途串数据 ──
  useEffect(() => {
    const token = ++listSeqRef.current;
    // 首屏刷新/切项目：作废旧分页在途响应，复位分页忙碌态与分页错误，
    // 避免被作废分页请求的 finally 漏写导致「加载更多」按钮永久禁用。
    moreSeqRef.current += 1;
    setLoadingMore(false);
    setMoreError(null);
    const background = hasDataRef.current;
    if (background) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    Promise.all([
      novelCharacterList(projectId, null, { limit: PAGE_LIMIT, offset: 0 }),
      novelWorldviewList(projectId, null, null, { limit: PAGE_LIMIT, offset: 0 }),
    ])
      .then(([charResult, worldResult]) => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        // 任一主请求兑现 null/undefined：整页图谱按加载失败处理，走页面级错误与重试，
        // 不用空数组冒充空图谱，也不解引用空值。
        if (!charResult || !worldResult) {
          setLoadError("关系图谱数据返回为空");
          return;
        }
        const charList = charResult.characters ?? [];
        const entryList = worldResult.entries ?? [];
        setCharacters(charList);
        setEntries(entryList);
        setCharactersTotal(charResult.total ?? charList.length);
        setEntriesTotal(worldResult.total ?? entryList.length);
        setCharactersTruncated(charResult.truncated ?? false);
        setEntriesTruncated(worldResult.truncated ?? false);
        hasDataRef.current = charList.length + entryList.length > 0;
      })
      .catch((error) => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        // 已有旧快照：保留旧数据，仅记录 stale-error；无旧快照才是首载失败。
        setLoadError(errorText(error));
      })
      .finally(() => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      // 卸载即作废在途请求；切项目由 token 校验丢弃旧结果。
    };
  }, [projectId, reloadCounter]);

  // ── 加载更多子图：仅对仍 truncated 的集合按已加载条数作 offset 追加下一页 ──
  const loadMore = useCallback(async () => {
    if (loading || loadingMore) return;
    const token = ++moreSeqRef.current;
    setLoadingMore(true);
    setMoreError(null);
    const tasks: Array<Promise<unknown>> = [];
    if (charactersTruncated) {
      tasks.push(
        novelCharacterList(projectId, null, { limit: PAGE_LIMIT, offset: characters.length }),
      );
    }
    if (entriesTruncated) {
      tasks.push(
        novelWorldviewList(projectId, null, null, { limit: PAGE_LIMIT, offset: entries.length }),
      );
    }
    if (tasks.length === 0) {
      setLoadingMore(false);
      return;
    }
    try {
      const results = await Promise.all(tasks);
      if (!mountedRef.current || token !== moreSeqRef.current) return;
      let cursor = 0;
      if (charactersTruncated) {
        const result = results[cursor++] as Awaited<
          ReturnType<typeof novelCharacterList>
        >;
        if (!result) {
          setMoreError("人物分页返回为空");
          return;
        }
        const list = result.characters ?? [];
        // 按 id 去重追加：同 id 人物不重复入图。
        setCharacters((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...list.filter((item) => !seen.has(item.id))];
        });
        setCharactersTotal(result.total ?? characters.length + list.length);
        setCharactersTruncated(result.truncated ?? false);
      }
      if (entriesTruncated) {
        const result = results[cursor] as Awaited<
          ReturnType<typeof novelWorldviewList>
        >;
        if (!result) {
          setMoreError("世界观分页返回为空");
          return;
        }
        const list = result.entries ?? [];
        // 按 id 去重追加：同 id 条目不重复入图。
        setEntries((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...list.filter((item) => !seen.has(item.id))];
        });
        setEntriesTotal(result.total ?? entries.length + list.length);
        setEntriesTruncated(result.truncated ?? false);
      }
    } catch (error) {
      if (!mountedRef.current || token !== moreSeqRef.current) return;
      // 分页失败：保留已加载人物/条目与图谱，仅记录局部错误；重试按当前已加载条数继续 offset。
      setMoreError(errorText(error));
    } finally {
      if (mountedRef.current && token === moreSeqRef.current) setLoadingMore(false);
    }
  }, [
    projectId,
    loading,
    loadingMore,
    charactersTruncated,
    entriesTruncated,
    characters.length,
    entries.length,
  ]);

  const base = useMemo(
    () => projectNovelGraph(projectId, characters, entries, relationPage.rows, !entriesTruncated),
    [projectId, characters, entries, relationPage.rows, entriesTruncated],
  );
  const extra = useMemo(() => narrativeEnabled ? projectNarrativeProviders(projectId, base.nodes, narrative.data) : null,
    [base.nodes, narrative.data, narrativeEnabled, projectId]);
  const nodes = useMemo(() => extra ? [...base.nodes, ...extra.nodes] : base.nodes, [base.nodes, extra]);
  const edges = useMemo(() => extra ? [...base.edges, ...extra.edges] : base.edges, [base.edges, extra]);
  const { ambiguousFactions, unresolvedRelations } = base;
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const contextById = useMemo(() => nodeContexts(nodes), [nodes]);

  // ── 计数（已加载口径；后端 total 单独展示，不互相顶替） ────────────────
  const kindCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const node of nodes) counts[node.kind] = (counts[node.kind] ?? 0) + 1;
    return counts;
  }, [nodes]);

  const isSubgraph = charactersTruncated || entriesTruncated || relationPage.hasMore || relationPage.total == null;

  // ── 关键词检索（名称 / 别名 / 标签 / 类型副标） ──────────────────────
  const keyword = search.trim().toLowerCase();
  const matchesKeyword = useCallback(
    (node: GraphNode) => {
      if (!keyword) return true;
      const haystack = [node.label, node.alias, node.sub, node.kind, ...node.tags]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    },
    [keyword],
  );

  // ── 可见子图（类型 + 关键词 + 关系类型筛选）：边的两端必须都在可见节点内 ──
  const visibleNodes = useMemo(
    () => nodes.filter((node) => kindChecked[node.kind] !== false && matchesKeyword(node)),
    [nodes, kindChecked, matchesKeyword],
  );
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () =>
      edges.filter(
        (edge) =>
          edgeChecked[edge.source] &&
          visibleNodeIds.has(edge.from) &&
          visibleNodeIds.has(edge.to),
      ),
    [edges, edgeChecked, visibleNodeIds],
  );

  const buildAdjacency = useCallback((edgeList: GraphEdge[]) => {
    const map = new Map<string, GraphEdge[]>();
    for (const edge of edgeList) {
      const sourceList = map.get(edge.from) ?? [];
      sourceList.push(edge);
      map.set(edge.from, sourceList);
      const targetList = map.get(edge.to) ?? [];
      targetList.push(edge);
      map.set(edge.to, targetList);
    }
    return map;
  }, []);

  const visibleAdjacency = useMemo(
    () => buildAdjacency(visibleEdges),
    [visibleEdges, buildAdjacency],
  );

  // Global overview has no implicit selection; filters may clear an invalid one.
  useEffect(() => {
    setSelectedId(current => current && visibleNodeIds.has(current) ? current : null);
    setSelectedEdgeId(current => current && visibleEdges.some(edge => edge.id === current) ? current : null);
  }, [visibleNodeIds, visibleEdges]);

  const selected = selectedId ? nodeById.get(selectedId) ?? null : null;
  const selectedEdge = visibleEdges.find(edge => edge.id === selectedEdgeId);

  // ── 选中节点的章节引用（只读；失败/空态分别诚实展示） ─────────────────
  useEffect(() => {
    const token = ++refsSeqRef.current;
    if (!selected || selected.kind in NARRATIVE_LABELS) {
      setRefs([]);
      setRefsError(null);
      setRefsLoading(false);
      return;
    }
    const entityType = selected.kind === "character" ? "character" : "worldview";
    setRefs([]);
    setRefsLoading(true);
    setRefsError(null);
    novelEntityRefList(projectId, entityType, selected.entityId)
      .then((result) => {
        if (!mountedRef.current || token !== refsSeqRef.current) return;
        setRefs((result.refs ?? []).filter(ref => ref.projectId === projectId));
      })
      .catch((error) => {
        if (!mountedRef.current || token !== refsSeqRef.current) return;
        setRefsError(errorText(error));
      })
      .finally(() => {
        if (mountedRef.current && token === refsSeqRef.current) setRefsLoading(false);
      });
  }, [projectId, selected, refsReloadCounter]);

  const reloadRefs = useCallback(() => setRefsReloadCounter((counter) => counter + 1), []);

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

  // ── 详情：可见子图内可核对的邻接边与统计 ──────────────────────────────
  const incident = selectedId ? visibleAdjacency.get(selectedId) ?? [] : [];
  const membershipIncident = incident.filter((edge) => edge.source === "faction");
  const relationIncident = incident.filter((edge) => edge.source === "relation");

  const path = useMemo(() => {
    if (!selectedId) return null;
    return findShortestPath(selectedId, visibleAdjacency, pathDepth, directed);
  }, [selectedId, visibleAdjacency, directed, pathDepth]);

  /** 路径上的有序节点 id（起点 + 每跳目标），供按顺序渲染路径节点。 */
  const pathNodeIds = useMemo(() => {
    if (!path || !selectedId) return [];
    const ids: string[] = [selectedId];
    for (const edge of path.edges) {
      const last = ids[ids.length - 1];
      ids.push(edge.from === last ? edge.to : edge.from);
    }
    return ids;
  }, [path, selectedId]);

  // ── 交互 ───────────────────────────────────────────────────────────
  function toggleKind(key: GraphNodeKind) {
    setKindChecked((current) => ({ ...current, [key]: !current[key] }));
  }

  function toggleEdge(key: EdgeOrigin) {
    setEdgeChecked((current) => ({ ...current, [key]: !current[key] }));
  }

  function resetFilters() {
    setKindChecked({});
    setEdgeChecked(DEFAULT_EDGES);
    setSearch("");
  }

  function toggleOverviewCard(key: GraphNodeKind) {
    setKindChecked((current) => ({ ...current, [key]: current[key] === false }));
  }

  const reload = useCallback(() => {
    setReloadCounter(counter => counter + 1);
    if (narrativeEnabled) narrative.reload();
  }, [narrativeEnabled, narrative.reload]);

  /** 是否仍保留上次成功读取的数据行：整页错误/spinner 仅在无保留数据时进入。 */
  const hasData = characters.length > 0 || entries.length > 0;

  // ── 三态：首载 / 首载失败 / 内容 ──────────────────────────────────────
  if (loading && !hasData) {
    return (
      <section className="novel-graph-shell" aria-label="设定关系图谱">
        <div className="novel-graph-page-state">
          <WorkspaceState
            kind="loading"
            title="正在加载设定关系…"
            hint="并行读取人物、世界观条目与人物关系；分页只加载已声明的子图。"
          />
        </div>
      </section>
    );
  }

  if (loadError && !hasData) {
    return (
      <section className="novel-graph-shell" aria-label="设定关系图谱">
        <div className="novel-graph-page-state">
          <WorkspaceState
            kind="error"
            title="关系图谱读取失败"
            hint={`${loadError} 首次读取失败不展示空态或图谱。`}
            action={
              <button
                type="button"
                className="novel-btn"
                onClick={() => setReloadCounter((counter) => counter + 1)}
              >
                重试
              </button>
            }
          />
        </div>
      </section>
    );
  }

  const noNodes = nodes.length === 0;
  const noVisibleNodes = !noNodes && visibleNodes.length === 0;
  const noVisibleEdges = visibleNodes.length > 0 && visibleEdges.length === 0;

  return (
    <section className="novel-graph-shell" aria-label="设定关系图谱">
      <PageHeader
        title="设定关系图谱"
        subtitle="围绕已有人物与世界观条目，核对本地可确认的所属/成员与人物关系；路径基于当前可见子图，不代表全量网络。"
        testId="settings-graph-header"
        secondary={
          <button type="button" className="novel-btn novel-btn-ghost" onClick={reload}>
            刷新
          </button>
        }
      />

      {archived ? (
        <div className="novel-banner novel-banner-archived novel-graph-archive" role="status">
          项目已归档；本面板为只读视图，可查看人物、组织与已登记的人物关系，不能新增或编辑。
        </div>
      ) : null}

      {refreshing && hasData ? (
        <WorkspaceState
          kind="refreshing"
          density="inline"
          className="novel-graph-banner"
          title="正在更新关系图谱…"
          hint="已加载的节点与关系保留；更新完成后自动替换。"
        />
      ) : null}

      {loadError && hasData ? (
        <WorkspaceState
          kind="stale-error"
          density="inline"
          className="novel-graph-banner"
          title="更新失败，正在显示上次读取的图谱"
          hint={loadError}
          action={
            <button
              type="button"
              className="novel-btn novel-btn-ghost"
              onClick={() => setReloadCounter((counter) => counter + 1)}
            >
              重试
            </button>
          }
        />
      ) : null}

      <div className="novel-banner novel-graph-subgraph" role="status">
        {`当前为已加载子图（人物 ${characters.length} / 共 ${charactersTotal}，设定 ${entries.length} / 共 ${entriesTotal}）${isSubgraph ? "，路径与计数不代表全量。" : "。"}`}
      </div>

      <p className="novel-meta novel-graph-relation-note">
        人物关系已加载 {relationPage.rows.length} / 共 {relationPage.total ?? "未知"}。
        {unresolvedRelations > 0 && ` ${unresolvedRelations} 条关系端点不在已加载人物中，暂未绘制。`}
        {entriesTruncated && " 未加载完整设定，旧版文字归属暂不绘制；已保存关联且端点已加载的势力仍会显示。"}
        {relationPage.loading && " 正在读取人物关系…"}
        {relationPage.error && <span role="alert"> 人物关系读取失败：{relationPage.error}。</span>}
        {(relationPage.hasMore || relationPage.error) && <button type="button" className="novel-btn"
          disabled={relationPage.loading} onClick={relationPage.loadMore}>
          {relationPage.error ? "重试人物关系" : "加载更多人物关系"}
        </button>}
      </p>

      {ambiguousFactions.length > 0 ? (
        <div className="novel-graph-ambiguity" role="status">
          {ambiguousFactions.map(({ name, count }) => (
            <p key={name}>
              {`设定中存在 ${count} 个同名势力『${name}』，旧版文字所属关系无法唯一确定，已跳过；已保存 ID 关联的成员不受影响。`}
            </p>
          ))}
        </div>
      ) : null}

      {/* ── 左栏：范围与关系类型筛选（未接入能力折叠说明） ── */}
      <WorkspacePanel
        className={"novel-graph-side" + (smallPanel === "filters" ? " is-open" : "")}
        title="关系筛选"
        subtitle="按设定类型、关系来源与名称收窄可见子图。"
        actions={
          <button type="button" className="novel-btn novel-btn-ghost" onClick={resetFilters}>
            清空
          </button>
        }
        testId="graph-filters"
      >
        <SearchField
          value={search}
          onChange={setSearch}
          ariaLabel="检索实体名称、别名或标签"
          placeholder="名称、别名或标签…"
        />

        <label className="novel-graph-check">
          <input type="checkbox" checked={narrativeEnabled} onChange={event => setNarrativeEnabled(event.target.checked)} />
          加载叙事来源
        </label>
        {narrativeEnabled && <ul className="novel-graph-source-status" aria-label="叙事来源读取状态">
          {NARRATIVE_SOURCES.map((source) => {
            const status = narrative.status[source];
            return <li key={source} className="novel-meta">
              {SOURCE_LABELS[source]}：{status.state === "ready" ? "已读取" : status.state === "loading" ? "读取中" : status.state === "error" ? "读取失败" : "等待读取"}
              {status.message ? ` · ${status.message}` : ""}{status.truncated ? "（来源有截断）" : ""}
              {status.state === "error" && <button type="button" className="novel-btn" onClick={() => narrative.reload(source)}>重试{SOURCE_LABELS[source]}</button>}
            </li>;
          })}
          {extra && extra.unresolved > 0 && <li className="novel-meta">{extra.unresolved} 条叙事链接的目标不在当前已读取范围，未绘制。</li>}
        </ul>}

        <fieldset className="novel-graph-filter-group" aria-label="范围筛选">
          <legend className="novel-graph-filter-legend">范围筛选</legend>
          {kindFilters.map((item) => (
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
          {edgeFilters.map((item) => (
            <label key={item.key} className="novel-graph-check">
              <input
                type="checkbox"
                checked={edgeChecked[item.key]}
                onChange={() => toggleEdge(item.key)}
              />
              <span className="novel-graph-check-label">{item.label}</span>
            </label>
          ))}
          {DISABLED_EDGE_LABELS.filter(label => !narrativeEnabled || label !== "发生于/活动地点").map((label) => (
            <label key={label} className="novel-graph-check is-disabled">
              <input type="checkbox" disabled checked={false} />
              <span className="novel-graph-check-label">{label}</span>
              <span className="novel-graph-pending">未接入</span>
            </label>
          ))}
        </fieldset>

        <section className="novel-graph-overview-block" aria-label="关系网络概览">
          <h3 className="novel-graph-filter-legend">关系网络概览</h3>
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
          <p className="novel-meta novel-graph-overview-meta">
            {`已加载节点 ${nodes.length} / 后端共 ${charactersTotal + entriesTotal}；已加载边 ${edges.length}${isSubgraph ? "；当前为已加载子图，计数不代表全量。" : "。"}`}
          </p>
        </section>

        <details className="novel-graph-pending-group">
          <summary>
            其他分析能力（{NAV_ITEMS.filter((item) => !item.available).length} 项未接入）
          </summary>
          <div className="novel-graph-pending-list">
            {NAV_ITEMS.filter((item) => !item.available).map((item) => (
              <button
                key={item.id}
                type="button"
                className="novel-graph-nav-item"
                disabled
                data-tip="该模块尚未接入本轮实现"
              >
                <span>{item.label}</span>
                <span className="novel-graph-pending">未接入</span>
              </button>
            ))}
          </div>
        </details>
      </WorkspacePanel>

      {/* ── 中栏：视图切换 + 图区（占满剩余空间） ── */}
      <div className="novel-graph-main">
        <header className="novel-graph-main-head">
          <p className="novel-meta novel-graph-main-note">
            默认绘制所属/成员与人物关系。叙事来源需手动加载，只有真实可核对的关系才显示。
          </p>
          <div
            className="novel-graph-view-tabs"
            role="tablist"
            aria-label="图谱视图切换"
            data-tab-appearance="segmented"
            onKeyDown={(event) => {
              if (!isNavKey(event.key)) return;
              const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
              const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
              if (current < 0) return;
              const next = nextNavIndex(event.key, current, buttons.length);
              const target = buttons[next];
              const nextView = VIEW_TABS[next];
              if (!target || !nextView) return;
              event.preventDefault();
              target.focus();
              setView(nextView.key);
            }}
          >
            {VIEW_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={view === tab.key}
                  id={`${viewTabsId}-tab-${tab.key}`}
                  aria-controls={`${viewTabsId}-panel-${tab.key}`}
                  tabIndex={view === tab.key ? 0 : -1}
                  className={`novel-graph-view-tab${view === tab.key ? " is-active" : ""}`}
                  onClick={() => setView(tab.key)}
                >
                  <Icon size={13} aria-hidden="true" /> {tab.label}
                </button>
              );
            })}
          </div>
          <div className="novel-graph-compact-switches">
            <button type="button" className="novel-btn" aria-expanded={smallPanel === "filters"}
              onClick={() => setSmallPanel(value => value === "filters" ? null : "filters")}>筛选面板</button>
            <button type="button" className="novel-btn" aria-expanded={smallPanel === "detail"}
              onClick={() => setSmallPanel(value => value === "detail" ? null : "detail")}>详情面板</button>
          </div>
        </header>

        {charactersTruncated || entriesTruncated || moreError ? (
          <div className="novel-graph-loadmore">
            {moreError ? (
              <>
                <span className="novel-graph-loadmore-error" role="alert">
                  {moreError}
                </span>
                <button
                  type="button"
                  className="novel-btn novel-btn-ghost"
                  disabled={loadingMore || loading}
                  onClick={loadMore}
                >
                  {loadingMore ? "加载中…" : "加载更多失败，重试"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="novel-btn novel-btn-ghost"
                disabled={loadingMore || loading}
                onClick={loadMore}
              >
                {loadingMore ? "加载中…" : "加载更多子图"}
              </button>
            )}
            <span className="novel-meta">
              {`人物 ${characters.length}/${charactersTotal} · 设定 ${entries.length}/${entriesTotal}`}
            </span>
          </div>
        ) : null}

        <div
          id={`${viewTabsId}-panel-${view}`}
          role="tabpanel"
          aria-labelledby={`${viewTabsId}-tab-${view}`}
          tabIndex={0}
          className="novel-graph-stage-wrap"
        >
          {noNodes ? (
            <div className="novel-graph-stage novel-graph-stage--empty">
              <EmptyState
                size="lg"
                title="还没有人物与设定条目"
                hint="关系图谱只绘制已有人物、世界观条目与人物关系；先创建人物与设定，再回到这里查看网络。"
                action={
                  <button
                    type="button"
                    className="novel-btn novel-btn-primary"
                    onClick={() => void switchModule("characters")}
                  >
                    打开人物档案
                  </button>
                }
                secondaryAction={
                  <button
                    type="button"
                    className="novel-btn novel-btn-ghost"
                    onClick={() => void switchModule("worldview")}
                  >
                    打开世界观资料
                  </button>
                }
              />
            </div>
          ) : noVisibleNodes ? (
            <div className="novel-graph-stage novel-graph-stage--empty">
              <WorkspaceState
                kind="no-results"
                title="当前筛选或检索下没有可绘制的节点"
                hint="调整类型勾选、关系来源或检索关键词。"
                action={
                  <button type="button" className="novel-btn" onClick={resetFilters}>
                    清除筛选
                  </button>
                }
              />
            </div>
          ) : view === "graph" ? (
            <>
              {noVisibleEdges && !relationPage.loading && !relationPage.error && <WorkspaceState
                kind="no-data" density="inline" title="当前子图中还没有可核对的关系边"
                hint="已加载实体仍可独立浏览，不代表空项目。"
              />}
              <NovelGraphStage key={projectId} nodes={visibleNodes} edges={visibleEdges}
                selectedId={selectedId} selectedEdgeId={selectedEdgeId} onSelect={selectNode} onSelectEdge={selectEdge}
                renderKind={(node) => <KindIcon node={node} />} kindLabel={kindLabelOf} contextById={contextById} />
            </>
          ) : view === "tree" ? (
            <TreeStage nodes={visibleNodes} selectedId={selectedId} onSelect={selectNode} contextById={contextById} />
          ) : (
            <ListStage nodes={visibleNodes} edges={visibleEdges} nodeById={nodeById} onSelect={selectNode} onSelectEdge={selectEdge} contextById={contextById} />
          )}
        </div>
        {VIEW_TABS.filter((tab) => tab.key !== view).map((tab) => (
          <div
            key={tab.key}
            id={`${viewTabsId}-panel-${tab.key}`}
            role="tabpanel"
            aria-labelledby={`${viewTabsId}-tab-${tab.key}`}
            hidden
          />
        ))}
      </div>

      {/* ── 右栏：选中节点详情（名称 / 类型 / 关系 / 路径分析） ── */}
      <WorkspacePanel
        className={"novel-graph-detail" + (smallPanel === "detail" ? " is-open" : "")}
        title={selectedEdge ? "关系详情" : "节点详情"}
        subtitle={selected ? "名称、类型、关系与可见子图路径分析。" : "从图谱中选择一个节点查看。"}
        testId="graph-detail"
      >
        {selectedEdge ? (
          <div className="novel-graph-detail-body">
            <h3>{selectedEdge.label}</h3>
            <p>{nodeById.get(selectedEdge.from)?.label} → {nodeById.get(selectedEdge.to)?.label}</p>
            <p>来源：{graphEdgeOriginLabel(selectedEdge)}</p>
            <p>{selectedEdge.description || "暂无关系说明"}</p>
            <p className="novel-meta">{selectedEdge.evidence || "当前关系记录没有独立的章节或场景证据字段。"}</p>
            {[selectedEdge.from, selectedEdge.to].map((id, index) => <button type="button" className="novel-btn"
              key={index} onClick={() => selectNode(id)}>{index === 0 ? "查看关系来源实体" : "查看关系目标实体"}</button>)}
          </div>
        ) : selected ? (
          <>
          <label className="novel-graph-check">
            <input type="checkbox" checked={directed} onChange={(event) => setDirected(event.target.checked)} />
            路径遵守方向（取消后允许反向探索）
          </label>
          <div className="novel-graph-check novel-graph-depth">
            <span className="novel-graph-check-label">路径深度</span>
            <Select
              size="sm"
              ariaLabel="路径深度"
              value={String(pathDepth)}
              options={[
                { value: "1", label: "1 跳" },
                { value: "2", label: "2 跳" },
                { value: "3", label: "3 跳" },
              ]}
              onChange={(value) => setPathDepth(Number(value))}
            />
          </div>
          <NovelGraphDetailPanel
            node={selected}
            incident={incident}
            membershipCount={membershipIncident.length}
            relationCount={relationIncident.length}
            refs={chapterRefs}
            refsLoading={refsLoading}
            refsError={refsError}
            onRetryRefs={reloadRefs}
            nodeById={nodeById}
            onSelect={selectNode}
            switchModule={switchModule}
            navigateTo={navigateTo}
            openManuscriptChapter={openManuscriptChapter}
            path={path}
            pathDepth={pathDepth}
            pathNodeIds={pathNodeIds}
          />
          </>
        ) : (
          <WorkspaceState
            kind="no-selection"
            title="从图谱中选择一个节点"
            hint="点击关系图、层级图或列表中的节点，查看类型、关系与路径分析。"
          />
        )}
      </WorkspacePanel>
    </section>
  );
}

// ── 子视图 ──────────────────────────────────────────────────────────────

function TreeStage({
  nodes,
  selectedId,
  onSelect,
  contextById,
}: {
  nodes: GraphNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  contextById: Map<string, string>;
}) {
  return (
    <div className="novel-graph-stage novel-graph-tree" role="group" aria-label="层级图">
      {[...KIND_FILTERS, ...NARRATIVE_FILTERS].map((group) => {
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
                    aria-pressed={node.id === selectedId}
                    onClick={() => onSelect(node.id)}
                  >
                    <KindIcon node={node} />
                    <span className="novel-graph-row-label">{node.label}</span>
                    <span className="novel-graph-row-sub">{[node.sub, contextById.get(node.id)].filter(Boolean).join(" · ")}</span>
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
  nodes,
  edges,
  nodeById,
  onSelect,
  onSelectEdge,
  contextById,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  nodeById: Map<string, GraphNode>;
  onSelect: (id: string) => void;
  onSelectEdge: (id: string) => void;
  contextById: Map<string, string>;
}) {
  const linked = new Set(edges.flatMap(({ from, to }) => [from, to]));
  const standalone = nodes.filter(node => !linked.has(node.id));
  return (
    <div className="novel-graph-stage novel-graph-list">
      {edges.length === 0 ? <WorkspaceState
        kind="no-data" density="inline" title="暂无可核对的关系边"
        hint="可继续浏览当前筛选中的独立实体。"
      /> :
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
            const source = nodeById.get(edge.from);
            const target = nodeById.get(edge.to);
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
                      {contextById.get(source.id) && <span className="novel-graph-row-sub">{contextById.get(source.id)}</span>}
                    </button>
                  ) : (
                    <span className="novel-meta">未知节点</span>
                  )}
                </td>
                <td>
                  <button type="button" className="novel-graph-cell-link" onClick={() => onSelectEdge(edge.id)}>{edge.label}</button>
                </td>
                <td>
                  {target ? (
                    <button
                      type="button"
                      className="novel-graph-cell-link"
                      onClick={() => onSelect(target.id)}
                    >
                      <KindIcon node={target} size={13} /> {target.label}
                      {contextById.get(target.id) && <span className="novel-graph-row-sub">{contextById.get(target.id)}</span>}
                    </button>
                  ) : (
                    <span className="novel-meta">未知节点</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>}
      {standalone.length > 0 && <section aria-label="无可见关系的实体" className="novel-graph-standalone">
        <h4>无可见关系的实体</h4>
        <ul>{standalone.map(node => <li key={node.id}><button type="button" className="novel-graph-cell-link"
          onClick={() => onSelect(node.id)}><KindIcon node={node} size={13} />{node.label}
          {contextById.get(node.id) && <span className="novel-graph-row-sub">{contextById.get(node.id)}</span>}
        </button></li>)}</ul>
      </section>}
    </div>
  );
}

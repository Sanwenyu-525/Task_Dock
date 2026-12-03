//! 小说工作空间「设定关系图谱」模块面板（三栏：筛选 · 关系图 · 选中详情）。
//!
//! ## 数据口径（只绘制本地可核对的两类关系，其余一律「未接入」）
//! - 节点：人物（NovelCharacter）+ 世界观条目（六类 kind：location/faction/event/item/ability/custom）。
//! - 边 1「所属/成员」：人物 → 势力条目，当且仅当
//!   `character.faction.trim() === entry.name.trim()`（kind=faction），精确匹配，不做包含/模糊匹配。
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
//! - 图谱 SVG 是可交互组（`role="group"`），不是静态图片；节点可 Tab 聚焦、Enter/Space 选择，
//!   方向键在邻接节点间移动；层级图 / 列表图是等价的可读文本视图。
//!
//! 本面板全部为只读 IPC；归档项目仅展示归档只读说明，不提供任何写入口。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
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
import {
  EmptyState,
  PageHeader,
  SearchField,
  WorkspacePanel,
  WorkspaceState,
} from "../../../components/ui";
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
import { errorText } from "./shared";
import "./settingsGraph.css";

const WORLDVIEW_KINDS = Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[];

/** 首屏与翻页单页条数；服务端 clamp 默认 200，单页最大 500。 */
const PAGE_LIMIT = 200;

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

/** 边来源标记：faction=所属/成员精确匹配；relation=人物关系。 */
type EdgeOrigin = "faction" | "relation";

interface GraphEdge {
  /** 稳定 id：`faction:<characterId>:<entryId>` / `relation:<relationId>`。 */
  id: string;
  /** 边来源标记，供 UI 展示与测试断言。 */
  source: EdgeOrigin;
  from: string;
  to: string;
  label: string;
  relationType?: RelationType;
}

interface GraphPath {
  edges: GraphEdge[];
  hops: 1 | 2;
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
const EDGE_FILTERS: Array<{ key: EdgeOrigin; label: string }> = [
  { key: "faction", label: "所属/成员" },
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

/** 节点类型的可读名称（无障碍名与详情共用）。 */
function kindLabelOf(node: GraphNode): string {
  return node.kind === "character" ? "人物" : WORLDVIEW_KIND_LABELS[node.kind];
}

/**
 * 无向 BFS：从起点出发，逐层扩展、visited 防环，在 ≤`maxDepth` 跳内求最短路径。
 *
 * 产品口径：优先展示可达的 2 跳路径；没有 2 跳再退回 1 跳。即先按 BFS 分层收集，
 * 一旦在第 2 跳层发现可达节点即返回该 2 跳路径；否则返回第一条 1 跳路径；都不存在返回 null。
 * 只在当前可见节点/边构成的子图上计算，不可达返回 null。
 */
function findShortestPath(
  startId: string,
  adjacency: Map<string, GraphEdge[]>,
  maxDepth = 2,
): GraphPath | null {
  const visited = new Set<string>([startId]);
  let frontier: Array<{ id: string; path: GraphEdge[] }> = [{ id: startId, path: [] }];
  let oneHop: GraphEdge[] | null = null;

  for (let depth = 1; depth <= maxDepth; depth++) {
    const nextFrontier: Array<{ id: string; path: GraphEdge[] }> = [];
    for (const current of frontier) {
      for (const edge of adjacency.get(current.id) ?? []) {
        const nextId = edge.from === current.id ? edge.to : edge.from;
        if (visited.has(nextId)) continue;
        visited.add(nextId);
        const path = [...current.path, edge];
        if (depth === 1) {
          if (!oneHop) oneHop = path;
        } else {
          // 第 2 跳可达：优先返回 2 跳路径。
          return { edges: path, hops: 2 };
        }
        nextFrontier.push({ id: nextId, path });
      }
    }
    frontier = nextFrontier;
  }

  return oneHop ? { edges: oneHop, hops: 1 } : null;
}

export function SettingsGraphPanel({ projectId, archived, switchModule }: CreativeModuleProps) {
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [entries, setEntries] = useState<NovelWorldviewEntry[]>([]);
  const [relations, setRelations] = useState<NovelCharacterRelation[]>([]);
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
  const [reloadCounter, setReloadCounter] = useState(0);

  const [view, setView] = useState<GraphView>("graph");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kindChecked, setKindChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(KIND_FILTERS.map((item) => [item.key, true])),
  );
  const [edgeChecked, setEdgeChecked] = useState<Record<EdgeOrigin, boolean>>({
    faction: true,
    relation: true,
  });

  const [refs, setRefs] = useState<NovelEntityRef[]>([]);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);
  const [refsReloadCounter, setRefsReloadCounter] = useState(0);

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
    setRelations([]);
    setCharactersTotal(0);
    setEntriesTotal(0);
    setCharactersTruncated(false);
    setEntriesTruncated(false);
    setSelectedId(null);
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
      novelCharacterRelationList(projectId),
    ])
      .then(([charResult, worldResult, relationResult]) => {
        if (!mountedRef.current || token !== listSeqRef.current) return;
        // 任一主请求兑现 null/undefined：整页图谱按加载失败处理，走页面级错误与重试，
        // 不用空数组冒充空图谱，也不解引用空值。
        if (!charResult || !worldResult || !relationResult) {
          setLoadError("关系图谱数据返回为空");
          return;
        }
        const charList = charResult.characters ?? [];
        const entryList = worldResult.entries ?? [];
        setCharacters(charList);
        setEntries(entryList);
        setRelations(relationResult.relations ?? []);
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

  // ── 同名势力歧义：按 trim 后名称分组；多个同名时归属无法唯一确定，跳过成员边 ──
  const ambiguousFactions = useMemo(() => {
    const groups = new Map<string, NovelWorldviewEntry[]>();
    for (const entry of entries) {
      if (entry.kind !== "faction") continue;
      const name = entry.name.trim();
      if (!name) continue;
      const list = groups.get(name) ?? [];
      list.push(entry);
      groups.set(name, list);
    }
    return Array.from(groups.entries())
      .filter(([, group]) => group.length > 1)
      .map(([name, group]) => ({ name, count: group.length }));
  }, [entries]);

  // ── 派生：边（只允许 faction 精确匹配 + relation 两类） ─────────────────
  const edges = useMemo<GraphEdge[]>(() => {
    const factionGroups = new Map<string, NovelWorldviewEntry[]>();
    for (const entry of entries) {
      if (entry.kind !== "faction") continue;
      const name = entry.name.trim();
      if (!name) continue;
      const list = factionGroups.get(name) ?? [];
      list.push(entry);
      factionGroups.set(name, list);
    }
    // 仅名称唯一（1 条条目）才取该条目挂成员边；多个同名不取首/末兜底，成员边跳过。
    const uniqueFactionByName = new Map<string, NovelWorldviewEntry>();
    for (const [name, group] of factionGroups) {
      if (group.length === 1) uniqueFactionByName.set(name, group[0]);
    }
    const membership: GraphEdge[] = characters.flatMap((character) => {
      const factionName = character.faction.trim();
      if (!factionName) return [];
      const faction = uniqueFactionByName.get(factionName);
      if (!faction) return [];
      return [
        {
          id: `faction:${character.id}:${faction.id}`,
          source: "faction" as const,
          from: character.id,
          to: faction.id,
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
        id: `relation:${relation.id}`,
        source: "relation" as const,
        from: relation.fromCharacterId,
        to: relation.toCharacterId,
        label: RELATION_TYPE_LABELS[relation.relationType] ?? "其他",
        relationType: relation.relationType,
      }));
    // 按边 id 去重：同 id 边不重复入图。
    const seenEdgeIds = new Set<string>();
    const uniqueEdges: GraphEdge[] = [];
    for (const edge of [...membership, ...relationEdges]) {
      if (seenEdgeIds.has(edge.id)) continue;
      seenEdgeIds.add(edge.id);
      uniqueEdges.push(edge);
    }
    return uniqueEdges;
  }, [characters, entries, relations, nodeById]);

  // ── 计数（已加载口径；后端 total 单独展示，不互相顶替） ────────────────
  const kindCounts = useMemo(() => {
    const counts: Record<string, number> = { character: characters.length };
    for (const kind of WORLDVIEW_KINDS) counts[kind] = 0;
    for (const entry of entries) {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
    }
    return counts;
  }, [characters, entries]);

  const isSubgraph = charactersTruncated || entriesTruncated;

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

  const neighborEdges = selectedId ? visibleAdjacency.get(selectedId) ?? [] : [];

  const path = useMemo(() => {
    if (!selectedId) return null;
    return findShortestPath(selectedId, visibleAdjacency, 2);
  }, [selectedId, visibleAdjacency]);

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
    setKindChecked(Object.fromEntries(KIND_FILTERS.map((item) => [item.key, true])));
    setEdgeChecked({ faction: true, relation: true });
    setSearch("");
  }

  function toggleOverviewCard(key: GraphNodeKind) {
    setKindChecked((current) => ({ ...current, [key]: current[key] === false }));
  }

  const reload = useCallback(() => setReloadCounter((counter) => counter + 1), []);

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
        已知风险：人物关系当前为全量快照、不分页，图谱关系边受其影响；人物与设定条目为分页加载。
      </p>

      {ambiguousFactions.length > 0 ? (
        <div className="novel-graph-ambiguity" role="status">
          {ambiguousFactions.map(({ name, count }) => (
            <p key={name}>
              {`设定中存在 ${count} 个同名势力『${name}』，所属关系无法唯一确定，已跳过。`}
            </p>
          ))}
        </div>
      ) : null}

      {/* ── 左栏：范围与关系类型筛选（未接入能力折叠说明） ── */}
      <WorkspacePanel
        className="novel-graph-side"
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

        <fieldset className="novel-graph-filter-group" aria-label="范围筛选">
          <legend className="novel-graph-filter-legend">范围筛选</legend>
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
            当前只绘制本地可核对的两类关系：所属/成员（按人物档案「所属组织」精确匹配）与人物关系。
          </p>
          <div className="novel-graph-view-tabs" role="tablist" aria-label="图谱视图切换">
            {VIEW_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={view === tab.key}
                  aria-controls="novel-graph-stage"
                  className={`novel-graph-view-tab${view === tab.key ? " is-active" : ""}`}
                  onClick={() => setView(tab.key)}
                >
                  <Icon size={13} /> {tab.label}
                </button>
              );
            })}
          </div>
        </header>

        {isSubgraph || moreError ? (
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

        <div id="novel-graph-stage" className="novel-graph-stage-wrap">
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
          ) : noVisibleEdges && view === "graph" ? (
            <div className="novel-graph-stage novel-graph-stage--empty">
              <WorkspaceState
                kind="no-data"
                title="当前子图中还没有可核对的关系边"
                hint="图谱只绘制真实存在的所属/成员与人物关系；没有边不等于加载失败。可切换层级图或列表图浏览实体。"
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
        </div>
      </div>

      {/* ── 右栏：选中节点详情（名称 / 类型 / 关系 / 路径分析） ── */}
      <WorkspacePanel
        className="novel-graph-detail"
        title="节点详情"
        subtitle={selected ? "名称、类型、关系与两跳内路径分析。" : "从图谱中选择一个节点查看。"}
        testId="graph-detail"
      >
        {selected ? (
          <DetailPanel
            node={selected}
            incident={incident}
            membershipCount={membershipIncident.length}
            relationCount={relationIncident.length}
            refs={chapterRefs}
            refsLoading={refsLoading}
            refsError={refsError}
            onRetryRefs={reloadRefs}
            nodeById={nodeById}
            onSelect={setSelectedId}
            switchModule={switchModule}
            path={path}
            pathNodeIds={pathNodeIds}
          />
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
    .map((edge) => nodeById.get(edge.from === selectedId ? edge.to : edge.from))
    .filter((node): node is GraphNode => Boolean(node));

  if (!selected) {
    return (
      <div className="novel-graph-stage">
        <WorkspaceState
          kind="no-selection"
          density="inline"
          title="从图谱中选择一个节点"
          hint="层级图或列表视图也可以选择节点。"
        />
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

  const currentId = selected.id;

  function moveNeighbor(offset: number) {
    if (neighbors.length === 0) return;
    const currentIndex = neighbors.findIndex((node) => node.id === currentId);
    const next =
      neighbors[(currentIndex + offset + neighbors.length) % neighbors.length];
    if (next) onSelect(next.id);
  }

  function handleNodeKeyDown(event: KeyboardEvent, node: GraphNode) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(node.id);
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveNeighbor(1);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveNeighbor(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      const first = neighbors[0];
      if (first) onSelect(first.id);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const last = neighbors[neighbors.length - 1];
      if (last) onSelect(last.id);
    }
  }

  return (
    <div className="novel-graph-stage">
      <svg
        className="novel-graph-svg"
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="group"
        aria-roledescription="关系图谱"
        aria-label={`以「${selected.label}」为中心的关系网络，${total} 个邻接节点`}
      >
        <g aria-hidden="true">
          {neighborEdges.map((edge) => {
            const neighbor = nodeById.get(edge.from === selected.id ? edge.to : edge.from);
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
        </g>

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
              onKeyDown={handleNodeKeyDown}
            />
          );
        })}

        <GraphNodeGroup
          node={selected}
          x={SVG_CX}
          y={SVG_CY}
          radius={30}
          selected
          onSelect={onSelect}
          onKeyDown={handleNodeKeyDown}
        />
      </svg>
      {total === 0 ? (
        <WorkspaceState
          kind="no-data"
          density="inline"
          title="该节点暂无可核对的邻接关系"
          hint="它与当前子图中的其他节点没有已登记的真实关系。"
        />
      ) : null}
    </div>
  );
}

interface GraphNodeGroupProps {
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onKeyDown: (event: KeyboardEvent, node: GraphNode) => void;
}

function GraphNodeGroup({
  node,
  x,
  y,
  radius,
  selected,
  onSelect,
  onKeyDown,
}: GraphNodeGroupProps) {
  const kindLabel = kindLabelOf(node);
  const ariaLabel = `${kindLabel} ${node.label}${node.sub ? `，${node.sub}` : ""}${selected ? "，已选中" : ""}`;
  return (
    <g
      className={`novel-graph-node${selected ? " is-selected" : ""}`}
      data-kind={node.kind}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-pressed={selected}
      onClick={() => onSelect(node.id)}
      onKeyDown={(event) => onKeyDown(event, node)}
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
                    aria-pressed={node.id === selectedId}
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
        <WorkspaceState
          kind="no-data"
          density="inline"
          title="暂无可核对的关系边"
          hint="当前筛选下没有所属/成员或人物关系。"
        />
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
  onRetryRefs: () => void;
  nodeById: Map<string, GraphNode>;
  onSelect: (id: string) => void;
  switchModule: CreativeModuleProps["switchModule"];
  path: GraphPath | null;
  pathNodeIds: string[];
}

function DetailPanel({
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
  path,
  pathNodeIds,
}: DetailPanelProps) {
  const isCharacter = node.kind === "character";
  const factionText = isCharacter ? node.faction.trim() : "";

  const related = incident
    .map((edge) => {
      const target = nodeById.get(edge.from === node.id ? edge.to : edge.from);
      return target ? { edge, target } : null;
    })
    .filter((item): item is { edge: GraphEdge; target: GraphNode } => Boolean(item));

  function handleJump() {
    // 仅切换到对应模块；不做对象级定位，文案明确告知。
    if (isCharacter) {
      void switchModule("characters");
    } else {
      void switchModule("worldview");
    }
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
            <dt>所属组织</dt>
            <dd>{factionText || "暂未提供"}</dd>
            <dt>标签</dt>
            <dd>{node.tags.length > 0 ? node.tags.join("、") : "暂无标签"}</dd>
            <dt>出场章节</dt>
            <dd>
              <RefsBlock refs={refs} loading={refsLoading} error={refsError} onRetry={onRetryRefs} />
            </dd>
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
              <RefsBlock refs={refs} loading={refsLoading} error={refsError} onRetry={onRetryRefs} />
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
          {isCharacter ? "打开人物档案" : "打开设定条目"}
        </button>
        <p className="novel-meta">仅切换到对应模块，不会自动定位到该条目。</p>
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
                    <span className="novel-graph-path-edge">{edge.label}</span>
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
            title="当前可见子图中暂未找到两跳内可达路径"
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
}: {
  refs: NovelEntityRef[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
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
      {refs.slice(0, 3).map((ref) => (
        <span key={ref.id} className="novel-graph-refs-item">
          {ref.chapterTitle || ref.chapterId}
        </span>
      ))}
      {refs.length > 3 ? <span>等 {refs.length} 章</span> : null}
    </span>
  );
}

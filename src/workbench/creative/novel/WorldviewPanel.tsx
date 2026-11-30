//! 世界观设定模块（A2/A3/A4）：地点 / 势力 / 事件 / 道具 / 能力规则 / 自定义，
//! 类型、名称、标签可查询筛选；设定可关联章节，解绑不删设定或章节。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Box,
  CalendarDays,
  Compass,
  Globe2,
  MapPin,
  Package,
  Shield,
  Sparkles,
} from "lucide-react";
import { EmptyState, Select, WorkspaceState, type SelectOption } from "../../../components/ui";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import {
  novelCharacterList,
  novelWorldviewDelete,
  novelWorldviewList,
  novelWorldviewSave,
} from "./ipc";
import {
  WORLDVIEW_KIND_LABELS,
  type NovelCharacter,
  type NovelEntityRef,
  type NovelWorldviewEntry,
  type WorldviewDraft,
  type WorldviewKind,
} from "./types";
import { ArchivedBanner, errorText, Field, FormSection, LoadError, TagEditor } from "./shared";
import { RefSection } from "./RefSection";
import type { SettingDetailProps } from "./settingDetailProps";
import { FactionDetailView } from "./FactionDetailView";
import { ItemDetailView } from "./ItemDetailView";
import { AbilityDetailView } from "./AbilityDetailView";
import { EventDetailView } from "./EventDetailView";
import {
  EntityDetailCard,
  EntityDetailHeader,
  EntityDetailLayout,
  EntityField,
  EntityFieldList,
  EntityMetaItem,
} from "./EntityDetailLayout";
import "./worldviewOverview.css";
import "./locationDetail.css";

const EMPTY_DRAFT: WorldviewDraft = {
  kind: "location",
  name: "",
  description: "",
  tags: [],
};

/** 条目 → 表单草稿：选中/放弃修改时共用同一份映射，避免两处字段顺序漂移。 */
function entryToDraft(entry: NovelWorldviewEntry): WorldviewDraft {
  return {
    kind: entry.kind,
    name: entry.name,
    description: entry.description,
    tags: entry.tags,
  };
}

/** 表单是否与已加载值不同：用于模块级未保存离开守卫。 */
function sameWorldviewDraft(a: WorldviewDraft, b: WorldviewDraft): boolean {
  return (
    a.kind === b.kind &&
    a.name === b.name &&
    a.description === b.description &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index])
  );
}

const KIND_OPTIONS: SelectOption<WorldviewKind>[] = (
  Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[]
).map((value) => ({ value, label: WORLDVIEW_KIND_LABELS[value] }));

const KIND_FILTERS: Array<{ value: WorldviewKind | "all"; label: string }> = [
  { value: "all", label: "全部类型" },
  ...KIND_OPTIONS.map((option) => ({ value: option.value as WorldviewKind, label: option.label })),
];

type KindFilter = WorldviewKind | "all";

const KIND_STAT_ICONS: Record<WorldviewKind, typeof MapPin> = {
  location: MapPin,
  faction: Shield,
  event: CalendarDays,
  item: Package,
  ability: Sparkles,
  custom: Box,
};

const WORLDVIEW_KINDS = Object.keys(WORLDVIEW_KIND_LABELS) as WorldviewKind[];

/** 列表单页大小（与服务端 clamp 默认值一致；单页最大 500，这里取默认 200）。 */
const PAGE_LIMIT = 200;
const EXTERNAL_KINDS = ["novel.worldview"];

/**
 * kind 入口语境下对用户显示的名词（地点 / 势力·组织 / 物品·道具 / 规则·能力 / 历史事件）。
 * 世界观设定语境（无 kindContext）一律用「设定」，与既有文案逐字一致。
 */
const KIND_CONTEXT_NOUN: Record<WorldviewKind, string> = {
  location: "地点",
  faction: "势力/组织",
  item: "物品",
  ability: "规则/能力",
  event: "历史事件",
  custom: "自定义设定",
};

const KIND_FILTER_OPTIONS: SelectOption<KindFilter>[] = KIND_FILTERS.map((filter) => ({
  value: filter.value,
  label: filter.label,
}));

interface WorldviewPanelProps extends CreativeModuleProps {
  /**
   * 地点入口语境（地点 tab 由壳层接线时传入）。缺省为世界观设定语境：既有统计卡、
   * 类型筛选与「点选即编辑」的呈现零变化；地点语境下才渲染三栏地点骨架与只读详情。
   * 保留该布尔入参是为了不动既有接线与 location 用例；新入口统一用 `kindContext`。
   */
  locationContext?: boolean;
  /**
   * kind 入口语境（2026-11-27）：固定只看一类条目，并渲染该类只读详情视图
   * （location 走既有三栏骨架，faction/item/ability/event 走各自 DetailView）。
   */
  kindContext?: WorldviewKind;
}

export function WorldviewPanel({
  projectId,
  archived,
  onNotice,
  locationContext = false,
  kindContext,
}: WorldviewPanelProps) {
  /** 入口锁定类型：kindContext 优先，locationContext 等价于 kindContext="location"。 */
  const fixedKind: WorldviewKind | null = kindContext ?? (locationContext ? "location" : null);
  const inKindContext = fixedKind !== null;
  /** 语境名词：地点 / 势力/组织 / 物品 / 规则/能力 / 历史事件；世界观语境为「设定」。 */
  const ctxNoun = fixedKind ? KIND_CONTEXT_NOUN[fixedKind] : "设定";
  const [entries, setEntries] = useState<NovelWorldviewEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>(fixedKind ?? "all");
  const [search, setSearch] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** 地点语境下：选中条目先展示只读详情骨架，点「编辑」才进入表单。 */
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<WorldviewDraft>(EMPTY_DRAFT);
  /** 进入编辑/新建时的基线草稿：脏判定与放弃修改都以它为事实源。 */
  const [baseDraft, setBaseDraft] = useState<WorldviewDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [entryRefs, setEntryRefs] = useState<NovelEntityRef[]>([]);
  /** 顶部类型统计来自独立的统计专用请求（limit=0 + includeKindCounts），不随筛选变化。 */
  const [kindCounts, setKindCounts] = useState<Record<WorldviewKind, number> | null>(null);
  const [totalAll, setTotalAll] = useState<number | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);
  /**
   * 势力成员快照：仅 faction 详情按 `faction=entry.name.trim()` 精确过滤后返回；
   * `charactersLoaded=false` = 未就绪或读取失败，视图按「暂未提供」降级，不显示 0 人。
   */
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [charactersLoaded, setCharactersLoaded] = useState(false);
  /** 人物列表后端全量总数（势力匹配后全量，`novel_character_list.total`）；缺失 = 未提供。 */
  const [charactersTotal, setCharactersTotal] = useState<number | undefined>(undefined);
  /** 后端标明人物列表仍有未加载条目（>limit）。 */
  const [charactersTruncated, setCharactersTruncated] = useState<boolean | undefined>(
    undefined,
  );
  /**
   * 详情「同类条目」窗口：服务端按当前 `entry.kind` 过滤、单页 200；与列表 `entries`
   * （受筛选影响）分开存放。`detailEntriesTotal` = 同类全量分母，`detailEntriesTruncated`
   * = 是否仍有未加载同类条目；缺失 = 未提供，视图不得把窗口长度当全量。
   */
  const [detailEntries, setDetailEntries] = useState<NovelWorldviewEntry[]>([]);
  const [detailEntriesTotal, setDetailEntriesTotal] = useState<number | undefined>(undefined);
  const [detailEntriesTruncated, setDetailEntriesTruncated] = useState<boolean | undefined>(
    undefined,
  );
  /** 世界观列表分页：下一页 offset、是否仍有未加载条目、过滤后总数（后端口径）。 */
  const [offset, setOffset] = useState(0);
  const [entriesTruncated, setEntriesTruncated] = useState(false);
  const [filteredTotal, setFilteredTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** 分页（加载更多）独立错误：保留已加载列表，仅展示重试入口，不污染首屏错误态。 */
  const [moreError, setMoreError] = useState<string | null>(null);
  /**
   * 详情附加数据（势力成员 / 同类条目窗口）读取失败：局部故障用 stale-error + 重试，
   * 不清空详情主体、不升级为整页错误；重试由 `detailReloadKey` 重新触发两个 effect。
   */
  const [factionError, setFactionError] = useState<string | null>(null);
  const [siblingError, setSiblingError] = useState<string | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  /** 首屏/筛选代次；「加载更多」独立代次，互不作废。 */
  const listSeqRef = useRef(0);
  const moreSeqRef = useRef(0);
  const countsSeqRef = useRef(0);
  /** 势力成员请求代次；详情同类条目请求代次。 */
  const factionSeqRef = useRef(0);
  const siblingSeqRef = useRef(0);
  const detailRef = useRef<HTMLDivElement>(null);

  // 切换设定或新建时回到表单顶部，避免继承上一条的滚动位置。
  useEffect(() => {
    detailRef.current?.scrollTo?.({ top: 0 });
  }, [selectedId, creating]);

  const loadEntries = useCallback(async () => {
    const token = ++listSeqRef.current;
    // 首屏/筛选刷新作废旧分页在途响应，并复位分页忙碌态与分页错误，避免旧 finally
    // 把 `loadingMore` 锁死、或旧分页响应追加进新筛选列表。
    moreSeqRef.current += 1;
    setLoadingMore(false);
    setMoreError(null);
    setLoading(true);
    try {
      // kind 入口语境只看锁定的一类；类型下拉在此语境下隐藏，筛选口径固定为入口类型。
      const effectiveKind: KindFilter = fixedKind ?? kindFilter;
      const result = await novelWorldviewList(
        projectId,
        effectiveKind === "all" ? null : effectiveKind,
        search.trim() || null,
        { limit: PAGE_LIMIT, offset: 0, includeKindCounts: false },
      );
      if (token !== listSeqRef.current) return;
      const rows = result.entries ?? [];
      setEntries(rows);
      // 侧栏计数用后端过滤后总数 `filteredTotal`；缺失/失败不回退成当前页条数，不显示 0。
      setFilteredTotal(typeof result.filteredTotal === "number" ? result.filteredTotal : null);
      setEntriesTruncated(Boolean(result.truncated));
      // 下一页 offset 按服务端窗口推进：响应 offset + 本页条数，不假设固定 200。
      setOffset(result.offset + rows.length);
      setLoadError(null);
    } catch (error) {
      if (token !== listSeqRef.current) return;
      setFilteredTotal(null);
      setLoadError(errorText(error));
    } finally {
      if (token === listSeqRef.current) setLoading(false);
    }
  }, [projectId, kindFilter, search, fixedKind]);

  /**
   * 追加下一页：不清空已有条目；独立代次 `moreSeqRef`，首屏刷新/切筛选/切项目时作废。
   * 首屏加载中禁止翻页（按钮禁用 + guard 双保险）；旧分页响应代次不匹配一律丢弃。
   */
  const loadMoreEntries = useCallback(async () => {
    if (loading || loadingMore || !entriesTruncated) return;
    const token = ++moreSeqRef.current;
    setLoadingMore(true);
    setMoreError(null);
    const effectiveKind: KindFilter = fixedKind ?? kindFilter;
    try {
      const result = await novelWorldviewList(
        projectId,
        effectiveKind === "all" ? null : effectiveKind,
        search.trim() || null,
        { limit: PAGE_LIMIT, offset, includeKindCounts: false },
      );
      if (token !== moreSeqRef.current) return;
      const rows = result.entries ?? [];
      setEntries((prev) => {
        const seen = new Set(prev.map((entry) => entry.id));
        return [...prev, ...rows.filter((entry) => !seen.has(entry.id))];
      });
      setFilteredTotal(typeof result.filteredTotal === "number" ? result.filteredTotal : null);
      setEntriesTruncated(Boolean(result.truncated));
      setOffset(result.offset + rows.length);
    } catch (error) {
      if (token !== moreSeqRef.current) return;
      // 分页失败：保留已加载列表与既有分母，仅展示分页重试入口，不清空、不当作新筛选结果。
      setMoreError(errorText(error));
    } finally {
      if (token === moreSeqRef.current) setLoadingMore(false);
    }
  }, [projectId, kindFilter, search, fixedKind, offset, loading, loadingMore, entriesTruncated]);

  /** 统计专用请求：limit=0 只取服务端 GROUP BY 聚合，不返回条目；与列表请求分开、各自代次。 */
  const loadCounts = useCallback(async () => {
    const token = ++countsSeqRef.current;
    try {
      // 顶部统计只看全量，不受左侧类型/关键词筛选影响。
      const result = await novelWorldviewList(projectId, null, null, {
        limit: 0,
        offset: 0,
        includeKindCounts: true,
      });
      if (token !== countsSeqRef.current) return;
      // 类别计数必须用服务端 SQL GROUP BY 结果 `kindCounts`，禁止前端遍历条目统计。
      if (result.kindCounts) {
        setKindCounts({
          location: result.kindCounts.location,
          faction: result.kindCounts.faction,
          event: result.kindCounts.event,
          item: result.kindCounts.item,
          ability: result.kindCounts.ability,
          custom: result.kindCounts.custom,
        });
      }
      setTotalAll(typeof result.kindCounts?.total === "number" ? result.kindCounts.total : null);
      setCountsError(null);
    } catch (error) {
      if (token !== countsSeqRef.current) return;
      // 统计失败不影响列表与编辑：保留旧值并把错误写进顶部说明，不显示成 0。
      setCountsError(errorText(error));
    }
  }, [projectId]);

  useEffect(() => {
    // 切项目先作废旧项目所有在途请求并清空旧状态，避免一帧显示上一个项目的数据。
    listSeqRef.current += 1;
    moreSeqRef.current += 1;
    countsSeqRef.current += 1;
    factionSeqRef.current += 1;
    siblingSeqRef.current += 1;
    setKindCounts(null);
    setTotalAll(null);
    setCountsError(null);
    setEntryRefs([]);
    setCharacters([]);
    setCharactersLoaded(false);
    setCharactersTotal(undefined);
    setCharactersTruncated(undefined);
    setDetailEntries([]);
    setDetailEntriesTotal(undefined);
    setDetailEntriesTruncated(undefined);
    setEntriesTruncated(false);
    setFilteredTotal(null);
    setOffset(0);
    setLoadingMore(false);
    setMoreError(null);
    setFactionError(null);
    setSiblingError(null);
    return () => {
      listSeqRef.current += 1;
      moreSeqRef.current += 1;
      countsSeqRef.current += 1;
      factionSeqRef.current += 1;
      siblingSeqRef.current += 1;
    };
  }, [projectId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  function selectEntry(entry: NovelWorldviewEntry) {
    setCreating(false);
    setEditing(false);
    setSelectedId(entry.id);
    setDraft(entryToDraft(entry));
    setBaseDraft(entryToDraft(entry));
    setSaveError(null);
    setDeleteArmed(false);
    setEntryRefs([]);
  }

  function resetDetail(openForCreate: boolean) {
    setSelectedId(null);
    setEditing(false);
    setCreating(openForCreate);
    setDraft(EMPTY_DRAFT);
    setBaseDraft(EMPTY_DRAFT);
    setSaveError(null);
    setDeleteArmed(false);
    setEntryRefs([]);
  }

  function startNew() {
    resetDetail(true);
  }

  // 选中条目先展示只读详情；点「编辑」才进表单。统一页与 kindContext 入口同一套口径，
  // 不再出现「选中即进表单」。
  const detailOpen = selectedId !== null && !creating && !editing;
  const editorOpen = creating || editing;

  const currentEntry = entries.find((entry) => entry.id === selectedId) ?? null;
  // 搜索筛选把当前条目过滤掉时，详情仍按草稿回显，不闪回空态。
  const detailEntry: NovelWorldviewEntry | null =
    currentEntry ??
    (selectedId
      ? {
          id: selectedId,
          projectId,
          kind: draft.kind,
          name: draft.name,
          description: draft.description,
          tags: draft.tags,
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
        }
      : null);

  const effectiveKind: KindFilter = fixedKind ?? kindFilter;

  /** 表单是否与进入编辑 / 新建时的基线不同：只用于模块级未保存离开保护。 */
  const worldviewDirty = editorOpen && !sameWorldviewDraft(draft, baseDraft);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    void loadEntries();
    void loadCounts();
  }, editorOpen || saving);

  function startEditing() {
    if (!detailEntry) return;
    // CLI 刷新后详情已更新，编辑基线也必须取当前条目，不能回到最初选中时的旧草稿。
    setDraft(entryToDraft(detailEntry));
    setBaseDraft(entryToDraft(detailEntry));
    setEditing(true);
  }

  /**
   * 用户明确放弃未保存修改：新建直接关闭编辑态；编辑恢复基线草稿并回到只读详情。
   * 由 `useModuleGuard` 在模块/项目切换确认后调用。
   */
  function discardWorldviewEdits() {
    setDraft(baseDraft);
    setSaveError(null);
    setDeleteArmed(false);
    if (creating) {
      resetDetail(false);
      return;
    }
    setEditing(false);
  }

  useModuleGuard({
    id: `novel-worldview:${projectId}`,
    label: `${ctxNoun}条目编辑`,
    dirty: worldviewDirty,
    discard: discardWorldviewEdits,
  });

  /**
   * 势力成员：仅 faction 详情按 `faction = entry.name.trim()` 精确过滤单独请求；
   * 其它 kind（location/item/ability/event/custom）不发人物请求。独立代次：切项目、
   * 切条目、改筛选都作废旧请求，旧响应不得回写。失败降级为「暂未提供」，不显示 0 人。
   */
  useEffect(() => {
    factionSeqRef.current += 1;
    setCharacters([]);
    setCharactersLoaded(false);
    setCharactersTotal(undefined);
    setCharactersTruncated(undefined);
    setFactionError(null);
    if (!detailOpen || !detailEntry || detailEntry.kind !== "faction") return;
    const factionName = detailEntry.name.trim();
    if (!factionName) return;
    const token = ++factionSeqRef.current;
    let cancelled = false;
    void (async () => {
      try {
        const result = await novelCharacterList(projectId, null, {
          faction: factionName,
          limit: PAGE_LIMIT,
          offset: 0,
        });
        if (cancelled || token !== factionSeqRef.current) return;
        setCharacters(result.characters ?? []);
        setCharactersTotal(typeof result.total === "number" ? result.total : undefined);
        setCharactersTruncated(Boolean(result.truncated));
        setCharactersLoaded(true);
        setFactionError(null);
      } catch (error) {
        if (cancelled || token !== factionSeqRef.current) return;
        setCharacters([]);
        setCharactersLoaded(false);
        setCharactersTotal(undefined);
        setCharactersTruncated(undefined);
        setFactionError(errorText(error));
      }
    })();
    return () => {
      cancelled = true;
      factionSeqRef.current += 1;
    };
  }, [projectId, detailOpen, detailEntry?.id, detailEntry?.kind, detailEntry?.name, detailReloadKey]);

  /**
   * 详情「同类条目」窗口：按当前 `entry.kind` 单独请求（limit 200），`filteredTotal` /
   * `truncated` 映射为 `entriesTotal / entriesTruncated`。独立代次，旧响应丢弃；
   * 失败清空窗口且不提供全量口径，视图按「暂未提供」降级，不把窗口长度当全量。
   */
  useEffect(() => {
    siblingSeqRef.current += 1;
    setDetailEntries([]);
    setDetailEntriesTotal(undefined);
    setDetailEntriesTruncated(undefined);
    setSiblingError(null);
    if (!detailOpen || !detailEntry) return;
    const token = ++siblingSeqRef.current;
    let cancelled = false;
    void (async () => {
      try {
        const result = await novelWorldviewList(projectId, detailEntry.kind, null, {
          limit: PAGE_LIMIT,
          offset: 0,
          includeKindCounts: false,
        });
        if (cancelled || token !== siblingSeqRef.current) return;
        setDetailEntries(result.entries ?? []);
        setDetailEntriesTotal(
          typeof result.filteredTotal === "number" ? result.filteredTotal : undefined,
        );
        setDetailEntriesTruncated(Boolean(result.truncated));
        setSiblingError(null);
      } catch (error) {
        if (cancelled || token !== siblingSeqRef.current) return;
        setDetailEntries([]);
        setDetailEntriesTotal(undefined);
        setDetailEntriesTruncated(undefined);
        setSiblingError(errorText(error));
      }
    })();
    return () => {
      cancelled = true;
      siblingSeqRef.current += 1;
    };
  }, [projectId, detailOpen, detailEntry?.id, detailEntry?.kind, detailReloadKey]);

  /**
   * 详情入参：统一页与 kindContext 入口共用同一份组装逻辑。只透传真实数据，
   * 人物快照未就绪时以 `false` 交给视图自行降级为「暂未提供」；
   * `charactersTotal / charactersTruncated` 来自势力过滤后的人物响应，
   * `entriesTotal / entriesTruncated` 来自同类条目窗口响应；缺失 = 未提供。
   * 人物关系本轮不加载：固定传空数组与 `relationsLoaded=false`，视图不得据此显示 0 条。
   */
  const detailProps: SettingDetailProps | null =
    detailOpen && detailEntry
      ? {
          entry: detailEntry,
          entries: detailEntries,
          entriesTotal: detailEntriesTotal,
          entriesTruncated: detailEntriesTruncated,
          characters,
          charactersLoaded,
          charactersTotal,
          charactersTruncated,
          relations: [],
          relationsLoaded: false,
          refs: entryRefs,
          onRefsChange: setEntryRefs,
          projectId,
          archived,
          onNotice,
          onEdit: startEditing,
        }
      : null;

  /** 地点只读详情：与其余 kind 共用 EntityDetailLayout 骨架，只保留地点专属区块。 */
  function renderLocationSkeleton() {
    if (!detailEntry) return null;
    const name = detailEntry.name.trim() || "未命名地点";
    const description = detailEntry.description.trim();
    const tags = detailEntry.tags.filter((tag) => tag.trim() !== "");
    return (
      <EntityDetailLayout
        main={
          <>
            <EntityDetailHeader
              kind={detailEntry.kind}
              icon={<MapPin size={26} />}
              name={name}
              kindLabel={WORLDVIEW_KIND_LABELS[detailEntry.kind]}
              archived={archived}
              editLabel="编辑"
              onEdit={startEditing}
              meta={
                <>
                  <EntityMetaItem icon={<MapPin size={12} aria-hidden="true" />}>
                    类型：{WORLDVIEW_KIND_LABELS[detailEntry.kind]}
                  </EntityMetaItem>
                  <EntityMetaItem icon={<BookOpen size={12} aria-hidden="true" />}>
                    关联 {entryRefs.length} 章
                  </EntityMetaItem>
                </>
              }
            />

            <EntityDetailCard title="地点简介" ariaLabel="地点简介">
              {description ? (
                <p className="novel-entity-desc">{description}</p>
              ) : (
                <p className="novel-entity-placeholder">暂未提供简介</p>
              )}
              <div className="novel-entity-tags">
                {tags.length > 0 ? (
                  tags.map((tag) => (
                    <span key={tag} className="novel-chip novel-chip-sm">
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="novel-entity-placeholder">暂未设置标签</span>
                )}
              </div>
            </EntityDetailCard>

            {/* 地点专属：层级 / 上级地点 / 关联人物本地无字段，显式占位。 */}
            <EntityDetailCard title="层级与上级地点" ariaLabel="层级与上级地点">
              <EntityFieldList>
                <EntityField label="层级" placeholder />
                <EntityField label="上级地点" placeholder />
                <EntityField label="关联人物" placeholder />
              </EntityFieldList>
            </EntityDetailCard>

            {/* 基础信息只列数据模型真实存在的字段：kind / name / tags + 真实章节引用。 */}
            <EntityDetailCard title="基础信息" ariaLabel="基础信息">
              <EntityFieldList>
                <EntityField label="正式名称">{name}</EntityField>
                <EntityField label="类型">
                  {WORLDVIEW_KIND_LABELS[detailEntry.kind]}
                </EntityField>
                <EntityField label="标签">
                  {detailEntry.tags.length > 0 ? `${detailEntry.tags.length} 个` : "未设置"}
                </EntityField>
                <EntityField label="关联章节">{`${entryRefs.length} 章`}</EntityField>
              </EntityFieldList>
            </EntityDetailCard>
          </>
        }
        rail={
          <>
            {/* 同类地点：来自已加载的同类条目窗口，按真实条目名切换，不编造关系节点。 */}
            <EntityDetailCard
              title="同类地点"
              ariaLabel="同类地点"
              hint={
                detailEntries.length > 0
                  ? `已加载 ${detailEntries.length}${
                      typeof detailEntriesTotal === "number" ? ` / 共 ${detailEntriesTotal}` : ""
                    } 条`
                  : "暂未提供"
              }
            >
              {detailEntries.filter((item) => item.id !== detailEntry.id).length > 0 ? (
                <ul className="novel-loc-siblings">
                  {detailEntries
                    .filter((item) => item.id !== detailEntry.id)
                    .slice(0, 6)
                    .map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="novel-loc-sibling"
                          onClick={() => selectEntry(item)}
                        >
                          {item.name}
                        </button>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="novel-entity-placeholder">
                  {detailEntriesTruncated === true
                    ? "同类条目仍有未加载部分，可先在左侧搜索地点名称。"
                    : "暂无其它同类地点。"}
                </p>
              )}
            </EntityDetailCard>

            <RefSection
              projectId={projectId}
              entityType="worldview"
              entityId={selectedId}
              disabled={archived}
              onNotice={onNotice}
              title="关联章节"
              onRefsChange={setEntryRefs}
            />
          </>
        }
      />
    );
  }

  /** custom 通用只读块：名称/类型/标签/描述 + 章节引用，另提供编辑入口。 */
  function renderCustomDetail() {
    if (!detailEntry) return null;
    const name = detailEntry.name.trim() || "未命名设定";
    const description = detailEntry.description.trim();
    const tags = detailEntry.tags.filter((tag) => tag.trim() !== "");
    return (
      <EntityDetailLayout
        main={
          <>
            <EntityDetailHeader
              kind={detailEntry.kind}
              icon={<Box size={26} />}
              name={name}
              kindLabel={WORLDVIEW_KIND_LABELS[detailEntry.kind]}
              archived={archived}
              editLabel="编辑"
              onEdit={startEditing}
              meta={
                <>
                  <EntityMetaItem>
                    类型：{WORLDVIEW_KIND_LABELS[detailEntry.kind]}
                  </EntityMetaItem>
                  <EntityMetaItem icon={<BookOpen size={12} aria-hidden="true" />}>
                    关联 {entryRefs.length} 章
                  </EntityMetaItem>
                </>
              }
            />

            <EntityDetailCard title="设定简介" ariaLabel="设定简介">
              {description ? (
                <p className="novel-entity-desc">{description}</p>
              ) : (
                <p className="novel-entity-placeholder">暂未提供简介</p>
              )}
              <div className="novel-entity-tags">
                {tags.length > 0 ? (
                  tags.map((tag) => (
                    <span key={tag} className="novel-chip novel-chip-sm">
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="novel-entity-placeholder">暂未设置标签</span>
                )}
              </div>
            </EntityDetailCard>

            <EntityDetailCard title="基础信息" ariaLabel="基础信息">
              <EntityFieldList>
                <EntityField label="正式名称">{name}</EntityField>
                <EntityField label="类型">
                  {WORLDVIEW_KIND_LABELS[detailEntry.kind]}
                </EntityField>
                <EntityField label="标签">
                  {tags.length > 0 ? `${tags.length} 个` : "未设置"}
                </EntityField>
                <EntityField label="关联章节">{`${entryRefs.length} 章`}</EntityField>
              </EntityFieldList>
            </EntityDetailCard>
          </>
        }
        rail={
          <RefSection
            projectId={projectId}
            entityType="worldview"
            entityId={selectedId}
            disabled={archived}
            onNotice={onNotice}
            title="关联章节"
            onRefsChange={setEntryRefs}
          />
        }
      />
    );
  }

  /**
   * 共用分派：按 `entry.kind` 路由到对应只读详情。统一页（无 kindContext）与旧
   * kindContext / locationContext 入口走同一份映射，避免两套分派逻辑分叉。
   */
  function renderDetailBody() {
    if (!detailProps || !detailEntry) return null;
    switch (detailEntry.kind) {
      case "faction":
        return <FactionDetailView {...detailProps} />;
      case "item":
        return <ItemDetailView {...detailProps} />;
      case "ability":
        return <AbilityDetailView {...detailProps} />;
      case "event":
        return <EventDetailView {...detailProps} />;
      case "location":
        return renderLocationSkeleton();
      case "custom":
        return renderCustomDetail();
      default:
        return null;
    }
  }

  // 列表五态：过滤（搜索或类型）生效时的空结果不能判定为「整个集合为空」。
  // 已有数据时保持列表可见（保存后刷新不闪回空态），失败提示由上方 LoadError 承担。
  const filtering = search.trim() !== "" || effectiveKind !== "all";
  const listState: "loading" | "error" | "empty" | "filtered" | "ready" =
    entries.length > 0
      ? "ready"
      : loading
        ? "loading"
        : loadError !== null
          ? "error"
          : filtering
            ? "filtered"
            : "empty";

  async function saveEntry() {
    if (archived || saving) return;
    if (!draft.name.trim()) {
      setSaveError(`${ctxNoun}名称不能为空`);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await novelWorldviewSave(projectId, draft, selectedId);
      onNotice("ok", selectedId ? `${ctxNoun}已更新` : `已新建${ctxNoun}「${result.entry.name}」`);
      await loadEntries();
      await loadCounts();
      selectEntry(result.entry);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存${ctxNoun}失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function removeEntry() {
    if (!selectedId || archived || saving) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setSaving(true);
    try {
      await novelWorldviewDelete(selectedId);
      onNotice("ok", `${ctxNoun}已删除`);
      resetDetail(false);
      await loadEntries();
      await loadCounts();
    } catch (error) {
      onNotice("error", `删除${ctxNoun}失败：${errorText(error)}`);
    } finally {
      setSaving(false);
      setDeleteArmed(false);
    }
  }

  // 详情区占位文案：只说明当前详情状态与下一步，不复制左侧集合空态 / 创建入口 / 错误 alert。
  const detailPlaceholderTitle =
    listState === "error"
      ? `${ctxNoun}详情`
      : listState === "loading"
        ? `正在加载${ctxNoun}…`
        : `选择一项${ctxNoun}查看详情`;
  const detailPlaceholderHint =
    listState === "error"
      ? `列表读取失败，${ctxNoun}详情暂时无法打开；在左侧重试后可在此查看。`
      : listState === "loading"
        ? "列表加载完成后，可从左侧选择条目查看简介、标签与关联章节。"
        : listState === "filtered"
          ? `当前筛选没有匹配条目；清空筛选后可从左侧选择查看${ctxNoun}。`
          : inKindContext
            ? `从左侧选择${ctxNoun}条目查看简介、标签与关联章节。`
            : "从左侧选择地点、势力或规则条目查看详情。";
  /** 初始未创建时的大空态图标：kind 语境用该类型图标，统一页用罗盘。 */
  const EmptyIcon = fixedKind ? KIND_STAT_ICONS[fixedKind] : Compass;

  return (
    <div className="novel-worldview-shell">
      {!inKindContext && (
      <div className="novel-wvo-filterbar">
        <span className="novel-wvo-filterbar-label">类型筛选</span>
        <div className="novel-wvo-stats" role="group" aria-label="世界观类型统计">
        <button
          type="button"
          className="novel-wvo-stat"
          data-active={kindFilter === "all" ? "true" : "false"}
          aria-pressed={kindFilter === "all"}
          aria-label="全部类型"
          onClick={() => setKindFilter("all")}
        >
          <span className="novel-wvo-stat-icon novel-row-kind-icon" data-kind="all" aria-hidden="true">
            <Globe2 size={16} />
          </span>
          <span className="novel-wvo-stat-name">全部类型</span>
          <span className="novel-wvo-stat-count">
            {totalAll ?? (countsError ? "暂未提供" : "…")}
          </span>
        </button>
        {WORLDVIEW_KINDS.map((kind) => {
          const Icon = KIND_STAT_ICONS[kind];
          return (
            <button
              key={kind}
              type="button"
              className="novel-wvo-stat"
              data-active={kindFilter === kind ? "true" : "false"}
              aria-pressed={kindFilter === kind}
              aria-label={WORLDVIEW_KIND_LABELS[kind]}
              onClick={() => setKindFilter(kind)}
            >
              <span className="novel-wvo-stat-icon novel-row-kind-icon" data-kind={kind} aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="novel-wvo-stat-name">{WORLDVIEW_KIND_LABELS[kind]}</span>
              <span className="novel-wvo-stat-count">
                {kindCounts?.[kind] ?? (countsError ? "暂未提供" : "…")}
              </span>
            </button>
          );
        })}
        </div>
      </div>
      )}
      {/* 统计是局部数据（06.1）：失败用 status 级提示，不升 alert、不影响列表与编辑；
          首次失败与刷新失败区分（有旧统计 = 更新失败并保留）。 */}
      {!inKindContext && countsError && (
        <div className="novel-world-counts-error" role="status" aria-live="polite">
          <span>
            {kindCounts
              ? "类型统计更新失败，正在显示上次统计"
              : "类型统计读取失败，暂未提供"}：{countsError}
          </span>
          <button type="button" className="novel-btn-ghost" onClick={() => void loadCounts()}>
            重试
          </button>
        </div>
      )}

      <div className="novel-split-root">
      <WorkspaceSplit
        id="novel-worldview"
        sidebarLabel={inKindContext ? `${ctxNoun}列表` : "世界观列表"}
        defaultWidth={280}
        minWidth={220}
        maxWidth={360}
        sidebar={
          <div className="novel-sidebar">
            <div className="novel-sidebar-head">
              <span className="novel-eyebrow">{ctxNoun}</span>
              <strong>{inKindContext ? `${ctxNoun}管理` : "世界观"}</strong>
              <span className="novel-count">
                {loadError
                  ? "暂未提供"
                  : filtering
                    ? `筛选 ${entries.length} / 共 ${filteredTotal ?? "暂未提供"} 条`
                    : `共 ${filteredTotal ?? "暂未提供"} 条`}
              </span>
            </div>
            <div className="novel-toolbar">
              <input
                type="search"
                className="novel-input novel-search"
                placeholder={`搜索${ctxNoun}（名称、关键词、标签…）`}
                aria-label={`搜索${ctxNoun}`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {listState !== "empty" && (
                <button
                  type="button"
                  className="novel-btn novel-new-btn"
                  disabled={archived}
                  onClick={startNew}
                >
                  {`新建${ctxNoun}`}
                </button>
              )}
            </div>
            {/* 类型筛选：紧凑单选下拉，替代会常驻横向滚动条的类型标签栏。地点语境固定只看地点。 */}
            {!inKindContext && (
            <div className="novel-type-filter">
              <Select
                value={kindFilter}
                options={KIND_FILTER_OPTIONS}
                onChange={(value) => setKindFilter(value)}
                ariaLabel="按类型筛选"
                size="sm"
                block
              />
            </div>
            )}

            {/* 06.1 状态表：无旧数据的首载失败 = alert + 重试；已有数据的后台刷新
                = 轻提示（status），旧列表保留、主功能不禁用。 */}
            {loadError && entries.length === 0 && (
              <LoadError message={loadError} onRetry={() => void loadEntries()} />
            )}
            {loading && entries.length > 0 && (
              <WorkspaceState
                kind="refreshing"
                density="inline"
                title={`正在更新${ctxNoun}列表…`}
                hint="已加载的条目保留；更新完成后自动替换。"
              />
            )}
            {loadError !== null && entries.length > 0 && (
              <WorkspaceState
                kind="stale-error"
                density="inline"
                title={`${ctxNoun}列表更新失败，正在显示上次读取的列表`}
                hint={loadError}
                action={
                  <button
                    type="button"
                    className="novel-btn-ghost"
                    onClick={() => void loadEntries()}
                  >
                    重试
                  </button>
                }
              />
            )}
            {listState === "loading" && (
              <WorkspaceState
                kind="loading"
                density="inline"
                title={`正在加载${ctxNoun}…`}
                hint="读取列表与总数。"
              />
            )}

            {listState === "ready" && (
            <ul className="novel-list">
          {entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className={`novel-list-row${entry.id === selectedId ? " is-active" : ""}`}
                onClick={() => selectEntry(entry)}
              >
                <span className="novel-row-kind-icon" data-kind={entry.kind} aria-hidden="true">
                  {(() => {
                    const Icon = KIND_STAT_ICONS[entry.kind];
                    return <Icon size={15} />;
                  })()}
                </span>
                <span className="novel-row-main">
                  <span className="novel-row-line">
                    <span className="novel-row-name">{entry.name}</span>
                  </span>
                  <span className="novel-row-meta">
                    {WORLDVIEW_KIND_LABELS[entry.kind]}
                    {entry.tags.length > 0 ? ` · ${entry.tags.join("、")}` : ""}
                  </span>
                  {entry.description.trim() && (
                    <span className="novel-wvo-row-excerpt">{entry.description.trim()}</span>
                  )}
                </span>
              </button>
            </li>
          ))}
            </ul>
            )}
            {listState === "ready" && moreError && (
              <div className="novel-world-counts-error" role="alert">
                <span>{moreError}</span>
                <button
                  type="button"
                  className="novel-btn-ghost"
                  disabled={loadingMore}
                  onClick={() => void loadMoreEntries()}
                >
                  加载更多失败，重试
                </button>
              </div>
            )}
            {listState === "ready" && entriesTruncated && !moreError && (
              <button
                type="button"
                className="novel-btn-ghost"
                disabled={loading || loadingMore}
                onClick={() => void loadMoreEntries()}
              >
                {loadingMore ? "加载中…" : "加载更多"}
              </button>
            )}
            {listState === "empty" && (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="列表为空"
                hint={`新建${ctxNoun}后会在这里按名称、关键词与标签检索。`}
              />
            )}
            {listState === "filtered" && (
              <WorkspaceState
                kind="no-results"
                title={inKindContext ? `没有匹配的${ctxNoun}` : "没有匹配的设定"}
                hint={
                  inKindContext
                    ? `换个关键词；搜索会在${ctxNoun}名称、关键词与标签中匹配。`
                    : "换个关键词或切换类型；搜索与类型筛选会同时生效。"
                }
                action={
                  <button
                    type="button"
                    className="novel-btn-ghost"
                    onClick={() => {
                      setSearch("");
                      setKindFilter("all");
                    }}
                  >
                    清空筛选
                  </button>
                }
              />
            )}
          </div>
        }
      >
        <div className="novel-detail novel-wvo-detail" ref={detailRef}>
        {archived && <ArchivedBanner />}

        {/*
          右侧只负责「当前条目详情」状态：集合为空 / 筛选无结果 / 列表失败
          统一由左侧表达；初始未创建时给一次完整创建引导，其余情况只说明详情用途，
          不复制左侧错误 alert，也不重复创建入口。
        */}
        {!editorOpen && !detailOpen && listState === "empty" && (
          <EmptyState
            className="novel-wvo-empty-create"
            size="lg"
            icon={<EmptyIcon size={28} />}
            title={inKindContext ? `还没有${ctxNoun}` : "还没有世界观设定"}
            hint={
              inKindContext
                ? `创建第一条${ctxNoun}，填写名称与描述；保存后可关联章节。`
                : "创建第一条设定，集中记录地点、势力、事件、物品与规则；保存后可关联章节。"
            }
            action={
              <button
                type="button"
                className="novel-btn"
                disabled={archived}
                onClick={startNew}
              >
                {`新建${ctxNoun}`}
              </button>
            }
          />
        )}

        {!editorOpen && !detailOpen && listState !== "empty" && (
          <WorkspaceState
            kind="no-selection"
            className="novel-wvo-detail-placeholder"
            icon={<Compass size={18} />}
            title={detailPlaceholderTitle}
            hint={detailPlaceholderHint}
          />
        )}

        {/* 详情附加数据（势力成员 / 同类条目窗口）失败：局部 stale-error + 重试，
            不清空详情主体，也不升级为整页错误态。 */}
        {detailOpen && (factionError || siblingError) && (
          <WorkspaceState
            kind="stale-error"
            density="inline"
            title="详情附加数据读取失败，已显示可核对内容"
            hint={factionError ?? siblingError ?? undefined}
            action={
              <button
                type="button"
                className="novel-btn-ghost"
                onClick={() => setDetailReloadKey((key) => key + 1)}
              >
                重试
              </button>
            }
          />
        )}

        {/* 统一页与 kindContext 入口共用同一套 kind → 只读详情分派。 */}
        {renderDetailBody()}

        {editorOpen && (
          <>
            <div className="novel-detail-head">
              <div className="novel-detail-identity">
                <span className="novel-avatar-xl" data-kind={draft.kind} aria-hidden="true">
                  {(() => {
                    const Icon = KIND_STAT_ICONS[draft.kind];
                    return <Icon size={20} />;
                  })()}
                </span>
                <div className="novel-detail-title-group">
                  <span className="novel-eyebrow">
                    {creating
                      ? inKindContext
                        ? `新建${ctxNoun}`
                        : "新建设定"
                      : inKindContext
                        ? `${ctxNoun}条目`
                        : "设定条目"}
                  </span>
                  <strong className="novel-detail-title">
                    {draft.name.trim() || (inKindContext ? `未命名${ctxNoun}` : "未命名设定")}
                  </strong>
                  <span className="novel-detail-chips">
                    <span className="novel-chip">{WORLDVIEW_KIND_LABELS[draft.kind]}</span>
                    {draft.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="novel-chip novel-chip-sm">{tag}</span>
                    ))}
                    {selectedId && (
                      <span className="novel-chip novel-chip-sm">关联 {entryRefs.length} 章</span>
                    )}
                  </span>
                </div>
              </div>
            </div>
            <div className="novel-form">
              <FormSection
                title={inKindContext ? `${ctxNoun}内容` : "设定内容"}
                description="类型与名称用于筛选与检索；描述区按写作需要自由组织。"
              >
                <div className="novel-field-grid">
                  <Field label="类型">
                    <Select
                      value={draft.kind}
                      options={KIND_OPTIONS}
                      onChange={(value) => setDraft({ ...draft, kind: value })}
                      ariaLabel="设定类型"
                      disabled={archived || saving || inKindContext}
                    />
                  </Field>
                  <Field label="名称" htmlFor="novel-world-name">
                    <input
                      id="novel-world-name"
                      type="text"
                      className="novel-input"
                      disabled={archived || saving}
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </Field>
                  <div className="novel-field-span">
                    <Field label="标签">
                      <TagEditor
                        tags={draft.tags}
                        disabled={archived || saving}
                        onChange={(tags) => setDraft({ ...draft, tags })}
                      />
                    </Field>
                  </div>
                </div>
                <Field label="描述" htmlFor="novel-world-desc">
                  <textarea
                    id="novel-world-desc"
                    className="novel-textarea novel-textarea-lg"
                    disabled={archived || saving}
                    rows={8}
                    value={draft.description}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </Field>
              </FormSection>

              {saveError && (
                <p className="novel-inline-error" role="alert">
                  {saveError}
                </p>
              )}

              <div className="novel-form-actions">
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived || saving}
                  onClick={() => void saveEntry()}
                >
                  {saving ? "保存中…" : `保存${ctxNoun}`}
                </button>
                <button
                  type="button"
                  className={`novel-btn-ghost${deleteArmed ? " is-danger" : ""}`}
                  disabled={archived || saving || !selectedId}
                  onClick={() => void removeEntry()}
                >
                  {deleteArmed ? "再次点击确认删除" : `删除${ctxNoun}`}
                </button>
              </div>
            </div>

            {selectedId && (
              <RefSection
                projectId={projectId}
                entityType="worldview"
                entityId={selectedId}
                disabled={archived}
                onNotice={onNotice}
                title="关联章节"
                onRefsChange={setEntryRefs}
              />
            )}
          </>
        )}
        </div>
      </WorkspaceSplit>
      </div>
    </div>
  );
}

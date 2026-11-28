//! 本章资料面板（2026-11-23）：以章节为中心管理人物、地点与其他世界观引用。
//!
//! ## 边界
//! - 人物身份、外貌、背景等档案仍由全局人物档案（v59 `novel_characters`）管理；
//!   本面板只写 `novel_entity_refs` 的「这条关联」：出现类型、章节内顺序、章节专属备注。
//! - 地点与其他设定来自 `novel_worldview_entries`，不为章节重复创建地点档案。
//! - 解绑只删除引用行；人物/地点/章节本身保留（后端事务保证）。
//!
//! ## 异步纪律（第三轮重写：页面作用域）
//!
//! 面板的每次渲染都先解析出一个**作用域** `{ projectId, chapterId, version }`：
//! `version` 只在 projectId 或 chapterId 真正变化时 +1。所有状态都按作用域键存放，
//! 因此即便某个回调没被拦截，也不可能把旧章节的数据写进新章节：
//!
//! 1. 可见数据必须满足 `data.key === currentScope.key`——切章节后、effect 执行前的那一帧
//!    也不会闪出旧章节的人名（旧数据的 key 不匹配，直接视为「加载中」）；
//! 2. 每条请求链各有独立序号（`refsSeqRef` / `catalogSeqRef`），响应必须同时通过
//!    「序号未过期」和 `isCurrentScope(target)` 两道校验；
//! 3. `chapterId` 为空时**也**递增序号：让仍在飞的旧章节请求立即失效；
//! 4. 写操作（添加/修改/解绑/重排）在开始时记录作用域，写入用开始时的章节 ID，
//!    完成后只有在作用域未变时才刷新界面与清理表单；旧作用域的 finally 不会释放
//!    新章节的写锁；
//! 5. 计数只按「当前作用域已成功加载的引用」计算，切换章节立即归零；
//! 6. 加载失败显示错误 + 重试，刷新失败保留最后一次有效数据，绝不把失败渲染成空列表；
//! 7. 重排一次提交整个分组顺序（`novel_entity_ref_reorder` 单事务），不再用两次
//!    `update` 模拟交换；
//! 8. 写锁放在模块级协调器 `chapterRefOps`（`projectId + chapterId` 分桶），
//!    不随组件卸载消失：切模块/切章节再回来时，仍在途的写操作依然可见且不可重复提交；
//! 9. 候选改**服务端搜索**（`novelCharacterList` / `novelWorldviewList` 的 query），
//!    不再把整本书的人物与世界观（原上限 200 条）加载到正文组件。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Plus, Trash2 } from "lucide-react";

import { LoadError, errorText } from "./shared";
import {
  acquireChapterRefOp,
  listChapterRefOps,
  releaseChapterRefOp,
  subscribeChapterRefOps,
} from "./chapterRefOps";
import {
  novelCharacterList,
  novelEntityRefAdd,
  novelEntityRefDelete,
  novelEntityRefList,
  novelEntityRefReorder,
  novelEntityRefUpdate,
  novelWorldviewList,
} from "./ipc";
import {
  APPEARANCE_TYPE_LABELS,
  APPEARANCE_TYPE_ORDER,
  EMPTY_CHAPTER_REF_COUNTS,
  WORLDVIEW_KIND_LABELS,
  type AppearanceType,
  type ChapterRefCounts,
  type NovelCharacter,
  type NovelEntityRef,
  type NovelWorldviewEntry,
  type WorldviewKind,
} from "./types";
import { Select, type SelectOption } from "../../../components/ui";
import type { CreativeNoticeKind } from "../types";

/** 「其他世界观引用」覆盖的类型（地点单独成组）。 */
const OTHER_KINDS: WorldviewKind[] = ["faction", "event", "item", "ability", "custom"];
/** 界面候选列表一次最多展示多少条：超过时提示继续输入关键词。 */
const CANDIDATE_LIMIT = 8;
/** 服务端单页条数：一次只取一页，超过即提示继续输入关键词，不把全量目录铺开。 */
const CANDIDATE_PAGE_LIMIT = 50;

const APPEARANCE_OPTIONS: SelectOption<AppearanceType>[] = APPEARANCE_TYPE_ORDER.map(
  (value) => ({ value, label: APPEARANCE_TYPE_LABELS[value] }),
);

const OTHER_KIND_OPTIONS: SelectOption<WorldviewKind>[] = OTHER_KINDS.map((value) => ({
  value,
  label: WORLDVIEW_KIND_LABELS[value],
}));

/** 稳定的空数组：避免每次渲染都生成新引用，把计数 effect 打成死循环。 */
const EMPTY_REFS: NovelEntityRef[] = [];
const EMPTY_CHARACTERS: NovelCharacter[] = [];
const EMPTY_WORLDVIEW: NovelWorldviewEntry[] = [];
const EMPTY_DRAFTS: Record<string, string> = {};

type LoadStatus = "idle" | "loading" | "ready" | "error";

/**
 * 页面作用域：`key = projectId + chapterId` 的唯一标识 + 单调递增版本号。
 *
 * 用版本号而不只是字符串比较，是为了给在途请求一个「代」的概念：
 * A 章 → B 章 → 再回到 A 章时 key 相同，但属于不同代，旧代的结果必须作废。
 */
interface PanelScope {
  key: string;
  projectId: string;
  chapterId: string | null;
  version: number;
}

function scopeKeyOf(projectId: string, chapterId: string | null): string {
  return `${projectId}\u0001${chapterId ?? ""}`;
}

interface ScopedRefs {
  key: string;
  refs: NovelEntityRef[];
  status: LoadStatus;
  error: string | null;
}

interface ScopedNotes {
  key: string;
  drafts: Record<string, string>;
}

/**
 * 一组服务端候选搜索的状态。
 *
 * `key` 是发起搜索时的面板作用域：切章节或切项目后，旧响应即便通过序号校验，
 * key 也对不上，界面不会写回旧结果。
 */
interface CandidateSearch<T> {
  key: string;
  query: string;
  status: "idle" | "loading" | "ready" | "error";
  items: T[];
  /** 服务端过滤后的匹配总数（人物 `total`，世界观 `filteredTotal`）。 */
  total: number;
  /** 服务端仍有未返回的匹配：提示继续输入关键词，而不是假装这是全部匹配。 */
  truncated: boolean;
  error: string | null;
}

function emptySearch<T>(key = "", items: T[] = []): CandidateSearch<T> {
  return { key, query: "", status: "idle", items, total: 0, truncated: false, error: null };
}

/** 服务端搜索防抖：连续输入只发最后一次，避免每个按键都打一次 IPC。 */
const SEARCH_DEBOUNCE_MS = 300;

/** 添加表单与展开状态：按作用域存放，切章节后自然回到默认空表单。 */
interface ScopedForm {
  key: string;
  charSearch: string;
  charAppearance: AppearanceType;
  charNote: string;
  charAddOpen: boolean;
  locationSearch: string;
  locationNote: string;
  locationAddOpen: boolean;
  otherKind: WorldviewKind;
  otherSearch: string;
  otherNote: string;
  otherOpen: boolean;
  otherAddOpen: boolean;
  /** 当前展开「出现类型 + 本章备注」的引用 ID。 */
  openNoteId: string | null;
}

function defaultForm(key: string): ScopedForm {
  return {
    key,
    charSearch: "",
    charAppearance: "on_stage",
    charNote: "",
    charAddOpen: false,
    locationSearch: "",
    locationNote: "",
    locationAddOpen: false,
    otherKind: "faction",
    otherSearch: "",
    otherNote: "",
    otherOpen: false,
    otherAddOpen: false,
    openNoteId: null,
  };
}

/** 与服务端 `ORDER BY r.entity_type, r.sort_order, r.created_at, r.id` 对齐。 */
function sortRefs(rows: NovelEntityRef[]): NovelEntityRef[] {
  return [...rows].sort((a, b) => {
    if (a.entityType !== b.entityType) return a.entityType < b.entityType ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function truncate(text: string, max = 40): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export interface ChapterContextPanelProps {
  projectId: string;
  chapterId: string | null;
  /** 当前章节显示名（`卷名 / 章名`），用于面板标题与跨章节反馈。 */
  chapterLabel: string;
  archived: boolean;
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 把本章资料计数回传给正文头部（人物 / 地点）。 */
  onCountsChange?: (counts: ChapterRefCounts) => void;
}

export function ChapterContextPanel({
  projectId,
  chapterId,
  chapterLabel,
  archived,
  onNotice,
  onCountsChange,
}: ChapterContextPanelProps) {
  /**
   * 渲染期推进作用域：effect 还没跑，异步回调已经能判断自己是否过期。
   * 同一个 key 内 `scopeRef.current` 保持同一对象引用，可以安全当 memo 依赖。
   */
  const scopeRef = useRef<PanelScope>({
    key: scopeKeyOf(projectId, chapterId),
    projectId,
    chapterId,
    version: 0,
  });
  const nextKey = scopeKeyOf(projectId, chapterId);
  if (scopeRef.current.key !== nextKey) {
    scopeRef.current = {
      key: nextKey,
      projectId,
      chapterId,
      version: scopeRef.current.version + 1,
    };
  }
  const scope = scopeRef.current;

  const [refsState, setRefsState] = useState<ScopedRefs>({
    key: "",
    refs: EMPTY_REFS,
    status: "idle",
    error: null,
  });
  const [charSearchState, setCharSearchState] = useState<CandidateSearch<NovelCharacter>>(
    emptySearch("", EMPTY_CHARACTERS),
  );
  const [locationSearchState, setLocationSearchState] = useState<
    CandidateSearch<NovelWorldviewEntry>
  >(emptySearch("", EMPTY_WORLDVIEW));
  const [otherSearchState, setOtherSearchState] = useState<CandidateSearch<NovelWorldviewEntry>>(
    emptySearch("", EMPTY_WORLDVIEW),
  );
  const [notesState, setNotesState] = useState<ScopedNotes>({ key: "", drafts: {} });
  const [formState, setFormState] = useState<ScopedForm>(() => defaultForm(scope.key));

  const mountedRef = useRef(true);
  const refsSeqRef = useRef(0);
  const charSeqRef = useRef(0);
  const locationSeqRef = useRef(0);
  const otherSeqRef = useRef(0);
  const onCountsRef = useRef(onCountsChange);
  onCountsRef.current = onCountsChange;

  /**
   * 写锁来自模块级协调器：不再存在组件里，因此卸载后重新挂载仍能读到同一章节的在途写操作。
   * 快照按 key 缓存，配置正确的项目/章节变化后立刻返回新桶。
   */
  const activeOps = useSyncExternalStore(
    subscribeChapterRefOps,
    () => listChapterRefOps(scope.projectId, scope.chapterId),
    () => listChapterRefOps(scope.projectId, scope.chapterId),
  );

  /** 当前页面是否仍是 `target`：异步响应必须过这一关。 */
  const isCurrentScope = useCallback((target: PanelScope) => {
    const current = scopeRef.current;
    return current.version === target.version && current.key === target.key;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 卸载即作废全部请求链：在途结果不得再触发任何状态更新。
      // 注意：这里**不释放**写锁——已提交的写请求仍在后端执行，锁必须等到 Promise 真正结束。
      refsSeqRef.current += 1;
      charSeqRef.current += 1;
      locationSeqRef.current += 1;
      otherSeqRef.current += 1;
    };
  }, []);


  const loadRefs = useCallback(
    async (target: PanelScope, mode: "reset" | "refresh") => {
      // 每次调用都先生成新序号：目标章节为空时也要让更早的请求失效。
      const token = ++refsSeqRef.current;
      const hasChapter = Boolean(target.chapterId);
      const pending = (prev: ScopedRefs): ScopedRefs =>
        prev.key === target.key
          ? {
              ...prev,
              // 已有有效数据时保持 ready（刷新期间不清空、不闪空列表）。
              status: prev.status === "ready" ? "ready" : hasChapter ? "loading" : "ready",
              error: null,
            }
          : {
              key: target.key,
              refs: EMPTY_REFS,
              status: hasChapter ? "loading" : "ready",
              error: null,
            };

      if (mode === "reset") {
        // 切章节必须立刻清空：旧章节的引用绝不能出现在新章节里。
        setRefsState({
          key: target.key,
          refs: EMPTY_REFS,
          status: hasChapter ? "loading" : "ready",
          error: null,
        });
        setNotesState((prev) => (prev.key === target.key ? prev : { key: target.key, drafts: {} }));
      } else {
        setRefsState(pending);
      }
      if (!hasChapter) return;

      try {
        const result = await novelEntityRefList(target.projectId, null, null, target.chapterId);
        if (!mountedRef.current || token !== refsSeqRef.current || !isCurrentScope(target)) {
          return;
        }
        setRefsState({
          key: target.key,
          refs: result.refs ?? [],
          status: "ready",
          error: null,
        });
      } catch (error) {
        if (!mountedRef.current || token !== refsSeqRef.current || !isCurrentScope(target)) {
          return;
        }
        const message = errorText(error);
        setRefsState((prev) =>
          // 刷新失败保留最后一次有效数据（用户可见内容不能因为一次读失败而消失）。
          prev.key === target.key && prev.status === "ready"
            ? { ...prev, error: message }
            : { key: target.key, refs: EMPTY_REFS, status: "error", error: message },
        );
      }
    },
    [isCurrentScope],
  );

  // ── 可见状态全部按作用域门禁 ───────────────────────────────────────
  const refsReady = refsState.key === scope.key && refsState.status === "ready";
  const refs = refsReady ? refsState.refs : EMPTY_REFS;
  const refsError = refsState.key === scope.key ? refsState.error : null;
  const refsFailed = refsState.key === scope.key && refsState.status === "error";
  const refsLoading = scope.chapterId
    ? refsState.key !== scope.key || refsState.status === "loading"
    : false;

  const form = formState.key === scope.key ? formState : defaultForm(scope.key);
  const noteDrafts = notesState.key === scope.key ? notesState.drafts : EMPTY_DRAFTS;
  /** 当前章节仍在途的写操作 ID（来自模块级协调器，跨卸载保留）。 */
  const busy = activeOps.length > 0;
  const writable = !archived && Boolean(scope.chapterId) && !refsFailed;

  /**
   * 服务端候选搜索：三组各自独立序号，响应必须同时通过「序号未过期」与「作用域未变」。
   *
   * 空关键词不发请求：长篇小说的人物/世界观可以上千条，正文组件不需要全量目录，
   * 只在用户输入后再按关键词过滤。
   */
  const searchCharacters = useCallback(
    async (target: PanelScope, keyword: string) => {
      const token = ++charSeqRef.current;
      setCharSearchState((prev) =>
        prev.key === target.key && prev.query === keyword
          ? { ...prev, status: "loading", error: null }
          : { ...emptySearch(target.key, EMPTY_CHARACTERS), query: keyword, status: "loading" },
      );
      try {
        const result = await novelCharacterList(target.projectId, keyword, {
          limit: CANDIDATE_PAGE_LIMIT,
        });
        if (!mountedRef.current || token !== charSeqRef.current || !isCurrentScope(target)) {
          return;
        }
        const rows = result.characters ?? [];
        const total = result.total ?? rows.length;
        setCharSearchState({
          key: target.key,
          query: keyword,
          status: "ready",
          items: rows,
          total,
          truncated: rows.length >= CANDIDATE_PAGE_LIMIT || result.truncated || total > rows.length,
          error: null,
        });
      } catch (error) {
        if (!mountedRef.current || token !== charSeqRef.current || !isCurrentScope(target)) {
          return;
        }
        setCharSearchState({
          key: target.key,
          query: keyword,
          status: "error",
          items: EMPTY_CHARACTERS,
          total: 0,
          truncated: false,
          error: errorText(error),
        });
      }
    },
    [isCurrentScope],
  );

  const searchWorldview = useCallback(
    async (
      target: PanelScope,
      kind: WorldviewKind | null,
      keyword: string,
      setState: (next: CandidateSearch<NovelWorldviewEntry>) => void,
      seqRef: { current: number },
    ) => {
      const token = ++seqRef.current;
      setState({ ...emptySearch(target.key, EMPTY_WORLDVIEW), query: keyword, status: "loading" });
      try {
        const result = await novelWorldviewList(target.projectId, kind ?? undefined, keyword, {
          limit: CANDIDATE_PAGE_LIMIT,
          includeKindCounts: false,
        });
        if (!mountedRef.current || token !== seqRef.current || !isCurrentScope(target)) {
          return;
        }
        const rows = result.entries ?? [];
        const total = result.filteredTotal ?? result.total ?? rows.length;
        setState({
          key: target.key,
          query: keyword,
          status: "ready",
          items: rows,
          total,
          truncated:
            rows.length >= CANDIDATE_PAGE_LIMIT || result.truncated || total > rows.length,
          error: null,
        });
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current || !isCurrentScope(target)) {
          return;
        }
        setState({
          key: target.key,
          query: keyword,
          status: "error",
          items: EMPTY_WORLDVIEW,
          total: 0,
          truncated: false,
          error: errorText(error),
        });
      }
    },
    [isCurrentScope],
  );

  useEffect(() => {
    void loadRefs(scopeRef.current, "reset");
  }, [loadRefs, nextKey]);

  // 三组候选的搜索调度：防抖 + 面板未展开/只读/空关键词时不发请求。
  useEffect(() => {
    const keyword = form.charSearch.trim();
    if (!form.charAddOpen || !writable || !keyword) {
      charSeqRef.current += 1;
      setCharSearchState(emptySearch(scope.key, EMPTY_CHARACTERS));
      return;
    }
    const timer = setTimeout(() => void searchCharacters(scope, keyword), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [form.charAddOpen, form.charSearch, searchCharacters, scope, writable]);

  useEffect(() => {
    const keyword = form.locationSearch.trim();
    if (!form.locationAddOpen || !writable || !keyword) {
      locationSeqRef.current += 1;
      setLocationSearchState(emptySearch(scope.key, EMPTY_WORLDVIEW));
      return;
    }
    const timer = setTimeout(
      () =>
        void searchWorldview(scope, "location", keyword, setLocationSearchState, locationSeqRef),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [form.locationAddOpen, form.locationSearch, scope, searchWorldview, writable]);

  useEffect(() => {
    const keyword = form.otherSearch.trim();
    if (!form.otherAddOpen || !writable || !keyword) {
      otherSeqRef.current += 1;
      setOtherSearchState(emptySearch(scope.key, EMPTY_WORLDVIEW));
      return;
    }
    const timer = setTimeout(
      () => void searchWorldview(scope, form.otherKind, keyword, setOtherSearchState, otherSeqRef),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [form.otherAddOpen, form.otherSearch, form.otherKind, scope, searchWorldview, writable]);

  /**
   * 旧作用域的写操作可能由**已经卸载**的组件发起（例如切到概览再切回正文）。
   * 它完成时只会释放模块级锁，不会有人替它刷新界面；因此当前挂载的面板观察到
   * 「同一章节从忙变为空闲」时主动重读一次，避免界面停留在旧备注上。
   */
  const busyWatchRef = useRef({ key: scope.key, busy: activeOps.length > 0 });
  /**
   * 本组件自己发起的写操作结束后不额外重读：成功路径已经就地更新了行数据，
   * 失败路径后端事务已回滚，重读只会制造无意义的 IPC 与“闪一下”。
   * 只有“锁的释放来自别处”（例如已被卸载的旧组件）才需要补一次刷新。
   */
  const selfReleaseRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = busyWatchRef.current;
    const nextBusy = activeOps.length > 0;
    busyWatchRef.current = { key: scope.key, busy: nextBusy };
    if (previous.key === scope.key && previous.busy && !nextBusy) {
      if (selfReleaseRef.current) {
        selfReleaseRef.current = null;
      } else {
        void loadRefs(scopeRef.current, "refresh");
      }
    }
  }, [activeOps, loadRefs, scope.key]);

  /** 表单补丁只作用于指定作用域：旧作用域的收尾不会清空新章节的草稿。 */
  const patchForm = useCallback((targetKey: string, patch: Partial<ScopedForm>) => {
    setFormState((prev) => {
      // 首次在新作用域上打补丁时，状态里还是旧作用域的对象：
      // 必须以默认表单为底重新开一份，否则这次点击会被静默丢掉。
      const base = prev.key === targetKey ? prev : defaultForm(targetKey);
      return { ...base, ...patch, key: targetKey };
    });
  }, []);

  const patchNotes = useCallback(
    (targetKey: string, update: (drafts: Record<string, string>) => Record<string, string>) => {
      setNotesState((prev) =>
        prev.key === targetKey
          ? { ...prev, drafts: update(prev.drafts) }
          : { key: targetKey, drafts: update({}) },
      );
    },
    [],
  );

  // 计数：只用「当前作用域已成功加载」的引用计算，切章立即归零。
  const counts = useMemo<ChapterRefCounts>(() => {
    if (!scope.chapterId) return EMPTY_CHAPTER_REF_COUNTS;
    const next: ChapterRefCounts = { ...EMPTY_CHAPTER_REF_COUNTS };
    for (const ref of refs) {
      if (ref.entityType === "character") {
        next.characters += 1;
        if (ref.appearanceType === "on_stage") next.onStage += 1;
        if (ref.appearanceType === "mentioned") next.mentioned += 1;
      } else if (ref.entityKind === "location") {
        next.locations += 1;
      } else {
        next.otherWorldview += 1;
      }
    }
    return next;
  }, [refs, scope.chapterId]);

  useEffect(() => {
    if (!mountedRef.current) return;
    onCountsRef.current?.(counts);
  }, [counts]);

  /** 已被本章引用的实体（按类型 + ID 去重，避免人物/设定同 ID 时误判）。 */
  const referencedKeys = useMemo(() => {
    const set = new Set<string>();
    for (const ref of refs) set.add(`${ref.entityType}:${ref.entityId}`);
    return set;
  }, [refs]);

  /** 服务端候选：只保留当前作用域的结果，并排除已在本章关联的实体。 */
  const charCandidates = useMemo(
    () =>
      charSearchState.key === scope.key
        ? {
            ...charSearchState,
            items: charSearchState.items.filter(
              (item) => !referencedKeys.has(`character:${item.id}`),
            ),
          }
        : emptySearch<NovelCharacter>(scope.key, EMPTY_CHARACTERS),
    [charSearchState, referencedKeys, scope.key],
  );

  const locationCandidates = useMemo(
    () =>
      locationSearchState.key === scope.key
        ? {
            ...locationSearchState,
            items: locationSearchState.items.filter(
              (item) => !referencedKeys.has(`worldview:${item.id}`),
            ),
          }
        : emptySearch<NovelWorldviewEntry>(scope.key, EMPTY_WORLDVIEW),
    [locationSearchState, referencedKeys, scope.key],
  );

  const otherCandidates = useMemo(
    () =>
      otherSearchState.key === scope.key
        ? {
            ...otherSearchState,
            items: otherSearchState.items.filter(
              (item) =>
                item.kind === form.otherKind && !referencedKeys.has(`worldview:${item.id}`),
            ),
          }
        : emptySearch<NovelWorldviewEntry>(scope.key, EMPTY_WORLDVIEW),
    [otherSearchState, referencedKeys, scope.key, form.otherKind],
  );

  const charRefs = useMemo(
    () => refs.filter((ref) => ref.entityType === "character"),
    [refs],
  );
  const locationRefs = useMemo(
    () => refs.filter((ref) => ref.entityType === "worldview" && ref.entityKind === "location"),
    [refs],
  );
  const otherRefs = useMemo(
    () => refs.filter((ref) => ref.entityType === "worldview" && ref.entityKind !== "location"),
    [refs],
  );

  const notesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ref of refs) map.set(ref.id, ref.note);
    return map;
  }, [refs]);

  function noteValue(ref: NovelEntityRef): string {
    return noteDrafts[ref.id] ?? notesById.get(ref.id) ?? "";
  }

  /**
   * 卸载后的旧请求仍会走收尾逻辑，但不能再向界面抛 Toast（组件已经不存在）。
   * 写操作本身不会被取消，数据库仍会正常完成。
   */
  function notify(kind: CreativeNoticeKind, text: string) {
    if (!mountedRef.current) return;
    onNotice(kind, text);
  }

  // ── 写操作：作用域在开始时确定，写完再判断界面是否还属于它 ───────────
  // 锁由 chapterRefOps 统一管理：同一章节只允许一个写操作在途，
  // 不同章节互不影响；锁在 Promise 真正结束后才释放（组件卸载不释放）。
  async function addRef(input: {
    entityType: "character" | "worldview";
    entityId: string;
    name: string;
    appearanceType: AppearanceType | null;
    note: string;
    busyKey: string;
    formField: "charNote" | "locationNote" | "otherNote";
  }) {
    const opScope = scopeRef.current;
    const opLabel = chapterLabel;
    if (!opScope.chapterId || !writable || busy) return;
    if (!acquireChapterRefOp(opScope.projectId, opScope.chapterId, input.busyKey)) return;
    const noun = input.entityType === "character" ? "人物" : "地点/设定";
    try {
      await novelEntityRefAdd({
        projectId: opScope.projectId,
        entityType: input.entityType,
        entityId: input.entityId,
        // 写入用操作开始时的章节 ID：用户切走后也只会作用于原章节。
        chapterId: opScope.chapterId,
        note: input.note.trim() || null,
        appearanceType: input.appearanceType,
      });
      if (!isCurrentScope(opScope)) {
        // 旧作用域：写操作正常完成，但界面已经属于别的章节，不刷新、不清草稿。
        notify("ok", `已在「${opLabel}」添加${noun}「${input.name}」（当前已切换到其他章节）`);
        return;
      }
      notify("ok", `已在「${opLabel}」添加${noun}「${input.name}」`);
      patchForm(opScope.key, { [input.formField]: "" } as Partial<ScopedForm>);
      await loadRefs(opScope, "refresh");
    } catch (error) {
      const message = errorText(error);
      notify(
        "error",
        message.includes("已存在")
          ? `「${input.name}」已经在本章资料里，无需重复添加`
          : `添加失败：${message}`,
      );
    } finally {
      releaseChapterRefOp(opScope.projectId, opScope.chapterId, input.busyKey);
      selfReleaseRef.current = input.busyKey;
    }
  }

  async function updateRef(
    ref: NovelEntityRef,
    patch: { note?: string; appearanceType?: AppearanceType; sortOrder?: number },
    busyKey: string,
  ) {
    const opScope = scopeRef.current;
    if (!opScope.chapterId || !writable || busy) return;
    if (!acquireChapterRefOp(opScope.projectId, opScope.chapterId, busyKey)) return;
    try {
      const result = await novelEntityRefUpdate({
        id: ref.id,
        projectId: opScope.projectId,
        note: patch.note ?? null,
        appearanceType: patch.appearanceType ?? null,
        sortOrder: patch.sortOrder ?? null,
      });
      if (!mountedRef.current || !isCurrentScope(opScope)) return;
      const saved = result.reference;
      setRefsState((prev) =>
        prev.key === opScope.key && prev.status === "ready"
          ? { ...prev, refs: prev.refs.map((row) => (row.id === saved.id ? saved : row)) }
          : prev,
      );
      patchNotes(opScope.key, (drafts) => {
        const next = { ...drafts };
        delete next[saved.id];
        return next;
      });
    } catch (error) {
      notify("error", `更新失败：${errorText(error)}`);
    } finally {
      releaseChapterRefOp(opScope.projectId, opScope.chapterId, busyKey);
      selfReleaseRef.current = busyKey;
    }
  }

  async function commitNote(ref: NovelEntityRef) {
    const draft = noteDrafts[ref.id];
    if (draft === undefined || draft === ref.note) return;
    // 本章仍有写操作在途时直接拒绝：不排队、不合并，避免两个请求逆序完成时旧值覆盖新值。
    await updateRef(ref, { note: draft }, `note-${ref.id}`);
  }

  async function removeRef(ref: NovelEntityRef) {
    const opScope = scopeRef.current;
    const opLabel = chapterLabel;
    if (!opScope.chapterId || !writable || busy) return;
    const opId = `delete-${ref.id}`;
    if (!acquireChapterRefOp(opScope.projectId, opScope.chapterId, opId)) return;
    try {
      // 解绑按引用 ID 删除，不依赖当前章节：第一章的关联仍会被正确删除。
      await novelEntityRefDelete(ref.id);
      if (!isCurrentScope(opScope)) {
        notify(
          "ok",
          `已在「${opLabel}」解除「${ref.entityName}」的关联（当前已切换到其他章节）`,
        );
        return;
      }
      notify("ok", `已在「${opLabel}」解除「${ref.entityName}」的关联；档案与章节均保留`);
      await loadRefs(opScope, "refresh");
    } catch (error) {
      notify("error", `解除失败：${errorText(error)}`);
    } finally {
      releaseChapterRefOp(opScope.projectId, opScope.chapterId, opId);
      selfReleaseRef.current = opId;
    }
  }

  async function moveRef(group: NovelEntityRef[], ref: NovelEntityRef, delta: number) {
    const opScope = scopeRef.current;
    if (!opScope.chapterId || !writable || busy) return;
    const index = group.findIndex((row) => row.id === ref.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= group.length) return;
    const ordered = group.map((row) => row.id);
    const [moved] = ordered.splice(index, 1);
    ordered.splice(target, 0, moved);
    const entityType = ref.entityType;
    const entityKind =
      ref.entityType === "worldview" ? (ref.entityKind as WorldviewKind) : null;
    const opId = `move-${ref.id}`;
    if (!acquireChapterRefOp(opScope.projectId, opScope.chapterId, opId)) return;
    try {
      // 一次提交整组顺序：后端单事务写入连续 sort_order，失败整体回滚。
      const result = await novelEntityRefReorder({
        projectId: opScope.projectId,
        chapterId: opScope.chapterId,
        entityType,
        entityKind,
        orderedRefIds: ordered,
      });
      if (!mountedRef.current || !isCurrentScope(opScope)) return;
      const incoming = new Map(result.refs.map((row) => [row.id, row]));
      setRefsState((prev) =>
        prev.key === opScope.key && prev.status === "ready"
          ? { ...prev, refs: sortRefs(prev.refs.map((row) => incoming.get(row.id) ?? row)) }
          : prev,
      );
    } catch (error) {
      // 事务回滚 ⇒ 服务端顺序等于提交前顺序，本地顺序本来就是它对，无需重读。
      notify("error", `调整顺序失败（顺序未改变）：${errorText(error)}`);
    } finally {
      releaseChapterRefOp(opScope.projectId, opScope.chapterId, opId);
      selfReleaseRef.current = opId;
    }
  }

  // ── 渲染 ──────────────────────────────────────────────────────────
  if (!scope.chapterId) {
    return (
      <div className="chapter-context" aria-label="本章资料">
        <p className="chapter-context-hint">先在左侧选择一个章节，再管理本章人物与地点。</p>
      </div>
    );
  }

  /** 展开/收起某行「出现类型 + 本章备注」。 */
  function toggleNote(ref: NovelEntityRef) {
    const key = scopeRef.current.key;
    patchForm(key, { openNoteId: form.openNoteId === ref.id ? null : ref.id });
  }

  function renderRow(ref: NovelEntityRef, group: NovelEntityRef[]) {
    const index = group.findIndex((row) => row.id === ref.id);
    const rowBusy = busy;
    const expanded = form.openNoteId === ref.id;
    const isCharacter = ref.entityType === "character";
    const appearanceLabel =
      isCharacter && ref.appearanceType
        ? APPEARANCE_TYPE_LABELS[ref.appearanceType as AppearanceType]
        : null;
    const notePreview = noteValue(ref);
    return (
      <li key={ref.id} className="chapter-context-row">
        <div className="chapter-context-row-head">
          <span className="chapter-context-name" data-tip={ref.entityName}>
            {ref.entityName || "（已删除）"}
          </span>
          {!isCharacter && (
            <span className="novel-chip novel-chip-sm">
              {WORLDVIEW_KIND_LABELS[ref.entityKind as WorldviewKind] ?? "设定"}
            </span>
          )}
          {appearanceLabel && (
            <span className="novel-chip novel-chip-sm" data-appearance={ref.appearanceType}>
              {appearanceLabel}
            </span>
          )}
          <span className="chapter-context-order">
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`上移「${ref.entityName}」`}
              disabled={!writable || rowBusy || index <= 0}
              onClick={() => void moveRef(group, ref, -1)}
            >
              <ChevronUp size={11} />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`下移「${ref.entityName}」`}
              disabled={!writable || rowBusy || index < 0 || index >= group.length - 1}
              onClick={() => void moveRef(group, ref, 1)}
            >
              <ChevronDown size={11} />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`解除「${ref.entityName}」在本章的关联`}
              disabled={!writable || rowBusy}
              onClick={() => void removeRef(ref)}
            >
              <Trash2 size={11} />
            </button>
          </span>
        </div>
        {/* 备注默认折叠：30 人以上的章节里，常驻输入框会把检查器撑成几百行。 */}
        <button
          type="button"
          className="chapter-context-note-toggle"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? `收起「${ref.entityName}」的${isCharacter ? "出现类型与本章备注" : "本章备注"}`
              : `展开「${ref.entityName}」的${isCharacter ? "出现类型与本章备注" : "本章备注"}`
          }
          onClick={() => toggleNote(ref)}
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className={notePreview ? "is-filled" : ""} data-tip={notePreview || undefined}>
            {notePreview
              ? truncate(notePreview)
              : isCharacter
                ? "记录本章表现"
                : "记录本章用途"}
          </span>
        </button>
        {expanded && (
          <div className="chapter-context-note-body">
            {isCharacter && (
              <Select
                value={(ref.appearanceType || "on_stage") as AppearanceType}
                options={APPEARANCE_OPTIONS}
                onChange={(value) =>
                  void updateRef(ref, { appearanceType: value }, `appearance-${ref.id}`)
                }
                ariaLabel={`「${ref.entityName}」出现类型`}
                size="sm"
                block
                disabled={!writable || rowBusy}
              />
            )}
            <input
              type="text"
              className="novel-input chapter-context-note"
              value={notePreview}
              readOnly={!writable}
              disabled={rowBusy}
              placeholder={
                isCharacter ? "本章表现 / 状态变化" : "本章场景用途 / 环境变化"
              }
              aria-label={`「${ref.entityName}」本章备注`}
              onChange={(event) =>
                patchNotes(scopeRef.current.key, (drafts) => ({
                  ...drafts,
                  [ref.id]: event.target.value,
                }))
              }
              onBlur={() => void commitNote(ref)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitNote(ref);
                }
              }}
            />
          </div>
        )}
      </li>
    );
  }

  function renderCandidates(
    candidates: {
      status: CandidateSearch<unknown>["status"];
      query: string;
      items: Array<{ id: string; name: string; hint: string }>;
      total: number;
      truncated: boolean;
      error: string | null;
    },
    hints: { initial: string; empty: string },
    onPick: (item: { id: string; name: string }) => void,
    disabled: boolean,
    onRetry: () => void,
  ) {
    if (!candidates.query) {
      return <p className="chapter-context-hint">{hints.initial}</p>;
    }
    if (candidates.status === "loading") {
      return <p className="chapter-context-hint">正在搜索…</p>;
    }
    if (candidates.status === "error") {
      return (
        <LoadError
          message={`搜索失败：${candidates.error ?? "未知错误"}`}
          onRetry={onRetry}
        />
      );
    }
    if (candidates.items.length === 0) {
      return <p className="chapter-context-hint">{hints.empty}</p>;
    }
    const visibleItems = candidates.items.slice(0, CANDIDATE_LIMIT);
    const overflow = candidates.items.length > CANDIDATE_LIMIT;
    return (
      <>
        <ul className="chapter-context-candidates">
          {visibleItems.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="chapter-context-candidate"
                aria-label={`添加「${item.name}」`}
                disabled={disabled}
                onClick={() => onPick(item)}
              >
                <span className="chapter-context-candidate-name">{item.name}</span>
                {item.hint && <span className="chapter-context-candidate-hint">{item.hint}</span>}
                <Plus size={11} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        {candidates.total > 0 && (
          <p className="chapter-context-hint">
            已加载 {candidates.items.length} / 共 {candidates.total}
          </p>
        )}
        {candidates.truncated ? (
          <p className="chapter-context-hint">
            仅显示匹配前 {CANDIDATE_PAGE_LIMIT} 条，请继续输入关键词。
          </p>
        ) : overflow ? (
          <p className="chapter-context-hint">结果较多，请继续输入关键词。</p>
        ) : null}
      </>
    );
  }

  const otherGroups = OTHER_KINDS.map((kind) => ({
    kind,
    rows: otherRefs.filter((ref) => ref.entityKind === kind),
  })).filter((group) => group.rows.length > 0);

  const charCandidateView = {
    status: charCandidates.status,
    query: charCandidates.query,
    items: charCandidates.items.map((item) => ({
      id: item.id,
      name: item.name,
      hint: item.aliases || item.tags.join(" · "),
    })),
    total: charCandidates.total,
    truncated: charCandidates.truncated,
    error: charCandidates.error,
  };
  const locationCandidateView = {
    status: locationCandidates.status,
    query: locationCandidates.query,
    items: locationCandidates.items.map((item) => ({
      id: item.id,
      name: item.name,
      hint: item.tags.length ? item.tags.join(" · ") : truncate(item.description, 24),
    })),
    total: locationCandidates.total,
    truncated: locationCandidates.truncated,
    error: locationCandidates.error,
  };
  const otherCandidateView = {
    status: otherCandidates.status,
    query: otherCandidates.query,
    items: otherCandidates.items.map((item) => ({
      id: item.id,
      name: item.name,
      hint: item.tags.length ? item.tags.join(" · ") : truncate(item.description, 24),
    })),
    total: otherCandidates.total,
    truncated: otherCandidates.truncated,
    error: otherCandidates.error,
  };

  return (
    <div className="chapter-context" aria-label="本章资料">
      <header className="chapter-context-head">
        <div className="chapter-context-title">
          <span className="novel-eyebrow">本章资料</span>
          <strong data-tip={chapterLabel}>{chapterLabel}</strong>
        </div>
        <span className="chapter-context-counts">
          {refsFailed
            ? "本章资料读取失败"
            : refsLoading
              ? "正在读取本章资料…"
              : `出场 ${counts.onStage} · 仅提及 ${counts.mentioned} · 地点 ${counts.locations}`}
        </span>
      </header>

      {archived && (
        <p className="chapter-context-hint is-warn">项目已归档，本章资料只读；恢复为进行中后才能修改。</p>
      )}

      {refsError && (
        <LoadError
          message={
            refsFailed
              ? `本章资料读取失败：${refsError}`
              : `刷新失败，仍显示上次读取结果：${refsError}`
          }
          onRetry={() => void loadRefs(scopeRef.current, "reset")}
        />
      )}

      {/* A. 人物 */}
      <section className="chapter-context-group" aria-label="本章人物">
        <header className="chapter-context-group-head">
          <h4>人物</h4>
          <span className="novel-count">
            {counts.characters} 人 · 实际出场 {counts.onStage}
            {counts.mentioned > 0 ? ` · 仅提及 ${counts.mentioned}` : ""}
          </span>
        </header>

        {charRefs.length === 0 ? (
          refsLoading || refsFailed ? null : (
            <p className="chapter-context-hint">
              本章还没有人物。点「添加人物」搜索全局档案，选一个即可加入本章。
            </p>
          )
        ) : (
          <ul className="chapter-context-list">
            {charRefs.map((ref) => renderRow(ref, charRefs))}
          </ul>
        )}

        {writable && (
          <>
            <button
              type="button"
              className="chapter-context-add-toggle"
              aria-expanded={form.charAddOpen}
              aria-controls="chapter-context-add-character"
              disabled={busy}
              onClick={() => patchForm(scopeRef.current.key, { charAddOpen: !form.charAddOpen })}
            >
              {form.charAddOpen ? <ChevronDown size={11} /> : <Plus size={11} />}
              添加人物
            </button>
            {form.charAddOpen && (
              <div className="chapter-context-add" id="chapter-context-add-character">
                <input
                  type="search"
                  className="novel-input"
                  value={form.charSearch}
                  disabled={busy}
                  placeholder="搜索姓名 / 别名 / 标签"
                  aria-label="搜索全局人物"
                  autoFocus
                  onChange={(event) =>
                    patchForm(scopeRef.current.key, { charSearch: event.target.value })
                  }
                />
                <div className="chapter-context-add-row">
                  <Select
                    value={form.charAppearance}
                    options={APPEARANCE_OPTIONS}
                    onChange={(value) =>
                      patchForm(scopeRef.current.key, { charAppearance: value })
                    }
                    ariaLabel="新增人物的出现类型"
                    size="sm"
                    disabled={busy}
                  />
                  <input
                    type="text"
                    className="novel-input"
                    value={form.charNote}
                    disabled={busy}
                    placeholder="本章表现（可选，添加后可改）"
                    aria-label="新增人物的本章备注"
                    onChange={(event) =>
                      patchForm(scopeRef.current.key, { charNote: event.target.value })
                    }
                  />
                </div>
                {renderCandidates(
                  charCandidateView,
                  {
                    initial: "输入姓名 / 别名 / 标签，从全局人物档案中搜索。",
                    empty: "没有匹配的人物（或都已在本章）。",
                  },
                  (item) =>
                    void addRef({
                      entityType: "character",
                      entityId: item.id,
                      name: item.name,
                      appearanceType: form.charAppearance,
                      note: form.charNote,
                      busyKey: "add-character",
                    formField: "charNote",
                    }),
                  busy || !writable,
                  () => void searchCharacters(scopeRef.current, form.charSearch.trim()),
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* B. 地点 */}
      <section className="chapter-context-group" aria-label="本章地点">
        <header className="chapter-context-group-head">
          <h4>地点</h4>
          <span className="novel-count">{counts.locations} 处</span>
        </header>

        {locationRefs.length === 0 ? (
          refsLoading || refsFailed ? null : (
            <p className="chapter-context-hint">
              本章还没有地点。地点来自世界观中「地点」类型条目，不会为章节重复建档。
            </p>
          )
        ) : (
          <ul className="chapter-context-list">
            {locationRefs.map((ref) => renderRow(ref, locationRefs))}
          </ul>
        )}

        {writable && (
          <>
            <button
              type="button"
              className="chapter-context-add-toggle"
              aria-expanded={form.locationAddOpen}
              aria-controls="chapter-context-add-location"
              disabled={busy}
              onClick={() =>
                patchForm(scopeRef.current.key, { locationAddOpen: !form.locationAddOpen })
              }
            >
              {form.locationAddOpen ? <ChevronDown size={11} /> : <Plus size={11} />}
              添加地点
            </button>
            {form.locationAddOpen && (
              <div className="chapter-context-add" id="chapter-context-add-location">
                <input
                  type="search"
                  className="novel-input"
                  value={form.locationSearch}
                  disabled={busy}
                  placeholder="搜索名称 / 描述 / 标签"
                  aria-label="搜索地点"
                  autoFocus
                  onChange={(event) =>
                    patchForm(scopeRef.current.key, { locationSearch: event.target.value })
                  }
                />
                <input
                  type="text"
                  className="novel-input"
                  value={form.locationNote}
                  disabled={busy}
                  placeholder="本章场景用途（可选）"
                  aria-label="新增地点的本章备注"
                  onChange={(event) =>
                    patchForm(scopeRef.current.key, { locationNote: event.target.value })
                  }
                />
                {renderCandidates(
                  locationCandidateView,
                  {
                    initial: "输入名称 / 描述 / 标签，从世界观「地点」条目中搜索。",
                    empty: "没有匹配的地点（或都已在本章）。",
                  },
                  (item) =>
                    void addRef({
                      entityType: "worldview",
                      entityId: item.id,
                      name: item.name,
                      appearanceType: null,
                      note: form.locationNote,
                      busyKey: "add-location",
                      formField: "locationNote",
                    }),
                  busy || !writable,
                  () =>
                    void searchWorldview(
                      scopeRef.current,
                      "location",
                      form.locationSearch.trim(),
                      setLocationSearchState,
                      locationSeqRef,
                    ),
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* C. 其他世界观引用：默认折叠，避免把正文挤走。 */}
      <section className="chapter-context-group" aria-label="其他世界观引用">
        <button
          type="button"
          className="chapter-context-collapse"
          aria-expanded={form.otherOpen}
          aria-controls="chapter-context-other"
          onClick={() => patchForm(scopeRef.current.key, { otherOpen: !form.otherOpen })}
        >
          {form.otherOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>其他设定（势力 / 事件 / 道具 / 规则）</span>
          <span className="novel-count">{counts.otherWorldview}</span>
        </button>

        {form.otherOpen && (
          <div id="chapter-context-other" className="chapter-context-other">
            {otherGroups.length === 0 ? (
              <p className="chapter-context-hint">本章还没有其他设定引用。</p>
            ) : (
              otherGroups.map((group) => (
                <div key={group.kind} className="chapter-context-subgroup">
                  <span className="chapter-context-subtitle">
                    {WORLDVIEW_KIND_LABELS[group.kind]}
                  </span>
                  <ul className="chapter-context-list">
                    {group.rows.map((ref) => renderRow(ref, group.rows))}
                  </ul>
                </div>
              ))
            )}

            {writable && (
              <>
                <button
                  type="button"
                  className="chapter-context-add-toggle"
                  aria-expanded={form.otherAddOpen}
                  aria-controls="chapter-context-add-other"
                  disabled={busy}
                  onClick={() =>
                    patchForm(scopeRef.current.key, { otherAddOpen: !form.otherAddOpen })
                  }
                >
                  {form.otherAddOpen ? <ChevronDown size={11} /> : <Plus size={11} />}
                  添加其他设定
                </button>
                {form.otherAddOpen && (
                  <div className="chapter-context-add" id="chapter-context-add-other">
                    <div className="chapter-context-add-row">
                      <Select
                        value={form.otherKind}
                        options={OTHER_KIND_OPTIONS}
                        onChange={(value) =>
                          patchForm(scopeRef.current.key, { otherKind: value })
                        }
                        ariaLabel="其他设定类型"
                        size="sm"
                        disabled={busy}
                      />
                      <input
                        type="search"
                        className="novel-input"
                        value={form.otherSearch}
                        disabled={busy}
                        placeholder="搜索名称 / 描述"
                        aria-label="搜索其他设定"
                        onChange={(event) =>
                          patchForm(scopeRef.current.key, { otherSearch: event.target.value })
                        }
                      />
                    </div>
                    <input
                      type="text"
                      className="novel-input"
                      value={form.otherNote}
                      disabled={busy}
                      placeholder="本章备注（可选）"
                      aria-label="新增其他设定的本章备注"
                      onChange={(event) =>
                        patchForm(scopeRef.current.key, { otherNote: event.target.value })
                      }
                    />
                    {renderCandidates(
                      otherCandidateView,
                      {
                        initial: `输入关键词搜索「${WORLDVIEW_KIND_LABELS[form.otherKind]}」条目。`,
                        empty: `没有匹配的「${WORLDVIEW_KIND_LABELS[form.otherKind]}」条目（或都已在本章）。`,
                      },
                      (item) =>
                        void addRef({
                          entityType: "worldview",
                          entityId: item.id,
                          name: item.name,
                          appearanceType: null,
                          note: form.otherNote,
                          busyKey: "add-other",
                          formField: "otherNote",
                        }),
                      busy || !writable,
                      () =>
                        void searchWorldview(
                          scopeRef.current,
                          form.otherKind,
                          form.otherSearch.trim(),
                          setOtherSearchState,
                          otherSeqRef,
                        ),
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {busy && (
        <p className="chapter-context-hint is-busy" role="status">
          正在写入本章资料，完成前不能重复提交。
        </p>
      )}
    </div>
  );
}

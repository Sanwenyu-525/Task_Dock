//! 本章资料面板（2026-11-23）：以章节为中心管理人物、地点与其他世界观引用。
//!
//! ## 边界
//! - 人物身份、外貌、背景等档案仍由全局人物档案（v59 `novel_characters`）管理；
//!   本面板只写 `novel_entity_refs` 的「这条关联」：出现类型、章节内顺序、章节专属备注。
//! - 地点与其他设定来自 `novel_worldview_entries`，不为章节重复创建地点档案。
//! - 解绑只删除引用行；人物/地点/章节本身保留（后端事务保证）。
//!
//! 引用快照、备注版本和跨卸载写锁见 useChapterRefEditor；候选搜索仍按页面作用域隔离。

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Plus,
  RefreshCw,
  X,
  Trash2,
} from "lucide-react";

import { LoadError, errorText } from "./shared";
import { ChapterEntityName, type OpenChapterEntity } from "./ChapterEntityName";
import { ChapterContextReferences, type ChapterContextReferencesProps } from "./ChapterContextReferences";
import { CharacterAdoptionHistory } from "./CharacterAdoptionHistory";
import { useChapterRefEditor, type ChapterRefAddInput } from "./useChapterRefEditor";
import {
  novelCharacterList,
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
import Spinner from "../../../components/ui/Spinner";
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
const EMPTY_CHARACTERS: NovelCharacter[] = [];
const EMPTY_WORLDVIEW: NovelWorldviewEntry[] = [];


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

/** 资料分类页签：全部 / 人物 / 地点 / 其他设定；只影响可见分组，不重建数据。 */
type ContextCategory = "all" | "characters" | "locations" | "other";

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

function truncate(text: string, max = 40): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export interface ChapterContextPanelProps extends ChapterContextReferencesProps {
  /** 当前章节显示名（`卷名 / 章名`），用于面板标题与跨章节反馈。 */
  chapterLabel: string;
  onOpenEntity?: OpenChapterEntity;
  archived: boolean;
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 把本章资料计数回传给正文头部（人物 / 地点）。 */
  onCountsChange?: (counts: ChapterRefCounts) => void;
  /** 窄档局部抽屉才提供；停靠状态只用正文顶栏的开合按钮。 */
  onDismissDrawer?: () => void;
}

export function ChapterContextPanel({
  projectId,
  chapterId,
  chapterLabel,
  archived,
  onNotice,
  onCountsChange,
  onDismissDrawer,
  active = true,
  onResumeWriting,
  researchSection,
  onOpenEntity, onOpenThreadLink, onOpenOutlineNode,
}: ChapterContextPanelProps) {
  // 渲染期推进作用域，让异步回调在 effect 之前也能判断自己是否过期。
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

  const [charSearchState, setCharSearchState] = useState<CandidateSearch<NovelCharacter>>(
    emptySearch("", EMPTY_CHARACTERS),
  );
  const [locationSearchState, setLocationSearchState] = useState<
    CandidateSearch<NovelWorldviewEntry>
  >(emptySearch("", EMPTY_WORLDVIEW));
  const [otherSearchState, setOtherSearchState] = useState<CandidateSearch<NovelWorldviewEntry>>(
    emptySearch("", EMPTY_WORLDVIEW),
  );
  const [formState, setFormState] = useState<ScopedForm>(() => defaultForm(scope.key));
  const [category, setCategory] = useState<ContextCategory>("all");

  const mountedRef = useRef(true);
  const charSeqRef = useRef(0);
  const locationSeqRef = useRef(0);
  const otherSeqRef = useRef(0);
  const onCountsRef = useRef(onCountsChange);
  onCountsRef.current = onCountsChange;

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
      charSeqRef.current += 1;
      locationSeqRef.current += 1;
      otherSeqRef.current += 1;
    };
  }, []);


  const refEditor = useChapterRefEditor({ projectId, chapterId, chapterLabel, archived, onNotice });
  const { refs, refsFailed, refsLoading, refsError, writable, busy, noteValue, updateRef, commitNote, removeRef, moveRef } = refEditor;
  const form = formState.key === scope.key ? formState : defaultForm(scope.key);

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

  /** 表单补丁只作用于指定作用域：旧作用域的收尾不会清空新章节的草稿。 */
  const patchForm = useCallback((targetKey: string, patch: Partial<ScopedForm>) => {
    setFormState((prev) => {
      // 首次在新作用域上打补丁时，状态里还是旧作用域的对象：
      // 必须以默认表单为底重新开一份，否则这次点击会被静默丢掉。
      const base = prev.key === targetKey ? prev : defaultForm(targetKey);
      return { ...base, ...patch, key: targetKey };
    });
  }, []);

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

  async function addRef(input: ChapterRefAddInput & { formField: "charNote" | "locationNote" | "otherNote" }) {
    if (await refEditor.addRef(input)) patchForm(scope.key, { [input.formField]: "" } as Partial<ScopedForm>);
  }

  if (!scope.chapterId) {
    return (
      <div className="chapter-context" aria-label="本章资料">
        <p className="chapter-context-hint">先在左侧选择一个章节，再管理本章人物与地点。</p>
      </div>
    );
  }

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
        {/* 第一行只放类型图标、名称与语义标签；排序/删除等操作下沉到备注行，
            名称不再被操作按钮挤占。 */}
        <div className="chapter-context-row-head">
          <ChapterEntityName reference={ref} projectId={projectId} chapterId={scope.chapterId}
            onOpen={onOpenEntity} disabled={!active || busy || refEditor.hasDrafts || !refEditor.refsReady || Boolean(refsError)} />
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
        </div>
        <div className="chapter-context-row-sub">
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
        {expanded && (
          <div className="chapter-context-note-body">
            {refEditor.noteConflict(ref) && <p className="novel-inline-error" role="alert">备注基于旧版本，草稿仍保留；请重新读取核对，放弃修改后采用最新备注。</p>}
            {refEditor.hasNoteDraft(ref.id) && <button type="button" className="novel-btn-ghost" disabled={rowBusy} onMouseDown={(event) => event.preventDefault()} onClick={() => refEditor.discardNote(ref.id)}>放弃「{ref.entityName}」的备注修改</button>}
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
                refEditor.setNote(ref, event.target.value)
              }
              onBlur={() => void commitNote(ref)}
              onKeyDown={(event) => {
                if (event.key === "Escape") { event.preventDefault(); refEditor.discardNote(ref.id); }
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitNote(ref);
                }
              }}
            />
            {active && isCharacter && ref.entityName && ref.projectId === projectId && ref.chapterId === scope.chapterId && <CharacterAdoptionHistory projectId={projectId} characterId={ref.entityId} label={`查看「${ref.entityName}」的调研来源`} onResumeWriting={onResumeWriting} />}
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
      return (
        <p className="chapter-context-hint chapter-context-search-state" role="status">
          <Spinner size={11} />
          <span>正在搜索…</span>
        </p>
      );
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

  const categoryTabs: Array<{ id: ContextCategory; label: string; count: number }> = [
    { id: "all", label: "全部", count: charRefs.length + locationRefs.length + otherRefs.length },
    { id: "characters", label: "人物", count: charRefs.length },
    { id: "locations", label: "地点", count: locationRefs.length },
    { id: "other", label: "其他", count: otherRefs.length },
  ];

  const selectCategory = (next: ContextCategory) => {
    setCategory(next);
    // 「其他」页签展开时同时打开其内部分组，避免切了页签仍看到折叠标题。
    if (next === "other" && !form.otherOpen) {
      patchForm(scopeRef.current.key, { otherOpen: true });
    }
  };

  /** 键盘页签切换：只改分类并移动焦点，不重建面板、不触发任何 IPC。 */
  const activateCategoryAt = (index: number) => {
    const next = categoryTabs[index];
    if (!next) return;
    selectCategory(next.id);
    document.getElementById(`chapter-context-tab-${next.id}`)?.focus();
  };

  const onCategoryKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let target = -1;
    if (event.key === "ArrowLeft") target = (index - 1 + categoryTabs.length) % categoryTabs.length;
    else if (event.key === "ArrowRight") target = (index + 1) % categoryTabs.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = categoryTabs.length - 1;
    if (target < 0) return;
    event.preventDefault();
    activateCategoryAt(target);
  };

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

  // 出现类型共五种（出场 / 仅提及 / 画外 / 声音 / 回忆），计数行只展开前两种；
  // 剩余类型合并为「其他」，保证「人物 N」与分项数字可对上，不把未知当 0。
  const otherAppearances = Math.max(
    0,
    counts.characters - counts.onStage - counts.mentioned,
  );

  return (
    <div className="chapter-context" aria-label="本章资料" data-context-category={category}>
      <header className="chapter-context-head">
        <div className="chapter-context-head-main">
          <div className="chapter-context-title">
            <h4 className="chapter-context-title-main" tabIndex={onDismissDrawer ? -1 : undefined}>本章资料</h4>
            <strong data-tip={chapterLabel}>{chapterLabel}</strong>
          </div>
          <div className="chapter-context-head-actions">
            <button
              type="button"
              className="chapter-context-refresh"
              aria-label="重新读取本章资料"
              data-tip="重新读取本章资料"
              disabled={busy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void refEditor.load()}
            >
              <RefreshCw size={11} aria-hidden="true" /> <span>重新读取</span>
            </button>
            {onDismissDrawer && (
              <button
                type="button"
                className="ws-btn ws-btn-quiet chapter-context-dismiss"
                aria-label="收起本章资料"
                data-tip="收起本章资料"
                onClick={onDismissDrawer}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <span className="chapter-context-counts">
          {refsFailed ? (
            "本章资料读取失败"
          ) : refsLoading ? (
            "正在读取本章资料…"
          ) : (
            <>
              <span className="chapter-context-count-group">
                人物 {counts.characters} · 出场 {counts.onStage} · 仅提及 {counts.mentioned}
              </span>
              <span className="chapter-context-count-sep" aria-hidden="true">
                ·
              </span>
              <span className="chapter-context-count-group">
                地点 {counts.locations}
                {otherAppearances > 0 ? ` · 其他 ${otherAppearances}` : ""}
              </span>
            </>
          )}
        </span>
      </header>

      <nav className="chapter-context-tabs" role="tablist" aria-label="本章资料分类" data-tab-appearance="segmented">
        {categoryTabs.map((tab, index) => (
          <button
            key={tab.id}
            id={`chapter-context-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={category === tab.id}
            aria-controls="chapter-context-panel"
            tabIndex={category === tab.id ? 0 : -1}
            className="chapter-context-tab"
            onClick={() => selectCategory(tab.id)}
            onKeyDown={(event) => onCategoryKeyDown(event, index)}
          >
            <span className="chapter-context-tab-it">
              <span>{tab.label}</span>
              <span className="chapter-context-tab-count">{tab.count}</span>
            </span>
          </button>
        ))}
      </nav>

      <div
        className="chapter-context-scroll"
        id="chapter-context-panel"
        role="tabpanel"
        aria-labelledby={`chapter-context-tab-${category}`}
      >
      {archived && (
        <p className="chapter-context-hint is-warn">项目已归档，本章资料只读；恢复为进行中后才能修改。</p>
      )}

      <ChapterContextReferences projectId={projectId} chapterId={scope.chapterId} active={active}
        researchSection={researchSection} onResumeWriting={onResumeWriting} onOpenThreadLink={onOpenThreadLink} onOpenOutlineNode={onOpenOutlineNode} />

      {refsError && (
        <LoadError
          message={
            refsFailed
              ? `本章资料读取失败：${refsError}`
              : `刷新失败，仍显示上次读取结果：${refsError}`
          }
          onRetry={() => void refEditor.load()}
        />
      )}

      {refEditor.writeError && <p className="novel-inline-error" role="alert">{refEditor.writeError}</p>}
      {refEditor.orphanNotes.map(([id, note]) => <div key={id} role="status">
        <p>「{note.name}」的引用已被移除，未保存备注仍保留，可复制后放弃。</p>
        <textarea readOnly aria-label={`已移除引用「${note.name}」的备注草稿`} value={note.value} />
        <button type="button" className="novel-btn-ghost" disabled={busy} onClick={() => refEditor.discardNote(id)}>放弃已移除引用的备注</button>
      </div>)}

      {/* A. 人物 */}
      <section className="chapter-context-group chapter-context-group-characters" aria-label="本章人物">
        <header className="chapter-context-group-head">
          <h4>人物</h4>
          <span className="novel-count">
            {counts.characters} 人 · 实际出场 {counts.onStage}
            {counts.mentioned > 0 ? ` · 仅提及 ${counts.mentioned}` : ""}
            {otherAppearances > 0 ? ` · 其他 ${otherAppearances}` : ""}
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
      <section className="chapter-context-group chapter-context-group-locations" aria-label="本章地点">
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
      <section className="chapter-context-group chapter-context-group-other" aria-label="其他世界观引用">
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
                  <div className="chapter-context-sub-head">
                    <span className="chapter-context-subtitle">
                      {WORLDVIEW_KIND_LABELS[group.kind]}
                    </span>
                    <span className="chapter-context-subcount">{group.rows.length}</span>
                  </div>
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
    </div>
  );
}

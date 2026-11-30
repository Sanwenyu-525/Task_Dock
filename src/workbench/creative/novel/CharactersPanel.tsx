//! 人物档案模块（A1/A3/A4）：新建/编辑/删除人物、人物关系双向可查、章节引用。
//!
//! 约束：不自行反查项目；切项目由壳层换 key 重挂；异步回调做代次校验；
//! 归档态所有写入口置灰并说明原因；失败可见 + 可重试；正文保存机制不受影响。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Users } from "lucide-react";
import { EmptyState, Select, WorkspaceState, type SelectOption } from "../../../components/ui";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import {
  novelCharacterDelete,
  novelCharacterList,
  novelCharacterRelationDelete,
  novelCharacterRelationList,
  novelCharacterRelationSave,
  novelCharacterSave,
} from "./ipc";
import {
  CHARACTER_STATUS_LABELS,
  RELATION_TYPE_LABELS,
  type CharacterDraft,
  type CharacterStatus,
  type NovelCharacter,
  type NovelCharacterRelation,
  type NovelEntityRef,
  type RelationType,
} from "./types";
import { ArchivedBanner, errorText, Field, FormSection, LoadError, TagEditor } from "./shared";
import { RefSection } from "./RefSection";
import { refChapterLabel } from "./chapterLabels";
import "./charactersProfile.css";

const EMPTY_DRAFT: CharacterDraft = {
  name: "",
  aliases: "",
  intro: "",
  appearance: "",
  background: "",
  motivation: "",
  faction: "",
  status: "unknown",
  notes: "",
  tags: [],
};

/** 人物实体 → 表单草稿：选中、保存后回填与放弃修改共用同一份映射。 */
function characterToDraft(character: NovelCharacter): CharacterDraft {
  return {
    name: character.name,
    aliases: character.aliases,
    intro: character.intro,
    appearance: character.appearance,
    background: character.background,
    motivation: character.motivation,
    faction: character.faction,
    status: character.status,
    notes: character.notes,
    tags: character.tags,
  };
}

/** 表单是否与已加载值不同：用于模块级未保存离开守卫。 */
function sameCharacterDraft(a: CharacterDraft, b: CharacterDraft): boolean {
  return (
    a.name === b.name &&
    a.aliases === b.aliases &&
    a.intro === b.intro &&
    a.appearance === b.appearance &&
    a.background === b.background &&
    a.motivation === b.motivation &&
    a.faction === b.faction &&
    a.status === b.status &&
    a.notes === b.notes &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index])
  );
}

const STATUS_OPTIONS: SelectOption<CharacterStatus>[] = (
  Object.keys(CHARACTER_STATUS_LABELS) as CharacterStatus[]
).map((value) => ({ value, label: CHARACTER_STATUS_LABELS[value] }));

const RELATION_OPTIONS: SelectOption<RelationType>[] = (
  Object.keys(RELATION_TYPE_LABELS) as RelationType[]
).map((value) => ({ value, label: RELATION_TYPE_LABELS[value] }));

/** 首屏与后续分页单页条数；服务端 clamp：默认 200、单页最大 500。 */
const PAGE_LIMIT = 200;
const EXTERNAL_KINDS = ["novel.character"];

export function CharactersPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // 分页与全量统计：`total` 为后端过滤后全量条数；缺失时按「已加载」口径降级显示。
  const [total, setTotal] = useState<number | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CharacterDraft>(EMPTY_DRAFT);
  /** 进入编辑/新建时的基线草稿：脏判定与放弃修改都以它为事实源。 */
  const [baseDraft, setBaseDraft] = useState<CharacterDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);

  const [relations, setRelations] = useState<NovelCharacterRelation[]>([]);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [entityRefs, setEntityRefs] = useState<NovelEntityRef[]>([]);
  const [relationTarget, setRelationTarget] = useState<string | "">("");
  const [relationType, setRelationType] = useState<RelationType>("friend");
  const [relationDesc, setRelationDesc] = useState("");
  const [relationBusy, setRelationBusy] = useState(false);

  // 卸载保护：最先声明，确保卸载时两个代次都作废，在途回调不再写已卸载组件。
  const mountedRef = useRef(true);
  // 人物列表与关系列表各自独立代次，避免一条在途请求作废另一条。
  const characterListSeqRef = useRef(0);
  const relationListSeqRef = useRef(0);
  // 「加载更多」独立代次：首屏刷新/切项目时作废旧分页在途响应。
  const moreSeqRef = useRef(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const externalDetailRef = useRef({ selectedId, draft, baseDraft, creating, saving });
  externalDetailRef.current = { selectedId, draft, baseDraft, creating, saving };

  // 卸载保护 effect 必须最先声明。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      characterListSeqRef.current += 1;
      relationListSeqRef.current += 1;
    };
  }, []);

  // 切换人物或新建时回到表单顶部，避免继承上一条的滚动位置。
  useEffect(() => {
    detailRef.current?.scrollTo?.({ top: 0 });
  }, [selectedId, creating]);

  // 项目切换/首次挂载：作废旧项目在途请求，清空与新项目无关的状态。
  // 必须声明在加载 effect 之前：先作废旧代次再发新请求。
  useEffect(() => {
    // 作废旧项目在途请求；清空与新项目无关的状态。
    characterListSeqRef.current += 1;
    relationListSeqRef.current += 1;
    moreSeqRef.current += 1;
    setCharacters([]);
    setRelations([]);
    setRelationError(null);
    setEntityRefs([]);
    setSelectedId(null);
    setCreating(false);
    setDraft(EMPTY_DRAFT);
    setBaseDraft(EMPTY_DRAFT);
    setLoadError(null);
    setSaveError(null);
    setDeleteArmed(false);
    setRelationTarget("");
    setRelationDesc("");
    setTotal(null);
    setTruncated(false);
    setLoadingMore(false);
    setMoreError(null);
    setLoading(true);
  }, [projectId]);

  // 统一搜索刷新路径：关键词只从 search 派生，不接收参数，任何调用点都带当前筛选。
  // 首屏/搜索重置：offset 归零，替换已加载列表；total/truncated 以服务端响应为准。
  const loadCurrentCharacters = useCallback(async (syncCleanDetail = false) => {
    const keyword = search.trim() || null;
    const token = ++characterListSeqRef.current;
    // 首屏刷新作废在途的分页请求，避免旧分页响应把新筛选结果覆盖；
    // 同时复位分页忙碌态，避免被作废请求的 finally 漏写导致按钮永久禁用。
    moreSeqRef.current += 1;
    setLoadingMore(false);
    setLoading(true);
    setMoreError(null);
    try {
      const result = await novelCharacterList(projectId, keyword, {
        limit: PAGE_LIMIT,
        offset: 0,
      });
      if (!mountedRef.current || token !== characterListSeqRef.current) return;
      const rows = result.characters ?? [];
      setCharacters(rows);
      const detail = externalDetailRef.current;
      if (syncCleanDetail && !detail.creating && !detail.saving &&
          sameCharacterDraft(detail.draft, detail.baseDraft)) {
        const current = rows.find((row) => row.id === detail.selectedId);
        if (current) {
          setDraft(characterToDraft(current));
          setBaseDraft(characterToDraft(current));
        }
      }
      setTotal(typeof result.total === "number" ? result.total : null);
      setTruncated(Boolean(result.truncated));
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || token !== characterListSeqRef.current) return;
      // 首屏失败保留已加载列表与既有 total，仅展示失败与重试，不清空、不把已加载当全量。
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && token === characterListSeqRef.current) setLoading(false);
    }
  }, [projectId, search]);

  // 追加下一页：offset 以当前已加载条数为准（不假设固定 200），按 id 去重追加，不覆盖既有列表。
  const loadMoreCharacters = useCallback(async () => {
    if (loading || loadingMore || !truncated) return;
    const offset = characters.length;
    const token = ++moreSeqRef.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await novelCharacterList(projectId, search.trim() || null, {
        limit: PAGE_LIMIT,
        offset,
      });
      if (!mountedRef.current || token !== moreSeqRef.current) return;
      const rows = result.characters ?? [];
      setCharacters((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = rows.filter((item) => !seen.has(item.id));
        return [...prev, ...appended];
      });
      if (typeof result.total === "number") setTotal(result.total);
      setTruncated(Boolean(result.truncated));
    } catch (error) {
      if (!mountedRef.current || token !== moreSeqRef.current) return;
      // 分页失败：保留已加载列表与 total，仅展示分页重试入口。
      setMoreError(errorText(error));
    } finally {
      if (mountedRef.current && token === moreSeqRef.current) setLoadingMore(false);
    }
  }, [characters.length, loading, loadingMore, truncated, projectId, search]);

  const loadRelations = useCallback(
    async (characterId: string) => {
      const token = ++relationListSeqRef.current;
      setRelationError(null);
      try {
        const result = await novelCharacterRelationList(projectId, characterId);
        if (!mountedRef.current || token !== relationListSeqRef.current) return;
        setRelations(result.relations ?? []);
        setRelationError(null);
      } catch (error) {
        if (!mountedRef.current || token !== relationListSeqRef.current) return;
        const message = errorText(error);
        // 保留已加载关系，错误单独展示并可重试；不把失败伪装成「0 条关系」。
        setRelationError(message);
        onNotice("error", `关系读取失败：${message}`);
      }
    },
    [projectId, onNotice],
  );

  useEffect(() => {
    void loadCurrentCharacters();
  }, [loadCurrentCharacters]);

  // 重新加载（筛选/搜索/切项目）后选中项已不在列表：安全降级为未选中，不残留旧表单、不崩溃。
  useEffect(() => {
    if (creating) return;
    if (selectedId !== null && !characters.some((item) => item.id === selectedId)) {
      resetDetail(false);
    }
  }, [characters, selectedId, creating]);

  function selectCharacter(character: NovelCharacter) {
    setCreating(false);
    setSelectedId(character.id);
    setDraft(characterToDraft(character));
    setBaseDraft(characterToDraft(character));
    setSaveError(null);
    setDeleteArmed(false);
    setRelationError(null);
    setEntityRefs([]);
    void loadRelations(character.id);
  }

  function resetDetail(openForCreate: boolean) {
    setSelectedId(null);
    setCreating(openForCreate);
    setDraft(EMPTY_DRAFT);
    setBaseDraft(EMPTY_DRAFT);
    setRelations([]);
    setRelationError(null);
    setEntityRefs([]);
    setSaveError(null);
    setDeleteArmed(false);
    setRelationTarget("");
    setRelationDesc("");
  }

  function startNew() {
    resetDetail(true);
  }

  // 已选中/正在新建时不依赖列表里是否还能找到该条：搜索过滤掉当前编辑项不应关闭表单。
  const editorOpen = creating || selectedId !== null;

  /** 表单是否与进入编辑 / 新建时的基线不同：只用于模块级未保存离开保护。 */
  const characterDirty = editorOpen && !sameCharacterDraft(draft, baseDraft);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    void loadCurrentCharacters(true);
  }, characterDirty || saving || creating || relationBusy);

  /**
   * 用户明确放弃未保存修改：新建直接关闭编辑态；编辑恢复基线草稿（已加载人物）并保留档案。
   * 由 `useModuleGuard` 在模块/项目切换确认后调用。
   */
  function discardCharacterEdits() {
    setDraft(baseDraft);
    setSaveError(null);
    setDeleteArmed(false);
    if (creating) {
      resetDetail(false);
    }
  }

  useModuleGuard({
    id: `novel-characters:${projectId}`,
    label: "人物档案编辑",
    dirty: characterDirty,
    discard: discardCharacterEdits,
  });

  const selectedIndex = selectedId
    ? characters.findIndex((character) => character.id === selectedId)
    : -1;
  const prevCharacter = selectedIndex > 0 ? characters[selectedIndex - 1] : null;
  const nextCharacter =
    selectedIndex >= 0 && selectedIndex < characters.length - 1
      ? characters[selectedIndex + 1]
      : null;
  // 首次出场：取出场记录中最早创建的一条；无记录时显示「未设置」，不编造章节。
  const firstRef = useMemo(() => {
    if (entityRefs.length === 0) return null;
    return [...entityRefs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  }, [entityRefs]);

  // 副标题只拼接现有字段：阵营 / 别名；性别、年龄、年级本地无对应字段，不展示。
  const subtitle = [draft.faction.trim(), draft.aliases.trim()].filter(Boolean).join(" · ");

  // 首枚实心标签：优先第一个标签，否则回退人物状态；其余标签与状态走描边样式。
  const primaryChipLabel = draft.tags[0] ?? CHARACTER_STATUS_LABELS[draft.status];
  const showStatusOutline = draft.tags.length > 0;
  // 右栏（关系 / 出场记录）仅在查看已保存人物时存在；新建态主区占满整行。
  const railOpen = selectedId !== null && !creating;

  // 列表五态：过滤生效时的空结果与「整个集合为空」必须区分开。
  // 已有数据时保持列表可见（保存后刷新不闪回空态），失败提示由上方 LoadError 承担。
  const filtering = search.trim() !== "";
  const listState: "loading" | "error" | "empty" | "filtered" | "ready" =
    characters.length > 0
      ? "ready"
      : loading
        ? "loading"
        : loadError !== null
          ? "error"
          : filtering
            ? "filtered"
            : "empty";

  // 人数口径：优先后端全量 total；total 缺失时明确标注「已加载」，不静默当全量。
  // 首屏失败且尚无已加载数据时不展示「0 人」，避免把失败误读为空集合。
  const countLabel =
    total !== null
      ? `${total} 人`
      : loadError !== null && characters.length === 0
        ? "读取失败"
        : `已加载 ${characters.length} 人`;

  async function saveCharacter() {
    if (archived || saving) return;
    if (!draft.name.trim()) {
      setSaveError("人物姓名不能为空");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await novelCharacterSave(projectId, draft, selectedId);
      onNotice("ok", selectedId ? "人物已更新" : `已新建人物「${result.character.name}」`);
      await loadCurrentCharacters();
      selectCharacter(result.character);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存人物失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function removeCharacter() {
    if (!selectedId || archived || saving) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setSaving(true);
    try {
      await novelCharacterDelete(selectedId);
      onNotice("ok", "人物已删除");
      resetDetail(false);
      await loadCurrentCharacters();
    } catch (error) {
      onNotice("error", `删除人物失败：${errorText(error)}`);
    } finally {
      setSaving(false);
      setDeleteArmed(false);
    }
  }

  async function addRelation() {
    if (!selectedId || archived || relationBusy) return;
    if (!relationTarget) {
      onNotice("error", "请选择关系对象");
      return;
    }
    if (relationTarget === selectedId) {
      onNotice("error", "人物不能与自己建立关系");
      return;
    }
    setRelationBusy(true);
    try {
      await novelCharacterRelationSave({
        projectId,
        fromCharacterId: selectedId,
        toCharacterId: relationTarget,
        relationType,
        description: relationDesc.trim(),
      });
      onNotice("ok", "关系已保存");
      setRelationTarget("");
      setRelationDesc("");
      await loadRelations(selectedId);
    } catch (error) {
      onNotice("error", `保存关系失败：${errorText(error)}`);
    } finally {
      setRelationBusy(false);
    }
  }

  async function removeRelation(id: string) {
    if (archived || relationBusy) return;
    setRelationBusy(true);
    try {
      await novelCharacterRelationDelete(id);
      onNotice("ok", "关系已解除");
      if (selectedId) await loadRelations(selectedId);
    } catch (error) {
      onNotice("error", `解除关系失败：${errorText(error)}`);
    } finally {
      setRelationBusy(false);
    }
  }

  const relationTargetOptions: SelectOption<string>[] = characters
    .filter((character) => character.id !== selectedId)
    .map((character) => ({ value: character.id, label: character.name }));

  // 列表副信息：前两个标签 + 阵营 / 别名，单行展示；无内容时回退占位文案。
  const rowMeta = (character: NovelCharacter) =>
    [character.tags.slice(0, 2).join(" · "), character.faction.trim() || character.aliases.trim()]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="novel-split-root characters-profile">
      <WorkspaceSplit
        id="novel-characters"
        sidebarLabel="人物列表"
        defaultWidth={280}
        minWidth={220}
        maxWidth={360}
        sidebar={
          <div className="novel-sidebar">
            <div className="novel-sidebar-head cp-sidebar-head">
              <span className="cp-sidebar-title">全部人物</span>
              <span className="novel-count cp-sidebar-count">{countLabel}</span>
            </div>
            <div className="novel-toolbar">
              <input
                type="search"
                className="novel-input novel-search"
                placeholder="搜索人物（名称、别名、标签…）"
                aria-label="搜索人物"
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
                  新建人物
                </button>
              )}
            </div>

            {/* 06.1 状态表：无旧数据的首载失败 = alert + 重试；已有数据的后台刷新
                = 轻提示（status），旧列表保留、主功能不禁用。 */}
            {loadError && characters.length === 0 && (
              <LoadError message={loadError} onRetry={() => void loadCurrentCharacters()} />
            )}
            {loading && characters.length > 0 && (
              <WorkspaceState
                kind="refreshing"
                density="inline"
                title="正在更新人物列表…"
                hint="已加载的人物保留；更新完成后自动替换。"
              />
            )}
            {loadError !== null && characters.length > 0 && (
              <WorkspaceState
                kind="stale-error"
                density="inline"
                title="人物列表更新失败，正在显示上次读取的列表"
                hint={loadError}
                action={
                  <button
                    type="button"
                    className="novel-btn-ghost"
                    onClick={() => void loadCurrentCharacters()}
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
                title="正在加载人物…"
                hint="读取人物列表与总数。"
              />
            )}

            {listState === "ready" && (
            <ul className="novel-list">
          {characters.map((character) => (
            <li key={character.id}>
              <button
                type="button"
                className={`novel-list-row${character.id === selectedId ? " is-active" : ""}`}
                onClick={() => selectCharacter(character)}
              >
                <span className="novel-row-avatar" aria-hidden="true">
                  {character.name.trim().slice(0, 1) || "?"}
                </span>
                <span className="novel-row-main">
                  <span className="novel-row-line">
                    <span className="novel-row-name">{character.name}</span>
                    <span className="novel-row-status" data-status={character.status}>
                      {CHARACTER_STATUS_LABELS[character.status]}
                    </span>
                  </span>
                  <span className="novel-row-meta">{rowMeta(character) || "未填写阵营 / 别名"}</span>
                </span>
              </button>
            </li>
          ))}
            </ul>
            )}
            {listState === "ready" && truncated && (
              <div className="cp-load-more">
                {moreError ? (
                  <>
                    <span className="cp-load-more-error">{moreError}</span>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      disabled={loadingMore}
                      onClick={() => void loadMoreCharacters()}
                    >
                      加载更多失败，重试
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="novel-btn"
                    disabled={loadingMore}
                    onClick={() => void loadMoreCharacters()}
                  >
                    {loadingMore ? "加载中…" : "加载更多"}
                  </button>
                )}
              </div>
            )}
            {listState === "empty" && (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="列表为空"
                hint="新建人物后会在这里按姓名、别名与标签检索。"
              />
            )}
            {listState === "filtered" && (
              <WorkspaceState
                kind="no-results"
                title="没有匹配的人物"
                hint="换个关键词，或清空搜索查看全部人物。"
                action={
                  <button type="button" className="novel-btn-ghost" onClick={() => setSearch("")}>
                    清空搜索
                  </button>
                }
              />
            )}
          </div>
        }
      >
        <div className="novel-detail" ref={detailRef}>
        {archived && <ArchivedBanner />}

        {/*
          右侧只负责「当前人物详情」状态。集合为空 / 搜索无结果 / 列表失败
          一律由左侧表达；初始未创建时给一次完整创建引导，其余情况用紧凑占位
          说明详情区用途，不复制左侧错误 alert。
        */}
        {!editorOpen && listState === "empty" && (
          <EmptyState
            className="cp-empty-create"
            size="lg"
            icon={<Users size={28} />}
            title="还没有人物"
            hint="创建第一条人物档案，记录姓名、阵营、动机与人物关系；保存后可关联出场章节。"
            action={
              <button
                type="button"
                className="novel-btn"
                disabled={archived}
                onClick={startNew}
              >
                新建人物
              </button>
            }
          />
        )}

        {!editorOpen && listState !== "empty" && (
          <WorkspaceState
            kind="no-selection"
            className="cp-detail-placeholder"
            icon={<Users size={18} />}
            title={
              listState === "error"
                ? "人物档案"
                : listState === "loading"
                  ? "正在加载人物…"
                  : "选择一个人物"
            }
            hint={
              listState === "error"
                ? "列表读取失败，档案暂时无法打开；在左侧重试后可在此查看。"
                : listState === "loading"
                  ? "列表加载完成后，可从左侧选择人物查看资料、关系与出场章节。"
                  : listState === "filtered"
                    ? "当前搜索没有匹配人物；清空搜索后可从左侧选择查看档案。"
                    : "从左侧选择人物，查看资料、关系与出场章节。"
            }
          />
        )}

        {editorOpen && (
          <>
            <div className="cp-detail-card">
              <div className="novel-detail-head cp-detail-head">
                <span className="novel-avatar-xl cp-avatar-xl" aria-hidden="true">
                  {draft.name.trim().slice(0, 1) || "?"}
                </span>
                <div className="novel-detail-title-group cp-title-group">
                  <span className="novel-eyebrow">{creating ? "新建人物" : "人物档案"}</span>
                  <strong className="novel-detail-title">{draft.name.trim() || "未命名人物"}</strong>
                  <span className="cp-subtitle">{subtitle || "未设置身份信息"}</span>
                  <span className="novel-detail-chips cp-chips">
                    <span className="novel-chip cp-chip-primary">{primaryChipLabel}</span>
                    {showStatusOutline && (
                      <span className="novel-chip">{CHARACTER_STATUS_LABELS[draft.status]}</span>
                    )}
                    {draft.faction.trim() && <span className="novel-chip">{draft.faction.trim()}</span>}
                    {draft.tags.slice(1, 3).map((tag) => (
                      <span key={tag} className="novel-chip novel-chip-sm">{tag}</span>
                    ))}
                  </span>
                </div>
                {!creating && (
                  <div className="novel-detail-nav">
                    <button
                      type="button"
                      className="novel-btn-icon"
                      aria-label="上一个人物"
                      disabled={!prevCharacter}
                      onClick={() => prevCharacter && selectCharacter(prevCharacter)}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="novel-btn-icon"
                      aria-label="下一个人物"
                      disabled={!nextCharacter}
                      onClick={() => nextCharacter && selectCharacter(nextCharacter)}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>
              <blockquote className={`cp-quote${draft.intro.trim() ? "" : " is-empty"}`}>
                <span className="cp-quote-text">{draft.intro.trim() || "暂无一句话简介"}</span>
              </blockquote>
            </div>

            <div className={`cp-body${railOpen ? "" : " is-single"}`}>
              <div className="cp-main">
            <div className="novel-form novel-form--profile">
              <div className="cp-profile-grid">
                <div className="cp-span-2">
                  <FormSection
                    title="基础信息"
                    description="姓名、别名、状态与阵营用于列表检索与快速识别。"
                  >
                    <div className="novel-field-grid">
                      <Field label="姓名" htmlFor="novel-char-name">
                        <input
                          id="novel-char-name"
                          type="text"
                          className="novel-input"
                          disabled={archived || saving}
                          value={draft.name}
                          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                        />
                      </Field>
                      <Field label="别名" htmlFor="novel-char-aliases">
                        <input
                          id="novel-char-aliases"
                          type="text"
                          className="novel-input"
                          disabled={archived || saving}
                          value={draft.aliases}
                          onChange={(event) => setDraft({ ...draft, aliases: event.target.value })}
                        />
                      </Field>
                      <Field label="人物状态">
                        <Select
                          value={draft.status}
                          options={STATUS_OPTIONS}
                          onChange={(value) => setDraft({ ...draft, status: value })}
                          ariaLabel="人物状态"
                          disabled={archived || saving}
                        />
                      </Field>
                      <Field label="阵营 / 身份 / 组织" htmlFor="novel-char-faction">
                        <input
                          id="novel-char-faction"
                          type="text"
                          className="novel-input"
                          disabled={archived || saving}
                          value={draft.faction}
                          onChange={(event) => setDraft({ ...draft, faction: event.target.value })}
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
                      <div className="novel-field-span cp-readonly-row">
                        <span className="cp-readonly-label">首次出场</span>
                        <span className="cp-readonly-value">
                          {firstRef ? refChapterLabel(firstRef) : "未设置"}
                        </span>
                      </div>
                    </div>
                  </FormSection>
                </div>

                <div className="cp-span-2">
                  <FormSection
                    title="性格与背景"
                    description="一句话简介、外貌性格与成长背景；长文本按可读行宽排列。"
                  >
                    <div className="cp-field-stack">
                      <Field label="简介" htmlFor="novel-char-intro">
                        <textarea
                          id="novel-char-intro"
                          className="novel-textarea"
                          disabled={archived || saving}
                          rows={3}
                          value={draft.intro}
                          onChange={(event) => setDraft({ ...draft, intro: event.target.value })}
                        />
                      </Field>
                      <Field label="外貌与性格" htmlFor="novel-char-appearance">
                        <textarea
                          id="novel-char-appearance"
                          className="novel-textarea"
                          disabled={archived || saving}
                          rows={3}
                          value={draft.appearance}
                          onChange={(event) => setDraft({ ...draft, appearance: event.target.value })}
                        />
                      </Field>
                      <Field label="背景经历" htmlFor="novel-char-background">
                        <textarea
                          id="novel-char-background"
                          className="novel-textarea"
                          disabled={archived || saving}
                          rows={4}
                          value={draft.background}
                          onChange={(event) => setDraft({ ...draft, background: event.target.value })}
                        />
                      </Field>
                    </div>
                  </FormSection>
                </div>

                <FormSection title="目标与动机" description="当前目标、驱动与行动理由。">
                  <div className="cp-field-stack">
                    <Field label="目标与动机" htmlFor="novel-char-motivation">
                      <textarea
                        id="novel-char-motivation"
                        className="novel-textarea"
                        disabled={archived || saving}
                        rows={3}
                        value={draft.motivation}
                        onChange={(event) => setDraft({ ...draft, motivation: event.target.value })}
                      />
                    </Field>
                  </div>
                </FormSection>

                <FormSection title="备注" description="不属于以上分类的补充信息。">
                  <div className="cp-field-stack">
                    <Field label="备注" htmlFor="novel-char-notes">
                      <textarea
                        id="novel-char-notes"
                        className="novel-textarea"
                        disabled={archived || saving}
                        rows={3}
                        value={draft.notes}
                        onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                      />
                    </Field>
                  </div>
                </FormSection>
              </div>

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
                  onClick={() => void saveCharacter()}
                >
                  {saving ? "保存中…" : "保存人物"}
                </button>
                <button
                  type="button"
                  className={`novel-btn-ghost${deleteArmed ? " is-danger" : ""}`}
                  disabled={archived || saving || !selectedId}
                  onClick={() => void removeCharacter()}
                >
                  {deleteArmed ? "再次点击确认删除" : "删除人物"}
                </button>
              </div>
            </div>
              </div>

              {railOpen && (
              <aside className="cp-rail">
                <section className="novel-section" aria-label="人物关系">
              <header className="novel-section-head">
                <h3 className="novel-section-title">人物关系</h3>
                <span className="novel-count">
                  {relationError && relations.length === 0
                    ? "暂未提供"
                    : `${relations.length} 条`}
                </span>
              </header>
              {relationError && (
                <WorkspaceState
                  kind="stale-error"
                  density="inline"
                  title="人物关系读取失败"
                  hint={relationError}
                  action={
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      onClick={() => selectedId && void loadRelations(selectedId)}
                    >
                      重试
                    </button>
                  }
                />
              )}
              {!relationError && relations.length === 0 && (
                <p className="novel-empty-hint">还没有关系记录。可把当前人物与其他人物关联，关系会双向可查。</p>
              )}
              {relations.length > 0 && (
                <ul className="novel-ref-list">
                  {relations.map((relation) => (
                    <li key={relation.id} className="novel-ref-row">
                      <span className="novel-ref-title">
                        {relation.fromName}
                        {" → "}
                        {relation.toName}
                      </span>
                      <span className="novel-ref-note">
                        {RELATION_TYPE_LABELS[relation.relationType]}
                        {relation.description ? ` · ${relation.description}` : ""}
                      </span>
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={archived || relationBusy}
                        onClick={() => void removeRelation(relation.id)}
                        aria-label="解除关系"
                      >
                        解绑
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {!archived && (
                <div className="novel-ref-add">
                  <Select
                    value={relationTarget}
                    options={relationTargetOptions}
                    onChange={setRelationTarget}
                    placeholder="选择人物"
                    ariaLabel="关系对象"
                    disabled={relationBusy || relationTargetOptions.length === 0}
                  />
                  <Select
                    value={relationType}
                    options={RELATION_OPTIONS}
                    onChange={setRelationType}
                    ariaLabel="关系类型"
                    disabled={relationBusy}
                  />
                  <input
                    type="text"
                    className="novel-input"
                    value={relationDesc}
                    disabled={relationBusy}
                    placeholder="关系描述（可选）"
                    aria-label="关系描述"
                    onChange={(event) => setRelationDesc(event.target.value)}
                  />
                  <button
                    type="button"
                    className="novel-btn"
                    disabled={relationBusy || !relationTarget}
                    onClick={() => void addRelation()}
                  >
                    {relationBusy ? "保存中…" : "添加关系"}
                  </button>
                </div>
              )}
                </section>

                <RefSection
                  projectId={projectId}
                  entityType="character"
                  entityId={selectedId}
                  disabled={archived}
                  onNotice={onNotice}
                  title="出场章节"
                  onRefsChange={setEntityRefs}
                />
              </aside>
              )}
            </div>
          </>
        )}
        </div>
      </WorkspaceSplit>
    </div>
  );
}

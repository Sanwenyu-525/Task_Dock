//! 人物档案模块（A1/A3/A4）：新建/编辑/删除人物、人物关系双向可查、章节引用。
//!
//! 约束：不自行反查项目；切项目由壳层换 key 重挂；异步回调做代次校验；
//! 归档态所有写入口置灰并说明原因；失败可见 + 可重试；正文保存机制不受影响。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Link2, Tags, Users, Waypoints } from "lucide-react";
import { EmptyState, Select, type SelectOption } from "../../../components/ui";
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

const STATUS_OPTIONS: SelectOption<CharacterStatus>[] = (
  Object.keys(CHARACTER_STATUS_LABELS) as CharacterStatus[]
).map((value) => ({ value, label: CHARACTER_STATUS_LABELS[value] }));

const RELATION_OPTIONS: SelectOption<RelationType>[] = (
  Object.keys(RELATION_TYPE_LABELS) as RelationType[]
).map((value) => ({ value, label: RELATION_TYPE_LABELS[value] }));

export function CharactersPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CharacterDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);

  const [relations, setRelations] = useState<NovelCharacterRelation[]>([]);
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
  const detailRef = useRef<HTMLDivElement>(null);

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
    setCharacters([]);
    setRelations([]);
    setEntityRefs([]);
    setSelectedId(null);
    setCreating(false);
    setDraft(EMPTY_DRAFT);
    setLoadError(null);
    setSaveError(null);
    setDeleteArmed(false);
    setRelationTarget("");
    setRelationDesc("");
    setLoading(true);
  }, [projectId]);

  // 统一搜索刷新路径：关键词只从 search 派生，不接收参数，任何调用点都带当前筛选。
  const loadCurrentCharacters = useCallback(async () => {
    const keyword = search.trim() || null;
    const token = ++characterListSeqRef.current;
    setLoading(true);
    try {
      const result = await novelCharacterList(projectId, keyword);
      if (!mountedRef.current || token !== characterListSeqRef.current) return;
      setCharacters(result.characters ?? []);
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || token !== characterListSeqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && token === characterListSeqRef.current) setLoading(false);
    }
  }, [projectId, search]);

  const loadRelations = useCallback(
    async (characterId: string) => {
      const token = ++relationListSeqRef.current;
      try {
        const result = await novelCharacterRelationList(projectId, characterId);
        if (!mountedRef.current || token !== relationListSeqRef.current) return;
        setRelations(result.relations ?? []);
      } catch (error) {
        if (!mountedRef.current || token !== relationListSeqRef.current) return;
        onNotice("error", `关系读取失败：${errorText(error)}`);
      }
    },
    [projectId, onNotice],
  );

  useEffect(() => {
    void loadCurrentCharacters();
  }, [loadCurrentCharacters]);

  function selectCharacter(character: NovelCharacter) {
    setCreating(false);
    setSelectedId(character.id);
    setDraft({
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
    });
    setSaveError(null);
    setDeleteArmed(false);
    setEntityRefs([]);
    void loadRelations(character.id);
  }

  function resetDetail(openForCreate: boolean) {
    setSelectedId(null);
    setCreating(openForCreate);
    setDraft(EMPTY_DRAFT);
    setRelations([]);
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

  const selectedIndex = selectedId
    ? characters.findIndex((character) => character.id === selectedId)
    : -1;
  const prevCharacter = selectedIndex > 0 ? characters[selectedIndex - 1] : null;
  const nextCharacter =
    selectedIndex >= 0 && selectedIndex < characters.length - 1
      ? characters[selectedIndex + 1]
      : null;
  const appearedChapters = useMemo(
    () => new Set(entityRefs.map((ref) => ref.chapterId)).size,
    [entityRefs],
  );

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

  return (
    <div className="novel-split-root">
      <WorkspaceSplit
        id="novel-characters"
        sidebarLabel="人物列表"
        defaultWidth={280}
        minWidth={220}
        maxWidth={360}
        sidebar={
          <div className="novel-sidebar">
            <div className="novel-sidebar-head">
              <span className="novel-eyebrow">设定</span>
              <strong>人物</strong>
              <span className="novel-count">{characters.length} 人</span>
            </div>
            <div className="novel-toolbar">
              <input
                type="search"
                className="novel-input novel-search"
                placeholder="搜索姓名 / 别名 / 标签"
                aria-label="搜索人物"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className="novel-btn novel-new-btn"
                disabled={archived}
                onClick={startNew}
              >
                新建人物
              </button>
            </div>

            {loadError && <LoadError message={loadError} onRetry={() => void loadCurrentCharacters()} />}
            {listState === "loading" && <p className="novel-muted">加载中…</p>}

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
                  <span className="novel-row-meta">
                    {character.faction.trim() || character.aliases.trim() || "未填写阵营 / 别名"}
                  </span>
                  {character.tags.length > 0 && (
                    <span className="novel-row-tags" aria-hidden="true">
                      {character.tags.slice(0, 3).map((tag) => (
                        <span key={tag}>{tag}</span>
                      ))}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
            </ul>
            )}
            {listState === "empty" && (
              <div className="novel-empty-guide">
                <p className="novel-empty-guide-title">还没有人物</p>
                <p className="novel-empty-guide-hint">
                  用上方「新建人物」创建第一条档案，记录姓名、阵营、动机与人物关系。
                </p>
              </div>
            )}
            {listState === "filtered" && (
              <EmptyState
                className="novel-empty-panel"
                framed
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

        {!editorOpen && listState === "error" && (
          <p className="novel-empty-note is-error">人物列表读取失败，请在左侧重试。</p>
        )}

        {!editorOpen && listState === "empty" && (
          <p className="novel-empty-note">
            还没有人物档案。创建后会在这里显示完整资料、人物关系与出场章节。
          </p>
        )}

        {!editorOpen && listState === "filtered" && (
          <p className="novel-empty-note">当前搜索没有匹配的人物，清空搜索后可从左侧选择查看。</p>
        )}

        {!editorOpen && listState === "ready" && (
          <EmptyState
            className="novel-empty-detail"
            icon={<Users size={18} />}
            title="选择一个人物"
            hint="从左侧选择人物查看档案、关系与出场章节。"
          />
        )}

        {editorOpen && (
          <>
            <div className="novel-detail-head">
              <div className="novel-detail-identity">
                <span className="novel-avatar-xl" aria-hidden="true">
                  {draft.name.trim().slice(0, 1) || "?"}
                </span>
                <div className="novel-detail-title-group">
                  <span className="novel-eyebrow">{creating ? "新建人物" : "人物档案"}</span>
                  <strong className="novel-detail-title">{draft.name.trim() || "未命名人物"}</strong>
                  <span className="novel-detail-chips">
                    <span className="novel-chip">{CHARACTER_STATUS_LABELS[draft.status]}</span>
                    {draft.faction.trim() && <span className="novel-chip">{draft.faction.trim()}</span>}
                    {draft.tags.slice(0, 2).map((tag) => (
                      <span key={tag} className="novel-chip novel-chip-sm">{tag}</span>
                    ))}
                  </span>
                </div>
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

            {selectedId && !creating && (
              <div className="novel-profile-metrics" aria-label="人物档案指标">
                <div className="novel-profile-metric">
                  <span className="novel-metric-symbol" data-tone="accent" aria-hidden="true">
                    <Users size={16} />
                  </span>
                  <div>
                    <strong>{appearedChapters} 章</strong>
                    <span>出场章节</span>
                    <small>{entityRefs.length > 0 ? `共 ${entityRefs.length} 条出场记录` : "尚未关联章节"}</small>
                  </div>
                </div>
                <div className="novel-profile-metric">
                  <span className="novel-metric-symbol" data-tone="violet" aria-hidden="true">
                    <Waypoints size={16} />
                  </span>
                  <div>
                    <strong>{relations.length} 条</strong>
                    <span>人物关系</span>
                    <small>双向可查，不复制档案</small>
                  </div>
                </div>
                <div className="novel-profile-metric">
                  <span className="novel-metric-symbol" data-tone="blue" aria-hidden="true">
                    <Link2 size={16} />
                  </span>
                  <div>
                    <strong>{entityRefs.length} 条</strong>
                    <span>章节引用</span>
                    <small>{appearedChapters > 0 ? `分布在 ${appearedChapters} 个章节` : "可在下方添加"}</small>
                  </div>
                </div>
                <div className="novel-profile-metric">
                  <span className="novel-metric-symbol" data-tone="green" aria-hidden="true">
                    <Tags size={16} />
                  </span>
                  <div>
                    <strong>{CHARACTER_STATUS_LABELS[draft.status]}</strong>
                    <span>当前状态</span>
                    <small>{draft.tags.length > 0 ? draft.tags.slice(0, 3).join(" · ") : "尚未添加标签"}</small>
                  </div>
                </div>
              </div>
            )}
            <div className="novel-form novel-form--profile">
              <div className="novel-profile-sections">
                <div className="novel-profile-wide">
                  <FormSection
                    title="基础资料"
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
                    </div>
                  </FormSection>
                </div>

                <FormSection
                  title="人物简介"
                  description="一句话说明这个人是谁、在故事里做什么。"
                >
                  <Field label="简介" htmlFor="novel-char-intro">
                    <textarea
                      id="novel-char-intro"
                      className="novel-textarea"
                      disabled={archived || saving}
                      rows={4}
                      value={draft.intro}
                      onChange={(event) => setDraft({ ...draft, intro: event.target.value })}
                    />
                  </Field>
                </FormSection>

                <FormSection title="成长背景" description="出身、经历与关键转折；纯文本保存。">
                  <Field label="背景经历" htmlFor="novel-char-background">
                    <textarea
                      id="novel-char-background"
                      className="novel-textarea"
                      disabled={archived || saving}
                      rows={5}
                      value={draft.background}
                      onChange={(event) => setDraft({ ...draft, background: event.target.value })}
                    />
                  </Field>
                </FormSection>

                <FormSection title="外貌与性格" description="可被正文直接引用的外部特征与行为倾向。">
                  <Field label="外貌与性格" htmlFor="novel-char-appearance">
                    <textarea
                      id="novel-char-appearance"
                      className="novel-textarea"
                      disabled={archived || saving}
                      rows={4}
                      value={draft.appearance}
                      onChange={(event) => setDraft({ ...draft, appearance: event.target.value })}
                    />
                  </Field>
                </FormSection>

                <FormSection title="主要动机" description="目标、顾虑与不愿说出口的欲望。">
                  <Field label="目标与动机" htmlFor="novel-char-motivation">
                    <textarea
                      id="novel-char-motivation"
                      className="novel-textarea"
                      disabled={archived || saving}
                      rows={4}
                      value={draft.motivation}
                      onChange={(event) => setDraft({ ...draft, motivation: event.target.value })}
                    />
                  </Field>
                </FormSection>

                <div className="novel-profile-wide">
                  <FormSection title="备注" description="不属于以上分类的补充信息。">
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
                  </FormSection>
                </div>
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

            {selectedId && (
              <>
                <section className="novel-section" aria-label="人物关系">
              <header className="novel-section-head">
                <h3 className="novel-section-title">人物关系</h3>
                <span className="novel-count">{relations.length} 条</span>
              </header>
              {relations.length === 0 ? (
                <p className="novel-empty-hint">还没有关系记录。可把当前人物与其他人物关联，关系会双向可查。</p>
              ) : (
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
              </>
            )}
          </>
        )}
        </div>
      </WorkspaceSplit>
    </div>
  );
}

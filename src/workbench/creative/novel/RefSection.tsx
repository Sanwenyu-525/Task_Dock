//! 章节引用区块：人物 / 设定 关联到真实章节，可查看、可解绑。
//!
//! 解绑只删除引用行，不删除人物、设定或章节（后端事务保证，前端不提供删除实体入口）。
//!
//! ## 异步隔离（2026-11-23 修复）
//! 章节列表与引用列表是**两条独立的请求链**，各自持有请求序号、loading 与 error：
//! - 旧实现共用一个 `seqRef`，初次挂载时两个 effect 先后启动，后发的请求会让先发的
//!   结果被丢弃（章节列表偶发空白）；
//! - 现在人物/设定切换只会作废引用列表，不会连章节列表一起作废；
//! - 卸载、切换项目、切换人物都会让在途结果失效，旧结果绝不写进当前界面；
//! - 章节加载失败必须显示错误 + 独立重试，不能渲染成「没有章节」。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Select, type SelectOption } from "../../../components/ui";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import {
  novelChapterList,
  novelEntityRefAdd,
  novelEntityRefDelete,
  novelEntityRefList,
  novelVolumeList,
} from "./ipc";
import {
  APPEARANCE_TYPE_LABELS,
  APPEARANCE_TYPE_ORDER,
  type AppearanceType,
  type NovelEntityRef,
} from "./types";
import { buildTimelineChapterOptions, refChapterLabel, refChapterAvailability, type ChapterOption } from "./chapterLabels";
import { readNovelDirectory } from "./readNovelDirectory";
import { NovelChapterPicker } from "./NovelChapterPicker";
import { errorText, LoadError } from "./shared";
import type { CreativeNoticeKind } from "../types";

interface RefSectionProps {
  projectId: string;
  entityType: "character" | "worldview";
  entityId: string | null;
  disabled: boolean;
  onNotice: (kind: CreativeNoticeKind, text: string) => void;
  /** 区块标题：人物页为「出场章节」，设定页为「关联章节」。 */
  title?: string;
  /** 引用列表变化时把当前条目的章节引用交给上层，用于档案页头指标。 */
  onRefsChange?: (refs: NovelEntityRef[]) => void;
  /** 从真实引用打开正文；查看章节不受归档只读限制。 */
  onOpenChapter?: (chapterId: string) => void;
  onEditPendingChange?: (pending: boolean) => void;
}

const APPEARANCE_OPTIONS: SelectOption<AppearanceType>[] = APPEARANCE_TYPE_ORDER.map(
  (value) => ({ value, label: APPEARANCE_TYPE_LABELS[value] }),
);
const EXTERNAL_KINDS = ["novel.chapter", "novel.volume", "novel.entity_refs", "novel.character", "novel.worldview"];

export function RefSection({
  projectId,
  entityType,
  entityId,
  disabled,
  onNotice,
  title,
  onRefsChange,
  onOpenChapter,
  onEditPendingChange,
}: RefSectionProps) {
  const [refs, setRefs] = useState<NovelEntityRef[]>([]);
  const [refsRevision, setRefsRevision] = useState<number>();
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);

  const [chapters, setChapters] = useState<ChapterOption[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(true);
  const [chaptersError, setChaptersError] = useState<string | null>(null);

  const [selectedChapterId, setSelectedChapterId] = useState<string | "">("");
  const [appearance, setAppearance] = useState<AppearanceType>("on_stage");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const hasInput = Boolean(selectedChapterId || note || appearance !== "on_stage");
  useEffect(() => { onEditPendingChange?.(busy || hasInput); }, [busy, hasInput, onEditPendingChange]);
  useEffect(() => () => onEditPendingChange?.(false), [onEditPendingChange]);
  const writingRef = useRef(false);

  const mountedRef = useRef(true);
  /** 当前界面真正对应的范围；异步结果回来时必须逐项比对。 */
  const scopeRef = useRef({ projectId, entityType, entityId });
  // Chapter candidates are scoped to the project, independently of the
  // selected character/setting; a return to the old project is a new scope.
  const chapterScope = useRef({ projectId });
  const chapterReadReady = useRef(false);
  if (chapterScope.current.projectId !== projectId) {
    chapterScope.current = { projectId };
    chapterReadReady.current = false;
  }
  const refReadReady = useRef(false);
  if (scopeRef.current.projectId !== projectId || scopeRef.current.entityType !== entityType || scopeRef.current.entityId !== entityId) {
    scopeRef.current = { projectId, entityType, entityId };
    refReadReady.current = false;
  }
  /** 上层指标回调：用 ref 保存最新函数，避免把 loadRefs 的依赖搅进父组件。 */
  const onRefsChangeRef = useRef(onRefsChange);
  onRefsChangeRef.current = onRefsChange;
  /** 章节列表与引用列表各自独立序号，互不作废。 */
  const chapterSeqRef = useRef(0);
  const refsSeqRef = useRef(0);

  const isCharacter = entityType === "character";
  const sectionTitle = title ?? (isCharacter ? "出场章节" : "关联章节");

  // 卸载保护：两个序号都作废，在途回调不再写已卸载组件。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      chapterSeqRef.current += 1;
      refsSeqRef.current += 1;
    };
  }, []);

  // 切换项目：先作废两条链，再清掉与新项目无关的状态（顺序早于加载 effect）。
  useEffect(() => {
    chapterSeqRef.current += 1;
    refsSeqRef.current += 1;
    setChapters([]);
    setChaptersError(null);
    setChaptersLoading(true);
    setRefs([]);
    setRefsError(null);
    setRefsLoading(false);
    setSelectedChapterId("");
    setNote("");
    setAppearance("on_stage");
  }, [projectId]);

  const loadChapters = useCallback(async () => {
    const scope = chapterScope.current;
    if (!mountedRef.current || scope.projectId !== projectId) return;
    const token = ++chapterSeqRef.current;
    const current = () => mountedRef.current && token === chapterSeqRef.current && chapterScope.current === scope;
    chapterReadReady.current = false;
    setChaptersLoading(true);
    try {
      // Only accept the complete, token-validated active chapter directory;
      // the same snapshot supplies the volumes and the remaining page tokens.
      const directory = await readNovelDirectory(scope.projectId, novelChapterList, novelVolumeList, current);
      if (!current()) return;
      setChapters(buildTimelineChapterOptions(directory.chapters, directory.volumes));
      chapterReadReady.current = true;
      setChaptersError(null);
    } catch (error) {
      if (!current()) return;
      // Keep the selected ID and note for a retry, but do not offer a partial
      // page or authorize a write with an unverified directory.
      setChapters([]);
      setChaptersError(errorText(error));
    } finally {
      if (current()) setChaptersLoading(false);
    }
  }, [projectId]);

  const loadRefs = useCallback(async () => {
    const scope = scopeRef.current;
    const token = ++refsSeqRef.current;
    refReadReady.current = false;
    if (!scope.entityId) {
      setRefs([]);
      setRefsRevision(undefined);
      setRefsError(null);
      setRefsLoading(false);
      onRefsChangeRef.current?.([]);
      return;
    }
    setRefsLoading(true);
    try {
      const result = await novelEntityRefList(scope.projectId, scope.entityType, scope.entityId);
      if (!mountedRef.current || token !== refsSeqRef.current) return;
      if (scopeRef.current !== scope) return;
      if (!result || !Array.isArray(result.refs)) throw new Error("章节引用响应不完整");
      refReadReady.current = true;
      setRefs(result.refs);
      const version = result.refsRevision;
      const valid = Number.isSafeInteger(version) && version >= 0;
      setRefsRevision(valid ? version : undefined);
      setRefsError(valid ? null : "引用版本缺失，请重新读取后再修改");
      onRefsChangeRef.current?.(result.refs ?? []);
    } catch (error) {
      if (!mountedRef.current || token !== refsSeqRef.current || scopeRef.current !== scope) return;
      setRefsRevision(undefined);
      setRefsError(errorText(error));
    } finally {
      if (mountedRef.current && token === refsSeqRef.current) setRefsLoading(false);
    }
  }, []);

  // 项目切换或外部卷章提交时重载；切换人物不重新拉取，也不作废在途章节请求。
  useEffect(() => {
    void loadChapters();
  }, [loadChapters]);

  // 引用列表随项目 + 实体变化重载，并清空添加表单。
  useEffect(() => {
    setSelectedChapterId("");
    setNote("");
    setAppearance("on_stage");
    void loadRefs();
  }, [loadRefs, projectId, entityType, entityId]);

  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    void loadChapters();
    void loadRefs();
  }, busy);

  useEffect(() => {
    if (!selectedChapterId || chaptersLoading || chaptersError || !chapterReadReady.current) return;
    if (chapters.some((chapter) => chapter.id === selectedChapterId)) return;
    setSelectedChapterId("");
    onNotice("info", "所选章节已不可用，请重新选择；引用备注已保留");
  }, [chapters, chaptersLoading, chaptersError, selectedChapterId, onNotice]);

  const chapterOptions = useMemo<SelectOption<string>[]>(() => chapters.map((chapter) => ({
    value: chapter.id,
    label: chapter.label,
  })), [chapters]);
  const selectedChapterAvailable = chapters.some((chapter) => chapter.id === selectedChapterId);
  const versionUnavailable = refsLoading || !refReadReady.current || refsRevision === undefined;
  const currentScope = (target: typeof scopeRef.current) => mountedRef.current && target === scopeRef.current;
  const refInScope = (ref: NovelEntityRef) => Boolean(scopeRef.current.entityId &&
    ref.projectId === scopeRef.current.projectId && ref.entityType === scopeRef.current.entityType &&
    ref.entityId === scopeRef.current.entityId);
  const canOpenChapter = (ref: NovelEntityRef) => refReadReady.current && !refsLoading && refInScope(ref) &&
    refChapterAvailability(ref) === null;

  function openChapter(ref: NovelEntityRef) {
    if (!mountedRef.current || writingRef.current || !canOpenChapter(ref)) return;
    onOpenChapter?.(ref.chapterId);
  }

  async function addRef() {
    if (!entityId || disabled || busy || writingRef.current || versionUnavailable || !chapterReadReady.current || chaptersLoading || chaptersError) return;
    if (!selectedChapterAvailable) {
      onNotice("error", "请先选择要关联的章节");
      return;
    }
    const target = scopeRef.current;
    writingRef.current = true;
    setBusy(true);
    try {
      await novelEntityRefAdd({
        projectId,
        entityType,
        entityId,
        expectedRevision: refsRevision,
        chapterId: selectedChapterId,
        note: note.trim() || null,
        appearanceType: isCharacter ? appearance : null,
      });
      if (!currentScope(target)) return;
      onNotice("ok", isCharacter ? "已加入本章出场记录" : "已关联章节");
      setSelectedChapterId("");
      setNote("");
      setAppearance("on_stage");
      // 只刷新引用列表；章节候选没有变化，不重复读取。
      await loadRefs();
    } catch (error) {
      if (!currentScope(target)) return;
      const message = errorText(error);
      onNotice(
        "error",
        message.includes("已存在")
          ? "该章节已经关联过当前条目，无需重复添加"
          : `关联失败：${message}`,
      );
    } finally {
      writingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  async function removeRef(ref: NovelEntityRef) {
    if (disabled || busy || writingRef.current || versionUnavailable || !refInScope(ref)) return;
    const target = scopeRef.current;
    writingRef.current = true;
    setBusy(true);
    try {
      await novelEntityRefDelete(ref.id, refsRevision);
      if (!currentScope(target)) return;
      onNotice("ok", "已解除章节关联；人物/设定与章节本身均保留");
      await loadRefs();
    } catch (error) {
      if (!currentScope(target)) return;
      onNotice("error", `解绑失败：${errorText(error)}`);
    } finally {
      writingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <section className="novel-section" aria-label={sectionTitle}>
      <header className="novel-section-head">
        <h3 className="novel-section-title">{sectionTitle}</h3>
        <span className="novel-count">{refs.length} 章</span>
        {isCharacter && (
          <span className="novel-meta">出现类型记录在本章，不修改人物档案</span>
        )}
      </header>

      {!entityId && (
        <p className="novel-empty-hint">先保存当前条目后，再把它关联到章节。</p>
      )}

      {entityId && !disabled && (
        <div className="novel-ref-add">
          <NovelChapterPicker
            value={selectedChapterId}
            options={chapterOptions}
            onChange={(value) => {
              if (chapterReadReady.current && !writingRef.current && chapters.some(row => row.id === value)) setSelectedChapterId(value);
            }}
            placeholder={
              chaptersLoading
                ? "章节加载中…"
                : chaptersError
                  ? "章节读取失败"
                  : chapters.length === 0
                    ? "还没有章节"
                    : "选择章节"
            }
            ariaLabel="选择关联章节"
            disabled={busy || chaptersLoading || !chapterReadReady.current || chapters.length === 0}
          />
          {isCharacter && (
            <Select
              value={appearance}
              options={APPEARANCE_OPTIONS}
              onChange={setAppearance}
              ariaLabel="人物出现类型"
              disabled={busy}
            />
          )}
          <input
            type="text"
            className="novel-input"
            value={note}
            disabled={busy}
            placeholder={isCharacter ? "本章表现 / 状态变化（可选）" : "本章场景用途（可选）"}
            aria-label="引用备注"
            onChange={(event) => setNote(event.target.value)}
          />
          <button
            type="button"
            className="novel-btn"
            disabled={busy || versionUnavailable || !chapterReadReady.current || chaptersLoading || !!chaptersError || !selectedChapterAvailable}
            onClick={() => void addRef()}
          >
            {busy ? "保存中…" : "关联章节"}
          </button>
          {onEditPendingChange && hasInput && <button type="button" className="novel-btn-ghost" disabled={busy}
            onClick={() => { setSelectedChapterId(""); setNote(""); setAppearance("on_stage"); }}>取消引用输入</button>}
        </div>
      )}

      {/* 章节读取失败：独立错误 + 独立重试，不占位成空列表。 */}
      {chaptersError && (
        <LoadError
          message={`章节列表读取失败：${chaptersError}`}
          onRetry={() => void loadChapters()}
        />
      )}
      {!chaptersError && !chaptersLoading && chapterReadReady.current && chapters.length === 0 && entityId && (
        <p className="novel-empty-hint">
          这本书还没有章节。先到「正文」新建章节，再回来记录出场位置。
        </p>
      )}

      {refsError && <LoadError message={`出场记录读取失败：${refsError}`} onRetry={() => void loadRefs()} />}
      {refsLoading && refs.length === 0 && <p className="novel-muted">加载出场记录…</p>}

      {!refsError && !refsLoading && refs.length === 0 && entityId && (
        <p className="novel-empty-hint">
          {isCharacter
            ? "还没有出场记录。把当前人物关联到章节后，可按章节回查实际出场与仅提及。"
            : "还没有关联章节。把当前设定关联到章节后，写作时可按章节回查场景用途。"}
        </p>
      )}

      {refs.length > 0 && (
        <ul className="novel-ref-list">
          {refs.map((ref) => (
            <li key={ref.id} className="novel-ref-row">
              {onOpenChapter && canOpenChapter(ref) ? (
                <button
                  type="button"
                  className="novel-btn-ghost novel-ref-title"
                  data-tip={`打开正文：${refChapterLabel(ref)}`}
                  aria-label={`打开「${refChapterLabel(ref)}」正文`}
                  disabled={busy}
                  onClick={() => openChapter(ref)}
                >
                  {refChapterLabel(ref)}
                </button>
              ) : (
                <span className="novel-ref-title" data-tip={refChapterLabel(ref)}>
                  {refChapterLabel(ref)}
                </span>
              )}
              {refChapterAvailability(ref) && <span className="novel-meta">{refChapterAvailability(ref)}</span>}
              {isCharacter && ref.appearanceType && (
                <span
                  className="novel-chip novel-chip-sm"
                  data-appearance={ref.appearanceType}
                >
                  {APPEARANCE_TYPE_LABELS[ref.appearanceType]}
                </span>
              )}
              {ref.note ? <span className="novel-ref-note">{ref.note}</span> : null}
              <button
                type="button"
                className="novel-btn-ghost"
                disabled={disabled || busy || versionUnavailable || !refInScope(ref)}
                onClick={() => void removeRef(ref)}
                aria-label={`解除与「${refChapterLabel(ref)}」的关联`}
              >
                解绑
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

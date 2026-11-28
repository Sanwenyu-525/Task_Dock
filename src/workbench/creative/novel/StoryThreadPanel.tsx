//! 小说 Phase 3「伏笔与线索 / Story Thread」模块。
//!
//! 四类条目（伏笔 / 线索 / 悬念 / 未收束剧情）共享一套状态与关联模型；
//! 设置位置、预期回收、实际回收分开记录。章节写完只产生「检查提醒」，
//! 不会自动把条目改成已回收——状态只能由作者在表单里显式保存。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Link2, Plus, Search, Trash2 } from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelCharacterList,
  novelScenePlanningSnapshot,
  novelStoryPlanningSnapshot,
  novelStoryThreadDelete,
  novelStoryThreadLinksSet,
  novelStoryThreadSave,
  novelStoryThreadSnapshot,
  novelTimelineSnapshot,
} from "./ipc";
import type { NovelChapterSummary, NovelCharacter } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";
import type {
  ArcFieldErrors,
  NovelStoryThread,
  NovelStoryThreadSnapshot,
  StoryThreadDraft,
  StoryThreadLinkDraft,
  ThreadKind,
  ThreadLinkRole,
  ThreadStatus,
  ThreadTargetType,
} from "./arcsThreads";
import {
  THREAD_KIND_LABELS,
  THREAD_KINDS,
  THREAD_LINK_ROLE_LABELS,
  THREAD_LINK_ROLES,
  THREAD_STATUS_LABELS,
  THREAD_STATUSES,
  THREAD_TARGET_TYPE_LABELS,
  THREAD_WARNING_LABELS,
  emptyThreadDraft,
  filterStoryThreads,
  statusHistoryForThread,
  threadDraftFrom,
  threadTargetTypesForRole,
  validateThreadDraft,
  warningsForThread,
} from "./arcsThreads";
import { Field, FormSection, LoadError, errorText } from "./shared";

const THREAD_KIND_OPTIONS: SelectOption<ThreadKind>[] = THREAD_KINDS.map((kind) => ({
  value: kind,
  label: THREAD_KIND_LABELS[kind],
}));
const THREAD_STATUS_OPTIONS: SelectOption<ThreadStatus>[] = THREAD_STATUSES.map((status) => ({
  value: status,
  label: THREAD_STATUS_LABELS[status],
}));
const IMPORTANCE_OPTIONS: SelectOption<string>[] = ["1", "2", "3", "4", "5"].map((value) => ({
  value,
  label: `${value} 级`,
}));

type ThreadData = {
  threads: NovelStoryThread[];
  links: NovelStoryThreadSnapshot["links"];
  statusHistory: NovelStoryThreadSnapshot["statusHistory"];
  warnings: NovelStoryThreadSnapshot["warnings"];
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  events: NovelTimelineEvent[];
  plotlines: NovelPlotline[];
  outlineNodes: NovelOutlineNode[];
};

function useThreadData(projectId: string) {
  const [data, setData] = useState<ThreadData>({
    threads: [],
    links: [],
    statusHistory: [],
    warnings: [],
    chapters: [],
    scenes: [],
    events: [],
    plotlines: [],
    outlineNodes: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  async function load(showSpinner = false) {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const [snapshot, chapters, scenes, timeline, planning] = await Promise.all([
        novelStoryThreadSnapshot(projectId),
        novelChapterList(projectId),
        novelScenePlanningSnapshot(projectId),
        novelTimelineSnapshot(projectId),
        novelStoryPlanningSnapshot(projectId),
      ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setData({
        threads: snapshot.threads,
        links: snapshot.links,
        statusHistory: snapshot.statusHistory,
        warnings: snapshot.warnings,
        chapters: chapters.chapters,
        scenes: scenes.scenes,
        events: timeline.events,
        plotlines: planning.plotlines,
        outlineNodes: planning.nodes,
      });
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return { ...data, loading, loadError, reload: () => load(false) };
}

type ThreadDataState = ThreadData & {
  loading: boolean;
  loadError: string | null;
  reload: () => Promise<void>;
};

function threadTargetOptions(
  targetType: Exclude<ThreadTargetType, "character">,
  data: ThreadDataState,
): Array<{ id: string; name: string }> {
  switch (targetType) {
    case "chapter":
      return data.chapters.map((item) => ({ id: item.id, name: item.title }));
    case "scene":
      return data.scenes.map((item) => ({
        id: item.id,
        name: `${item.title}（${
          data.chapters.find((chapter) => chapter.id === item.chapterId)?.title ?? "未归章"
        }）`,
      }));
    case "plotline":
      return data.plotlines.map((item) => ({ id: item.id, name: item.name }));
    default:
      return data.events.map((item) => ({ id: item.id, name: item.title }));
  }
}

/** 人物关联候选单页条数：超过即提示继续输入关键词，不一次性铺开全量目录。 */
const CHARACTER_CANDIDATE_LIMIT = 50;
/** 服务端搜索防抖：连续输入只发最后一次。 */
const SEARCH_DEBOUNCE_MS = 300;

interface CharacterCandidateState {
  status: "idle" | "loading" | "ready" | "error";
  items: NovelCharacter[];
  total: number;
  truncated: boolean;
  error: string | null;
}

const IDLE_CANDIDATES: CharacterCandidateState = {
  status: "idle",
  items: [],
  total: 0,
  truncated: false,
  error: null,
};

/**
 * 线索关联里的人物候选：服务端按姓名 / 别名 / 标签检索，独立代次序号防止
 * 快速输入时旧响应覆盖新结果；已选人物由快照 `targetName` 回显，不因过滤清空。
 */
function useThreadCharacterSearch(projectId: string) {
  const [keyword, setKeyword] = useState("");
  const [state, setState] = useState<CharacterCandidateState>(IDLE_CANDIDATES);
  const [retryTick, setRetryTick] = useState(0);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const trimmed = keyword.trim();
    const timer = setTimeout(async () => {
      const token = ++seqRef.current;
      setState((prev) => ({ ...prev, status: "loading", error: null }));
      try {
        // 空关键词取首页一页；有关键词走服务端检索。两者都只取一页，不全量铺开。
        const result = await novelCharacterList(projectId, trimmed || undefined, {
          limit: CHARACTER_CANDIDATE_LIMIT,
        });
        if (!mountedRef.current || token !== seqRef.current) return;
        const rows = result.characters ?? [];
        const total = result.total ?? rows.length;
        setState({
          status: "ready",
          items: rows,
          total,
          truncated:
            rows.length >= CHARACTER_CANDIDATE_LIMIT || result.truncated || total > rows.length,
          error: null,
        });
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setState({
          status: "error",
          items: [],
          total: 0,
          truncated: false,
          error: errorText(error),
        });
      }
    }, trimmed ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [keyword, projectId, retryTick]);

  return {
    keyword,
    setKeyword,
    state,
    retry: () => setRetryTick((tick) => tick + 1),
  };
}

function ThreadFields({
  draft,
  setDraft,
  archived,
  saving,
  errors,
}: {
  draft: StoryThreadDraft;
  setDraft: (draft: StoryThreadDraft) => void;
  archived: boolean;
  saving: boolean;
  errors: ArcFieldErrors;
}) {
  return (
    <>
      <div className="novel-field-grid">
        <Field label="条目标题" htmlFor="thread-title">
          <input
            id="thread-title"
            className="novel-input"
            value={draft.title}
            disabled={archived || saving}
            aria-invalid={Boolean(errors.threadTitle)}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          {errors.threadTitle && (
            <span className="novel-field-error">{errors.threadTitle}</span>
          )}
        </Field>
        <Field label="条目类型">
          <Select
            ariaLabel="线索条目类型"
            value={draft.threadKind}
            options={THREAD_KIND_OPTIONS}
            disabled={archived || saving}
            onChange={(threadKind) => setDraft({ ...draft, threadKind })}
          />
        </Field>
        <Field label="状态">
          <Select
            ariaLabel="线索条目状态"
            value={draft.status}
            options={THREAD_STATUS_OPTIONS}
            disabled={archived || saving}
            onChange={(status) => setDraft({ ...draft, status })}
          />
        </Field>
        <Field label="重要度">
          <Select
            ariaLabel="线索重要度"
            value={String(draft.importance)}
            options={IMPORTANCE_OPTIONS}
            disabled={archived || saving}
            onChange={(value) => setDraft({ ...draft, importance: Number(value) })}
          />
        </Field>
      </div>
      <Field label="条目说明" htmlFor="thread-description">
        <textarea
          id="thread-description"
          className="novel-textarea"
          rows={3}
          value={draft.description}
          disabled={archived || saving}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />
      </Field>
      <div className="novel-field-grid">
        <Field label="预期回收说明" htmlFor="thread-expected">
          <textarea
            id="thread-expected"
            className="novel-textarea"
            rows={2}
            value={draft.expectedPayoff}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, expectedPayoff: event.target.value })}
          />
        </Field>
        <Field label="实际回收说明" htmlFor="thread-actual">
          <textarea
            id="thread-actual"
            className="novel-textarea"
            rows={2}
            value={draft.actualPayoff}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, actualPayoff: event.target.value })}
          />
        </Field>
      </div>
      <Field
        label="状态变更说明"
        htmlFor="thread-status-reason"
        hint="仅状态变化时写入历史；不会自动改状态"
      >
        <input
          id="thread-status-reason"
          className="novel-input"
          value={draft.statusReason}
          disabled={archived || saving}
          onChange={(event) => setDraft({ ...draft, statusReason: event.target.value })}
        />
        {errors.statusReason && (
          <span className="novel-field-error">{errors.statusReason}</span>
        )}
      </Field>
    </>
  );
}

function ThreadLinksEditor({
  projectId,
  thread,
  links,
  setLinks,
  data,
  archived,
  saving,
  onSave,
}: {
  projectId: string;
  thread: NovelStoryThread | null;
  links: StoryThreadLinkDraft[];
  setLinks: (links: StoryThreadLinkDraft[]) => void;
  data: ThreadDataState;
  archived: boolean;
  saving: boolean;
  onSave: () => void;
}) {
  const charSearch = useThreadCharacterSearch(projectId);

  function toggle(role: ThreadLinkRole, targetType: ThreadTargetType, targetId: string) {
    const exists = links.some(
      (link) =>
        link.role === role && link.targetType === targetType && link.targetId === targetId,
    );
    if (exists) {
      setLinks(
        links.filter(
          (link) =>
            !(
              link.role === role &&
              link.targetType === targetType &&
              link.targetId === targetId
            ),
        ),
      );
      return;
    }
    setLinks([...links, { role, targetType, targetId, note: "" }]);
  }

  if (!thread) {
    return null;
  }

  // 已选人物按快照 targetName 回显；服务端候选只补未选中的人物，不覆盖已选。
  const selectedCharLinks = data.links.filter(
    (link) => link.threadId === thread.id && link.targetType === "character",
  );
  const selectedCharIds = new Set(
    links.filter((link) => link.targetType === "character").map((link) => link.targetId),
  );
  const echoCharOptions = selectedCharLinks.map((link) => ({
    id: link.targetId,
    name: link.targetName || link.targetId,
  }));
  const echoCharIds = new Set(echoCharOptions.map((option) => option.id));
  const characterOptions = [
    ...echoCharOptions,
    ...charSearch.state.items
      .filter((item) => !selectedCharIds.has(item.id) && !echoCharIds.has(item.id))
      .map((item) => ({ id: item.id, name: item.name })),
  ];

  return (
    <FormSection
      title="位置与证据"
      description="设置位置 / 预期回收 / 实际回收只允许章节或场景；相关对象可指人物、剧情线、时间事件。"
    >
      <div className="novel-thread-link-groups">
        {THREAD_LINK_ROLES.map((role) => {
          const selectedCount = links.filter((link) => link.role === role).length;
          return (
            <details key={role} className="novel-thread-link-group" open={role !== "evidence"}>
              <summary>
                <span>{THREAD_LINK_ROLE_LABELS[role]}</span>
                <em>{selectedCount > 0 ? `已选 ${selectedCount}` : "未选择"}</em>
              </summary>
              {threadTargetTypesForRole(role).map((targetType) => {
                const options =
                  targetType === "character"
                    ? characterOptions
                    : threadTargetOptions(targetType, data);
                const isCharacter = targetType === "character";
                return (
                  <div key={targetType} className="novel-thread-link-type">
                    <strong>{THREAD_TARGET_TYPE_LABELS[targetType]}</strong>
                    {isCharacter && (
                      <div className="novel-thread-search">
                        <Search size={13} />
                        <input
                          type="search"
                          className="novel-input"
                          value={charSearch.keyword}
                          disabled={archived || saving}
                          placeholder="搜索姓名 / 别名 / 标签"
                          aria-label="搜索关联人物"
                          onChange={(event) => charSearch.setKeyword(event.target.value)}
                        />
                      </div>
                    )}
                    {isCharacter && charSearch.state.status === "loading" && (
                      <span className="novel-muted">正在搜索…</span>
                    )}
                    {isCharacter && charSearch.state.status === "error" && (
                      <LoadError
                        message={`搜索失败：${charSearch.state.error ?? "未知错误"}`}
                        onRetry={charSearch.retry}
                      />
                    )}
                    {options.length === 0 ? (
                      <span className="novel-muted">
                        {isCharacter &&
                        charSearch.keyword.trim() &&
                        charSearch.state.status === "ready"
                          ? "没有匹配的人物。"
                          : `暂无可选${THREAD_TARGET_TYPE_LABELS[targetType]}`}
                      </span>
                    ) : (
                      <div className="novel-thread-options">
                        {options.map((option) => {
                          const checked = links.some(
                            (link) =>
                              link.role === role &&
                              link.targetType === targetType &&
                              link.targetId === option.id,
                          );
                          return (
                            <label key={option.id} className="novel-check novel-check-compact">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={archived || saving}
                                onChange={() => toggle(role, targetType, option.id)}
                              />
                              {option.name}
                            </label>
                          );
                        })}
                      </div>
                    )}
                    {isCharacter &&
                      charSearch.state.status === "ready" &&
                      charSearch.state.items.length > 0 && (
                        <p className="novel-meta">
                          已加载 {charSearch.state.items.length} / 共 {charSearch.state.total}
                        </p>
                      )}
                    {isCharacter && charSearch.state.truncated && (
                      <p className="novel-meta">
                        仅显示匹配前 {CHARACTER_CANDIDATE_LIMIT} 条，请继续输入关键词。
                      </p>
                    )}
                  </div>
                );
              })}
            </details>
          );
        })}
      </div>
      <div className="novel-form-actions">
        <button
          type="button"
          className="novel-btn novel-btn-primary"
          disabled={archived || saving}
          onClick={onSave}
        >
          {saving ? "保存中…" : "保存关联"}
        </button>
        <span className="novel-meta">共 {links.length} 条关联，最多 100 条。</span>
      </div>
    </FormSection>
  );
}

function ThreadWarnings({
  thread,
  data,
}: {
  thread: NovelStoryThread;
  data: ThreadDataState;
}) {
  const warnings = warningsForThread(data.warnings, thread.id);
  if (warnings.length === 0) return null;
  return (
    <section className="novel-thread-warnings" aria-label="线索提醒">
      <header className="novel-arc-section-head">
        <div>
          <h3>检查提醒</h3>
          <p className="novel-meta">只提示，不自动改状态；确认后再保存。</p>
        </div>
        <AlertTriangle size={15} />
      </header>
      <ul>
        {warnings.map((warning, index) => (
          <li key={`${warning.kind}-${warning.linkId ?? index}`}>
            <strong>{THREAD_WARNING_LABELS[warning.kind] ?? warning.kind}</strong>
            <span>{warning.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ThreadHistory({ thread, data }: { thread: NovelStoryThread; data: ThreadDataState }) {
  const history = statusHistoryForThread(data.statusHistory, thread.id);
  if (history.length === 0) return null;
  return (
    <section className="novel-thread-history" aria-label="线索状态历史">
      <header className="novel-arc-section-head">
        <div>
          <h3>状态历史</h3>
          <p className="novel-meta">只在状态变化时追加，原因与当时位置可追溯。</p>
        </div>
      </header>
      <ul>
        {history.slice(0, 8).map((entry) => (
          <li key={entry.id}>
            <span className="novel-thread-history-time">{entry.changedAt.slice(0, 10)}</span>
            <span>
              {entry.fromStatus
                ? `${THREAD_STATUS_LABELS[entry.fromStatus as ThreadStatus] ?? entry.fromStatus} → `
                : ""}
              {THREAD_STATUS_LABELS[entry.toStatus as ThreadStatus] ?? entry.toStatus}
              {entry.reason ? ` · ${entry.reason}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ThreadList({
  threads,
  selectedId,
  onSelect,
  onCreate,
  onDelete,
  archived,
  busy,
}: {
  threads: NovelStoryThread[];
  selectedId: string | null;
  onSelect: (thread: NovelStoryThread) => void;
  onCreate: () => void;
  onDelete: (thread: NovelStoryThread) => void;
  archived: boolean;
  busy: boolean;
}) {
  return (
    <section className="novel-thread-list" aria-label="伏笔与线索列表">
      <header className="novel-arc-list-head">
        <div>
          <h2>伏笔与线索</h2>
          <p className="novel-meta">伏笔 / 线索 / 悬念 / 未收束剧情分开记录。</p>
        </div>
        <button
          type="button"
          className="novel-btn novel-btn-primary"
          disabled={archived || busy}
          onClick={onCreate}
        >
          <Plus size={13} /> 新建
        </button>
      </header>
      {threads.length === 0 ? (
        <EmptyState
          title="没有匹配的条目"
          hint="可以调整类型/状态筛选，或新建一条伏笔。状态不会因章节写完自动改变。"
          action={
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived || busy}
              onClick={onCreate}
            >
              新建条目
            </button>
          }
        />
      ) : (
        <ul className="novel-thread-rows">
          {threads.map((thread) => (
            <li key={thread.id}>
              <button
                type="button"
                className={`novel-thread-row${selectedId === thread.id ? " is-selected" : ""}`}
                aria-label={`线索条目 ${thread.title}`}
                onClick={() => onSelect(thread)}
              >
                <span className={`novel-thread-kind kind-${thread.threadKind}`}>
                  {THREAD_KIND_LABELS[thread.threadKind]}
                </span>
                <span>
                  <strong>{thread.title}</strong>
                  <span className="novel-meta">
                    {THREAD_STATUS_LABELS[thread.status]}
                    {thread.expectedPayoff ? ` · ${thread.expectedPayoff}` : ""}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="novel-icon-btn"
                aria-label={`删除线索条目 ${thread.title}`}
                data-tip="删除条目"
                disabled={archived || busy}
                onClick={() => onDelete(thread)}
              >
                <Trash2 size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function StoryThreadPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const data = useThreadData(projectId);
  const [kind, setKind] = useState<ThreadKind | "all">("all");
  const [status, setStatus] = useState<ThreadStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<StoryThreadDraft>(() => emptyThreadDraft());
  const [links, setLinks] = useState<StoryThreadLinkDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelStoryThread | null>(null);

  const kindOptions = useMemo<SelectOption<ThreadKind | "all">[]>(
    () => [
      { value: "all", label: "全部类型" },
      ...THREAD_KINDS.map((item) => ({ value: item, label: THREAD_KIND_LABELS[item] })),
    ],
    [],
  );
  const statusOptions = useMemo<SelectOption<ThreadStatus | "all">[]>(
    () => [
      { value: "all", label: "全部状态" },
      ...THREAD_STATUSES.map((item) => ({ value: item, label: THREAD_STATUS_LABELS[item] })),
    ],
    [],
  );
  const filtered = useMemo(
    () => filterStoryThreads(data.threads, kind, status, query),
    [data.threads, kind, status, query],
  );
  const selected = data.threads.find((thread) => thread.id === selectedId) ?? null;
  const selectedLinks = useMemo(
    () =>
      data.links
        .filter((link) => link.threadId === selectedId)
        .map((link) => ({
          role: link.role,
          targetType: link.targetType,
          targetId: link.targetId,
          note: link.note,
        })),
    [data.links, selectedId],
  );

  useEffect(() => {
    if (creating) return;
    if (selectedId && !selected) return;
    if (selected) {
      setDraft(threadDraftFrom(selected));
      setLinks(selectedLinks);
      return;
    }
    if (!creating) {
      const first = filtered[0] ?? null;
      if (first) {
        setSelectedId(first.id);
        setDraft(threadDraftFrom(first));
      } else {
        setDraft(emptyThreadDraft());
        setLinks([]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selected?.updatedAt, selectedLinks, filtered, creating]);

  function startCreate() {
    setCreating(true);
    setSelectedId(null);
    setDraft(emptyThreadDraft());
    setLinks([]);
  }

  function selectThread(thread: NovelStoryThread) {
    setCreating(false);
    setSelectedId(thread.id);
    setDraft(threadDraftFrom(thread));
  }

  async function saveThread() {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelStoryThreadSave(
        projectId,
        draft,
        creating ? null : selectedId,
      );
      onNotice("ok", creating ? `已创建「${saved.title}」` : `已保存「${saved.title}」`);
      setCreating(false);
      setSelectedId(saved.id);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function saveLinks() {
    if (!selected) return;
    setSaving(true);
    setSaveError(null);
    try {
      await novelStoryThreadLinksSet(projectId, selected.id, links);
      onNotice("ok", `已保存「${selected.title}」位置与关联`);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteThread() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelStoryThreadDelete(projectId, target.id);
      onNotice("ok", `已删除「${target.title}」`);
      if (selectedId === target.id) {
        setSelectedId(null);
        setCreating(false);
      }
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  const errors = validateThreadDraft(draft);

  return (
    <div className="novel-planning-root novel-thread-root">
      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档，伏笔与线索只读；恢复为进行中后才能新增、编辑、关联或删除。
        </div>
      )}
      {data.loadError && <LoadError message={data.loadError} onRetry={() => void data.reload()} />}
      {data.loading && <p className="novel-muted">加载伏笔与线索…</p>}
      {!data.loading && !data.loadError && (
        <div className="novel-thread-layout">
          <section className="novel-thread-filters" aria-label="线索筛选">
            <div className="novel-thread-filter-grid">
              <Field label="类型">
                <Select
                  ariaLabel="线索类型筛选"
                  value={kind}
                  options={kindOptions}
                  disabled={saving}
                  onChange={(value) => {
                    setKind(value);
                    setSelectedId(null);
                    setCreating(false);
                  }}
                />
              </Field>
              <Field label="状态">
                <Select
                  ariaLabel="线索状态筛选"
                  value={status}
                  options={statusOptions}
                  disabled={saving}
                  onChange={(value) => {
                    setStatus(value);
                    setSelectedId(null);
                    setCreating(false);
                  }}
                />
              </Field>
              <Field label="搜索" htmlFor="thread-query">
                <div className="novel-thread-search">
                  <Search size={13} />
                  <input
                    id="thread-query"
                    className="novel-input"
                    value={query}
                    disabled={saving}
                    placeholder="标题 / 说明 / 预期回收"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
              </Field>
            </div>
          </section>
          <ThreadList
            threads={filtered}
            selectedId={selectedId}
            onSelect={selectThread}
            onCreate={startCreate}
            onDelete={setDeleteTarget}
            archived={archived}
            busy={saving}
          />
          {(selected || creating) && (
            <aside className="novel-thread-detail" aria-label="线索详情">
              <header className="novel-arc-detail-head">
                <div>
                  <p className="novel-meta">{creating ? "新建伏笔/线索" : "条目详情"}</p>
                  <h2>{creating ? "未命名条目" : selected?.title ?? "选择条目"}</h2>
                  {selected && (
                    <p className="novel-meta">
                      {THREAD_KIND_LABELS[selected.threadKind]} ·{" "}
                      {THREAD_STATUS_LABELS[selected.status]} · {selected.importance} 级
                    </p>
                  )}
                </div>
              </header>
              {saveError && (
                <div className="novel-banner novel-banner-error" role="alert">
                  {saveError}
                </div>
              )}
              <FormSection title="条目定义">
                <ThreadFields
                  draft={draft}
                  setDraft={setDraft}
                  archived={archived}
                  saving={saving}
                  errors={errors}
                />
                <div className="novel-form-actions">
                  <button
                    type="button"
                    className="novel-btn novel-btn-primary"
                    disabled={archived || saving}
                    onClick={() => void saveThread()}
                  >
                    {saving ? "保存中…" : creating ? "创建条目" : "保存条目"}
                  </button>
                  {!creating && selected && (
                    <button
                      type="button"
                      className="novel-btn novel-btn-danger"
                      disabled={archived || saving}
                      onClick={() => setDeleteTarget(selected)}
                    >
                      删除条目
                    </button>
                  )}
                </div>
              </FormSection>
              {selected && !creating && (
                <>
                  <ThreadWarnings thread={selected} data={data} />
                  <ThreadLinksEditor
                    projectId={projectId}
                    thread={selected}
                    links={links}
                    setLinks={setLinks}
                    data={data}
                    archived={archived}
                    saving={saving}
                    onSave={() => void saveLinks()}
                  />
                  <ThreadHistory thread={selected} data={data} />
                </>
              )}
            </aside>
          )}
          {!selected && !creating && data.threads.length > 0 && filtered.length > 0 && (
            <aside className="novel-thread-detail novel-timeline-placeholder">
              <p className="novel-muted">从左侧选择一个条目查看状态、位置与关联。</p>
            </aside>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除伏笔/线索？"
        danger
        confirmLabel="删除条目"
        detail={
          deleteTarget
            ? `“${deleteTarget.title}”的设置位置、预期/实际回收关联与状态历史会删除；章节、场景与人物不受影响。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteThread()}
      />
      <div className="novel-thread-footnote novel-meta">
        <Link2 size={12} /> 关联目标被删除后保留证据行并标记缺失；章节写完只提示，不自动回收。
      </div>
    </div>
  );
}

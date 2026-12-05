//! 小说 Phase 3「伏笔与线索 / Story Thread」模块。
//!
//! 四类条目（伏笔 / 线索 / 悬念 / 未收束剧情）共享一套状态与关联模型；
//! 设置位置、预期回收、实际回收分开记录。章节写完只产生「检查提醒」，
//! 不会自动把条目改成已回收——状态只能由作者在表单里显式保存。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Link2, Plus, Trash2 } from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  PageHeader,
  SearchField,
  Select,
  StatusBadge,
  WorkspaceState,
  type SelectOption,
  type StatusTone,
} from "../../../components/ui";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import { novelCharacterList } from "./ipc";
import type { NovelCharacter } from "./types";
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
  filterStoryThreads,
  statusHistoryForThread,
  threadTargetTypesForRole,
  validateThreadDraft,
  warningsForThread,
} from "./arcsThreads";
import { Field, FormSection, LoadError, errorText } from "./shared";
import { useThreadEditor } from "./useThreadEditor";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { useThreadData, THREAD_REF_GROUP_LABELS, type ThreadRefGroup, type ThreadDataState } from "./useThreadData";
import type { ThreadRefErrors } from "./useThreadData";
import "./storyThread.css";

const THREAD_OPERATION_KINDS = ["novel.plotlines", "novel.story_thread", "novel.chapter", "novel.volume", "novel.character", "novel.timeline", "novel.scene"] as const;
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

/** 业务状态 → 徽标语义色；颜色只作辅助，文字标签始终可见。 */
const STATUS_TONES: Record<ThreadStatus, StatusTone> = {
  planned: "neutral",
  planted: "info",
  active: "info",
  partially_resolved: "warning",
  resolved: "success",
  abandoned: "neutral",
};

/** 失败的辅助组（顺序稳定，供状态提示文案使用）。 */
function failedThreadRefGroups(errors: ThreadRefErrors): ThreadRefGroup[] {
  return (Object.keys(THREAD_REF_GROUP_LABELS) as ThreadRefGroup[]).filter(
    (group) => errors[group] !== null,
  );
}

/** 失败组中是否存在可保留的旧数据：决定「暂不可用」还是「显示上次列表」。 */
function failedThreadRefsHaveData(errors: ThreadRefErrors, data: ThreadDataState): boolean {
  return failedThreadRefGroups(errors).some((group) => {
    switch (group) {
      case "chapters":
        return data.chapters.length > 0;
      case "scenes":
        return data.scenes.length > 0;
      case "timeline":
        return data.events.length > 0;
      case "storyPlanning":
        return data.plotlines.length > 0 || data.outlineNodes.length > 0;
    }
  });
}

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

/** 关联条目按角色解析展示名；失效目标保留证据名并显式标注。 */
function linkLabel(link: NovelStoryThreadSnapshot["links"][number]): string {
  return `${link.targetName || link.targetId.slice(0, 8)}${link.invalid ? "（目标已失效）" : ""}`;
}

/** 某角色下的关联名拼接；无关联时返回空串，由调用方给占位文案。 */
function namesForRole(links: NovelStoryThreadSnapshot["links"], role: ThreadLinkRole): string {
  return links
    .filter((link) => link.role === role)
    .map(linkLabel)
    .join("、");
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
  // 失效关联（目标章节 / 场景 / 事件 / 剧情线被删除）：快照保留证据行，这里给出显式修复入口。
  const invalidLinks = data.links.filter((link) => link.threadId === thread.id && link.invalid);
  const invalidLabel = (link: NovelStoryThreadSnapshot["links"][number]) =>
    `${THREAD_LINK_ROLE_LABELS[link.role]}·${link.targetName || link.targetId.slice(0, 8)}`;

  /** 移除失效关联：只改草稿，仍需用户点「保存关联」才落库。 */
  function removeInvalidLinks() {
    setLinks(
      links.filter(
        (link) =>
          !invalidLinks.some(
            (invalid) =>
              invalid.role === link.role &&
              invalid.targetType === link.targetType &&
              invalid.targetId === link.targetId,
          ),
      ),
    );
  }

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
      {invalidLinks.length > 0 && (
        <WorkspaceState
          kind="stale-error"
          density="inline"
          title={`${invalidLinks.length} 条关联的目标已不存在`}
          hint={`${invalidLinks.map(invalidLabel).join("、")}。失效行作为证据保留，可从草稿移除后保存。`}
          action={
            <button
              type="button"
              className="novel-btn-ghost"
              disabled={archived || saving}
              onClick={removeInvalidLinks}
            >
              移除失效关联
            </button>
          }
        />
      )}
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
                // 辅助组失败且没有任何旧数据：选择器降级为「暂不可用」，不伪装成空集合。
                const unavailable =
                  !isCharacter &&
                  ((targetType === "chapter" &&
                    data.refErrors.chapters !== null &&
                    data.chapters.length === 0) ||
                    (targetType === "scene" &&
                      data.refErrors.scenes !== null &&
                      data.scenes.length === 0) ||
                    (targetType === "plotline" &&
                      data.refErrors.storyPlanning !== null &&
                      data.plotlines.length === 0) ||
                    (targetType === "timeline_event" &&
                      data.refErrors.timeline !== null &&
                      data.events.length === 0));
                return (
                  <div key={targetType} className="novel-thread-link-type">
                    <strong>{THREAD_TARGET_TYPE_LABELS[targetType]}</strong>
                    {isCharacter && (
                      <SearchField
                        value={charSearch.keyword}
                        onChange={charSearch.setKeyword}
                        ariaLabel="搜索关联人物"
                        placeholder="搜索姓名 / 别名 / 标签"
                        disabled={archived || saving}
                      />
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
                    {unavailable ? (
                      <span className="novel-thread-unavailable">
                        {THREAD_TARGET_TYPE_LABELS[targetType]}候选读取失败，暂不可用；可在页顶重试辅助数据。
                      </span>
                    ) : options.length === 0 ? (
                      <span className="novel-muted">
                        {isCharacter &&
                        charSearch.keyword.trim() &&
                        charSearch.state.status === "ready"
                          ? "没有匹配的人物。"
                          : !isCharacter && data.refsLoading
                            ? "正在加载候选…"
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
  return (
    <section className="novel-thread-history" aria-label="线索状态历史">
      <header className="novel-arc-section-head">
        <div>
          <h3>状态历史</h3>
          <p className="novel-meta">只在状态变化时追加，原因与当时位置可追溯。</p>
        </div>
      </header>
      {history.length === 0 ? (
        <p className="novel-meta">
          尚无状态变更记录；保存条目时修改状态才会追加历史，章节写完不会自动改变状态。
        </p>
      ) : (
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
      )}
    </section>
  );
}

/**
 * 回收链路摘要：埋设位置 → 预期回收 → 实际回收，按业务时序横向排列；
 * 状态徽标与重要度、失效关联单独成行。未回收不会显示为已回收。
 */
function ThreadPayoff({
  thread,
  data,
}: {
  thread: NovelStoryThread;
  data: ThreadDataState;
}) {
  const links = data.links.filter((link) => link.threadId === thread.id);
  const setup = namesForRole(links, "setup");
  const expectedTargets = namesForRole(links, "expected_payoff");
  const actualTargets = namesForRole(links, "actual_payoff");
  const invalidCount = links.filter((link) => link.invalid).length;

  return (
    <section className="novel-thread-payoff" aria-label="回收状态">
      <div className="novel-thread-payoff-head">
        <StatusBadge tone={STATUS_TONES[thread.status]} size="sm">
          {THREAD_STATUS_LABELS[thread.status]}
        </StatusBadge>
        <span className="novel-meta">重要度 {thread.importance} 级</span>
        {invalidCount > 0 && (
          <span className="novel-thread-payoff-invalid" role="status">
            {invalidCount} 条关联目标已失效
          </span>
        )}
      </div>
      <ol className="novel-thread-chain" aria-label="埋设与回收链路">
        <li className="novel-thread-chain-node">
          <span className="novel-thread-chain-label">埋设位置</span>
          <div className={setup ? "" : "is-empty"}>{setup || "未关联章节或场景"}</div>
        </li>
        <li className="novel-thread-chain-arrow" aria-hidden="true">
          →
        </li>
        <li className="novel-thread-chain-node">
          <span className="novel-thread-chain-label">预期回收</span>
          <div className={thread.expectedPayoff || expectedTargets ? "" : "is-empty"}>
            {thread.expectedPayoff || "未填写说明"}
            {expectedTargets ? ` · 关联：${expectedTargets}` : ""}
          </div>
        </li>
        <li className="novel-thread-chain-arrow" aria-hidden="true">
          →
        </li>
        <li className="novel-thread-chain-node">
          <span className="novel-thread-chain-label">实际回收</span>
          <div className={thread.actualPayoff || actualTargets ? "" : "is-empty"}>
            {thread.actualPayoff || "未填写说明"}
            {actualTargets ? ` · 关联：${actualTargets}` : ""}
          </div>
        </li>
      </ol>
    </section>
  );
}

export function StoryThreadPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const data = useThreadData(projectId);
  const [kind, setKind] = useState<ThreadKind | "all">("all");
  const [status, setStatus] = useState<ThreadStatus | "all">("all");
  const [importance, setImportance] = useState<string>("all");
  const [query, setQuery] = useState("");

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
  const importanceOptions = useMemo<SelectOption<string>[]>(
    () => [{ value: "all", label: "全部重要度" }, ...IMPORTANCE_OPTIONS],
    [],
  );
  const filtered = useMemo(() => {
    const base = filterStoryThreads(data.threads, kind, status, query);
    // 重要度筛选只是视图条件：不改数据、不请求后端。
    return importance === "all"
      ? base
      : base.filter((thread) => thread.importance === Number(importance));
  }, [data.threads, kind, status, importance, query]);
  const hasFilters =
    kind !== "all" || status !== "all" || importance !== "all" || query.trim() !== "";
  const editor = useThreadEditor({ projectId, archived, onNotice }, data, filtered);
  const {
    selectedId,
    selected,
    creating,
    draft,
    links,
    saving,
    saveError,
    deleteTarget,
    setDraft,
    setLinks,
    askDelete, cancelDelete,
    startCreate,
    selectThread,
    saveThread,
    saveLinks,
    deleteThread,
  } = editor;
  useProjectOperationRefresh(projectId, THREAD_OPERATION_KINDS, () => { void data.reload(); }, saving || data.loading);

  /** 清除视图筛选条件：条目数据不变，选中项交给自动选择恢复。 */
  function clearFilters() {
    setKind("all");
    setStatus("all");
    setImportance("all");
    setQuery("");
    editor.clearSelection();
  }

  const errors = validateThreadDraft(draft);

  // 页面级状态只由核心快照决定；辅助失败走行内降级，不升级为整页错误。
  const phase = data.loaded
    ? "ready"
    : data.loading
      ? "loading"
      : data.loadError
        ? "error"
        : "loading";
  const staleError = data.loaded ? data.loadError : null;
  const failedRefs = failedThreadRefGroups(data.refErrors);
  const failedRefsHaveData = failedThreadRefsHaveData(data.refErrors, data);

  return (
    <section className="novel-split-root novel-thread-root" aria-label="伏笔与线索">
      <PageHeader
        title="伏笔与线索"
        subtitle="登记伏笔、线索、悬念与未收束剧情：追踪埋设位置、预期回收与实际回收；状态只由作者显式保存。"
        testId="story-thread-header"
      />
      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档，伏笔与线索只读；恢复为进行中后才能新增、编辑、关联或删除。
        </div>
      )}

      {phase === "loading" && (
        <WorkspaceState
          kind="loading"
          title="正在读取伏笔与线索"
          hint="条目、关联与状态历史加载完成后显示。"
        />
      )}
      {phase === "error" && (
        <WorkspaceState
          kind="error"
          title="伏笔与线索读取失败"
          hint={`${data.loadError ?? "读取未返回可用数据"}。重试只重新读取，不会清空任何条目。`}
          action={
            <button
              type="button"
              className="novel-btn"
              onClick={() => void data.reloadCore()}
            >
              重试加载
            </button>
          }
        />
      )}

      {phase === "ready" && (
        <>
          {staleError && (
            <WorkspaceState
              kind="stale-error"
              density="inline"
              title="刷新失败，正在显示上次读取的条目"
              hint="已有条目、关联与状态历史未被清空；重新加载成功后才会替换。"
              action={
                <button
                  type="button"
                  className="novel-btn-ghost"
                  onClick={() => void data.reload()}
                >
                  重新加载
                </button>
              }
            />
          )}
          {failedRefs.length > 0 && (
            <WorkspaceState
              kind="stale-error"
              density="inline"
              title={
                data.refsLoading
                  ? "正在更新辅助数据…"
                  : failedRefsHaveData
                    ? "部分辅助数据更新失败，正在显示上次列表"
                    : "部分辅助数据暂不可用"
              }
              hint={`${failedRefs.map((group) => THREAD_REF_GROUP_LABELS[group]).join("、")}读取失败。条目与状态历史不受影响，相关选择器已降级。`}
              action={
                <button
                  type="button"
                  className="novel-btn-ghost"
                  onClick={() => void data.reloadRefs()}
                >
                  重试辅助数据
                </button>
              }
            />
          )}

          {data.threads.length === 0 && !creating && !selected ? (
            <EmptyState
              size="lg"
              framed
              icon={<Link2 size={22} />}
              title="还没有伏笔与线索"
              hint="伏笔 / 线索 / 悬念 / 未收束剧情分开记录：设置位置、预期回收与实际回收各自追踪，状态不会因章节写完自动改变。"
              action={
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived}
                  onClick={startCreate}
                >
                  <Plus size={14} /> 新建第一条
                </button>
              }
            />
          ) : (
            <WorkspaceSplit
              id="novel-threads"
              sidebarLabel="伏笔与线索列表"
              defaultWidth={300}
              minWidth={240}
              maxWidth={380}
              sidebar={
                <div className="novel-sidebar thread-sidebar">
                  <div className="novel-sidebar-head">
                    <strong>伏笔与线索</strong>
                    <span className="novel-count">{data.threads.length} 条</span>
                  </div>
                  <div className="novel-toolbar">
                    <SearchField
                      value={query}
                      onChange={setQuery}
                      ariaLabel="搜索伏笔与线索"
                      placeholder="标题 / 说明 / 预期回收"
                    />
                    <button
                      type="button"
                      className="novel-btn novel-new-btn"
                      disabled={archived || saving}
                      onClick={startCreate}
                    >
                      <Plus size={13} aria-hidden="true" /> 新建
                    </button>
                  </div>
                  <div className="thread-filters">
                    <Field label="类型">
                      <Select
                        ariaLabel="线索类型筛选"
                        value={kind}
                        options={kindOptions}
                        disabled={saving}
                        onChange={(value) => {
                          setKind(value);
                          editor.clearSelection();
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
                          editor.clearSelection();
                        }}
                      />
                    </Field>
                    <Field label="重要度">
                      <Select
                        ariaLabel="线索重要度筛选"
                        value={importance}
                        options={importanceOptions}
                        disabled={saving}
                        onChange={(value) => {
                          setImportance(value);
                          editor.clearSelection();
                        }}
                      />
                    </Field>
                  </div>

                  {filtered.length === 0 ? (
                    creating ? (
                      <p className="novel-muted">正在新建条目…</p>
                    ) : (
                      <WorkspaceState
                        kind="no-results"
                        title="没有匹配筛选条件的条目"
                        hint={`已记录 ${data.threads.length} 条线索，当前类型 / 状态 / 重要度 / 搜索条件命中为 0。`}
                        action={
                          <button
                            type="button"
                            className="novel-btn-ghost"
                            disabled={saving}
                            onClick={clearFilters}
                          >
                            清除筛选
                          </button>
                        }
                      />
                    )
                  ) : (
                    <ul className="novel-list thread-list">
                      {filtered.map((thread) => {
                        const threadLinks = data.links.filter((link) => link.threadId === thread.id);
                        const setup = namesForRole(threadLinks, "setup");
                        const actual = namesForRole(threadLinks, "actual_payoff");
                        const isSelected = selectedId === thread.id;
                        return (
                          <li key={thread.id} className="thread-list-item">
                            <button
                              type="button"
                              className={`novel-list-row${isSelected ? " is-active" : ""}`}
                              aria-current={isSelected ? "true" : undefined}
                              aria-pressed={isSelected}
                              onClick={() => selectThread(thread)}
                            >
                              <span className="novel-row-main">
                                <span className="novel-row-line">
                                  <span className={`novel-thread-kind kind-${thread.threadKind}`}>
                                    {THREAD_KIND_LABELS[thread.threadKind]}
                                  </span>
                                  <span className="novel-row-name">{thread.title}</span>
                                  <span className="novel-row-status" data-status={thread.status}>
                                    {THREAD_STATUS_LABELS[thread.status]}
                                  </span>
                                </span>
                                <span className="novel-row-meta">
                                  重要度 {thread.importance} 级 · 埋设 {setup || "未埋设"} · 回收{" "}
                                  {actual || "未回收"}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              className="novel-icon-btn"
                              aria-label={`删除线索条目 ${thread.title}`}
                              data-tip="删除条目"
                              disabled={archived || saving}
                              onClick={() => void askDelete(thread)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {hasFilters && filtered.length > 0 && (
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      onClick={clearFilters}
                    >
                      清除筛选（{data.threads.length} 条中的 {filtered.length} 条）
                    </button>
                  )}
                </div>
              }
            >
              <div className="novel-detail thread-detail">
                {(selected || creating) ? (
                  <>
                    <header className="novel-detail-head">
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
                    {editor.missing && (
                      <WorkspaceState
                        kind="stale-error"
                        density="inline"
                        title="条目已被删除，草稿仍保留"
                        hint="可复制未保存内容；放弃草稿后可重新选择条目。"
                      />
                    )}
                    {(editor.dirty || saveError || editor.missing) && (
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={saving}
                        onClick={editor.discard}
                      >
                        放弃草稿并读取最新
                      </button>
                    )}
                    {selected && !creating && <ThreadPayoff thread={selected} data={data} />}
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
                          disabled={archived || saving || editor.missing}
                          onClick={() => void saveThread()}
                        >
                          {saving ? "保存中…" : creating ? "创建条目" : "保存条目"}
                        </button>
                        {!creating && selected && (
                          <button
                            type="button"
                            className="novel-btn novel-btn-danger"
                            disabled={archived || saving || editor.missing}
                            onClick={() => void askDelete(selected)}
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
                          saving={saving || editor.missing}
                          onSave={() => void saveLinks()}
                        />
                        <ThreadHistory thread={selected} data={data} />
                      </>
                    )}
                  </>
                ) : (
                  <WorkspaceState
                    kind="no-selection"
                    title="选择一个条目查看详情"
                    hint={
                      filtered.length > 0
                        ? "从左侧列表选择条目，查看回收状态、埋设位置、回收关联与状态历史。"
                        : "当前筛选没有命中条目；可清除筛选后在左侧选择。"
                    }
                  />
                )}
              </div>
            </WorkspaceSplit>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除伏笔/线索？"
        danger
        confirmLabel="删除条目"
        detail={
          deleteTarget
            ? `“${deleteTarget.target.title}”的 ${deleteTarget.impact.links} 条关联、${deleteTarget.impact.statusHistory} 条状态历史会删除。章节、场景与人物保留。`
            : undefined
        }
        onCancel={cancelDelete}
        onConfirm={() => void deleteThread()}
      />
      <div className="novel-thread-footnote novel-meta">
        <Link2 size={12} /> 关联目标被删除后保留证据行并标记缺失；章节写完只提示，不自动回收。
      </div>
    </section>
  );
}

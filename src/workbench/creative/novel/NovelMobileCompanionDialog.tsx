import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  BookOpenCheck,
  ChevronDown,
  Clock3,
  Lock,
  RefreshCw,
  Smartphone,
  Users,
} from "lucide-react";
import { Dialog } from "../../../components/ui";
import Spinner from "../../../components/ui/Spinner";
import {
  novelMobileCompanionGet,
  novelMobileCompanionPush,
  novelReviewIssueMobileDrafts,
  type NovelCompanionReviewIssue,
  type NovelMobileCompanionState,
  type NovelReviewMobileDraft,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import {
  REVIEW_ISSUE_STATUS_LABELS,
  type ReviewIssueStatus,
} from "./revisionsReview";
import "./novelMobileCompanion.css";

type NoticeTone = "ok" | "error" | "info";
type CompanionTab = "settings" | "review";
type ReviewFilter = "open" | "resolved";
type SourceKind = "characters" | "locations" | "worldview" | "timeline";

export interface NovelMobileCompanionDialogProps {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onNotice?: (tone: NoticeTone, message: string) => void;
  /** 从手机回传草稿跳到既有收件箱（无路由时仅展示提示）。 */
  onOpenInbox?: () => void;
  /** 唯一复核入口在审校页面；手机意见只读，不直接写 fixed。 */
  onOpenReviewIssue?: (issueId: string) => void;
}

const SOURCE_TABS: Array<{ key: SourceKind; label: string }> = [
  { key: "characters", label: "人物" },
  { key: "locations", label: "地点" },
  { key: "worldview", label: "世界观" },
  { key: "timeline", label: "时间线" },
];

function formatTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatShortTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function issueKindLabel(issue: NovelCompanionReviewIssue): string {
  return issue.type === "continuity" ? "连续性发现" : "审校问题";
}

function severityLabel(severity: NovelCompanionReviewIssue["severity"]): string {
  switch (severity) {
    case "critical":
      return "严重";
    case "high":
      return "较高";
    case "medium":
      return "中等";
    default:
      return "提示";
  }
}

function issueStatusLabel(status: string): string {
  return (
    REVIEW_ISSUE_STATUS_LABELS[status as ReviewIssueStatus] ?? status ?? "未知状态"
  );
}

function isTerminalStatus(status: string): boolean {
  return status === "fixed" || status === "wont_fix" || status === "false_positive";
}

function draftStatusLabel(status: NovelReviewMobileDraft["status"]): string {
  switch (status) {
    case "pending":
      return "待接收";
    case "applied":
      return "已套用";
    case "rejected":
      return "已退回";
    default:
      return "已被新快照替换";
  }
}

function sourceSummary(
  kind: SourceKind,
  entry: NovelMobileCompanionState["settings"][SourceKind][number],
): { title: string; meta: string; summary: string } {
  if (kind === "characters") {
    const character = entry as NovelMobileCompanionState["settings"]["characters"][number];
    const meta = [character.faction, character.aliases].filter(Boolean).join(" · ");
    return {
      title: character.name,
      meta,
      summary: character.intro || character.personality || character.background || "暂无简介。",
    };
  }
  if (kind === "timeline") {
    const event = entry as NovelMobileCompanionState["settings"]["timeline"][number];
    return {
      title: event.title,
      meta: event.timeLabel,
      summary: event.summary || "暂无摘要。",
    };
  }
  const place = entry as NovelMobileCompanionState["settings"]["locations"][number];
  return {
    title: place.name,
    meta: place.kind,
    summary: place.description || "暂无描述。",
  };
}

export function NovelMobileCompanionDialog(props: NovelMobileCompanionDialogProps) {
  // 每个打开会话独立。切项目/关闭后，旧列表、草稿读取及推送回执不能落入下一会话。
  return props.open ? <CompanionSession key={props.projectId} {...props} /> : null;
}

function CompanionSession({
  projectId,
  onClose,
  onNotice,
  onOpenInbox,
  onOpenReviewIssue,
}: NovelMobileCompanionDialogProps) {
  const [tab, setTab] = useState<CompanionTab>("settings");
  const [state, setState] = useState<NovelMobileCompanionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("open");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, NovelReviewMobileDraft[]>>({});
  const [draftsLoading, setDraftsLoading] = useState<Record<string, boolean>>({});
  const [draftsError, setDraftsError] = useState<Record<string, string | null>>({});

  const [sourceKind, setSourceKind] = useState<SourceKind>("characters");

  const requestSeq = useRef(0);
  const live = useRef(false);
  const sessionEpoch = useRef(0);
  const draftReads = useRef(new Set<string>());
  const pushLock = useRef(false);
  const leaving = useRef(false);

  const refresh = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!live.current || leaving.current) return;
      const seq = ++requestSeq.current;
      const current = () => live.current && !leaving.current && seq === requestSeq.current;
      if (!options?.silent) setLoading(true);
      setLoadError(null);
      try {
        const result = await novelMobileCompanionGet(projectId);
        if (!current()) return;
        const ids = new Set<string>();
        if (result.projectId !== projectId || result.reviewIssues.some(issue => {
          if (!issue.id || issue.projectId !== projectId || ids.has(issue.id)) return true;
          ids.add(issue.id);
          return false;
        })) throw new Error("返回的手机审校数据与当前项目不一致");
        setState(result);
      } catch (cause) {
        if (current()) setLoadError(errorMessage(cause));
      } finally {
        if (current()) setLoading(false);
      }
    },
    [projectId],
  );

  // 打开会话时读取；不做高频轮询。退出即使严格模式重挂也淘汰旧请求。
  useLayoutEffect(() => {
    live.current = true;
    sessionEpoch.current++;
    void refresh();
    return () => {
      live.current = false;
      sessionEpoch.current++;
      requestSeq.current++;
      draftReads.current.clear();
    };
  }, [refresh]);

  const loadDrafts = useCallback(
    async (issueId: string) => {
      if (!live.current || leaving.current || draftReads.current.has(issueId) || drafts[issueId] ||
          !state?.reviewIssues.some(issue => issue.id === issueId && issue.projectId === projectId)) return;
      const epoch = sessionEpoch.current;
      const current = () => live.current && !leaving.current && sessionEpoch.current === epoch;
      draftReads.current.add(issueId);
      setDraftsLoading((prev) => ({ ...prev, [issueId]: true }));
      setDraftsError((prev) => ({ ...prev, [issueId]: null }));
      try {
        const result = await novelReviewIssueMobileDrafts(projectId, issueId);
        if (!current()) return;
        if (result.some(draft => !draft.reviewIssueIds.includes(issueId))) throw new Error("返回的草稿与这条审校意见不一致");
        setDrafts((prev) => ({ ...prev, [issueId]: result }));
      } catch (cause) {
        if (current()) setDraftsError((prev) => ({ ...prev, [issueId]: errorMessage(cause) }));
      } finally {
        if (current()) {
          draftReads.current.delete(issueId);
          setDraftsLoading((prev) => ({ ...prev, [issueId]: false }));
        }
      }
    },
    [projectId, drafts, state],
  );

  function toggleIssue(issue: NovelCompanionReviewIssue) {
    if (expandedId === issue.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(issue.id);
    void loadDrafts(issue.id);
  }

  async function pushSnapshot() {
    if (!live.current || leaving.current || pushLock.current) return;
    const epoch = sessionEpoch.current;
    const current = () => live.current && !leaving.current && sessionEpoch.current === epoch;
    pushLock.current = true;
    setPushing(true);
    setPushError(null);
    try {
      const result = await novelMobileCompanionPush(projectId);
      if (!current()) return;
      onNotice?.("ok", `手机快照已更新（${result.changes.length} 项变更）`);
      await refresh({ silent: true });
    } catch (cause) {
      if (!current()) return;
      const message = errorMessage(cause);
      setPushError(message);
      onNotice?.("error", `更新手机快照失败：${message}`);
    } finally {
      if (current()) { pushLock.current = false; setPushing(false); }
    }
  }

  function openReviewIssue(issue: NovelCompanionReviewIssue) {
    if (!onOpenReviewIssue || !live.current || leaving.current || pushLock.current || loadError || loading ||
      issue.projectId !== projectId || expandedId !== issue.id ||
      !state?.reviewIssues.some(current => current.id === issue.id && current.projectId === projectId)) return;
    leaving.current = true;
    // 只导航到真实审校记录，不修改问题、正文、草稿或复核状态。
    onClose();
    onOpenReviewIssue(issue.id);
  }

  function openInbox() {
    if (!onOpenInbox || !live.current || leaving.current || pushLock.current || loadError || loading) return;
    leaving.current = true;
    // 宿主已有收件箱导航，关闭当前弹窗后打开收件箱。
    onOpenInbox();
  }

  const reviewIssues = state?.reviewIssues ?? [];
  const openIssues = reviewIssues.filter((issue) => !isTerminalStatus(issue.status));
  const resolvedIssues = reviewIssues.filter((issue) => isTerminalStatus(issue.status));
  const visibleIssues = reviewFilter === "open" ? openIssues : resolvedIssues;

  const chapterGroups = useCallback(
    (issues: NovelCompanionReviewIssue[]) => {
      const groups: Array<{ chapter: string; items: NovelCompanionReviewIssue[] }> = [];
      for (const issue of issues) {
        const chapter = issue.chapterTitle || "未关联章节";
        let group = groups.find((entry) => entry.chapter === chapter);
        if (!group) {
          group = { chapter, items: [] };
          groups.push(group);
        }
        group.items.push(issue);
      }
      return groups;
    },
    [],
  );

  const sourceEntries = state?.settings[sourceKind] ?? [];
  const counts = state?.counts;

  return (
    <>
      <Dialog
        open
        onClose={() => {
          if (!pushLock.current && !leaving.current) { leaving.current = true; onClose(); }
        }}
        title="手机设定与审校"
        size="lg"
        panelClassName="nmc-dialog"
        dismissOnScrim={!pushing}
      >
        <div className="nmc-tabs" role="tablist" aria-label="手机伴侣内容">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "settings"}
            className={`nmc-tab ${tab === "settings" ? "is-active" : ""}`}
            onClick={() => setTab("settings")}
          >
            <span className="ui-horizontal-tab-label">
              <Smartphone size={14} aria-hidden="true" />
              手机设定快照
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "review"}
            className={`nmc-tab ${tab === "review" ? "is-active" : ""}`}
            onClick={() => setTab("review")}
          >
            <span className="ui-horizontal-tab-label">
              <BookOpenCheck size={14} aria-hidden="true" />
              手机审校
              {openIssues.length > 0 && (
                <span className="nmc-tab-count">{openIssues.length}</span>
              )}
            </span>
          </button>
        </div>

        <div className="nmc-body">
          {loadError && state && <div className="nmc-state is-error" role="alert">
            <span>读取最新手机伴侣数据失败，以下为上次读取的内容：{loadError}</span>
            <button type="button" className="ws-btn" disabled={loading || pushing} onClick={() => void refresh()}>重试读取</button>
          </div>}
          {loading && !state ? (
            <div className="nmc-state" role="status">
              <Spinner size={15} aria-hidden="true" />
              正在读取手机同步状态…
            </div>
          ) : loadError && !state ? (
            <div className="nmc-state is-error" role="alert">
              <span>读取手机伴侣数据失败：{loadError}</span>
              <button type="button" className="ws-btn" onClick={() => void refresh()}>
                重试
              </button>
            </div>
          ) : !state ? (
            <div className="nmc-state">暂无数据，请稍后重试。</div>
          ) : tab === "settings" ? (
            <SettingsPane
              state={state}
              counts={counts}
              sourceKind={sourceKind}
              onSourceKindChange={setSourceKind}
              sourceEntries={sourceEntries}
              pushing={pushing}
              pushError={pushError}
              onPush={() => void pushSnapshot()}
            />
          ) : (
            <ReviewPane
              filter={reviewFilter}
              onFilterChange={setReviewFilter}
              openCount={openIssues.length}
              resolvedCount={resolvedIssues.length}
              groups={chapterGroups(visibleIssues)}
              expandedId={expandedId}
              onToggle={toggleIssue}
              drafts={drafts}
              draftsLoading={draftsLoading}
              draftsError={draftsError}
              onRetryDrafts={(id) => void loadDrafts(id)}
              onOpenReviewIssue={onOpenReviewIssue ? openReviewIssue : undefined}
              onOpenInbox={onOpenInbox && !pushing && !loading && !loadError ? openInbox : undefined}
              navigationDisabled={pushing || loading || !!loadError}
            />
          )}
        </div>
      </Dialog>

    </>
  );
}

function SettingsPane({
  state,
  counts,
  sourceKind,
  onSourceKindChange,
  sourceEntries,
  pushing,
  pushError,
  onPush,
}: {
  state: NovelMobileCompanionState;
  counts?: NovelMobileCompanionState["counts"];
  sourceKind: SourceKind;
  onSourceKindChange: (kind: SourceKind) => void;
  sourceEntries: NovelMobileCompanionState["settings"][SourceKind][number][];
  pushing: boolean;
  pushError: string | null;
  onPush: () => void;
}) {
  const synced = state.syncedDevices > 0;
  const pushed = Boolean(state.pushedAt);
  return (
    <>
      <div className="nmc-sync-card">
        <span className="nmc-sync-icon" aria-hidden="true">
          <Smartphone size={16} />
        </span>
        <div className="nmc-sync-copy">
          <strong>
            {pushed
              ? `最近推送 ${formatTime(state.pushedAt)}`
              : "还没有推送过手机设定快照"}
          </strong>
          <span className="nmc-meta">
            <Users size={12} aria-hidden="true" style={{ verticalAlign: "-1px", marginRight: 4 }} />
            {synced
              ? `已同步设备 ${state.syncedDevices} 台`
              : "尚未配对手机设备；配对后手机端才能拉取快照"}
            {state.generatedAt ? ` · 快照生成于 ${formatTime(state.generatedAt)}` : ""}
          </span>
          {!pushed && (
            <span className="nmc-meta">
              电脑端当前设定会在点击「立即更新手机快照」后打包，等待手机下次同步。
            </span>
          )}
        </div>
        <div className="nmc-sync-actions">
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            disabled={pushing}
            onClick={onPush}
          >
            <RefreshCw size={14} aria-hidden="true" className={pushing ? "nmc-spin" : undefined} />
            {pushing ? "更新中…" : "立即更新手机快照"}
          </button>
        </div>
      </div>
      {pushError && (
        <p className="nmc-action-error" role="alert" style={{ marginTop: 8 }}>
          {pushError}
        </p>
      )}

      <div className="nmc-counts">
        <div className="nmc-count"><strong>{counts?.characters ?? state.settings.characters.length}</strong><span>人物</span></div>
        <div className="nmc-count"><strong>{counts?.locations ?? state.settings.locations.length}</strong><span>地点</span></div>
        <div className="nmc-count"><strong>{counts?.worldview ?? state.settings.worldview.length}</strong><span>世界观</span></div>
        <div className="nmc-count"><strong>{counts?.timeline ?? state.settings.timeline.length}</strong><span>时间线</span></div>
      </div>

      <section className="nmc-section">
        <div className="nmc-section-head">
          <h4>本次更新内容</h4>
          <span className="nmc-meta">{state.changes.length} 条</span>
        </div>
        {state.changes.length > 0 ? (
          <ul className="nmc-changes">
            {state.changes.map((change, index) => (
              <li key={`${index}:${change}`}>{change}</li>
            ))}
          </ul>
        ) : (
          <p className="nmc-changes-empty">
            {pushed ? "本次推送没有检测到内容变化。" : "尚未产生推送记录；更新快照后，新增或修改的设定会列在这里。"}
          </p>
        )}
      </section>

      <div className="nmc-readonly-note">
        <Lock size={13} aria-hidden="true" />
        <span>
          手机端快照为只读：可搜索、查看与定位，但不能编辑或删除设定，手机上的改动不会反向写回电脑。
          电脑端的人物 / 地点 / 世界观 / 时间线仍是唯一编辑入口，下方为当前来源的简化预览。
        </span>
      </div>

      <section className="nmc-section">
        <div className="nmc-section-head">
          <h4>电脑端设定来源</h4>
          <span className="nmc-meta">只读预览</span>
        </div>
        <div className="nmc-source-tabs" role="tablist" aria-label="设定分类">
          {SOURCE_TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={sourceKind === item.key}
              className={`nmc-source-tab ${sourceKind === item.key ? "is-active" : ""}`}
              onClick={() => onSourceKindChange(item.key)}
            >
              {item.label}
              {" "}
              {state.settings[item.key].length}
            </button>
          ))}
        </div>
        {sourceEntries.length === 0 ? (
          <div className="nmc-empty-inline">
            还没有{SOURCE_TABS.find((item) => item.key === sourceKind)?.label}条目；可在电脑端「本书资料」中新增。
          </div>
        ) : (
          <div className="nmc-source-grid">
            {sourceEntries.map((entry) => {
              const summary = sourceSummary(sourceKind, entry);
              return (
                <article key={entry.id} className="nmc-source-card">
                  <strong>{summary.title}</strong>
                  {summary.meta && <span className="nmc-meta">{summary.meta}</span>}
                  <p>{summary.summary}</p>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

function ReviewPane({
  filter,
  onFilterChange,
  openCount,
  resolvedCount,
  groups,
  expandedId,
  onToggle,
  drafts,
  draftsLoading,
  draftsError,
  onRetryDrafts,
  onOpenReviewIssue,
  onOpenInbox,
  navigationDisabled,
}: {
  filter: ReviewFilter;
  onFilterChange: (filter: ReviewFilter) => void;
  openCount: number;
  resolvedCount: number;
  groups: Array<{ chapter: string; items: NovelCompanionReviewIssue[] }>;
  expandedId: string | null;
  onToggle: (issue: NovelCompanionReviewIssue) => void;
  drafts: Record<string, NovelReviewMobileDraft[]>;
  draftsLoading: Record<string, boolean>;
  draftsError: Record<string, string | null>;
  onRetryDrafts: (issueId: string) => void;
  onOpenReviewIssue?: (issue: NovelCompanionReviewIssue) => void;
  onOpenInbox?: () => void;
  navigationDisabled: boolean;
}) {
  return (
    <>
      <div className="nmc-filter-row" role="group" aria-label="按状态筛选审校意见">
        <button
          type="button"
          className={`nmc-filter ${filter === "open" ? "is-active" : ""}`}
          aria-pressed={filter === "open"}
          onClick={() => onFilterChange("open")}
        >
          待处理<span className="nmc-count-pill">{openCount}</span>
        </button>
        <button
          type="button"
          className={`nmc-filter ${filter === "resolved" ? "is-active" : ""}`}
          aria-pressed={filter === "resolved"}
          onClick={() => onFilterChange("resolved")}
        >
          已关闭<span className="nmc-count-pill">{resolvedCount}</span>
        </button>
      </div>

      {groups.length === 0 ? (
        <div className="nmc-empty-inline">
          {filter === "open"
            ? "当前没有待处理的审校意见。"
            : "还没有已关闭的审校意见。"}
        </div>
      ) : (
        groups.map((group) => (
          <section className="nmc-chapter-group" key={group.chapter}>
            <h4 className="nmc-chapter-title">{group.chapter}</h4>
            {group.items.map((issue) => {
              const expanded = expandedId === issue.id;
              const terminal = isTerminalStatus(issue.status);
              const issueDrafts = drafts[issue.id];
              return (
                <article
                  key={issue.id}
                  className={`nmc-issue ${expanded ? "is-expanded" : ""}`}
                >
                  <button
                    type="button"
                    className="nmc-issue-head"
                    aria-expanded={expanded}
                    onClick={() => onToggle(issue)}
                  >
                    <span className="nmc-issue-title-wrap">
                      <span className="nmc-issue-title-row">
                        <strong>{issue.title}</strong>
                        <span className="nmc-tag nmc-tag-kind">{issueKindLabel(issue)}</span>
                        <span className={`nmc-tag nmc-tag-sev-${issue.severity}`}>
                          {severityLabel(issue.severity)}
                        </span>
                        <span
                          className={`nmc-tag ${
                            issue.status === "fixed"
                              ? "is-fixed"
                              : terminal
                                ? "is-terminal"
                                : "is-status"
                          }`}
                        >
                          {issueStatusLabel(issue.status)}
                        </span>
                      </span>
                      {issue.evidence && (
                        <p className="nmc-issue-evidence">“{issue.evidence}”</p>
                      )}
                    </span>
                    <ChevronDown size={15} className="nmc-chevron" aria-hidden="true" />
                  </button>

                  {expanded && (
                    <div className="nmc-issue-detail">
                      {issue.description && (
                        <div className="nmc-detail-block">
                          <span>完整说明</span>
                          <p>{issue.description}</p>
                        </div>
                      )}
                      {issue.evidence && (
                        <div className="nmc-detail-block">
                          <span>原句证据</span>
                          <blockquote className="nmc-evidence-quote">{issue.evidence}</blockquote>
                        </div>
                      )}
                      {issue.suggestedAction && (
                        <div className="nmc-detail-block">
                          <span>修改建议</span>
                          <p>{issue.suggestedAction}</p>
                        </div>
                      )}

                      <MobileDraftsBlock
                        issueId={issue.id}
                        drafts={issueDrafts}
                        loading={draftsLoading[issue.id]}
                        error={draftsError[issue.id]}
                        onRetry={() => onRetryDrafts(issue.id)}
                        onOpenInbox={onOpenInbox}
                      />

                      <div className="nmc-resolve-row">
                        <span className="nmc-resolve-hint">
                          {terminal
                            ? `当前问题状态：${issueStatusLabel(issue.status)}（只读展示）。`
                            : "草稿套用不等于复核通过；请在审校问题中使用「修订与人工复核」。"}
                        </span>
                        {onOpenReviewIssue && <button type="button" className="ws-btn ws-btn-quiet"
                          disabled={navigationDisabled} onClick={() => onOpenReviewIssue(issue)}>
                          前往审校问题
                        </button>}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        ))
      )}
    </>
  );
}

function MobileDraftsBlock({
  issueId,
  drafts,
  loading,
  error,
  onRetry,
  onOpenInbox,
}: {
  issueId: string;
  drafts?: NovelReviewMobileDraft[];
  loading?: boolean;
  error?: string | null;
  onRetry: () => void;
  onOpenInbox?: () => void;
}) {
  return (
    <div className="nmc-drafts">
      <div className="nmc-drafts-head">
        手机回传草稿
        <span className="nmc-meta">
          {drafts ? `${drafts.length} 条` : loading ? "读取中…" : ""}
        </span>
      </div>
      {loading && !drafts ? (
        <p className="nmc-draft-hint" role="status">
          <Spinner size={12} aria-hidden="true" /> 正在读取关联草稿…
        </p>
      ) : error ? (
        <div className="nmc-draft-hint" role="alert">
          <span>关联草稿读取失败：{error}</span>
          <button type="button" className="ws-btn" style={{ marginLeft: 8 }} onClick={onRetry}>
            重试
          </button>
        </div>
      ) : !drafts || drafts.length === 0 ? (
        <p className="nmc-draft-hint">
          还没有手机回传草稿。手机端在草稿中修改并发送后，会关联到这条意见。
        </p>
      ) : (
        drafts.map((draft) => (
          <div key={draft.id} className="nmc-draft-row">
            <div className="nmc-draft-row-top">
              <strong>{draft.proposedTitle}</strong>
              <span className={`nmc-tag ${draft.status === "pending" ? "is-status" : "is-terminal"}`}>
                {draftStatusLabel(draft.status)}
              </span>
              {draft.merged && <span className="nmc-tag nmc-tag-kind">已合并</span>}
            </div>
            <div className="nmc-draft-meta">
              <span>{draft.wordCount} 字</span>
              <span className="nmc-meta">
                <Clock3 size={11} aria-hidden="true" style={{ verticalAlign: "-1px", marginRight: 3 }} />
                发送于 {formatShortTime(draft.sentAt)}
              </span>
              {draft.reviewIssueIds.includes(issueId) && (
                <span className="nmc-meta">已关联当前意见</span>
              )}
            </div>
            <p className="nmc-draft-hint">
              {onOpenInbox ? (
                <>
                  {draft.status === "pending" ? "可在「待接收草稿」收件箱查看完整正文与对照。"
                    : "可在草稿收件箱的处理历史中回看。"}
                  <button type="button" className="ws-btn ws-btn-quiet" style={{ marginLeft: 6, minHeight: 26 }} onClick={onOpenInbox}>
                    在收件箱查看
                  </button>
                </>
              ) : (
                draft.status === "pending" ? "可在「待接收草稿」收件箱查看完整正文与对照。" : "可在草稿收件箱的处理历史中回看。"
              )}
            </p>
          </div>
        ))
      )}
    </div>
  );
}

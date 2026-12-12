import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, EmptyState, SearchField, StatusBadge } from "../../../components/ui";
import {
  issueIsOpen, issueLocationLabel, REVIEW_ISSUE_SEVERITY_LABELS, REVIEW_ISSUE_STATUS_LABELS,
  type NovelReviewIssue,
} from "./revisionsReview";
import "./reviewReferenceList.css";

export type IssueFilter = { onlyOpen: boolean; query: string };

export function chapterIssueResults(issues: NovelReviewIssue[], { onlyOpen, query }: IssueFilter) {
  const keyword = query.trim().toLowerCase();
  const openIssues = issues.filter(issueIsOpen);
  const scoped = onlyOpen ? openIssues : issues;
  const results = keyword ? scoped.filter(issue =>
    [issue.title, issue.roundName, issue.evidence, issue.description, issue.suggestedAction]
      .some(text => text.toLowerCase().includes(keyword))) : scoped;
  return { openIssues, scoped, results };
}

export function ManuscriptIssuesDialog({
  chapterTitle, issues, loading, error, onRetry, onClose, onOpen, onLocate, onWorkflow, lookup, opening, readOnly, resume,
}: {
  chapterTitle: string;
  issues: NovelReviewIssue[];
  loading: boolean;
  error: string;
  onRetry: () => void;
  onClose: () => void;
  onOpen: (issueId: string) => void;
  onLocate?: (issue: NovelReviewIssue, filter: IssueFilter) => void;
  onWorkflow?: (issue: NovelReviewIssue, filter: IssueFilter) => void;
  resume?: { id: string; filter: IssueFilter } | null;
  lookup?: ReactNode;
  opening: boolean;
  readOnly: boolean;
}) {
  const [onlyOpen, setOnlyOpen] = useState(resume?.filter.onlyOpen ?? true);
  const [query, setQuery] = useState(resume?.filter.query ?? "");
  const restoreFocus = useRef(resume?.id);
  useLayoutEffect(() => {
    if (lookup) restoreFocus.current = resume?.id;
  }, [lookup, resume?.id]);
  const keyword = query.trim().toLowerCase();
  const { openIssues, scoped, results } = chapterIssueResults(issues, { onlyOpen, query });

  function focusRow(button: HTMLButtonElement | null, id: string) {
    if (button && restoreFocus.current === id) {
      restoreFocus.current = undefined;
      button.focus();
    }
  }

  return <Dialog open title="本章问题" size="lg" panelClassName="novel-manuscript-issues"
    onClose={() => { if (!opening) onClose(); }} dismissOnScrim={!opening}
    footer={<>
      {opening && <span role="status">正在打开问题…</span>}
      <button type="button" className="btn" disabled={loading || opening} onClick={onRetry}>
        {error && !issues.length ? "重试" : "刷新"}
      </button>
      <button type="button" className="btn" disabled={opening} onClick={onClose}>返回正文</button>
    </>}>
    <strong className="novel-manuscript-issues-text" data-tip={chapterTitle}>{chapterTitle}</strong>
    {!loading && error && issues.length > 0 && <div role="alert" className="novel-manuscript-issues-stale">{error}</div>}
    {loading ? <EmptyState size="sm" role="status" title="正在读取本章问题…" />
      : error && !issues.length ? <EmptyState size="sm" role="alert" title="无法读取本章问题" hint={error} />
      : !issues.length ? <EmptyState size="sm" role="status" title="本章暂无审校问题"
        hint={readOnly ? undefined : "返回正文，选中文字后点击「记问题」。"} />
      : lookup || <>
        <div className="novel-manuscript-issues-tools">
          {[true, false].map(open => <button type="button" key={String(open)}
            className={`novel-filter-chip${onlyOpen === open ? " is-active" : ""}`}
            aria-pressed={onlyOpen === open} disabled={opening} onClick={() => setOnlyOpen(open)}>
            {open ? `未关闭 ${openIssues.length}` : `全部 ${issues.length}`}
          </button>)}
          <SearchField value={query} onChange={setQuery} ariaLabel="搜索本章问题" disabled={opening}
            placeholder="搜索标题、轮次、原文、描述或建议" />
          {keyword && <span role="status">匹配 {results.length} 条</span>}
        </div>
        {!scoped.length ? <EmptyState size="sm" role="status" title="本章问题已全部关闭"
          action={<button type="button" className="btn" onClick={() => setOnlyOpen(false)}>查看全部</button>} />
          : !results.length ? <EmptyState size="sm" role="status" title="没有匹配的问题"
            hint={onlyOpen ? "试试切换到「全部」，或清除搜索。" : "请更换关键词或清除搜索。"} />
          : <ul className="novel-manuscript-issues-list" key={`${onlyOpen}:${keyword}`}>
            {results.map(issue => <li key={issue.id}>
              <button type="button" className={`novel-review-issue-row${issue.id === resume?.id ? " is-selected" : ""}`}
                data-issue-id={issue.id} aria-current={issue.id === resume?.id ? "true" : undefined}
                ref={button => { if (!onLocate || !issue.evidence.trim()) focusRow(button, issue.id); }}
                aria-label={`打开问题 ${issue.title} · ${issue.roundName}`}
                disabled={opening} onClick={() => onOpen(issue.id)}>
                <StatusBadge tone={issue.severity === "critical" || issue.severity === "high" ? "danger" : "neutral"}>
                  {REVIEW_ISSUE_SEVERITY_LABELS[issue.severity]}
                </StatusBadge>
                <span>
                  <strong className="novel-manuscript-issues-text" data-tip={issue.title}>{issue.title}</strong>
                  <span>审校轮次 · {issue.roundName}</span>
                  {issue.evidence.trim() && <span className="novel-manuscript-issues-text">“{issue.evidence}”</span>}
                  {issue.locationState === "stale" && <span className="novel-manuscript-issues-stale">
                    {issueLocationLabel(issue)}
                  </span>}
                </span>
                <span className="novel-manuscript-issues-status">
                  {REVIEW_ISSUE_STATUS_LABELS[issue.status]} <ChevronRight size={14} aria-hidden="true" />
                </span>
              </button>
              {onLocate && issue.evidence.trim() && <button type="button" className="btn sm novel-manuscript-issues-locate"
                aria-label={`定位原文 ${issue.title} · ${issue.roundName}`}
                ref={button => focusRow(button, issue.id)}
                disabled={opening} onClick={() => { restoreFocus.current = issue.id; onLocate(issue, { onlyOpen, query }); }}>
                定位原文
              </button>}
              {onWorkflow && <button type="button" className="btn sm novel-manuscript-issues-workflow"
                aria-label={`修订与复核 ${issue.title} · ${issue.roundName}`}
                data-tip={`修订与复核 · ${issue.title} · ${issue.roundName}`}
                disabled={opening} onClick={() => onWorkflow(issue, { onlyOpen, query })}>
                修订与复核
              </button>}
            </li>)}
          </ul>}
      </>}
  </Dialog>;
}

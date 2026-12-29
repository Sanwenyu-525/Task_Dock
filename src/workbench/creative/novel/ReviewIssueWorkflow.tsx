import type { CreativeModuleProps } from "../types";
import type { NovelReviewIssue } from "./revisionsReview";
import type { ReviewSnapshotPublication, ReviewWorkflowActionResult, ReviewVerificationState } from "./reviewWorkflowIpc";
import { activeRevisionBaseline, changedSinceApproval, type ReviewComparison } from "./reviewWorkflowComparison";
import { ReviewWorkflowDialog } from "./ReviewWorkflowDialog";
import { ReviewWorkflowHistory } from "./ReviewWorkflowHistory";
import { useReviewWorkflow, workflowAllows } from "./useReviewWorkflow";

const STATES: Record<ReviewVerificationState, { label: string; tone: string; description: string }> = {
  unreviewed: { label: "尚未人工复核", tone: "is-muted", description: "先开始修订并保留修改前版本，再到正文修改，最后回到这条问题记录人工复核。" },
  in_progress: { label: "修订中，待人工复核", tone: "is-accent", description: "修订前版本已保留。修改正文后，请回到这条问题记录人工核对结论。" },
  failed: { label: "人工复核未通过", tone: "is-warn", description: "未通过结论和当时正文版本已留痕，问题仍在修改中；可以继续修改正文后再次复核。" },
  passed: { label: "人工复核通过", tone: "is-ok", description: "问题已按人工结论关闭，修订前后版本与复核记录均已保留。" },
  stale: { label: "原复核需重新核对", tone: "is-warn", description: "历史人工结论仍保留。可查看复核记录，或重新打开问题开展新一轮修订。" },
  manual_fixed: { label: "手工标记已修复", tone: "is-muted", description: "这条问题没有人工复核凭证，不能视为复核通过；需要留下修订与复核证据时，请重新打开问题。" },
};
const PUBLICATION_HINTS: Partial<Record<ReviewSnapshotPublication, string>> = {
  pending: "本地审校记录已保留，待手机快照发布。",
  paused: "手机快照暂停更新，本地审校记录已保留。",
  unavailable: "手机快照状态暂无法核实，本地审校记录已保留。",
};
type Props = {
  projectId: string;
  issue: NovelReviewIssue;
  archived: boolean;
  blocked: boolean;
  navigationBlocked?: boolean;
  navigateTo?: CreativeModuleProps["navigateTo"];
  onOpenManuscript?: (chapterId: string) => void;
  manuscriptChapterId?: string | null;
  manuscriptHash?: string;
  onCompare?: (target: ReviewComparison) => void;
  manuscriptLabel?: string;
  onActivityChange?: (active: boolean) => void;
  onChanged?: (result: ReviewWorkflowActionResult) => Promise<void> | void;
};

export function ReviewIssueWorkflow(props: Props) {
  return <ReviewIssueWorkflowContent key={`${props.projectId}:${props.issue.id}`} {...props} />;
}

function ReviewIssueWorkflowContent(props: Props) {
  const { issue, archived, blocked, navigateTo, onOpenManuscript, manuscriptLabel = "打开关联正文" } = props;
  const workflow = useReviewWorkflow(props);
  const { snapshot, loading, readError, actionError, form, working, outdated, committed } = workflow;
  const state = snapshot ? STATES[snapshot.verificationState] : null;
  const publication = !loading && !readError && !committed && !outdated ? snapshot?.snapshotPublication : undefined;
  const publicationHint = publication && PUBLICATION_HINTS[publication];
  const disabled = archived || blocked || working || loading || Boolean(form || committed || readError);
  const { manuscriptChapterId: availableChapterId = snapshot?.currentEvidence?.chapterId } = props;
  const chapterId = availableChapterId === undefined ? issue.chapterId : availableChapterId;
  const navigationDisabled = blocked || props.navigationBlocked || working || Boolean(form);
  const beforeId = issue.revisionId;
  const hasBinding = issue.projectId === props.projectId && !!availableChapterId
    && availableChapterId === issue.chapterId && !!beforeId && beforeId.trim() !== "";
  const binding = hasBinding && issue.revisionNo != null && Number.isInteger(issue.revisionNo) && issue.revisionNo > 0
    ? { chapterId: availableChapterId, revisionId: beforeId, revisionNo: issue.revisionNo } : null;
  const compare = props.onCompare ?? (navigateTo && (({ before, after }: ReviewComparison) => navigateTo({
    moduleId: "revisions", chapterId: before.chapterId,
    comparison: { beforeId: before.revisionId, afterId: after?.revisionId ?? null },
    returnTo: { moduleId: "review", issueId: issue.id },
  })));
  const comparisonSnapshot = compare && issue.projectId === props.projectId && !readError && !committed ? snapshot : null;
  const compareDisabled = navigationDisabled || (!!props.manuscriptHash && (loading || !comparisonSnapshot));
  const baseline = activeRevisionBaseline(comparisonSnapshot, issue, availableChapterId);
  const approved = changedSinceApproval(comparisonSnapshot, issue, availableChapterId);
  const sameBinding = !!beforeId && (baseline?.revisionId === beforeId || approved?.revisionId === beforeId);
  const canStart = snapshot && workflowAllows(snapshot, "start");
  const canReview = snapshot && workflowAllows(snapshot, "manual_review");
  const canReopen = snapshot && workflowAllows(snapshot, "reopen");
  return <section className="novel-rv-evidence" aria-label="修订与人工复核">
    <h4>修订与人工复核</h4>
    {loading && <p className="novel-meta" role="status">{snapshot ? "正在核对最新修订记录…" : "正在读取修订与复核凭证…"}</p>}
    {readError && <p className="novel-field-error" aria-live="polite">修订与复核记录读取失败：{readError}{snapshot && "（以下为上次记录）"}</p>}
    {state && <>
      <p><span className={`novel-rv-status ${state.tone}`}>{state.label}</span></p>
      <p className="novel-meta">{state.description}</p>
      {snapshot?.assigneeLabel && <p>作者记录的处理人：{snapshot.assigneeLabel}</p>}
      {snapshot && !snapshot.currentEvidence && <p className="novel-meta">没有可用的正文版本候选。请先编辑问题并绑定可用章节；已有历史凭证仍可查看。</p>}
    </>}
    {publicationHint && <p role="status" className="novel-meta">{publicationHint}</p>}
    {committed && <p role="status">本次操作已保存，正在等待最新记录；请重新读取核验，不必重复提交。</p>}
    {archived && <p className="novel-meta">项目已归档，修订与复核只读，历史版本和人工结论仍可查看。</p>}
    {baseline && <p className="novel-meta">第 {snapshot?.activeCycleNo} 轮修订基准为第 {baseline.revisionNo} 版{sameBinding && "（也是问题绑定版）"}，可与当前正文对比。</p>}
    {approved && <p className="novel-meta">上次复核通过的是第 {approved.revisionNo} 版{sameBinding && "（也是问题绑定版）"}，当前正文已有改动。</p>}
    {compare && hasBinding && !sameBinding && !binding && <p className="novel-meta">绑定版本信息缺失，无法与当前正文对比。</p>}
    <div className="novel-form-actions">
      {canStart && <button type="button" className="novel-btn novel-btn-primary" disabled={disabled} onClick={() => workflow.open("start")}>开始修订</button>}
      {onOpenManuscript && <button type="button" className="novel-btn" disabled={navigationDisabled || !chapterId}
        onClick={() => { if (chapterId) onOpenManuscript(chapterId); }}>{manuscriptLabel}</button>}
      {compare && binding && !sameBinding && <button type="button" className="novel-btn-ghost" disabled={compareDisabled}
        onClick={() => compare({ kind: "binding", before: binding, after: null })}>
        对比第 {issue.revisionNo} 版与当前正文
      </button>}
      {baseline && compare && <button type="button" className="novel-btn" disabled={compareDisabled}
        onClick={() => compare({ kind: "active", before: baseline, after: null })}>查看本轮修订差异</button>}
      {approved && compare && <button type="button" className="novel-btn" disabled={compareDisabled}
        onClick={() => compare({ kind: "approved", before: approved, after: null })}>查看复核通过后的改动</button>}
      {canReview && <button type="button" className="novel-btn novel-btn-primary" disabled={disabled} onClick={() => workflow.open("manual_review")}>记录复核</button>}
      {canReopen && !canReview && <button type="button" className={props.manuscriptHash ? "novel-btn-ghost" : "novel-btn"}
        disabled={disabled} onClick={() => workflow.open("reopen")}>重新打开问题</button>}
      <button type="button" className="novel-btn-ghost" disabled={working || loading || Boolean(form)} onClick={() => void workflow.refresh()}>重新读取修订记录</button>
    </div>
    {canReopen && canReview && <details><summary>其他处理</summary>
      <p className="novel-meta">需要放弃本轮并重新开始时，可以重新打开问题，原有记录不会删除。</p>
      <button type="button" className="novel-btn" disabled={disabled} onClick={() => workflow.open("reopen")}>重新打开问题</button>
    </details>}
    {actionError && !form && <p className="novel-field-error" aria-live="polite">{actionError}</p>}
    {snapshot && <ReviewWorkflowHistory entries={snapshot.entries} manuscriptChapter={props.manuscriptHash ? issue.chapterId : null}
      onCompare={compare} blocked={compareDisabled} />}
    {form && <ReviewWorkflowDialog projectId={props.projectId} issueId={issue.id} hasContinuitySourceMarker={issue.sourceDetail.startsWith("连续性发现：")}
      form={form} busy={working} checking={loading} blocked={archived || blocked || Boolean(readError)} outdated={outdated}
      lockedFields={workflow.unconfirmed}
      error={actionError || readError} onChange={workflow.update} onClose={workflow.close} onRefresh={() => void workflow.refresh()} onSubmit={() => void workflow.submit()} />}
  </section>;
}

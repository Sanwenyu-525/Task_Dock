import { useCallback, useEffect, useRef, useState } from "react";
import { registerModuleGuard } from "../../../lib/moduleGuard";
import { normalizeError } from "../../../lib/errors";
import { REVIEW_OPERATION_KINDS, type NovelReviewIssue } from "./revisionsReview";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import {
  novelReviewWorkflowReopen, novelReviewWorkflowReview, novelReviewWorkflowSnapshot, novelReviewWorkflowStart,
  type ReviewWorkflowActionResult, type ReviewWorkflowAction, type ReviewWorkflowOutcome, type ReviewWorkflowSnapshot,
} from "./reviewWorkflowIpc";
import { errorText } from "./shared";
import { useNovelWriteSession } from "./useNovelWriteSession";

export type ReviewWorkflowForm = {
  kind: ReviewWorkflowAction;
  snapshot: ReviewWorkflowSnapshot;
  assigneeLabel: string;
  reason: string;
  conclusion: string;
  outcome: ReviewWorkflowOutcome | "";
  observationId: string;
  requestId: string;
};
type Options = {
  projectId: string;
  issue: NovelReviewIssue;
  manuscriptHash?: string;
  archived: boolean;
  blocked: boolean;
  onActivityChange?: (active: boolean) => void;
  onChanged?: (result: ReviewWorkflowActionResult) => Promise<void> | void;
};

export function workflowAllows(snapshot: ReviewWorkflowSnapshot, kind: ReviewWorkflowAction): boolean {
  if (kind === "reopen") return ["fixed", "wont_fix", "false_positive", "in_progress"].includes(snapshot.issueStatus);
  if (!snapshot.currentEvidence) return false;
  if (kind === "start") return ["open", "accepted"].includes(snapshot.issueStatus)
    || (snapshot.issueStatus === "in_progress" && snapshot.activeCycleNo === null);
  return snapshot.issueStatus === "in_progress" && snapshot.activeCycleNo !== null;
}

function expectedResult(form: ReviewWorkflowForm) {
  const kind = form.kind === "start" ? "revision_started" : form.kind === "reopen" ? "reopened"
    : form.outcome === "passed" ? "manual_review_passed" : "manual_review_failed";
  const toStatus = kind === "manual_review_passed" ? "fixed" : kind === "reopened" ? "open" : "in_progress";
  return { kind, toStatus };
}
function matchesResult(form: ReviewWorkflowForm, result: ReviewWorkflowActionResult | null | undefined) {
  const expected = expectedResult(form);
  return !!result && result.issueId === form.snapshot.issueId && Number.isSafeInteger(result.issueRevision)
    && result.issueRevision > form.snapshot.issueRevision && !!result.historyId
    && result.kind === expected.kind && result.toStatus === expected.toStatus
    && result.fromStatus === form.snapshot.issueStatus && result.context?.cycleNo === result.cycleNo
    && (result.context.requestId === undefined || result.context.requestId === form.requestId)
    && (result.context.requestActor === undefined || result.context.requestActor === "local")
    && (result.context.issueRevisionAfter === undefined || result.context.issueRevisionAfter === result.issueRevision);
}
/** A lost response can be recovered via the exact server history, not status,
 * matching prose or a merely advanced issue revision. */
function observedResult(form: ReviewWorkflowForm, snapshot: ReviewWorkflowSnapshot): ReviewWorkflowActionResult | null {
  const matches = snapshot.entries.filter(row => row.projectId === snapshot.projectId && row.issueId === snapshot.issueId
    && row.context?.requestActor === "local" && row.context.requestId === form.requestId);
  if (matches.length !== 1) return null;
  const row = matches[0];
  const revision = row.context.issueRevisionAfter;
  if (revision === undefined || revision > snapshot.issueRevision) return null;
  const result: ReviewWorkflowActionResult = { issueId: snapshot.issueId, issueRevision: revision, historyId: row.id,
    cycleNo: row.context.cycleNo, kind: row.kind, fromStatus: row.fromStatus, toStatus: row.toStatus, context: row.context };
  return matchesResult(form, result) ? result : null;
}
function sameBase(a: ReviewWorkflowSnapshot, b: ReviewWorkflowSnapshot) {
  return a.issueRevision === b.issueRevision && a.issueStatus === b.issueStatus && a.activeCycleNo === b.activeCycleNo
    && a.currentCycleNo === b.currentCycleNo && a.currentEvidence?.chapterId === b.currentEvidence?.chapterId
    && a.currentEvidence?.chapterRevision === b.currentEvidence?.chapterRevision
    && a.currentEvidence?.contentSha256 === b.currentEvidence?.contentSha256;
}

/** 表单捕获版本与正文基线；外部刷新不替换作者尚未提交的人工判断。 */
export function useReviewWorkflow(options: Options) {
  const { projectId, issue, archived } = options;
  const [snapshot, setSnapshot] = useState<ReviewWorkflowSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [form, setForm] = useState<ReviewWorkflowForm | null>(null);
  const [working, setWorking] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [committed, setCommitted] = useState<ReviewWorkflowActionResult | null>(null);
  const latest = useRef(options); latest.current = options;
  const formRef = useRef(form); formRef.current = form;
  const workingRef = useRef(working); workingRef.current = working;
  const committedRef = useRef(committed); committedRef.current = committed;
  const submittedRequest = useRef<string | undefined>(undefined);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const unconfirmedRef = useRef(false);
  function preservePending(value: boolean) {
    unconfirmedRef.current = value;
    setUnconfirmed(value);
    if (!value) submittedRequest.current = undefined;
  }
  const mounted = useRef(false), locked = useRef(false), sequence = useRef(0);
  const scope = useRef(""); scope.current = `${projectId}:${issue.id}`;
  const scopeKey = `${projectId}:${issue.id}`;
  const isCurrent = () => mounted.current && scope.current === scopeKey;
  const session = useNovelWriteSession(projectId, archived);
  const load = useCallback(async () => {
    const key = `${projectId}:${issue.id}`;
    if (!mounted.current || scope.current !== key) return null;
    const request = ++sequence.current;
    const current = () => mounted.current && scope.current === key && sequence.current === request;
    setLoading(true); setReadError("");
    try {
      const value = await novelReviewWorkflowSnapshot(projectId, issue.id);
      if (!current()) return null;
      if (!value || value.projectId !== projectId || value.issueId !== issue.id
          || !Number.isSafeInteger(value.issueRevision) || !Array.isArray(value.entries)) {
        throw new Error("未取得当前问题的修订与复核记录");
      }
      const pendingForm = formRef.current;
      const observed = pendingForm && submittedRequest.current === pendingForm.requestId ? observedResult(pendingForm, value) : null;
      const currentRevision = latest.current.issue.revision;
      // 从正文进入时，只能复核作者刚刚在编辑器中核对过的稿件和问题。
      const { manuscriptHash } = latest.current;
      if (manuscriptHash && (value.currentEvidence?.chapterId !== latest.current.issue.chapterId ||
          value.currentEvidence?.contentSha256 !== manuscriptHash ||
          value.issueRevision !== (committedRef.current?.issueRevision ?? observed?.issueRevision ?? currentRevision))) {
        if (formRef.current) setOutdated(true);
        throw new Error("正文或问题已变化，请返回本章重新核对后再打开。");
      }
      if (currentRevision !== undefined && value.issueRevision < currentRevision) {
        throw new Error("当前问题已更新，修订与复核记录尚未刷新，请重新读取");
      }
      if (committedRef.current && value.issueRevision < committedRef.current.issueRevision) {
        throw new Error("操作已保存，记录尚未刷新到最新版本，请重新读取");
      }
      setSnapshot(value); setCommitted(null); committedRef.current = null;
      if (!formRef.current) setOutdated(false);
      return value;
    } catch (cause) { if (current()) setReadError(errorText(cause)); return null; }
    finally { if (current()) setLoading(false); }
  }, [projectId, issue.id]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current += 1; };
  }, []);
  const refreshContext = useCallback(() => {
    if (workingRef.current) { setOutdated(true); return; }
    if (formRef.current) {
      // An external commit during explicit re-check can invalidate that read
      // even when the issue revision itself did not change (manuscript edits).
      // Keep the author's input and original evidence until another check.
      sequence.current += 1;
      setLoading(false);
      setOutdated(true);
      return;
    }
    void load();
  }, [load]);
  useEffect(refreshContext, [refreshContext, issue.revision, options.manuscriptHash]);
  // Reloading the parent issue list does not necessarily change issue.revision:
  // Chapter edits and revision deletion may invalidate prior approval evidence.
  useProjectOperationRefresh(projectId, REVIEW_OPERATION_KINDS, refreshContext, working);
  const active = form !== null || working;
  useEffect(() => {
    latest.current.onActivityChange?.(active);
    return () => latest.current.onActivityChange?.(false);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    return registerModuleGuard({ id: `review-workflow:${projectId}:${issue.id}`, label: () => "修订与人工复核草稿",
      isDirty: () => true, discard: () => { if (!locked.current) { setForm(null); setActionError(""); } } });
  }, [active, projectId, issue.id]);

  function open(kind: ReviewWorkflowAction) {
    if (!isCurrent() || !snapshot || latest.current.archived || latest.current.blocked || loading || readError || locked.current || committed || !workflowAllows(snapshot, kind)) return;
    setActionError(""); setOutdated(false); preservePending(false);
    setForm({ kind, snapshot, assigneeLabel: snapshot.assigneeLabel ?? "", reason: "", conclusion: "", outcome: "", observationId: "", requestId: crypto.randomUUID() });
  }
  function update(values: Partial<Pick<ReviewWorkflowForm, "assigneeLabel" | "reason" | "conclusion" | "outcome" | "observationId">>) {
    if (!isCurrent() || locked.current || unconfirmedRef.current) return;
    setForm(current => current && { ...current, ...values, requestId: crypto.randomUUID() });
    setActionError("");
  }
  function close() {
    if (!isCurrent() || locked.current) return;
    const hadPending = unconfirmedRef.current;
    preservePending(false); setForm(null); setOutdated(false);
    setActionError(hadPending ? "提交结果尚未确认；关闭表单不代表撤回，请查看最新修订记录。" : "");
    if (outdated || hadPending) void load();
  }
  async function refresh() {
    if (!isCurrent() || locked.current) return;
    const previous = formRef.current;
    const value = await load();
    if (!value || !previous || formRef.current !== previous) return;
    const observed = submittedRequest.current === previous.requestId ? observedResult(previous, value) : null;
    if (observed) {
      // A recorded failure is still a completed write. Without this check,
      // re-reading its unchanged active cycle would silently mint a new request.
      setForm(null); formRef.current = null; setOutdated(false);
      preservePending(false);
      const stillLatest = observed.issueRevision === value.issueRevision;
      setActionError(stillLatest ? "原操作已保存，回执已核对，无需重复提交。"
        : "原操作已保存，但问题随后有更新；请回到列表查看最新记录。");
      if (stillLatest) {
        try { await latest.current.onChanged?.(observed); }
        catch (cause) { if (isCurrent()) setActionError(`原操作已保存，审校页面刷新失败：${errorText(cause)}`); }
      }
      return;
    }
    if (!workflowAllows(value, previous.kind) || (previous.kind === "manual_review" && value.activeCycleNo !== previous.snapshot.activeCycleNo)) {
      setOutdated(true); setActionError("当前修订周期或问题状态已变化，填写内容已保留；请复制需要的内容并取消，再选择正确的处理步骤。");
      return;
    }
    // No receipt is not proof of no commit. If the validated baseline has not
    // changed, retain the original operation identifier for an exact retry.
    const unchanged = sameBase(previous.snapshot, value);
    const requestId = unchanged ? previous.requestId : crypto.randomUUID();
    // A new baseline was explicitly checked; the old revision guard cannot
    // be valid for a new write. Only then may the author edit the next request.
    if (!unchanged) preservePending(false);
    setForm({ ...previous, snapshot: value, requestId }); setOutdated(false); setActionError("");
  }
  function send(current: ReviewWorkflowForm) {
    const { snapshot: base } = current;
    const common = { issueId: issue.id, expectedIssueRevision: base.issueRevision, requestId: current.requestId, confirm: true as const };
    if (current.kind === "reopen") return novelReviewWorkflowReopen(projectId, {
      ...common, assigneeLabel: current.assigneeLabel.trim(), reason: current.reason.trim(),
    });
    const evidence = base.currentEvidence;
    if (!evidence) throw new Error("请先为问题绑定可用章节，再开始修订或复核");
    const chapter = { chapterId: evidence.chapterId, expectedChapterRevision: evidence.chapterRevision, expectedContentSha256: evidence.contentSha256 };
    if (current.kind === "start") return novelReviewWorkflowStart(projectId, {
      ...common, ...chapter, assigneeLabel: current.assigneeLabel.trim(), reason: current.reason.trim(),
    });
    if (!current.outcome || base.activeCycleNo === null) throw new Error("请选择复核结果，并确认当前修订周期");
    return novelReviewWorkflowReview(projectId, { ...common, ...chapter, cycleNo: base.activeCycleNo,
      outcome: current.outcome, conclusion: current.conclusion.trim(), ...(current.observationId ? { observationId: current.observationId } : {}) });
  }
  async function submit() {
    const current = formRef.current;
    if (!isCurrent() || !current || locked.current || latest.current.archived || latest.current.blocked || outdated || loading || readError || committed) return;
    if (current.kind === "manual_review" ? !current.conclusion.trim() || !current.outcome : !current.reason.trim()) {
      setActionError("请填写原因或人工复核结论，并明确选择复核结果。"); return;
    }
    const ticket = session.begin(); if (!ticket) return;
    locked.current = true; setWorking(true); setActionError("");
    try {
      submittedRequest.current = current.requestId;
      const result = await send(current);
      if (!ticket.current()) return;
      if (!matchesResult(current, result)) throw new Error("修订复核回执不匹配；结果尚未确认，请核对原记录。");
      preservePending(false);
      setCommitted(result); committedRef.current = result; setForm(null);
      try { await latest.current.onChanged?.(result); }
      catch (cause) { if (ticket.current()) setActionError(`操作已保存，审校页面刷新失败：${errorText(cause)}`); }
      if (ticket.current()) await load();
    } catch (cause) {
      if (ticket.current()) {
        const error = normalizeError(cause);
        const definiteRejection = !error.legacy && ["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(error.code);
        // A definitive initial rejection needs no replay lock. After any
        // uncertain attempt, its metadata stays intact until exact readback
        // or an explicitly verified new baseline, even if a retry conflicts.
        preservePending(unconfirmedRef.current || !definiteRejection);
        setActionError(errorText(cause));
      }
    }
    finally { if (ticket.finish()) { locked.current = false; setWorking(false); } }
  }
  return { snapshot, loading, readError, actionError, form, working, outdated, committed, unconfirmed, open, update, close, refresh, submit };
}

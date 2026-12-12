import { useCallback, useEffect, useRef, useState } from "react";
import { registerModuleGuard } from "../../../lib/moduleGuard";
import type { NovelReviewIssue } from "./revisionsReview";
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
      if (!value || value.projectId !== projectId || value.issueId !== issue.id) throw new Error("未取得当前问题的修订与复核记录");
      const currentRevision = latest.current.issue.revision;
      // 从正文进入时，只能复核作者刚刚在编辑器中核对过的稿件和问题。
      const { manuscriptHash } = latest.current;
      if (manuscriptHash && (value.currentEvidence?.chapterId !== latest.current.issue.chapterId ||
          value.currentEvidence?.contentSha256 !== manuscriptHash ||
          value.issueRevision !== (committedRef.current?.issueRevision ?? currentRevision))) {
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
  useEffect(() => {
    if (formRef.current || workingRef.current) setOutdated(true);
    else void load();
  }, [load, issue.revision]);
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
    setActionError(""); setOutdated(false);
    setForm({ kind, snapshot, assigneeLabel: snapshot.assigneeLabel ?? "", reason: "", conclusion: "", outcome: "", observationId: "", requestId: crypto.randomUUID() });
  }
  function update(values: Partial<Pick<ReviewWorkflowForm, "assigneeLabel" | "reason" | "conclusion" | "outcome" | "observationId">>) {
    if (!isCurrent() || locked.current) return;
    setForm(current => current && { ...current, ...values, requestId: crypto.randomUUID() });
    setActionError("");
  }
  function close() {
    if (!isCurrent() || locked.current) return;
    setForm(null); setActionError(""); setOutdated(false);
    if (outdated) void load();
  }
  async function refresh() {
    if (!isCurrent() || locked.current) return;
    const previous = formRef.current;
    const value = await load();
    if (!value || !previous || formRef.current !== previous) return;
    if (!workflowAllows(value, previous.kind) || (previous.kind === "manual_review" && value.activeCycleNo !== previous.snapshot.activeCycleNo)) {
      setOutdated(true); setActionError("当前修订周期或问题状态已变化，填写内容已保留；请复制需要的内容并取消，再选择正确的处理步骤。");
      return;
    }
    setForm({ ...previous, snapshot: value, requestId: crypto.randomUUID() }); setOutdated(false); setActionError("");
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
    if (!isCurrent() || !current || locked.current || latest.current.archived || latest.current.blocked || outdated || loading || committed) return;
    if (current.kind === "manual_review" ? !current.conclusion.trim() || !current.outcome : !current.reason.trim()) {
      setActionError("请填写原因或人工复核结论，并明确选择复核结果。"); return;
    }
    const ticket = session.begin(); if (!ticket) return;
    locked.current = true; setWorking(true); setActionError("");
    try {
      const result = await send(current);
      if (!ticket.current()) return;
      setCommitted(result); committedRef.current = result; setForm(null);
      try { await latest.current.onChanged?.(result); }
      catch (cause) { if (ticket.current()) setActionError(`操作已保存，审校页面刷新失败：${errorText(cause)}`); }
      if (ticket.current()) await load();
    } catch (cause) { if (ticket.current()) setActionError(errorText(cause)); }
    finally { if (ticket.finish()) { locked.current = false; setWorking(false); } }
  }
  return { snapshot, loading, readError, actionError, form, working, outdated, committed, open, update, close, refresh, submit };
}

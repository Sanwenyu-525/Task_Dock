import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog, InlineDisclosure, Select } from "../../../../components/ui";
import { queryLifecycleObject, writeLifecycleIssue, type LifecycleDetail, type LifecyclePlan, type WorkItem } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { WorkbenchDetailFacts } from "../../../pageDetail";
import { lifecyclePlanLabel } from "./lifecyclePlanLabel";
import { DraftNotice, isRecord, isRevision, issueDraftKey, useAutosave, useDraftSlot } from "./issueDraftStorage";
import "./lifecycleTriage.css";

const priorities = ["P0", "P1", "P2", "P3"] as const;
type Priority = typeof priorities[number];
type TriageDraft = { priority: Priority | ""; impact: string; reason: string; revision: number };
const historyLabels = { triage: "采纳并分诊", reject: "拒绝", duplicate: "标记重复", reopen: "重新打开" };

export function canRecordTriage(item: WorkItem) {
  return item.ref.kind === "issue" && !item.archived && item.nativeStatus.value === "open"
    && typeof item.nativeRevision === "number" && item.actions.some((entry) => entry.id === "triage" && entry.enabled);
}

export function LifecycleTriageHistory({ history }: { history: LifecycleDetail["triageHistory"] }) {
  return <section className="lifecycle-triage-history" aria-label="分诊记录">
    <h4>分诊记录</h4>
    {!history || history.state === "unavailable" ? <p role="status">分诊记录暂时无法读取，请刷新详情后重试。</p>
      : <>
        {history.entries.length === 0 ? <p>暂无分诊记录。</p> : <ol className="lifecycle-records">
          {history.entries.map((entry) => <li key={entry.id}>
            <strong>{historyLabels[entry.action]}</strong>
            <p className="lifecycle-meta">{entry.actor} · {formatLocalizedDateTime(entry.createdAt) || "时间未知"}</p>
            {entry.priority && <p>优先级：{entry.priority}</p>}
            {entry.impact && <p>影响范围：{entry.impact}</p>}
            <p className="lifecycle-prose">{entry.reason}</p>
          </li>)}
        </ol>}
        {history.truncated && <p>仅显示最近的 {history.entries.length} 条分诊记录。</p>}
      </>}
  </section>;
}

export function LifecycleTriageDialog({ detail, plans = [], workspaceProjectTitle, onClose, onChanged }: {
  detail: LifecycleDetail;
  plans?: readonly LifecyclePlan[];
  workspaceProjectTitle?: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { item } = detail;
  const formId = useId();
  const [snapshot, setSnapshot] = useState(detail);
  const snapshotItem = snapshot.item;
  const plan = plans.find(entry => entry.id === snapshotItem.ref.planningProjectId);
  const originalImpact = snapshot.triageContext?.impact?.trim();
  const impactField = useRef<HTMLTextAreaElement>(null);
  const slot = useDraftSlot(issueDraftKey(item.ref, "triage"), (v): v is TriageDraft =>
    isRecord(v) && isRevision(v.revision) && typeof v.impact === "string" && typeof v.reason === "string" &&
    (v.priority === "" || priorities.some(p => p === v.priority)));
  const originalPriority = priorities.find(value => value === item.priority?.raw) ?? "";
  const [priority, setPriority] = useState<Priority | "">(slot.initial?.priority ?? originalPriority);
  const [impact, setImpact] = useState(slot.initial?.impact ?? "");
  const [reason, setReason] = useState(slot.initial?.reason ?? "");
  const [needsRefresh, setNeedsRefresh] = useState(!!slot.initial && slot.initial.revision !== item.nativeRevision);
  const [draftRevision, setDraftRevision] = useState(slot.initial?.revision ?? item.nativeRevision);
  const recovery = typeof draftRevision === "number" && (impact || reason || priority !== originalPriority)
    ? {priority, impact, reason, revision: draftRevision} : null;
  useAutosave(slot, recovery);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const mounted = useRef(false);
  const failureTarget = useRef<HTMLParagraphElement>(null);
  const currentItem = useRef(item);
  currentItem.current = item;
  const eligible = canRecordTriage(snapshotItem) && canRecordTriage(item);
  const permitted = eligible && !needsRefresh && priority && impact.trim() && reason.trim();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (failure) failureTarget.current?.focus();
  }, [failure]);

  async function submit() {
    if (writing.current || !permitted || !priority || typeof snapshotItem.nativeRevision !== "number") return;
    writing.current = true;
    setBusy(true);
    setFailure(null);
    setNotice(null);
    const clear = slot.receipt();
    try {
      await writeLifecycleIssue(item.ref, snapshotItem.nativeRevision, { kind: "recordTriage", priority, impact: impact.trim(), reason: reason.trim() });
      clear();
      if (mounted.current) onChanged();
    } catch (cause) {
      if (!mounted.current) return;
      setFailure(`${errorMessage(cause)}。已保留输入，请读取最新版本并重新确认。`);
      setNeedsRefresh(true);
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function refresh() {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      const latest = await queryLifecycleObject(item.ref);
      if (!mounted.current) return;
      const ref = latest.item.ref;
      if (ref.workspaceProjectId !== item.ref.workspaceProjectId || ref.planningProjectId !== item.ref.planningProjectId
        || ref.kind !== item.ref.kind || ref.id !== item.ref.id) throw new Error("最新工作项不属于原项目和计划，请返回详情核对");
      setSnapshot(latest);
      if (!canRecordTriage(latest.item)) throw new Error("工作项当前状态已不允许采纳分诊");
      if (!canRecordTriage(currentItem.current)) throw new Error("工作项已不可采纳，请返回详情核对");
      setDraftRevision(latest.item.nativeRevision);
      setNeedsRefresh(false);
      setNotice("已读取原项目和计划内的最新版本。输入已保留，请核对当前正文、原影响、验收要求和优先级后重新确认采纳。");
    } catch (cause) {
      if (mounted.current) {
        setNeedsRefresh(true);
        setFailure(`${errorMessage(cause)}。已保留你输入的内容。`);
      }
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <Dialog open size="lg" title="采纳并标记已分诊" dismissOnScrim={false} onClose={() => !writing.current && onClose()}
    footer={<>
      <button type="submit" form={formId} className="btn primary" disabled={busy || !permitted}>{busy ? "处理中…" : "确认采纳"}</button>
      <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
    </>}>
    <form id={formId} className="lifecycle-form lifecycle-triage-form" aria-label="人工采纳分诊"
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {failure && <p ref={failureTarget} tabIndex={-1} role="alert">{failure}</p>}
      <p className="lifecycle-prose">{snapshotItem.title}</p>
      <DraftNotice slot={slot} value={recovery} busy={busy} />
      {needsRefresh && !failure && <p role="status">分诊草稿对应旧版本，读取最新内容后才能采纳。</p>}
      <WorkbenchDetailFacts rows={[
        { label: "所属项目", value: workspaceProjectTitle || item.ref.workspaceProjectId },
        { label: "所属计划", value: plan ? lifecyclePlanLabel(plan, plans) : snapshotItem.planningProjectTitle || item.ref.planningProjectId || "未指定计划" },
        { label: "当前状态", value: snapshotItem.nativeStatus.label },
        { label: "当前优先级", value: snapshotItem.priority?.label || "未设置" },
      ]} />
      <InlineDisclosure key={snapshotItem.nativeRevision} className="lifecycle-triage-context"
        title="当前工作项内容" defaultExpanded={Boolean(notice)}>
        <section className="lifecycle-triage-context-body" aria-label="当前正文、原影响与验收要求" tabIndex={0}>
          <div><h4>当前正文</h4><p>{snapshot.description || "未填写正文"}</p></div>
          <div><h4>原影响</h4><p>{snapshot.triageContext ? snapshot.triageContext.impact || "未填写影响范围" : "原影响暂不可读取"}</p></div>
          <div><h4>验收要求</h4><p>{snapshot.triageContext ? snapshot.triageContext.acceptance || "未填写验收要求" : "验收要求暂不可读取"}</p></div>
        </section>
      </InlineDisclosure>
      <p className="lifecycle-meta">采纳后标为已分诊，不会创建研发方案或任务。</p>
      <label htmlFor={`${formId}-priority`}>优先级（必填）<Select id={`${formId}-priority`} value={priority} onChange={setPriority}
        ariaLabel="优先级" placeholder="请选择优先级" block disabled={busy}
        options={priorities.map((value) => ({ value, label: value }))} /></label>
      <div className="lifecycle-triage-fields">
        <div>
          <div className="lifecycle-actions">
            <label htmlFor={`${formId}-impact`}>影响范围<span aria-hidden="true">（必填）</span></label>
            {originalImpact && !impact.trim() && <button type="button" disabled={busy} className="btn small"
              onClick={() => { setImpact(originalImpact); impactField.current?.focus(); }}>沿用原影响</button>}
          </div>
          <textarea ref={impactField} id={`${formId}-impact`} name="impact" className="input" rows={4} value={impact} required disabled={busy}
            onChange={(event) => setImpact(event.target.value)} />
        </div>
        <div>
          <label htmlFor={`${formId}-reason`}>采纳依据<span aria-hidden="true">（必填）</span></label>
          <textarea id={`${formId}-reason`} name="reason" className="input" rows={4} value={reason} required disabled={busy}
            aria-describedby={`${formId}-reason-help`} onChange={(event) => setReason(event.target.value)} />
          <p className="lifecycle-meta" id={`${formId}-reason-help`}>说明采纳的价值、紧急程度与风险。</p>
        </div>
      </div>
      {notice && <p role="status">{notice}</p>}
      {needsRefresh && <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>读取最新版本并保留输入</button>}
      {!eligible && <p role="status">当前工作项不可采纳分诊，请返回详情核对状态或重复关系。</p>}
    </form>
  </Dialog>;
}

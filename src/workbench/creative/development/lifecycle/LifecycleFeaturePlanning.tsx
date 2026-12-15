import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Dialog, InlineDisclosure, SearchField, Select } from "../../../../components/ui";
import { queryLifecycleItems, queryLifecycleObject, type EntityRef, type LifecycleDetail, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { checkedFeaturePlanningLink, createLifecycleFeature, linkLifecycleObjects, matchesScopedLifecycleRef, type LifecycleLink } from "../../../../lib/developmentLifecycleTrace";
import { errorMessage, normalizeError } from "../../../../lib/errors";
import { createRequestId, emptyRequestIdState, resolveRequestId } from "../../../../lib/projectHub/requestId";
import { useLifecycleItems } from "./useLifecycleQuery";
import "./lifecycleFeaturePlanning.css";

export function canPlanRequirement(detail: LifecycleDetail) {
  const { item, triageHistory } = detail;
  return item.ref.kind === "issue" && item.displayKind !== "bug" && !item.archived
    && typeof item.nativeRevision === "number" && ["triaged", "in_progress"].includes(item.nativeStatus.value)
    && triageHistory?.state === "ready" && triageHistory.entries[0]?.action === "triage";
}

type Priority = "P0" | "P1" | "P2";
const priorities: Priority[] = ["P0", "P1", "P2"];
const planLabel = (plan: LifecyclePlan) => `${plan.title} · ${plan.id}`;

export function LifecycleFeaturePlanning({ detail, plans: initialPlans, onClose, onSaved, onSelect, onOpenFeature }: {
  detail: LifecycleDetail; plans: LifecyclePlan[];
  onClose: () => void; onSaved: () => void;
  onSelect: (ref: EntityRef) => void;
  onOpenFeature?: (ref: EntityRef, source?: EntityRef) => void;
}) {
  const formId = useId();
  const [snapshot, setSnapshot] = useState(detail);
  const [plans, setPlans] = useState(initialPlans);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [planId, setPlanId] = useState(detail.item.ref.planningProjectId ?? "");
  const [title, setTitle] = useState(detail.item.title);
  const [description, setDescription] = useState(detail.description);
  const [acceptance, setAcceptance] = useState(detail.triageContext?.acceptance ?? "");
  const [priority, setPriority] = useState<Priority | "">(() => priorities.find(value => value === detail.item.priority?.raw) ?? "");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState("");
  const [targetSnapshot, setTargetSnapshot] = useState<LifecycleDetail["item"] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [localError, setLocalError] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [checked, setChecked] = useState(false);
  const [sourceReadOnly, setSourceReadOnly] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [receipt, setReceipt] = useState<{ link: LifecycleLink; title: string; replayed: boolean } | null>(null);
  const writing = useRef(false);
  const mounted = useRef(false);
  const requestId = useRef(emptyRequestIdState());
  const messageTarget = useRef<HTMLParagraphElement>(null);
  const receiptTarget = useRef<HTMLHeadingElement>(null);
  const source = snapshot.item;
  const root = source.ref.workspaceProjectId;
  const candidates = useLifecycleItems({ workspaceProjectId: root, planningProjectId: planId,
    typeFilter: "feature", query, limit: 50 }, mode === "existing" && !receipt, refresh);
  const writablePlans = plans.filter(plan => !plan.archived);
  const targetPlan = writablePlans.find(plan => plan.id === planId);
  const rows = (candidates.data?.items ?? []).filter(item => item.ref.kind === "feature"
    && item.ref.workspaceProjectId === root && item.ref.planningProjectId === planId && !item.archived);
  const target = targetSnapshot?.ref.id === targetId && targetSnapshot.ref.planningProjectId === planId
    ? targetSnapshot : rows.find(item => item.ref.id === targetId);
  const eligible = canPlanRequirement(snapshot) && canPlanRequirement(detail) && !sourceReadOnly && Boolean(targetPlan);
  const usableTarget = Boolean(target && !target.archived && typeof target.nativeRevision === "number");

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => { if (failure) messageTarget.current?.focus(); }, [failure]);
  useLayoutEffect(() => { if (receipt) receiptTarget.current?.focus(); }, [receipt]);

  const locked = busy || uncertain;
  function clearLocalFailure() { if (localError) { setLocalError(false); setFailure(null); } }
  function finish() { if (receipt || uncertain) onSaved(); onClose(); }
  async function submit() {
    if (writing.current || !uncertain && (!eligible || needsRefresh) || typeof source.nativeRevision !== "number") return;
    if (mode === "new" && (!title.trim() || !acceptance.trim() || !priority)) {
      setLocalError(true); setFailure("请填写功能目标、可核对的验收标准，并明确选择功能优先级。"); return;
    }
    if (!uncertain && mode === "existing" && (!usableTarget || candidates.busy || candidates.error || candidates.data?.readOnly
      || candidates.data?.coverage.state !== "complete")) {
      setLocalError(true); setFailure("请先选择可用的已有功能；读取失败时请重试。"); return;
    }
    const request = { workspaceProjectId: root, issueId: source.ref.id, expectedIssueRevision: source.nativeRevision };
    const input = mode === "new" ? { ...request, planningProjectId: planId, title: title.trim(), description,
      acceptanceCriteria: acceptance.trim(), priority: priority as Priority } : { ...request, targetKind: "feature" as const,
      targetId, relation: "implemented_by" as const, expectedTargetRevision: target!.nativeRevision as number };
    const identity = resolveRequestId(requestId.current, JSON.stringify([mode, input]), createRequestId);
    requestId.current = identity.state;
    writing.current = true; setBusy(true); setFailure(null); setLocalError(false); setChecked(false);
    try {
      const result = mode === "new" ? await createLifecycleFeature({ ...input as Parameters<typeof createLifecycleFeature>[0], operationId: identity.id })
        : await linkLifecycleObjects({ ...input as Parameters<typeof linkLifecycleObjects>[0], operationId: identity.id });
      const featureId = "featureId" in result ? result.featureId : target!.ref.id;
      const expectedFeature: EntityRef = { workspaceProjectId: root, kind: "feature", id: featureId, planningProjectId: planId };
      const link = checkedFeaturePlanningLink(result.link, source.ref, expectedFeature);
      if (mounted.current) setReceipt({ link, replayed: result.replayed, title: mode === "new" ? title.trim() : target!.title });
    } catch (cause) {
      if (mounted.current) {
        const error = normalizeError(cause);
        setFailure(errorMessage(error));
        const definite = ["CONFLICT", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED", "VALIDATION_ERROR"].includes(error.code);
        // 相同操作先于 CAS 回放；找回返回 CONFLICT 才能确认原请求没有成功。
        const unresolved = (uncertain || !definite) && error.code !== "CONFLICT";
        setUncertain(unresolved);
        setNeedsRefresh(!unresolved && definite && error.code !== "VALIDATION_ERROR");
      }
    } finally { writing.current = false; if (mounted.current) setBusy(false); }
  }

  async function readAgain() {
    if (writing.current) return;
    writing.current = true; setBusy(true); setFailure(null);
    try {
      const [latest, page, targetDetail] = await Promise.all([
        queryLifecycleObject(source.ref),
        queryLifecycleItems({ workspaceProjectId: root, typeFilter: "feature", planningProjectId: planId, limit: 50 }),
        mode === "existing" && target ? queryLifecycleObject(target.ref) : Promise.resolve(null),
      ]);
      if (!mounted.current) return;
      if (!matchesScopedLifecycleRef(latest.item.ref, source.ref) || typeof latest.item.nativeRevision !== "number"
        || page.workspaceProjectId !== root) throw new Error("重读的来源或计划范围不一致，已保留草稿，请重试核对。");
      if (targetDetail && (!target || !matchesScopedLifecycleRef(targetDetail.item.ref, target.ref)
        || typeof targetDetail.item.nativeRevision !== "number")) throw new Error("重读的功能与所选目标不一致，已保留草稿，请重试核对。");
      setSnapshot(latest); setPlans(page.plans); setSourceReadOnly(page.readOnly);
      setTargetSnapshot(targetDetail?.item ?? null); setRefresh(value => value + 1); setChecked(true);
      const sourceValid = canPlanRequirement(latest) && !page.readOnly;
      const planValid = page.plans.some(plan => plan.id === planId && !plan.archived);
      const targetValid = mode === "new" || Boolean(targetDetail && !targetDetail.item.archived
        && targetDetail.item.ref.planningProjectId === planId && typeof targetDetail.item.nativeRevision === "number");
      setNeedsRefresh(!sourceValid || !planValid || !targetValid);
      if (!sourceValid) setFailure("来源需求已失去规划资格，请返回来源需求核对。你的草稿已保留。");
      else if (!planValid) setFailure("目标计划已不可写，请选择其他计划。你的草稿已保留。");
      else if (!targetValid) setFailure("已有功能已不可关联，请重新选择目标。你的草稿已保留。");
    } catch (cause) { if (mounted.current) { setFailure(errorMessage(cause)); setNeedsRefresh(true); } }
    finally { writing.current = false; if (mounted.current) setBusy(false); }
  }

  function choosePlan(value: string) {
    clearLocalFailure();
    setPlanId(value); setTargetId(""); setTargetSnapshot(null); setSearch(""); setQuery("");
    if (checked && canPlanRequirement(snapshot)) { setNeedsRefresh(false); setFailure(null); }
  }
  return <Dialog open size="lg" title="需求进入功能规划" onClose={() => !busy && finish()}
    panelClassName="lifecycle-feature-planning" dismissOnScrim={false}
    footer={receipt ? <button type="button" className="btn" onClick={finish}>返回来源需求</button> : <>
      <button type="submit" form={formId} className="btn primary" disabled={busy || !uncertain && (!eligible || needsRefresh)}>
        {busy ? "正在处理…" : uncertain ? "重试并找回保存结果" : mode === "new" ? "创建功能并关联需求" : "关联功能与需求"}</button>
      <button type="button" className="btn" disabled={busy} onClick={finish}>取消</button>
    </>}>
    {receipt ? <section className="lifecycle-planning-receipt" aria-label="功能规划回执">
      <CheckCircle2 size={24} aria-hidden="true" />
      <h3 ref={receiptTarget} tabIndex={-1}>功能规划已保存</h3>
      <p role="status">{source.title} 已关联功能「{receipt.title}」。{receipt.replayed ? "已找回上次保存结果，没有重复创建。" : ""}</p>
      <dl className="lifecycle-planning-facts">
        <div><dt>目标计划</dt><dd>{plans.find(plan => plan.id === receipt.link.target.planningProjectId)?.title ?? "项目计划"} · {receipt.link.target.planningProjectId}</dd></div>
        <div><dt>功能 ID</dt><dd>{receipt.link.target.id}</dd></div>
        <div><dt>追溯关系</dt><dd>来源需求 → 由功能实现 → 功能</dd></div>
        <div><dt>关联 ID</dt><dd>{receipt.link.id}</dd></div>
      </dl>
      <div className="lifecycle-actions">
        <button type="button" className="btn primary" onClick={() => { onClose(); onSaved(); onSelect(receipt.link.target); }}>查看功能详情</button>
        {onOpenFeature && <button type="button" className="btn" onClick={() => { onClose(); onSaved(); onOpenFeature(receipt.link.target, source.ref); }}>在项目规划中打开</button>}
      </div>
      <p className="lifecycle-meta">阶段、里程碑与目标日期可在项目规划中继续编辑。来源需求与采纳记录会保留。</p>
    </section> : <form id={formId} className="lifecycle-form lifecycle-planning-form" aria-label="需求功能规划表单" onChange={clearLocalFailure}
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <section className="lifecycle-planning-source" aria-label="真实来源需求">
        <span className="lifecycle-meta">已采纳的来源需求 · {source.nativeStatus.label}</span>
        <strong>{source.title}</strong>
        <p className="lifecycle-meta">{source.planningProjectTitle ?? "来源计划"} · {source.ref.planningProjectId}</p>
        <InlineDisclosure title="查看来源内容与采纳依据">
          <p className="lifecycle-prose">{snapshot.description || "来源暂无描述"}</p>
          <p className="lifecycle-prose">验收要求：{snapshot.triageContext?.acceptance || "来源未填写，规划时请补充"}</p>
          <p className="lifecycle-prose">采纳依据：{snapshot.triageHistory?.entries[0]?.reason}</p>
          <p className="lifecycle-meta">需求 ID：{source.ref.id} · 版本 {String(source.nativeRevision)}</p>
        </InlineDisclosure>
      </section>
      <label>规划方式<Select ariaLabel="规划方式" block value={mode} disabled={locked} onChange={value => {
        clearLocalFailure(); setMode(value); setTargetId(""); setTargetSnapshot(null);
      }} options={[{ value: "new", label: "新建功能" }, { value: "existing", label: "关联已有功能" }]} /></label>
      {writablePlans.length > 1 || !targetPlan && writablePlans.length > 0 ? <label>目标计划（必填）<Select ariaLabel="目标计划" block value={planId} disabled={locked}
        onChange={choosePlan} options={writablePlans.map(plan => ({ value: plan.id, label: planLabel(plan) }))} /></label>
        : <p className="lifecycle-meta">目标计划：{targetPlan ? planLabel(targetPlan) : "没有可写计划，请返回工作项刷新"}</p>}
      {mode === "new" ? <>
        <label htmlFor={`${formId}-title`}>功能目标（必填）<input id={`${formId}-title`} name="title" className="input" required value={title}
          disabled={locked} onChange={event => setTitle(event.target.value)} /></label>
        <label htmlFor={`${formId}-description`}>功能描述<textarea id={`${formId}-description`} name="description" className="input" rows={3}
          value={description} disabled={locked} onChange={event => setDescription(event.target.value)} /></label>
        <label htmlFor={`${formId}-acceptance`}>验收标准（必填）<textarea id={`${formId}-acceptance`} name="acceptance" className="input" rows={3} required
          value={acceptance} disabled={locked} onChange={event => setAcceptance(event.target.value)} /></label>
        <label>功能优先级（必填）<Select ariaLabel="功能优先级" block value={priority} placeholder="请选择 P0、P1 或 P2" disabled={locked}
          onChange={value => { clearLocalFailure(); setPriority(value); }} options={priorities.map(value => ({ value, label: value }))} /></label>
        {!priorities.includes(source.priority?.raw as Priority) && <p className="lifecycle-meta">来源优先级为 {source.priority?.label || "未设置"}，请明确选择功能的 P0–P2 优先级。</p>}
      </> : <>
        <div className="lifecycle-planning-search"><SearchField ariaLabel="查找已有功能" placeholder="按功能标题或内容搜索" value={search}
          disabled={locked} onChange={setSearch} onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); setQuery(search.trim()); setTargetId(""); setTargetSnapshot(null); }
          }} /><button type="button" className="btn" disabled={locked} onClick={() => { setQuery(search.trim()); setTargetId(""); setTargetSnapshot(null); }}>查找</button></div>
        <label>已有功能（必填）<Select ariaLabel="已有功能" block value={targetId} disabled={locked || candidates.busy} placeholder="选择要复用的功能"
          onChange={value => { clearLocalFailure(); setTargetId(value); setTargetSnapshot(null); if (checked && eligible) { setNeedsRefresh(false); setFailure(null); } }}
          options={rows.map(item => ({ value: item.ref.id, label: `${item.title} · ${item.nativeStatus.label} · ${item.ref.id}` }))} /></label>
        {candidates.busy && <p role="status">正在读取已有功能…</p>}
        {candidates.error && <p role="alert">{candidates.error} <button type="button" className="btn small" onClick={() => setRefresh(value => value + 1)}>重试读取功能</button></p>}
        {candidates.data?.coverage.state !== "complete" && !candidates.busy && !candidates.error && <p role="status">功能来源读取不完整，当前无法确认可关联范围，请重试读取功能。
          <button type="button" className="btn small" onClick={() => setRefresh(value => value + 1)}>重试读取功能</button></p>}
        {!candidates.busy && !candidates.error && candidates.data?.coverage.state === "complete" && !rows.length && <p role="status">当前计划没有匹配功能，可调整搜索或新建功能。</p>}
        {candidates.data?.nextCursor && <button type="button" className="btn small" disabled={locked || candidates.busy} onClick={candidates.loadMore}>加载更多功能</button>}
        {target && <section className="lifecycle-planning-source" aria-label="已选功能"><strong>{target.title}</strong>
          <p>{target.nativeStatus.label} · {target.planningProjectTitle ?? targetPlan?.title}</p><p className="lifecycle-meta">功能 ID：{target.ref.id}</p>
          <p className="lifecycle-meta">仅添加来源需求关系，功能现有内容与排期保持不变。</p></section>}
      </>}
      <p className="lifecycle-meta">需求与功能通过「由功能实现」关系追溯。保存不会关闭来源需求。</p>
      {checked && <section className="lifecycle-planning-source" role="status"><strong>已读取最新来源，草稿已保留</strong>
        <p>{source.title} · {source.nativeStatus.label} · 版本 {String(source.nativeRevision)}</p>
        <InlineDisclosure title="核对最新描述与验收要求"><p className="lifecycle-prose">{snapshot.description}</p>
          <p className="lifecycle-prose">{snapshot.triageContext?.acceptance || "最新来源未填写验收要求"}</p></InlineDisclosure></section>}
      {failure && <p role="alert" ref={messageTarget} tabIndex={-1}>{failure}</p>}
      {failure && !localError && (uncertain ? <p role="status">保存是否完成尚未确认，已锁定本次内容。请重试找回同一次结果，或取消并返回来源需求核对。</p>
        : <button type="button" className="btn" disabled={busy} onClick={() => void readAgain()}>重新读取并核对</button>)}
      {!eligible && <p role="status">当前来源或目标计划不可规划，请返回来源需求核对。</p>}
    </form>}
  </Dialog>;
}

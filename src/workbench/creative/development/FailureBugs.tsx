import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog, Dialog, Select } from "../../../components/ui";
import type { EntityRef, WorkItem } from "../../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../../lib/errors";
import { createRequestId } from "../../../lib/projectHub/requestId";
import type { ArtifactTestRun } from "./artifactTestApi";
import { FailureBugDetail } from "./FailureBugDetail";
import { linkFailureBug, readFailureBugs, type FailureRef } from "./failureBugApi";
import { LifecycleIssueDialog } from "./lifecycle/LifecycleIssueDialog";
import { lifecyclePlanLabel } from "./lifecycle/lifecyclePlanLabel";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./lifecycle/lifecycleStatus";
import { useLifecycleItems } from "./lifecycle/useLifecycleQuery";
import { formatDateTime } from "./ui";
import "./failureBugs.css";

interface Props {
  run: ArtifactTestRun;
  assertionName: string;
  readOnly: boolean;
  onClose: () => void;
  onLinked: (bugId: string) => void;
}

type History = Awaited<ReturnType<typeof readFailureBugs>>;
type Choice = { item: WorkItem; request: Parameters<typeof linkFailureBug>[0] };

function sameFailure(a: FailureRef, b: FailureRef) {
  return a.workspaceProjectId === b.workspaceProjectId && a.runId === b.runId && a.assertionName === b.assertionName;
}

export function FailureBugs(props: Props) {
  const { run, assertionName } = props;
  return <FailureSession key={JSON.stringify([run.snapshot.target.workspaceProjectId, run.operationId, assertionName])} {...props} />;
}

function FailureSession({ run, assertionName, readOnly, onClose, onLinked }: Props) {
  const { target, report } = run.snapshot;
  const { workspaceProjectId } = target;
  const failure = useMemo(() => ({ workspaceProjectId, runId: run.operationId, assertionName }),
    [workspaceProjectId, run.operationId, assertionName]);
  const [history, setHistory] = useState<History | null>(null);
  const [readError, setReadError] = useState("");
  const [version, setVersion] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<EntityRef | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState("");
  const [saved, setSaved] = useState("");
  const pending = useRef<Choice | null>(null);
  const [planId, setPlanId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let active = true;
    setReadError("");
    void readFailureBugs(failure).then((result) => {
      if (!active) return;
      if (!sameFailure(result.failure, failure)) throw new Error("返回的失败用例与当前记录不一致。");
      setHistory(result);
    }).catch((cause) => { if (active) { setHistory(null); setReadError(errorMessage(cause)); } });
    return () => { active = false; };
  }, [failure, version]);

  useLayoutEffect(() => () => { pending.current = null; }, []);
  useLayoutEffect(() => {
    if (selecting) search.current?.focus();
    else if (saved) status.current?.focus();
  }, [selecting, saved]);

  const scope = { workspaceProjectId, planScope: "project", typeFilter: "bug", limit: 20 } as const;
  const base = useLifecycleItems(scope, true, version + reload);
  const filtered = Boolean(planId || query);
  const results = useLifecycleItems({ ...scope, planningProjectId: planId || undefined, query: query || undefined },
    selecting && filtered, version + reload);
  const list = filtered ? results : base;
  const plans = base.data?.plans ?? [];
  const writable = plans.filter((plan) => !plan.archived);
  const locked = readOnly || history?.readOnly || base.data?.readOnly || (selecting && list.data?.readOnly);
  const canWrite = !locked && !!history && !!base.data && !base.error && !base.busy && writable.length > 0;
  const bugs = history?.bugs ?? [];
  const candidates = list.data?.items.filter(({ ref, displayKind, archived, nativeStatus }) =>
    ref.kind === "issue" && displayKind === "bug" && !archived && nativeStatus.value !== "archived"
    && writable.some((plan) => plan.id === ref.planningProjectId)) ?? [];

  function label(id: string | null) {
    const plan = plans.find((entry) => entry.id === id);
    return plan ? lifecyclePlanLabel(plan, plans) + (plan.archived ? "（已归档）" : "") : `计划 #${id}`;
  }

  function refresh() {
    setVersion((value) => value + 1);
  }

  function linked(id: string) {
    setHistory(null);
    setChoice(null);
    setCreating(false);
    setSelecting(false);
    setSaved(id);
    refresh();
    onLinked(id);
  }

  async function confirm() {
    if (!choice || pending.current || !canWrite || list.data?.readOnly !== false) return;
    pending.current = choice;
    setBusy(true);
    setWriteError("");
    const { request } = choice;
    try {
      const receipt = await linkFailureBug(request);
      if (pending.current !== choice) return;
      if (!sameFailure(receipt.failure, failure) || receipt.bugId !== request.bugId
          || receipt.planningProjectId !== request.planningProjectId || !receipt.linkedAt) {
        throw new Error("无法核对关联结果。");
      }
    } catch (cause) {
      if (pending.current !== choice) return;
      if (["CONFLICT", "PERMISSION_DENIED", "VALIDATION_ERROR", "NOT_FOUND"].includes(normalizeError(cause).code)) {
        setChoice(null);
        refresh();
      }
      setWriteError(errorMessage(cause));
      return;
    } finally {
      if (pending.current === choice) {
        pending.current = null;
        setBusy(false);
      }
    }
    linked(request.bugId);
  }

  const back = () => selecting ? setSelecting(false) : onClose();
  return <Dialog open pageNavigation title="失败用例关联的 Bug" size="lg" panelClassName="failure-bugs-panel" dismissOnScrim={false}
      onClose={back} footer={<>
        {!locked && !selecting && <button type="button" className="btn primary" disabled={!canWrite}
          onClick={() => { setSelecting(true); setSaved(""); setWriteError(""); }}>关联已有 Bug</button>}
        {!locked && <button type="button" className="btn" disabled={!canWrite} onClick={() => setCreating(true)}>新建 Bug</button>}
        <button type="button" className="btn" onClick={back}>
          {selecting ? "返回已关联" : "返回测试记录"}</button>
      </>}>
      <div className="failure-bugs">
        <div className="failure-bugs-source" tabIndex={0}>
          <strong>失败 · {assertionName}</strong>
          <span>{target.artifactName} · {report.sourceName} / {report.reportFile} · {formatDateTime(report.observedAt)}</span>
        </div>
        {saved && <p ref={status} tabIndex={-1} role="status">已关联 Bug #{saved} {bugs.find((bug) => bug.bugId === saved)?.title}</p>}
        {readError ? <p role="alert">读取关联失败。{readError} <button type="button" className="btn small" onClick={refresh}>重试读取关联</button></p>
          : !history && <p role="status">正在读取关联…</p>}
        {locked && <p role="status">当前记录只读，可查看已关联的 Bug。</p>}
        {base.error && !selecting && <p role="alert">读取计划失败。{base.error}
          <button type="button" className="btn small" onClick={() => setReload(reload + 1)}>重试读取计划</button></p>}
        {!locked && base.data && !writable.length && <p>没有可写计划，请先在开发空间创建或恢复计划。</p>}
        {!selecting ? history && <>
          <strong>已关联 · {bugs.length}{history.truncated && "（仅显示部分记录）"}</strong>
          {!bugs.length ? <p>此用例尚未关联 Bug。</p> : <>
            <p>以下为 Bug 的处理和验证记录，本次用例结果仍为失败。</p>
            <ul aria-label="已关联 Bug" tabIndex={0}>{bugs.map((bug) =>
              <li key={bug.bugId}>
                <div>
                  <strong>{bug.title}</strong>
                  <span>{LIFECYCLE_NATIVE_STATUS_LABELS[bug.status] ?? bug.status} · {bug.priority}</span>
                  <button type="button" className="btn sm" onClick={() => setDetail({ workspaceProjectId, kind: "issue",
                    planningProjectId: bug.planningProjectId, id: bug.bugId })}>查看详情</button>
                </div>
                <small>{label(bug.planningProjectId)} · #{bug.bugId} · {formatDateTime(bug.linkedAt)} 关联</small>
                {bug.resolution && <p>处理记录　{bug.resolution}</p>}
                {bug.verification ? <p>验证记录　{bug.verification.title} · {formatDateTime(bug.verification.verifiedAt)}</p>
                  : <small>{bug.resolution ? "暂无有效的人工验证记录" : "暂无处理或验证记录"}</small>}
              </li>)}</ul>
          </>}
        </> : <>
          <form onSubmit={(event) => { event.preventDefault(); if (keyword.trim() === query) setReload(reload + 1); else setQuery(keyword.trim()); }}>
            <Select ariaLabel="计划范围" value={planId} onChange={(id) => { setPlanId(id); setQuery(keyword.trim()); }} block
              options={[{ value: "", label: "全部未归档计划" }, ...writable.map((plan) => ({ value: plan.id, label: label(plan.id) }))]} />
            <input ref={search} type="search" className="input" aria-label="搜索 Bug" placeholder="按关键词搜索 Bug"
              value={keyword} onChange={(event) => setKeyword(event.target.value)} />
            <button className="btn" type="submit">搜索</button>
          </form>
          {writeError && !choice && <p role="alert">{writeError}</p>}
          {(list.error || base.error) && <p role="alert">{list.error || base.error} <button type="button" className="btn small"
            onClick={() => list.errorAction === "load-more" ? list.loadMore() : setReload(reload + 1)}>重试查询</button></p>}
          {list.busy && <p role="status">正在查找 Bug…</p>}
          {list.data?.coverage.state !== "complete" && list.data && <p>查询仅覆盖部分数据，请缩小范围或稍后重试。</p>}
          {!list.busy && !list.error && list.data?.coverage.state === "complete" && !candidates.length && <p>未找到可选 Bug，试试其他关键词或计划。</p>}
          {!!candidates.length && <ul aria-label="可关联 Bug" tabIndex={0}>{candidates.map((item) => {
            const { id, planningProjectId } = item.ref;
            const revision = item.nativeRevision;
            const exists = bugs.some((bug) => bug.bugId === id);
            return <li key={id}>
              <div><strong>{item.title}</strong><span>{item.nativeStatus.label} · {item.priority?.label ?? "未设优先级"}</span></div>
              <small>{label(planningProjectId)} · #{id} · {formatDateTime(item.updatedAt)} 更新</small>
              <div>
                <button type="button" className="btn small" onClick={() => setDetail(item.ref)}>查看详情</button>
                <button type="button" className="btn small" disabled={exists || !canWrite || list.busy || !!list.error
                  || list.data?.readOnly || typeof revision !== "number"} onClick={() => {
                    if (!planningProjectId || typeof revision !== "number") return;
                    setWriteError("");
                    setChoice({ item, request: { failure, planningProjectId, bugId: id, expectedRevision: revision,
                      operationId: createRequestId(), confirmed: true } });
                  }}>{exists ? "已关联" : "关联"}</button>
              </div>
            </li>;
          })}</ul>}
          {list.data?.nextCursor && !list.error && <button type="button" className="btn small" disabled={list.busy}
            onClick={list.loadMore}>加载更多</button>}
        </>}
      </div>
    {choice && <ConfirmDialog open confirmFirst title="确认关联 Bug" confirmLabel={writeError ? "重试关联" : "确认关联"}
      busy={busy} onCancel={() => { if (!pending.current) { setChoice(null); setWriteError(""); if (writeError) refresh(); } }}
      onConfirm={() => void confirm()} detail={<div className="failure-bugs">
        <strong>{choice.item.title}</strong>
        <small>{label(choice.request.planningProjectId)} · #{choice.request.bugId}</small>
        <p>关联到失败用例「{assertionName}」？本次测试结果将保持不变。</p>
        {writeError && <p role="alert">关联结果待核实。{writeError} 可重试同一请求，或取消后刷新核对。</p>}
      </div>} />}
    {creating && <LifecycleIssueDialog bug failureSource={{ failure, run }} workspaceProjectId={workspaceProjectId}
      plans={writable} allPlans={plans} preferredPlanId={planId} readOnly={!canWrite} open={!detail}
      onCreated={(ref) => linked(ref.id)} onClose={() => setCreating(false)} onOpenExisting={setDetail} />}
    {detail && <FailureBugDetail target={detail} plans={plans} readOnly={!canWrite || !writable.some((plan) => plan.id === detail.planningProjectId)}
      onClose={() => { setDetail(null); if (!creating) refresh(); }} />}
  </Dialog>;
}

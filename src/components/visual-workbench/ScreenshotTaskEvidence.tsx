import { useId, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, ChevronRight, Info, RefreshCw } from "lucide-react";
import { InlineDisclosure, StatusBadge } from "../ui";
import { queryLifecycleObject } from "../../lib/developmentLifecycle";
import { queryLifecycleQuality, queryLifecycleTaskEvidence, type LifecycleEvidence, type ReviewRun } from "../../lib/developmentLifecycleDelivery";
import LifecycleEvidenceDetail, { type LifecycleEvidenceRef } from "../../workbench/creative/development/lifecycle/LifecycleEvidenceDetail";
import { useLifecycleResource } from "../../workbench/creative/development/lifecycle/useLifecycleResource";
import { ReviewArtifact, runKey } from "../../workbench/creative/development/lifecycle/ReviewArtifact";
import { errorMessage } from "../../lib/errors";
import { formatTime } from "./visual-workbench-model";

const MAX_FEATURES = 3;
const MAX_ROWS = 20;
const MAX_RUNS = 10;
const labels: Record<string, string> = { acceptance: "人工验收记录", collab: "协作证据", build: "构建台账", handoff: "任务交接包" };

export async function loadScreenshotTaskEvidence(workspaceProjectId: string, taskId: string, offset = 0) {
  const direct = await queryLifecycleTaskEvidence({ workspaceProjectId, taskId, offset, limit: MAX_ROWS });
  if (direct.workspaceProjectId !== workspaceProjectId || direct.taskId !== taskId)
    throw new Error("任务直接证据范围不一致，已停止读取证据。");
  if (!Array.isArray(direct.rows) || !Array.isArray(direct.artifactRuns)
      || !Array.isArray(direct.unavailableSources)
      || direct.nextOffset !== null && (!Number.isSafeInteger(direct.nextOffset) || direct.nextOffset <= offset || direct.nextOffset >= 200))
    throw new Error("任务直接证据分页结果无法核对。");
  const evidence = new Map<string, LifecycleEvidence>();
  for (const row of direct.rows) {
    if (row.subjectKind !== "task" || row.subjectId !== taskId || !Object.hasOwn(labels, row.kind) || !row.id)
      throw new Error("任务直接证据主体不一致，已停止读取证据。");
    evidence.set(JSON.stringify([row.kind, row.id]), row);
  }
  // The dedicated scoped response binds artifact runs to exact task build
  // links, even when those links are on a different evidence page.
  const runs = new Map<string, ReviewRun>();
  for (const run of direct.artifactRuns) {
    if (!run.buildLinkId || !run.runId || !run.digest) throw new Error("任务测试记录身份缺失。");
    runs.set(runKey(run), run);
  }
  // The new direct endpoint owns the authoritative task membership guard.
  // Failure of the optional feature-context lookup must not hide direct records.
  let detail: Awaited<ReturnType<typeof queryLifecycleObject>> | null = null;
  let featureError: string | null = null;
  if (offset === 0) {
    try { detail = await queryLifecycleObject({ workspaceProjectId, kind: "task", id: taskId, planningProjectId: null }); }
    catch (error) { featureError = errorMessage(error); }
  }
  const actual = detail?.item.ref;
  if (actual && (actual.workspaceProjectId !== workspaceProjectId || actual.kind !== "task" || actual.id !== taskId))
    throw new Error("任务详情范围不一致，已停止读取证据。");
  const features = new Map<string, string | null>();
  for (const relation of detail?.relations ?? []) {
    const ref = relation.ref;
    if (ref.kind === "feature" && ref.workspaceProjectId === workspaceProjectId && ref.id)
      features.set(ref.id, ref.planningProjectId);
  }
  let limited = Boolean(direct.truncated || direct.runsTruncated || direct.nextOffset !== null ||
    detail?.relationsTruncated || features.size > MAX_FEATURES || runs.size > MAX_RUNS);
  const omissions: string[] = [...direct.unavailableSources];
  if (featureError) omissions.push("关联功能上下文：" + featureError);
  const candidates = new Map<string, LifecycleEvidence>();
  if (detail?.relationsUnavailable) omissions.push("任务关联读取不完整");
  // Feature context remains optional, not a source of authoritative direct
  // task rows or runs. Preserve legacy type-less candidates for explicit review.
  for (const [featureId, planId] of [...features].slice(0, MAX_FEATURES)) {
    try {
      const quality = await queryLifecycleQuality(workspaceProjectId, featureId);
      if (quality.featureId !== featureId || (planId != null && quality.planId !== planId))
        throw new Error("功能质量回执范围不一致");
      limited ||= Boolean(quality.truncated || quality.runsTruncated);
      omissions.push(...quality.unavailableSources);
      for (const row of quality.evidence) {
        if (row.subjectId !== taskId || !Object.hasOwn(labels, row.kind) || !row.id || row.subjectKind !== undefined
          || row.kind === "build" || row.kind === "handoff") continue;
        candidates.set(JSON.stringify([row.kind, row.id]), row);
      }
    } catch (error) { omissions.push("功能 " + featureId + " · " + errorMessage(error)); }
  }
  limited ||= candidates.size > MAX_ROWS;
  return {
    title: detail?.item.title ?? taskId, featureCount: featureError || offset > 0 ? null : features.size, limited, nextOffset: direct.nextOffset,
    omissions: [...new Set(omissions)], rows: [...evidence.values()],
    candidates: [...candidates.values()].filter(row => !evidence.has(JSON.stringify([row.kind, row.id]))).slice(0, MAX_ROWS),
    runs: [...runs.values()].slice(0, MAX_RUNS),
  };
}

export function ScreenshotTaskEvidenceButton({ workspaceProjectId, taskId, disabled }: {
  workspaceProjectId: string; taskId: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return <>
    <button type="button" className="btn small" disabled={disabled} aria-expanded={open} aria-controls={regionId}
      onClick={() => setOpen(value => !value)}>{open ? "收起执行证据" : "查看执行证据"}</button>
    <div id={regionId} hidden={!open}>
      {open && <EvidenceView workspaceProjectId={workspaceProjectId} taskId={taskId} />}
    </div>
  </>;
}

function EvidenceView({ workspaceProjectId, taskId }: {
  workspaceProjectId: string; taskId: string;
}) {
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<LifecycleEvidenceRef | null>(null);
  const origin = useRef<{ button: HTMLButtonElement; inspector: HTMLElement | null; scrollTop: number } | null>(null);
  useLayoutEffect(() => {
    if (!selected && origin.current) {
      const { button, inspector, scrollTop } = origin.current;
      if (inspector) inspector.scrollTop = scrollTop;
      button.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [selected]);
  function openEvidence(row: LifecycleEvidenceRef, button: HTMLButtonElement) {
    const inspector = button.closest("aside");
    origin.current = { button, inspector, scrollTop: inspector?.scrollTop ?? 0 };
    setSelected(row);
  }
  const state = useLifecycleResource(JSON.stringify([workspaceProjectId, taskId, offset]),
    () => loadScreenshotTaskEvidence(workspaceProjectId, taskId, offset), true, refresh);
  const data = state.data;
  return <section aria-label="任务执行证据" className="vwb-task-evidence">
    <div hidden={!!selected}>
    <div className="lifecycle-detail-body">
      <div className="vwb-evidence-heading">
        <strong>执行证据</strong>
        <small className="vwb-muted">任务 ID · {taskId}</small>
      </div>
      <p className="vwb-evidence-notice"><Info size={13} aria-hidden="true" />关联记录不等于 Bug 已修复或验收通过。</p>
      {state.busy && <p role="status"><StatusBadge tone="info">读取中</StatusBadge></p>}
      {state.error && <div className="vwb-evidence-notice" role="alert"><StatusBadge tone="danger" icon={<AlertCircle size={12} aria-hidden="true" />}>证据读取失败</StatusBadge>
        <span>{errorMessage(state.error)}</span></div>}
      <button type="button" className="btn ghost small" disabled={state.busy} onClick={() => { setOffset(0); setRefresh(n => n + 1); }}>
        <RefreshCw size={13} aria-hidden="true" />刷新证据</button>
      {data && !state.error && <>
        {data.featureCount === 0 && <p className="vwb-muted">未关联研发功能；仍显示任务直接证据。</p>}
        {data.limited && <div className="vwb-evidence-notice" role="status"><StatusBadge tone="warning" icon={<Info size={12} aria-hidden="true" />}>范围受限</StatusBadge><span>未显示不代表不存在。</span></div>}
        {data.omissions.length > 0 && <div className="vwb-evidence-notice" role="alert"><StatusBadge tone="warning" icon={<AlertCircle size={12} aria-hidden="true" />}>部分来源未能读取</StatusBadge><span>{data.omissions.join("；")}</span></div>}
        {!data.rows.length && !data.candidates.length && !data.runs.length && <p>暂无本次可核对的证据，不代表验收结论。</p>}
        {data.rows.length > 0 && <section><h4>归属当前任务的记录</h4><p className="vwb-muted">已核对主体归属；文件完整性与原始结果请打开记录核验。</p><ul className="lifecycle-records">
          {data.rows.map(row => <li key={row.kind + ":" + row.id}>
            <div className="vwb-evidence-meta"><span>{labels[row.kind]}</span><time dateTime={row.at}>{formatTime(row.at)}</time></div>
            <button type="button" className="btn ghost small vwb-evidence-link" aria-label={`${labels[row.kind]} · ${row.title}`}
              onClick={event => openEvidence(row, event.currentTarget)}><span>{row.title}</span><ChevronRight size={13} aria-hidden="true" /></button>
            {row.available ? <p>{row.detail}</p> : <><StatusBadge tone="warning" icon={<AlertCircle size={12} aria-hidden="true" />}>原记录不可用，需重新核对</StatusBadge><p>{row.detail}</p></>}
          </li>)}
        </ul></section>}
        {data.candidates.length > 0 && <section><h4>关联功能中的待核对历史候选</h4>
          <p className="vwb-muted">确认归属后显示正文。</p>
          {data.candidates.map(row => <div className="vwb-evidence-candidate" key={row.kind + ":" + row.id}>
            <div className="vwb-evidence-meta"><span>{labels[row.kind]}</span><StatusBadge tone="warning">主体待核对</StatusBadge></div>
            <button type="button" className="btn ghost small vwb-evidence-link" aria-label={`核对 ${labels[row.kind]} · ${row.id}`}
              onClick={event => openEvidence(row, event.currentTarget)}><span>核对 {row.id}</span><ChevronRight size={13} aria-hidden="true" /></button>
          </div>)}
        </section>}
        {(offset > 0 || data.nextOffset !== null) && <div className="lifecycle-actions">
          <button type="button" className="btn small" disabled={offset === 0 || state.busy} onClick={() => setOffset(n => Math.max(0, n - MAX_ROWS))}>上一页</button>
          <span className="vwb-muted">第 {Math.floor(offset / MAX_ROWS) + 1} 页</span>
          <button type="button" className="btn small" disabled={data.nextOffset === null || state.busy} onClick={() => { if (data.nextOffset !== null) setOffset(data.nextOffset); }}>下一页</button>
        </div>}
        {data.runs.length > 0 && <section><h4>当前任务构建的测试报告</h4>{data.runs.map(run =>
          <InlineDisclosure key={runKey(run)} title={run.artifactName + " · " + run.runId}>
            {run.unavailableReason || run.verificationPending ? <div className="vwb-evidence-notice" role="status">
              <StatusBadge tone="warning">{run.unavailableReason ? "报告不可用" : "报告仍待核验"}</StatusBadge>
              {run.unavailableReason && <span>{run.unavailableReason}</span>}</div>
              : <><ReviewArtifact run={run} /><p>断言 {run.assertions.length} · 通过 {run.assertions.filter(a => a.status === "passed").length}
                {" · 失败 "}{run.assertions.filter(a => a.status === "failed").length}{" · 跳过 "}{run.assertions.filter(a => a.status === "skipped").length}</p></>}
          </InlineDisclosure>)}</section>}
      </>}
    </div>
    </div>
    {selected && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={selected}
      expectedTaskId={taskId} sourceLabel="任务执行证据" presentation="inline" onClose={() => setSelected(null)} />}
  </section>;
}

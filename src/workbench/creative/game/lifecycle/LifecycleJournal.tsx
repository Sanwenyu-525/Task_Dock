import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { evidenceLabels, getOlderActivity, stageLabel, type Activity, type Evidence, type Lifecycle } from "./api";

const activities: Record<Activity["type"], string> = {
  evidence_recorded: "登记证据", stage_approved: "阶段通过", changes_requested: "要求返工",
  release_approved: "批准发布候选", iteration_started: "开始新迭代",
};

export function EvidenceDetail({ row }: { row: Evidence }) {
  return <div className="gl-evidence-detail">
    <p>{row.details}</p>
    <dl>
      <dt>证据来源</dt><dd>{row.source}</dd>
      <dt>发生时间</dt><dd>{formatLocalizedDateTime(row.occurredAt)}</dd>
      <dt>登记人</dt><dd>{row.recordedBy}</dd>
      {row.referenceId && <><dt>关联记录</dt><dd>{row.referenceId}</dd></>}
      {row.version && <><dt>发布版本</dt><dd>{row.version} · {row.channel}</dd></>}
      {row.artifactRef && <><dt>产物引用</dt><dd>{row.artifactRef}</dd></>}
      {row.artifactSha256 && <><dt>SHA-256</dt><dd>{row.artifactSha256}</dd></>}
      {row.rollbackPlan && <><dt>回滚方案</dt><dd>{row.rollbackPlan}</dd></>}
    </dl>
  </div>;
}

function Records({ data, showHistory }: { data: Lifecycle; showHistory: boolean }) {
  if (!showHistory) return data.evidence.length ? <ul className="gl-journal">{data.evidence.map((row) =>
    <li key={row.id}><details><summary><span><strong>{row.title}</strong><small>
      {evidenceLabels[row.kind]} · {stageLabel(data, row.stage)} · 第 {row.iteration} 轮</small></span>
      <time dateTime={row.occurredAt}>{formatLocalizedDateTime(row.occurredAt)}</time></summary>
      <EvidenceDetail row={row} /></details></li>)}</ul> : <p className="gl-muted">还没有证据。可从上方的阶段条件开始登记。</p>;
  return data.activity.length ? <ul className="gl-journal">{data.activity.map((row) =>
    <li key={row.revision}><details><summary><span><strong>{activities[row.type]}</strong><small>
      {stageLabel(data, row.fromStage)}{row.toStage !== row.fromStage && ` → ${stageLabel(data, row.toStage)}`} · 第 {row.iteration} 轮</small></span>
      <time dateTime={row.createdAt}>{formatLocalizedDateTime(row.createdAt)}</time></summary>
      <div className="gl-evidence-detail"><p>{row.reason}</p><small>{row.actor}</small>
        {row.feedbackId && <p>反馈 · {data.evidence.find((e) => e.id === row.feedbackId)?.title ?? row.feedbackId}</p>}
        {row.itemId && <p>制作事项 · {row.itemId}</p>}
        {row.gate && <ul>{row.gate.requirements.map((req) => <li key={req.kind}>{req.label} · {req.reason}</li>)}</ul>}
        {row.gate?.releaseScope && <div>
          <strong>审批时的发布范围 · {row.gate.releaseScope.scope.releaseVersion} · 修订 {row.gate.releaseScope.scopeRevision}</strong>
          <ul>{row.gate.releaseScope.scope.items.map((item) => <li key={item.objectId}>
            {item.objectName} · {item.required ? "必需" : "可选"} · 对象修订 {item.objectRevision} · {item.runIds.length} 次关联运行
          </li>)}</ul>
        </div>}
      </div></details></li>)}</ul> : <p className="gl-muted">项目的证据登记和评审决定会出现在这里。</p>;
}

export default function LifecycleJournal({ data, showHistory }: { data: Lifecycle; showHistory: boolean }) {
  const [olderEvents, setOlderEvents] = useState<Activity[]>([]);
  const [olderEvidence, setOlderEvidence] = useState<Evidence[]>([]);
  const firstCursor = data.activity.at(-1)?.revision ?? 0;
  const [cursor, setCursor] = useState<number | null>(firstCursor > 1 ? firstCursor : null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function loadPage() {
    if (!cursor || loading) return;
    setLoading(true);
    setError("");
    try {
      const page = await getOlderActivity(data.projectId, cursor);
      if (!mounted.current) return;
      setOlderEvents((prev) => [...prev, ...page.activity]);
      setOlderEvidence((prev) => [...prev, ...page.evidence]);
      setCursor(page.nextBeforeRevision);
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { if (mounted.current) setLoading(false); }
  }
  const combined = { ...data, activity: [...data.activity, ...olderEvents],
    evidence: [...new Map([...data.evidence, ...olderEvidence].map((row) => [row.id, row])).values()] };
  return <><Records data={combined} showHistory={showHistory} />
    {error && <p role="alert" className="gl-error">{error}</p>}
    {cursor !== null && <button className="ws-btn" disabled={loading} onClick={() => void loadPage()}>
      {loading ? "读取中…" : "加载更早记录"}</button>}</>;
}

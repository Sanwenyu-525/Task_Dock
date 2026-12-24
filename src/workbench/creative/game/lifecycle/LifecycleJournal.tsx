import { useEffect, useRef, useState } from "react";
import {
  BadgeCheck, CheckCircle2, ClipboardList, FileText, Flag, FlaskConical, MessageSquareWarning,
  PackageCheck, Receipt, RefreshCw, Route, Settings,
  type LucideIcon,
} from "lucide-react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import {
  evidenceLabels, getOlderActivity, stageLabel,
  type Activity, type Evidence, type EvidenceKind, type Lifecycle,
} from "./api";

const ACTIVITY_LABEL: Record<Activity["type"], string> = {
  evidence_recorded: "登记证据", stage_approved: "阶段通过", changes_requested: "要求返工",
  release_approved: "批准发布候选", iteration_started: "开始新迭代",
};

type Tone = "brand" | "ok" | "warn" | "error" | "info";

const EVIDENCE_ICON: Record<EvidenceKind, LucideIcon> = {
  brief: Flag, design: FileText, build: PackageCheck, test: FlaskConical, feedback: MessageSquareWarning,
  release_plan: ClipboardList, release_receipt: Receipt, operations: Settings,
};
const EVIDENCE_TONE: Record<EvidenceKind, Tone> = {
  brief: "brand", design: "brand", build: "ok", test: "warn", feedback: "error",
  release_plan: "info", release_receipt: "info", operations: "info",
};
const ACTIVITY_ICON: Record<Activity["type"], LucideIcon> = {
  evidence_recorded: FileText, stage_approved: CheckCircle2, changes_requested: RefreshCw,
  release_approved: BadgeCheck, iteration_started: Route,
};
const ACTIVITY_TONE: Record<Activity["type"], Tone> = {
  evidence_recorded: "info", stage_approved: "ok", changes_requested: "warn",
  release_approved: "ok", iteration_started: "brand",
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

function ActivityDetail({ row, data }: { row: Activity; data: Lifecycle }) {
  const feedbackTitle = row.feedbackId
    ? data.evidence.find((item) => item.id === row.feedbackId)?.title ?? row.feedbackId
    : null;
  return <div className="gl-evidence-detail">
    <p>{row.reason}</p>
    <small>{row.actor}</small>
    {feedbackTitle && <p>反馈 · {feedbackTitle}</p>}
    {row.itemId && <p>制作事项 · {row.itemId}</p>}
    {row.gate && <ul>{row.gate.requirements.map((req) => <li key={req.kind}>{req.label} · {req.reason}</li>)}</ul>}
    {row.gate?.releaseScope && <div>
      <strong>审批时的发布范围 · {row.gate.releaseScope.scope.releaseVersion} · 修订 {row.gate.releaseScope.scopeRevision}</strong>
      <ul>{row.gate.releaseScope.scope.items.map((item) => <li key={item.objectId}>
        {item.objectName} · {item.required ? "必需" : "可选"} · 对象修订 {item.objectRevision} · {item.runIds.length} 次关联运行
      </li>)}</ul>
    </div>}
  </div>;
}

type DetailState = { kind: "evidence"; row: Evidence } | { kind: "activity"; row: Activity };

function EvidenceRow({ row, data, onOpen }: { row: Evidence; data: Lifecycle; onOpen: (detail: DetailState) => void }) {
  const Icon = EVIDENCE_ICON[row.kind];
  return <button type="button" className="lc-rec" onClick={() => onOpen({ kind: "evidence", row })}>
    <span className={`lc-rec-ic ${EVIDENCE_TONE[row.kind]}`}><Icon size={13} aria-hidden="true" /></span>
    <span className="lc-rec-copy">
      <strong>{row.title}</strong>
      <small>{evidenceLabels[row.kind]} · {stageLabel(data, row.stage)} · {formatLocalizedDateTime(row.occurredAt)}</small>
    </span>
    <span className={`lc-rec-tag ${EVIDENCE_TONE[row.kind]}`}>{evidenceLabels[row.kind]}</span>
  </button>;
}

function ActivityRow({ row, data, onOpen }: { row: Activity; data: Lifecycle; onOpen: (detail: DetailState) => void }) {
  const Icon = ACTIVITY_ICON[row.type];
  const path = `${stageLabel(data, row.fromStage)}${row.toStage !== row.fromStage ? ` → ${stageLabel(data, row.toStage)}` : ""}`;
  return <button type="button" className="lc-rec" onClick={() => onOpen({ kind: "activity", row })}>
    <span className={`lc-rec-ic ${ACTIVITY_TONE[row.type]}`}><Icon size={13} aria-hidden="true" /></span>
    <span className="lc-rec-copy">
      <strong>{ACTIVITY_LABEL[row.type]}</strong>
      <small>{path} · 第 {row.iteration} 轮 · {formatLocalizedDateTime(row.createdAt)}</small>
    </span>
    <span className={`lc-rec-tag ${ACTIVITY_TONE[row.type]}`}>{ACTIVITY_LABEL[row.type]}</span>
  </button>;
}

export default function LifecycleJournal({ data, showHistory }: { data: Lifecycle; showHistory: boolean }) {
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [olderEvents, setOlderEvents] = useState<Activity[]>([]);
  const [olderEvidence, setOlderEvidence] = useState<Evidence[]>([]);
  const firstCursor = data.activity.at(-1)?.revision ?? 0;
  const [cursor, setCursor] = useState<number | null>(firstCursor > 1 ? firstCursor : null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const activeRef = useRef(true);
  useEffect(() => { activeRef.current = true; return () => { activeRef.current = false; }; }, []);

  async function loadPage() {
    if (!cursor || loading) return;
    setLoading(true);
    setError("");
    try {
      const page = await getOlderActivity(data.projectId, cursor);
      if (!activeRef.current) return;
      setOlderEvents((prev) => [...prev, ...page.activity]);
      setOlderEvidence((prev) => [...prev, ...page.evidence]);
      setCursor(page.nextBeforeRevision);
    } catch (cause) { if (activeRef.current) setError(errorMessage(cause)); }
    finally { if (activeRef.current) setLoading(false); }
  }

  const combined = { ...data, activity: [...data.activity, ...olderEvents],
    evidence: [...new Map([...data.evidence, ...olderEvidence].map((row) => [row.id, row])).values()] };

  const detailTitle = detail?.kind === "evidence" ? detail.row.title
    : detail?.kind === "activity" ? ACTIVITY_LABEL[detail.row.type] : "";

  return <>
    <div className="lc-rec-list">
      {showHistory ? (
        combined.activity.length ? combined.activity.map((row) => <ActivityRow key={row.revision} row={row} data={combined} onOpen={setDetail} />)
          : <p className="gl-muted">项目的证据登记和评审决定会出现在这里。</p>
      ) : (
        combined.evidence.length ? combined.evidence.map((row) => <EvidenceRow key={row.id} row={row} data={combined} onOpen={setDetail} />)
          : <p className="gl-muted">还没有证据。可从上方的阶段条件开始登记。</p>
      )}
    </div>
    {error && <p role="alert" className="gl-error">{error}</p>}
    {cursor !== null && <button className="ws-btn" disabled={loading} onClick={() => void loadPage()}>
      {loading ? "读取中…" : "加载更早记录"}</button>}
    <Dialog open={detail !== null} onClose={() => setDetail(null)} title={detailTitle}
      footer={detail ? <button type="button" className="ws-btn ws-btn-primary" onClick={() => setDetail(null)}>关闭</button> : undefined}>
      {detail?.kind === "evidence" ? <EvidenceDetail row={detail.row} />
        : detail?.kind === "activity" ? <ActivityDetail row={detail.row} data={combined} /> : null}
    </Dialog>
  </>;
}

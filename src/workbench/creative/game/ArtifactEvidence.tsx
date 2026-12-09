import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { StatusBadge, WorkspaceState, type StatusTone } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { artifactStatusLabels, recheckGameArtifact, type GameArtifactCheck, type GameArtifactStatus } from "./artifactCheck";
import "./artifact-evidence.css";

const tones: Record<GameArtifactStatus, StatusTone> = {
  available: "success", stale: "warning", missing: "warning", untrusted: "danger", blocked: "warning",
};

export function ArtifactStatus({ check, previous = false }: { check?: GameArtifactCheck | null; previous?: boolean }) {
  if (check?.source === "execution_receipt") {
    return <StatusBadge tone={tones[check.status]} size="sm">执行未通过</StatusBadge>;
  }
  return <StatusBadge tone={check ? tones[check.status] : "neutral"} size="sm">
    {check ? previous ? check.status === "available" ? "上次检查有效" : `上次检查：${artifactStatusLabels[check.status]}` : artifactStatusLabels[check.status] : "尚未复核"}
  </StatusBadge>;
}

/** 只追加新的复核事实；原运行结果、执行回执与历史审批不在此修改。 */
export default function ArtifactEvidence({ projectId, runId, check, readonly, onChanged, onExecute, executeLabel = "重新执行用例" }: {
  projectId: string;
  runId: string;
  check?: GameArtifactCheck | null;
  readonly: boolean;
  onChanged?: () => void;
  onExecute?: () => void;
  executeLabel?: string;
}) {
  const [current, setCurrent] = useState(check);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const alive = useRef(false);
  const executionFailed = current?.source === "execution_receipt";
  useEffect(() => { setCurrent(check); setError(""); }, [check]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function recheck() {
    if (readonly || lock.current || executionFailed) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await recheckGameArtifact(projectId, runId);
      if (alive.current) {
        setCurrent(next);
        onChanged?.();
      }
    } catch (cause) {
      if (alive.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return <section className="game-artifact-evidence" aria-label="构建产物证据" aria-busy={busy}>
    <div className="game-artifact-heading"><strong>产物完整性</strong><ArtifactStatus check={current} previous={Boolean(error)} />{error && <StatusBadge tone="warning" size="sm">当前状态未知</StatusBadge>}</div>
    {current ? <>
      <p>{current.reason}</p>
      <dl>
        <div><dt>原始 SHA-256</dt><dd className="game-artifact-digest">{current.originalSha256 || "未取得原始摘要"}</dd></div>
        <div><dt>当前 SHA-256</dt><dd className="game-artifact-digest">{current.currentSha256 ?? "未取得当前摘要"}</dd></div>
        <div><dt>最近验证时间</dt><dd>{current.checkedAt ? formatLocalizedDateTime(current.checkedAt) : "尚无内容复核记录"}</dd></div>
        <div><dt>结果来源</dt><dd>{current.source || "未提供"}</dd></div>
        <div><dt>执行器</dt><dd>{current.executorId || "未提供"}</dd></div>
        {current.artifactPath && <div><dt>原始文件路径</dt><dd>{current.artifactPath}</dd></div>}
      </dl>
      {current.status === "missing" && <p>先在「构建与测试」重新定位产物或登记新的构建，再回到用例重新执行。</p>}
      {!executionFailed && current.status === "untrusted" && <p>路径超出授权项目目录或无法建立可信关系，不能继续执行校验。请修正产物登记；安全校验不能通过人工确认绕过。</p>}
      {!executionFailed && current.status === "blocked" && <p>当前无法安全读取产物。排除占用或读取条件后，可重新复核。</p>}
    </> : <p>尚无产物内容复核记录，原执行结果保留为历史事实。</p>}
    {error && <WorkspaceState kind="stale-error" title="复核失败，保留上次检查记录" hint={error} density="inline" />}
    {busy && <p role="status">正在读取产物并复核 SHA-256…</p>}
    {readonly ? <p>项目已归档，证据历史只读。</p> : <div className="game-artifact-actions">
      {!executionFailed && <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={() => void recheck()}>
        <RefreshCw size={13} /> 重新复核证据
      </button>}
      {onExecute && <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={onExecute}>{executeLabel}</button>}
    </div>}
    <p className="game-artifact-history-note">复核追加独立检查事实；重新执行会创建新的请求与运行，原回执不变。</p>
  </section>;
}

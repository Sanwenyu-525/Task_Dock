import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, InlineDisclosure, StatusBadge } from "../../../../components/ui";
import { readDevelopmentEvidence } from "../../../../lib/developmentEvidence";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleResource } from "./useLifecycleResource";
import { BuildCommitEvidence } from "../BuildCommit";
import { ReviewArtifact, assertionStatus } from "./ReviewArtifact";
import "./lifecycleEvidence.css";

export interface LifecycleEvidenceRef { kind: string; id: string; title?: string }

const KINDS: Record<string, string> = { collab: "协作证据", evidence: "协作证据", acceptance: "人工验收记录",
  handoff: "任务交接包", build: "构建记录", review: "功能人工验收" };
const canonicalKind = (kind: string) => kind === "evidence" ? "collab" : kind;
const VERDICTS = { pass: "通过", fail: "失败", blocked: "阻塞", waived: "豁免", not_verified: "未验证" };
type ReviewResult = { criterion: string; verdict: keyof typeof VERDICTS; note: string; evidenceKind: string; evidenceId: string;
  assertionName?: string; assertionStatus?: string; artifact?: React.ComponentProps<typeof ReviewArtifact>["run"];
  evidenceTitle?: string; evidenceDetail?: string };
const textValue = (value: unknown) => typeof value === "string" ? value : "";

function reviewResults(record: Record<string, unknown> | null): ReviewResult[] | null {
  if (typeof record?.results_json !== "string") return null;
  try {
    const rows: unknown = JSON.parse(record.results_json);
    return Array.isArray(rows) && rows.length > 0 && rows.every((row: unknown) => {
      if (!row || typeof row !== "object") return false;
      const entry = row as Record<string, unknown>;
      if (entry.artifact != null) {
        const target = entry.artifact as Record<string, unknown>;
        if (typeof target.bytes !== "number" || !["buildLinkId", "runId", "digest", "commit", "repoName",
          "devProjectId", "buildId", "artifactName", "artifactSha256", "reportSha256", "reportFile", "sourceName",
          "observedAt", "verdict"].every(key => typeof target[key] === "string")) return false;
      }
      return typeof entry.criterion === "string" && entry.criterion.trim()
        && typeof entry.verdict === "string" && Object.hasOwn(VERDICTS, entry.verdict)
        && [entry.note, entry.evidenceKind, entry.evidenceId].every((value) => typeof value === "string");
    }) ? rows as ReviewResult[] : null;
  } catch { return null; }
}

/** 只读详情复用同一主体核验和渲染；既有 Dialog 或来源检查器内联呈现。 */
export default function LifecycleEvidenceDetail({ workspaceProjectId, evidence, sourceLabel, onClose, expectedTaskId, presentation = "dialog" }: {
  workspaceProjectId: string; evidence: LifecycleEvidenceRef; sourceLabel: string; onClose: () => void;
  expectedTaskId?: string;
  presentation?: "dialog" | "inline";
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (presentation === "inline") heading.current?.focus(); }, [presentation, evidence.id]);
  const [refresh, setRefresh] = useState(0);
  const [reference, setReference] = useState<LifecycleEvidenceRef | null>(null);
  const detail = useLifecycleResource(JSON.stringify([workspaceProjectId, evidence.kind, evidence.id, expectedTaskId]), async () => {
    const result = await readDevelopmentEvidence({ workspaceProjectId, kind: evidence.kind, id: evidence.id });
    if (result.workspaceProjectId !== workspaceProjectId || result.id !== evidence.id
      || canonicalKind(result.kind) !== canonicalKind(evidence.kind)) throw new Error("证据详情与所选记录不一致");
    if (expectedTaskId) {
      const kind = canonicalKind(result.kind);
      const record = result.record;
      const matches = kind === "build" || kind === "handoff" ? record?.task_id === expectedTaskId
        : (kind === "acceptance" || kind === "collab") && record?.subject_kind === "task"
          && record.subject_id === expectedTaskId;
      if (!matches) throw new Error("证据原始主体不属于所选任务或无法核验");
    }
    return result;
  }, true, refresh);
  const data = detail.data;
  // 旧版纯文本没有关联对象，仍按证据正文显示。结构化台账必须核对仓库归属。
  const unboundBuild = data?.kind === "build" && (data.record != null || data.buildCommitVerification != null)
    && !textValue(data.record?.dev_project_id).trim();
  const review = data?.kind === "review" ? reviewResults(data.record) : null;
  const acceptance = data?.kind === "acceptance" && typeof data.record?.summary === "string"
    && typeof data.record.verdict === "string" && Object.hasOwn(VERDICTS, data.record.verdict) ? data.record : null;
  const snapshot = textValue(data?.record?.code_snapshot);
  const actor = textValue(data?.record?.actor);
  const verdictLabel = acceptance ? VERDICTS[acceptance.verdict as keyof typeof VERDICTS] : null;
  const verdictTone = acceptance?.verdict === "pass" ? "success" : acceptance?.verdict === "fail" ? "danger"
    : acceptance?.verdict === "blocked" || acceptance?.verdict === "not_verified" ? "warning" : "neutral";
  const title = data?.title || evidence.title || "证据详情";
  const back = <button className={presentation === "inline" ? "btn small" : "btn"} type="button" onClick={onClose}>返回{sourceLabel}</button>;
  const body = <div className="lifecycle-detail-body">
      <p className="lifecycle-meta">来自{sourceLabel} · {KINDS[evidence.kind] ?? "历史证据引用"}。查看记录不会改变验收结论。</p>
      {detail.busy && <p role="status">正在读取所选证据…</p>}
      {detail.error && <p role="alert">证据读取失败：{errorMessage(detail.error)}</p>}
      {(detail.error || data && !data.available) && <button className="btn small" type="button" disabled={detail.busy}
        onClick={() => setRefresh((value) => value + 1)}>重试读取证据</button>}
      {data && <>
        {!data.available && <p role="status">证据当前不可用：{data.unavailableReason || "原始内容无法读取，保留的记录仍可核对。"}</p>}
        {data.previewDataUrl && <section aria-label="证据图片"><h4>证据图片</h4>
          <img className="lifecycle-evidence-image" src={data.previewDataUrl} alt={data.title || evidence.title || "证据原图"} /></section>}
        {review && <section aria-label="人工验收原结果"><h4>逐条验收原结果</h4>
          {typeof data.record?.feature_revision === "number" && <p>登记时功能修订 {data.record.feature_revision}</p>}
          {actor && <p>验收者：{actor}</p>}{snapshot && !review[0].artifact && <p>代码快照：{snapshot}</p>}
          {review[0].artifact && <ReviewArtifact run={review[0].artifact} />}
          {!snapshot && textValue(data.record?.observed_head) && <p>读取时提交：{textValue(data.record?.observed_head)}</p>}
          <ol className="lifecycle-records">{review.map((result, index) => <li key={index}>
            <h4>{result.criterion}</h4><p>人工结论：{VERDICTS[result.verdict]}</p>
            <p>备注：{result.note || "未填写"}</p>
            {result.evidenceKind === "artifact_test" ? <p className="lq-run-assertion">
              {result.assertionName ? `测试断言 · ${textValue(result.assertionName)} · ${assertionStatus(textValue(result.assertionStatus))}`
                : `测试执行 · ${result.evidenceId}`}</p>
              : result.evidenceId ? <><p>证据：{KINDS[result.evidenceKind] ?? "历史证据引用"} · {result.evidenceId}</p>
              <button className="btn ghost small" type="button" onClick={() => setReference({ kind: result.evidenceKind,
                id: result.evidenceId, title: textValue(result.evidenceTitle) })}>{textValue(result.evidenceTitle) || "查看引用证据"}</button>
              {textValue(result.evidenceDetail) && <p>{textValue(result.evidenceDetail)}</p>}</> : <p>证据：未关联</p>}
          </li>)}</ol>
        </section>}
        {acceptance && <section aria-label="人工验收记录结果"><h4>人工验收结果</h4>
          {presentation === "inline" ? <StatusBadge tone={verdictTone}>人工结论：{verdictLabel}</StatusBadge>
            : <p>人工结论：{verdictLabel}</p>}
          <p className="lifecycle-prose">摘要：{textValue(acceptance.summary) || "未填写"}</p>
        </section>}
        {unboundBuild && data.available && <p role="status">此历史关联未指定仓库，无法确认原构建的提交。请在「构建与验收」中按仓库核对。</p>}
        {data.kind === "build" && !unboundBuild && data.buildCommitVerification && <section aria-label="构建提交来源">
          <h4>当前仓库的 Git 提交 · {textValue(data.record?.repo_name) || "构建仓库"}</h4>
          <p>关联时未保存仓库路径和提交。以下结果只核对当前登记仓库中的同号构建。</p>
          <BuildCommitEvidence verification={data.buildCommitVerification} />
        </section>}
        {data.text && !review && !acceptance && !unboundBuild && !data.buildCommitVerification && <section aria-label="证据正文"><h4>证据正文与结果</h4><pre className="lifecycle-prose">{data.text}</pre></section>}
        {!data.text && !data.previewDataUrl && !review && !acceptance && data.available && <p>这条记录没有文本正文，可展开原始记录核对结果。</p>}
        {data.record != null && !unboundBuild && <InlineDisclosure title={data.kind === "build" ? "构建关联与当前台账" : "原始记录"}>
          <pre className="lifecycle-prose">{JSON.stringify(data.record, null, 2)}</pre></InlineDisclosure>}
      </>}
    </div>;
  if (presentation === "inline") return <section aria-label="证据详情" className="lifecycle-detail-body">
    {reference ? <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={reference}
      sourceLabel="人工验收原结果" presentation="inline" onClose={() => setReference(null)} /> : <>
      <h4 tabIndex={-1} ref={heading}>{title}</h4>{back}{body}
    </>}
  </section>;
  return <Dialog open pageNavigation title={title} ariaLabel="证据详情" size="lg" onClose={onClose} footer={back}>
    {body}
    {reference && <LifecycleEvidenceDetail workspaceProjectId={workspaceProjectId} evidence={reference}
      sourceLabel="人工验收原结果" onClose={() => setReference(null)} />}
  </Dialog>;
}

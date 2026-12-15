import { InlineDisclosure, Select, StatusBadge } from "../../../../components/ui";
import type { LifecycleQuality, ReviewRun } from "../../../../lib/developmentLifecycleDelivery";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import "./reviewArtifact.css";

const reports = { pass: "通过", fail: "失败", incomplete: "不完整" };
const statuses: Record<string, string> = { passed: "通过", failed: "失败", skipped: "跳过" };
export const assertionStatus = (status?: string | null) => (status && statuses[status]) || "状态未记录";
export const runKey = (run: ReviewRun) => JSON.stringify([run.buildLinkId, run.runId, run.digest]);

export function ReviewArtifact({ run }: { run: NonNullable<LifecycleQuality["history"][number]["artifact"]> }) {
  return <div className="lq-run">
    <div className="lq-run-title">
      <strong>{run.artifactName}</strong>
      <StatusBadge tone={run.verdict === "pass" ? "info" : "warning"} size="sm">报告{reports[run.verdict]}</StatusBadge>
      <span>{run.bytes.toLocaleString()} 字节</span>
    </div>
    <dl>
      <dt>仓库</dt><dd>{run.repoName} · 构建 {run.buildId} · 提交 {run.commit.slice(0, 12)}</dd>
      <dt>测试报告</dt><dd>{run.sourceName} · {run.reportFile}</dd>
      <dt>测试执行</dt><dd><time dateTime={run.observedAt}>{formatLocalizedDateTime(run.observedAt)}</time> · {run.runId}</dd>
    </dl>
    <InlineDisclosure title="查看完整提交与摘要">
      <dl>
        <dt>提交</dt><dd><code>{run.commit}</code></dd>
        <dt>制品 SHA-256</dt><dd><code>{run.artifactSha256}</code></dd>
        <dt>报告 SHA-256</dt><dd><code>{run.reportSha256}</code></dd>
        <dt>仓库 ID</dt><dd><code>{run.devProjectId}</code></dd>
        <dt>构建关联 ID</dt><dd><code>{run.buildLinkId}</code></dd>
        <dt>执行摘要</dt><dd><code>{run.digest}</code></dd>
      </dl>
    </InlineDisclosure>
  </div>;
}

export function ReviewRunField({ quality, run, manual, disabled, onChange }: {
  quality: LifecycleQuality; run?: ReviewRun; manual: boolean; disabled: boolean; onChange: (key: string) => void;
}) {
  const runs = quality.artifactRuns ?? [];
  const unavailable = runs.filter((entry) => entry.unavailableReason);
  const count = (status: string) => run?.assertions.filter((entry) => entry.status === status).length;
  return <div className="lq-run-field">
    <label className="lq-field">构建制品测试执行
      <Select block ariaLabel="构建制品测试执行" disabled={disabled || runs.length === unavailable.length}
        value={run ? runKey(run) : manual ? "none" : ""} placeholder="选择一次测试执行" onChange={onChange}
        options={[{ value: "none", label: "不绑定制品，仅登记非通过结论" }, ...runs.map((entry) => ({
          value: runKey(entry), disabled: Boolean(entry.unavailableReason),
          label: `${entry.unavailableReason ? "不可用" : entry.verificationPending ? "待核验" : reports[entry.verdict]} · ${entry.sourceName} · ${entry.artifactName} · ${entry.buildId} · ${entry.repoName} · ${entry.runId}`,
          hint: entry.runId.length > 16 ? `…${entry.runId.slice(-8)}` : undefined,
        }))]} />
    </label>
    {quality.runsTruncated && <p className="lq-banner" role="status">仅显示部分测试执行。未列出的执行不在本次可选范围内。</p>}
    {unavailable.length > 0 && <ul className="lq-run-unavailable">{unavailable.map((entry) =>
      <li key={runKey(entry)}>{entry.artifactName} · {entry.runId} 不可用：{entry.unavailableReason}</li>)}</ul>}
    {run ? <>
      <ReviewArtifact run={run} />
      {run.verificationPending && <p role="status" className="lq-banner">本次读取已达核验上限。这里显示的是已保存结果，确认时将核对制品和报告。</p>}
      <p className="lq-run-summary" role="status">断言 {run.assertions.length} 条 · 通过 {count("passed")} · 失败 {count("failed")} · 跳过 {count("skipped")}</p>
      {run.verdict !== "pass" && <p className="lq-banner is-warning">整份报告{reports[run.verdict]}，即使个别断言通过，也不能登记通过。</p>}
    </> : <p className="lq-lead">{runs.length === unavailable.length
      ? "暂无可选测试执行。请先将功能任务关联到明确仓库的构建，在「构建与验收」保存制品报告后刷新。原文件变化时，请恢复原件或关联新执行。"
      : "如需登记通过，请先选择制品的测试执行。"}未绑定制品时，填写快照和理由可登记失败、阻塞或豁免。</p>}
  </div>;
}

export function ReviewAssertion({ run, index, name, disabled, onChange }: {
  run: ReviewRun; index: number; name?: string; disabled: boolean; onChange: (name: string) => void;
}) {
  const selected = run.assertions.find((item) => item.name === name);
  return <label>测试断言
    <Select block ariaLabel={`第 ${index + 1} 项测试断言`} value={name ? JSON.stringify(name) : ""}
      disabled={disabled || !run.assertions.length} placeholder={run.assertions.length ? "选择本次执行中的断言" : "本次执行没有断言"}
      options={[{ value: "none", label: "不关联断言" }, ...run.assertions.map((entry) => ({
        value: JSON.stringify(entry.name), label: `${assertionStatus(entry.status)} · ${entry.name}`,
      }))]} onChange={(value) => onChange(value === "none" ? "" : JSON.parse(value))} />
    {selected && (selected.status !== "passed" || selected.name.length > 18) &&
      <span className="lq-run-assertion">{selected.name}{selected.status !== "passed" && "，不能作为通过依据"}</span>}
  </label>;
}

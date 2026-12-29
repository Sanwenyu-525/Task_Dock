import { lazy, Suspense, useState, type ReactNode } from "react";
import { InlineDisclosure } from "../../../components/ui";
import type { ArtifactTestPage, ArtifactTestRun } from "./artifactTestApi";
import { formatDateTime } from "./ui";

const FailureBugs = lazy(() => import("./FailureBugs").then(module => ({ default: module.FailureBugs })));
const verdict = { pass: "通过", fail: "失败", incomplete: "未完成" };
const result = { passed: "通过", failed: "失败", skipped: "跳过" };
const channels: Record<string, string> = {
  automated: "自动化", browser: "浏览器", native: "原生", device: "设备", external: "外部",
};

export function ArtifactTestEvidence({ snapshot, failureAction }: {
  snapshot: ArtifactTestRun["snapshot"];
  failureAction?: (name: string) => ReactNode;
}) {
  const { current, target, report } = snapshot;
  const { artifact, commit } = current;
  return <div className="artifact-test-group">
    <strong data-verdict={report.verdict}>所选测试{verdict[report.verdict]} · 通过 {report.passed} · 失败 {report.failed} · 跳过 {report.skipped}</strong>
    <p>仅统计清单指定的 {report.assertions.length} 项，整份报告共 {report.total} 项。</p>
    <ul className="artifact-test-cases" aria-label="所选测试结果" tabIndex={0}>
      {report.assertions.map((item, index) => <li key={index}>
        <span data-result={item.status}>{result[item.status]}</span><code>{item.name}</code>
        {item.status === "failed" && failureAction?.(item.name)}
      </li>)}
    </ul>
    <dl>
      <dt>执行时间</dt><dd>{formatDateTime(report.observedAt)} · {channels[report.channel] ?? report.channel} · 退出码 {report.exitCode}</dd>
      <dt>命令</dt><dd><code>{report.command}</code></dd>
      <dt>外部报告</dt><dd><code>test-reports/{report.sourceName}/{report.reportFile}</code></dd>
      <dt>制品</dt><dd>{artifact.name} · {artifact.bytes.toLocaleString()} 字节 · 提交 <code>{commit.slice(0, 12)}</code></dd>
    </dl>
    <InlineDisclosure title="查看核验详情">
      <dl>
        <dt>完整提交</dt><dd><code>{commit}</code></dd>
        <dt>制品 SHA-256</dt><dd><code>{artifact.sha256}</code></dd>
        <dt>台账摘要</dt><dd><code>{target.ledgerDigest}</code></dd>
        <dt>清单 SHA-256</dt><dd><code>{report.manifestSha256}</code></dd>
        <dt>报告 SHA-256</dt><dd><code>{report.reportSha256}</code></dd>
      </dl>
    </InlineDisclosure>
  </div>;
}

export function ArtifactTestHistory({ page, savedId, readOnly }: {
  page: ArtifactTestPage; savedId?: string; readOnly: boolean;
}) {
  const { current, history, historyTruncated } = page;
  const [selected, setSelected] = useState<{ run: ArtifactTestRun; name: string } | null>(null);
  const [updated, setUpdated] = useState(() => new Set<string>());
  return <section className="artifact-test-group">
    <strong>历史记录 · {history.length} 条{historyTruncated && "（仅显示最近记录）"}</strong>
    {!history.length ? <p>此构建的该制品还没有关联测试记录。</p> :
      <div className="artifact-test-history">
        {history.map(run => {
          const { operationId, receivedAt, snapshot } = run;
          const { report, current: recorded } = snapshot;
          const matches = current && recorded.commit === current.commit
            && recorded.artifact.sha256 === current.artifact.sha256 && recorded.artifact.bytes === current.artifact.bytes
            && snapshot.target.ledgerDigest === page.target.ledgerDigest;
          return <InlineDisclosure key={operationId} defaultExpanded={operationId === savedId}
            title={<><strong>{matches ? "与当前文件一致" : "仅历史"}</strong> · {report.sourceName} · 所选测试{verdict[report.verdict]} · {formatDateTime(report.observedAt)}</>}>
            <p>关联于 {formatDateTime(receivedAt)}{!matches && (current ? " · 台账、提交或文件已变化" : " · 当前文件无法核验")}</p>
            {run.provenance === "local_vitest" && <p>本机 Vitest · 执行 {operationId}{run.retestOf && ` · 复测自 ${run.retestOf}`}</p>}
            <ArtifactTestEvidence snapshot={snapshot} failureAction={name => {
              const changed = updated.has(JSON.stringify([operationId, name]));
              const count = page.failureBugCounts?.find(c => c.runId === operationId && c.assertionName === name)?.count;
              const label = changed ? "查看已关联 Bug" : count ? `已关联 Bug · ${count}` : readOnly ? "查看关联" : "关联 Bug";
              return <button type="button" className="btn sm" aria-label={`${label} · ${name}`}
                onClick={() => setSelected({ run, name })}>{label}</button>;
            }} />
          </InlineDisclosure>;
        })}
      </div>}
    {selected && <Suspense fallback={<p role="status">正在加载 Bug 关联…</p>}>
      <FailureBugs run={selected.run} assertionName={selected.name} readOnly={readOnly}
      onClose={() => setSelected(null)}
      onLinked={() => setUpdated(previous => new Set(previous).add(JSON.stringify([selected.run.operationId, selected.name])))} />
    </Suspense>}
  </section>;
}

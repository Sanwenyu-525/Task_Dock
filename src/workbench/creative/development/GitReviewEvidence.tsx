import { InlineDisclosure } from "../../../components/ui";
import { CodeReviewPanel } from "./CodeReviewPanel";
import type { GitReviewPage, GitReviewSnapshot } from "../../../lib/developmentGitReview";
import { formatDateTime } from "./ui";

const changes = new Map([
  ["A", "新增"], ["M", "修改"], ["D", "删除"], ["R", "重命名"], ["C", "复制"], ["T", "类型变更"],
]);

export function GitReviewEvidence({ snapshot, operationId }: { snapshot: GitReviewSnapshot; operationId?: string }) {
  const { repository, candidate, files, filesTruncated, target } = snapshot;
  return <div className="git-review-group">
    {filesTruncated && <p role="status">文件列表已截断，仅显示前 {files.length} 项。</p>}
    {files.length > 0 && <>
      <strong>变更文件 · {files.length}{filesTruncated ? "+" : ""}</strong>
      <ul className="git-review-files" aria-label="变更文件" tabIndex={0}>
        {files.map(({ status, path }, index) => <li key={index}>
          <span>{changes.get(status) ?? status}</span><code><bdi>{path}</bdi></code>
        </li>)}
      </ul>
    </>}
    <dl className="git-review-range">
      <dt>起始提交</dt><dd><code>{candidate.fromCommit}</code></dd>
      <dt>结束提交</dt><dd><code>{candidate.toCommit}</code></dd>
    </dl>
    <InlineDisclosure title="任务与台账详情" className="git-review-details">
      <dl className="git-review-facts">
        <dt>任务快照</dt><dd>{snapshot.taskTitle} · <code>{target.taskId}</code></dd>
        {target.reportId && <>
          <dt>关联报告</dt><dd>{snapshot.reportSummary} · <code>{target.reportId}</code></dd>
          <dt>交接编号</dt><dd><code>{target.handoffId}</code></dd>
        </>}
        <dt>仓库</dt><dd>{repository.name} · <code>{repository.rootPath}</code></dd>
        <dt>集成任务</dt><dd>{candidate.module && `${candidate.module} · `}<code>{candidate.integrationTaskId}</code></dd>
        <dt>台账负责人</dt><dd>{candidate.owner || "未登记"}</dd>
        <dt>台账摘要</dt><dd><code>{candidate.ledgerDigest}</code></dd>
        {operationId && <><dt>回执编号</dt><dd><code>{operationId}</code></dd></>}
      </dl>
    </InlineDisclosure>
  </div>;
}

export function GitReviewHistory({ page, savedId, readOnly }: { page: GitReviewPage; savedId?: string; readOnly?: boolean }) {
  return <section className="git-review-group">
    <h4>{page.target.reportId ? "此报告" : "本任务"}的核对记录 · {page.history.length}{page.historyTruncated ? "+" : ""}</h4>
    {page.historyTruncated && <p>还有更早的核对记录，可在下方继续加载。</p>}
    {!page.history.length ? <p>还没有核对记录。</p> : <div className="git-review-history">
      {page.history.map(({ snapshot, operationId, confirmedAt }) => {
        const { candidate, target, repository } = snapshot;
        return <InlineDisclosure key={operationId} defaultExpanded={operationId === savedId}
          title={`${formatDateTime(confirmedAt)} · ${repository.name} · ${candidate.integrationTaskId} · ${candidate.toCommit.slice(0, 10)} · ${target.reportId ? "报告 " + target.reportId.slice(0, 8) : "任务"}`}>
          <GitReviewEvidence snapshot={snapshot} operationId={operationId} />
          <CodeReviewPanel reviewKey={{ target, receiptId: operationId }} readOnly={!!readOnly || page.readOnly} />
        </InlineDisclosure>;
      })}
    </div>}
  </section>;
}

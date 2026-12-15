import { useState } from "react";
import { InlineDisclosure } from "../../../../components/ui";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { readBugFailures } from "../failureBugApi";
import { useLifecycleResource } from "./useLifecycleResource";
import "./bugFailureSources.css";

export function BugFailureSources({ target }: { target: EntityRef }) {
  const [version, setVersion] = useState(0);
  const { data, busy, error } = useLifecycleResource(JSON.stringify(target), async () => {
    const result = await readBugFailures(target.workspaceProjectId, target.id);
    if (result.workspaceProjectId !== target.workspaceProjectId || result.bugId !== target.id
        || result.planningProjectId !== target.planningProjectId
        || result.sources.some(row => row.failure.workspaceProjectId !== target.workspaceProjectId)) {
      throw new Error("测试来源与所选 Bug 不一致");
    }
    return result;
  }, true, version);
  if (error) return <p role="alert">读取失败测试来源时出错。{error.message}{" "}
    <button type="button" className="btn small" onClick={() => setVersion(value => value + 1)}>重试读取来源</button>
  </p>;
  if (busy) return <p role="status">正在读取测试来源…</p>;
  if (!data || (!data.sources.length && !data.unavailable)) return null;
  return <section className="bug-failure-sources" aria-label="失败测试来源">
    <h4>失败测试来源 · {data.sources.length}{data.truncated && "（仅显示最近 50 条）"}</h4>
    {data.unavailable > 0 && <p role="status">另有 {data.unavailable} 条记录或所属仓库已不可访问。</p>}
    {data.sources.length > 0 && <ul tabIndex={0}>{data.sources.map(({ failure, ...source }) =>
      <li key={JSON.stringify([failure.runId, failure.assertionName])}>
        <strong>{failure.assertionName}</strong>
        <span>{source.artifactName} · 构建 {source.buildId} · 提交 <code>{source.commit.slice(0, 12)}</code></span>
        <InlineDisclosure title={`执行于 ${formatLocalizedDateTime(source.observedAt)} · 查看历史证据`}>
          <dl>
            <dt>关联时间</dt><dd>{formatLocalizedDateTime(source.linkedAt)}</dd>
            <dt>执行 ID</dt><dd>{failure.runId}</dd>
            <dt>仓库 ID</dt><dd>{source.devProjectId}</dd>
            <dt>完整提交</dt><dd>{source.commit}</dd>
            <dt>制品 SHA-256</dt><dd>{source.artifactSha256}</dd>
            <dt>外部报告</dt><dd>{source.reportFile}</dd>
            <dt>报告 SHA-256</dt><dd>{source.reportSha256}</dd>
          </dl>
        </InlineDisclosure>
      </li>)}</ul>}
  </section>;
}

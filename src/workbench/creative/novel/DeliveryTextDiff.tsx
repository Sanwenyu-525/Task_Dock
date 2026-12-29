import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { revealInScroller } from "../../../lib/revealInScroller";
import type { NovelExportDetail } from "./exportIpc";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import { diffStatsText, type NovelRevisionDiff, type NovelRevisionDiffEndpoint } from "./manuscriptTypes";
import { errorText } from "./shared";
import "./novelBetaRead.css";

type Source = Pick<NovelExportDetail["chapters"][number], "chapterId" | "revisionId" | "revisionNo" | "contentSha256">;
type Props = { projectId: string; before: Source; after: Source | null; id?: string };

function matches(endpoint: NovelRevisionDiffEndpoint, source: Source | null) {
  return source === null
    ? endpoint.revisionId === null && endpoint.revisionNo === null && Boolean(endpoint.contentSha256)
    : endpoint.revisionId === source.revisionId && endpoint.revisionNo === source.revisionNo &&
      endpoint.contentSha256 === source.contentSha256;
}

export function DeliveryTextDiff(props: Props) {
  const { projectId, before, after } = props;
  if (!before.revisionId || (after !== null && (!after.revisionId || after.chapterId !== before.chapterId))) {
    return <p role="alert">缺少同一章节的交付快照，无法对比正文。</p>;
  }
  return <Comparison key={JSON.stringify([projectId, before.chapterId, before.revisionId, before.revisionNo, before.contentSha256, after?.revisionId, after?.revisionNo, after?.contentSha256])} {...props} />;
}

function Comparison({ projectId, before, after, id }: Props) {
  const region = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<NovelRevisionDiff | string | null>(null);

  useEffect(() => {
    let active = true;
    void novelManuscriptRevisionDiff(projectId, before.chapterId, before.revisionId, after?.revisionId ?? null).then(diff => {
      if (!active) return;
      if (!matches(diff.from, before) || !matches(diff.to, after)) {
        setResult("返回的版本与所选稿本不匹配，请重新读取交付记录。");
        return;
      }
      setResult(diff);
    }, cause => { if (active) setResult(errorText(cause)); });
    return () => { active = false; };
  }, [projectId, before.chapterId, before.revisionId, before.revisionNo, before.contentSha256,
    after?.revisionId, after?.revisionNo, after?.contentSha256, attempt]);

  useLayoutEffect(() => {
    if (!after && result !== null) revealInScroller(region.current);
  }, [after, result]);
  const failed = typeof result === "string";
  const changes = result && !failed ? result.lines.filter(line => line.kind !== "equal") : [];
  return <section ref={region} id={id} className="novel-beta-original-content"
    aria-label={after ? "两份交付稿正文差异" : "交付原稿与当前正文对比"}>
    <h4>{after ? `基准稿 v${before.revisionNo} → 选中稿 v${after.revisionNo}` : `交付时版本 v${before.revisionNo} → 当前已保存正文`}</h4>
    {failed ? <p role="alert" className="novel-field-error">正文对比失败：{result}</p>
      : <p role="status" className="novel-meta">{result ? diffStatsText(result.stats) : "正在对比正文…"}</p>}
    {changes.length > 0 && <ol className="novel-beta-read-list novel-beta-comparison" aria-label="正文差异" tabIndex={0}>
      {changes.map(line => <li key={`${line.oldLine}-${line.newLine}`}>
        {line.oldLine !== null && <div><span>− {after ? "基准稿" : "原稿"}第 {line.oldLine} 行</span>{line.oldText || "（空行）"}</div>}
        {line.newLine !== null && <div><span>＋ {after ? "选中稿" : "现稿"}第 {line.newLine} 行</span>{line.newText || "（空行）"}</div>}
      </li>)}
    </ol>}
    {(failed || !after) && <div className="novel-beta-read-actions">
      <button type="button" className="novel-btn-ghost" disabled={result === null}
        onClick={() => { setResult(null); setAttempt(value => value + 1); }}>
        {failed ? "重试对比" : "刷新对比"}
      </button>
    </div>}
  </section>;
}

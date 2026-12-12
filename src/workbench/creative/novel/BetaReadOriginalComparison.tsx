import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { revealInScroller } from "../../../lib/revealInScroller";
import type { BetaReadOriginal } from "./betaReadIpc";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import { diffStatsText, type NovelRevisionDiff } from "./manuscriptTypes";
import { errorText } from "./shared";

type Props = { projectId: string; original: BetaReadOriginal };

export function BetaReadOriginalComparison({ projectId, original }: Props) {
  if (original.chapterState !== "active" || original.content === null) return null;
  if (original.readFrom === "export_file") {
    return <p className="novel-meta">仅有交付 TXT，无法与当前正文逐行对比。</p>;
  }
  if (original.readFrom !== "snapshot" || !original.revisionId) return null;
  return <Comparison key={JSON.stringify([projectId, original.roundId, original.exportId, original.chapterId,
    original.revisionId, original.revisionNo, original.contentSha256])} projectId={projectId} original={original} />;
}

function Comparison({ projectId, original }: Props) {
  const { chapterId, revisionId, revisionNo, contentSha256 } = original;
  const contentId = useId();
  const region = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<NovelRevisionDiff | string | null>(null);

  useEffect(() => {
    if (!attempt) return;
    let active = true;
    void novelManuscriptRevisionDiff(projectId, chapterId, revisionId, null).then(diff => {
      if (!active) return;
      if (diff.from.revisionId !== revisionId || diff.from.revisionNo !== revisionNo ||
        diff.from.contentSha256 !== contentSha256 || diff.to.revisionId !== null || diff.to.revisionNo !== null) {
        setResult("返回的版本与交付原稿或当前正文不匹配，请重新读取原稿。");
        return;
      }
      setResult(diff);
    }, cause => { if (active) setResult(errorText(cause)); });
    return () => { active = false; };
  }, [projectId, chapterId, revisionId, revisionNo, contentSha256, attempt]);

  const expanded = attempt > 0;
  useLayoutEffect(() => {
    if (result !== null) revealInScroller(region.current);
  }, [result]);
  const changes = result && typeof result !== "string" ? result.lines.filter(line => line.kind !== "equal") : [];
  return <>
    <div className="novel-beta-read-actions">
      <button type="button" className="novel-btn-ghost" aria-expanded={expanded} aria-controls={contentId}
        onClick={() => { setResult(null); setAttempt(expanded ? 0 : 1); }}>
        {expanded ? "收起对比" : "与当前正文对比"}
      </button>
      {expanded && <button type="button" className="novel-btn-ghost" disabled={result === null}
        onClick={() => { setResult(null); setAttempt(value => value + 1); }}>
        {typeof result === "string" ? "重试对比" : "刷新对比"}
      </button>}
    </div>
    {expanded && <section ref={region} id={contentId} className="novel-beta-original-content" aria-label="交付原稿与当前正文对比">
      <h4>交付时版本 v{revisionNo} → 当前已保存正文</h4>
      {typeof result === "string" ? <p role="alert" className="novel-field-error">正文对比失败：{result}</p>
        : <p role="status" className="novel-meta">{result ? diffStatsText(result.stats) : "正在对比正文…"}</p>}
      {changes.length > 0 && <ol className="novel-beta-read-list novel-beta-comparison" aria-label="正文差异" tabIndex={0}>
        {changes.map(line => <li key={`${line.oldLine}-${line.newLine}`}>
          {line.oldLine !== null && <div><span>− 原稿第 {line.oldLine} 行</span>{line.oldText || "（空行）"}</div>}
          {line.newLine !== null && <div><span>＋ 现稿第 {line.newLine} 行</span>{line.newText || "（空行）"}</div>}
        </li>)}
      </ol>}
    </section>}
  </>;
}

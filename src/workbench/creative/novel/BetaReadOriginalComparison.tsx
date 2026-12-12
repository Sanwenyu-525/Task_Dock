import { useId, useState } from "react";
import type { BetaReadOriginal } from "./betaReadIpc";
import { DeliveryTextDiff } from "./DeliveryTextDiff";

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
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  return <>
    <div className="novel-beta-read-actions">
      <button type="button" className="novel-btn-ghost" aria-expanded={expanded} aria-controls={contentId}
        onClick={() => setExpanded(value => !value)}>
        {expanded ? "收起对比" : "与当前正文对比"}
      </button>
    </div>
    {expanded && <DeliveryTextDiff id={contentId} projectId={projectId} before={original} after={null} />}
  </>;
}

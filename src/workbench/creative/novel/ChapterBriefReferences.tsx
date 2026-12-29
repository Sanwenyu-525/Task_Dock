import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { errorText } from "./shared";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { novelOutlineBriefRefsList, OUTLINE_BRIEF_FIELD_LABELS, outlineBriefValueText,
  type OutlineBriefRefsNode, type OutlineBriefValue } from "./outlineBriefIpc";
import "./chapterBriefReferences.css";

const CHAPTER_REFERENCE_OPERATIONS = ["novel.story_brief","novel.outline","novel.chapter","novel.volume"] as const;
// Only the review inspector owns this subscription. The writing inspector
// already has one in its parent and supplies the refresh generation instead.
function ReviewBriefRefresh({projectId,open,refresh}:{projectId:string;open:boolean;refresh:()=>void}){
  useProjectOperationRefresh(projectId,CHAPTER_REFERENCE_OPERATIONS,refresh,!open);
  return null;
}
function isBriefValue(value: unknown): value is OutlineBriefValue {
  return value === null || typeof value === "string" || (Array.isArray(value) && value.every(item=>typeof item === "string"));
}
interface Props {
  projectId: string;
  chapterId: string;
  mode: "writing" | "review";
  outlineOrder?: ReadonlyMap<string, number>;
  refreshVersion?: number;
  onOpenOutlineNode?: (chapterId: string, nodeId: string) => void;
}

/** 正文和审校可以查阅同一章的企划采用记录，原有审校证据单独保存。 */
export function ChapterBriefReferences(props: Props) {
  return <ChapterBriefReferencesContent key={JSON.stringify([props.projectId, props.chapterId])} {...props} />;
}

function ChapterBriefReferencesContent({ projectId, chapterId, mode, outlineOrder, onOpenOutlineNode, refreshVersion = 0 }: Props) {
  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<OutlineBriefRefsNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [briefRevision,setBriefRevision] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setRows(null);
    setBriefRevision(null);
    setError(null);
    void novelOutlineBriefRefsList(projectId, { chapterId }).then((result) => {
      if (!current) return;
      if (!result || result.projectId !== projectId || !Number.isSafeInteger(result.briefRevision) || result.briefRevision < 0
        || !Array.isArray(result.nodes) || new Set(result.nodes.map(node=>node?.nodeId)).size !== result.nodes.length
        || result.nodes.some(node=>!node || node.chapterId!==chapterId || !node.nodeId || typeof node.nodeTitle!=="string"
          || !Number.isSafeInteger(node.refsVersion) || node.refsVersion < 0 || !Array.isArray(node.fields)
          || new Set(node.fields.map(reference=>reference?.field)).size !== node.fields.length
          || node.fields.some(reference=>!reference || !Object.hasOwn(OUTLINE_BRIEF_FIELD_LABELS,reference.field)
            || !Number.isSafeInteger(reference.capturedBriefRevision) || reference.capturedBriefRevision < 0
            || !isBriefValue(reference.capturedValue) || !isBriefValue(reference.currentValue) || typeof reference.stale!=="boolean"))) {
        setError("企划依据与本章不一致，请重新读取。");
        return;
      }
      setBriefRevision(result.briefRevision);
      setRows(result.nodes.filter((node) => node.fields.length > 0));
    }).catch((cause: unknown) => {
      if (current) setError(errorText(cause));
    });
    return () => { current = false; };
  }, [open, reload, refreshVersion, projectId, chapterId]);

  function openAction(row: OutlineBriefRefsNode) {
    if (mode !== "writing" || !onOpenOutlineNode) return null;
    const number = outlineOrder?.get(row.nodeId);
    if (!number) return <p className="novel-meta">来源节点已变化，请重新读取本章大纲。</p>;
    return <button type="button" className="ws-btn ws-btn-quiet chapter-outline-open"
      data-outline-node-id={row.nodeId} aria-label={`查看来源节点 ${number}「${row.nodeTitle}」`}
      onClick={() => onOpenOutlineNode(chapterId, row.nodeId)}>查看来源节点 {number}<ChevronRight size={12} aria-hidden="true" /></button>;
  }

  return (
    <details className="chapter-brief-references" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>本章企划依据</summary>
      {mode==="review"&&<ReviewBriefRefresh projectId={projectId} open={open} refresh={()=>setReload(value=>value+1)} />}
      {open && <div className="chapter-brief-reference-content">
        {mode === "review" && <p className="novel-meta">以下是本章当前的大纲采用记录。问题证据及版本见审校记录。</p>}
        {error && <p role="alert" className="novel-inline-error">读取企划依据失败。{error}</p>}
        {rows === null && !error && <p role="status" className="novel-meta">正在读取企划依据…</p>}
        {rows?.length === 0 && <p className="novel-meta">本章关联的大纲节点还未采用企划内容。</p>}
        {!!rows?.length && briefRevision!==null && <p className="novel-meta">当前企划 v{briefRevision} · 下方保留各节点采用时的原始内容。</p>}
        {rows?.map(row => <article key={row.nodeId} className="chapter-brief-reference-node">
          <h5>{row.nodeTitle}</h5>
          {openAction(row)}
          <dl>
            {row.fields.map((reference) => <div className="chapter-brief-reference-field" key={reference.field}>
              <dt>{OUTLINE_BRIEF_FIELD_LABELS[reference.field]} · 采用于企划 v{reference.capturedBriefRevision}</dt>
              <dd>{outlineBriefValueText(reference.capturedValue)}</dd>
              {reference.stale && <>
                <dt className="chapter-brief-reference-stale">企划已修改 · 当前内容</dt>
                <dd>{outlineBriefValueText(reference.currentValue) || "未填写"}</dd>
              </>}
            </div>)}
          </dl>
        </article>)}
        <button type="button" className="novel-btn" disabled={rows === null && !error}
          onClick={() => setReload((value) => value + 1)}>重新读取企划依据</button>
      </div>}
    </details>
  );
}

//! Saved evidence marks only. Temporary drag selection is native textarea selection.
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import "./ManuscriptSelectionBackdrop.css";

export interface ManuscriptTextSelection {
  start: number;
  end: number;
}

/** 读取 textarea 当前选区（原文下标，左闭右开）；折叠或无效时返回 null。 */
export function readManuscriptTextSelection(
  element: Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd"> | null,
  length: number,
): ManuscriptTextSelection | null {
  if (!element) return null;
  const max = Math.max(0, length);
  const start = Math.max(0, Math.min(element.selectionStart ?? 0, max));
  const end = Math.max(0, Math.min(element.selectionEnd ?? 0, max));
  return end > start ? { start, end } : null;
}

/** Only verified saved records may be passed to the visual overlay. Native textarea
 * selection is deliberately independent of this layer. */
export type ManuscriptSavedMark = ManuscriptTextSelection & { kind: "annotation" | "excerpt" | "review" | "legacy" };
export function ManuscriptSelectionBackdrop({ editor, text, ranges = [] }: {
  editor: RefObject<HTMLTextAreaElement | null>;
  text: string;
  ranges?: readonly ManuscriptSavedMark[];
}) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const valid = ranges.filter(range => Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && range.start >= 0 && range.end > range.start && range.end <= text.length);
  const points = [...new Set([0, text.length, ...valid.flatMap(range => [range.start, range.end])])].sort((a,b)=>a-b);
  useEffect(() => {
    const textarea=editor.current, backdrop=backdropRef.current;
    if(!textarea || !backdrop)return;
    const sync=()=>{backdrop.style.width=`${textarea.clientWidth}px`;backdrop.scrollTop=textarea.scrollTop;backdrop.scrollLeft=textarea.scrollLeft;};
    sync();textarea.addEventListener("scroll",sync);
    const resize=typeof ResizeObserver==="undefined"?null:new ResizeObserver(sync);resize?.observe(textarea);
    return()=>{textarea.removeEventListener("scroll",sync);resize?.disconnect();};
  },[editor,text,ranges]);
  return <div ref={backdropRef} aria-hidden="true" className="manuscript-selection-backdrop" data-active={valid.length?"true":"false"}>
    {valid.length>0&&points.slice(0,-1).map((start,index)=>{
      const end=points[index+1], kinds=valid.filter(range=>range.start<=start&&range.end>=end).map(range=>range.kind);
      const kind=kinds.includes("review")?"review":kinds.includes("annotation")?"annotation":kinds.includes("excerpt")?"excerpt":kinds.includes("legacy")?"legacy":null;
      return kind?<mark key={start} className="manuscript-selection-mark" data-kind={kind}>{text.slice(start,end)}</mark>:<span key={start}>{text.slice(start,end)}</span>;
    })}{valid.length>0&&text.endsWith("\n")?"\n":null}
  </div>;
}

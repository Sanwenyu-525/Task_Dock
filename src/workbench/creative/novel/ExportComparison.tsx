import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { revealInScroller } from "../../../lib/revealInScroller";
import { compareExports } from "./compareExports";
import { DeliveryTextDiff } from "./DeliveryTextDiff";
import type { NovelExportDetail } from "./exportIpc";

const PAGE_SIZE = 100;

function recordLabel({ record }: NovelExportDetail, ordinal?: number) {
  const scope = record.scopeKind === "selection" ? "选章" : "全书";
  return [ordinal && `第 ${ordinal} 次`, `${scope} ${record.chapterCount} 章`, formatLocalizedDateTime(record.createdAt), record.fileName]
    .filter(Boolean).join(" · ");
}

function chapterLabel(chapter: NovelExportDetail["chapters"][number]) {
  return `稿内第 ${chapter.position + 1} 项 · ${chapter.volumeTitle || "未分卷"} / ${chapter.chapterTitle} · v${chapter.revisionNo}`;
}

export function ExportComparison({ detail, ordinal }: { detail: NovelExportDetail | null; ordinal?: number }) {
  const [base, setBase] = useState<{ detail: NovelExportDetail; label: string } | null>(null);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (base && detail && base.detail.record.id !== detail.record.id) revealInScroller(panel.current);
  }, [base, detail]);
  // 翻页或读取另一份记录时 detail 会暂时清空，仍需保留基准。
  if (base && detail && base.detail.record.projectId !== detail.record.projectId) {
    setBase(null);
    return null;
  }
  if (!base) return detail && <div className="novel-text-export-tools">
    <button type="button" className="novel-btn-ghost"
      onClick={() => setBase({ detail, label: recordLabel(detail, ordinal) })}>设为对比基准</button>
    <span className="novel-meta">可与另一份导出记录逐章对比</span>
  </div>;

  return <section ref={panel} className="novel-text-export-detail" aria-label="交付稿对比">
    <div className="novel-text-export-tools">
      <h4>交付稿对比</h4>
      <button type="button" className="novel-btn-ghost" onClick={() => setBase(null)}>结束对比</button>
    </div>
    <p className="novel-text-export-path">基准稿 · {base.label}</p>
    {detail && detail.record.id !== base.detail.record.id ? <>
      <p className="novel-text-export-path">→ 选中稿 · {recordLabel(detail, ordinal)}</p>
      <ComparisonResults key={detail.record.id} base={base.detail} current={detail} />
    </> : <p role="status">请在上方导出记录中选择另一份交付稿，可翻页查找。</p>}
  </section>;
}

function ComparisonResults({ base, current }: { base: NovelExportDetail; current: NovelExportDetail }) {
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const contentId = useId();
  const list = useRef<HTMLUListElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = list.current;
    const target = content.current;
    if (!root || !target) return;
    // 异步结果可能比整个列表高，优先保留收起按钮和差异开头。
    const reveal = () => {
      const box = root.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const offset = rect.top - box.top;
      if (offset < 0) root.scrollTop += offset;
      else if (rect.bottom > box.bottom) root.scrollTop += Math.min(offset, rect.bottom - box.bottom);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(target);
    return () => observer.disconnect();
  }, [expandedId]);
  function changePage(next: number) {
    setExpandedId(null);
    setPage(next);
  }
  const { changes, modified, onlyBefore, onlyAfter, unchanged } = useMemo(
    () => compareExports(base, current), [base, current],
  );
  const pageCount = Math.ceil(changes.length / PAGE_SIZE);
  const lastPage=Math.max(0,pageCount-1);
  const currentPage=Math.min(page,lastPage);
  useEffect(()=>{if(page!==currentPage){setPage(currentPage);setExpandedId(null);}},[page,currentPage]);
  const start = currentPage * PAGE_SIZE;
  if (!changes.length) return <p role="status">两份交付稿的章节与版本无差异（共 {unchanged} 章）。</p>;
  return <>
    <p role="status">需核对 {changes.length} 章 · 正文改动 {modified} 章 · 仅基准稿 {onlyBefore} 章 · 仅选中稿 {onlyAfter} 章 · 无变化 {unchanged} 章</p>
    {pageCount > 1 && <nav className="novel-text-export-tools" aria-label="交付差异分页">
      <span className="novel-meta" role="status">共 {changes.length} 项差异 · 第 {currentPage + 1} / {pageCount} 页</span>
      <button type="button" className="novel-btn-ghost" aria-label="交付差异上一页"
        disabled={!currentPage} onClick={() => changePage(currentPage - 1)}>上一页</button>
      <button type="button" className="novel-btn-ghost" aria-label="交付差异下一页"
        disabled={currentPage + 1 >= pageCount} onClick={() => changePage(currentPage + 1)}>下一页</button>
    </nav>}
    <ul key={currentPage} ref={list} className="novel-text-export-versions" aria-label="交付差异"
      tabIndex={0} data-paged={pageCount > 1 || undefined}>
      {changes.slice(start, start + PAGE_SIZE).map(({ before, after, labels }) => {
        const expanded = expandedId === after?.chapterId;
        const action = expanded ? "收起正文差异" : "查看正文差异";
        return <li key={after?.chapterId ?? before?.chapterId}>
          <span>{before && chapterLabel(before)}{before && after && " → "}{after && chapterLabel(after)}</span>
          <strong>{labels.join("、")}</strong>
          {before?.contentSha256 && after?.contentSha256 && before.contentSha256 !== after.contentSha256 &&
            <div className="novel-text-export-diff" ref={expanded ? content : null}>
              <button type="button" className="novel-btn-ghost" aria-expanded={expanded}
                aria-controls={expanded ? contentId : undefined}
                aria-label={`${action}：稿内第 ${after.position + 1} 项 · ${after.chapterTitle}`}
                onClick={() => setExpandedId(expanded ? null : after.chapterId)}>{action}</button>
              {expanded && <div id={contentId}>
                <DeliveryTextDiff key={after.chapterId} projectId={current.record.projectId} before={before} after={after} />
              </div>}
            </div>}
        </li>;
      })}
    </ul>
  </>;
}

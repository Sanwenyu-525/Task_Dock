import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { revealInScroller } from "../../../lib/revealInScroller";
import { compareExports } from "./compareExports";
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
  const { changes, modified, onlyBefore, onlyAfter, unchanged } = useMemo(
    () => compareExports(base, current), [base, current],
  );
  const pageCount = Math.ceil(changes.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  if (!changes.length) return <p role="status">两份交付稿的章节与版本无差异（共 {unchanged} 章）。</p>;
  return <>
    <p role="status">需核对 {changes.length} 章 · 正文改动 {modified} 章 · 仅基准稿 {onlyBefore} 章 · 仅选中稿 {onlyAfter} 章 · 无变化 {unchanged} 章</p>
    {pageCount > 1 && <nav className="novel-text-export-tools" aria-label="交付差异分页">
      <span className="novel-meta" role="status">共 {changes.length} 项差异 · 第 {page + 1} / {pageCount} 页</span>
      <button type="button" className="novel-btn-ghost" aria-label="交付差异上一页"
        disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
      <button type="button" className="novel-btn-ghost" aria-label="交付差异下一页"
        disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>下一页</button>
    </nav>}
    <ul key={page} className="novel-text-export-versions" aria-label="交付差异"
      tabIndex={0} data-paged={pageCount > 1 || undefined}>
      {changes.slice(start, start + PAGE_SIZE).map(({ before, after, labels }) =>
        <li key={after?.chapterId ?? before?.chapterId}>
          <span>{before && chapterLabel(before)}{before && after && " → "}{after && chapterLabel(after)}</span>
          <strong>{labels.join("、")}</strong>
        </li>)}
    </ul>
  </>;
}

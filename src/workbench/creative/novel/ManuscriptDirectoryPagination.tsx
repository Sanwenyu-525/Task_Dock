import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, LocateFixed } from "lucide-react";
import "./manuscriptDirectoryPagination.css";

export function ManuscriptDirectoryPagination({ page, pageCount, selectedPage, onChange, onLocate, disabled }: {
  page: number;
  pageCount: number;
  selectedPage: number | null;
  onChange: (page: number) => void;
  onLocate?: () => void;
  disabled: boolean;
}) {
  if (pageCount <= 1) return null;
  return <nav className="manuscript-directory-pagination" aria-label="卷章目录分页">
    <span className="manuscript-count">第 {page + 1} / {pageCount} 页</span>
    <div>
      <button type="button" className="ws-btn ws-btn-quiet" aria-label="定位当前章节" data-tip="定位当前章节"
        disabled={disabled || selectedPage === null || (!onLocate && selectedPage === page)}
        onClick={() => { if (selectedPage !== null) { if (onLocate) onLocate(); else onChange(selectedPage); } }}><LocateFixed size={13} aria-hidden="true" /></button>
      <button type="button" className="ws-btn ws-btn-quiet" aria-label="目录第一页" data-tip="目录第一页"
        disabled={disabled || page === 0} onClick={() => onChange(0)}><ChevronFirst size={13} aria-hidden="true" /></button>
      <button type="button" className="ws-btn ws-btn-quiet" aria-label="目录上一页" data-tip="目录上一页"
        disabled={disabled || page === 0} onClick={() => onChange(page - 1)}><ChevronLeft size={13} aria-hidden="true" /></button>
      <button type="button" className="ws-btn ws-btn-quiet" aria-label="目录下一页" data-tip="目录下一页"
        disabled={disabled || page >= pageCount - 1} onClick={() => onChange(page + 1)}><ChevronRight size={13} aria-hidden="true" /></button>
      <button type="button" className="ws-btn ws-btn-quiet" aria-label="目录最后一页" data-tip="目录最后一页"
        disabled={disabled || page >= pageCount - 1} onClick={() => onChange(pageCount - 1)}><ChevronLast size={13} aria-hidden="true" /></button>
    </div>
  </nav>;
}

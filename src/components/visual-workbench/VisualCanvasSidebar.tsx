import { useLayoutEffect, useRef } from "react";
import { Check, ChevronLeft, FileImage, Layers, Network, PanelsTopLeft } from "lucide-react";
import Spinner from "../ui/Spinner";
import { EmptyState, Select } from "../ui";
import type { VisualDocument } from "../../lib/collab";
import { FILTER_OPTIONS, KIND_LABEL, formatTime } from "./visual-workbench-model";

export interface VisualCanvasSidebarProps {
  focusSearch: boolean;
  documents: VisualDocument[];
  selected: VisualDocument | null;
  located: VisualDocument | null;
  loading: boolean;
  search: string;
  kindFilter: string;
  page: number;
  pageSize: number;
  total: number;
  onPage: (value: number) => void;
  onSearch: (value: string) => void;
  onKindFilter: (value: string) => void;
  onSelect: (id: string) => void;
  onCollapse: () => void;
}

export default function VisualCanvasSidebar({
  focusSearch,
  documents,
  selected,
  located,
  loading,
  search,
  kindFilter,
  page,
  pageSize,
  total,
  onPage,
  onSearch,
  onKindFilter,
  onSelect,
  onCollapse,
}: VisualCanvasSidebarProps) {
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (focusSearch) searchInput.current?.focus(); }, [focusSearch]);
  const showLocated = located && !documents.some(({ id }) => id === located.id);
  const renderDocument = (doc: VisualDocument) => {
    const Icon = doc.kind === "prototype" ? PanelsTopLeft
      : ["static_image", "bug_annotation"].includes(doc.kind) ? FileImage : Network;
    return (
      <button
        key={doc.id}
        className={`vwb-doc${selected?.id === doc.id ? " is-selected" : ""}`}
        onClick={() => onSelect(doc.id)}
        aria-current={selected?.id === doc.id ? "page" : undefined}
      >
        <span className="vwb-doc-icon" aria-hidden="true"><Icon size={16} /></span>
        <span className="vwb-doc-copy">
          <span className="vwb-doc-title">{doc.title}</span>
          <span className="vwb-doc-meta" title={`更新 ${formatTime(doc.updatedAt)}`}>
            {KIND_LABEL[doc.kind] ?? doc.kind} · v{doc.version}
          </span>
        </span>
        {selected?.id === doc.id && <Check size={14} className="vwb-doc-check" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <aside className="vwb-side vwb-left" aria-label="画布与资源">
      <div className="vwb-side-head">
        <strong><Layers size={14} aria-hidden="true" />我的画布</strong>
        <span className="vwb-count" aria-label={`${total} 个画布`}>{total}</span>
        <button
          className="btn ghost small"
          onClick={onCollapse}
          aria-label="折叠画布栏"
        >
          <ChevronLeft size={14} />
        </button>
      </div>
      <input
        ref={searchInput}
        className="input small"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        placeholder="搜索标题或说明"
        aria-label="搜索画布"
      />
      <Select
        size="sm"
        value={kindFilter}
        onChange={onKindFilter}
        options={[{ value: "", label: "全部类型" }, ...FILTER_OPTIONS]}
        ariaLabel="按类型筛选"
      />
      <div className="vwb-doc-list">
        {showLocated && (
          <section role="group" aria-label="从外部定位的画布">
            <span className="vwb-muted">从外部定位</span>
            {renderDocument(located)}
          </section>
        )}
        {loading ? (
          <div className="vwb-loading">
            <Spinner size={16} /> 加载画布…
          </div>
        ) : documents.length ? (
          documents.map(renderDocument)
        ) : search.trim() || kindFilter ? (
          <EmptyState
            size="sm"
            title="没有匹配的画布"
            hint="换个关键词或类型筛选。"
          />
        ) : (
          <p className="vwb-muted vwb-side-empty">还没有画布</p>
        )}
      </div>
      {total > pageSize && (
        <nav className="vwb-pagination" aria-label="画布分页">
          <button className="btn small" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>上一页</button>
          <span className="vwb-muted" aria-live="polite">{page} / {Math.ceil(total / pageSize)}</span>
          <button className="btn small" disabled={loading || page * pageSize >= total} onClick={() => onPage(page + 1)}>下一页</button>
        </nav>
      )}
    </aside>
  );
}

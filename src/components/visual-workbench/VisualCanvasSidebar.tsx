import { Check, ChevronLeft, FileImage, Loader2, Network, PanelsTopLeft } from "lucide-react";
import { EmptyState, Select } from "../ui";
import type { VisualDocument } from "../../lib/collab";
import { CREATE_OPTIONS, KIND_LABEL, formatTime } from "./visual-workbench-model";

export interface VisualCanvasSidebarProps {
  documents: VisualDocument[];
  filteredDocuments: VisualDocument[];
  selected: VisualDocument | null;
  loading: boolean;
  search: string;
  kindFilter: string;
  onSearch: (value: string) => void;
  onKindFilter: (value: string) => void;
  onSelect: (id: string) => void;
  onCollapse: () => void;
}

export default function VisualCanvasSidebar({
  documents,
  filteredDocuments,
  selected,
  loading,
  search,
  kindFilter,
  onSearch,
  onKindFilter,
  onSelect,
  onCollapse,
}: VisualCanvasSidebarProps) {
  return (
    <aside className="vwb-side vwb-left" aria-label="画布与资源">
      <div className="vwb-side-head">
        <strong>我的画布</strong>
        <span className="vwb-count" aria-label={`${filteredDocuments.length} 个画布`}>{filteredDocuments.length}</span>
        <button
          className="btn ghost small"
          onClick={onCollapse}
          aria-label="折叠画布栏"
        >
          <ChevronLeft size={14} />
        </button>
      </div>
      <input
        className="input small"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        placeholder="搜索标题、说明或类型"
        aria-label="搜索画布"
      />
      <Select
        size="sm"
        value={kindFilter}
        onChange={onKindFilter}
        options={[{ value: "", label: "全部类型" }, ...CREATE_OPTIONS]}
        ariaLabel="按类型筛选"
      />
      <div className="vwb-doc-list">
        {loading ? (
          <div className="vwb-loading">
            <Loader2 size={16} className="spin" /> 加载画布…
          </div>
        ) : filteredDocuments.length ? (
          filteredDocuments.map((doc) => {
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
          })
        ) : (
          <EmptyState
            size="sm"
            title={documents.length ? "没有匹配的画布" : "还没有画布"}
            hint={documents.length ? "换个关键词或类型筛选。" : "新建流程图、架构图或原型开始。"}
          />
        )}
      </div>
    </aside>
  );
}

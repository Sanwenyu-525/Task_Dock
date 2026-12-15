//! 来源文件列表：路径搜索、状态筛选、多选与预览入口。
//! 按文件建章可选择不同名的重复内容，读取失败等不可用文件保持只读。

import { FileText, Search } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { Select } from "../../../components/ui";

import type { NovelImportMode, NovelSourceFile, NovelSourceParseStatus } from "../../../lib/bridge";
import { canChooseSourceFile, STATUS_LABEL, STATUS_TONE, formatBytes } from "./novelSourcesShared";

export interface NovelSourcesFileListProps {
  files: NovelSourceFile[];
  total: number;
  importMode: NovelImportMode;
  selectableCount: number;
  selectedCount: number;
  selectedTotal: number;
  loading: boolean;
  fileQuery: string;
  onFileQuery: (value: string) => void;
  statusFilter: NovelSourceParseStatus | "";
  onStatusFilter: (value: NovelSourceParseStatus | "") => void;
  selectedFileIds: Set<string>;
  previewFileId: string | null;
  archived: boolean;
  hasRoot: boolean;
  onToggleFile: (file: NovelSourceFile) => void;
  onToggleAll: () => void;
  onPreview: (file: NovelSourceFile) => void;
}

export function NovelSourcesFileList({
  files,
  total,
  importMode,
  selectableCount,
  selectedCount,
  selectedTotal,
  loading,
  fileQuery,
  onFileQuery,
  statusFilter,
  onStatusFilter,
  selectedFileIds,
  previewFileId,
  archived,
  hasRoot,
  onToggleFile,
  onToggleAll,
  onPreview,
}: NovelSourcesFileListProps) {
  return (
    <section className="novel-sources-files" aria-label="来源文件">
      <div className="novel-sources-panel-head">
        <strong>文件</strong>
        <span className="ws-meta">{files.length < total ? `显示 ${files.length} / ${total}` : total} 个</span>
        <button type="button" className="ws-btn ws-btn-quiet"
          disabled={archived || loading || selectableCount === 0} onClick={onToggleAll}>
          {selectableCount > 0 && selectedCount === selectableCount ? "取消当前列表选择" : "全选当前列表"}
        </button>
      </div>
      <div className="novel-sources-selection-summary" role="status">
        已选总数 {selectedTotal} / 200 · 当前列表已选 {selectedCount}
      </div>
      <div className="novel-sources-filters">
        <label className="novel-sources-search">
          <Search size={12} aria-hidden="true" />
          <input
            type="search"
            className="ws-input"
            value={fileQuery}
            placeholder="搜索相对路径"
            aria-label="搜索来源文件"
            onChange={(event) => onFileQuery(event.target.value)}
          />
        </label>
        <Select
          className="novel-sources-status-filter"
          size="sm"
          ariaLabel="按文件状态筛选"
          value={statusFilter}
          options={[
            { value: "", label: "全部状态" },
            ...Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label })),
          ]}
          onChange={(value) => onStatusFilter(value as NovelSourceParseStatus | "")}
        />
      </div>
      <div className="novel-sources-list" role="list">
        {loading ? (
          <div className="novel-sources-placeholder">
            <Spinner size={14} /> 正在读取文件…
          </div>
        ) : files.length === 0 ? (
          <div className="novel-sources-placeholder">
            {hasRoot ? "没有符合条件的文件；先扫描目录。" : "先添加来源目录。"}
          </div>
        ) : (
          files.map((file) => {
            const selectable = canChooseSourceFile(file.parseStatus, importMode);
            const selected = selectedFileIds.has(file.id);
            const isPreview = previewFileId === file.id;
            return (
              <div
                key={file.id}
                role="listitem"
                className={`novel-sources-file${selected ? " is-selected" : ""}${
                  isPreview ? " is-preview" : ""
                }`}
              >
                <input
                  type="checkbox"
                  className="novel-sources-check"
                  checked={selected}
                  disabled={!selectable || archived}
                  aria-label={`选择 ${file.relativePath}`}
                  onChange={() => onToggleFile(file)}
                />
                <button
                  type="button"
                  className="novel-sources-file-main"
                  onClick={() => onPreview(file)}
                  data-tip={file.relativePath}
                >
                  <FileText size={13} aria-hidden="true" />
                  <span className="novel-sources-file-copy">
                    <span className="novel-sources-file-name">{file.relativePath}</span>
                    <span className="novel-sources-file-meta">
                      {formatBytes(file.sizeBytes)} ·{" "}
                      {file.sectionCount > 0 ? `${file.sectionCount} 节` : "未解析"} ·{" "}
                      {file.importedChapterCount} 章已导入
                    </span>
                  </span>
                  <span
                    className={`novel-sources-badge is-${STATUS_TONE[file.parseStatus]}`}
                    title={file.errorCode ?? undefined}
                  >
                    {STATUS_LABEL[file.parseStatus]}
                  </span>
                </button>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

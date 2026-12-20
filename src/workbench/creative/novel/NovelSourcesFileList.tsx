//! 来源文件列表：路径搜索、状态筛选、多选与预览入口。
//! 按文件建章可选择不同名的重复内容，读取失败等不可用文件保持只读。

import { FileText, Search } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { Select } from "../../../components/ui";

import type {
  NovelImportMode,
  NovelSourceFile,
  NovelSourceManualKind,
  NovelSourceMaterialKind,
  NovelSourceParseStatus,
} from "../../../lib/bridge";
import { kindReasonText, kindSelectOptions, MATERIAL_KIND_LABEL } from "./novelSourceKinds";
import { canChooseSourceFile, STATUS_LABEL, STATUS_TONE, formatBytes } from "./novelSourcesShared";

export interface NovelSourcesFileListProps {
  files: NovelSourceFile[];
  total: number;
  importMode: NovelImportMode;
  /** 当前列表里的正文候选数（设定/大纲/其他不会自动全选）。 */
  chapterCandidateCount: number;
  /** 当前列表已勾选的正文候选数。 */
  selectedChapterCount: number;
  loading: boolean;
  fileQuery: string;
  onFileQuery: (value: string) => void;
  statusFilter: NovelSourceParseStatus | "";
  onStatusFilter: (value: NovelSourceParseStatus | "") => void;
  kindFilter: NovelSourceMaterialKind | "";
  onKindFilter: (value: NovelSourceMaterialKind | "") => void;
  kindBusy: string | null;
  onSetFileKind: (file: NovelSourceFile, kind: NovelSourceManualKind | null) => void;
  selectedFileIds: Set<string>;
  previewFileId: string | null;
  archived: boolean;
  hasRoot: boolean;
  /** 当前来源目录是否已有过扫描记录，用于区分未扫描与扫描后无文件。 */
  scanned: boolean;
  onToggleFile: (file: NovelSourceFile) => void;
  onToggleAll: () => void;
  onPreview: (file: NovelSourceFile) => void;
}

export function NovelSourcesFileList({
  files,
  total,
  importMode,
  chapterCandidateCount,
  selectedChapterCount,
  loading,
  fileQuery,
  onFileQuery,
  statusFilter,
  onStatusFilter,
  kindFilter,
  onKindFilter,
  kindBusy,
  onSetFileKind,
  selectedFileIds,
  previewFileId,
  archived,
  hasRoot,
  scanned,
  onToggleFile,
  onToggleAll,
  onPreview,
}: NovelSourcesFileListProps) {
  return (
    <section className="novel-sources-files" aria-label="来源文件">
      <div className="novel-sources-panel-head">
        <strong>文件</strong>
        <span className="ws-meta" data-tip="默认只勾选正文候选；设定、大纲、其他和未判断需手动勾选">
          {files.length < total ? `显示 ${files.length} / ${total}` : total} 个 · 默认只选正文候选
        </span>
        <button type="button" className="ws-btn ws-btn-quiet"
          disabled={archived || loading || kindBusy !== null || chapterCandidateCount === 0} onClick={onToggleAll}>
          {chapterCandidateCount === 0
            ? "无正文候选"
            : selectedChapterCount === chapterCandidateCount ? "取消正文候选选择" : "全选正文候选"}
        </button>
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
          className="novel-sources-kind-filter"
          size="sm"
          ariaLabel="按资料类型筛选"
          value={kindFilter}
          options={[
            { value: "", label: "全部类型" },
            ...Object.entries(MATERIAL_KIND_LABEL).map(([value, label]) => ({ value, label })),
          ]}
          onChange={(value) => onKindFilter(value as NovelSourceMaterialKind | "")}
        />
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
            {!hasRoot
              ? "先添加来源目录。"
              : !scanned
                ? "尚未扫描这个目录，点击上方「扫描」读取 TXT / Markdown。"
                : fileQuery.trim() || statusFilter || kindFilter
                  ? "没有符合条件的文件。"
                  : "没有可导入的文件。"}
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
                <Select
                  className="novel-sources-kind-select"
                  size="sm"
                  align="end"
                  ariaLabel={`资料类型 ${file.relativePath}`}
                  value={file.manualKind ?? ""}
                  title={kindReasonText(file)}
                  disabled={archived || kindBusy !== null}
                  triggerClassName={`novel-sources-kind-trigger is-${file.materialKind}`}
                  options={kindSelectOptions(file.candidateKind)}
                  onChange={(value) => onSetFileKind(file, (value || null) as NovelSourceManualKind | null)}
                />
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

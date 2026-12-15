//! 切分预览：编码、行数、切分方式、分节边界与正文开头。
//! 预览只读；渲染不触发任何写库，归档项目同样可用。

import { FileText } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";

import { EmptyState } from "../../../components/ui";
import type { NovelSourceFilePreview } from "../../../lib/bridge";

const SPLIT_LABEL: Record<string, string> = {
  markdown_heading: "按 Markdown 标题分节",
  txt_heading: "按章节标题分节",
  txt_blank: "按空行分节",
  empty: "空文件",
};

export interface NovelSourcePreviewProps {
  preview: NovelSourceFilePreview | null;
  busy: boolean;
  /** 当前预览文件是否已勾选导入；未勾选时分节复选框只读。 */
  fileSelected: boolean;
  archived: boolean;
  isSectionSelected: (sectionKey: string) => boolean;
  onToggleSection: (sectionKey: string) => void;
  /** 当前文件被排除的节数；用于提示整文件将不导入。 */
  excludedCount: number;
}

export function NovelSourcePreview({
  preview,
  busy,
  fileSelected,
  archived,
  isSectionSelected,
  onToggleSection,
  excludedCount,
}: NovelSourcePreviewProps) {
  return (
    <section className="novel-sources-preview" aria-label="文件预览">
      <div className="novel-sources-panel-head">
        <strong>切分预览</strong>
        {preview && <span className="ws-meta">{preview.sections.length} 节</span>}
        {preview && fileSelected && excludedCount > 0 && (
          <span className="ws-meta novel-sources-warn">已排除 {excludedCount} 节</span>
        )}
      </div>
      {busy ? (
        <div className="novel-sources-placeholder">
          <Spinner size={14} /> 正在严格解码并切分…
        </div>
      ) : !preview ? (
        <EmptyState
          size="fill"
          icon={<FileText size={20} />}
          title="选择一个文件"
          hint="预览会显示编码、切分方式与每一节的边界；不会写入正文。"
          className="novel-sources-empty"
          testId="novel-sources-preview-empty"
        />
      ) : (
        <div className="novel-sources-preview-body">
          <div className="novel-sources-preview-meta">
            <span>
              {preview.encoding}
              {preview.hasBom ? "（含 BOM）" : ""}
            </span>
            <span>{preview.charCount} 字符</span>
            <span>{preview.lineCount} 行</span>
            {SPLIT_LABEL[preview.splitMethod] && <span>{SPLIT_LABEL[preview.splitMethod]}</span>}
          </div>
          <div className="novel-sources-section-list">
            {!fileSelected && (
              <div className="novel-sources-section-hint">
                勾选左侧文件后，可在这里逐节取消不需要导入的分节。
              </div>
            )}
            {preview.sections.map((section) => (
              <label key={section.key} className="novel-sources-section">
                <input
                  type="checkbox"
                  className="novel-sources-check"
                  checked={fileSelected && isSectionSelected(section.key)}
                  disabled={!fileSelected || archived}
                  aria-label={`导入分节 ${section.title}`}
                  onChange={() => onToggleSection(section.key)}
                />
                <span className="novel-sources-section-title" title={section.title}>
                  {section.title}
                </span>
                <span className="novel-sources-section-meta">
                  第 {section.startLine}–{section.endLine} 行 · {section.charCount} 字
                </span>
              </label>
            ))}
          </div>
          <details className="novel-sources-text-preview">
            <summary>文本开头（前 2000 字符）</summary>
            <pre>{preview.textPreview}</pre>
          </details>
        </div>
      )}
    </section>
  );
}

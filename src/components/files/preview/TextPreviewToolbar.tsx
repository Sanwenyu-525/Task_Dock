//! 文本预览工具栏：结构化模式切换、CSV 表头、文件内搜索、换行/行号、字号与复制。
//!
//! 纯展示：所有状态由 \`FileTextPreview\` 持有，这里只转发回调，不复制第二份状态。

import type { ReactNode } from "react";
import {
  BookOpen,
  Check,
  Code2,
  Copy,
  CopyCheck,
  ListOrdered,
  ListTree,
  Table2,
  WrapText,
} from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import TextFontSizeControl from "../TextFontSizeControl";
import type { CsvTable } from "./csvParse";

interface Props {
  /** 结构化（Markdown / CSV / JSON）才有「阅读 ↔ 源码」分段。 */
  structured: boolean;
  markdown: boolean;
  delimited: boolean;
  /** JSON 解析失败时禁用阅读模式。 */
  jsonFailed: boolean;
  effectiveMode: "reading" | "source";
  onModeChange: (mode: "reading" | "source") => void;
  csvTable: CsvTable | null;
  showSource: boolean;
  /** 检查器宿主提供工具栏落点时，搜索移到下方的状态行。 */
  hasHeaderSlot: boolean;
  searchBlock: ReactNode;
  wrap: boolean;
  onToggleWrap: () => void;
  lineNumbers: boolean;
  onToggleLineNumbers: () => void;
  fontSize: number;
  onStepFont: (direction: 1 | -1) => void;
  selectionAvailable: boolean;
  copyState: "idle" | "ok" | "fail";
  onCopy: () => void;
  onCopySelection: () => void;
  onToggleCsvHeader: (next: boolean) => void;
}

export default function TextPreviewToolbar(props: Props) {
  const {
    structured,
    markdown,
    delimited,
    jsonFailed,
    effectiveMode,
    onModeChange,
    csvTable,
    showSource,
    hasHeaderSlot,
    searchBlock,
    wrap,
    onToggleWrap,
    lineNumbers,
    onToggleLineNumbers,
    fontSize,
    onStepFont,
    selectionAvailable,
    copyState,
    onCopy,
    onCopySelection,
    onToggleCsvHeader,
  } = props;
  const { t } = useLocale();

  return (
    <div className="fw-preview-toolbar" role="toolbar" aria-label={t("fw.preview.toolbarAria")}>
      {structured && (
        <div
          className="fw-preview-segment"
          data-tab-appearance="segmented"
          role="group"
          aria-label={
            markdown
              ? t("fw.preview.md.modeAria")
              : delimited
                ? t("fw.preview.csv.modeAria")
                : t("fw.preview.json.modeAria")
          }
        >
          <button
            type="button"
            className="fw-preview-segment-btn"
            aria-pressed={effectiveMode === "reading"}
            disabled={jsonFailed}
            data-tip={jsonFailed ? t("fw.preview.json.fallbackHint") : undefined}
            onClick={() => onModeChange("reading")}
          >
            {markdown ? (
              <BookOpen size={12} aria-hidden="true" />
            ) : delimited ? (
              <Table2 size={12} aria-hidden="true" />
            ) : (
              <ListTree size={12} aria-hidden="true" />
            )}
            {/* 标签在窄检查器里由容器查询隐藏，只留图标 + tooltip，避免工具栏换成两三行。 */}
            <span className="fw-preview-segment-label">
              {markdown
                ? t("fw.preview.md.reading")
                : delimited
                  ? t("fw.preview.csv.mode")
                  : t("fw.preview.json.mode")}
            </span>
          </button>
          <button
            type="button"
            className="fw-preview-segment-btn"
            aria-pressed={effectiveMode === "source"}
            onClick={() => onModeChange("source")}
          >
            <Code2 size={12} aria-hidden="true" />
            <span className="fw-preview-segment-label">
              {markdown ? t("fw.preview.md.source") : t("fw.preview.sourceMode")}
            </span>
          </button>
        </div>
      )}

      {delimited && !showSource && csvTable && (
        <button
          type="button"
          className={`fw-icon-btn${csvTable.headerDetected ? " is-on" : ""}`}
          aria-label={t("fw.preview.csv.headerToggle")}
          aria-pressed={csvTable.headerDetected}
          data-tip={t("fw.preview.csv.headerToggleHint")}
          onClick={() => onToggleCsvHeader(!csvTable.headerDetected)}
        >
          <span className="fw-preview-font-btn" aria-hidden="true">
            H1
          </span>
        </button>
      )}

      {/* 检查器里搜索移到「编码/大小」同一行，弹窗仍留在工具栏内。 */}
      {hasHeaderSlot ? null : searchBlock}

      {(showSource || (delimited && !showSource)) && (
        <div className="fw-preview-toolbar-group">
          <button
            type="button"
            className={`fw-icon-btn${wrap ? " is-on" : ""}`}
            aria-label={t("fw.preview.wrap")}
            aria-pressed={wrap}
            data-tip={t("fw.preview.wrap")}
            onClick={onToggleWrap}
          >
            <WrapText size={14} aria-hidden="true" />
          </button>
          {showSource && (
            <button
              type="button"
              className={`fw-icon-btn${lineNumbers ? " is-on" : ""}`}
              aria-label={t("fw.preview.lineNumbers")}
              aria-pressed={lineNumbers}
              data-tip={t("fw.preview.lineNumbers")}
              onClick={onToggleLineNumbers}
            >
              <ListOrdered size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <TextFontSizeControl value={fontSize} onStep={onStepFont} className="fw-preview-toolbar-group" />

      <div className="fw-preview-toolbar-group fw-preview-toolbar-group--copy">
        <button
          type="button"
          className="btn sm"
          disabled={!selectionAvailable}
          aria-label={t("fw.preview.copySelection")}
          data-tip={t("fw.preview.copySelection")}
          onClick={() => void onCopySelection()}
        >
          <CopyCheck size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn sm"
          aria-label={
            copyState === "ok"
              ? t("fw.preview.copied")
              : copyState === "fail"
                ? t("fw.preview.copyFailed")
                : t("fw.preview.copy")
          }
          data-tip={t("fw.preview.copy")}
          onClick={() => void onCopy()}
        >
          {copyState === "ok" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span className="fw-preview-copy-label">
            {copyState === "ok"
              ? t("fw.preview.copied")
              : copyState === "fail"
                ? t("fw.preview.copyFailed")
                : t("fw.preview.copy")}
          </span>
        </button>
      </div>
    </div>
  );
}

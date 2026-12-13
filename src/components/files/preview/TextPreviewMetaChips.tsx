//! 文本预览的元信息片：编码、大小、行数、CSV 形状、JSON 规模与各类降级提示。
//!
//! 只拼装既有字段，阈值与降级判定由解析器与主组件给出。

import { FileWarning } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { TEXT_RENDER_MAX_LINES } from "./previewKind";
import type { CsvTable } from "./csvParse";
import type { JsonDocument } from "./jsonTree";

interface Props {
  encoding: string;
  /** 已格式化的大小文案（\`formatSize\` 在调用方完成）。 */
  sizeLabel: string;
  showSource: boolean;
  lineCount: number;
  csvTable: CsvTable | null;
  jsonDoc: JsonDocument | null;
  jsonFailed: boolean;
  truncated: boolean;
  showSearch: boolean;
  searchTruncated: boolean;
  renderCapped: boolean;
}

export default function TextPreviewMetaChips(props: Props) {
  const {
    encoding,
    sizeLabel,
    showSource,
    lineCount,
    csvTable,
    jsonDoc,
    jsonFailed,
    truncated,
    showSearch,
    searchTruncated,
    renderCapped,
  } = props;
  const { t } = useLocale();

  return (
    <div className="fw-preview-text-meta">
      <span className="fw-preview-chip">{encoding}</span>
      <span className="fw-preview-chip">{sizeLabel}</span>
      {showSource && <span className="fw-preview-chip">{t("fw.preview.lineCount", { count: lineCount })}</span>}
      {csvTable && (
        <>
          <span className="fw-preview-chip">
            {t("fw.preview.csv.shape", { rows: csvTable.rowCount, columns: csvTable.columnCount })}
          </span>
          <span className="fw-preview-chip">
            {t("fw.preview.csv.delimiterChip", {
              delimiter: csvTable.delimiter === "\t" ? t("fw.preview.csv.tab") : csvTable.delimiter,
            })}
          </span>
        </>
      )}
      {jsonDoc?.ok && (
        <>
          <span className="fw-preview-chip">{t("fw.preview.json.nodesChip", { count: jsonDoc.nodes })}</span>
          <span className="fw-preview-chip">{t("fw.preview.json.depthChip", { depth: jsonDoc.depth })}</span>
        </>
      )}
      {jsonFailed && <span className="fw-preview-chip is-warn">{t("fw.preview.json.fallbackChip")}</span>}
      {truncated && (
        <span className="fw-preview-chip is-warn">
          <FileWarning size={11} aria-hidden="true" />
          {t("fw.preview.truncatedShort")}
        </span>
      )}
      {showSearch && searchTruncated && (
        <span className="fw-preview-chip is-warn">{t("fw.preview.searchTruncated")}</span>
      )}
      {showSearch && renderCapped && (
        <span className="fw-preview-chip is-warn">
          {t("fw.preview.searchScopeCapped", { limit: TEXT_RENDER_MAX_LINES })}
        </span>
      )}
    </div>
  );
}

//! 文本预览的内容体：Markdown 阅读、CSV 表格、JSON 树与源码行四选一。
//!
//! 选择顺序固定（Markdown > CSV > JSON > 源码），源码行渲染沿用同一份高亮与搜索命中。

import { useLocale } from "../../../hooks/useLocale";
import type { CsvTable } from "./csvParse";
import type { JsonDocument } from "./jsonTree";
import type { MarkdownDocument } from "./markdownParse";
import type { TextMatch } from "./textSearch";
import { renderTextWithMatches, renderTokens } from "./tokenRender";
import { createHighlightCursor, tokenizeLine, type HighlightLanguage, type HighlightResult } from "./codeHighlight";
import MarkdownView from "./FileMarkdownView";
import CsvTableView from "./CsvTableView";
import JsonTreeView from "./JsonTreeView";

interface Props {
  markdownDoc: MarkdownDocument | null;
  csvTable: CsvTable | null;
  jsonDoc: JsonDocument | null;
  showSource: boolean;
  wrap: boolean;
  lineNumbers: boolean;
  lines: readonly string[];
  lineStarts: readonly number[];
  highlightLines: HighlightResult["lines"];
  highlightDegraded: boolean;
  language: HighlightLanguage;
  matches: readonly TextMatch[];
  activeMatch: number;
  onOpenLink: (href: string) => void;
}

export default function TextPreviewBody(props: Props) {
  const {
    markdownDoc,
    csvTable,
    jsonDoc,
    showSource,
    wrap,
    lineNumbers,
    lines,
    lineStarts,
    highlightLines,
    highlightDegraded,
    language,
    matches,
    activeMatch,
    onOpenLink,
  } = props;
  const { t } = useLocale();

  return (
    <>
        {markdownDoc ? (
          <MarkdownView
            blocks={markdownDoc.blocks}
            matches={matches}
            activeMatch={activeMatch}
            onOpenLink={onOpenLink}
          />
        ) : csvTable && !showSource ? (
          <CsvTableView table={csvTable} wrap={wrap} />
        ) : jsonDoc?.ok && !showSource ? (
          <JsonTreeView doc={jsonDoc} />
        ) : (
          <div className="fw-preview-code">
            {lines.length === 0 ? (
              <p className="fw-preview-empty-text">{t("fw.preview.emptyFile")}</p>
            ) : (
              lines.map((line, index) => (
                <div className="fw-preview-code-line" key={index}>
                  {lineNumbers && (
                    <span className="fw-preview-line-number" aria-hidden="true">
                      {index + 1}
                    </span>
                  )}
                  <span className="fw-preview-code-text">
                    {highlightDegraded
                      ? renderTextWithMatches(line, lineStarts[index], matches, activeMatch)
                      : renderTokens(
                          highlightLines[index] ??
                            tokenizeLine(line, language, createHighlightCursor()),
                          lineStarts[index],
                          matches,
                          activeMatch,
                        )}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
    </>
  );
}

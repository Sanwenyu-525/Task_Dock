//! 知识库文档正文阅读器（纯展示）。
//!
//! 只消费 `KnowledgeDocumentDetail.content`（SQLite 索引正文），**不读磁盘**、
//! 不调用 `fs_read_text`/`useTextPreview`、不使用 `dangerouslySetInnerHTML`。
//!
//! 复用文件工作区的安全纯解析能力：
//! - Markdown：`parseMarkdown()` + `FileMarkdownView`（matches=[]、不执行 HTML、不加载远程图片）；
//! - JSON：`buildJsonTree()` + `JsonTreeView`，解析失败降级源码；
//! - CSV/TSV：`parseCsvText()` + `CsvTableView`，遵守既有行列预算；
//! - 代码：`codeHighlight` + `tokenRender`，超预算降级纯文本；
//! - HTML：后端导入时已 `strip_html`，这里只按纯文本展示并明确标注；
//! - 普通文本：保留换行的文本节点。
//!
//! 阅读/源码切换是纯本地状态，不重新请求 IPC。

import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, Code2 } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import { openExternalUrl } from "../../../lib/externalLinks";
import { buildJsonTree } from "../../files/preview/jsonTree";
import { parseMarkdown } from "../../files/preview/markdownParse";
import { parseCsvText } from "../../files/preview/csvParse";
import {
  HIGHLIGHT_MAX_CHARS,
  TEXT_RENDER_MAX_LINES,
  extOf,
  isCodeLike,
  isDelimitedExt,
  isJsonExt,
  isMarkdownExt,
} from "../../files/preview/previewKind";
import {
  createHighlightCursor,
  highlightLanguageOf,
  highlightSource,
  tokenizeLine,
} from "../../files/preview/codeHighlight";
import { renderTokens } from "../../files/preview/tokenRender";
import MarkdownView from "../../files/preview/FileMarkdownView";
import CsvTableView from "../../files/preview/CsvTableView";
import JsonTreeView from "../../files/preview/JsonTreeView";
import { EmptyState } from "../../ui";
import type { KnowledgeDocumentDetail } from "../../../lib/bridge";
import "../../files/preview/preview.css";

interface KnowledgeDocumentReaderProps {
  doc: KnowledgeDocumentDetail;
  onNotice?: (message: string) => void;
}

type ReaderMode = "reading" | "source";

export default function KnowledgeDocumentReader({ doc, onNotice }: KnowledgeDocumentReaderProps) {
  const { t } = useLocale();
  /** 扩展名优先取来源路径，其次取标题；笔记/收集箱/纯文本通常没有扩展名。 */
  const ext = useMemo(
    () => extOf(doc.sourcePath ?? "") || extOf(doc.title),
    [doc.sourcePath, doc.title],
  );
  const markdown = isMarkdownExt(ext);
  const json = isJsonExt(ext);
  const delimited = isDelimitedExt(ext);
  const html = ext === "html" || ext === "htm";
  const structured = markdown || json || delimited;
  const codeLike = !structured && !html && isCodeLike(ext);
  const [mode, setMode] = useState<ReaderMode>(structured ? "reading" : "source");

  useEffect(() => {
    setMode(structured ? "reading" : "source");
  }, [doc.id, structured]);

  const handleLink = useCallback(
    async (href: string) => {
      try {
        await openExternalUrl(href);
      } catch (e) {
        onNotice?.(errorMessage(e));
      }
    },
    [onNotice],
  );

  const markdownDoc = useMemo(
    () => (markdown ? parseMarkdown(doc.content) : null),
    [markdown, doc.content],
  );
  const jsonDoc = useMemo(
    () => (json ? buildJsonTree(doc.content) : null),
    [json, doc.content],
  );
  const csvTable = useMemo(
    () => (delimited ? parseCsvText(doc.content, { ext }) : null),
    [delimited, doc.content, ext],
  );
  const csvTruncated = Boolean(
    csvTable &&
      (csvTable.cellTruncated ||
        csvTable.rowsTruncated ||
        csvTable.colsTruncated ||
        csvTable.charsTruncated),
  );

  /** 源码视图按行预算裁剪，避免一次挂载过多节点。 */
  const source = useMemo(() => {
    const all = doc.content.split("\n");
    const clipped = all.length > TEXT_RENDER_MAX_LINES;
    const lines = clipped ? all.slice(0, TEXT_RENDER_MAX_LINES) : all;
    return { lines, clipped, text: lines.join("\n") };
  }, [doc.content]);

  const highlight = useMemo(
    () =>
      codeLike
        ? highlightSource(source.text, highlightLanguageOf(ext), HIGHLIGHT_MAX_CHARS)
        : { lines: [], degraded: false },
    [codeLike, source.text, ext],
  );
  const lineStarts = useMemo(() => {
    const starts = new Array<number>(source.lines.length);
    let offset = 0;
    for (let i = 0; i < source.lines.length; i += 1) {
      starts[i] = offset;
      offset += source.lines[i].length + 1;
    }
    return starts;
  }, [source.lines]);

  if (!doc.content) {
    return <EmptyState title={t("cap.doc.noContent")} />;
  }

  const notices: string[] = [];
  if (doc.truncated) notices.push(t("cap.doc.contentTruncated"));
  if (markdownDoc?.truncated) notices.push(t("cap.kb.reader.markdownTruncated"));
  if (jsonDoc?.truncated) notices.push(t("cap.kb.reader.jsonTruncated", { nodes: jsonDoc.nodes }));
  if (csvTruncated) notices.push(t("cap.kb.reader.csvTruncated"));
  if (source.clipped) notices.push(t("cap.kb.reader.linesTruncated", { lines: TEXT_RENDER_MAX_LINES }));
  if (codeLike && highlight.degraded) notices.push(t("cap.kb.reader.highlightOff"));
  if (html) notices.push(t("cap.kb.reader.htmlExtracted"));

  const renderSource = () => {
    if (!codeLike) {
      return <pre className="kb-reader-plain">{source.text}</pre>;
    }
    return (
      <div className="kb-reader-code">
        {source.lines.map((line, index) => (
          <div className="kb-reader-line" key={index}>
            {highlight.degraded
              ? line
              : renderTokens(
                  highlight.lines[index] ??
                    tokenizeLine(line, highlightLanguageOf(ext), createHighlightCursor()),
                  lineStarts[index],
                  [],
                  -1,
                )}
            {index < source.lines.length - 1 ? "\n" : null}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="kb-reader" data-mode={mode}>
      {structured ? (
        <div className="kb-reader-toolbar seg-group subtle">
          <button
            type="button"
            className={`seg-btn${mode === "reading" ? " active" : ""}`}
            aria-pressed={mode === "reading"}
            onClick={() => setMode("reading")}
          >
            <BookOpen size={12} aria-hidden="true" /> {t("cap.kb.reader.reading")}
          </button>
          <button
            type="button"
            className={`seg-btn${mode === "source" ? " active" : ""}`}
            aria-pressed={mode === "source"}
            onClick={() => setMode("source")}
          >
            <Code2 size={12} aria-hidden="true" /> {t("cap.kb.reader.source")}
          </button>
        </div>
      ) : null}

      {mode === "reading" && markdownDoc ? (
        <div className="kb-reader-doc kb-reader-paper">
          <MarkdownView
            blocks={markdownDoc.blocks}
            matches={[]}
            activeMatch={-1}
            onOpenLink={(href) => void handleLink(href)}
          />
        </div>
      ) : null}

      {mode === "reading" && jsonDoc ? (
        jsonDoc.ok ? (
          <div className="kb-reader-doc">
            <JsonTreeView doc={jsonDoc} />
          </div>
        ) : (
          <div className="kb-reader-doc">
            <p className="cap-warning" role="alert">
              {t("cap.kb.reader.jsonInvalid", {
                message: jsonDoc.error?.message ?? "",
              })}
            </p>
            {renderSource()}
          </div>
        )
      ) : null}

      {mode === "reading" && csvTable ? (
        <div className="kb-reader-doc">
          <CsvTableView table={csvTable} wrap />
        </div>
      ) : null}

      {mode === "source" ? (
        <div className={structured || codeLike ? "kb-reader-doc" : "kb-reader-doc kb-reader-paper"}>
          {renderSource()}
        </div>
      ) : null}

      {notices.length > 0 ? (
        <ul className="kb-reader-notices">
          {notices.map((message, index) => (
            <li key={index} className="cap-muted">
              {message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

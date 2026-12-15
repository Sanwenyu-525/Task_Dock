//! 文件预览：按后端返回的 kind/category 分支渲染，不伪造预览。
//!
//! - Markdown：阅读模式（安全 AST → React）/ 源码切换；
//! - 脚本/代码：复用仓库既有语法高亮通道（codeHighlight + tokenRender），只读；
//! - References：文本/Markdown 预览；Prompts：预览 + 复制；Assets：图片 data URL；
//! - binary / unsupported / error：展示后端返回的真实原因，不渲染假内容；
//! - 内容截断、加载、错误态完整可见。

import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FileWarning, Pencil } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { capabilitySkillFileContent } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { copyText } from "../../../lib/clipboard";
import { openExternalUrl } from "../../../lib/externalLinks";
import { errorMessage } from "../../../lib/errors";
import type {
  SkillFileContent,
  SkillFileNode,
} from "../../../lib/contracts/models/capability-workspace";
import MarkdownView from "../../files/preview/FileMarkdownView";
import { parseMarkdown } from "../../files/preview/markdownParse";
import { HIGHLIGHT_MAX_CHARS } from "../../files/preview/previewKind";
import {
  highlightLanguageOfName,
  highlightSource,
} from "../../files/preview/codeHighlight";
import { renderTokens } from "../../files/preview/tokenRender";
import { StatusBadge } from "../../ui";
import { inlineText, resolveSkillResourcePath } from "./skillUsageGuide";

interface SkillFilePreviewProps {
  installationId: string;
  file: { relativePath: string; category?: SkillFileNode["category"]; heading?: string } | null;
  onOpenFile: (path: string) => void;
  onRequestEditDocument: () => void;
}

type MarkdownMode = "reading" | "source";

export default function SkillFilePreview({
  installationId,
  file,
  onOpenFile,
  onRequestEditDocument,
}: SkillFilePreviewProps) {
  const { t } = useLocale();
  const [content, setContent] = useState<SkillFileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>("reading");
  const [showFullDocument, setShowFullDocument] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    if (!file) {
      setContent(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    setContent(null);
    setMarkdownMode("reading");
    setShowFullDocument(false);
    setCopied(false);
    capabilitySkillFileContent(installationId, file.relativePath)
      .then((next) => {
        if (alive) setContent(next);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorMessage(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [installationId, file]);

  const markdown = useMemo(() => {
    if (!content || content.kind !== "markdown") return null;
    return parseMarkdown(content.content);
  }, [content]);
  const section = useMemo(() => {
    if (!markdown || !file?.heading) return null;
    const start = markdown.blocks.findIndex(block => block.type === "heading" &&
      inlineText(block.children).replace(/\s+/g, " ").trim() === file.heading);
    const heading = markdown.blocks[start];
    if (heading?.type !== "heading") return null;
    const next = markdown.blocks.findIndex((block, i) => i > start && block.type === "heading" && block.level <= heading.level);
    return markdown.blocks.slice(start, next < 0 ? undefined : next);
  }, [markdown, file?.heading]);

  if (!file) {
    return (
      <div className="sk-preview sk-preview-empty">
        <p className="sk-tree-empty">{t("cap.skill.previewTitle")}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="sk-preview sk-preview-state">
        <Spinner size={16} aria-hidden="true" />
        <span>{t("cap.skill.previewLoading")}</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="sk-preview sk-preview-state" role="alert">
        <FileWarning size={16} className="sk-danger" />
        <span>{t("cap.skill.previewError", { error })}</span>
      </div>
    );
  }

  if (!content) return null;

  const path = file.relativePath;
  const name = path.split("/").pop() || path;
  const isPrompt = file.category === "prompt" || (file.category == null && path.toLowerCase().startsWith("prompts/"));

  return (
    <div className="sk-preview">
      <div className="sk-preview-head">
        <span className="sk-preview-name" data-tip={path}>{path}</span>
        {content.truncated ? (
          <StatusBadge tone="warning" size="sm">{t("cap.skill.previewTruncated")}</StatusBadge>
        ) : null}
        {path.toLowerCase() === "skill.md" ? (
          <button type="button" className="btn sm" onClick={onRequestEditDocument}>
            <Pencil size={12} /> {t("cap.skill.editDoc")}
          </button>
        ) : null}
      </div>

      {actionError && <p className="sk-detail-error" role="alert">{actionError}</p>}
      {content.kind === "image" ? (
        <div className="sk-preview-media">
          <img src={content.content} alt={name} className="sk-preview-img" />
        </div>
      ) : content.kind === "binary" || content.kind === "unsupported" || content.kind === "error" ? (
        <div className="sk-preview-unsupported">
          <FileWarning size={18} className="sk-danger" />
          <p>{t("cap.skill.previewUnsupported")}</p>
          {content.reason ? (
            <p className="sk-preview-reason">{t("cap.skill.previewReason", { reason: content.reason })}</p>
          ) : null}
        </div>
      ) : markdown ? (
        <div className="sk-preview-md">
          <div className="sk-preview-modes">
            <button
              type="button"
              className={`sk-mode-btn${markdownMode === "reading" ? " active" : ""}`}
              onClick={() => setMarkdownMode("reading")}
            >
              {t("cap.skill.viewReading")}
            </button>
            <button
              type="button"
              className={`sk-mode-btn${markdownMode === "source" ? " active" : ""}`}
              onClick={() => setMarkdownMode("source")}
            >
              {t("cap.skill.viewSource")}
            </button>
            {section && markdownMode === "reading" && <button type="button" className="sk-mode-btn"
              onClick={() => setShowFullDocument(value => !value)}>
              {showFullDocument ? file.heading : t("cap.skill.guide.fullDocument")}
            </button>}
          </div>
          {markdownMode === "reading" ? (
            <MarkdownView blocks={section && !showFullDocument ? section : markdown.blocks} matches={[]} activeMatch={-1}
              onOpenLink={href => void openExternalUrl(href).catch(cause => setActionError(errorMessage(cause)))}
              renderPackageLink={(href, label) => {
                const relative = resolveSkillResourcePath(href);
                if (!relative) return null;
                const target = path.slice(0, path.lastIndexOf("/") + 1) + relative;
                return <button type="button" className="sk-preview-local-link" title={target}
                  onClick={() => onOpenFile(target)}>{label}</button>;
              }}
            />
          ) : (
            <pre className="sk-preview-source">{content.content}</pre>
          )}
        </div>
      ) : content.kind === "code" ? (
        <CodeSource content={content.content} fileName={name} />
      ) : (
        <pre className="sk-preview-source">{content.content}</pre>
      )}

      {isPrompt ? (
        <div className="sk-preview-prompt-actions">
          <button
            type="button"
            className="btn sm"
            onClick={async () => {
              const success = await copyText(content.content);
              setCopied(success);
              setActionError(success ? "" : t("help.copyFailed"));
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? t("cap.skill.copied") : t("cap.skill.copyPrompt")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function CodeSource({ content, fileName }: { content: string; fileName: string }) {
  const language = highlightLanguageOfName(fileName);
  const result = useMemo(
    () => highlightSource(content, language, HIGHLIGHT_MAX_CHARS),
    [content, language],
  );
  if (result.degraded) {
    return <pre className="sk-preview-source">{content}</pre>;
  }
  return (
    <pre className="sk-preview-source sk-preview-code">
      {result.lines.map((tokens, index) => (
        <div key={index} className="sk-preview-line">
          {renderTokens(tokens, 0, [], -1)}
        </div>
      ))}
    </pre>
  );
}

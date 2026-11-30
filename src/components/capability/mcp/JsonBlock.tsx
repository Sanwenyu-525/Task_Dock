//! 只读代码/JSON 展示块：复用既有轻量高亮能力（codeHighlight），不引入新编辑器。
//!
//! 高亮只是视觉提示；不可信响应内容以文本节点渲染，不使用 innerHTML。

import { useMemo } from "react";
import {
  highlightSource,
  type HighlightLanguage,
  type SourceToken,
} from "../../files/preview/codeHighlight";

export interface JsonBlockProps {
  code: string;
  language?: HighlightLanguage;
  /** 超过字符预算关闭高亮，保留纯文本。 */
  maxChars?: number;
  className?: string;
}

function renderTokens(tokens: readonly SourceToken[], lineKey: number) {
  if (tokens.length === 0) return null;
  return tokens.map((token, index) =>
    token.cls ? (
      <span key={`${lineKey}-${index}`} className={`mcp-token mcp-token-${token.cls}`}>
        {token.text}
      </span>
    ) : (
      <span key={`${lineKey}-${index}`}>{token.text}</span>
    ),
  );
}

export default function JsonBlock({
  code,
  language = "json",
  maxChars = 20_000,
  className,
}: JsonBlockProps) {
  const highlight = useMemo(
    () => highlightSource(code, language, maxChars),
    [code, language, maxChars],
  );

  return (
    <pre className={`mcp-code${className ? ` ${className}` : ""}`}>
      {highlight.degraded
        ? code
        : highlight.lines.map((line, index) => (
            <div key={index} className="mcp-code-line">
              {line.length > 0 ? renderTokens(line, index) : " "}
            </div>
          ))}
    </pre>
  );
}

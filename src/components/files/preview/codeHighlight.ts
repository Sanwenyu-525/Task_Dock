//! 轻量语法高亮：单遍扫描、按行 token 化，只产出「文本 + 语义类」数据。
//!
//! 设计边界（刻意不做 IDE 级解析）：
//! - 不建语法树、不做类型推断；函数名 = 紧跟 `(` 的标识符，类型名 = 大写开头的标识符，
//!   属性名 = 紧跟在 `.` 后的标识符。这些都是**视觉提示**，不参与任何业务判断。
//! - 只为「有辨识价值」的 token 生成 span：关键字 / 字符串 / 数字 / 注释 / 函数 /
//!   类型 / 属性 / 布尔 / JSON key / 标签 / 属性名 / 选择器 / 多字符运算符。
//!   标点与单字符运算符保持正文色，避免每行几十个 span 把 DOM 放大一个量级。
//! - 跨行状态只有「块注释 / HTML 标签内 / CSS 块深度」三种，由调用方持有的
//!   `HighlightCursor` 承载；不做多行字符串（模板字符串整体按字符串着色）。
//! - 超过长度预算时返回 `degraded: true`，由调用方降级为纯文本，不在这里偷偷
//!   截断内容（截断会改变用户看到的文件）。


import {
  createHighlightCursor,
  type HighlightCursor,
  type HighlightLanguage,
  type SourceToken,
} from "./codeHighlightTypes";
import { GRAMMARS } from "./codeHighlightGrammar";
import { scanCode } from "./codeHighlightCode";
import { scanCss, scanHtml, scanJson } from "./codeHighlightStructured";
import { scanKeyValue } from "./codeHighlightKeyValue";
import { scanMarkdownSource } from "./codeHighlightMarkdown";

// 公开契约：类型与语言映射由本模块统一出口，调用方只 import 这一个路径。
export type { TokenClass, SourceToken, HighlightLanguage, HighlightCursor } from "./codeHighlightTypes";
export { createHighlightCursor } from "./codeHighlightTypes";
export { highlightLanguageOf, highlightLanguageOfName } from "./codeHighlightLang";

// ── 入口 ────────────────────────────────────────────────────────────────

/** 单行 token 化。`cursor` 由调用方跨行持有（块注释/标签/花括号深度）。 */
export function tokenizeLine(
  line: string,
  language: HighlightLanguage,
  cursor: HighlightCursor,
): SourceToken[] {
  if (!line) return [];
  if (language === "plain") return [{ text: line, cls: null }];
  if (language === "json") return scanJson(line, cursor);
  if (language === "css") return scanCss(line, cursor);
  if (language === "html" || language === "xml") return scanHtml(line, cursor);
  if (language === "yaml" || language === "toml" || language === "ini") {
    return scanKeyValue(line, language, cursor);
  }
  if (language === "markdown") return scanMarkdownSource(line, cursor);
  const grammar = GRAMMARS[language];
  if (!grammar) return [{ text: line, cls: null }];
  return scanCode(line, grammar, cursor);
}

export interface HighlightResult {
  /** 与 `content.split("\n")` 一一对应；降级时为空数组。 */
  lines: SourceToken[][];
  degraded: boolean;
}

/**
 * 整段内容按行 token 化。超过 `maxChars` 直接降级（返回空行数组），
 * 由调用方显示「已关闭高亮」提示并保留纯文本内容。
 */
export function highlightSource(
  content: string,
  language: HighlightLanguage,
  maxChars: number,
): HighlightResult {
  if (!content) return { lines: [], degraded: false };
  if (content.length > maxChars) return { lines: [], degraded: true };
  const cursor = createHighlightCursor();
  const lines = content.split("\n").map((line) => tokenizeLine(line, language, cursor));
  return { lines, degraded: false };
}

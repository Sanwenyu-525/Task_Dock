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


export type TokenClass =
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "function"
  | "type"
  | "property"
  | "boolean"
  | "key"
  | "tag"
  | "attr"
  | "selector"
  | "operator"
  | "markup"
  | "emphasis"
  | "strike"
  | "link";

/** 一个 token：`cls === null` 表示正文（渲染为纯文本节点）。 */
export interface SourceToken {
  text: string;
  cls: TokenClass | null;
}

export type HighlightLanguage =
  | "ts"
  | "js"
  | "python"
  | "rust"
  | "json"
  | "yaml"
  | "toml"
  | "ini"
  | "css"
  | "html"
  | "xml"
  | "sql"
  | "shell"
  | "powershell"
  | "c"
  | "cpp"
  | "java"
  | "go"
  | "markdown"
  | "plain";

export interface HighlightCursor {
  inBlockComment: boolean;
  inTag: boolean;
  /** CSS/SCSS 花括号深度（决定 `a { color: red }` 里的属性名识别）。 */
  depth: number;
}

export function createHighlightCursor(): HighlightCursor {
  return { inBlockComment: false, inTag: false, depth: 0 };
}

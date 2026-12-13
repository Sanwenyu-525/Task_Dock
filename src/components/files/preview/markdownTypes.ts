//! Markdown 解析的类型契约：行内节点、块节点、文档与解析选项。
//!
//! 只描述数据结构，不含解析逻辑；`LinkDecision` 与解析入口见 markdownInline.ts / markdownParse.ts。

export type MdAlign = "left" | "center" | "right" | null;

export type MdInline =
  | { type: "text"; value: string; start: number }
  | { type: "code"; value: string; start: number }
  | { type: "strong" | "em" | "del"; children: MdInline[]; start: number }
  | { type: "link"; href: string; children: MdInline[]; start: number }
  /** 协议不合法或被拒绝的链接：保留原文字，渲染为普通文本 + 提示。 */
  | { type: "link-blocked"; rawHref: string; children: MdInline[]; start: number }
  | { type: "image"; alt: string; start: number }
  | { type: "break" };

export interface MdListItem {
  /** 原始标记（`-` / `*` / `1.`…），有序列表用于显示编号。 */
  marker: string;
  /** 任务列表状态；`null` = 不是任务项。 */
  checked: boolean | null;
  blocks: MdBlock[];
  start: number;
}

export type MdBlock =
  | { type: "heading"; level: number; children: MdInline[]; start: number }
  | { type: "paragraph"; children: MdInline[]; start: number }
  | { type: "code"; lang: string; text: string; start: number }
  | { type: "quote"; blocks: MdBlock[]; start: number }
  | { type: "list"; ordered: boolean; items: MdListItem[]; start: number }
  | { type: "hr"; start: number }
  | {
      type: "table";
      align: MdAlign[];
      header: MdInline[][];
      rows: MdInline[][][];
      start: number;
    }
  | { type: "html"; text: string; start: number };

export interface MarkdownDocument {
  blocks: MdBlock[];
  /** 解析预算耗尽（节点/层级上限）时为 true，渲染层给出「内容未完整解析」提示。 */
  truncated: boolean;
}

export interface MarkdownParseOptions {
  /** 单次解析的最大行数（默认 5000）；超出部分不解析。 */
  maxLines?: number;
  /** 块 + 行内节点预算（默认 20000）。 */
  maxNodes?: number;
}

export const DEFAULT_MAX_MARKDOWN_LINES = 5000;
export const DEFAULT_MAX_MARKDOWN_NODES = 20000;


export interface Line {
  text: string;
  start: number;
  crlf: boolean;
}

export interface Budget {
  nodes: number;
  maxNodes: number;
  truncated: boolean;
}

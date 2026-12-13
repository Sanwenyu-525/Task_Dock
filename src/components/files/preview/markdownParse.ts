//! 安全 Markdown 解析（GFM 子集，纯函数、零依赖、不执行任何 HTML）。
//!
//! 为什么自己实现：项目约束不允许为预览引入大型 Markdown 依赖，也不允许用几条
//! 正则冒充完整引擎。这里是一个**有明确边界的块级 + 行内解析器**：
//!
//! 支持：ATX 标题（1-6）、段落（保留软换行）、粗体 / 斜体 / 删除线、行内代码、
//! 围栏代码块（含语言）、无序 / 有序 / 任务列表（层级由缩进递归表达）、引用块、
//! 分隔线、表格（含对齐）、链接与自动链接。
//!
//! 明确不支持（避免「看起来支持、实际错乱」）：原始 HTML（按源码块展示，绝不执行）、
//! 引用式链接 `[x][id]`、脚注、定义列表、目录、公式、图片渲染（只显示替代文本，
//! 不自动加载任何远程资源）。
//!
//! 安全模型：输出是带偏移的纯数据结构，渲染层只会生成 React 文本节点；
//! 链接必须通过 `sanitizeLinkHref`（仅 http/https/mailto），相对链接与
//! `javascript:`/`data:` 一律降级为纯文本。


import { splitLines } from "./markdownLines";
import { parseBlocks } from "./markdownBlocks";
import {
  DEFAULT_MAX_MARKDOWN_LINES,
  DEFAULT_MAX_MARKDOWN_NODES,
  type Budget,
  type MarkdownDocument,
  type MdBlock,
  type MdInline,
  type MarkdownParseOptions,
} from "./markdownTypes";

// 公开契约：类型、行内解析与链接判定继续从本模块导出，调用方不必改导入路径。
export type {
  MdAlign,
  MdInline,
  MdListItem,
  MdBlock,
  MarkdownDocument,
  MarkdownParseOptions,
} from "./markdownTypes";
export type { LinkDecision } from "./markdownInline";
export { DEFAULT_MAX_MARKDOWN_LINES, DEFAULT_MAX_MARKDOWN_NODES } from "./markdownTypes";
export { parseInline } from "./markdownInline";
export { sanitizeLinkHref } from "./markdownInline";

export function parseMarkdown(source: string, options: MarkdownParseOptions = {}): MarkdownDocument {
  const maxLines = options.maxLines ?? DEFAULT_MAX_MARKDOWN_LINES;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_MARKDOWN_NODES;
  const all = splitLines(source);
  const budget: Budget = { nodes: 0, maxNodes, truncated: all.length > maxLines };
  const lines = all.slice(0, maxLines);
  const blocks = parseBlocks(lines, 0, lines.length, 0, budget);
  return { blocks, truncated: budget.truncated };
}

/** 摘要用：纯文本预览（无渲染、无 HTML），用于目录/搜索结果。 */
export function markdownToPlainText(source: string, limit = 280): string {
  const { blocks } = parseMarkdown(source, { maxLines: 200, maxNodes: 2000 });
  const parts: string[] = [];
  let length = 0;
  const visitInline = (nodes: MdInline[]) => {
    for (const node of nodes) {
      if (length >= limit) return;
      if (node.type === "text" || node.type === "code") {
        const value = node.value.replace(/\s+/g, " ");
        parts.push(value);
        length += value.length;
      } else if (node.type === "break") {
        parts.push(" ");
      } else if (node.type === "image") {
        parts.push(`[图片: ${node.alt}]`);
      } else if ("children" in node) {
        visitInline(node.children);
      }
    }
  };
  const visitBlocks = (blocksToVisit: MdBlock[]) => {
    for (const block of blocksToVisit) {
      if (length >= limit) return;
      switch (block.type) {
        case "heading":
        case "paragraph":
          visitInline(block.children);
          parts.push(" ");
          break;
        case "code":
          parts.push(block.text.slice(0, 80), " ");
          break;
        case "quote":
          visitBlocks(block.blocks);
          break;
        case "list":
          for (const item of block.items) {
            if (item.checked !== null) parts.push(item.checked ? "[x] " : "[ ] ");
            visitBlocks(item.blocks);
          }
          break;
        case "table":
          for (const cell of block.header) visitInline(cell);
          parts.push(" ");
          break;
        default:
          break;
      }
    }
  };
  visitBlocks(blocks);
  return parts.join("").replace(/\s+/g, " ").trim().slice(0, limit);
}

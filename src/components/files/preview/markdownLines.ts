//! 源码行切分与行内拼接：保留每行起始偏移与 CRLF 信息，供节点定位与搜索高亮使用。

import type { Line } from "./markdownTypes";

export function splitLines(source: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let i = 0; i <= source.length; i += 1) {
    if (i === source.length || source.charCodeAt(i) === 10) {
      const end = i > start && source.charCodeAt(i - 1) === 13 ? i - 1 : i;
      lines.push({ text: source.slice(start, end), start, crlf: end < i });
      start = i + 1;
    }
  }
  return lines;
}

export function joinInlineLines(lines: Line[]) {
  return lines.map((line, index) => line.text + (index === lines.length - 1 ? "" : line.crlf ? "\r\n" : "\n")).join("");
}

//! 块级解析：标题/围栏代码/引用/列表/表格/分隔线/段落，递归深度上限 6。
//!
//! 输入已切好的行数组，输出扁平块列表；节点预算由调用方传入的 budget 统一扣减。

import type { Budget, Line, MdAlign, MdBlock, MdInline, MdListItem } from "./markdownTypes";
import { joinInlineLines } from "./markdownLines";
import { parseInline } from "./markdownInline";

export const MAX_DEPTH = 6;

// ── 块级解析 ────────────────────────────────────────────────────────────

export const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
export const HEADING = /^( {0,3})(#{1,6})(?:[ \t]+|$)(.*)$/;
export const HR = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
export const QUOTE = /^ {0,3}>(?:[ \t]?)(.*)$/;
export const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/;
export const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;
export const HTML_START = /^ {0,3}<(?:[A-Za-z][\w-]*|\/[A-Za-z][\w-]*|!--|\?|!)/;

export function isBlank(line: Line): boolean {
  return line.text.trim().length === 0;
}

export function startsBlock(lines: Line[], index: number): boolean {
  const text = lines[index].text;
  return (
    FENCE.test(text) || HEADING.test(text) || HR.test(text) || QUOTE.test(text) || LIST_ITEM.test(text) || HTML_START.test(text)
  );
}

export function stripLine(line: Line, count: number): Line {
  const remove = Math.min(count, line.text.length - line.text.trimStart().length);
  return { ...line, text: line.text.slice(remove), start: line.start + remove };
}

export function pushBlock(budget: Budget, blocks: MdBlock[], block: MdBlock): void {
  budget.nodes += 1;
  blocks.push(block);
}

export function parseBlocks(lines: Line[], from: number, to: number, depth: number, budget: Budget): MdBlock[] {
  const blocks: MdBlock[] = [];
  let i = from;

  while (i < to) {
    if (budget.nodes >= budget.maxNodes) {
      budget.truncated = true;
      break;
    }
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }
    const text = line.text;

    const fence = FENCE.exec(text);
    if (fence) {
      const marker = fence[2][0];
      const markerLen = fence[2].length;
      const lang = fence[3].trim().split(/\s+/)[0] ?? "";
      const closing = new RegExp(`^ {0,3}${marker === "`" ? "`" : "~"}{${markerLen},}[ \\t]*$`);
      const content: Line[] = [];
      let j = i + 1;
      while (j < to) {
        const candidate = lines[j];
        if (closing.test(candidate.text)) break;
        content.push(candidate);
        j += 1;
      }
      pushBlock(budget, blocks, {
        type: "code",
        lang,
        text: content.map((item) => item.text).join("\n"),
        start: content[0]?.start ?? line.start,
      });
      i = j < to ? j + 1 : to;
      continue;
    }

    const heading = HEADING.exec(text);
    if (heading) {
      const level = heading[2].length;
      const raw = heading[3].replace(/[ \t]+#+[ \t]*$/, "");
      const contentStart = line.start + text.length - heading[3].length;
      const children = parseInline(raw, contentStart, budget);
      pushBlock(budget, blocks, { type: "heading", level, children, start: line.start });
      i += 1;
      continue;
    }

    if (HR.test(text)) {
      pushBlock(budget, blocks, { type: "hr", start: line.start });
      i += 1;
      continue;
    }

    if (QUOTE.test(text)) {
      const quoted: Line[] = [];
      let j = i;
      while (j < to) {
        const match = QUOTE.exec(lines[j].text);
        if (!match) break;
        const markerLen = lines[j].text.indexOf(">") + 1;
        const extra = /^[ \t]?/.exec(lines[j].text.slice(markerLen))?.[0].length ?? 0;
        quoted.push({
          crlf: lines[j].crlf,
          text: lines[j].text.slice(markerLen + extra),
          start: lines[j].start + markerLen + extra,
        });
        j += 1;
      }
      const inner =
        depth >= MAX_DEPTH
          ? [{ type: "paragraph" as const, children: parseInline(joinInlineLines(quoted), quoted[0]?.start ?? line.start, budget), start: quoted[0]?.start ?? line.start }]
          : parseBlocks(quoted, 0, quoted.length, depth + 1, budget);
      pushBlock(budget, blocks, { type: "quote", blocks: inner, start: line.start });
      i = j;
      continue;
    }

    const table = tryParseTable(lines, i, to, budget);
    if (table) {
      pushBlock(budget, blocks, table.block);
      i = table.next;
      continue;
    }

    const list = tryParseList(lines, i, to, depth, budget);
    if (list) {
      pushBlock(budget, blocks, list.block);
      i = list.next;
      continue;
    }

    if (HTML_START.test(text)) {
      const raw: Line[] = [];
      let j = i;
      while (j < to && !isBlank(lines[j])) {
        raw.push(lines[j]);
        j += 1;
      }
      pushBlock(budget, blocks, {
        type: "html",
        text: raw.map((item) => item.text).join("\n"),
        start: line.start,
      });
      i = j;
      continue;
    }

    // 段落：直到空行或下一个块起始。
    const parts: Line[] = [];
    let j = i;
    while (j < to && !isBlank(lines[j]) && !(j > i && startsBlock(lines, j))) {
      parts.push(lines[j]);
      j += 1;
    }
    if (parts.length === 0) {
      parts.push(line);
      j = i + 1;
    }
    const joined = joinInlineLines(parts);
    pushBlock(budget, blocks, {
      type: "paragraph",
      children: parseInline(joined, parts[0].start, budget),
      start: parts[0].start,
    });
    i = j;
  }

  return blocks;
}

export function splitTableRow(text: string, lineStart: number): Array<{ text: string; start: number }> {
  const cells: Array<{ text: string; start: number }> = [];
  let buffer = "";
  let cellStart = 0;
  let i = 0;
  const push = () => {
    cells.push({ text: buffer.trim(), start: lineStart + cellStart + (buffer.length - buffer.trimStart().length) });
    buffer = "";
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "|") {
      buffer += "|";
      i += 2;
      continue;
    }
    if (ch === "|") {
      push();
      i += 1;
      cellStart = i;
      continue;
    }
    buffer += ch;
    i += 1;
  }
  push();
  // GFM：首尾的 `|` 产生空单元格，需要移除。
  if (cells.length > 0 && cells[0].text === "") cells.shift();
  if (cells.length > 0 && cells[cells.length - 1].text === "") cells.pop();
  return cells;
}

export function tryParseTable(
  lines: Line[],
  start: number,
  to: number,
  budget: Budget,
): { block: MdBlock; next: number } | null {
  if (start + 1 >= to) return null;
  const headerLine = lines[start];
  if (!headerLine.text.includes("|") || !TABLE_DELIMITER.test(lines[start + 1].text)) return null;
  const headerCells = splitTableRow(headerLine.text, headerLine.start);
  const delimiterCells = splitTableRow(lines[start + 1].text, lines[start + 1].start);
  if (headerCells.length === 0 || delimiterCells.length !== headerCells.length) return null;

  const align = delimiterCells.map<MdAlign>((cell) => {
    const left = cell.text.startsWith(":");
    const right = cell.text.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });

  const rows: MdInline[][][] = [];
  let j = start + 2;
  while (j < to && !isBlank(lines[j]) && lines[j].text.includes("|")) {
    const cells = splitTableRow(lines[j].text, lines[j].start);
    const row: MdInline[][] = [];
    for (let k = 0; k < headerCells.length; k += 1) {
      const cell = cells[k];
      row.push(cell ? parseInline(cell.text, cell.start, budget) : []);
    }
    rows.push(row);
    j += 1;
  }

  return {
    block: {
      type: "table",
      align,
      header: headerCells.map((cell) => parseInline(cell.text, cell.start, budget)),
      rows,
      start: headerLine.start,
    },
    next: j,
  };
}

export function tryParseList(
  lines: Line[],
  start: number,
  to: number,
  depth: number,
  budget: Budget,
): { block: MdBlock; next: number } | null {
  const first = LIST_ITEM.exec(lines[start].text);
  if (!first) return null;
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: MdListItem[] = [];
  let i = start;

  while (i < to) {
    const match = LIST_ITEM.exec(lines[i].text);
    if (!match || match[1].length !== baseIndent || /\d/.test(match[2]) !== ordered) break;

    const marker = match[2];
    const contentIndent = match[1].length + marker.length + match[3].length;
    let content = match[4];
    let checked: boolean | null = null;
    let contentStart = lines[i].start + contentIndent;

    const task = /^\[([ xX])\](?:[ \t]+|$)/.exec(content);
    if (task) {
      checked = task[1].toLowerCase() === "x";
      const shift = task[0].length;
      content = content.slice(shift);
      contentStart += shift;
    }

    const contentLines: Line[] = [{ text: content, start: contentStart, crlf: lines[i].crlf }];
    let j = i + 1;
    let pendingBlank: Line[] = [];
    while (j < to) {
      const candidate = lines[j];
      if (isBlank(candidate)) {
        pendingBlank.push(candidate);
        j += 1;
        continue;
      }
      const nextItem = LIST_ITEM.exec(candidate.text);
      if (nextItem && nextItem[1].length === baseIndent) break;
      const indent = candidate.text.length - candidate.text.trimStart().length;
      if (indent <= baseIndent && !nextItem) break;
      // 空行只有在后面仍有本项内容时才属于该项（避免把后续段落吞进列表）。
      if (pendingBlank.length > 0) {
        contentLines.push(...pendingBlank);
        pendingBlank = [];
      }
      contentLines.push(stripLine(candidate, Math.min(contentIndent, indent)));
      j += 1;
    }

    const itemBlocks =
      depth >= MAX_DEPTH
        ? [
            {
              type: "paragraph" as const,
              children: parseInline(joinInlineLines(contentLines), contentLines[0].start, budget),
              start: contentLines[0].start,
            },
          ]
        : parseBlocks(contentLines, 0, contentLines.length, depth + 1, budget);

    items.push({ marker, checked, blocks: itemBlocks, start: lines[i].start });
    i = j;
    // 空行分隔的宽松列表：跳过后继续同层列表。
    if (i < to && isBlank(lines[i])) {
      let k = i;
      while (k < to && isBlank(lines[k])) k += 1;
      const nextItem = k < to ? LIST_ITEM.exec(lines[k].text) : null;
      if (nextItem && nextItem[1].length === baseIndent && /\d/.test(nextItem[2]) === ordered) {
        i = k;
        continue;
      }
      break;
    }
  }

  if (items.length === 0) return null;
  return { block: { type: "list", ordered, items, start: lines[start].start }, next: i };
}

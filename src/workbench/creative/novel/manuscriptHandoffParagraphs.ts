import type { NovelHandoffMode } from "../../../lib/bridge/novel";

/** Progress uses the phone reader's nonempty LF lines, or the mobile editor's
 * nonempty CR/LF lines. Return UTF-16 offsets in the DOM textarea, where CRLF
 * is a single code unit and a lone CR has the same width as normalized LF. */
function* paragraphRanges(content: string, mode: NovelHandoffMode) {
  const text = content.replace(/\r\n/g, "\n");
  for (const match of text.matchAll(mode === "read" ? /[^\n]+/g : /[^\r\n]+/g)) {
    const line = match[0];
    if (!line.trim()) continue;
    yield { start: match.index + line.length - line.trimStart().length, end: match.index + line.trimEnd().length };
  }
}

export function handoffParagraphRange(content: string, mode: NovelHandoffMode, target: number) {
  if (!Number.isSafeInteger(target) || target < 0) return null;
  let index = 0;
  for (const range of paragraphRanges(content, mode)) {
    if (index++ === target) return range;
  }
  return null; // The chapter may have changed since the phone reported its position.
}

export function handoffIndexAtCaret(content: string, caret: number, mode: NovelHandoffMode): number {
  let index = -1;
  for (const range of paragraphRanges(content, mode)) {
    if (caret < range.start) break;
    index++;
    if (caret <= range.end) break;
  }
  return Math.max(0, index);
}

import type { NovelRevisionDiffLine } from "./manuscriptTypes";

/** 仅用于本次打开正文。坐标对应 textarea 的 LF 换行和 UTF-16 位置，不传递原文。 */
export interface ReviewEvidenceLocation {
  projectId: string;
  chapterId: string;
  contentHash: string;
  start: number;
  end: number;
}

export interface ReviewEvidenceMatch {
  start: number;
  end: number;
  before: string;
  after: string;
}

/** 后端按 LF 拆行。用整份新稿核对行序，不能用片段搜索替代，重复行可能完全相同。 */
export function reviewDiffRange(content: string, lines: NovelRevisionDiffLine[], selected: NovelRevisionDiffLine) {
  const rows = content.split("\n");
  let index = 0, offset = 0;
  let range: { start: number; end: number } | null = null;
  for (const line of lines) {
    if (line.kind === "removed") {
      // 删除处在下一保留行之前，末尾删除时光标落在文末。
      if (line === selected && line.newLine === null) range = { start: offset, end: offset };
      continue;
    }
    if (line.newLine !== index + 1 || line.newText !== rows[index]) return null;
    const hasBreak = ++index < rows.length;
    const width = line.newText.length - (hasBreak && line.newText.endsWith("\r") ? 1 : 0);
    if (line === selected && line.kind !== "equal") range = { start: offset, end: offset + width };
    offset += width + Number(hasBreak);
  }
  return index === rows.length ? range : null;
}

const PAGE_SIZE = 20;
interface EvidencePage {
  offset: number;
  matches: ReviewEvidenceMatch[];
  previous?: () => EvidencePage;
  next?: () => EvidencePage;
}

/** 证据可能是人工说明，只有完整的字面匹配才能用于定位。保留重叠匹配，避免误判唯一。 */
export function findReviewEvidence(content: string, evidence: string): EvidencePage {
  const text = content.replace(/\r\n?/g, "\n");
  const quote = evidence.replace(/\r\n?/g, "\n");
  // 在同一份原文上按页查找，只记各页起点；短词高频出现时也不展开整章上下文。
  function page(starts: number[]): EvidencePage {
    const matches: ReviewEvidenceMatch[] = [];
    let start = text.indexOf(quote, starts.at(-1));
    while (start >= 0 && matches.length < PAGE_SIZE) {
      const end = start + quote.length;
      const before = Array.from(text.slice(Math.max(0, start - 76), start)).slice(-38).join("");
      const after = Array.from(text.slice(end, end + 76)).slice(0, 38).join("");
      matches.push({ start, end, before, after });
      start = text.indexOf(quote, start + 1);
    }
    return {
      matches, offset: (starts.length - 1) * PAGE_SIZE,
      previous: starts.length > 1 ? () => page(starts.slice(0, -1)) : undefined,
      next: start >= 0 ? () => page([...starts, start]) : undefined,
    };
  }
  return quote.trim() ? page([0]) : { offset: 0, matches: [] };
}

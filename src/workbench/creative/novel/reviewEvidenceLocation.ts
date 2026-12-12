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

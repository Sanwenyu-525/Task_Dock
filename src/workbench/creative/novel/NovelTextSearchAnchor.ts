import type { ChapterResearchAnchor } from "./chapterResearchIpc";
import type { NovelTextSearchHit } from "./NovelTextSearchIpc";

/** 搜索契约的 Unicode scalar 半开区间只在这里转换为 JS UTF-16 位置。 */
export function scalarRangeToUtf16(content: string, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return null;
  let scalar = 0;
  let offset = 0;
  let from = start === 0 ? 0 : -1;
  for (const character of content) {
    if (scalar === end) break;
    offset += character.length;
    scalar += 1;
    if (scalar === start) from = offset;
  }
  return scalar === end && from >= 0 ? { start: from, end: offset } : null;
}

/** 校验原文版本后返回 textarea 坐标；DOM 将 CRLF/CR 统一为 LF。 */
export function textSearchAnchor(content: string, currentContentHash: string, hit: NovelTextSearchHit): ChapterResearchAnchor | null {
  if (!hit.contentHash || currentContentHash !== hit.contentHash || hit.endScalar <= hit.startScalar) return null;
  const range = scalarRangeToUtf16(content, hit.startScalar, hit.endScalar);
  if (!range) return null;
  const match = content.slice(range.start, range.end);
  if (!match || match !== hit.matchText) return null;
  const start = content.slice(0, range.start).replace(/\r\n?/g, "\n").length;
  const text = match.replace(/\r\n?/g, "\n");
  const end = content.slice(0, range.end).replace(/\r\n?/g, "\n").length;
  return end - start === text.length ? { start, end, text } : null;
}

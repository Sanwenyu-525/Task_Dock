import { WORLDVIEW_KIND_LABELS } from "./types";
import type { CandidateRow } from "./useTimelineCandidates";

/** 候选行可访问名：世界观条目带上类别，人物不带。 */
export function candidateRowLabel(row: CandidateRow): string {
  return row.kind ? `${row.name}（${WORLDVIEW_KIND_LABELS[row.kind]}）` : row.name;
}

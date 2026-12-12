import { issueIsOpen, type NovelReviewIssue, type NovelReviewSnapshot } from "./revisionsReview";

export function reviewRiskTargets(snapshot: NovelReviewSnapshot, projectId: string) {
  const byRound = new Map<string, NovelReviewIssue[]>();
  for (const issue of snapshot.issues) {
    if (issue.projectId !== projectId) continue;
    if (issue.locationState !== "stale" && issue.severity !== "high" && issue.severity !== "critical") continue;
    const group = byRound.get(issue.roundId);
    if (group) group.push(issue);
    else byRound.set(issue.roundId, [issue]);
  }
  const targets = snapshot.rounds
    .filter(round => round.projectId === projectId)
    .flatMap(round => (byRound.get(round.id) ?? []).map(issue => ({ issue, round })));
  const stale = targets.filter(({ issue }) => issue.locationState === "stale");
  // 与快照统计一致，已关闭的问题仍计入高风险。同优先级沿用轮次与问题原顺序。
  const high = targets.filter(({ issue }) => issue.severity === "high" || issue.severity === "critical")
    .sort((a, b) => Number(issueIsOpen(b.issue)) - Number(issueIsOpen(a.issue)) ||
      Number(b.issue.severity === "critical") - Number(a.issue.severity === "critical"));
  return { stale, high, highOpenCount: high.filter(({ issue }) => issueIsOpen(issue)).length };
}

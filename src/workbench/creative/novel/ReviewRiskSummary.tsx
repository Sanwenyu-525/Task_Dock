import { AlertTriangle } from "lucide-react";
import { useMemo, useState } from "react";
import { reviewRiskTargets } from "./reviewRiskTargets";
import {
  issueIsOpen,
  reviewRiskNotes,
  type NovelReviewIssue,
  type NovelReviewRound,
  type NovelReviewSnapshot,
} from "./revisionsReview";

const labels = { stale: "失效定位", high: "高风险问题", open: "未关闭问题" };
type RiskGroup = keyof typeof labels;

interface ReviewRiskSummaryProps {
  snapshot: NovelReviewSnapshot;
  projectId: string;
  selectedIssueId: string | null;
  blocked: boolean;
  onLocate: (issue: NovelReviewIssue, round: NovelReviewRound) => void;
}

export function ReviewRiskSummary({
  snapshot, projectId, selectedIssueId, blocked, onLocate,
}: ReviewRiskSummaryProps) {
  const { stale, high, open, highOpenCount } = useMemo(
    () => reviewRiskTargets(snapshot, projectId), [projectId, snapshot],
  );
  const [navigation, setNavigation] = useState<{
    projectId: string; issueId: string; group: RiskGroup; nextOpenId?: string;
  } | null>(null);
  const active = navigation?.projectId === projectId && navigation.issueId === selectedIssueId;
  if (navigation?.group === "open" && !active) setNavigation(null);
  const risks = reviewRiskNotes(snapshot.summary, high.length === snapshot.summary.high ? highOpenCount : undefined);
  if (!risks.length) return null;
  const groups = { stale, high, open };
  // 同一问题可能属于多组，沿用用户点击的入口。自动选中时只延续原有的失效定位导航。
  const group = active
    && groups[navigation.group].some(({ issue }) => issue.id === selectedIssueId)
    ? navigation.group : "stale";
  const targets = groups[group];
  const label = labels[group];
  const index = targets.findIndex(({ issue }) => issue.id === selectedIssueId);
  const paging = index >= 0 && targets.length > 1;
  const resumeIndex = active && navigation.nextOpenId && snapshot.issues.some(issue =>
    issue.projectId === projectId && issue.id === selectedIssueId && !issueIsOpen(issue))
    ? open.findIndex(({ issue }) => issue.id === navigation.nextOpenId) : -1;
  const resume = open[resumeIndex];

  function locate(position: number, destination = group) {
    const target = groups[destination][position];
    if (blocked || !target) return;
    setNavigation({
      projectId, issueId: target.issue.id, group: destination,
      nextOpenId: destination === "open" ? open[position + 1]?.issue.id : undefined,
    });
    onLocate(target.issue, target.round);
  }

  return (
    <div className="novel-review-risks" role="status">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>{risks.join(" · ")}</span>
      {(stale.length > 0 || high.length > 0 || open.length > 0) && (
        <div className="novel-review-risk-nav" role="group" aria-label={index >= 0 ? label : "审校问题定位"}>
          {(["stale", "high", "open"] as const).map(key =>
            groups[key].length > 0 && (key !== group || !paging) && (
              <button key={key} type="button" className="novel-btn-ghost" disabled={blocked}
                data-tip={key === "open" && resume ? `第 ${resume.round.roundNo} 轮 · ${resume.issue.title}` : undefined}
                onClick={() => locate(key === "open" && resume ? resumeIndex : 0, key)}>
                {key === "open" && resume ? "继续处理下一条" : `查看${labels[key]}`}
              </button>
            ))}
          {index >= 0 && <span>{label} {index + 1} / {targets.length} · 第 {targets[index].round.roundNo} 轮</span>}
          {paging && (
            <>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label={`上一条${label}`}
                disabled={blocked || index === 0}
                onClick={() => locate(index - 1)}
              >
                上一条
              </button>
              <button
                type="button"
                className="novel-btn-ghost"
                aria-label={`下一条${label}`}
                disabled={blocked || index === targets.length - 1}
                onClick={() => locate(index + 1)}
              >
                下一条
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

import { useId, useLayoutEffect, useRef, useState } from "react";
import { novelChapterGet } from "../../../lib/bridge";
import type { CreativeModuleProps } from "../types";
import type { NovelReviewIssue } from "./revisionsReview";
import { findReviewEvidence, type ReviewEvidenceMatch } from "./reviewEvidenceLocation";
import "./NovelTextSearch.css";
import "./reviewReferenceList.css";

type Result = ReturnType<typeof findReviewEvidence> & { contentHash: string };

export function ReviewEvidenceLookup({ projectId, issue, navigateTo }: {
  projectId: string;
  issue: NovelReviewIssue;
  navigateTo?: CreativeModuleProps["navigateTo"];
}) {
  const { chapterId, evidence } = issue;
  const [result, setResult] = useState<Result | "loading" | "error" | null>(null);
  const active = useRef(false);
  // 详情按问题、章节、证据及导航可用性重新挂载，旧请求不能跳转到其他问题。
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function locate(match: ReviewEvidenceMatch, contentHash: string) {
    if (!chapterId || !active.current) return;
    navigateTo?.({
      moduleId: "manuscript", chapterId,
      returnTo: {
        moduleId: "review", issueId: issue.id,
        evidenceLocation: { projectId, chapterId, contentHash, start: match.start, end: match.end },
      },
    });
  }

  async function lookup() {
    if (!chapterId || result === "loading") return;
    setResult("loading");
    try {
      const { chapter } = await novelChapterGet(chapterId, projectId);
      if (!active.current) return;
      if (chapter.projectId !== projectId || chapter.id !== chapterId || !chapter.contentSha256?.trim()) {
        setResult("error");
        return;
      }
      const found = findReviewEvidence(chapter.content, evidence);
      if (found.matches.length === 1) {
        setResult(null);
        locate(found.matches[0], chapter.contentSha256);
      } else {
        setResult({ ...found, contentHash: chapter.contentSha256 });
      }
    } catch {
      if (active.current) setResult("error");
    }
  }

  const found = result && typeof result === "object" ? result : null;
  return <div className="novel-rv-evidence">
    <div className="novel-form-actions">
      <span className="novel-rv-evidence-label">证据</span>
      {navigateTo && chapterId?.trim() && evidence.trim() && (
        <button type="button" className="novel-btn-ghost" disabled={result === "loading"} onClick={lookup}>
          {result === "loading" ? "正在查找…" : "在正文查找"}
        </button>
      )}
    </div>
    <p className="novel-review-evidence-quote">{evidence}</p>
    {result === "error" && <p role="alert">无法读取或核对当前正文版本，请重新查找或打开关联正文核对。</p>}
    {found && (found.matches.length === 0 ? (
      <p role="status">当前正文中未找到这段证据。原文可能已修改，可打开关联正文核对。</p>
    ) : (
      <ReviewEvidenceMatches found={found} evidence={evidence}
        onPage={page => setResult({ ...page, contentHash: found.contentHash })}
        onLocate={match => locate(match, found.contentHash)} />
    ))}
  </div>;
}

/** 审校详情与正文复用同一套上下文和分页，调用方负责核对版本或当前草稿。 */
export function ReviewEvidenceMatches({ found, evidence, onPage, onLocate }: {
  found: ReturnType<typeof findReviewEvidence>;
  evidence: string;
  onPage: (page: ReturnType<typeof findReviewEvidence>) => void;
  onLocate: (match: ReviewEvidenceMatch) => void;
}) {
  const prefix = useId();
  const { offset } = found;
  const chars = Array.from(evidence);
  const quote = chars.length > 48 ? chars.slice(0, 24).join("") + "…" + chars.slice(-24).join("") : evidence;
  function turnPage(read?: Result["next"]) {
    if (read) onPage(read());
  }
  return <div className="novel-review-reference-content" role="group" aria-label="证据匹配位置">
    <div className="novel-form-actions">
      <span role="status">{found.next || found.previous
        ? `第 ${offset + 1}–${offset + found.matches.length} 处` : `找到 ${found.matches.length} 处`}，请按上下文选择位置。</span>
      {(found.next || found.previous) && <>
        <button type="button" className="novel-btn-ghost" disabled={!found.previous} onClick={() => turnPage(found.previous)}>上一页</button>
        <button type="button" className="novel-btn-ghost" disabled={!found.next} onClick={() => turnPage(found.next)}>下一页</button>
      </>}
    </div>
    <ul key={offset} className="novel-text-search-list">
      {found.matches.map((match, index) => (
        <li key={match.start}>
          <button type="button" className="novel-text-search-hit" aria-describedby={prefix + index}
            aria-label={`定位第 ${offset + index + 1} 处`} onClick={() => onLocate(match)}>
            <span className="novel-text-search-action">定位第 {offset + index + 1} 处</span>
            <span id={prefix + index} className="novel-text-search-quote">{match.before}<mark>{quote}</mark>{match.after}</span>
          </button>
        </li>
      ))}
    </ul>
  </div>;
}

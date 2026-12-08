import { useEffect, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { ContinuityReviewEvidence } from "./ContinuityReviewEvidence";
import { novelContinuityReviewSource, type ContinuityReviewSource } from "./continuityReviewIpc";
import { stampText } from "./continuity";
import { errorText } from "./shared";

export function ReviewIssueContinuitySource(props: {
  projectId: string;
  issueId: string;
  hasSourceMarker: boolean;
  navigateTo?: CreativeModuleProps["navigateTo"];
}) {
  return <ContinuitySourceContent key={`${props.projectId}:${props.issueId}`} {...props} />;
}

function ContinuitySourceContent({ projectId, issueId, hasSourceMarker, navigateTo }: {
  projectId: string;
  issueId: string;
  hasSourceMarker: boolean;
  navigateTo?: CreativeModuleProps["navigateTo"];
}) {
  const [source, setSource] = useState<ContinuityReviewSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setSource(null);
    void novelContinuityReviewSource(projectId, { issueId }).then(value => {
      if (active) setSource(value?.projectId === projectId && value.issueId === issueId ? value : null);
    }).catch(cause => { if (active) setError(errorText(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, issueId, attempt]);

  if (loading) return hasSourceMarker ? <p className="novel-meta">正在核验连续性发现来源…</p> : null;
  if (error) return hasSourceMarker ? <div className="novel-rv-evidence">
    <p className="novel-field-error" aria-live="polite">连续性来源读取失败：{error}</p>
    <button type="button" className="novel-btn" onClick={() => setAttempt(value => value + 1)}>重试读取连续性来源</button>
  </div> : null;
  if (!source) return hasSourceMarker ? <p className="novel-meta">未找到可核验的连续性来源，原问题说明仍保留。</p> : null;
  return <section className="novel-rv-evidence" aria-label="连续性发现来源凭证">
    <h4>连续性发现来源</h4>
    <p className="novel-meta">转换于 {stampText(source.createdAt)}。以下是转换时保留的发现与证据，后续重检和编辑不会改写这份记录。</p>
    <ContinuityReviewEvidence finding={source.snapshot.finding} baseline={source.snapshot.chapterBaseline} />
    {source.snapshot.chapterBaseline && <p className="novel-meta">转换时正文基线已保留，可从本问题的关联版本核对。</p>}
    {source.findingAvailable && navigateTo ? <button type="button" className="novel-btn" onClick={() => navigateTo({
      moduleId: "continuity", findingId: source.findingId,
    })}>返回原连续性发现</button> : <p className="novel-meta">{source.findingAvailable
      ? "当前无法打开原连续性发现；来源凭证仍可查看。"
      : "原连续性发现已删除，转换时的证据与状态历史仍保留。"}</p>}
  </section>;
}

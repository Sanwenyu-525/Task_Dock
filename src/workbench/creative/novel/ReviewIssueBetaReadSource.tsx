/** 审校问题的试读来源只读核验；来源说明不是反馈关联的证据。 */
import { useEffect, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { novelBetaReadIssueSource } from "./betaReadIpc";
import { BetaReadOriginalReader } from "./BetaReadOriginalReader";
import { errorText } from "./shared";

type Source = Awaited<ReturnType<typeof novelBetaReadIssueSource>>;
type Lookup =
  | { kind: "loading" }
  | { kind: "loaded"; source: Source }
  | { kind: "error"; message: string };

type Props = {
  projectId: string;
  issueId: string;
  hasSourceMarker: boolean;
  navigateTo?: CreativeModuleProps["navigateTo"];
};

/** 父级按项目、问题及其版本重挂，已完成和未完成的旧来源均不跨问题复用。 */
export function ReviewIssueBetaReadSource({ projectId, issueId, hasSourceMarker, navigateTo }: Props) {
  const [lookup, setLookup] = useState<Lookup>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLookup({ kind: "loading" });
    void novelBetaReadIssueSource(projectId, issueId).then(
      (source) => { if (active) setLookup({ kind: "loaded", source }); },
      (error: unknown) => { if (active) setLookup({ kind: "error", message: errorText(error) }); },
    );
    return () => { active = false; };
  }, [projectId, issueId, attempt]);

  if (lookup.kind === "loading") {
    return hasSourceMarker ? <p className="novel-meta">正在核验试读反馈来源…</p> : null;
  }
  if (lookup.kind === "error") {
    return hasSourceMarker ? (
      <div className="novel-rv-evidence">
        <p className="novel-field-error" aria-live="polite">试读反馈来源读取失败：{lookup.message}</p>
        <button type="button" className="novel-btn" onClick={() => setAttempt((value) => value + 1)}>
          重试读取试读来源
        </button>
      </div>
    ) : null;
  }
  const source = lookup.source;
  if (!source) {
    return hasSourceMarker ? <p className="novel-meta">未找到可核验的试读反馈来源，原来源说明仍保留。</p> : null;
  }
  return (
    <div className="novel-rv-evidence">
      <p><strong>试读反馈来源</strong></p>
      <p>读者：{source.reader}</p>
      <p>
        导出上下文：{source.chapterTitle || "整份导出"}
        {source.revisionNo != null ? ` · 导出时版本 v${source.revisionNo}` : ""}
      </p>
      {(source.chapterId || source.revisionNo == null) && <BetaReadOriginalReader key={JSON.stringify([projectId, source.roundId, source.chapterId])}
        projectId={projectId} roundId={source.roundId} chapterId={source.chapterId} exportId={source.exportId} />}
      {navigateTo ? (
        <button type="button" className="novel-btn" onClick={() => navigateTo({
          moduleId: "publish", exportId: source.exportId, betaReadFeedbackId: source.feedbackId,
        })}>
          查看试读反馈
        </button>
      ) : <p className="novel-meta">当前无法定位试读反馈，请在出版与交付中查看。</p>}
    </div>
  );
}

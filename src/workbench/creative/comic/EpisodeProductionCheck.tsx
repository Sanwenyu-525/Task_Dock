//! 当前已存剧集的按需制作检查：持有请求与结果，离开/编辑/保存后丢弃旧快照。

import { useEffect, useRef, useState } from "react";
import { comicEpisodeProductionCheck } from "./ipc";
import { errorText } from "./shared";
import type { ComicEpisodeProductionCheck } from "./types";
import "./EpisodeProductionCheck.css";

interface Props {
  projectId: string;
  episodeId: string;
  savedUpdatedAt: string;
  hasUnsavedChanges: boolean;
  saving: boolean;
  canLocateShot: boolean;
  onScript: () => void;
  onShots: (shotId?: string) => void;
}

export function EpisodeProductionCheck({
  projectId, episodeId, savedUpdatedAt, hasUnsavedChanges, saving,
  canLocateShot, onScript, onShots,
}: Props) {
  const [report, setReport] = useState<{ scope: string; value: ComicEpisodeProductionCheck } | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const scope = JSON.stringify([projectId, episodeId, savedUpdatedAt, hasUnsavedChanges, saving]);
  const currentScope = useRef(scope);
  currentScope.current = scope;

  useEffect(() => {
    ++requestSeq.current;
    setReport(null);
    setError(null);
    setChecking(false);
    return () => { ++requestSeq.current; };
  }, [scope]);

  async function check() {
    if (checking || hasUnsavedChanges || saving) return;
    const token = ++requestSeq.current;
    const isCurrent = () => token === requestSeq.current && scope === currentScope.current;
    setChecking(true);
    setReport(null);
    setError(null);
    try {
      const result = await comicEpisodeProductionCheck(projectId, episodeId);
      if (!isCurrent()) return;
      if (result.projectId !== projectId || result.episodeId !== episodeId) {
        throw new Error("检查结果与当前剧集不一致，请重新检查");
      }
      setReport({ scope, value: result });
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause));
    } finally {
      if (isCurrent()) setChecking(false);
    }
  }

  // 编辑或保存触发的这一帧也不显示旧结果，避免等待 effect 才清空。
  const visibleReport = hasUnsavedChanges || saving || report?.scope !== scope ? null : report.value;

  return (
    <section className="comic-production-check" aria-label="制作检查">
      <div className="comic-production-check-head">
        <strong>制作检查</strong>
        <div role="group" aria-label="检查已存内容">
          <button type="button" className="ws-btn" disabled={checking || hasUnsavedChanges || saving}
            onClick={() => void check()}>
            {checking ? "检查中…" : visibleReport ? "重新检查" : error ? "重试检查" : "检查已保存内容"}
          </button>
        </div>
      </div>
      <p className="comic-production-check-note" role="status">
        {hasUnsavedChanges ? "有未保存修改，保存后再检查。" : saving ? "保存中，检查结果已清除。" : checking
          ? "正在检查当前已保存的剧集…" : visibleReport
            ? visibleReport.issueCount > 0 ? "检查完成。" : "当前规则未发现问题，仍需人工审核。"
            : error ? "检查失败，可重试。" : "尚未检查当前已保存内容。"}
      </p>
      {!hasUnsavedChanges && !saving && error ? <p className="ws-notice" data-tone="error" role="alert">{error}</p> : null}
      {visibleReport ? <>
        <dl className="comic-production-check-summary">
          <div><dt>镜头</dt><dd>{visibleReport.shotCount}</dd></div>
          <div><dt>总时长</dt><dd>{new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(visibleReport.totalDurationSec)} 秒</dd></div>
          <div><dt>问题</dt><dd>{visibleReport.issueCount}</dd></div>
        </dl>
        {visibleReport.issueCount > 0 ? <>
          {visibleReport.issueCount > visibleReport.issues.length ? (
            <p className="comic-production-check-note">仅显示前 {visibleReport.issues.length} 项，问题列表上限为 100 项。</p>
          ) : null}
          <ul className="comic-production-check-issues" aria-label="制作问题">
            {visibleReport.issues.map((issue, index) => (
              <li key={`${issue.code}:${issue.shotId ?? "episode"}:${index}`}>
                <div><span>{issue.shotId ? `镜头 ${issue.shotNo ?? "—"}` : "本集"}</span><p>{issue.message}</p></div>
                {issue.code === "script_empty" ? (
                  <button type="button" className="ws-btn ws-btn-quiet" onClick={onScript}>查看剧本</button>
                ) : (
                  <button type="button" className="ws-btn ws-btn-quiet"
                    aria-label={canLocateShot && issue.shotId ? `定位镜头 ${issue.shotNo ?? "—"}：${issue.message}` : undefined}
                    onClick={() => onShots(issue.shotId ?? undefined)}>
                    {canLocateShot ? issue.shotId ? "定位镜头" : "查看本集分镜" : "打开分镜模块"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </> : null}
      </> : null}
    </section>
  );
}

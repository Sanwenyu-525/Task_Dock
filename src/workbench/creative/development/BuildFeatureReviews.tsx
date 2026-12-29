//! 构建详情里的「引用此构建的功能验收」（只读反向索引）。
//!
//! 构建页只知道仓库 + 构建编号；功能验收把所选制品快照写进验收记录。
//! 这里按该快照反查，回答「这个构建支撑了哪些功能、当时的判定是什么」。
//!
//! 只陈述已保存的记录：功能改版或验收标准变化由后端标记（`revisionMatches` /
//! `criteriaMatches`），证据与范围不复核。要确认是否仍为当前结论，必须去
//! 「质量与验收」逐项核对——本组件不替用户下这个结论。

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import type { EntityRef } from "../../../lib/developmentLifecycle";
import { queryLifecycleBuildReviews, type BuildFeatureReviewRef, type BuildFeatureReviews as Page } from "../../../lib/developmentLifecycleDelivery";
import { D1Chip, D1Empty, D1Note, formatDateTime, verdictTone } from "./ui";
import { VERDICT_LABELS } from "./types";

function driftLabel(row: BuildFeatureReviewRef): string | null {
  if (!row.revisionMatches && !row.criteriaMatches) return "功能与标准均已变";
  if (!row.revisionMatches) return `功能已改版（当前 r${row.currentRevision}）`;
  if (!row.criteriaMatches) return "验收标准已变";
  return null;
}

export function BuildFeatureReviews({
  workspaceProjectId,
  devProjectId,
  buildId,
  onOpenFeature,
}: {
  workspaceProjectId: string;
  /** 构建所属仓库；无法唯一确定时为 null，此时明确提示不反查。 */
  devProjectId: string | null;
  buildId: string;
  /** 未注入时不渲染跳转按钮，改为只读说明。 */
  onOpenFeature?: (ref: EntityRef) => void;
}) {
  const scope = JSON.stringify([workspaceProjectId, devProjectId, buildId]);
  const [pageResult, setPage] = useState<{ scope: string; data: Page } | null>(null);
  const page = pageResult?.scope === scope ? pageResult.data : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!devProjectId) {
      seq.current += 1;
      setPage(null);
      setError("");
      setBusy(false);
      return;
    }
    const current = ++seq.current;
    setBusy(true);
    setError("");
    queryLifecycleBuildReviews(workspaceProjectId, devProjectId, buildId)
      .then((data) => {
        if (seq.current === current) setPage({ scope, data });
      })
      .catch((cause) => {
        if (seq.current !== current) return;
        setPage(null);
        setError(errorMessage(cause));
      })
      .finally(() => {
        if (seq.current === current) setBusy(false);
      });
    return () => {
      seq.current += 1;
    };
  }, [workspaceProjectId, devProjectId, buildId, scope, attempt]);

  const rows = page?.reviews ?? [];

  return (
    <div className="d1-drawer-section" aria-label="引用此构建的功能验收">
      <span className="d1-section-title">
        引用此构建的功能验收 <span className="d1-count">({rows.length}{page?.truncated ? "+" : ""})</span>
        {busy && page ? <span className="d1-count"> · 正在刷新</span> : null}
      </span>
      {!devProjectId ? (
        <D1Note tone="neutral">
          这个仓库根目录对应多个开发项目或未登记来源，无法唯一确定构建所属仓库，暂不反查功能验收。
        </D1Note>
      ) : error ? (
        <D1Note
          tone="danger"
          actions={
            <button type="button" className="d1-btn" data-size="sm" disabled={busy} onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCw size={12} /> 重试
            </button>
          }
        >
          无法读取引用此构建的功能验收：{error}
        </D1Note>
      ) : !page ? (
        <span className="d1-setting-desc">{busy ? "正在核对引用此构建的功能验收…" : "尚未读取。"}</span>
      ) : rows.length === 0 ? (
        <D1Empty>
          还没有功能验收引用这个构建。功能验收在「质量与验收」保存时会记录所选的制品与测试执行。
        </D1Empty>
      ) : (
        <>
          <div className="d1-build-list">
            {rows.map((row) => {
              const drift = driftLabel(row);
              const canOpen = row.ref.workspaceProjectId === workspaceProjectId && row.ref.kind === "feature"
                && Boolean(row.ref.id && row.ref.planningProjectId);
              return (
                <div className="d1-setting-row" key={`${row.ref.id}:${row.reviewId}`}>
                  <span className="d1-setting-label">
                    <span className="d1-setting-name">{row.title}</span>
                    <span className="d1-setting-desc">
                      {formatDateTime(row.reviewedAt)} · 记录版本 r{row.featureRevision} · 当前 r{row.currentRevision}
                      {row.reviewCount > 1 ? ` · 共 ${row.reviewCount} 次验收引用` : ""}
                      {row.artifactName ? ` · ${row.artifactName}` : ""}
                      {row.actor ? ` · ${row.actor}` : ""}
                    </span>
                  </span>
                  <D1Chip tone={verdictTone(row.verdict)} size="sm">
                    {VERDICT_LABELS[row.verdict] ?? row.verdict ?? "未判定"}
                  </D1Chip>
                  {drift ? <D1Chip tone="warning" size="sm">{drift}</D1Chip> : null}
                  {onOpenFeature && canOpen ? (
                    <button
                      type="button"
                      className="d1-btn"
                      data-size="sm"
                      aria-label={`在质量与验收中核对：${row.title}`}
                      onClick={() => onOpenFeature(row.ref)}
                    >
                      在质量与验收中核对 <ArrowUpRight size={12} />
                    </button>
                  ) : onOpenFeature && !canOpen ? <span className="d1-setting-desc">功能归属未核实，无法打开原始详情。</span> : null}
                </div>
              );
            })}
          </div>
          {page.truncated ? (
            <span className="d1-setting-desc" role="status">
              只列出最近 20 个功能，不是完整引用范围；更多记录请在「质量与验收」按功能核对。
            </span>
          ) : null}
          {page.unreadable ? (
            <D1Note tone="warning">
              有验收记录缺少完整的制品快照，未能全部核对；这些记录仍保留在原功能的历史里。
            </D1Note>
          ) : null}
        </>
      )}
    </div>
  );
}
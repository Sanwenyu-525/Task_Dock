//! 质量与资源卡：构建记录、测试记录两张瓦片（状态分段条 + 图例）与登记资源入口；
//! 统计来自聚合接口 `gameOverviewStats`，不加载记录列表、不扫描资源。

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, ArrowUpRight, CheckCircle2, ClipboardCheck, FlaskConical, Package } from "lucide-react";
import { formatLocalizedDateTime, formatLocalizedNumber } from "../../../../i18n/format";
import { errorMessage } from "../../../../lib/errors";
import { gameOverviewStats } from "../ipc";
import { buildStatusLabel, type GameOverviewStats } from "../types";
import "./quality.css";

export interface GameQualityOverviewProps {
  projectId: string;
  refreshKey?: number;
  onOpenBuilds: () => void;
  onOpenAssets: () => void;
}

type QualityState = { projectId: string } & (
  | { status: "loading" }
  | { status: "ready"; stats: GameOverviewStats }
  | { status: "error"; message: string }
);

type Tone = "success" | "error" | "warning" | "neutral";

function buildTone(status: string | null): Tone {
  if (status === "success") return "success";
  if (status === "failed") return "error";
  if (status === "planned") return "warning";
  return "neutral";
}

interface Segment {
  label: string;
  value: number;
  tone: Tone;
}

function QualitySegments({ segments, total }: { segments: Segment[]; total: number }) {
  const shown = segments.filter((segment) => segment.value > 0);
  return (
    <>
      <div className="gq-bar" role="img" aria-label={segments.map((s) => `${s.label} ${s.value} 条`).join("，")}>
        {shown.map((segment) => (
          <i key={segment.label} className={`gq-seg gq-seg-${segment.tone}`} style={{ flex: segment.value }} />
        ))}
      </div>
      <div className="gq-legend">
        {segments.map((segment) => (
          <span key={segment.label}>
            <i className={`gq-dot gq-dot-${segment.tone}`} aria-hidden="true" />
            {segment.label} {segment.value}
          </span>
        ))}
      </div>
      {total - segments.reduce((sum, segment) => sum + segment.value, 0) > 0 && (
        <p className="gq-empty">其他状态 {formatLocalizedNumber(total - segments.reduce((sum, s) => sum + s.value, 0))} 条</p>
      )}
    </>
  );
}

export default function GameQualityOverview({
  projectId,
  refreshKey = 0,
  onOpenBuilds,
  onOpenAssets,
}: GameQualityOverviewProps) {
  const [state, setState] = useState<QualityState>({ projectId, status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ projectId, status: "loading" });
    gameOverviewStats(projectId).then(
      (stats) => {
        if (cancelled) return;
        if (stats.projectId !== projectId) {
          setState({ projectId, status: "error", message: "统计与当前项目不一致，请重试" });
          return;
        }
        setState({ projectId, status: "ready", stats });
      },
      (cause: unknown) => {
        if (!cancelled) setState({ projectId, status: "error", message: errorMessage(cause) });
      },
    );
    return () => { cancelled = true; };
  }, [projectId, attempt, refreshKey]);

  // 切项目的首帧也不显示上一个项目的统计。
  const current = state.projectId === projectId ? state : null;
  const loading = !current || current.status === "loading";
  const stats = current?.status === "ready" ? current.stats : null;
  const latestDate = stats?.latestBuildAt ? formatLocalizedDateTime(stats.latestBuildAt) : "";
  const passRate = stats && stats.testCount > 0 ? Math.round((stats.passedTestCount * 100) / stats.testCount) : 0;

  return (
    <section className="game-overview-quality" aria-busy={loading}>
      <header className="gq-head">
        <div className="gq-head-copy">
          <h3><ClipboardCheck size={16} aria-hidden="true" /> 质量与资源</h3>
          <p className="gq-sub">最近构建、测试结果与资源登记</p>
        </div>
        <button type="button" className="go-link-btn" onClick={onOpenBuilds}>
          构建与测试 <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </header>

      {loading ? (
        <div className="gq-loading">
          <span>正在读取质量与资源…</span>
          <div className="gq-skeleton" aria-hidden="true"><span /><span /><span /></div>
        </div>
      ) : null}

      {current?.status === "error" ? (
        <div className="gq-error" role="alert">
          <p><AlertTriangle size={15} aria-hidden="true" />
            <span>质量与资源暂不可用：{current.message}</span>
          </p>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setAttempt((value) => value + 1)}>
            重试读取
          </button>
        </div>
      ) : null}

      <div className="gq-body">
        {stats ? (
          <div className="gq-tiles">
            <div className="gq-tile">
              <div className="gq-tile-head">
                <FlaskConical size={14} aria-hidden="true" />
                <h4 className="gq-tile-title">构建记录</h4>
                <span className="gq-total"><strong>{formatLocalizedNumber(stats.buildCount)}</strong> 条</span>
              </div>
              {stats.buildCount > 0 ? (
                <>
                  <div className="gq-tile-main">
                    <span className={`gq-badge gq-badge-${buildTone(stats.latestBuildStatus)}`}>
                      {stats.latestBuildStatus ? buildStatusLabel(stats.latestBuildStatus) : "状态未记录"}
                    </span>
                    {latestDate
                      ? <time dateTime={stats.latestBuildAt ?? undefined}>{latestDate}</time>
                      : <span className="gq-empty">构建时间未记录</span>}
                  </div>
                  <QualitySegments total={stats.buildCount} segments={[
                    { label: "成功", value: stats.successfulBuildCount, tone: "success" },
                    { label: "失败", value: stats.failedBuildCount, tone: "error" },
                    { label: "计划中", value: stats.plannedBuildCount, tone: "warning" },
                  ]} />
                </>
              ) : <p className="gq-empty">暂无构建记录</p>}
            </div>

            <div className="gq-tile">
              <div className="gq-tile-head">
                <CheckCircle2 size={14} aria-hidden="true" />
                <h4 className="gq-tile-title">测试记录</h4>
                <span className="gq-total"><strong>{formatLocalizedNumber(stats.testCount)}</strong> 条</span>
              </div>
              {stats.testCount > 0 ? (
                <>
                  <div className="gq-tile-main">
                    <span className="gq-kpi"><strong>{passRate}%</strong>通过率</span>
                    {stats.failedTestCount > 0 && <span className="gq-kpi gq-kpi-failed">{stats.failedTestCount} 项失败</span>}
                  </div>
                  <QualitySegments total={stats.testCount} segments={[
                    { label: "通过", value: stats.passedTestCount, tone: "success" },
                    { label: "受阻", value: stats.blockedTestCount, tone: "warning" },
                    { label: "失败", value: stats.failedTestCount, tone: "error" },
                  ]} />
                </>
              ) : <p className="gq-empty">暂无测试记录</p>}
            </div>
          </div>
        ) : null}

        <div className="gq-asset-strip">
          <span className="gq-asset-icon" aria-hidden="true"><Package size={15} /></span>
          <div className="gq-asset-copy">
            <strong>登记资源 <b>{stats ? formatLocalizedNumber(stats.assetCount) : "—"}</b> 项</strong>
            <small>图片、模型、音频、动画、场景与配置</small>
          </div>
          <button type="button" className="go-link-btn" onClick={onOpenAssets}>
            查看资源 <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}

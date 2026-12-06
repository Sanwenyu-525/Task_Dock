import { useEffect, useState } from "react";
import { AlertTriangle, ArrowUpRight, ClipboardCheck, Package, RefreshCw } from "lucide-react";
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

function QualityCounts({ rows, total }: {
  rows: { label: string; value: number; tone: Tone }[];
  total: number;
}) {
  const other = total - rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <>
    <dl className="game-overview-quality-counts">
      {rows.map(({ label, value, tone }) => (
        <div key={label} data-tone={value > 0 ? tone : "neutral"}>
          <dt>{label}</dt>
          <dd>{formatLocalizedNumber(value)}</dd>
        </div>
      ))}
    </dl>
    {other > 0 && <p className="game-overview-quality-empty">其他状态 {formatLocalizedNumber(other)} 条</p>}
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
    // 一次聚合读取；不加载记录列表、不扫描资源，也不常驻轮询。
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

  return (
    <section className="game-overview-quality" aria-busy={loading}>
      <div className="game-overview-quality-header">
        <h3><ClipboardCheck size={16} aria-hidden="true" /> 质量与资源</h3>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenBuilds}>
          构建与测试 <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>

      {loading ? (
        <div className="game-overview-quality-loading">
          <span>正在读取质量与资源…</span>
          <div className="game-overview-quality-skeleton" aria-hidden="true"><span /><span /><span /></div>
        </div>
      ) : null}

      {current?.status === "error" ? (
        <div className="game-overview-quality-error">
          <p role="status"><AlertTriangle size={15} aria-hidden="true" />
            <span>质量与资源暂不可用：{current.message}</span>
          </p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((value) => value + 1)}>
            <RefreshCw size={13} aria-hidden="true" /> 重试读取
          </button>
        </div>
      ) : null}

      {stats ? (
        <div className="game-overview-quality-body">
          <div className="game-overview-quality-block">
            <div className="game-overview-quality-row">
              <h4>构建记录</h4>
              <span className="game-overview-quality-total"><strong>{formatLocalizedNumber(stats.buildCount)}</strong> 条</span>
            </div>
            {stats.buildCount > 0 ? (
              <>
                <div className="game-overview-quality-latest">
                  <span>最近构建</span>
                  <span className="game-overview-quality-status" data-tone={buildTone(stats.latestBuildStatus)}>
                    {stats.latestBuildStatus ? buildStatusLabel(stats.latestBuildStatus) : "状态未记录"}
                  </span>
                  {latestDate ? <time dateTime={stats.latestBuildAt ?? undefined}>{latestDate}</time> : <span className="game-overview-quality-date-empty">构建时间未记录</span>}
                </div>
                <QualityCounts total={stats.buildCount} rows={[
                  { label: "成功", value: stats.successfulBuildCount, tone: "success" },
                  { label: "失败", value: stats.failedBuildCount, tone: "error" },
                  { label: "计划中", value: stats.plannedBuildCount, tone: "neutral" },
                ]} />
              </>
            ) : <p className="game-overview-quality-empty">暂无构建记录</p>}
          </div>

          <div className="game-overview-quality-block">
            <div className="game-overview-quality-row">
              <h4>测试记录</h4>
              <span className="game-overview-quality-total"><strong>{formatLocalizedNumber(stats.testCount)}</strong> 条</span>
            </div>
            {stats.testCount > 0 ? (
              <QualityCounts total={stats.testCount} rows={[
                { label: "通过", value: stats.passedTestCount, tone: "success" },
                { label: "受阻", value: stats.blockedTestCount, tone: "warning" },
                { label: "失败", value: stats.failedTestCount, tone: "error" },
              ]} />
            ) : <p className="game-overview-quality-empty">暂无测试记录</p>}
          </div>

        </div>
      ) : null}

      <div className="game-overview-quality-assets">
        <div className="game-overview-quality-asset-count">
          <Package size={16} aria-hidden="true" />
          <span>登记资源</span>
          <strong>{stats ? formatLocalizedNumber(stats.assetCount) : "未读取"}</strong>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenAssets}>
          查看资源 <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

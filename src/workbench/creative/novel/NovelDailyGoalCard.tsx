import { useState } from "react";
import { Check, ChevronDown, CircleAlert, Clock3, Coffee, Info, Settings, Target } from "lucide-react";
import type { NovelDailyGoalState } from "../../../lib/bridge/novel";
import "./novelDailyGoal.css";

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export type NovelDailyGoalStatus = "none" | "waiting" | "done" | "rest";

export interface NovelDailyGoalCardProps {
  state: NovelDailyGoalState | null;
  loading?: boolean;
  error?: string | null;
  /** 接入现有正文编辑列时使用的紧凑横排；独立原型/侧栏仍可使用默认纵排。 */
  compact?: boolean;
  onOpenSettings: () => void;
  onRetry?: () => void;
}

export function formatDailyWords(value: number): string {
  return Number.isFinite(value) ? Math.trunc(value).toLocaleString("zh-CN") : "0";
}

export function formatDailyDate(date: string | null | undefined, now: Date = new Date()): string {
  const parsed = date ? new Date(`${date}T00:00:00`) : null;
  const day = parsed && !Number.isNaN(parsed.getTime()) ? parsed : now;
  return `今天 · ${WEEKDAY_LABELS[day.getDay()]}`;
}

export function getDailyGoalStatus(state: NovelDailyGoalState | null): NovelDailyGoalStatus {
  if (!state || !state.target || state.target <= 0) return "none";
  if (state.isRestDay) return "rest";
  if (state.achieved || state.todayWords.total >= state.target) return "done";
  return "waiting";
}

export function formatRestDays(restDays: number[]): string {
  const unique = [...new Set(restDays)].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  if (unique.length === 0) return "无";
  return unique.sort((a, b) => a - b).map((day) => WEEKDAY_LABELS[day]).join("、");
}

export function NovelDailyGoalCard({
  state,
  loading = false,
  error = null,
  compact = false,
  onOpenSettings,
  onRetry,
}: NovelDailyGoalCardProps) {
  const [rulesOpen, setRulesOpen] = useState(false);

  // 首次读取失败且没有可展示的旧状态时保持静默：目标是辅助信息，不能阻断正文编辑。
  if (error && !state) return null;

  if (loading && !state) {
    return (
      <section className={`ndg-card${compact ? " ndg-card--compact" : ""}`} aria-busy="true" aria-label="今日写作目标">
        <div className="ndg-head">
          <span className="ndg-head-icon" aria-hidden="true"><Target /></span>
          <div className="ndg-head-text">
            <h2 className="ndg-title">今日写作目标</h2>
            <div className="ndg-date">正在读取…</div>
          </div>
        </div>
      </section>
    );
  }

  if (!state) return null;

  const total = state.todayWords.total;
  const computerWords = state.todayWords.computer;
  const phoneWords = state.todayWords.phone;
  const status = getDailyGoalStatus(state);
  const dateText = formatDailyDate(state.date);
  const target = state.target ?? 0;
  const progress = target > 0 ? Math.max(0, Math.min(100, (total / target) * 100)) : 0;
  const remaining = state.remaining ?? Math.max(0, target - total);
  const overWords = Math.max(0, total - target);
  const restDaysText = formatRestDays(state.restDays);

  const badge = (() => {
    if (status === "done") {
      return (
        <span className="ndg-badge ndg-badge--done" data-testid="novel-daily-status">
          <Check aria-hidden="true" />
          已达标
        </span>
      );
    }
    if (status === "rest") {
      return (
        <span className="ndg-badge ndg-badge--rest" data-testid="novel-daily-status">
          <Coffee aria-hidden="true" />
          今日休息 · 不计目标
        </span>
      );
    }
    if (status === "waiting") {
      return (
        <span className="ndg-badge ndg-badge--waiting" data-testid="novel-daily-status">
          <Target aria-hidden="true" />
          未达标
        </span>
      );
    }
    return null;
  })();

  return (
    <section className={`ndg-card${compact ? " ndg-card--compact" : ""}`} data-status={status} aria-label="今日写作目标" data-testid="novel-daily-goal-card">
      <div className="ndg-head">
        <span className="ndg-head-icon" aria-hidden="true"><Target /></span>
        <div className="ndg-head-text">
          <h2 className="ndg-title">今日写作目标</h2>
          <div className="ndg-date">{dateText}</div>
        </div>
        {/* compact 未设置时由空态主 CTA 承担唯一入口；已设置（含休息日）后齿轮固定在头部右上角。 */}
        {(!compact || status !== "none") && (
          <button
            type="button"
            className="ndg-settings"
            onClick={onOpenSettings}
            aria-label="设置今日写作目标"
            data-testid="novel-daily-goal-settings"
          >
            <Settings aria-hidden="true" />
          </button>
        )}
      </div>

      {status === "none" ? (
        <div className="ndg-empty">
          <div className="ndg-empty-icon" aria-hidden="true"><Target /></div>
          <div className="ndg-empty-copy">
            <h3>还没有设置每日目标</h3>
            {total > 0 && (
              <div className="ndg-empty-words">
                今天已写 <strong>{formatDailyWords(total)}</strong> 字
                {(!compact || phoneWords > 0) && (
                  <span className="ndg-empty-source">
                    （电脑 {formatDailyWords(computerWords)} · 手机 {formatDailyWords(phoneWords)}）
                  </span>
                )}
              </div>
            )}
          </div>
          <p>设一个每天可完成的字数目标，电脑与手机的保存进度会合并展示；休息日可单独指定。</p>
          <button
            type="button"
            className="btn primary sm ndg-empty-action"
            onClick={onOpenSettings}
            data-testid="novel-daily-goal-set"
          >
            <Settings aria-hidden="true" />
            设定目标
          </button>
        </div>
      ) : (
        <>
          <div className="ndg-main">
            <span className="ndg-total">{formatDailyWords(total)}</span>
            {status !== "rest" && (
              <span className="ndg-denom">/ {formatDailyWords(target)}</span>
            )}
            <span className="ndg-unit">字</span>
            {badge}
          </div>

          <div
            className="ndg-progress"
            role="progressbar"
            aria-label="今日目标完成度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={status === "rest" ? 0 : Math.round(progress)}
          >
            <div
              className={[
                "ndg-progress-fill",
                status === "done" ? "ndg-progress-fill--done" : "",
                status === "rest" ? "ndg-progress-fill--rest" : "",
              ].filter(Boolean).join(" ")}
              style={{ width: `${status === "rest" ? 0 : progress}%` }}
            />
          </div>

          <div className="ndg-progress-meta">
            {status === "rest" ? (
              <span>休息日不计目标</span>
            ) : status === "done" ? (
              <span>完成 <b>100%</b></span>
            ) : (
              <span>完成 <b>{Math.round(progress)}%</b></span>
            )}
            {status === "done" ? (
              <span>超出 <b>+{formatDailyWords(overWords)}</b> 字</span>
            ) : status === "rest" ? (
              <span>已写字数仍按来源保留</span>
            ) : (
              <span>还差 <b>{formatDailyWords(remaining)}</b> 字</span>
            )}
          </div>

          <div className="ndg-split">
            <div className="ndg-source">
              <div className="ndg-source-top">
                <span className="ndg-dot ndg-dot--computer" aria-hidden="true" />
                电脑端保存
              </div>
              <div className="ndg-source-num" data-testid="novel-daily-computer-words">
                {formatDailyWords(computerWords)}<small> 字</small>
              </div>
              <div className="ndg-source-sub">今日保存净增</div>
            </div>
            <div className="ndg-source">
              <div className="ndg-source-top">
                <span className="ndg-dot ndg-dot--phone" aria-hidden="true" />
                手机端同步
              </div>
              <div className="ndg-source-num" data-testid="novel-daily-phone-words">
                {formatDailyWords(phoneWords)}<small> 字</small>
              </div>
              <div className="ndg-source-sub">含口述插入与本机草稿</div>
            </div>
          </div>

          {status === "rest" && (
            <div className="ndg-rest-note">
              <Coffee aria-hidden="true" />
              <span>今天是每周休息日（{restDaysText}），不计入每日目标达成；已写字数仍按来源保留。</span>
            </div>
          )}

          <div className="ndg-rules">
            <button
              type="button"
              className="ndg-rules-toggle"
              aria-expanded={rulesOpen}
              onClick={() => setRulesOpen((open) => !open)}
            >
              <Info aria-hidden="true" />
              计数口径与跨天规则
              <ChevronDown className="ndg-rules-chevron" aria-hidden="true" />
            </button>
            {rulesOpen && (
              <div className="ndg-rules-panel">
                <ul>
                  <li>按当天各端保存后的净增正文字数分别累计，再相加；同一设备同一次保存不重复计数。</li>
                  <li>手机口述插入、本机草稿保存计入手机来源；删除内容不产生倒扣，只统计净增为正的部分。</li>
                  <li>跨天按桌面本地日期自动归零，昨天的字数不结转到今天。</li>
                </ul>
              </div>
            )}
          </div>
        </>
      )}

      {(state.snapshotPublication === "pending" || state.snapshotPublication === "unavailable" || state.snapshotPublication === "unknown") && (
        <div className="ndg-publication-status" data-publication={state.snapshotPublication} role="status">
          {state.snapshotPublication === "unavailable" ? <CircleAlert aria-hidden="true" /> : <Clock3 aria-hidden="true" />}
          <span>{state.snapshotPublication === "pending" ? "字数已在本地记录，待手机快照发布。" : state.snapshotPublication === "unavailable" ? "手机快照不可用，本地字数已保留。" : "手机快照状态待核对。"}</span>
        </div>
      )}
      {error && state && (
        <div className="ndg-error-banner" role="alert">
          <span>{error}</span>
          {onRetry && (
            <button type="button" className="btn sm ghost" onClick={onRetry}>
              重试
            </button>
          )}
        </div>
      )}
    </section>
  );
}

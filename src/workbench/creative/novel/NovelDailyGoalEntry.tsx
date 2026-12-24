import { useRef, useState } from "react";
import { CheckCircle2, Coffee, Target } from "lucide-react";
import { Popover } from "../../../components/ui";
import type { NovelDailyGoalState } from "../../../lib/bridge/novel";
import { formatDailyWords, getDailyGoalStatus, NovelDailyGoalCard } from "./NovelDailyGoalCard";
import "./novelDailyGoal.css";

export interface NovelDailyGoalEntryProps {
  state: NovelDailyGoalState | null;
  loading?: boolean;
  error?: string | null;
  onOpenSettings: () => void;
  onRetry?: () => void;
}

/**
 * 页脚里的每日目标入口：只占一个图标位（不占正文高度），
 * 点开浮层查看今日进度、来源拆分与计数口径，再由卡片齿轮进入设置弹窗。
 */
export function NovelDailyGoalEntry({
  state,
  loading = false,
  error = null,
  onOpenSettings,
  onRetry,
}: NovelDailyGoalEntryProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const status = getDailyGoalStatus(state);
  const total = state?.todayWords.total ?? 0;
  const target = state?.target && state.target > 0 ? state.target : 0;
  const words = formatDailyWords(total);
  const goal = formatDailyWords(target);

  const summary = status === "none"
    ? `今日写作目标：未设置${total > 0 ? `，今天已写 ${words} 字` : ""}`
    : status === "rest"
      ? `今日写作目标：今日休息，不计目标${total > 0 ? `，已写 ${words} 字` : ""}`
      : `今日写作目标：已写 ${words} 字，目标 ${goal} 字，${status === "done" ? "已达标" : "未达标"}`;
  const tip = loading && !state
    ? "正在读取今日写作目标…"
    : error && !state
      ? `今日目标读取失败：${error}`
      : `${summary}（点击查看）`;

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="novel-msx-daily-goal-entry"
        data-status={status}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={summary}
        data-tip={tip}
        onClick={() => setOpen((value) => !value)}
      >
        {status === "done"
          ? <CheckCircle2 size={12} aria-hidden="true" />
          : status === "rest"
            ? <Coffee size={12} aria-hidden="true" />
            : <Target size={12} aria-hidden="true" />}
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        side="top"
        alignment="end"
        offsetPx={8}
        widthMode="content"
        maxWidth={360}
        role="dialog"
        ariaLabel="今日写作目标"
        className="novel-msx-goal-pop"
        style={{ width: 360 }}
      >
        {error && !state ? (
          <section className="ndg-card ndg-goal-error-card" aria-label="今日写作目标">
            <div className="ndg-error-banner" role="alert">
              <span>{error}</span>
              {onRetry && (
                <button type="button" className="btn sm ghost" onClick={onRetry}>
                  重试
                </button>
              )}
            </div>
          </section>
        ) : (
          <NovelDailyGoalCard
            state={state}
            loading={loading}
            error={error}
            onOpenSettings={() => {
              setOpen(false);
              onOpenSettings();
            }}
            onRetry={onRetry}
          />
        )}
      </Popover>
    </>
  );
}
//! 桌面层右下「状态面板」：今日待办勾选、既有专注会话入口、系统状态、桌面便签入口。
//!
//! 面板只画在桌面层窗口内，不放文本输入；待办标题跳转复用工作台导航队列。
//! 收起（Esc / 点击面板外）由 `DesktopLayer` 统一处理。

import { Check, Circle, Play, Square, StickyNote } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import type { CabinAgendaTask, CabinMetrics } from "../lib/bridge/desktopLayer";
import type { FocusSessionController } from "./useFocusSession";
import { formatPercent, type TodayAgenda } from "./layerModel";

interface MeterRowProps {
  label: string;
  percent: number | null;
  detail?: string;
}

function MeterRow({ label, percent, detail }: MeterRowProps) {
  const width = percent == null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div className="dl-panel-meter">
      <div className="dl-panel-meter-head">
        <span>{label}</span>
        <b>{formatPercent(percent)}</b>
      </div>
      <div className="dl-panel-meter-track">
        <i style={{ width: `${width}%` }} />
      </div>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function usageText(used: number, total: number): string {
  if (!total) return "";
  const gb = (value: number) => (value / 1024 / 1024 / 1024).toFixed(1);
  return `${gb(used)} / ${gb(total)} GB`;
}

export interface StatusPanelProps {
  today: TodayAgenda;
  metrics: CabinMetrics | null;
  focus: FocusSessionController;
  onToggleTask: (task: CabinAgendaTask) => void;
  onOpenTask: (task: CabinAgendaTask) => void;
  onOpenNote: () => void;
  onFocusToggle: () => void;
}

export default function StatusPanel({
  today,
  metrics,
  focus,
  onToggleTask,
  onOpenTask,
  onOpenNote,
  onFocusToggle,
}: StatusPanelProps) {
  const t = useLocale().t;
  const active = Boolean(focus.snapshot?.active);

  return (
    <div
      className="dl-status-panel"
      data-testid="desktop-layer-status-panel"
      role="dialog"
      aria-label={t("desktopLayer.cabin.title")}
    >
      <div className="dl-panel-head">
        <button
          type="button"
          className="dl-panel-focus"
          data-testid="desktop-layer-panel-focus"
          disabled={focus.busy}
          onClick={onFocusToggle}
        >
          {active ? <Square size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
          <span>{active ? t("desktopLayer.cabin.focusEnd") : t("desktopLayer.cabin.focusStart")}</span>
        </button>
        <button
          type="button"
          className="dl-panel-note"
          data-testid="desktop-layer-panel-note"
          onClick={onOpenNote}
        >
          <StickyNote size={12} aria-hidden="true" />
          <span>{t("desktopLayer.panel.note")}</span>
        </button>
      </div>

      <section className="dl-panel-section">
        <header className="dl-panel-section-head">
          <h3>{t("desktopLayer.cabin.todayTodo")}</h3>
          <small>{t("desktopLayer.cabin.todoDone", { done: today.done, total: today.total })}</small>
        </header>
        {today.items.length === 0 ? (
          <p className="dl-panel-empty">{t("desktopLayer.cabin.todoEmpty")}</p>
        ) : (
          <div className="dl-panel-todos">
            {today.items.map((task) => {
              const done = task.status === "done" || task.status === "completed" || task.status === "cancelled";
              return (
                <div key={task.id} className={`dl-panel-todo${done ? " done" : ""}`}>
                  <button
                    type="button"
                    className="dl-panel-todo-check"
                    aria-label={task.title}
                    aria-pressed={done}
                    onClick={() => onToggleTask(task)}
                  >
                    {done ? <Check size={11} aria-hidden="true" /> : <Circle size={11} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="dl-panel-todo-title"
                    title={task.title}
                    onClick={() => onOpenTask(task)}
                  >
                    {task.title}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="dl-panel-section">
        <header className="dl-panel-section-head">
          <h3>{t("desktopLayer.cabin.sysStatus")}</h3>
        </header>
        <div className="dl-panel-meters">
          <MeterRow label={t("desktopLayer.cabin.cpu")} percent={metrics?.cpu_percent ?? null} />
          <MeterRow
            label={t("desktopLayer.cabin.memory")}
            percent={metrics?.memory_percent ?? null}
            detail={metrics ? usageText(metrics.memory_used_bytes, metrics.memory_total_bytes) : undefined}
          />
          <MeterRow
            label={metrics?.disk_label ?? t("desktopLayer.cabin.disk")}
            percent={metrics?.disk_percent ?? null}
            detail={metrics ? usageText(metrics.disk_used_bytes, metrics.disk_total_bytes) : undefined}
          />
        </div>
      </section>
    </div>
  );
}

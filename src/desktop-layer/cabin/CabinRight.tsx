//! 桌面舱右栏：时钟、既有专注会话入口、今日待办、系统状态与最近文件。

import { Check, Circle, Play, Square, StickyNote, Timer } from "lucide-react";
import type { useLocale } from "../../hooks/useLocale";
import type { CabinAgendaTask, CabinMetrics, DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { FocusSessionController } from "../useFocusSession";
import { formatRemaining, type ClockLabel } from "../layerModel";
import { isDoneStatus, todayTasks } from "./cabinModel";
import CabinFileIcon from "./CabinFileIcon";
import { desktopFileDisplayName } from "../desktopFileDisplayName";

interface Props {
  clock: ClockLabel;
  locale: string;
  focus: FocusSessionController;
  tasks: CabinAgendaTask[];
  metrics: CabinMetrics | null;
  recent: DesktopFileItem[];
  /** 便签摘要首行；空文本由入口占位文案兜底。 */
  noteSummary: string;
  t: ReturnType<typeof useLocale>["t"];
  onToggleFocus: () => void;
  onToggleTask: (task: CabinAgendaTask) => void;
  onOpenTask: (task: CabinAgendaTask) => void;
  onOpenPath: (path: string) => void;
  onOpenNote: () => void;
}

function usageText(used: number, total: number): string {
  if (!total) return "";
  const gb = (value: number) => (value / 1024 / 1024 / 1024).toFixed(1);
  return `${gb(used)} / ${gb(total)} GB`;
}

function modifiedText(ms: number, locale: string): string {
  if (!ms) return "";
  try {
    return new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).format(new Date(ms));
  } catch {
    return "";
  }
}

function MeterRow({ label, percent, detail }: { label: string; percent: number | null; detail?: string }) {
  return (
    <div className="dlc-meter">
      <div className="dlc-meter-head">
        <span>{label}</span>
        <b>{percent == null ? "—" : `${percent}%`}</b>
      </div>
      <div className="dlc-meter-track">
        <i style={{ width: `${percent == null ? 0 : Math.min(100, Math.max(0, percent))}%` }} />
      </div>
      {detail && <small>{detail}</small>}
    </div>
  );
}

export default function CabinRight({
  clock,
  locale,
  focus,
  tasks,
  metrics,
  recent,
  noteSummary,
  t,
  onToggleFocus,
  onToggleTask,
  onOpenTask,
  onOpenPath,
  onOpenNote,
}: Props) {
  const active = focus.snapshot?.active ?? null;
  const focusing = active?.kind === "focus";
  const today = todayTasks(tasks, new Date());
  const focusLabel = active
    ? `${formatRemaining(focus.remaining)} · ${focusing ? t("desktopLayer.cabin.focusing") : t("desktopLayer.cabin.breaking")}`
    : t("desktopLayer.cabin.focusing");

  return (
    <aside className="dlc-right" aria-label={t("desktopLayer.cabin.title")}>
      <button
        type="button"
        className="dlc-note-entry"
        data-testid="desktop-layer-cabin-note-entry"
        aria-label={t("desktopLayer.note.title")}
        onClick={onOpenNote}
      >
        <span className="dlc-note-entry-icon" aria-hidden="true">
          <StickyNote size={13} />
        </span>
        <span className="dlc-note-entry-text">
          <b>{t("desktopLayer.note.entryTitle")}</b>
          <small>{noteSummary || t("desktopLayer.note.entryPlaceholder")}</small>
        </span>
      </button>

      <section className="dlc-clock-card">
        <div className="dlc-clock-top">
          <div>
            <div className="dlc-clock-time">{clock.time}</div>
            <div className="dlc-clock-date">{clock.date}</div>
          </div>
          <button
            type="button"
            className={`dlc-focus-btn${active ? " on" : ""}`}
            data-testid="desktop-layer-cabin-focus-btn"
            disabled={focus.busy}
            onClick={onToggleFocus}
          >
            {active ? <Square size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            <span>{active ? focusLabel : `${t("desktopLayer.cabin.focusStart")} · ${focus.snapshot?.prefs.focus_minutes ?? 25}`}</span>
          </button>
        </div>
        {active && (
          <div className="dlc-focus-state" data-testid="desktop-layer-cabin-focus-state">
            <Timer size={13} aria-hidden="true" />
            <span>{active.task_title || focusLabel}</span>
          </div>
        )}
        {focus.error && <div className="dlc-inline-error">{t("desktopLayer.cabin.focusError")}</div>}
      </section>

      <section className="dlc-card">
        <header className="dlc-card-head">
          <h3>{t("desktopLayer.cabin.todayTodo")}</h3>
          <small>{t("desktopLayer.cabin.todoDone", { done: today.done, total: today.total })}</small>
        </header>
        {today.items.length === 0 ? (
          <p className="dlc-card-empty">{t("desktopLayer.cabin.todoEmpty")}</p>
        ) : (
          <div className="dlc-todos">
            {today.items.slice(0, 3).map((task) => {
              const done = isDoneStatus(task.status);
              return (
                <div key={task.id} className={`dlc-todo${done ? " done" : ""}`}>
                  <button
                    type="button"
                    className="dlc-todo-check"
                    aria-label={task.title}
                    aria-pressed={done}
                    onClick={() => onToggleTask(task)}
                  >
                    {done ? <Check size={11} aria-hidden="true" /> : <Circle size={11} aria-hidden="true" />}
                  </button>
                  <button type="button" className="dlc-todo-title" title={task.title} onClick={() => onOpenTask(task)}>
                    {task.title}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="dlc-card">
        <header className="dlc-card-head">
          <h3>{t("desktopLayer.cabin.sysStatus")}</h3>
        </header>
        <div className="dlc-meters">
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

      <section className="dlc-card">
        <header className="dlc-card-head">
          <h3>{t("desktopLayer.cabin.recent")}</h3>
        </header>
        {recent.length === 0 ? (
          <p className="dlc-card-empty">{t("desktopLayer.cabin.recentEmpty")}</p>
        ) : (
          <div className="dlc-recent-list">
            {recent.map((item) => (
              <button
                key={item.id}
                type="button"
                className="dlc-recent"
                title={item.path}
                onClick={() => onOpenPath(item.path)}
              >
                <CabinFileIcon item={item} />
                <span className="dlc-recent-name">{desktopFileDisplayName(item)}</span>
                <small>{modifiedText(item.modified_ms, locale)}</small>
              </button>
            ))}
          </div>
        )}
      </section>
    </aside>
  );
}
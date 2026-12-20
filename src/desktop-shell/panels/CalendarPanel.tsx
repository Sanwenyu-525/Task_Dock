//! 日历 / 专注 / 通知面板：月历 + Windows 本地系统日历（AppointmentStore）+ Task Dock 当月到期任务；
//! 通知中心合并 Windows 系统通知镜像与 Task Dock 未读通知；「全部清除」同时清系统通知并标记本地通知已读。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellAgenda,
  desktopShellClearNotifications,
  desktopShellClearSystemNotifications,
  desktopShellLocalCalendar,
  desktopShellNotificationCenter,
  type DesktopShellAgenda,
  type LocalCalendarEvent,
  type LocalCalendarResult,
  type NotificationCenter,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import {
  calendarMatrix,
  formatMonthTitle,
  formatRelativeTime,
  isoDate,
  localTimeOfIso,
  monthKey,
  tasksByLocalDate,
} from "../shellDataModel";

const FOCUS_TOTAL_SECONDS = 25 * 60;

function formatFocus(seconds: number): string {
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatEventTime(event: LocalCalendarEvent): string {
  if (event.all_day) return "全天";
  const start = event.start.slice(11, 16);
  const end = event.end.slice(11, 16);
  return end && end !== start ? `${start}–${end}` : start;
}

interface MergedNotification {
  key: string;
  source: "system" | "taskdock";
  title: string;
  body: string;
  created_at: string;
  appName?: string;
}

function mergeNotifications(center: NotificationCenter | null): MergedNotification[] {
  if (!center) return [];
  const system: MergedNotification[] = center.system.map((item) => ({
    key: `sys-${item.id}`,
    source: "system",
    title: item.title,
    body: item.body,
    created_at: item.created_at,
    appName: item.app_name,
  }));
  const taskdock: MergedNotification[] = center.taskdock.map((item) => ({
    key: `td-${item.id}`,
    source: "taskdock",
    title: item.title,
    body: item.body,
    created_at: item.created_at,
  }));
  return [...system, ...taskdock].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export default function CalendarPanel() {
  const nowRef = useRef(new Date());
  const todayIso = useMemo(() => isoDate(nowRef.current), []);
  const [viewYear, setViewYear] = useState(nowRef.current.getFullYear());
  const [viewMonth, setViewMonth] = useState(nowRef.current.getMonth());
  const [selectedDate, setSelectedDate] = useState(todayIso);
  const [agenda, setAgenda] = useState<DesktopShellAgenda | null>(null);
  const [localCalendar, setLocalCalendar] = useState<LocalCalendarResult | null>(null);
  const [notificationCenter, setNotificationCenter] = useState<NotificationCenter | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [focusRemaining, setFocusRemaining] = useState(FOCUS_TOTAL_SECONDS);
  const [focusRunning, setFocusRunning] = useState(false);

  const activeMonth = monthKey(viewYear, viewMonth);
  const loadAll = useCallback(async () => {
    try {
      const [nextAgenda, nextLocal, nextCenter] = await Promise.all([
        desktopShellAgenda(activeMonth),
        desktopShellLocalCalendar(activeMonth),
        desktopShellNotificationCenter(),
      ]);
      setAgenda(nextAgenda);
      setLocalCalendar(nextLocal);
      setNotificationCenter(nextCenter);
      setLoadError(null);
    } catch (cause) {
      setLoadError(String(cause));
    }
  }, [activeMonth]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!focusRunning) return;
    const timer = window.setInterval(() => {
      setFocusRemaining((prev) => {
        if (prev <= 1) {
          setFocusRunning(false);
          return FOCUS_TOTAL_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [focusRunning]);

  const cells = useMemo(() => calendarMatrix(viewYear, viewMonth, todayIso), [viewYear, viewMonth, todayIso]);
  const tasksByDate = useMemo(
    () => tasksByLocalDate(agenda?.month === activeMonth ? agenda.tasks : []),
    [agenda, activeMonth],
  );
  const localByDate = useMemo(() => {
    const map = new Map<string, LocalCalendarEvent[]>();
    const events = localCalendar?.month === activeMonth ? localCalendar.events : [];
    for (const event of events) {
      const date = event.start.slice(0, 10);
      if (!date) continue;
      const list = map.get(date);
      if (list) list.push(event);
      else map.set(date, [event]);
    }
    return map;
  }, [localCalendar, activeMonth]);
  const selectedTasks = tasksByDate.get(selectedDate) ?? [];
  const selectedLocal = localByDate.get(selectedDate) ?? [];

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };
  const goToday = () => {
    setViewYear(nowRef.current.getFullYear());
    setViewMonth(nowRef.current.getMonth());
    setSelectedDate(todayIso);
  };

  const clearNotifications = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await desktopShellClearNotifications();
      if (notificationCenter?.permission === "allowed") {
        await desktopShellClearSystemNotifications().catch(() => false);
      }
      await loadAll();
    } catch (cause) {
      setLoadError(String(cause));
    } finally {
      setClearing(false);
    }
  };

  const notifications = useMemo(() => mergeNotifications(notificationCenter), [notificationCenter]);
  const localState = localCalendar?.status ?? "unavailable";
  const localUnavailableText =
    localState === "denied"
      ? "未授权读取 Windows 本地日历（可在设置 → 桌面壳层 → 系统集成中授权）"
      : localCalendar?.message ?? "Windows 本地日历不可用（需要打包身份与授权）";

  return (
    <section className="ds-panel ds-cal-panel" role="dialog" aria-label="日历与通知">
      <div className="ds-cal-head">
        <span className="ds-cal-title">{formatMonthTitle(viewYear, viewMonth)}</span>
        <span className="ds-cal-nav">
          <button type="button" className="ds-cal-today-link" onClick={goToday}>今天</button>
          <button type="button" className="ds-cal-arrow" aria-label="上个月" onClick={() => shiftMonth(-1)}>
            <ShellIcon name="chevLeft" size={15} />
          </button>
          <button type="button" className="ds-cal-arrow" aria-label="下个月" onClick={() => shiftMonth(1)}>
            <ShellIcon name="chevRight" size={15} />
          </button>
        </span>
      </div>
      <div className="ds-cal-week">
        {["一", "二", "三", "四", "五", "六", "日"].map((label) => <span key={label}>{label}</span>)}
      </div>
      <div className="ds-cal-days">
        {cells.map((cell, index) => {
          if (!cell.date) {
            return <span key={`blank-${index}`} className="ds-cal-blank" />;
          }
          const hasTask = (tasksByDate.get(cell.date)?.length ?? 0) > 0;
          const hasLocal = (localByDate.get(cell.date)?.length ?? 0) > 0;
          const hasAny = hasTask || hasLocal;
          const isSelected = cell.date === selectedDate;
          return (
            <button
              key={cell.date}
              type="button"
              className={`ds-cal-day${cell.isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}${hasAny ? " has-task" : ""}`}
              aria-label={`${cell.date}${hasLocal ? " 有本地日程" : ""}${hasTask ? " 有到期任务" : ""}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedDate(cell.date ?? selectedDate)}
            >
              {cell.day}
              {hasAny ? <i className="ds-cal-dot" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      <div className="ds-focus-card">
        <span className="ds-focus-ic"><ShellIcon name="focus" size={17} /></span>
        <span className="ds-focus-info">
          <b>专注</b>
          <span>
            {formatFocus(focusRemaining)}
            {focusRunning ? " · 进行中" : focusRemaining === FOCUS_TOTAL_SECONDS ? " · 准备开始" : " · 已暂停"}
          </span>
        </span>
        <button
          type="button"
          className="ds-focus-btn"
          onClick={() => {
            if (focusRunning) setFocusRunning(false);
            else setFocusRunning(true);
          }}
        >
          {focusRunning ? "暂停" : focusRemaining === FOCUS_TOTAL_SECONDS ? "开始" : "继续"}
        </button>
        {!focusRunning && focusRemaining !== FOCUS_TOTAL_SECONDS ? (
          <button type="button" className="ds-focus-reset" aria-label="重置专注计时" onClick={() => setFocusRemaining(FOCUS_TOTAL_SECONDS)}>
            <ShellIcon name="restart" size={13} />
          </button>
        ) : null}
      </div>

      <div className="ds-agenda-block">
        <div className="ds-agenda-head">
          <span>{selectedDate === todayIso ? "今日日程" : `${selectedDate.slice(5).replace("-", "/")} 日程`}</span>
          <span>Windows 本地日历</span>
        </div>
        {selectedLocal.length > 0 ? (
          <div className="ds-agenda-list">
            {selectedLocal.map((event) => (
              <div key={event.id} className="ds-agenda-item">
                <i aria-hidden="true" />
                <span className="ds-agenda-time">{formatEventTime(event)}</span>
                <span className="ds-agenda-title" title={event.details || event.subject}>
                  {event.subject}
                  {event.location ? <small> · {event.location}</small> : null}
                </span>
              </div>
            ))}
          </div>
        ) : localState !== "allowed" ? (
          <div className="ds-panel-empty">{localUnavailableText}</div>
        ) : (
          <div className="ds-panel-empty">当日暂无本地日历日程</div>
        )}

        <div className="ds-agenda-head ds-agenda-subhead">
          <span>Task Dock 任务</span>
          <span>{selectedTasks.length > 0 ? `${selectedTasks.length} 项` : "到期任务"}</span>
        </div>
        {selectedTasks.length === 0 ? (
          <div className="ds-panel-empty">当日暂无到期任务</div>
        ) : (
          <div className="ds-agenda-list">
            {selectedTasks.map((task) => (
              <div key={task.id} className={`ds-agenda-item${task.status === "completed" ? " is-done" : ""}`}>
                <i aria-hidden="true" />
                <span className="ds-agenda-time">{localTimeOfIso(task.due_at)}</span>
                <span className="ds-agenda-title" title={task.title}>{task.title}</span>
                {task.category ? <small>{task.category}</small> : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ds-notif-block">
        <div className="ds-notif-head">
          <span>通知{notifications.length > 0 ? ` · ${notifications.length}` : ""}</span>
          <button type="button" disabled={clearing || notifications.length === 0} onClick={() => void clearNotifications()}>
            全部清除
          </button>
        </div>
        {notificationCenter?.permission !== "allowed" ? (
          <div className="ds-panel-note ds-notif-permission">
            {notificationCenter?.permission === "denied"
              ? "系统通知访问已被拒绝；仅显示 Task Dock 通知。"
              : "系统通知镜像需要打包身份与授权；当前仅显示 Task Dock 通知。"}
          </div>
        ) : null}
        {notifications.length === 0 ? (
          <div className="ds-panel-empty">暂无未读通知</div>
        ) : (
          <div className="ds-notif-list">
            {notifications.map((item) => (
              <div key={item.key} className="ds-notif-item">
                <span className="ds-notif-ic"><ShellIcon name="bell" size={14} /></span>
                <div className="ds-notif-text">
                  <b>
                    {item.title}
                    <small className="ds-notif-source">
                      {item.source === "system" ? `系统 · ${item.appName ?? "通知"}` : "Task Dock"}
                    </small>
                  </b>
                  {item.body ? <p>{item.body}</p> : null}
                  <time>{formatRelativeTime(item.created_at)}</time>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {loadError ? <div className="ds-panel-error" role="alert">{loadError}</div> : null}
    </section>
  );
}
//! 日历 / 专注 / 通知面板：月历 + Windows 本地系统日历（AppointmentStore）+ Task Dock 当月到期任务；
//! 通知中心合并 Windows 系统通知镜像与 Task Dock 未读通知；「全部清除」同时清系统通知并标记本地通知已读。
//! 专注卡直接使用 Rust 专注子系统的权威快照与命令；通知中心支持来自通知横幅的定位高亮。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  desktopShellAgenda,
  desktopShellClearNotifications,
  desktopShellClearSystemNotifications,
  desktopShellLocalCalendar,
  desktopShellNotificationCenter,
  desktopShellTakeNotificationFocus,
  onDesktopShellNotificationFocus,
  onDesktopShellNotificationsChanged,
  type DesktopShellAgenda,
  type LocalCalendarEvent,
  type LocalCalendarResult,
  type NotificationCenter,
} from "../../lib/bridge";
import {
  acquireFocusEvents,
  formatRemaining,
  remainingFromSnapshot,
  useFocusStore,
} from "../../store/useFocusStore";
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

const FOCUS_HIGHLIGHT_MS = 1400;

function formatEventTime(event: LocalCalendarEvent): string {
  if (event.all_day) return "全天";
  const start = event.start.slice(11, 16);
  const end = event.end.slice(11, 16);
  return end && end !== start ? `${start}–${end}` : start;
}

interface MergedNotification {
  key: string;
  source: "system" | "taskdock";
  kind: string;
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
    kind: "system",
    title: item.title,
    body: item.body,
    created_at: item.created_at,
    appName: item.app_name,
  }));
  const taskdock: MergedNotification[] = center.taskdock.map((item) => ({
    key: `td-${item.id}`,
    source: "taskdock",
    kind: item.kind,
    title: item.title,
    body: item.body,
    created_at: item.created_at,
  }));
  return [...system, ...taskdock].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function notificationSourceLabel(item: MergedNotification): string {
  if (item.source === "system") return `系统 · ${item.appName ?? "通知"}`;
  return item.kind === "focus" ? "Task Dock · 专注" : "Task Dock";
}

export default function CalendarPanel() {
  const panelRef = useRef<HTMLElement | null>(null);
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
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());

  const focusSnapshot = useFocusStore((state) => state.snapshot);
  const focusSnapshotAt = useFocusStore((state) => state.snapshotAt);
  const focusLoading = useFocusStore((state) => state.loading);
  const focusError = useFocusStore((state) => state.error);
  const focusBusyAction = useFocusStore((state) => state.busyAction);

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

  const refreshNotifications = useCallback(async () => {
    try {
      const nextCenter = await desktopShellNotificationCenter();
      setNotificationCenter(nextCenter);
    } catch (cause) {
      setLoadError(String(cause));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 真实专注：加载 Rust 快照并共享全局 focus 事件订阅；面板关闭后后端会话继续运行。
  useEffect(() => {
    let alive = true;
    let release: (() => void) | undefined;
    void useFocusStore.getState().load();
    void acquireFocusEvents().then((off) => {
      if (alive) release = off;
      else off();
    });
    return () => {
      alive = false;
      release?.();
    };
  }, []);

  const active = focusSnapshot?.active ?? null;
  const activeKind =
    active &&
    (active.state === "focusing" || active.state === "paused" || active.state === "break")
      ? active
      : null;
  const activeSessionId = activeKind?.id ?? null;
  const activeState = activeKind?.state ?? null;

  useEffect(() => {
    if (!activeSessionId) return;
    setClockNow(Date.now());
    const timer = window.setInterval(() => setClockNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [activeSessionId, activeState]);

  // 通知中心实时刷新 + 横幅「查看」定位高亮；挂载时消费一次待定位 key 兜底。
  useEffect(() => {
    let alive = true;
    let offs: UnlistenFn[] = [];
    const applyFocus = (key: string) => {
      setFocusKey(key);
      void refreshNotifications();
    };
    const register = async () => {
      const [offChanged, offFocus] = await Promise.all([
        onDesktopShellNotificationsChanged(() => {
          if (alive) void refreshNotifications();
        }),
        onDesktopShellNotificationFocus(({ key }) => {
          if (!alive) return;
          applyFocus(key);
          // 面板已挂载时走事件定位；顺手消费后端待定位 key，避免下次重新挂载时重复高亮。
          void desktopShellTakeNotificationFocus().catch(() => {});
        }),
      ]);
      if (alive) offs.push(offChanged, offFocus);
      else {
        offChanged();
        offFocus();
      }
      if (!alive) return;
      try {
        const pending = await desktopShellTakeNotificationFocus();
        if (alive && pending) applyFocus(pending);
      } catch {
        // 没有待定位通知或非壳层环境：安静忽略。
      }
    };
    void register().catch(() => {});
    return () => {
      alive = false;
      offs.forEach((off) => off());
      offs = [];
    };
  }, [refreshNotifications]);

  const notifications = useMemo(() => mergeNotifications(notificationCenter), [notificationCenter]);

  // 高亮 1.4 秒并在通知列表中就近滚动；通知尚未到达时短暂等待刷新后重试，找不到则安静结束。
  useEffect(() => {
    if (!focusKey) return;
    const node = panelRef.current?.querySelector<HTMLElement>(`[data-notif-id="${focusKey}"]`);
    if (!node) {
      const waitTimer = window.setTimeout(() => {
        setFocusKey((prev) => (prev === focusKey ? null : prev));
      }, FOCUS_HIGHLIGHT_MS);
      return () => window.clearTimeout(waitTimer);
    }
    node.scrollIntoView?.({ block: "nearest" });
    const timer = window.setTimeout(() => {
      setFocusKey((prev) => (prev === focusKey ? null : prev));
    }, FOCUS_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [focusKey, notifications]);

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

  // 专注卡展示投影：运行中按快照时刻计算剩余；暂停/空闲不递减。
  const isBreak = activeKind?.kind === "short_break" || activeKind?.kind === "long_break";
  const isFocusing = activeKind?.state === "focusing" || activeKind?.state === "break";
  const remainingMs = activeKind
    ? remainingFromSnapshot(activeKind, focusSnapshotAt, clockNow)
    : focusSnapshot
      ? focusSnapshot.prefs.focus_minutes * 60_000
      : null;
  const focusTitle = activeKind
    ? isBreak
      ? activeKind.kind === "long_break"
        ? "长休息"
        : "短休息"
      : "专注"
    : "专注";
  let focusStatus: string;
  if (activeKind) {
    const stateText = isFocusing ? (isBreak ? "休息中" : "进行中") : "已暂停";
    focusStatus = `${formatRemaining(remainingMs)} · ${stateText}`;
    if (!isBreak && activeKind.task_title) focusStatus += ` · ${activeKind.task_title}`;
  } else if (focusSnapshot) {
    focusStatus = `${formatRemaining(remainingMs)} · 准备开始`;
  } else {
    focusStatus = focusLoading ? "--:-- · 读取中" : "--:-- · 不可用";
  }
  const focusBusy = focusBusyAction !== null;
  const focusDisabled = focusBusy || (activeKind ? false : !focusSnapshot);
  let primaryLabel = "开始";
  let primaryAction = () => useFocusStore.getState().start(null);
  let secondaryLabel: string | null = null;
  let secondaryAction: (() => void) | null = null;
  if (activeKind) {
    if (activeKind.state === "paused") {
      primaryLabel = "继续";
      primaryAction = () => useFocusStore.getState().resume();
      secondaryLabel = "取消";
      secondaryAction = () => useFocusStore.getState().cancel();
    } else if (isBreak) {
      primaryLabel = "跳过休息";
      primaryAction = () => useFocusStore.getState().skipBreak();
    } else {
      primaryLabel = "暂停";
      primaryAction = () => useFocusStore.getState().pause();
      secondaryLabel = "结束";
      secondaryAction = () => useFocusStore.getState().finish();
    }
  }

  const localState = localCalendar?.status ?? "unavailable";
  const localUnavailableText =
    localState === "denied"
      ? "未授权读取 Windows 本地日历（可在设置 → 桌面壳层 → 系统集成中授权）"
      : localCalendar?.message ?? "Windows 本地日历不可用（需要打包身份与授权）";

  return (
    <section ref={panelRef} className="ds-panel ds-cal-panel" role="dialog" aria-label="日历与通知">
      <div className="ds-cal-head">
        <span className="ds-cal-title">{formatMonthTitle(viewYear, viewMonth)}</span>
        <span className="ds-cal-nav">
          <button type="button" className="ds-cal-arrow" aria-label="上个月" onClick={() => shiftMonth(-1)}>
            <ShellIcon name="chevLeft" size={18} />
          </button>
          <button type="button" className="ds-cal-today-link" onClick={goToday}>今天</button>
          <button type="button" className="ds-cal-arrow" aria-label="下个月" onClick={() => shiftMonth(1)}>
            <ShellIcon name="chevRight" size={18} />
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
          <b>{focusTitle}</b>
          <span data-tip={focusStatus}>{focusStatus}</span>
        </span>
        {secondaryLabel && secondaryAction ? (
          <button
            type="button"
            className="ds-focus-ghost"
            disabled={focusDisabled}
            onClick={secondaryAction}
          >
            {secondaryLabel}
          </button>
        ) : null}
        <button
          type="button"
          className="ds-focus-btn"
          disabled={focusDisabled}
          onClick={primaryAction}
        >
          {primaryLabel}
        </button>
      </div>
      {focusError ? <div className="ds-focus-error" role="alert">{focusError}</div> : null}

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
                <span className="ds-agenda-title" data-tip={event.details || event.subject}>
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
                <span className="ds-agenda-title" data-tip={task.title}>{task.title}</span>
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
              <div
                key={item.key}
                data-notif-id={item.key}
                className={`ds-notif-item${item.key === focusKey ? " is-new" : ""}`}
              >
                <span className="ds-notif-ic"><ShellIcon name="bell" size={14} /></span>
                <div className="ds-notif-text">
                  <b data-tip={item.title}>
                    {item.title}
                    <small className="ds-notif-source">{notificationSourceLabel(item)}</small>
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
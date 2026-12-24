//! 任务视图全屏窗口：展示当前桌面真实顶层窗口卡片（缩略图 + 图标 + 标题 + 应用名），
//! 点击切换并收起；悬停关闭单窗口；键盘方向键导航、Enter 激活、Esc 收起；空态/加载/失败重试齐全。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  desktopShellCloseTaskView,
  desktopShellTaskviewActivate,
  desktopShellTaskviewCloseWindow,
  desktopShellTaskviewWindows,
  desktopShellTaskviewDesktopAction,
  desktopShellTaskviewMoveWindowToNextDesktop,
  type DesktopShellTaskViewWindow,
  type DesktopShellVirtualDesktopAction,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import { arrowDirection, gridColumns, initialHighlightIndex, moveHighlight } from "./taskviewModel";
import { useFloatingTooltip, FloatingTooltip } from "./FloatingTooltip";
import { useShellTheme } from "./useShellTheme";

type Status = "loading" | "ready" | "error";

const CARD_WIDTH = 280;
const CARD_GAP = 16;

export default function TaskViewApp() {
  useShellTheme();
  const { t } = useLocale();
  const [status, setStatus] = useState<Status>("loading");
  const [windows, setWindows] = useState<DesktopShellTaskViewWindow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [busy, setBusy] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [moveBusyHwnd, setMoveBusyHwnd] = useState<number | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 窗口卡片标题截断时用主题化气泡显示完整窗口标题（替代原生 title）。
  const tooltip = useFloatingTooltip({ scopeRef: rootRef });

  const load = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const list = await desktopShellTaskviewWindows();
      setWindows(list);
      setHighlight(initialHighlightIndex(list));
      setStatus("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("desktopShell.taskViewLoadFailed"));
      setStatus("error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const closeTaskView = useCallback(async () => {
    try {
      await desktopShellCloseTaskView();
    } catch {
      // 关闭请求失败不遮挡桌面；可由 Dock 再次唤起。
    }
  }, []);

  const activate = useCallback(
    async (hwnd: number) => {
      if (busy) return;
      setBusy(true);
      try {
        await desktopShellTaskviewActivate(hwnd);
      } catch {
        // 激活失败保持任务视图打开，允许重试；不收起。
      } finally {
        setBusy(false);
        await closeTaskView().catch(() => undefined);
      }
    },
    [busy, closeTaskView],
  );

  const closeWindow = useCallback(
    async (hwnd: number) => {
      try {
        await desktopShellTaskviewCloseWindow(hwnd);
        await load();
      } catch {
        // 关闭失败保留当前列表，刷新重试即可。
      }
    },
    [load],
  );

  const moveToNextDesktop = useCallback(
    async (hwnd: number) => {
      if (moveBusyHwnd !== null) return;
      setMoveBusyHwnd(hwnd);
      setMoveError(null);
      try {
        await desktopShellTaskviewMoveWindowToNextDesktop(hwnd);
        await load();
      } catch (err) {
        setMoveError(err instanceof Error ? err.message : t("desktopShell.taskViewMoveToNextDesktopFailed"));
      } finally {
        setMoveBusyHwnd(null);
      }
    },
    [moveBusyHwnd, load, t],
  );

  const runDesktopAction = useCallback(
    async (action: DesktopShellVirtualDesktopAction) => {
      if (desktopBusy) return;
      setDesktopBusy(true);
      setDesktopError(null);
      try {
        // 成功后窗口由 Rust 收起并切到目标虚拟桌面；失败保留任务视图并提示。
        await desktopShellTaskviewDesktopAction(action);
      } catch (err) {
        setDesktopError(err instanceof Error ? err.message : t("desktopShell.taskViewDesktopActionFailed"));
      } finally {
        setDesktopBusy(false);
      }
    },
    [desktopBusy, t],
  );

  const columns = useMemo(
    () =>
      gridColumns(
        typeof window === "undefined" ? 1200 : window.innerWidth,
        CARD_WIDTH,
        CARD_GAP,
      ),
    [],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void closeTaskView();
        return;
      }
      // 桌面条按钮自行处理 Enter / 空格，不触发卡片激活。
      if (event.target instanceof Element && event.target.closest(".ds-tv-desktopbar")) return;
      if (status !== "ready") return;
      // 空桌面时 ← / → 仍可切换虚拟桌面（对齐原型 v17）；有窗口时方向键留给卡片网格导航。
      if (windows.length === 0) {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          void runDesktopAction(event.key === "ArrowLeft" ? "prev" : "next");
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const target = windows[highlight];
        if (target) void activate(target.hwnd);
        return;
      }
      const direction = arrowDirection(event.key);
      if (direction) {
        event.preventDefault();
        setHighlight((current) => moveHighlight(current, windows.length, columns, direction));
      }
    },
    [status, windows, highlight, columns, activate, closeTaskView, runDesktopAction],
  );

  // 挂到 window：焦点可能在卡片/body，全局键盘事件都能收到（Esc 收起、方向键导航、Enter 激活）。
  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onKeyDown]);

  const onBackdropMouseDown = (event: React.MouseEvent) => {
    if (event.target === event.currentTarget) void closeTaskView();
  };

  return (
    <div
      ref={rootRef}
      className="ds-tv-root"
      role="dialog"
      aria-modal="true"
      aria-label={t("desktopShell.taskView")}
      tabIndex={-1}
      onMouseDown={onBackdropMouseDown}
    >
      <header className="ds-tv-header">
        <h1>{t("desktopShell.taskView")}</h1>
        <span className="ds-tv-hint">{t("desktopShell.taskViewHint")}</span>
      </header>

      {moveError ? (
        <div className="ds-tv-move-error" role="alert" data-testid="taskview-move-error">
          {moveError}
        </div>
      ) : null}

      {status === "loading" && <div className="ds-tv-state">{t("desktopShell.taskViewLoading")}</div>}

      {status === "error" && (
        <div className="ds-tv-state ds-tv-state--error" role="alert">
          <span>{error ?? t("desktopShell.taskViewLoadFailed")}</span>
          <button type="button" className="ds-tv-retry" onClick={() => void load()}>
            {t("desktopShell.taskViewRetry")}
          </button>
        </div>
      )}

      {status === "ready" && windows.length === 0 && (
        <div className="ds-tv-state">{t("desktopShell.taskViewEmpty")}</div>
      )}

      {status === "ready" && windows.length > 0 && (
        <div className="ds-tv-grid" role="list">
          {windows.map((window, index) => {
            const targetId = `running:${window.exe_path ?? String(window.hwnd)}`;
            const isActive = index === highlight;
            return (
              <article
                key={window.hwnd}
                role="listitem"
                className={`ds-tv-card${isActive ? " is-active" : ""}`}
                aria-label={window.title}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => void activate(window.hwnd)}
              >
                <div className="ds-tv-thumb">
                  {window.thumbnail_data_url ? (
                    <img src={window.thumbnail_data_url} alt="" draggable={false} />
                  ) : (
                    <div className="ds-tv-thumb-placeholder">
                      <ShellAppIcon
                        targetId={targetId}
                        name={window.app_name}
                        size={30}
                        exePath={window.exe_path ?? undefined}
                      />
                    </div>
                  )}
                  {window.is_minimized && (
                    <span className="ds-tv-badge">{t("desktopShell.taskViewMinimized")}</span>
                  )}
                </div>
                <div className="ds-tv-meta">
                  <ShellAppIcon
                    targetId={targetId}
                    name={window.app_name}
                    size={22}
                    exePath={window.exe_path ?? undefined}
                  />
                  <div className="ds-tv-text">
                    <b data-tip={window.title}>{window.title}</b>
                    <span>{window.app_name}</span>
                  </div>
                </div>
                <div className="ds-tv-actions">
                  <button
                    type="button"
                    className="ds-tv-move"
                    data-testid={`taskview-move-next-${window.hwnd}`}
                    aria-label={t("desktopShell.taskViewMoveToNextDesktop")}
                    title={t("desktopShell.taskViewMoveToNextDesktopHint")}
                    disabled={moveBusyHwnd !== null}
                    onClick={(event) => {
                      event.stopPropagation();
                      void moveToNextDesktop(window.hwnd);
                    }}
                  >
                    <ShellIcon name="chevRight" size={12} />
                  </button>
                  <button
                    type="button"
                    className="ds-tv-close"
                    aria-label={t("desktopShell.taskViewCloseWindow")}
                    onClick={(event) => {
                      event.stopPropagation();
                      void closeWindow(window.hwnd);
                    }}
                  >
                    <ShellIcon name="close" size={12} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <footer
        className="ds-tv-desktopbar"
        role="toolbar"
        aria-label={t("desktopShell.taskViewDesktopBar")}
      >
        <button
          type="button"
          className="ds-tv-desktop-btn"
          data-testid="taskview-desktop-prev"
          disabled={desktopBusy}
          title={t("desktopShell.taskViewDesktopPrev")}
          aria-label={t("desktopShell.taskViewDesktopPrev")}
          onClick={() => void runDesktopAction("prev")}
        >
          <ShellIcon name="chevLeft" size={16} />
        </button>
        <button
          type="button"
          className="ds-tv-desktop-btn"
          data-testid="taskview-desktop-next"
          disabled={desktopBusy}
          title={t("desktopShell.taskViewDesktopNext")}
          aria-label={t("desktopShell.taskViewDesktopNext")}
          onClick={() => void runDesktopAction("next")}
        >
          <ShellIcon name="chevRight" size={16} />
        </button>
        <span className="ds-tv-desktop-sep" aria-hidden="true" />
        <button
          type="button"
          className="ds-tv-desktop-btn ds-tv-desktop-btn--text"
          data-testid="taskview-desktop-new"
          disabled={desktopBusy}
          title={t("desktopShell.taskViewDesktopNew")}
          onClick={() => void runDesktopAction("new")}
        >
          <ShellIcon name="plus" size={15} />
          <span>{t("desktopShell.taskViewDesktopNew")}</span>
        </button>
        <button
          type="button"
          className="ds-tv-desktop-btn ds-tv-desktop-btn--text ds-tv-desktop-btn--danger"
          data-testid="taskview-desktop-close"
          disabled={desktopBusy}
          title={t("desktopShell.taskViewDesktopCloseHint")}
          onClick={() => void runDesktopAction("close_current")}
        >
          <ShellIcon name="close" size={14} />
          <span>{t("desktopShell.taskViewDesktopClose")}</span>
        </button>
        {desktopError ? (
          <span className="ds-tv-desktop-error" role="alert">
            {desktopError}
          </span>
        ) : null}
      </footer>
      <FloatingTooltip state={tooltip} />
    </div>
  );
}

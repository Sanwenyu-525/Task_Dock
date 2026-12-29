//! 任务视图全屏窗口：展示当前桌面真实顶层窗口卡片（缩略图 + 图标 + 标题 + 应用名），
//! 点击切换并收起；悬停关闭单窗口；键盘方向键导航、Enter 激活、Esc 收起；空态/加载/失败重试齐全。

import { useCallback, useEffect, useRef, useState } from "react";

import {
  desktopShellCloseTaskView,
  desktopShellTaskviewActivate,
  desktopShellTaskviewCloseWindow,
  desktopShellTaskviewWindows,
  onDesktopShellTaskviewOpened,
  desktopShellTaskviewDesktopAction,
  desktopShellTaskviewMoveWindowToNextDesktop,
  type DesktopShellTaskViewWindow,
  type DesktopShellVirtualDesktopAction,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";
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
  const [actionError, setActionError] = useState<string | null>(null);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [moveBusyHwnd, setMoveBusyHwnd] = useState<number | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const loadEpochRef = useRef(0);
  const viewEpochRef = useRef(0);
  const closeRequestRef = useRef(0);
  // 窗口卡片标题截断时用主题化气泡显示完整窗口标题（替代原生 title）。
  const tooltip = useFloatingTooltip({ scopeRef: rootRef });

  const load = useCallback(async () => {
    const epoch = ++loadEpochRef.current;
    setStatus("loading");
    setError(null);
    try {
      const list = await desktopShellTaskviewWindows();
      if (loadEpochRef.current !== epoch) return;
      setWindows(list);
      setHighlight(initialHighlightIndex(list));
      setStatus("ready");
    } catch (err) {
      if (loadEpochRef.current !== epoch) return;
      setError(err instanceof Error ? err.message : t("desktopShell.taskViewLoadFailed"));
      setStatus("error");
    }
  }, [t]);

  // Native window 使用 hide 而非卸载：每次真正打开都重新读当前系统窗口，
  // 首次展示若打开事件早于 WebView 初始化，则订阅后首次读取作为兜底。
  useEffect(() => {
    let alive = true;
    let received = false;
    let unlisten: UnlistenFn | undefined;
    const refresh = () => {
      if (!alive) return;
      received = true;
      viewEpochRef.current++;
      setBusy(false);
      setDesktopBusy(false);
      setMoveBusyHwnd(null);
      setActionError(null);
      setDesktopError(null);
      setMoveError(null);
      void load();
    };
    void onDesktopShellTaskviewOpened(refresh).then((fn) => {
      if (!alive) {
        fn();
        return;
      }
      unlisten = fn;
      if (!received) refresh();
    }).catch(() => {
      if (!received) refresh();
    });
    return () => {
      alive = false;
      loadEpochRef.current++;
      viewEpochRef.current++;
      unlisten?.();
    };
  }, [load]);

  const closeTaskView = useCallback(async () => {
    const epoch = viewEpochRef.current;
    const request = ++closeRequestRef.current;
    setActionError(null);
    try {
      await desktopShellCloseTaskView();
    } catch (err) {
      // 原生 hide 失败时仍保留当前全屏视图，必须让用户知道可重试；
      // 较早的关闭或已重开的窗口不能被迟到失败覆盖。
      if (viewEpochRef.current !== epoch || closeRequestRef.current !== request) return;
      setActionError(err instanceof Error ? err.message : t("desktopShell.taskViewHideFailed"));
    }
  }, [t]);

  const activate = useCallback(
    async (hwnd: number) => {
      if (busy) return;
      const epoch = viewEpochRef.current;
      setBusy(true);
      setActionError(null);
      try {
        // 后端只在激活成功后收起其窗口；不补发 close，以免迟到的回包关闭下一次打开的视图。
        await desktopShellTaskviewActivate(hwnd);
      } catch (err) {
        if (viewEpochRef.current !== epoch) return;
        setActionError(err instanceof Error ? err.message : t("desktopShell.taskViewActivateFailed"));
      } finally {
        if (viewEpochRef.current === epoch) setBusy(false);
      }
    },
    [busy, t],
  );

  const closeWindow = useCallback(
    async (hwnd: number) => {
      const epoch = viewEpochRef.current;
      setActionError(null);
      try {
        await desktopShellTaskviewCloseWindow(hwnd);
        if (viewEpochRef.current === epoch) await load();
      } catch (err) {
        // 关闭失败保留当前列表并给出反馈，不伪装列表已经刷新成功。
        if (viewEpochRef.current !== epoch) return;
        setActionError(err instanceof Error ? err.message : t("desktopShell.taskViewCloseWindowFailed"));
      }
    },
    [load, t],
  );

  const moveToNextDesktop = useCallback(
    async (hwnd: number) => {
      if (moveBusyHwnd !== null) return;
      const epoch = viewEpochRef.current;
      setMoveBusyHwnd(hwnd);
      setMoveError(null);
      try {
        await desktopShellTaskviewMoveWindowToNextDesktop(hwnd);
        if (viewEpochRef.current === epoch) await load();
      } catch (err) {
        if (viewEpochRef.current !== epoch) return;
        setMoveError(err instanceof Error ? err.message : t("desktopShell.taskViewMoveToNextDesktopFailed"));
      } finally {
        if (viewEpochRef.current === epoch) setMoveBusyHwnd(null);
      }
    },
    [moveBusyHwnd, load, t],
  );

  const runDesktopAction = useCallback(
    async (action: DesktopShellVirtualDesktopAction) => {
      if (desktopBusy) return;
      const epoch = viewEpochRef.current;
      setDesktopBusy(true);
      setDesktopError(null);
      try {
        // 成功后窗口由 Rust 收起并切到目标虚拟桌面；失败保留任务视图并提示。
        await desktopShellTaskviewDesktopAction(action);
      } catch (err) {
        if (viewEpochRef.current !== epoch) return;
        setDesktopError(err instanceof Error ? err.message : t("desktopShell.taskViewDesktopActionFailed"));
      } finally {
        if (viewEpochRef.current === epoch) setDesktopBusy(false);
      }
    },
    [desktopBusy, t],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void closeTaskView();
        return;
      }
      // 桌面条及卡片操作按钮自行处理 Enter / 空格，不触发卡片激活。
      if (event.target instanceof Element && event.target.closest("button, .ds-tv-desktopbar")) return;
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
        // 以实际 CSS 网格列数为准，窄窗或显示器布局变化后方向键仍按视觉行列导航。
        const grid = gridRef.current;
        const tracks = grid ? getComputedStyle(grid).gridTemplateColumns.trim() : "";
        const columns = /^(?:\d+(?:\.\d+)?px\s*)+$/.test(tracks)
          ? tracks.split(/\s+/).length
          : gridColumns(window.innerWidth, CARD_WIDTH, CARD_GAP);
        const next = moveHighlight(highlight, windows.length, columns, direction);
        setHighlight(next);
        grid?.children[next]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }
    },
    [status, windows, highlight, activate, closeTaskView, runDesktopAction],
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

      {actionError ? (
        <div className="ds-tv-move-error" role="alert">
          {actionError}
        </div>
      ) : null}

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
        <div className="ds-tv-grid" role="list" ref={gridRef}>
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

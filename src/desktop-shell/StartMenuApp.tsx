//! 开始菜单窗口（`desktop-shell-menu`）：D 双栏工作台 —— 620px 玻璃面板，
//! 顶部搜索框；默认视图左「已固定」4 列网格 + 右「最近使用」与提示卡；
//! 输入关键词切换全宽结果列表（应用 + Task Dock 全局搜索内容），支持 ↑↓ 选择、Enter 打开、Esc 收起。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellAppAction,
  desktopShellMetrics,
  desktopShellSetMenuHeight,
  desktopShellSystemAction,
  onDesktopShellMenuVisibility,
  type DesktopShellApp,
  type DesktopShellAppAction,
  type DesktopShellSystemAction,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import AllAppsView from "./AllAppsView";
import InstalledAppsNotice from "./InstalledAppsNotice";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import StartMenuContextMenu, { hasCompleteNativePinSnapshot, nativePinIntent, type NativePinPhase } from "./StartMenuContextMenu";
import StartMenuFooter from "./StartMenuFooter";
import StartMenuHistory from "./StartMenuHistory";
import StartMenuSearchResults from "./StartMenuSearchResults";
import {
  applyPinnedOrder,
  filterApps,
  formatRecentTime,
  mergeInstalledApps,
  normalizeQuery,
  pickMenuPinned,
  sortAppsAlphabetically,
} from "./shellModel";
import { useStartMenuPinDrag } from "./useStartMenuPinDrag";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useInstalledApps } from "./useInstalledApps";
import { useStartMenuLaunchers } from "./useStartMenuLaunchers";
import { useStartMenuSearch } from "./useStartMenuSearch";
import { useShellData } from "./useShellData";
import { usePinnedOrder } from "./usePinnedOrder";
import { pinOrderEmptyMessage, pinOrderHint } from "./pinOrderHints";
import { useShellTheme } from "./useShellTheme";
import { useStartMenuHistory } from "./useStartMenuHistory";
import { useSearchResultSelection } from "./useSearchResultSelection";
import { buildStartMenuSearchRows, resolveSearchFilter, SEARCH_FILTER_ALL } from "./startMenuSearchModel";
import { newerPanelTransition, panelTransitionSeq, type PanelSessionGuard } from "./panelSession";
import { usePanelActionGuard } from "./usePanelActionGuard";

interface StartMenuAppProps {
  /** 浮层每次打开都会重新挂载：挂载时直接把焦点放到搜索框。 */
  focusSearchOnMount?: boolean;
  session?: PanelSessionGuard;
}


export default function StartMenuApp({ focusSearchOnMount = true, session }: StartMenuAppProps = {}) {
  const { t, locale } = useLocale();
  const { data, loading, error, refresh, refreshSnapshot } = useShellData();
  const {
    apps: installedApps,
    loading: installedLoading,
    error: installedError,
    refresh: refreshInstalled,
  } = useInstalledApps();
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>(SEARCH_FILTER_ALL);
  const [view, setView] = useState<"home" | "all">("home");
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const actions = usePanelActionGuard(session, setBusyId);
  const [pinPhase, setPinPhase] = useState<NativePinPhase>("idle");
  const pinPhaseRef = useRef<NativePinPhase>("idle");
  const nativePinOperation = useRef<symbol | null>(null);
  const updatePinPhase = useCallback((phase: NativePinPhase) => {
    pinPhaseRef.current = phase;
    setPinPhase(phase);
  }, []);
  const resetNativePinOperation = useCallback(() => {
    nativePinOperation.current = null;
    updatePinPhase("idle");
  }, [updatePinPhase]);
  // 同一面板同步占位；新会话/旧回执不能覆盖当前确认状态。
  const beginNativePinOperation = useCallback((phase: "pending" | "refreshing") => {
    if (!actions.isCurrent() || nativePinOperation.current
      || pinPhaseRef.current !== (phase === "pending" ? "idle" : "unconfirmed")) return null;
    const operation = Symbol();
    nativePinOperation.current = operation;
    updatePinPhase(phase);
    return {
      isCurrent: () => nativePinOperation.current === operation && actions.isCurrent() && (session?.isCurrent() ?? true),
      finish: () => {
        if (nativePinOperation.current === operation) nativePinOperation.current = null;
      },
    };
  }, [actions, session, updatePinPhase]);
  const [userName, setUserName] = useState("本地账户");
  const [powerOpen, setPowerOpen] = useState(false);
  const pinOrder = usePinnedOrder("start", data, refresh, !error);
  const pinnedOrder = pinOrder.order;
  const orderHint = pinOrderHint(data, "start", pinOrder.enabled, !error && !pinOrder.readFailed);
  const [contextMenu, setContextMenu] = useState<{
    app: DesktopShellApp;
    x: number;
    y: number;
    anchorTop: number;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pinnedGridRef = useRef<HTMLDivElement | null>(null);
  const {
    history: searchHistory, reading: historyReading, readFailed: historyReadFailed, recordFailed: historyRecordFailed,
    clearing: historyClearing, clearFailed: historyClearFailed, record: recordSearch, clear: clearSearchHistory,
    retryRead: retryHistoryRead, retryRecord: retryHistoryRecord,
  } = useStartMenuHistory();
  useShellTheme();

  // 账户区显示真实 Windows 用户名；读取失败保留「本地账户」。
  useEffect(() => {
    let alive = true;
    void desktopShellMetrics()
      .then((metrics) => {
        if (alive && metrics.user_name) setUserName(metrics.user_name);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // 浮层按面板重新挂载：打开时聚焦搜索框（旧版由事件驱动，仅在同窗口常驻时生效）。
  useEffect(() => {
    if (!focusSearchOnMount) return;
    const focus = () => {
      const input = inputRef.current;
      if (!input) return;
      // 用户已在 60ms 兜底定时器前聚焦并开始输入时不重复全选，避免吞掉首字符。
      if (document.activeElement === input) return;
      input.focus({ preventScroll: true });
      input.select();
    };
    const raf = requestAnimationFrame(focus);
    const timer = setTimeout(focus, 60);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [focusSearchOnMount]);

  const normalized = normalizeQuery(query);
  const rawQuery = query.trim();
  const searching = rawQuery.length > 0;
  const allApps = useMemo(
    () => mergeInstalledApps(data?.all ?? [], installedApps),
    [data, installedApps],
  );
  const results = useMemo(
    () => (searching ? filterApps(allApps, normalized) : []),
    [allApps, searching, normalized],
  );
  const {
    groups: contentGroups,
    loading: contentLoading,
    error: contentError,
    retry: retryContentSearch,
  } = useStartMenuSearch(rawQuery, searching);
  const activeFilter = resolveSearchFilter(contentGroups, categoryFilter);
  const searchRows = useMemo(
    () => buildStartMenuSearchRows(results, contentGroups, activeFilter),
    [results, contentGroups, activeFilter],
  );
  const rowIndexByKey = useMemo(
    () => new Map(searchRows.map((row, index) => [row.key, index])),
    [searchRows],
  );
  const sortedAllApps = useMemo(() => sortAppsAlphabetically(allApps), [allApps]);
  const { selectedIndex, resetSelection, selectIndex, moveSelected } = useSearchResultSelection(searchRows);
  const basePinned = useMemo(() => (data ? pickMenuPinned(data.pinned) : []), [data]);
  const pinned = useMemo(
    () => applyPinnedOrder(basePinned, pinnedOrder),
    [basePinned, pinnedOrder],
  );
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const pinDrag = useStartMenuPinDrag({
    gridRef: pinnedGridRef,
    onReorder: pinOrder.submit,
    disabled: !pinOrder.enabled,
    scope: pinOrder.scope,
    onDragStart: closeContextMenu,
  });
  const cancelPinDrag = pinDrag.cancel;
  const consumePinClick = pinDrag.consumeClick;
  const recent = data?.recent ?? [];
  const hasApps = allApps.length > 0;
  const searchListRef = useRef<HTMLDivElement | null>(null);

  const close = actions.closeManual;
  const managedByFlyout = session !== undefined;

  // 菜单可见性事件：打开时重置并聚焦搜索框；收起时清空查询。
  useEffect(() => {
    // 正式共享浮层以 panel token 重挂，旧 visibility 事件不能重置新会话。
    if (managedByFlyout) return;
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    let focusRaf = 0;
    let transition: string | null = null;
    void onDesktopShellMenuVisibility((payload) => {
      if (!alive) return;
      const incoming = panelTransitionSeq(payload.transitionSeq);
      if (!newerPanelTransition(transition, incoming)) return;
      transition = incoming;
      actions.invalidate();
      resetNativePinOperation();
      if (focusTimer) clearTimeout(focusTimer);
      cancelAnimationFrame(focusRaf);
      if (payload.open) {
        setQuery("");
        setCategoryFilter(SEARCH_FILTER_ALL);
        setView("home");
        resetSelection();
        setLaunchError(null);
        setPowerOpen(false);
        setContextMenu(null);
        cancelPinDrag();
        // 每次打开菜单重新读取 Windows 任务栏固定项与已安装应用索引，避免列表滞后。
        void refresh();
        void refreshInstalled();
        const focus = () => {
          const input = inputRef.current;
          if (!input) return;
          input.focus({ preventScroll: true });
          input.select();
        };
        focusRaf = requestAnimationFrame(focus);
        focusTimer = setTimeout(focus, 60);
      } else {
        setQuery("");
        setCategoryFilter(SEARCH_FILTER_ALL);
        setView("home");
        resetSelection();
        setLaunchError(null);
        setPowerOpen(false);
        setContextMenu(null);
        cancelPinDrag();
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      if (focusTimer) clearTimeout(focusTimer);
      cancelAnimationFrame(focusRaf);
      unlisten?.();
    };
  }, [refresh, refreshInstalled, resetSelection, cancelPinDrag, managedByFlyout, actions, resetNativePinOperation]);

  // 上报期望内容高度，交给原生窗口既有 470 DIP 上限裁剪。
  // 主页在当前 WebView 内限高滚动，不能把初始较小的视口高度当作自然高度上报。
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let raf = 0;
    let last = 0;
    const report = () => {
      let height = el.getBoundingClientRect().height;
      const body = el.querySelector<HTMLElement>(".ds-body");
      if (body) {
        const left = body.querySelector<HTMLElement>(".ds-left");
        const grid = left?.querySelector<HTMLElement>(".ds-grid");
        const right = body.querySelector<HTMLElement>(".ds-right");
        // 保留固定网格已有 max-height；只补足被当前小视口压缩的部分。
        const gridMax = grid ? parseFloat(getComputedStyle(grid).maxHeight) : 0;
        const gridExtra = grid ? Math.max(0, Math.min(grid.scrollHeight, Number.isFinite(gridMax) ? gridMax : grid.scrollHeight) - grid.clientHeight) : 0;
        const leftExtra = left ? Math.max(0, left.scrollHeight - left.clientHeight) + gridExtra : 0;
        const rightExtra = right ? Math.max(0, right.scrollHeight - right.clientHeight) : 0;
        height += Math.max(leftExtra, rightExtra);
      }
      height = Math.ceil(height);
      if (height <= 0 || Math.abs(height - last) < 0.5) return;
      last = height;
      void desktopShellSetMenuHeight(height).catch(() => {});
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(report);
    });
    observer.observe(el);
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [data, searching, searchRows.length, contentLoading, contentError, launchError, view, allApps.length, installedLoading, installedError, pinnedOrder, pinned.length, searchHistory, historyClearFailed, historyReadFailed, historyRecordFailed, pinOrder.failed, pinOrder.enabled, locale]);

  // 键盘移动到可视区外时把当前结果行滚入滚动容器（jsdom 无 scrollIntoView 时安全跳过）。
  useEffect(() => {
    if (!searching || selectedIndex < 0) return;
    const row = searchListRef.current?.querySelector<HTMLElement>(`[data-search-index="${selectedIndex}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [searching, selectedIndex, searchRows.length]);

  const { launch, openContentResult, activateRow } = useStartMenuLaunchers({
    actions,
    setLaunchError,
    keyword: rawQuery,
    t,
    onSearchUsed: recordSearch,
  });

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (searchRows.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      moveSelected(delta);
    } else if (event.key === "Enter") {
      if (selectedIndex < 0) return;
      event.preventDefault();
      activateRow(searchRows[selectedIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  // 窗口级 Esc：电源菜单打开时先收起电源菜单，再按一次才收起开始菜单；WebView 失焦兜底收起。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (powerOpen) {
          setPowerOpen(false);
          return;
        }
        close();
      }
    };
    const onBlur = () => close();
    window.addEventListener("keydown", onKeyDown);
    if (!managedByFlyout) window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (!managedByFlyout) window.removeEventListener("blur", onBlur);
    };
  }, [close, powerOpen, contextMenu, managedByFlyout]);

  const runPower = useCallback(
    (action: DesktopShellSystemAction) => {
      setPowerOpen(false);
      void desktopShellSystemAction(action).catch((cause) => {
        setLaunchError(`系统操作失败：${String(cause)}`);
      });
    },
    [],
  );

  // 只读回读本次真正被接纳的完整快照才解除未确认锁，绝不自动重发系统动作。
  const verifyNativePinState = useCallback(async (isCurrent: () => boolean) => {
    const confirmed = await refreshSnapshot();
    if (isCurrent()) updatePinPhase(hasCompleteNativePinSnapshot(confirmed) ? "idle" : "unconfirmed");
  }, [refreshSnapshot, updatePinPhase]);

  const retryNativePinRead = useCallback(async () => {
    const operation = beginNativePinOperation("refreshing");
    if (!operation) return;
    try {
      await verifyNativePinState(operation.isCurrent);
    } finally {
      operation.finish();
    }
  }, [beginNativePinOperation, verifyNativePinState]);

  const runAppAction = useCallback(
    async (action: DesktopShellAppAction) => {
      const app = contextMenu?.app;
      if (!app) return;
      if (action === "pin_taskbar" || action === "unpin_taskbar") {
        // 菜单打开后的来源降级/当前读取失败或身份改变均不允许旧的菜单意图提交。
        if (nativePinIntent(data, app.target_id, !error && !pinOrder.readFailed) !== action) return;
        const operation = beginNativePinOperation("pending");
        if (!operation) return;
        setContextMenu(null);
        setLaunchError(null);
        try {
          const confirmed = await desktopShellAppAction(app.target_id, action);
          if (!operation.isCurrent()) return;
          if (confirmed !== true) {
            updatePinPhase("unconfirmed");
            return;
          }
          await verifyNativePinState(operation.isCurrent);
          if (operation.isCurrent()) void refreshInstalled();
        } catch {
          if (operation.isCurrent()) updatePinPhase("unconfirmed");
        } finally {
          operation.finish();
        }
        return;
      }
      // 非固定操作保留原有行为及系统二次确认。
      setContextMenu(null);
      setLaunchError(null);
      try {
        const done = await desktopShellAppAction(app.target_id, action);
        if (done && actions.isCurrent()) {
          void refresh();
          void refreshInstalled();
        }
      } catch (cause) {
        if (actions.isCurrent()) setLaunchError(`应用操作失败：${String(cause)}`);
      }
    },
    [actions, contextMenu, data, error, pinOrder.readFailed, refresh, refreshInstalled, beginNativePinOperation, verifyNativePinState, updatePinPhase],
  );

  const openTileContextMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, app: DesktopShellApp) => {
      event.preventDefault();
      cancelPinDrag();
      setPowerOpen(false);
      const rect = event.currentTarget.getBoundingClientRect();
      setContextMenu({ app, x: event.clientX, y: event.clientY, anchorTop: rect.top });
    },
    [cancelPinDrag],
  );

  // 点击透明内边距（窗口空白）收起；点击面板内部不处理。
  const onWindowPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.target === rootRef.current) close();
  };

  const resultCount = searchRows.length;
  const liveText = searching
    ? t("desktopShell.resultCount", { count: resultCount })
    : t("desktopShell.totalApps", { count: allApps.length });

  return (
    <div className="ds-menu-window" ref={rootRef} onPointerDown={onWindowPointerDown}>
      <div
        className="ds-menu"
        role="dialog"
        aria-label={t("desktopShell.startMenu")}
        onPointerDown={(event) => {
          // 点击菜单内其他区域（非电源按钮/菜单）收起电源菜单。
          const target = event.target as HTMLElement | null;
          if (powerOpen && !target?.closest(".ds-power-menu") && !target?.closest(".ds-power-btn")) {
            setPowerOpen(false);
          }
        }}
      >
        <label className="ds-search">
          <ShellIcon name="search" size={16} />
          <input
            ref={inputRef}
            className="ds-search-input"
            type="text"
            value={query}
            placeholder={t("desktopShell.searchPlaceholder")}
            aria-label={t("desktopShell.searchPlaceholder")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setCategoryFilter(SEARCH_FILTER_ALL);
              resetSelection();
              setLaunchError(null);
              setContextMenu(null);
            }}
            onKeyDown={onInputKeyDown}
          />
        </label>

        {launchError ? (
          <div className="ds-error" role="alert">
            <span>{launchError}</span>
            <button type="button" aria-label={t("desktopShell.back")} onClick={() => setLaunchError(null)}>
              ×
            </button>
          </div>
        ) : null}

        {pinPhase === "pending" ? (
          <div className="ds-pin-order-hint ds-native-pin-notice" role="status">
            {t("desktopShell.nativePinPending")}
          </div>
        ) : pinPhase === "unconfirmed" || pinPhase === "refreshing" ? (
          <div className="ds-search-error ds-native-pin-notice" role="alert">
            <span>{t(pinPhase === "refreshing" ? "desktopShell.nativePinPending" : "desktopShell.nativePinUnconfirmed")}</span>
            <button type="button" className="ds-link" disabled={pinPhase === "refreshing"} onClick={() => void retryNativePinRead()}>
              {t("desktopShell.nativePinRefresh")}
            </button>
          </div>
        ) : null}

        {pinOrder.failed ? (
          <div className="ds-error" role="alert">
            <span>{t("desktopShell.pinOrderSaveFailed")}</span>
            <button type="button" aria-label={t("desktopShell.back")} onClick={pinOrder.dismissError}>×</button>
          </div>
        ) : null}

        {error ? (
          <div className="ds-empty">
            <span>{error}</span>
            <button type="button" className="ds-link" onClick={() => void refresh()}>
              {t("desktopShell.retry")}
            </button>
          </div>
        ) : loading && !data ? (
          <div className="ds-empty">{t("desktopShell.loading")}</div>
        ) : searching ? (
          <StartMenuSearchResults
            results={results}
            contentGroups={contentGroups}
            activeFilter={activeFilter}
            rowIndexByKey={rowIndexByKey}
            selectedIndex={selectedIndex}
            busyId={busyId}
            contentLoading={contentLoading}
            contentError={contentError}
            installedLoading={installedLoading}
            installedError={installedError}
            onRetryInstalled={() => void refreshInstalled()}
            listRef={searchListRef}
            onSelect={selectIndex}
            onFilterChange={(nextFilter) => {
              setCategoryFilter(nextFilter);
              resetSelection();
              setLaunchError(null);
              // 点击筛选标签后把焦点还给搜索框，保证 ↑↓ / Enter 继续作用于结果行。
              inputRef.current?.focus({ preventScroll: true });
            }}
            onLaunchApp={(app) => void launch(app)}
            onOpenContent={(item) => void openContentResult(item)}
            onRetryContent={retryContentSearch}
            t={t}
          />
        ) : view === "all" ? (
          <AllAppsView
            apps={sortedAllApps}
            loading={installedLoading}
            error={installedError}
            onRetryInstalled={() => void refreshInstalled()}
            busyId={busyId}
            onBack={() => {
              setView("home");
              inputRef.current?.focus({ preventScroll: true });
            }}
            onLaunch={(app) => void launch(app)}
            onAppContextMenu={openTileContextMenu}
          />
        ) : !hasApps ? (
          installedLoading || installedError ? (
            <InstalledAppsNotice loading={installedLoading} error={installedError} onRetry={() => void refreshInstalled()} showLoading />
          ) : (
            <div className="ds-empty">
              <strong>{t("desktopShell.emptyTitle")}</strong>
              <span>{t("desktopShell.emptyDesc")}</span>
              {data ? <span>{t(pinOrderEmptyMessage(data, "start", !error && !pinOrder.readFailed))}</span> : null}
              {orderHint ? <span>{t(orderHint)}</span> : null}
            </div>
          )
        ) : (
          <div className="ds-body">
            <div className="ds-left">
              <div className="ds-sec">
                <span>{t("desktopShell.pinned")}</span>
                <span>{pinned.length}</span>
              </div>
              {orderHint ? (
                <div className="ds-pin-order-hint" role="status">
                  <span>{t(orderHint)}</span>
                  {!pinOrder.enabled ? (
                    <button type="button" className="ds-link" onClick={() => void refresh()}>
                      {t("desktopShell.retry")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {pinned.length > 0 ? (
                <div
                  ref={pinnedGridRef}
                  className={`ds-grid${pinDrag.draggingId ? " is-reordering" : ""}`}
                  role="group"
                  aria-label={t("desktopShell.pinned")}
                >
                  {pinned.map((app) => (
                    <button
                      key={app.target_id}
                      type="button"
                      className={`ds-tile${pinDrag.draggingId === app.target_id ? " is-dragging" : ""}`}
                      data-pin-tile={app.target_id}
                      data-tip={app.display_name}
                      disabled={busyId === app.target_id}
                      style={pinDrag.getTileStyle(app.target_id)}
                      onPointerDown={(event) => pinDrag.onPointerDown(event, app.target_id)}
                      onClick={(event) => {
                        if (consumePinClick()) {
                          event.preventDefault();
                          event.stopPropagation();
                          return;
                        }
                        void launch(app);
                      }}
                      onContextMenu={(event) => openTileContextMenu(event, app)}
                    >
                      <ShellAppIcon
                        targetId={app.target_id}
                        exePath={app.exe_path}
                        appKey={app.app_user_model_id || app.app_key}
                        name={app.display_name}
                        size={36}
                      />
                      <span className="ds-tname">{app.display_name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="ds-empty ds-empty--inline">{t(pinOrderEmptyMessage(data, "start", !error && !pinOrder.readFailed))}</div>
              )}
              <button
                type="button"
                className="ds-allapps-btn"
                onClick={() => {
                  setView("all");
                  setQuery("");
                  setCategoryFilter(SEARCH_FILTER_ALL);
                  resetSelection();
                  setLaunchError(null);
                  setContextMenu(null);
                }}
              >
                <span className="ds-allapps-btn-main">
                  <ShellIcon name="chevRight" size={14} />
                  <span>{t("desktopShell.allApps")}</span>
                </span>
                <span className="ds-allapps-btn-count">{allApps.length}</span>
              </button>
            </div>
            <div className="ds-right">
              <div className="ds-sec">
                <span>{t("desktopShell.recent")}</span>
              </div>
              {recent.length > 0 ? (
                <div className="ds-recent">
                  {recent.map((app) => (
                    <button
                      key={app.target_id}
                      type="button"
                      className="ds-row"
                      data-tip={app.display_name}
                      disabled={busyId === app.target_id}
                      onClick={() => void launch(app)}
                    >
                      <ShellAppIcon
                        targetId={app.target_id}
                        exePath={app.exe_path}
                        appKey={app.app_user_model_id || app.app_key}
                        name={app.display_name}
                        size={24}
                      />
                      <span className="ds-rname">{app.display_name}</span>
                      <span className="ds-rmeta">{formatRecentTime(app.last_used_at, Date.now(), locale)}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="ds-empty ds-empty--inline">{t("desktopShell.pinHint")}</div>
              )}
              <StartMenuHistory
                history={searchHistory}
                reading={historyReading}
                readFailed={historyReadFailed}
                recordFailed={historyRecordFailed}
                clearing={historyClearing}
                clearFailed={historyClearFailed}
                onRetryRead={retryHistoryRead}
                onRetryRecord={retryHistoryRecord}
                onPick={(term) => {
                  setQuery(term);
                  setCategoryFilter(SEARCH_FILTER_ALL);
                  resetSelection();
                  setLaunchError(null);
                  inputRef.current?.focus({ preventScroll: true });
                }}
                onClear={clearSearchHistory}
              />
              <div className="ds-tip">
                <strong>{t("desktopShell.tipCardTitle")}</strong>
                <div>{t("desktopShell.tipCardBody")}</div>
              </div>
            </div>
          </div>
        )}

        <StartMenuFooter
          userName={userName}
          powerOpen={powerOpen}
          onTogglePower={() => {
            setContextMenu(null);
            setPowerOpen((open) => !open);
          }}
          onAccount={() => {
            setPowerOpen(false);
            setContextMenu(null);
            void desktopShellSystemAction("open_account").catch((cause) =>
              setLaunchError(`系统操作失败：${String(cause)}`),
            );
          }}
          onRunPower={runPower}
        />

        {contextMenu ? (
          <StartMenuContextMenu
            app={contextMenu.app}
            x={contextMenu.x}
            y={contextMenu.y}
            anchorTop={contextMenu.anchorTop}
            pinIntent={nativePinIntent(data, contextMenu.app.target_id, !error && !pinOrder.readFailed)}
            pinPhase={pinPhase}
            onAction={(action) => void runAppAction(action)}
            onClose={closeContextMenu}
          />
        ) : null}

        <div className="ds-sr" role="status" aria-live="polite">{liveText}</div>
      </div>
    </div>
  );
}

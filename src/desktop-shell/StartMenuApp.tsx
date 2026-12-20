//! 开始菜单窗口（`desktop-shell-menu`）：D 双栏工作台 —— 620px 玻璃面板，
//! 顶部搜索框；默认视图左「已固定」4 列网格 + 右「最近使用」与提示卡；
//! 输入关键词切换全宽结果列表，支持 ↑↓ 选择、Enter 启动、Esc 收起。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellCloseMenu,
  desktopShellLaunch,
  desktopShellMetrics,
  desktopShellSetMenuHeight,
  desktopShellSystemAction,
  onDesktopShellMenuVisibility,
  type DesktopShellSystemAction,
} from "../lib/bridge";
import { useLocale } from "../hooks/useLocale";
import ShellAppIcon from "./ShellAppIcon";
import ShellIcon from "./shellIcons";
import {
  filterApps,
  formatRecentTime,
  moveSelection,
  nextSelectionAfterFilter,
  normalizeQuery,
  pickMenuPinned,
} from "./shellModel";
import type { DesktopShellApp } from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useShellData } from "./useShellData";
import { useShellTheme } from "./useShellTheme";

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

interface StartMenuAppProps {
  /** 浮层每次打开都会重新挂载：挂载时直接把焦点放到搜索框。 */
  focusSearchOnMount?: boolean;
}

const POWER_ACTIONS: Array<{ action: DesktopShellSystemAction; label: string; icon: "lock" | "moon" | "power" | "restart"; danger?: boolean }> = [
  { action: "lock", label: "锁定", icon: "lock" },
  { action: "sleep", label: "睡眠", icon: "moon" },
  { action: "shutdown", label: "关机", icon: "power", danger: true },
  { action: "restart", label: "重启", icon: "restart" },
];

export default function StartMenuApp({ focusSearchOnMount = true }: StartMenuAppProps = {}) {
  const { t, locale } = useLocale();
  const { data, loading, error, refresh } = useShellData();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [userName, setUserName] = useState("本地账户");
  const [powerOpen, setPowerOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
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
  const searching = normalized.length > 0;
  const results = useMemo(() => (data && searching ? filterApps(data.all, normalized) : []), [data, searching, normalized]);
  const selectedIndex = nextSelectionAfterFilter(results.length, selected);
  const pinned = useMemo(() => (data ? pickMenuPinned(data.pinned) : []), [data]);
  const recent = data?.recent ?? [];
  const hasApps = (data?.total_apps ?? 0) > 0;

  const close = useCallback(() => {
    void desktopShellCloseMenu().catch(() => {});
  }, []);

  // 菜单可见性事件：打开时重置并聚焦搜索框；收起时清空查询。
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    void onDesktopShellMenuVisibility((payload) => {
      if (payload.open) {
        setQuery("");
        setSelected(0);
        setLaunchError(null);
        setPowerOpen(false);
        // 每次打开菜单重新读取 Windows 任务栏固定项，避免固定/取消固定后列表滞后。
        void refresh();
        const focus = () => {
          const input = inputRef.current;
          if (!input) return;
          input.focus({ preventScroll: true });
          input.select();
        };
        requestAnimationFrame(focus);
        focusTimer = setTimeout(focus, 60);
      } else {
        setQuery("");
        setSelected(0);
        setLaunchError(null);
        setPowerOpen(false);
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      if (focusTimer) clearTimeout(focusTimer);
      unlisten?.();
    };
  }, [refresh]);

  // 高度上报：菜单外框（含 12px 透明投影内边距）变化时节流一帧通知 Rust，保持底边不动。
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let raf = 0;
    let last = 0;
    const report = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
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
  }, [data, searching, results.length, launchError]);

  const launch = useCallback(
    async (app: DesktopShellApp) => {
      if (busyId) return;
      setBusyId(app.target_id);
      setLaunchError(null);
      try {
        const result = await desktopShellLaunch(app.target_id);
        if (!result.success) {
          setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
        }
      } catch (cause) {
        setLaunchError(t("desktopShell.launchFailed", { reason: String(cause) }));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, t],
  );

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (results.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelected((prev) => moveSelection(nextSelectionAfterFilter(results.length, prev), delta, results.length));
    } else if (event.key === "Enter") {
      if (selectedIndex < 0) return;
      event.preventDefault();
      const app = results[selectedIndex];
      if (app) void launch(app);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  // 窗口级 Esc：电源菜单打开时先收起电源菜单，再按一次才收起开始菜单；WebView 失焦兜底收起。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (powerOpen) {
          setPowerOpen(false);
          return;
        }
        close();
      }
    };
    const onBlur = () => {
      void desktopShellCloseMenu().catch(() => {});
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [close, powerOpen]);

  const runPower = useCallback(
    (action: DesktopShellSystemAction) => {
      setPowerOpen(false);
      void desktopShellSystemAction(action).catch((cause) => {
        setLaunchError(`系统操作失败：${String(cause)}`);
      });
    },
    [],
  );

  // 点击透明内边距（窗口空白）收起；点击面板内部不处理。
  const onWindowPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.target === rootRef.current) close();
  };

  const resultCount = results.length;
  const liveText = searching
    ? t("desktopShell.resultCount", { count: resultCount })
    : t("desktopShell.totalApps", { count: data?.total_apps ?? 0 });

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
          <SearchGlyph />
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
              setSelected(0);
              setLaunchError(null);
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
          resultCount === 0 ? (
            <div className="ds-empty">
              <strong>{t("desktopShell.noResults")}</strong>
              <span>{t("desktopShell.noResultsHint")}</span>
            </div>
          ) : (
            <div className="ds-results">
              <div className="ds-sec">
                <span>{t("desktopShell.resultCount", { count: resultCount })}</span>
                <span>{t("desktopShell.keyboardTips")}</span>
              </div>
              <div className="ds-res-list" role="listbox" aria-label={t("desktopShell.resultCount", { count: resultCount })}>
                {results.map((app, index) => {
                  const isSelected = index === selectedIndex;
                  return (
                    <button
                      key={app.target_id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`ds-res-row${isSelected ? " is-sel" : ""}`}
                      disabled={busyId === app.target_id}
                      onMouseEnter={() => setSelected(index)}
                      onClick={() => void launch(app)}
                    >
                      <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} name={app.display_name} size={28} />
                      <span className="ds-res-name">{app.display_name}</span>
                      {app.category ? <span className="ds-res-cat">{app.category}</span> : null}
                      <span className="ds-go" aria-hidden="true">↵</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )
        ) : !hasApps ? (
          <div className="ds-empty">
            <strong>{t("desktopShell.emptyTitle")}</strong>
            <span>{t("desktopShell.emptyDesc")}</span>
          </div>
        ) : (
          <div className="ds-body">
            <div className="ds-left">
              <div className="ds-sec">
                <span>{t("desktopShell.pinned")}</span>
                <span>{pinned.length}</span>
              </div>
              {pinned.length > 0 ? (
                <div className="ds-grid">
                  {pinned.map((app) => (
                    <button
                      key={app.target_id}
                      type="button"
                      className="ds-tile"
                      title={app.display_name}
                      disabled={busyId === app.target_id}
                      onClick={() => void launch(app)}
                    >
                      <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} name={app.display_name} size={36} />
                      <span className="ds-tname">{app.display_name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="ds-empty ds-empty--inline">{t("desktopShell.pinHint")}</div>
              )}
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
                      title={app.display_name}
                      disabled={busyId === app.target_id}
                      onClick={() => void launch(app)}
                    >
                      <ShellAppIcon targetId={app.target_id} exePath={app.exe_path} name={app.display_name} size={24} />
                      <span className="ds-rname">{app.display_name}</span>
                      <span className="ds-rmeta">{formatRecentTime(app.last_used_at, Date.now(), locale)}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="ds-empty ds-empty--inline">{t("desktopShell.pinHint")}</div>
              )}
              <div className="ds-tip">
                <strong>{t("desktopShell.tipCardTitle")}</strong>
                <div>{t("desktopShell.tipCardBody")}</div>
              </div>
            </div>
          </div>
        )}

        <div className="ds-menu-footer">
          <button
            type="button"
            className="ds-account-btn"
            title={`${userName} · 本地账户`}
            onClick={() => {
              setPowerOpen(false);
              void desktopShellSystemAction("open_account").catch((cause) => setLaunchError(`系统操作失败：${String(cause)}`));
            }}
          >
            <span className="ds-account-avatar"><ShellIcon name="user" size={17} /></span>
            <span className="ds-account-name">{userName}</span>
          </button>
          <div className="ds-menu-footer-right">
            <div className={`ds-power-menu${powerOpen ? " open" : ""}`} role="menu" aria-label="电源选项">
              {POWER_ACTIONS.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  role="menuitem"
                  className={`ds-power-item${item.danger ? " danger" : ""}`}
                  onClick={() => runPower(item.action)}
                >
                  <span className="ds-power-item-ic"><ShellIcon name={item.icon} size={16} /></span>
                  {item.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="ds-power-btn"
              aria-haspopup="menu"
              aria-expanded={powerOpen}
              aria-label="电源选项"
              onClick={() => setPowerOpen((open) => !open)}
            >
              <ShellIcon name="power" />
            </button>
          </div>
        </div>

        <div className="ds-sr" role="status" aria-live="polite">{liveText}</div>
      </div>
    </div>
  );
}
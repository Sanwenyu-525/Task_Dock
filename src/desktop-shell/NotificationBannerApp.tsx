//! 通知横幅窗口：按后端权威队列同一时间展示首条，支持自动收起、悬停/聚焦暂停、
//! 「查看」打开通知中心定位与「忽略」仅移除横幅；操作失败时保留当前条目并提供重试。

import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";

import {
  desktopShellDismissNotificationBanner,
  desktopShellNotificationBanners,
  desktopShellOpenNotificationBanner,
  onDesktopShellNotificationBanner,
  type DesktopShellNotificationBanner,
} from "../lib/bridge";
import { useFloatingTooltip, FloatingTooltip } from "./FloatingTooltip";
import { useShellTheme } from "./useShellTheme";
import ShellIcon from "./shellIcons";

/** 与原型一致的自动收起时长（进度条动画同步使用）。 */
export const BANNER_AUTO_DISMISS_MS = 6200;

type BannerAction = "open" | "dismiss";

interface BannerError {
  message: string;
  action: BannerAction;
}

export function bannerRelativeTime(iso: string, now = Date.now()): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "刚刚";
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return "刚刚";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function bannerBadgeText(item: DesktopShellNotificationBanner): string {
  if (item.source === "system") return item.app_name || "系统通知";
  if (!item.app_name || item.app_name === "Task Dock") return "Task Dock";
  return `Task Dock · ${item.app_name}`;
}

/** 自动收起计时：悬停/聚焦/请求中/出错时暂停，恢复后继续剩余时间；切换条目重置。 */
function useAutoDismiss(key: string | null, paused: boolean, onTimeout: () => void): void {
  const remainingRef = useRef(BANNER_AUTO_DISMISS_MS);
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const timeoutRef = useRef(onTimeout);
  timeoutRef.current = onTimeout;

  useEffect(() => {
    remainingRef.current = BANNER_AUTO_DISMISS_MS;
  }, [key]);

  useEffect(() => {
    if (!key || paused) return;
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      remainingRef.current = 0;
      timeoutRef.current();
    }, remainingRef.current);
    return () => {
      if (timerRef.current === null) return;
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [key, paused]);
}

export default function NotificationBannerApp() {
  const [items, setItems] = useState<DesktopShellNotificationBanner[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<BannerError | null>(null);
  const [pointerPaused, setPointerPaused] = useState(false);
  const [focusPaused, setFocusPaused] = useState(false);
  const eventSeenRef = useRef(false);
  useShellTheme();

  const current = items[0] ?? null;
  const currentKey = current?.key ?? null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 通知标题 / 来源徽标截断时显示主题化气泡；换条时收起旧气泡。
  const tooltip = useFloatingTooltip({ scopeRef: rootRef, resetKey: currentKey });

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void onDesktopShellNotificationBanner(({ items: next }) => {
      if (!alive) return;
      eventSeenRef.current = true;
      setItems(next);
      setError(null);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    void desktopShellNotificationBanners()
      .then((next) => {
        // 事件快照比首次拉取更新鲜时不被旧响应覆盖。
        if (alive && !eventSeenRef.current) setItems(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    setError(null);
    setBusy(false);
  }, [currentKey]);

  const runAction = useCallback(
    async (action: BannerAction) => {
      if (!current || busy) return;
      setBusy(true);
      setError(null);
      try {
        if (action === "open") {
          await desktopShellOpenNotificationBanner(current.key);
          const latest = await desktopShellNotificationBanners().catch(() => null);
          setItems((previous) =>
            latest ?? previous.filter((item) => item.key !== current.key),
          );
        } else {
          const next = await desktopShellDismissNotificationBanner(current.key);
          setItems(next);
        }
      } catch {
        setError({
          message:
            action === "open"
              ? "无法打开通知中心，请重试"
              : "无法收起横幅，请重试",
          action,
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, current],
  );

  const paused = pointerPaused || focusPaused || busy || Boolean(error);
  useAutoDismiss(currentKey, paused, () => {
    void runAction("dismiss");
  });

  if (!current) {
    return <div ref={rootRef} className="ds-banner-root" aria-live="polite" />;
  }

  const badgeText = bannerBadgeText(current);
  const retryLastAction = () => {
    if (error) void runAction(error.action);
    else void runAction("open");
  };

  return (
    <div ref={rootRef} className="ds-banner-root" aria-live="polite">
      <article
        key={current.key}
        className="ds-banner-card"
        role="button"
        tabIndex={0}
        aria-label={`${current.title}，打开通知中心`}
        onClick={retryLastAction}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            retryLastAction();
          }
        }}
        onPointerEnter={() => setPointerPaused(true)}
        onPointerLeave={() => setPointerPaused(false)}
        onFocusCapture={() => setFocusPaused(true)}
        onBlurCapture={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!event.currentTarget.contains(next)) setFocusPaused(false);
        }}
      >
        <span
          className={`ds-banner-icon is-${current.source}`}
          aria-hidden="true"
        >
          <ShellIcon name="bell" size={17} />
        </span>
        <div className="ds-banner-main">
          <div className="ds-banner-top">
            <b className="ds-banner-title" data-tip={current.title}>
              {current.title}
            </b>
            <span
              className={`ds-banner-badge is-${current.source}`}
              data-tip={badgeText}
            >
              {badgeText}
            </span>
            <time dateTime={current.created_at || undefined}>
              {bannerRelativeTime(current.created_at)}
            </time>
          </div>
          {current.body ? <p className="ds-banner-body-text">{current.body}</p> : null}
          <div className="ds-banner-actions">
            {error ? (
              <div className="ds-banner-error" role="alert">
                <span>{error.message}</span>
                <button
                  type="button"
                  className="ds-banner-btn"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    void runAction(error.action);
                  }}
                >
                  重试
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="ds-banner-btn"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    void runAction("open");
                  }}
                >
                  查看
                </button>
                <button
                  type="button"
                  className="ds-banner-btn is-ghost"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    void runAction("dismiss");
                  }}
                >
                  忽略
                </button>
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          className="ds-banner-close"
          aria-label="关闭通知"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void runAction("dismiss");
          }}
        >
          <ShellIcon name="close" size={11} />
        </button>
        <span
          className={`ds-banner-progress${paused ? " is-paused" : ""}`}
          style={{ animationDuration: `${BANNER_AUTO_DISMISS_MS}ms` }}
          aria-hidden="true"
        />
      </article>
      <FloatingTooltip state={tooltip} />
    </div>
  );
}
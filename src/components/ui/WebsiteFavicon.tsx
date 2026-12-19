//! 网站图标（真实 Favicon）展示组件：网络与缓存全部在 `websiteFaviconCache`。
//!
//! 这是跨功能复用的全局组件：「网址」页卡片与全局搜索结果共用同一条
//! `nav_website_favicon` 抓取/缓存链路，不按页面各养一份状态。
//!
//! 渲染契约：
//! - `ready` → 真实图片（后端已是校验后的 PNG/JPEG/ICO/静态 SVG data URL）；
//! - `fallback` → 主题色首字符头像，`title` 带失败原因；
//! - `loading` → 地球骨架，带减弱动效在 `prefers-reduced-motion` 下停用。

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { Globe2 } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import {
  SERVER_FAVICON_SNAPSHOT,
  faviconLetter,
  faviconOrigin,
  faviconSnapshot,
  faviconTone,
  handleFaviconRenderError,
  loadFavicon,
  subscribeFavicon,
} from "./websiteFaviconCache";
import "./website-favicon.css";

export interface WebsiteFaviconProps {
  url: string;
  /** 网站名称；用于失败时的首字符备用图标。 */
  name?: string;
  /** 视觉尺寸（CSS px）；默认 28。 */
  size?: number;
}

/** 共享的站点图标订阅：供 `WebsiteFavicon` 与标签栏等需要真 favicon 的入口复用。 */
export function useWebsiteFavicon(url: string | null) {
  const fetchable = typeof url === "string" && /^https?:\/\//i.test(url);
  const origin = useMemo(
    () => (fetchable && url ? faviconOrigin(url) : ""),
    [fetchable, url],
  );

  const snapshot = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        origin ? subscribeFavicon(origin, listener) : () => undefined,
      [origin],
    ),
    useCallback(
      () => (origin && url ? faviconSnapshot(origin, url) : SERVER_FAVICON_SNAPSHOT),
      [origin, url],
    ),
    useCallback(() => SERVER_FAVICON_SNAPSHOT, []),
  );

  useEffect(() => {
    if (!origin || !url) return;
    void loadFavicon(origin, url).catch(() => undefined);
  }, [origin, url]);

  const onImgError = useCallback(() => {
    if (snapshot.status === "ready" && origin && url) {
      handleFaviconRenderError(origin, snapshot.entry.dataUrl, url);
    }
  }, [origin, snapshot, url]);

  return { origin, snapshot, onImgError, fetchable };
}

export default function WebsiteFavicon({ url, name, size = 28 }: WebsiteFaviconProps) {
  const { t } = useLocale();
  const { snapshot, onImgError } = useWebsiteFavicon(url);

  const dimension = { width: size, height: size } as const;

  if (snapshot.status === "ready") {
    return (
      <img
        className="website-favicon is-ready"
        style={dimension}
        src={snapshot.entry.dataUrl}
        alt=""
        width={size}
        height={size}
        draggable={false}
        loading="lazy"
        title={snapshot.error ?? undefined}
        onError={onImgError}
      />
    );
  }
  if (snapshot.status === "fallback") {
    return (
      <span
        className={`website-favicon is-fallback is-token-${faviconTone(origin)}`}
        style={{ ...dimension, fontSize: Math.max(9, Math.round(size * 0.44)) }}
        title={
          snapshot.error
            ? `${t("browser.card.iconUnavailable")}：${snapshot.error}`
            : t("browser.card.iconUnavailable")
        }
        aria-hidden="true"
      >
        <span className="website-favicon-letter">{faviconLetter(name, origin)}</span>
      </span>
    );
  }
  return (
    <span className="website-favicon is-loading" style={dimension} aria-hidden="true">
      <Globe2 size="60%" />
    </span>
  );
}

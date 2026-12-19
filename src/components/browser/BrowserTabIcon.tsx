//! 标签栏站点图标：优先用全局 `nav_website_favicon`（带 7 天缓存，背景/恢复标签无需点击即可
//! 出图标，且对 ChatGPT 这类 SVG/暗色变体站点取栅格图标）；全局服务未就绪或失败时回退到
//! 子 WebView 推送的 favicon（登录后站点、内网或本地验收站点），都没有则显示地球占位。

import { Globe } from "lucide-react";
import { useWebsiteFavicon } from "../ui/WebsiteFavicon";
import type { BrowserTab } from "./browserStore";

export default function BrowserTabIcon({ tab }: { tab: BrowserTab }) {
  const { snapshot, onImgError, fetchable } = useWebsiteFavicon(tab.url);

  if (tab.loading) return <span className="browser-tab-spinner" />;

  const resolved =
    fetchable && snapshot.status === "ready" ? snapshot.entry.dataUrl : null;
  const src = resolved ?? tab.favicon;
  if (!src) return <Globe size={14} />;

  return (
    <img
      className="browser-tab-favicon"
      src={src}
      alt=""
      width={16}
      height={16}
      draggable={false}
      onError={resolved ? onImgError : undefined}
    />
  );
}
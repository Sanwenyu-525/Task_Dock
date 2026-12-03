//! 浏览器应用的纯数据逻辑：网址归一、默认名称、视图筛选与浏览器候选。
//! 不接触 React / Tauri，便于单测覆盖边界；组件只做编排。

import type { NavTarget } from "../../../lib/navigation";

export type BrowserView = "all" | "favorite" | "recent";

export interface BrowserItem {
  id: string;
  name: string;
  url: string;
  host: string;
  favorite: boolean;
  lastUsedAt: string | null;
  /** 仅 url 目标：指定浏览器（application 目标 id）；null = 跟随全局默认 */
  browserTargetId: string | null;
}

/** 从任意 URL 文本取 host；解析失败时原样返回（用于展示，不做安全判断）。 */
export function hostOf(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return raw.trim();
  }
}

/** 只把未隐藏的 url 目标转成浏览器卡片；其他类型一律忽略。 */
export function toBrowserItem(target: NavTarget): BrowserItem | null {
  if (target.target_type !== "url" || target.hidden) return null;
  return {
    id: target.id,
    name: target.display_name,
    url: target.url,
    host: hostOf(target.url),
    favorite: target.favorite,
    lastUsedAt: target.last_used_at,
    browserTargetId: target.browser_target_id || null,
  };
}

export function browserItems(targets: readonly NavTarget[]): BrowserItem[] {
  return targets
    .map(toBrowserItem)
    .filter((item): item is BrowserItem => item !== null);
}

/** 最近打开：按 last_used_at 倒序；无使用记录的不进入该视图。 */
export function recentFirst(items: readonly BrowserItem[]): BrowserItem[] {
  return items
    .filter((item) => Boolean(item.lastUsedAt))
    .slice()
    .sort((a, b) => (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? ""));
}

/**
 * 视图 + 搜索过滤。搜索匹配名称、域名与完整 URL（大小写不敏感）。
 * 视图计数由调用方基于全量计算，本函数只返回结果列表。
 */
export function filterBrowserItems(
  items: readonly BrowserItem[],
  view: BrowserView,
  query: string,
): BrowserItem[] {
  const keyword = query.trim().toLowerCase();
  let list =
    view === "favorite"
      ? items.filter((item) => item.favorite)
      : view === "recent"
        ? recentFirst(items)
        : items.slice();
  if (keyword) {
    list = list.filter((item) =>
      [item.name, item.host, item.url].some((field) =>
        field.toLowerCase().includes(keyword),
      ),
    );
  }
  return list;
}

export type UrlInputError = "empty" | "scheme" | "credentials" | "host";

export type ParseUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: UrlInputError };

/**
 * 归一用户输入的网址：
 * - 空 → empty；
 * - 无协议或 `www.` 开头 → 补 `https://`（只补协议，不猜路径）；
 * - 只允许 http/https，不允许 URL 内嵌账号密码。
 */
export function parseWebsiteUrl(raw: string): ParseUrlResult {
  let value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  // 已知危险/非 HTTP scheme 直接拒绝，不能先补 https:// 再解析（那会把
  // `javascript:alert(1)` 变成合法主机名，错误原因也失真）。
  if (/^(javascript|data|file|ftp|mailto|chrome|about|blob|vbscript):/i.test(value)) {
    return { ok: false, reason: "scheme" };
  }
  if (/^www\./i.test(value)) {
    value = `https://${value}`;
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `https://${value}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "host" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "scheme" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials" };
  }
  if (!parsed.hostname) return { ok: false, reason: "host" };
  return { ok: true, url: parsed.toString() };
}

/**
 * 默认网站名：取域名主干（去掉 `www.` 与端口），首字母大写。
 * 中文域名/纯 IP 原样保留，不伪造品牌名。
 */
export function defaultWebsiteName(raw: string): string {
  const parsed = parseWebsiteUrl(raw);
  const host = parsed.ok ? new URL(parsed.url).hostname : hostOf(raw);
  // 纯 IP（IPv4/IPv6）不做「取第一段」——那会得到 "192"，不是可读名称。
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return host;
  const withoutWww = host.replace(/^www\./i, "");
  const label = withoutWww.split(".")[0] || withoutWww;
  if (!label) return host;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * 可作为浏览器的应用候选：必须是已登记 application 且分类为 browser。
 * 与设置页「默认浏览器」完全同源，不把任意 EXE 当浏览器。
 */
export function browserCandidates(targets: readonly NavTarget[]): NavTarget[] {
  return targets
    .filter(
      (target) =>
        target.target_type === "application" &&
        !target.hidden &&
        target.category?.trim().toLowerCase() === "browser",
    )
    .slice()
    .sort((a, b) => a.display_name.localeCompare(b.display_name, "zh-CN"));
}

/** 视图计数：全部 / 收藏 / 最近，均来自真实字段。 */
export function browserViewCounts(items: readonly BrowserItem[]): Record<BrowserView, number> {
  return {
    all: items.length,
    favorite: items.filter((item) => item.favorite).length,
    recent: items.filter((item) => Boolean(item.lastUsedAt)).length,
  };
}

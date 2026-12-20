//! 页面内右键菜单（v23）前端纯逻辑：动作映射、URL 二次校验与复制目标解析。

import type {
  BrowserContextMenuAction,
  BrowserContextMenuActionPayload,
  BrowserShortcutAction,
} from "../../lib/browser";

export type ContextMenuShortcutAction = Extract<
  BrowserShortcutAction,
  "back" | "forward" | "reload" | "find"
>;

/** 只接受 http/https 且带主机、无控制字符的 URL（与 Rust `context_menu::http_url` 规则一致）。 */
export function isContextMenuHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/** 页面导航类右键动作映射到现有快捷键分发语义；复制/打开新标签动作返回 `null`。 */
export function contextMenuShortcutAction(
  action: BrowserContextMenuAction,
): ContextMenuShortcutAction | null {
  switch (action) {
    case "back":
    case "forward":
    case "reload":
    case "find":
      return action;
    default:
      return null;
  }
}

/** 解析复制动作的目标 URL：页面动作取当前活动标签 URL，链接/图片动作取事件载荷 URL。 */
export function contextMenuCopyUrl(
  payload: Pick<BrowserContextMenuActionPayload, "action" | "url">,
  activeTabUrl: string | null | undefined,
): string | null {
  let raw: unknown;
  switch (payload.action) {
    case "copy-page-url":
      raw = activeTabUrl;
      break;
    case "copy-link":
    case "copy-image-url":
      raw = payload.url;
      break;
    default:
      return null;
  }
  return isContextMenuHttpUrl(raw) ? raw.trim() : null;
}

/** 打开新标签动作（链接/图片）的目标 URL；其余动作返回 `null`。 */
export function contextMenuOpenTabUrl(
  payload: Pick<BrowserContextMenuActionPayload, "action" | "url">,
): string | null {
  if (payload.action !== "open-link-new-tab" && payload.action !== "open-image-new-tab") {
    return null;
  }
  return isContextMenuHttpUrl(payload.url) ? payload.url.trim() : null;
}
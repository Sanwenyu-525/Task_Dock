//! 内嵌浏览器（工作台一级模块「浏览器」）的类型化桥接层。
//!
//! 后端：`src-tauri/src/embedded_browser/`（ADR-0046）。命令参数使用 camelCase，
//! 与 Tauri 的 snake_case 参数自动映射；事件名以 `browser://` 为前缀。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invokeCommand as invoke } from "./errors";

export const BROWSER_EVENT_TAB_UPDATED = "browser://tab-updated";
export const BROWSER_EVENT_NEW_TAB_REQUESTED = "browser://new-tab-requested";
export const BROWSER_EVENT_DOWNLOADS_CHANGED = "browser://downloads-changed";
export const BROWSER_EVENT_HISTORY_CHANGED = "browser://history-changed";
export const BROWSER_EVENT_PAGE_BLANK = "browser://page-blank";
export const BROWSER_EVENT_SHORTCUT_REQUESTED = "browser://shortcut-requested";
export const BROWSER_EVENT_CONTEXT_MENU_ACTION = "browser://context-menu-action";
/** 子 WebView 内的导航被整体转交系统默认浏览器（如 Google 账号登录）时推送。 */
export const BROWSER_EVENT_EXTERNAL_OPEN = "browser://external-open";

export interface BrowserExternalOpenPayload {
  /** 触发转交的标签 id */
  tabId: string;
  /** 交给系统浏览器打开的地址 */
  url: string;
  /** 转交原因：目前只有 `google-signin`（Google 不允许在嵌入式 WebView 登录账号） */
  reason: string;
  /** 系统默认浏览器是否成功拉起 */
  opened: boolean;
}

/** 浏览器保留快捷键动作（kebab-case，与 Rust `shortcuts::ShortcutAction::as_str` 一致）。 */
export type BrowserShortcutAction =
  | "new-tab"
  | "close-tab"
  | "reopen-tab"
  | "focus-address"
  | "reload"
  | "stop"
  | "back"
  | "forward"
  | "next-tab"
  | "prev-tab"
  | "select-tab"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "open-devtools"
  | "find"
  | "find-next"
  | "find-prev";

/** 子 WebView 捕获到快捷键后发来的事件载荷；`index` 仅 `select-tab` 携带（0 起始）。 */
export interface BrowserShortcutPayload {
  action: BrowserShortcutAction;
  index?: number;
  tabId: string;
}

/** 页面内右键菜单动作（kebab-case，与 Rust `context_menu::ContextMenuAction::as_str` 一致）。 */
export type BrowserContextMenuAction =
  | "back"
  | "forward"
  | "reload"
  | "find"
  | "copy-page-url"
  | "open-link-new-tab"
  | "copy-link"
  | "open-image-new-tab"
  | "copy-image-url";

/** 页面内右键菜单选中项事件载荷（v23）；`url` 仅打开/复制链接或图片动作携带。 */
export interface BrowserContextMenuActionPayload {
  tabId: string;
  action: BrowserContextMenuAction;
  url?: string;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserTabInfo {
  tabId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BrowserTabUpdatedPayload {
  tabId: string;
  url?: string;
  title?: string;
  loading?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  /** 站点图标 PNG data URL；`null` 表示新页面没有图标（清空）。 */
  favicon?: string | null;
  /** 文档是否正在播放音频（v20）。 */
  playingAudio?: boolean;
  /** 标签是否静音（v20）。 */
  muted?: boolean;
}

export interface BrowserPageBlankPayload {
  tabId: string;
  url: string;
  blank: boolean;
}

export interface BrowserNewTabRequestedPayload {
  url: string;
  sourceTabId: string;
}

export type BrowserDownloadState = "requested" | "finished" | "failed" | "canceled";

export interface BrowserDownloadRecord {
  id: number;
  url: string;
  fileName: string;
  path: string;
  state: BrowserDownloadState;
  startedAt: number;
  finishedAt: number | null;
  /** 已接收字节数（v18；旧负载/旧 mock 缺失时按 0 处理）。 */
  receivedBytes?: number;
  /** 预期总字节数（v18；0 表示总量未知）。 */
  totalBytes?: number;
  /** 失败原因类别（v18）：network/file/server/policy/appRestarted/other；userCanceled 走 canceled 状态。 */
  interruptReason?: string | null;
}

/** 标签组颜色（v24），与 Rust `embedded_browser/session.rs` 的枚举保持一致。 */
export type BrowserTabGroupColor =
  | "grey"
  | "blue"
  | "red"
  | "yellow"
  | "green"
  | "pink"
  | "purple"
  | "cyan"
  | "orange";

/** 标签组元数据（v24）：成员关系由标签的 `groupId` 表达，组本身只存标识、名称、颜色与折叠态。 */
export interface BrowserTabGroup {
  id: string;
  name: string;
  color: BrowserTabGroupColor;
  collapsed: boolean;
}

export interface BrowserSessionTab {
  url: string;
  title: string;
  /** 页面缩放因子（1 = 100%，范围 0.5–2.0）；旧会话缺省按 1.0 处理。 */
  zoom?: number;
  /** 所属标签组 id（v24）；未分组或缺省为 null。 */
  groupId?: string | null;
}

export interface BrowserHistoryEntry {
  url: string;
  title: string;
  visitedAt: string;
}

export interface BrowserSession {
  version: number;
  tabs: BrowserSessionTab[];
  /** 标签组列表（v24）；旧会话缺省为空数组。 */
  groups?: BrowserTabGroup[];
  activeIndex: number;
  updatedAt: string;
}

/** 内置搜索引擎 id（v21），与 Rust `embedded_browser/search.rs` 保持一致。 */
export type BrowserSearchEngineId = "google" | "bing" | "baidu" | "duckduckgo";

export const browserResolveInput = (input: string, engine?: string) =>
  invoke<string>("browser_resolve_input", { input, engine });

/** 读取当前搜索引擎 id（v21；缺失/损坏时后端回退 google）。 */
export const browserSearchEngineGet = () => invoke<string>("browser_search_engine_get");

/** 保存当前搜索引擎 id（v21；返回后端规范化后的 id）。 */
export const browserSearchEngineSet = (engine: string) =>
  invoke<string>("browser_search_engine_set", { engine });

export const browserOpenTab = (args: {
  tabId: string;
  url: string;
  bounds: BrowserBounds;
  active: boolean;
}) => invoke<BrowserTabInfo>("browser_open_tab", args);

export const browserCloseTab = (tabId: string) =>
  invoke<void>("browser_close_tab", { tabId });

export const browserActivateTab = (tabId: string, bounds: BrowserBounds) =>
  invoke<void>("browser_activate_tab", { tabId, bounds });

export const browserNavigate = (tabId: string, url: string) =>
  invoke<void>("browser_navigate", { tabId, url });

export const browserBack = (tabId: string) => invoke<void>("browser_back", { tabId });

export const browserForward = (tabId: string) => invoke<void>("browser_forward", { tabId });

export const browserReload = (tabId: string) => invoke<void>("browser_reload", { tabId });

export const browserStop = (tabId: string) => invoke<void>("browser_stop", { tabId });

export const browserFocus = (tabId: string) => invoke<void>("browser_focus", { tabId });

/** 把键盘焦点交还给工作台主 WebView（子 WebView 聚焦时按 Ctrl+L/Alt+D 切回地址栏用）。 */
export const browserFocusHost = () => invoke<void>("browser_focus_host");

export const browserSetBounds = (tabId: string, bounds: BrowserBounds) =>
  invoke<void>("browser_set_bounds", { tabId, bounds });

/** 隐藏全部子 WebView；`suspend` 为真时同时请求挂起（离开模块/窗口不可见/回到空白起始页），
 * 仅被弹层临时遮挡时传 false，避免菜单开关触发挂起-恢复抖动。 */
export const browserHideAll = (suspend = false) =>
  invoke<void>("browser_hide_all", { suspend });

export const browserOpenDevtools = (tabId: string) =>
  invoke<void>("browser_open_devtools", { tabId });

export const browserCloseDevtools = (tabId: string) =>
  invoke<void>("browser_close_devtools", { tabId });

export const browserSetZoom = (tabId: string, factor: number) =>
  invoke<number>("browser_set_zoom", { tabId, factor });

/** 设置标签静音（v20）：调用 WebView2 静音，返回实际生效的静音状态。 */
export const browserSetMuted = (tabId: string, muted: boolean) =>
  invoke<boolean>("browser_set_muted", { tabId, muted });

/** 页面内查找方向：`new` 重新扫描；`next` / `prev` 在当前缓存匹配上移动（循环回绕）。 */
export type BrowserFindDirection = "new" | "next" | "prev";

/** 页面内查找结果：`count` 为匹配总数（上限 5000）；`active` 为当前匹配 0 起始下标，`-1` 表示无匹配。 */
export interface BrowserFindResult {
  count: number;
  active: number;
}

/** 在指定标签的顶层主文档执行页面内查找；无子 WebView、脚本失败或超时返回 `{ count: 0, active: -1 }`。 */
export const browserFindInPage = (
  tabId: string,
  query: string,
  direction: BrowserFindDirection,
) => invoke<BrowserFindResult>("browser_find_in_page", { tabId, query, direction });

/** 清除指定标签页面上的查找高亮（best-effort，失败也返回成功）。 */
export const browserFindClear = (tabId: string) =>
  invoke<void>("browser_find_clear", { tabId });

export const browserListDownloads = () => invoke<BrowserDownloadRecord[]>("browser_list_downloads");

export const browserOpenDownload = (path: string) =>
  invoke<void>("browser_open_download", { path });

export const browserRevealDownload = (path: string) =>
  invoke<void>("browser_reveal_download", { path });

export const browserClearDownloads = () =>
  invoke<BrowserDownloadRecord[]>("browser_clear_downloads");

/** 取消进行中的下载（v18）：请求 WebView2 取消，终态经 downloads-changed 事件刷新。 */
export const browserCancelDownload = (id: number) =>
  invoke<void>("browser_cancel_download", { id });

export const browserHistoryList = () => invoke<BrowserHistoryEntry[]>("browser_history_list");

export const browserHistoryClear = () => invoke<BrowserHistoryEntry[]>("browser_history_clear");

export const browserSessionLoad = () => invoke<BrowserSession>("browser_session_load");

export const browserSessionSave = (
  tabs: BrowserSessionTab[],
  groups: BrowserTabGroup[],
  activeIndex: number,
) => invoke<BrowserSession>("browser_session_save", { tabs, groups, activeIndex });

export interface BrowserEventHandlers {
  onTabUpdated: (payload: BrowserTabUpdatedPayload) => void;
  onNewTabRequested: (payload: BrowserNewTabRequestedPayload) => void;
  onDownloadsChanged: (records: BrowserDownloadRecord[]) => void;
  onHistoryChanged: (entries: BrowserHistoryEntry[]) => void;
  onPageBlank: (payload: BrowserPageBlankPayload) => void;
  onShortcutRequested: (payload: BrowserShortcutPayload) => void;
  onContextMenuAction: (payload: BrowserContextMenuActionPayload) => void;
  onExternalOpen: (payload: BrowserExternalOpenPayload) => void;
}

/**
 * 订阅后端浏览器事件；返回统一取消函数。
 * 任一监听注册失败时回滚已注册的监听，避免遗留悬空订阅。
 */
export async function subscribeBrowserEvents(
  handlers: BrowserEventHandlers,
): Promise<UnlistenFn> {
  const unlisteners: UnlistenFn[] = [];
  try {
    unlisteners.push(
      await listen<BrowserTabUpdatedPayload>(BROWSER_EVENT_TAB_UPDATED, (event) => {
        handlers.onTabUpdated(event.payload);
      }),
    );
    unlisteners.push(
      await listen<BrowserNewTabRequestedPayload>(
        BROWSER_EVENT_NEW_TAB_REQUESTED,
        (event) => {
          handlers.onNewTabRequested(event.payload);
        },
      ),
    );
    unlisteners.push(
      await listen<BrowserDownloadRecord[]>(BROWSER_EVENT_DOWNLOADS_CHANGED, (event) => {
        handlers.onDownloadsChanged(event.payload);
      }),
    );
    unlisteners.push(
      await listen<BrowserHistoryEntry[]>(BROWSER_EVENT_HISTORY_CHANGED, (event) => {
        handlers.onHistoryChanged(event.payload);
      }),
    );
    unlisteners.push(
      await listen<BrowserPageBlankPayload>(BROWSER_EVENT_PAGE_BLANK, (event) => {
        handlers.onPageBlank(event.payload);
      }),
    );
    unlisteners.push(
      await listen<BrowserShortcutPayload>(BROWSER_EVENT_SHORTCUT_REQUESTED, (event) => {
        handlers.onShortcutRequested(event.payload);
      }),
    );
    unlisteners.push(
      await listen<BrowserContextMenuActionPayload>(
        BROWSER_EVENT_CONTEXT_MENU_ACTION,
        (event) => {
          handlers.onContextMenuAction(event.payload);
        },
      ),
    );
    unlisteners.push(
      await listen<BrowserExternalOpenPayload>(BROWSER_EVENT_EXTERNAL_OPEN, (event) => {
        handlers.onExternalOpen(event.payload);
      }),
    );
  } catch (error) {
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch {
        // 回滚清理失败不覆盖原始错误
      }
    }
    throw error;
  }
  return () => {
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch {
        // 单个取消订阅失败不影响其余清理
      }
    }
  };
}
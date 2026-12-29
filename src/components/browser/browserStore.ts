//! 内嵌浏览器前端状态：标签页、下载记录与原生子 WebView 同步编排。
//!
//! 事实分工：
//! - Rust `embedded_browser` 持有真实子 WebView 与 WebView2 历史/标题/加载状态；
//! - 本 store 是主 WebView 内的 UI 读模型，接收 `browser://tab-updated` 事件更新；
//! - 空白新标签（`url === null`）不创建子 WebView，首次导航时才 `browser_open_tab`；
//! - 会话保存在后端设置键 `browser_session`，标签集合/激活变化后防抖写入。

import { create } from "zustand";
import {
  browserActivateTab,
  browserBack,
  browserCancelDownload,
  browserClearDownloads,
  browserCloseTab,
  browserFindClear,
  browserFindInPage,
  browserForward,
  browserFocus,
  browserHideAll,
  browserHistoryClear,
  browserHistoryList,
  browserListDownloads,
  browserNavigate,
  browserOpenDevtools,
  browserOpenDownload,
  browserOpenTab,
  browserReload,
  browserRevealDownload,
  browserResolveInput,
  browserSessionLoad,
  browserSessionSave,
  browserSearchEngineGet,
  browserSearchEngineSet,
  browserSetBounds,
  browserSetMuted,
  browserSetZoom,
  browserStop,
  type BrowserBounds,
  type BrowserContextMenuActionPayload,
  type BrowserDownloadRecord,
  type BrowserExternalOpenPayload,
  type BrowserFindDirection,
  type BrowserHistoryEntry,
  type BrowserPageBlankPayload,
  type BrowserSearchEngineId,
  type BrowserShortcutAction,
  type BrowserTabGroup,
  type BrowserTabGroupColor,
  type BrowserTabUpdatedPayload,
} from "../../lib/browser";
import { copyText } from "../../lib/clipboard";
import { t } from "../../i18n";
import { tabCycleIndex, zoomFactorForShortcut } from "./browserShortcuts";
import { contextMenuCopyUrl, contextMenuOpenTabUrl, contextMenuShortcutAction } from "./contextMenu";
import { DEFAULT_SEARCH_ENGINE, isSearchEngineId } from "./searchEngines";
import {
  MAX_TAB_GROUPS,
  isTabGroupColor,
  nextTabGroupColor,
  nextTabGroupName,
  normalizeTabGroupName,
  normalizeTabGroups,
  selectableTabSlots,
} from "./tabGroups";

/** 快捷键分发的输入：宿主 `keydown` 路径传 `tabId = activeId`；子 WebView 事件带来源 `tabId`。 */
export interface BrowserShortcutDispatch {
  action: BrowserShortcutAction;
  /** 仅 `select-tab` 携带：0 起始标签序号（Ctrl+1 → 0 … Ctrl+9 → 8）。 */
  index?: number;
  /** 事件来源标签；与当前 activeId 不一致时忽略（过期事件）。 */
  tabId?: string | null;
}

export interface BrowserTab {
  /** 前端分配的稳定标签 ID（仅 ASCII 字母数字，映射为子 WebView label `browser-tab-<id>`）。 */
  id: string;
  /** null = 空白起始页（尚未创建子 WebView）。 */
  url: string | null;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Rust 侧子 WebView 是否已创建。 */
  hasWebview: boolean;
  /** 站点图标 PNG data URL（WebView2 解析页面 favicon）；空白/无图标为 null。 */
  favicon: string | null;
  /** 页面缩放因子（1 = 100%，范围 0.5–2.0，仅本会话内保存）。 */
  zoom: number;
  /** 页面加载完成但无可见内容（疑似站点脚本未加载导致白屏），显示重新加载提示条。 */
  blank: boolean;
  /** 文档是否正在播放音频（v20，由 WebView2 事件推送）。 */
  playingAudio: boolean;
  /** 是否静音该标签（v20，用户期望状态；有 WebView 时同步到 WebView2）。 */
  muted: boolean;
  /** 所属标签组 id（v24）；未分组为 null。 */
  groupId: string | null;
}

export const SESSION_SAVE_DEBOUNCE_MS = 400;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;
/** 最近关闭网页标签的保留条数（与 Chrome 最近关闭栈同量级，超出淘汰最旧）。 */
export const MAX_CLOSED_TABS = 20;

/** 最近关闭的网页标签快照（v19）：仅当前运行期内存保存，用于 Ctrl+Shift+T / 标签菜单恢复。 */
export interface ClosedTabEntry {
  url: string;
  title: string;
  zoom: number;
  favicon: string | null;
  /** 关闭时的静音偏好（v20），恢复新标签并首次创建 WebView 后自动应用。 */
  muted: boolean;
}

/** 归一化缩放因子：非有限值回退 1，限幅到 [ZOOM_MIN, ZOOM_MAX] 并保留两位小数。 */
export function normalizeZoom(factor: number): number {
  if (!Number.isFinite(factor)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(factor * 100) / 100));
}

let tabSeq = 0;
let groupSeq = 0;
let initStarted = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** 页面内查找请求序号：每次发起递增，响应只接受等于最新序号的那次（丢弃乱序/过期结果）。 */
let findSeq = 0;
const openingIds = new Set<string>();
/** 正在等待 `browserCloseTab` 返回的标签 id：防止长按 Ctrl+W / 重复触发把同一标签重复压入关闭栈。 */
const closingTabIds = new Set<string>();
/** 每个标签最新的静音目标（v20）：快速连续切换时合并请求，由串行队列按最后意图落地。 */
const muteTarget = new Map<string, boolean>();
/** 每个标签的静音请求串行队列：避免并发 IPC 响应/事件乱序把最终状态改回旧值。 */
const muteChains = new Map<string, Promise<void>>();
/** 搜索引擎切换请求序号：只采纳最后一次用户选择的响应（v21）。 */
let searchEngineSeq = 0;
/** 搜索引擎设置写入串行队列：保证后端最终落盘的是最后一次选择。 */
let searchEngineWriteQueue: Promise<void> = Promise.resolve();

/** 后台预热代次：每次启动/停止预热都会递增，旧循环在下一个检查点退出。 */
let prewarmEpoch = 0;
/** 单次预热最多预建的后台标签数（控制内存与主线程创建开销）。 */
const MAX_PREWARM_TABS = 6;
/** 相邻两个后台标签创建之间的让出间隔（ms），避免连续占用主线程造成界面卡顿。 */
const PREWARM_GAP_MS = 180;

/** 清除指定标签页面上的查找高亮（best-effort，失败静默忽略）。 */
function clearFindHighlight(tabId: string | null | undefined): void {
  if (!tabId) return;
  void browserFindClear(tabId).catch(() => undefined);
}

/** 发起一次页面内查找请求并写回计数；响应到达时校验序号、查找条仍打开、标签与查询未变。 */
function applyFindRequest(
  tabId: string,
  query: string,
  direction: BrowserFindDirection,
  get: () => BrowserStoreState,
  set: (partial: Partial<BrowserStoreState>) => void,
): void {
  const seq = ++findSeq;
  void browserFindInPage(tabId, query, direction)
    .then((result) => {
      if (seq !== findSeq) return;
      const current = get();
      if (!current.findOpen || current.activeId !== tabId || current.findQuery !== query) return;
      set({ findCount: result.count, findActive: result.active });
    })
    .catch(() => undefined);
}

function nextTabId(): string {
  tabSeq += 1;
  return `t${Date.now().toString(36)}${tabSeq.toString(36)}`;
}

/** 前端分配的稳定标签组 id（仅 ASCII 字母数字/连字符，可安全进入会话 JSON 与子 WebView label 之外的键）。 */
function nextTabGroupId(): string {
  groupSeq += 1;
  return `g${Date.now().toString(36)}${groupSeq.toString(36)}`;
}

export function hostHintOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host || url;
  } catch {
    return url;
  }
}

export function browserErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "浏览器操作失败";
}

function createBlankTab(): BrowserTab {
  return {
    id: nextTabId(),
    url: null,
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hasWebview: false,
    favicon: null,
    zoom: 1,
    blank: false,
    playingAudio: false,
    muted: false,
    groupId: null,
  };
}

function createRestoredTab(
  url: string,
  title: string,
  zoom = 1,
  favicon: string | null = null,
  loading = false,
  muted = false,
  groupId: string | null = null,
): BrowserTab {
  return {
    id: nextTabId(),
    url,
    title: title || hostHintOf(url),
    loading,
    canGoBack: false,
    canGoForward: false,
    hasWebview: false,
    favicon,
    zoom: normalizeZoom(zoom),
    blank: false,
    playingAudio: false,
    muted,
    groupId,
  };
}

/** 可压入最近关闭栈的标签：仅非空 http/https 网页（空白起始页与 about:blank 不记）。 */
function closedEntryOf(tab: BrowserTab): ClosedTabEntry | null {
  if (!tab.url || !/^https?:\/\//i.test(tab.url)) return null;
  return {
    url: tab.url,
    title: tab.title,
    zoom: tab.zoom,
    favicon: tab.favicon,
    muted: tab.muted,
  };
}

/** 按传入顺序把网页标签压入关闭栈并应用上限，返回新数组（不原地修改）。 */
function appendClosedTabs(existing: ClosedTabEntry[], tabs: BrowserTab[]): ClosedTabEntry[] {
  const entries: ClosedTabEntry[] = [];
  for (const tab of tabs) {
    const entry = closedEntryOf(tab);
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) return existing;
  return [...existing, ...entries].slice(-MAX_CLOSED_TABS);
}

interface BrowserStoreState {
  initialized: boolean;
  tabs: BrowserTab[];
  activeId: string | null;
  /** 标签组元数据（v24）；成员关系由各标签的 `groupId` 表达。 */
  groups: BrowserTabGroup[];
  /** 最近关闭的网页标签栈（v19，后进先出，上限 MAX_CLOSED_TABS）。 */
  closedTabs: ClosedTabEntry[];
  downloads: BrowserDownloadRecord[];
  /** 持久化浏览历史（最新在前），由后端在页面加载/标题变化时写入并推送。 */
  history: BrowserHistoryEntry[];
  /** 最近一次可恢复失败/提示文案（地址栏输入错误等）。 */
  notice: string | null;
  /** 当前搜索引擎 id（v21，持久化在设置键 browser_search_engine；仅合法值）。 */
  searchEngine: BrowserSearchEngineId;
  /** 原生视图重新同步令牌（异步创建/关闭/切换后触发页面 effect 重新校准显隐）。 */
  resyncToken: number;
  /** 地址栏聚焦请求序号：递增后 BrowserToolbar 聚焦并全选地址栏（Ctrl+L / Alt+D）。 */
  focusAddressRequest: number;
  /** 页面内查找条是否打开（v17）；空白起始页 / 切标签后重置。 */
  findOpen: boolean;
  /** 查找查询文本：关闭查找条后保留（下次打开自动重搜），切标签时清空。 */
  findQuery: string;
  /** 当前页面匹配总数（上限 5000；0 表示无结果）。 */
  findCount: number;
  /** 当前匹配 0 起始下标；-1 表示无匹配。 */
  findActive: number;
  /** 查找输入框聚焦请求序号：递增后 BrowserFindBar 聚焦并全选输入框。 */
  findFocusRequest: number;

  init: () => Promise<void>;
  applyTabUpdated: (payload: BrowserTabUpdatedPayload) => void;
  applyPageBlank: (payload: BrowserPageBlankPayload) => void;
  dismissBlank: (tabId: string) => void;
  openRequestedTab: (url: string) => void;
  setDownloads: (records: BrowserDownloadRecord[]) => void;
  refreshDownloads: () => Promise<void>;
  clearDownloads: () => Promise<void>;
  /** 取消进行中的下载（v18）：成功等 downloads-changed 事件刷新，失败写 notice。 */
  cancelDownload: (id: number) => Promise<void>;
  openDownload: (path: string) => Promise<void>;
  revealDownload: (path: string) => Promise<void>;
  setHistory: (entries: BrowserHistoryEntry[]) => void;
  refreshHistory: () => Promise<void>;
  clearHistory: () => Promise<void>;
  setNotice: (message: string | null) => void;
  /** 后端把 Google 账号登录导航整体转交系统浏览器后的事件：提示用户去系统浏览器完成登录。 */
  applyExternalOpen: (payload: BrowserExternalOpenPayload) => void;
  /** 请求 BrowserToolbar 聚焦地址栏并全选（递增 `focusAddressRequest`）。 */
  requestAddressFocus: () => void;
  /** 打开当前活动标签的 DevTools（WebView2 无关闭 API，只负责打开；工具栏按钮与快捷键共用）。 */
  openDevtools: () => Promise<void>;
  /** 快捷键语义动作统一分发（宿主 `keydown` 与子 WebView 事件两条路径共用）。 */
  handleShortcut: (request: BrowserShortcutDispatch) => void;
  /** 页面内右键菜单动作分发（v23）：复用 handleShortcut / openRequestedTab / 受控剪贴板写入。 */
  handleContextMenuAction: (payload: BrowserContextMenuActionPayload) => Promise<void>;
  /** 打开页面内查找条并聚焦输入框（Ctrl+F）；空白起始页（无子 WebView）忽略。 */
  openFind: () => void;
  /** 更新查找查询：空串清除高亮；非空重新扫描（丢弃过期响应）。 */
  setFindQuery: (query: string) => void;
  findNext: () => void;
  findPrev: () => void;
  /** 关闭查找条：清除高亮并（默认）把焦点还给页面；保留查询文本。 */
  closeFind: (options?: { restoreFocus?: boolean }) => void;

  newTab: () => string;
  activateTab: (id: string) => void;
  closeTab: (id: string) => Promise<void>;
  closeOtherTabs: (id: string) => Promise<void>;
  closeTabsToRight: (id: string) => Promise<void>;
  /** 恢复最近关闭的网页标签（v19，Ctrl+Shift+T / 标签菜单）：返回新标签 id，栈为空返回 null。 */
  reopenClosedTab: () => string | null;
  moveTab: (sourceId: string, targetId: string) => void;
  /**
   * 拖拽中按扁平数组下标实时换位（仅标签栏指针手势使用）：
   * 调用方负责同组/散标签边界校验；与 `moveTab` 一样不改变活动标签。
   */
  moveTabAtIndex: (sourceId: string, index: number) => void;
  /** 用指定标签创建新标签组（v24）；成功返回组 id，标签不存在或组数已达上限返回 null。 */
  createTabGroup: (tabId: string) => string | null;
  /** 把标签加入指定组（移入该组连续块末尾）；组不存在时忽略。 */
  addTabToGroup: (tabId: string, groupId: string) => void;
  /** 把标签移出所在组（放到组块之后）；最后一名成员移出时删组。 */
  removeTabFromGroup: (tabId: string) => void;
  /** 重命名标签组（空名忽略，最长 24 字）。 */
  renameTabGroup: (groupId: string, name: string) => void;
  /** 设置标签组颜色（非法色名忽略）。 */
  setTabGroupColor: (groupId: string, color: BrowserTabGroupColor) => void;
  /** 折叠/展开标签组（状态随会话保存）。 */
  toggleTabGroupCollapsed: (groupId: string) => void;
  /** 取消编组：成员保留原位并变为未分组。 */
  ungroupTabGroup: (groupId: string) => void;
  /** 关闭整个标签组：批量关闭成员（按现有规则入关闭栈）并清理组。 */
  closeTabGroup: (groupId: string) => Promise<void>;
  /** 展开指定组并激活其成员标签（组内标签入口与后续悬停列表共用）。 */
  activateGroupTab: (groupId: string, tabId: string) => void;
  reloadTab: (id: string) => Promise<void>;
  setZoom: (factor: number) => Promise<void>;
  /** 切换搜索引擎（v21）：乐观更新、串行写入后端；失败回滚并写 notice。 */
  setSearchEngine: (engine: BrowserSearchEngineId) => Promise<void>;
  /** 设置标签静音（v20）：无 WebView 时只记期望状态；有 WebView 时乐观更新并同步后端，失败回滚并写 notice。 */
  setTabMuted: (tabId: string, muted: boolean) => Promise<void>;
  /** 切换指定标签静音（v20，喇叭按钮与标签右键菜单共用）。 */
  toggleTabMuted: (tabId: string) => Promise<void>;
  submitNavigation: (input: string) => Promise<void>;
  back: () => Promise<void>;
  forward: () => Promise<void>;
  reload: () => Promise<void>;
  stop: () => Promise<void>;
  focusActive: () => Promise<void>;
  /** 同步活动标签原生视图显隐；`preserveHostFocus` 为 true 时（如地址栏建议收起）不抢走主页面输入焦点。 */
  ensureActiveNative: (
    bounds: BrowserBounds,
    options?: { preserveHostFocus?: boolean },
  ) => Promise<void>;
  setActiveBounds: (bounds: BrowserBounds) => Promise<void>;
  /** 隐藏全部原生子 WebView；`suspend` 为真时同时请求后端挂起（离开模块/窗口不可见）释放内存。 */
  hideNative: (suspend?: boolean) => Promise<void>;
  /**
   * 恢复会话后在后台按「离活动标签由近到远」预建隐藏标签页（上限 MAX_PREWARM_TABS），
   * 让首次切到恢复标签时不必再等 WebView2 冷创建（实测 0.7–1.3s/个）。
   */
  prewarmRestoredTabs: (bounds: BrowserBounds) => Promise<void>;
  /** 停止进行中的后台预热（离开浏览器模块 / 被弹层遮挡时调用）。 */
  stopPrewarm: () => void;
}

const INITIAL_STATE = {
  initialized: false,
  tabs: [] as BrowserTab[],
  activeId: null as string | null,
  groups: [] as BrowserTabGroup[],
  closedTabs: [] as ClosedTabEntry[],
  downloads: [] as BrowserDownloadRecord[],
  history: [] as BrowserHistoryEntry[],
  notice: null as string | null,
  searchEngine: DEFAULT_SEARCH_ENGINE,
  resyncToken: 0,
  focusAddressRequest: 0,
  findOpen: false,
  findQuery: "",
  findCount: 0,
  findActive: -1,
  findFocusRequest: 0,
};

function activeTabOf(state: Pick<BrowserStoreState, "tabs" | "activeId">): BrowserTab | null {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? null;
}

/** 把键盘焦点交给子 WebView；聚焦失败不影响浏览。 */
async function focusNativeQuietly(tabId: string): Promise<void> {
  try {
    await browserFocus(tabId);
  } catch {
    // 忽略：下次激活/重新同步会再尝试
  }
}

function patchTab(
  tabs: BrowserTab[],
  id: string,
  patch: Partial<BrowserTab>,
): BrowserTab[] {
  return tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab));
}

/**
 * 标签增删/移动后统一收口标签组：清理空组与悬空引用、把成员夹回连续块；
 * `expandActiveGroup` 为真时把活动标签所在的折叠组展开（关闭标签回退到折叠组内时用）。
 */
function settleTabGroups(
  tabs: BrowserTab[],
  groups: BrowserTabGroup[],
  activeId: string | null,
  expandActiveGroup = false,
): { tabs: BrowserTab[]; groups: BrowserTabGroup[] } {
  const normalized = normalizeTabGroups(tabs, groups, t("browser.tabGroupDefaultName"));
  if (!expandActiveGroup || !activeId) return normalized;
  const activeGroupId = normalized.tabs.find((tab) => tab.id === activeId)?.groupId;
  if (!activeGroupId) return normalized;
  if (!normalized.groups.some((group) => group.id === activeGroupId && group.collapsed)) {
    return normalized;
  }
  return {
    tabs: normalized.tabs,
    groups: normalized.groups.map((group) =>
      group.id === activeGroupId ? { ...group, collapsed: false } : group,
    ),
  };
}

/** 串行执行某标签的静音请求：每个任务取队列里最新的目标值，只把最新结果写回前端。 */
async function runMuteQueue(
  tabId: string,
  get: () => BrowserStoreState,
  set: (partial: Partial<BrowserStoreState>) => void,
): Promise<void> {
  const prev = muteChains.get(tabId) ?? Promise.resolve();
  const task = prev.catch(() => undefined).then(async () => {
    const target = muteTarget.get(tabId);
    if (target === undefined) return;
    muteTarget.delete(tabId);
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || !tab.url || !tab.hasWebview) return;
    try {
      const actual = await browserSetMuted(tabId, target);
      // 等待期间用户又切了静音：不写回旧结果，由排队的下一个任务按最新目标收尾。
      if (muteTarget.has(tabId)) return;
      const current = get();
      const latest = current.tabs.find((item) => item.id === tabId);
      if (latest && latest.muted !== actual) {
        set({ tabs: patchTab(current.tabs, tabId, { muted: actual }) });
      }
    } catch (error) {
      if (muteTarget.has(tabId)) return;
      const current = get();
      const latest = current.tabs.find((item) => item.id === tabId);
      if (latest) {
        set({
          tabs: patchTab(current.tabs, tabId, { muted: !target }),
          notice: browserErrorMessage(error),
        });
      }
    }
  });
  muteChains.set(tabId, task);
  try {
    await task;
  } finally {
    if (muteChains.get(tabId) === task) muteChains.delete(tabId);
  }
}

export const useBrowserStore = create<BrowserStoreState>((set, get) => ({
  ...INITIAL_STATE,

  init: async () => {
    if (get().initialized || initStarted) return;
    initStarted = true;
    let tabs: BrowserTab[] = [];
    let groups: BrowserTabGroup[] = [];
    let activeId: string | null = null;
    try {
      const session = await browserSessionLoad();
      const usable = (session.tabs ?? []).filter(
        (tab) => typeof tab?.url === "string" && tab.url.trim().length > 0,
      );
      const restored = usable.map((tab) =>
        createRestoredTab(
          tab.url,
          tab.title ?? "",
          tab.zoom ?? 1,
          null,
          false,
          false,
          typeof tab.groupId === "string" && tab.groupId ? tab.groupId : null,
        ),
      );
      const activeIndex = Math.min(
        Math.max(0, Number.isFinite(session.activeIndex) ? session.activeIndex : 0),
        Math.max(0, restored.length - 1),
      );
      const restoredActiveId = restored[activeIndex]?.id ?? null;
      // 标签组归一化可能收拢非连续成员并重排标签，活动标签按 id 而非下标保留。
      const normalized = normalizeTabGroups(
        restored,
        Array.isArray(session.groups) ? session.groups : [],
        t("browser.tabGroupDefaultName"),
      );
      tabs = normalized.tabs;
      groups = normalized.groups;
      activeId = restoredActiveId;
    } catch {
      tabs = [];
      groups = [];
      activeId = null;
    }
    if (tabs.length === 0) {
      tabs = [createBlankTab()];
      groups = [];
      activeId = tabs[0]!.id;
    }
    if (!activeId || !tabs.some((tab) => tab.id === activeId)) {
      activeId = tabs[0]?.id ?? null;
    }
    let searchEngine: BrowserSearchEngineId = DEFAULT_SEARCH_ENGINE;
    try {
      const storedEngine = await browserSearchEngineGet();
      if (isSearchEngineId(storedEngine)) searchEngine = storedEngine;
    } catch {
      // 读取失败保持默认 Google
    }
    // 只有会话读取完成才标记 initialized：期间到达的「内嵌打开」请求在
    // BrowserPanel 看到 initialized=true 后消费，避免被这里的 set 覆盖。
    set({
      initialized: true,
      tabs,
      groups,
      activeId,
      searchEngine,
      resyncToken: get().resyncToken + 1,
    });
    void get().refreshDownloads();
    void get().refreshHistory();
  },

  applyTabUpdated: (payload) => {
    if (!payload || typeof payload.tabId !== "string") return;
    const state = get();
    const target = state.tabs.find((tab) => tab.id === payload.tabId);
    if (!target) return;
    const patch: Partial<BrowserTab> = {};
    if (payload.url !== undefined && payload.url !== "about:blank") patch.url = payload.url;
    if (payload.title !== undefined) patch.title = payload.title;
    if (payload.loading !== undefined) patch.loading = payload.loading;
    if (payload.canGoBack !== undefined) patch.canGoBack = payload.canGoBack;
    if (payload.canGoForward !== undefined) patch.canGoForward = payload.canGoForward;
    if (payload.favicon !== undefined) patch.favicon = payload.favicon;
    if (payload.playingAudio !== undefined) patch.playingAudio = payload.playingAudio;
    if (payload.muted !== undefined) patch.muted = payload.muted;
    // 新导航开始或 URL 变化时清除上一页的空白提示，等新页面加载完成后的探测结果
    if (payload.loading === true || (patch.url !== undefined && patch.url !== target.url)) {
      patch.blank = false;
    }
    if (Object.keys(patch).length === 0) return;
    const isActive = state.activeId === payload.tabId;
    const urlChanged = patch.url !== undefined && patch.url !== target.url;
    const next: Partial<BrowserStoreState> = { tabs: patchTab(state.tabs, payload.tabId, patch) };
    // 活动标签开始新导航 / URL 变化：旧的匹配与在途响应作废，计数清零；加载完成后重跑当前查询
    if (isActive && state.findOpen && (payload.loading === true || urlChanged)) {
      findSeq += 1;
      next.findCount = 0;
      next.findActive = -1;
    }
    set(next);
    if (isActive && state.findOpen && payload.loading === false && state.findQuery) {
      applyFindRequest(payload.tabId, state.findQuery, "new", get, set);
    }
    if (patch.url !== undefined || patch.title !== undefined) scheduleSessionSave();
  },

  applyPageBlank: (payload) => {
    if (!payload || typeof payload.tabId !== "string") return;
    const state = get();
    const target = state.tabs.find((tab) => tab.id === payload.tabId);
    if (!target || target.url !== payload.url) return;
    // 新导航进行中忽略迟到的空白报告，避免旧页面探测结果闪一下提示条
    if (payload.blank && target.loading) return;
    if (target.blank === payload.blank) return;
    set({ tabs: patchTab(state.tabs, payload.tabId, { blank: payload.blank }) });
  },

  dismissBlank: (tabId) => {
    const state = get();
    const target = state.tabs.find((tab) => tab.id === tabId);
    if (!target?.blank) return;
    set({ tabs: patchTab(state.tabs, tabId, { blank: false }) });
  },

  openRequestedTab: (url) => {
    if (!url) return;
    const previous = get();
    const resetFind = previous.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(previous.activeId);
    }
    const tab: BrowserTab = {
      ...createRestoredTab(url, hostHintOf(url)),
      loading: true,
    };
    set({
      tabs: [...previous.tabs, tab],
      activeId: tab.id,
      resyncToken: previous.resyncToken + 1,
      ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
    });
    scheduleSessionSave();
  },

  setDownloads: (records) => {
    set({ downloads: Array.isArray(records) ? records : [] });
  },

  refreshDownloads: async () => {
    try {
      const records = await browserListDownloads();
      if (get().initialized) set({ downloads: records });
    } catch {
      // 下载列表读取失败不影响浏览；保留已有记录
    }
  },

  clearDownloads: async () => {
    try {
      const records = await browserClearDownloads();
      set({ downloads: records });
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  cancelDownload: async (id) => {
    try {
      await browserCancelDownload(id);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  openDownload: async (path) => {
    try {
      await browserOpenDownload(path);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  revealDownload: async (path) => {
    try {
      await browserRevealDownload(path);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  setHistory: (entries) => {
    set({ history: Array.isArray(entries) ? entries : [] });
  },

  refreshHistory: async () => {
    try {
      const entries = await browserHistoryList();
      if (get().initialized) set({ history: entries });
    } catch {
      // 历史读取失败不影响浏览；保留已有记录
    }
  },

  clearHistory: async () => {
    try {
      const entries = await browserHistoryClear();
      set({ history: entries });
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  setNotice: (message) => set({ notice: message }),

  applyExternalOpen: (payload) => {
    if (payload.reason === "google-signin") {
      set({
        notice: t(
          payload.opened
            ? "browser.googleSigninExternal"
            : "browser.googleSigninExternalFailed",
        ),
      });
    }
  },

  requestAddressFocus: () =>
    set((state) => ({ focusAddressRequest: state.focusAddressRequest + 1 })),

  openDevtools: async () => {
    const tab = activeTabOf(get());
    if (!tab?.hasWebview) return;
    try {
      await browserOpenDevtools(tab.id);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  handleShortcut: (request) => {
    const state = get();
    const activeId = state.activeId;
    if (!activeId) return;
    if (request.tabId && request.tabId !== activeId) return;
    switch (request.action) {
      case "new-tab":
        get().newTab();
        break;
      case "close-tab":
        void get().closeTab(activeId);
        break;
      case "reopen-tab":
        get().reopenClosedTab();
        break;
      case "focus-address":
        get().requestAddressFocus();
        break;
      case "reload":
        void get().reloadTab(activeId);
        break;
      case "stop":
        // 查找条打开时 Esc 优先关闭查找条，其次才是停止加载（两条快捷键路径共用）
        if (state.findOpen) get().closeFind();
        else if (activeTabOf(state)?.loading) void get().stop();
        break;
      case "find":
        get().openFind();
        break;
      case "find-next":
        if (state.findOpen && state.findQuery) get().findNext();
        break;
      case "find-prev":
        if (state.findOpen && state.findQuery) get().findPrev();
        break;
      case "back":
        void get().back();
        break;
      case "forward":
        void get().forward();
        break;
      case "next-tab":
      case "prev-tab": {
        const total = state.tabs.length;
        if (total <= 1) break;
        const index = state.tabs.findIndex((tab) => tab.id === activeId);
        if (index < 0) break;
        const next = tabCycleIndex(index, total, request.action === "next-tab" ? 1 : -1);
        const target = state.tabs[next];
        if (target) get().activateTab(target.id);
        break;
      }
      case "select-tab": {
        const rawIndex = Number.isInteger(request.index) ? (request.index as number) : 0;
        if (rawIndex < 0) break;
        // Ctrl+1…9 按可视槽位计数：折叠组整体占一槽（激活其当前/首成员并展开），展开组内标签各占一槽。
        // Ctrl+9（index 8）切到最后一个槽位（槽位不足 9 个时也成立）；Ctrl+1…8 越界忽略。
        const slots = selectableTabSlots(state.tabs, state.groups, activeId);
        const slot = rawIndex === 8 ? slots[slots.length - 1] : slots[rawIndex];
        if (slot) get().activateTab(slot.tabId);
        break;
      }
      case "zoom-in":
      case "zoom-out":
      case "zoom-reset": {
        const tab = activeTabOf(state);
        if (!tab) break;
        void get().setZoom(zoomFactorForShortcut(tab.zoom, request.action));
        break;
      }
      case "open-devtools":
        void get().openDevtools();
        break;
      default:
        break;
    }
  },

  handleContextMenuAction: async (payload) => {
    const state = get();
    const activeId = state.activeId;
    // 子 WebView 右键只会发生在当前活动标签；过期/后台事件忽略。
    if (!activeId || !payload || payload.tabId !== activeId) return;

    const openUrl = contextMenuOpenTabUrl(payload);
    if (openUrl) {
      get().openRequestedTab(openUrl);
      return;
    }

    const shortcut = contextMenuShortcutAction(payload.action);
    if (shortcut) {
      get().handleShortcut({ action: shortcut, tabId: payload.tabId });
      return;
    }

    const copyUrl = contextMenuCopyUrl(payload, activeTabOf(state)?.url);
    if (!copyUrl) return;
    const ok = await copyText(copyUrl);
    if (!ok) set({ notice: t("browser.copyFailed") });
  },

  openFind: () => {
    const state = get();
    const tab = activeTabOf(state);
    // 空白起始页 / 尚无子 WebView：没有页面可查，忽略
    if (!tab || !tab.hasWebview || !tab.url) return;
    set({
      findOpen: true,
      findFocusRequest: state.findFocusRequest + 1,
    });
    // 关闭查找条会清掉页面高亮；再次打开且保留着查询时自动重搜刷新
    if (state.findQuery) applyFindRequest(tab.id, state.findQuery, "new", get, set);
  },

  setFindQuery: (query) => {
    const state = get();
    const tab = activeTabOf(state);
    const next = String(query ?? "");
    if (!tab || !tab.hasWebview) {
      set({ findQuery: next });
      return;
    }
    if (!next) {
      findSeq += 1;
      set({ findQuery: "", findCount: 0, findActive: -1 });
      clearFindHighlight(tab.id);
      return;
    }
    set({ findQuery: next });
    applyFindRequest(tab.id, next, "new", get, set);
  },

  findNext: () => {
    const state = get();
    const tab = activeTabOf(state);
    if (!state.findOpen || !state.findQuery || !tab?.hasWebview) return;
    applyFindRequest(tab.id, state.findQuery, "next", get, set);
  },

  findPrev: () => {
    const state = get();
    const tab = activeTabOf(state);
    if (!state.findOpen || !state.findQuery || !tab?.hasWebview) return;
    applyFindRequest(tab.id, state.findQuery, "prev", get, set);
  },

  closeFind: (options) => {
    const state = get();
    if (!state.findOpen) return;
    findSeq += 1;
    const restoreFocus = options?.restoreFocus !== false;
    const tab = activeTabOf(state);
    set({ findOpen: false, findCount: 0, findActive: -1 });
    if (tab?.hasWebview) {
      clearFindHighlight(tab.id);
      if (restoreFocus) void focusNativeQuietly(tab.id);
    }
  },

  newTab: () => {
    const previous = get();
    const resetFind = previous.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(previous.activeId);
    }
    const tab = createBlankTab();
    set({
      tabs: [...previous.tabs, tab],
      activeId: tab.id,
      resyncToken: previous.resyncToken + 1,
      ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
    });
    scheduleSessionSave();
    return tab.id;
  },

  activateTab: (id) => {
    const state = get();
    const target = state.tabs.find((tab) => tab.id === id);
    if (!target) return;
    // 激活目标位于折叠组内时自动展开该组（悬停列表 / 快捷键 / 邻居回退统一走这里）。
    const targetGroup = target.groupId
      ? state.groups.find((group) => group.id === target.groupId)
      : undefined;
    const groups = targetGroup?.collapsed
      ? state.groups.map((group) =>
          group.id === targetGroup.id ? { ...group, collapsed: false } : group,
        )
      : state.groups;
    if (state.activeId === id) {
      if (groups !== state.groups) {
        set({ groups });
        scheduleSessionSave();
      }
      return;
    }
    const resetFind = state.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(state.activeId);
    }
    set({
      activeId: id,
      groups,
      resyncToken: state.resyncToken + 1,
      ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
    });
    scheduleSessionSave();
  },

  closeTab: async (id) => {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0 || closingTabIds.has(id)) return;
    closingTabIds.add(id);
    const closingTab = state.tabs[index]!;
    // 同步入栈：保证关闭 IPC 尚未返回时立刻按 Ctrl+Shift+T 也能恢复；空白起始页不入栈。
    if (closedEntryOf(closingTab)) {
      set({ closedTabs: appendClosedTabs(state.closedTabs, [closingTab]) });
    }
    const closingActive = state.activeId === id;
    const resetFind = closingActive && state.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(id);
    }
    try {
      try {
        await browserCloseTab(id);
      } catch {
        // 子 WebView 可能已不存在；本地状态仍要关闭标签
      }
      const current = get();
      const remaining = current.tabs.filter((tab) => tab.id !== id);
      if (remaining.length === 0) {
        const blank = createBlankTab();
        set({
          tabs: [blank],
          groups: [],
          activeId: blank.id,
          resyncToken: current.resyncToken + 1,
          ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
        });
        scheduleSessionSave();
        return;
      }
      let activeId = current.activeId;
      // 仅当 active 仍是正在关闭的标签或已不存在时才回退到邻居：等待关闭 IPC 期间用户可能
      // 已切换标签或用 Ctrl+Shift+T 恢复了新标签，不覆盖用户的新选择。
      if (!activeId || !remaining.some((tab) => tab.id === activeId)) {
        activeId = remaining[Math.min(index, remaining.length - 1)]!.id;
      }
      const settled = settleTabGroups(
        remaining,
        current.groups,
        activeId,
        activeId !== current.activeId,
      );
      set({
        tabs: settled.tabs,
        groups: settled.groups,
        activeId,
        resyncToken: current.resyncToken + 1,
        ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
      });
      scheduleSessionSave();
    } finally {
      closingTabIds.delete(id);
    }
  },

  closeOtherTabs: async (id) => {
    const state = get();
    if (!state.tabs.some((tab) => tab.id === id)) return;
    const others = state.tabs.filter((tab) => tab.id !== id && !closingTabIds.has(tab.id));
    if (others.length === 0) return;
    others.forEach((tab) => closingTabIds.add(tab.id));
    // 批量关闭按标签栏从左到右入栈，连续 Ctrl+Shift+T 先恢复最右侧再向左。
    if (others.some((tab) => closedEntryOf(tab))) {
      set({ closedTabs: appendClosedTabs(state.closedTabs, others) });
    }
    const resetFind = state.findOpen && state.activeId !== id;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(state.activeId);
    }
    try {
      await Promise.all(others.map((tab) => browserCloseTab(tab.id).catch(() => undefined)));
      const current = get();
      const target = current.tabs.find((tab) => tab.id === id);
      if (!target) return;
      const settled = settleTabGroups([target], current.groups, id);
      set({
        tabs: settled.tabs,
        groups: settled.groups,
        activeId: id,
        resyncToken: current.resyncToken + 1,
        ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
      });
      scheduleSessionSave();
    } finally {
      others.forEach((tab) => closingTabIds.delete(tab.id));
    }
  },

  closeTabsToRight: async (id) => {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const closing = state.tabs
      .slice(index + 1)
      .filter((tab) => !closingTabIds.has(tab.id));
    if (closing.length === 0) return;
    closing.forEach((tab) => closingTabIds.add(tab.id));
    const closingIds = new Set(closing.map((tab) => tab.id));
    if (closing.some((tab) => closedEntryOf(tab))) {
      set({ closedTabs: appendClosedTabs(state.closedTabs, closing) });
    }
    const resetFind = state.findOpen && state.activeId !== null && closingIds.has(state.activeId);
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(state.activeId);
    }
    try {
      await Promise.all(closing.map((tab) => browserCloseTab(tab.id).catch(() => undefined)));
      const current = get();
      const remaining = current.tabs.filter((tab) => !closingIds.has(tab.id));
      const activeId =
        current.activeId && remaining.some((tab) => tab.id === current.activeId)
          ? current.activeId
          : id;
      const settled = settleTabGroups(
        remaining,
        current.groups,
        activeId,
        activeId !== current.activeId,
      );
      set({
        tabs: settled.tabs,
        groups: settled.groups,
        activeId,
        resyncToken: current.resyncToken + 1,
        ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
      });
      scheduleSessionSave();
    } finally {
      closing.forEach((tab) => closingTabIds.delete(tab.id));
    }
  },

  reopenClosedTab: () => {
    const state = get();
    if (!state.initialized || state.closedTabs.length === 0) return null;
    const entry = state.closedTabs[state.closedTabs.length - 1]!;
    const closedTabs = state.closedTabs.slice(0, -1);
    const restored = createRestoredTab(
      entry.url,
      entry.title,
      entry.zoom,
      entry.favicon,
      true,
      entry.muted,
    );
    const resetFind = state.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(state.activeId);
    }
    // 关闭最后一个网页标签后只剩一个未使用的空白占位页：直接替换它，避免多留一个空白标签。
    const onlyBlank =
      state.tabs.length === 1 && state.tabs[0]!.url === null && !state.tabs[0]!.hasWebview;
    set({
      closedTabs,
      tabs: onlyBlank ? [restored] : [...state.tabs, restored],
      groups: onlyBlank ? [] : state.groups,
      activeId: restored.id,
      resyncToken: state.resyncToken + 1,
      ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
    });
    scheduleSessionSave();
    return restored.id;
  },

  moveTab: (sourceId, targetId) => {
    const state = get();
    const from = state.tabs.findIndex((tab) => tab.id === sourceId);
    const to = state.tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const source = state.tabs[from]!;
    const target = state.tabs[to]!;
    // v24 最小边界：只允许同组内或散标签之间拖拽排序；跨组边界（加入/移出组）走右键菜单，
    // 保证「同组成员在扁平数组中连续」的不变量不被拖拽打散。
    if ((source.groupId ?? null) !== (target.groupId ?? null)) return;
    const next = state.tabs.slice();
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    set({ tabs: next });
    scheduleSessionSave();
  },

  moveTabAtIndex: (sourceId, index) => {
    const state = get();
    const from = state.tabs.findIndex((tab) => tab.id === sourceId);
    if (from < 0) return;
    const next = state.tabs.slice();
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    const clamped = Math.max(0, Math.min(index, next.length));
    next.splice(clamped, 0, moved);
    set({ tabs: next });
    scheduleSessionSave();
  },

  createTabGroup: (tabId) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return null;
    if (tab.groupId) return tab.groupId;
    if (state.groups.length >= MAX_TAB_GROUPS) {
      set({ notice: t("browser.tabGroupLimitReached", { max: MAX_TAB_GROUPS }) });
      return null;
    }
    const baseName = t("browser.tabGroupDefaultName");
    const group: BrowserTabGroup = {
      id: nextTabGroupId(),
      name: nextTabGroupName(state.groups, baseName),
      color: nextTabGroupColor(state.groups),
      collapsed: false,
    };
    const settled = normalizeTabGroups(
      state.tabs.map((item) => (item.id === tabId ? { ...item, groupId: group.id } : item)),
      [...state.groups, group],
      baseName,
    );
    set({ tabs: settled.tabs, groups: settled.groups, notice: null });
    scheduleSessionSave();
    return group.id;
  },

  addTabToGroup: (tabId, groupId) => {
    const state = get();
    if (!state.groups.some((group) => group.id === groupId)) return;
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || tab.groupId === groupId) return;
    const settled = normalizeTabGroups(
      state.tabs.map((item) => (item.id === tabId ? { ...item, groupId } : item)),
      state.groups,
      t("browser.tabGroupDefaultName"),
    );
    set({ tabs: settled.tabs, groups: settled.groups });
    scheduleSessionSave();
  },

  removeTabFromGroup: (tabId) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab?.groupId) return;
    const settled = normalizeTabGroups(
      state.tabs.map((item) => (item.id === tabId ? { ...item, groupId: null } : item)),
      state.groups,
      t("browser.tabGroupDefaultName"),
    );
    set({ tabs: settled.tabs, groups: settled.groups });
    scheduleSessionSave();
  },

  renameTabGroup: (groupId, name) => {
    const trimmed = normalizeTabGroupName(name);
    const state = get();
    if (!trimmed || !state.groups.some((group) => group.id === groupId)) return;
    set({
      groups: state.groups.map((group) =>
        group.id === groupId ? { ...group, name: trimmed } : group,
      ),
    });
    scheduleSessionSave();
  },

  setTabGroupColor: (groupId, color) => {
    if (!isTabGroupColor(color)) return;
    const state = get();
    if (!state.groups.some((group) => group.id === groupId)) return;
    set({
      groups: state.groups.map((group) =>
        group.id === groupId ? { ...group, color } : group,
      ),
    });
    scheduleSessionSave();
  },

  toggleTabGroupCollapsed: (groupId) => {
    const state = get();
    if (!state.groups.some((group) => group.id === groupId)) return;
    set({
      groups: state.groups.map((group) =>
        group.id === groupId ? { ...group, collapsed: !group.collapsed } : group,
      ),
    });
    scheduleSessionSave();
  },

  ungroupTabGroup: (groupId) => {
    const state = get();
    if (!state.groups.some((group) => group.id === groupId)) return;
    const settled = normalizeTabGroups(
      state.tabs.map((tab) => (tab.groupId === groupId ? { ...tab, groupId: null } : tab)),
      state.groups.filter((group) => group.id !== groupId),
      t("browser.tabGroupDefaultName"),
    );
    set({ tabs: settled.tabs, groups: settled.groups });
    scheduleSessionSave();
  },

  closeTabGroup: async (groupId) => {
    const state = get();
    if (!state.groups.some((group) => group.id === groupId)) return;
    const members = state.tabs.filter(
      (tab) => tab.groupId === groupId && !closingTabIds.has(tab.id),
    );
    if (members.length === 0) {
      set({ groups: state.groups.filter((group) => group.id !== groupId) });
      scheduleSessionSave();
      return;
    }
    members.forEach((tab) => closingTabIds.add(tab.id));
    const closingIds = new Set(members.map((tab) => tab.id));
    const closable = members.filter((tab) => closedEntryOf(tab));
    if (closable.length > 0) {
      set({ closedTabs: appendClosedTabs(state.closedTabs, closable) });
    }
    const activeClosing = state.activeId !== null && closingIds.has(state.activeId);
    const resetFind = activeClosing && state.findOpen;
    if (resetFind) {
      findSeq += 1;
      clearFindHighlight(state.activeId);
    }
    // 预先记录组块左右两侧最近的散标签作为活动标签回退候选（组块内标签都会关闭）。
    let firstIndex = state.tabs.length;
    let lastIndex = -1;
    state.tabs.forEach((tab, index) => {
      if (closingIds.has(tab.id)) {
        firstIndex = Math.min(firstIndex, index);
        lastIndex = Math.max(lastIndex, index);
      }
    });
    const rightFallback =
      state.tabs.slice(lastIndex + 1).find((tab) => !closingIds.has(tab.id)) ?? null;
    const leftFallback =
      state.tabs
        .slice(0, Math.max(0, firstIndex))
        .reverse()
        .find((tab) => !closingIds.has(tab.id)) ?? null;
    try {
      await Promise.all(members.map((tab) => browserCloseTab(tab.id).catch(() => undefined)));
      const current = get();
      const remaining = current.tabs.filter((tab) => !closingIds.has(tab.id));
      if (remaining.length === 0) {
        const blank = createBlankTab();
        set({
          tabs: [blank],
          groups: [],
          activeId: blank.id,
          resyncToken: current.resyncToken + 1,
          ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
        });
        scheduleSessionSave();
        return;
      }
      const remainingIds = new Set(remaining.map((tab) => tab.id));
      let activeId =
        current.activeId && remainingIds.has(current.activeId) ? current.activeId : null;
      if (!activeId) {
        const right = rightFallback && remainingIds.has(rightFallback.id) ? rightFallback : null;
        const left = leftFallback && remainingIds.has(leftFallback.id) ? leftFallback : null;
        activeId = (right ?? left ?? remaining[0]!).id;
      }
      const settled = settleTabGroups(
        remaining,
        current.groups.filter((group) => group.id !== groupId),
        activeId,
        activeId !== current.activeId,
      );
      set({
        tabs: settled.tabs,
        groups: settled.groups,
        activeId,
        resyncToken: current.resyncToken + 1,
        ...(resetFind ? { findOpen: false, findQuery: "", findCount: 0, findActive: -1 } : {}),
      });
      scheduleSessionSave();
    } finally {
      members.forEach((tab) => closingTabIds.delete(tab.id));
    }
  },

  activateGroupTab: (groupId, tabId) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === tabId);
    const group = state.groups.find((item) => item.id === groupId);
    if (!tab || !group || tab.groupId !== groupId) return;
    if (group.collapsed) {
      set({
        groups: state.groups.map((item) =>
          item.id === groupId ? { ...item, collapsed: false } : item,
        ),
      });
      scheduleSessionSave();
    }
    if (get().activeId !== tabId) get().activateTab(tabId);
  },

  reloadTab: async (id) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (!tab?.hasWebview) return;
    set({ tabs: patchTab(state.tabs, id, { loading: true, blank: false }) });
    try {
      await browserReload(id);
    } catch (error) {
      set({
        tabs: patchTab(get().tabs, id, { loading: false }),
        notice: browserErrorMessage(error),
      });
    }
  },

  setZoom: async (factor) => {
    const state = get();
    const active = activeTabOf(state);
    if (!active) return;
    const next = normalizeZoom(factor);
    set({ tabs: patchTab(state.tabs, active.id, { zoom: next }) });
    scheduleSessionSave();
    if (!active.hasWebview) return;
    try {
      await browserSetZoom(active.id, next);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  setSearchEngine: async (engine) => {
    if (!isSearchEngineId(engine)) return;
    const state = get();
    if (state.searchEngine === engine) return;
    const previous = state.searchEngine;
    const seq = ++searchEngineSeq;
    set({ searchEngine: engine });
    const task = searchEngineWriteQueue.catch(() => undefined).then(async () => {
      try {
        const actual = await browserSearchEngineSet(engine);
        if (seq !== searchEngineSeq) return;
        const normalized = isSearchEngineId(actual) ? actual : engine;
        if (get().searchEngine !== normalized) set({ searchEngine: normalized });
      } catch (error) {
        if (seq !== searchEngineSeq) return;
        if (get().searchEngine === engine) {
          set({ searchEngine: previous, notice: browserErrorMessage(error) });
        }
      }
    });
    searchEngineWriteQueue = task;
    await task;
  },

  setTabMuted: async (tabId, muted) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || !tab.url || tab.muted === muted) return;
    set({ tabs: patchTab(state.tabs, tabId, { muted }) });
    if (!tab.hasWebview) return;
    muteTarget.set(tabId, muted);
    await runMuteQueue(tabId, get, set);
  },

  toggleTabMuted: async (tabId) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || !tab.url) return;
    await get().setTabMuted(tabId, !tab.muted);
  },

  submitNavigation: async (input) => {
    const engine = get().searchEngine;
    const resolved = await browserResolveInput(input, engine);
    const state = get();
    let active = activeTabOf(state);
    if (!active) {
      const blank = createBlankTab();
      set({
        tabs: [...state.tabs, blank],
        activeId: blank.id,
        notice: null,
      });
      active = blank;
    }
    const target = active;
    const hadWebview = target.hasWebview;
    set({
      tabs: patchTab(get().tabs, target.id, {
        url: resolved,
        title: hadWebview ? target.title : hostHintOf(resolved),
        loading: true,
        blank: false,
      }),
      notice: null,
      resyncToken: get().resyncToken + 1,
    });
    if (hadWebview) {
      try {
        await browserNavigate(target.id, resolved);
      } catch (error) {
        set({
          tabs: patchTab(get().tabs, target.id, { loading: false }),
          notice: browserErrorMessage(error),
        });
        throw error;
      }
    }
    scheduleSessionSave();
  },

  back: async () => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserBack(active.id);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  forward: async () => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserForward(active.id);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  reload: async () => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    await get().reloadTab(active.id);
  },

  stop: async () => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserStop(active.id);
    } catch (error) {
      set({ notice: browserErrorMessage(error) });
    }
  },

  focusActive: async () => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserFocus(active.id);
    } catch {
      // 聚焦失败不影响浏览
    }
  },

  ensureActiveNative: async (bounds, options) => {
    const preserveHostFocus = options?.preserveHostFocus === true;
    const state = get();
    const tab = activeTabOf(state);
    if (!tab || !tab.url) {
      // 空白起始页：隐藏并挂起所有原生子 WebView，避免旧页盖住起始页并释放后台内存
      await browserHideAll(true).catch(() => undefined);
      return;
    }
    if (tab.hasWebview) {
      try {
        await browserActivateTab(tab.id, bounds);
      } catch (error) {
        set({ notice: browserErrorMessage(error) });
        return;
      }
      // 激活已有页面后把键盘焦点交给子 WebView，避免地址栏 blur 后按键无响应；
      // 但主页面输入框仍在编辑（如关闭地址建议）时保留输入焦点。
      if (!preserveHostFocus) await focusNativeQuietly(tab.id);
      return;
    }
    if (openingIds.has(tab.id)) return;
    openingIds.add(tab.id);
    try {
      const info = await browserOpenTab({
        tabId: tab.id,
        url: tab.url,
        bounds,
        active: true,
      });
      const latest = get();
      set({
        tabs: patchTab(latest.tabs, tab.id, {
          hasWebview: true,
          loading: info.loading,
          url: info.url || tab.url,
          title: latest.tabs.find((t) => t.id === tab.id)?.title || info.title || hostHintOf(tab.url),
          canGoBack: info.canGoBack,
          canGoForward: info.canGoForward,
        }),
        resyncToken: latest.resyncToken + 1,
      });
      // 创建期间可能调整过缩放或切换过标签：先应用当前标签记录的缩放
      const openedZoom = get().tabs.find((item) => item.id === tab.id)?.zoom ?? 1;
      if (openedZoom !== 1) {
        try {
          await browserSetZoom(tab.id, openedZoom);
        } catch {
          // 缩放失败不影响浏览
        }
      }
      // 创建期间可能切换过静音：按当前标签记录的期望状态应用（无 WebView 时先静音的后台恢复标签在此生效）
      const openedMuted = get().tabs.find((item) => item.id === tab.id)?.muted ?? false;
      if (openedMuted) {
        try {
          await browserSetMuted(tab.id, true);
        } catch {
          // 静音失败不影响浏览
        }
      }
      // 创建期间用户可能已切走：隐藏刚创建的子 WebView，等待页面 effect 重新同步
      if (get().activeId !== tab.id) {
        await browserHideAll().catch(() => undefined);
        set({ resyncToken: get().resyncToken + 1 });
      } else if (!preserveHostFocus) {
        await focusNativeQuietly(tab.id);
      }
    } catch (error) {
      set({
        notice: browserErrorMessage(error),
        tabs: patchTab(get().tabs, tab.id, { loading: false }),
      });
    } finally {
      openingIds.delete(tab.id);
    }
  },

  prewarmRestoredTabs: async (bounds) => {
    // 每次调用开启新代次：旧循环在下一个检查点退出，避免离开模块后仍继续创建隐藏 WebView。
    prewarmEpoch += 1;
    const epoch = prewarmEpoch;
    const initial = get();
    const activeIndex = initial.tabs.findIndex((tab) => tab.id === initial.activeId);
    const pending = initial.tabs
      .map((tab, index) => ({ tab, index }))
      .filter(({ tab }) => Boolean(tab.url) && !tab.hasWebview)
      .sort(
        (a, b) =>
          Math.abs(a.index - activeIndex) - Math.abs(b.index - activeIndex) || a.index - b.index,
      )
      .slice(0, MAX_PREWARM_TABS);
    for (let i = 0; i < pending.length; i += 1) {
      if (epoch !== prewarmEpoch) return;
      const candidateId = pending[i].tab.id;
      const live = get();
      const tab = live.tabs.find((item) => item.id === candidateId);
      if (!tab || !tab.url || tab.hasWebview || live.activeId === tab.id || openingIds.has(tab.id)) {
        continue;
      }
      openingIds.add(tab.id);
      try {
        const info = await browserOpenTab({ tabId: tab.id, url: tab.url, bounds, active: false });
        const latest = get();
        if (epoch !== prewarmEpoch || !latest.tabs.some((item) => item.id === tab.id)) {
          // 预热已停止（离开模块/被弹层遮挡）或标签已关闭：回收刚创建的隐藏 WebView，并让页面重新同步。
          void browserCloseTab(tab.id).catch(() => undefined);
          set({ resyncToken: get().resyncToken + 1 });
          if (epoch !== prewarmEpoch) return;
          continue;
        }
        set({
          tabs: patchTab(latest.tabs, tab.id, {
            hasWebview: true,
            loading: info.loading,
            url: info.url || tab.url,
            title:
              latest.tabs.find((item) => item.id === tab.id)?.title ||
              info.title ||
              hostHintOf(tab.url),
            canGoBack: info.canGoBack,
            canGoForward: info.canGoForward,
          }),
        });
        // 恢复标签可能带非默认缩放：预建的隐藏 WebView 同步应用。
        const openedZoom = get().tabs.find((item) => item.id === tab.id)?.zoom ?? 1;
        if (openedZoom !== 1) {
          try {
            await browserSetZoom(tab.id, openedZoom);
          } catch {
            // 缩放失败不影响浏览
          }
        }
      } catch {
        // 预建失败保持 hasWebview=false：用户点开该标签时由 ensureActiveNative 重试并提示
      } finally {
        openingIds.delete(tab.id);
      }
      if (i < pending.length - 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, PREWARM_GAP_MS));
      }
    }
  },

  stopPrewarm: () => {
    prewarmEpoch += 1;
  },

  setActiveBounds: async (bounds) => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserSetBounds(active.id, bounds);
    } catch {
      // 边界同步失败会在下次窗口变化/重新激活时重试
    }
  },

  hideNative: async (suspend = false) => {
    await browserHideAll(suspend).catch(() => undefined);
  },
}));

/** 防抖保存会话（标签集合 / 激活标签变化后调用）。 */
export function scheduleSessionSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushBrowserSession();
  }, SESSION_SAVE_DEBOUNCE_MS);
}

/** 立即落库当前标签页会话（离开模块 / 页面隐藏 / beforeunload 时调用）。 */
export async function flushBrowserSession(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const state = useBrowserStore.getState();
  if (!state.initialized) return;
  const saved = state.tabs.filter(
    (tab): tab is BrowserTab & { url: string } => typeof tab.url === "string" && tab.url.length > 0,
  );
  const normalized = normalizeTabGroups(saved, state.groups, t("browser.tabGroupDefaultName"));
  const activeIndex = normalized.tabs.findIndex((tab) => tab.id === state.activeId);
  try {
    await browserSessionSave(
      normalized.tabs.map((tab) => ({
        url: tab.url,
        title: tab.title,
        zoom: tab.zoom,
        ...(tab.groupId ? { groupId: tab.groupId } : {}),
      })),
      normalized.groups,
      Math.max(0, activeIndex),
    );
  } catch {
    // 会话保存失败不打断浏览；下次标签变化会再尝试
  }
}

/** 测试用：清理防抖定时器并重置 store。 */
export function __resetBrowserStoreForTests(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  openingIds.clear();
  closingTabIds.clear();
  muteTarget.clear();
  muteChains.clear();
  searchEngineSeq = 0;
  prewarmEpoch = 0;
  searchEngineWriteQueue = Promise.resolve();
  initStarted = false;
  tabSeq = 0;
  groupSeq = 0;
  findSeq = 0;
  useBrowserStore.setState({ ...INITIAL_STATE, closedTabs: [] });
}
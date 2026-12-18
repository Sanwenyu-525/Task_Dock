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
  browserClearDownloads,
  browserCloseTab,
  browserForward,
  browserFocus,
  browserHideAll,
  browserHistoryClear,
  browserHistoryList,
  browserListDownloads,
  browserNavigate,
  browserOpenDownload,
  browserOpenTab,
  browserReload,
  browserRevealDownload,
  browserResolveInput,
  browserSessionLoad,
  browserSessionSave,
  browserSetBounds,
  browserSetZoom,
  browserStop,
  type BrowserBounds,
  type BrowserDownloadRecord,
  type BrowserHistoryEntry,
  type BrowserTabUpdatedPayload,
} from "../../lib/browser";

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
  /** 页面缩放因子（1 = 100%，范围 0.5–2.0，仅本会话内保存）。 */
  zoom: number;
}

export const SESSION_SAVE_DEBOUNCE_MS = 400;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;

/** 归一化缩放因子：非有限值回退 1，限幅到 [ZOOM_MIN, ZOOM_MAX] 并保留两位小数。 */
export function normalizeZoom(factor: number): number {
  if (!Number.isFinite(factor)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(factor * 100) / 100));
}

let tabSeq = 0;
let initStarted = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const openingIds = new Set<string>();

function nextTabId(): string {
  tabSeq += 1;
  return `t${Date.now().toString(36)}${tabSeq.toString(36)}`;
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
    zoom: 1,
  };
}

function createRestoredTab(url: string, title: string, zoom = 1): BrowserTab {
  return {
    id: nextTabId(),
    url,
    title: title || hostHintOf(url),
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hasWebview: false,
    zoom: normalizeZoom(zoom),
  };
}

interface BrowserStoreState {
  initialized: boolean;
  tabs: BrowserTab[];
  activeId: string | null;
  downloads: BrowserDownloadRecord[];
  /** 持久化浏览历史（最新在前），由后端在页面加载/标题变化时写入并推送。 */
  history: BrowserHistoryEntry[];
  /** 最近一次可恢复失败/提示文案（地址栏输入错误等）。 */
  notice: string | null;
  /** 原生视图重新同步令牌（异步创建/关闭/切换后触发页面 effect 重新校准显隐）。 */
  resyncToken: number;

  init: () => Promise<void>;
  applyTabUpdated: (payload: BrowserTabUpdatedPayload) => void;
  openRequestedTab: (url: string) => void;
  setDownloads: (records: BrowserDownloadRecord[]) => void;
  refreshDownloads: () => Promise<void>;
  clearDownloads: () => Promise<void>;
  openDownload: (path: string) => Promise<void>;
  revealDownload: (path: string) => Promise<void>;
  setHistory: (entries: BrowserHistoryEntry[]) => void;
  refreshHistory: () => Promise<void>;
  clearHistory: () => Promise<void>;
  setNotice: (message: string | null) => void;

  newTab: () => string;
  activateTab: (id: string) => void;
  closeTab: (id: string) => Promise<void>;
  closeOtherTabs: (id: string) => Promise<void>;
  closeTabsToRight: (id: string) => Promise<void>;
  moveTab: (sourceId: string, targetId: string) => void;
  reloadTab: (id: string) => Promise<void>;
  setZoom: (factor: number) => Promise<void>;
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
  hideNative: () => Promise<void>;
}

const INITIAL_STATE = {
  initialized: false,
  tabs: [] as BrowserTab[],
  activeId: null as string | null,
  downloads: [] as BrowserDownloadRecord[],
  history: [] as BrowserHistoryEntry[],
  notice: null as string | null,
  resyncToken: 0,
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

export const useBrowserStore = create<BrowserStoreState>((set, get) => ({
  ...INITIAL_STATE,

  init: async () => {
    if (get().initialized || initStarted) return;
    initStarted = true;
    let tabs: BrowserTab[] = [];
    let activeIndex = 0;
    try {
      const session = await browserSessionLoad();
      const usable = (session.tabs ?? []).filter(
        (tab) => typeof tab?.url === "string" && tab.url.trim().length > 0,
      );
      tabs = usable.map((tab) => createRestoredTab(tab.url, tab.title ?? "", tab.zoom ?? 1));
      activeIndex = Math.min(
        Math.max(0, Number.isFinite(session.activeIndex) ? session.activeIndex : 0),
        Math.max(0, tabs.length - 1),
      );
    } catch {
      tabs = [];
    }
    if (tabs.length === 0) tabs = [createBlankTab()];
    const activeId = tabs[activeIndex]?.id ?? tabs[0]?.id ?? null;
    // 只有会话读取完成才标记 initialized：期间到达的「内嵌打开」请求在
    // BrowserPanel 看到 initialized=true 后消费，避免被这里的 set 覆盖。
    set({ initialized: true, tabs, activeId, resyncToken: get().resyncToken + 1 });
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
    if (Object.keys(patch).length === 0) return;
    set({ tabs: patchTab(state.tabs, payload.tabId, patch) });
    if (patch.url !== undefined || patch.title !== undefined) scheduleSessionSave();
  },

  openRequestedTab: (url) => {
    if (!url) return;
    const tab: BrowserTab = {
      ...createRestoredTab(url, hostHintOf(url)),
      loading: true,
    };
    set({
      tabs: [...get().tabs, tab],
      activeId: tab.id,
      resyncToken: get().resyncToken + 1,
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

  newTab: () => {
    const tab = createBlankTab();
    set({
      tabs: [...get().tabs, tab],
      activeId: tab.id,
      resyncToken: get().resyncToken + 1,
    });
    scheduleSessionSave();
    return tab.id;
  },

  activateTab: (id) => {
    const state = get();
    if (state.activeId === id || !state.tabs.some((tab) => tab.id === id)) return;
    set({ activeId: id, resyncToken: state.resyncToken + 1 });
    scheduleSessionSave();
  },

  closeTab: async (id) => {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const closingActive = state.activeId === id;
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
        activeId: blank.id,
        resyncToken: current.resyncToken + 1,
      });
      scheduleSessionSave();
      return;
    }
    let activeId = current.activeId;
    if (closingActive || !remaining.some((tab) => tab.id === activeId)) {
      activeId = remaining[Math.min(index, remaining.length - 1)]!.id;
    }
    set({ tabs: remaining, activeId, resyncToken: current.resyncToken + 1 });
    scheduleSessionSave();
  },

  closeOtherTabs: async (id) => {
    const state = get();
    if (!state.tabs.some((tab) => tab.id === id)) return;
    const others = state.tabs.filter((tab) => tab.id !== id);
    if (others.length === 0) return;
    await Promise.all(others.map((tab) => browserCloseTab(tab.id).catch(() => undefined)));
    const current = get();
    const target = current.tabs.find((tab) => tab.id === id);
    if (!target) return;
    set({ tabs: [target], activeId: id, resyncToken: current.resyncToken + 1 });
    scheduleSessionSave();
  },

  closeTabsToRight: async (id) => {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const closing = state.tabs.slice(index + 1);
    if (closing.length === 0) return;
    await Promise.all(closing.map((tab) => browserCloseTab(tab.id).catch(() => undefined)));
    const current = get();
    const closingIds = new Set(closing.map((tab) => tab.id));
    const remaining = current.tabs.filter((tab) => !closingIds.has(tab.id));
    const activeId =
      current.activeId && remaining.some((tab) => tab.id === current.activeId)
        ? current.activeId
        : id;
    set({ tabs: remaining, activeId, resyncToken: current.resyncToken + 1 });
    scheduleSessionSave();
  },

  moveTab: (sourceId, targetId) => {
    const state = get();
    const from = state.tabs.findIndex((tab) => tab.id === sourceId);
    const to = state.tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = state.tabs.slice();
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    set({ tabs: next });
    scheduleSessionSave();
  },

  reloadTab: async (id) => {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (!tab?.hasWebview) return;
    set({ tabs: patchTab(state.tabs, id, { loading: true }) });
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

  submitNavigation: async (input) => {
    const resolved = await browserResolveInput(input);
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
      // 空白起始页：隐藏所有原生子 WebView，避免旧页盖住起始页
      await browserHideAll().catch(() => undefined);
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

  setActiveBounds: async (bounds) => {
    const active = activeTabOf(get());
    if (!active?.hasWebview) return;
    try {
      await browserSetBounds(active.id, bounds);
    } catch {
      // 边界同步失败会在下次窗口变化/重新激活时重试
    }
  },

  hideNative: async () => {
    await browserHideAll().catch(() => undefined);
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
  const activeIndex = saved.findIndex((tab) => tab.id === state.activeId);
  try {
    await browserSessionSave(
      saved.map((tab) => ({ url: tab.url, title: tab.title, zoom: tab.zoom })),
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
  initStarted = false;
  tabSeq = 0;
  useBrowserStore.setState({ ...INITIAL_STATE });
}
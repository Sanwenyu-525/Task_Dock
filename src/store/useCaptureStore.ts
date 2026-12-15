//! 收集箱状态（v0.7）：只通过 bridge 的快速捕获命令读写，不直接访问 Tauri。
//! 列表口径由后端保证（未处理 / 全部，created_at DESC）；这里维护加载/错误态、
//! 未处理计数与各操作的本地就地更新，避免每次操作后整页闪烁。

import { create } from "zustand";
import {
  quickCaptureBatchConvertToTask,
  quickCaptureBatchMarkHandled,
  quickCaptureConvertToTask,
  quickCaptureDelete,
  quickCaptureGet,
  quickCaptureList,
  quickCaptureMarkHandled,
  quickCaptureState,
  type CaptureBatchReport,
  type CaptureItem,
  type CaptureKind,
} from "../lib/bridge";
import { formatError } from "../capture/captureUtils";

export type CaptureFilter = "inbox" | "all";
export type CaptureKindFilter = CaptureKind | "all";

/** 一次拉取的条数：收集箱首屏 50 条，需要更多时由「加载更多」按 offset 续拉。 */
export const CAPTURE_PAGE_SIZE = 50;

/** 胶囊轻量切片单次条数：面板小但支持滚动，30 条覆盖常见检索且不引入翻页。 */
export const CAPTURE_LITE_LIMIT = 30;

export type CaptureLiteStatus = "inbox" | "all";

/** 胶囊快速收集的查询（搜索/类型/状态全部由后端表达，前端不切假列表）。 */
export interface CaptureLiteQuery {
  status: CaptureLiteStatus;
  kind: CaptureKind | null;
  search: string;
}

export const DEFAULT_CAPTURE_LITE_QUERY: CaptureLiteQuery = {
  status: "inbox",
  kind: null,
  search: "",
};

/** 查询键：数据/请求/面板筛选共用同一拼法，避免两处拼键不一致。 */
export function captureLiteQueryKey(query: CaptureLiteQuery): string {
  return `${query.status}|${query.kind ?? "all"}|${query.search.trim()}`;
}

/** 批量动作类别：标记已处理 / 转任务（对应既有两条批处理命令）。 */
export type CaptureBatchKind = "handled" | "task";

function normalizeLiteQuery(query: CaptureLiteQuery): CaptureLiteQuery {
  return { status: query.status, kind: query.kind, search: query.search.trim() };
}

interface CaptureStore {
  items: CaptureItem[];
  filter: CaptureFilter;
  /** 后端过滤的类型；all = 全部类型 */
  kindFilter: CaptureKindFilter;
  /** 后端过滤的搜索词（trim 后；空 = 不搜索） */
  query: string;
  loading: boolean;
  error: string | null;
  /** 后端还有没有下一页（按「是否取满一页」估计，下一次加载会校正） */
  hasMore: boolean;
  loadingMore: boolean;
  /** 未处理条数：侧边栏徽标与筛选共用同一口径（以后端 inbox_count 为准） */
  inboxCount: number;
  /** 是否从后端读到过未处理数（false 时徽标显示中性，不伪装成 0） */
  inboxCountLoaded: boolean;
  /** 全部条目数（后端快照；列表分页，不能拿已加载条数当总数） */
  totalCount: number;
  totalCountLoaded: boolean;
  /**
   * 收集箱胶囊面板的轻量切片（按 liteQuery 查询，最多 CAPTURE_LITE_LIMIT 条）。
   * null = 面板未打开。与完整页的 items/filter/loading 互不读写。
   */
  lite: CaptureItem[] | null;
  liteLoading: boolean;
  /** 轻量切片最近一次查询的错误；失败时旧 lite 原样保留 */
  liteError: string | null;
  /** 最近一次请求的轻量查询（无参刷新/操作后重载重复它，保持当前筛选） */
  liteQuery: CaptureLiteQuery;
  /**
   * 当前 `lite` 数据对应的查询键（成功后写入）。
   * 面板据此判断「当前筛选的数据是否已就绪」：新筛选在途/失败时不展示旧筛选行。
   */
  liteDataKey: string;
  /** 定位越页补齐的单条；只用于渲染，不进入分页 offset/总数 */
  locateItem: CaptureItem | null;
  setFilter: (filter: CaptureFilter) => void;
  setKindFilter: (kind: CaptureKindFilter) => Promise<void>;
  setQuery: (query: string) => Promise<void>;
  /** 按当前筛选/类型/搜索拉取列表 + 刷新计数 */
  load: () => Promise<void>;
  /** 续拉下一页（同一筛选；已加载条数作为 offset） */
  loadMore: () => Promise<void>;
  /** 手动刷新（保留当前筛选） */
  refresh: () => Promise<void>;
  /** 只刷新未处理/全部计数（App 收到 quick-capture-created 时调用） */
  refreshInboxCount: () => Promise<void>;
  /** 读一次轻量切片（不传 query = 重复最近目标，保持当前筛选）；失败不清除同筛选旧数据 */
  loadInboxLite: (query?: CaptureLiteQuery) => Promise<void>;
  /** 批量标记已处理 / 转任务：回执返回给面板，成功后按当前查询重载；失败也按当前查询校准 */
  runInboxBatch: (kind: CaptureBatchKind, ids: string[]) => Promise<CaptureBatchReport>;
  /** 面板卸载：作废在途请求并释放轻量切片 */
  releaseLite: () => void;
  /** 收到 quick-capture-created 后按可见性刷新（不新增第二套事件机制） */
  refreshAfterCreated: (inboxVisible: boolean) => Promise<void>;
  /** 全局搜索定位：复位到全部状态/全部类型/无搜索后只加载一次 */
  resetFiltersAndLoad: () => Promise<void>;
  /** 定位越页：按 ID 取单条并写入 `locateItem`；已存在则只返回已有项。
   *  `isCurrent` 可选：调用方传定位 token 判定，迟到结果返回 null 且不写 store。 */
  ensureItem: (id: string, isCurrent?: () => boolean) => Promise<CaptureItem | null>;
  markHandled: (id: string) => Promise<CaptureItem>;
  convertToTask: (id: string) => Promise<CaptureItem>;
  remove: (id: string) => Promise<void>;
}

/** 列表请求序号：筛选快速切换时丢弃过期响应。 */
let loadSeq = 0;
/** 轻量切片请求序号：与完整页 loadSeq 互不干扰，旧响应不覆盖新切片。 */
let liteSeq = 0;

function isInbox(item: CaptureItem): boolean {
  return item.status === "inbox";
}

/**
 * 操作前的真实记录查找：列表优先，越页定位条目兜底。
 * 同一 ID 同时出现在两处时只返回一份，调用方据此只扣一次计数。
 */
function findCaptureRecord(
  items: CaptureItem[],
  locateItem: CaptureItem | null,
  id: string,
): CaptureItem | null {
  return items.find((item) => item.id === id) ?? (locateItem?.id === id ? locateItem : null);
}

export const useCaptureStore = create<CaptureStore>((set, get) => ({
  items: [],
  filter: "inbox",
  kindFilter: "all",
  query: "",
  locateItem: null,
  loading: false,
  error: null,
  hasMore: false,
  loadingMore: false,
  inboxCount: 0,
  inboxCountLoaded: false,
  totalCount: 0,
  totalCountLoaded: false,
  lite: null,
  liteLoading: false,
  liteError: null,
  liteQuery: DEFAULT_CAPTURE_LITE_QUERY,
  liteDataKey: "",

  setFilter: (filter) => {
    if (get().filter === filter) return;
    set({ filter, hasMore: false, locateItem: null });
    void get().load();
  },

  setKindFilter: async (kind) => {
    if (get().kindFilter === kind) return;
    set({ kindFilter: kind, hasMore: false, locateItem: null });
    await get().load();
  },

  setQuery: async (query) => {
    const next = query.trim();
    if (get().query === next) return;
    set({ query: next, hasMore: false, locateItem: null });
    await get().load();
  },

  load: async () => {
    const seq = ++loadSeq;
    // 新的首屏/刷新开始：作废旧续页。旧续页若迟到会在 seq 检查处丢弃，
    // 不能让它永久占着 loadingMore，也不能把旧筛选的下一页拼到新列表上。
    set({
      loading: true,
      loadingMore: false,
      hasMore: false,
      error: null,
      locateItem: null,
    });
    const { filter: currentFilter, kindFilter, query } = get();
    const status = currentFilter === "inbox" ? "inbox" : "all";
    try {
      // 计数直接取后端快照；列表与计数并行，避免串行等待。
      // 多取 1 条只用于判断是否还有下一页，展示与 offset 仍以 50 为准；
      // 不靠「本页刚好 50 条」猜 hasMore，避免末尾多发一次空请求。
      const [page, state] = await Promise.all([
        quickCaptureList(
          status,
          kindFilter === "all" ? null : kindFilter,
          query || null,
          CAPTURE_PAGE_SIZE + 1,
          0,
        ),
        quickCaptureState().catch(() => null),
      ]);
      if (seq !== loadSeq) return;
      set({
        items: page.slice(0, CAPTURE_PAGE_SIZE),
        loading: false,
        hasMore: page.length > CAPTURE_PAGE_SIZE,
        ...(state && {
          inboxCount: state.inbox_count,
          inboxCountLoaded: true,
          ...(state.total_count !== undefined && {
            totalCount: state.total_count,
            totalCountLoaded: true,
          }),
        }),
      });
      // 收集箱胶囊面板开着就顺带刷新轻量切片：全应用只有 App.tsx 的一条
      // quick-capture-created 监听驱动这里，lite 不自建第二条监听。
      if (get().lite !== null) void get().loadInboxLite();
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ loading: false, error: formatError(error) });
    }
  },

  loadMore: async () => {
    const { loading, loadingMore, hasMore, filter, kindFilter, query } = get();
    if (loading || loadingMore || !hasMore) return;
    const seq = loadSeq; // 只接受「仍属于当前列表」的续拉
    const offset = get().items.length;
    set({ loadingMore: true, error: null });
    try {
      const page = await quickCaptureList(
        filter === "inbox" ? "inbox" : "all",
        kindFilter === "all" ? null : kindFilter,
        query || null,
        CAPTURE_PAGE_SIZE + 1,
        offset,
      );
      if (seq !== loadSeq) return;
      set((state) => {
        const known = new Set(state.items.map((item) => item.id));
        const fresh = page
          .slice(0, CAPTURE_PAGE_SIZE)
          .filter((item) => !known.has(item.id));
        return {
          items: [...state.items, ...fresh],
          loadingMore: false,
          hasMore: page.length > CAPTURE_PAGE_SIZE,
        };
      });
    } catch (error) {
      if (seq !== loadSeq) return;
      set({ loadingMore: false, error: formatError(error) });
    }
  },

  refresh: () => get().load(),

  refreshInboxCount: async () => {
    try {
      const state = await quickCaptureState();
      set({
        inboxCount: state.inbox_count,
        inboxCountLoaded: true,
        totalCount: state.total_count ?? get().totalCount,
        totalCountLoaded: state.total_count !== undefined,
      });
    } catch {
      // 计数刷新失败不影响列表；徽标保留上一次的已知值
    }
  },

  loadInboxLite: async (query) => {
    const seq = ++liteSeq;
    const target = normalizeLiteQuery(query ?? get().liteQuery);
    const targetKey = captureLiteQueryKey(target);
    set({ liteQuery: target, liteLoading: true, liteError: null });
    try {
      const [items, state] = await Promise.all([
        quickCaptureList(
          target.status === "inbox" ? "inbox" : "all",
          target.kind,
          target.search || null,
          CAPTURE_LITE_LIMIT,
          0,
        ),
        quickCaptureState().catch(() => null),
      ]);
      if (seq !== liteSeq) return; // 已有更新的请求，丢弃这次响应
      set((s) => ({
        lite: items,
        liteLoading: false,
        liteError: null,
        liteDataKey: targetKey,
        inboxCount: state ? state.inbox_count : s.inboxCount,
        inboxCountLoaded: state ? true : s.inboxCountLoaded,
      }));
    } catch (e) {
      if (seq !== liteSeq) return;
      // 失败不清除已成功数据：同筛选的旧切片保留展示并由面板叠加错误提示；
      // 新筛选或从未成功过（liteDataKey 不匹配 / lite === null）时面板显示错误空态。
      set({ liteLoading: false, liteError: String(e) });
    }
  },

  runInboxBatch: async (kind, ids) => {
    const unique = Array.from(new Set(ids));
    if (unique.length === 0) {
      return { requested: 0, succeeded: 0, skipped: 0, succeeded_ids: [], failed: [] };
    }
    let report: CaptureBatchReport;
    try {
      report = kind === "handled"
        ? await quickCaptureBatchMarkHandled(unique)
        : await quickCaptureBatchConvertToTask(unique);
    } catch (e) {
      // 命令抛错时以前端未知真实状态：按当前筛选重拉校准，再抛给面板提示。
      await get().loadInboxLite();
      throw e;
    }
    // 无论成功/部分失败都按当前筛选重载（与 quickCaptureState 并行）；
    // 回执先返回给面板决定选中项去留，重载失败只留 liteError 供重试。
    await get().loadInboxLite();
    return report;
  },

  releaseLite: () => {
    liteSeq += 1; // 卸载后回来的响应一律作废
    set({
      lite: null,
      liteLoading: false,
      liteError: null,
      liteQuery: DEFAULT_CAPTURE_LITE_QUERY,
      liteDataKey: "",
    });
  },

  refreshAfterCreated: async (inboxVisible) => {
    if (inboxVisible) {
      await get().load();
      return;
    }
    if (get().lite !== null) {
      await get().loadInboxLite();
      return;
    }
    await get().refreshInboxCount();
  },

  resetFiltersAndLoad: async () => {
    // 定位意图要看见目标：状态回「全部」、类型回全部、清搜索；只发一次列表请求。
    set({
      filter: "all",
      kindFilter: "all",
      query: "",
      hasMore: false,
      locateItem: null,
    });
    await get().load();
  },

  ensureItem: async (id, isCurrent) => {
    const existing = findCaptureRecord(get().items, get().locateItem, id);
    if (existing) return existing;
    const item = await quickCaptureGet(id);
    // 定位 token 已变化（更新的一次定位已消费）：迟到结果不落库，避免覆盖新定位。
    if (isCurrent && !isCurrent()) return null;
    set({ locateItem: item });
    return item;
  },

  markHandled: async (id) => {
    const before = findCaptureRecord(get().items, get().locateItem, id);
    // 只有 inbox 能进入 handled；converted/handled 的重复标记后端不会改状态，
    // 前端也不应发无效 IPC 或弹成功。
    if (before && !isInbox(before)) return before;
    // 删除/处理会改变列表长度与 offset；在途续页已不再对应这个列表，作废它。
    if (get().loading || get().loadingMore) {
      loadSeq += 1;
      set({ loading: false, loadingMore: false });
    }
    const updated = await quickCaptureMarkHandled(id);
    const wasInbox = before ? isInbox(before) : false;
    set((state) => {
      const items =
        state.filter === "inbox"
          ? state.items.filter((item) => item.id !== id)
          : state.items.map((item) => (item.id === id ? updated : item));
      // 定位条目不能变成幽灵：仍在新列表里就同步最新状态，否则一并清掉。
      const locateItem =
        state.locateItem?.id !== id
          ? state.locateItem
          : (items.find((item) => item.id === id) ??
            (state.filter === "all" ? updated : null));
      return {
        items,
        locateItem,
        inboxCount: wasInbox ? Math.max(0, state.inboxCount - 1) : state.inboxCount,
      };
    });
    return updated;
  },

  convertToTask: async (id) => {
    const before = findCaptureRecord(get().items, get().locateItem, id);
    if (get().loading || get().loadingMore) {
      loadSeq += 1;
      set({ loading: false, loadingMore: false });
    }
    const updated = await quickCaptureConvertToTask(id);
    const wasInbox = before ? isInbox(before) : false;
    set((state) => {
      const items =
        state.filter === "inbox"
          ? state.items.filter((item) => item.id !== id)
          : state.items.map((item) => (item.id === id ? updated : item));
      const locateItem =
        state.locateItem?.id !== id
          ? state.locateItem
          : (items.find((item) => item.id === id) ??
            (state.filter === "all" ? updated : null));
      return {
        items,
        locateItem,
        inboxCount: wasInbox ? Math.max(0, state.inboxCount - 1) : state.inboxCount,
      };
    });
    return updated;
  },

  remove: async (id) => {
    const before = findCaptureRecord(get().items, get().locateItem, id);
    if (get().loading || get().loadingMore) {
      loadSeq += 1;
      set({ loading: false, loadingMore: false });
    }
    const wasInbox = before ? isInbox(before) : false;
    await quickCaptureDelete(id);
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
      locateItem: state.locateItem?.id === id ? null : state.locateItem,
      inboxCount: wasInbox ? Math.max(0, state.inboxCount - 1) : state.inboxCount,
      totalCount: state.totalCountLoaded
        ? Math.max(0, state.totalCount - 1)
        : state.totalCount,
    }));
  },
}));

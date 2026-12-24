//! 目录列表缓存（进程内单例，非持久化）。
//!
//! 设计：
//! - 同一目录只发起一次 IPC（多窗格打开同一目录复用缓存）；
//! - 订阅者按路径注册；失效/刷新广播给该路径全部订阅者；
//! - 轮询刷新走 `fs_dir_signature`（单次 metadata，极轻），签名变化才重拉列表；
//! - 缓存 LRU 32 条（按路径），只缓存列表载荷不缓存选择状态；
//! - 切换目录不会出现旧响应覆盖新目录：按路径精确分发，乱序响应只影响对应路径。

import { listen } from "@tauri-apps/api/event";
import { fsDirSignature, fsListDir, type FsEntry } from "../bridge";
import { joinPath } from "./pathUtils";

export type { FsEntry as DirEntry };

/** 原始分页读取：按 offset 读取一页（搜索 / 对比等非缓存场景复用同一入口）。 */
export type DirListingPage = Awaited<ReturnType<typeof fsListDir>>;

/**
 * 共享目录分页读取入口：所有目录列表 IPC 统一经本模块发起；
 * 搜索 / 对比按需直接分页读取一页，不经过缓存状态机。
 */
export function readDirPage(
  path: string,
  showHidden: boolean,
  offset: number,
): Promise<DirListingPage> {
  return fsListDir(path, showHidden, offset);
}

export interface DirState {
  path: string;
  showHidden: boolean;
  listing: FsEntry[] | null;
  truncated: boolean;
  /** 至少一页跳过了读取失败的目录条目。 */
  skippedUnreadable?: boolean;
  /** 目录还有更多未加载的条目（翻页续拉）。达到前端安全上限后可能仍为 true。 */
  hasMore: boolean;
  /**
   * 已加载条目达到前端安全上限（`DIR_LOAD_MAX_ENTRIES`），停止自动翻页；
   * 与 `hasMore` 独立：目录客观上还有内容，但不再继续加载。
   */
  limitReached: boolean;
  /**
   * 已消费的**绝对磁盘位置**（含隐藏过滤项与元数据失败项），即下一页入参 offset；
   * 来源于后端 `nextOffset`，禁止再与本页 `scanned` 二次累加。
   */
  diskScanned: number | null;
  /** A watcher page overlapped; keep the old listing but never resume from its cursor. */
  watchPagingInvalidated?: boolean;
  loading: boolean;
  error: string | null;
  /** 上次加载的目录签名（轮询对比用）。 */
  signatureModifiedMs: number | null;
  fetchedAt: number;
}

const MAX_CACHE = 32;
const cache = new Map<string, DirState>();
// An existing path/mtime alone cannot revalidate a listing after a directory disappeared.
const missingDirSnapshots = new WeakSet<DirState>();
const inflight = new Set<string>();
/** 每键请求序号：乱序响应只有最新序号允许落地（P0：强制刷新期间旧响应盖新）。 */
const reqSeq = new Map<string, number>();
// 驱逐后重新订阅同一目录也不能复用尚未返回的旧序号。
let nextReqSeq = 0;
type Listener = (state: DirState) => void;
const listeners = new Map<string, Set<Listener>>();

function blankState(path: string, showHidden: boolean): DirState {
  return {
    path,
    showHidden,
    listing: null,
    truncated: false,
    hasMore: false,
    limitReached: false,
    diskScanned: null,
    loading: false,
    error: null,
    signatureModifiedMs: null,
    fetchedAt: 0,
  };
}

function notify(path: string, showHidden: boolean): void {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const state = cache.get(key);
  if (!state) return;
  const set = listeners.get(key);
  if (!set) return;
  for (const fn of set) fn(state);
}

function touch(key: string): void {
  // LRU：先删再插，保持插入序。
  const existing = cache.get(key);
  if (existing) cache.delete(key);
  cache.set(key, existing ?? blankState(key.startsWith("h1:") ? key.slice(3) : key.slice(3), key.startsWith("h1:")));
  while (cache.size > MAX_CACHE) {
    // 订阅中的目录绝不驱逐（驱逐会让活跃视图永远收不到更新，UI 卡死在转圈）。
    // 先找最旧的无订阅条目；全部都在订阅中时容忍暂时超限（活跃窗格有限）。
    let victim: string | null = null;
    for (const candidate of cache.keys()) {
      if (candidate !== key && !listeners.has(candidate)) {
        victim = candidate;
        break;
      }
    }
    if (victim === null) break;
    cache.delete(victim);
    reqSeq.delete(victim);
    inflight.delete(victim);
    refreshing.delete(victim);
    lastSignatureProbe.delete(victim);
  }
}

export function getDirState(path: string, showHidden: boolean): DirState {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  let state = cache.get(key);
  if (!state) {
    state = blankState(path, showHidden);
    cache.set(key, state);
  }
  return state;
}

export function subscribeDir(
  path: string,
  showHidden: boolean,
  listener: Listener,
): () => void {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  ensureDirEventBridge();
  return () => {
    set?.delete(listener);
    if (set && set.size === 0 && listeners.get(key) === set) {
      listeners.delete(key);
      activeWatchReload.delete(key);
    }
    if (![...listeners.keys()].some((candidate) => sameDir(candidate.slice(3), path))) {
      const eventKey = dirEventKey(path);
      const pending = pendingEventReload.get(eventKey);
      if (pending !== undefined) clearTimeout(pending);
      pendingEventReload.delete(eventKey);
      lastEventReload.delete(eventKey);
    }
  };
}

/** 后端目录监听事件名（与 `file_workspace::watch::EVENT_DIR_CHANGED` 一致）。 */
export const DIR_CHANGED_EVENT = "fs-dir-changed";

/** 事件 → 重载的最小间隔：写入风暴时同一目录只重载一次。 */
const EVENT_RELOAD_MIN_MS = 250;
const WATCH_RELOAD_MAX_PAGES = 64;

let dirEventsReady = false;
let unlistenDirEvents: (() => void) | null = null;
const lastEventReload = new Map<string, number>();
const pendingEventReload = new Map<string, ReturnType<typeof setTimeout>>();
type WatchReload = { subscribers: Set<Listener>; dirty: boolean };
const activeWatchReload = new Map<string, WatchReload>();

function dirEventKey(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function sameDir(a: string, b: string): boolean {
  return dirEventKey(a) === dirEventKey(b);
}

function subscribedDirKeys(path: string): string[] {
  return [...listeners.keys()].filter((key) => listeners.get(key)?.size &&
    sameDir(key.slice(3), path) && cache.has(key));
}

function reloadWatchKey(key: string): void {
  const subscribers = listeners.get(key);
  const state = cache.get(key);
  if (!subscribers?.size || !state) return;
  const refresh = refreshing.get(key);
  if (refresh && reqSeq.get(key) === refresh.seq) {
    refresh.watchSubscribers = subscribers;
    return;
  }
  const active = activeWatchReload.get(key);
  if (active) {
    active.dirty = true;
    return;
  }
  const watch = { subscribers, dirty: false };
  activeWatchReload.set(key, watch);
  loadDirSnapshot(state.path, state.showHidden, true, watch);
  // 同步签名，避免紧接着的轮询把同一次变化再判成「又变了」。
  void refreshSignature(state.path, state.showHidden);
}

function reloadChangedDirectory(path: string): void {
  for (const key of subscribedDirKeys(path)) reloadWatchKey(key);
}

/**
 * 目录变化事件（`ReadDirectoryChangesW`）→ 只重载**有订阅者**的同一目录。
 *
 * 为什么需要：`fs_dir_signature` 只看目录自身的 mtime，外部程序**原地改写文件内容**
 * 不会改变父目录时间戳，4s 轮询发现不了。事件只负责「立刻重载」，不改变列表来源；
 * 事件通道不可用时轮询仍然工作；后续订阅可重新尝试建链。
 */
function ensureDirEventBridge(): void {
  if (dirEventsReady) return;
  dirEventsReady = true;
  void listen<{ path?: string }>(DIR_CHANGED_EVENT, (event) => {
    const changed = event.payload?.path;
    if (typeof changed !== "string" || changed.length === 0) return;
    if (subscribedDirKeys(changed).length === 0) return;
    const key = dirEventKey(changed);
    const now = Date.now();
    const last = lastEventReload.get(key);
    const remaining = last === undefined ? 0 : EVENT_RELOAD_MIN_MS - (now - last);
    if (remaining > 0) {
      // 保留窗口内的最后一次变更；原地写文件不会改变父目录签名。
      if (!pendingEventReload.has(key)) {
        pendingEventReload.set(key, setTimeout(() => {
          pendingEventReload.delete(key);
          lastEventReload.set(key, Date.now());
          reloadChangedDirectory(changed);
        }, remaining));
      }
      return;
    }
    const pending = pendingEventReload.get(key);
    if (pending !== undefined) clearTimeout(pending);
    pendingEventReload.delete(key);
    lastEventReload.set(key, now);
    reloadChangedDirectory(changed);
  })
    .then((fn) => {
      unlistenDirEvents = fn;
    })
    .catch(() => {
      // 事件通道不可用：保持轮询路径，允许下次订阅再试。
      dirEventsReady = false;
    });
}

/** 仅供测试：释放事件桥接并清空节流记录。 */
export function resetDirEventBridgeForTests(): void {
  unlistenDirEvents?.();
  unlistenDirEvents = null;
  dirEventsReady = false;
  for (const timer of pendingEventReload.values()) clearTimeout(timer);
  pendingEventReload.clear();
  lastEventReload.clear();
  activeWatchReload.clear();
}

/** 加载目录列表（并发去重；force 绕过去重但按序号裁决乱序）。 */
export function loadDir(path: string, showHidden: boolean, force = false): void {
  loadDirSnapshot(path, showHidden, force);
}

type ListingPage = Awaited<ReturnType<typeof fsListDir>>;

async function readWatchPages(
  path: string,
  showHidden: boolean,
  depth: number,
  first: ListingPage,
  isCurrent: () => boolean,
): Promise<ListingPage | null> {
  let page = first;
  let pages = 1;
  let unreadable = first.skippedUnreadable ?? 0;
  const entries = [...first.entries];
  const names = new Set(entries.map((entry) => entry.name));
  while (page.hasMore && page.nextOffset < depth) {
    if (!isCurrent()) return null;
    const offset = page.nextOffset;
    if (offset <= 0) throw new Error(PAGING_STALLED);
    if (pages >= WATCH_RELOAD_MAX_PAGES || entries.length >= DIR_LOAD_MAX_ENTRIES) {
      throw new Error(DIR_LOAD_LIMIT);
    }
    const next = await fsListDir(path, showHidden, offset);
    if (!isCurrent()) return null;
    // A non-first page with no progress cannot safely finish a watcher snapshot.
    if (next.nextOffset <= offset) {
      throw new Error(next.hasMore ? PAGING_STALLED : DIR_WATCH_PAGING_OVERLAP);
    }
    for (const item of next.entries) {
      // A repeated name proves the offset crossed two different snapshots.
      if (names.has(item.name)) throw new Error(DIR_WATCH_PAGING_OVERLAP);
      if (entries.length >= DIR_LOAD_MAX_ENTRIES) throw new Error(DIR_LOAD_LIMIT);
      names.add(item.name);
      entries.push(item);
    }
    unreadable += next.skippedUnreadable ?? 0;
    page = next;
    pages += 1;
  }
  return { ...page, entries, skippedUnreadable: unreadable };
}

function loadDirSnapshot(
  path: string,
  showHidden: boolean,
  force: boolean,
  watch?: WatchReload,
  polledSignature?: number | null,
): void {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const state = getDirState(path, showHidden);
  if (state.loading && !force) return;
  if (inflight.has(key) && !force) return;
  touch(key);
  const entry = getDirState(path, showHidden);
  entry.loading = true;
  entry.error = null;
  notify(path, showHidden);
  inflight.add(key);
  const seq = ++nextReqSeq;
  reqSeq.set(key, seq);
  const watchDepth = watch ? entry.diskScanned ?? 0 : 0;
  const isCurrent = () => reqSeq.get(key) === seq &&
    (!watch || activeWatchReload.get(key) === watch);
  fsListDir(path, showHidden, 0)
    .then(async (listing) => {
      // 乱序裁决：只有最新一次请求允许落地（P0：旧响应覆盖新响应）。
      if (!isCurrent()) return;
      if (listing.hasMore && listing.nextOffset < watchDepth) {
        // Rebuild the previously visible depth; an old tail is not a valid new page.
        const snapshot = await readWatchPages(path, showHidden, watchDepth, listing, isCurrent);
        if (!snapshot || !isCurrent()) return;
        listing = snapshot;
      }
      const current = getDirState(path, showHidden);
      current.listing = listing.entries;
      missingDirSnapshots.delete(current);
      current.watchPagingInvalidated = false;
      current.skippedUnreadable = (listing.skippedUnreadable ?? 0) > 0;
      current.truncated = listing.hasMore || current.skippedUnreadable;
      current.hasMore = listing.hasMore;
      current.limitReached = false;
      current.diskScanned = listing.nextOffset;
      current.fetchedAt = Date.now();
      current.error = null;
      // A poll signature belongs to this request; a failed or superseded
      // listing must not consume it and prevent the next poll from retrying.
      if (polledSignature !== undefined) {
        current.signatureModifiedMs = polledSignature;
      }
      // 首次记录签名；后续轮询对比。
      if (current.signatureModifiedMs === null) {
        void refreshSignature(path, showHidden);
      }
    })
    .catch((e) => {
      if (!isCurrent()) return;
      const current = getDirState(path, showHidden);
      // 强制刷新/轮询失败不得把已有列表变成空目录：保留 listing，只暴露错误。
      // 首次加载（listing === null）才进入整块错误态。
      if (current.listing === null) {
        current.hasMore = false;
        current.diskScanned = null;
      }
      current.error = e instanceof Error ? e.message : String(e);
      if (current.error === DIR_WATCH_PAGING_OVERLAP) current.watchPagingInvalidated = true;
    })
    .finally(() => {
      const ownsWatch = watch && activeWatchReload.get(key) === watch;
      if (ownsWatch) activeWatchReload.delete(key);
      // 只有最新请求允许清理加载态：旧请求晚归不得清掉新请求的 inflight/loading。
      if (reqSeq.get(key) !== seq) return;
      inflight.delete(key);
      const current = getDirState(path, showHidden);
      current.loading = false;
      notify(path, showHidden);
      if (ownsWatch && watch.dirty && reqSeq.get(key) === seq &&
          listeners.get(key) === watch.subscribers && !pendingEventReload.has(dirEventKey(path))) {
        reloadWatchKey(key);
      }
    });
}

/**
 * 正在进行的用户刷新（同一 `hide:path` 合并为同一个 Promise）。
 * 连续点击刷新 / 工具栏与右键菜单同时触发时只发一次 IPC；完成后移除条目。
 */
const refreshing = new Map<string, {
  promise: Promise<boolean>;
  seq: number;
  watchSubscribers?: Set<Listener>;
  uncoveredWatchSubscribers?: Set<Listener>;
}>();

/**
 * 用户手动刷新目录（工具栏 / 右键菜单 / 错误重试的唯一入口）。
 *
 * - 同一路径 + 隐藏态的并发刷新合并为同一个 Promise，连续点击不产生额外 IPC；
 * - 递增 `reqSeq`：刷新期间由轮询/文件操作触发的旧请求晚到也不会覆盖结果；
 * - 失败时**保留上一次成功列表**，只写 `error`（首次加载失败才显示整块错误态）；
 * - 返回本次刷新是否成功（被更新请求取代时返回 false，调用方不应据此报错）。
 *
 * `force=true` 用于文件操作后的强制失效：不复用正在进行的手动刷新，
 * 保证拿到操作之后的目录内容（`invalidateDirs` 用）。
 */
export function refreshDir(path: string, showHidden: boolean, force = false): Promise<boolean> {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const existing = refreshing.get(key);
  if (!force && existing) return existing.promise;
  // 未被成功读取覆盖的监听通知随手动刷新接管；成功才消耗旧通知。
  const priorRefresh = existing && reqSeq.get(key) === existing.seq ? existing : undefined;
  const subscribers = listeners.get(key);
  const uncoveredWatchSubscribers = subscribers && (
    activeWatchReload.get(key)?.subscribers === subscribers ||
    priorRefresh?.watchSubscribers === subscribers ||
    priorRefresh?.uncoveredWatchSubscribers === subscribers
  ) ? subscribers : undefined;
  touch(key);
  const entry = getDirState(path, showHidden);
  entry.loading = true;
  entry.error = null;
  inflight.add(key);
  const seq = ++nextReqSeq;
  reqSeq.set(key, seq);
  // 开始后的通知归当前刷新世代；旧监听回包不得再落地。
  activeWatchReload.delete(key);
  const promise: Promise<boolean> = fsListDir(path, showHidden, 0)
    .then((listing) => {
      // 乱序裁决：只有最新一次请求允许落地。
      if ((reqSeq.get(key) ?? 0) !== seq) return false;
      const current = getDirState(path, showHidden);
      current.listing = listing.entries;
      missingDirSnapshots.delete(current);
      current.watchPagingInvalidated = false;
      current.skippedUnreadable = (listing.skippedUnreadable ?? 0) > 0;
      current.truncated = listing.hasMore || current.skippedUnreadable;
      current.hasMore = listing.hasMore;
      current.limitReached = false;
      current.diskScanned = listing.nextOffset;
      current.fetchedAt = Date.now();
      current.error = null;
      if (current.signatureModifiedMs === null) {
        void refreshSignature(path, showHidden);
      }
      return true;
    })
    .catch((e) => {
      if ((reqSeq.get(key) ?? 0) !== seq) return false;
      const current = getDirState(path, showHidden);
      // 刷新失败不得把已有列表变成空目录：保留 listing，只暴露错误。
      if (current.listing === null) {
        current.hasMore = false;
        current.diskScanned = null;
      }
      current.error = e instanceof Error ? e.message : String(e);
      return false;
    })
    .finally(() => {
      const refresh = refreshing.get(key);
      if (refresh?.promise === promise) refreshing.delete(key);
      if (reqSeq.get(key) !== seq) return;
      inflight.delete(key);
      const current = getDirState(path, showHidden);
      current.loading = false;
      notify(path, showHidden);
      if (refresh?.promise === promise && (refresh.watchSubscribers || refresh.uncoveredWatchSubscribers)) {
        // 先完成手动刷新，再补读，独立于旧监听回包。
        void promise.then((succeeded) => {
          const pendingSubscribers = refresh.watchSubscribers ??
            (succeeded ? undefined : refresh.uncoveredWatchSubscribers);
          if (pendingSubscribers && reqSeq.get(key) === seq && listeners.get(key) === pendingSubscribers &&
              !pendingEventReload.has(dirEventKey(path))) reloadWatchKey(key);
        });
      }
    });
  refreshing.set(key, { promise, seq, uncoveredWatchSubscribers });
  notify(path, showHidden);
  return promise;
}

/**
 * 分页停滞错误码：后端声明 hasMore=true，但 `nextOffset` 未推进到当前 offset 之后。
 * 此时停止翻页并如实报错，绝不重复请求同一页，也不静默当作完整。
 */
export const PAGING_STALLED = "PAGING_STALLED";

/** The folder changed across watcher pages (overlap or cursor regression); refresh is required. */
export const DIR_WATCH_PAGING_OVERLAP = "DIR_WATCH_PAGING_OVERLAP";

/** Ctrl+A 全目录的安全上限：超过时中止且不改变选择，绝不静默只选前 N 项。 */
export const SELECT_ALL_MAX_ENTRIES = 20_000;
/** 防御性页数上限：后端偏移已能收敛，这里防止异常响应造成无限循环。 */
export const SELECT_ALL_MAX_PAGES = 64;

export class DirLoadAbortedError extends Error {
  readonly code = "SELECT_ALL_CANCELLED";
  constructor(message = "全目录加载已取消") {
    super(message);
    this.name = "DirLoadAbortedError";
  }
}

class DirLoadIncompleteError extends Error {
  constructor() {
    super("目录中有无法读取的条目，未执行全选");
    this.name = "DirLoadIncompleteError";
  }
}

export class DirLoadLimitError extends Error {
  readonly code = "SELECT_ALL_LIMIT";
  constructor(
    readonly loaded: number,
    readonly maxEntries: number,
  ) {
    super(`目录条目超过全选上限 ${maxEntries} 项`);
    this.name = "DirLoadLimitError";
  }
}

export interface LoadAllDirProgress {
  path: string;
  /** 已并入缓存的可见条目总数。 */
  loaded: number;
  /** 已完成的分页数。 */
  pages: number;
}

export interface LoadAllDirOptions {
  signal?: AbortSignal;
  maxEntries?: number;
  maxPages?: number;
  onProgress?: (progress: LoadAllDirProgress) => void;
}

export interface LoadAllDirResult {
  paths: string[];
  entries: FsEntry[];
  loaded: number;
  pages: number;
}

/**
 * 加载整个目录（含未加载分页），用于 Ctrl+A「全选整个目录」。
 *
 * - 路径键统一走 `joinPath`，与 FileList 行数据键完全一致；
 * - 每页落地后立即 notify，FileList 可渐进显示，不破坏虚拟列表；
 * - 取消/超限在页边界停止；取消保留已加载缓存，但调用方不得改变选择；
 * - 超限抛 `DirLoadLimitError`，绝不以「只选已加载部分」冒充全选。
 */
export async function loadAllDir(
  path: string,
  showHidden: boolean,
  options: LoadAllDirOptions = {},
): Promise<LoadAllDirResult> {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const state = getDirState(path, showHidden);
  const recoveringInvalidated = state.watchPagingInvalidated === true;
  // 已停滞、失效或正在被第一页刷新时，从磁盘重新建立完整快照。
  const resume = state.hasMore && !state.loading && !state.error && !state.skippedUnreadable
    && !state.watchPagingInvalidated;
  const initialEntries = resume ? [...(state.listing ?? [])] : [];
  const maxEntries = Math.max(1, options.maxEntries ?? SELECT_ALL_MAX_ENTRIES);
  const pathsOf = (entries: FsEntry[]) => entries.map((entry) => joinPath(path, entry.name));

  if (state.listing && !state.hasMore && !state.truncated && !state.error && !state.loading
      && !state.watchPagingInvalidated) {
    if (state.listing.length > maxEntries) {
      throw new DirLoadLimitError(state.listing.length, maxEntries);
    }
    return {
      paths: pathsOf(state.listing),
      entries: state.listing,
      loaded: state.listing.length,
      pages: 0,
    };
  }

  touch(key);
  const maxPages = Math.max(1, options.maxPages ?? SELECT_ALL_MAX_PAGES);
  const seq = ++nextReqSeq;
  reqSeq.set(key, seq);
  inflight.add(key);
  state.loading = true;
  state.error = null;
  notify(path, showHidden);

  let entries = initialEntries;
  let offset = resume ? state.diskScanned ?? 0 : 0;
  let pages = 0;
  let skippedUnreadable = false;
  const recoveryNames = recoveringInvalidated ? new Set<string>() : null;

  function publish(hasMore: boolean, nextOffset: number) {
    const current = getDirState(path, showHidden);
    current.listing = entries;
    current.limitReached = false;
    current.diskScanned = nextOffset;
    current.hasMore = hasMore;
    current.skippedUnreadable = skippedUnreadable;
    current.truncated = hasMore || skippedUnreadable;
    current.fetchedAt = Date.now();
    if (recoveringInvalidated) current.watchPagingInvalidated = false;
  }

  try {
    while (true) {
      if (options.signal?.aborted) throw new DirLoadAbortedError();
      const listing = await fsListDir(path, showHidden, offset);
      // 被更新请求取代：不落地、不改选择，静默结束（由调用方看 signal/序号）。
      if ((reqSeq.get(key) ?? 0) !== seq) throw new DirLoadAbortedError("目录请求已被更新取代");
      if (recoveringInvalidated && options.signal?.aborted) throw new DirLoadAbortedError();
      pages += 1;
      // During recovery, a non-first terminal page without cursor progress can mean
      // the directory shrank during the scan. Do not publish its earlier pages.
      if ((listing.hasMore || (recoveringInvalidated && offset > 0)) && listing.nextOffset <= offset) {
        throw new Error(PAGING_STALLED);
      }
      const names = recoveryNames ?? new Set(entries.map((entry) => entry.name));
      const additions = listing.entries.filter((entry) => {
        if (names.has(entry.name)) {
          if (recoveryNames) throw new Error(DIR_WATCH_PAGING_OVERLAP);
          return false;
        }
        recoveryNames?.add(entry.name);
        return true;
      });
      if (entries.length + additions.length > maxEntries) {
        throw new DirLoadLimitError(entries.length, maxEntries);
      }
      entries = [...entries, ...additions];
      skippedUnreadable ||= (listing.skippedUnreadable ?? 0) > 0;
      // 旧游标失效时保留可见快照，直到全量恢复成功。
      if (!recoveringInvalidated) {
        publish(listing.hasMore, listing.nextOffset);
        notify(path, showHidden);
      }
      options.onProgress?.({ path, loaded: entries.length, pages });
      offset = listing.nextOffset;
      if (!listing.hasMore) break;
      if (pages >= maxPages) {
        throw new DirLoadLimitError(entries.length, maxEntries);
      }
    }
    if (skippedUnreadable) throw new DirLoadIncompleteError();
    if (recoveringInvalidated) {
      if (reqSeq.get(key) !== seq || options.signal?.aborted) throw new DirLoadAbortedError();
      // finally emits this replacement together with the loading-state change.
      publish(false, offset);
    }
    if (!resume && reqSeq.get(key) === seq && !options.signal?.aborted) {
      missingDirSnapshots.delete(getDirState(path, showHidden));
    }
    return {
      paths: pathsOf(entries),
      entries,
      loaded: entries.length,
      pages,
    };
  } catch (error) {
    if (reqSeq.get(key) !== seq) throw new DirLoadAbortedError("目录请求已被更新取代");
    const current = getDirState(path, showHidden);
    // 取消、上限和漏读不抹去已加载的有效条目；漏读已在 truncated 里体现。
    if (
      !(error instanceof DirLoadAbortedError) &&
      !(error instanceof DirLoadLimitError) &&
      (!(error instanceof DirLoadIncompleteError) || recoveringInvalidated)
    ) {
      current.error = error instanceof Error ? error.message : String(error);
    }
    notify(path, showHidden);
    throw error;
  } finally {
    if ((reqSeq.get(key) ?? 0) === seq) {
      inflight.delete(key);
      const current = getDirState(path, showHidden);
      current.loading = false;
      notify(path, showHidden);
    }
  }
}

/**
 * 普通目录连续加载的前端安全上限（独立于 Ctrl+A 的 20,000 上限）。
 * 超过后停止自动翻页，保留已加载条目并明确提示；完整搜索不受此限制。
 */
export const DIR_LOAD_MAX_ENTRIES = 100_000;
/** 达到加载上限的错误码（UI 据此显示「已达安全上限」而非普通读取失败）。 */
export const DIR_LOAD_LIMIT = "DIR_LOAD_LIMIT_REACHED";

/**
 * 翻页续拉：把下一页条目追加到缓存列表（超限目录的剩余部分）。
 *
 * `maxEntries` 仅供测试注入更小的上限以真实跨越边界；生产调用一律用默认值。
 */
export function loadMore(
  path: string,
  showHidden: boolean,
  maxEntries: number = DIR_LOAD_MAX_ENTRIES,
): void {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const state = getDirState(path, showHidden);
  if (!state.hasMore || state.loading || inflight.has(key) || state.limitReached
      || state.watchPagingInvalidated || state.error === DIR_WATCH_PAGING_OVERLAP) return;
  if ((state.listing?.length ?? 0) >= maxEntries) {
    state.limitReached = true;
    state.hasMore = false;
    state.truncated = true;
    state.error = DIR_LOAD_LIMIT;
    notify(path, showHidden);
    return;
  }
  // 绝对磁盘偏移：首页已由 loadDir 写入后端 nextOffset；缺省时退回 0（防御，不应发生）。
  const consumed = state.diskScanned ?? 0;
  // 同步进入加载态并立即通知：请求在途期间 UI 必须看到 loading，而不是等响应回来才更新。
  state.loading = true;
  state.error = null;
  notify(path, showHidden);
  inflight.add(key);
  const seq = ++nextReqSeq;
  reqSeq.set(key, seq);
  fsListDir(path, showHidden, consumed)
    .then((listing) => {
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      const current = getDirState(path, showHidden);
      // 停滞保护：还有更多但偏移未推进 → 不再翻页，保留已有列表并如实报错。
      if (listing.hasMore && listing.nextOffset <= consumed) {
        current.hasMore = false;
        current.truncated = true;
        current.error = PAGING_STALLED;
        return;
      }
      const existing = current.listing ?? [];
      const names = new Set(existing.map((e) => e.name));
      // The backend enumerates again by offset. An exact overlap means this cursor no longer proves completeness.
      for (const item of listing.entries) {
        if (names.has(item.name)) {
          current.hasMore = false;
          current.truncated = true;
          current.watchPagingInvalidated = true;
          current.error = DIR_WATCH_PAGING_OVERLAP;
          return;
        }
        names.add(item.name);
      }
      const additions = listing.entries;
      const room = Math.max(0, maxEntries - existing.length);
      if (additions.length > room) {
        // 不静默截断：本页只接收上限内的前缀，停止自动翻页并明确提示。
        current.listing = [...existing, ...additions.slice(0, room)];
        current.limitReached = true;
        current.hasMore = listing.hasMore;
        current.truncated = true;
        current.error = DIR_LOAD_LIMIT;
        current.fetchedAt = Date.now();
        return;
      }
      current.listing = [...existing, ...additions];
      current.hasMore = listing.hasMore;
      current.skippedUnreadable = Boolean(current.skippedUnreadable || (listing.skippedUnreadable ?? 0) > 0);
      current.truncated = listing.hasMore || current.skippedUnreadable;
      current.diskScanned = listing.nextOffset;
      current.fetchedAt = Date.now();
    })
    .catch((e) => {
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      // 失败保留已加载的有效条目，只暴露错误。
      const current = getDirState(path, showHidden);
      current.error = e instanceof Error ? e.message : String(e);
    })
    .finally(() => {
      // 只有最新请求允许清理加载态：旧分页晚归不得清掉新刷新请求的 loading/inflight。
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      inflight.delete(key);
      const current = getDirState(path, showHidden);
      current.loading = false;
      notify(path, showHidden);
    });
}

/** 导航复用 TTL：切回已访问目录时，期内直接复用完整分页，不重发第一页。 */
export const DIR_CACHE_TTL_MS = 30_000;

/**
 * 窗格挂载/切换标签的统一入口：
 * - 无缓存 → 正常加载；
 * - 缓存仍在 TTL 内 → 直接复用（多窗格共享同一份分页）；
 * - 缓存过期 → 走签名轮询（仅目录变化才重拉），不覆盖已加载的后续分页；
 * - 手动刷新 / 文件操作后的强制失效仍由 `refreshDir` / `invalidateDirs` 负责。
 */
export function ensureDir(path: string, showHidden: boolean): void {
  const state = getDirState(path, showHidden);
  if (state.listing !== null && !state.loading) {
    if (Date.now() - state.fetchedAt < DIR_CACHE_TTL_MS) return;
    reloadIfChanged(path, showHidden);
    return;
  }
  loadDir(path, showHidden);
}

const signatureProbeTickets = new WeakMap<DirState, symbol>();

/** 目录签名和列表一样，迟到回包不能改写新一轮刷新后的状态。 */
function beginSignatureProbe(key: string, state: DirState): () => boolean {
  const listingSeq = reqSeq.get(key);
  const ticket = Symbol();
  signatureProbeTickets.set(state, ticket);
  return () => cache.get(key) === state
    && reqSeq.get(key) === listingSeq
    && signatureProbeTickets.get(state) === ticket;
}

/** 拉一次目录签名并写入缓存（不通知订阅者——签名不是内容）。 */
async function refreshSignature(path: string, showHidden: boolean): Promise<void> {
  const key = (showHidden ? "h1:" : "h0:") + path;
  const state = getDirState(path, showHidden);
  const isCurrent = beginSignatureProbe(key, state);
  try {
    const sig = await fsDirSignature(path);
    if (!isCurrent()) return;
    state.signatureModifiedMs = sig.modifiedMs;
    if (!sig.exists || !sig.isDir) {
      missingDirSnapshots.add(state);
      state.error = state.error ?? "DIR_MISSING";
    }
  } catch {
    // 签名失败不打扰列表展示。
  }
}

/** 同一目录签名探测的最小间隔：多个分栏打开同一目录时共用一次 IPC。 */
const SIG_MIN_INTERVAL_MS = 3000;
/** 每个缓存键最近一次签名探测时间（与 cache 同生命周期）。 */
const lastSignatureProbe = new Map<string, number>();

/**
 * 轮询刷新：签名变化或目录恢复时重拉列表；目录失效时把 error 标为 DIR_MISSING。
 * 返回 true 表示触发了重载。
 */
export function reloadIfChanged(path: string, showHidden: boolean): boolean {
  const key = `${showHidden ? "h1" : "h0"}:${path}`;
  const state = getDirState(path, showHidden);
  if (state.loading || inflight.has(key)) return false;
  // 去重：同一目录被多个分栏 / 多次可见性回调同时触发时，只允许一个探测窗口，
  // 避免 N 个分栏 → N 倍 `fs_dir_signature` IPC。
  const now = Date.now();
  const last = lastSignatureProbe.get(key) ?? 0;
  if (now - last < SIG_MIN_INTERVAL_MS) return false;
  lastSignatureProbe.set(key, now);
  const known = state.signatureModifiedMs;
  if (state.error === "DIR_MISSING") missingDirSnapshots.add(state);
  if (known === null && !missingDirSnapshots.has(state)) {
    refreshSignature(path, showHidden);
    return false;
  }
  const isCurrent = beginSignatureProbe(key, state);
  void (async () => {
    try {
      const sig = await fsDirSignature(path);
      if (!isCurrent()) return;
      if (!sig.exists || !sig.isDir) {
        const cur = getDirState(path, showHidden);
        missingDirSnapshots.add(cur);
        cur.error = "DIR_MISSING";
        notify(path, showHidden);
        return;
      }
      if (sig.modifiedMs !== known || missingDirSnapshots.has(state)) {
        loadDirSnapshot(path, showHidden, true, undefined, sig.modifiedMs);
      }
    } catch {
      // 签名探测失败：跳过本轮。
    }
  })();
  return false;
}

/** 文件操作完成后显式刷新相关目录（源与目标；两种隐藏态缓存都失效）。 */
export function invalidateDirs(paths: string[]): void {
  const targets = new Set(paths.map(dirEventKey));
  // Match the watcher’s Windows path comparison, but refresh each cached path
  // using its original spelling and hidden mode. Do not merge cache entries.
  for (const { path, showHidden } of [...cache.values()]) {
    if (targets.has(dirEventKey(path))) void refreshDir(path, showHidden, true);
  }
}

/** 仅供测试：清空进程内目录缓存与在途状态，避免用例之间共享分页。 */
export function __resetDirCacheForTests(): void {
  cache.clear();
  inflight.clear();
  reqSeq.clear();
  refreshing.clear();
  lastSignatureProbe.clear();
  lastEventReload.clear();
}

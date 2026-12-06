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

export interface DirState {
  path: string;
  showHidden: boolean;
  listing: FsEntry[] | null;
  truncated: boolean;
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
  loading: boolean;
  error: string | null;
  /** 上次加载的目录签名（轮询对比用）。 */
  signatureModifiedMs: number | null;
  fetchedAt: number;
}

const MAX_CACHE = 32;
const cache = new Map<string, DirState>();
const inflight = new Set<string>();
/** 每键请求序号：乱序响应只有最新序号允许落地（P0：强制刷新期间旧响应盖新）。 */
const reqSeq = new Map<string, number>();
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
      if (!listeners.has(candidate)) {
        victim = candidate;
        break;
      }
    }
    if (victim === null) break;
    cache.delete(victim);
    reqSeq.delete(victim);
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
    if (set && set.size === 0) listeners.delete(key);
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

let dirEventsReady = false;
let unlistenDirEvents: (() => void) | null = null;
const lastEventReload = new Map<string, number>();
const pendingEventReload = new Map<string, ReturnType<typeof setTimeout>>();

function dirEventKey(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

function sameDir(a: string, b: string): boolean {
  return dirEventKey(a) === dirEventKey(b);
}

function subscribedDirKeys(path: string): string[] {
  return [...listeners.keys()].filter((key) => listeners.get(key)?.size &&
    sameDir(key.slice(3), path) && cache.has(key));
}

function reloadChangedDirectory(path: string): void {
  for (const key of subscribedDirKeys(path)) {
    const hidden = key.startsWith("h1:");
    const dirPath = key.slice(3);
    loadDir(dirPath, hidden, true);
    // 同步签名，避免紧接着的轮询把同一次变化再判成「又变了」。
    void refreshSignature(dirPath, hidden);
  }
}

/**
 * 目录变化事件（`ReadDirectoryChangesW`）→ 只重载**有订阅者**的同一目录。
 *
 * 为什么需要：`fs_dir_signature` 只看目录自身的 mtime，外部程序**原地改写文件内容**
 * 不会改变父目录时间戳，4s 轮询发现不了。事件只负责「立刻重载」，不改变列表来源；
 * 事件通道不可用时轮询仍然工作（自动降级，不重试建链）。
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
}

/** 加载目录列表（并发去重；force 绕过去重但按序号裁决乱序）。 */
export function loadDir(path: string, showHidden: boolean, force = false): void {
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
  const seq = (reqSeq.get(key) ?? 0) + 1;
  reqSeq.set(key, seq);
  fsListDir(path, showHidden, 0)
    .then((listing) => {
      // 乱序裁决：只有最新一次请求允许落地（P0：旧响应覆盖新响应）。
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      const current = getDirState(path, showHidden);
      current.listing = listing.entries;
      current.truncated = listing.hasMore;
      current.hasMore = listing.hasMore;
      current.limitReached = false;
      current.diskScanned = listing.nextOffset;
      current.fetchedAt = Date.now();
      current.error = null;
      // 首次记录签名；后续轮询对比。
      if (current.signatureModifiedMs === null) {
        void refreshSignature(path, showHidden);
      }
    })
    .catch((e) => {
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      const current = getDirState(path, showHidden);
      // 强制刷新/轮询失败不得把已有列表变成空目录：保留 listing，只暴露错误。
      // 首次加载（listing === null）才进入整块错误态。
      if (current.listing === null) {
        current.hasMore = false;
        current.diskScanned = null;
      }
      current.error = e instanceof Error ? e.message : String(e);
    })
    .finally(() => {
      // 只有最新请求允许清理加载态：旧请求晚归不得清掉新请求的 inflight/loading。
      if ((reqSeq.get(key) ?? 0) !== seq) return;
      inflight.delete(key);
      const current = getDirState(path, showHidden);
      current.loading = false;
      notify(path, showHidden);
    });
}

/**
 * 正在进行的用户刷新（同一 `hide:path` 合并为同一个 Promise）。
 * 连续点击刷新 / 工具栏与右键菜单同时触发时只发一次 IPC；完成后移除条目。
 */
const refreshing = new Map<string, Promise<boolean>>();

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
  if (!force) {
    const existing = refreshing.get(key);
    if (existing) return existing;
  }
  touch(key);
  const entry = getDirState(path, showHidden);
  entry.loading = true;
  entry.error = null;
  notify(path, showHidden);
  inflight.add(key);
  const seq = (reqSeq.get(key) ?? 0) + 1;
  reqSeq.set(key, seq);
  const promise = fsListDir(path, showHidden, 0)
    .then((listing) => {
      // 乱序裁决：只有最新一次请求允许落地。
      if ((reqSeq.get(key) ?? 0) !== seq) return false;
      const current = getDirState(path, showHidden);
      current.listing = listing.entries;
      current.truncated = listing.hasMore;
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
      if ((reqSeq.get(key) ?? 0) === seq) {
        inflight.delete(key);
        const current = getDirState(path, showHidden);
        current.loading = false;
        notify(path, showHidden);
        // 序号仍是最新：映射里这一项属于本次请求，可以安全移除。
        refreshing.delete(key);
      }
    });
  refreshing.set(key, promise);
  return promise;
}

/**
 * 分页停滞错误码：后端声明 hasMore=true，但 `nextOffset` 未推进到当前 offset 之后。
 * 此时停止翻页并如实报错，绝不重复请求同一页，也不静默当作完整。
 */
export const PAGING_STALLED = "PAGING_STALLED";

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
  const initialEntries = [...(state.listing ?? [])];
  const maxEntries = Math.max(1, options.maxEntries ?? SELECT_ALL_MAX_ENTRIES);
  const pathsOf = (entries: FsEntry[]) => entries.map((entry) => joinPath(path, entry.name));

  if (state.listing && !state.hasMore && !state.loading) {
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
  const seq = (reqSeq.get(key) ?? 0) + 1;
  reqSeq.set(key, seq);
  inflight.add(key);
  state.loading = true;
  state.error = null;
  notify(path, showHidden);

  let entries = initialEntries;
  let offset = state.diskScanned ?? 0;
  let pages = 0;

  try {
    while (true) {
      if (options.signal?.aborted) throw new DirLoadAbortedError();
      const listing = await fsListDir(path, showHidden, offset);
      // 被更新请求取代：不落地、不改选择，静默结束（由调用方看 signal/序号）。
      if ((reqSeq.get(key) ?? 0) !== seq) throw new DirLoadAbortedError("目录请求已被更新取代");
      pages += 1;
      if (listing.hasMore && listing.nextOffset <= offset) {
        throw new Error(PAGING_STALLED);
      }
      const names = new Set(entries.map((entry) => entry.name));
      const additions = listing.entries.filter((entry) => !names.has(entry.name));
      if (entries.length + additions.length > maxEntries) {
        throw new DirLoadLimitError(entries.length, maxEntries);
      }
      entries = [...entries, ...additions];
      const current = getDirState(path, showHidden);
      current.listing = entries;
      current.diskScanned = listing.nextOffset;
      current.hasMore = listing.hasMore;
      current.truncated = listing.hasMore;
      current.fetchedAt = Date.now();
      notify(path, showHidden);
      options.onProgress?.({ path, loaded: entries.length, pages });
      if (!listing.hasMore) break;
      offset = listing.nextOffset;
      if (pages >= maxPages) {
        throw new DirLoadLimitError(entries.length, maxEntries);
      }
    }
    return {
      paths: pathsOf(entries),
      entries,
      loaded: entries.length,
      pages,
    };
  } catch (error) {
    const current = getDirState(path, showHidden);
    // 取消/上限是用户可理解的停止条件，不写入目录错误，避免列表切入错误态。
    if (
      !(error instanceof DirLoadAbortedError) &&
      !(error instanceof DirLoadLimitError)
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
  if (!state.hasMore || state.loading || inflight.has(key) || state.limitReached) return;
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
  const seq = (reqSeq.get(key) ?? 0) + 1;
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
      const additions = listing.entries.filter((e) => !names.has(e.name));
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
      current.truncated = listing.hasMore;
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

/** 拉一次目录签名并写入缓存（不通知订阅者——签名不是内容）。 */
async function refreshSignature(path: string, showHidden: boolean): Promise<void> {
  try {
    const sig = await fsDirSignature(path);
    const state = getDirState(path, showHidden);
    state.signatureModifiedMs = sig.modifiedMs;
    if (!sig.exists || !sig.isDir) {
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
 * 轮询刷新：签名变化才重拉列表；目录失效时把 error 标为 DIR_MISSING。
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
  if (known === null) {
    refreshSignature(path, showHidden);
    return false;
  }
  void (async () => {
    try {
      const sig = await fsDirSignature(path);
      if (!sig.exists || !sig.isDir) {
        const cur = getDirState(path, showHidden);
        cur.error = "DIR_MISSING";
        notify(path, showHidden);
        return;
      }
      if (sig.modifiedMs !== known) {
        const cur = getDirState(path, showHidden);
        cur.signatureModifiedMs = sig.modifiedMs;
        loadDir(path, showHidden, true);
      }
    } catch {
      // 签名探测失败：跳过本轮。
    }
  })();
  return false;
}

/** 文件操作完成后显式刷新相关目录（源与目标；两种隐藏态缓存都失效）。 */
export function invalidateDirs(paths: string[]): void {
  for (const path of paths) {
    for (const hidden of [false, true]) {
      const key = `${hidden ? "h1" : "h0"}:${path}`;
      // 强制刷新：不复用可能在操作前就发起的手动刷新，保证拿到操作后的内容。
      if (cache.has(key)) void refreshDir(path, hidden, true);
    }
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

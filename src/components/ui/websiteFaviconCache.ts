//! 网站图标的进程内缓存与请求调度（与 React 渲染无关）。
//!
//! 这里是 favicon 唯一的前端状态源，「网址」页与全局搜索共用同一份缓存：
//! - **Origin 级资源管理器**：同一站点的不同路径共享一条记录与一组订阅者；
//!   任意卡片刷新成功后，同 origin 的其他卡片同步更新，不再各存一份结果。
//! - **挂载保护**：正在显示或请求中的 origin 不参与淘汰，未显示记录只保留最近 200 条。
//! - **TTL 对齐后端**：内存记录按后端返回的 `fetched_at` 计算 7 天有效期，
//!   过期后重新走普通请求，不会长期绕过后端过期策略。
//! - **竞态防护**：每个 origin 有单调请求序号，强制刷新会让旧普通请求的结果失效。
//! - **失败冷却**：失败的 origin 30 秒内不再重复请求；已有上次有效图标时优先保留，
//!   不因一次刷新失败把整页图标打回占位。
//! - **真实渲染校验**：`img.onerror` 走 `handleFaviconRenderError` 失效缓存并做一次受限重试。

import { navWebsiteFavicon } from "../../lib/navigation";

const MAX_CONCURRENT = 4;
const MAX_CACHE_ENTRIES = 200;
/** 与后端一致：7 天。 */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 失败冷却：避免搜索/切视图时反复打失败请求。 */
const FAILURE_COOLDOWN_MS = 30 * 1000;

export interface FaviconEntry {
  dataUrl: string;
  mime: string;
  sourceUrl: string;
  fetchedAt: number;
}

interface Failure {
  at: number;
  message: string;
}

const entries = new Map<string, FaviconEntry>();
const failures = new Map<string, Failure>();
const inflight = new Map<string, { force: boolean; task: Promise<FaviconEntry> }>();
const listeners = new Map<string, Set<() => void>>();
/** 每个 origin 已尝试过的 onerror 重试次数（防止死循环）。 */
const renderRetries = new Map<string, number>();
/** 同 origin 共用快照；只有该 origin 的数据真实变化才替换引用。 */
const snapshotCache = new Map<string, FaviconSnapshot>();
/** 只淘汰无订阅且无在途请求的 origin，按最后释放顺序保留最近记录。 */
const unusedOrigins = new Set<string>();

export type FaviconSnapshot =
  | { status: "loading" }
  | { status: "ready"; entry: FaviconEntry; error: string | null }
  | { status: "fallback"; error: string | null };

export const SERVER_FAVICON_SNAPSHOT: FaviconSnapshot = { status: "loading" };

let active = 0;
const queue: Array<() => void> = [];

/** 规范化 origin：scheme + 小写 host + 端口（默认端口补齐），按站点共享缓存。 */
export function faviconOrigin(url: string): string {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const run = queue.shift();
    run?.();
  }
}

function withSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          active = Math.max(0, active - 1);
          pump();
        });
    };
    if (active < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

function notify(origin: string): void {
  const set = listeners.get(origin);
  if (!set) return;
  for (const listener of set) listener();
}

function releaseUnused(origin: string): void {
  if (listeners.has(origin) || inflight.has(origin)) return;
  unusedOrigins.delete(origin);
  unusedOrigins.add(origin);
  while (unusedOrigins.size > MAX_CACHE_ENTRIES) {
    const oldest = unusedOrigins.values().next().value;
    if (oldest === undefined) break;
    unusedOrigins.delete(oldest);
    entries.delete(oldest);
    failures.delete(oldest);
    renderRetries.delete(oldest);
    snapshotCache.delete(oldest);
  }
}

export function subscribeFavicon(origin: string, listener: () => void): () => void {
  unusedOrigins.delete(origin);
  let set = listeners.get(origin);
  if (!set) {
    set = new Set();
    listeners.set(origin, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      listeners.delete(origin);
      releaseUnused(origin);
    }
  };
}

function isFresh(entry: FaviconEntry, now = Date.now()): boolean {
  return now - entry.fetchedAt < CACHE_TTL_MS;
}

function remember(origin: string, entry: FaviconEntry): void {
  entries.set(origin, entry);
  failures.delete(origin);
}

function parseFetchedAt(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function failureMessage(origin: string): string | null {
  return failures.get(origin)?.message ?? null;
}

function inCooldown(origin: string): boolean {
  const failure = failures.get(origin);
  return Boolean(failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS);
}

function markFailure(origin: string, error: unknown): void {
  failures.set(origin, {
    at: Date.now(),
    message: error instanceof Error ? error.message : String(error),
  });
  notify(origin);
}

interface RequestOptions {
  force: boolean;
  /** 绕过失败冷却（仅用于「缓存损坏后的一次受限重试」）。 */
  bypassCooldown?: boolean;
}

/** 统一网络请求：同一 origin 的在途请求复用；代际不一致的结果直接丢弃。 */
function request(origin: string, url: string, options: RequestOptions): Promise<FaviconEntry> {
  const pending = inflight.get(origin);
  if (pending && (!options.force || pending.force)) return pending.task;
  if (!options.force && !options.bypassCooldown && inCooldown(origin)) {
    return Promise.reject(new Error(failureMessage(origin) ?? "图标暂不可用"));
  }
  // 强刷先让旧结果失效，再等旧 IPC 结束，避免后端缓存被慢响应反向覆盖。
  const task: Promise<FaviconEntry> = Promise.resolve(pending?.task)
    .catch(() => undefined)
    .then(() => withSlot(() => navWebsiteFavicon(url, options.force)))
    .then((data) => {
      const entry: FaviconEntry = {
        dataUrl: data.data_url,
        mime: data.mime,
        sourceUrl: data.source_url,
        fetchedAt: parseFetchedAt(data.fetched_at),
      };
      if (inflight.get(origin)?.task === task) {
        remember(origin, entry);
        if (!options.bypassCooldown) renderRetries.delete(origin);
        notify(origin);
      }
      return entry;
    })
    .catch((error: unknown) => {
      if (inflight.get(origin)?.task === task) markFailure(origin, error);
      throw error;
    })
    .finally(() => {
      if (inflight.get(origin)?.task === task) {
        inflight.delete(origin);
        releaseUnused(origin);
      }
    });
  inflight.set(origin, { force: options.force, task });
  return task;
}

/** 普通加载：新鲜缓存 → 在途请求 → 网络。 */
export function loadFavicon(origin: string, url: string): Promise<FaviconEntry> {
  const hit = entries.get(origin);
  if (hit && isFresh(hit)) {
    return Promise.resolve(hit);
  }
  return request(origin, url, { force: false });
}

/** 仅由用户点击调用；共享同源在途强刷，不把动作保存在组件状态中重放。 */
export function refreshWebsiteFavicon(url: string): Promise<FaviconEntry> {
  return request(faviconOrigin(url), url, { force: true });
}

export function faviconSnapshot(origin: string, url: string): FaviconSnapshot {
  const cached = snapshotCache.get(origin);
  const entry = entries.get(origin);
  const error = failureMessage(origin);
  let value: FaviconSnapshot;
  if (entry) {
    if (cached?.status === "ready" && cached.entry === entry && cached.error === error) {
      return cached;
    }
    value = { status: "ready", entry, error };
  } else if (!url.trim() || error !== null) {
    if (cached?.status === "fallback" && cached.error === error) return cached;
    value = { status: "fallback", error };
  } else {
    value = SERVER_FAVICON_SNAPSHOT;
  }
  snapshotCache.set(origin, value);
  return value;
}

/**
 * 图片渲染失败：只在「当前展示的仍是这条缓存」时失效它，避免旧 `<img>` 的
 * onerror 误删同源新结果；首次失败允许一次受限重试，之后进入失败回退。
 */
export function handleFaviconRenderError(
  origin: string,
  expectedDataUrl: string,
  url: string,
): void {
  const entry = entries.get(origin);
  if (!entry || entry.dataUrl !== expectedDataUrl) return;
  const retries = renderRetries.get(origin) ?? 0;
  entries.delete(origin);
  if (retries >= 1) {
    markFailure(origin, "图标无法显示");
    return;
  }
  failures.delete(origin);
  notify(origin);
  // 一次受限重试：后端缓存读取也会做解码校验，损坏文件会重新抓取。
  renderRetries.set(origin, retries + 1);
  void request(origin, url, { force: false, bypassCooldown: true }).catch(() => undefined);
}

/** 稳定备用色：按 origin 哈希到 6 个主题色 token，不写死色值。 */
export function faviconTone(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return hash % 6;
}

export function faviconLetter(name: string | undefined, origin: string): string {
  const trimmed = (name ?? "").trim();
  if (trimmed) return trimmed.charAt(0).toUpperCase();
  const host = origin.replace(/^https?:\/\//i, "").split(":")[0].replace(/^www\./i, "");
  return (host.charAt(0) || "?").toUpperCase();
}

/** 测试/诊断用：清空进程内图标缓存与冷却状态。 */
export function resetFaviconCacheForTests(): void {
  entries.clear();
  failures.clear();
  inflight.clear();
  renderRetries.clear();
  snapshotCache.clear();
  unusedOrigins.clear();
}

/** 测试/诊断用：读取某 origin 当前缓存条目（不触发网络）。 */
export function faviconCacheEntryForTests(url: string): FaviconEntry | null {
  return entries.get(faviconOrigin(url)) ?? null;
}

/** 测试/诊断用：备用色映射稳定且只在 0~5 之间。 */
export function faviconFallbackToneForTests(seed: string): number {
  return faviconTone(seed);
}

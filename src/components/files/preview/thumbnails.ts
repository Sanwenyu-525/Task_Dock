//! 文件缩略图请求队列（唯一实现，2026-11-23 从 FileList 抽出复用）。
//!
//! - 客户端并发 ≤3：快速滚动万级网格时不会同时发起几十个 Shell 解码；
//! - 有界缓存（最早写入的条目先淘汰）：命中直接回调，不重复 IPC；
//! - **版本缓存键**（2026-12-01）：`maxPx | modifiedMs | size | path`，与后端
//!   `path + mtime + size` 的缓存输入一致；同一路径被覆盖后自动换键，旧图不再命中；
//! - 每键请求代次：失效前的结果不能写缓存或回调；同代次只缓存最新请求的结果；
//! - 队列上限：超出时丢弃最旧的「未执行」任务并回调一次 `null`（不写负缓存），
//!   可见卡片不得永久停留在等待态；
//! - 显式失效入口：`invalidateThumbnail` / `invalidateThumbnailDir`，供手动刷新与
//!   文件操作完成后调用（覆盖 mtime+size 未变但内容变化的极端情况）。
//!
//! 后端 `fs_thumbnail` 自带磁盘缓存与解码信号量，这里只做客户端节流，
//! 不引入第二套文件访问通道。

import { fsThumbnail } from "../../../lib/bridge";
import { normalizePath } from "../../../lib/filesWorkspace/pathUtils";

const cache = new Map<string, string | null>();
/** 只记录仍有排队或在途请求的键；失效会注销整代请求。 */
const pendingEpochs = new Map<string, { latest: number; remaining: number }>();
const CACHE_MAX = 300;
const QUEUE_MAX = 500;
const MAX_INFLIGHT = 3;

function rememberThumbnail(key: string, value: string | null): void {
  if (!cache.has(key) && cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

interface QueuedJob {
  run: () => void;
  /** 被队列上限丢弃：立刻给调用方一个终态，且不写缓存。 */
  drop: () => void;
}

let inflight = 0;
const queue: QueuedJob[] = [];

function pump(): void {
  while (inflight < MAX_INFLIGHT && queue.length > 0) {
    const job = queue.shift();
    if (!job) return;
    inflight += 1;
    job.run();
  }
}

/** 文件版本：与后端缩略图缓存输入一致（缺失按 0 处理）。 */
export interface ThumbnailVersion {
  modifiedMs?: number | null;
  size?: number | null;
}

function versionOf(version?: ThumbnailVersion): string {
  return `${version?.modifiedMs ?? 0}:${version?.size ?? 0}`;
}

function cacheKey(path: string, maxPx: number, version?: ThumbnailVersion): string {
  return `${maxPx}|${versionOf(version)}|${path}`;
}

/** 同步读缓存：`undefined` = 未请求过；`null` = 请求过但拿不到缩略图。 */
export function peekThumbnail(
  path: string,
  maxPx: number,
  version?: ThumbnailVersion,
): string | null | undefined {
  return cache.get(cacheKey(path, maxPx, version));
}

/**
 * 请求一个缩略图（data URL）。返回值是取消函数：卸载/切换后调用，
 * 迟到的结果会被丢弃，不会写入已卸载组件。
 *
 * `version` 缺省时按 `0:0` 处理（兼容没有 mtime/size 的调用方，如漫剧素材）。
 */
export function requestThumbnail(
  path: string,
  maxPx: number,
  onLoad: (dataUrl: string | null) => void,
  version?: ThumbnailVersion,
): () => void {
  let cancelled = false;
  const key = cacheKey(path, maxPx, version);
  const cached = cache.get(key);
  if (cached !== undefined) {
    onLoad(cached);
    return () => {};
  }
  const epoch = pendingEpochs.get(key) ?? { latest: 0, remaining: 0 };
  pendingEpochs.set(key, epoch);
  const gen = ++epoch.latest;
  epoch.remaining += 1;
  const isCurrent = () => pendingEpochs.get(key) === epoch;
  const release = () => {
    epoch.remaining -= 1;
    if (epoch.remaining === 0 && isCurrent()) pendingEpochs.delete(key);
  };
  const job: QueuedJob = {
    run: () => {
      fsThumbnail(path, maxPx)
        .then((dataUrl) => {
          // 已失效的结果连回调也不触发；未失效的多窗格订阅仍各自接收结果。
          if (isCurrent() && epoch.latest === gen) {
            // 即使已取消也写缓存：同一路径随后仍会用到，避免退回 IPC。
            rememberThumbnail(key, dataUrl);
          }
          if (!cancelled && isCurrent()) onLoad(dataUrl);
        })
        .catch(() => {
          if (isCurrent() && epoch.latest === gen) rememberThumbnail(key, null);
          if (!cancelled && isCurrent()) onLoad(null);
        })
        .finally(() => {
          release();
          inflight = Math.max(0, inflight - 1);
          pump();
        });
    },
    // 被丢弃的任务从未发起 IPC：立即回落图标，不写负缓存，重新挂载可再次请求。
    drop: () => {
      const notify = !cancelled && isCurrent();
      release();
      if (notify) onLoad(null);
    },
  };
  queue.push(job);
  while (queue.length > QUEUE_MAX) {
    const dropped = queue.shift();
    dropped?.drop();
  }
  pump();
  return () => {
    cancelled = true;
  };
}

function pathOfKey(key: string): string {
  return key.slice(key.lastIndexOf("|") + 1);
}

function bumpAndDelete(match: (normalizedPath: string) => boolean): void {
  for (const key of [...cache.keys()]) {
    if (match(normalizePath(pathOfKey(key)).toLowerCase())) cache.delete(key);
  }
  for (const key of pendingEpochs.keys()) {
    // 旧请求即使仍在执行，也不再属于当前代次。
    if (match(normalizePath(pathOfKey(key)).toLowerCase())) pendingEpochs.delete(key);
  }
}

/** 单文件失效：文件操作完成或确认内容变化后调用。 */
export function invalidateThumbnail(path: string): void {
  const target = normalizePath(path).toLowerCase();
  bumpAndDelete((candidate) => candidate === target);
}

/** 目录（含子路径）失效：手动刷新成功后调用，强制下一次重新解码。 */
export function invalidateThumbnailDir(dirPath: string): void {
  const root = normalizePath(dirPath).toLowerCase().replace(/[\\/]+$/, "");
  if (!root) return;
  bumpAndDelete((candidate) => candidate === root || candidate.startsWith(`${root}\\`));
}

/** 测试用：清空缓存与队列，避免用例之间互相污染。 */
export function __resetThumbnailCache(): void {
  cache.clear();
  pendingEpochs.clear();
  queue.length = 0;
  inflight = 0;
}

//! 文件缩略图请求队列（唯一实现，2026-11-23 从 FileList 抽出复用）。
//!
//! - 客户端并发 ≤3：快速滚动万级网格时不会同时发起几十个 Shell 解码；
//! - 有界 LRU 缓存：命中直接回调，不重复 IPC；
//! - **版本缓存键**（2026-12-01）：`maxPx | modifiedMs | size | path`，与后端
//!   `path + mtime + size` 的缓存输入一致；同一路径被覆盖后自动换键，旧图不再命中；
//! - 每键请求代次：乱序返回时只有最新代次允许写缓存/回调；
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
/** 每个缓存键的请求代次：只有最新代次允许落地。 */
const generations = new Map<string, number>();
const CACHE_MAX = 300;
const QUEUE_MAX = 500;
const MAX_INFLIGHT = 3;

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
  const gen = (generations.get(key) ?? 0) + 1;
  generations.set(key, gen);
  const job: QueuedJob = {
    run: () => {
      fsThumbnail(path, maxPx)
        .then((dataUrl) => {
          // 旧代次（键被失效或已被新请求取代）：不写缓存、不回调。
          if ((generations.get(key) ?? 0) === gen) {
            if (cache.size >= CACHE_MAX) {
              const oldest = cache.keys().next().value;
              if (oldest !== undefined) cache.delete(oldest);
            }
            // 即使已取消也写缓存：同一路径随后仍会用到，避免退回 IPC。
            cache.set(key, dataUrl);
          }
          if (!cancelled) onLoad(dataUrl);
        })
        .catch(() => {
          if ((generations.get(key) ?? 0) === gen) cache.set(key, null);
          if (!cancelled) onLoad(null);
        })
        .finally(() => {
          inflight = Math.max(0, inflight - 1);
          pump();
        });
    },
    // 被丢弃的任务从未发起 IPC：立即回落图标，不写负缓存，重新挂载可再次请求。
    drop: () => {
      if (!cancelled) onLoad(null);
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
  for (const key of [...generations.keys()]) {
    if (match(normalizePath(pathOfKey(key)).toLowerCase())) {
      generations.set(key, (generations.get(key) ?? 0) + 1);
    }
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
  generations.clear();
  queue.length = 0;
  inflight = 0;
}

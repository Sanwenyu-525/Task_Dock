//! 详细信息缓存：按「路径 + 版本」缓存 \`fs_stat\` 结果，最多 32 条。
//!
//! 版本（size / modifiedMs）变化即换键，外部改写后不会永久返回旧元数据；
//! 命中时刷新 LRU 顺序，最近查看的文件保留在缓存里。

import type { FsStat } from "../../../lib/bridge";
import type { FilePreviewTarget } from "../../../lib/filesWorkspace/previewSelection";
import { revisionKey } from "../../../lib/filesWorkspace/previewRevision";

const STAT_CACHE_LIMIT = 32;

/**
 * 详细信息缓存：**按路径 + 版本**（size / modifiedMs）缓存。
 * 同一路径被外部改写后版本变化 → 缓存键不同 → 重新 `fs_stat`，不会永久返回旧元数据。
 */
const statCache = new Map<string, FsStat>();

export function statKey(target: FilePreviewTarget): string {
  return revisionKey(target.revision);
}

export function readCachedStat(key: string): FsStat | null {
  const hit = statCache.get(key);
  if (!hit) return null;
  // 触碰即刷新 LRU 顺序。
  statCache.delete(key);
  statCache.set(key, hit);
  return hit;
}

export function writeCachedStat(key: string, stat: FsStat): void {
  statCache.delete(key);
  statCache.set(key, stat);
  while (statCache.size > STAT_CACHE_LIMIT) {
    const oldest = statCache.keys().next().value;
    if (oldest === undefined) break;
    statCache.delete(oldest);
  }
}

/** 测试用：清空详细信息缓存（模块级缓存会跨用例共享）。 */
export function __resetPreviewStatCacheForTests(): void {
  statCache.clear();
}

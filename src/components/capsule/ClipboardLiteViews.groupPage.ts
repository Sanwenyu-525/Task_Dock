//! ClipboardLiteViews 截图组分页读取：从 ClipboardLiteViews.tsx 拆出。
//!
//! 职责：组条目分页的 LRU 缓存、并发 in-flight 合并、revision/代际失效与有界读取。
//! 缓存状态为模块级单例（与原实现一致）；本模块不渲染 DOM，也不订阅视图生命周期。

import { clipboardGroupPage, type ClipboardGroup, type ClipboardGroupPage } from "../../lib/bridge";
import { groupSignature } from "./ClipboardLiteViews.helpers";

/**
 * 缓存键：组 + 分页范围 + 是否仅图片 + 后端 revision；任一项变化都不复用。
 * `revision` 未知时返回空串，表示该组尚无可用缓存（必须真实请求一次）。
 */
export function groupPageCacheKey(
  groupId: string,
  limit: number,
  offset: number,
  imagesOnly: boolean,
  revision: string | null,
): string {
  if (!revision) return "";
  return `${groupId}|${limit}|${offset}|${imagesOnly ? 1 : 0}|${revision}`;
}

const GROUP_PAGE_CACHE_MAX = 12;
/** 缓存值同时记录抓取时的组摘要，命中前再校验一次列表快照。 */
interface CachedGroupPage {
  page: ClipboardGroupPage;
  signature: string;
}
const groupPageCache = new Map<string, CachedGroupPage>();
const groupPageInflight = new Map<string, Promise<ClipboardGroupPage>>();
/** 每个组最近一次的 revision：用于算出探测键；清空后重新从后端取。 */
const groupPageRevision = new Map<string, string>();
/** 列表快照变化时自增：清空后旧的 in-flight 响应不得再写回缓存。 */
let groupPageEpoch = 0;

/** 列表快照变化（新增/删除/移动/分组修改）时整体失效封面与预览缓存。 */
export function clearGroupPageCache() {
  groupPageEpoch += 1;
  groupPageCache.clear();
  groupPageInflight.clear();
  groupPageRevision.clear();
}

/**
 * 有界读取组条目：同一 revision + 同一范围只发一次 IPC（并发也合并），
 * 不同组/分页/范围/内容不复用；失败不写缓存。
 */
export function loadGroupPage(
  group: ClipboardGroup,
  limit: number,
  offset = 0,
  imagesOnly = false,
): Promise<ClipboardGroupPage> {
  const signature = groupSignature(group);
  const revision = groupPageRevision.get(group.id) ?? null;
  const key = groupPageCacheKey(group.id, limit, offset, imagesOnly, revision);
  if (key) {
    const hit = groupPageCache.get(key);
    if (hit) {
      if (hit.signature === signature) return Promise.resolve(hit.page);
      // 列表摘要已变（例如组内图片被删/移动），该 revision 下的缓存不再可信。
      groupPageCache.delete(key);
      groupPageRevision.delete(group.id);
    }
  }
  const pendingKey =
    key || `${group.id}|${limit}|${offset}|${imagesOnly ? 1 : 0}|?|${signature}`;
  const pending = groupPageInflight.get(pendingKey);
  if (pending) return pending;
  const epoch = groupPageEpoch;
  const p = clipboardGroupPage(group.id, { limit, offset, imagesOnly }).then(
    (page) => {
      groupPageInflight.delete(pendingKey);
      if (epoch === groupPageEpoch) {
        const pageRevision = page.revision || "0";
        const pageKey = groupPageCacheKey(group.id, limit, offset, imagesOnly, pageRevision);
        // 该组 revision 已变化：旧 revision 的条目（含其它分页/封面）全部作废；
        // 同 revision 的其它范围（封面 limit 1 / 预览 limit 9）继续保留。
        for (const [oldKey, entry] of groupPageCache) {
          if (entry.page.groupId === group.id && entry.page.revision !== pageRevision) {
            groupPageCache.delete(oldKey);
          }
        }
        if (
          pageKey &&
          !groupPageCache.has(pageKey) &&
          groupPageCache.size >= GROUP_PAGE_CACHE_MAX
        ) {
          const oldest = groupPageCache.keys().next().value;
          if (oldest !== undefined) groupPageCache.delete(oldest);
        }
        if (pageKey) groupPageCache.set(pageKey, { page, signature });
        groupPageRevision.set(group.id, pageRevision);
      }
      return page;
    },
    (e) => {
      groupPageInflight.delete(pendingKey);
      throw e;
    },
  );
  groupPageInflight.set(pendingKey, p);
  return p;
}

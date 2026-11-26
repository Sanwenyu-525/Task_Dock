//! 章节资料写操作的领域内协调器（2026-11-24）。
//!
//! 为什么需要它，而不是组件内的 `busyState`：
//!
//! 1. `ProjectWorkspacePanel` 只在 `activeModule === "manuscript"` 时挂载正文模块。
//!    用户从正文切到概览/设定，`ChapterContextPanel` 会被卸载；如果锁存在组件里，
//!    卸载即丢失——用户在别的章节重新进入时，看不到原章节仍有写请求在途，
//!    可能对同一条引用再发一次写，两个请求逆序完成后旧值覆盖新值。
//! 2. 单一 BusyOp 只能记住「最后一次」操作：第一章节的锁会被第二章节的操作覆盖。
//!
//! 因此锁放在**小说领域模块级**（不是全局任务系统）：按 `projectId + chapterId`
//! 分桶，桶里记录进行操作的操作 ID 集合。组件只通过 acquire / release 使用它，
//! 渲染时读取当前桶的快照；不同章节互不影响，同一章节的任何写操作互斥。
//!
//! 生命周期：
//! - acquire 只允许在没有其他写操作的章节里成功；
//! - release 只释放自己持有的 ID（别人不能替它释放）；
//! - 请求真正结束（成功或失败）才 release；组件卸载**不会**重置桶；
//! - 卸载后的旧请求仍会调用 release，因此重新挂载后锁会正确消失。

export interface ChapterRefOpScope {
  projectId: string;
  chapterId: string | null;
}

const buckets = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
/** 每个桶的快照缓存：`useSyncExternalStore` 要求未变化时返回同一引用。 */
const snapshots = new Map<string, readonly string[]>();
const EMPTY_OPS: readonly string[] = Object.freeze([]);

export function chapterRefOpKey(projectId: string, chapterId: string | null): string {
  return `${projectId}\u0001${chapterId ?? ""}`;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function snapshotOf(key: string): readonly string[] {
  const bucket = buckets.get(key);
  if (!bucket || bucket.size === 0) {
    snapshots.delete(key);
    return EMPTY_OPS;
  }
  const cached = snapshots.get(key);
  if (cached && cached.length === bucket.size) {
    // 内容变化但长度相同（并发增删）时按集合顺序重新比对，避免返回过期快照。
    let same = true;
    let index = 0;
    for (const id of bucket) {
      if (cached[index] !== id) {
        same = false;
        break;
      }
      index += 1;
    }
    if (same) return cached;
  }
  const next = Object.freeze([...bucket]);
  snapshots.set(key, next);
  return next;
}

/** 当前章节的写操作 ID 快照；空桶返回稳定空数组。 */
export function listChapterRefOps(projectId: string, chapterId: string | null): readonly string[] {
  return snapshotOf(chapterRefOpKey(projectId, chapterId));
}

export function isChapterRefBusy(projectId: string, chapterId: string | null): boolean {
  return listChapterRefOps(projectId, chapterId).length > 0;
}

/**
 * 尝试获取当前章节的写锁。
 *
 * 同一章节已有任何未完成写操作时返回 false——章节资料是同一张表上的
 * 「出现类型 / 顺序 / 备注」，允许同一章节内并行写会让后到的旧值覆盖新值。
 * 不同章节各自一个桶，互不阻塞。
 */
export function acquireChapterRefOp(
  projectId: string,
  chapterId: string | null,
  opId: string,
): boolean {
  if (!chapterId) return false;
  const key = chapterRefOpKey(projectId, chapterId);
  const existing = buckets.get(key);
  if (existing && existing.size > 0) return false;
  const bucket = existing ?? new Set<string>();
  bucket.add(opId);
  buckets.set(key, bucket);
  snapshots.delete(key);
  emit();
  return true;
}

/** 只释放自己持有的操作；返回是否真的释放了。 */
export function releaseChapterRefOp(
  projectId: string,
  chapterId: string | null,
  opId: string,
): boolean {
  if (!chapterId) return false;
  const key = chapterRefOpKey(projectId, chapterId);
  const bucket = buckets.get(key);
  if (!bucket || !bucket.has(opId)) return false;
  bucket.delete(opId);
  if (bucket.size === 0) buckets.delete(key);
  snapshots.delete(key);
  emit();
  return true;
}

export function subscribeChapterRefOps(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅测试使用：清空所有桶与监听者，避免用例之间互相污染。 */
export function __resetChapterRefOpsForTests(): void {
  buckets.clear();
  snapshots.clear();
  listeners.clear();
}

// 同步结果 → 页面是否需要重查。
//
// 所有模式的实际落库变化（成功或失败前已提交）均通过此信号通知。
// App 只负责版本号自增；数据变化不能冒充同步成功或触发附件传输。
import type { SyncLastResult } from "../../db/sync";

/**
 * 本轮同步是否改变了本机可见数据。
 *
 * - `applied`：pull 新增/更新了记录；
 * - `deleted`：pull 墓碑软删了记录（旧实现只看 applied，删除后列表不刷新）；
 * - `deferred`：生活同步把变更放进待处理队列，DeferredSyncScreen 需要刷新；
 * - `conflicts`：push 产生冲突记录，ConflictScreen 需要刷新。
 *
 * `skipped` / `stale` 不改变本机数据，`pushed` 只清空 outbox（同步页自己订阅状态），
 * 都不触发列表重查。
 */
export function syncChangedLocalData(result: SyncLastResult): boolean {
  return (
    result.applied > 0 ||
    result.deleted > 0 ||
    result.deferred > 0 ||
    result.conflicts > 0
  );
}

// A committed-data signal, not a successful-round signal. The scheduler
// retains its independent completion lifecycle for other consumers.
type Listener = () => void;
const listeners = new Set<Listener>();
let revision = 0;

/** Snapshot of committed sync invalidations, including changes before a UI subscribes. */
export function getSyncDataRevision(): number { return revision; }

export function subscribeSyncDataChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifySyncDataChanged(result: SyncLastResult, visibleMetadataChanged=false): void {
  // A confirmed capability change can affect local delivery labels without
  // claiming that any new content was applied or that transport completed.
  if (!visibleMetadataChanged && !syncChangedLocalData(result)) return;
  notifySyncVisibleMetadataChanged();
}

export function notifySyncVisibleMetadataChanged():void {
  revision += 1;
  for (const listener of listeners) {
    try { listener(); } catch { /* A refresh failure cannot undo a SQLite commit. */ }
  }
}

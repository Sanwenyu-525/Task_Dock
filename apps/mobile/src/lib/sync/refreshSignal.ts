// 同步结果 → 页面是否需要重查。
//
// 为什么单独成模块：这是纯判定，可被单测直接覆盖；App.tsx 只负责把结论变成
// 一次版本号自增，不在渲染层重复写条件。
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

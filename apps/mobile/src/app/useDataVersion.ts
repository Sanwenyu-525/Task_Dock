// 全局数据版本：一次自增代表「本机可见数据可能已变化」。
//
// 为什么放在一起：任务/笔记/收集箱/生活记录、同步落地、通知动作最终都收敛到同一个
// 失效信号；页面只需要接收 version 并重查，不需要知道变化来自哪个入口。
// 这里不引入状态库：一个计数器 + 三个既有订阅源已经足够。
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { getLocalDataRevision, subscribeLocalChange } from "../lib/sync/localChange";
import { getSyncDataRevision, subscribeSyncDataChanged } from "../lib/sync/refreshSignal";
import { subscribeReminderActions } from "../notifications/actions";

export type BumpDataVersion = () => void;

const getCommittedRevision = () => getSyncDataRevision() + getLocalDataRevision();
function subscribeCommittedChanges(listener: () => void): () => void {
  const stopSync = subscribeSyncDataChanged(listener);
  const stopLocal = subscribeLocalChange(listener);
  return () => { stopSync(); stopLocal(); };
}

/**
 * 返回 `[version, bump]`。
 *
 * - 成功同步或失败前已确认提交的本机数据变化（新增/更新/删除/延后/冲突）→ 自增；
 * - 任意业务写入提交成功 → 自增（本地其它页面立刻看到新数据）；
 * - 通知动作改库 → 自增。
 */
export function useDataVersion(): [number, BumpDataVersion] {
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((value) => value + 1), []);

  // A committed change can arrive after the catalog rendered but before its
  // passive subscription. Snapshot + subscription reconciles that gap as
  // well as ordinary notifications; empty sync rounds still do not advance.
  // The engine event remains independent of automatic-sync completion.
  const committed = useSyncExternalStore(subscribeCommittedChanges, getCommittedRevision);

  useEffect(() => subscribeReminderActions(bump), [bump]);

  return [version + committed, bump];
}

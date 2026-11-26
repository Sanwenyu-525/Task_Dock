// 全局数据版本：一次自增代表「本机可见数据可能已变化」。
//
// 为什么放在一起：任务/笔记/收集箱/生活记录、同步落地、通知动作最终都收敛到同一个
// 失效信号；页面只需要接收 version 并重查，不需要知道变化来自哪个入口。
// 这里不引入状态库：一个计数器 + 三个既有订阅源已经足够。
import { useCallback, useEffect, useState } from "react";

import { subscribeSyncCompleted } from "../lib/sync/autoSync";
import { subscribeLocalChange } from "../lib/sync/localChange";
import { syncChangedLocalData } from "../lib/sync/refreshSignal";
import { subscribeReminderActions } from "../notifications/actions";

export type BumpDataVersion = () => void;

/**
 * 返回 `[version, bump]`。
 *
 * - 同步完成且真的改了本机数据（新增/更新/删除/延后/冲突）→ 自增；
 * - 任意业务写入提交成功 → 自增（本地其它页面立刻看到新数据）；
 * - 通知动作改库 → 自增。
 */
export function useDataVersion(): [number, BumpDataVersion] {
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    return subscribeSyncCompleted((result) => {
      if (syncChangedLocalData(result)) bump();
    });
  }, [bump]);

  useEffect(() => subscribeLocalChange(bump), [bump]);

  useEffect(() => subscribeReminderActions(bump), [bump]);

  return [version, bump];
}

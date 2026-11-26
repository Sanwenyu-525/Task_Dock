// 业务写入的统一收口：事务提交成功后才发出一次「本地数据已变更」信号。
//
// 为什么需要这一层：
// - 自动同步只依赖一个信号，不允许每个 UI 按钮各自实现「保存后通知」；
// - 信号必须晚于提交：事务回滚时不能触发网络请求，否则会把未落库的内容同步出去；
// - 一次事务只发一次：同一事务内的多条写入（例如收集箱转任务同时建任务、改归属、
//   删条目）必须合并成一个事件，避免防抖窗口内重复排队。
//
// 边界：本模块只依赖零依赖的 lib/sync/localChange，不 import 任何同步实现，
// 因此 db/* → lib/sync/localChange 不会形成 db → lib → db 的循环依赖。
import type { SQLiteDatabase } from "expo-sqlite";

import { notifyLocalChange } from "../lib/sync/localChange";

export interface LocalWriteOptions {
  /**
   * 是否真的改动了业务数据。默认 true。
   * 空补丁、幂等命中、目标行不存在时传 false：不产生无意义的同步请求。
   */
  changed?: () => boolean;
}

/**
 * 执行一个业务写事务，并在提交成功后通知一次。
 *
 * `body` 内不得发起网络请求：事务持有 SQLite 写锁，网络等待会放大锁窗口；
 * 需要外发的操作由调用方在 await 本函数之后进行。
 */
export async function withLocalWrite(
  db: SQLiteDatabase,
  body: () => Promise<void>,
  options: LocalWriteOptions = {},
): Promise<void> {
  await db.withTransactionAsync(body);
  if (options.changed ? options.changed() : true) {
    notifyLocalChange();
  }
}

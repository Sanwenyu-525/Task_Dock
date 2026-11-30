//! 行动数据跨 WebView 失效事件。
//!
//! Rust 命令成功修改数据库后广播；事件只表示“旧数据已失效”，
//! 各 WebView 必须用自己的 Store 重新查询，不能依赖其他窗口的内存状态。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const ACTIONS_DATA_INVALIDATED_EVENT = "actions-data-invalidated";

export type ActionsDataOperation = "ack" | "unack";

export interface ActionsDataInvalidatedPayload {
  operation: ActionsDataOperation;
  /** 实际变更条数；0 不广播。 */
  changed: number;
}

function parsePayload(payload: unknown): ActionsDataInvalidatedPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  const operation = value.operation;
  if (operation !== "ack" && operation !== "unack") return null;
  const changed = value.changed;
  if (typeof changed !== "number" || !Number.isInteger(changed) || changed <= 0) return null;
  return { operation, changed };
}

/** 订阅行动数据失效事件；非法载荷直接丢弃，不制造无意义刷新。 */
export const onActionsDataInvalidated = (
  cb: (payload: ActionsDataInvalidatedPayload) => void,
): Promise<UnlistenFn> =>
  listen<unknown>(ACTIONS_DATA_INVALIDATED_EVENT, (event) => {
    const payload = parsePayload(event.payload);
    if (payload) cb(payload);
  });

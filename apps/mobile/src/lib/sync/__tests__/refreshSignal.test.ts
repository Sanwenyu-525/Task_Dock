// 同步结果 → 数据失效判定：新增/更新/删除/延后/冲突都必须刷新，纯拉取无变化不刷新。
import { describe, expect, it } from "vitest";

import type { SyncLastResult } from "../../../db/sync";
import { syncChangedLocalData } from "../refreshSignal";

function result(overrides: Partial<SyncLastResult> = {}): SyncLastResult {
  return {
    at: 1,
    pulled: 0,
    applied: 0,
    deleted: 0,
    stale: 0,
    deferred: 0,
    rejected: 0,
    skipped: 0,
    pushed: 0,
    conflicts: 0,
    ...overrides,
  };
}

describe("syncChangedLocalData", () => {
  it("新增/更新后需要刷新", () => {
    expect(syncChangedLocalData(result({ applied: 2 }))).toBe(true);
  });

  it("只删除也必须刷新（旧实现只判 applied）", () => {
    expect(syncChangedLocalData(result({ deleted: 1 }))).toBe(true);
  });

  it("生活同步写入待处理队列后刷新", () => {
    expect(syncChangedLocalData(result({ deferred: 1 }))).toBe(true);
  });

  it("push 冲突写入冲突表后刷新", () => {
    expect(syncChangedLocalData(result({ conflicts: 1 }))).toBe(true);
  });

  it("纯拉取无变化不触发列表重查", () => {
    expect(syncChangedLocalData(result({ pulled: 40, skipped: 3, stale: 2 }))).toBe(false);
  });

  it("只发送（pushed）不改本机数据，不触发列表重查", () => {
    expect(syncChangedLocalData(result({ pushed: 5 }))).toBe(false);
  });
});

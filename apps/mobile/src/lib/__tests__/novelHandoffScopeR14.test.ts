// R14：一次性接力目标的来源 signal 租约与读/写模式边界。
import { afterEach, describe, expect, it } from "vitest";
import {
  clearPendingHandoffTargets,
  consumePendingHandoffTarget,
  peekPendingHandoffTarget,
  setPendingHandoffTarget,
  type PendingHandoffTarget,
} from "../novelHandoffLaunch";

const target: PendingHandoffTarget = {
  projectId: "p1",
  chapterId: "c1",
  paragraphIndex: 2,
  mode: "read",
  source: "computer",
};

describe("R14 接力目标的来源与模式租约", () => {
  afterEach(() => clearPendingHandoffTargets());

  it("同一来源同一模式只消费一次；读入口不抢写目标，写入口不抢读目标", () => {
    const signal = new AbortController().signal;
    const edit: PendingHandoffTarget = { ...target, mode: "edit" };
    setPendingHandoffTarget(edit, signal);
    expect(peekPendingHandoffTarget("p1", "c1", signal)).toEqual(edit);
    expect(consumePendingHandoffTarget("p1", "c1", signal, "read")).toBeNull();
    expect(peekPendingHandoffTarget("p1", "c1", signal)).toEqual(edit);
    expect(consumePendingHandoffTarget("p1", "c1", signal, "edit")).toEqual(edit);
    expect(consumePendingHandoffTarget("p1", "c1", signal, "edit")).toBeNull();
  });

  it("来源切换（旧 signal 中止）后旧目标不能被新来源同 ID 章节消费并顺手清除", () => {
    const old = new AbortController();
    const next = new AbortController();
    setPendingHandoffTarget(target, old.signal);
    old.abort();
    expect(peekPendingHandoffTarget("p1", "c1", next.signal)).toBeNull();
    expect(peekPendingHandoffTarget("p1", "c1", old.signal)).toBeNull();
    expect(consumePendingHandoffTarget("p1", "c1", next.signal, "read")).toBeNull();
    // 失效目标已被清除：原来源即使恢复消费也拿不回来。
    expect(consumePendingHandoffTarget("p1", "c1", old.signal, "read")).toBeNull();
    expect(peekPendingHandoffTarget("p1", "c1")).toBeNull();
  });

  it("旧来源迟到消费不得删除新配对同 ID 的有效接力", () => {
    const old = new AbortController();
    const next = new AbortController();
    setPendingHandoffTarget(target, old.signal);
    old.abort();
    const fresh = { ...target, paragraphIndex: 7, source: "local" as const };
    setPendingHandoffTarget(fresh, next.signal);
    expect(consumePendingHandoffTarget("p1", "c1", old.signal, "read")).toBeNull();
    expect(peekPendingHandoffTarget("p1", "c1", next.signal)).toEqual(fresh);
    expect(consumePendingHandoffTarget("p1", "c1", next.signal, "read")).toEqual(fresh);
    expect(consumePendingHandoffTarget("p1", "c1", next.signal, "read")).toBeNull();
  });

  it("来源不同但尚未中止的消费者不得清除真实来源的目标", () => {
    const owner = new AbortController();
    const other = new AbortController();
    setPendingHandoffTarget(target, owner.signal);
    expect(consumePendingHandoffTarget("p1", "c1", other.signal, "read")).toBeNull();
    expect(consumePendingHandoffTarget("p1", "c1", owner.signal, "read")).toEqual(target);
  });

  it("来源不一致时拒绝且不写入已中止来源的目标", () => {
    const current = new AbortController();
    const other = new AbortController();
    setPendingHandoffTarget(target, current.signal);
    expect(consumePendingHandoffTarget("p1", "c1", other.signal, "read")).toBeNull();
    const dead = new AbortController();
    dead.abort();
    setPendingHandoffTarget({ ...target, chapterId: "c2" }, dead.signal);
    expect(peekPendingHandoffTarget("p1", "c2")).toBeNull();
    expect(consumePendingHandoffTarget("p1", "c2", dead.signal, "read")).toBeNull();
  });
});
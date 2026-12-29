/** @vitest-environment jsdom */
import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DesktopShellOrderReceipt, DesktopShellOrderSnapshot } from "../lib/bridge";
import { createPinOrderStore } from "./pinOrderState";

const original = ["a", "b", "c"];
const a = ["b", "a", "c"];
const b = ["c", "b", "a"];

function authority(revision: string, order = original, source: DesktopShellOrderSnapshot["source"] = "shell_complete") {
  return { order, snapshot: { source, active_ids: [...order].sort(), revision, can_reorder: true } };
}

function deferred() {
  let resolve!: (receipt: DesktopShellOrderReceipt) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<DesktopShellOrderReceipt>((yes,no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("固定项写队列权威确认", () => {
  it("真实回执优先于确认前已发起的读取；之后新读取可以更新基准", async () => {
    const save = deferred();
    let readId = 2;
    const store = createPinOrderStore(() => save.promise, async () => true, () => readId);
    store.observe(authority("0"), 1);
    store.submit(a, authority("0").snapshot);
    await act(async () => save.resolve(authority("1", a)));
    expect(store.getSnapshot().confirmed?.order).toEqual(a);
    // read #2 在确认前发起，迟到不能回滚这次真实提交。
    store.observe(authority("0"), 2);
    expect(store.getSnapshot().confirmed?.snapshot.revision).toBe("1");
    expect(store.getSnapshot().confirmed?.order).toEqual(a);
    store.observe(authority("external", b), ++readId);
    expect(store.getSnapshot().confirmed?.order).toEqual(b);
  });

  it("来源变化后旧回执不会清新域待提交，同ID的旧票据也不能直接写新域", async () => {
    const first = deferred();
    const second = deferred();
    const persist = vi.fn<(order: string[], snapshot: DesktopShellOrderSnapshot) => Promise<DesktopShellOrderReceipt>>()
      .mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    let readId = 1;
    const store = createPinOrderStore(persist, async () => true, () => readId);
    store.observe(authority("native"), readId);
    const native = authority("native").snapshot;
    store.submit(a, native);
    store.submit(b, native);
    const fallback = authority("favorite", original, "library_fallback");
    store.observe(fallback, ++readId);
    expect(store.getSnapshot().pending).toBeNull();
    store.submit(a, native);
    expect(store.getSnapshot().pending).toBeNull();
    store.submit(b, fallback.snapshot);
    expect(store.getSnapshot().pending?.order).toEqual(b);
    await act(async () => first.resolve(authority("nativeNext", a)));
    expect(persist).toHaveBeenNthCalledWith(2, b, fallback.snapshot);
    expect(store.getSnapshot().confirmed).toEqual(fallback);
    expect(store.getSnapshot().pending?.order).toEqual(b);
    await act(async () => second.resolve(authority("favoriteNext", b, "library_fallback")));
    expect(store.getSnapshot().confirmed?.order).toEqual(b);
  });

  it("同来源活动集合改变也不发送旧排队意图", async () => {
    const first = deferred();
    const persist = vi.fn(() => first.promise);
    const store = createPinOrderStore(persist, async () => true, () => 2);
    store.observe(authority("0"), 1);
    store.submit(a, authority("0").snapshot);
    store.submit(b, authority("0").snapshot);
    const changed = authority("new", ["a", "b", "d"]);
    store.observe(changed, 2);
    await act(async () => first.resolve(authority("1", a)));
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().confirmed).toEqual(changed);
    expect(store.getSnapshot().pending).toBeNull();
    expect(store.getSnapshot().failed).toBe(true);
  });

  it("CAS失败后的真实回读显示外部已确认顺序，不用旧revision重写排队意图", async () => {
    const first = deferred();
    const persist = vi.fn(() => first.promise);
    let readId = 1;
    const external = authority("external", ["a", "c", "b"]);
    const readBack = vi.fn(async () => { store.observe(external, ++readId); return true; });
    const store = createPinOrderStore(persist, readBack, () => readId);
    store.observe(authority("0"), readId);
    store.submit(a, authority("0").snapshot);
    store.submit(b, authority("0").snapshot);
    await act(async () => first.reject(new Error("CAS failure")));
    expect(readBack).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().confirmed).toEqual(external);
    expect(store.getSnapshot().pending).toBeNull();
    expect(store.getSnapshot().failed).toBe(true);
  });

  it("失败且读取失败保留上次确认，阻止新旧写直至可信回读", async () => {
    const first = deferred();
    const persist = vi.fn(() => first.promise);
    const store = createPinOrderStore(persist, async () => false, () => 1);
    store.observe(authority("0"), 1);
    store.submit(a, authority("0").snapshot);
    store.submit(b, authority("0").snapshot);
    await act(async () => first.reject(new Error("save failed")));
    expect(store.getSnapshot().confirmed?.order).toEqual(original);
    expect(store.getSnapshot().readFailed).toBe(true);
    expect(store.getSnapshot().pending).toBeNull();
    store.submit(b, authority("0").snapshot);
    expect(persist).toHaveBeenCalledTimes(1);
    store.observe(authority("new"), 2);
    expect(store.getSnapshot().readFailed).toBe(false);
  });

  it.each([true, authority("wrong", b)])("旧布尔成功或不匹配的回执不能冒充确认：%j", async (receipt) => {
    const persist = vi.fn(async () => receipt as DesktopShellOrderReceipt);
    const store = createPinOrderStore(persist, async () => false, () => 1);
    store.observe(authority("0"), 1);
    store.submit(a, authority("0").snapshot);
    await act(async () => {});
    expect(persist).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().confirmed?.order).toEqual(original);
    expect(store.getSnapshot().failed).toBe(true);
    expect(store.getSnapshot().pending).toBeNull();
  });

  it("未提供可信完整票据的部分扫描不写入", () => {
    const save = vi.fn();
    const store = createPinOrderStore(save, async () => true, () => 1);
    const partial = { ...authority("partial"), snapshot: { ...authority("partial").snapshot, source: "shell_partial" as const, can_reorder: false } };
    store.observe(partial, 1);
    store.submit(a, partial.snapshot);
    expect(save).not.toHaveBeenCalled();
    expect(store.getSnapshot().pending).toBeNull();
  });
});

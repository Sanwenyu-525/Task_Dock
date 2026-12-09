/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTimelineDraft } from "./useTimelineDraft";
const props = { scopeKey: "p:event", initialDraft: { text: "原稿", links: [] as string[] }, revision: 1 as number | undefined, archived: false, onGuardChange: vi.fn() };
afterEach(cleanup);
it("外部更新保留草稿和起始版本，显式放弃后采用最新数据", async () => {
  const h = renderHook((p) => useTimelineDraft(p), { initialProps: props });
  act(() => h.result.current.setDraft({ text: "保留文字", links: ["a"] }));
  h.rerender({ ...props, revision: 2, initialDraft: { text: "外部新稿", links: [] } });
  expect(h.result.current.draft.text).toBe("保留文字"); expect(h.result.current.conflict).toBe(true); expect(h.result.current.baseRevision).toBe(1);
  const call = vi.fn(); await act(async () => h.result.current.run(call, () => {})); expect(call).not.toHaveBeenCalled();
  act(() => h.result.current.discard()); expect(h.result.current.draft.text).toBe("外部新稿"); expect(h.result.current.baseRevision).toBe(2);
});
it("提交成功后刷新失败不能倒退基线或重复使用旧版本", async () => {
  const h = renderHook(() => useTimelineDraft(props));
  act(() => h.result.current.setDraft({ text: "新稿", links: [] }));
  const call = vi.fn().mockResolvedValue({ revision: 2 });
  await act(async () => h.result.current.run(call, async (_value, revision) => { h.result.current.acceptDraft({ text: "新稿", links: [] }, revision); throw new Error("刷新失败"); }));
  expect(h.result.current.draft.text).toBe("新稿"); expect(h.result.current.conflict).toBe(true); expect(h.result.current.error).toContain("刷新失败");
  act(() => h.result.current.discard()); expect(h.result.current.draft.text).toBe("新稿");
  await act(async () => h.result.current.run(call, () => {})); expect(call).toHaveBeenCalledTimes(1);
});
it("缺版本禁写，归档保留草稿并继续报告离开保护", async () => {
  const guard = vi.fn(); const h = renderHook((p: typeof props) => useTimelineDraft(p), { initialProps: { ...props, revision: undefined, onGuardChange: guard } as typeof props });
  const call = vi.fn(); await act(async () => h.result.current.run(call, () => {})); expect(call).not.toHaveBeenCalled();
  h.rerender({ ...props, onGuardChange: guard }); act(() => h.result.current.setDraft({ text: "归档草稿", links: [] }));
  h.rerender({ ...props, onGuardChange: guard, archived: true }); expect(h.result.current.dirty).toBe(true); expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true }));
  await act(async () => h.result.current.run(call, () => {})); expect(call).not.toHaveBeenCalled();
});
it("重复提交只执行一次，切项目与卸载拒绝晚到回调", async () => {
  let resolve!: (value: unknown) => void; const call = vi.fn(() => new Promise((done) => { resolve = done; })); const success = vi.fn();
  const h = renderHook((p) => useTimelineDraft(p), { initialProps: props });
  act(() => { void h.result.current.run(call, success); void h.result.current.run(call, success); }); expect(call).toHaveBeenCalledTimes(1);
  h.rerender({ ...props, scopeKey: "q:event", initialDraft: { text: "另项目", links: [] } });
  await act(async () => resolve({ revision: 2 })); expect(success).not.toHaveBeenCalled(); expect(h.result.current.draft.text).toBe("另项目");
  act(() => { void h.result.current.run(call, success); }); h.unmount(); await act(async () => resolve({ revision: 2 })); expect(success).not.toHaveBeenCalled();
});
it("只读预览不推进版本，失败保存保持草稿可重试", async () => {
  const h = renderHook(() => useTimelineDraft(props)); const success = vi.fn();
  await act(async () => h.result.current.run(async () => ({ hash: "预览" }), success, false)); expect(h.result.current.conflict).toBe(false); expect(h.result.current.baseRevision).toBe(1);
  act(() => h.result.current.setDraft({ text: "未提交", links: [] })); await act(async () => h.result.current.run(async () => { throw new Error("冲突"); }, success));
  expect(h.result.current.draft.text).toBe("未提交"); expect(h.result.current.error).toContain("冲突"); expect(h.result.current.dirty).toBe(true);
});
it("外部版本冲突立即补读并保留关系、呈现或关联的本地草稿", async () => {
  const initial = { ...props, refresh: vi.fn() };
  const h = renderHook((p) => useTimelineDraft(p), { initialProps: initial });
  initial.refresh.mockImplementationOnce(async () => h.rerender({ ...initial, revision: 2 }));
  const write = vi.fn().mockRejectedValue("时间线事件、关系、呈现或关联已变化，请重新读取后确认");
  const success = vi.fn();
  act(() => h.result.current.setDraft({ text: "未提交的文字", links: ["a"] }));

  await act(async () => h.result.current.run(write, success));

  expect(initial.refresh).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledExactlyOnceWith(1);
  expect(success).not.toHaveBeenCalled();
  expect(h.result.current.conflict).toBe(true);
  expect(h.result.current.draft).toEqual({ text: "未提交的文字", links: ["a"] });
});

it("接受写入基线后只等刷新时 pending 守卫解除，新输入仍受保护且不被读回覆盖", async () => {
  let finishWrite!: (value: { revision: number }) => void;
  let finishRead!: () => void;
  const write = new Promise<{ revision: number }>(resolve => { finishWrite = resolve; });
  const read = new Promise<void>(resolve => { finishRead = resolve; });
  const guard = vi.fn();
  const h = renderHook((p) => useTimelineDraft(p), { initialProps: { ...props, onGuardChange: guard } });
  act(() => h.result.current.setDraft({ text: "本次提交", links: [] }));
  act(() => { void h.result.current.run(() => write, async (_saved, revision) => {
    h.result.current.acceptDraft({ text: "本次提交", links: [] }, revision);
    await read;
  }); });
  expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: true }));

  await act(async () => finishWrite({ revision: 2 }));
  expect(h.result.current.saving).toBe(true);
  expect(h.result.current.dirty).toBe(false);
  expect(h.result.current.conflict).toBe(true);
  expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: false, pending: false, waiting: true }));
  const duplicate = vi.fn();
  await act(async () => h.result.current.run(duplicate, () => {}));
  expect(duplicate).not.toHaveBeenCalled();

  act(() => h.result.current.setDraft({ text: "保存后的新输入", links: ["new"] }));
  expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: false }));
  h.rerender({ ...props, revision: 2, initialDraft: { text: "本次提交", links: [] }, onGuardChange: guard });
  await act(async () => finishRead());
  expect(h.result.current.saving).toBe(false);
  expect(h.result.current.draft).toEqual({ text: "保存后的新输入", links: ["new"] });
  expect(h.result.current.dirty).toBe(true);
  expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dirty: true, pending: false, waiting: false }));
});

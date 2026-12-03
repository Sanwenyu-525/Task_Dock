// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useEntityActionScope } from "./useEntityActionScope";
it("同一代次阻止重复写入，完成后才允许下一次", () => {
  const h = renderHook(() => useEntityActionScope("p1")); const token = h.result.current.begin()!;
  expect(h.result.current.begin()).toBeNull(); expect(h.result.current.current(token)).toBe(true);
  expect(h.result.current.finish(token)).toBe(true); expect(h.result.current.begin()).not.toBeNull();
});
it("A到B再回A后拒绝旧启动器和结果，旧收尾不释放新操作", () => {
  const h = renderHook(({ project }) => useEntityActionScope(project), { initialProps: { project: "A" } });
  const oldBegin = h.result.current.begin; const old = oldBegin()!;
  act(() => h.rerender({ project: "B" })); act(() => h.rerender({ project: "A" }));
  const current = h.result.current.begin()!; expect(oldBegin()).toBeNull(); expect(h.result.current.current(old)).toBe(false);
  expect(h.result.current.finish(old)).toBe(false); expect(h.result.current.current(current)).toBe(true);
  h.unmount(); expect(h.result.current.current(current)).toBe(false);
});

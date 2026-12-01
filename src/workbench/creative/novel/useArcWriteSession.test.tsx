// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useArcWriteSession } from "./useArcWriteSession";
afterEach(cleanup);

it("同一轮提交只有一个会话，结束后才接受下一次", () => {
  const { result } = renderHook(() => useArcWriteSession("p1", false));
  const first = result.current.begin();
  expect(first).not.toBeNull();
  expect(result.current.begin()).toBeNull();
  expect(first?.finish()).toBe(true);
  expect(result.current.begin()).not.toBeNull();
});
it("切项目后旧回调和旧响应失效，不能结束新项目的提交", () => {
  const { result, rerender } = renderHook((project) => useArcWriteSession(project, false), { initialProps: "p1" });
  const old = result.current;
  const first = old.begin();
  rerender("p2");
  const second = result.current.begin();
  expect(first?.current()).toBe(false);
  expect(first?.finish()).toBe(false);
  expect(old.begin()).toBeNull();
  expect(result.current.begin()).toBeNull();
  expect(second?.finish()).toBe(true);
});
it("项目离开后再返回也不能复用旧回调", () => {
  const { result, rerender } = renderHook((project) => useArcWriteSession(project, false), { initialProps: "p1" });
  const old = result.current;
  rerender("p2"); rerender("p1");
  expect(old.begin()).toBeNull();
  expect(result.current.begin()).not.toBeNull();
});
it("归档后旧回调不能再开始写入", () => {
  const { result, rerender } = renderHook((archived) => useArcWriteSession("p1", archived), { initialProps: false });
  const old = result.current;
  rerender(true);
  expect(old.begin()).toBeNull();
  expect(result.current.begin()).toBeNull();
});
it("卸载后旧响应和旧处理器都失效", () => {
  const { result, unmount } = renderHook(() => useArcWriteSession("p1", false));
  const old = result.current;
  const ticket = old.begin();
  unmount();
  expect(ticket?.current()).toBe(false);
  expect(ticket?.finish()).toBe(false);
  expect(old.begin()).toBeNull();
});

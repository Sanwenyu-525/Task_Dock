/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSearchResultSelection } from "./useSearchResultSelection";

const rows = (...keys: string[]) => keys.map(key => ({ key }));
afterEach(cleanup);

describe("壳层搜索显式选择身份", () => {
  it("没有明确选择时仍默认首个当前结果，避免把较早出现的网页占位永久锁为选中", () => {
    const hook = renderHook(({ items }) => useSearchResultSelection(items), { initialProps: { items: rows() } });
    expect(hook.result.current.selectedIndex).toBe(-1);
    hook.rerender({ items: rows("web:query") });
    expect(hook.result.current.selectedIndex).toBe(0);
    hook.rerender({ items: rows("app:actual", "web:query") });
    expect(hook.result.current.selectedIndex).toBe(0);
    act(() => hook.result.current.moveSelected(1));
    hook.rerender({ items: rows("app:new", "app:actual", "web:query") });
    expect(hook.result.current.selectedIndex).toBe(2);
  });

  it("显式选中对象消失后保持无选择，即使该 key 又回来，也必须明确重选", () => {
    const hook = renderHook(({ items }) => useSearchResultSelection(items), { initialProps: { items: rows("app:a", "content:b") } });
    act(() => hook.result.current.selectIndex(1));
    hook.rerender({ items: rows("app:a") });
    expect(hook.result.current.selectedIndex).toBe(-1);
    hook.rerender({ items: rows("app:a", "content:b", "web:q") });
    expect(hook.result.current.selectedIndex).toBe(-1);
    act(() => hook.result.current.moveSelected(-1));
    expect(hook.result.current.selectedIndex).toBe(2);
    act(() => hook.result.current.moveSelected(1));
    expect(hook.result.current.selectedIndex).toBe(0);
  });

  it("主动重置搜索或范围后恢复默认首项，并保留方向键循环与鼠标选择", () => {
    const hook = renderHook(({ items }) => useSearchResultSelection(items), { initialProps: { items: rows("app:a", "content:b", "file:c") } });
    act(() => hook.result.current.selectIndex(2));
    expect(hook.result.current.selectedIndex).toBe(2);
    hook.rerender({ items: rows("file:c", "app:a", "content:b") });
    expect(hook.result.current.selectedIndex).toBe(0);
    act(() => hook.result.current.moveSelected(-1));
    expect(hook.result.current.selectedIndex).toBe(2);
    act(() => hook.result.current.resetSelection());
    expect(hook.result.current.selectedIndex).toBe(0);
    hook.rerender({ items: rows("other:query") });
    expect(hook.result.current.selectedIndex).toBe(0);
  });
});

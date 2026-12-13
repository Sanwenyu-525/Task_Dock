/**
 * @vitest-environment jsdom
 */
//! 公共折叠偏好测试：命名空间隔离、稳定 ID、失效清理、重开恢复。

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useGroupCollapseState } from "./useGroupCollapseState";

beforeEach(() => {
  window.localStorage.clear();
});

describe("useGroupCollapseState", () => {
  it("按稳定 ID 折叠并在重新挂载后恢复", () => {
    const first = renderHook(() =>
      useGroupCollapseState("browser", ["group-a", "group-b"]),
    );
    act(() => first.result.current.toggle("group-a"));
    expect(first.result.current.isCollapsed("group-a")).toBe(true);
    expect(first.result.current.isCollapsed("group-b")).toBe(false);
    first.unmount();

    const second = renderHook(() =>
      useGroupCollapseState("browser", ["group-a", "group-b"]),
    );
    expect(second.result.current.isCollapsed("group-a")).toBe(true);
  });

  it("不同模块命名空间互不影响", () => {
    const browser = renderHook(() => useGroupCollapseState("browser", ["same-id"]));
    act(() => browser.result.current.toggle("same-id"));
    const shelf = renderHook(() => useGroupCollapseState("shelf", ["same-id"]));
    expect(shelf.result.current.isCollapsed("same-id")).toBe(false);
  });

  it("列表首次加载时保留磁盘偏好，载入后按权威 ID 清理", () => {
    const key = "task-dock:group-collapse:v1:browser";
    window.localStorage.setItem(key, '["kept","deleted"]');
    const hook = renderHook(
      ({ ids }: { ids: string[] | null }) => useGroupCollapseState("browser", ids),
      { initialProps: { ids: null } as { ids: string[] | null } },
    );
    expect(window.localStorage.getItem(key)).toBe('["kept","deleted"]');
    hook.rerender({ ids: ["kept"] });
    expect(hook.result.current.isCollapsed("kept")).toBe(true);
    expect(window.localStorage.getItem(key)).toBe('["kept"]');
  });

  it("删除分区后清理失效偏好，不无限增长", async () => {
    const hook = renderHook(
      ({ ids }: { ids: string[] }) => useGroupCollapseState("browser", ids),
      { initialProps: { ids: ["a", "b"] } },
    );
    act(() => hook.result.current.toggle("b"));
    hook.rerender({ ids: ["a"] });
    await waitFor(() => expect(hook.result.current.isCollapsed("b")).toBe(false));
    const raw = window.localStorage.getItem("task-dock:group-collapse:v1:browser");
    expect(raw ?? "[]").not.toContain('"b"');
  });

  it("全部折叠/展开可批量操作", () => {
    const hook = renderHook(() => useGroupCollapseState("browser", ["a", "b"]));
    act(() => hook.result.current.collapseAll());
    expect(hook.result.current.collapsedCount).toBe(2);
    act(() => hook.result.current.expandAll());
    expect(hook.result.current.collapsedCount).toBe(0);
  });
});

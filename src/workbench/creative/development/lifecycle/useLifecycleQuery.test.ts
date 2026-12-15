// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecyclePage, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { useLifecycleItems } from "./useLifecycleQuery";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: query,
}));

const scope: LifecycleRequest = { workspaceProjectId: "root-a", planScope: "project" };
function page(nextCursor: string | null): LifecyclePage {
  return {
    workspaceProjectId: scope.workspaceProjectId,
    items: [],
    plans: [],
    coverage: { state: "complete", loaded: 0, total: 0, truncated: false, observedAt: "2026-12-12T00:00:00Z" },
    counts: [],
    nextCursor,
    readOnly: false,
  };
}

beforeEach(() => query.mockReset());
afterEach(cleanup);

describe("useLifecycleItems cursor recovery", () => {
  it("保留失效游标屏障直到同一范围的首页刷新成功", async () => {
    query.mockResolvedValueOnce(page("rejected"))
      .mockRejectedValueOnce({ code: "VALIDATION_ERROR", message: "分页游标失效" })
      .mockRejectedValueOnce(new Error("暂时无法刷新首页"))
      .mockResolvedValueOnce(page("fresh"))
      .mockResolvedValueOnce(page(null));
    const { result, rerender } = renderHook(({ revision }) => useLifecycleItems(scope, true, revision), { initialProps: { revision: 0 } });
    await waitFor(() => expect(result.current.data?.nextCursor).toBe("rejected"));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.errorAction).toBe("reload-invalid-cursor"));
    rerender({ revision: 1 });
    await waitFor(() => expect(result.current.error).toBe("暂时无法刷新首页"));
    expect(result.current.errorAction).toBe("reload-invalid-cursor");
    expect(result.current.data?.nextCursor).toBe("rejected");

    act(() => result.current.loadMore());
    expect(query.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, "rejected", undefined]);

    rerender({ revision: 2 });
    await waitFor(() => expect(result.current.data?.nextCursor).toBe("fresh"));
    expect(result.current.errorAction).toBeUndefined();
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data?.nextCursor).toBeNull());
    expect(query.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, "rejected", undefined, undefined, "fresh"]);
  });

  it("新范围不继承旧屏障，普通分页错误仍可重试同一游标", async () => {
    query.mockResolvedValueOnce(page("old-scope"))
      .mockRejectedValueOnce({ code: "VALIDATION_ERROR", message: "分页游标失效" })
      .mockResolvedValueOnce(page("new-scope"))
      .mockRejectedValueOnce(new Error("临时读取失败"))
      .mockResolvedValueOnce(page(null));
    const { result, rerender } = renderHook(({ search }) => useLifecycleItems({ ...scope, query: search }, true, 0), { initialProps: { search: "" } });
    await waitFor(() => expect(result.current.data?.nextCursor).toBe("old-scope"));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.errorAction).toBe("reload-invalid-cursor"));

    rerender({ search: "另一个筛选" });
    await waitFor(() => expect(result.current.data?.nextCursor).toBe("new-scope"));
    expect(result.current.errorAction).toBeUndefined();
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.errorAction).toBe("load-more"));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data?.nextCursor).toBeNull());
    expect(query.mock.calls.map(([request]) => [request.query, request.cursor])).toEqual([
      ["", undefined], ["", "old-scope"], ["另一个筛选", undefined], ["另一个筛选", "new-scope"], ["另一个筛选", "new-scope"],
    ]);
  });
});

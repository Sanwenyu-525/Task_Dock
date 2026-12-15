// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { queryLifecycleItems, type LifecyclePage } from "../../../../lib/developmentLifecycle";
import { useLifecycleItems } from "./useLifecycleQuery";

vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: vi.fn(),
}));

function page(planId: string, cursor: string | null): LifecyclePage {
  return {
    workspaceProjectId: "root", plans: [],
    items: [{
      ref: { workspaceProjectId: "root", kind: "issue", id: planId, planningProjectId: planId },
      displayKind: "requirement", title: planId,
      nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
      priority: null, nativeRevision: 1, dueAt: null, archived: false, actions: [],
      source: { domain: "collab", observedAt: "" }, assignee: null, updatedAt: "", planningProjectTitle: planId,
    }],
    coverage: { state: "complete", loaded: 1, total: 2, truncated: cursor !== null, observedAt: "" },
    counts: [], nextCursor: cursor, readOnly: false,
  };
}

it("rejects another plan's load-more response in the same workspace without replacing visible data", async () => {
  vi.mocked(queryLifecycleItems).mockResolvedValueOnce(page("plan-a", "next"))
    .mockResolvedValueOnce(page("plan-b", null));
  const { result } = renderHook(() => useLifecycleItems({ workspaceProjectId: "root", planningProjectId: "plan-a" }, true, 0));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.items.map(({ title }) => title)).toEqual(["plan-a"]);

  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.error).toContain("不一致的项目范围"));
  expect(result.current.data?.items.map(({ title }) => title)).toEqual(["plan-a"]);
  expect(result.current.data?.nextCursor).toBe("next");
});

// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskNavigationTransaction, TaskNavigationContext } from "../workbench/taskNavigation";
import { useTaskNavigation } from "./useTaskNavigation";

const navigate = vi.fn();
function wrapper({ children }: { children: ReactNode }) {
  return <TaskNavigationContext.Provider value={navigate}>{children}</TaskNavigationContext.Provider>;
}

beforeEach(() => navigate.mockReset());
afterEach(cleanup);

describe("useTaskNavigation", () => {
  it("pending 等待本窗最终回执，失败原因保持可见并结束忙碌态", async () => {
    const transaction = createTaskNavigationTransaction();
    navigate.mockReturnValue(transaction);
    const { result } = renderHook(useTaskNavigation, { wrapper });
    let opening!: Promise<void>;
    await act(async () => {
      opening = result.current.openTask("a");
      transaction.acknowledge({ status: "pending", error: "请先确认草稿" });
    });
    expect(result.current.openingTaskId).toBe("a");
    expect(result.current.feedback?.message).toBe("请先确认草稿");
    await act(async () => {
      transaction.acknowledge({ status: "failed", error: "该任务已删除，无法打开" });
      await opening;
    });
    expect(result.current.feedback).toEqual({ taskId: "a", message: "该任务已删除，无法打开" });
    expect(result.current.openingTaskId).toBeNull();
  });

  it("先前请求的迟到失败不会覆盖新任务的最终结果", async () => {
    const first = createTaskNavigationTransaction();
    const second = createTaskNavigationTransaction();
    navigate.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { result } = renderHook(useTaskNavigation, { wrapper });
    let opening!: Promise<void>;
    act(() => { opening = result.current.openTask("a"); });
    await act(async () => {
      const latest = result.current.openTask("b");
      second.acknowledge({ status: "succeeded", error: null });
      await latest;
    });
    await act(async () => { first.acknowledge({ status: "failed", error: "旧请求失败" }); await opening; });
    expect(result.current.feedback).toBeNull();
    expect(result.current.openingTaskId).toBeNull();
    expect(navigate).toHaveBeenLastCalledWith("b");
  });

  it("缺少本窗宿主时明确失败，不尝试跨窗打开", async () => {
    const { result } = renderHook(useTaskNavigation);
    await act(async () => { await result.current.openTask("a"); });
    expect(result.current.feedback?.message).toContain("没有任务导航宿主");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("用户取消草稿确认后显示取消结果", async () => {
    const transaction = createTaskNavigationTransaction();
    navigate.mockReturnValue(transaction);
    const { result } = renderHook(useTaskNavigation, { wrapper });
    await act(async () => {
      const opening = result.current.openTask("a");
      transaction.acknowledge({ status: "pending", error: null });
      transaction.acknowledge({ status: "cancelled", error: null });
      await opening;
    });
    expect(result.current.feedback?.message).toBe("已取消打开任务");
  });
});

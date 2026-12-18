/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalSearch, type GlobalSearchResponse } from "../lib/globalSearchBridge";
import { resetGlobalSearchTimers, useGlobalSearchStore } from "./useGlobalSearchStore";
import { useScenarioStore } from "./useScenarioStore";
import { useWorkflowsStore } from "./useWorkflowsStore";

vi.mock("../lib/globalSearchBridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/globalSearchBridge")>(),
  globalSearch: vi.fn(),
}));
vi.mock("../lib/globalSearchComponents", () => ({
  COMPONENT_SEARCH_LIMIT: 6,
  searchBuiltinComponents: vi.fn(async () => []),
  mergeComponentSearchResults: (response: unknown) => response,
}));

const search = useGlobalSearchStore.getState;
const lookup = vi.mocked(globalSearch);

function page(query: string, id: string): GlobalSearchResponse {
  return {
    query,
    groups: [{
      category: "tasks",
      has_more: false,
      items: [{
        id, title: id, category: "tasks", kind: "task", target_id: id, parent_id: null,
        workspace_project_id: null, occurred_at: null, status: null, priority: null, subtitle: "", snippet: "",
      }],
    }],
    total_returned: 1,
  };
}

function holdLookup() {
  let resolve!: (value: GlobalSearchResponse) => void;
  let reject!: (error: Error) => void;
  lookup.mockReturnValueOnce(new Promise((ok, fail) => { resolve = ok; reject = fail; }));
  return { resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetGlobalSearchTimers();
  lookup.mockReset().mockImplementation(async (query) => page(query, "当前"));
  useGlobalSearchStore.setState(useGlobalSearchStore.getInitialState(), true);
  useScenarioStore.setState({ summaries: [], loaded: true });
  useWorkflowsStore.setState({ workflows: [] });
  search().openSearch();
});

afterEach(() => {
  resetGlobalSearchTimers();
  vi.useRealTimers();
});

describe("全局搜索结果与条件保持一致", () => {
  it("输入变化立即撤下旧结果，防抖期间的旧响应和换词失败都不能恢复旧对象", async () => {
    search().setQuery("旧词");
    await vi.advanceTimersByTimeAsync(220);
    expect(search().results?.query).toBe("旧词");
    const old = holdLookup();
    search().retry();
    search().setQuery("新词");
    expect(search().results).toBeNull();
    old.resolve(page("旧词", "迟到"));
    await vi.advanceTimersByTimeAsync(0);
    expect(search().results).toBeNull();
    lookup.mockRejectedValueOnce(new Error("新查询失败"));
    await vi.advanceTimersByTimeAsync(220);
    expect(search().error).toContain("新查询失败");
    expect(search().results).toBeNull();
  });

  it("同一毫秒离开又返回同一项目，旧项目请求失效且只发最新一次防抖查询", async () => {
    search().setScopeProject("a", "甲");
    const stale = holdLookup();
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    search().setScopeProject("b", "乙");
    search().setScopeProject("a", "甲");
    await vi.advanceTimersByTimeAsync(0);
    stale.resolve(page("报告", "旧甲"));
    await vi.advanceTimersByTimeAsync(0);
    expect(search().results?.groups[0].items[0].id).toBe("当前");

    lookup.mockClear();
    search().setQuery("立项");
    search().setActiveCategory("tasks");
    await vi.advanceTimersByTimeAsync(220);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("立项", ["tasks"], null, "a");
  });

  it("切分类时立即移除旧结果，当前分类重试失败则保留同条件结果", async () => {
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    search().setActiveCategory("tasks");
    expect(search().results).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    const current = search().results;
    expect(current).toBeTruthy();
    lookup.mockRejectedValueOnce(new Error("暂时不可用"));
    await search().retry();
    expect(search().results).toBe(current);
    expect(search().error).toContain("暂时不可用");
  });

  it("只改首尾空白不重复搜索，但解除上次句式确认", async () => {
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    useGlobalSearchStore.setState({ phraseArmed: "旧候选" });
    search().setQuery(" 报告 ");
    await vi.advanceTimersByTimeAsync(220);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(search().phraseArmed).toBeNull();
    expect(search().results?.query).toBe("报告");
  });

  it("临时搜索全部后重新打开只查默认项目，迟到的全局结果不能覆盖", async () => {
    search().setScopeProject("a", "甲");
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    search().suspendScope();
    expect(search().results).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    const late = holdLookup();
    search().setActiveCategory("clipboard");
    search().closeSearch();
    expect(search()).toMatchObject({ results: null, loading: false, scopeProjectId: "a", activeCategory: "all" });
    lookup.mockClear();
    search().openSearch();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("报告", null, null, "a");
    late.resolve(page("报告", "全局"));
    await vi.advanceTimersByTimeAsync(0);
    expect(search().results?.groups[0].items[0].id).toBe("当前");
  });

  it("搜索关闭期间切换项目，保留查询词但下次只取新结果，忽略迟到的失败", async () => {
    const old = holdLookup();
    search().setScopeProject("a", "甲");
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    search().closeSearch();
    search().setScopeProject("b", "乙");
    old.reject(new Error("旧失败"));
    await vi.advanceTimersByTimeAsync(0);
    expect(search()).toMatchObject({ open: false, query: "报告", loading: false, error: null, results: null });
    expect(lookup).toHaveBeenCalledTimes(1);
    search().openSearch();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenLastCalledWith("报告", null, null, "b");
  });

  it("暂停时退出项目不会在关窗后恢复旧项目，空白项目和关键词都归一为空", async () => {
    search().setScopeProject("a", "甲");
    search().suspendScope();
    search().setScopeProject("   ");
    search().setQuery("   ");
    search().closeSearch();
    search().openSearch();
    await vi.advanceTimersByTimeAsync(220);
    expect(search()).toMatchObject({
      scopeProjectId: null, scopeDefaultProjectId: null, scopeProjectName: null, scopeDefaultProjectName: null,
      loading: false, results: null,
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("同项目改名同步默认名称，临时搜索全部不因更名退出", async () => {
    search().setScopeProject("a", "甲");
    search().setQuery("报告");
    await vi.advanceTimersByTimeAsync(220);
    search().suspendScope();
    await vi.advanceTimersByTimeAsync(0);
    lookup.mockClear();
    search().setScopeProject("a", "甲新版");
    expect(search()).toMatchObject({ scopeProjectId: null, scopeDefaultProjectName: "甲新版" });
    expect(lookup).not.toHaveBeenCalled();
    search().resumeScope();
    expect(search()).toMatchObject({ scopeProjectId: "a", scopeProjectName: "甲新版" });
    expect(lookup).toHaveBeenCalledExactlyOnceWith("报告", null, null, "a");
  });

  it("防抖中关闭再打开会重新发起检索，清空时取消在途查询", async () => {
    const old = holdLookup();
    search().setQuery("报告");
    search().closeSearch();
    await vi.advanceTimersByTimeAsync(220);
    expect(lookup).not.toHaveBeenCalled();
    search().openSearch();
    await vi.advanceTimersByTimeAsync(220);
    expect(lookup).toHaveBeenCalledTimes(1);
    search().setQuery(" ");
    old.resolve(page("报告", "旧"));
    await vi.advanceTimersByTimeAsync(0);
    expect(search()).toMatchObject({ results: null, loading: false, error: null });
  });
});

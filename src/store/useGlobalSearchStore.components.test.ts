/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { globalSearch } from "../lib/globalSearchBridge";
import { mergeComponentSearchResults, searchBuiltinComponents } from "../lib/globalSearchComponents";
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
  mergeComponentSearchResults: vi.fn((response: unknown) => response),
}));

const lookup = vi.mocked(globalSearch);
const builtin = vi.mocked(searchBuiltinComponents);
const merge = vi.mocked(mergeComponentSearchResults);

beforeEach(() => {
  resetGlobalSearchTimers();
  lookup.mockReset().mockResolvedValue({ query: "登录", groups: [], total_returned: 0 });
  builtin.mockClear();
  merge.mockClear();
  useGlobalSearchStore.setState(useGlobalSearchStore.getInitialState(), true);
  useScenarioStore.setState({ summaries: [], loaded: true });
  useWorkflowsStore.setState({ workflows: [] });
});
afterEach(() => resetGlobalSearchTimers());

describe("全局搜索的组件库来源合并", () => {
  it("全部分类与组件库分类合并内置目录，其他分类与项目作用域不触发", async () => {
    useGlobalSearchStore.setState({ query: "登录", activeCategory: "all" });
    await useGlobalSearchStore.getState().retry();
    expect(builtin).toHaveBeenCalledWith("登录", 6);
    expect(merge).toHaveBeenCalledTimes(1);

    builtin.mockClear();
    merge.mockClear();
    useGlobalSearchStore.setState({ activeCategory: "components" });
    await useGlobalSearchStore.getState().retry();
    expect(builtin).toHaveBeenCalledWith("登录", 6);
    expect(merge).toHaveBeenCalledTimes(1);

    builtin.mockClear();
    merge.mockClear();
    useGlobalSearchStore.setState({ activeCategory: "tasks" });
    await useGlobalSearchStore.getState().retry();
    expect(builtin).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();

    useGlobalSearchStore.setState({ activeCategory: "components", scopeProjectId: "wp1" });
    await useGlobalSearchStore.getState().retry();
    expect(builtin).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
  });
});
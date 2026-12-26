import { describe, expect, it, vi } from "vitest";
import { adoptExternalActiveProject } from "./externalActiveProjectSync";

function deps(overrides: Partial<Parameters<typeof adoptExternalActiveProject>[0]> = {}) {
  const calls: string[] = [];
  const value = {
    selectedId: "A" as string | null,
    refreshProjects: vi.fn(async () => {
      calls.push("refresh");
      return [{ id: "A" }, { id: "B" }];
    }),
    reloadSettings: vi.fn(async () => {
      calls.push("settings");
    }),
    getActiveProjectId: vi.fn(() => "B"),
    selectProject: vi.fn(async (id: string) => {
      calls.push(`select:${id}`);
      return true;
    }),
    ...overrides,
  };
  return { value, calls };
}

describe("adoptExternalActiveProject", () => {
  it("CLI 新项目成为活跃项目且存在于列表时，切换到新项目", async () => {
    const { value, calls } = deps();
    await expect(adoptExternalActiveProject(value)).resolves.toBe("B");
    expect(calls).toEqual(["refresh", "settings", "select:B"]);
  });

  it("活跃项目与当前选择相同：不重复提交选择", async () => {
    const { value } = deps({ getActiveProjectId: () => "A" });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
    expect(value.selectProject).not.toHaveBeenCalled();
  });

  it("活跃项目不在刷新后的列表里（已删除/不可见）：不切换", async () => {
    const { value } = deps({
      refreshProjects: vi.fn(async () => [{ id: "A" }]),
    });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
    expect(value.selectProject).not.toHaveBeenCalled();
  });

  it("活跃项目为空：保持原选择", async () => {
    const { value } = deps({ getActiveProjectId: () => "  " });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
    expect(value.selectProject).not.toHaveBeenCalled();
  });

  it("设置重读失败：静默放弃本轮，不按过期值切项目", async () => {
    const { value } = deps({
      reloadSettings: vi.fn(async () => {
        throw new Error("settings unavailable");
      }),
    });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
    expect(value.getActiveProjectId).not.toHaveBeenCalled();
    expect(value.selectProject).not.toHaveBeenCalled();
  });

  it("草稿守卫拒绝切换：返回 null，不宣称已采纳", async () => {
    const { value } = deps({ selectProject: vi.fn(async () => false) });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
  });

  it("重读期间出现更新的导航意图：过期快照不再覆盖目标项目", async () => {
    let stale = false;
    const { value } = deps({
      isStale: () => stale,
      refreshProjects: vi.fn(async () => {
        stale = true;
        return [{ id: "A" }, { id: "B" }];
      }),
    });
    await expect(adoptExternalActiveProject(value)).resolves.toBeNull();
    expect(value.selectProject).not.toHaveBeenCalled();
  });
});
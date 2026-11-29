// @vitest-environment jsdom
//! 两窗 bootstrap 成功路径的阶段记录（启动体验 V1.1 §3）：
//! `bootstrap-start → main-import-start → main-import-resolved`，importState 推进到
//! resolved。主窗与工作台使用各自的轻量入口，都不静态导入业务模块。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../main", () => ({ default: {} }));
vi.mock("../workspace/workspaceEntry", () => ({ default: () => null }));

function installBootApi() {
  const api = {
    startedAt: 0,
    stages: {} as Record<string, number>,
    stage: vi.fn(),
    importState: vi.fn(),
    fail: vi.fn(),
  };
  (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__ = api;
  return api;
}

beforeEach(() => {
  vi.resetModules();
  delete (window as unknown as Record<string, unknown>).__TASK_DOCK_BOOT__;
});

describe("bootstrap 成功路径阶段记录", () => {
  it("主窗 mainBootstrap：bootstrap-start → main-import-start → main-import-resolved", async () => {
    const api = installBootApi();
    await import("./mainBootstrap");
    await vi.waitFor(() =>
      expect(api.stage).toHaveBeenCalledWith("main-import-resolved"),
    );
    expect(api.stage).toHaveBeenCalledWith("bootstrap-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-start");
    expect(api.importState).toHaveBeenCalledWith("requested");
    expect(api.importState).toHaveBeenCalledWith("pending");
    expect(api.importState).toHaveBeenCalledWith("resolved");
    expect(api.fail).not.toHaveBeenCalled();
  });

  it("工作台 bootstrap：同一链路，失败 API 不被调用", async () => {
    const api = installBootApi();
    await import("../workspace/bootstrap");
    await vi.waitFor(() =>
      expect(api.stage).toHaveBeenCalledWith("main-import-resolved"),
    );
    expect(api.stage).toHaveBeenCalledWith("bootstrap-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-start");
    expect(api.importState).toHaveBeenCalledWith("resolved");
    expect(api.fail).not.toHaveBeenCalled();
  });
});

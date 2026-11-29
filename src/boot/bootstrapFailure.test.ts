// @vitest-environment jsdom
//! 两窗动态导入失败的真实行为（启动体验 V1.1 §3）：bootstrap 在 `import()` reject 时
//! 必须记录 main-import-failed、推进 importState=rejected、调用 watchdog.fail() 并带上
//! 错误 name/message/stack，绝不静默吞掉或退化为 15s 超时。
//!
//! 这里用 vi.mock 让真实入口模块在求值期抛错，动态 import 由 Vitest 真实执行，
//! 不是字符串断言。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../main", () => {
  throw new Error("main module exploded");
});
vi.mock("../workspace/workspaceEntry", () => {
  throw new Error("workspace entry exploded");
});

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

describe("主窗动态导入失败", () => {
  it("记录 bootstrap-start / main-import-failed 并调用 fail（不吞异常）", async () => {
    const api = installBootApi();
    await import("./mainBootstrap");
    await vi.waitFor(() => expect(api.fail).toHaveBeenCalledTimes(1));

    expect(api.stage).toHaveBeenCalledWith("bootstrap-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-failed");
    expect(api.importState).toHaveBeenCalledWith("requested");
    expect(api.importState).toHaveBeenCalledWith("pending");
    expect(api.importState).toHaveBeenCalledWith("rejected");
    const info = api.fail.mock.calls[0][0];
    // Vitest 会把 mock 工厂抛错包装成自己的导入错误；这里锁死的是 bootstrap 的契约：
    // 准确阶段 + Error 类型 + 非空消息 + 堆栈（原始异常不被吞掉）。
    expect(info.stage).toBe("main-import-failed");
    expect(info.name).toBe("Error");
    expect(typeof info.message).toBe("string");
    expect(info.message.length).toBeGreaterThan(0);
    expect(typeof info.stack).toBe("string");
  });
});

describe("工作台动态导入失败", () => {
  it("保留轻量 bootstrap 链路，失败时同样写 main-import-failed + fail", async () => {
    const api = installBootApi();
    await import("../workspace/bootstrap");
    await vi.waitFor(() => expect(api.fail).toHaveBeenCalledTimes(1));

    expect(api.stage).toHaveBeenCalledWith("bootstrap-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-start");
    expect(api.stage).toHaveBeenCalledWith("main-import-failed");
    expect(api.importState).toHaveBeenCalledWith("rejected");
    const info = api.fail.mock.calls[0][0];
    expect(info.stage).toBe("main-import-failed");
    expect(info.name).toBe("Error");
    expect(typeof info.message).toBe("string");
    expect(info.message.length).toBeGreaterThan(0);
    expect(typeof info.stack).toBe("string");
  });
});

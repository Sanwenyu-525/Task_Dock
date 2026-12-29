// 后台任务注册/执行接线测试：mock 原生包与配对/引擎边界，验证判定、仅拉取调用与注册状态。
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  defineTask: vi.fn(),
  isTaskRegistered: vi.fn(),
  registerTask: vi.fn(),
  unregisterTask: vi.fn(),
  loadConnection: vi.fn(),
  readToken: vi.fn(),
  loadAutoSyncSettings: vi.fn(),
  isSyncing: vi.fn(),
  pullOnlyNow: vi.fn(),
  hasSyncAuthInvalid: vi.fn(),
  probeNetworkMetering: vi.fn(),
  loadBackgroundPullSettings: vi.fn(),
  registerScheduler: vi.fn(),
}));

vi.mock("expo-background-task", () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  registerTaskAsync: mocks.registerTask,
  unregisterTaskAsync: mocks.unregisterTask,
}));
vi.mock("expo-task-manager", () => ({
  defineTask: mocks.defineTask,
  isTaskRegisteredAsync: mocks.isTaskRegistered,
}));
vi.mock("../../../db/syncConnection", () => ({
  loadConnection: mocks.loadConnection,
  readToken: mocks.readToken,
}));
vi.mock("../autoSync", () => ({ loadAutoSyncSettings: mocks.loadAutoSyncSettings }));
vi.mock("../engine", () => ({ isSyncing: mocks.isSyncing, pullOnlyNow: mocks.pullOnlyNow }));
vi.mock("../linkState", () => ({hasSyncAuthInvalid:mocks.hasSyncAuthInvalid}));
vi.mock("../../net/network", () => ({ probeNetworkMetering: mocks.probeNetworkMetering }));
vi.mock("../backgroundPull", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../backgroundPull")>();
  return {
    ...actual,
    loadBackgroundPullSettings: mocks.loadBackgroundPullSettings,
    registerBackgroundPullScheduler: mocks.registerScheduler,
  };
});

import {
  BACKGROUND_PULL_INTERVAL_MINUTES,
  BACKGROUND_PULL_TASK,
} from "../backgroundPull";
import {
  registerBackgroundPullTask,
  resetBackgroundPullTaskForTests,
  runBackgroundPull,
  syncBackgroundPullSchedule,
} from "../backgroundTask";

const CONNECTION = {
  baseUrl: "https://192.168.1.10:47822",
  host: "192.168.1.10",
  port: 47822,
  serverName: "台式机",
  deviceId: "device-1",
  platform: "android",
  instanceId: "inst-1",
  fingerprint: "1A2B3C4D",
  tlsFingerprint: "a".repeat(64),
  pairedAt: "2026-12-19T00:00:00Z",
  lastSeenAt: null,
};

beforeEach(() => {
  resetBackgroundPullTaskForTests();
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.loadConnection.mockResolvedValue(CONNECTION);
  mocks.readToken.mockResolvedValue("token-1");
  mocks.loadAutoSyncSettings.mockResolvedValue({
    enabled: true,
    wifiOnly: true,
    autoTransferAttachments: false,
  });
  mocks.isSyncing.mockReturnValue(false);
  mocks.hasSyncAuthInvalid.mockResolvedValue(false);
  mocks.probeNetworkMetering.mockReturnValue("unmetered");
  mocks.loadBackgroundPullSettings.mockResolvedValue({ enabled: true });
  mocks.isTaskRegistered.mockResolvedValue(false);
  mocks.pullOnlyNow.mockResolvedValue({
    at: 1,
    pulled: 2,
    applied: 2,
    deleted: 0,
    stale: 0,
    deferred: 0,
    rejected: 0,
    skipped: 0,
    pushed: 0,
    conflicts: 0,
  });
});

describe("runBackgroundPull", () => {
  it("满足条件时只调用 pullOnlyNow 并回报拉取数量", async () => {
    const outcome = await runBackgroundPull();
    expect(outcome).toEqual({ ran: true, reason: "ok", pulled: 2, applied: 2 });
    expect(mocks.pullOnlyNow).toHaveBeenCalledTimes(1);
  });

  it("开关关闭 / 计费网络 / 未配对时跳过，不触发网络", async () => {
    mocks.loadBackgroundPullSettings.mockResolvedValue({ enabled: false });
    expect(await runBackgroundPull()).toMatchObject({ ran: false, reason: "disabled" });

    mocks.loadBackgroundPullSettings.mockResolvedValue({ enabled: true });
    mocks.probeNetworkMetering.mockReturnValue("metered");
    expect(await runBackgroundPull()).toMatchObject({ ran: false, reason: "metered_network" });

    mocks.probeNetworkMetering.mockReturnValue("unmetered");
    mocks.loadConnection.mockResolvedValue(null);
    expect(await runBackgroundPull()).toMatchObject({ ran: false, reason: "unpaired" });
    expect(mocks.pullOnlyNow).not.toHaveBeenCalled();
  });

  it("known revoked pair skips network; first 401 is handled without OS retry failure",async()=>{
    mocks.hasSyncAuthInvalid.mockResolvedValue(true);
    expect(await runBackgroundPull()).toEqual({ran:false,reason:"auth_invalid",pulled:0,applied:0});
    expect(mocks.pullOnlyNow).not.toHaveBeenCalled();
    mocks.hasSyncAuthInvalid.mockResolvedValue(false);
    const {AppError}=await import("../../errors");
    mocks.pullOnlyNow.mockRejectedValue(new AppError("validation","HTTP401",undefined,"unauthorized"));
    expect(await runBackgroundPull()).toEqual({ran:true,reason:"auth_invalid",pulled:0,applied:0});
  });

  it("仅拉取抛错时向上抛出，由任务回调记为 Failed", async () => {
    mocks.pullOnlyNow.mockRejectedValue(new Error("network down"));
    await expect(runBackgroundPull()).rejects.toThrow("network down");
  });
});

describe("syncBackgroundPullSchedule", () => {
  it("开启且已配对未注册时按 30 分钟周期注册", async () => {
    expect(await syncBackgroundPullSchedule()).toBe(true);
    expect(mocks.registerTask).toHaveBeenCalledWith(BACKGROUND_PULL_TASK, {
      minimumInterval: BACKGROUND_PULL_INTERVAL_MINUTES,
    });
    expect(mocks.unregisterTask).not.toHaveBeenCalled();
  });

  it("已注册且仍应开启时不重复注册", async () => {
    mocks.isTaskRegistered.mockResolvedValue(true);
    expect(await syncBackgroundPullSchedule()).toBe(true);
    expect(mocks.registerTask).not.toHaveBeenCalled();
    expect(mocks.unregisterTask).not.toHaveBeenCalled();
  });

  it("关闭开关、未配对或旧连接时注销已注册任务", async () => {
    mocks.isTaskRegistered.mockResolvedValue(true);
    mocks.loadBackgroundPullSettings.mockResolvedValue({ enabled: false });
    expect(await syncBackgroundPullSchedule()).toBe(false);
    expect(mocks.unregisterTask).toHaveBeenCalledWith(BACKGROUND_PULL_TASK);

    mocks.unregisterTask.mockClear();
    mocks.isTaskRegistered.mockResolvedValue(true);
    mocks.loadBackgroundPullSettings.mockResolvedValue({ enabled: true });
    mocks.loadConnection.mockResolvedValue({ ...CONNECTION, tlsFingerprint: "" });
    expect(await syncBackgroundPullSchedule()).toBe(false);
    expect(mocks.unregisterTask).toHaveBeenCalledWith(BACKGROUND_PULL_TASK);
  });
});

describe("registerBackgroundPullTask", () => {
  it("定义任务、注册调度器并恢复注册；任务回调按成功/异常返回结果", async () => {
    registerBackgroundPullTask();
    expect(mocks.defineTask).toHaveBeenCalledTimes(1);
    expect(mocks.defineTask.mock.calls[0][0]).toBe(BACKGROUND_PULL_TASK);
    expect(mocks.registerScheduler).toHaveBeenCalledTimes(1);
    await Promise.resolve();

    const executor = mocks.defineTask.mock.calls[0][1] as () => Promise<number>;
    expect(await executor()).toBe(1);
    mocks.pullOnlyNow.mockRejectedValue(new Error("boom"));
    expect(await executor()).toBe(2);
  });
});
// 后台仅拉取的开关存储与纯判定测试（不加载原生后台任务包）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeDatabase, getDatabase, openDatabase } from "../../../db/database";
import {
  BACKGROUND_PULL_KEY,
  decideBackgroundPull,
  describeBackgroundSkipReason,
  loadBackgroundPullSettings,
  registerBackgroundPullScheduler,
  requestBackgroundPullScheduleSync,
  saveBackgroundPullSettings,
  type BackgroundPullDecisionInput,
} from "../backgroundPull";

const OK: BackgroundPullDecisionInput = {
  backgroundEnabled: true,
  autoSyncEnabled: true,
  wifiOnly: true,
  paired: true,
  legacyConnection: false,
  hasToken: true,
  metering: "unmetered",
  syncing: false,
};

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  registerBackgroundPullScheduler(null);
});

afterEach(() => {
  registerBackgroundPullScheduler(null);
});

describe("decideBackgroundPull", () => {
  it("全部条件满足时允许运行", () => {
    expect(decideBackgroundPull(OK)).toEqual({ run: true, reason: "ok" });
  });

  it("逐项开关与状态不满足时跳过并给出原因", () => {
    expect(decideBackgroundPull({ ...OK, backgroundEnabled: false })).toEqual({
      run: false,
      reason: "disabled",
    });
    expect(decideBackgroundPull({ ...OK, autoSyncEnabled: false })).toEqual({
      run: false,
      reason: "auto_sync_disabled",
    });
    expect(decideBackgroundPull({ ...OK, legacyConnection: true })).toEqual({
      run: false,
      reason: "legacy_connection",
    });
    expect(decideBackgroundPull({ ...OK, paired: false })).toEqual({
      run: false,
      reason: "unpaired",
    });
    expect(decideBackgroundPull({ ...OK, hasToken: false })).toEqual({
      run: false,
      reason: "no_token",
    });
    expect(decideBackgroundPull({ ...OK, syncing: true })).toEqual({
      run: false,
      reason: "in_flight",
    });
  });

  it("仅 Wi-Fi 开关开启时计费网络与未知网络都跳过；关闭时允许", () => {
    expect(decideBackgroundPull({ ...OK, metering: "metered" })).toEqual({
      run: false,
      reason: "metered_network",
    });
    expect(decideBackgroundPull({ ...OK, metering: "unknown" })).toEqual({
      run: false,
      reason: "unknown_network",
    });
    expect(decideBackgroundPull({ ...OK, wifiOnly: false, metering: "metered" })).toEqual({
      run: true,
      reason: "ok",
    });
  });

  it("每个跳过原因都有可读文案", () => {
    for (const reason of [
      "disabled",
      "auto_sync_disabled",
      "unpaired",
      "legacy_connection",
      "no_token",
      "metered_network",
      "unknown_network",
      "in_flight",
    ] as const) {
      expect(describeBackgroundSkipReason(reason).length).toBeGreaterThan(0);
    }
    expect(describeBackgroundSkipReason("ok")).toBe("可后台拉取");
  });
});

describe("后台仅拉取开关", () => {
  it("默认关闭；保存后写入 kv 并通知调度器", async () => {
    expect(await loadBackgroundPullSettings()).toEqual({ enabled: false });
    const scheduler = vi.fn();
    registerBackgroundPullScheduler(scheduler);

    expect(await saveBackgroundPullSettings({ enabled: true })).toEqual({ enabled: true });
    const row = await getDatabase().getFirstAsync<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      [BACKGROUND_PULL_KEY],
    );
    expect(row?.value).toBe("1");
    expect(scheduler).toHaveBeenCalledTimes(1);

    expect(await saveBackgroundPullSettings({ enabled: false })).toEqual({ enabled: false });
    expect(scheduler).toHaveBeenCalledTimes(2);
  });

  it("无调度器或调度器抛错时保存仍成功；空 patch 不写值", async () => {
    requestBackgroundPullScheduleSync(); // 无调度器：静默跳过
    registerBackgroundPullScheduler(() => {
      throw new Error("调度失败不影响保存");
    });
    expect(await saveBackgroundPullSettings({ enabled: true })).toEqual({ enabled: true });
    expect(await saveBackgroundPullSettings({})).toEqual({ enabled: true });
  });
});
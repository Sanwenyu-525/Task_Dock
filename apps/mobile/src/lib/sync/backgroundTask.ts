// 后台仅拉取任务的原生注册与执行（P1-③）。
//
// Android 端由 expo-background-task 经 WorkManager 周期唤醒；任务回调只调用
// `engine.pullOnlyNow()`（只 pull、不读 outbox、不 push）。默认关闭，用户在同步页开启后
// 才注册；未配对 / 旧连接 / 自动同步关闭 / 计费网络 / 无法判定网络 / 同步在途时跳过。
// 本文件只在入口 index.ts 与单元测试（mock 原生包）中引用，业务页面请只依赖
// `backgroundPull.ts` 的纯函数与开关。
import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";

import { loadConnection, readToken } from "../../db/syncConnection";
import { probeNetworkMetering } from "../net/network";
import { loadAutoSyncSettings } from "./autoSync";
import {
  BACKGROUND_PULL_INTERVAL_MINUTES,
  BACKGROUND_PULL_TASK,
  decideBackgroundPull,
  loadBackgroundPullSettings,
  registerBackgroundPullScheduler,
  type BackgroundPullSkipReason,
} from "./backgroundPull";
import { isLegacyConnection } from "./connectionState";
import { isSyncing, pullOnlyNow } from "./engine";
import { hasSyncAuthInvalid } from "./linkState";
import { AppError } from "../errors";

export interface BackgroundPullRunOutcome {
  ran: boolean;
  reason: BackgroundPullSkipReason | "ok";
  pulled: number;
  applied: number;
}

/** 后台任务回调：判定 → 仅拉取；判定跳过不算失败，真正抛错才让系统按退避重试。 */
export async function runBackgroundPull(): Promise<BackgroundPullRunOutcome> {
  const [settings, auto, connection] = await Promise.all([
    loadBackgroundPullSettings(),
    loadAutoSyncSettings(),
    loadConnection(),
  ]);
  const legacy = isLegacyConnection(connection);
  const token = connection && !legacy ? await readToken() : null;
  const decision = decideBackgroundPull({
    backgroundEnabled: settings.enabled,
    autoSyncEnabled: auto.enabled,
    wifiOnly: auto.wifiOnly,
    paired: connection != null,
    legacyConnection: legacy,
    hasToken: typeof token === "string" && token.length > 0,
    metering: probeNetworkMetering(),
    syncing: isSyncing(),
  });
  if (!decision.run) {
    return { ran: false, reason: decision.reason, pulled: 0, applied: 0 };
  }
  if (await hasSyncAuthInvalid(connection)) return {ran:false,reason:"auth_invalid",pulled:0,applied:0};
  try {
    const result = await pullOnlyNow();
    return { ran: true, reason: "ok", pulled: result.pulled, applied: result.applied };
  } catch (error) {
    if (error instanceof AppError && error.code === "unauthorized") return {ran:true,reason:"auth_invalid",pulled:0,applied:0};
    throw error;
  }
}

/** 根据开关与配对状态注册/注销后台周期任务；返回最终是否应处于已注册状态。 */
export async function syncBackgroundPullSchedule(): Promise<boolean> {
  const [settings, connection] = await Promise.all([
    loadBackgroundPullSettings(),
    loadConnection(),
  ]);
  const shouldSchedule =
    settings.enabled && connection != null && !isLegacyConnection(connection);
  const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_PULL_TASK).catch(
    () => false,
  );
  if (shouldSchedule && !registered) {
    await BackgroundTask.registerTaskAsync(BACKGROUND_PULL_TASK, {
      minimumInterval: BACKGROUND_PULL_INTERVAL_MINUTES,
    });
  } else if (!shouldSchedule && registered) {
    await BackgroundTask.unregisterTaskAsync(BACKGROUND_PULL_TASK);
  }
  return shouldSchedule;
}

let registered = false;

/**
 * 入口调用一次：定义 TaskManager 任务、注册调度同步器，并按持久化开关恢复注册。
 * TaskManager.defineTask 必须在组件挂载前完成（后台冷启动也走同一入口）。
 */
export function registerBackgroundPullTask(): void {
  if (!registered) {
    registered = true;
    TaskManager.defineTask(BACKGROUND_PULL_TASK, async () => {
      try {
        await runBackgroundPull();
        return BackgroundTask.BackgroundTaskResult.Success;
      } catch {
        return BackgroundTask.BackgroundTaskResult.Failed;
      }
    });
  }
  registerBackgroundPullScheduler(() => syncBackgroundPullSchedule());
  void syncBackgroundPullSchedule().catch(() => undefined);
}

/** 仅测试用：允许重复注册，重置模块内一次性标记。 */
export function resetBackgroundPullTaskForTests(): void {
  registered = false;
  registerBackgroundPullScheduler(null);
}
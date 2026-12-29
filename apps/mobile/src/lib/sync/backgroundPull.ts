// 后台仅拉取（P1-③）：策略、开关与纯判定。
//
// 边界（docs/mobile/11-background-sync-design.md 方案 C 的落地版）：
// - 默认关闭；用户在同步页显式开启后才向系统注册周期任务（WorkManager，经 expo-background-task）；
// - 后台任务只做 pull（engine.pullOnlyNow）：不读 outbox、不 push、不弹 UI、不发通知；
// - 仍遵守自动同步总开关与「仅 Wi-Fi 同步」：无法确认网络类型按计费处理（fail-closed）；
// - 未配对 / 旧连接 / 无令牌 / 同步在途一律不跑，把本机待发留到回到前台后的完整同步；
// - 调度器由入口（src/lib/sync/backgroundTask.ts）注册；本文件不直接 import 原生包，
//   测试与其他模块只依赖纯函数与 kv 开关。
import { getSetting, setSetting } from "../../db/kv";
import type { NetworkMetering } from "../net/network";

/** 后台任务名（TaskManager.defineTask / BackgroundTask.registerTaskAsync 共用）。 */
export const BACKGROUND_PULL_TASK = "taskdock-background-pull";
/** 期望的周期（分钟）。系统只把它当最小值，实际执行时间由系统调度决定（可能更晚）。 */
export const BACKGROUND_PULL_INTERVAL_MINUTES = 30;
/** 开关存储键：默认关（opt-in），值 "1" 开 / "0" 关。 */
export const BACKGROUND_PULL_KEY = "sync.background.pull_enabled";

export interface BackgroundPullSettings {
  enabled: boolean;
}

export async function loadBackgroundPullSettings(): Promise<BackgroundPullSettings> {
  const raw = await getSetting(BACKGROUND_PULL_KEY);
  return { enabled: raw === "1" };
}

type BackgroundPullScheduler = () => unknown;
let scheduler: BackgroundPullScheduler | null = null;

/** 入口注册调度同步器；传 null 取消注册（测试用）。 */
export function registerBackgroundPullScheduler(next: BackgroundPullScheduler | null): void {
  scheduler = next;
}

/** 请求重新评估后台任务注册状态（开关变化 / 配对变化后调用）。无调度器时静默跳过。 */
export function requestBackgroundPullScheduleSync(): void {
  const current = scheduler;
  if (!current) return;
  try {
    void Promise.resolve(current()).catch(() => undefined);
  } catch {
    // 调度失败不影响设置保存；下次启动或切换开关会重试。
  }
}

export async function saveBackgroundPullSettings(
  patch: Partial<BackgroundPullSettings>,
): Promise<BackgroundPullSettings> {
  if (patch.enabled !== undefined) {
    await setSetting(BACKGROUND_PULL_KEY, patch.enabled ? "1" : "0");
  }
  const next = await loadBackgroundPullSettings();
  requestBackgroundPullScheduleSync();
  return next;
}

export type BackgroundPullSkipReason =
  | "disabled"
  | "auto_sync_disabled"
  | "unpaired"
  | "legacy_connection"
  | "no_token"
  | "auth_invalid"
  | "metered_network"
  | "unknown_network"
  | "in_flight";

export interface BackgroundPullDecisionInput {
  backgroundEnabled: boolean;
  autoSyncEnabled: boolean;
  wifiOnly: boolean;
  paired: boolean;
  legacyConnection: boolean;
  hasToken: boolean;
  metering: NetworkMetering;
  syncing: boolean;
}

export interface BackgroundPullDecision {
  run: boolean;
  reason: BackgroundPullSkipReason | "ok";
}

/**
 * 纯判定：后台仅拉取是否允许运行。顺序与前台自动同步一致（开关 → 配对/令牌 →
 * 仅非计费网络 → 单飞），任何一项不满足都跳过并返回原因。
 */
export function decideBackgroundPull(input: BackgroundPullDecisionInput): BackgroundPullDecision {
  if (!input.backgroundEnabled) return { run: false, reason: "disabled" };
  if (!input.autoSyncEnabled) return { run: false, reason: "auto_sync_disabled" };
  if (input.legacyConnection) return { run: false, reason: "legacy_connection" };
  if (!input.paired) return { run: false, reason: "unpaired" };
  if (!input.hasToken) return { run: false, reason: "no_token" };
  if (input.wifiOnly) {
    if (input.metering === "metered") return { run: false, reason: "metered_network" };
    if (input.metering === "unknown") return { run: false, reason: "unknown_network" };
  }
  if (input.syncing) return { run: false, reason: "in_flight" };
  return { run: true, reason: "ok" };
}

export function describeBackgroundSkipReason(reason: BackgroundPullSkipReason | "ok"): string {
  switch (reason) {
    case "disabled":
      return "后台仅拉取未开启";
    case "auto_sync_disabled":
      return "自动同步已关闭";
    case "unpaired":
      return "尚未配对桌面端";
    case "legacy_connection":
      return "旧连接需重新配对";
    case "no_token":
      return "本机配对令牌不可用";
    case "auth_invalid":
      return "授权失效，后台同步已暂停";
    case "metered_network":
      return "当前是计费网络（已开启仅 Wi-Fi 同步）";
    case "unknown_network":
      return "无法确认网络类型（按计费网络处理）";
    case "in_flight":
      return "同步正在进行";
    case "ok":
      return "可后台拉取";
  }
}
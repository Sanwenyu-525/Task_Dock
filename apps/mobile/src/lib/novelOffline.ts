// 书架离线态探测：只读取当前网络能力，不注册常驻监听。
// 原生模块缺失、调用抛错或返回非法结构时降级为 unknown；
// 同步失败数仍是独立的离线/同步异常信号，避免网络探测失败时误判为在线。

import NetworkStateModule, {
  networkStateAvailable,
  type NetworkStateSnapshot,
  type NetworkType,
} from "../../modules/network-state";

export type NovelNetworkState = NetworkStateSnapshot;

export const UNKNOWN_NETWORK_STATE: NovelNetworkState = {
  metered: null,
  type: "unknown",
};

/** 读取一次当前网络状态；任何原生边界异常都返回 unknown，不向书架抛出。 */
export function readNovelNetworkState(): NetworkStateSnapshot {
  if (!networkStateAvailable || !NetworkStateModule) {
    return { ...UNKNOWN_NETWORK_STATE };
  }

  try {
    const state = NetworkStateModule.getNetworkState();
    if (!state || typeof state.type !== "string") {
      return { ...UNKNOWN_NETWORK_STATE };
    }

    return {
      type: state.type as NetworkType,
      metered: typeof state.metered === "boolean" ? state.metered : null,
    };
  } catch {
    return { ...UNKNOWN_NETWORK_STATE };
  }
}

/**
 * 书架离线判定：
 * 1. 原生网络能力明确为 none；或
 * 2. 自动同步存在失败（模块不可用/探测异常时仍保留该信号）。
 */
export function isNovelShelfOffline(
  syncFailures: number,
  networkType?: NetworkType | string | null,
): boolean {
  return networkType === "none" || syncFailures > 0;
}

/** 书架数据加载时一次性读取网络并合并同步失败数。 */
export function readNovelShelfOffline(syncFailures: number): boolean {
  return isNovelShelfOffline(syncFailures, readNovelNetworkState().type);
}

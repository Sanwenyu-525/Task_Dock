//! 从 ClipboardWorkspace 拆出：监听状态三态派生（查询中 / 未知 / 正常 / 暂停 / 停用 / 收尾）。
//!
//! 纯计算：入参为后端状态快照、状态读取错误与用户设置，输出页头/页脚共用的
//! 状态文案、色调与过渡态标记。不在本文件发起 IPC 或读写 store。

import type { ClipboardStatus } from "../../lib/bridge";

/** 只取派生所需的两个设置键，避免耦合整份 Settings 类型。 */
interface StatusSettings {
  clipboard_paused?: boolean;
  clipboard_enabled?: boolean;
}

export interface MonitorStatus {
  configError: ClipboardStatus["configError"];
  configOrigin: string | null;
  legacyPaused: boolean;
  paused: boolean;
  enabled: boolean;
  statusLoaded: boolean;
  statusUnknown: boolean;
  monitoringDown: boolean;
  draining: boolean;
  stopping: boolean;
  pausing: boolean;
  statusLabel: string;
  statusTone: string;
}

/**
 * 监听状态必须区分「尚未查询完」与「监听正常」。
 *
 * 2026-11-16 修复：此前 `status === null` 时 `monitoringDown` 为 false，
 * 分支直接落到「监听中」——首次挂载、状态查询失败都会短暂/持续显示
 * 一个未经确认的正常态。现在三态前置：
 *   查询中（checking）→ 运行状态未知（unknown）→ 只有拿到 `monitoring=true`
 *   才允许显示「监听中」。暂停/停用的「意图态」仍可先于线程状态显示，
 *   因为那是数据库里已确认的用户设置，不代表线程已在跑。
 */
export function deriveMonitorStatus(
  status: ClipboardStatus | null,
  statusError: string | null,
  settings: StatusSettings | null | undefined,
): MonitorStatus {
  // 配置异常优先于 enabled/paused：损坏的配置绝不能显示为“监听中”。
  const configError = status?.configError ?? null;
  const configOrigin = status?.configOrigin ?? null;
  const legacyPaused = !configError && configOrigin === "legacy_upgrade_paused";
  const paused = configError ? true : settings?.clipboard_paused ?? false;
  const enabled = configError ? false : settings?.clipboard_enabled ?? true;

  const statusLoaded = status !== null;
  const statusUnknown = !statusLoaded && statusError !== null;
  const monitoringDown = statusLoaded && status?.monitoring === false;
  const draining = Boolean(status?.monitoring || status?.maintenance || status?.draining);
  // 停用/暂停请求已接受但线程仍在收尾：如实显示过渡态，不提前说“已停止/已暂停”。
  const stopping = !enabled && draining;
  const pausing = enabled && paused && draining;

  const statusLabel = configError
    ? "配置异常，自动记录已暂停"
    : statusUnknown
      ? "运行状态未知"
      : !statusLoaded
        ? "正在检查运行状态…"
        : !enabled
          ? stopping
            ? "正在停止…"
            : "已停用"
          : paused
            ? pausing
              ? "正在暂停…"
              : "已暂停"
            : monitoringDown
              ? "监听未启动"
              : "监听中";

  const statusTone = configError
    ? "bad"
    : statusUnknown
      ? "bad"
      : !statusLoaded
        ? "idle"
        : !enabled
          ? stopping
            ? "paused"
            : "off"
          : paused
            ? "paused"
            : monitoringDown
              ? "bad"
              : "ok";

  return {
    configError,
    configOrigin,
    legacyPaused,
    paused,
    enabled,
    statusLoaded,
    statusUnknown,
    monitoringDown,
    draining,
    stopping,
    pausing,
    statusLabel,
    statusTone,
  };
}

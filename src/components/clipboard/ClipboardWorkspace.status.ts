//! 从 ClipboardWorkspace 拆出：监听状态派生（查询中 / 未知 / 未授权 / 正常 / 暂停 / 停用 / 收尾）。
//!
//! 纯计算：入参为后端状态快照、状态读取错误与用户设置，输出页头/页脚共用的
//! 状态文案、色调与过渡态标记。不在本文件发起 IPC 或读写 store。
//!
//! 未授权是独立根因态：它既不是「已暂停」也不是「监听中」。授权由后端强制
//! 执行（`clipboard_consent_decide` 写入版本化记录），前端只负责如实呈现与引导。

import type { ClipboardStatus } from "../../lib/bridge";
import type { ClipboardConsentSnapshot } from "../../lib/bridge";

/** 只取派生所需的两个设置键，避免耦合整份 Settings 类型。 */
interface StatusSettings {
  clipboard_paused?: boolean;
  clipboard_enabled?: boolean;
}

export interface MonitorStatus {
  configError: ClipboardStatus["configError"];
  configOrigin: string | null;
  legacyPaused: boolean;
  /** 未完成隐私授权（含记录缺失/损坏）：后端已停止采集。 */
  unauthorized: boolean;
  /** 授权快照；未拿到状态时为 null。 */
  consent: ClipboardConsentSnapshot | null;
  /** 引导横幅文案：已授权时为 null。 */
  consentBanner: string | null;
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

/** 授权横幅文案：只说明状态与影响，不吓唬也不暗示「已经在记录」。 */
export function consentNotice(consent: ClipboardConsentSnapshot | null): string | null {
  if (!consent || consent.state === "granted") return null;
  switch (consent.state) {
    case "pending_upgrade":
      return "从旧版本升级：历史与原有采集偏好已保留，但在你确认采集范围前不会记录任何新内容。";
    case "declined":
      return "你已拒绝剪贴板采集：不会读取或记录剪贴板内容，历史查看与手动复制粘贴仍可用。";
    case "revoked":
      return "采集授权已撤回：不再记录新内容，历史查看与手动复制粘贴仍可用。";
    case "invalid":
      return "采集授权记录缺失或已损坏，已按未授权处理；请重新确认采集范围。";
    default:
      return "首次使用需要确认采集范围：未授权前不会读取剪贴板正文，也不会写入历史。";
  }
}

function unauthorizedLabel(consent: ClipboardConsentSnapshot | null): string {
  switch (consent?.state) {
    case "pending_upgrade":
      return "待确认升级采集";
    case "revoked":
      return "授权已撤回";
    default:
      return "未授权采集";
  }
}

/**
 * 状态优先级：**未授权 > 配置异常 > 未知/查询中 > 停用 > 暂停 > 监听中**。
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
  const consent = status?.consent ?? null;
  const rawConfigError = status?.configError ?? null;
  // 授权记录缺失/损坏由通用配置错误通道上报：这里归位到「未授权」，
  // 因为修复方式是重新确认授权，而不是修复设置键。
  const consentConfigError = rawConfigError?.kind === "consent";
  const configError = consentConfigError ? null : rawConfigError;
  const configOrigin = status?.configOrigin ?? null;
  const legacyPaused = !configError && !consentConfigError && configOrigin === "legacy_upgrade_paused";
  const unauthorized =
    Boolean(status?.unauthorized) || consentConfigError || (consent?.needsDecision ?? false);

  // 未授权时 enabled/paused 不代表用户意图，统一按「未授权」呈现。
  const paused = unauthorized ? false : configError ? true : settings?.clipboard_paused ?? false;
  const enabled = unauthorized ? false : configError ? false : settings?.clipboard_enabled ?? true;

  const statusLoaded = status !== null;
  const statusUnknown = !statusLoaded && statusError !== null;
  const monitoringDown = statusLoaded && status?.monitoring === false;
  const draining = !unauthorized && Boolean(status?.monitoring || status?.maintenance || status?.draining);
  // 停用/暂停请求已接受但线程仍在收尾：如实显示过渡态，不提前说“已停止/已暂停”。
  const stopping = !enabled && !unauthorized && draining;
  const pausing = enabled && paused && draining;

  const statusLabel = unauthorized
    ? unauthorizedLabel(consent)
    : configError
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

  const statusTone = unauthorized
    ? consent?.state === "declined" || consent?.state === "revoked"
      ? "off"
      : "bad"
    : configError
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
    unauthorized,
    consent,
    consentBanner: consentNotice(consent),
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

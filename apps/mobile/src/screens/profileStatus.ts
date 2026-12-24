// 「我的」页连接状态文案：状态胶囊、对端标题、说明与页头连接行。
//
// 约定（2026-12-22 验收修复）：
// - statusLabel 是唯一的状态词（已配对 / 需重新配对 / 本机模式 / 读取中…）；
// - deviceName 只描述对端或数据边界，不得再复读状态词，
//   否则未配对时会渲染成「本机模式 · 本机模式」、失效态会渲染成「需重新配对 · 需要重新配对」；
// - headerLine 给页头身份行用，等于「状态词 · 对端/边界」。
import type { StatusTone } from "../components/StatusPill";

export interface ProfileStatusCopy {
  statusLabel: string;
  statusTone: StatusTone;
  deviceName: string;
  deviceNote: string;
  headerLine: string;
}

export function buildProfileStatusCopy(input: {
  loading: boolean;
  paired: boolean;
  invalid: boolean;
  serverName?: string | null;
}): ProfileStatusCopy {
  const { loading, paired, invalid, serverName } = input;
  const statusLabel = loading ? "读取中…" : paired ? "已配对" : invalid ? "需重新配对" : "本机模式";
  const statusTone: StatusTone = paired ? "ok" : invalid ? "danger" : "neutral";
  const deviceName = loading
    ? "正在读取连接状态"
    : paired
      ? (serverName ?? "桌面端")
      : invalid
        ? "桌面端连接已失效"
        : "尚未连接桌面端";
  const deviceNote = paired
    ? "回到应用会自动补齐同步，附件仍需手动或按设置传送"
    : invalid
      ? "桌面端已升级加密传输，请重新配对"
      : "数据只在本机";
  return {
    statusLabel,
    statusTone,
    deviceName,
    deviceNote,
    headerLine: `${statusLabel} · ${deviceName}`,
  };
}
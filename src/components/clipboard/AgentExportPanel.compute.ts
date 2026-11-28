//! 从 AgentExportPanel 拆出的纯计算：证据文案、导出范围汇总、确认框说明、
//! Agent 主状态/能力行/限制说明、探测时间文案。
//! 不发起 IPC、不读 store、不持有 React 状态；输入输出均为纯数据。

import type { StatusTone } from "../ui/StatusBadge";
import type {
  AgentCapability,
  AgentClipboardTarget,
  ClipboardExportPreview,
} from "../../lib/bridge";
import { formatBytes, kindLabel } from "../../lib/clipboardUi";

const EVIDENCE_LABELS: Record<string, string> = {
  "verified-interface": "已验证接口",
  "window-present": "检测到可交互窗口",
  "exe-found": "已定位可执行文件",
  "local-export": "本地文件导出",
  "unsupported-interface": "无可用接口",
  unverified: "未验证",
  "not-installed": "未安装",
};

export function evidenceLabel(evidence: string) {
  return EVIDENCE_LABELS[evidence] ?? evidence;
}

export function exportKindSummary(kinds: string[]): string {
  const counts = new Map<string, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return Array.from(counts)
    .map(([kind, count]) => `${count} ${kindLabel(kind)}`)
    .join("、");
}

export function confirmDetail(preview: ClipboardExportPreview): string {
  return [
    `将导出 ${preview.items} 项（${exportKindSummary(preview.kinds) || "无内容"}），约 ${formatBytes(preview.bytes)}。`,
    preview.includesTaskContext ? "包含关联任务的标题与描述。" : "",
    "导出包以明文写入本机目录，不会自动发送；同 Windows 用户下的其他进程可读取，生成后请及时清理。",
    `确认 ${Math.round(preview.expiresInSeconds / 60)} 分钟内有效；内容变化后需重新确认。`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function primaryState(t: AgentClipboardTarget): {
  label: string;
  tone: StatusTone;
  tip: string;
} {
  if (!t.installed) {
    return {
      label: "未安装",
      tone: "neutral",
      tip: "未检测到安装；仍可导出本地文件后手动附加",
    };
  }
  if (t.window_present) {
    return {
      label: "窗口可用",
      tone: "success",
      tip: "仅表示检测到可交互窗口，不代表可以直接发送",
    };
  }
  return {
    label: "已安装",
    tone: "info",
    tip: "已检测到安装，当前没有可交互窗口",
  };
}

export function capabilityRows(t: AgentClipboardTarget): {
  label: string;
  value: string;
  capability: AgentCapability;
}[] {
  return [
    {
      label: "直接发送",
      value: t.direct_send.supported ? "可用" : "不支持",
      capability: t.direct_send,
    },
    {
      label: "官方文件导入",
      value: t.file_import.supported ? "可用" : "未验证",
      capability: t.file_import,
    },
    {
      label: "桌面逐项粘贴",
      value: t.desktop_paste.supported ? "可手动触发" : "不可用",
      capability: t.desktop_paste,
    },
    {
      label: "本地导出",
      value: t.export.supported ? "可用" : "不可用",
      capability: t.export,
    },
  ];
}

export function limitsOf(t: AgentClipboardTarget) {
  return Array.from(
    new Set([t.direct_send.note, t.file_import.note, t.desktop_paste.note].filter(Boolean)),
  );
}

/**
 * 探测时间文案：必须区分「真实扫描时间」与「缓存结果」。
 * - cached：后端直接返回 5 分钟内的旧快照，按快照年龄写成「约 N 分钟前探测」；
 * - 非 cached：本次请求真的重新扫描过，显示扫描完成的本地时间。
 * 不使用定时器刷新，下拉/收起会重新渲染，文本按当时时间保守估算。
 */
export function probedLabel(at: number, cached: boolean, refreshFailed: boolean) {
  const time = new Date(at).toLocaleTimeString();
  const stale = refreshFailed ? "（本次刷新失败，以下为上次有效结果）" : "";
  if (!cached) {
    return `上次探测 ${time}${stale}；窗口状态可能已变化，可重新探测。`;
  }
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60000));
  return `缓存结果 · 约 ${minutes} 分钟前探测（${time}）${stale}；窗口状态可能已变化，可重新探测。`;
}

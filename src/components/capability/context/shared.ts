//! 项目上下文工作台（E2）共享类型与纯函数。
//!
//! 本文件不放异步逻辑与组件；列表/草稿/预览状态由 `ContextSection` 外壳统一持有。

import type { MessageKey, MessageParams } from "../../../i18n";
import type {
  CapabilityContextConfig,
  CapabilityContextProfile,
} from "../../../lib/bridge";
import type { StatusTone } from "../../ui";

export type Translator = (key: MessageKey, params?: MessageParams) => string;

/** 编辑中的草稿；`id` 为空表示尚未保存的新建 Profile。 */
export interface ContextDraft {
  id?: string;
  name: string;
  description: string;
  projectId: string;
  scopeKind?: CapabilityContextProfile["scopeKind"];
  orphanProjectId?: string | null;
  isDefault?: boolean;
  config: CapabilityContextConfig;
}

export const EMPTY_CONFIG: CapabilityContextConfig = {
  kbIds: [],
  skillIds: [],
  mcpTools: [],
  taskIds: [],
  rules: "",
};

export function profileToDraft(profile: CapabilityContextProfile): ContextDraft {
  return { id: profile.id, name: profile.name, description: profile.description,
    projectId: profile.projectId ?? "", scopeKind: profile.scopeKind,
    orphanProjectId: profile.orphanProjectId ?? null, isDefault: profile.isDefault,
    config: { ...profile.config } };
}

/** 归属徽标色调。 */
export function scopeTone(scopeKind: CapabilityContextProfile["scopeKind"]): StatusTone {
  if (scopeKind === "orphaned") return "warning";
  if (scopeKind === "global") return "info";
  return "neutral";
}

const SCOPE_LABEL_KEY: Record<NonNullable<CapabilityContextProfile["scopeKind"]>, MessageKey> = {
  global: "cap.ctx.scope.global",
  project: "cap.ctx.scope.project",
  orphaned: "cap.ctx.scope.orphaned",
};

export function scopeLabel(t: Translator, scopeKind: CapabilityContextProfile["scopeKind"]): string {
  return t(SCOPE_LABEL_KEY[scopeKind ?? "global"]);
}

const RISK_LABEL_KEY: Record<string, MessageKey> = {
  low: "cap.mcp.risk.low",
  medium: "cap.mcp.risk.medium",
  high: "cap.mcp.risk.high",
  unknown: "cap.mcp.risk.unknown",
};

export function riskLabel(t: Translator, risk: string): string {
  return t(RISK_LABEL_KEY[risk] ?? "cap.mcp.risk.unknown");
}

/** MCP 工具在配置中的稳定复合键（同一 Server 下工具名唯一）。 */
export function toolRefKey(serverId: string, toolName: string): string {
  return `${serverId}::${toolName}`;
}

export function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

/** 条目数摘要（知识库 / Skill / 工具 / 任务）。 */
export function entrySummary(t: Translator, profile: CapabilityContextProfile): string {
  return t("cap.ctx.entrySummary", {
    kb: profile.config.kbIds.length,
    skills: profile.config.skillIds.length,
    tools: profile.config.mcpTools.length,
    tasks: profile.config.taskIds.length,
  });
}

/**
 * 项目管理三视图的共享纯函数：标签映射、能力缺口派生、筛选。
 *
 * 全部是纯函数，不发请求、不读全局状态，便于单测与复用。
 * 缺口是**派生量**，不落库；未评估必须显示「待评估」，不得显示成「无缺口」或 0。
 */

import { formatLocalizedDate } from "../../i18n/format";
import type { ProjectHubCapability, ProjectHubDeliverable } from "../../lib/bridge";

export const NECESSITY_LABELS: Readonly<Record<string, string>> = {
  required: "必需",
  recommended: "推荐",
  optional: "可选",
};

export const MASTERY_LABELS: Readonly<Record<string, string>> = {
  expert: "专家",
  proficient: "熟练",
  basic: "基础",
  learning: "学习中",
  none: "缺失",
  /** 已评估但无法判定：与「待评估」（尚未评估）严格区分。 */
  unknown: "无法判定",
};

export const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  human: "人的能力",
  tool: "工具",
  ai: "AI",
  agent: "Agent",
  external: "外部服务",
};

export const RESOURCE_KIND_LABELS: Readonly<Record<string, string>> = {
  knowledge: "知识库",
  skill: "Skill",
  mcp: "MCP",
  agent: "Agent",
  tool: "工具",
  template: "模板",
  workflow: "工作流",
};

/** 交付与验收页面提供的五类可关联资源（tool / template 当前没有真实登记表）。 */
export const BINDABLE_RESOURCE_KINDS = ["knowledge", "skill", "mcp", "agent", "workflow"] as const;

export const GOAL_STATUS_LABELS: Readonly<Record<string, string>> = {
  active: "进行中",
  achieved: "已达成",
  dropped: "已放弃",
};

export const GOAL_KIND_LABELS: Readonly<Record<string, string>> = {
  goal: "目标",
  subgoal: "子目标",
};

export const REQUIREMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "待解决",
  resolved: "已解决",
  waived: "已豁免",
};

export const DELIVERABLE_STATUS_LABELS: Readonly<Record<string, string>> = {
  planned: "待提交",
  produced: "待验收",
  accepted: "已通过",
  rejected: "已驳回",
};

export const DELIVERABLE_KIND_LABELS: Readonly<Record<string, string>> = {
  file: "文件",
  document: "文档",
  build: "构建产物",
  asset: "素材",
  link: "外部链接",
  other: "其他",
};

export function necessityLabel(value: string): string {
  return NECESSITY_LABELS[value] ?? value;
}

export function masteryLabel(value: string): string {
  return MASTERY_LABELS[value] ?? value;
}

export function categoryLabel(value: string): string {
  return CATEGORY_LABELS[value] ?? value;
}

export function resourceKindLabel(value: string): string {
  return RESOURCE_KIND_LABELS[value] ?? value;
}

export function goalStatusLabel(value: string): string {
  return GOAL_STATUS_LABELS[value] ?? value;
}

export function goalKindLabel(value: string): string {
  return GOAL_KIND_LABELS[value] ?? value;
}

export function requirementStatusLabel(value: string): string {
  return REQUIREMENT_STATUS_LABELS[value] ?? value;
}

export function deliverableStatusLabel(value: string): string {
  return DELIVERABLE_STATUS_LABELS[value] ?? (value || "未登记");
}

export function deliverableKindLabel(value: string): string {
  return DELIVERABLE_KIND_LABELS[value] ?? (value || "未分类");
}

// ── 能力缺口（派生，不落库）─────────────────────────────────────────

/**
 * 已评估等级的序：数值越大越强。
 *
 * **`unknown` 不在表内**——它表示「评估过但无法判定」，不构成任何等级，
 * 不能当 0 级参与等级差；`none` 才是真实的最低等级（1）。
 */
const LEVEL_RANK: Readonly<Record<string, number>> = {
  expert: 5,
  proficient: 4,
  basic: 3,
  learning: 2,
  none: 1,
};

export type CapabilityGapState =
  /** 尚未评估：不知道当前水平，不能断言有无缺口。 */
  | { kind: "unassessed" }
  /** 已评估但无法判定（`unknown`）：同样不能被算成等级差。 */
  | { kind: "unknown-current"; current: string; target: string }
  /** 已评估且达到或超过目标。 */
  | { kind: "met"; current: string; target: string }
  /** 已评估且低于目标：缺口 = 目标 − 当前（等级差）。 */
  | { kind: "gap"; current: string; target: string; steps: number }
  /** 目标本身是「待评估 / 无法判定 / 非法值」，无法比较。 */
  | { kind: "unknown-target"; current: string; target: string };

/**
 * 计算能力缺口。
 *
 * 当前掌握程度**只取** `assessmentLevel`（项目级评估），**不读取**全局
 * `project_capabilities.mastery`：后者是跨项目共享属性，读它会污染本项目视图。
 *
 * 五个结果互斥且覆盖全部组合：
 * - `assessmentLevel == null` → `unassessed`（待评估，不得显示成无缺口）；
 * - `assessmentLevel` 为 `unknown` / 非法值 → `unknown-current`（不计算等级差）；
 * - `targetLevel` 为 `unknown` / 非法值 → `unknown-target`；
 * - 双方都是已知等级 → `met` 或 `gap`。
 */
export function deriveCapabilityGap(capability: ProjectHubCapability): CapabilityGapState {
  if (capability.assessmentLevel == null) {
    return { kind: "unassessed" };
  }
  const current = capability.assessmentLevel;
  const currentRank = LEVEL_RANK[current];
  if (currentRank == null) {
    return { kind: "unknown-current", current, target: capability.targetLevel };
  }
  const target = capability.targetLevel;
  const targetRank = LEVEL_RANK[target];
  if (targetRank == null) {
    return { kind: "unknown-target", current, target };
  }
  if (currentRank >= targetRank) return { kind: "met", current, target };
  return { kind: "gap", current, target, steps: targetRank - currentRank };
}

/** 缺口筛选档位：覆盖五种派生状态，不允许把未知并入任一侧。 */
export type CapabilityGapFilter =
  | "all"
  | "gap"
  | "unassessed"
  | "unknown-current"
  | "unknown-target"
  | "met";

/** 筛选是否命中：`all` 恒真；其余按派生状态精确匹配。 */
export function matchesGapFilter(gap: CapabilityGapState, filter: CapabilityGapFilter): boolean {
  if (filter === "all") return true;
  return gap.kind === filter;
}

/** 缺口的可读文案；调用方不得自行拼「无缺口」来掩盖未评估或无法判定。 */
export function capabilityGapLabel(gap: CapabilityGapState): string {
  switch (gap.kind) {
    case "unassessed":
      return "待评估";
    case "unknown-current":
      return "无法判定";
    case "met":
      return "已达标";
    case "gap":
      return `差 ${gap.steps} 级`;
    case "unknown-target":
      return "目标待明确";
  }
}

/** 缺口徽标类名：只用既有语义 Token，不新增色阶。 */
export function capabilityGapBadge(gap: CapabilityGapState): string {
  switch (gap.kind) {
    case "unassessed":
    case "unknown-current":
    case "unknown-target":
      return "ws-badge-soft";
    case "met":
      return "ws-badge-available";
    case "gap":
      return "ws-badge-limited";
  }
}

/** 当前掌握程度的可读值：未评估与 `unknown` 分别显示，都不显示成 0。 */
export function currentLevelLabel(capability: ProjectHubCapability): string {
  if (capability.assessmentLevel == null) return "待评估";
  return masteryLabel(capability.assessmentLevel);
}

export function targetLevelLabel(capability: ProjectHubCapability): string {
  const target = capability.targetLevel;
  if (target == null || target.trim() === "") return "未设置";
  if (target === "unknown") return "无法判定";
  // 非法等级不得原样回显内部值（如历史脏数据 "mystery"），明确提示目标不明确。
  if (!(target in LEVEL_RANK)) return "目标不明确";
  return masteryLabel(target);
}

/** 关联资源摘要：区分「没有资源」「关联了但从未校验」「N/M 可用」。 */
export function capabilityResourceSummary(capability: ProjectHubCapability): string {
  if (capability.resourceCount === 0) return "没有关联资源";
  if (capability.verifiedResourceCount === 0) {
    return `已关联 ${capability.resourceCount} 个资源，尚未校验可用性`;
  }
  return `${capability.availableResourceCount}/${capability.resourceCount} 个资源可用`;
}

// ── 资源可用性 ──────────────────────────────────────────────────────

export type AvailabilityState = "available" | "partial" | "unavailable" | "expired" | "unknown";

export const AVAILABILITY_META: Readonly<
  Record<AvailabilityState, { label: string; badge: string }>
> = {
  available: { label: "可用", badge: "ws-badge-available" },
  partial: { label: "部分可用", badge: "ws-badge-limited" },
  unavailable: { label: "不可用", badge: "ws-badge-unavailable" },
  expired: { label: "已失效", badge: "ws-badge-unavailable" },
  unknown: { label: "未校验", badge: "ws-badge-soft" },
};

/**
 * 可用性细分：后端只有四态，「已失效」是 `unavailable` 里探测依据明确指向
 * 「资源不在当前项目可见范围」的子集，与「已禁用 / 连接失败 / 来源缺失」区分表达。
 */
export function resolveAvailabilityState(availability: string, detail: string): AvailabilityState {
  if (availability === "unavailable" && /不在当前项目可见范围|已删除|作用域变化/.test(detail)) {
    return "expired";
  }
  const known: AvailabilityState[] = ["available", "partial", "unavailable", "unknown"];
  return known.includes(availability as AvailabilityState)
    ? (availability as AvailabilityState)
    : "unknown";
}

// ── 交付物统计（只算一次，不重复展示）───────────────────────────────

export interface DeliverableCounts {
  total: number;
  planned: number;
  produced: number;
  accepted: number;
  rejected: number;
}

export function countDeliverables(items: readonly ProjectHubDeliverable[]): DeliverableCounts {
  const counts: DeliverableCounts = {
    total: items.length,
    planned: 0,
    produced: 0,
    accepted: 0,
    rejected: 0,
  };
  for (const item of items) {
    if (item.status === "planned") counts.planned += 1;
    else if (item.status === "produced") counts.produced += 1;
    else if (item.status === "accepted") counts.accepted += 1;
    else if (item.status === "rejected") counts.rejected += 1;
  }
  return counts;
}

// ── 筛选 ────────────────────────────────────────────────────────────

export function matchesQuery(haystack: readonly (string | null | undefined)[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return haystack.some((value) => (value ?? "").toLowerCase().includes(needle));
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : formatLocalizedDate(value) || "—";
}

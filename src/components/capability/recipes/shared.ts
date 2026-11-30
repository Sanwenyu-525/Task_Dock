//! 能力配方工作台（E2）共享类型、校验与状态映射。
//!
//! 本文件不放异步逻辑与组件；草稿/计划/运行状态由 `RecipesSection` 外壳统一持有。

import type { MessageKey, MessageParams } from "../../../i18n";
import type { CapabilityRecipeStep } from "../../../lib/bridge";
import type { StatusTone } from "../../ui";

export type Translator = (key: MessageKey, params?: MessageParams) => string;

export const MAX_STEPS = 20;
export const LIMIT_MIN = 1;
export const LIMIT_MAX = 20;

export interface ValidationIssue {
  stepIndex: number | null;
  message: string;
}

const STEP_LABEL_KEY: Record<CapabilityRecipeStep["type"], MessageKey> = {
  knowledge_search: "cap.recipe.step.knowledge",
  mcp_tool: "cap.recipe.step.mcp",
  save_note: "cap.recipe.step.note",
};

export function stepLabel(t: Translator, type: CapabilityRecipeStep["type"]): string {
  return t(STEP_LABEL_KEY[type]);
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

/** 运行/步骤状态 → 徽标色调。 */
export function runStatusTone(status: string): StatusTone {
  switch (status) {
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
    case "running":
      return "info";
    case "indeterminate":
    case "unknown":
      return "warning";
    case "blocked":
      return "warning";
    default:
      return "neutral";
  }
}

const RUN_STATUS_KEY: Record<string, MessageKey> = {
  succeeded: "cap.recipe.status.succeeded",
  failed: "cap.recipe.status.failed",
  running: "cap.recipe.status.running",
  cancelled: "cap.recipe.runStatus.cancelled",
  indeterminate: "cap.recipe.runStatus.indeterminate",
  unknown: "cap.recipe.runStatus.indeterminate",
  blocked: "cap.recipe.runStatus.blocked",
};

export function runStatusLabel(t: Translator, status: string | null): string {
  if (!status) return t("cap.recipe.lastRunNone");
  return t(RUN_STATUS_KEY[status] ?? ("cap.recipe.status.failed" as MessageKey));
}

const STEP_STATUS_KEY: Record<string, MessageKey> = {
  pending: "cap.recipe.stepStatus.pending",
  running: "cap.recipe.stepStatus.running",
  succeeded: "cap.recipe.stepStatus.succeeded",
  failed: "cap.recipe.stepStatus.failed",
  indeterminate: "cap.recipe.stepStatus.indeterminate",
  unknown: "cap.recipe.stepStatus.indeterminate",
  skipped: "cap.recipe.stepStatus.skipped",
  cancelled: "cap.recipe.stepStatus.cancelled",
};

export function stepStatusLabel(t: Translator, status: string): string {
  return t(STEP_STATUS_KEY[status] ?? "cap.recipe.stepStatus.pending");
}

/** 保存前真实参数校验：必填、JSON 可解析、limit 范围。不通过则阻止提交。 */
export function validateRecipe(
  t: Translator,
  name: string,
  steps: readonly CapabilityRecipeStep[],
  argsDrafts: Readonly<Record<number, string>>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!name.trim()) {
    issues.push({ stepIndex: null, message: t("cap.recipe.validation.nameRequired") });
  }

  steps.forEach((step, index) => {
    if (step.type === "knowledge_search") {
      if (step.kbIds.length === 0) {
        issues.push({ stepIndex: index, message: t("cap.recipe.validation.kbRequired") });
      }
      if (!step.query.trim()) {
        issues.push({ stepIndex: index, message: t("cap.recipe.validation.queryRequired") });
      }
      if (!Number.isFinite(step.limit) || step.limit < LIMIT_MIN || step.limit > LIMIT_MAX) {
        issues.push({ stepIndex: index, message: t("cap.recipe.validation.limitRange") });
      }
    } else if (step.type === "mcp_tool") {
      if (!step.serverId.trim() || !step.toolName.trim()) {
        issues.push({ stepIndex: index, message: t("cap.recipe.validation.toolRequired") });
      }
      const rawArgs = argsDrafts[index] ?? JSON.stringify(step.args ?? {}, null, 2);
      try {
        JSON.parse(rawArgs || "{}");
      } catch (e) {
        issues.push({
          stepIndex: index,
          message: t("cap.recipe.validation.argsInvalid", {
            error: e instanceof Error ? e.message : String(e),
          }),
        });
      }
    } else if (step.type === "save_note") {
      if (!step.title.trim()) {
        issues.push({ stepIndex: index, message: t("cap.recipe.validation.noteTitleRequired") });
      }
    }
  });

  return issues;
}

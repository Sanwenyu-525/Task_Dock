//! 能力缺口只读提示（FLOW-03 方案 D）。
//!
//! 放在质量与验收页顶部：验收前先看见「这个项目还缺哪些必需能力」。
//! 明确只读：不生成工作项、不改 `project_capability_requirements` 状态、不参与通过判定。
//! 没有缺口时不占位；读取失败时如实说「暂未读取」，不用空列表伪装成「没有缺口」。

import { AlertTriangle, ArrowRight, Info } from "lucide-react";
import { queryLifecycleCapabilityGaps } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleResource } from "./useLifecycleResource";

const CATEGORY_LABEL: Record<string, string> = {
  human: "人员",
  tool: "工具",
  ai: "AI",
  agent: "Agent",
  external: "外部",
};

export default function CapabilityGapsHint({ workspaceProjectId, active, revision, readOnly, onCapability }: {
  workspaceProjectId: string; active: boolean; revision: number; readOnly: boolean;
  onCapability?: () => void;
}) {
  const gaps = useLifecycleResource(
    workspaceProjectId,
    () => queryLifecycleCapabilityGaps(workspaceProjectId, 5),
    active,
    revision,
  );
  if (gaps.error && !gaps.data) {
    return (
      <p className="lq-banner" role="status">
        <AlertTriangle size={14} aria-hidden="true" />
        <span>能力缺口暂未读取：{errorMessage(gaps.error)}。这不代表没有能力风险。</span>
      </p>
    );
  }
  const data = gaps.data;
  if (!data || data.total === 0) return null;
  const names = data.gaps
    .map((gap) => `${gap.capabilityName}（${CATEGORY_LABEL[gap.category] ?? gap.category} · 目标 ${gap.targetLevel}）`)
    .join("、");
  const more = data.total > data.gaps.length ? `等 ${data.total} 项` : "";
  return (
    <p className="lq-banner" role="status">
      <Info size={14} aria-hidden="true" />
      <span>
        <strong>能力约束：</strong>
        本项目还有 {data.total} 项必需能力未就绪 —— {names}
        {more}。此处只做提示，不改变验收结论
        {readOnly ? "；项目已归档，能力记录只读" : ""}。
      </span>
      {onCapability ? (
        <button className="btn small" type="button" onClick={onCapability}>
          去能力与资源 <ArrowRight size={13} aria-hidden="true" />
        </button>
      ) : null}
    </p>
  );
}
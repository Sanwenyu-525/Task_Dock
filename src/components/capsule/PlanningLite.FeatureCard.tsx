//! 规划中心胶囊的「功能卡片」内核：我的计划 / 内置路线图 两个来源共用。
//!
//! 职责边界：
//! - 内核只提供「一格一实体」的卡片壳（`.cap-card` 表面 + `.cap-item` 标题行 +
//!   展开按钮的 aria-expanded / aria-controls 语义 + 详情容器）、优先级药丸与单开
//!   手风琴状态；**两个来源不再各自实现一遍卡片壳**；
//! - 状态徽标、元信息行、详情正文仍由两个适配器按数据来源传入：
//!   我的计划接 `usePlanningStore` 的实时数据（可勾选步骤），内置路线图是
//!   `featureCatalog.ts` 静态只读目录（没有步骤与里程碑），语义不同的部分留在适配器；
//! - 守卫：`panelConsistencyContract.test.ts`「规划中心双来源共用同一功能卡内核」。

import { useCallback, useState, type ReactNode } from "react";
import type { PlanningPriority } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

/** 优先级 → 胶囊药丸语义色（P0 紧急 / P1 高 / 其余中性）。 */
export function planningPriorityTone(priority: PlanningPriority): string {
  return priority === "P0" ? "tone-overdue" : priority === "P1" ? "tone-soon" : "";
}

export function PlanningPriorityPill({ priority }: { priority: PlanningPriority }) {
  const tone = planningPriorityTone(priority);
  return (
    <span className={`cap-pill cap-plan-prio${tone ? ` ${tone}` : ""}`}>{priority}</span>
  );
}

/** 单开手风琴：同一时刻只展开一张功能卡；切换项目时由调用方 collapse()。 */
export function useFeatureExpansion() {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const toggle = useCallback((id: string) => {
    setExpandedId((cur) => (cur === id ? null : id));
  }, []);
  const collapse = useCallback(() => setExpandedId(null), []);
  return { expandedId, toggle, collapse };
}

/**
 * 功能卡片壳（我的计划 / 内置路线图 共用）。
 * `domId` 由调用方决定前缀（`plan-feature-*` / `plan-builtin-*`），同时用于
 * 详情容器 `id` 与按钮 `aria-controls`，两个来源的详情不会撞 id。
 */
export function PlanFeatureCard({
  domId,
  title,
  open,
  onToggle,
  status,
  meta,
  children,
}: {
  domId: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  /** 标题行右侧的状态徽标：我的计划 = StatusBadge，内置路线图 = 目录状态药丸 */
  status: ReactNode;
  /** 标题下方的元信息行：优先级 + 里程碑/步骤/描述 */
  meta: ReactNode;
  /** 展开后的详情正文（收起时不挂载，与既有行为一致） */
  children: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className={`cap-card cap-plan-feature${open ? " is-open" : ""}`}>
      <div className="cap-item cap-plan-feature-head">
        <button
          type="button"
          className="cap-main cap-row-open"
          aria-label={
            open
              ? t("capsule.planning.rowAriaCollapse", { title })
              : t("capsule.planning.rowAriaOpen", { title })
          }
          aria-expanded={open}
          aria-controls={domId}
          onClick={onToggle}
        >
          <span className="cap-plan-line">
            <span className="cap-item-title">{title}</span>
            {status}
          </span>
          <span className="cap-plan-meta">{meta}</span>
        </button>
      </div>

      {open && (
        <div className="cap-task-detail cap-plan-detail" id={domId}>
          {children}
        </div>
      )}
    </div>
  );
}

/** 详情底部动作位：我的计划=「完整计划」定位到功能；内置路线图=「完整规划」回目录。 */
export function PlanFeatureAction({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="cap-detail-actions">
      <button type="button" className="cap-mini" onClick={onClick}>
        {children}
      </button>
    </div>
  );
}
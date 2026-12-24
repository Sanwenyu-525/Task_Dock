//! 工作空间面板 · 项目速览的「计划与产出」区（纯展示）。
//!
//! 阶段 / 里程碑进度、目标、功能、能力缺口、非待验收交付物、最近动态。
//! 每段只在对应数组非空时渲染；标签文案走 i18n，未知枚举原样显示不猜。

import type {
  ProjectHubCapability,
  ProjectHubDeliverable,
  ProjectHubEvent,
  ProjectHubFeature,
  ProjectHubGoal,
} from "../../lib/contracts/models";
import type { MessageKey } from "../../i18n";
import { formatShortDay, type Translate } from "./WorkspaceLite.shared";

export const PHASE_LIMIT = 5;
export const GOAL_LIMIT = 4;
export const FEATURE_LIMIT = 4;
export const GAP_LIMIT = 4;
export const DELIVERABLE_LIMIT = 4;
export const EVENT_LIMIT = 4;

const FEATURE_STATUS_KEY: Record<string, MessageKey> = {
  planned: "capsule.workspace.featStatus.planned",
  in_progress: "capsule.workspace.featStatus.in_progress",
  review: "capsule.workspace.featStatus.review",
  completed: "capsule.workspace.featStatus.completed",
  blocked: "capsule.workspace.featStatus.blocked",
  paused: "capsule.workspace.featStatus.paused",
};

const GOAL_STATUS_KEY: Record<string, MessageKey> = {
  active: "capsule.workspace.goalStatus.active",
  achieved: "capsule.workspace.goalStatus.achieved",
  dropped: "capsule.workspace.goalStatus.dropped",
};

const DELIVERABLE_STATUS_KEY: Record<string, MessageKey> = {
  planned: "capsule.workspace.delivStatus.planned",
  produced: "capsule.workspace.delivStatus.produced",
  accepted: "capsule.workspace.delivStatus.accepted",
  rejected: "capsule.workspace.delivStatus.rejected",
};

const LEVEL_KEY: Record<string, MessageKey> = {
  expert: "capsule.workspace.level.expert",
  proficient: "capsule.workspace.level.proficient",
  basic: "capsule.workspace.level.basic",
  learning: "capsule.workspace.level.learning",
  none: "capsule.workspace.level.none",
};

function keyLabel(table: Record<string, MessageKey>, value: string, t: Translate): string {
  const key = table[value];
  return key ? t(key) : value;
}

function iconTone(status: string): string {
  // 共用一套状态色语义类（is-done / is-active / is-blocked…），未知状态走中性。
  if (status === "completed" || status === "achieved" || status === "accepted" || status === "done") {
    return "is-done";
  }
  if (status === "in_progress" || status === "active" || status === "doing" || status === "review") {
    return "is-active";
  }
  if (status === "blocked" || status === "paused" || status === "rejected") {
    return "is-blocked";
  }
  return "is-neutral";
}

export interface PlanProgressRow {
  id: string;
  name: string;
  done: number;
  total: number;
  /** 里程碑的目标日（MM-DD）；阶段没有就是 null。 */
  day: string | null;
}

/** 阶段 / 里程碑共用的进度列表：名称 + 功能完成度 + 细进度条。 */
export function PlanProgressSection({
  title,
  rows,
  limit,
  moreText,
  t,
}: {
  title: string;
  rows: readonly PlanProgressRow[];
  limit: number;
  moreText: (rest: number) => string;
  t: Translate;
}) {
  if (rows.length === 0) return null;
  const visible = rows.slice(0, limit);
  const rest = rows.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={title}>
      <div className="cap-ws-section-head">
        <span>{title}</span>
        <span className="cap-ws-section-count">{rows.length}</span>
      </div>
      {visible.map((row) => {
        const done = Math.min(Math.max(row.done, 0), row.total);
        const pct = row.total > 0 ? Math.round((done / row.total) * 100) : 0;
        return (
          <div className="cap-ws-phase" key={row.id}>
            <div className="cap-ws-phase-head">
              <span className="cap-ws-phase-name" title={row.name}>
                {row.name}
              </span>
              <span className="cap-ws-phase-meta">
                {row.day ? `${row.day} · ` : ""}
                {t("capsule.workspace.phaseMeta", { done, total: row.total })}
              </span>
            </div>
            <div className="cap-ws-track is-thin" aria-hidden="true">
              <i style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
      {rest > 0 ? <p className="cap-ws-more">{moreText(rest)}</p> : null}
    </section>
  );
}

/** 结构化目标：标题 + 状态 + 有数值目标的进度。 */
export function GoalsSection({ goals, t }: { goals: readonly ProjectHubGoal[]; t: Translate }) {
  if (goals.length === 0) return null;
  const visible = goals.slice(0, GOAL_LIMIT);
  const rest = goals.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.goalsTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.goalsTitle")}</span>
        <span className="cap-ws-section-count">{goals.length}</span>
      </div>
      <div className="cap-ws-list">
        {visible.map((goal) => (
          <div className={`cap-card cap-ws-itemrow${goal.status === "dropped" ? " is-done" : ""}`} key={goal.id}>
            <span className={`cap-ws-state ${iconTone(goal.status)}`}>
              {keyLabel(GOAL_STATUS_KEY, goal.status, t)}
            </span>
            <span className="cap-ws-item-title" title={goal.title}>
              {goal.title}
            </span>
            {goal.targetValue !== null && goal.targetValue !== undefined ? (
              <span className="cap-ws-row-meta">
                {`${goal.currentValue ?? 0} / ${goal.targetValue}${goal.unit ? ` ${goal.unit}` : ""}`}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.goalsMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}

/** 功能清单：状态 + 标题 + 优先级（P0/P1 更醒目）。 */
export function FeaturesSection({
  features,
  t,
}: {
  features: readonly ProjectHubFeature[];
  t: Translate;
}) {
  if (features.length === 0) return null;
  const visible = features.slice(0, FEATURE_LIMIT);
  const rest = features.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.featuresTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.featuresTitle")}</span>
        <span className="cap-ws-section-count">{features.length}</span>
      </div>
      <div className="cap-ws-list">
        {visible.map((feature) => (
          <div
            className={`cap-card cap-ws-itemrow${feature.status === "completed" ? " is-done" : ""}`}
            key={feature.id}
          >
            <span className={`cap-ws-state ${iconTone(feature.status)}`}>
              {keyLabel(FEATURE_STATUS_KEY, feature.status, t)}
            </span>
            <span className="cap-ws-item-title" title={feature.title}>
              {feature.title}
            </span>
            {feature.priority ? (
              <span className={`cap-ws-pri${feature.priority === "P0" ? " is-p0" : ""}`}>
                {feature.priority}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.featuresMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}

/** 能力缺口：只列评估低于目标的能力（与后端 `capability_gap_count` 同口径）。 */
export function GapsSection({
  gaps,
  t,
}: {
  gaps: readonly ProjectHubCapability[];
  t: Translate;
}) {
  if (gaps.length === 0) return null;
  const visible = gaps.slice(0, GAP_LIMIT);
  const rest = gaps.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.gapsTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.gapsTitle")}</span>
        <span className="cap-ws-section-count">{gaps.length}</span>
      </div>
      <div className="cap-ws-list">
        {visible.map((cap) => (
          <div className="cap-card cap-ws-itemrow" key={cap.id}>
            <span className="cap-ws-item-title" title={cap.name}>
              {cap.name}
            </span>
            <span className="cap-ws-row-meta">
              {t("capsule.workspace.gapMeta", {
                current: keyLabel(LEVEL_KEY, cap.assessmentLevel ?? "", t),
                target: keyLabel(LEVEL_KEY, cap.targetLevel, t),
              })}
            </span>
          </div>
        ))}
      </div>
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.gapsMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}

/** 非待验收交付物（计划中 / 已验收 / 已驳回）：待验收的在上面的验收区。 */
export function DeliverablesSection({
  items,
  t,
}: {
  items: readonly ProjectHubDeliverable[];
  t: Translate;
}) {
  if (items.length === 0) return null;
  const visible = items.slice(0, DELIVERABLE_LIMIT);
  const rest = items.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.deliverablesTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.deliverablesTitle")}</span>
        <span className="cap-ws-section-count">{items.length}</span>
      </div>
      <div className="cap-ws-list">
        {visible.map((item) => {
          const day = formatShortDay(item.acceptedAt ?? item.submittedAt ?? item.producedAt);
          return (
            <div
              className={`cap-card cap-ws-itemrow${item.status === "accepted" ? " is-done" : ""}`}
              key={item.id}
            >
              <span className={`cap-ws-state ${iconTone(item.status)}`}>
                {keyLabel(DELIVERABLE_STATUS_KEY, item.status, t)}
              </span>
              <span className="cap-ws-item-title" title={item.title}>
                {item.title}
              </span>
              {day ? <span className="cap-ws-row-meta">{day}</span> : null}
            </div>
          );
        })}
      </div>
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.deliverablesMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}

/** 最近动态：最近几条项目事件（后端已按时间倒序）。 */
export function EventsSection({
  events,
  t,
}: {
  events: readonly ProjectHubEvent[];
  t: Translate;
}) {
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.eventsTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.eventsTitle")}</span>
      </div>
      {events.length === 0 ? (
        <p className="cap-ws-empty-line">{t("capsule.workspace.eventsEmpty")}</p>
      ) : (
        events.map((event) => (
          <div className="cap-ws-event" key={event.id}>
            <span className="cap-ws-event-dot" aria-hidden="true" />
            <span className="cap-ws-event-text" title={event.summary}>
              {event.summary}
            </span>
            <span className="cap-ws-event-day">{formatShortDay(event.createdAt)}</span>
          </div>
        ))
      )}
    </section>
  );
}
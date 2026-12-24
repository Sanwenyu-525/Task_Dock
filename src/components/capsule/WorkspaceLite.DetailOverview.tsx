//! 工作空间面板 · 项目速览的「当前进展」区。
//!
//! 目标/说明、任务与事项进度、风险、任务清单（可就地完成/恢复）、事项清单
//! （可就地勾选完成/恢复；写操作由外层持有并重读快照）。
//! 全部字段来自 `project_hub_get_project` 快照与 `workspace_item_list` 真实行：
//! 核心分区（任务 / 事项 / 最近动态）固定显示，空时给一行空态与新建入口；
//! 扩展分区（待验收 / 阶段 / 里程碑 / 目标 / 功能 / 缺口 / 交付物）无数据整段不渲染，
//! 不写「0」进度条也不编占位数据。

import { TriangleAlert } from "lucide-react";
import type {
  ProjectHubProjectSummary,
  ProjectHubSnapshot,
  ProjectHubTask,
  WorkspaceItem,
  WorkspaceItemStatus,
} from "../../lib/contracts/models";
import type { MessageKey } from "../../i18n";
import { isOverdue, priorityLabel } from "../../lib/format";
import { MotionCheck } from "../ui";
import { SectionAddButton } from "./WorkspaceLite.DetailIssues";
import {
  formatShortDay,
  isPastDay,
  itemCounts,
  sortItemsForOverview,
  sortTasksForOverview,
  taskProgress,
  type ItemCounts,
  type Translate,
} from "./WorkspaceLite.shared";

/** 与后端 `workspace_item_list` 的 `status` 一一对应。 */
const ITEM_STATUS_KEY: Record<WorkspaceItemStatus, MessageKey> = {
  todo: "capsule.workspace.itemStatus.todo",
  doing: "capsule.workspace.itemStatus.doing",
  blocked: "capsule.workspace.itemStatus.blocked",
  done: "capsule.workspace.itemStatus.done",
  archived: "capsule.workspace.itemStatus.archived",
};

/** 速览里最多列几条：其余在「打开工作空间」后的完整面板看。 */
export const TASK_LIMIT = 6;
export const ITEM_LIMIT = 6;

/** 目标 / 说明 / 目标日：三者都没有就返回 null（不占空卡片）。 */
export function AboutCard({ summary, t }: { summary: ProjectHubProjectSummary; t: Translate }) {
  const goal = (summary.goal ?? "").trim();
  const description = (summary.description ?? "").trim();
  const target = summary.targetDate ? summary.targetDate.slice(0, 10) : null;
  const overdue = target !== null && isPastDay(target);
  if (!goal && !description && !target) return null;
  return (
    <section className="cap-card cap-ws-about" aria-label={t("capsule.workspace.aboutTitle")}>
      {goal ? (
        <p className="cap-ws-goal" title={goal}>
          {goal}
        </p>
      ) : null}
      {description ? (
        <p className="cap-ws-desc" title={description}>
          {description}
        </p>
      ) : null}
      {target ? (
        <span className={`cap-pill cap-ws-target${overdue ? " tone-overdue" : ""}`}>
          {t("capsule.workspace.targetDate", { day: formatShortDay(target) })}
        </span>
      ) : null}
    </section>
  );
}

/** 进度卡：任务、事项两条进度 + 可点进完整面板的计数标签。 */
export function ProgressCard({
  summary,
  snapshot,
  itemsCount,
  pendingCount,
  t,
}: {
  summary: ProjectHubProjectSummary;
  snapshot: ProjectHubSnapshot;
  itemsCount: ItemCounts;
  pendingCount: number;
  t: Translate;
}) {
  const progress = taskProgress(summary);
  const hasItems = itemsCount.active > 0;
  const pills: { key: string; label: string; tone?: "pending" }[] = [];
  if (summary.phaseCount > 0) {
    pills.push({ key: "phases", label: t("capsule.workspace.pillPhases", { count: summary.phaseCount }) });
  }
  if (snapshot.features.length > 0) {
    pills.push({ key: "features", label: t("capsule.workspace.pillFeatures", { count: snapshot.features.length }) });
  }
  if (summary.capabilityCount > 0) {
    pills.push({
      key: "capabilities",
      label: t("capsule.workspace.pillCapabilities", { count: summary.capabilityCount }),
    });
  }
  if (summary.capabilityGapCount > 0) {
    pills.push({ key: "gaps", label: t("capsule.workspace.pillGaps", { count: summary.capabilityGapCount }) });
  }
  if (summary.deliverableCount > 0 && pendingCount === 0) {
    pills.push({
      key: "deliverables",
      label: t("capsule.workspace.pillDeliverables", { count: summary.deliverableCount }),
    });
  }
  if (pendingCount > 0) {
    pills.push({
      key: "pending",
      label: t("capsule.workspace.pillPending", { count: pendingCount }),
      tone: "pending",
    });
  }
  const itemParts = [
    itemsCount.doing > 0 ? `${t("capsule.workspace.itemStatus.doing")} ${itemsCount.doing}` : null,
    itemsCount.todo > 0 ? `${t("capsule.workspace.itemStatus.todo")} ${itemsCount.todo}` : null,
    itemsCount.blocked > 0 ? `${t("capsule.workspace.itemStatus.blocked")} ${itemsCount.blocked}` : null,
    itemsCount.done > 0 ? `${t("capsule.workspace.itemStatus.done")} ${itemsCount.done}` : null,
  ].filter((part): part is string => part !== null);

  return (
    <section className="cap-card cap-ws-card" aria-label={t("capsule.workspace.progressTitle")}>
      {progress ? (
        <div className="cap-ws-meter">
          <span className="cap-ws-meter-label">{t("capsule.workspace.meterTasks")}</span>
          <div
            className="cap-ws-track"
            role="progressbar"
            aria-label={t("capsule.workspace.taskProgressAria")}
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
          >
            <i style={{ width: `${progress.pct}%` }} />
          </div>
          <strong className="cap-ws-meter-value">
            {t("capsule.workspace.progressValue", { done: progress.done, total: progress.total })}
          </strong>
        </div>
      ) : null}
      {hasItems ? (
        <div className="cap-ws-meter">
          <span className="cap-ws-meter-label">{t("capsule.workspace.meterItems")}</span>
          <div
            className="cap-ws-track"
            role="progressbar"
            aria-label={t("capsule.workspace.itemProgressAria")}
            aria-valuemin={0}
            aria-valuemax={itemsCount.active}
            aria-valuenow={itemsCount.done}
          >
            <i style={{ width: `${itemsCount.pct ?? 0}%` }} />
          </div>
          <strong className="cap-ws-meter-value">
            {t("capsule.workspace.progressValue", { done: itemsCount.done, total: itemsCount.active })}
          </strong>
        </div>
      ) : null}
      {hasItems && itemParts.length > 0 ? (
        <p className="cap-ws-meter-sub">{itemParts.join(" · ")}</p>
      ) : null}
      {!progress && !hasItems ? <p className="cap-ws-empty">{t("capsule.workspace.noWork")}</p> : null}
      {pills.length > 0 ? (
        <div className="cap-ws-pills">
          {pills.map((pill) => (
            <span key={pill.key} className={`cap-tag${pill.tone === "pending" ? " is-pending" : ""}`}>
              {pill.label}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** 风险：后端 `snapshot.risks` 派生结果，只列不解释。 */
export function RisksSection({ risks, t }: { risks: string[]; t: Translate }) {
  if (risks.length === 0) return null;
  return (
    <section className="cap-ws-risks" aria-label={t("capsule.workspace.risksTitle")}>
      {risks.map((risk, index) => (
        <p className="cap-ws-risk" key={`${index}-${risk}`}>
          <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" />
          <span>{risk}</span>
        </p>
      ))}
    </section>
  );
}

/** 任务清单：未完成在前，可就地勾选完成 / 恢复为待办。 */
export function TasksSection({
  tasks,
  busyId,
  onToggle,
  onAdd,
  t,
}: {
  tasks: readonly ProjectHubTask[];
  busyId: string | null;
  onToggle: (task: ProjectHubTask) => void;
  /** 给了就在分区头显示「新建」（打开速录卡并预选任务）。 */
  onAdd?: () => void;
  t: Translate;
}) {
  const ordered = sortTasksForOverview(tasks);
  const visible = ordered.slice(0, TASK_LIMIT);
  const rest = ordered.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.tasksTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.tasksTitle")}</span>
        <span className="cap-ws-head-right">
          <span className="cap-ws-section-count">{tasks.length}</span>
          {onAdd ? (
            <SectionAddButton
              label={t("capsule.workspace.addNew")}
              ariaLabel={t("capsule.workspace.taskAddAria")}
              onClick={onAdd}
            />
          ) : null}
        </span>
      </div>
      {tasks.length === 0 ? (
        <p className="cap-ws-empty-line">{t("capsule.workspace.tasksEmpty")}</p>
      ) : (
      <div className="cap-ws-list">
        {visible.map((task) => {
          const done = task.status === "completed";
          const due = formatShortDay(task.dueAt);
          const overdue = !done && isOverdue(task.dueAt);
          return (
            <div className={`cap-card cap-ws-task${done ? " is-done" : ""}`} key={task.id}>
              <MotionCheck
                variant="jelly"
                markMotion="draw"
                checked={done}
                onChange={() => onToggle(task)}
                busy={busyId === task.id}
                ariaLabel={
                  done
                    ? t("capsule.workspace.taskReopenAria", { title: task.title })
                    : t("capsule.workspace.taskCompleteAria", { title: task.title })
                }
              />
              <span
                className={`cap-ws-task-title${done ? " is-done" : ""}`}
                title={task.title}
              >
                {task.title}
              </span>
              {!done && task.priority <= 1 ? (
                <span className={`cap-ws-pri${task.priority === 0 ? " is-p0" : ""}`}>
                  {priorityLabel(task.priority)}
                </span>
              ) : null}
              {due ? (
                <span className={`cap-ws-task-due${overdue ? " is-overdue" : ""}`}>
                  {t("capsule.workspace.taskDue", { day: due })}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      )}
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.taskMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}

/** 事项清单：受阻 → 进行中 → 待办 → 已完成；可就地勾选完成 / 恢复为待办；归档事项不列。 */
export function ItemsSection({
  items,
  busyId,
  onToggle,
  onAdd,
  t,
}: {
  items: readonly WorkspaceItem[];
  /** 有写入在途时非 null：所有勾选框禁用，避免并发覆盖。 */
  busyId: string | null;
  onToggle: (item: WorkspaceItem) => void;
  /** 给了就在分区头显示「新建」（打开速录卡并预选事项）。 */
  onAdd?: () => void;
  t: Translate;
}) {
  const counts = itemCounts(items);
  const ordered = sortItemsForOverview(items).filter((item) => item.status !== "archived");
  const visible = ordered.slice(0, ITEM_LIMIT);
  const rest = ordered.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.itemsTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.itemsTitle")}</span>
        <span className="cap-ws-head-right">
          <span className="cap-ws-section-count">{counts.active}</span>
          {onAdd ? (
            <SectionAddButton
              label={t("capsule.workspace.addNew")}
              ariaLabel={t("capsule.workspace.itemAddAria")}
              onClick={onAdd}
            />
          ) : null}
        </span>
      </div>
      {visible.length === 0 ? (
        <p className="cap-ws-empty-line">{t("capsule.workspace.itemsEmpty")}</p>
      ) : (
      <div className="cap-ws-list">
        {visible.map((item) => {
          const done = item.status === "done";
          return (
            <div className={`cap-card cap-ws-itemrow${done ? " is-done" : ""}`} key={item.id}>
              <MotionCheck
                variant="jelly"
                markMotion="draw"
                checked={done}
                onChange={() => onToggle(item)}
                busy={busyId === item.id}
                ariaLabel={
                  done
                    ? t("capsule.workspace.itemReopenAria", { title: item.title })
                    : t("capsule.workspace.itemCompleteAria", { title: item.title })
                }
              />
              <span className={`cap-ws-state is-${item.status}`}>
                {t(ITEM_STATUS_KEY[item.status] ?? "capsule.workspace.itemStatus.todo")}
              </span>
              <span className="cap-ws-item-title" title={item.title}>
                {item.title}
              </span>
              {item.stage ? (
                <span className="cap-ws-stage" title={item.stage}>
                  {item.stage}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      )}
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.itemMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}
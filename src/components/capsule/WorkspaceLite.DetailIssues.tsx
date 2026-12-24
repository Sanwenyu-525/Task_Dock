//! 工作空间面板 · 项目速览的「需求与 Bug」区（展示 + 新建入口 + 开发项目行内操作）。
//!
//! 数据来自协作中心 `collab_issue_list`（按当前计划），只列未完成状态
//! （open / triaged / in_progress / resolved）：P0 → P3，同优先级最近更新在前。
//! 该区只要项目有当前计划就渲染（即使没有未完成项也保留「新建」入口，不是空占位）。
//! 新建动作交给外层速录卡；开发项目的行内操作由 `IssueRow` 按 lifecycle 投影的
//! 可用 actions 呈现（见 `WorkspaceLite.DetailIssueRow`）。

import { Plus } from "lucide-react";
import type { Issue } from "../../lib/collab";
import type { WorkItem } from "../../lib/developmentLifecycle";
import { IssueRow } from "./WorkspaceLite.DetailIssueRow";
import { activeIssuesSorted, type Translate } from "./WorkspaceLite.shared";

/** 速览里最多列几条：其余在完整面板的协作中心看。 */
export const ISSUE_LIMIT = 4;

export function SectionAddButton({
  label,
  ariaLabel,
  onClick,
}: {
  label: string;
  ariaLabel: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="cap-ws-add" aria-label={ariaLabel} onClick={onClick}>
      <Plus size={11} strokeWidth={2.3} aria-hidden="true" />
      {label}
    </button>
  );
}

export function IssuesSection({
  issues,
  error,
  workspaceProjectId,
  planId,
  workItems,
  onRetry,
  onAdd,
  onIssueDone,
  onIssueActionStart,
  t,
}: {
  /** null = 项目没有当前计划（不渲染）；数组（可为空）= 已读取。 */
  issues: readonly Issue[] | null;
  error: string | null;
  workspaceProjectId: string;
  planId: string;
  /** 开发项目的 lifecycle 投影（按 issue id 索引）；非开发项目或读取失败时为 null。 */
  workItems: ReadonlyMap<string, WorkItem> | null;
  onRetry: () => void;
  onAdd: () => void;
  /** 行内操作成功：外层提示并重读数据。 */
  onIssueDone: (message: string) => void;
  /** 开始新动作前清掉旧提示，避免 sticky 提示条挡住行内编辑区。 */
  onIssueActionStart: () => void;
  t: Translate;
}) {
  if (issues === null && error === null) return null;
  const active = issues ? activeIssuesSorted(issues) : [];
  const visible = active.slice(0, ISSUE_LIMIT);
  const rest = active.length - visible.length;
  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.issuesTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.issuesTitle")}</span>
        <span className="cap-ws-head-right">
          <span className="cap-ws-section-count">{active.length}</span>
          <SectionAddButton
            label={t("capsule.workspace.addNew")}
            ariaLabel={t("capsule.workspace.issueAddAria")}
            onClick={onAdd}
          />
        </span>
      </div>
      {error ? (
        <div className="cap-item cap-error-row" role="alert">
          <span className="cap-error-text">{t("capsule.workspace.issuesFailed")}</span>
          <button
            type="button"
            className="cap-mini"
            aria-label={t("capsule.workspace.retry")}
            onClick={onRetry}
          >
            {t("capsule.workspace.retry")}
          </button>
        </div>
      ) : visible.length === 0 ? (
        <p className="cap-ws-empty-line">{t("capsule.workspace.issuesEmpty")}</p>
      ) : (
        <div className="cap-ws-list">
          {visible.map((issue) => (
            <IssueRow
              key={issue.id}
              issue={issue}
              workItem={workItems?.get(issue.id)}
              workspaceProjectId={workspaceProjectId}
              planId={planId}
              onDone={onIssueDone}
              onActionStart={onIssueActionStart}
              onReload={onRetry}
              t={t}
            />
          ))}
        </div>
      )}
      {rest > 0 ? (
        <p className="cap-ws-more">{t("capsule.workspace.issuesMore", { count: rest })}</p>
      ) : null}
    </section>
  );
}
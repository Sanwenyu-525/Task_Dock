//! 工作空间面板 · 项目速览（胶囊内的二级视图）。
//!
//! 列表页只回答「我有哪些项目」；这一层回答「这个项目是什么、现在怎么样、要我做什么」：
//! - 目标/说明与目标日（`project.goal / description / targetDate`）；
//! - 任务与事项两条进度（快照计数 + `workspace_item_list` 真实行）；
//! - 风险、需求与 Bug（协作中心 `collab_issue_list` 未完成项）、待我验收的交付物、
//!   任务清单（可就地完成 / 恢复）、事项清单、阶段 / 里程碑 / 目标 / 功能 /
//!   能力缺口 / 交付物汇总、最近动态。
//! 每段只在对应数据非空时出现（缺数据不写 0、不编占位）；全部来自真实 IPC，
//! 不推算百分比、不编阶段名。
//!
//! 写操作四类，全部走既有权威命令并在成功后重读快照（不就地猜新状态）：
//! - 交付物验收：`project_hub_deliverable_transition`（见 `DetailAccept`）；
//! - 任务完成 / 恢复：`useTasksStore.toggle`（与任务面板同一写入路径，失败如实回报）；
//! - 事项完成 / 恢复：`workspace_item_save`（整行保存并带 expectedRevision）；
//! - 开发项目需求 / Bug 行内主操作：`development_lifecycle_write_issue`（见 `DetailIssueRow`，
//!   可用动作取 `development_lifecycle_items` 投影的 actions，不在前端猜状态机）；
//! - 新建（速录卡 `DetailCompose`）：需求 / Bug 开发项目走 lifecycle 查重预览 →
//!   确认创建、其他计划直接 `collab_issue_create`；任务 `createTask` → `workspace_task_link_add`；
//!   事项走 `workspace_item_save`。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  FolderKanban,
  Plus,
  RefreshCw,
} from "lucide-react";
import { openProjectWorkspaceWindow, projectHubGetProject, workspaceItemList } from "../../lib/bridge";
import { collabIssueList, type Issue } from "../../lib/collab";
import type { WorkItem } from "../../lib/developmentLifecycle";
import type {
  ProjectHubProjectSummary,
  ProjectHubSnapshot,
  WorkspaceItem,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { EmptyState, PanelHead } from "./PanelKit";
import { MotionBackButton } from "../ui";
import { fetchDevWorkItems } from "./WorkspaceLite.lifecycle";
import { useRowWrites } from "./WorkspaceLite.useRowWrites";
import {
  capabilityGaps,
  formatDay,
  formatShortDay,
  itemCounts,
} from "./WorkspaceLite.shared";
import WorkspaceAcceptSection from "./WorkspaceLite.DetailAccept";
import WorkspaceCompose, { type ComposeTab } from "./WorkspaceLite.DetailCompose";
import { IssuesSection } from "./WorkspaceLite.DetailIssues";
import {
  AboutCard,
  ItemsSection,
  ProgressCard,
  RisksSection,
  TasksSection,
} from "./WorkspaceLite.DetailOverview";
import {
  DeliverablesSection,
  EVENT_LIMIT,
  EventsSection,
  FeaturesSection,
  GapsSection,
  GoalsSection,
  PHASE_LIMIT,
  PlanProgressSection,
  type PlanProgressRow,
} from "./WorkspaceLite.DetailPlan";

/** 把快照里的阶段 / 里程碑统一成进度行（`PlanProgressSection` 共用）。 */
function phaseRowOf(phase: ProjectHubSnapshot["phases"][number]): PlanProgressRow {
  return {
    id: phase.id,
    name: phase.name,
    done: phase.completedFeatureCount,
    total: phase.featureCount,
    day: null,
  };
}

function milestoneRowOf(milestone: ProjectHubSnapshot["milestones"][number]): PlanProgressRow {
  return {
    id: milestone.id,
    name: milestone.name,
    done: milestone.completedFeatureCount,
    total: milestone.featureCount,
    day: formatShortDay(milestone.targetDate) || null,
  };
}

export default function WorkspaceDetail({
  project,
  onBack,
  leaving = false,
}: {
  project: ProjectHubProjectSummary;
  onBack: () => void;
  /** 返回过渡中：返回箭头先播离场动画。 */
  leaving?: boolean;
}) {
  const { t } = useLocale();
  const [snapshot, setSnapshot] = useState<ProjectHubSnapshot | null>(null);
  const [items, setItems] = useState<WorkspaceItem[] | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [issuesError, setIssuesError] = useState<string | null>(null);
  /** 开发项目：lifecycle 投影按 collab issue id 索引（行内操作按钮依据它的 actions）。 */
  const [workItems, setWorkItems] = useState<Map<string, WorkItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [composing, setComposing] = useState<ComposeTab | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const seq = useRef(0);

  // 切换项目：上一个项目的快照 / 事项 / 需求 / 速录卡 / 提示不能短暂残留
  useEffect(() => {
    setSnapshot(null);
    setItems(null);
    setItemsError(null);
    setIssues(null);
    setIssuesError(null);
    setWorkItems(null);
    setComposing(null);
    setNotice(null);
  }, [project.id]);

  // 提示条自动收起：新提示会重置计时，避免旧提示常驻挡住内容
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current === notice ? null : current));
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // 打开速录卡时回到顶部：它固定排在速览最前面，滚在下面就看不见
  useEffect(() => {
    if (composing !== null && detailRef.current) detailRef.current.scrollTop = 0;
  }, [composing]);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    const my = ++seq.current;
    if (!silent) setLoading(true);
    setError(null);
    const [snapRes, itemsRes] = await Promise.allSettled([
      projectHubGetProject(project.id),
      workspaceItemList(project.id),
    ]);
    if (seq.current !== my) return;
    let planId: string | null = null;
    if (snapRes.status === "fulfilled") {
      setSnapshot(snapRes.value);
      planId = snapRes.value.planId;
    } else {
      // 已有快照时保留内容，由顶部过期条提示（与列表页同一口径）
      setError(errorMessage(snapRes.reason));
    }
    if (itemsRes.status === "fulfilled") {
      const value = itemsRes.value;
      setItems(value && Array.isArray(value.items) ? value.items : []);
      setItemsError(null);
    } else {
      setItemsError(errorMessage(itemsRes.reason));
    }
    // 需求 / Bug 挂在当前计划上：没有计划就没有协作中心项目，不请求也不渲染该区
    if (planId) {
      try {
        const page = await collabIssueList(planId, { page: 1, pageSize: 100 });
        if (seq.current !== my) return;
        const issueItems = page && Array.isArray(page.items) ? page.items : [];
        setIssues(issueItems);
        setIssuesError(null);
        if (project.kind === "development" && issueItems.length > 0) {
          try {
            const map = await fetchDevWorkItems(project.id, planId, issueItems);
            if (seq.current !== my) return;
            setWorkItems(map);
          } catch {
            if (seq.current !== my) return;
            // 操作项读取失败：需求列表照常展示，只是不提供行内操作
            setWorkItems(new Map());
          }
        } else {
          setWorkItems(null);
        }
      } catch (e) {
        if (seq.current !== my) return;
        setIssuesError(errorMessage(e));
        setWorkItems(null);
      }
    } else {
      setIssues(null);
      setIssuesError(null);
      setWorkItems(null);
    }
    if (seq.current !== my) return;
    if (!silent) setLoading(false);
  }, [project.id]);

  useEffect(() => {
    void load();
    return () => {
      // 卸载后丢弃在途响应：切换项目时不能把上一个项目的快照写进来
      seq.current += 1;
    };
  }, [load]);

  const { taskBusyId, itemBusyId, toggleTaskRow, toggleItemRow } = useRowWrites({ scopeKey: project.id, load, setNotice, t });

  const openWindow = async () => {
    if (opening) return;
    setOpening(true);
    setNotice(null);
    try {
      const res = await openProjectWorkspaceWindow({ projectId: project.id });
      if (!res?.opened) setNotice(t("capsule.workspace.openFailed"));
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setOpening(false);
    }
  };

  const summary = snapshot?.project ?? project;
  const tasks = snapshot?.tasks ?? [];
  const itemsList = items ?? [];
  const counts = useMemo(() => itemCounts(itemsList), [itemsList]);
  const pending = useMemo(() => {
    const list = (snapshot?.deliverables ?? []).filter((d) => d.status === "produced");
    return [...list].sort((a, b) =>
      (b.submittedAt ?? b.producedAt ?? "").localeCompare(a.submittedAt ?? a.producedAt ?? ""),
    );
  }, [snapshot]);
  const otherDeliverables = useMemo(
    () => (snapshot?.deliverables ?? []).filter((d) => d.status !== "produced"),
    [snapshot],
  );
  const phaseRows = useMemo(
    () =>
      [...(snapshot?.phases ?? [])]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(phaseRowOf),
    [snapshot],
  );
  const milestoneRows = useMemo(
    () =>
      [...(snapshot?.milestones ?? [])]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(milestoneRowOf),
    [snapshot],
  );
  const gaps = useMemo(() => capabilityGaps(snapshot?.capabilities ?? []), [snapshot]);
  const goals = snapshot?.goals ?? [];
  const features = snapshot?.features ?? [];
  const risks = snapshot?.risks ?? [];
  const events = useMemo(() => (snapshot?.events ?? []).slice(0, EVENT_LIMIT), [snapshot]);
  const pendingCount = pending.length;

  /**
   * 空项目：目标/说明、任务、事项、计划、交付物、能力、风险与非创建类动态全都没有。
   * 此时不叠三段空文案，改成一块居中的下一步提示，把用户送去完整面板补计划；
   * 只有「创建项目」这一条事件不算有内容。
   */
  const hasAbout =
    (summary.goal ?? "").trim() !== "" ||
    (summary.description ?? "").trim() !== "" ||
    Boolean(summary.targetDate);
  const hasTimelineEvents = (snapshot?.events ?? []).some((e) => e.kind !== "project_created");
  const isEmptyProject =
    snapshot !== null &&
    !hasAbout &&
    tasks.length === 0 &&
    itemsList.length === 0 &&
    phaseRows.length === 0 &&
    milestoneRows.length === 0 &&
    (snapshot.deliverables?.length ?? 0) === 0 &&
    goals.length === 0 &&
    features.length === 0 &&
    (snapshot.capabilities?.length ?? 0) === 0 &&
    risks.length === 0 &&
    (issues ?? []).length === 0 &&
    !hasTimelineEvents;

  const firstLoadError = error !== null && snapshot === null;
  const staleError = error !== null && snapshot !== null;
  const sub = `${summary.kind} · ${formatDay(summary.updatedAt)}`;

  return (
    <>
      <PanelHead
        title={summary.name}
        sub={
          <span className="cap-ws-sub" title={summary.description || undefined}>
            {sub}
          </span>
        }
        back={
          <MotionBackButton
            className="cap-iconbtn cap-head-back-btn cap-ws-back"
            ariaLabel={t("capsule.workspace.backToList")}
            tooltip={t("capsule.workspace.backToList")}
            tooltipPlacement="bottom"
            leaving={leaving}
            onClick={onBack}
          />
        }
        actions={
          <>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.workspace.composeAria")}
              data-tip={t("capsule.workspace.composeAria")}
              data-tip-placement="left"
              aria-expanded={composing !== null}
              disabled={snapshot === null}
              onClick={() =>
                setComposing(
                  composing !== null ? null : snapshot?.planId ? "requirement" : "item",
                )
              }
            >
              <Plus size={16} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cap-iconbtn"
              aria-label={t("capsule.workspace.refresh")}
              data-tip={t("capsule.workspace.refresh")}
              data-tip-placement="left"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </>
        }
      />

      <div className="cap-ws-body">
      <div className="cap-ws-detail" ref={detailRef}>
        {loading && snapshot === null && !firstLoadError ? (
          <p className="cap-ws-empty">{t("capsule.workspace.loading")}</p>
        ) : null}

        {firstLoadError ? (
          <EmptyState
            icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.workspace.detailFailed")}
            tone="error"
            actionLabel={t("capsule.workspace.retry")}
            onAction={() => void load()}
          />
        ) : null}

        {staleError ? (
          <div className="cap-item cap-error-row" role="alert">
            <span className="cap-error-text">{t("capsule.workspace.staleText")}</span>
            <button
              type="button"
              className="cap-mini"
              aria-label={t("capsule.workspace.retry")}
              disabled={loading}
              onClick={() => void load()}
            >
              {t("capsule.workspace.retry")}
            </button>
          </div>
        ) : null}

        {snapshot && composing ? (
          <WorkspaceCompose
            key={`${project.id}:${composing}`}
            project={summary}
            planId={snapshot.planId}
            initialTab={composing}
            onClose={() => setComposing(null)}
            onCreated={(message) => {
              setComposing(null);
              setNotice(message);
              void load();
            }}
            t={t}
          />
        ) : null}

        {snapshot ? (
          isEmptyProject ? (
            <EmptyState
              icon={<FolderKanban size={22} strokeWidth={1.6} aria-hidden="true" />}
              text={t("capsule.workspace.detailEmpty")}
              actionLabel={t("capsule.workspace.detailEmptyAction")}
              onAction={() => void openWindow()}
            />
          ) : (
            <>
              <AboutCard summary={summary} t={t} />
              <ProgressCard
                summary={summary}
                snapshot={snapshot}
                itemsCount={counts}
                pendingCount={pendingCount}
                t={t}
              />
              {itemsError ? (
                <div className="cap-item cap-error-row" role="alert">
                  <span className="cap-error-text">{t("capsule.workspace.itemsFailed")}</span>
                  <button
                    type="button"
                    className="cap-mini"
                    aria-label={t("capsule.workspace.retry")}
                    disabled={loading}
                    onClick={() => void load()}
                  >
                    {t("capsule.workspace.retry")}
                  </button>
                </div>
              ) : null}
              <RisksSection risks={risks} t={t} />
              <IssuesSection
                issues={issues}
                error={issuesError}
                workspaceProjectId={project.id}
                planId={snapshot.planId ?? ""}
                workItems={workItems}
                onRetry={() => void load()}
                onAdd={() => setComposing("requirement")}
                onIssueDone={(message) => {
                  setNotice(message);
                  void load();
                }}
                onIssueActionStart={() => setNotice(null)}
                t={t}
              />
              <WorkspaceAcceptSection
                projectId={project.id}
                pending={pending}
                onNotice={setNotice}
                onChanged={load}
                t={t}
              />
              <TasksSection
                tasks={tasks}
                busyId={taskBusyId}
                onToggle={(task) => void toggleTaskRow(task)}
                onAdd={() => setComposing("task")}
                t={t}
              />
              <ItemsSection
                items={itemsList}
                busyId={itemBusyId}
                onToggle={(item) => void toggleItemRow(item)}
                onAdd={() => setComposing("item")}
                t={t}
              />
              <PlanProgressSection
                title={t("capsule.workspace.phasesTitle")}
                rows={phaseRows}
                limit={PHASE_LIMIT}
                moreText={(count: number) => t("capsule.workspace.phaseMore", { count })}
                t={t}
              />
              <PlanProgressSection
                title={t("capsule.workspace.milestonesTitle")}
                rows={milestoneRows}
                limit={PHASE_LIMIT}
                moreText={(count: number) => t("capsule.workspace.milestoneMore", { count })}
                t={t}
              />
              <GoalsSection goals={goals} t={t} />
              <FeaturesSection features={features} t={t} />
              <GapsSection gaps={gaps} t={t} />
              <DeliverablesSection items={otherDeliverables} t={t} />
              <EventsSection events={events} t={t} />
            </>
          )
        ) : null}
      </div>

        {notice ? (
          <p className="cap-ws-toast" role="status" aria-live="polite">
            {notice}
          </p>
        ) : null}
      </div>

      <div className="cap-foot">
        <span className="cap-foot-note">
          <Check size={12} strokeWidth={1.9} aria-hidden="true" />
          {isEmptyProject
            ? t("capsule.workspace.detailFootEmpty")
            : t("capsule.workspace.detailFootNote")}
        </span>
        <button
          type="button"
          className="cap-link"
          disabled={opening}
          onClick={() => void openWindow()}
        >
          {opening ? t("capsule.workspace.opening") : t("capsule.workspace.openWindow")}
          <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
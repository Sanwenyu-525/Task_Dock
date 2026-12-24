//! 工作空间胶囊面板的纯展示辅助（项目列表与项目速览共用）。
//!
//! 只做「把返回的真实字段排版成一句话」，不推算进度、不补默认值：
//! 计数缺失就省略那一段，绝不用 0 冒充「已统计」。

import type {
  ProjectHubCapability,
  ProjectHubProjectSummary,
  ProjectHubTask,
  WorkspaceItem,
  WorkspaceItemStatus,
} from "../../lib/contracts/models";
import type { Issue } from "../../lib/collab";
import type { MessageKey } from "../../i18n";
import type { useLocale } from "../../hooks/useLocale";

export type Translate = ReturnType<typeof useLocale>["t"];

export function formatDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 年月日之后只留「MM-DD」，速览里的提交日期不需要年份。 */
export function formatShortDay(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface TaskProgress {
  done: number;
  total: number;
  /** 0–100 的整数；只在 total > 0 时存在。 */
  pct: number;
}

/** 任务进度：没有任务就没有进度条（返回 null），不画 0%。 */
export function taskProgress(project: ProjectHubProjectSummary): TaskProgress | null {
  const total = typeof project.taskCount === "number" ? project.taskCount : 0;
  if (total <= 0) return null;
  const rawDone = typeof project.completedTaskCount === "number" ? project.completedTaskCount : 0;
  const done = Math.min(Math.max(rawDone, 0), total);
  return { done, total, pct: Math.round((done / total) * 100) };
}

/** 只用返回的真实计数字段拼摘要：缺失/0 的段省略，不写假 0 或推算进度。 */
export function projectSummary(project: ProjectHubProjectSummary, t: Translate): string {
  const parts: string[] = [];
  if (typeof project.taskCount === "number" && project.taskCount > 0) {
    parts.push(
      t("capsule.workspace.taskSummary", {
        done: project.completedTaskCount ?? 0,
        total: project.taskCount,
      }),
    );
  }
  if (typeof project.phaseCount === "number" && project.phaseCount > 0) {
    parts.push(t("capsule.workspace.phaseSummary", { count: project.phaseCount }));
  }
  if (typeof project.capabilityGapCount === "number" && project.capabilityGapCount > 0) {
    parts.push(t("capsule.workspace.gapSummary", { count: project.capabilityGapCount }));
  }
  if (parts.length > 0) return parts.join(" · ");
  return t("capsule.workspace.projectMeta", {
    kind: project.kind,
    day: formatDay(project.updatedAt),
  });
}

// ── 项目速览：事项 / 任务 / 能力缺口的真实计数与排序 ─────────────────────

export interface ItemCounts {
  todo: number;
  doing: number;
  blocked: number;
  done: number;
  archived: number;
  /** 未归档总数（进度分母）；归档事项不计入。 */
  active: number;
  /** 0–100 整数；active=0 时 null（不画假 0%）。 */
  pct: number | null;
}

/** 事项计数：只数真实 `workspace_items` 的状态，不把归档算进分母。 */
export function itemCounts(items: readonly WorkspaceItem[]): ItemCounts {
  const counts: ItemCounts = {
    todo: 0,
    doing: 0,
    blocked: 0,
    done: 0,
    archived: 0,
    active: 0,
    pct: null,
  };
  for (const item of items) {
    if (item.status === "todo") counts.todo += 1;
    else if (item.status === "doing") counts.doing += 1;
    else if (item.status === "blocked") counts.blocked += 1;
    else if (item.status === "done") counts.done += 1;
    else if (item.status === "archived") counts.archived += 1;
  }
  counts.active = counts.todo + counts.doing + counts.blocked + counts.done;
  counts.pct = counts.active > 0 ? Math.round((counts.done / counts.active) * 100) : null;
  return counts;
}

const ITEM_STATUS_RANK: Record<WorkspaceItemStatus, number> = {
  blocked: 0,
  doing: 1,
  todo: 2,
  done: 3,
  archived: 4,
};

/** 速览里的事项顺序：受阻 → 进行中 → 待办 → 已完成 → 归档，同状态保持后端 sort_order。 */
export function sortItemsForOverview(items: readonly WorkspaceItem[]): WorkspaceItem[] {
  return [...items].sort((a, b) => {
    const rank = (ITEM_STATUS_RANK[a.status] ?? 9) - (ITEM_STATUS_RANK[b.status] ?? 9);
    if (rank !== 0) return rank;
    return a.sortOrder - b.sortOrder;
  });
}

/** 速览里的任务顺序：未完成在前，已完成在后；同状态保持快照顺序。 */
export function sortTasksForOverview(tasks: readonly ProjectHubTask[]): ProjectHubTask[] {
  return [...tasks].sort((a, b) => {
    const ad = a.status === "completed" ? 1 : 0;
    const bd = b.status === "completed" ? 1 : 0;
    return ad - bd;
  });
}

/** 能力等级序（与后端 `capability_gap_count` 同一口径；unknown 不入序）。 */
const CAPABILITY_LEVEL_RANK: Record<string, number> = {
  expert: 5,
  proficient: 4,
  basic: 3,
  learning: 2,
  none: 1,
};

/** 有缺口的能力：已评估且低于目标。未评估（null）不算缺口，原始数据也缺项时不编。 */
export function capabilityGaps(caps: readonly ProjectHubCapability[]): ProjectHubCapability[] {
  return caps.filter((cap) => {
    if (!cap.assessmentLevel) return false;
    const current = CAPABILITY_LEVEL_RANK[cap.assessmentLevel];
    const target = CAPABILITY_LEVEL_RANK[cap.targetLevel];
    return current !== undefined && target !== undefined && current < target;
  });
}

/** 本机日期的 `YYYY-MM-DD`（与纯日期字符串同一格式，便于按天比较）。 */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 目标日这类纯日期字段是否已过今天（当天不算过期）。 */
export function isPastDay(iso: string | null | undefined, now = new Date()): boolean {
  if (!iso) return false;
  const day = iso.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day < localDayKey(now);
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) && localDayKey(d) < localDayKey(now);
}

// ── 项目速览：需求 / Bug（协作中心 collab_issues）─────────────────────────

/** 未完成的 issue 状态：resolved 仍在等验证，算「未完成」。 */
export const ISSUE_ACTIVE_STATUSES: readonly string[] = ["open", "triaged", "in_progress", "resolved"];

const ISSUE_PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

/** 速览里的需求 / Bug 顺序：P0 → P3，同优先级按最近更新在前。 */
export function activeIssuesSorted(issues: readonly Issue[]): Issue[] {
  return issues
    .filter((issue) => ISSUE_ACTIVE_STATUSES.includes(issue.status))
    .sort((a, b) => {
      const rank = (ISSUE_PRIORITY_RANK[a.priority] ?? 9) - (ISSUE_PRIORITY_RANK[b.priority] ?? 9);
      if (rank !== 0) return rank;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

const ISSUE_KIND_KEY: Record<string, MessageKey> = {
  feature: "capsule.workspace.issueKind.feature",
  feature_request: "capsule.workspace.issueKind.feature_request",
  improvement: "capsule.workspace.issueKind.improvement",
  architecture: "capsule.workspace.issueKind.architecture",
  performance: "capsule.workspace.issueKind.performance",
  security: "capsule.workspace.issueKind.security",
  tech_debt: "capsule.workspace.issueKind.tech_debt",
  bug: "capsule.workspace.issueKind.bug",
  other: "capsule.workspace.issueKind.other",
};

const ISSUE_STATUS_KEY: Record<string, MessageKey> = {
  open: "capsule.workspace.issueStatus.open",
  triaged: "capsule.workspace.issueStatus.triaged",
  in_progress: "capsule.workspace.issueStatus.in_progress",
  resolved: "capsule.workspace.issueStatus.resolved",
  verified: "capsule.workspace.issueStatus.verified",
  closed: "capsule.workspace.issueStatus.closed",
  archived: "capsule.workspace.issueStatus.archived",
};

/** 需求 / Bug 的类型与状态文案：未知枚举原样显示，不猜。 */
export function issueKindLabel(kind: string, t: Translate): string {
  const key = ISSUE_KIND_KEY[kind];
  return key ? t(key) : kind;
}

export function issueStatusLabel(status: string, t: Translate): string {
  const key = ISSUE_STATUS_KEY[status];
  return key ? t(key) : status;
}

/** 需求 / Bug 状态徽标的色调（只做辅助，文字始终保留）。 */
export function issueStateTone(status: string): string {
  if (status === "resolved") return "is-done";
  if (status === "in_progress" || status === "triaged") return "is-active";
  return "";
}
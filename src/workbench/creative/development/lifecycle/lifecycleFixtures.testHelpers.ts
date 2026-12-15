import type { ReleaseCandidateBaseline } from "./releaseCandidateBaseline";
import type { EntityRef, LifecyclePage, WorkItem } from "../../../../lib/developmentLifecycle";
import type { LifecycleQuality, LifecycleRelease } from "../../../../lib/developmentLifecycleDelivery";

export const FIXTURE_TIME = "2026-12-05T12:00:00Z";
export function lifecycleItem(kind: EntityRef["kind"] = "issue", id = "issue-a", title = "文件预览优化"): WorkItem {
  return { ref: { workspaceProjectId: "root-a", kind, id, planningProjectId: "plan-a" },
    displayKind: kind === "issue" ? "requirement" : kind, title,
    nativeStatus: { namespace: kind, value: kind === "feature" ? "planned" : kind === "task" ? "pending" : "open", label: "待处理" },
    priority: { namespace: kind, raw: "P1", label: "P1" }, nativeRevision: kind === "task" ? FIXTURE_TIME : 3,
    dueAt: null, archived: false, actions: [], source: { domain: "fixture", observedAt: FIXTURE_TIME },
    assignee: null, updatedAt: FIXTURE_TIME, planningProjectTitle: "研发计划" };
}
export function lifecyclePage(items: WorkItem[] = [lifecycleItem()]): LifecyclePage {
  return { workspaceProjectId: "root-a", plans: [{ id: "plan-a", title: "研发计划", archived: false, active: true }],
    items, coverage: { state: "complete", loaded: items.length, total: items.length, truncated: false, observedAt: FIXTURE_TIME },
    counts: [], nextCursor: null, readOnly: false };
}
export function releaseCandidateFixture(items: WorkItem[] = []): ReleaseCandidateBaseline {
  return { state: "ready", items, total: items.length, partial: false, hasNextPage: false, incompleteSources: false, readOnly: false };
}

export function lifecycleQuality(): LifecycleQuality {
  return { featureId: "feature-a", title: "预览功能", revision: 4, criteria: "切换后保留选择", criteriaVersion: "criteria-1",
    scopeVersion: "scope-1", codeSnapshot: null, evidence: [{ kind: "acceptance", id: "record-a", title: "人工回归记录",
      subjectId: "feature-a", at: FIXTURE_TIME, detail: "验收步骤与结果", available: true }],
    unavailableSources: [], truncated: false, history: [], readOnly: false };
}
export function lifecycleRelease(): LifecycleRelease {
  return { id: "release-a", version: "0.6.0", targetDate: null, notes: "预览导航优化", knownIssues: "保留已知限制",
    revision: 7, status: "draft", events: [], retros: [], items: [{ kind: "feature", id: "feature-a", title: "预览功能",
      detail: "implemented_by · 保存时的功能信息", trace: [{ kind: "requirement", id: "issue-a", title: "来源需求快照", detail: "accepted · 原需求和人工验收依据" }] }] };
}

import type { Issue, IssueDetail } from "../../../../lib/collab";
import type { LifecycleDetail, WorkItem } from "../../../../lib/developmentLifecycle";
import type { LifecycleLink } from "../../../../lib/developmentLifecycleTrace";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycleFixtures.testHelpers";

export function planningRequirement(overrides: Partial<WorkItem> = {}): WorkItem {
  return { ...lifecycleItem(), title: "导出中文文件名", nativeStatus: { namespace: "issue", value: "triaged", label: "已分诊" },
    requirementTrace: { features: [], truncated: false }, ...overrides };
}

export function planningFeature(id = "feature-a", planId = "plan-a", overrides: Partial<WorkItem> = {}): WorkItem {
  return { ...lifecycleItem("feature", id, "中文文件导出"), ref: { workspaceProjectId: "root-a", kind: "feature", id,
    planningProjectId: planId }, planningProjectTitle: planId === "plan-a" ? "研发计划" : "下期研发计划", ...overrides };
}

export function planningDetail(overrides: Partial<LifecycleDetail> = {}): LifecycleDetail {
  return { item: planningRequirement(), description: "导出 CSV 时保留 UTF-8 中文文件名，并保持当前列顺序。",
    relations: [], relationsTruncated: false,
    triageContext: { impact: "所有中文文件导出", acceptance: "中文文件名可读，列顺序与界面一致" },
    triageHistory: { state: "ready", truncated: false, entries: [{ id: "triage-a", action: "triage", actor: "维护者甲",
      createdAt: FIXTURE_TIME, priority: "P1", impact: "所有中文文件导出", reason: "高频需求，已确认用户价值" }] },
    ...overrides };
}

export function planningIssue(overrides: Partial<Issue> = {}): IssueDetail {
  return { issue: { id: "issue-a", projectId: "plan-a", kind: "feature", title: "导出中文文件名",
    description: "导出 CSV 时保留 UTF-8 中文文件名，并保持当前列顺序。", impact: "所有中文文件导出",
    priority: "P1", status: "triaged", acceptance: "中文文件名可读，列顺序与界面一致", reproSteps: [],
    expectedResult: null, actualResult: null, environment: null, relatedFiles: [], resolution: "",
    assignee: "", dedupeKey: "", sourceAgent: "", sourceSession: "", source: "human", revision: 3,
    createdBy: "human", updatedBy: "human", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME, ...overrides },
  evidence: [], links: [], plans: [], evidenceCount: 0 };
}

export function planningLink(target = planningFeature()): LifecycleLink {
  return { id: "link-a", workspaceProjectId: "root-a", issue: planningRequirement().ref, target: target.ref,
    relation: "implemented_by", createdBy: "human", createdAt: FIXTURE_TIME };
}

//! 工作空间面板「需求与 Bug 区 + 新建速录卡」单测共用的数据夹具。
//! 只放数据与构造器，不放断言、不 mock 任何模块；字段与 `Issue` / `LifecycleIssuePreview` /
//! `IssueCreateResult` 契约一致。

/** `collab_issue_list` 的空分页回执。 */
export const EMPTY_PAGE = { items: [], total: 0, page: 1, pageSize: 100 };

export function makeIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: "iss-1",
    projectId: "plan-1",
    kind: "bug",
    title: "胶囊面板滚动位置丢失",
    description: "",
    impact: "",
    priority: "P1",
    status: "open",
    acceptance: "",
    reproSteps: [],
    expectedResult: null,
    actualResult: null,
    environment: null,
    relatedFiles: [],
    resolution: "",
    assignee: "",
    dedupeKey: "",
    sourceAgent: "",
    sourceSession: "",
    source: "",
    revision: 1,
    createdBy: "",
    updatedBy: "",
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-12T00:00:00Z",
    ...overrides,
  };
}

export function makePreview(overrides: Record<string, unknown> = {}) {
  return {
    workspaceProjectId: "p1",
    planningProjectId: "plan-1",
    inputDigest: "digest-in",
    candidateDigest: "digest-cand",
    previewToken: "tok-1",
    previewedAt: "2026-12-16T02:00:00Z",
    expiresAt: "2026-12-16T02:10:00Z",
    candidates: [],
    scope: {
      samePlanningProject: true,
      kind: "feature",
      includeArchived: false,
      total: 12,
      scanned: 12,
      scanLimit: 200,
      candidateLimit: 5,
      truncated: false,
    },
    ...overrides,
  };
}

export function makeCreateResult(overrides: Record<string, unknown> = {}) {
  return {
    issue: makeIssue({ projectId: "plan-1", kind: "feature", title: "胶囊支持速记" }),
    duplicateCandidates: [],
    idempotentReplay: false,
    ...overrides,
  };
}
import { vi } from "vitest";
import type { CreativeModuleProps } from "../types";
import type { NovelContinuityFinding, NovelContinuitySnapshot } from "./continuity";

export function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel" as const,
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
    ...overrides,
  };
}

export function finding(overrides: Partial<NovelContinuityFinding> = {}): NovelContinuityFinding {
  return {
    revision: 1,
    id: "f1",
    projectId: "p1",
    ruleId: "thread.resolved_without_actual",
    ruleVersion: 1,
    ruleTitle: "已回收线索缺少实际位置",
    source: "deterministic",
    severity: "high",
    confidence: 0.95,
    title: "线索「铜钥匙」已标记回收但没有实际位置",
    explanation: "Story Thread 状态为 resolved，但没有指向现存章节或场景的实际回收关联。",
    targetType: "thread",
    targetId: "t1",
    targetLabel: "铜钥匙",
    scopeChapterId: null,
    scopeSceneId: null,
    scopeChapterTitle: "",
    scopeSceneTitle: "",
    status: "new",
    fingerprint: "fp",
    firstSeenAt: "2026-11-27T12:00:00+08:00",
    lastSeenAt: "2026-11-27T12:00:00+08:00",
    statusReason: "规则检出",
    createdAt: "2026-11-27T12:00:00+08:00",
    updatedAt: "2026-11-27T12:00:00+08:00",
    evidence: [
      {
        id: "e1",
        projectId: "p1",
        findingId: "f1",
        refType: "thread",
        refId: "t1",
        role: "thread",
        label: "铜钥匙",
        excerpt: "",
        createdAt: "2026-11-27T12:00:00+08:00",
      },
    ],
    history: [
      {
        id: "h1",
        projectId: "p1",
        findingId: "f1",
        fromStatus: "",
        toStatus: "new",
        reason: "规则检出",
        changedAt: "2026-11-27T12:00:00+08:00",
      },
    ],
    ...overrides,
  };
}

export function snapshot(findings: NovelContinuityFinding[] = [], revision = 0): NovelContinuitySnapshot {
  return {
    revision,
    findings,
    runs: [],
    summary: {
      total: findings.length,
      newCount: findings.filter((item) => item.status === "new").length,
      accepted: findings.filter((item) => item.status === "accepted").length,
      dismissed: findings.filter((item) => item.status === "dismissed").length,
      fixed: findings.filter((item) => item.status === "fixed").length,
      stale: findings.filter((item) => item.status === "stale").length,
      high: findings.filter((item) => item.severity === "high").length,
      medium: findings.filter((item) => item.severity === "medium").length,
      low: findings.filter((item) => item.severity === "low").length,
      lastRunAt: findings.length ? "2026-11-27T12:00:00+08:00" : "",
      lastRunScope: findings.length ? "全书" : "",
    },
    rules: [
      {
        id: "thread.resolved_without_actual",
        version: 1,
        title: "已回收线索缺少实际位置",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "Story Thread 状态为 resolved，但没有有效的实际回收位置。",
      },
      {
        id: "thread.no_setup_position",
        version: 1,
        title: "线索没有设置位置",
        source: "heuristic",
        severity: "low",
        confidence: 0.4,
        description: "未回收线索没有任何有效 setup 关联。",
      },
    ],
  } as unknown as NovelContinuitySnapshot;
}

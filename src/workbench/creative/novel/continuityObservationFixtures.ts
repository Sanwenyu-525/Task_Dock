import { finding } from "./continuityCliFixtures";
import type { NovelContinuityObservation, NovelContinuityObservationPage, NovelContinuityObservationSummary } from "./continuity";

export const latestObservation: NovelContinuityObservationSummary = {
  id: "observation-2", runId: "run-2", sequence: 2, outcome: "matched", coverage: "structured_rules",
  repeatedAfterResolution: true, createdAt: "2026-12-08T12:00:00Z",
};

export function observation(overrides: Partial<NovelContinuityObservation> = {}): NovelContinuityObservation {
  const row = finding({ status: "fixed", statusReason: "以前已修复" });
  const { id, ruleId, ruleVersion, ruleTitle, source, severity, confidence, title, explanation,
    targetType, targetId, targetLabel, scopeChapterId, scopeSceneId, status, statusReason, fingerprint } = row;
  return {
    id: latestObservation.id, projectId: "p1", findingId: "f1", findingRevision: 4, runId: "run-2", baselineId: "baseline-2",
    sequence: 2, outcome: "matched", repeatedAfterResolution: true, findingAvailable: true, runAvailable: true,
    snapshot: { id, ruleId, ruleVersion, ruleTitle, source, severity, confidence, title, explanation,
      targetType, targetId, targetLabel, scopeChapterId, scopeSceneId, status, statusReason, fingerprint,
      evidence: [{ ...row.evidence[0], excerpt: "旧证据：人物仍在城外" }] },
    baseline: { version: 1, scopeKind: "chapter", scopeId: "ch-old", coverage: "structured_rules",
      rules: [{ id: ruleId, version: ruleVersion }], structureSha256: "structure-sha",
      chapters: [{ chapterId: "ch-old", available: true, revision: 7, contentSha256: "content-sha" }] },
    createdBy: "user", createdAt: latestObservation.createdAt, ...overrides,
  };
}

export function observationPage(items: NovelContinuityObservation[], overrides: Partial<NovelContinuityObservationPage> = {}): NovelContinuityObservationPage {
  return { items, limit: 20, offset: 0, total: items.length, hasMore: false, ...overrides };
}

import { invokeCommand } from "../../../lib/errors";
import type { GameTestRecord } from "./types";
import type { GameArtifactCheck } from "./artifactCheck";

export interface GameTestFact {
  artifactCheck?: GameArtifactCheck | null;
  factId: string;
  recordKind: "project_test" | "object_run";
  recordId: string;
  projectId: string;
  objectId?: string | null;
  caseId?: string | null;
  buildId?: string | null;
  title: string;
  scope: string;
  result: string;
  source: string;
  trust: "manual" | "imported" | "controlled" | "legacy_unverified";
  caseRevision?: number | null;
  designVersionId?: string | null;
  environment: string;
  evidenceStatus: string;
  executionRequestId?: string | null;
  executorId?: string | null;
  externalSource?: string | null;
  externalRecordId?: string | null;
  registeredBy?: string | null;
  registrationSource?: string | null;
  executedAt: string;
  itemId?: string | null;
  projectTest?: GameTestRecord | null;
}

export function gameTestFactList(input: { projectId: string; limit?: number; offset?: number }) {
  return invokeCommand<{ facts: GameTestFact[]; total: number }>("game_test_fact_list", input);
}

export const gameTestTrustLabel: Record<GameTestFact["trust"], string> = {
  manual: "登记结果",
  imported: "外部导入",
  controlled: "受控执行",
  legacy_unverified: "历史来源未核实",
};

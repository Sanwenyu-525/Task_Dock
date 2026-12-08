import { invokeCommand } from "../../../lib/errors";
import type { GameContentTestCase, GameContentTestRun, GameContentTestRunInput } from "./types";

export interface GameTestExecution {
  id: string;
  projectId: string;
  objectId: string;
  caseId: string;
  caseRevision: number;
  designVersionId: string;
  buildId: string;
  requestId: string;
  actor: string;
  expectedSha256: string;
  status: "requested" | "completed";
  requestedAt: string;
  receipt?: {
    executorId: string;
    environment: string;
    startedAt: string;
    completedAt: string;
    result: "passed" | "failed" | "blocked";
    reason: string;
    actualSha256?: string | null;
    artifactSize?: number | null;
    runId: string;
  } | null;
}

export const listTestExecutions = (projectId: string, objectId: string) =>
  invokeCommand<GameTestExecution[]>("game_test_execution_list", { projectId, objectId });

export const createTestExecution = (input: {
  projectId: string; objectId: string; caseId: string; expectedCaseRevision: number;
  buildId: string; requestId: string; expectedSha256: string;
}) => invokeCommand<GameTestExecution>("game_test_execution_request", { input });

export const runTestExecution = (projectId: string, requestId: string) =>
  invokeCommand<GameTestExecution>("game_test_execution_run", { projectId, requestId });

export const setTestCaseAutomation = (input: {
  projectId: string; objectId: string; caseId: string; expectedRevision: number;
  automationKind: "manual" | "artifact_sha256";
}) => invokeCommand<GameContentTestCase>("game_test_case_automation_set", { input });

export const importObjectTestRun = (run: GameContentTestRunInput, externalSource: string, externalRecordId: string) =>
  invokeCommand<GameContentTestRun>("game_test_run_import", { input: { run, externalSource, externalRecordId } });

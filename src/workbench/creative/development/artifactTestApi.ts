import { creativeInvoke } from "../ipc";

export interface ArtifactTestTarget {
  workspaceProjectId: string;
  devProjectId: string;
  buildId: string;
  ledgerDigest: string;
  artifactName: string;
}

export interface ArtifactTestSelection {
  target: ArtifactTestTarget;
  sourceName: string;
}

export interface ConfirmArtifactTest {
  selection: ArtifactTestSelection;
  operationId: string;
  previewToken: string;
  acknowledgeOperatorBinding: true;
}

export interface ArtifactTestCurrent {
  commit: string;
  artifact: { name: string; bytes: number; sha256: string };
}

export interface ArtifactTestReport {
  sourceName: string;
  reportFile: string;
  command: string;
  exitCode: number;
  channel: string;
  observedAt: string;
  manifestSha256: string;
  reportSha256: string;
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  verdict: "pass" | "fail" | "incomplete";
  assertions: Array<{ name: string; status: "passed" | "failed" | "skipped" }>;
}

export interface ArtifactTestSnapshot {
  target: ArtifactTestTarget;
  current: ArtifactTestCurrent;
  report: ArtifactTestReport;
}

export interface ArtifactTestRun {
  operationId: string;
  receivedAt: string;
  targetBinding: "operator_declared";
  provenance: "operator_imported_report";
  snapshot: ArtifactTestSnapshot;
}

export interface ArtifactTestPage {
  target: ArtifactTestTarget;
  readOnly: boolean;
  current: ArtifactTestCurrent | null;
  unavailableReason: string | null;
  sources: string[];
  sourcesTruncated: boolean;
  sourcesError: string | null;
  history: ArtifactTestRun[];
  historyTruncated: boolean;
  failureBugCounts?: { runId: string; assertionName: string; count: number }[];
}

export interface ArtifactTestPreview {
  snapshot: ArtifactTestSnapshot;
  previewToken: string;
  expiresAt: string;
}

export const readArtifactTests = (target: ArtifactTestTarget) =>
  creativeInvoke<ArtifactTestPage>("development_artifact_tests", { target });
export const previewArtifactTest = (selection: ArtifactTestSelection) =>
  creativeInvoke<ArtifactTestPreview>("development_artifact_test_preview", { selection });
export const confirmArtifactTest = (request: ConfirmArtifactTest) =>
  creativeInvoke<ArtifactTestRun>("development_artifact_test_confirm", { request });

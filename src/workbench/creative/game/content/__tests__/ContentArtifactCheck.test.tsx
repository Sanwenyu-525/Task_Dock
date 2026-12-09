/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api, baseProps } from "./fixtures";
import GameContentDialog from "../../GameContentDialog";
import ContentAcceptanceCases from "../ContentAcceptanceCases";
import { artifactStatusLabels, type GameArtifactCheck, type GameArtifactStatus } from "../../artifactCheck";
import type { GameAcceptanceGateCase, GameContentTestCase, GameContentTestRun } from "../../types";

const checks = vi.hoisted(() => ({ recheckGameArtifact: vi.fn() }));
vi.mock("../../artifactCheck", async (load) => ({ ...(await load<typeof import("../../artifactCheck")>()), recheckGameArtifact: checks.recheckGameArtifact }));
const original = "a".repeat(64);
const changed = "b".repeat(64);
const initial: GameArtifactCheck = { id: "check-original", status: "available", reason: "内容与原回执一致", checkedAt: "2026-12-08T08:00:00Z",
  source: "content_sha256", originalSha256: original, currentSha256: original, artifactPath: "D:\\project\\build.zip", executorId: "taskdock.artifact_sha256.v1" };
const testCase: GameContentTestCase = { id: "case", projectId: "p1", objectId: "o1", title: "产物校验", status: "active", revision: 1,
  designVersionId: "version", designVersionNo: 1, designVersionStatus: "approved", precondition: "", steps: "核验产物", expected: "摘要一致",
  mandatory: true, platform: "Windows", note: "", createdAt: "", updatedAt: "", automationKind: "artifact_sha256" };
function run(artifactCheck: GameArtifactCheck): GameContentTestRun {
  return { id: "run", projectId: "p1", objectId: "o1", caseId: "case", caseTitle: "产物校验", caseRevision: 1, caseMandatory: true,
    designVersionId: "version", designVersionNo: 1, designVersionStatus: "approved", buildId: "build", buildExists: true, buildTarget: "Windows",
    buildStatus: "success", result: "passed", actualResult: "初次执行回执通过", evidenceAssetId: null, evidenceAssetName: null,
    evidenceAssetPath: null, evidenceAssetStatus: null, evidenceTimecode: "", source: "automated", trust: "controlled", executorId: initial.executorId,
    executedBy: initial.executorId, executedAt: "2026-12-08T07:00:00Z", environment: "Windows", itemId: null, itemTitle: null,
    itemStatus: null, itemExists: false, note: "历史回执保持不变", createdAt: "", artifactCheck };
}
beforeEach(() => {
  api.gameContentTestCaseList.mockResolvedValue({ cases: [testCase], total: 1 });
  api.gameContentTestRunList.mockResolvedValue({ runs: [run(initial)], total: 1 });
});

it("从对象运行历史复核后重读质量与同页验收，原运行仍显示历史通过", async () => {
  let stored = initial;
  api.gameContentTestRunList.mockImplementation(async () => ({ runs: [run(stored)], total: 1 }));
  checks.recheckGameArtifact.mockImplementation(async () => {
    stored = { ...initial, id: "check-new", status: "stale", reason: "产物内容变化，摘要不一致", currentSha256: changed, checkedAt: "2026-12-08T09:00:00Z" };
    return stored;
  });
  render(<GameContentDialog {...baseProps} initialObjectId="o1" initialView="quality" />);
  const refresh = await screen.findByRole("button", { name: "刷新验收与发布" }) as HTMLButtonElement;
  await waitFor(() => expect(refresh.disabled).toBe(false));
  const qualityReads = api.gameContentTestRunList.mock.calls.length;
  const gateReads = api.gameContentAcceptanceOverview.mock.calls.length;
  fireEvent.click(await screen.findByRole("button", { name: "查看测试用例运行历史：产物校验" }));
  const history = within(screen.getByRole("list", { name: "产物校验 运行历史" }));
  expect(history.getByText("原执行：通过")).toBeTruthy();
  fireEvent.click(history.getByRole("button", { name: "重新复核证据" }));
  await waitFor(() => expect(api.gameContentTestRunList.mock.calls.length).toBeGreaterThan(qualityReads));
  await waitFor(() => expect(api.gameContentAcceptanceOverview.mock.calls.length).toBeGreaterThan(gateReads));
  expect(checks.recheckGameArtifact).toHaveBeenCalledWith("p1", "run");
  expect(await history.findByText("证据已失效")).toBeTruthy();
  expect(history.getByText(changed)).toBeTruthy();
  expect(history.getByText("初次执行回执通过")).toBeTruthy();
  expect(api.gameContentTestRunCreate).not.toHaveBeenCalled();
});

it("归档对象可读产物历史，但不存在复核和重新执行写入口", async () => {
  render(<GameContentDialog {...baseProps} archived initialObjectId="o1" initialView="quality" />);
  fireEvent.click(await screen.findByRole("button", { name: "查看测试用例运行历史：产物校验" }));
  const history = within(screen.getByRole("list", { name: "产物校验 运行历史" }));
  expect(history.getByText("当前有效")).toBeTruthy();
  expect(history.queryByRole("button", { name: "重新复核证据" })).toBeNull();
  expect(history.queryByRole("button", { name: "重新执行用例" })).toBeNull();
});

it.each(["available", "stale", "missing", "untrusted", "blocked"] as const)("门禁展示服务端 %s 与原因，原运行仍保留", (evidenceStatus: GameArtifactStatus) => {
  const row: GameAcceptanceGateCase = { caseId: "case", title: "强制产物校验", mandatory: true, caseRevision: 1,
    designVersionId: "version", designVersionNo: 1, status: "blocked", reason: "服务端当前门禁依据", runId: "run", runResult: "passed",
    runCaseRevision: 1, runDesignVersionId: "version", runExecutedAt: "2026-12-08", evidenceAssetId: null, evidenceAssetName: null,
    evidenceStatus, waiverId: null, waiverExpiresAt: null };
  render(<ContentAcceptanceCases cases={[row]} />);
  expect(screen.getByText("服务端当前门禁依据")).toBeTruthy();
  expect(screen.getByText("强制产物校验")).toBeTruthy();
  expect(screen.getByText(new RegExp(`证据：${artifactStatusLabels[evidenceStatus]}`))).toBeTruthy();
  expect(screen.queryByText(/最近验证时间|check-new/)).toBeNull();
  expect(row).not.toHaveProperty("checkedAt");
  expect(row).not.toHaveProperty("checkId");
});

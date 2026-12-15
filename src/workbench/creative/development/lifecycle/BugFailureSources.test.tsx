// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BugFailureSources } from "./BugFailureSources";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../ipc", () => ({ creativeInvoke: invoke }));
afterEach(() => { cleanup(); invoke.mockReset(); });

const target = { workspaceProjectId: "root", planningProjectId: "plan", id: "bug", kind: "issue" } as const;
const row = { failure: { workspaceProjectId: "root", runId: "execution", assertionName: "导入表格" },
  linkedAt: "2026-12-12T12:00:00Z", observedAt: "2026-12-12T08:00:00Z",
  devProjectId: "repo", buildId: "build-2", commit: "1".repeat(40), artifactName: "desktop.exe",
  artifactSha256: "2".repeat(64), reportFile: "test-reports/job/results.json", reportSha256: "3".repeat(64) };
const page = { ...target, bugId: target.id, sources: [row], unavailable: 1, truncated: false };

it("反查按 Bug、项目和计划校验归属，错误结果不呈现，重试后可展开历史来源", async () => {
  invoke.mockResolvedValueOnce({ ...page, planningProjectId: "another" }).mockResolvedValueOnce(page);
  render(<BugFailureSources target={target} />);
  await screen.findByRole("alert");
  expect(screen.queryByText("导入表格")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取来源" }));
  const toggle = await screen.findByRole("button", { name: /查看历史证据/ });
  expect(invoke).toHaveBeenLastCalledWith("development_bug_failures", { workspaceProjectId: "root", bugId: "bug" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText(/另有 1 条/)).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  for (const field of [row.failure.assertionName, row.failure.runId, row.commit, row.artifactSha256, row.reportFile, row.reportSha256]) {
    expect(screen.getByText(field)).toBeTruthy();
  }
});

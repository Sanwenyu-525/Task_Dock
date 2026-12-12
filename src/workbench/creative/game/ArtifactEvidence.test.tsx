/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ArtifactEvidence from "./ArtifactEvidence";
import { artifactStatusLabels, type GameArtifactCheck, type GameArtifactStatus } from "./artifactCheck";

const transport = vi.hoisted(() => ({ invokeCommand: vi.fn() }));
vi.mock("../../../lib/errors", async (load) => ({ ...(await load<typeof import("../../../lib/errors")>()), invokeCommand: transport.invokeCommand }));
const original = "a".repeat(64);
const actual = "b".repeat(64);
function check(status: GameArtifactStatus = "available"): GameArtifactCheck {
  return { id: "check-original", status, reason: `真实检查原因-${status}`, checkedAt: "2026-12-08T08:00:00Z",
    source: "content_sha256", originalSha256: original, currentSha256: status === "stale" ? actual : status === "available" ? original : null,
    artifactPath: "D:\\project\\build\\game.zip", executorId: "taskdock.artifact_sha256.v1" };
}
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it.each(["available", "stale", "missing", "untrusted", "blocked"] as const)("显示 %s 的真实复核事实，不改写原始摘要", (status) => {
  const fact = check(status);
  render(<ArtifactEvidence projectId="project" runId="run" check={fact} readonly={false} />);
  expect(screen.getByText(artifactStatusLabels[status])).toBeTruthy();
  expect(screen.getByText(fact.reason)).toBeTruthy();
  expect(screen.getByText(fact.executorId)).toBeTruthy();
  expect(screen.getByText(fact.artifactPath)).toBeTruthy();
  expect(screen.getAllByText(original).length).toBeGreaterThan(0);
  if (status === "stale") expect(screen.getByText(actual)).toBeTruthy();
  if (["missing", "untrusted", "blocked"].includes(status)) expect(screen.getByText("未取得当前摘要")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /强制|改为有效|人工通过/ })).toBeNull();
  expect(transport.invokeCommand).not.toHaveBeenCalled();
});

it.each(["untrusted", "blocked"] as const)("原执行回执 %s 时保留失败原因并引导重新执行", (status) => {
  const onExecute = vi.fn();
  const receipt = { ...check(status), source: "execution_receipt", reason: "原执行没有通过 SHA-256 校验",
    originalSha256: status === "blocked" ? "" : original };
  render(<ArtifactEvidence projectId="project" runId="run" check={receipt} readonly={false} onExecute={onExecute} />);
  expect(screen.getByText("执行未通过")).toBeTruthy();
  expect(screen.getByText(receipt.reason)).toBeTruthy();
  expect(screen.getByText(status === "blocked" ? "未取得原始摘要" : original)).toBeTruthy();
  expect(screen.getByText("未取得当前摘要")).toBeTruthy();
  expect(screen.queryByText("路径不可信")).toBeNull();
  expect(screen.queryByText(/路径超出授权项目目录/)).toBeNull();
  expect(screen.queryByText(/排除占用或读取条件后/)).toBeNull();
  expect(screen.queryByRole("button", { name: "重新复核证据" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新执行用例" }));
  expect(onExecute).toHaveBeenCalledTimes(1);
  expect(transport.invokeCommand).not.toHaveBeenCalled();
});

it("复核追加新事实并即时显示，处理中合并重复点击，通知调用方刷新门禁", async () => {
  let finish!: (value: GameArtifactCheck) => void;
  transport.invokeCommand.mockReturnValue(new Promise<GameArtifactCheck>((resolve) => { finish = resolve; }));
  const onChanged = vi.fn();
  const initial = check();
  render(<ArtifactEvidence projectId="project" runId="run" check={initial} readonly={false} onChanged={onChanged} />);
  const recheck = screen.getByRole("button", { name: "重新复核证据" }) as HTMLButtonElement;
  fireEvent.click(recheck);
  fireEvent.click(recheck);
  expect(recheck.disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("正在读取产物");
  expect(transport.invokeCommand).toHaveBeenCalledTimes(1);
  expect(transport.invokeCommand).toHaveBeenCalledWith("game_test_artifact_recheck", { projectId: "project", runId: "run" });
  const next = { ...check("stale"), id: "check-new", checkedAt: "2026-12-08T09:00:00Z" };
  await act(async () => { finish(next); });
  expect(screen.getByText("证据已失效")).toBeTruthy();
  expect(screen.getByText(actual)).toBeTruthy();
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(initial).toEqual(check());
});

it("复核请求失败时保留上次事实与原因，不显示空列表或改成有效", async () => {
  transport.invokeCommand.mockRejectedValue(new Error("读取被系统拒绝"));
  render(<ArtifactEvidence projectId="project" runId="run" check={check("missing")} readonly={false} />);
  fireEvent.click(screen.getByRole("button", { name: "重新复核证据" }));
  expect(await screen.findByText("复核失败，保留上次检查记录")).toBeTruthy();
  expect(screen.getByText("读取被系统拒绝")).toBeTruthy();
  expect(screen.getByText(/上次检查：文件已丢失/)).toBeTruthy();
  expect(screen.getByText("真实检查原因-missing")).toBeTruthy();
  expect(screen.getByText(original)).toBeTruthy();
});

it("上次有效但本次复核失败时不继续标为当前有效", async () => {
  transport.invokeCommand.mockRejectedValue(new Error("连接中断，未取得本次检查事实"));
  render(<ArtifactEvidence projectId="project" runId="run" check={check()} readonly={false} />);
  fireEvent.click(screen.getByRole("button", { name: "重新复核证据" }));
  expect(await screen.findByText("当前状态未知")).toBeTruthy();
  expect(screen.getByText("上次检查有效")).toBeTruthy();
  expect(screen.queryByText("当前有效")).toBeNull();
});

it("无检查事实不冒充当前有效，重新执行沿独立回调且归档禁写", async () => {
  const onExecute = vi.fn();
  const { rerender } = render(<ArtifactEvidence projectId="project" runId="run" check={null} readonly={false} onExecute={onExecute} />);
  expect(screen.getByText("尚未复核")).toBeTruthy();
  expect(screen.queryByText("当前有效")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新执行用例" }));
  expect(onExecute).toHaveBeenCalledTimes(1);
  expect(transport.invokeCommand).not.toHaveBeenCalled();
  rerender(<ArtifactEvidence projectId="project" runId="run" check={check()} readonly onExecute={onExecute} />);
  await waitFor(() => expect(screen.getByText("当前有效")).toBeTruthy());
  expect(screen.queryByRole("button", { name: "重新复核证据" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重新执行用例" })).toBeNull();
});

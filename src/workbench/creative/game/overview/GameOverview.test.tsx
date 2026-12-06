// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceProject } from "../../../../lib/bridge";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import { getLifecycle, type Lifecycle } from "../lifecycle/api";
import GameOverview from "./GameOverview";

vi.mock("../lifecycle/api", async (load) => ({
  ...(await load<typeof import("../lifecycle/api")>()), getLifecycle: vi.fn(),
}));
vi.mock("./GameQualityOverview", () => ({ default: () => null }));

const project: WorkspaceProject = {
  id: "game-1", name: "潮汐", kind: "game", status: "active", rootPath: "", rootExists: false,
  devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0,
  taskLinkCount: 0, createdAt: "2026-12-06", updatedAt: "2026-12-06",
};
const snapshot: Lifecycle = {
  projectId: project.id, stage: "release", iteration: 2, revision: 9, readOnly: false,
  stages: [{ id: "release", label: "RC / 正式发行" }],
  gate: { nextStage: "release", ready: false, reviewLabel: "批准发布候选", requirements: [] },
  evidence: [], activity: [],
};
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("预发评审仍在同一阶段，刷新失败时保留并标明最近一次成功结果", async () => {
  vi.mocked(getLifecycle).mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error("读取超时"));
  const ctx = { items: [], links: [], itemsStatus: "ready", linksStatus: "ready", reload: vi.fn() } as unknown as WorkspaceProjectContext;
  const navigate = vi.fn();
  render(<GameOverview project={project} ctx={ctx} onSwitchModule={navigate} onOpenItem={vi.fn()} onOpenDevWorkbench={vi.fn()} />);
  expect(await screen.findByText("批准发布候选")).toBeTruthy();
  expect(screen.queryByText("下一阶段")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看研发生命周期" }));
  expect(navigate).toHaveBeenCalledWith("gameLifecycle");
  fireEvent.click(screen.getByRole("button", { name: "刷新概览" }));
  expect(ctx.reload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("仍显示上次读取的阶段"));
  expect(screen.getByRole("heading", { name: "RC / 正式发行" })).toBeTruthy();
});

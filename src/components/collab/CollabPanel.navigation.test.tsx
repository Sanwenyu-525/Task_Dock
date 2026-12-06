// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CollabPanel from "./CollabPanel";

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  planningListProjects: vi.fn(async () => [{ id: "project-1", name: "测试项目", archived: false }]),
}));

vi.mock("../../lib/collab", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/collab")>()),
  collabAiNotice: vi.fn(async () => null),
  collabIssueList: vi.fn(async () => ({ items: [] })),
  collabPlanList: vi.fn(async () => ({ items: [] })),
  collabVisualList: vi.fn(async () => ({ items: [] })),
  collabAiJobs: vi.fn(async () => ({ items: [] })),
}));

vi.mock("../visual-workbench/visualTargetNavigation", () => ({
  useVisualCollabFocus: () => null,
  consumeVisualCollabFocus: vi.fn(),
  returnToVisualCanvas: vi.fn(),
}));

afterEach(cleanup);

describe("CollabPanel 导航", () => {
  it("点击和方向键切换真实内容面板，保留单个活动面板", async () => {
    render(<CollabPanel />);
    await screen.findByText("需求列表");
    await waitFor(() => expect(screen.queryByLabelText("加载中")).toBeNull());
    const issues = screen.getByRole("tab", { name: "需求" });
    issues.focus();
    fireEvent.keyDown(issues, { key: "ArrowRight" });

    const bugs = screen.getByRole("tab", { name: "Bug" });
    expect(document.activeElement).toBe(bugs);
    expect(screen.getByRole("tabpanel", { name: "Bug" }).id).toBe(bugs.getAttribute("aria-controls"));
    expect(screen.getByText("Bug 列表")).toBeTruthy();
    expect(screen.queryByText("需求列表")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "方案" }));
    expect(screen.getByRole("tabpanel", { name: "方案" })).toBeTruthy();
    expect(screen.getByText("方案列表")).toBeTruthy();
    expect(screen.queryByText("Bug 列表")).toBeNull();

    const plans = screen.getByRole("tab", { name: "方案" });
    plans.focus();
    fireEvent.keyDown(plans, { key: "End" });
    expect(screen.getByRole("tabpanel", { name: "可视化" })).toBeTruthy();
    expect(screen.getByText("可视化文档")).toBeTruthy();
    expect(screen.queryByText("方案列表")).toBeNull();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });
});

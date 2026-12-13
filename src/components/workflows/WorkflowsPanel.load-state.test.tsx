// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkflowsStore } from "../../store/useWorkflowsStore";
import WorkflowsPanel from "./WorkflowsPanel";

vi.mock("../../lib/bridge", async (original) => ({
  ...(await original<typeof import("../../lib/bridge")>()),
  onWorkflowRunProgress: vi.fn(async () => () => undefined),
}));

const initial = useWorkflowsStore.getInitialState();

afterEach(() => {
  cleanup();
  useWorkflowsStore.setState(initial, true);
});

it("keeps an unreadable list distinct from an empty list and offers retry", () => {
  const load = vi.fn(async () => undefined);
  useWorkflowsStore.setState({
    workflows: null, workflowsError: "读取失败", loadWorkflows: load,
    refreshActive: async () => undefined,
  });
  render(<WorkflowsPanel />);
  const detail = screen.getByRole("region", { name: "工作流详情" });
  expect(within(detail).queryByRole("button", { name: "新建工作流" })).toBeNull();
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("读取失败");
  fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
  expect(load).toHaveBeenCalledTimes(2);
});

it("announces initial loading only once", () => {
  useWorkflowsStore.setState({
    workflows: null, workflowsLoading: true, loadWorkflows: async () => undefined,
    refreshActive: async () => undefined,
  });
  render(<WorkflowsPanel />);
  expect(screen.getAllByText("加载中…")).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toContain("加载中");
});
